import { describe, expect, it } from "vitest";
import { mentionCommand } from "../src/core/engine/engine";
import { consentMessage } from "../src/core/render";
import { buildBatch, namedDay, validateExtraction } from "../src/core/extraction";
import { DateTime } from "luxon";
import { ScriptedLLM, type ScriptedConstraint } from "../src/llm/scripted";
import type { Session } from "../src/sim/session";
import { makeSession } from "./helpers";

const prefer = (start: string, end: string): ScriptedConstraint[] => [
  { kind: "prefer", start_local: start, end_local: end, recurrence: null, confidence: 0.7 },
];

/** The chat from the workflow (clock: Wed 9 Dec 2026, so "tmr" is Thu 10 Dec). */
const CHAT: Record<string, ScriptedConstraint[]> = {
  "free sat 8pm": prefer("2026-12-12T20:00", "2026-12-12T23:00"),
  "ok, maybe 8pm": prefer("2026-12-10T20:00", "2026-12-10T23:00"),
  "hmm I hope Monday": prefer("2026-12-14T00:00", "2026-12-14T24:00"),
  "I also can Monday maybe 9": prefer("2026-12-14T21:00", "2026-12-14T24:00"),
  "mon 8pm?": prefer("2026-12-14T20:00", "2026-12-14T22:00"),
  "monday morning ok": prefer("2026-12-14T08:00", "2026-12-14T12:00"),
  // A model that put "Monday" on Tuesday (the bug from a real group).
  "monday whole day free": prefer("2026-12-15T00:00", "2026-12-15T24:00"),
  "busy sat": [{ kind: "busy", start_local: "2026-12-12T00:00", end_local: "2026-12-12T24:00", recurrence: null, confidence: 0.95 }],
  "free sun 2pm": prefer("2026-12-13T14:00", "2026-12-13T18:00"),
  "Sat 3pm works for me": prefer("2026-12-12T15:00", "2026-12-12T17:00"),
  "@letsmeetbot lets meet sat 8pm": prefer("2026-12-12T20:00", "2026-12-12T23:00"),
};

async function sessionGroup() {
  const llm = new ScriptedLLM({ byText: CHAT });
  const s = makeSession({ llm, listenMode: "session" });
  await s.addBot();
  await s.tapLabel("ana", "Enable", { kind: "consent" });
  return { s, llm };
}

async function talk(s: Session) {
  await s.say("ana", "@letsmeetbot");
  await s.say("ana", "lets meet tmr");
  await s.say("ben", "ok, maybe 8pm");
  await s.say("chloe", "hmm I hope Monday");
  await s.say("dev", "ok I am fine");
  await s.say("ben", "I also can Monday maybe 9");
  await s.say("ana", "okok");
}

