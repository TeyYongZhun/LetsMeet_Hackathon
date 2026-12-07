/**
 * Lock + rounds. Nobody has to make a call:
 *   - a plan locks as soon as the lock rule is met (quorum Yes on one option, incl. must-comes);
 *   - voting closes early once everyone on the roster has voted, or at the deadline, and then
 *     decide() picks the most-voted option if it has enough Yes, else posts fresh times once,
 *     else ends with a "try next week" card anyone can tap;
 *   - one gentle reminder (a group mention of non-voters) goes out halfway through.
 */
import { HOUR, MINUTE } from "../../clock";
import { buildIcs, eventFor, googleCalendarUrl, icsFilename } from "../calendar";
import {
  confirmAnswered,
  confirmExpired,
  confirmMessage,
  confirmReminder,
  groupReminder,
  letter,
  lockMessage,
  roundFailed,
  voteMessage,
  type Person,
  type SlotTally,
} from "../render";
import type { HandleResult, MessageRef } from "../platform";
import { buildRequest } from "../request";
import { pickTop, scoreGrid, sessionConstraints } from "../slots";
import { fmtRange } from "../time";
import type { Plan, RankedSlot, Slot } from "../types";
import { evaluateLock, mostVotesWinner } from "../voting";
import { voteTimers } from "../schedule";
import { EngineCtx, parseRef, refToString } from "./context";
import type { PlanningFlow } from "./planning";

export const MAX_ROUNDS = 2;
/** Nudge the organizer once if the final check is still unanswered after this long. */
export const CONFIRM_REMIND_MS = 3 * HOUR;

interface Who {
  userId: string;
  displayName: string;
  username?: string | null;
}

export type CloseReason = "deadline" | "everyone_voted";

export class LockFlow {
  constructor(
    private readonly ctx: EngineCtx,
    private readonly planning: PlanningFlow,
  ) {}

  private isOpen(plan: Plan) {
    return plan.status === "voting" || plan.status === "awaiting_organizer";
  }

  quorum(plan: Plan): number {
    return this.ctx.quorum(plan);
  }

  // ---------- lock ----------

  /** Called after every vote/adjust: locks as soon as the rule is met, or decides once everyone has voted. */
  async afterVote(plan: Plan): Promise<void> {
    if (!this.isOpen(plan)) return;
    const winner = evaluateLock(this.ctx.tallies(plan), plan.request.mustAttend, this.quorum(plan));
    if (winner) return this.lock(plan, winner, false);
    if (this.everyoneVoted(plan)) await this.decide(plan, "everyone_voted");
  }

  everyoneVoted(plan: Plan): boolean {
    const roster = this.ctx.roster(plan.groupId);
    const voters = this.ctx.voters(plan);
    return roster.length > 0 && roster.every((m) => voters.has(m.userId));
  }

  async lock(plan: Plan, tally: SlotTally, forced: boolean, opts: { confirmed?: boolean } = {}): Promise<void> {
    const { ctx } = this;
    const fresh = ctx.store.getPlan(plan.id);
    if (!fresh) return;
    if (!(this.isOpen(fresh) || (opts.confirmed && fresh.status === "confirming"))) return;
    if (ctx.confirmBeforeLock && !opts.confirmed) return this.askConfirm(fresh, tally, forced);
    const group = ctx.group(plan.groupId)!;
    const slot = tally.slot;
    const nowIso = ctx.nowIso();
    const flags = { ...fresh.flags, lockedAt: nowIso, forced, deadlineHandled: true };
    ctx.store.updatePlan(plan.id, { status: "locked", lockedSlotId: slot.id, flags });
    const locked = ctx.store.getPlan(plan.id)!;

    await ctx.renderVote(locked, {
      lockedSlotId: slot.id,
      note: `🔒 Locked **${letter(slot.idx)}**${forced ? " (most votes)" : ""}. Details below 👇`,
    });
    const event = eventFor(plan.id, slot, ctx.groupTitle(plan.groupId));
    const gcal = googleCalendarUrl(event);
    const ref = await ctx.say(plan.groupId, lockMessage(locked, slot, tally.yes, group.tz, gcal, forced));
    await ctx.platform.sendFile(plan.groupId, {
      filename: icsFilename(ctx.groupTitle(plan.groupId), slot),
      mime: "text/calendar",
      data: new TextEncoder().encode(buildIcs(event)),
      caption: `📎 ${fmtRange(slot.start, slot.end, group.tz)}: tap to add to your calendar`,
    });
    ctx.store.updatePlan(plan.id, { flags: { ...flags, lockMsgRef: refToString(ref) } });
    await ctx.pin(ref);

    const intentAt = fresh.flags.intentAt ?? fresh.createdAt;
    const minutesFromIntent = Math.round((Date.parse(nowIso) - Date.parse(intentAt)) / MINUTE);
    const messagesFromIntent = Math.max(0, group.msgCount - fresh.intentMsgCount);
    ctx.event(plan.groupId, "plan_locked", {
      planId: plan.id,
      round: fresh.round,
      forced,
      yes: tally.yes.length,
      minutesFromIntent,
      messagesFromIntent,
    });
    ctx.trace({
      type: "engine",
      groupId: plan.groupId,
      step: "plan_locked",
      detail: `${letter(slot.idx)} · ${tally.yes.length} Yes${forced ? " · most votes" : ""} · ${minutesFromIntent} min from intent`,
    });
    ctx.log.info("plan.locked", { groupId: plan.groupId, planId: plan.id, round: fresh.round, count: tally.yes.length });
  }

