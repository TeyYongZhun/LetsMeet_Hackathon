import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { candidateSlots, generateSlots, scoreGrid, type SlotInputs } from "../src/core/slots";
import { buildRequest, parsePlanArgs, resolveRange } from "../src/core/request";
import { DEFAULT_SETTINGS, type Constraint, type GroupSettings, type Member } from "../src/core/types";

const SG = "Asia/Singapore";
const WED = new Date("2026-12-09T02:00:00.000Z"); // Wed 10:00 SGT

let n = 0;
function busy(userId: string, startLocal: string, endLocal: string, tz = SG, p: Partial<Constraint> = {}): Constraint {
  return {
    id: `c${++n}`,
    groupId: "g",
    userId,
    kind: "busy",
    start: DateTime.fromISO(startLocal, { zone: tz }).toUTC().toISO()!,
    end: DateTime.fromISO(endLocal, { zone: tz }).toUTC().toISO()!,
    recurrence: null,
    confidence: 0.8,
    confirmed: false,
    sourceMessageId: null,
    expiresAt: "2027-01-01T00:00:00.000Z",
    createdAt: "2026-12-09T00:00:00.000Z",
    ...p,
  };
}

const people = (...ids: string[]) => ids.map((userId) => ({ userId, optedOut: false }));

function inputs(p: Partial<SlotInputs> & { hint?: Parameters<typeof buildRequest>[0] } = {}): SlotInputs {
  const tz = p.tz ?? SG;
  const now = p.now ?? WED;
  const settings: GroupSettings = p.settings ?? DEFAULT_SETTINGS;
  return {
    members: p.members ?? people("ana", "ben", "chloe", "dev"),
    constraints: p.constraints ?? [],
    request: p.request ?? buildRequest("hint" in p ? (p.hint ?? null) : "this_weekend", now, tz, settings),
    settings,
    tz,
    now,
  };
}

const local = (iso: string, tz = SG) => DateTime.fromISO(iso).setZone(tz).toFormat("ccc HH:mm");

