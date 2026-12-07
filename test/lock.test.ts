import { describe, expect, it } from "vitest";
import { voteTimers } from "../src/core/schedule";
import { minimumYes } from "../src/core/voting";
import type { Session } from "../src/sim/session";
import { enabledSession, makeSession } from "./helpers";

const stamp = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** Moves the demo clock to just past `iso`, ticking along the way. */
async function travelTo(s: Session, iso: string) {
  await s.travel(Math.max(0, Date.parse(iso) - s.clock.now().getTime() + 60_000));
}

describe("lock rule", () => {
  it("locks once Yes ≥ quorum (ceil 60% of roster), closes the vote and posts .ics + Google Calendar", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend");
    const planId = s.store.activePlan(s.groupId)!.id;
    // Roster of 5 → quorum 3.
    await s.pick("ben", "A");
    await s.pick("chloe", "A");
    await s.pick("maya", "B");
    await s.pick("ana", "B");
    expect(s.store.getPlan(planId)!.status).toBe("voting");
    await s.pick("dev", "A");

    const plan = s.store.getPlan(planId)!;
    expect(plan.status).toBe("locked");
    const slot = s.store.getSlot(plan.lockedSlotId!)!;
    expect(slot.idx).toBe(0);

    const lock = s.platform.last(s.groupId, "lock")!;
    expect(lock.text).toMatch(/Locked/);
    expect(lock.text).toMatch(/We have a time/);
    expect(lock.text).toMatch(/Ben, Chloe, Dev are in/);
    const gcal = lock.buttons.flat().find((b) => b.url)!;
    expect(gcal.url).toMatch(/^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
    expect(gcal.url).toContain(encodeURIComponent(`${stamp(slot.start)}/${stamp(slot.end)}`));
    expect(lock.buttons.flat().some((b) => b.data === `pl:${plan.id}:cant`)).toBe(true);

    const fileMsg = s.groupMessages().find((m) => m.file)!;
    expect(fileMsg.file!.filename).toMatch(/\.ics$/);
    const ics = new TextDecoder().decode(s.platform.files.get(fileMsg.file!.id)!.data);
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain(`DTSTART:${stamp(slot.start)}`);
    expect(ics).toContain(`DTEND:${stamp(slot.end)}`);
    expect(ics).toContain(`UID:${plan.id}-${slot.id}@slotbot`);

    const vote = s.platform.last(s.groupId, "vote")!;
    expect(vote.buttons).toHaveLength(0);
    expect(vote.text).toMatch(/\*\*A · [^*]+\*\* 🔒/);
    expect((await s.tap("maya", vote, `v:${plan.id}:1:0`)).toast).toMatch(/closed/);

    const ev = s.store.listEvents(s.groupId).find((e) => e.type === "plan_locked")!;
    expect(ev.payload).toMatchObject({ planId, forced: false, yes: 3, round: 1 });
    expect(typeof ev.payload.minutesFromIntent).toBe("number");
    expect(typeof ev.payload.messagesFromIntent).toBe("number");
  });

  it("waits for every must-come person to pick the same option", async () => {
    const s = await enabledSession();
    await s.say("ben", "/plan this weekend must:@devr min:2");
    const planId = s.store.activePlan(s.groupId)!.id;
    await s.pick("ana", "A");
    await s.pick("chloe", "A");
    await s.pick("maya", "A");
    expect(s.store.getPlan(planId)!.status).toBe("voting");
    await s.pick("dev", "B");
    expect(s.store.getPlan(planId)!.status).toBe("voting");
    await s.pick("dev", "A");
    expect(s.store.getPlan(planId)!.status).toBe("locked");
  });

  it("lowering the headcount from Options can lock immediately", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend");
    const plan = s.store.activePlan(s.groupId)!;
    await s.pick("ana", "B");
    await s.pick("ben", "B");
    expect(s.store.getPlan(plan.id)!.status).toBe("voting");
    await s.tap("ana", s.platform.last(s.groupId, "vote")!, `aj:${plan.id}`);
    await s.tap("ana", s.platform.last(s.groupId, "adjust")!, `aj:${plan.id}:h:2`);
    expect(s.store.getPlan(plan.id)!.status).toBe("locked");
  });

  it("freezes the quorum when the vote starts, so a lurker voting can't move the goalposts", async () => {
    const s = makeSession();
    await s.addBot();
    await s.tapLabel("ana", "Enable", { kind: "consent" });
    for (const p of ["ana", "ben", "chloe"]) await s.say(p, "hey 👋");
    await s.say("ana", "/plan this weekend"); // roster 3 → locks at 2
    const plan = s.store.activePlan(s.groupId)!;
    expect(plan.flags.rosterAtStart).toBe(3);
    await s.pick("maya", "B");
    await s.pick("dev", "C"); // roster is now 5, which would mean 3
    expect(s.platform.last(s.groupId, "vote")!.text).toMatch(/locks at 2 votes/);
    expect(s.platform.last(s.groupId, "vote")!.text).toMatch(/2\/5 voted/);
    await s.pick("ana", "A");
    await s.pick("ben", "A");
    expect(s.store.getPlan(plan.id)!.status).toBe("locked");
  });
});

