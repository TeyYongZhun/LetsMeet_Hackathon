/**
 * LetsMeetEngine: the platform-agnostic bot. Adapters feed it IncomingEvents and call tick()
 * periodically; it talks back only through the ChatPlatform interface, and only to the group.
 */
import type { HandleResult, IncomingEvent } from "../platform";
import { helpMessage, roundFailed } from "../render";
import { prefilter } from "../prefilter";
import { toLocal } from "../time";
import { parseTimeEdit } from "../timeEdit";
import type { Plan } from "../types";
import { ConsentFlow } from "./consent";
import { ListenFlow } from "./listen";
import { EngineCtx, type EngineDeps } from "./context";
import { LockFlow } from "./lock";
import { PostLockFlow } from "./postlock";
import { PlanningFlow } from "./planning";

export class LetsMeetEngine {
  readonly ctx: EngineCtx;
  readonly consent: ConsentFlow;
  readonly planning: PlanningFlow;
  readonly lock: LockFlow;
  readonly postLock: PostLockFlow;
  readonly listen: ListenFlow;
  private ticking = false;

  constructor(deps: EngineDeps) {
    this.ctx = new EngineCtx(deps);
    this.consent = new ConsentFlow(this.ctx);
    this.planning = new PlanningFlow(this.ctx, {
      flushGroup: (g) => this.flushGroup(g),
      afterVote: (p) => this.afterVote(p),
      outOfOptions: (p) => this.outOfOptions(p),
    });
    this.lock = new LockFlow(this.ctx, this.planning);
    this.postLock = new PostLockFlow(this.ctx, this.lock);
    this.listen = new ListenFlow(this.ctx);
  }

  async handle(ev: IncomingEvent): Promise<HandleResult> {
    try {
      return (await this.dispatch(ev)) ?? {};
    } catch (err) {
      this.ctx.log.error("engine.error", {
        errorName: err instanceof Error ? err.constructor.name : "Error",
        reason: err instanceof Error ? err.message.slice(0, 80) : undefined,
      });
      return { toast: "Something went wrong, sorry!" };
    }
  }

  private async dispatch(ev: IncomingEvent): Promise<HandleResult | void> {
    switch (ev.type) {
      case "bot_added":
        return this.consent.onBotAdded(ev.groupId, ev.title);
      case "bot_removed":
        return this.consent.onBotRemoved(ev.groupId);
      case "message":
        return this.onMessage(ev);
      case "command":
        return this.onCommand(ev);
      case "button":
        return this.onButton(ev);
    }
  }

  // ---------- group messages ----------

