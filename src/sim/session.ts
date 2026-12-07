/**
 * A simulated group: the real engine + an in-memory platform + personas.
 * Shared by integration tests, the CLI simulator and the web Demo Studio.
 */
import type { Clock } from "../clock";
import { openDb, type DbHandle } from "../db/client";
import { Store } from "../store/store";
import { LetsMeetEngine } from "../core/engine/engine";
import type { HandleResult, MessageKind } from "../core/platform";
import type { TraceSink } from "../core/trace";
import type { LLMClient } from "../llm/types";
import { Logger, silentLogger } from "../log";
import { MemoryPlatform, type StoredMessage } from "../platform/memory/memory";
import { parseRef } from "../core/engine/context";

export interface Persona {
  id: string;
  name: string;
  username?: string;
  admin?: boolean;
}

export interface MovableClock extends Clock {
  advance(ms: number): void;
}

export interface SessionOptions {
  groupId?: string;
  title?: string;
  tz: string;
  personas: Persona[];
  llm: LLMClient | (() => LLMClient);
  clock: MovableClock;
  dbPath?: string;
  trace?: TraceSink;
  log?: Logger;
  batchSize?: number;
  quietMs?: number;
  userPrefix?: string;
  confirmBeforeLock?: boolean;
  listenMode?: "always" | "session";
}

export class Session {
  readonly db: DbHandle;
  readonly store: Store;
  readonly platform: MemoryPlatform;
  readonly engine: LetsMeetEngine;
  readonly clock: MovableClock;
  readonly groupId: string;
  readonly title: string;
  readonly personas: Persona[];
  private readonly prefix: string;
  private llmRef: () => LLMClient;

  constructor(opts: SessionOptions) {
    this.clock = opts.clock;
    this.groupId = opts.groupId ?? "sim:group";
    this.title = opts.title ?? "Weekend Crew";
    this.personas = opts.personas;
    this.prefix = opts.userPrefix ?? "sim";
    this.db = openDb(opts.dbPath ?? ":memory:");
    this.store = new Store(this.db.db);
    this.platform = new MemoryPlatform(() => this.clock.now());
    const llm = opts.llm;
    this.llmRef = typeof llm === "function" ? llm : () => llm;
    this.engine = new LetsMeetEngine({
      store: this.store,
      platform: this.platform,
      llm: () => this.llmRef(),
      clock: this.clock,
      log: opts.log ?? silentLogger,
      trace: opts.trace,
      defaultTz: opts.tz,
      batchSize: opts.batchSize,
      quietMs: opts.quietMs,
      confirmBeforeLock: opts.confirmBeforeLock,
      listenMode: opts.listenMode,
    });
    const admins = new Set<string>();
    for (const p of this.personas) {
      if (p.admin) admins.add(this.uid(p.id));
    }
    this.platform.admins.set(this.groupId, admins);
  }

  setLLM(llm: LLMClient) {
    this.llmRef = () => llm;
  }

  get llm(): LLMClient {
    return this.llmRef();
  }

  uid(personaId: string): string {
    return `${this.prefix}:${personaId}`;
  }

  persona(personaId: string): Persona {
    const p = this.personas.find((x) => x.id === personaId);
    if (!p) throw new Error(`unknown persona ${personaId}`);
    return p;
  }

  personaByUid(uid: string): Persona | undefined {
    return this.personas.find((p) => this.uid(p.id) === uid);
  }

  private who(personaId: string) {
    const p = this.persona(personaId);
    return { userId: this.uid(p.id), displayName: p.name, username: p.username ?? null };
  }

  async addBot(): Promise<void> {
    await this.engine.handle({ type: "bot_added", groupId: this.groupId, title: this.title, at: this.clock.now().toISOString() });
  }

  /** A persona types in the group (commands start with "/"). `replyToBot`: as a reply to the bot's message (e.g. the vote card). */
  async say(personaId: string, text: string, opts: { replyToBot?: boolean } = {}): Promise<StoredMessage> {
    const w = this.who(personaId);
    const rec = this.platform.recordUserMessage(this.groupId, w.userId, text);
    const at = this.clock.now().toISOString();
    const cmd = /^\/([a-zA-Z_]+)(?:@\w+)?\s*([\s\S]*)$/.exec(text.trim());
    if (cmd) {
      await this.engine.handle({ type: "command", groupId: this.groupId, ...w, command: cmd[1]!, args: cmd[2] ?? "", at });
    } else {
      await this.engine.handle({
        type: "message",
        groupId: this.groupId,
        ...w,
        messageId: rec.id,
        text,
        at,
        mentionsBot: /@letsmeetbot\b/i.test(text) || Boolean(opts.replyToBot),
      });
    }
    return rec;
  }

  async tap(personaId: string, message: StoredMessage, data: string): Promise<HandleResult> {
    const w = this.who(personaId);
    return this.engine.handle({
      type: "button",
      chatId: message.chatId,
      ...w,
      data,
      ref: { chatId: message.chatId, messageId: message.id },
      at: this.clock.now().toISOString(),
    });
  }

  /** Taps the first button whose label contains `label` on the latest matching bot message. */
  async tapLabel(personaId: string, label: string, opts: { kind?: MessageKind } = {}): Promise<HandleResult> {
    const hit = this.platform.findButton(this.groupId, label, opts.kind);
    if (!hit) throw new Error(`no button "${label}" in the group`);
    return this.tap(personaId, hit.message, hit.data);
  }

  private voteTap(personaId: string, target: number | "x"): Promise<HandleResult> {
    const plan = this.store.activePlan(this.groupId);
    if (!plan) throw new Error("no active plan");
    const ref = parseRef(plan.voteMsgRef)!;
    const msg = this.platform.messages(ref.chatId).find((m) => m.id === ref.messageId)!;
    return this.tap(personaId, msg, `v:${plan.id}:${plan.round}:${target}`);
  }

  /** Toggles "this time works for me" on the current vote, by letter. */
  async pick(personaId: string, ...letters: string[]): Promise<HandleResult> {
    let res: HandleResult = {};
    for (const l of letters) res = await this.voteTap(personaId, "ABCDE".indexOf(l.toUpperCase()));
    return res;
  }

  /** Toggles "None work" on the current vote. */
  async none(personaId: string): Promise<HandleResult> {
    return this.voteTap(personaId, "x");
  }

  async tick(): Promise<void> {
    await this.engine.tick();
  }

  /** Moves the clock forward in steps (so timers fire in order), ticking along the way. */
  async travel(ms: number, stepMs = 15 * 60_000): Promise<void> {
    let left = ms;
    while (left > 0) {
      const step = Math.min(stepMs, left);
      this.clock.advance(step);
      left -= step;
      await this.engine.tick();
    }
  }

  async flush(): Promise<void> {
    await this.engine.flushGroup(this.groupId);
  }

  groupMessages(): StoredMessage[] {
    return this.platform.messages(this.groupId);
  }

  close() {
    this.db.close();
  }
}