  // ---------- final check ----------

  /** A time won: pin a yes/no question for the organizer instead of locking straight away. */
  private async askConfirm(plan: Plan, tally: SlotTally, forced: boolean): Promise<void> {
    const { ctx } = this;
    const group = ctx.group(plan.groupId)!;
    const organizer = ctx.person(plan.groupId, plan.organizerId);
    const flags = {
      ...plan.flags,
      deadlineHandled: true,
      confirmSlotId: tally.slot.id,
      confirmForced: forced,
      confirmAskedAt: ctx.nowIso(),
      confirmReminded: false,
    };
    ctx.store.updatePlan(plan.id, { status: "confirming", flags });
    await ctx.renderVote(ctx.store.getPlan(plan.id)!, {
      lockedSlotId: null,
      note: `🎯 **${letter(tally.slot.idx)}** won${forced ? " (most votes)" : ""}. Waiting for ${organizer.name} to confirm 👇`,
    });
    const ref = await ctx.say(plan.groupId, confirmMessage(plan.id, tally.slot, tally.yes, organizer, group.tz, forced));
    ctx.store.updatePlan(plan.id, { flags: { ...flags, confirmMsgRef: refToString(ref) } });
    await ctx.pin(ref);
    ctx.event(plan.groupId, "confirm_asked", { planId: plan.id, round: plan.round, forced });
    ctx.trace({ type: "engine", groupId: plan.groupId, step: "confirm_asked", detail: `${letter(tally.slot.idx)} won · asking the organizer` });
  }

  /** fc:<plan>:y|n. The organizer or an admin answers the final check. */
  async onConfirm(who: Who, planId: string, answer: string, ref: MessageRef): Promise<HandleResult> {
    const { ctx } = this;
    const plan = ctx.store.getPlan(planId);
    if (!plan || plan.status !== "confirming") return { toast: "This was already answered." };
    const organizer = ctx.person(plan.groupId, plan.organizerId);
    if (who.userId !== plan.organizerId && !(await ctx.platform.isAdmin(plan.groupId, who.userId))) {
      return { toast: `Only ${organizer.name} (the organizer) or an admin can confirm.` };
    }
    const slot = plan.flags.confirmSlotId ? ctx.store.getSlot(plan.flags.confirmSlotId) : null;
    if (!slot) return { toast: "This was already answered." };
    const tz = ctx.group(plan.groupId)!.tz;
    const msgRef = parseRef(plan.flags.confirmMsgRef) ?? ref;
    await ctx.unpin(msgRef);
    if (answer === "y") {
      await ctx.platform.edit(msgRef, confirmAnswered(slot, tz, who.displayName, true));
      const tally = ctx.tallies(plan).find((t) => t.slot.id === slot.id) ?? { slot, yes: [], cant: 0 };
      await this.lock(plan, tally, Boolean(plan.flags.confirmForced), { confirmed: true });
      return { toast: "Locked 🔒" };
    }
    await ctx.platform.edit(msgRef, confirmAnswered(slot, tz, who.displayName, false));
    ctx.event(plan.groupId, "confirm_declined", { planId: plan.id, round: plan.round });
    ctx.store.updatePlan(plan.id, { status: "voting" });
    const reopened = ctx.store.getPlan(plan.id)!;
    if (await this.newRound(reopened, "❌ Not that one. Fresh times below 👇")) return { toast: "OK, finding other times" };
    await this.closeAsFailed(reopened, "❌ No time was confirmed.");
    await ctx.say(plan.groupId, roundFailed(reopened, "no_overlap"));
    return { toast: "OK" };
  }

