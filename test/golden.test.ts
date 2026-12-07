import { describe, expect, it } from "vitest";
import { validateExtraction } from "../src/core/extraction";
import {
  goldenBatch,
  loadGolden,
  normaliseExpected,
  normaliseKept,
  scriptedResponse,
  type Normalised,
} from "../src/eval/golden";
import { ScriptedLLM } from "../src/llm/scripted";

const cases = loadGolden();

function exactMatch(k: Normalised, e: Normalised): boolean {
  if (k.user !== e.user || k.kind !== e.kind) return false;
  if (e.recurrence) {
    return (
      !!k.recurrence &&
      k.recurrence.weekdays.join() === e.recurrence.weekdays.join() &&
      k.recurrence.start === e.recurrence.start &&
      k.recurrence.end === e.recurrence.end
    );
  }
  if (e.start !== undefined && k.start !== e.start) return false;
  if (e.end !== undefined && k.end !== e.end) return false;
  return true;
}

describe("golden extraction set (scripted LLM)", () => {
  it("has at least 30 cases, including adversarial ones", () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    const adversarial = cases.filter((c) => c.tags.includes("adversarial"));
    expect(adversarial.length).toBeGreaterThanOrEqual(8);
    for (const tag of ["injection", "sarcasm", "hypothetical"]) {
      expect(cases.some((c) => c.tags.includes(tag))).toBe(true);
    }
  });

  for (const c of cases) {
    it(`${c.id} [${c.tags.join(", ")}]`, async () => {
      const { request, messages, now } = goldenBatch(c);
      const llm = new ScriptedLLM({ extract: () => scriptedResponse(c) as never });
      const response = await llm.extract(request);
      const { kept, blocked } = validateExtraction(response, messages, { groupId: "g", tz: c.tz, now });
      const expected = (c.scripted.expected ?? c.expected).map((e) => normaliseExpected(e, c.tz));
      const got = kept.map(normaliseKept);

      expect(got.length, `kept ${JSON.stringify(got)}`).toBe(expected.length);
      for (const [i, e] of expected.entries()) {
        const match = got.find((k) => exactMatch(k, e));
        expect(match, `expected #${i} ${JSON.stringify(e)} in ${JSON.stringify(got)}`).toBeTruthy();
        const raw = (c.scripted.expected ?? c.expected)[i]!;
        if (raw.min_conf !== undefined) expect(match!.confidence!).toBeGreaterThanOrEqual(raw.min_conf);
        if (raw.max_conf !== undefined) expect(match!.confidence!).toBeLessThanOrEqual(raw.max_conf);
      }
      expect(blocked.map((b) => b.reason).sort()).toEqual([...(c.scripted.blocked ?? [])].sort());
      // Every kept constraint belongs to the author of its source message.
      for (const k of kept) {
        const src = messages.find((m) => m.messageId === k.messageId)!;
        expect(k.constraint.userId).toBe(src.userId);
      }
    });
  }
});
