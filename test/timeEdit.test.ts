import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { parseTimeEdit } from "../src/core/timeEdit";
import { ScriptedLLM, type ScriptedConstraint } from "../src/llm/scripted";
import { makeSession } from "./helpers";

const prefer = (start: string, end: string): ScriptedConstraint[] => [
  { kind: "prefer", start_local: start, end_local: end, recurrence: null, confidence: 0.7 },
];

// Clock: Wed 9 Dec 2026, Singapore.
const CHAT: Record<string, ScriptedConstraint[]> = {
  "free sat 8pm": prefer("2026-12-12T20:00", "2026-12-12T23:00"),
  "free sun 2pm": prefer("2026-12-13T14:00", "2026-12-13T18:00"),
};

/** A two-person group with a vote on the card: A = Sat 8 PM (and B = Sun 2 PM when `two`). */
async function voteOpen(two = false) {
  const s = makeSession({ llm: new ScriptedLLM({ byText: CHAT }), listenMode: "session", personas: [
    { id: "ana", name: "Ana", username: "ana", admin: true },
    { id: "ben", name: "Ben", username: "benny" },
  ] });
  await s.addBot();
  await s.tapLabel("ana", "Enable", { kind: "consent" });
  await s.say("ana", "@letsmeetbot");
  await s.say("ana", "free sat 8pm");
  await s.say("ben", "free sat 8pm");
  if (two) await s.say("ben", "free sun 2pm");
  await s.say("ana", "/plan");
  return s;
}

type MetaSlot = { letter: string; start: string; end: string; when: string; yes: string[] };
const card = (s: Awaited<ReturnType<typeof voteOpen>>) => {
  const v = s.platform.last(s.groupId, "vote")!;
  return { text: v.text, durationMin: v.meta!.durationMin as number, slots: v.meta!.slots as MetaSlot[] };
};

describe("changing the vote from a reply", () => {
  it("“we start 7pm” moves A to 7 PM and keeps its length", async () => {
    const s = await voteOpen();
    expect(card(s).slots[0]!.when).toBe("Sat 12 Dec · 8–11 PM");
    await s.say("ana", "we start 7pm", { replyToBot: true });
    const c = card(s);
    expect(c.slots).toHaveLength(1);
    expect(c.slots[0]!.when).toBe("Sat 12 Dec · 7–10 PM");
    expect(c.slots[0]!.yes).toEqual(["Ana"]); // whoever asked picks it
    // The note comes first, then the updated card as the newest message; the old card is deleted.
    const msgs = s.platform.messages(s.groupId);
    expect(msgs.at(-1)!.kind).toBe("vote");
    expect(msgs.at(-2)!.text).toMatch(/is now/);
    expect(s.platform.botMessages(s.groupId, "vote")).toHaveLength(1);
    expect(s.platform.last(s.groupId, "info")!.text).toMatch(/\*\*A\*\* is now \*\*Sat 12 Dec · 7–10 PM\*\*/);
  });

  it("“2 hours” changes every time's length and keeps the votes", async () => {
    const s = await voteOpen(true);
    await s.pick("ben", "A");
    await s.say("ben", "@letsmeetbot make it 2 hours");
    const c = card(s);
    expect(c.durationMin).toBe(120);
    expect(c.text).toContain("**LetsMeet** (2h)");
    expect(c.slots.map((x) => x.when)).toEqual(["Sat 12 Dec · 8–10 PM", "Sun 13 Dec · 2–4 PM"]);
    expect(c.slots[0]!.yes).toEqual(["Ben"]);
    expect(s.platform.last(s.groupId, "info")!.text).toMatch(/Every time is now \*\*2h\*\*/);
  });

  it("start and length in one reply: “start 7, 2 hours” gives 7–9 PM", async () => {
    const s = await voteOpen();
    await s.say("ana", "start 7, 2 hours", { replyToBot: true });
    expect(card(s).slots[0]!.when).toBe("Sat 12 Dec · 7–9 PM");
  });

  it("a letter picks the option; moving it clears other people's votes on it", async () => {
    const s = await voteOpen(true);
    const b = card(s).slots.find((x) => x.letter === "B")!;
    expect(b.when).toBe("Sun 13 Dec · 2–5 PM");
    await s.pick("ben", "B");
    await s.say("ana", "B 3pm instead", { replyToBot: true });
    const moved = card(s).slots.find((x) => x.letter === "B")!;
    expect(moved.when).toBe("Sun 13 Dec · 3–6 PM");
    expect(moved.yes).toEqual(["Ana"]);
    expect(s.platform.last(s.groupId, "info")!.text).toMatch(/Votes on \*\*B\*\* were cleared/);
    expect(card(s).slots.find((x) => x.letter === "A")!.when).toBe("Sat 12 Dec · 8–11 PM");
  });

  it("can move a time to another day", async () => {
    const s = await voteOpen();
    await s.say("ana", "move it to sunday 7pm", { replyToBot: true });
    expect(card(s).slots[0]!.when).toBe("Sun 13 Dec · 7–10 PM");
  });

  it("locks once everyone has picked the moved time", async () => {
    const s = await voteOpen();
    await s.say("ana", "we start 7pm", { replyToBot: true });
    await s.pick("ben", "A");
    expect(s.store.latestPlan(s.groupId)!.status).toBe("locked");
  });

  it("ignores replies that don't change anything, and says so for a time already on the card", async () => {
    const s = await voteOpen();
    const before = s.platform.botMessages(s.groupId).length;
    await s.say("ben", "ok nice", { replyToBot: true });
    expect(s.platform.botMessages(s.groupId).length).toBe(before);
    await s.say("ben", "8pm", { replyToBot: true });
    expect(s.platform.last(s.groupId)!.text).toMatch(/already how the card has it/);
  });

  it("refuses a time that has passed", async () => {
    const s = await voteOpen();
    await s.say("ana", "move it to today 9am", { replyToBot: true });
    expect(s.platform.last(s.groupId)!.text).toMatch(/already passed/);
  });

  it("a plain message (no reply, no tag) changes nothing", async () => {
    const s = await voteOpen();
    await s.say("ana", "we start 7pm");
    expect(card(s).slots[0]!.when).toBe("Sat 12 Dec · 8–11 PM");
  });
});

