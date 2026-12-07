import { describe, expect, it } from "vitest";
import { humanMinutes } from "../src/core/render";
import { preEventAt } from "../src/core/schedule";
import type { Session } from "../src/sim/session";
import { enabledSession } from "./helpers";

async function travelTo(s: Session, iso: string) {
  await s.travel(Math.max(0, Date.parse(iso) - s.clock.now().getTime() + 60_000), 60 * 60_000);
}

/** Ana organizes; Ben, Chloe, Maya pick A → locked at quorum 3 (minimum to keep it: 2). */
async function lockedSession(planArgs = "this weekend", yes = ["ben", "chloe", "maya"]) {
  const s = await enabledSession();
  await s.say("ana", `/plan ${planArgs}`);
  const planId = s.store.activePlan(s.groupId)!.id;
  for (const p of yes) await s.pick(p, "A");
  const plan = s.store.getPlan(planId)!;
  expect(plan.status).toBe("locked");
  return { s, plan, slot: s.store.getSlot(plan.lockedSlotId!)! };
}

const tapCant = async (s: Session, who: string) => {
  const lock = s.platform.last(s.groupId, "lock")!;
  const btn = lock.buttons.flat().find((b) => b.data?.endsWith(":cant"))!;
  return s.tap(who, lock, btn.data!);
};

const inLine = (s: Session) => s.platform.last(s.groupId, "lock")!.text.split("\n").find((l) => / (are|is) in$/.test(l))!;

describe("24h-before reminder", () => {
  it("fires once, 24h before the event, and counts as 'still on'", async () => {
    const { s, slot } = await lockedSession();
    await travelTo(s, preEventAt(slot.start));
    const rem = s.platform.botMessages(s.groupId, "reminder").filter((m) => /Tomorrow/.test(m.text));
    expect(rem).toHaveLength(1);
    expect(rem[0]!.buttons.flat()[0]!.label).toMatch(/can't make it/);
    await s.travel(3 * 60 * 60_000, 60 * 60_000);
    expect(s.platform.botMessages(s.groupId, "reminder").filter((m) => /Tomorrow/.test(m.text))).toHaveLength(1);
    expect(s.store.listEvents(s.groupId).filter((e) => e.type === "reminder_check")[0]!.payload).toMatchObject({ stillOn: true });
  });

  it("is skipped when the plan locked less than 24h ahead", async () => {
    const s = await enabledSession({ start: "2026-12-11T05:00:00.000Z" }); // Fri 1pm SGT
    await s.say("ana", "/plan this weekend");
    const plan = s.store.activePlan(s.groupId)!;
    for (const p of ["ben", "chloe", "maya"]) await s.pick(p, "A");
    const slot = s.store.getSlot(s.store.getPlan(plan.id)!.lockedSlotId!)!;
    expect(Date.parse(slot.start) - s.clock.now().getTime()).toBeLessThan(24 * 3_600_000);
    await travelTo(s, slot.start);
    expect(s.platform.botMessages(s.groupId, "reminder").filter((m) => /Tomorrow/.test(m.text))).toHaveLength(0);
  });
});

describe("I can't make it", () => {
  it("a drop-out that leaves enough people just updates who's in (no interruption)", async () => {
    const { s, plan } = await lockedSession();
    expect((await tapCant(s, "maya")).toast).toMatch(/heads-up/);
    expect(inLine(s)).toMatch(/Ben, Chloe/);
    expect(inLine(s)).not.toMatch(/Maya/);
    expect(s.platform.botMessages(s.groupId, "dropout")).toHaveLength(0);
    expect(s.store.getPlan(plan.id)!.status).toBe("locked");
    expect(s.store.listEvents(s.groupId).find((e) => e.type === "dropout")!.payload).toMatchObject({ broke: false });
  });

  it("tapping again means you're back in, and removes the busy note", async () => {
    const { s, slot } = await lockedSession();
    await tapCant(s, "maya");
    const busy = () => s.store.listConstraints(s.groupId).filter((c) => c.userId === s.uid("maya") && c.sourceMessageId === `vote:${slot.id}`);
    expect(busy()).toHaveLength(1);
    expect((await tapCant(s, "maya")).toast).toMatch(/back in/);
    expect(inLine(s)).toMatch(/Maya/);
    expect(busy()).toHaveLength(0);
    expect(s.store.getVote(slot.id, s.uid("maya"))!.value).toBe("yes");
  });

  it("too few left → anonymous group prompt; only the organizer can choose; Keep keeps it", async () => {
    const { s, plan } = await lockedSession();
    await tapCant(s, "maya");
    await tapCant(s, "chloe"); // 1 left < minimum 2
    const prompts = s.platform.botMessages(s.groupId, "dropout");
    expect(prompts).toHaveLength(1);
    const msg = prompts[0]!;
    expect(msg.text).toMatch(/only 1 person is in now/);
    expect(msg.text).toMatch(/Ana/);
    expect(msg.text).not.toMatch(/Chloe|Maya/);
    for (const m of s.platform.botMessages(s.groupId)) expect(m.text).not.toMatch(/Chloe can't|Maya can't/);
    expect(msg.buttons.flat().map((b) => b.label)).toEqual(["👍 Keep it", "🔁 Find a new time"]);

    expect((await s.tap("ben", msg, `pk:${plan.id}:keep`)).toast).toMatch(/Only Ana/);
    await s.tapLabel("ana", "Keep it", { kind: "dropout" });
    expect(s.store.getPlan(plan.id)!.status).toBe("locked");
    expect(s.platform.last(s.groupId, "dropout")!.text).toMatch(/keeping the plan/);
    expect(s.platform.last(s.groupId, "dropout")!.buttons).toHaveLength(0);
    expect(s.store.listEvents(s.groupId).some((e) => e.type === "lock_kept")).toBe(true);
  });

  it("a must-come drop-out asks even if enough people are left", async () => {
    const { s } = await lockedSession("this weekend must:@chloe min:2", ["ben", "maya", "chloe"]);
    await tapCant(s, "chloe");
    const msg = s.platform.last(s.groupId, "dropout")!;
    expect(msg.text).toMatch(/a must-come person can't make it/);
    expect(msg.text).not.toMatch(/Chloe/);
  });

  it("Find a new time starts a fresh round that avoids the old time", async () => {
    const { s, plan, slot } = await lockedSession();
    await tapCant(s, "maya");
    await tapCant(s, "chloe");
    await s.tapLabel("ana", "Find a new time", { kind: "dropout" });
    const p = s.store.getPlan(plan.id)!;
    expect(p).toMatchObject({ status: "voting", round: 2, lockedSlotId: null });
    for (const n of s.store.listSlots(plan.id, 2)) expect(n.start < slot.end && slot.start < n.end).toBe(false);
    expect(s.platform.last(s.groupId, "lock")!.text).toMatch(/being rescheduled/);
    expect(s.platform.last(s.groupId, "lock")!.buttons).toHaveLength(0);
    expect(s.platform.last(s.groupId, "vote")!.text).toMatch(/Round 2/);
    expect(s.store.listEvents(s.groupId).some((e) => e.type === "lock_broken")).toBe(true);
  });
});

describe("stats formatting", () => {
  it.each([
    [45, "45 min"],
    [89, "89 min"],
    [89.6, "1h 30m"],
    [480, "8h"],
    [500, "8h 20m"],
    [2880, "2d"],
    [3000, "2d 2h"],
  ])("formats %s minutes as %s", (m, want) => {
    expect(humanMinutes(m)).toBe(want);
  });
});
