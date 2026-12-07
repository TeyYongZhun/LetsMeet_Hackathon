/**
 * Cheap, local prefilters that decide whether a message is worth an LLM call.
 * Over-inclusion only costs a cheap call; under-inclusion loses data, so err broad.
 */

export type MatchKind = "day" | "time" | "avail" | "event" | "intent";

export interface PrefilterMatch {
  start: number;
  end: number;
  kind: MatchKind;
}

export interface PrefilterResult {
  availability: boolean;
  intent: boolean;
  matches: PrefilterMatch[];
}

const DAY =
  /\b(mon(day)?|tue(s|sday)?|wed(s|nesday)?|thu(r|rs|rsday)?|fri(day)?|sat(urday)?|sun(day)?|today|tonight|tmrw?|tomorrow|tomoz|weekend|wknd|weekdays?|next week|this week|all week|(\d{1,2})(st|nd|rd|th)|\d{1,2}\/\d{1,2}|(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d{1,2})\b/gi;

const TIME =
  /\b(\d{1,2}(:\d{2})?\s?(am|pm)|\d{1,2}:\d{2}|noon|midnight|morning|mornings|afternoon|evening|evenings|night|nights|daytime|lunchtime|after work)\b/gi;

const AVAIL =
  /\b(busy|free|available|unavailable|booked|occupied|can'?t|cannot|can not|won'?t (make|be)|not (around|free|able)|away|out of town|travel(l?ing)?|fly(ing)?|flight|land(ing)?|arriv(e|ing)|leav(e|ing)|shifts?|work(ing)?|overtime|on call|exams?|studying|deadline|broke|budget|payday|saving|tight|cheap|prefer|rather|ideally|avoid|works (best|for me)|down for|until|till|til|before|after|wrecked|tired)\b/gi;

const EVENT =
  /\b(brunch|lunch|dinner|drinks|party|wedding|birthday|bday|dentist|doctor|appointment|class|lecture|meeting|gym|practice|game|concert|kids|babysit(ting)?|parents|family|church|date)\b/gi;

const INTENT =
  /\b(hang ?out|hangout|meet ?up|get together|catch ?up|link up|let'?s (meet|do|go|grab|plan|hang|get|have)|we should (meet|hang|do|go|grab|get|catch|plan|have)|(dinner|drinks|brunch|lunch|movie|movies|bbq|karaoke|games?|picnic|hike) (sometime|soon|this|next)|when('?s| is| are) (every(one|body)|y'?all|you guys|we) free|anyone free|plan something|been (too |so )?long|miss (you|y'?all|you guys)|(wanna|want to|can|could|shall we|should we|let us|nak|jom|jum|anyone (wanna|want to|down to)) (meet|hang|lepak|makan|eat|yum ?cha|chill|go out)|meet (tmr|tmrw|tomorrow|tonight|today|this|next|on|at|later)|free to meet|jom|lepak|yum ?cha)\b/gi;

function collect(re: RegExp, kind: MatchKind, text: string, out: PrefilterMatch[]) {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push({ start: m.index, end: m.index + m[0].length, kind });
    if (m[0].length === 0) re.lastIndex++;
  }
}

export function prefilter(text: string): PrefilterResult {
  const matches: PrefilterMatch[] = [];
  collect(DAY, "day", text, matches);
  collect(TIME, "time", text, matches);
  collect(AVAIL, "avail", text, matches);
  collect(EVENT, "event", text, matches);
  collect(INTENT, "intent", text, matches);
  matches.sort((a, b) => a.start - b.start || b.end - a.end);
  const has = (k: MatchKind) => matches.some((m) => m.kind === k);
  const availability =
    has("avail") || (has("event") && (has("day") || has("time"))) || (has("day") && has("time"));
  return { availability, intent: has("intent"), matches };
}
