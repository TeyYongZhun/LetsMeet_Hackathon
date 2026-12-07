/**
 * Platform-neutral message builders. Everything LetsMeet says goes to the group, so output
 * never reveals reasons, and never names who can't make a time (counts only).
 * Markup: **bold**, __italic__, {{u:id|name}} mentions (see core/platform.ts).
 */
import { mention, type Button, type RichMessage } from "./platform";
import { RANGE_LABEL } from "./request";
import { fmtDay, fmtRange, fmtShort, fmtTime, toLocal } from "./time";
import type { Plan, RangeHint, Slot } from "./types";
import type { Stats } from "./metrics";
import { DateTime } from "luxon";

export const RANGE_CODES: Record<RangeHint, string> = {
  this_weekend: "tw",
  next_weekend: "nw",
  this_week: "tk",
  next_week: "nk",
  tonight: "tn",
  tomorrow: "tm",
  next_14_days: "14",
};
export const CODE_RANGES: Record<string, RangeHint> = Object.fromEntries(
  Object.entries(RANGE_CODES).map(([k, v]) => [v, k as RangeHint]),
);

/** Short labels for range buttons. */
const RANGE_BUTTON: Record<RangeHint, string> = {
  this_weekend: "This weekend",
  next_weekend: "Next weekend",
  this_week: "This week",
  next_week: "Next week",
  tonight: "Tonight",
  tomorrow: "Tomorrow",
  next_14_days: "Next 2 weeks",
};

export function durationLabel(min: number): string {
  return min % 60 === 0 ? `${min / 60}h` : `${(min / 60).toFixed(1).replace(/\.0$/, "")}h`;
}

export function fmtDeadline(iso: string, tz: string): string {
  const d = toLocal(iso, tz);
  return `${fmtDay(d)}, ${fmtTime(d)}`;
}

export function rangeText(hint: RangeHint | null): string {
  return hint ? RANGE_LABEL[hint] : "the next 2 weeks";
}

export interface Person {
  userId: string;
  name: string;
}

function people(n: number): string {
  return `${n} ${n === 1 ? "person" : "people"}`;
}

// ---------- consent & lifecycle ----------

export function consentMessage(session = false): RichMessage {
  return {
    kind: "consent",
    text: [
      "👋 Hi! I'm **LetsMeet**. I find a time when everyone's free: no polls, no links, no sign-ups.",
      "",
      session
        ? "• I only read the chat **after someone tags me**, and I stop as soon as you type /plan (or after 24h)."
        : "• I quietly notice things like “late shifts all week” or “landing Sat 4pm”.",
      "• 🔒 I keep only who's busy when, **never your messages**, and it expires on its own.",
      "• 🙈 I never say why someone's busy, just “4/5 likely free”.",
      session ? "• /cancel stops me and forgets what I heard." : "• An admin can remove me at any time, and everything I noticed expires on its own.",
      "",
      "An admin needs to tap Enable before I read anything.",
    ].join("\n"),
    buttons: [[{ label: "✅ Enable LetsMeet (admins)", data: "en" }]],
  };
}

/** The bot only receives /commands here, so it can't learn anyone's availability. */
export function cantReadMessage(): RichMessage {
  return {
    kind: "info",
    text: [
      "⚠️ **I can't see your chat messages here**, only /commands. So I can't learn who's busy, and the times I suggest are just common hangout times.",
      "",
      "To fix it, either:",
      "• make me a **group admin** (easiest), or",
      "• my owner sends /setprivacy to @BotFather, picks **Disable**, then removes me from this group and adds me back.",
    ].join("\n"),
  };
}

export function enabledMessage(by: Person, tz: string, session = false): RichMessage {
  return {
    kind: "enabled",
    text: [
      `✅ **Ready!** Enabled by ${mention(by.userId, by.name)}.`,
      session
        ? "I'm not reading anything yet. When you want to meet, tag me (or type /listen), chat about times, then type /plan."
        : "Just chat normally. When someone says “let's hang out”, I'll offer to find a time. Or type /plan anytime.",
      `🕒 Times are in **${tz}**.`,
    ].join("\n"),
  };
}

