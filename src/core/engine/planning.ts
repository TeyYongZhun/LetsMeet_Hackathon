import { HOUR } from "../../clock";
import { mention, type HandleResult, type MessageRef } from "../platform";
import {
  CODE_RANGES,
  intentAccepted,
  intentDeclined,
  intentPrompt,
  letter,
  MAX_OPTIONS,
  noSlotsMessage,
  noTimesHeard,
  noneToast,
  optionsPanel,
  optionsSummary,
  optionsUpdated,
  pickToast,
  timeAdded,
  timesChanged,
  voteMessage,
  type OptionChange,
} from "../render";
import { buildRequest, parsePlanArgs, RANGE_LABEL } from "../request";
import { chatLabel, FREE_THRESHOLD, generateSlots, hasStatedTimes, noInfo, personAvailability, pickTop, scoreAt, scoreGrid, sessionConstraints, slotLabel, TIGHT_THRESHOLD, type SlotInputs } from "../slots";
import { fmtDay, fmtLocal, fmtRange, toLocal } from "../time";
import type { TimeEdit } from "../timeEdit";
import type { Constraint, Group, Plan, PlanRequest, RangeHint, RankedSlot } from "../types";
import { DateTime } from "luxon";
import { EngineCtx, parseRef, refToString } from "./context";

export const INTENT_COOLDOWN_MS = 6 * HOUR;
export const INTENT_MIN_CONFIDENCE = 0.6;
/** An unvoted option is swapped once a new time scores this much higher (about one person saying it works for them). */
export const SWAP_MARGIN = 0.25;

interface Who {
  userId: string;
  displayName: string;
  username?: string | null;
}

export interface PlanningHooks {
  /** Flush pending extraction before computing slots. */
  flushGroup(groupId: string): Promise<void>;
  /** Lock / early-close evaluation after a vote or a lock-rule change. */
  afterVote(plan: Plan): Promise<void>;
  /** Every option on the card was ruled out by the chat and nothing could replace them. */
  outOfOptions(plan: Plan): Promise<void>;
}

function isOpen(plan: Plan | null): plan is Plan {
  return Boolean(plan && (plan.status === "voting" || plan.status === "awaiting_organizer"));
}

/** Intent prompt, plan creation, the vote message, voting, the organizer's options and cancelling. */
export class PlanningFlow {
  constructor(
    private readonly ctx: EngineCtx,
    private readonly hooks: PlanningHooks,
  ) {}

  // ---------- intent ----------

  async maybeIntent(group: Group, msg: { messageId: string; text: string; at: string }) {
    const { ctx } = this;
    if (ctx.store.activePlan(group.id)) return;
    const now = ctx.now();
    if (group.lastIntentPromptAt && now.getTime() - Date.parse(group.lastIntentPromptAt) < INTENT_COOLDOWN_MS) {
      ctx.trace({ type: "engine", groupId: group.id, step: "intent_rate_limited" });
      return;
    }
    const local = toLocal(msg.at, group.tz);
    const llm = ctx.llm;
    ctx.trace({ type: "llm_call", groupId: group.id, purpose: "intent", size: 1, model: llm.model });
    const t0 = Date.now();
    let item;
    try {
      const res = await llm.classifyIntent({
        messages: [{ ref: "m1", author: "u1", localTime: fmtLocal(local), weekday: local.toFormat("cccc"), text: msg.text }],
      });
      item = res.items.find((i) => i.ref === "m1");
    } catch (err) {
      const name = err instanceof Error ? err.constructor.name : "Error";
      ctx.log.warn("llm.intent_failed", { groupId: group.id, errorName: name });
      ctx.trace({ type: "llm_error", groupId: group.id, purpose: "intent", errorName: name });
      return;
    }
    ctx.trace({ type: "llm_done", groupId: group.id, purpose: "intent", ms: Date.now() - t0, returned: item ? 1 : 0 });
    ctx.trace({
      type: "intent",
      groupId: group.id,
      messageId: msg.messageId,
      isIntent: Boolean(item?.is_hangout_intent),
      confidence: item?.confidence ?? 0,
      rangeHint: item?.range_hint ?? null,
    });
    if (!item?.is_hangout_intent || item.confidence < INTENT_MIN_CONFIDENCE) return;
    // Re-check: another message may have triggered a prompt while we waited on the LLM.
    const fresh = ctx.group(group.id)!;
    if (fresh.lastIntentPromptAt && ctx.now().getTime() - Date.parse(fresh.lastIntentPromptAt) < INTENT_COOLDOWN_MS) return;
    ctx.store.updateGroup(group.id, { lastIntentPromptAt: ctx.nowIso() });
    ctx.event(group.id, "intent_prompt", { msgCount: fresh.msgCount });
    await ctx.say(group.id, intentPrompt(item.range_hint ?? null));
  }