  private async onMessage(ev: Extract<IncomingEvent, { type: "message" }>) {
    const { ctx } = this;
    let group = ctx.group(ev.groupId);
    if (!group) {
      await this.consent.onUnknownGroup(ev.groupId);
      return;
    }
    const tagged = Boolean(ev.mentionsBot);
    const explicitTag = tagged && BOT_TAG.test(ev.text);
    if (!group.enabled) {
      if (ctx.session && explicitTag) {
        await ctx.say(ev.groupId, { kind: "info", text: "I'm not enabled yet. An admin can tap Enable on my welcome message." });
      }
      ctx.trace({ type: "ignored", groupId: ev.groupId, messageId: ev.messageId, reason: "not_enabled" });
      return;
    }
    const cmd = tagged ? mentionCommand(ev.text) : null;

    if (cmd?.kind === "add") {
      // An open vote takes the new time. While listening (no vote yet), it's just a time in the chat.
      if (ctx.store.activePlan(ev.groupId) || !(ctx.session && this.listen.active(group))) {
        return this.planning.addTime(ev.groupId, ev, cmd.args);
      }
    }
    // A reply to the vote card (or a tag) like "we start 7pm" or "3 hours" changes the open vote.
    if (tagged && !cmd) {
      const plan = ctx.store.activePlan(ev.groupId);
      const edit = plan?.status === "voting" ? parseTimeEdit(ev.text, toLocal(ev.at, group.tz)) : null;
      if (edit) return this.planning.editTimes(ev.groupId, ev, edit);
    }
    if (ctx.session) {
      if (cmd?.kind === "stop") return this.cancel(ev.groupId, ev);
      if (!this.listen.active(group)) {
        if (cmd?.kind === "plan") return this.startPlan(ev.groupId, ev, cmd.args);
        // Only an explicit @tag starts listening (not a reply to one of the bot's messages).
        if (!explicitTag || !(await this.listen.start(ev.groupId, ev))) {
          ctx.trace({ type: "ignored", groupId: ev.groupId, messageId: ev.messageId, reason: "not_listening" });
          return;
        }
        // Listening from this message on: it's read like any other ("@bot lets meet tmr").
      } else if (explicitTag && !cmd) {
        // Tagged again while listening: bring the "I'm listening" card back to the bottom.
        // The message is still read below like any other.
        await this.listen.repost(ev.groupId);
      }
    }

    ctx.store.bumpMsgCount(ev.groupId);
    const member = ctx.store.upsertMember(ev.groupId, ev.userId, ev.displayName, ev.username, ctx.nowIso());
    if (member.optedOut) {
      ctx.trace({ type: "ignored", groupId: ev.groupId, messageId: ev.messageId, reason: "opted_out" });
      if (cmd?.kind === "plan") await this.startPlan(ev.groupId, ev, cmd.args);
      return;
    }
    ctx.buffer.push(
      { groupId: ev.groupId, messageId: ev.messageId, userId: ev.userId, text: ev.text, at: ev.at },
      ctx.now(),
    );
    const pf = prefilter(ev.text);
    ctx.trace({
      type: "prefilter",
      groupId: ev.groupId,
      messageId: ev.messageId,
      availability: pf.availability,
      intent: pf.intent,
      matches: pf.matches,
    });
    // In a listening session nothing is extracted message by message: the whole conversation is
    // read in one pass at /plan, because replies like "also can lah" only make sense with it.
    if (pf.availability && !ctx.session) ctx.pipeline.enqueue(ev.groupId, ev.messageId);
    group = ctx.group(ev.groupId)!;
    if (cmd?.kind === "plan") {
      await this.startPlan(ev.groupId, ev, cmd.args);
      return;
    }
    // In session mode nobody needs prompting: the tag already said "help us plan".
    if (pf.intent && !ctx.session) await this.planning.maybeIntent(group, ev);
    if (ctx.pipeline.pendingCount(ev.groupId) >= ctx.pipeline.batchSize) await this.flushGroup(ev.groupId);
  }

  /**
   * /plan, "@bot plan" or Plan now. In a listening session this ends the session: the options
   * come from the times people mentioned, and the bot stops reading the chat.
   */
  async startPlan(groupId: string, who: { userId: string; displayName: string; username?: string | null }, args: string) {
    const { ctx } = this;
    const group = ctx.group(groupId);
    const listening = ctx.session && this.listen.active(group);
    if (listening) await ctx.pipeline.extractConversation(groupId, group!.listen!.since);
    const plan = await this.planning.planCommand(groupId, who, args, { fromChat: listening, chatSince: listening ? group!.listen!.since : undefined });
    // No time heard yet: keep listening so people can say one and /plan again.
    if (listening && plan) await this.listen.stop(groupId, "plan");
  }

  /** /cancel: stops a listening session (anyone can), otherwise cancels the open plan. */
  private async cancel(groupId: string, who: { userId: string; displayName: string; username?: string | null }) {
    const { ctx } = this;
    if (ctx.session && this.listen.active(ctx.group(groupId))) return this.listen.stop(groupId, "cancel", who);
    if (ctx.session && !ctx.store.activePlan(groupId)) {
      await ctx.say(groupId, { kind: "info", text: "I'm not listening and there's no plan to cancel. Tag me when you want to plan." });
      return;
    }
    return this.planning.cancelCommand(groupId, who);
  }

