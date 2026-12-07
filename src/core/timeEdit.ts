/**
 * Changes to an open vote, said in a reply to the card (or with an @tag): "we start 7pm" moves a
 * time, "3 hours" changes how long every time is. Parsed by code (no model call), so it is quick
 * and never invents anything: no clear time or length, no change.
 */
import type { DateTime } from "luxon";
import { namedDay } from "./extraction";

export interface TimeEdit {
  /** New length for every option. */
  durationMin?: number;
  /** New local start (24h clock) for one option. */
  hour?: number;
  minute?: number;
  /** New local day for one option (start of that day). */
  day?: DateTime;
  /** Which option ("A".."E"); none named means A, the top pick. */
  letter?: string;
}

export const MIN_DURATION = 30;
export const MAX_DURATION = 12 * 60;

const WORD_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5 };
const NUM = String.raw`(\d+(?:\.\d+)?|one|two|three|four|five|six|satu|dua|tiga|empat|lima)`;
const HOURS_RE = new RegExp(String.raw`\b${NUM}\s*-?\s*(?:h|hr|hrs|hour|hours|jam)\b(?:\s*(?:and\s*)?(\d{1,2})\s*(?:m|min|mins|minutes)\b)?`, "i");
const HALF_RE = /\b(\d+)\s*(?:and\s*a\s*)?half\s*(?:h|hr|hrs|hours?)\b/i;
const MINUTES_RE = /\b(\d{2,3})\s*(?:m|min|mins|minutes)\b/i;
const ZH_HOURS_RE = /(\d+(?:\.\d+)?)\s*个?(?:小时|钟头)/;
/** "I can't do 7pm", "free after 7": about someone's availability, not a change to the card. */
const NOT_A_CHANGE = /\b(?:can'?t|cannot|not|no|busy|tak|tidak|x boleh|after|before|until|till)\b|不/i;
const CHANGE_WORD = /\b(?:move|moved|change|changed|shift|make it|instead|reschedule|push|pull)\b|改/i;

const num = (s: string) => WORD_NUM[s.toLowerCase()] ?? Number(s);

function roundDuration(min: number): number {
  return Math.min(MAX_DURATION, Math.max(MIN_DURATION, Math.round(min / 30) * 30));
}

/** "7" in a chat about meeting up: 1–10 is evening (PM), 11 is morning, 12 is noon. */
function bareHour(h: number): number {
  return h >= 1 && h <= 10 ? h + 12 : h;
}

function to24(h: number, ampm: string | undefined): number | null {
  if (ampm) {
    if (h < 1 || h > 12) return null;
    return (h % 12) + (ampm.toLowerCase().startsWith("p") ? 12 : 0);
  }
  if (h > 23) return null;
  return h >= 13 || h === 0 ? h : bareHour(h);
}

/** Pulls the length out of the text (and removes it, so "3 hours" isn't read as "3 o'clock"). */
function takeDuration(t: string): { min: number | null; rest: string } {
  let m = HALF_RE.exec(t);
  if (m) return { min: roundDuration(Number(m[1]) * 60 + 30), rest: t.replace(m[0], " ") };
  m = HOURS_RE.exec(t);
  if (m) return { min: roundDuration(num(m[1]!) * 60 + (m[2] ? Number(m[2]) : 0)), rest: t.replace(m[0], " ") };
  m = ZH_HOURS_RE.exec(t);
  if (m) return { min: roundDuration(Number(m[1]) * 60), rest: t.replace(m[0], " ") };
  m = MINUTES_RE.exec(t);
  if (m) return { min: roundDuration(Number(m[1])), rest: t.replace(m[0], " ") };
  return { min: null, rest: t };
}

function takeStart(t: string): { hour: number; minute: number } | null {
  if (/\bnoon\b/i.test(t)) return { hour: 12, minute: 0 };
  let m = /\b(\d{1,2})[:.](\d{2})\s*(am|pm)?(?!\d)/i.exec(t);
  if (m) {
    const h = to24(Number(m[1]), m[3]);
    const min = Number(m[2]);
    return h === null || min > 59 ? null : { hour: h, minute: min };
  }
  m = /\b(\d{1,2})\s*(am|pm)(?![a-z])/i.exec(t);
  if (m) {
    const h = to24(Number(m[1]), m[2]);
    return h === null ? null : { hour: h, minute: 0 };
  }
  m = /(\d{1,2})\s*点(半)?/.exec(t);
  if (m) {
    const h = to24(Number(m[1]), undefined);
    return h === null ? null : { hour: h, minute: m[2] ? 30 : 0 };
  }
  // A bare number only counts after a word that makes it a time: "start 7", "at 7", "jam 7", "7 instead".
  m =
    /\b(?:start(?:s|ing)?|begin(?:s|ning)?|at|to|from|make it|jam)\s+(?:at\s+)?(\d{1,2})(?![\d:.])(?!\s*(?:people|person|ppl|pax|orang|days?|weeks?))/i.exec(t) ??
    /\b(\d{1,2})\s+instead\b/i.exec(t);
  if (m) {
    const h = to24(Number(m[1]), undefined);
    return h === null ? null : { hour: h, minute: 0 };
  }
  return null;
}

function takeLetter(original: string): string | undefined {
  const opt = /\boption\s+([a-e])\b/i.exec(original);
  if (opt) return opt[1]!.toUpperCase();
  const bare = /(?:^|[\s,(])([A-E])(?=$|[\s,:.!?)])/.exec(original);
  return bare ? bare[1] : undefined;
}

/**
 * What a reply to the vote card asks to change, or null when it asks for nothing this can do
 * ("add Sat 3pm" is handled elsewhere). `msgLocal` is the message's time in the group's zone.
 */
export function parseTimeEdit(text: string, msgLocal: DateTime): TimeEdit | null {
  const original = text.replace(/@\w*bot\b/gi, " ").trim();
  if (!original || /^(?:pls\s+|please\s+)?(?:add|suggest)\b/i.test(original) || NOT_A_CHANGE.test(original)) return null;
  const { min, rest } = takeDuration(original);
  const start = takeStart(rest);
  const day = namedDay(rest, msgLocal) ?? undefined;
  const edit: TimeEdit = {};
  if (min !== null) edit.durationMin = min;
  if (start) Object.assign(edit, start);
  // A day on its own only moves a time when the message says so ("move A to Thursday").
  if (day && (start || CHANGE_WORD.test(rest))) edit.day = day;
  if (edit.durationMin === undefined && edit.hour === undefined && !edit.day) return null;
  const L = takeLetter(original);
  if (L) edit.letter = L;
  return edit;
}