  /** in:y:<range> | in:n. The tap that says yes also picks the dates. */
  async onIntentTap(groupId: string, who: Who, ref: MessageRef, answer: string, code: string | undefined): Promise<HandleResult> {
    const { ctx } = this;
    if (ctx.store.activePlan(groupId)) {
      await ctx.platform.edit(ref, { kind: "intent_prompt", text: "🗳 There's already a vote going. See above!" });
      return { toast: "Already planning!" };
    }
    if (answer === "n") {
      ctx.event(groupId, "intent_declined");
      await ctx.platform.edit(ref, intentDeclined());
      return { toast: "OK!" };
    }
    ctx.store.upsertMember(groupId, who.userId, who.displayName, who.username, ctx.nowIso());
    ctx.event(groupId, "intent_accepted");
    const hint = (code && CODE_RANGES[code]) || null;
    await ctx.platform.edit(ref, intentAccepted({ userId: who.userId, name: who.displayName }, hint));
    const intentAt = ctx.group(groupId)?.lastIntentPromptAt ?? undefined;
    await this.createPlan(groupId, who.userId, hint, {}, { intentAt });
    return { toast: "You're the organizer 🎯" };
  }

  // ---------- /plan ----------

  async planCommand(groupId: string, who: Who, args: string, opts: { fromChat?: boolean; chatSince?: string } = {}): Promise<Plan | null> {
    const { ctx } = this;
    if (ctx.store.activePlan(groupId)) {
      await ctx.say(groupId, { kind: "info", text: "🗳 There's already a vote going. Scroll up to vote!" });
      return null;
    }
    const parsed = parsePlanArgs(args, ctx.roster(groupId));
    if (parsed.unknownMust.length) {
      await ctx.say(groupId, {
        kind: "info",
        text: `🤔 I don't know ${parsed.unknownMust.join(", ")} yet (they need to have said something here). Planning without them as must-come.`,
      });
    }
    return this.createPlan(groupId, who.userId, parsed.rangeHint, {
      ...(parsed.durationMin ? { durationMin: parsed.durationMin } : {}),
      mustAttend: parsed.mustAttend,
      targetHeadcount: parsed.targetHeadcount,
      ...(opts.fromChat ? { fromChat: true, ...(opts.chatSince ? { chatSince: opts.chatSince } : {}) } : {}),
    });
  }

  // ---------- adding a time ----------