export function helpMessage(session = false): RichMessage {
  const steps = session
    ? [
        "1️⃣ Tag me or use /listen to start listening to chats.",
        "2️⃣ Chat about your availability (“tmr 8pm?”, “Monday works”).",
        "3️⃣ Type /plan to stop listening and post a poll.",
        "4️⃣ Vote for every time that works—I’ll confirm it once there’s a match 🎉",
      ]
    : [
        "1️⃣ Say “let's hang out this weekend” (or type /plan)",
        "2️⃣ Tap every time that works for you",
        "3️⃣ I lock it in when enough people pick the same time 🎉",
      ];
  return {
    kind: "info",
    text: [
      "**LetsMeet Quick Guide**",
      ...steps,
      "",
      "**Commands**",
      ...(session ? ["/listen: start listening for meeting times"] : []),
      "/plan: find a time (e.g. /plan next week 2h)",
      session ? "/cancel: stop listening and forget what I heard, or cancel the current plan" : "/cancel: cancel the current plan (organizer or admins)",
      "/help: LetsMeet quick guide",
      "",
      "**Edit a poll** (reply to the poll message):",
      "• “A start 7pm” → moves A",
      "• “B start 8pm” → moves B",
      "• “duration is 3 hours” → sets duration",
      "• “add Sat 3pm” → adds a slot",
    ].join("\n"),
  };
}

// ---------- listening sessions ----------

/** Posted when someone tags the bot: it reads the chat from now until /plan, /cancel or `until`. */
export function listeningMessage(by: Person, until: string, tz: string): RichMessage {
  return {
    kind: "listen",
    text: [
      `👀 **I am listening now** (started by ${mention(by.userId, by.name)})`,
      "",
      "Everyone can start discussing now — just mention when you're free (e.g. __“tmr 8pm?”__, __“Mon works”__).",
      `Tap **Plan now** or /plan when ready (auto-stops ${fmtDeadline(until, tz)}).`,
      "",
      "🔒 Only saves free times, not messages",
      "❌ /cancel to stop listening",
    ].join("\n"),
    buttons: [
      [
        { label: "🗓 Plan now", data: "ls:p" },
        { label: "✖ Stop listening", data: "ls:x" },
      ],
    ],
  };
}

export type ListenEnd = "plan" | "cancel" | "timeout";

/** What the "I'm listening" message turns into when the session ends. */
export function listenEnded(why: ListenEnd, byName?: string): RichMessage {
  const text =
    why === "plan"
      ? "✅ **Stopped listening.** Planning with the times you mentioned 👇"
      : why === "cancel"
        ? `✖ **Stopped listening**${byName ? ` (${byName})` : ""}. I forgot everything I picked up.`
        : "⏹ **Stopped listening** after 24h without a /plan.";
  return { kind: "listen", text };
}

export function listenTimedOut(): RichMessage {
  return { kind: "info", text: "⏹ I stopped listening because nobody typed /plan within 24h. Tag me again whenever you want to plan." };
}

export function listenCancelled(): RichMessage {
  return { kind: "info", text: "✖ Stopped listening and forgot what I heard. Tag me again whenever you want to plan." };
}

/** /plan in a session where nobody named a time that works: keep listening instead of guessing. */
export function noTimesHeard(): RichMessage {
  return {
    kind: "info",
    text: [
      "🤔 I didn't catch a time that works for anyone yet, so I'm still listening.",
      "Say something like “Tue 8pm can” or “free Wed night”, then type /plan again.",
      "Or type /plan next week to let me suggest times.",
    ].join("\n"),
  };
}

// ---------- intent ----------

/** The prompt doubles as the date picker, so "Yes" and "when" are one tap. */
export function intentPrompt(hint: RangeHint | null): RichMessage {
  const tap = (h: RangeHint, label = RANGE_BUTTON[h]): Button => ({ label, data: `in:y:${RANGE_CODES[h]}` });
  const others = (["this_weekend", "next_week", "next_14_days"] as RangeHint[]).filter((h) => h !== hint);
  const buttons: Button[][] =
    hint && hint !== "next_14_days"
      ? [[tap(hint, `✅ Yes, ${RANGE_LABEL[hint]}`)], others.slice(0, 2).map((h) => tap(h)), [{ label: "No thanks", data: "in:n" }]]
      : [[tap("this_weekend"), tap("next_week")], [tap("next_14_days"), { label: "No thanks", data: "in:n" }]];
  return {
    kind: "intent_prompt",
    text: `👋 Sounds like a hangout! Want me to find a time${hint ? ` ${RANGE_LABEL[hint]}` : ""}?`,
    buttons,
    meta: { rangeHint: hint },
  };
}

export function intentAccepted(org: Person, hint: RangeHint | null): RichMessage {
  return { kind: "intent_prompt", text: `✅ ${mention(org.userId, org.name)} is organizing (${rangeText(hint)}). Finding times…` };
}

