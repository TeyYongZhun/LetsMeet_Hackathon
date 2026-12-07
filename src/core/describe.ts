import type { Constraint, NewConstraint } from "./types";
import { fmtDay, fmtTime, hhmmToMinutes, SHORT_DAY, toLocal } from "./time";
import { DateTime } from "luxon";

const VERB: Record<Constraint["kind"], string> = {
  busy: "busy",
  avoid: "would rather avoid",
  prefer: "prefer",
  budget_low: "tight on budget",
};

function weekdaysLabel(days: number[]): string {
  const key = days.join(",");
  if (key === "1,2,3,4,5") return "Mon–Fri";
  if (key === "6,7") return "weekends";
  if (key === "1,2,3,4,5,6,7") return "every day";
  return days.map((d) => SHORT_DAY[d]).join("/");
}

function hhmmLabel(s: string): string {
  const m = hhmmToMinutes(s) ?? 0;
  if (m === 1440) return "midnight";
  return fmtTime(DateTime.fromObject({ hour: Math.floor(m / 60), minute: m % 60 }));
}

/**
 * Per-user description ("busy Sat 12 Dec before 6 PM"). Only ever shown in logs-free debug
 * views (the Demo Studio's X-ray, the CLI simulator), never in a group.
 */
export function describeConstraint(c: Constraint | NewConstraint, tz: string): string {
  if (c.recurrence) {
    const r = c.recurrence;
    const until = fmtDay(toLocal(r.validUntil, tz));
    const allDay = r.startTime === "00:00" && (r.endTime === "24:00" || r.endTime === "23:59");
    const span = allDay ? "all day" : `${hhmmLabel(r.startTime)}–${hhmmLabel(r.endTime)}`;
    return `${VERB[c.kind]} ${weekdaysLabel(r.weekdays)} ${span} (until ${until})`;
  }
  if (!c.start || !c.end) return VERB[c.kind];
  const s = toLocal(c.start, tz);
  const e = toLocal(c.end, tz);
  if (c.kind === "budget_low") return `tight on budget until ${fmtDay(e)}`;
  const startOfDay = s.hour === 0 && s.minute === 0;
  const endOfDay = e.hour === 0 && e.minute === 0;
  const lastDay = endOfDay ? e.minus({ minutes: 1 }) : e;
  if (s.hasSame(lastDay, "day")) {
    if (startOfDay && endOfDay) return `${VERB[c.kind]} all day ${fmtDay(s)}`;
    if (startOfDay) return `${VERB[c.kind]} ${fmtDay(s)} before ${fmtTime(e)}`;
    if (endOfDay) return `${VERB[c.kind]} ${fmtDay(s)} from ${fmtTime(s)}`;
    return `${VERB[c.kind]} ${fmtDay(s)} ${fmtTime(s)}–${fmtTime(e)}`;
  }
  if (startOfDay && endOfDay) return `${VERB[c.kind]} ${fmtDay(s)} – ${fmtDay(lastDay)}`;
  return `${VERB[c.kind]} ${fmtDay(s)} ${fmtTime(s)} – ${fmtDay(e)} ${fmtTime(e)}`;
}
