/**
 * CLI simulator: replays a fake group transcript through the real engine, no Telegram needed.
 *
 *   npm run simulate fixtures/chat1.json
 *   npm run simulate fixtures/chat1.json -- --llm gemini        (Gemini; needs GEMINI_API_KEY)
 *   npm run simulate fixtures/chat1.json -- --llm anthropic     (Claude; needs credentials)
 *   npm run simulate fixtures/chat1.json -- --quiet             (summary only)
 *
 * Writes every .ics the bot sends to out/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pc from "picocolors";
import { DateTime } from "luxon";
import { loadConfig } from "../config";
import { buildRequest } from "../core/request";
import { scoreGrid } from "../core/slots";
import { computeStats } from "../core/metrics";
import { statsMessage } from "../core/render";
import type { TraceEvent } from "../core/trace";
import { AnthropicLLM } from "../llm/anthropic";
import { GeminiLLM } from "../llm/gemini";
import { HeuristicLLM } from "../llm/heuristic";
import { hasAnthropicCredentials } from "../llm/factory";
import type { LLMClient } from "../llm/types";
import type { StoredMessage } from "../platform/memory/memory";
import { loadFixture } from "./fixture";
import { box, buttonsLine, colorFor, constraintTable, heatmap, rich } from "./pretty";
import { runFixture, type SimEvent } from "./runner";
import type { Session } from "./session";

const args = process.argv.slice(2);
const path = args.find((a) => !a.startsWith("--")) ?? "fixtures/chat1.json";
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? "") : null;
};
const quiet = args.includes("--quiet");
const outDir = flag("out") ?? "out";

const fx = loadFixture(path);
const cfg = loadConfig();
let llm: LLMClient = new HeuristicLLM();
if (flag("llm") === "anthropic") {
  if (!hasAnthropicCredentials()) {
    console.error(pc.red("No Anthropic credentials found. Run `ant auth login` or set ANTHROPIC_API_KEY."));
    process.exit(1);
  }
  llm = new AnthropicLLM(flag("model") || cfg.LLM_MODEL);
} else if (flag("llm") === "gemini") {
  if (!cfg.GEMINI_API_KEY) {
    console.error(pc.red("No Gemini key found. Set GEMINI_API_KEY in .env."));
    process.exit(1);
  }
  llm = new GeminiLLM(flag("model") || cfg.GEMINI_MODEL, cfg.GEMINI_API_KEY);
}

const order = fx.members.map((m) => m.id);
const nameOfPersona = new Map(fx.members.map((m) => [m.id, m.name]));
let session: Session | null = null;
const personaOf = (uid: string) => uid.replace(/^sim:/, "");
const nameOf = (uid: string) => nameOfPersona.get(personaOf(uid)) ?? uid;
const colorOf = (uid: string) => colorFor(Math.max(0, order.indexOf(personaOf(uid))));
const localTime = (iso: string) => DateTime.fromISO(iso).setZone(fx.tz).toFormat("ccc HH:mm");
const files: string[] = [];
let lastVoteSummary = "";

function print(line = "") {
  if (!quiet) console.log(line);
}

function showMessage(m: StoredMessage, edit: boolean) {
  const t = pc.dim(localTime(session ? session.clock.now().toISOString() : m.at));
  if (m.from !== "bot") {
    const who = colorOf(m.from)(pc.bold(nameOf(m.from)));
    print(`${t}  ${who}: ${m.text}`);
    return;
  }
  if (m.file) {
    const target = join(outDir, m.file.filename);
    const file = session!.platform.files.get(m.file.id)!;
    mkdirSync(outDir, { recursive: true });
    writeFileSync(target, file.data);
    files.push(target);
    print(`${t}  ${pc.bold(pc.blue("LetsMeet"))}: 📎 ${pc.underline(m.file.filename)} ${pc.dim(`→ saved to ${target}`)}`);
    return;
  }
  if (edit) {
    if (m.kind === "vote") {
      const meta = m.meta as { slots?: { letter: string; yes: string[] }[]; voted?: number; rosterSize?: number } | undefined;
      const summary = (meta?.slots ?? []).map((s) => `${s.letter} ✅${s.yes.length}`).join("  ") + (meta?.voted !== undefined ? `  · ${meta.voted}/${meta.rosterSize} voted` : "");
      if (summary && summary !== lastVoteSummary) {
        lastVoteSummary = summary;
        print(`${t}  ${pc.dim(`✎ vote card updated: ${summary}`)}`);
      }
      if (meta && (m.meta as { lockedSlotId?: number | null }).lockedSlotId) print(`${t}  ${pc.dim("✎ vote card closed 🔒")}`);
      return;
    }
    print(`${t}  ${pc.dim("✎ message edited:")} ${rich(m.text.split("\n")[0]!)}`);
    return;
  }
  const head = pc.bold(pc.blue("LetsMeet"));
  const body = rich(m.text).split("\n");
  print(`${t}  ${head}: ${body[0]}`);
  for (const l of body.slice(1)) print(`               ${l}`);
  const btns = buttonsLine(m.buttons, "               ");
  if (btns) print(btns);
  if (m.kind === "vote" && !edit) showXray();
}

function showTrace(e: TraceEvent) {
  const brain = pc.dim("               🧠 ");
  switch (e.type) {
    case "llm_call":
      print(brain + pc.dim(`${e.purpose === "intent" ? "intent check" : `extract batch of ${e.size}`} → ${e.model}`));
      break;
    case "llm_done":
      if (e.purpose === "extract" && e.returned === 0) print(brain + pc.dim("model returned nothing to keep"));
      break;
    case "constraint_kept":
      print(brain + pc.green(`kept: ${nameOf(e.constraint.userId)} · ${e.description} (${Math.round(e.constraint.confidence * 100)}%)`));
      break;
    case "constraint_blocked":
      print(brain + pc.red(`🛡 blocked (${e.reason})${e.detail ? `: ${e.detail}` : ""}`));
      break;
    case "intent":
      if (e.isIntent) print(brain + pc.yellow(`hangout intent (${Math.round(e.confidence * 100)}%)${e.rangeHint ? ` · ${e.rangeHint}` : ""}`));
      break;
    case "engine":
      if (["reminder", "deadline", "early_close", "plan_locked", "dropout", "back_in", "new_round", "cancelled"].includes(e.step)) {
        print(brain + pc.cyan(`${e.step.replace(/_/g, " ")}${e.detail ? `: ${e.detail}` : ""}`));
      }
      break;
    default:
      break;
  }
}

/** What the bot knows + the availability heatmap, shown when a ballot is posted. */
function showXray() {
  const s = session!;
  const group = s.store.getGroup(s.groupId)!;
  const plan = s.store.latestPlan(s.groupId);
  const nowIso = s.clock.now().toISOString();
  const constraints = s.store.listConstraints(s.groupId).filter((c) => c.expiresAt > nowIso);
  print();
  print(box("X-ray: what LetsMeet knows (never shown in the group)", constraintTable(constraints, nameOf, group.tz), pc.magenta));
  const request = plan?.request ?? buildRequest("this_weekend", s.clock.now(), group.tz, group.settings);
  const grid = scoreGrid({
    members: s.engine.ctx.roster(s.groupId).map((m) => ({ userId: m.userId, optedOut: m.optedOut })),
    constraints,
    request,
    settings: group.settings,
    tz: group.tz,
    now: s.clock.now(),
  });
  const picks = plan ? s.store.listSlots(plan.id, plan.round).map((sl) => ({ letter: "ABC"[sl.idx]!, start: sl.start })) : [];
  print(box("X-ray: availability heatmap", heatmap(grid, picks, group.tz), pc.magenta));
  print();
}

