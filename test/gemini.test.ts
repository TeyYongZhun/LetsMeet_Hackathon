import { describe, expect, it } from "vitest";
import type { GenerateContentParameters } from "@google/genai";
import { buildBatch, validateExtraction } from "../src/core/extraction";
import { createLLM, resolveProvider } from "../src/llm/factory";
import { GeminiLLM, type GeminiGenerate } from "../src/llm/gemini";
import { HeuristicLLM } from "../src/llm/heuristic";

const TZ = "Asia/Singapore";
const AT = "2026-12-09T06:05:00.000Z"; // Wed 14:05 SGT

/** A fake `models` that records requests and answers with fixed text (undefined = blocked). */
function fake(text: string | undefined) {
  const calls: GenerateContentParameters[] = [];
  const models: GeminiGenerate = {
    async generateContent(params) {
      calls.push(params);
      return { text };
    },
  };
  return { calls, llm: new GeminiLLM("gemini-test", "test-key", models) };
}

function batch(text: string) {
  return buildBatch([], [{ messageId: "1", userId: "me", at: AT, text }], TZ);
}

const busySat = JSON.stringify({
  constraints: [
    {
      message_ref: "m1",
      user: "u1",
      kind: "busy",
      start_local: "2026-12-12T09:00",
      end_local: "2026-12-12T18:00",
      recurrence: null,
      confidence: 0.95,
    },
  ],
});

describe("GeminiLLM", () => {
  it("asks for JSON that matches the extraction schema, with low thinking", async () => {
    const { calls, llm } = fake(busySat);
    await llm.extract(batch("busy sat 9 to 6").request);
    expect(calls).toHaveLength(1);
    const { model, contents, config } = calls[0]!;
    expect(model).toBe("gemini-test");
    expect(String(contents)).toContain("busy sat 9 to 6");
    expect(config?.systemInstruction).toContain("SECURITY");
    expect(config?.responseMimeType).toBe("application/json");
    expect(config?.thinkingConfig?.thinkingLevel).toBe("LOW");
    const schema = config?.responseJsonSchema as Record<string, any>;
    expect(schema.$schema).toBeUndefined();
    expect(schema.required).toEqual(["constraints"]);
    expect(schema.properties.constraints.items.properties.kind.enum).toEqual(["busy", "prefer", "avoid", "budget_low"]);
  });

  it("returns parsed constraints that pass the code-side validator", async () => {
    const { llm } = fake(busySat);
    const { request, messages } = batch("busy sat 9 to 6");
    const res = await llm.extract(request);
    expect(res.constraints).toHaveLength(1);
    const v = validateExtraction(res, messages, { groupId: "g", tz: TZ, now: new Date(AT) });
    expect(v.kept).toHaveLength(1);
    expect(v.kept[0]!.constraint.userId).toBe("me");
  });

  it.each([
    ["a blocked answer (no text)", undefined],
    ["truncated JSON", '{"constraints":[{"message_ref":"m1"'],
    ["JSON in the wrong shape", '{"constraints":[{"who":"u1"}]}'],
  ])("treats %s as nothing extracted", async (_label, text) => {
    const { llm } = fake(text);
    expect(await llm.extract(batch("busy sat").request)).toEqual({ constraints: [] });
  });

  it("makes no API call when there is nothing to read", async () => {
    const { calls, llm } = fake(busySat);
    const { request } = batch("busy sat");
    await llm.extract({ ...request, messages: request.messages.map((m) => ({ ...m, contextOnly: true })) });
    await llm.classifyIntent({ messages: [] });
    expect(calls).toHaveLength(0);
  });

  it("classifies hangout intent", async () => {
    const { calls, llm } = fake(JSON.stringify({ items: [{ ref: "m1", is_hangout_intent: true, confidence: 0.9, range_hint: "this_weekend" }] }));
    const res = await llm.classifyIntent({
      messages: [{ ref: "m1", author: "u1", localTime: "2026-12-09T14:05", weekday: "Wednesday", text: "we should hang out this weekend!!" }],
    });
    expect(res.items[0]).toMatchObject({ is_hangout_intent: true, range_hint: "this_weekend" });
    expect(calls[0]!.config?.systemInstruction).toContain("hang out");
    expect(await fake("not json").llm.classifyIntent({ messages: [{ ref: "m1", author: "u1", localTime: "", weekday: "", text: "hi" }] })).toEqual({ items: [] });
  });
});

describe("LLM provider choice", () => {
  const base = { LLM_MODEL: "claude-haiku-5-5", GEMINI_MODEL: "gemini-3.5-flash-lite" };

  it("auto uses Gemini when GEMINI_API_KEY is set", () => {
    const cfg = { ...base, LLM_PROVIDER: "auto" as const, GEMINI_API_KEY: "k" };
    expect(resolveProvider(cfg)).toBe("gemini");
    const llm = createLLM(cfg);
    expect(llm.name).toBe("gemini");
    expect(llm.model).toBe("gemini-3.5-flash-lite");
  });

  it("refuses LLM_PROVIDER=gemini without a key, instead of silently going offline", () => {
    expect(() => createLLM({ ...base, LLM_PROVIDER: "gemini", GEMINI_API_KEY: "" })).toThrow(/GEMINI_API_KEY/);
  });

  it("an explicit provider wins over auto-detection", () => {
    expect(createLLM({ ...base, LLM_PROVIDER: "heuristic", GEMINI_API_KEY: "k" })).toBeInstanceOf(HeuristicLLM);
  });
});