  /**
   * "@bot add Sat 3pm" (or a reply to the vote card): adds that time to the open vote as a new
   * option, picked by the person who suggested it. The model only reads the time; code checks it.
   */
  async addTime(groupId: string, who: Who & { messageId: string; at: string }, text: string): Promise<void> {
    const { ctx } = this;
    const say = (t: string) => ctx.say(groupId, { kind: "info", text: t });
    const plan = ctx.store.activePlan(groupId);
    if (!plan) return void (await say("There's no vote open right now. Type /plan to start one."));
    if (plan.status !== "voting") return void (await say("Voting's done for this one, so I can't add times now."));
    const now = ctx.nowIso();
    const member = ctx.store.upsertMember(groupId, who.userId, who.displayName, who.username, now);
    if (member.optedOut) return void (await say("You've opted out here, so I don't read your messages."));
    if (!text.trim()) return void (await say("Which time? For example: “add Sat 3pm”."));
    let slots = ctx.store.listSlots(plan.id, plan.round);
    if (slots.length >= MAX_OPTIONS) {
      return void (await say(`The card is full (${MAX_OPTIONS} times). Pick from those, or tap 😕 None work.`));
    }
    const group = ctx.group(groupId)!;
    const tz = group.tz;
    // Phrased as the author's own preference, so the extractor (and its validator) treat it as one.
    const { stored } = await ctx.pipeline.extractOne(groupId, {
      messageId: who.messageId,
      userId: who.userId,
      at: who.at,
      text: `${text.slice(0, 120)} works for me`,
    });
    const c = stored.map((x) => x.constraint).find((k) => k.kind === "prefer" && k.start && k.end && !k.recurrence);
    if (!c) return void (await say("🤔 I couldn't tell which time you mean. Try something like “add Sat 3pm”."));
    if (Date.parse(c.end!) - Date.parse(c.start!) >= 12 * HOUR) {
      return void (await say(`🤔 What time on ${fmtDay(toLocal(c.start!, tz))}? Try something like “add Sat 3pm”.`));
    }
    const start = new Date(c.start!);
    if (start.getTime() <= ctx.now().getTime()) return void (await say("That time has already passed 🙂"));
    const startIso = start.toISOString();
    const endIso = new Date(start.getTime() + plan.request.durationMin * 60_000).toISOString();
    const same = slots.find((s) => Date.parse(s.start) === start.getTime());
    if (same) return void (await say(`👍 That's already option **${letter(same.idx)}**. Tap it on the card above.`));

    const used = new Set(slots.map((s) => s.idx));
    const idx = [...Array(MAX_OPTIONS).keys()].find((i) => !used.has(i))!;
    const scored = scoreAt(this.slotInputs(group, plan.request), startIso, endIso);
    const label = plan.request.fromChat && plan.round === 1 ? chatLabel(scored) : slotLabel(scored);
    ctx.store.insertSlots(plan.id, plan.round, [{ idx, start: startIso, end: endIso, score: scored.score, label }]);
    slots = ctx.store.listSlots(plan.id, plan.round);
    const slot = slots.find((s) => s.idx === idx)!;
    ctx.store.upsertVote(slot.id, who.userId, "yes", now);
    ctx.unmarkCant(groupId, who.userId, slot);
    // An earlier option may need an earlier close; never later than already promised.
    const deadline = new Date(Math.max(ctx.now().getTime() + HOUR, Math.min(Date.parse(plan.deadline), start.getTime() - HOUR))).toISOString();
    ctx.store.updatePlan(plan.id, { deadline });
    const fresh = ctx.store.getPlan(plan.id)!;
    await ctx.say(groupId, timeAdded(letter(idx), fmtRange(startIso, endIso, tz), { userId: who.userId, name: who.displayName }));
    await ctx.repostVote(fresh);
    ctx.event(groupId, "time_added", { planId: plan.id, round: plan.round });
    ctx.trace({ type: "engine", groupId, step: "time_added", detail: `${letter(idx)} added from a request` });
    await this.hooks.afterVote(fresh);
  }

  // ---------- changing a time ----------