  private async onCommand(ev: Extract<IncomingEvent, { type: "command" }>) {
    const { ctx } = this;
    const cmd = ev.command.toLowerCase();
    if (cmd === "help" || cmd === "start") {
      // Not enabled yet (or a group we've never seen): only the welcome + Enable card.
      // The quick guide comes right after an admin taps Enable.
      if (!ctx.group(ev.groupId)?.enabled) return this.consent.onStartBeforeEnable(ev.groupId);
      return void (await ctx.say(ev.groupId, helpMessage(ctx.session)));
    }
    const group = ctx.group(ev.groupId);
    if (!group) return this.consent.onUnknownGroup(ev.groupId);
    if (!group.enabled) {
      await ctx.say(ev.groupId, { kind: "info", text: "I'm not enabled yet. An admin can tap Enable on my welcome message." });
      return;
    }
    ctx.store.upsertMember(ev.groupId, ev.userId, ev.displayName, ev.username, ctx.nowIso());
    switch (cmd) {
      case "plan":
        return this.startPlan(ev.groupId, ev, ev.args);
      case "listen":
        if (!ctx.session) {
          await ctx.say(ev.groupId, { kind: "info", text: "👂 I already read this group (with consent). Type /plan when you want to find a time." });
          return;
        }
        return void (await this.listen.start(ev.groupId, ev));
      case "cancel":
        return this.cancel(ev.groupId, ev);
      default:
        return;
    }
  }

  // ---------- buttons ----------

  private async onButton(ev: Extract<IncomingEvent, { type: "button" }>): Promise<HandleResult> {
    const parts = ev.data.split(":");
    const head = parts[0];
    const who = { userId: ev.userId, displayName: ev.displayName, username: ev.username };
    switch (head) {
      case "en":
        return this.consent.onEnable(ev.chatId, who, ev.ref);
      case "ls":
        return this.onListenButton(ev.chatId, who, parts[1] ?? "");
      case "in":
        return this.planning.onIntentTap(ev.chatId, who, ev.ref, parts[1] ?? "n", parts[2]);
      case "pn":
        return this.planning.planFromButton(ev.chatId, who, parts[1] ?? "14", parts[2]);
      case "v":
        // v:<plan>:<round>:<idx|x>
        return this.planning.onVote(who, parts[1]!, Number(parts[2]), parts[3] ?? "");
      case "aj":
        return this.planning.onAdjust(who, parts[1]!, parts.slice(2).length ? [parts[2]!, parts.slice(3).join(":")] : [], ev.ref);
      case "fc":
        // fc:<plan>:y|n: the organizer's final yes/no on the winning time
        return this.lock.onConfirm(who, parts[1]!, parts[2] ?? "", ev.ref);
      case "pl":
        return this.postLock.onCant(who, parts[1]!);
      case "pk":
        return this.postLock.onDecision(who, parts[1]!, parts[2] ?? "", ev.ref);
      default:
        return this.onExtraButton(ev, parts);
    }
  }

  /** ls:p (Plan now) and ls:x (Stop listening) on the "I'm listening" message. Anyone can tap either. */
  private async onListenButton(groupId: string, who: { userId: string; displayName: string; username?: string | null }, action: string): Promise<HandleResult> {
    const { ctx } = this;
    if (!this.listen.active(ctx.group(groupId))) return { toast: "I'm not listening right now. Tag me to start." };
    ctx.store.upsertMember(groupId, who.userId, who.displayName, who.username, ctx.nowIso());
    if (action === "p") {
      await this.startPlan(groupId, who, "");
      return { toast: "Finding times…" };
    }
    if (action === "x") {
      await this.listen.stop(groupId, "cancel", who);
      return { toast: "Stopped listening" };
    }
    return { toast: "This button has expired." };
  }

  /** Unknown or retired buttons (e.g. v1's DM confirmations and organizer deadline choices). */
  protected async onExtraButton(_ev: Extract<IncomingEvent, { type: "button" }>, _parts: string[]): Promise<HandleResult> {
    return { toast: "This button has expired." };
  }

