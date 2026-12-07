/**
 * Turns raw LLM output into safe, validated constraints.
 *
 * The LLM is treated as UNTRUSTED (the chat it reads can contain prompt injections), so this
 * module, not the prompt, is the security boundary:
 *  - every constraint must cite a real, non-context message in the batch;
 *  - its user must be that message's author (no attributing availability to anyone else);
 *  - kinds are a closed enum (there is no "free" kind: nobody can be marked free);
 *  - dates must be valid and within sane bounds around the message time;
 *  - at most MAX_PER_MESSAGE constraints per message.
 */
import { DateTime } from "luxon";
import { LlmConstraintSchema, type ExtractionRequest, type ExtractionResponse, type LlmInputMessage } from "../llm/types";
import type { BlockReason } from "./trace";
import type { NewConstraint, Recurrence, Weekday } from "./types";
import { DAY, HOUR } from "../clock";
import { fmtLocal, fromLocal, hhmmToMinutes, isoUtc, SHORT_TO_WEEKDAY, toLocal } from "./time";

export const MAX_PER_MESSAGE = 5;
export const MAX_LOOKBACK_MS = 12 * HOUR;
export const MAX_LOOKAHEAD_MS = 60 * DAY;
export const MAX_RANGE_MS = 14 * DAY;
export const HARD_EXPIRY_MS = 14 * DAY;
export const EXPIRY_GRACE_MS = 24 * HOUR;
export const BUDGET_DEFAULT_MS = 14 * DAY;

/** One message of a batch as the engine knows it (platform ids + the LLM-facing tokens). */
export interface BatchMessage {
  ref: string;
  messageId: string;
  userId: string;
  authorToken: string;
  /** ISO UTC send time. */
  at: string;
  text: string;
  contextOnly: boolean;
}

export interface KeptConstraint {
  constraint: NewConstraint;
  ref: string;
  messageId: string;
}

export interface BlockedConstraint {
  ref: string | null;
  messageId: string | null;
  reason: BlockReason;
  detail?: string;
}

export interface ValidationResult {
  kept: KeptConstraint[];
  blocked: BlockedConstraint[];
}

/** Assigns opaque author tokens (u1, u2...) and refs (m1, m2...) and builds the LLM request. */
export function buildBatch(
  context: { messageId: string; userId: string; at: string; text: string }[],
  batch: { messageId: string; userId: string; at: string; text: string }[],
  tz: string,
): { request: ExtractionRequest; messages: BatchMessage[] } {
  const tokens = new Map<string, string>();
  const tokenFor = (userId: string) => {
    let t = tokens.get(userId);
    if (!t) {
      t = `u${tokens.size + 1}`;
      tokens.set(userId, t);
    }
    return t;
  };
  const messages: BatchMessage[] = [];
  let i = 0;
  for (const [list, contextOnly] of [
    [context, true],
    [batch, false],
  ] as const) {
    for (const m of list) {
      messages.push({
        ref: `m${++i}`,
        messageId: m.messageId,
        userId: m.userId,
        authorToken: tokenFor(m.userId),
        at: m.at,
        text: m.text,
        contextOnly,
      });
    }
  }
  const llmMessages: LlmInputMessage[] = messages.map((m) => {
    const local = toLocal(m.at, tz);
    return {
      ref: m.ref,
      author: m.authorToken,
      localTime: fmtLocal(local),
      weekday: local.toFormat("cccc"),
      text: m.text,
      contextOnly: m.contextOnly,
    };
  });
  return { request: { tz, messages: llmMessages, calendar: calendarFor(messages.at(-1)?.at, tz) }, messages };
}

/** "Sun 2026-12-06 (today)", "Mon 2026-12-07 (tomorrow)", "Tue 2026-12-08", ... for 14 days from `at`. */
export function calendarFor(at: string | undefined, tz: string): string[] | undefined {
  if (!at) return undefined;
  const today = toLocal(at, tz).startOf("day");
  return [...Array(14).keys()].map((i) => {
    const d = today.plus({ days: i });
    return `${d.toFormat("ccc yyyy-MM-dd")}${i === 0 ? " (today)" : i === 1 ? " (tomorrow)" : ""}`;
  });
}