  /**
   * A reply to the vote card like "we start 7pm" (moves A, or the option named) or "3 hours"
   * (every option gets that length). Letters stay. A moved option's votes are cleared, except the
   * asker's, who picks it; a new length keeps the votes.
   */
  async editTimes(groupId: string, who: Who & { messageId: string; at: string }, edit: TimeEdit): Promise<void> {
    const { ctx } = this;
    const say = (t: string) => ctx.say(groupId, { kind: "info", text: t });
    const plan = ctx.store.activePlan(groupId);
    if (!plan) return void (await say("There's no vote open right now."));
    if (plan.status !== "voting") return void (await say("Voting's done for this one, so I can't change the times now."));
    const now = ctx.nowIso();
    const member = ctx.store.upsertMember(groupId, who.userId, who.displayName, who.username, now);
    if (member.optedOut) return void (await say("You've opted out here, so I don't read your messages."));
    const group = ctx.group(groupId)!;
    const tz = group.tz;
    const slots = ctx.store.listSlots(plan.id, plan.round);
    if (!slots.length) return;
    const durationMin = edit.durationMin ?? plan.request.durationMin;
    const request: PlanRequest = { ...plan.request, durationMin };

    // Which option moves, and to when.
    let moved: { slot: (typeof slots)[number]; start: Date } | null = null;
    if (edit.hour !== undefined || edit.day) {
      const target = edit.letter ? slots.find((s) => letter(s.idx) === edit.letter) : slots.find((s) => s.idx === 0) ?? slots[0];
      if (!target) return void (await say(`There's no option **${edit.letter}** on the card.`));
      const old = toLocal(target.start, tz);
      const day = edit.day ?? old.startOf("day");
      const local = day.set({ hour: edit.hour ?? old.hour, minute: edit.hour !== undefined ? edit.minute ?? 0 : old.minute, second: 0, millisecond: 0 });
      const start = local.toJSDate();
      if (start.getTime() <= ctx.now().getTime()) return void (await say("That time has already passed 🙂"));
      const same = slots.find((s) => s.id !== target.id && Date.parse(s.start) === start.getTime());
      if (same) return void (await say(`👍 That's already option **${letter(same.idx)}**. Tap it on the card above.`));
      if (start.getTime() !== Date.parse(target.start)) moved = { slot: target, start };
    }
    const lengthChanged = durationMin !== plan.request.durationMin;
    if (!moved && !lengthChanged) {
      return void (await say(`👍 That's already how the card has it.`));
    }

    const inputs = this.slotInputs(group, request);
    let othersReset = false;
    for (const s of slots) {
      const isMoved = moved?.slot.id === s.id;
      if (!isMoved && !lengthChanged) continue;
      const startIso = isMoved ? moved!.start.toISOString() : s.start;
      const endIso = new Date(Date.parse(startIso) + durationMin * 60_000).toISOString();
      if (isMoved) {
        // A new time is a new question: earlier answers (and "None work" notes) about it no longer apply.
        for (const v of ctx.store.listVotes([s.id])) {
          if (v.userId !== who.userId) othersReset = othersReset || v.value === "yes";
          ctx.store.deleteVote(s.id, v.userId);
          ctx.unmarkCant(groupId, v.userId, s);
        }
      } else {
        // Same start, new length: a "None work" note follows the option's new hours.
        for (const c of ctx.store.listConstraints(groupId).filter((k) => k.sourceMessageId === `vote:${s.id}`)) {
          ctx.store.updateConstraint(c.id, { start: startIso, end: endIso });
        }
      }
      const scored = scoreAt(inputs, startIso, endIso);
      const label = request.fromChat && plan.round === 1 ? chatLabel(scored) : slotLabel(scored);
      ctx.store.updateSlot(s.id, { start: startIso, end: endIso, score: scored.score, label });
    }
    if (moved) {
      const slot = ctx.store.getSlot(moved.slot.id)!;
      ctx.store.upsertVote(slot.id, who.userId, "yes", now);
      ctx.unmarkCant(groupId, who.userId, slot);
    }
    const fresh = ctx.store.listSlots(plan.id, plan.round);
    // An earlier time may need an earlier close; never later than already promised.
    const first = Math.min(...fresh.map((s) => Date.parse(s.start)));
    const deadline = new Date(Math.max(ctx.now().getTime() + HOUR, Math.min(Date.parse(plan.deadline), first - HOUR))).toISOString();
    ctx.store.updatePlan(plan.id, { request, deadline });
    const updated = ctx.store.getPlan(plan.id)!;
    const when = (s: (typeof fresh)[number]) => fmtRange(s.start, s.end, tz);
    const movedSlot = moved ? fresh.find((s) => s.id === moved!.slot.id)! : null;
    await ctx.say(
      groupId,
      timesChanged({ userId: who.userId, name: who.displayName }, {
        ...(movedSlot ? { moved: { L: letter(movedSlot.idx), when: when(movedSlot), othersReset } } : {}),
        ...(lengthChanged ? { durationMin, all: fresh.map((s) => ({ L: letter(s.idx), when: when(s) })) } : {}),
      }),
    );
    await ctx.repostVote(updated);
    ctx.event(groupId, "times_changed", { planId: plan.id, round: plan.round, moved: Boolean(moved), length: lengthChanged });
    ctx.trace({ type: "engine", groupId, step: "times_changed", detail: `${moved ? `${letter(moved.slot.idx)} moved` : ""}${moved && lengthChanged ? " · " : ""}${lengthChanged ? `length ${durationMin}m` : ""}` });
    if (moved) await this.hooks.afterVote(updated);
  }

  /** pn:<range>[:<fromPlanId>]: anyone can start the next try; settings carry over from the old plan. */
  async planFromButton(groupId: string, who: Who, code: string, fromPlanId?: string): Promise<HandleResult> {
    const { ctx } = this;
    if (ctx.store.activePlan(groupId)) return { toast: "There's already a vote going!" };
    ctx.store.upsertMember(groupId, who.userId, who.displayName, who.username, ctx.nowIso());
    const from = fromPlanId ? ctx.store.getPlan(fromPlanId) : null;
    const carry: Partial<PlanRequest> =
      from && from.groupId === groupId
        ? { durationMin: from.request.durationMin, mustAttend: from.request.mustAttend, targetHeadcount: from.request.targetHeadcount }
        : {};
    await this.createPlan(groupId, who.userId, CODE_RANGES[code] ?? null, carry);
    return { toast: "Finding times…" };
  }

  slotInputs(group: Group, request: PlanRequest): SlotInputs {
    const { ctx } = this;
    const nowIso = ctx.nowIso();
    return {
      members: ctx.roster(group.id).map((m) => ({ userId: m.userId, optedOut: m.optedOut })),
      constraints: sessionConstraints(request, ctx.store.listConstraints(group.id).filter((c) => c.expiresAt > nowIso)),
      request,
      settings: group.settings,
      tz: group.tz,
      now: ctx.now(),
    };
  }

  computeSlots(group: Group, request: PlanRequest): RankedSlot[] {
    return generateSlots(this.slotInputs(group, request));
  }

