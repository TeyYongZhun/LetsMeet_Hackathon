/**
 * Slot engine: pure, deterministic, platform-agnostic.
 *
 *   generateSlots(inputs) -> top 3 RankedSlot with day diversity
 *   scoreGrid(inputs)     -> every candidate, scored (Demo Studio heatmap)
 *
 * Candidates sit on a 30-minute grid inside the group's allowed windows, plus any time someone
 * said in the chat works for them ("prefer" constraints, e.g. "free Thu after 8pm"), in the
 * group's timezone. Durations are real elapsed time (DST-safe).
 */
import { DateTime } from "luxon";
import type {
  Constraint,
  GroupSettings,
  PersonAvailability,
  PlanRequest,
  RankedSlot,
  ScoredSlot,
} from "./types";
import { atMinutes, hhmmToMinutes, isoUtc } from "./time";

export const GRID_MINUTES = 30;
export const FREE_THRESHOLD = 0.6;
export const TIGHT_THRESHOLD = 0.5;
export const MAX_SLOTS = 3;
export const MAX_PER_DAY = 2;

export interface SlotMember {
  userId: string;
  optedOut: boolean;
}

export interface SlotInputs {
  members: SlotMember[];
  constraints: Constraint[];
  request: PlanRequest;
  settings: GroupSettings;
  tz: string;
  now: Date;
}

interface Candidate {
  start: DateTime;
  end: DateTime;
}

/** Times on this local day that someone said work for them, as [startMin, endMin] intervals. */
function preferWindowsFor(day: DateTime, constraints: Constraint[]): [number, number][] {
  const out: [number, number][] = [];
  const dayStart = day.startOf("day");
  const dayEnd = dayStart.plus({ days: 1 });
  for (const c of constraints) {
    if (c.kind !== "prefer") continue;
    if (c.recurrence) {
      const r = c.recurrence;
      if (!r.weekdays.includes(day.weekday as never) || dayStart.toMillis() >= new Date(r.validUntil).getTime()) continue;
      out.push([hhmmToMinutes(r.startTime) ?? 0, hhmmToMinutes(r.endTime) ?? 1440]);
    } else if (c.start && c.end) {
      const s = DateTime.max(DateTime.fromISO(c.start, { zone: day.zone }), dayStart);
      const e = DateTime.min(DateTime.fromISO(c.end, { zone: day.zone }), dayEnd);
      if (e <= s) continue;
      const startMin = Math.round(s.diff(dayStart, "minutes").minutes);
      out.push([startMin, e >= dayEnd ? 1440 : Math.round(e.diff(dayStart, "minutes").minutes)]);
    }
  }
  return out.map(([a, b]) => [Math.max(a, EARLIEST_START_MIN), b] as [number, number]).filter(([a, b]) => b > a);
}

/** Never suggest a start before 09:00, however a free time was phrased. */
const EARLIEST_START_MIN = 9 * 60;
/** "Sunday works" says which day, not which hours: on a day with no group window, use 11:00-20:00. */
const ALL_DAY_MIN = 12 * 60;
const ALL_DAY_WINDOW: [number, number] = [11 * 60, 20 * 60];

/**
 * Group windows for the day plus chat-stated free times. A stated time is a start time ("how about
 * Thu 8pm?" → 20:00–22:00), so it's stretched to fit the plan's length, up to midnight. An all-day
 * "prefer" only opens a day the group windows don't cover.
 */
function dayWindows(day: DateTime, settings: GroupSettings, constraints: Constraint[], durationMin: number): [number, number][] {
  const base = windowsFor(day.weekday, settings);
  const extra = preferWindowsFor(day, constraints).flatMap(([a, b]): [number, number][] => {
    if (b - a < ALL_DAY_MIN) return [[a, Math.min(1440, Math.max(b, a + durationMin))]];
    return base.length ? [] : [ALL_DAY_WINDOW];
  });
  return extra.length ? windowsFor(day.weekday, settings, extra) : base;
}

