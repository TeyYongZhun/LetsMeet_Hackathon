/** Pure voting + lock-rule logic. */
import type { Person, SlotTally } from "./render";
import type { PlanRequest, Slot, Vote } from "./types";

export function tallyVotes(slots: Slot[], votes: Vote[], person: (userId: string) => Person): SlotTally[] {
  return slots.map((slot) => {
    const mine = votes.filter((v) => v.slotId === slot.id);
    const yes = mine
      .filter((v) => v.value === "yes")
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .map((v) => person(v.userId));
    // Legacy "maybe" rows (v1) count as neither.
    const cant = mine.filter((v) => v.value === "cant").length;
    return { slot, yes, cant };
  });
}

/** Distinct people with any vote on these slots. */
export function voterCount(votes: Vote[]): number {
  return new Set(votes.map((v) => v.userId)).size;
}

/** Organizer's target headcount if set, else ceil(pct × roster); never below 1. */
export function quorumFor(request: PlanRequest, rosterSize: number, pct: number): number {
  if (request.targetHeadcount) return Math.max(1, request.targetHeadcount);
  return Math.max(1, Math.ceil(pct * rosterSize - 1e-9));
}

/**
 * The fewest Yes votes that still make a plan worth locking when voting closes (and worth
 * keeping after drop-outs): about half the target, and never fewer than 2 people.
 */
export function minimumYes(quorum: number): number {
  return quorum <= 2 ? quorum : Math.max(2, Math.ceil(quorum / 2));
}

function rank(a: SlotTally, b: SlotTally): number {
  return b.yes.length - a.yes.length || a.cant - b.cant || a.slot.idx - b.slot.idx;
}

function hasAllMust(t: SlotTally, mustAttend: string[]): boolean {
  return mustAttend.every((m) => t.yes.some((p) => p.userId === m));
}

/** A slot locks when every must-attend person voted Yes AND Yes count ≥ quorum. */
export function evaluateLock(tallies: SlotTally[], mustAttend: string[], quorum: number): SlotTally | null {
  const ok = tallies.filter((t) => t.yes.length >= quorum && hasAllMust(t, mustAttend));
  return ok.sort(rank)[0] ?? null;
}

/** Best slot so far: most Yes, then fewest "None work", then ballot order. */
export function bestTally(tallies: SlotTally[]): SlotTally | null {
  return [...tallies].sort(rank)[0] ?? null;
}

/** When voting closes without a lock: the option with the most votes, if it's good enough to lock. */
export function mostVotesWinner(tallies: SlotTally[], mustAttend: string[], quorum: number): SlotTally | null {
  const min = minimumYes(quorum);
  const ok = tallies.filter((t) => t.yes.length >= min && hasAllMust(t, mustAttend));
  return ok.sort(rank)[0] ?? null;
}
