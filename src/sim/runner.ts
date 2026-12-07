/**
 * Runs a fixture transcript through the real engine (in-memory platform, fake clock).
 * Shared by the CLI simulator and the privacy check.
 */
import { FakeClock } from "../clock";
import { voteTimers, preEventAt } from "../core/schedule";
import type { TraceEvent } from "../core/trace";
import { HeuristicLLM } from "../llm/heuristic";
import type { LLMClient } from "../llm/types";
import { silentLogger, type Logger } from "../log";
import type { StoredMessage } from "../platform/memory/memory";
import type { MessageKind } from "../core/platform";
import { parseDuration, type Fixture, type FixtureStep } from "./fixture";
import { Session } from "./session";

export type SimEvent =
  | { t: "message"; message: StoredMessage; edit: boolean }
  | { t: "trace"; e: TraceEvent }
  | { t: "step"; step: FixtureStep; index: number }
  | { t: "travel"; to: string; label: string };

export interface RunOptions {
  llm?: LLMClient;
  dbPath?: string;
  log?: Logger;
  onEvent?: (e: SimEvent) => void;
  /** Called once the session exists, before anything happens. */
  onSession?: (s: Session) => void;
  /** Tick granularity while time passes (default 30s, so debounced batches flush on time). */
  stepMs?: number;
}

export async function runFixture(fx: Fixture, opts: RunOptions = {}): Promise<Session> {
  const emit = opts.onEvent ?? (() => {});
  const clock = new FakeClock(new Date(fx.start).toISOString());
  const s = new Session({
    groupId: "sim:group",
    title: fx.title,
    tz: fx.tz,
    personas: fx.members.map((m) => ({ ...m, admin: m.id === fx.admin })),
    llm: opts.llm ?? new HeuristicLLM(),
    clock,
    dbPath: opts.dbPath,
    log: opts.log ?? silentLogger,
    trace: (e) => emit({ t: "trace", e }),
  });
  opts.onSession?.(s);
  s.platform.onChange((e) => emit({ t: "message", message: e.message, edit: e.type === "edit" }));
  const stepMs = opts.stepMs ?? 30_000;

  const travelTo = async (iso: string, label: string) => {
    emit({ t: "travel", to: iso, label });
    await s.travel(Math.max(0, Date.parse(iso) - clock.now().getTime() + 60_000), 5 * 60_000);
  };

  await s.addBot();
  for (const [index, step] of fx.script.entries()) {
    if (step.after) await s.travel(parseDuration(step.after), stepMs);
    emit({ t: "step", step, index });
    if (step.from && step.text) await s.say(step.from, step.text);
    if (step.tap) await s.tapLabel(step.tap.by, step.tap.label, { kind: step.tap.kind as MessageKind | undefined });
    if (step.vote) {
      if (step.vote.pick === "none") await s.none(step.vote.by);
      else await s.pick(step.vote.by, ...step.vote.pick.toUpperCase().split(""));
    }
    if (step.flush) await s.flush();
    if (step.travel) {
      const ms = parseDuration(step.travel);
      emit({ t: "travel", to: new Date(clock.now().getTime() + ms).toISOString(), label: `+${step.travel}` });
      await s.travel(ms, 5 * 60_000);
    }
    if (step.travelTo) {
      const plan = s.store.latestPlan(s.groupId);
      if (plan) {
        if (step.travelTo === "reminder") await travelTo(voteTimers(plan).reminder, "vote reminder");
        else if (step.travelTo === "deadline") await travelTo(plan.deadline, "voting deadline");
        else if (step.travelTo === "pre_event" && plan.lockedSlotId) {
          const slot = s.store.getSlot(plan.lockedSlotId)!;
          await travelTo(preEventAt(slot.start), "24h before the hangout");
        }
      }
    }
  }
  // Let any pending batch flush.
  await s.travel(2 * 60_000, stepMs);
  return s;
}