  // ---------- live updates while voting ----------

  /**
   * New availability came in from the chat while a vote is open. Keeps the card in step with it:
   *   1. someone who now says they can't do a time they had picked loses that pick;
   *   2. an option that can no longer work (a must-come is busy, or too few people can make it
   *      to ever reach the lock number) is swapped for the best new time, or dropped if none fits;
   *   3. an option nobody has voted for yet is swapped when a time that more people can make
   *      shows up (e.g. "how about Thu 8pm?" → "free Thu after 8pm" from several people);
   *   4. every label is re-scored. The group sees times and counts only, never who or why.
   */
  async refreshOptions(plan: Plan, changed: Constraint[]): Promise<void> {
    const { ctx } = this;
    if (plan.status !== "voting" || plan.flags.deadlineHandled || changed.length === 0) return;
    const group = ctx.group(plan.groupId);
    if (!group) return;
    let slots = ctx.store.listSlots(plan.id, plan.round);
    if (slots.length === 0) return;
    const inputs = this.slotInputs(group, plan.request);
    const tz = group.tz;
    const when = (s: { start: string; end: string }) => fmtRange(s.start, s.end, tz);

    // 1. "Actually I can't do Sunday" from someone who picked Sunday takes their pick back.
    let retracted = 0;
    for (const c of changed) {
      if (c.kind !== "busy") continue;
      for (const s of slots) {
        if (ctx.store.getVote(s.id, c.userId)?.value !== "yes") continue;
        const cand = { start: DateTime.fromISO(s.start, { zone: tz }), end: DateTime.fromISO(s.end, { zone: tz }) };
        const p = personAvailability({ userId: c.userId, optedOut: false }, [c], cand, group.settings);
        if (p.reason === "inferred_busy" && p.p < TIGHT_THRESHOLD) {
          ctx.store.deleteVote(s.id, c.userId);
          retracted++;
        }
      }
    }

    // 2. Which options can still work?
    const quorum = ctx.quorum(plan);
    const must = plan.request.mustAttend;
    const yesBy = new Map(ctx.tallies(plan).map((t) => [t.slot.id, new Set(t.yes.map((p) => p.userId))]));
    const assess = slots.map((s) => {
      const scored = scoreAt(inputs, s.start, s.end);
      const yes = yesBy.get(s.id) ?? new Set<string>();
      const pOf = (u: string) => scored.people.find((p) => p.userId === u)?.p ?? inputs.settings.priorNoData;
      const canCome = scored.people.filter((p) => yes.has(p.userId) || p.p >= FREE_THRESHOLD).length;
      const dead =
        Date.parse(s.start) <= ctx.now().getTime() ||
        scored.hardFail ||
        must.some((u) => !yes.has(u) && pOf(u) < TIGHT_THRESHOLD) ||
        canCome < Math.min(quorum, scored.total);
      return { slot: s, scored, yes, dead };
    });

    // 3. Replacements: the best times that don't clash with the options we keep or repeat a ruled-out one.
    const grid = scoreGrid(inputs);
    const knowsNothing = noInfo(grid);
    const replaced = new Map<number, RankedSlot | null>();
    const kept = () => assess.filter((a) => !a.dead && !replaced.has(a.slot.id)).map((a) => a.slot);
    const ruledOut = assess.filter((a) => a.dead).map((a) => a.slot);
    const clashes = (g: { start: string; end: string }, list: { start: string; end: string }[]) => list.some((x) => g.start < x.end && x.start < g.end);
    const nextBest = (): RankedSlot | null => {
      const taken = [...kept(), ...ruledOut, ...[...replaced.values()].filter((r): r is RankedSlot => Boolean(r))];
      const pool = grid.filter((g) => !clashes(g, taken) && g.freeCount >= Math.min(quorum, g.total));
      return pickTop(pool, 1)[0] ?? null;
    };
    for (const a of assess.filter((x) => x.dead)) replaced.set(a.slot.id, nextBest());
    for (const a of assess.filter((x) => !x.dead && x.yes.size === 0).sort((x, y) => x.scored.score - y.scored.score)) {
      const cand = nextBest();
      if (cand && cand.score >= a.scored.score + SWAP_MARGIN) replaced.set(a.slot.id, cand);
    }

    // 4. Apply: swap or drop, and refresh every label.
    const changes: OptionChange[] = [];
    for (const a of assess) {
      if (replaced.has(a.slot.id)) {
        const next = replaced.get(a.slot.id)!;
        ctx.store.deleteSlot(a.slot.id);
        if (next) {
          ctx.store.insertSlots(plan.id, plan.round, [{ idx: a.slot.idx, start: next.start, end: next.end, score: next.score, label: slotLabel(next, knowsNothing) }]);
        }
        changes.push({ letter: letter(a.slot.idx), was: when(a.slot), now: next ? when(next) : null });
      } else {
        ctx.store.updateSlot(a.slot.id, { score: a.scored.score, label: slotLabel(a.scored, knowsNothing) });
      }
    }
    const labelsChanged = assess.some((a) => !replaced.has(a.slot.id) && slotLabel(a.scored, knowsNothing) !== a.slot.label);
    if (!changes.length && !retracted && !labelsChanged) return;

    slots = ctx.store.listSlots(plan.id, plan.round);
    if (slots.length === 0) {
      ctx.trace({ type: "engine", groupId: plan.groupId, step: "options_exhausted", detail: "every option was ruled out by the chat" });
      await this.hooks.outOfOptions(ctx.store.getPlan(plan.id)!);
      return;
    }
    if (changes.length) {
      // A new, earlier option may need an earlier close; never later than already promised.
      const earliest = Math.min(...slots.map((s) => Date.parse(s.start)));
      const deadline = new Date(Math.max(ctx.now().getTime() + HOUR, Math.min(Date.parse(plan.deadline), earliest - HOUR))).toISOString();
      ctx.store.updatePlan(plan.id, { deadline });
    }
    const fresh = ctx.store.getPlan(plan.id)!;
    await ctx.renderVote(fresh);
    if (changes.length) {
      await ctx.say(plan.groupId, optionsUpdated(changes));
      ctx.event(plan.groupId, "options_updated", { planId: plan.id, round: plan.round, count: changes.length });
      ctx.trace({ type: "engine", groupId: plan.groupId, step: "options_updated", detail: changes.map((c) => `${c.letter} → ${c.now ?? "removed"}`).join(", ") });
    }
    await this.hooks.afterVote(fresh);
  }