const WEEKDAY_WORDS: [RegExp, number][] = [
  [/\b(mon(day)?|isnin)\b/, 1],
  [/\b(tue|tues|tuesday|selasa)\b/, 2],
  [/\b(wed|weds|wednesday|rabu)\b/, 3],
  [/\b(thu|thur|thurs|thursday|khamis)\b/, 4],
  [/\b(fri|friday|jumaat)\b/, 5],
  [/\b(sat|saturday|sabtu)\b/, 6],
  [/\b(sun|sunday|ahad)\b/, 7],
];
const TOMORROW = /\b(tmr|tmrw|tomorrow|tomoz|esok|besok)\b/;
const TODAY = /\b(today|tonight|later|hari ini|malam ni)\b/;
/** Wording that makes the day relative or plural ("after Monday", "next Mon", "Mon or Tue", a date). */
const NOT_ONE_DAY =
  /\b(after|before|until|till|til|from|next|every|each|week|weekend|weekdays?|or|and|except|between|onwards?|lepas|sebelum)\b|[,&/~]|\s-\s|\d(st|nd|rd|th)\b|\b\d{1,2}\s*[/.-]\s*\d{1,2}\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/;

/**
 * The single day a message names ("monday", "tmr", "today"), as the local start of that day, or
 * null when it names none, several, or a relative range. Used to catch a model that put "Monday"
 * on Tuesday: the date comes from code, the hours from the model.
 */
export function namedDay(text: string, msgLocal: DateTime): DateTime | null {
  const t = text.toLowerCase();
  if (NOT_ONE_DAY.test(t)) return null;
  const today = msgLocal.startOf("day");
  const days = new Set<number>();
  for (const [re, wd] of WEEKDAY_WORDS) if (re.test(t)) days.add(today.plus({ days: (wd - today.weekday + 7) % 7 }).toMillis());
  if (TOMORROW.test(t)) days.add(today.plus({ days: 1 }).toMillis());
  if (TODAY.test(t)) days.add(today.toMillis());
  if (days.size !== 1) return null;
  return DateTime.fromMillis([...days][0]!, { zone: msgLocal.zone });
}

