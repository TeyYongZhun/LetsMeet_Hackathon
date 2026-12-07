/** Time formatting in the group's timezone (Intl only, no extra deps). */

export function fmt(iso: string, tz: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...opts }).format(new Date(iso));
}

export const clockTime = (iso: string, tz: string) => fmt(iso, tz, { hour: "numeric", minute: "2-digit", hour12: true });
export const clockDay = (iso: string, tz: string) => fmt(iso, tz, { weekday: "short", day: "numeric", month: "short" });
export const msgTime = (iso: string, tz: string) => fmt(iso, tz, { hour: "2-digit", minute: "2-digit", hour12: false });

export function tzAbbrev(tz: string, iso: string): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" })
    .formatToParts(new Date(iso))
    .find((p) => p.type === "timeZoneName");
  return part?.value ?? tz;
}

/** Two units at most, zero units dropped: "45m", "8h", "7h 56m", "3d 4h", "2d". */
function span(m: number): string {
  if (m < 60) return `${m}m`;
  if (m < 48 * 60) return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`;
  const h = Math.floor((m % 1440) / 60);
  return h ? `${Math.floor(m / 1440)}d ${h}h` : `${Math.floor(m / 1440)}d`;
}

/** "in 7h 56m", "in 8h", "in 3d 4h", "2m ago" */
export function relative(targetIso: string, nowIso: string): string {
  const ms = Date.parse(targetIso) - Date.parse(nowIso);
  const abs = Math.abs(ms);
  const s = abs < 60_000 ? `${Math.max(1, Math.round(abs / 1000))}s` : span(Math.round(abs / 60_000));
  return ms >= 0 ? `in ${s}` : `${s} ago`;
}

export function duration(ms: number | null): string {
  if (ms === null) return "–";
  return span(Math.round(ms / 60_000));
}

/** Minutes as a human duration; under 90 stays in minutes ("45 min"). */
export const minutes = (m: number | null) => (m === null ? "–" : Math.round(m) < 90 ? `${Math.round(m)} min` : span(Math.round(m)));

export const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
