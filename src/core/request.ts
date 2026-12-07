import { DateTime } from "luxon";
import type { GroupSettings, Member, PlanRequest, RangeHint } from "./types";
import { nextWeekday } from "./time";

/** Resolves a range hint to inclusive local dates, relative to `now` in tz. */
export function resolveRange(hint: RangeHint | null, now: Date, tz: string): { rangeStart: string; rangeEnd: string } {
  const today = DateTime.fromJSDate(now).setZone(tz).startOf("day");
  const d = (x: DateTime) => x.toISODate()!;
  switch (hint) {
    case "this_weekend": {
      if (today.weekday === 7) return { rangeStart: d(today), rangeEnd: d(today) };
      const fri = today.weekday >= 5 ? today : nextWeekday(today, 5);
      return { rangeStart: d(fri), rangeEnd: d(nextWeekday(today, 7)) };
    }
    case "next_weekend": {
      const nextSun = nextWeekday(today, 7, true).plus({ weeks: 1 });
      return { rangeStart: d(nextSun.minus({ days: 2 })), rangeEnd: d(nextSun) };
    }
    case "this_week":
      return { rangeStart: d(today), rangeEnd: d(nextWeekday(today, 7)) };
    case "next_week": {
      const mon = nextWeekday(today, 1, false);
      return { rangeStart: d(mon), rangeEnd: d(mon.plus({ days: 6 })) };
    }
    case "tonight":
      return { rangeStart: d(today), rangeEnd: d(today) };
    case "tomorrow":
      return { rangeStart: d(today.plus({ days: 1 })), rangeEnd: d(today.plus({ days: 1 })) };
    default:
      return { rangeStart: d(today), rangeEnd: d(today.plus({ days: 13 })) };
  }
}

export function buildRequest(
  hint: RangeHint | null,
  now: Date,
  tz: string,
  settings: GroupSettings,
  overrides: Partial<PlanRequest> = {},
): PlanRequest {
  return {
    ...resolveRange(hint, now, tz),
    rangeHint: hint,
    durationMin: settings.defaultDurationMin,
    mustAttend: [],
    targetHeadcount: null,
    ...overrides,
  };
}

export const RANGE_LABEL: Record<RangeHint, string> = {
  this_weekend: "this weekend",
  next_weekend: "next weekend",
  this_week: "this week",
  next_week: "next week",
  tonight: "tonight",
  tomorrow: "tomorrow",
  next_14_days: "the next 2 weeks",
};

export interface ParsedPlanArgs {
  rangeHint: RangeHint | null;
  durationMin: number | null;
  mustAttend: string[];
  unknownMust: string[];
  targetHeadcount: number | null;
}

/** Parses "/plan this weekend 2h must:@sam,@ana min:4". */
export function parsePlanArgs(args: string, roster: Member[]): ParsedPlanArgs {
  const t = args.toLowerCase();
  const rangeHint: RangeHint | null = /\bnext weekend\b/.test(t)
    ? "next_weekend"
    : /\b(this )?weekend\b/.test(t)
      ? "this_weekend"
      : /\bnext week\b/.test(t)
        ? "next_week"
        : /\bthis week\b/.test(t)
          ? "this_week"
          : /\btonight\b/.test(t)
            ? "tonight"
            : /\b(tomorrow|tmrw?)\b/.test(t)
              ? "tomorrow"
              : /\b(14d|2 ?weeks?|fortnight)\b/.test(t)
                ? "next_14_days"
                : null;
  let durationMin: number | null = null;
  const h = /\b(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?)\b/.exec(t);
  const m = /\b(\d+)\s*(m|min|mins|minutes)\b/.exec(t);
  if (h) durationMin = Math.round(Number(h[1]) * 60);
  else if (m) durationMin = Number(m[1]);
  if (durationMin !== null) durationMin = Math.min(12 * 60, Math.max(30, Math.round(durationMin / 30) * 30));
  const minM = /\b(?:min|headcount|at ?least|need)[:\s]+(\d{1,2})\b/.exec(t);
  const targetHeadcount = minM ? Math.max(1, Number(minM[1])) : null;
  const mustAttend: string[] = [];
  const unknownMust: string[] = [];
  const mustM = /\bmust[:\s]+([@\w,\s.-]+?)(?=\s+\w+:|$)/.exec(args);
  if (mustM) {
    for (const raw of mustM[1]!.split(/[,\s]+/).filter(Boolean)) {
      const name = raw.replace(/^@/, "").toLowerCase();
      const hit = roster.find(
        (r) => r.username?.toLowerCase() === name || r.displayName.toLowerCase() === name || r.displayName.toLowerCase().split(" ")[0] === name,
      );
      if (hit) {
        if (!mustAttend.includes(hit.userId)) mustAttend.push(hit.userId);
      } else unknownMust.push(raw);
    }
  }
  return { rangeHint, durationMin, mustAttend, unknownMust, targetHeadcount };
}