export function intentDeclined(): RichMessage {
  return { kind: "intent_prompt", text: "👍 No worries, I'll stay quiet." };
}

// ---------- voting ----------

export interface SlotTally {
  slot: Slot;
  yes: Person[];
  /** "None work" / "can't make it" count. Never rendered with names. */
  cant: number;
}

export interface VoteView {
  plan: Plan;
  tz: string;
  tallies: SlotTally[];
  quorum: number;
  rosterSize: number;
  /** Distinct people who have voted this round (including "None work"). */
  voted: number;
  must: Person[];
  organizer: Person;
  closed?: { lockedSlotId: number | null; note: string };
}

/** Most options a vote card can hold (letters A-E). */
export const MAX_OPTIONS = 5;

export function letter(idx: number): string {
  return "ABCDE"[idx] ?? "?";
}

function lockRuleLine(v: VoteView): string {
  const must = v.must.length ? `, incl. ${v.must.map((m) => m.name).join(" & ")}` : "";
  return `Pick all times that work (locks at ${v.quorum} ${v.quorum === 1 ? "vote" : "votes"}${must}):`;
}

export function voteData(plan: Plan, idx: number | "x"): string {
  return `v:${plan.id}:${plan.round}:${idx}`;
}

export function voteMessage(v: VoteView): RichMessage {
  const { plan, tz } = v;
  const hint = rangeText(plan.request.rangeHint);
  const fromChat = Boolean(plan.request.fromChat) && plan.round === 1;
  // Option A is the best match when the times came from the chat (most people said they can).
  const top = fromChat ? v.tallies.find((t) => t.slot.idx === 0) : undefined;
  const lines: string[] = [];
  const dur = durationLabel(plan.request.durationMin);
  const title = plan.round > 1 ? `Round ${plan.round}: fresh times` : "LetsMeet";
  lines.push(`📅 **${title}** (${fromChat ? dur : `${hint} · ${dur}`})`);
  lines.push(v.closed ? v.closed.note : lockRuleLine(v));
  lines.push("");
  for (const t of v.tallies) {
    const s = t.slot;
    const mark = v.closed?.lockedSlotId === s.id ? " 🔒" : top?.slot.id === s.id ? " ⭐" : "";
    lines.push(`**${letter(s.idx)} · ${fmtRange(s.start, s.end, tz)}**${mark}`);
    lines.push(`${s.label} · ${t.yes.length ? `✅ ${t.yes.length}  ${t.yes.map((p) => p.name).join(", ")}` : "✅ 0"}`);
    lines.push("");
  }
  if (!v.closed) {
    lines.push(`${v.voted}/${v.rosterSize} voted · ⏰ Closes ${fmtDeadline(plan.deadline, tz)}`);
    lines.push(
      v.tallies.length < MAX_OPTIONS
        ? "Reply to edit: __“start 7pm”, “add Sat 3pm”__"
        : "Reply to edit: __“start 7pm”, “3 hours”__",
    );
  }
  const buttons: Button[][] = v.closed
    ? []
    : [
        ...v.tallies.map((t) => [
          {
            label: `${top?.slot.id === t.slot.id ? "⭐ " : ""}${letter(t.slot.idx)} · ${fmtShort(t.slot.start, tz)}${t.yes.length ? `  ✅ ${t.yes.length}` : ""}`,
            data: voteData(plan, t.slot.idx),
          },
        ]),
        [
          { label: "😕 None work", data: voteData(plan, "x") },
          { label: "⚙️ Options", data: `aj:${plan.id}` },
        ],
      ];
  return {
    kind: "vote",
    text: lines.join("\n").trim(),
    buttons,
    meta: {
      planId: plan.id,
      round: plan.round,
      status: plan.status,
      quorum: v.quorum,
      rosterSize: v.rosterSize,
      voted: v.voted,
      deadline: plan.deadline,
      organizer: v.organizer.name,
      must: v.must.map((m) => m.name),
      durationMin: plan.request.durationMin,
      rangeLabel: hint,
      lockedSlotId: v.closed?.lockedSlotId ?? null,
      slots: v.tallies.map((t) => ({
        id: t.slot.id,
        letter: letter(t.slot.idx),
        start: t.slot.start,
        end: t.slot.end,
        when: fmtRange(t.slot.start, t.slot.end, tz),
        label: t.slot.label,
        yes: t.yes.map((p) => p.name),
      })),
    },
  };
}

