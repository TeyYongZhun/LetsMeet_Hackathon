/**
 * After the lock: the 24h- and 1h-before reminders, the "I can't make it" toggle, and (only when a
 * drop-out leaves too few people) a group prompt where the organizer picks Keep / Find a new time.
 */
import type { HandleResult, MessageRef } from "../platform";
import { dropoutPrompt, lockMessage, preEventReminder, soonReminder } from "../render";
import { googleCalendarUrl, eventFor } from "../calendar";
import { preEventAt, soonAt } from "../schedule";
import type { Plan, Slot } from "../types";
import { minimumYes } from "../voting";
import { EngineCtx, parseRef } from "./context";
import type { LockFlow } from "./lock";

interface Who {
  userId: string;
  displayName: string;
  username?: string | null;
}

export class PostLockFlow {
  constructor(
    private readonly ctx: EngineCtx,
    private readonly lock: LockFlow,
  ) {}

  async tick(plan: Plan): Promise<void> {
    if (plan.status !== "locked") return;
    if (plan.flags.preEventReminded && plan.flags.soonReminded) return;
    const slot = this.lock.slotFor(plan);
    if (!slot) return;
    const now = this.ctx.nowIso();
    const group = this.ctx.group(plan.groupId)!;
    let flags = plan.flags;
    const soon = soonAt(slot.start);

    const dayBefore = preEventAt(slot.start);
    if (!flags.preEventReminded && now >= dayBefore) {
      flags = { ...flags, preEventReminded: true };
      this.ctx.store.updatePlan(plan.id, { flags });
      // Locked less than 24h ahead, or already within the last hour: no "tomorrow" reminder.
      if (now < soon && !(flags.lockedAt && flags.lockedAt >= dayBefore)) {
        await this.ctx.say(plan.groupId, preEventReminder(plan, slot, group.tz));
        this.ctx.event(plan.groupId, "reminder_check", { planId: plan.id, stillOn: true });
        this.ctx.trace({ type: "engine", groupId: plan.groupId, step: "pre_event", detail: "24h-before reminder · plan still on" });
      }
    }

    if (!flags.soonReminded && now >= soon) {
      flags = { ...flags, soonReminded: true };
      this.ctx.store.updatePlan(plan.id, { flags });
      // Already started, or locked within the last hour: no "in 1 hour" reminder.
      if (now < slot.start && !(flags.lockedAt && flags.lockedAt >= soon)) {
        await this.ctx.say(plan.groupId, soonReminder(plan, slot, group.tz));
        this.ctx.trace({ type: "engine", groupId: plan.groupId, step: "soon", detail: "1h-before reminder" });
      }
    }
  }

  private async refreshLockCard(plan: Plan, slot: Slot) {
    const { ctx } = this;
    const lockRef = parseRef(plan.flags.lockMsgRef);
    if (!lockRef) return;
    const group = ctx.group(plan.groupId)!;
    const tally = ctx.tallies(plan).find((t) => t.slot.id === slot.id)!;
    const gcal = googleCalendarUrl(eventFor(plan.id, slot, ctx.groupTitle(plan.groupId)));
    await ctx.platform.edit(lockRef, lockMessage(plan, slot, tally.yes, group.tz, gcal, Boolean(plan.flags.forced)));
  }

