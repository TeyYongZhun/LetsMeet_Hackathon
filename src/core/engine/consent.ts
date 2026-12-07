import type { HandleResult, MessageRef } from "../platform";
import { consentMessage, enabledMessage, helpMessage } from "../render";
import type { EngineCtx } from "./context";

interface Who {
  userId: string;
  displayName: string;
  username?: string | null;
}

/** Consent and enabling. */
/** Adding the bot and typing /start right away shouldn't post the welcome twice. */
const WELCOME_DEDUPE_MS = 60_000;

export class ConsentFlow {
  /** When each group last got the welcome card (in memory: a restart may post it once more). */
  private readonly lastWelcome = new Map<string, number>();

  constructor(private readonly ctx: EngineCtx) {}

  /** Posts the welcome + Enable card, unless this group just got one. */
  private async welcome(groupId: string) {
    const now = this.ctx.now().getTime();
    const last = this.lastWelcome.get(groupId);
    if (last !== undefined && now - last < WELCOME_DEDUPE_MS) return;
    this.lastWelcome.set(groupId, now);
    await this.ctx.say(groupId, consentMessage(this.ctx.session));
  }

  async onBotAdded(groupId: string, title: string | null | undefined) {
    const { ctx } = this;
    const existed = ctx.group(groupId);
    const group = ctx.store.ensureGroup(groupId, ctx.defaultTz, title ?? null, ctx.nowIso());
    if (!group.enabled) await this.welcome(groupId);
    if (!existed) ctx.event(groupId, "bot_added");
  }

  /** First message from a group we have never seen (e.g. bot added while offline). */
  async onUnknownGroup(groupId: string) {
    const { ctx } = this;
    ctx.store.ensureGroup(groupId, ctx.defaultTz, null, ctx.nowIso());
    ctx.event(groupId, "bot_added");
    await this.welcome(groupId);
  }

  /** /start or /help before an admin has enabled the bot: only the welcome card, no help yet. */
  async onStartBeforeEnable(groupId: string) {
    if (!this.ctx.group(groupId)) return this.onUnknownGroup(groupId);
    await this.welcome(groupId);
  }

  onBotRemoved(groupId: string) {
    const { ctx } = this;
    if (!ctx.group(groupId)) return;
    ctx.store.updateGroup(groupId, { enabled: false, listen: null });
    ctx.pipeline.clear(groupId);
    ctx.buffer.clear(groupId);
    ctx.event(groupId, "bot_removed");
  }

  async onEnable(groupId: string, who: Who, ref: MessageRef): Promise<HandleResult> {
    const { ctx } = this;
    const group = ctx.group(groupId);
    if (!group) return { toast: "Unknown group" };
    if (group.enabled) return { toast: "I'm already enabled here 👍" };
    if (!(await ctx.platform.isAdmin(groupId, who.userId))) return { toast: "Only group admins can enable me." };
    ctx.store.updateGroup(groupId, { enabled: true });
    ctx.store.upsertMember(groupId, who.userId, who.displayName, who.username, ctx.nowIso());
    ctx.event(groupId, "enabled");
    await ctx.platform.edit(ref, enabledMessage({ userId: who.userId, name: who.displayName }, group.tz, ctx.session));
    // Right after Ready!, show how it works so nobody has to type /help.
    await ctx.say(groupId, helpMessage(ctx.session));
    ctx.trace({ type: "engine", groupId, step: "enabled" });
    // In session mode the warning comes when someone starts a session.
    if (!ctx.session) await ctx.warnIfCantRead(groupId, true);
    return { toast: "Enabled ✅" };
  }


}