export function pickToast(on: boolean, idx: number): string {
  const L = letter(idx);
  return on ? `✅ ${L} works for you. Tap again to undo.` : `Removed ${L}`;
}

export function noneToast(on: boolean): string {
  return on ? "😕 Got it, none of these work for you. Tap again to undo." : "Undone. Tap any times that work.";
}

export function noSlotsMessage(hint: RangeHint | null): RichMessage {
  const when = hint ? RANGE_LABEL[hint] : "in the next 2 weeks";
  return {
    kind: "info",
    text: `😕 I couldn't find a free time ${when} (I look at Fri/Sat evenings and weekend daytime).`,
    buttons: [[{ label: "📅 Try next week", data: "pn:nk" }, { label: "🗓 Next 2 weeks", data: "pn:14" }]],
  };
}

// ---------- organizer options ----------

const PANEL_RANGES: RangeHint[] = ["this_weekend", "next_weekend", "next_week", "next_14_days"];
const PANEL_RANGE_LABEL: Partial<Record<RangeHint, string>> = {
  this_weekend: "This wknd",
  next_weekend: "Next wknd",
  next_week: "Next week",
  next_14_days: "2 weeks",
};

export function optionsPanel(plan: Plan, roster: Person[], quorum: number, hasVotes: boolean): RichMessage {
  const r = plan.request;
  const mark = (on: boolean) => (on ? "● " : "");
  const must = new Set(r.mustAttend);
  const mustNames = roster.filter((p) => must.has(p.userId)).map((p) => p.name);
  const head = r.targetHeadcount ?? 0;
  return {
    kind: "adjust",
    text: [
      "⚙️ **Plan options** (only the organizer can change these)",
      `Dates: **${rangeText(r.rangeHint)}** · Length: **${durationLabel(r.durationMin)}**`,
      `Locks at: **${people(quorum)}**${r.targetHeadcount ? "" : " (auto: 60% of the group)"}`,
      `Must come: **${mustNames.join(", ") || "nobody"}**${mustNames.length ? "" : " (tap ☆ to require someone)"}`,
      hasVotes ? "__Votes are in, so dates and length are fixed for this round.__" : "",
    ]
      .filter(Boolean)
      .join("\n"),
    buttons: [
      [60, 120, 180, 240].map((d) => ({ label: `${mark(r.durationMin === d)}${durationLabel(d)}`, data: `aj:${plan.id}:d:${d}` })),
      PANEL_RANGES.map((h) => ({
        label: `${mark(r.rangeHint === h || (h === "next_14_days" && r.rangeHint === null))}${PANEL_RANGE_LABEL[h]}`,
        data: `aj:${plan.id}:r:${RANGE_CODES[h]}`,
      })),
      [0, 2, 3].map((n) => ({ label: `${mark(head === n)}👥 ${n === 0 ? "Auto" : n}`, data: `aj:${plan.id}:h:${n}` })),
      [4, 5, 6].map((n) => ({ label: `${mark(head === n)}👥 ${n}`, data: `aj:${plan.id}:h:${n}` })),
      ...chunk(
        roster.map((p) => ({ label: `${must.has(p.userId) ? "⭐" : "☆"} ${p.name}`, data: `aj:${plan.id}:m:${p.userId}` })),
        3,
      ),
      [
        { label: "✖ Cancel plan", data: `aj:${plan.id}:c` },
        { label: "✅ Done", data: `aj:${plan.id}:x` },
      ],
    ],
    meta: { planId: plan.id },
  };
}

/** What the options panel collapses into after Done. */
export function optionsSummary(plan: Plan, by: Person, roster: Person[], quorum: number): RichMessage {
  const must = roster.filter((p) => plan.request.mustAttend.includes(p.userId)).map((p) => p.name);
  const parts = [rangeText(plan.request.rangeHint), durationLabel(plan.request.durationMin), `locks at ${quorum}`];
  if (must.length) parts.push(`must come: ${must.join(", ")}`);
  return { kind: "adjust", text: `⚙️ ${by.name} set: ${parts.join(" · ")}` };
}

function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

// ---------- reminder, auto-decide, rounds ----------

export function groupReminder(nonVoters: Person[], deadline: string, tz: string): RichMessage {
  return {
    kind: "reminder",
    text: `🗳 ${nonVoters.map((p) => mention(p.userId, p.name)).join(" ")}: quick vote above? Just tap the times that work. Closes ${fmtDeadline(deadline, tz)}.`,
  };
}

