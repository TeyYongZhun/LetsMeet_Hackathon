import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { prefilter } from "../src/core/prefilter";
import type { Session } from "../src/sim/session";
import { enabledSession } from "./helpers";

const TZ = "Asia/Singapore";

type CardSlot = { letter: string; start: string; when: string; yes: string[] };
const card = (s: Session) => (s.platform.last(s.groupId, "vote")!.meta as { slots: CardSlot[] }).slots;
const weekday = (iso: string) => DateTime.fromISO(iso).setZone(TZ).toFormat("ccc");
const pinnedKinds = (s: Session) =>
  s.platform.botMessages(s.groupId).filter((m) => s.platform.pinned.has(`${m.chatId}|${m.id}`)).map((m) => m.kind);

describe("meet-up phrases start the 'find a time?' question", () => {
  it.each(["lets meet tomorrow", "can meet tmr?", "jom makan sat", "anyone down to meet next week", "wanna hang out this weekend"])("%s", (t) => {
    expect(prefilter(t).intent).toBe(true);
  });

  it("asks before planning when someone says 'lets meet tomorrow'", async () => {
    const s = await enabledSession();
    await s.say("ben", "lets meet tomorrow");
    const prompt = s.platform.last(s.groupId, "intent_prompt");
    expect(prompt?.text).toMatch(/find a time/i);
    expect(prompt?.buttons.flat().map((b) => b.label).join(" ")).toMatch(/tomorrow/i);
    expect(s.store.activePlan(s.groupId)).toBeNull(); // nothing starts until someone taps Yes
  });
});

describe("the vote card follows the chat", () => {
  it("someone who says they can't do a time they picked loses that pick", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend");
    const sun = card(s).find((x) => weekday(x.start) === "Sun")!;
    await s.pick("ben", sun.letter);
    expect(card(s).find((x) => x.letter === sun.letter)!.yes).toEqual(["Ben"]);
    await s.say("ben", "busy sunday");
    await s.flush();
    expect(card(s).find((x) => x.letter === sun.letter)?.yes ?? []).not.toContain("Ben");
  });

  it("an option most people now can't make is swapped for a new time, and the group is told (times only)", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend");
    expect(card(s).some((x) => weekday(x.start) === "Fri")).toBe(true);
    for (const p of ["ben", "chloe", "dev"]) await s.say(p, "busy friday");
    await s.flush();
    const after = card(s);
    expect(after).toHaveLength(3);
    expect(after.some((x) => weekday(x.start) === "Fri")).toBe(false);
    const note = s.platform.last(s.groupId, "info")!;
    expect(note.text).toMatch(/Updated the times/);
    expect(note.text).not.toMatch(/Ben|Chloe|Dev|busy/);
  });

  it("a time people say works replaces an option nobody has voted for", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan");
    expect(card(s).some((x) => weekday(x.start) === "Thu")).toBe(false);
    await s.say("ana", "free after 7pm on thursday");
    await s.say("ben", "free after 7pm on thursday");
    await s.flush();
    const thu = card(s).find((x) => weekday(x.start) === "Thu");
    expect(thu?.when).toMatch(/Thu 10 Dec/);
    expect(s.platform.last(s.groupId, "info")!.text).toMatch(/Updated the times/);
  });

  it("an option someone already voted for is never swapped just for a better time", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan");
    const before = card(s);
    for (const x of before) await s.pick("maya", x.letter);
    await s.say("ana", "free after 7pm on thursday");
    await s.say("ben", "free after 7pm on thursday");
    await s.flush();
    expect(card(s).map((x) => x.start)).toEqual(before.map((x) => x.start));
  });
});

describe("final check before locking", () => {
  async function winner() {
    const s = await enabledSession({ confirmBeforeLock: true });
    await s.say("ana", "/plan this weekend");
    const a = card(s)[0]!;
    await s.pick("ana", a.letter);
    await s.pick("ben", a.letter);
    await s.pick("chloe", a.letter);
    return { s, a };
  }

  it("asks the organizer and pins the question instead of locking straight away", async () => {
    const { s } = await winner();
    expect(s.store.latestPlan(s.groupId)!.status).toBe("confirming");
    expect(s.platform.last(s.groupId, "confirm")!.text).toMatch(/Final check/);
    expect(pinnedKinds(s)).toEqual(["confirm"]);
    expect(s.platform.botMessages(s.groupId, "lock")).toHaveLength(0);
    expect((await s.pick("dev", "B")).toast).toMatch(/waiting for the organizer/i);
  });

  it("only the organizer or an admin can answer", async () => {
    const { s } = await winner();
    expect((await s.tapLabel("maya", "Yes, lock it", { kind: "confirm" })).toast).toMatch(/Only Ana/);
    expect(s.store.latestPlan(s.groupId)!.status).toBe("confirming");
  });

  it("Yes locks it, sends the calendar file and pins the final result", async () => {
    const { s, a } = await winner();
    await s.tapLabel("ana", "Yes, lock it", { kind: "confirm" });
    const plan = s.store.latestPlan(s.groupId)!;
    expect(plan.status).toBe("locked");
    expect(s.platform.last(s.groupId, "lock")!.text).toContain(a.when.split(" · ")[0]!);
    expect(s.platform.files.size).toBe(1);
    expect(pinnedKinds(s)).toEqual(["lock"]);
    expect(s.platform.last(s.groupId, "confirm")!.text).toMatch(/confirmed by Ana/);
  });

  it("No reopens voting with fresh times that skip the rejected one", async () => {
    const { s, a } = await winner();
    await s.tapLabel("ana", "No, find other times", { kind: "confirm" });
    const plan = s.store.latestPlan(s.groupId)!;
    expect(plan.status).toBe("voting");
    expect(plan.round).toBe(2);
    expect(card(s).map((x) => x.start)).not.toContain(a.start);
    expect(pinnedKinds(s)).toEqual([]);
  });

  it("nudges the organizer once, then expires an hour before the time", async () => {
    const { s } = await winner();
    await s.travel(3 * 3600_000 + 60_000);
    expect(s.platform.botMessages(s.groupId, "reminder").filter((m) => m.text.includes("pinned message"))).toHaveLength(1);
    await s.travel(3 * 24 * 3600_000, 30 * 60_000);
    expect(s.store.latestPlan(s.groupId)!.status).toBe("failed");
    expect(s.platform.last(s.groupId, "confirm")!.text).toMatch(/wasn't confirmed in time/);
    expect(pinnedKinds(s)).toEqual([]);
  });
});
