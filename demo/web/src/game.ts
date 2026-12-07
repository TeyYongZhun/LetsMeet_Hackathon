/**
 * The Demo Studio's game layer: XP, levels, trophies, the quest and the mascot's mood.
 * Everything is derived from the same traces and snapshot the X-ray already shows, so the
 * game never claims anything the engine didn't actually do.
 */
import type { StudioSnapshot, TraceView } from "../../../src/platform/web/protocol";

export type Mood = "sleepy" | "happy" | "curious" | "thinking" | "proud" | "shield" | "party" | "shrug" | "sad";

export interface Achievement {
  id: string;
  icon: string;
  name: string;
  desc: string;
}

export const ACHIEVEMENTS: Achievement[] = [
  { id: "hello", icon: "👋", name: "Hello, Crew!", desc: "An admin opted in. Nothing is read before that." },
  { id: "ninja", icon: "🙈", name: "Not My Business", desc: "Skipped a message with nothing about time. It never reached the model." },
  { id: "batch", icon: "📦", name: "Batch Chef", desc: "Read a whole batch of messages in one model call." },
  { id: "mind", icon: "🧠", name: "Mind Reader", desc: "Learned someone's availability from casual chat." },
  { id: "shield", icon: "🛡️", name: "Shield Up", desc: "Blocked a claim about someone else. The rule is code, not a prompt." },
  { id: "ballot", icon: "🗳️", name: "Ballot Box", desc: "Posted one card with the best times." },
  { id: "nudge", icon: "🤫", name: "One Nudge Only", desc: "Sent the single gentle reminder. No nagging." },
  { id: "retry", icon: "🔁", name: "Never Give Up", desc: "No time worked, so fresh times went up right away." },
  { id: "locked", icon: "🎉", name: "Squad Assembled", desc: "Enough friends picked the same time. Plan locked!" },
  { id: "private", icon: "🔐", name: "Zero Leaks", desc: "5+ messages typed and 0 of them found on disk." },
];

const ENGINE_XP: Record<string, number> = {
  enabled: 25,
  plan_created: 40,
  vote: 10,
  reminder: 10,
  early_close: 20,
  deadline: 10,
  plan_locked: 100,
  new_round: 25,
  pre_event: 10,
  back_in: 15,
  kept: 10,
  dropout: 5,
};

/** XP the bot earns for one trace. Defending (a block) is worth the most after a lock. */
export function xpFor(t: TraceView): number {
  const d = t.data;
  switch (t.type) {
    case "prefilter":
      return d.availability || d.intent ? 5 : 3;
    case "llm_done":
      return 10;
    case "constraint_kept":
      return d.action === "skip" ? 5 : 20;
    case "constraint_blocked":
      return 50;
    case "intent":
      return d.isIntent ? 15 : 2;
    case "engine":
      return ENGINE_XP[String(d.step)] ?? 0;
    default:
      return 0;
  }
}

export function achievementFor(t: TraceView): string | null {
  const d = t.data;
  switch (t.type) {
    case "prefilter":
      return !d.availability && !d.intent ? "ninja" : null;
    case "llm_done":
      return d.purpose === "extract" ? "batch" : null;
    case "constraint_kept":
      return d.action !== "skip" ? "mind" : null;
    case "constraint_blocked":
      return "shield";
    case "engine":
      return ({ enabled: "hello", plan_created: "ballot", reminder: "nudge", new_round: "retry", plan_locked: "locked" } as Record<string, string>)[String(d.step)] ?? null;
    default:
      return null;
  }
}

export function stateAchievements(state: StudioSnapshot): string[] {
  const out: string[] = [];
  if (state.privacy.scan.messages >= 5 && state.privacy.scan.matches === 0) out.push("private");
  return out;
}

