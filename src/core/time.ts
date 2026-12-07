import { DateTime, IANAZone } from "luxon";
import type { Weekday } from "./types";

export const LOCAL_FMT = "yyyy-MM-dd'T'HH:mm";

export function isValidTz(tz: string): boolean {
  return IANAZone.isValidZone(tz);
}

/** Friendly names people actually type, mapped to IANA zones. */
const TZ_ALIASES: Record<string, string> = {
  sg: "Asia/Singapore",
  kl: "Asia/Kuala_Lumpur",
  hk: "Asia/Hong_Kong",
  uk: "Europe/London",
  nyc: "America/New_York",
  "new york city": "America/New_York",
  la: "America/Los_Angeles",
  sf: "America/Los_Angeles",
  "san francisco": "America/Los_Angeles",
  seattle: "America/Los_Angeles",
  boston: "America/New_York",
  dc: "America/New_York",
  washington: "America/New_York",
  miami: "America/New_York",
  austin: "America/Chicago",
  dallas: "America/Chicago",
  houston: "America/Chicago",
  delhi: "Asia/Kolkata",
  "new delhi": "Asia/Kolkata",
  mumbai: "Asia/Kolkata",
  bangalore: "Asia/Kolkata",
  india: "Asia/Kolkata",
  beijing: "Asia/Shanghai",
  china: "Asia/Shanghai",
  japan: "Asia/Tokyo",
  korea: "Asia/Seoul",
  bali: "Asia/Makassar",
  philippines: "Asia/Manila",
  indonesia: "Asia/Jakarta",
  vietnam: "Asia/Ho_Chi_Minh",
  "ho chi minh": "Asia/Ho_Chi_Minh",
  hanoi: "Asia/Bangkok",
  germany: "Europe/Berlin",
  france: "Europe/Paris",
  spain: "Europe/Madrid",
  italy: "Europe/Rome",
  netherlands: "Europe/Amsterdam",
  ireland: "Europe/Dublin",
  utc: "UTC",
  gmt: "UTC",
};

/**
 * Turns what someone typed into an IANA zone: "Asia/Singapore", "singapore", "new york",
 * "sg", "london". Returns null when nothing matches.
 */
export function resolveTz(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const key = raw.toLowerCase().replace(/\s+/g, " ");
  if (TZ_ALIASES[key]) return TZ_ALIASES[key]!;
  const city = key.replace(/[ -]/g, "_");
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  // Full IANA name in any case ("europe/london"), then a bare city ("london", "new york").
  const hit =
    zones.find((z) => z.toLowerCase() === city) ??
    zones.find((z) => z.toLowerCase().split("/").pop() === city);
  if (hit) return hit;
  // Valid zones that Intl doesn't list (e.g. some legacy links): keep them as typed.
  return raw.includes("/") && isValidTz(raw) ? raw : null;
}

export function toLocal(iso: string | Date, tz: string): DateTime {
  const dt = typeof iso === "string" ? DateTime.fromISO(iso, { zone: "utc" }) : DateTime.fromJSDate(iso);
  return dt.setZone(tz);
}

/** Parses a local wall-clock string ("2026-12-12T16:00", "2026-12-12", "2026-12-12T24:00") in tz. */
export function fromLocal(local: string, tz: string): DateTime | null {
  const s = local.trim();
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(s)) return null;
  // Support "T24:00" as end of day.
  const m = /^(\d{4}-\d{2}-\d{2})T24:00(:00)?$/.exec(s);
  if (m) {
    const d = DateTime.fromISO(m[1]!, { zone: tz });
    return d.isValid ? d.plus({ days: 1 }).startOf("day") : null;
  }
  const dt = DateTime.fromISO(s, { zone: tz });
  return dt.isValid ? dt : null;
}

export function fmtLocal(dt: DateTime): string {
  return dt.toFormat(LOCAL_FMT);
}

export function isoUtc(dt: DateTime): string {
  return dt.toUTC().toISO({ suppressMilliseconds: false })!;
}

/** "14:30" -> 870. "24:00" -> 1440. Returns null when invalid. */
export function hhmmToMinutes(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
  return h * 60 + min;
}

export function minutesToHHMM(n: number): string {
  const h = Math.floor(n / 60);
  const m = n % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Local DateTime at minutes-after-midnight on the same calendar day (DST-safe; 1440 = next midnight). */
export function atMinutes(day: DateTime, minutes: number): DateTime {
  const d = day.startOf("day");
  if (minutes >= 1440) return d.plus({ days: 1 }).startOf("day");
  return d.set({ hour: Math.floor(minutes / 60), minute: minutes % 60, second: 0, millisecond: 0 });
}

export const WEEKDAY_BY_NAME: Record<string, Weekday> = {
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
  sun: 7,
  sunday: 7,
};

export const SHORT_DAY = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const SHORT_TO_WEEKDAY: Record<string, Weekday> = {
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  sun: 7,
};

/** Next date (start of day) with the given weekday, counting `from` itself when includeToday. */
export function nextWeekday(from: DateTime, wd: Weekday, includeToday = true): DateTime {
  let d = from.startOf("day");
  let delta = (wd - d.weekday + 7) % 7;
  if (delta === 0 && !includeToday) delta = 7;
  d = d.plus({ days: delta });
  return d;
}

/** "Sat 12 Dec" */
export function fmtDay(dt: DateTime): string {
  return dt.toFormat("ccc d LLL");
}

/** "6:00 PM" / "6 PM" style compact time. */
export function fmtTime(dt: DateTime): string {
  return dt.minute === 0 ? dt.toFormat("h a") : dt.toFormat("h:mm a");
}

/** "Sat 12, 6 PM": short enough for a button label. */
export function fmtShort(iso: string, tz: string): string {
  const d = toLocal(iso, tz);
  return `${d.toFormat("ccc d")}, ${fmtTime(d)}`;
}

/** "Sat 12 Dec · 6–9 PM" */
export function fmtRange(startIso: string, endIso: string, tz: string): string {
  const s = toLocal(startIso, tz);
  const e = toLocal(endIso, tz);
  const sameMeridiem = s.toFormat("a") === e.toFormat("a");
  const sTxt = s.minute === 0 ? s.toFormat(sameMeridiem ? "h" : "h a") : s.toFormat(sameMeridiem ? "h:mm" : "h:mm a");
  const eTxt = fmtTime(e);
  const sameDay = s.hasSame(e, "day") || (e.hour === 0 && e.minute === 0 && e.minus({ minutes: 1 }).hasSame(s, "day"));
  return sameDay ? `${fmtDay(s)} · ${sTxt}–${eTxt}` : `${fmtDay(s)} ${fmtTime(s)} – ${fmtDay(e)} ${eTxt}`;
}
