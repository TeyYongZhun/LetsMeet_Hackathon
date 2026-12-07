import { describe, expect, it } from "vitest";
import { loadFixture } from "../src/sim/fixture";
import { needles, privacyCheck, scan, withSentinels } from "../src/sim/privacy";
import { ScriptedLLM } from "../src/llm/scripted";
import { enabledSession } from "./helpers";

describe("privacy: no raw text reaches disk or logs", () => {
  it("the scanner itself finds planted text (whole and 3-word runs)", () => {
    expect(needles("landing Sat 4pm from Bali")).toContain("landing sat 4pm");
    const hits = scan([{ where: "x", data: "....LANDING SAT 4PM...." }], ["landing Sat 4pm from Bali"]);
    expect(hits.length).toBeGreaterThan(0);
  });

  it("a full run (chatter, injection, votes, lock, drop-outs) leaves 0 matches in DB, WAL and logs", async () => {
    const fx = withSentinels(loadFixture("fixtures/chat1.json"));
    const r = await privacyCheck(fx);
    expect(r.llmSaw).toBeGreaterThan(5); // positive control: text flowed through the LLM
    expect(r.files.some((f) => f.endsWith(".db"))).toBe(true);
    expect(r.logLines).toBeGreaterThan(5);
    expect(r.leaks).toEqual([]);
  });

  it("stored rows hold only structured fields", async () => {
    const s = await enabledSession({
      llm: new ScriptedLLM({
        byText: {
          "sentinel-ABC busy sat": [
            { kind: "busy", start_local: "2026-12-12T00:00", end_local: "2026-12-13T00:00", recurrence: null, confidence: 0.7 },
          ],
        },
      }),
    });
    await s.say("ben", "sentinel-ABC busy sat");
    await s.flush();
    const dump = JSON.stringify(
      ["groups", "members", "constraints", "plans", "slots", "votes", "events"].map((t) => s.db.sqlite.prepare(`select * from ${t}`).all()),
    );
    expect(s.store.listConstraints(s.groupId, s.uid("ben"))).toHaveLength(1); // positive control
    expect(dump).not.toMatch(/sentinel-ABC/);
    // Nothing the bot says repeats what people wrote.
    for (const m of s.platform.botMessages(s.groupId)) expect(m.text).not.toMatch(/sentinel-ABC/);
  });
});

describe("expiry", () => {
  it("deletes constraints on tick once they expire (end + 24h)", async () => {
    const s = await enabledSession();
    await s.say("chloe", "landing Sat 4pm from Bali 🌴");
    await s.flush();
    const [c] = s.store.listConstraints(s.groupId, s.uid("chloe"));
    expect(c).toBeDefined();
    await s.travel(Date.parse(c!.expiresAt) - s.clock.now().getTime() - 60_000, 60 * 60_000);
    expect(s.store.listConstraints(s.groupId, s.uid("chloe"))).toHaveLength(1);
    await s.travel(2 * 60_000);
    expect(s.store.listConstraints(s.groupId, s.uid("chloe"))).toHaveLength(0);
  });
});