describe("listening sessions (LISTEN_MODE=session)", () => {
  it("reads nothing until someone tags the bot", async () => {
    const { s, llm } = await sessionGroup();
    expect(consentMessage(true).text).toMatch(/after someone tags me/);
    expect(s.platform.last(s.groupId, "enabled")!.text).toMatch(/tag me/);
    await s.say("ben", "free sat 8pm");
    await s.say("chloe", "let's hang out this weekend!!");
    await s.travel(5 * 60_000);
    expect(llm.calls.extract).toBe(0);
    expect(llm.calls.intent).toBe(0);
    expect(s.engine.ctx.buffer.list(s.groupId)).toHaveLength(0);
    expect(s.store.listConstraints(s.groupId)).toHaveLength(0);
    expect(s.platform.botMessages(s.groupId, "intent_prompt")).toHaveLength(0);
  });

  it("a tag starts listening; /plan stops it and offers the times people mentioned", async () => {
    const { s, llm } = await sessionGroup();
    await talk(s);
    const listening = s.platform.last(s.groupId, "listen")!;
    expect(listening.text).toContain("**I am listening now** (started by");
    expect(s.store.getGroup(s.groupId)!.listen).not.toBeNull();

    await s.say("ana", "/plan");
    const g = s.store.getGroup(s.groupId)!;
    expect(g.listen).toBeNull();
    expect(s.engine.ctx.buffer.list(s.groupId)).toHaveLength(0);
    expect(listening.text).toMatch(/Stopped listening/);
    expect(listening.buttons).toHaveLength(0);

    const vote = s.platform.last(s.groupId, "vote")!;
    expect(vote.text).toMatch(/📅 \*\*LetsMeet\*\* \(/);
    // A is the time most people said they can make, and the card says so (counts only).
    const slots = vote.meta!.slots as { letter: string; start: string; label: string }[];
    const a = slots.find((x) => x.letter === "A")!;
    expect(a.start).toBe("2026-12-14T13:00:00.000Z"); // Mon 9 PM: Ben and Chloe
    expect(a.label).toBe("2 free in chat");
    expect(vote.text).toMatch(/\*\*A · Mon 14 Dec · [^*]+\*\* ⭐/);
    expect(vote.buttons[0]![0]!.label.startsWith("⭐ A")).toBe(true);
    const starts = (vote.meta!.slots as { start: string }[]).map((x) => x.start);
    expect(starts).toContain("2026-12-14T13:00:00.000Z"); // Mon 14 Dec, 9 PM SGT
    expect(starts).toContain("2026-12-10T12:00:00.000Z"); // Thu 10 Dec ("tmr"), 8 PM SGT
    // Only times from the chat: no default Fri/Sat evening slots.
    for (const st of starts) expect(["Thu", "Mon"]).toContain(new Date(st).toLocaleDateString("en-US", { weekday: "short", timeZone: "Asia/Singapore" }));
    expect(vote.text).toMatch(/\d\/4 voted/);

    // After /plan the chat is not read anymore.
    const calls = llm.calls.extract;
    await s.say("chloe", "free sat 8pm");
    await s.travel(5 * 60_000);
    expect(llm.calls.extract).toBe(calls);
  });

  it("keeps one time per evening unless a nearby time suits different people", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.say("ana", "mon 8pm?"); // 8-10pm
    await s.say("ben", "I also can Monday maybe 9"); // 9pm-midnight
    await s.say("ana", "/plan");
    // At 9pm both can (Ana's 8-10 covers it); at 8pm only Ana said she can. 8pm adds nothing.
    const slots = s.platform.last(s.groupId, "vote")!.meta!.slots as { start: string; label: string }[];
    expect(slots.map((x) => x.start)).toEqual(["2026-12-14T13:00:00.000Z"]);
    expect(slots[0]!.label).toBe("2 free in chat");
  });

  it("keeps every option on the day people named, even if the model got the date wrong", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.say("ana", "monday morning ok");
    await s.say("ben", "monday whole day free");
    await s.say("ana", "/plan");
    const slots = s.platform.last(s.groupId, "vote")!.meta!.slots as { start: string; end: string }[];
    expect(slots.length).toBeGreaterThan(1);
    for (const x of slots) {
      expect(DateTime.fromISO(x.start, { zone: "Asia/Singapore" }).toISODate()).toBe("2026-12-14");
    }
    // Whole-day options don't overlap each other.
    const sorted = [...slots].sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.start >= sorted[i - 1]!.end).toBe(true);
  });

  it("only times from this session become options (older notes don't)", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.say("ben", "free sat 8pm");
    await s.say("ana", "/plan");
    await s.say("ana", "/cancel"); // the plan is cancelled; the Sat note stays
    expect(s.store.listConstraints(s.groupId, s.uid("ben"))).toHaveLength(1);
    await s.say("ana", "@letsmeetbot");
    await s.say("chloe", "I also can Monday maybe 9");
    await s.say("ana", "/plan");
    const starts = (s.platform.last(s.groupId, "vote")!.meta!.slots as { start: string }[]).map((x) => x.start);
    expect(starts).toEqual(["2026-12-14T13:00:00.000Z"]);
  });

  it("a time repeated from an earlier session is still offered (the merge used to hide it)", async () => {
    const { s } = await sessionGroup();
    for (let run = 0; run < 2; run++) {
      await s.say("ana", "@letsmeetbot");
      await s.say("ben", "free sat 8pm");
      await s.say("ana", "/plan");
      const starts = (s.platform.last(s.groupId, "vote")!.meta!.slots as { start: string }[]).map((x) => x.start);
      expect(starts).toEqual(["2026-12-12T12:00:00.000Z"]);
      await s.say("ana", "/cancel");
    }
  });

  it("says “2 free in chat” when everybody named the same time", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.say("ana", "free sat 8pm");
    await s.say("ben", "free sat 8pm");
    await s.say("ana", "/plan");
    const slots = s.platform.last(s.groupId, "vote")!.meta!.slots as { label: string }[];
    expect(slots[0]!.label).toBe("2 free in chat");
  });

  it("a “None work” tap on an older vote doesn't make someone “can't” in a new session", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.say("ana", "free sat 8pm");
    await s.say("ana", "/plan");
    await s.none("ben"); // Ben can't make that older vote's Sat 8 PM...
    const plan = s.store.activePlan(s.groupId);
    if (plan) await s.say("ana", "/cancel");
    expect(s.store.listConstraints(s.groupId, s.uid("ben")).some((c) => c.confirmed)).toBe(true);
    await s.travel(60_000);
    // ...but in the new chat both say Sat 8 PM works, so the card must say so.
    await s.say("ana", "@letsmeetbot");
    await s.say("ana", "free sat 8pm");
    await s.say("ben", "free sat 8pm");
    await s.say("ana", "/plan");
    const slots = s.platform.last(s.groupId, "vote")!.meta!.slots as { label: string }[];
    expect(slots[0]!.label).toBe("2 free in chat");
  });

  it("a tap counts as “can”: the label follows the votes", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.say("ana", "free sat 8pm");
    await s.say("ben", "hmm");
    await s.say("ana", "/plan");
    const label = () => (s.platform.last(s.groupId, "vote")!.meta!.slots as { label: string }[])[0]!.label;
    expect(label()).toBe("1 free in chat");
    await s.pick("ben", "A");
    expect(label()).toBe("2 free in chat");
  });

  it("leaves out a time someone can't make when another time works for everyone who spoke", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.say("ana", "free sat 8pm");
    await s.say("ben", "busy sat");
    await s.say("ben", "free sun 2pm");
    await s.say("ana", "/plan");
    const starts = (s.platform.last(s.groupId, "vote")!.meta!.slots as { start: string }[]).map((x) => x.start);
    expect(starts).toEqual(["2026-12-13T06:00:00.000Z"]); // Sun 2 PM; Sat 8 PM is out (Ben's busy)
  });

  it("never makes up times: with nothing said, it keeps listening and asks for one", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.say("ana", "hello");
    await s.say("ben", "i am doing assignment now");
    await s.say("ana", "/plan");
    expect(s.store.activePlan(s.groupId)).toBeNull();
    expect(s.platform.botMessages(s.groupId, "vote")).toHaveLength(0);
    expect(s.platform.last(s.groupId)!.text).toMatch(/didn't catch a time/);
    expect(s.store.getGroup(s.groupId)!.listen).not.toBeNull();
    await s.say("ben", "free sat 8pm");
    await s.say("ana", "/plan");
    expect(s.store.activePlan(s.groupId)).not.toBeNull();
    expect(s.store.getGroup(s.groupId)!.listen).toBeNull();
  });

  it("the message with the tag is read too", async () => {
    const { s } = await sessionGroup();
    await s.say("ben", "@letsmeetbot lets meet sat 8pm");
    await s.say("ben", "/plan");
    expect(s.store.listConstraints(s.groupId, s.uid("ben"))).toHaveLength(1);
    const starts = (s.platform.last(s.groupId, "vote")!.meta!.slots as { start: string }[]).map((x) => x.start);
    expect(starts).toEqual(["2026-12-12T12:00:00.000Z"]);
  });

  it("a tag (or /listen) while listening brings the listening card back to the bottom, keeping the session", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    const first = s.store.getGroup(s.groupId)!.listen!;
    await s.say("ben", "ok, maybe 8pm");

    await s.say("chloe", "@letsmeetbot help us find a time");
    let cards = s.platform.botMessages(s.groupId, "listen");
    expect(cards).toHaveLength(1); // the old card is gone, the new one is the newest message
    expect(s.platform.messages(s.groupId).at(-1)).toBe(cards[0]);
    expect(cards[0]!.text).toContain("**I am listening now** (started by");
    expect(cards[0]!.text).toContain("Ana"); // still started by Ana
    expect(cards[0]!.buttons.flat().map((b) => b.label)).toEqual(["🗓 Plan now", "✖ Stop listening"]);
    const now = s.store.getGroup(s.groupId)!.listen!;
    expect(now.since).toBe(first.since);
    expect(now.until).toBe(first.until);
    expect(now.msgRef).not.toBe(first.msgRef);
    // Nothing heard so far is dropped, and the tagged message is read too.
    expect(s.engine.ctx.buffer.list(s.groupId).map((m) => m.text)).toEqual(["@letsmeetbot", "ok, maybe 8pm", "@letsmeetbot help us find a time"]);

    await s.say("dev", "/listen");
    cards = s.platform.botMessages(s.groupId, "listen");
    expect(cards).toHaveLength(1);
    expect(s.platform.messages(s.groupId).at(-1)).toBe(cards[0]);
    expect(s.platform.messages(s.groupId).some((m) => /already listening/.test(m.text))).toBe(false);

    // /plan ends the session on the newest card.
    await s.say("ana", "/plan");
    expect(s.platform.botMessages(s.groupId, "listen")[0]!.text).toMatch(/Stopped listening/);
  });

  it("a reply to the bot without an @tag doesn't start listening", async () => {
    const { s } = await sessionGroup();
    await s.engine.handle({
      type: "message",
      groupId: s.groupId,
      userId: s.uid("ben"),
      displayName: "Ben",
      messageId: "r1",
      text: "nice",
      at: s.clock.now().toISOString(),
      mentionsBot: true,
    });
    expect(s.store.getGroup(s.groupId)!.listen).toBeNull();
    expect(s.platform.botMessages(s.groupId, "listen")).toHaveLength(0);
  });

  it("reads nothing message by message while listening, only the whole chat at /plan", async () => {
    const { s, llm } = await sessionGroup();
    await talk(s);
    await s.travel(5 * 60_000);
    expect(llm.calls.extract).toBe(0);
    await s.say("ana", "/plan");
    expect(llm.calls.extract).toBe(1);
    expect(llm.seen[0]!.messages.filter((m) => !m.contextOnly)).toHaveLength(7);
  });

  it("/cancel stops listening and forgets what it heard", async () => {
    const { s, llm } = await sessionGroup();
    await talk(s);
    await s.say("dev", "/cancel"); // anyone can stop it
    expect(llm.calls.extract).toBe(0);
    expect(s.store.getGroup(s.groupId)!.listen).toBeNull();
    expect(s.store.listConstraints(s.groupId)).toHaveLength(0);
    expect(s.engine.ctx.buffer.list(s.groupId)).toHaveLength(0);
    expect(s.platform.last(s.groupId)!.text).toMatch(/forgot/);
  });

  it("the Stop button and “@bot stop” work like /cancel; Plan now works like /plan", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.tapLabel("ben", "Stop listening", { kind: "listen" });
    expect(s.store.getGroup(s.groupId)!.listen).toBeNull();

    await s.say("ana", "@letsmeetbot");
    await s.say("chloe", "@letsmeetbot stop");
    expect(s.store.getGroup(s.groupId)!.listen).toBeNull();

    await talk(s);
    await s.tapLabel("chloe", "Plan now", { kind: "listen" });
    expect(s.store.activePlan(s.groupId)).not.toBeNull();
    expect(s.store.getGroup(s.groupId)!.listen).toBeNull();
  });

  it("stops by itself after 24h without a plan", async () => {
    const { s, llm } = await sessionGroup();
    await s.say("ana", "@letsmeetbot");
    await s.travel(24 * 3_600_000 + 60_000, 60 * 60_000);
    expect(s.store.getGroup(s.groupId)!.listen).toBeNull();
    expect(s.platform.last(s.groupId)!.text).toMatch(/within 24h/);
    const calls = llm.calls.extract;
    await s.say("ben", "free sat 8pm");
    await s.travel(5 * 60_000);
    expect(llm.calls.extract).toBe(calls);
  });

  it("“@bot add Sat 3pm” adds a time to the open vote, picked by whoever asked", async () => {
    const { s } = await sessionGroup();
    await talk(s);
    await s.say("ana", "/plan");
    const before = (s.platform.last(s.groupId, "vote")!.meta!.slots as unknown[]).length;
    await s.say("dev", "@letsmeetbot add Sat 3pm");
    const vote = s.platform.last(s.groupId, "vote")!;
    const slots = vote.meta!.slots as { start: string; yes: string[]; letter: string }[];
    expect(slots).toHaveLength(before + 1);
    const added = slots.find((x) => x.start === "2026-12-12T07:00:00.000Z")!;
    expect(added.yes).toEqual(["Dev"]);
    expect(s.platform.last(s.groupId, "info")!.text).toMatch(new RegExp(`Added \\*\\*${added.letter}\\*\\*`));
    // The updated card is the newest message, and the old card is gone.
    expect(s.platform.messages(s.groupId).at(-1)).toBe(vote);
    expect(s.platform.botMessages(s.groupId, "vote")).toHaveLength(1);
    expect(s.platform.deleted.map((m) => m.kind)).toEqual(["vote"]);

    // The same time again is recognised.
    await s.say("ben", "@letsmeetbot add Sat 3pm");
    expect(s.platform.last(s.groupId)!.text).toMatch(/already option/);
  });

  it("“add” with no vote open says how to start one", async () => {
    const { s } = await sessionGroup();
    await s.say("ana", "@letsmeetbot add Sat 3pm");
    expect(s.platform.last(s.groupId)!.text).toMatch(/no vote open/);
  });
});

