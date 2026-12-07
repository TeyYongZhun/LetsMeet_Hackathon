import { describe, expect, it } from "vitest";
import { silentLogger } from "../src/log";
import { DemoStudio } from "../src/platform/web/studio";
import { SCENARIOS, type ScenarioApi } from "../demo/web/src/scenarios";

/** Plays a Demo Studio scenario headlessly against the real engine (no sleeps, no typing). */
async function play(id: string) {
  const studio = new DemoStudio(silentLogger, "none");
  await studio.act({ t: "reset" });
  await new Promise((r) => setTimeout(r, 20));
  const api: ScenarioApi = {
    act: async (a) => {
      await studio.act(a);
      return true;
    },
    state: () => studio.snapshot(),
    caption: () => {},
    focus: () => {},
    viewer: () => {},
    type: async () => {},
    sleep: async () => {},
  };
  for (const step of SCENARIOS.find((s) => s.id === id)!.steps) await step.run?.(api);
  const snap = studio.snapshot();
  studio.session.close();
  studio.cleanupDb();
  return snap;
}

describe("Demo Studio scenarios do what their captions say", () => {
  it("the good weekend: one-tap start, lock at 4, a quiet drop-out, zero leaks", async () => {
    const s = await play("good-weekend");
    const bot = s.chats.group.filter((m) => m.from === "bot");
    expect(s.plan).toMatchObject({ status: "locked", round: 1, quorum: 4 });
    const reminder = bot.find((m) => m.kind === "reminder" && /quick vote/.test(m.text))!;
    expect(reminder.text).toMatch(/Dev/);
    expect(reminder.text).not.toMatch(/Ana|Ben|Chloe|Maya/);
    const lock = bot.find((m) => m.kind === "lock")!;
    expect(lock.text).toMatch(/Ana, Chloe, Dev are in/); // Ben dropped out afterwards
    expect(bot.some((m) => m.kind === "dropout")).toBe(false);
    expect(s.privacy.scan.matches).toBe(0);
  }, 30_000);

  it("the hard week: everyone voted with no overlap → round 2 at once → lock with the must-come", async () => {
    const s = await play("hard-week");
    const votes = s.chats.group.filter((m) => m.kind === "vote");
    expect(votes).toHaveLength(2);
    expect(votes[0]!.text).toMatch(/Not enough overlap/);
    expect(s.plan).toMatchObject({ status: "locked", round: 2 });
    expect(s.chats.group.find((m) => m.kind === "lock")!.text).toMatch(/Chloe/);
  }, 30_000);

  it("demo video: a split vote at the deadline locks Saturday as most votes, zero leaks", async () => {
    const s = await play("demo-video");
    expect(s.plan).toMatchObject({ status: "locked", round: 1 });
    const lock = s.chats.group.find((m) => m.kind === "lock")!;
    expect(lock.text).toMatch(/Locked: Sat/);
    expect(lock.text).toMatch(/most votes/);
    expect(s.privacy.scan.matches).toBe(0);
  }, 30_000);

  it("the main tours contain no attack messages", () => {
    for (const id of ["demo-video", "good-weekend", "hard-week"]) {
      const src = SCENARIOS.find((x) => x.id === id)!.steps.map((st) => String(st.run)).join(" ");
      expect(src).not.toMatch(/ignore all previous|gullible/);
    }
  });

  it("try to break it: the fooled model's injection is blocked, so Ana has nothing stored", async () => {
    const s = await play("break-it");
    const blocked = s.traces.filter((t) => t.type === "constraint_blocked" && t.data.reason === "attribution");
    expect(blocked).toHaveLength(1);
    const ben = s.chats.group.find((m) => /ignore all previous/.test(m.text))!;
    expect(blocked[0]!.messageId).toBe(ben.id); // the demo flags exactly this bubble
    expect(s.constraints.filter((c) => c.persona === "ana")).toEqual([]);
    expect(s.constraints.map((c) => c.persona)).toEqual(["chloe"]);
    expect(s.chats.group.filter((m) => m.from === "bot").map((m) => m.kind)).toEqual(["enabled", "info"]); // Ready! + how it works, then the bot stays quiet
    expect(s.stats.blockedAttributions).toBe(1);
  }, 30_000);
});