describe("slot engine", () => {
  const cases: {
    name: string;
    in: SlotInputs;
    expect: (r: ReturnType<typeof generateSlots>) => void;
  }[] = [
    {
      name: "all free → earliest slot per day, three different days",
      in: inputs(),
      expect: (r) => {
        expect(r.map((s) => `${s.letter} ${local(s.start)}`)).toEqual(["A Fri 18:00", "B Sat 11:00", "C Sun 11:00"]);
        // Nothing is known about anyone yet, so the card says so instead of "4/4 likely free".
        expect(r.every((s) => s.label === "no availability info yet")).toBe(true);
      },
    },
    {
      name: "inferred conflicts push slots away from busy people",
      in: inputs({
        constraints: [
          busy("ana", "2026-12-12T00:00", "2026-12-12T18:00"), // landing Sat
          busy("ben", "2026-12-11T00:00", "2026-12-12T00:00"), // all Friday
          busy("chloe", "2026-12-13T10:00", "2026-12-13T14:00"), // Sunday brunch
        ],
      }),
      expect: (r) => {
        const starts = r.map((s) => local(s.start));
        expect(starts).toContain("Sat 18:00");
        expect(starts).toContain("Sun 14:00");
        expect(r[0]!.label).toBe("4/4 likely free");
        const fri = r.find((s) => s.dayKey === "2026-12-11");
        if (fri) expect(fri.label).toBe("3/4 likely free");
      },
    },
    {
      name: "a confirmed-busy must-attend person is a hard fail",
      in: (() => {
        const i = inputs({ constraints: [busy("ben", "2026-12-12T00:00", "2026-12-13T00:00", SG, { confirmed: true, confidence: 1 })] });
        i.request.mustAttend = ["ben"];
        return i;
      })(),
      expect: (r) => {
        expect(r.some((s) => s.dayKey === "2026-12-12")).toBe(false);
        expect(r).toHaveLength(3); // Fri + Sun, plus a second non-overlapping slot on one of them
      },
    },
    {
      name: "no data → prior 0.7 counts as likely free; opted-out → 0.5 is not counted as free",
      in: inputs({ members: [...people("ana", "ben"), { userId: "zed", optedOut: true }] }),
      expect: (r) => {
        expect(r[0]!.label).toBe("2/3 likely free");
        expect(r[0]!.people.find((p) => p.userId === "ana")!.p).toBe(0.7);
        expect(r[0]!.people.find((p) => p.userId === "zed")!).toMatchObject({ p: 0.5, reason: "opted_out" });
      },
    },
    {
      name: "prefer and avoid change probabilities",
      in: inputs({
        constraints: [
          { ...busy("ana", "2026-12-13T00:00", "2026-12-14T00:00"), kind: "prefer" },
          { ...busy("ben", "2026-12-11T00:00", "2026-12-12T00:00"), kind: "avoid" },
        ],
      }),
      expect: (r) => {
        expect(local(r[0]!.start)).toBe("Sun 11:00");
        const fri = r.find((s) => s.dayKey === "2026-12-11")!;
        expect(fri.people.find((p) => p.userId === "ben")).toMatchObject({ p: 0.5, reason: "avoid" });
      },
    },
    {
      name: "day diversity even when one day dominates",
      in: inputs({
        constraints: ["ana", "ben", "chloe", "dev"].map((u) => ({
          ...busy(u, "2026-12-12T00:00", "2026-12-13T00:00"),
          kind: "prefer" as const,
        })),
      }),
      expect: (r) => {
        expect(new Set(r.map((s) => s.dayKey)).size).toBe(3);
        expect(r[0]!.dayKey).toBe("2026-12-12");
      },
    },
    {
      name: "single-day range returns at most 2 non-overlapping slots",
      in: inputs({ request: { ...buildRequest(null, WED, SG, DEFAULT_SETTINGS), rangeStart: "2026-12-12", rangeEnd: "2026-12-12" } }),
      expect: (r) => {
        expect(r).toHaveLength(2);
        expect(r[0]!.end <= r[1]!.start || r[1]!.end <= r[0]!.start).toBe(true);
      },
    },
    {
      name: "recurring late shifts make Friday evening tight",
      in: inputs({
        constraints: [
          {
            ...busy("dev", "2026-12-09T00:00", "2026-12-09T01:00"),
            start: null,
            end: null,
            confidence: 0.7,
            recurrence: { weekdays: [1, 2, 3, 4, 5], startTime: "14:00", endTime: "23:00", validUntil: "2026-12-13T16:00:00.000Z" },
          },
        ],
      }),
      expect: (r) => {
        const fri = r.find((s) => s.dayKey === "2026-12-11")!;
        expect(fri.label).toBe("3/4 likely free");
        expect(fri.people.find((p) => p.userId === "dev")).toMatchObject({ p: 0.3, reason: "inferred_busy" });
        expect(r[0]!.label).toBe("4/4 likely free");
        const grid = scoreGrid(inputs({ constraints: [] }));
        expect(grid.length).toBeGreaterThan(10);
      },
    },
    {
      name: "slots in the past are excluded",
      in: inputs({ now: new Date("2026-12-12T05:00:00.000Z") }), // Sat 13:00 SGT
      expect: (r) => {
        expect(r.every((s) => s.start >= "2026-12-12T05:00:00.000Z")).toBe(true);
        expect(r.some((s) => s.dayKey === "2026-12-11")).toBe(false);
      },
    },
  ];

  for (const c of cases) it(c.name, () => c.expect(generateSlots(c.in)));

  it("is deterministic", () => {
    const i = inputs({ constraints: [busy("ana", "2026-12-12T00:00", "2026-12-12T18:00")] });
    expect(generateSlots(i)).toEqual(generateSlots(i));
  });
});

describe("timezones and DST", () => {
  it("uses the group timezone for windows (Singapore 18:00 = 10:00Z)", () => {
    const r = generateSlots(inputs());
    expect(r[0]!.start).toBe("2026-12-11T10:00:00.000Z");
    expect(r[0]!.end).toBe("2026-12-11T13:00:00.000Z");
  });

  it("handles the US fall-back weekend (America/New_York, Nov 1 2026)", () => {
    const tz = "America/New_York";
    const now = new Date("2026-10-28T12:00:00.000Z");
    const req = { ...buildRequest(null, now, tz, DEFAULT_SETTINGS), rangeStart: "2026-10-30", rangeEnd: "2026-11-01" };
    const slots = candidateSlots(req, DEFAULT_SETTINGS, tz, now);
    const sat = slots.find((s) => s.start.toISODate() === "2026-10-31" && s.start.hour === 18)!;
    const sun = slots.find((s) => s.start.toISODate() === "2026-11-01" && s.start.hour === 11)!;
    expect(sat.start.toUTC().toISO()).toBe("2026-10-31T22:00:00.000Z"); // EDT (-4)
    expect(sun.start.toUTC().toISO()).toBe("2026-11-01T16:00:00.000Z"); // EST (-5)
    for (const s of slots) expect(s.end.diff(s.start, "hours").hours).toBe(3);
  });

  it("never duplicates or overruns windows across the spring-forward gap", () => {
    const tz = "America/New_York";
    const settings: GroupSettings = { ...DEFAULT_SETTINGS, windows: [{ weekdays: [7], start: "00:00", end: "06:00" }] };
    const now = new Date("2026-03-01T00:00:00.000Z");
    const req = { ...buildRequest(null, now, tz, settings), rangeStart: "2026-03-08", rangeEnd: "2026-03-08", durationMin: 120 };
    const slots = candidateSlots(req, settings, tz, now);
    const starts = slots.map((s) => s.start.toMillis());
    expect(new Set(starts).size).toBe(starts.length);
    for (const s of slots) {
      expect(s.end.diff(s.start, "minutes").minutes).toBe(120);
      expect(s.end.hour * 60 + s.end.minute).toBeLessThanOrEqual(6 * 60);
    }
    expect(slots.some((s) => s.start.hour === 2)).toBe(false); // 02:xx does not exist that night
  });

  it("handles London (UTC+0 in winter)", () => {
    const r = generateSlots(inputs({ tz: "Europe/London", now: new Date("2026-12-09T10:00:00.000Z") }));
    expect(r[0]!.start).toBe("2026-12-11T18:00:00.000Z");
  });
});

