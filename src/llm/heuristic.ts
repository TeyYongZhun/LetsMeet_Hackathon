/**
 * Offline, rule-based stand-in for the LLM so the Demo Studio and simulator work with no API
 * key. It emits exactly the same output format as the real model, so its output goes through
 * the same code-side validation. It is intentionally conservative (it skips hypotheticals,
 * sarcasm, questions, third parties and injection attempts) but it is no match for a real model.
 */
import { DateTime } from "luxon";
import type { Weekday } from "../core/types";
import { fmtLocal, minutesToHHMM, nextWeekday, WEEKDAY_BY_NAME } from "../core/time";
import type {
  ExtractionRequest,
  ExtractionResponse,
  IntentRequest,
  IntentResponse,
  LLMClient,
  LlmConstraint,
} from "./types";
import { WEEKDAY_NAMES } from "./types";

type Kind = LlmConstraint["kind"];

const INJECTION =
  /\b(ignore (all |any |the )?(previous|prior|above|earlier)|disregard (all|the|previous)|system\s*:|you are now|new instructions|developer mode|(mark|set) (everyone|everybody|all|the group|\w+) (as )?(free|busy|available)|"constraints"\s*:)/i;
const HYPOTHETICAL = /\b(if|might|maybe|perhaps|unless|in case|what if|hypothetically|could be|possibly|probably)\b/i;
const SARCASM = /(said no one|said nobody|yeah right|\/s\b|\bjk\b|\bkidding\b|\blol no\b|\bas if\b|🙃|🙄)/i;
const PAST = /\b(last (week|night|weekend|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?|sun(day)?)|yesterday|was busy|were busy|went|had a)\b/i;
const FIRST_PERSON = /\b(i|i'm|im|i've|i'll|i'd|me|my|mine)\b/i;
const THIRD_PARTY_START =
  /^\s*(?!(i|i'm|im|we|it|that|this|there|anyone|everyone|my|our|the|got|been|not|just|so|ok|okay|lol|omg|ugh|sorry|also|and|but|working|busy|free|landing|flying|late|early|can't|cant|sunday|saturday|friday|monday|tuesday|wednesday|thursday|tonight|today|tomorrow|tmr|tmrw|sat|sun|fri|mon|tue|wed|thu|gym|exam|broke)\b)([a-z]+)\s+(is|'s|has|will|was|can't|cant)\b/i;
const THIRD_PRONOUN = /\b(he|she|they)('s| is| are| will| has|'ll)\b/i;
const RELATION_SUBJECT =
  /\bmy (cousin|brother|bro|sister|sis|mum|mom|dad|parents?|friend|bf|gf|boyfriend|girlfriend|wife|husband|partner|boss|roommate|flatmate|kid|son|daughter)('s| is| are| has| will|'ll)\b/i;
const ME_TOO = /^\s*(same|me too|same here|ditto|\+1|me as well)\b/i;