/** Union of allowed windows (group windows + chat-stated free times) for a day, as [startMin, endMin]. */
function windowsFor(weekday: number, settings: GroupSettings, extra: [number, number][] = []): [number, number][] {
  const raw = settings.windows
    .filter((w) => w.weekdays.includes(weekday as never))
    .map((w) => [hhmmToMinutes(w.start) ?? 0, hhmmToMinutes(w.end) ?? 1440] as [number, number])
    .concat(extra.map(([a, b]) => [Math.ceil(a / GRID_MINUTES) * GRID_MINUTES, b] as [number, number]))
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of raw) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

export function candidateSlots(
  request: PlanRequest,
  settings: GroupSettings,
  tz: string,
  now: Date,
  constraints: Constraint[] = [],
): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<number>();
  let day = DateTime.fromISO(request.rangeStart, { zone: tz }).startOf("day");
  const last = DateTime.fromISO(request.rangeEnd, { zone: tz }).startOf("day");
  const nowMs = now.getTime();
  let guard = 0;
  while (day <= last && guard++ < 62) {
    for (const [a, b] of dayWindows(day, settings, constraints, request.durationMin)) {
      const windowEnd = atMinutes(day, b);
      for (let t = a; t < b; t += GRID_MINUTES) {
        const start = atMinutes(day, t);
        if (!start.hasSame(day, "day")) continue;
        const end = start.plus({ minutes: request.durationMin });
        if (end > windowEnd) break;
        const ms = start.toMillis();
        if (ms < nowMs || seen.has(ms)) continue; // past, or a DST-gap duplicate
        seen.add(ms);
        out.push({ start, end });
      }
    }
    day = day.plus({ days: 1 });
  }
  return out.sort((x, y) => x.start.toMillis() - y.start.toMillis());
}

interface StatedCandidate extends Candidate {
  /** How many people said this exact start time. */
  stated: number;
}

/**
 * Candidates for a plan made from a listening session, from what people said in the chat only:
 * each time someone named is a start time ("maybe 8pm" → 20:00), and a whole day someone said
 * works ("Monday works") opens every start inside that day's group windows (or 11:00-20:00).
 */
export function statedCandidates(
  request: PlanRequest,
  settings: GroupSettings,
  tz: string,
  now: Date,
  constraints: Constraint[],
): StatedCandidate[] {
  const byStart = new Map<number, StatedCandidate>();
  const add = (start: DateTime, exact: boolean) => {
    const ms = start.toMillis();
    if (ms < now.getTime()) return;
    const hit = byStart.get(ms) ?? { start, end: start.plus({ minutes: request.durationMin }), stated: 0 };
    if (exact) hit.stated++;
    byStart.set(ms, hit);
  };
  let day = DateTime.fromISO(request.rangeStart, { zone: tz }).startOf("day");
  const last = DateTime.fromISO(request.rangeEnd, { zone: tz }).startOf("day");
  let guard = 0;
  while (day <= last && guard++ < 62) {
    for (const [a, b] of preferWindowsFor(day, constraints)) {
      if (b - a < ALL_DAY_MIN) {
        add(atMinutes(day, Math.round(a / GRID_MINUTES) * GRID_MINUTES), true);
        continue;
      }
      const base = windowsFor(day.weekday, settings);
      for (const [wa, wb] of base.length ? base : [ALL_DAY_WINDOW]) {
        for (let t = wa; t + request.durationMin <= wb; t += GRID_MINUTES) add(atMinutes(day, t), false);
      }
    }
    day = day.plus({ days: 1 });
  }
  return [...byStart.values()].sort((x, y) => x.start.toMillis() - y.start.toMillis());
}

/**
 * A plan from a listening session counts only what was said (or tapped) since the session started:
 * a "None work" tap on an older vote, or a note from an earlier chat, must not make someone "can't".
 */
export function sessionConstraints(request: PlanRequest, constraints: Constraint[]): Constraint[] {
  return request.chatSince ? constraints.filter((c) => c.createdAt >= request.chatSince!) : constraints;
}

function inSession(inputs: SlotInputs): SlotInputs {
  return inputs.request.chatSince ? { ...inputs, constraints: sessionConstraints(inputs.request, inputs.constraints) } : inputs;
}

/** Whether anyone in the session named a time or day that works for them (inside the plan's range). */
export function hasStatedTimes(inputs: SlotInputs): boolean {
  const { request, settings, tz, now, constraints } = inSession(inputs);
  return statedCandidates(request, settings, tz, now, constraints).length > 0;
}