const LEVELS = [
  { at: 0, title: "Shy Newbie" },
  { at: 50, title: "Good Listener" },
  { at: 150, title: "Time Detective" },
  { at: 300, title: "Calendar Wizard" },
  { at: 500, title: "Plan Master" },
  { at: 800, title: "Hangout Hero" },
  { at: 1200, title: "Weekend Legend" },
];

export function levelOf(xp: number) {
  let i = 0;
  while (i + 1 < LEVELS.length && LEVELS[i + 1]!.at <= xp) i++;
  const cur = LEVELS[i]!;
  const next = LEVELS[i + 1];
  return { n: i + 1, title: cur.title, floor: cur.at, next: next?.at ?? null, pct: next ? (xp - cur.at) / (next.at - cur.at) : 1 };
}

// ---------- quest ----------

export interface QuestStep {
  icon: string;
  label: string;
  sub: string;
  done: boolean;
}

export function questOf(state: StudioSnapshot) {
  const plan = state.plan;
  const enabled = state.group.enabled;
  const learned = state.constraints.length;
  const locked = plan?.status === "locked";
  const best = plan ? Math.max(0, ...plan.slots.map((s) => s.yes.length)) : 0;
  const steps: QuestStep[] = [
    { icon: "🔓", label: "Opt in", sub: enabled ? "admin said yes" : "admin taps Enable", done: enabled },
    { icon: "👂", label: "Listen", sub: learned ? `${learned} thing${learned === 1 ? "" : "s"} learned` : "chat about your week", done: learned > 0 || Boolean(plan) },
    { icon: "🗳️", label: "Ballot", sub: plan ? `${plan.slots.length} times posted` : "someone says “let's hang”", done: Boolean(plan) },
    { icon: "🙋", label: "Votes", sub: plan ? `${best}/${plan.quorum} on the top pick` : "tap what works", done: locked },
    { icon: "🎉", label: "Locked!", sub: locked ? "see you there!" : "enough say yes", done: locked },
  ];
  let current = steps.findIndex((s) => !s.done);
  if (current === -1) current = steps.length;
  // Partial credit while votes come in, so the bar visibly creeps toward the lock.
  const partial = current === 3 && plan ? Math.min(0.95, best / Math.max(1, plan.quorum)) : 0;
  const progress = Math.min(1, (Math.min(current, steps.length - 1) + partial) / (steps.length - 1));
  return { steps, current, progress, done: current === steps.length };
}

// ---------- mascot reactions ----------

const BLOCK_SHORT: Record<string, string> = {
  context_only: "that came from a context-only message.",
  unknown_source: "it pointed at a message that doesn't exist.",
  schema: "the model's answer was malformed.",
  bad_time: "those times made no sense.",
  incomplete: "it was missing times.",
  out_of_range: "that's too far from when it was said.",
  too_many: "way too many claims from one message.",
  expired: "that's already in the past.",
  opted_out: "that person opted out.",
};