  computeDeadline(slots: RankedSlot[], hours: number): string {
    const now = this.ctx.now().getTime();
    const earliest = Math.min(...slots.map((s) => Date.parse(s.start)));
    const deadline = Math.max(now + HOUR, Math.min(now + hours * HOUR, earliest - HOUR));
    return new Date(deadline).toISOString();
  }

  async createPlan(
    groupId: string,
    organizerId: string,
    hint: RangeHint | null,
    overrides: Partial<PlanRequest> = {},
    opts: { intentAt?: string } = {},
  ): Promise<Plan | null> {
    const { ctx } = this;
    await this.hooks.flushGroup(groupId);
    const group = ctx.group(groupId)!;
    const request = buildRequest(hint, ctx.now(), group.tz, group.settings, overrides);
    // From a listening session: offer what people said, never made-up times.
    if (request.fromChat && !hasStatedTimes(this.slotInputs(group, request))) {
      ctx.event(groupId, "plan_no_slots");
      await ctx.say(groupId, noTimesHeard());
      return null;
    }
    const slots = this.computeSlots(group, request);
    if (slots.length === 0) {
      ctx.event(groupId, "plan_no_slots");
      await ctx.say(groupId, noSlotsMessage(hint));
      return null;
    }
    const plan = ctx.store.createPlan({
      groupId,
      organizerId,
      request,
      deadline: this.computeDeadline(slots, group.settings.deadlineHours),
      now: ctx.nowIso(),
      intentMsgCount: group.msgCount,
    });
    ctx.store.insertSlots(
      plan.id,
      1,
      slots.map((s, i) => ({ idx: i, start: s.start, end: s.end, score: s.score, label: s.label })),
    );
    ctx.store.updatePlan(plan.id, {
      flags: { intentAt: opts.intentAt ?? plan.createdAt, rosterAtStart: ctx.roster(groupId).length },
    });
    const withFlags = ctx.store.getPlan(plan.id)!;
    const ref = await ctx.say(groupId, voteMessage(ctx.voteView(withFlags)));
    ctx.store.updatePlan(plan.id, { voteMsgRef: refToString(ref) });
    ctx.event(groupId, "plan_created", { planId: plan.id, round: 1, slots: slots.length });
    ctx.trace({ type: "engine", groupId, step: "plan_created", detail: `${slots.length} options · ${hint ? RANGE_LABEL[hint] : "next 2 weeks"}` });
    ctx.log.info("plan.created", { groupId, planId: plan.id, count: slots.length });
    await ctx.warnIfCantRead(groupId);
    return ctx.store.getPlan(plan.id);
  }

  // ---------- voting ----------