describe("minimumYes", () => {
  it("is about half the target and never below 2 (unless the target itself is lower)", () => {
    expect([1, 2, 3, 4, 5, 6, 8].map(minimumYes)).toEqual([1, 2, 2, 2, 3, 3, 4]);
  });
});

describe("reminder", () => {
  it("one group nudge halfway through, mentioning only the people who haven't voted", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend");
    const plan = s.store.activePlan(s.groupId)!;
    const t = voteTimers(plan);
    expect(Date.parse(t.reminder) - Date.parse(plan.roundStartedAt)).toBe((Date.parse(plan.deadline) - Date.parse(plan.roundStartedAt)) / 2);
    await s.pick("ana", "A");
    await s.none("ben");

    await travelTo(s, t.reminder);
    const group = s.platform.botMessages(s.groupId, "reminder");
    expect(group).toHaveLength(1);
    expect(group[0]!.text).toMatch(/Chloe/);
    expect(group[0]!.text).toMatch(/Dev/);
    expect(group[0]!.text).toMatch(/Maya/);
    expect(group[0]!.text).not.toMatch(/Ana|Ben/);
    expect(group[0]!.text).toMatch(/tap the times that work/);

    // Nothing is sent twice.
    await s.travel(2 * 3_600_000);
    expect(s.platform.botMessages(s.groupId, "reminder")).toHaveLength(1);
    expect(s.store.listEvents(s.groupId).filter((e) => e.type === "reminder_sent")).toHaveLength(1);
  });
});

describe("closing early: everyone voted", () => {
  it("the most-voted time locks right away when it has enough Yes", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend");
    const plan = s.store.activePlan(s.groupId)!;
    await s.pick("ana", "A");
    await s.pick("ben", "A");
    await s.pick("chloe", "B");
    await s.none("dev");
    expect(s.store.getPlan(plan.id)!.status).toBe("voting");
    await s.pick("maya", "C"); // last one in: A has 2 (≥ minimum 2 of quorum 3)

    const done = s.store.getPlan(plan.id)!;
    expect(done.status).toBe("locked");
    expect(s.store.getSlot(done.lockedSlotId!)!.idx).toBe(0);
    expect(s.platform.last(s.groupId, "lock")!.text).toMatch(/most votes when voting closed/);
    expect(s.platform.last(s.groupId, "vote")!.text).toMatch(/Locked \*\*A\*\* \(most votes\)/);
    expect(s.store.listEvents(s.groupId).find((e) => e.type === "plan_locked")!.payload).toMatchObject({ forced: true, yes: 2 });
    expect(s.store.listEvents(s.groupId).find((e) => e.type === "voting_closed")!.payload).toMatchObject({ why: "everyone_voted", outcome: "most_votes" });
  });

  it("weak overlap posts fresh times immediately, steered by None work, avoiding round 1", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend");
    const plan = s.store.activePlan(s.groupId)!;
    const round1 = s.store.listSlots(plan.id, 1);
    await s.pick("ana", "A");
    await s.pick("ben", "B");
    await s.pick("chloe", "C");
    await s.none("dev");
    await s.none("maya");

    const p2 = s.store.getPlan(plan.id)!;
    expect(p2).toMatchObject({ round: 2, status: "voting" });
    expect(p2.flags.reminded).toBeFalsy();
    expect(p2.flags.deadlineHandled).toBeFalsy();
    const round2 = s.store.listSlots(plan.id, 2);
    expect(round2.length).toBeGreaterThan(0);
    for (const n of round2) for (const o of round1) expect(n.start < o.end && o.start < n.end).toBe(false);

    const votes = s.platform.botMessages(s.groupId, "vote");
    expect(votes).toHaveLength(2);
    expect(votes[0]!.buttons).toHaveLength(0);
    expect(votes[0]!.text).toMatch(/Not enough overlap/);
    expect(votes[1]!.text).toMatch(/Round 2: fresh times/);
    expect(votes[1]!.text).toMatch(/0\/5 voted/);
    // Round-1 buttons are dead.
    expect((await s.tap("ben", votes[0]!, `v:${plan.id}:1:0`)).toast).toMatch(/earlier round|closed/);

    await s.pick("ana", "A");
    await s.pick("ben", "A");
    await s.pick("chloe", "A");
    const done = s.store.getPlan(plan.id)!;
    expect(done.status).toBe("locked");
    expect(s.store.getSlot(done.lockedSlotId!)!.round).toBe(2);
  });
});

