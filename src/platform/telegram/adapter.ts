import { Bot, GrammyError, InputFile, type Context } from "grammy";
import type { ChatPlatform, MessageRef, OutgoingFile, RichMessage } from "../../core/platform";
import type { LetsMeetEngine } from "../../core/engine/engine";
import type { Logger } from "../../log";
import { toInlineKeyboard, toTelegramHtml } from "./format";

const tgId = (id: string) => (id.startsWith("tg:") ? id.slice(3) : id);
const ns = (id: number | string) => `tg:${id}`;
const EDIT_INTERVAL_MS = 1000;

/** Commands shown in Telegram's "/" menu inside groups (registered at startup, no BotFather step). */
export const GROUP_COMMANDS = [
  { command: "listen", description: "Start listening for meeting times (until /plan)" },
  { command: "plan", description: "Find a time from what you said" },
  { command: "cancel", description: "Stop listening and forget what I heard, or cancel the current plan" },
  { command: "help", description: "LetsMeet quick guide" },
]

/** What LetsMeet answers when someone opens a private chat with it: it only works in groups. */
export function privateChatReply(botUsername: string, session = false): RichMessage {
  const then = session ? "tag me when you want to plan a meetup." : "just say “let's hang out”.";
  return {
    kind: "info",
    text: `👋 I'm **LetsMeet**. I work inside group chats, so there's nothing to do here.\nAdd me to your group, an admin taps **Enable**, and then ${then}`,
    buttons: botUsername ? [[{ label: "➕ Add LetsMeet to a group", url: `https://t.me/${botUsername}?startgroup=true` }]] : [],
  };
}

/** ChatPlatform implementation over the Telegram Bot API (grammY). Group chats only. */
export class TelegramPlatform implements ChatPlatform {
  readonly name = "telegram";
  private readonly edits = new Map<string, { last: number; pending?: RichMessage; timer?: NodeJS.Timeout }>();
  private readonly adminCache = new Map<string, { ok: boolean; at: number }>();

  constructor(
    private readonly bot: Bot,
    private readonly log: Logger,
  ) {}

  async sendGroup(groupId: string, msg: RichMessage): Promise<MessageRef> {
    const sent = await this.bot.api.sendMessage(tgId(groupId), toTelegramHtml(msg.text), {
      parse_mode: "HTML",
      reply_markup: toInlineKeyboard(msg.buttons),
      link_preview_options: { is_disabled: true },
    });
    return { chatId: groupId, messageId: String(sent.message_id) };
  }

  /** Edits are coalesced per message (latest wins, at most one per second) to respect rate limits. */
  async edit(ref: MessageRef, msg: RichMessage): Promise<void> {
    const key = `${ref.chatId}|${ref.messageId}`;
    const state = this.edits.get(key) ?? { last: 0 };
    this.edits.set(key, state);
    const wait = state.last + EDIT_INTERVAL_MS - Date.now();
    if (wait <= 0 && !state.timer) {
      state.last = Date.now();
      await this.doEdit(ref, msg);
      return;
    }
    state.pending = msg;
    if (!state.timer) {
      state.timer = setTimeout(() => {
        const next = state.pending;
        state.pending = undefined;
        state.timer = undefined;
        state.last = Date.now();
        if (next) void this.doEdit(ref, next);
      }, Math.max(0, wait));
    }
  }