/** Posted when a plan ends without a time. Anyone can start the next try (and becomes its organizer). */
export function roundFailed(plan: Plan, reason: "no_votes" | "no_overlap"): RichMessage {
  return {
    kind: "round_fail",
    text:
      reason === "no_votes"
        ? "⏰ Voting closed and nobody picked a time. Want to try again?"
        : "😅 No time worked for enough people this time. Try another week?",
    buttons: [
      [
        { label: "📅 Try next week", data: `pn:nk:${plan.id}` },
        { label: "🗓 Next 2 weeks", data: `pn:14:${plan.id}` },
      ],
    ],
  };
}

// ---------- lock & post-lock ----------

export function lockMessage(plan: Plan, slot: Slot, yes: Person[], tz: string, gcalUrl: string, forced: boolean): RichMessage {
  return {
    kind: "lock",
    text: [
      `🔒 **Locked: ${fmtRange(slot.start, slot.end, tz)}**`,
      forced ? "It had the most votes when voting closed 🎉" : "We have a time! 🎉",
      yes.length ? `✅ ${yes.map((p) => p.name).join(", ")} ${yes.length === 1 ? "is" : "are"} in` : "",
      "📎 Calendar invite below.",
    ]
      .filter(Boolean)
      .join("\n"),
    buttons: [
      [{ label: "📅 Add to Google Calendar", url: gcalUrl }],
      [{ label: "😬 I can't make it", data: `pl:${plan.id}:cant` }],
    ],
    meta: { planId: plan.id, slotId: slot.id, start: slot.start, end: slot.end, when: fmtRange(slot.start, slot.end, tz), yes: yes.map((p) => p.name), gcalUrl, forced },
  };
}

/** The last step before locking: the organizer (or an admin) says yes or no. Pinned while it waits. */
export function confirmMessage(planId: string, slot: Slot, yes: Person[], organizer: Person, tz: string, forced: boolean): RichMessage {
  const picked = forced ? "It had the most votes when voting closed." : `${yes.length} ${yes.length === 1 ? "person" : "people"} picked it.`;
  return {
    kind: "confirm",
    text: [
      `🎯 **Final check: ${fmtRange(slot.start, slot.end, tz)}**`,
      picked,
      ...(yes.length ? [`✅ ${yes.map((p) => p.name).join(", ")}`] : []),
      "",
      `${mention(organizer.userId, organizer.name)}, lock it in?`,
    ].join("\n"),
    buttons: [
      [{ label: "✅ Yes, lock it", data: `fc:${planId}:y` }],
      [{ label: "❌ No, find other times", data: `fc:${planId}:n` }],
    ],
    meta: { planId, slotId: slot.id, when: fmtRange(slot.start, slot.end, tz), yes: yes.map((p) => p.name), forced },
  };
}

export function confirmAnswered(slot: Slot, tz: string, by: string, yes: boolean): RichMessage {
  return {
    kind: "confirm",
    text: yes
      ? `✅ **${fmtRange(slot.start, slot.end, tz)}** confirmed by ${by}.`
      : `❌ ${by} said no to **${fmtRange(slot.start, slot.end, tz)}**, so I'm finding other times.`,
  };
}

export function confirmReminder(organizer: Person): RichMessage {
  return { kind: "reminder", text: `⏳ ${mention(organizer.userId, organizer.name)}: the group picked a time. Tap ✅ or ❌ on the pinned message to finish.` };
}

export function confirmExpired(slot: Slot, tz: string): RichMessage {
  return { kind: "confirm", text: `⌛ **${fmtRange(slot.start, slot.end, tz)}** wasn't confirmed in time, so it's not locked.` };
}

export interface OptionChange {
  letter: string;
  was: string;
  /** The new time for this letter, or null if the option was dropped. */
  now: string | null;
}

/** Tells the group what changed on the vote card because of what people said. Times only: never who or why. */
export function optionsUpdated(changes: OptionChange[]): RichMessage {
  const lines = changes.map((c) =>
    c.now ? `• **${c.letter}**: ${c.was} doesn't fit anymore, so it's now **${c.now}**` : `• **${c.letter}** (${c.was}) doesn't fit anymore, so I removed it`,
  );
  return { kind: "info", text: ["🔄 **Updated the times from the chat:**", ...lines, "Votes on the other times are kept. Vote on the card above 👆"].join("\n") };
}

