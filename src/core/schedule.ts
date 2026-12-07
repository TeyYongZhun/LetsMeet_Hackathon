import { DAY, HOUR } from "../clock";
import type { Plan } from "./types";

/** One gentle reminder halfway through the voting window, then the deadline. */
export function voteTimers(plan: Pick<Plan, "roundStartedAt" | "deadline">): { reminder: string; deadline: string } {
  const start = Date.parse(plan.roundStartedAt);
  const end = Date.parse(plan.deadline);
  const span = Math.max(0, end - start);
  return {
    reminder: new Date(start + span / 2).toISOString(),
    deadline: plan.deadline,
  };
}

/** The pre-event reminder fires 24h before the event start. */
export function preEventAt(slotStart: string): string {
  return new Date(Date.parse(slotStart) - DAY).toISOString();
}

/** The last reminder fires 1h before the event start. */
export function soonAt(slotStart: string): string {
  return new Date(Date.parse(slotStart) - HOUR).toISOString();
}