  private async doEdit(ref: MessageRef, msg: RichMessage) {
    try {
      await this.bot.api.editMessageText(tgId(ref.chatId), Number(ref.messageId), toTelegramHtml(msg.text), {
        parse_mode: "HTML",
        reply_markup: toInlineKeyboard(msg.buttons) ?? { inline_keyboard: [] },
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      if (err instanceof GrammyError && /not modified/i.test(err.description)) return;
      this.log.warn("telegram.edit_failed", { errorName: err instanceof Error ? err.constructor.name : "Error" });
    }
  }

  async sendFile(chatId: string, file: OutgoingFile): Promise<void> {
    await this.bot.api.sendDocument(tgId(chatId), new InputFile(Buffer.from(file.data), file.filename), {
      caption: file.caption,
    });
  }

  /** Pinning needs the bot to be an admin with "Pin messages" in most groups; without it, nothing breaks. */
  async pin(ref: MessageRef): Promise<void> {
    await this.bot.api
      .pinChatMessage(tgId(ref.chatId), Number(ref.messageId), { disable_notification: false })
      .catch((err) => this.log.warn("telegram.pin_failed", { errorName: err instanceof Error ? err.constructor.name : "Error", reason: err instanceof GrammyError ? err.description : undefined }));
  }

  async unpin(ref: MessageRef): Promise<void> {
    await this.bot.api.unpinChatMessage(tgId(ref.chatId), Number(ref.messageId)).catch(() => {});
  }

  /** Bots may delete their own messages for 48h. Any edit still queued for it is dropped. */
  async delete(ref: MessageRef): Promise<boolean> {
    const state = this.edits.get(`${ref.chatId}|${ref.messageId}`);
    if (state?.timer) clearTimeout(state.timer);
    this.edits.delete(`${ref.chatId}|${ref.messageId}`);
    try {
      await this.bot.api.deleteMessage(tgId(ref.chatId), Number(ref.messageId));
      return true;
    } catch (err) {
      this.log.warn("telegram.delete_failed", { errorName: err instanceof Error ? err.constructor.name : "Error", reason: err instanceof GrammyError ? err.description : undefined });
      return false;
    }
  }

  private me?: Promise<{ id: number; can_read_all_group_messages: boolean }>;

  /** With privacy mode on, Telegram only delivers group messages to the bot if it's an admin. */
  async canReadMessages(groupId: string): Promise<boolean> {
    try {
      this.me ??= this.bot.api.getMe();
      const me = await this.me;
      return me.can_read_all_group_messages || (await this.isAdmin(groupId, ns(me.id)));
    } catch {
      this.me = undefined;
      return true; // can't tell: don't nag
    }
  }

  async isAdmin(groupId: string, userId: string): Promise<boolean> {
    const key = `${groupId}|${userId}`;
    const hit = this.adminCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.ok;
    try {
      const m = await this.bot.api.getChatMember(tgId(groupId), Number(tgId(userId)));
      const ok = m.status === "creator" || m.status === "administrator";
      this.adminCache.set(key, { ok, at: Date.now() });
      return ok;
    } catch {
      return false;
    }
  }
}

function who(ctx: Context) {
  const f = ctx.from!;
  return {
    userId: ns(f.id),
    displayName: [f.first_name, f.last_name].filter(Boolean).join(" ") || f.username || "Someone",
    username: f.username ?? null,
  };
}

/** Maps grammY updates to engine events. */
export function wireTelegram(bot: Bot, engine: LetsMeetEngine, log: Logger, session = false) {
  let botId = 0;
  let botUsername = "";
  const ready = bot.api.getMe().then((me) => {
    botId = me.id;
    botUsername = me.username ?? "";
  });

  const isGroup = (ctx: Context) => ctx.chat?.type === "group" || ctx.chat?.type === "supergroup";
  const at = (unix: number) => new Date(unix * 1000).toISOString();

  // One line per update (type and chat type only, never text), so you can see the bot is receiving.
  bot.use(async (ctx, next) => {
    const kind = ctx.myChatMember ? "my_chat_member" : ctx.callbackQuery ? "button" : ctx.message?.text?.startsWith("/") ? "command" : ctx.message ? "message" : "other";
    log.info("telegram.update", { kind, status: ctx.chat?.type ?? "none" });
    await next();
  });

  bot.on("my_chat_member", async (ctx) => {
    if (!isGroup(ctx)) return;
    const status = ctx.myChatMember.new_chat_member.status;
    const old = ctx.myChatMember.old_chat_member.status;
    const groupId = ns(ctx.chat.id);
    const title = "title" in ctx.chat ? ctx.chat.title : null;
    const inNow = status === "member" || status === "administrator";
    const wasIn = old === "member" || old === "administrator" || old === "restricted";
    if (inNow && !wasIn) await engine.handle({ type: "bot_added", groupId, title, at: at(ctx.myChatMember.date) });
    if ((status === "left" || status === "kicked") && wasIn) await engine.handle({ type: "bot_removed", groupId, at: at(ctx.myChatMember.date) });
  });

  bot.on("message:text", async (ctx) => {
    await ready;
    const text = ctx.message.text;
    const w = who(ctx);
    const when = at(ctx.message.date);
    if (ctx.chat.type === "private") {
      // LetsMeet never DMs anyone. Someone who opens a private chat just gets pointed to a group.
      const reply = privateChatReply(botUsername, session);
      await ctx.reply(toTelegramHtml(reply.text), { parse_mode: "HTML", reply_markup: toInlineKeyboard(reply.buttons) }).catch(() => {});
      return;
    }
    if (!isGroup(ctx)) return;
    const groupId = ns(ctx.chat.id);
    const cmd = /^\/([a-zA-Z_]+)(?:@(\w+))?\s*([\s\S]*)$/.exec(text);
    if (cmd) {
      if (cmd[2] && cmd[2].toLowerCase() !== botUsername.toLowerCase()) return; // for another bot
      await engine.handle({ type: "command", groupId, ...w, command: cmd[1]!, args: cmd[3] ?? "", at: when });
      return;
    }
    const mentionsBot =
      (botUsername && text.toLowerCase().includes(`@${botUsername.toLowerCase()}`)) ||
      ctx.message.reply_to_message?.from?.id === botId;
    await engine.handle({
      type: "message",
      groupId,
      ...w,
      messageId: String(ctx.message.message_id),
      text,
      at: when,
      mentionsBot,
    });
  });

  bot.on("callback_query:data", async (ctx) => {
    const msg = ctx.callbackQuery.message;
    if (!msg || (msg.chat.type !== "group" && msg.chat.type !== "supergroup")) {
      // No message, or an old v1 button in a private chat: nothing to do.
      await ctx.answerCallbackQuery(msg ? { text: "This button has expired. Everything happens in your group now." } : undefined).catch(() => {});
      return;
    }
    const chatId = ns(msg.chat.id);
    const res = await engine.handle({
      type: "button",
      chatId,
      ...who(ctx),
      data: ctx.callbackQuery.data,
      ref: { chatId, messageId: String(msg.message_id) },
      at: new Date().toISOString(),
    });
    await ctx.answerCallbackQuery(res.toast ? { text: res.toast } : undefined).catch(() => {});
  });

  bot.catch((err) => {
    log.error("telegram.update_failed", { errorName: err.error instanceof Error ? err.error.constructor.name : "Error" });
  });
}