describe("plan requests", () => {
  it.each([
    ["this_weekend", "2026-12-11", "2026-12-13"],
    ["next_weekend", "2026-12-18", "2026-12-20"],
    ["this_week", "2026-12-09", "2026-12-13"],
    ["next_week", "2026-12-14", "2026-12-20"],
    ["tomorrow", "2026-12-10", "2026-12-10"],
    [null, "2026-12-09", "2026-12-22"],
  ] as const)("%s from Wed 9 Dec → %s..%s", (hint, a, b) => {
    expect(resolveRange(hint, WED, SG)).toEqual({ rangeStart: a, rangeEnd: b });
  });

  it("this weekend on a Saturday starts today", () => {
    expect(resolveRange("this_weekend", new Date("2026-12-12T02:00:00Z"), SG)).toEqual({
      rangeStart: "2026-12-12",
      rangeEnd: "2026-12-13",
    });
  });

  it("parses /plan arguments", () => {
    const roster: Member[] = [
      { groupId: "g", userId: "tg:1", displayName: "Sam Lee", username: "samlee", optedOut: false, removed: false, lastSeen: "" },
      { groupId: "g", userId: "tg:2", displayName: "Ana", username: null, optedOut: false, removed: false, lastSeen: "" },
    ];
    expect(parsePlanArgs("this weekend 2h must:@samlee,ana min:4", roster)).toEqual({
      rangeHint: "this_weekend",
      durationMin: 120,
      mustAttend: ["tg:1", "tg:2"],
      unknownMust: [],
      targetHeadcount: 4,
    });
    expect(parsePlanArgs("next week 90m must:@ghost", roster)).toMatchObject({
      rangeHint: "next_week",
      durationMin: 90,
      unknownMust: ["@ghost"],
    });
  });
});

describe("free times stated in the chat", () => {
  const prefer = (userId: string, startLocal: string, endLocal: string) => busy(userId, startLocal, endLocal, SG, { kind: "prefer", confidence: 0.9 });

  it("suggests a weekday evening when people said it works, though it's outside the group windows", () => {
    const r = generateSlots(
      inputs({
        hint: null,
        constraints: [prefer("ana", "2026-12-10T20:00", "2026-12-11T00:00"), prefer("ben", "2026-12-10T20:00", "2026-12-11T00:00")],
      }),
    );
    expect(local(r[0]!.start)).toBe("Thu 20:00");
    expect(r[0]!.label).toBe("4/4 likely free");
  });

  it("an all-day 'Wednesday works' opens a sensible daytime window, never midnight", () => {
    const grid = scoreGrid(inputs({ hint: null, constraints: [prefer("ana", "2026-12-16T00:00", "2026-12-17T00:00")] }));
    const wed = grid.filter((s) => s.dayKey === "2026-12-16").map((s) => s.localStart);
    expect(wed[0]).toBe("11:00");
    expect(wed.every((t) => t >= "11:00")).toBe(true);
  });

  it("an all-day preference doesn't add night or early-morning times to a day the group windows already cover", () => {
    const grid = scoreGrid(inputs({ constraints: [prefer("ana", "2026-12-13T00:00", "2026-12-14T00:00")] }));
    const sun = grid.filter((s) => s.dayKey === "2026-12-13").map((s) => s.localStart);
    expect(sun[0]).toBe("11:00");
  });
});

describe("a proposed start time", () => {
  it("'how about Thu 8pm?' (20:00–22:00) still becomes a 3h option starting at 8pm", () => {
    const c = busy("ana", "2026-12-10T20:00", "2026-12-10T22:00", SG, { kind: "prefer", confidence: 0.7 });
    const grid = scoreGrid(inputs({ hint: null, constraints: [c] }));
    expect(grid.filter((s) => s.dayKey === "2026-12-10").map((s) => s.localStart)).toContain("20:00");
  });
});