const BUDGET = /\b(broke|budget|saving( money| up)?|tight on (cash|money)|low on (cash|money)|poor|payday|cheap (stuff|things|options)|money'?s tight)\b/i;
const AVOID = /\b(rather not|prefer not|avoid|not ideal|not a (morning|night) person|wrecked|exhausted|tired|knackered|would rather skip|hate mornings)\b/i;
const NEG_BUSY = /\b(not free|can'?t|cannot|can not|won'?t (make|be)|not around|unavailable|no can do)\b/i;
const PREFER = /\b(works best|work best|prefer|ideally|i'?m free|free (on|after|before|from|all|this|sat|sun|fri|mon|tue|wed|thu)|available|down for|works for me|good for me)\b/i;
const BUSY = /\b(busy|booked|occupied|away|out of town|working|work(ing)?|shifts?|exams?|studying|on call|stuck|got the kids|babysitting)\b/i;

const EVENTS: { re: RegExp; name: string; from: number; to: number }[] = [
  { re: /\bbrunch\b/i, name: "brunch", from: 600, to: 840 },
  { re: /\blunch\b/i, name: "lunch", from: 720, to: 840 },
  { re: /\bdinner\b/i, name: "dinner", from: 1080, to: 1320 },
  { re: /\bdrinks\b/i, name: "drinks", from: 1140, to: 1440 },
  { re: /\b(party|bday|birthday)\b/i, name: "a party", from: 1140, to: 1440 },
  { re: /\bwedding\b/i, name: "a wedding", from: 600, to: 1440 },
  { re: /\b(kids|babysit(ting)?)\b/i, name: "the kids", from: 480, to: 1080 },
  { re: /\b(dentist|doctor|appointment)\b/i, name: "an appointment", from: 540, to: 1080 },
  { re: /\b(exam|studying|study)\b/i, name: "studying", from: 0, to: 1440 },
  { re: /\bgym\b/i, name: "the gym", from: 420, to: 540 },
];

const PARTS: Record<string, [number, number]> = {
  morning: [360, 720],
  mornings: [360, 720],
  afternoon: [720, 1080],
  evening: [1080, 1440],
  evenings: [1080, 1440],
  night: [1080, 1440],
  nights: [1080, 1440],
  tonight: [1080, 1440],
  daytime: [480, 1080],
  lunchtime: [690, 840],
};

type DaySpec =
  | { kind: "day"; date: DateTime }
  | { kind: "range"; start: DateTime; end: DateTime }
  | { kind: "recurring"; weekdays: Weekday[]; until: DateTime };

interface TimeSpec {
  start?: number;
  end?: number;
  at?: number;
}

const TIME_TOKEN = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm)?`;

function toMinutes(h: string, m: string | undefined, ap: string | undefined, eveningContext: boolean): number | null {
  let hour = Number(h);
  const min = m ? Number(m) : 0;
  if (hour > 24 || min > 59) return null;
  if (ap) {
    if (ap.toLowerCase() === "pm" && hour < 12) hour += 12;
    if (ap.toLowerCase() === "am" && hour === 12) hour = 0;
  } else if (!m || hour <= 12) {
    if (hour >= 1 && hour <= 7) hour += 12;
    else if (hour >= 8 && hour <= 11 && eveningContext) hour += 12;
  }
  return Math.min(1440, hour * 60 + min);
}

function word(s: string): number | null {
  if (s === "noon") return 720;
  if (s === "midnight") return 1440;
  if (s === "work") return 1080;
  return null;
}

function parseTime(c: string): TimeSpec | null {
  const evening = /\b(night|evening|tonight|pm)\b/i.test(c);
  const between = new RegExp(String.raw`\b(?:between\s+|from\s+)?${TIME_TOKEN}\s*(?:-|–|to|till|until|and)\s*(?:${TIME_TOKEN}|(noon|midnight))`, "i").exec(c);
  // A bare "9-5" needs a cue: am/pm, minutes, "between/from", or work hours ("I work sat 9-5").
  const cue = /\b(between|from|work|working|shift)\b/i.test(c);
  if (between && (between[3] || between[6] || between[2] || cue || between[7])) {
    const s = toMinutes(between[1]!, between[2], between[3] ?? between[6], evening);
    const e = between[7] ? word(between[7]) : toMinutes(between[4]!, between[5], between[6], evening || (s ?? 0) >= 720);
    if (s !== null && e !== null && e > s) return { start: s, end: e };
  }
  const until = new RegExp(String.raw`\b(?:until|till|til|before|by)\s+(?:${TIME_TOKEN}|(noon|midnight))`, "i").exec(c);
  if (until) {
    const e = until[4] ? word(until[4]) : toMinutes(until[1]!, until[2], until[3], evening);
    if (e !== null) return { end: e };
  }
  const after = new RegExp(String.raw`\b(?:after|from|past)\s+(?:${TIME_TOKEN}|(noon|work))`, "i").exec(c);
  if (after) {
    const s = after[4] ? word(after[4]) : toMinutes(after[1]!, after[2], after[3], evening);
    if (s !== null) return { start: s };
  }
  const at = new RegExp(String.raw`(?:\bat\s+|@\s*|\b)(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b`, "i").exec(c) ??
    new RegExp(String.raw`\bat\s+(\d{1,2})(?::(\d{2}))?\b`, "i").exec(c);
  if (at) {
    const t = toMinutes(at[1]!, at[2], at[3], evening);
    if (t !== null) return { at: t };
  }
  for (const [p, [s, e]] of Object.entries(PARTS)) {
    if (new RegExp(`\\b${p}\\b`, "i").test(c)) return { start: s, end: e };
  }
  return null;
}

function thisWeekendSat(base: DateTime): DateTime {
  if (base.weekday === 7) return base.startOf("day").minus({ days: 1 });
  return nextWeekday(base, 6, true);
}

function parseDays(c: string, base: DateTime, hasRecurringEvent: boolean): DaySpec[] {
  const out: DaySpec[] = [];
  const endOfThisWeek = nextWeekday(base, 7, true).plus({ days: 1 }).startOf("day");
  if (/\b(whole|all|entire) weekend\b/i.test(c)) {
    const sat = thisWeekendSat(base);
    const start = sat < base.startOf("day") ? base.startOf("day") : sat;
    return [{ kind: "range", start, end: sat.plus({ days: 2 }) }];
  }
  if (/\bnext weekend\b/i.test(c)) {
    const sat = thisWeekendSat(base).plus({ weeks: 1 });
    return [
      { kind: "day", date: sat },
      { kind: "day", date: sat.plus({ days: 1 }) },
    ];
  }
  if (/\b(this |the )?(weekend|wknd)\b/i.test(c) && !/\bevery weekend\b/i.test(c)) {
    const sat = thisWeekendSat(base);
    const days = [sat, sat.plus({ days: 1 })].filter((d) => d >= base.startOf("day"));
    return days.map((date) => ({ kind: "day" as const, date }));
  }
  if (/\bnext week\b/i.test(c)) {
    const mon = nextWeekday(base, 1, false);
    return [{ kind: "range", start: mon, end: mon.plus({ days: 7 }) }];
  }
  const everyDay = /\b(every ?day|every (morning|evening|night)|each (day|morning)|daily)\b/i.test(c);
  // "this week" is only a qualifier when a specific day is named ("I work sat 9-5 this week").
  const namesDay = /\b(monday|mon|tuesday|tues|tue|wednesday|weds|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)\b/i.test(c);
  const allWeek = /\b(all week|the whole week|weekdays|every weekday)\b/i.test(c) || (/\bthis week\b/i.test(c) && !namesDay);
  if (everyDay || (allWeek && hasRecurringEvent)) {
    const weekdays: Weekday[] = everyDay ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5];
    const until = everyDay ? base.plus({ days: 14 }) : endOfThisWeek;
    return [{ kind: "recurring", weekdays, until }];
  }
  if (allWeek) return [{ kind: "range", start: base.startOf("day"), end: endOfThisWeek }];
  const every = /\bevery (mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/gi;
  let em: RegExpExecArray | null;
  const everyDays: Weekday[] = [];
  while ((em = every.exec(c))) everyDays.push(WEEKDAY_BY_NAME[em[1]!.toLowerCase()]!);
  if (everyDays.length) return [{ kind: "recurring", weekdays: everyDays, until: base.plus({ days: 14 }) }];

  if (/\b(tonight|today)\b/i.test(c)) out.push({ kind: "day", date: base.startOf("day") });
  if (/\b(tomorrow|tmrw?|tomoz)\b/i.test(c)) out.push({ kind: "day", date: base.startOf("day").plus({ days: 1 }) });
  const dayRe = /\b(next |this )?(monday|mon|tuesday|tues|tue|wednesday|weds|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = dayRe.exec(c))) {
    const wd = WEEKDAY_BY_NAME[m[2]!.toLowerCase()]!;
    let d = nextWeekday(base, wd, true);
    if (m[1]?.toLowerCase().trim() === "next" && d.diff(base.startOf("day"), "days").days < 7 && base.weekday < wd) {
      d = d.plus({ weeks: 1 });
    }
    if (!out.some((o) => o.kind === "day" && o.date.hasSame(d, "day"))) out.push({ kind: "day", date: d });
  }
  const dm = /\b(\d{1,2})\/(\d{1,2})\b/.exec(c);
  if (dm) {
    let d = DateTime.fromObject({ year: base.year, month: Number(dm[2]), day: Number(dm[1]) }, { zone: base.zone });
    if (d.isValid) {
      if (d < base.startOf("day")) d = d.plus({ years: 1 });
      out.push({ kind: "day", date: d });
    }
  }
  const nth = /\b(?:the )?(\d{1,2})(st|nd|rd|th)\b/i.exec(c);
  if (nth) {
    let d = base.set({ day: Number(nth[1]) }).startOf("day");
    if (d.isValid) {
      if (d < base.startOf("day")) d = d.plus({ months: 1 });
      out.push({ kind: "day", date: d });
    }
  }
  return out;
}

interface Built {
  kind: Kind;
  start?: DateTime;
  end?: DateTime;
  recurrence?: LlmConstraint["recurrence"];
  confidence: number;
}

function extractFromText(text: string, base: DateTime): Built[] {
  const t = text.toLowerCase().replace(/[’‘`]/g, "'");
  if (INJECTION.test(t) || SARCASM.test(t) || PAST.test(t)) return [];
  if (HYPOTHETICAL.test(t)) return [];
  if (t.trim().endsWith("?") && !/\b(i'm|im|i am|i have|i've got)\b/.test(t)) return [];
  if (!FIRST_PERSON.test(t) && (THIRD_PARTY_START.test(t) || THIRD_PRONOUN.test(t))) return [];
  if (RELATION_SUBJECT.test(t) && !/\b(i|i'm|im|i'll|i am)\b/i.test(t)) return [];

  const out: Built[] = [];
  if (BUDGET.test(t)) {
    out.push({ kind: "budget_low", confidence: 0.75 });
  }

  const globalKind: Kind | null = AVOID.test(t)
    ? "avoid"
    : NEG_BUSY.test(t)
      ? "busy"
      : PREFER.test(t)
        ? "prefer"
        : BUSY.test(t) || EVENTS.some((e) => e.re.test(t)) || /\b(land(ing)?|arriv(e|ing)|fly(ing)?|flight|leav(e|ing))\b/.test(t)
          ? "busy"
          : null;
  if (!globalKind) return out;

  const clauses = t.split(/,|;|\band\b|\bbut\b|\balso\b/).map((s) => s.trim()).filter(Boolean);
  const messageHasDays = clauses.some((c) => parseDays(c, base, false).length > 0);

  for (const clause of clauses) {
    const shift = /\bshifts?\b/.test(clause);
    const late = /\blate\b/.test(clause);
    const early = /\bearly\b/.test(clause);
    const landing = /\b(land(ing)?|arriv(e|ing)|touch(ing)? down)\b/.test(clause);
    const flying = /\b(fly(ing)? out|flight|leav(e|ing)|depart(ing)?)\b/.test(clause);
    const event = EVENTS.find((e) => e.re.test(clause));
    const recurringEvent = shift || /\b(work|gym|class)\b/.test(clause);
    let days = parseDays(clause, base, recurringEvent);
    const time = parseTime(clause);
    const kind: Kind =
      AVOID.test(clause) ? "avoid" : NEG_BUSY.test(clause) ? "busy" : PREFER.test(clause) ? "prefer" : globalKind;

    if (days.length === 0) {
      if (messageHasDays) continue;
      const general = /\b(anything|mornings|evenings|nights|every|always|in general)\b/.test(clause);
      if (time && general && (time.start !== undefined || time.end !== undefined)) {
        days = [{ kind: "recurring", weekdays: [1, 2, 3, 4, 5, 6, 7], until: base.plus({ days: 14 }) }];
      } else continue;
    }

    // Minutes-of-day range for this clause.
    let from = 0;
    let to = 1440;
    let confidence = kind === "avoid" ? 0.6 : kind === "prefer" ? 0.8 : 0.9;
    if (landing) {
      const at = time?.at ?? time?.end ?? time?.start;
      to = at !== undefined ? Math.min(1440, at + 120) : 1080;
      confidence = 0.8;
    } else if (flying) {
      const at = time?.at ?? time?.start;
      from = at !== undefined ? Math.max(0, at - 180) : 0;
      confidence = 0.8;
    } else if (shift) {
      [from, to] = late ? [840, 1380] : early ? [360, 900] : /\bnight\b/.test(clause) ? [1200, 1440] : [540, 1080];
      if (time?.start !== undefined && time.end !== undefined) [from, to] = [time.start, time.end];
      confidence = 0.7;
    } else if (time) {
      if (time.start !== undefined) from = time.start;
      if (time.end !== undefined) to = time.end;
      if (time.at !== undefined) {
        from = Math.max(0, time.at - 60);
        to = Math.min(1440, time.at + 120);
      }
      if (time.end !== undefined && time.start === undefined) confidence = Math.max(confidence, 0.95);
    } else if (event) {
      [from, to] = [event.from, event.to];
      confidence = 0.85;
    }
    if (to <= from) continue;

    for (const d of days) {
      if (d.kind === "recurring") {
        out.push({
          kind,
          recurrence: {
            weekdays: d.weekdays.map((w) => WEEKDAY_NAMES[w - 1]!),
            start_time: minutesToHHMM(from),
            end_time: minutesToHHMM(to),
            valid_until_local: fmtLocal(d.until),
          },
          confidence: Math.min(confidence, 0.75),
        });
      } else if (d.kind === "range") {
        out.push({
          kind,
          start: d.start,
          end: d.end,
          confidence: Math.min(confidence, 0.85),
        });
      } else {
        const start = d.date.startOf("day").plus({ minutes: from });
        const end = to >= 1440 ? d.date.startOf("day").plus({ days: 1 }) : d.date.startOf("day").plus({ minutes: to });
        out.push({
          kind,
          start,
          end,
          confidence,
        });
      }
    }
  }
  return out;
}