describe("parseTimeEdit", () => {
  const at = DateTime.fromISO("2026-12-09T10:00", { zone: "Asia/Singapore" });
  const p = (t: string) => parseTimeEdit(t, at);

  it("reads start times", () => {
    expect(p("we start 7pm")).toMatchObject({ hour: 19, minute: 0 });
    expect(p("start at 7")).toMatchObject({ hour: 19 });
    expect(p("7:30pm")).toMatchObject({ hour: 19, minute: 30 });
    expect(p("19:00")).toMatchObject({ hour: 19 });
    expect(p("11am")).toMatchObject({ hour: 11 });
    expect(p("jam 8")).toMatchObject({ hour: 20 });
    expect(p("7点")).toMatchObject({ hour: 19 });
    expect(p("@MyLetsMeetBot B 8pm")).toMatchObject({ hour: 20, letter: "B" });
  });

  it("reads lengths, without mistaking them for a start", () => {
    expect(p("3 hours")).toEqual({ durationMin: 180 });
    expect(p("gathering time is 3 hour")).toEqual({ durationMin: 180 });
    expect(p("make it 2h")).toEqual({ durationMin: 120 });
    expect(p("1.5 hours")).toEqual({ durationMin: 90 });
    expect(p("90 min")).toEqual({ durationMin: 90 });
    expect(p("three hours")).toEqual({ durationMin: 180 });
    expect(p("3小时")).toEqual({ durationMin: 180 });
    expect(p("start 7pm for 2 hours")).toMatchObject({ hour: 19, durationMin: 120 });
  });

  it("returns null when nothing changes", () => {
    for (const t of ["ok nice", "lol", "add Sat 3pm", "need 3 people", "A works", "Saturday", "I can't do 7pm", "free after 7pm", "busy till 9", "7点不行"]) expect(p(t)).toBeNull();
  });

  it("reads a day for a move", () => {
    expect(p("move it to sunday")!.day!.toISODate()).toBe("2026-12-13");
    expect(p("friday 8pm")).toMatchObject({ hour: 20 });
  });
});
