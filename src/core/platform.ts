/**
 * The seam between the platform-agnostic engine and a chat platform (Telegram, the web
 * Demo Studio, the CLI simulator, tests). Adapters translate their updates into
 * IncomingEvents and render RichMessages.
 *
 * LetsMeet lives entirely in the group chat: there is deliberately no way to send a private
 * message. The only per-person channel is the button toast (HandleResult.toast).
 *
 * RichMessage.text uses a tiny neutral markup that each adapter converts:
 *   **bold**   __italic__   {{u:<userId>|<display name>}} (a mention)
 * Adapters must escape everything else.
 */

export interface Button {
  label: string;
  /** Callback payload (<= 64 bytes for Telegram). */
  data?: string;
  /** Link button. */
  url?: string;
}

export type MessageKind =
  | "consent"
  | "enabled"
  | "intent_prompt"
  | "vote"
  | "lock"
  | "reminder"
  | "adjust"
  | "info"
  | "round_fail"
  | "dropout"
  | "confirm"
  | "listen";

export interface RichMessage {
  text: string;
  buttons?: Button[][];
  kind?: MessageKind;
  /** Structured data for rich renderers (the Demo Studio). Telegram ignores it. */
  meta?: Record<string, unknown>;
}

export interface MessageRef {
  chatId: string;
  messageId: string;
}

export interface OutgoingFile {
  filename: string;
  mime: string;
  data: Uint8Array;
  caption?: string;
}

export interface ChatPlatform {
  readonly name: string;
  sendGroup(groupId: string, msg: RichMessage): Promise<MessageRef>;
  edit(ref: MessageRef, msg: RichMessage): Promise<void>;
  sendFile(chatId: string, file: OutgoingFile): Promise<void>;
  isAdmin(groupId: string, userId: string): Promise<boolean>;
  /** Whether ordinary (non-command) group messages reach the bot. Telegram's privacy mode blocks them. Omit if always true. */
  canReadMessages?(groupId: string): Promise<boolean>;
  /** Pin / unpin a bot message at the top of the chat. Optional; failures are the platform's to swallow. */
  pin?(ref: MessageRef): Promise<void>;
  unpin?(ref: MessageRef): Promise<void>;
  /** Deletes a bot message. Optional; resolves false when it couldn't (the caller then edits it instead). */
  delete?(ref: MessageRef): Promise<boolean>;
}

interface Who {
  userId: string;
  displayName: string;
  username?: string | null;
}

export type IncomingEvent =
  | { type: "bot_added"; groupId: string; title?: string | null; at: string }
  | { type: "bot_removed"; groupId: string; at: string }
  | (Who & {
      type: "message";
      groupId: string;
      messageId: string;
      text: string;
      at: string;
      mentionsBot?: boolean;
    })
  | (Who & {
      type: "command";
      groupId: string;
      command: string;
      args: string;
      at: string;
    })
  | (Who & {
      type: "button";
      chatId: string;
      data: string;
      ref: MessageRef;
      at: string;
    });

export interface HandleResult {
  /** Short feedback for the person who tapped a button (Telegram answerCallbackQuery). */
  toast?: string;
}

export function mention(userId: string, displayName: string): string {
  const safe = displayName.replace(/[|{}]/g, "").trim() || "someone";
  return `{{u:${userId}|${safe}}}`;
}