  /** One reminder for an unanswered final check; it expires an hour before the time itself. */
  async tickConfirm(plan: Plan): Promise<void> {
    const { ctx } = this;
    if (plan.status !== "confirming") return;
    const slot = plan.flags.confirmSlotId ? ctx.store.getSlot(plan.flags.confirmSlotId) : null;
    if (!slot) return;
    const now = ctx.now().getTime();
    if (now >= Date.parse(slot.start) - HOUR) {
      const ref = parseRef(plan.flags.confirmMsgRef);
      await ctx.unpin(ref);
      if (ref) await ctx.platform.edit(ref, confirmExpired(slot, ctx.group(plan.groupId)!.tz));
      await this.closeAsFailed(plan, "⌛ The winning time wasn't confirmed in time.");
      await ctx.say(plan.groupId, roundFailed(plan, "no_overlap"));
      return;
    }
    const asked = Date.parse(plan.flags.confirmAskedAt ?? plan.roundStartedAt);
    if (!plan.flags.confirmReminded && now >= asked + CONFIRM_REMIND_MS) {
      ctx.store.updatePlan(plan.id, { flags: { ...plan.flags, confirmReminded: true } });
      await ctx.say(plan.groupId, confirmReminder(ctx.person(plan.groupId, plan.organizerId)));
    }
  }

  // ---------- timers ----------

  async tick(plan: Plan): Promise<void> {
    if (!this.isOpen(plan)) return;
    // Legacy v1 plans waiting on an organizer DM: decide them now.
    if (plan.status === "awaiting_organizer") return this.decide(plan, "deadline");
    const now = this.ctx.nowIso();
    const t = voteTimers(plan);
    if (now >= t.deadline) return this.decide(plan, "deadline");
    if (now >= t.reminder && !plan.flags.reminded) await this.remind(plan);
  }

  nonVoters(plan: Plan): Person[] {
    const voted = this.ctx.voters(plan);
    return this.ctx
      .roster(plan.groupId)
      .filter((m) => !voted.has(m.userId) && !m.optedOut)
      .map((m) => ({ userId: m.userId, name: m.displayName }));
  }

  /** One group nudge that mentions only the people who haven't voted yet. */
  async remind(plan: Plan): Promise<void> {
    const { ctx } = this;
    ctx.store.updatePlan(plan.id, { flags: { ...plan.flags, reminded: true } });
    const pending = this.nonVoters(plan);
    if (pending.length === 0) return;
    const group = ctx.group(plan.groupId)!;
    await ctx.say(plan.groupId, groupReminder(pending, plan.deadline, group.tz));
    ctx.event(plan.groupId, "reminder_sent", { planId: plan.id, round: plan.round, count: pending.length });
    ctx.trace({ type: "engine", groupId: plan.groupId, step: "reminder", detail: `reminder → ${pending.length} non-voter(s) mentioned in the group` });
  }

  // ---------- closing ----------

  /**
   * Voting is over (deadline, or everyone voted) and the lock rule wasn't met:
   *   1. the most-voted option locks if it has at least minimumYes(quorum) Yes and every must-come;
   *   2. otherwise round 1 gets fresh times automatically (if anyone voted at all);
   *   3. otherwise the plan ends with a "try next week" card anyone can tap.
   */
  async decide(plan: Plan, why: CloseReason): Promise<void> {
    const { ctx } = this;
    const fresh = ctx.store.getPlan(plan.id);
    if (!fresh || !this.isOpen(fresh)) return;
    // Legacy "awaiting_organizer" plans already carry deadlineHandled; they still need a decision.
    if (fresh.flags.deadlineHandled && fresh.status === "voting") return;
    ctx.store.updatePlan(plan.id, { flags: { ...fresh.flags, deadlineHandled: true } });
    const tallies = ctx.tallies(fresh);
    const quorum = this.quorum(fresh);
    const anyVote = ctx.voters(fresh).size > 0;

    const rule = evaluateLock(tallies, fresh.request.mustAttend, quorum);
    const most = rule ? null : mostVotesWinner(tallies, fresh.request.mustAttend, quorum);
    const outcome = rule ? "locked" : most ? "most_votes" : fresh.round < MAX_ROUNDS && anyVote ? "new_round" : "failed";
    ctx.event(plan.groupId, "voting_closed", { planId: plan.id, round: fresh.round, why, outcome });
    ctx.trace({
      type: "engine",
      groupId: plan.groupId,
      step: why === "deadline" ? "deadline" : "early_close",
      detail: `${why === "deadline" ? "deadline" : "everyone voted"} → ${outcome.replace("_", " ")}`,
    });

    if (rule) return this.lock(fresh, rule, false);
    if (most) return this.lock(fresh, most, true);
    if (outcome === "new_round" && (await this.newRound(fresh))) return;
    await this.closeAsFailed(ctx.store.getPlan(plan.id)!, "⏰ Voting closed without a time. See below 👇");
    await ctx.say(plan.groupId, roundFailed(fresh, anyVote ? "no_overlap" : "no_votes"));
  }