  /** pl:<plan>:cant from the lock card or the 24h reminder. Tapping again means "I'm back in". */
  async onCant(who: Who, planId: string): Promise<HandleResult> {
    const { ctx } = this;
    const plan = ctx.store.getPlan(planId);
    if (!plan || plan.status !== "locked") return { toast: "This plan isn't locked anymore." };
    const slot = this.lock.slotFor(plan);
    if (!slot) return { toast: "This plan isn't locked anymore." };
    if (ctx.nowIso() >= slot.end) return { toast: "That one's already over!" };
    const now = ctx.nowIso();
    const member = ctx.store.upsertMember(plan.groupId, who.userId, who.displayName, who.username, now);
    const prev = ctx.store.getVote(slot.id, who.userId);

    if (prev?.value === "cant") {
      ctx.store.upsertVote(slot.id, who.userId, "yes", now);
      ctx.unmarkCant(plan.groupId, who.userId, slot);
      ctx.event(plan.groupId, "dropout_undone", { planId: plan.id });
      ctx.trace({ type: "engine", groupId: plan.groupId, step: "back_in", detail: "someone is back in" });
      await this.refreshLockCard(plan, slot);
      return { toast: "🎉 You're back in!" };
    }

    ctx.store.upsertVote(slot.id, who.userId, "cant", now);
    ctx.markCant(plan.groupId, who.userId, slot, member.optedOut);
    const tally = ctx.tallies(plan).find((t) => t.slot.id === slot.id)!;
    const min = minimumYes(this.lock.quorum(plan));
    const mustDropped = plan.request.mustAttend.includes(who.userId);
    const broke = mustDropped || tally.yes.length < min;
    ctx.event(plan.groupId, "dropout", { planId: plan.id, broke });
    ctx.trace({
      type: "engine",
      groupId: plan.groupId,
      step: "dropout",
      detail: broke ? `only ${tally.yes.length} left (min ${min}) → asking the organizer in the group` : `still ${tally.yes.length} in (min ${min}), plan holds`,
    });
    await this.refreshLockCard(plan, slot);

    if (broke && !plan.flags.dropAlerted) {
      ctx.store.updatePlan(plan.id, { flags: { ...plan.flags, dropAlerted: true } });
      await ctx.say(plan.groupId, dropoutPrompt(ctx.person(plan.groupId, plan.organizerId), tally.yes.length, mustDropped, plan));
    }
    return { toast: "Got it, thanks for the heads-up 🙏 Tap again if you can make it after all." };
  }

  /** pk:<plan>:keep | pk:<plan>:re (organizer only). */
  async onDecision(who: Who, planId: string, action: string, ref: MessageRef): Promise<HandleResult> {
    const { ctx } = this;
    const plan = ctx.store.getPlan(planId);
    if (!plan || plan.status !== "locked") return { toast: "Already handled." };
    if (who.userId !== plan.organizerId) {
      return { toast: `Only ${ctx.person(plan.groupId, plan.organizerId).name} (the organizer) can decide.` };
    }
    if (action === "keep") {
      ctx.store.updatePlan(plan.id, { flags: { ...plan.flags, dropAlerted: false } });
      ctx.event(plan.groupId, "lock_kept", { planId: plan.id });
      ctx.trace({ type: "engine", groupId: plan.groupId, step: "kept", detail: "organizer kept the plan" });
      await ctx.platform.edit(ref, { kind: "dropout", text: `👍 ${who.displayName} is keeping the plan. Have fun!` });
      return { toast: "Plan kept 👍" };
    }
    if (action === "re") {
      ctx.event(plan.groupId, "lock_broken", { planId: plan.id });
      const lockRef = parseRef(plan.flags.lockMsgRef);
      if (lockRef) await ctx.platform.edit(lockRef, { kind: "lock", text: "🔁 This plan is being rescheduled. Fresh times below 👇" });
      ctx.store.updatePlan(plan.id, { status: "voting", lockedSlotId: null });
      const ok = await this.lock.newRound(ctx.store.getPlan(plan.id)!, "🔁 Rescheduling: fresh times below 👇");
      if (!ok) {
        ctx.store.updatePlan(plan.id, { status: "failed" });
        await ctx.say(plan.groupId, { kind: "info", text: "😕 I couldn't find another time in that range. Try /plan next week." });
      }
      await ctx.platform.edit(ref, { kind: "dropout", text: ok ? "🔁 Finding a new time. Vote below 👇" : "😕 No other times fit. Try /plan next week." });
      return { toast: ok ? "Rescheduling 🔁" : "No other times fit" };
    }
    return { toast: "This button has expired." };
  }
}
