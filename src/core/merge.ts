/**
 * Dedupe + merge a newly extracted constraint against a user's existing ones.
 * Rules (same group, user and kind only):
 *  - contained in an existing constraint that is confirmed or at least as confident: skip;
 *  - contains an unconfirmed, no-more-confident existing one: replace it;
 *  - overlaps/abuts an unconfirmed one and is itself unconfirmed: union, max confidence;
 *  - recurrences merge when weekday sets match and time ranges overlap/abut;
 *  - otherwise insert. A confirmed constraint's range is never widened by inference.
 */
import type { Constraint, NewConstraint } from "./types";
import { hhmmToMinutes, minutesToHHMM } from "./time";

export type MergeDecision =
  | { action: "insert" }
  | { action: "skip"; existingId: string }
  | { action: "update"; existingId: string; patch: Partial<Constraint> };

const ms = (s: string) => new Date(s).getTime();
const maxIso = (a: string, b: string) => (ms(a) >= ms(b) ? a : b);
const minIso = (a: string, b: string) => (ms(a) <= ms(b) ? a : b);

export function decideMerge(existing: Constraint[], inc: NewConstraint): MergeDecision {
  const same = existing.filter(
    (e) => e.groupId === inc.groupId && e.userId === inc.userId && e.kind === inc.kind,
  );

  if (inc.recurrence) {
    const ir = inc.recurrence;
    const iKey = ir.weekdays.join(",");
    for (const e of same) {
      if (!e.recurrence || e.recurrence.weekdays.join(",") !== iKey) continue;
      const es = hhmmToMinutes(e.recurrence.startTime)!;
      const ee = hhmmToMinutes(e.recurrence.endTime)!;
      const is = hhmmToMinutes(ir.startTime)!;
      const ie = hhmmToMinutes(ir.endTime)!;
      if (is > ee || ie < es) continue;
      const contained = is >= es && ie <= ee && ms(ir.validUntil) <= ms(e.recurrence.validUntil);
      if (contained && (e.confirmed || e.confidence >= inc.confidence)) {
        return { action: "skip", existingId: e.id };
      }
      if (e.confirmed) continue;
      return {
        action: "update",
        existingId: e.id,
        patch: {
          recurrence: {
            weekdays: ir.weekdays,
            startTime: minutesToHHMM(Math.min(es, is)),
            endTime: minutesToHHMM(Math.max(ee, ie)),
            validUntil: maxIso(ir.validUntil, e.recurrence.validUntil),
          },
          confidence: Math.max(e.confidence, inc.confidence),
          expiresAt: maxIso(e.expiresAt, inc.expiresAt),
          sourceMessageId: inc.sourceMessageId,
        },
      };
    }
    return { action: "insert" };
  }

  if (!inc.start || !inc.end) return { action: "insert" };
  const is = ms(inc.start);
  const ie = ms(inc.end);
  for (const e of same) {
    if (e.recurrence || !e.start || !e.end) continue;
    const es = ms(e.start);
    const ee = ms(e.end);
    if (is > ee || ie < es) continue; // disjoint (abutting counts as touching)
    const incInsideExisting = is >= es && ie <= ee;
    const existingInsideInc = es >= is && ee <= ie;
    if (incInsideExisting && (e.confirmed || e.confidence >= inc.confidence)) {
      return { action: "skip", existingId: e.id };
    }
    if (e.confirmed) continue;
    if (existingInsideInc && e.confidence <= inc.confidence) {
      return {
        action: "update",
        existingId: e.id,
        patch: {
          start: inc.start,
          end: inc.end,
          confidence: inc.confidence,
          confirmed: inc.confirmed,
          expiresAt: maxIso(e.expiresAt, inc.expiresAt),
          sourceMessageId: inc.sourceMessageId,
        },
      };
    }
    if (!inc.confirmed) {
      return {
        action: "update",
        existingId: e.id,
        patch: {
          start: minIso(e.start, inc.start),
          end: maxIso(e.end, inc.end),
          confidence: Math.max(e.confidence, inc.confidence),
          expiresAt: maxIso(e.expiresAt, inc.expiresAt),
          sourceMessageId: inc.sourceMessageId,
        },
      };
    }
  }
  return { action: "insert" };
}
