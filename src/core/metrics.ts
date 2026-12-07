/** Planning metrics computed from the events table (no user ids, no text). */
import type { MetricEvent } from "../store/store";
import type { Member } from "./types";

export interface Stats {
  plansCreated: number;
  plansLocked: number;
  /** Locked by "most votes" when voting closed, rather than by reaching the lock rule. */
  lockedByMostVotes: number;
  medianMinutesToLock: number | null;
  medianMessagesToLock: number | null;
  stillOnPct: number | null;
  optOutRate: number | null;
  muteCount: number;
  promptDeclineRate: number | null;
  blockedAttributions: number;
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const ratio = (a: number, b: number) => (b === 0 ? null : a / b);

export function computeStats(events: MetricEvent[], members: Member[]): Stats {
  const count = (type: string) => events.filter((e) => e.type === type).length;
  const locked = events.filter((e) => e.type === "plan_locked");
  const created = new Set(events.filter((e) => e.type === "plan_created").map((e) => String(e.payload.planId)));
  const checks = events.filter((e) => e.type === "reminder_check");
  const stillOn = checks.filter((e) => e.payload.stillOn === true).length;
  const broken = count("lock_broken");
  const optedOut = members.filter((m) => m.optedOut).length;
  return {
    plansCreated: created.size,
    plansLocked: locked.length,
    lockedByMostVotes: locked.filter((e) => e.payload.forced === true).length,
    medianMinutesToLock: median(locked.map((e) => Number(e.payload.minutesFromIntent)).filter(Number.isFinite)),
    medianMessagesToLock: median(locked.map((e) => Number(e.payload.messagesFromIntent)).filter(Number.isFinite)),
    stillOnPct: ratio(stillOn, checks.length + broken),
    optOutRate: ratio(optedOut, members.length),
    muteCount: count("bot_removed"),
    promptDeclineRate: ratio(count("intent_declined"), count("intent_prompt")),
    blockedAttributions: count("blocked_attribution"),
  };
}