/** Ranking nudge per person who named a time exactly, so "8pm" from two people beats a nearby 6pm. */
export const STATED_BONUS = 0.1;
/** Ranking weight per person whose stated time includes the start ("night" covers 8pm, not 6pm). */
export const CAN_BONUS = 0.3;

/** Whether a "prefer" note covers this start instant (not just overlaps the slot). */
function coversStart(c: Constraint, start: DateTime): boolean {
  if (c.kind !== "prefer") return false;
  if (c.recurrence) {
    const r = c.recurrence;
    if (!r.weekdays.includes(start.weekday as never) || start.toMillis() >= new Date(r.validUntil).getTime()) return false;
    const m = start.hour * 60 + start.minute;
    return m >= (hhmmToMinutes(r.startTime) ?? 0) && m < (hhmmToMinutes(r.endTime) ?? 1440);
  }
  if (!c.start || !c.end) return false;
  const ms = start.toMillis();
  return Date.parse(c.start) <= ms && ms < Date.parse(c.end);
}

function overlapsRange(c: Constraint, s: number, e: number): boolean {
  if (!c.start || !c.end) return false;
  return new Date(c.start).getTime() < e && new Date(c.end).getTime() > s;
}

function overlapsRecurrence(c: Constraint, slot: Candidate): boolean {
  const r = c.recurrence;
  if (!r) return false;
  if (slot.start.toMillis() >= new Date(r.validUntil).getTime()) return false;
  // Check each local day the slot touches.
  let day = slot.start.startOf("day");
  while (day < slot.end) {
    if (r.weekdays.includes(day.weekday as never)) {
      const rs = atMinutes(day, hhmmToMinutes(r.startTime) ?? 0);
      const re = atMinutes(day, hhmmToMinutes(r.endTime) ?? 1440);
      if (rs < slot.end && re > slot.start) return true;
    }
    day = day.plus({ days: 1 });
  }
  return false;
}

function overlaps(c: Constraint, slot: Candidate): boolean {
  return c.recurrence ? overlapsRecurrence(c, slot) : overlapsRange(c, slot.start.toMillis(), slot.end.toMillis());
}

export function personAvailability(
  member: SlotMember,
  constraints: Constraint[],
  slot: Candidate,
  settings: GroupSettings,
): PersonAvailability {
  const mine = constraints.filter((c) => c.userId === member.userId && overlaps(c, slot));
  const busy = mine.filter((c) => c.kind === "busy");
  if (busy.some((c) => c.confirmed)) return { userId: member.userId, p: 0, reason: "confirmed_busy" };
  if (member.optedOut) return { userId: member.userId, p: settings.priorOptedOut, reason: "opted_out" };
  if (busy.length) {
    const p = Math.min(...busy.map((c) => 1 - c.confidence));
    return { userId: member.userId, p: Math.max(0, Math.round(p * 100) / 100), reason: "inferred_busy" };
  }
  if (mine.some((c) => c.kind === "avoid")) return { userId: member.userId, p: 0.5, reason: "avoid" };
  if (mine.some((c) => c.kind === "prefer")) return { userId: member.userId, p: 1, reason: "prefer" };
  return { userId: member.userId, p: settings.priorNoData, reason: "prior" };
}

export function scoreSlot(inputs: SlotInputs, slot: Candidate): ScoredSlot {
  const { members, constraints, request, settings } = inputs;
  const must = new Set(request.mustAttend);
  const people = members.map((m) => personAvailability(m, constraints, slot, settings));
  let expected = 0;
  let penalty = 0;
  let hardFail = false;
  for (const p of people) {
    expected += p.p;
    const weight = must.has(p.userId) ? 2 : 1;
    if (p.p < TIGHT_THRESHOLD) penalty += settings.tightPenalty * weight;
    if (must.has(p.userId) && p.reason === "confirmed_busy") hardFail = true;
  }
  const freeCount = people.filter((p) => p.p >= FREE_THRESHOLD).length;
  return {
    start: isoUtc(slot.start),
    end: isoUtc(slot.end),
    dayKey: slot.start.toISODate()!,
    localStart: slot.start.toFormat("HH:mm"),
    score: Math.round((expected - penalty) * 1000) / 1000,
    expected: Math.round(expected * 100) / 100,
    freeCount,
    tightCount: people.length - freeCount,
    total: people.length,
    hardFail,
    people,
  };
}

