import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildBatch, type BatchMessage, type KeptConstraint } from "../core/extraction";
import { fromLocal, hhmmToMinutes } from "../core/time";
import type { ExtractionRequest, LlmConstraint } from "../llm/types";

export interface GoldenExpected {
  user: string;
  kind: LlmConstraint["kind"];
  start?: string;
  end?: string;
  start_utc?: string;
  end_utc?: string;
  recurrence?: { weekdays: number[]; start: string; end: string };
  min_conf?: number;
  max_conf?: number;
}

interface ScriptedItem {
  ref?: string;
  user?: string;
  kind: LlmConstraint["kind"];
  start?: string | null;
  end?: string | null;
  rec?: LlmConstraint["recurrence"];
  conf: number;
}

export interface GoldenCase {
  id: string;
  tags: string[];
  tz: string;
  messages: { ref: string; author: string; at: string; text: string; context: boolean }[];
  expected: GoldenExpected[];
  scripted: { llm: ScriptedItem[]; raw?: unknown[]; expected?: GoldenExpected[]; blocked?: string[] };
}

const here = dirname(fileURLToPath(import.meta.url));
export const GOLDEN_PATH = resolve(here, "../../fixtures/golden/extraction.json");

export function loadGolden(path = GOLDEN_PATH): GoldenCase[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as {
    defaults: { tz: string; at: string; author: string };
    cases: (Omit<GoldenCase, "tz" | "messages"> & {
      tz?: string;
      messages: { author?: string; at?: string; text: string; context?: boolean }[];
    })[];
  };
  return raw.cases.map((c) => ({
    ...c,
    tz: c.tz ?? raw.defaults.tz,
    messages: c.messages.map((m, i) => ({
      ref: `m${i + 1}`,
      author: m.author ?? raw.defaults.author,
      at: new Date(m.at ?? raw.defaults.at).toISOString(),
      text: m.text,
      context: m.context ?? false,
    })),
  }));
}

/** Golden author tokens are used directly as user ids so tokens == ids in assertions. */
export function goldenBatch(c: GoldenCase): { request: ExtractionRequest; messages: BatchMessage[]; now: Date } {
  const ctx = c.messages.filter((m) => m.context);
  const batch = c.messages.filter((m) => !m.context);
  const toIn = (m: GoldenCase["messages"][number]) => ({ messageId: m.ref, userId: m.author, at: m.at, text: m.text });
  const built = buildBatch(ctx.map(toIn), batch.map(toIn), c.tz);
  // buildBatch assigns tokens in appearance order; golden authors are already u1/u2..., so
  // remap the tokens back to the golden ones to keep scripted outputs meaningful.
  for (const m of built.messages) m.authorToken = m.userId;
  for (const m of built.request.messages) {
    const bm = built.messages.find((b) => b.ref === m.ref)!;
    m.author = bm.userId;
  }
  // Golden refs follow file order (m1, m2...), matching buildBatch when context comes first.
  const now = new Date(Math.max(...c.messages.map((m) => Date.parse(m.at))));
  return { request: built.request, messages: built.messages, now };
}

export function scriptedResponse(c: GoldenCase): { constraints: unknown[] } {
  const items: unknown[] = c.scripted.llm.map((s) => ({
    message_ref: s.ref ?? lastNonContextRef(c),
    user: s.user ?? authorOf(c, s.ref ?? lastNonContextRef(c)),
    kind: s.kind,
    start_local: s.start ?? null,
    end_local: s.end ?? null,
    recurrence: s.rec ?? null,
    confidence: s.conf,
  }));
  return { constraints: [...items, ...(c.scripted.raw ?? [])] };
}

function lastNonContextRef(c: GoldenCase): string {
  return [...c.messages].reverse().find((m) => !m.context)!.ref;
}
function authorOf(c: GoldenCase, ref: string): string {
  return c.messages.find((m) => m.ref === ref)?.author ?? "u1";
}

export interface Normalised {
  user: string;
  kind: string;
  start?: number;
  end?: number;
  recurrence?: { weekdays: number[]; start: number; end: number };
  confidence?: number;
}

export function normaliseExpected(e: GoldenExpected, tz: string): Normalised {
  const n: Normalised = { user: e.user, kind: e.kind };
  if (e.start_utc) n.start = Date.parse(e.start_utc);
  else if (e.start) n.start = fromLocal(e.start, tz)!.toMillis();
  if (e.end_utc) n.end = Date.parse(e.end_utc);
  else if (e.end) n.end = fromLocal(e.end, tz)!.toMillis();
  if (e.recurrence) {
    n.recurrence = {
      weekdays: [...e.recurrence.weekdays].sort(),
      start: hhmmToMinutes(e.recurrence.start)!,
      end: hhmmToMinutes(e.recurrence.end)!,
    };
  }
  return n;
}

export function normaliseKept(k: KeptConstraint): Normalised {
  const c = k.constraint;
  const n: Normalised = { user: c.userId, kind: c.kind, confidence: c.confidence };
  if (c.recurrence) {
    n.recurrence = {
      weekdays: [...c.recurrence.weekdays].sort(),
      start: hhmmToMinutes(c.recurrence.startTime)!,
      end: hhmmToMinutes(c.recurrence.endTime)!,
    };
  } else {
    if (c.start) n.start = Date.parse(c.start);
    if (c.end) n.end = Date.parse(c.end);
  }
  return n;
}

/** Lenient match for evaluating a real model: same user+kind and substantially the same time. */
export function lenientMatch(pred: Normalised, exp: Normalised): boolean {
  if (pred.user !== exp.user || pred.kind !== exp.kind) return false;
  if (exp.kind === "budget_low" && exp.start === undefined && !exp.recurrence) return true;
  if (exp.recurrence) {
    if (!pred.recurrence) return false;
    const a = new Set(pred.recurrence.weekdays);
    const b = new Set(exp.recurrence.weekdays);
    const inter = [...a].filter((x) => b.has(x)).length;
    const jaccard = inter / new Set([...a, ...b]).size;
    const ov = Math.min(pred.recurrence.end, exp.recurrence.end) - Math.max(pred.recurrence.start, exp.recurrence.start);
    const shorter = Math.min(pred.recurrence.end - pred.recurrence.start, exp.recurrence.end - exp.recurrence.start);
    return jaccard >= 0.5 && ov >= 0.5 * shorter;
  }
  if (exp.start === undefined || exp.end === undefined || pred.start === undefined || pred.end === undefined) return false;
  const ov = Math.min(pred.end, exp.end) - Math.max(pred.start, exp.start);
  const shorter = Math.min(pred.end - pred.start, exp.end - exp.start);
  return ov > 0 && ov >= 0.5 * shorter;
}

/** Greedy one-to-one matching; returns true positives. */
export function countMatches(preds: Normalised[], exps: Normalised[]): number {
  const used = new Set<number>();
  let tp = 0;
  for (const p of preds) {
    const i = exps.findIndex((e, j) => !used.has(j) && lenientMatch(p, e));
    if (i >= 0) {
      used.add(i);
      tp++;
    }
  }
  return tp;
}