describe("deadline", () => {
  it("locks the most-voted time if it has enough Yes (no organizer needed)", async () => {
    const s = await enabledSession();
    await s.say("ben", "/plan this weekend");
    const plan = s.store.activePlan(s.groupId)!;
    await s.pick("ana", "A");
    await s.pick("chloe", "A", "B");
    await s.none("dev");
    await travelTo(s, plan.deadline);
    const done = s.store.getPlan(plan.id)!;
    expect(done.status).toBe("locked");
    expect(s.store.getSlot(done.lockedSlotId!)!.idx).toBe(0);
    expect(s.platform.last(s.groupId, "lock")!.text).toMatch(/Ana, Chloe are in/);
    for (const m of s.platform.botMessages(s.groupId)) expect(m.text).not.toMatch(/Dev/);
  });

  it("a must-come person missing means fresh times instead of a lock", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend must:@chloe");
    const plan = s.store.activePlan(s.groupId)!;
    await s.pick("ana", "A");
    await s.pick("ben", "A");
    await travelTo(s, plan.deadline);
    const p2 = s.store.getPlan(plan.id)!;
    expect(p2).toMatchObject({ status: "voting", round: 2 });
    expect(p2.request.mustAttend).toEqual([s.uid("chloe")]);
  });

  it("nobody voted: ends with a try-again card anyone can use; settings carry over", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend 2h min:4");
    const plan = s.store.activePlan(s.groupId)!;
    await travelTo(s, plan.deadline);
    expect(s.store.getPlan(plan.id)!.status).toBe("failed");
    expect(s.platform.botMessages(s.groupId, "vote")).toHaveLength(1);
    const fail = s.platform.last(s.groupId, "round_fail")!;
    expect(fail.text).toMatch(/nobody picked a time/);
    expect(fail.buttons.flat().map((b) => b.label)).toEqual(["📅 Try next week", "🗓 Next 2 weeks"]);

    await s.tapLabel("ben", "Try next week", { kind: "round_fail" });
    const next = s.store.activePlan(s.groupId)!;
    expect(next.id).not.toBe(plan.id);
    expect(next.organizerId).toBe(s.uid("ben"));
    expect(next.request).toMatchObject({ rangeHint: "next_week", durationMin: 120, targetHeadcount: 4 });
  });

  it("after two rounds without enough overlap it stops and offers another week", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend");
    const plan = s.store.activePlan(s.groupId)!;
    await s.pick("ana", "A");
    await travelTo(s, plan.deadline); // 1 Yes < minimum 2 → round 2
    const p2 = s.store.getPlan(plan.id)!;
    expect(p2.round).toBe(2);
    await s.pick("ana", "A");
    await s.none("ben");
    await travelTo(s, p2.deadline);

    expect(s.store.getPlan(plan.id)!.status).toBe("failed");
    expect(s.platform.last(s.groupId, "vote")!.text).toMatch(/Voting closed without a time/);
    const fail = s.platform.last(s.groupId, "round_fail")!;
    expect(fail.text).toMatch(/No time worked for enough people/);
    await s.tapLabel("maya", "Next 2 weeks", { kind: "round_fail" });
    const next = s.store.activePlan(s.groupId)!;
    expect(next.organizerId).toBe(s.uid("maya"));
    expect(next.request.rangeHint).toBe("next_14_days");
  });

  it("a legacy plan stuck waiting on an organizer DM gets decided on the next tick", async () => {
    const s = await enabledSession();
    await s.say("ana", "/plan this weekend");
    const plan = s.store.activePlan(s.groupId)!;
    await s.pick("ana", "A");
    await s.pick("ben", "A");
    s.store.updatePlan(plan.id, { status: "awaiting_organizer", flags: { ...s.store.getPlan(plan.id)!.flags, deadlineHandled: true } });
    await s.tick();
    expect(s.store.getPlan(plan.id)!.status).toBe("locked");
  });
});