  /**
   * v:<plan>:<round>:<idx> toggles "this time works"; v:<plan>:<round>:x toggles "None work".
   * "None work" is the only way to say no: it marks every option as a confirmed busy block,
   * which steers the next round. Picking any time clears it.
   */
  async onVote(who: Who, planId: string, round: number, target: string): Promise<HandleResult> {
    const { ctx } = this;
    const plan = ctx.store.getPlan(planId);
    if (plan?.status === "confirming") return { toast: "Voting's done: waiting for the organizer to confirm." };
    if (!isOpen(plan)) return { toast: "Voting is closed for this one." };
    if (round !== plan.round) return { toast: "That's from an earlier round. Vote on the newest message." };
    const slots = ctx.store.listSlots(plan.id, plan.round);
    if (slots.length === 0) return { toast: "That vote has expired." };
    const now = ctx.nowIso();
    const member = ctx.store.upsertMember(plan.groupId, who.userId, who.displayName, who.username, now);
    const mine = slots.map((s) => ctx.store.getVote(s.id, who.userId));
    const noneActive = mine.every((v) => v?.value === "cant");
    const clearNone = () => {
      for (const s of slots) {
        if (ctx.store.getVote(s.id, who.userId)?.value === "cant") ctx.store.deleteVote(s.id, who.userId);
        ctx.unmarkCant(plan.groupId, who.userId, s);
      }
    };

    let toast: string;
    let action: string;
    if (target === "x") {
      if (noneActive) {
        clearNone();
        toast = noneToast(false);
        action = "none_undo";
      } else {
        for (const s of slots) {
          ctx.store.upsertVote(s.id, who.userId, "cant", now);
          ctx.markCant(plan.groupId, who.userId, s, member.optedOut);
        }
        toast = noneToast(true);
        action = "none";
      }
    } else {
      const idx = Number(target);
      const slot = slots.find((s) => s.idx === idx);
      if (!slot) return { toast: "That option is from an earlier round." };
      if (noneActive) clearNone();
      const prev = ctx.store.getVote(slot.id, who.userId);
      if (prev?.value === "yes") {
        ctx.store.deleteVote(slot.id, who.userId);
        toast = pickToast(false, idx);
        action = "retract";
      } else {
        ctx.store.upsertVote(slot.id, who.userId, "yes", now);
        ctx.unmarkCant(plan.groupId, who.userId, slot);
        toast = pickToast(true, idx);
        action = "yes";
      }
    }
    ctx.event(plan.groupId, "vote", { planId: plan.id, round: plan.round, value: action });
    ctx.trace({
      type: "engine",
      groupId: plan.groupId,
      step: "vote",
      detail: target === "x" ? (action === "none" ? "none of these work" : "undid none-work") : `${action} on ${letter(Number(target))}`,
    });
    const fresh = ctx.store.getPlan(plan.id)!;
    await ctx.renderVote(fresh);
    await this.hooks.afterVote(fresh);
    return { toast };
  }

  // ---------- organizer options ----------

  private roster(groupId: string) {
    return this.ctx.roster(groupId).map((m) => ({ userId: m.userId, name: m.displayName }));
  }