/** Scores an existing option (e.g. one already on the vote card) against the current inputs. */
export function scoreAt(inputs: SlotInputs, startIso: string, endIso: string): ScoredSlot {
  return scoreSlot(inputs, {
    start: DateTime.fromISO(startIso, { zone: inputs.tz }),
    end: DateTime.fromISO(endIso, { zone: inputs.tz }),
  });
}

/**
 * All candidates, scored, in chronological order. A plan made from a listening session
 * (request.fromChat) only considers times people said in the chat, and falls back to the group's
 * usual windows when nobody named one.
 */
export function scoreGrid(raw: SlotInputs): ScoredSlot[] {
  const inputs = inSession(raw);
  const { request, settings, tz, now, constraints } = inputs;
  const stated = request.fromChat ? statedCandidates(request, settings, tz, now, constraints) : [];
  if (stated.length) {
    return stated.map((c) => {
      const s = scoreSlot(inputs, c);
      const busy = new Set(s.people.filter((p) => p.p < TIGHT_THRESHOLD).map((p) => p.userId));
      const chatCan = inputs.members.filter((m) => !busy.has(m.userId) && constraints.some((k) => k.userId === m.userId && coversStart(k, c.start))).length;
      const score = s.score + STATED_BONUS * c.stated + CAN_BONUS * chatCan;
      return { ...s, stated: c.stated, chatCan, score: Math.round(score * 1000) / 1000 };
    });
  }
  return candidateSlots(request, settings, tz, now, constraints).map((c) => scoreSlot(inputs, c));
}

/** True when nothing from the chat or votes says anything about anyone, for any candidate time. */
export function noInfo(scored: ScoredSlot[]): boolean {
  return scored.every((s) => s.people.every((p) => p.reason === "prior"));
}

export const NO_INFO_LABEL = "no availability info yet";

/** Group-safe label: a count only, never who or why. Honest when the bot knows nothing yet. */
export function slotLabel(s: ScoredSlot, knowsNothing = false): string {
  return knowsNothing ? NO_INFO_LABEL : `${s.freeCount}/${s.total} likely free`;
}

const LETTERS = ["A", "B", "C", "D", "E"];

function byScore(a: ScoredSlot, b: ScoredSlot) {
  return b.score - a.score || a.start.localeCompare(b.start);
}

/** Two times people named exactly only need minGapMin between their starts; anything else must not overlap. */
function overlapsChosen(s: ScoredSlot, chosen: ScoredSlot[], minGapMin?: number) {
  return chosen.some((c) =>
    minGapMin !== undefined && s.stated && c.stated
      ? Math.abs(Date.parse(s.start) - Date.parse(c.start)) < minGapMin * 60_000
      : s.start < c.end && s.end > c.start,
  );
}

export interface PickOptions {
  /** Instead of "never overlapping", options only need to start this many minutes apart. */
  minGapMin?: number;
  maxPerDay?: number;
  /** Rank and label by what people said (can / can't / didn't say), for a plan from a listening session. */
  chat?: boolean;
}

/** From a listening session, "8pm" and "9pm" on the same evening are both real suggestions: offer both. */
export const FROM_CHAT_PICK: PickOptions = { minGapMin: 60, maxPerDay: 3, chat: true };

/** What people said about a time: "can" means they named it (or agreed), "can't" means they said they're busy. */
export function chatCounts(s: ScoredSlot): { can: number; cant: number; unsaid: number; total: number } {
  const can = s.chatCan ?? s.people.filter((p) => p.reason === "prefer").length;
  const cant = s.people.filter((p) => p.p < TIGHT_THRESHOLD).length;
  return { can, cant, unsaid: Math.max(0, s.total - can - cant), total: s.total };
}

/** Group-safe label for a time from the chat: counts only, never who or why. */
export function chatLabel(s: ScoredSlot): string {
  return chatLabelFor(chatCounts(s));
}

