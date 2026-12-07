/**
 * In-memory ChatPlatform used by tests, the CLI simulator and the Demo Studio. It records
 * every chat so it can be rendered or asserted on. (LetsMeet only ever talks in groups.)
 */
import type { Button, ChatPlatform, MessageKind, MessageRef, OutgoingFile, RichMessage } from "../../core/platform";

export interface StoredMessage {
  id: string;
  chatId: string;
  /** "bot" or a user id. */
  from: string;
  text: string;
  buttons: Button[][];
  kind?: MessageKind;
  meta?: Record<string, unknown>;
  at: string;
  edits: number;
  file?: { id: string; filename: string; mime: string; size: number; caption?: string };
}

export class MemoryPlatform implements ChatPlatform {
  readonly name: string = "memory";
  readonly chats = new Map<string, StoredMessage[]>();
  readonly files = new Map<string, OutgoingFile>();
  readonly admins = new Map<string, Set<string>>();
  /** Tests set this to simulate a platform that withholds ordinary group messages. */
  canReadMessages?: (groupId: string) => Promise<boolean>;
  /** Pinned bot messages, as "chatId|messageId". */
  readonly pinned = new Set<string>();

  async pin(ref: MessageRef): Promise<void> {
    this.pinned.add(`${ref.chatId}|${ref.messageId}`);
  }

  async unpin(ref: MessageRef): Promise<void> {
    this.pinned.delete(`${ref.chatId}|${ref.messageId}`);
  }
  async delete(ref: MessageRef): Promise<boolean> {
    const list = this.chats.get(ref.chatId);
    const i = list?.findIndex((x) => x.id === ref.messageId) ?? -1;
    if (!list || i < 0) return false;
    const [m] = list.splice(i, 1);
    this.deleted.push(m!);
    this.emit("edit", m!);
    return true;
  }
  /** Bot messages the engine deleted (tests check them). */
  readonly deleted: StoredMessage[] = [];
  private seq = 0;
  private listeners: ((e: { type: "send" | "edit"; message: StoredMessage }) => void)[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  onChange(fn: (e: { type: "send" | "edit"; message: StoredMessage }) => void) {
    this.listeners.push(fn);
  }

  private emit(type: "send" | "edit", message: StoredMessage) {
    for (const l of this.listeners) l({ type, message });
  }

  private push(chatId: string, m: Omit<StoredMessage, "id" | "chatId" | "at" | "edits">): StoredMessage {
    const msg: StoredMessage = { ...m, id: String(++this.seq), chatId, at: this.now().toISOString(), edits: 0 };
    const list = this.chats.get(chatId) ?? [];
    list.push(msg);
    this.chats.set(chatId, list);
    this.emit("send", msg);
    return msg;
  }

  /** Records a message typed by a user (the engine never posts these itself). */
  recordUserMessage(chatId: string, userId: string, text: string): StoredMessage {
    return this.push(chatId, { from: userId, text, buttons: [] });
  }

  async sendGroup(groupId: string, msg: RichMessage): Promise<MessageRef> {
    const m = this.push(groupId, { from: "bot", text: msg.text, buttons: msg.buttons ?? [], kind: msg.kind, meta: msg.meta });
    return { chatId: groupId, messageId: m.id };
  }

  async edit(ref: MessageRef, msg: RichMessage): Promise<void> {
    const m = this.chats.get(ref.chatId)?.find((x) => x.id === ref.messageId);
    if (!m) return;
    m.text = msg.text;
    m.buttons = msg.buttons ?? [];
    m.kind = msg.kind ?? m.kind;
    m.meta = msg.meta;
    m.edits++;
    this.emit("edit", m);
  }

  async sendFile(chatId: string, file: OutgoingFile): Promise<void> {
    const id = `f${++this.seq}`;
    this.files.set(id, file);
    this.push(chatId, {
      from: "bot",
      text: file.caption ?? file.filename,
      buttons: [],
      file: { id, filename: file.filename, mime: file.mime, size: file.data.byteLength, caption: file.caption },
    });
  }

  async isAdmin(groupId: string, userId: string): Promise<boolean> {
    return this.admins.get(groupId)?.has(userId) ?? false;
  }

  // ---------- helpers for tests / renderers ----------
  messages(chatId: string): StoredMessage[] {
    return this.chats.get(chatId) ?? [];
  }

  botMessages(chatId: string, kind?: MessageKind): StoredMessage[] {
    return this.messages(chatId).filter((m) => m.from === "bot" && (!kind || m.kind === kind));
  }

  last(chatId: string, kind?: MessageKind): StoredMessage | undefined {
    return this.botMessages(chatId, kind).at(-1);
  }

  /** Finds the callback data of a button whose label contains `label` on the latest matching message. */
  findButton(chatId: string, label: string, kind?: MessageKind): { data: string; message: StoredMessage } | null {
    const msgs = this.botMessages(chatId, kind).reverse();
    for (const m of msgs) {
      for (const row of m.buttons) {
        for (const b of row) {
          if (b.data && b.label.toLowerCase().includes(label.toLowerCase())) return { data: b.data, message: m };
        }
      }
    }
    return null;
  }

  reset() {
    this.chats.clear();
    this.files.clear();
    this.admins.clear();
    this.seq = 0;
  }
}