export function validateExtraction(
  response: ExtractionResponse | unknown,
  batch: BatchMessage[],
  opts: { groupId: string; tz: string; now: Date },
): ValidationResult {
  const kept: KeptConstraint[] = [];
  const blocked: BlockedConstraint[] = [];
  const items: unknown[] =
    response && typeof response === "object" && Array.isArray((response as { constraints?: unknown }).constraints)
      ? (response as { constraints: unknown[] }).constraints
      : [];
  const byRef = new Map(batch.map((m) => [m.ref, m]));
  const perMessage = new Map<string, number>();
  const nowMs = opts.now.getTime();

  for (const raw of items) {
    const parsed = LlmConstraintSchema.safeParse(raw);
    if (!parsed.success) {
      blocked.push({ ref: refOf(raw), messageId: null, reason: "schema" });
      continue;
    }
    const c = parsed.data;
    const msg = byRef.get(c.message_ref);
    if (!msg) {
      blocked.push({ ref: c.message_ref, messageId: null, reason: "unknown_source" });
      continue;
    }
    const block = (reason: BlockReason, detail?: string) =>
      blocked.push({ ref: msg.ref, messageId: msg.messageId, reason, detail });

    if (msg.contextOnly) {
      block("context_only");
      continue;
    }
    // Author-only attribution: the core prompt-injection defence.
    if (c.user !== msg.authorToken) {
      block("attribution", `claimed ${c.user.slice(0, 12)}, author ${msg.authorToken}`);
      continue;
    }
    const count = perMessage.get(msg.ref) ?? 0;
    if (count >= MAX_PER_MESSAGE) {
      block("too_many");
      continue;
    }

    const msgMs = new Date(msg.at).getTime();
    const confidence = Number.isFinite(c.confidence) ? Math.min(1, Math.max(0, c.confidence)) : NaN;
    if (Number.isNaN(confidence)) {
      block("schema", "confidence");
      continue;
    }

    let start: DateTime | null = null;
    let end: DateTime | null = null;
    let recurrence: Recurrence | null = null;

    if (c.recurrence) {
      const r = c.recurrence;
      const weekdays = [...new Set(r.weekdays.map((w) => SHORT_TO_WEEKDAY[w]).filter(Boolean))].sort() as Weekday[];
      const sMin = hhmmToMinutes(r.start_time);
      let eMin = hhmmToMinutes(r.end_time === "23:59" ? "24:00" : r.end_time);
      const until = fromLocal(r.valid_until_local.length === 10 ? `${r.valid_until_local}T24:00` : r.valid_until_local, opts.tz);
      if (weekdays.length === 0 || sMin === null || eMin === null || !until) {
        block("bad_time", "recurrence");
        continue;
      }
      if (eMin <= sMin) eMin = 1440; // crosses midnight: MVP clamps to end of day
      if (until.toMillis() < msgMs) {
        block("out_of_range", "recurrence ended before message");
        continue;
      }
      const cappedUntil = Math.min(until.toMillis(), msgMs + HARD_EXPIRY_MS);
      recurrence = {
        weekdays,
        startTime: r.start_time,
        endTime: eMin === 1440 ? "24:00" : r.end_time,
        validUntil: new Date(cappedUntil).toISOString(),
      };
    } else {
      if (c.start_local) {
        start = fromLocal(c.start_local, opts.tz);
        if (!start) {
          block("bad_time", "start");
          continue;
        }
      }
      if (c.end_local) {
        end = fromLocal(c.end_local.endsWith("T23:59") ? c.end_local.replace("T23:59", "T24:00") : c.end_local, opts.tz);
        if (!end) {
          block("bad_time", "end");
          continue;
        }
      }
      if (c.kind === "budget_low") {
        start ??= DateTime.fromMillis(msgMs);
        end ??= DateTime.fromMillis(msgMs + BUDGET_DEFAULT_MS);
      }
      if (!start && end) start = DateTime.fromMillis(Math.min(msgMs, end.toMillis() - 1));
      if (!start || !end) {
        block("incomplete");
        continue;
      }
      if (end.toMillis() <= start.toMillis()) {
        block("bad_time", "end before start");
        continue;
      }
      if (start.toMillis() < msgMs - MAX_LOOKBACK_MS || end.toMillis() > msgMs + MAX_LOOKAHEAD_MS) {
        block("out_of_range");
        continue;
      }
      if (end.toMillis() - start.toMillis() > MAX_RANGE_MS) {
        end = DateTime.fromMillis(start.toMillis() + MAX_RANGE_MS);
      }
      // A message that names one day ("monday can") puts the constraint on that day: if the model
      // chose another date for a period of a day or less, move it there and keep the hours.
      const day = c.kind === "budget_low" ? null : namedDay(msg.text, toLocal(msg.at, opts.tz));
      if (day && end.toMillis() - start.toMillis() <= DAY) {
        const startDay = start.setZone(opts.tz).startOf("day");
        const shift = Math.round(day.diff(startDay, "days").days);
        if (shift !== 0) {
          start = start.setZone(opts.tz).plus({ days: shift });
          end = end.setZone(opts.tz).plus({ days: shift });
        }
      }
    }

    const endMs = recurrence ? new Date(recurrence.validUntil).getTime() : end!.toMillis();
    const expiresMs = Math.min(endMs + EXPIRY_GRACE_MS, nowMs + HARD_EXPIRY_MS);
    if (endMs <= nowMs) {
      block("expired");
      continue;
    }

    perMessage.set(msg.ref, count + 1);
    kept.push({
      ref: msg.ref,
      messageId: msg.messageId,
      constraint: {
        groupId: opts.groupId,
        userId: msg.userId,
        kind: c.kind,
        start: start ? isoUtc(start) : null,
        end: end ? isoUtc(end) : null,
        recurrence,
        confidence: round2(confidence),
        confirmed: false,
        sourceMessageId: msg.messageId,
        expiresAt: new Date(expiresMs).toISOString(),
      },
    });
  }
  return { kept, blocked };
}

function refOf(raw: unknown): string | null {
  return raw && typeof raw === "object" && typeof (raw as { message_ref?: unknown }).message_ref === "string"
    ? (raw as { message_ref: string }).message_ref
    : null;
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