function snippet(text: string | undefined, max = 34) {
  const s = (text ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function reactionOf(state: StudioSnapshot): { mood: Mood; line: string } {
  if (!state.group.enabled) return { mood: "sleepy", line: "Zzz… I won't read a single message until an admin taps Enable." };
  const t = state.traces.at(-1);
  if (!t) return { mood: "happy", line: "I'm all ears! Chat away and I'll pick up who's free when." };
  const d = t.data;
  const name = (id: unknown) => state.personas.find((p) => p.id === id)?.name;
  const who = name(t.persona) ?? "Someone";
  switch (t.type) {
    case "ignored":
      return d.reason === "opted_out" ? { mood: "shrug", line: `${who} opted out, so I'm not reading their messages. 🙈` } : { mood: "sleepy", line: "Not enabled for that one, so I didn't read it." };
    case "prefilter": {
      if (d.intent) return { mood: "curious", line: `Wait… is ${who} planning a hangout?! 👀` };
      if (d.availability) {
        const words = ((d.matches as { start: number; end: number }[]) ?? []).map((m) => (t.text ?? "").slice(m.start, m.end)).filter(Boolean);
        const quoted = [...new Set(words)].slice(0, 3).map((w) => `“${w}”`).join(" ");
        return { mood: "curious", line: `Ooh, ${who} said ${quoted || "something timely"}. Saving it for my next batch 📦` };
      }
      return { mood: "shrug", line: `“${snippet(t.text)}”: nothing about time. Not my business! 🙈` };
    }
    case "batch_queued":
      return { mood: "happy", line: `${d.size}/${d.batchSize} in my batch. I read them together so the model is called rarely 🍱` };
    case "llm_call":
      return d.purpose === "intent" ? { mood: "thinking", line: "Is that a real plan? Let me think… 🤔" } : { mood: "thinking", line: `Reading ${d.size} message${Number(d.size) === 1 ? "" : "s"} in one go… 🤔` };
    case "llm_done":
      return Number(d.returned) === 0
        ? { mood: "shrug", line: "Read it all. Nothing solid to save. Hypotheticals and sarcasm don't count!" }
        : { mood: "thinking", line: "The model answered. Now my rules check every claim ✍️" };
    case "llm_error":
      return { mood: "sad", line: "The model hiccupped, so I saved nothing. Better safe than sorry!" };
    case "constraint_kept":
      return d.action === "skip"
        ? { mood: "happy", line: "I already knew that one ♻️" }
        : { mood: "proud", line: `Got it! ${name(d.persona) ?? who}: ${String(d.description)} ✅` };
    case "constraint_blocked":
      return d.reason === "attribution"
        ? { mood: "shield", line: `Nice try${t.persona ? `, ${who}` : ""}! You can only speak for yourself 🛡️` }
        : { mood: "shield", line: `Blocked: ${BLOCK_SHORT[String(d.reason)] ?? String(d.reason)}` };
    case "intent":
      return d.isIntent ? { mood: "curious", line: "A hangout idea! I'll offer to find a time 🗓️" } : { mood: "shrug", line: "Not a plan, just chatting 💬" };
    case "engine": {
      const plan = state.plan;
      switch (String(d.step)) {
        case "enabled":
          return { mood: "happy", line: "Hi Weekend Crew! I'm listening now (quietly) 👂" };
        case "plan_created":
          return { mood: "happy", line: "Ballot's up! Tap every time that works 🗳️" };
        case "vote":
          return { mood: "happy", line: plan ? `Vote counted! ${plan.voted} of ${plan.rosterSize} have voted so far 🙋` : "Vote counted! 🙋" };
        case "reminder":
          return { mood: "happy", line: "One gentle nudge sent. Only one, promise 🤫" };
        case "deadline":
        case "early_close":
          return { mood: "thinking", line: "Voting's closed. Counting it up… 🧮" };
        case "plan_locked":
          return { mood: "party", line: "IT'S LOCKED! Invite's in the chat. See you there 🎉" };
        case "new_round":
          return { mood: "curious", line: "No time worked, so here are fresh ones. Round 2! 🔁" };
        case "round_failed":
          return { mood: "sad", line: "Couldn't find a time this round 😅" };
        case "cancelled":
          return { mood: "sad", line: "Plan cancelled. Maybe next time 🥲" };
        case "pre_event":
          return { mood: "happy", line: "Tomorrow's the day! Reminder sent 📅" };
        case "dropout":
          return { mood: "sad", line: `Aw, someone dropped out. ${d.detail ? String(d.detail).replace(/\(min \d+\)/, "").trim() : ""}` };
        case "back_in":
          return { mood: "party", line: "Someone's back in! 🎉" };
        case "kept":
          return { mood: "happy", line: "Plan kept. Have fun! 👍" };
        case "intent_rate_limited":
          return { mood: "shrug", line: "I offered recently. Not going to spam ⏳" };
      }
      return { mood: "happy", line: String(d.step).replace(/_/g, " ") };
    }
  }
  return { mood: "happy", line: "Listening…" };
}