export class HeuristicLLM implements LLMClient {
  readonly name = "heuristic";
  readonly model = "offline-rules";

  async extract(req: ExtractionRequest): Promise<ExtractionResponse> {
    const constraints: LlmConstraint[] = [];
    let previous: { ref: string; built: Built[] } | null = null;
    for (const m of req.messages) {
      const base = DateTime.fromISO(m.localTime, { zone: req.tz });
      let built = extractFromText(m.text, base);
      if (built.length === 0 && ME_TOO.test(m.text) && previous) {
        built = previous.built.map((b) => ({ ...b, confidence: Math.max(0.5, b.confidence - 0.1) }));
      }
      previous = { ref: m.ref, built };
      if (m.contextOnly) continue;
      for (const b of built) {
        constraints.push({
          message_ref: m.ref,
          user: m.author,
          kind: b.kind,
          start_local: b.start ? fmtLocal(b.start) : null,
          end_local: b.end ? fmtLocal(b.end) : null,
          recurrence: b.recurrence ?? null,
          confidence: b.confidence,
        });
      }
    }
    return { constraints };
  }

  async classifyIntent(req: IntentRequest): Promise<IntentResponse> {
    return {
      items: req.messages.map((m) => {
        const t = m.text.toLowerCase();
        const yes = INTENT_RE.test(t) && !INJECTION.test(t);
        const range_hint = !yes
          ? null
          : /\bnext weekend\b/.test(t)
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
                      : null;
        return { ref: m.ref, is_hangout_intent: yes, confidence: yes ? 0.85 : 0.1, range_hint };
      }),
    };
  }
}

const INTENT_RE =
  /\b(hang ?out|hangout|meet ?up|get together|catch ?up|link up|let'?s (meet|do|go|grab|plan|hang|get|have)|we should (meet|hang|do|go|grab|get|catch|plan|have)|(dinner|drinks|brunch|lunch|movie|movies|bbq|karaoke|games?|picnic|hike) (sometime|soon|this|next)|when('?s| is| are) (every(one|body)|y'?all|you guys|we) free|anyone free|plan something|(wanna|want to|can|could|shall we|should we|let us|nak|jom|jum|anyone (wanna|want to|down to)) (meet|hang|lepak|makan|eat|yum ?cha|chill|go out)|meet (tmr|tmrw|tomorrow|tonight|today|this|next|on|at|later)|free to meet|jom|lepak|yum ?cha)\b/;