export function preEventReminder(plan: Plan, slot: Slot, tz: string): RichMessage {
  const start = toLocal(slot.start, tz);
  return {
    kind: "reminder",
    text: `⏰ **Tomorrow:** ${fmtRange(slot.start, slot.end, tz)}. See you there! 🎉\nPlans changed? Tap below.`,
    buttons: [[{ label: "😬 I can't make it", data: `pl:${plan.id}:cant` }]],
    meta: { planId: plan.id, start: start.toISO() },
  };
}

/** Shortly before the event. */
export function soonReminder(plan: Plan, slot: Slot, tz: string): RichMessage {
  return {
    kind: "reminder",
    text: `⏰ **Starting in 1 hour:** ${fmtRange(slot.start, slot.end, tz)}. See you soon! 🎉`,
    buttons: [[{ label: "😬 I can't make it", data: `pl:${plan.id}:cant` }]],
    meta: { planId: plan.id, start: slot.start },
  };
}

/** Someone added a time to the open vote ("@bot add Sat 3pm"). */
export function timeAdded(L: string, when: string, by: Person): RichMessage {
  return {
    kind: "info",
    text: `➕ Added **${L}** · ${when} (suggested by ${mention(by.userId, by.name)}, who picked it). Tap it on the card below if it works for you 👇`,
  };
}

/** After someone changed the vote from a reply: what changed, by whom, and what to do next. */
export function timesChanged(
  by: Person,
  changes: { moved?: { L: string; when: string; othersReset: boolean }; durationMin?: number; all?: { L: string; when: string }[] },
): RichMessage {
  const lines: string[] = [];
  if (changes.moved) {
    lines.push(`✏️ **${changes.moved.L}** is now **${changes.moved.when}** (changed by ${mention(by.userId, by.name)}, who picked it).`);
  }
  if (changes.durationMin !== undefined) {
    lines.push(`⏱ Every time is now **${durationLabel(changes.durationMin)}**${changes.moved ? "" : ` (changed by ${mention(by.userId, by.name)})`}:`);
    for (const a of changes.all ?? []) lines.push(`   **${a.L}** · ${a.when}`);
  }
  if (changes.moved?.othersReset) lines.push(`Votes on **${changes.moved.L}** were cleared, so tap it again if the new time works 👇`);
  else if (changes.moved) lines.push("Tap it on the card below if it works for you 👇");
  else lines.push("Your votes stay. Untap a time on the card below if it no longer works 👇");
  return { kind: "info", text: lines.join("\n") };
}

/** Group prompt when a drop-out leaves too few people. Anonymous; only the organizer can choose. */
export function dropoutPrompt(org: Person, yesNow: number, mustDropped: boolean, plan: Plan): RichMessage {
  const left = yesNow === 0 ? "nobody is in now" : `only ${people(yesNow)} ${yesNow === 1 ? "is" : "are"} in now`;
  return {
    kind: "dropout",
    text: `😬 Plans changed: ${mustDropped ? "a must-come person can't make it, and " : ""}${left}. ${mention(org.userId, org.name)}, keep it or find a new time?`,
    buttons: [
      [
        { label: "👍 Keep it", data: `pk:${plan.id}:keep` },
        { label: "🔁 Find a new time", data: `pk:${plan.id}:re` },
      ],
    ],
  };
}

/** 45 → "45 min", 480 → "8h", 500 → "8h 20m", 3000 → "2d 2h". */
export function humanMinutes(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 90) return `${m} min`;
  if (m < 48 * 60) {
    const h = Math.floor(m / 60);
    return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  }
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return h ? `${d}d ${h}h` : `${d}d`;
}

export function statsMessage(s: Stats): RichMessage {
  const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
  const time = s.medianMinutesToLock === null ? "–" : humanMinutes(s.medianMinutesToLock);
  const msgs = s.medianMessagesToLock === null ? "–" : `${Math.round(s.medianMessagesToLock)} messages`;
  const most = s.lockedByMostVotes ? ` (${s.lockedByMostVotes} by most votes)` : "";
  return {
    kind: "info",
    text: [
      "📊 **LetsMeet stats** (this group)",
      `🗓 Plans: ${s.plansCreated} started · ${s.plansLocked} locked${most}`,
      `⏱ Median time intent → lock: ${time} · ${msgs}`,
      `✅ Still on at the 24h reminder: ${pct(s.stillOnPct)}`,
      `🙈 Opt-out rate: ${pct(s.optOutRate)} · 🔇 bot removed from group: ${s.muteCount}`,
      `🙅 "Find a time?" declined: ${pct(s.promptDeclineRate)}`,
      `🛡 Blocked attribution attempts: ${s.blockedAttributions}`,
    ].join("\n"),
  };
}