  async closeAsFailed(plan: Plan, note: string) {
    const { ctx } = this;
    await ctx.renderVote(plan, { lockedSlotId: null, note });
    ctx.store.updatePlan(plan.id, { status: "failed", flags: { ...plan.flags, deadlineHandled: true } });
    ctx.event(plan.groupId, "plan_failed", { planId: plan.id, round: plan.round });
  }

  /** Same plan, next round: re-scores with everyone's "None work" votes and avoids repeating options. */
  async newRound(plan: Plan, note = "🔁 Not enough overlap, so here are fresh times below 👇"): Promise<boolean> {
    const { ctx } = this;
    await this.planning.flush(plan.groupId);
    const group = ctx.group(plan.groupId)!;
    const request = { ...plan.request };
    // A range that has (partly) passed is re-anchored at "now" with the same span.
    if (Date.parse(request.rangeEnd) <= ctx.now().getTime() + HOUR) {
      Object.assign(request, buildRequest(null, ctx.now(), group.tz, group.settings, {
        durationMin: request.durationMin,
        mustAttend: request.mustAttend,
        targetHeadcount: request.targetHeadcount,
      }));
    }
    const prevSlots = ctx.store.listSlots(plan.id, plan.round);
    const prev = new Set(prevSlots.map((s) => s.start));
    const overlapsPrev = (g: { start: string; end: string }) => prevSlots.some((p) => g.start < p.end && p.start < g.end);
    const nowIso = ctx.nowIso();
    const roster = ctx.roster(plan.groupId);
    const inputs = {
      members: roster.map((m) => ({ userId: m.userId, optedOut: m.optedOut })),
      constraints: sessionConstraints(request, ctx.store.listConstraints(plan.groupId).filter((c) => c.expiresAt > nowIso)),
      request,
      settings: group.settings,
      tz: group.tz,
      now: ctx.now(),
    };
    const grid = scoreGrid(inputs);
    // Prefer genuinely different times; fall back to shifted ones, then to anything.
    let slots: RankedSlot[] = pickTop(grid.filter((g) => !overlapsPrev(g)));
    if (slots.length === 0) slots = pickTop(grid.filter((g) => !prev.has(g.start)));
    if (slots.length === 0) slots = pickTop(grid);
    if (slots.length === 0) return false;

    await ctx.renderVote(plan, { lockedSlotId: null, note });
    const round = plan.round + 1;
    ctx.store.insertSlots(
      plan.id,
      round,
      slots.map((s, i) => ({ idx: i, start: s.start, end: s.end, score: s.score, label: s.label })),
    );
    ctx.store.updatePlan(plan.id, {
      request,
      round,
      status: "voting",
      roundStartedAt: nowIso,
      deadline: this.planning.computeDeadline(slots, group.settings.deadlineHours),
      flags: { intentAt: plan.flags.intentAt, rosterAtStart: roster.length },
    });
    const fresh = ctx.store.getPlan(plan.id)!;
    const ref = await ctx.say(plan.groupId, voteMessage(ctx.voteView(fresh)));
    ctx.store.updatePlan(plan.id, { voteMsgRef: refToString(ref) });
    ctx.event(plan.groupId, "plan_round", { planId: plan.id, round });
    ctx.trace({ type: "engine", groupId: plan.groupId, step: "new_round", detail: `round ${round} · ${slots.length} new options` });
    return true;
  }

  slotFor(plan: Plan): Slot | null {
    return plan.lockedSlotId ? this.ctx.store.getSlot(plan.lockedSlotId) : null;
  }
}