  // ---------- extraction & hooks ----------

  async flushGroup(groupId: string): Promise<void> {
    if (this.ctx.pipeline.pendingCount(groupId) === 0) return;
    const { stored } = await this.ctx.pipeline.flush(groupId);
    const changed = stored.filter((s) => s.action !== "skip").map((s) => s.constraint);
    const plan = this.ctx.store.activePlan(groupId);
    if (plan && changed.length) await this.planning.refreshOptions(plan, changed);
  }

  /** Every option was ruled out by the chat: post fresh times, or end like a failed vote. */
  protected async outOfOptions(plan: Plan): Promise<void> {
    if (await this.lock.newRound(plan, "🔄 None of these times work anymore, so here are fresh ones below 👇")) return;
    await this.lock.closeAsFailed(plan, "🔄 None of these times work anymore.");
    await this.ctx.say(plan.groupId, roundFailed(plan, "no_overlap"));
  }

  protected async afterVote(plan: Plan): Promise<void> {
    await this.lock.afterVote(plan);
  }

  /** Periodic work: debounced extraction, expiry, buffer pruning, plan timers. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const { ctx } = this;
      const now = ctx.now();
      for (const g of ctx.pipeline.dueGroups(now)) await this.flushGroup(g);
      const expired = ctx.store.deleteExpiredConstraints(now.toISOString());
      if (expired) ctx.log.debug("constraints.expired", { count: expired });
      ctx.buffer.pruneAll(now);
      if (ctx.session) await this.listen.tick();
      await this.tickPlans();
    } catch (err) {
      this.ctx.log.error("engine.tick_error", { errorName: err instanceof Error ? err.constructor.name : "Error" });
    } finally {
      this.ticking = false;
    }
  }

  protected async tickPlans(): Promise<void> {
    for (const plan of this.ctx.store.listOpenPlans()) {
      if (plan.status === "voting" || plan.status === "awaiting_organizer") await this.lock.tick(plan);
      else if (plan.status === "confirming") await this.lock.tickConfirm(plan);
      else if (plan.status === "locked") await this.tickLocked(plan);
    }
  }

  /** Post-lock timers. */
  protected async tickLocked(plan: Plan): Promise<void> {
    await this.postLock.tick(plan);
  }
}

/** An explicit @mention of a bot (Telegram bot usernames end in "bot"). */
const BOT_TAG = /@\w*bot\b/i;

export type MentionCommand =
  | { kind: "plan"; args: string }
  | { kind: "add"; args: string }
  | { kind: "stop" }
  | null;

/** What a message addressed to the bot asks for: plan, add a time, stop listening, or nothing specific. */
export function mentionCommand(text: string): MentionCommand {
  const plan = mentionPlanArgs(text);
  if (plan !== null) return { kind: "plan", args: plan };
  const rest = text.replace(/@\w*bot\b/gi, " ").trim().replace(/^[,:\s]+/, "");
  const add = /^(?:(?:pls|please|can you|could you)\s+)?(?:add|suggest)\b[\s:,-]*([\s\S]*)$/i.exec(rest);
  if (add) return { kind: "add", args: add[1]!.trim() };
  if (/^(?:(?:pls|please)\s+)?(?:stop|cancel|quit|end)\b(?:\s+listening)?[.!\s]*$/i.test(rest)) return { kind: "stop" };
  return null;
}

/**
 * "@LetsMeetBot plan this weekend must:@sam" → "this weekend must:@sam". Only the bot's own handle
 * is removed (Telegram bot usernames end in "bot"), so must-come @handles survive. Returns null
 * unless the message actually asks for a plan.
 */
export function mentionPlanArgs(text: string): string | null {
  const rest = text.replace(/@\w*bot\b/gi, " ").trim();
  const m = /^(?:(?:hey|hi|pls|please|can you|could you)\s+)?plan\b([\s\S]*)$/i.exec(rest);
  return m ? m[1]!.trim().replace(/^[,:\s]+/, "") : null;
}