export function chatLabelFor({ can }: { can: number; cant: number; unsaid: number; total: number }): string {
  return `${can} free in chat`;
}

/**
 * The card's live view of a time from the chat: someone who tapped it, or whose stated time covers
 * its start, can; someone who said they're busy (or tapped None work) can't, unless they tapped it.
 */
export function chatCountsFor(raw: SlotInputs, startIso: string, endIso: string, yes: Set<string>) {
  const inputs = inSession(raw);
  const s = scoreAt(inputs, startIso, endIso);
  const start = DateTime.fromISO(startIso, { zone: inputs.tz });
  let can = 0;
  let cant = 0;
  for (const p of s.people) {
    if (yes.has(p.userId)) can++;
    else if (p.p < TIGHT_THRESHOLD) cant++;
    else if (inputs.constraints.some((k) => k.userId === p.userId && coversStart(k, start))) can++;
  }
  return { can, cant, unsaid: Math.max(0, s.total - can - cant), total: s.total };
}

/**
 * A time from the chat adds nothing next to a chosen one on the same day, within 3h, that at least
 * as many people can make with no more people who can't (e.g. 6pm next to an 8pm everyone can do).
 */
function sameEveningAndNoWorse(chosen: ScoredSlot, s: ScoredSlot): boolean {
  if (chosen.dayKey !== s.dayKey || Math.abs(Date.parse(chosen.start) - Date.parse(s.start)) >= 3 * 3_600_000) return false;
  const a = chatCounts(chosen);
  const b = chatCounts(s);
  return a.can >= b.can && a.cant <= b.cant;
}

/** Best first: most people who can, then fewest who can't, then the overall score. */
function byChat(a: ScoredSlot, b: ScoredSlot) {
  const x = chatCounts(a);
  const y = chatCounts(b);
  return y.can - x.can || x.cant - y.cant || byScore(a, b);
}

/** Score cost of offering a second option on a day that already has one (~1.5 attendees). */
export const SAME_DAY_PENALTY = 1.5;

/**
 * Top slots with day diversity. Greedy: repeatedly take the slot with the best score minus
 * SAME_DAY_PENALTY per option already on that day, never overlapping a chosen slot, at most
 * MAX_PER_DAY per day. So days are spread out unless another day is clearly worse.
 */
export function pickTop(scored: ScoredSlot[], count = MAX_SLOTS, opts: PickOptions = {}): RankedSlot[] {
  const maxPerDay = opts.maxPerDay ?? MAX_PER_DAY;
  let pool = scored.filter((s) => !s.hardFail).sort(byScore);
  // From the chat: once some time has nobody saying they can't, leave out times someone can't make.
  if (opts.chat) {
    const clear = pool.filter((s) => chatCounts(s).cant === 0 && chatCounts(s).can > 0);
    if (clear.length) pool = clear;
  }
  const chosen: ScoredSlot[] = [];
  while (chosen.length < count) {
    let best: ScoredSlot | null = null;
    let bestScore = -Infinity;
    for (const s of pool) {
      if (chosen.includes(s) || overlapsChosen(s, chosen, opts.minGapMin)) continue;
      if (opts.chat && chosen.some((c) => sameEveningAndNoWorse(c, s))) continue;
      const sameDay = chosen.filter((c) => c.dayKey === s.dayKey).length;
      if (sameDay >= maxPerDay) continue;
      const eff = s.score - SAME_DAY_PENALTY * sameDay;
      if (eff > bestScore + 1e-9) {
        best = s;
        bestScore = eff;
      }
    }
    if (!best) break;
    chosen.push(best);
  }
  const knowsNothing = noInfo(scored);
  if (opts.chat) return chosen.sort(byChat).map((s, i) => ({ ...s, letter: LETTERS[i]!, label: chatLabel(s) }));
  return chosen.sort(byScore).map((s, i) => ({ ...s, letter: LETTERS[i]!, label: slotLabel(s, knowsNothing) }));
}

export function generateSlots(inputs: SlotInputs, count = MAX_SLOTS): RankedSlot[] {
  return pickTop(scoreGrid(inputs), count, inputs.request.fromChat ? FROM_CHAT_PICK : {});
}