  /** aj:<plan>[:<key>:<value>]. The panel lives in the group; only the organizer can use it. */
  async onAdjust(who: Who, planId: string, parts: string[], ref: MessageRef): Promise<HandleResult> {
    const { ctx } = this;
    const plan = ctx.store.getPlan(planId);
    if (!isOpen(plan)) {
      if (parts.length) await ctx.platform.edit(ref, { kind: "adjust", text: "⚙️ This plan is closed." });
      return { toast: "This plan is closed." };
    }
    if (who.userId !== plan.organizerId) {
      return { toast: `Only ${ctx.person(plan.groupId, plan.organizerId).name} (the organizer) can change options.` };
    }
    const group = ctx.group(plan.groupId)!;
    const panel = (p: Plan) => optionsPanel(p, this.roster(p.groupId), ctx.quorum(p), this.hasVotes(p));

    if (parts.length === 0) {
      await ctx.say(plan.groupId, panel(plan));
      return { toast: "Options are below 👇" };
    }
    const [k, val] = parts;
    if (k === "x") {
      await ctx.platform.edit(ref, optionsSummary(plan, { userId: who.userId, name: who.displayName }, this.roster(plan.groupId), ctx.quorum(plan)));
      return { toast: "Saved ✅" };
    }
    if (k === "c") {
      await this.cancel(plan, { userId: who.userId, name: who.displayName });
      await ctx.platform.edit(ref, { kind: "adjust", text: "✖ Plan cancelled." });
      return { toast: "Plan cancelled" };
    }
    const request: PlanRequest = { ...plan.request, mustAttend: [...plan.request.mustAttend] };
    const votes = this.hasVotes(plan);
    let regenerate = false;
    if (k === "d" || k === "r") {
      if (votes) return { toast: "Votes are in, so dates and length are fixed for this round." };
      if (k === "d") request.durationMin = Number(val) || request.durationMin;
      else {
        const hint = CODE_RANGES[val ?? ""] ?? null;
        Object.assign(request, buildRequest(hint, ctx.now(), group.tz, group.settings, {
          durationMin: request.durationMin,
          mustAttend: request.mustAttend,
          targetHeadcount: request.targetHeadcount,
        }));
      }
      regenerate = true;
    } else if (k === "h") {
      request.targetHeadcount = Number(val) || null;
    } else if (k === "m" && val) {
      const i = request.mustAttend.indexOf(val);
      if (i >= 0) request.mustAttend.splice(i, 1);
      else request.mustAttend.push(val);
      regenerate = !votes;
    } else {
      return { toast: "This button has expired." };
    }
    if (regenerate) {
      const slots = this.computeSlots(group, request);
      if (slots.length === 0) return { toast: "No times fit that. Try another option." };
      ctx.store.deleteSlots(plan.id, plan.round);
      ctx.store.insertSlots(
        plan.id,
        plan.round,
        slots.map((s, i) => ({ idx: i, start: s.start, end: s.end, score: s.score, label: s.label })),
      );
      ctx.store.updatePlan(plan.id, { request, deadline: this.computeDeadline(slots, group.settings.deadlineHours) });
    } else {
      ctx.store.updatePlan(plan.id, { request });
    }
    ctx.event(plan.groupId, "plan_adjusted", { planId: plan.id, what: k });
    const fresh = ctx.store.getPlan(plan.id)!;
    await ctx.platform.edit(ref, panel(fresh));
    if (regenerate) await ctx.repostVote(fresh);
    else await ctx.renderVote(fresh);
    await this.hooks.afterVote(fresh);
    return { toast: "Updated ✅" };
  }

  // ---------- cancel ----------

  async cancel(plan: Plan, by: { userId: string; name: string }) {
    const { ctx } = this;
    await ctx.renderVote(plan, { lockedSlotId: null, note: `✖ Cancelled by ${by.name}.` });
    const confirmRef = plan.status === "confirming" ? parseRef(plan.flags.confirmMsgRef) : null;
    if (confirmRef) {
      await ctx.unpin(confirmRef);
      await ctx.platform.edit(confirmRef, { kind: "confirm", text: `✖ Cancelled by ${by.name}.` });
    }
    ctx.store.updatePlan(plan.id, { status: "cancelled", flags: { ...plan.flags, deadlineHandled: true } });
    ctx.event(plan.groupId, "plan_cancelled", { planId: plan.id, round: plan.round });
    ctx.trace({ type: "engine", groupId: plan.groupId, step: "cancelled", detail: `cancelled by the ${by.userId === plan.organizerId ? "organizer" : "admin"}` });
  }

  /** /cancel: the organizer or an admin. */
  async cancelCommand(groupId: string, who: Who) {
    const { ctx } = this;
    const plan = ctx.store.activePlan(groupId);
    if (!plan) {
      await ctx.say(groupId, { kind: "info", text: `There's no plan to cancel. ${ctx.session ? "Tag me (or type /listen), chat about times, then /plan." : "Say “let's hang out” or /plan to start one."}` });
      return;
    }
    if (who.userId !== plan.organizerId && !(await ctx.platform.isAdmin(groupId, who.userId))) {
      const org = ctx.person(groupId, plan.organizerId);
      await ctx.say(groupId, { kind: "info", text: `Only ${mention(org.userId, org.name)} (the organizer) or an admin can cancel this plan.` });
      return;
    }
    await this.cancel(plan, { userId: who.userId, name: who.displayName });
    await ctx.say(groupId, { kind: "info", text: `✖ Plan cancelled. ${ctx.session ? "Tag me (or type /listen) whenever you want to try again." : "Say “let's hang out” or /plan whenever you want to try again."}` });
  }

  /** Flushes pending extraction for the group. */
  flush(groupId: string): Promise<void> {
    return this.hooks.flushGroup(groupId);
  }

  hasVotes(plan: Plan): boolean {
    return this.ctx.voters(plan).size > 0;
  }

  voteRef(plan: Plan): MessageRef | null {
    return parseRef(plan.voteMsgRef);
  }
}