function onEvent(e: SimEvent) {
  if (e.t === "message") showMessage(e.message, e.edit);
  else if (e.t === "trace") showTrace(e.e);
  else if (e.t === "travel") print(pc.yellow(`\n   ⏩ time travel → ${localTime(e.to)} (${e.label})\n`));
}

print(pc.bold(`\n🌴 ${fx.title}`) + pc.dim(`  ·  ${fx.tz}  ·  LLM: ${llm.name}${llm.name === "heuristic" ? " (offline)" : ` (${llm.model})`}\n`));

const s = await runFixture(fx, { llm, onEvent, onSession: (x) => (session = x) });

// ---------- summary ----------
const plan = s.store.latestPlan(s.groupId);
const group = s.store.getGroup(s.groupId)!;
const summary: string[] = [];
if (plan) {
  const slot = plan.lockedSlotId ? s.store.getSlot(plan.lockedSlotId) : null;
  summary.push(`Plan ${pc.bold(plan.id)} · round ${plan.round} · ${pc.bold(plan.status.toUpperCase())}`);
  if (slot) summary.push(`Locked: ${pc.green(DateTime.fromISO(slot.start).setZone(group.tz).toFormat("cccc d LLL, h:mm a"))}`);
} else {
  summary.push("No plan was created.");
}
summary.push(`Constraints stored: ${s.store.listConstraints(s.groupId).length} · messages seen: ${group.msgCount}`);
for (const f of files) summary.push(`📎 ${f}`);
summary.push("");
summary.push(...rich(statsMessage(computeStats(s.store.listEvents(s.groupId), s.store.listMembers(s.groupId))).text).split("\n"));
console.log("\n" + box("Summary", summary, pc.green) + "\n");
s.close();