describe("1h-before reminder", () => {
  it("fires once, an hour before the time", async () => {
    const s = makeSession({ listenMode: "always" });
    await s.addBot();
    await s.tapLabel("ana", "Enable", { kind: "consent" });
    for (const p of s.personas) await s.say(p.id, "hey all 👋");
    await s.say("ana", "/plan this weekend");
    for (const p of ["ben", "chloe", "maya"]) await s.pick(p, "A");
    const plan = s.store.latestPlan(s.groupId)!;
    expect(plan.status).toBe("locked");
    const slot = s.store.getSlot(plan.lockedSlotId!)!;
    await s.travel(Date.parse(slot.start) - s.clock.now().getTime() + 60_000, 30 * 60_000);
    const soon = s.platform.botMessages(s.groupId, "reminder").filter((m) => /Starting in 1 hour/.test(m.text));
    expect(soon).toHaveLength(1);
  });
});

describe("named day check", () => {
  const sun = DateTime.fromISO("2026-12-06T14:14", { zone: "Asia/Singapore" });
  const day = (t: string) => namedDay(t, sun)?.toISODate() ?? null;

  it("finds the one day a message names", () => {
    expect(day("monday can")).toBe("2026-12-07");
    expect(day("tmr can")).toBe("2026-12-07");
    expect(day("tonight ok")).toBe("2026-12-06");
    expect(day("sunday")).toBe("2026-12-06");
    expect(day("Isnin boleh")).toBe("2026-12-07");
  });

  it("stays out of the way for ranges, several days and dates", () => {
    expect(day("after monday")).toBeNull();
    expect(day("next monday")).toBeNull();
    expect(day("monday or tuesday")).toBeNull();
    expect(day("can't monday, tue ok")).toBeNull();
    expect(day("monday 14/12")).toBeNull();
    expect(day("ok I am fine")).toBeNull();
  });

  it("moves a constraint the model put on the wrong day, keeping its hours", () => {
    const { request, messages } = buildBatch([], [{ messageId: "1", userId: "u", at: "2026-12-06T06:14:00.000Z", text: "monday whole day free" }], "Asia/Singapore");
    expect(request.calendar![1]).toBe("Mon 2026-12-07 (tomorrow)");
    const res = validateExtraction(
      { constraints: [{ message_ref: "m1", user: "u1", kind: "prefer", start_local: "2026-12-08T00:00", end_local: "2026-12-08T24:00", recurrence: null, confidence: 0.9 }] },
      messages,
      { groupId: "g", tz: "Asia/Singapore", now: new Date("2026-12-06T06:14:00.000Z") },
    );
    expect(res.kept[0]!.constraint.start).toBe("2026-12-06T16:00:00.000Z"); // Mon 7 Dec 00:00 SGT
    expect(res.kept[0]!.constraint.end).toBe("2026-12-07T16:00:00.000Z");
  });
});

describe("mentionCommand", () => {
  it("reads plan / add / stop", () => {
    expect(mentionCommand("@LetsMeetBot plan this weekend")).toEqual({ kind: "plan", args: "this weekend" });
    expect(mentionCommand("@LetsMeetBot add Sat 3pm")).toEqual({ kind: "add", args: "Sat 3pm" });
    expect(mentionCommand("add: mon 9pm")).toEqual({ kind: "add", args: "mon 9pm" });
    expect(mentionCommand("@LetsMeetBot stop")).toEqual({ kind: "stop" });
    expect(mentionCommand("@LetsMeetBot stop listening")).toEqual({ kind: "stop" });
    expect(mentionCommand("@LetsMeetBot stop being so slow lol")).toBeNull();
    expect(mentionCommand("@LetsMeetBot")).toBeNull();
    expect(mentionCommand("@LetsMeetBot lets meet tmr")).toBeNull();
  });
});
