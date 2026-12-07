/**
 * Debounced extraction: prefiltered messages queue up per group and are flushed to the LLM in
 * one batch every BATCH_SIZE messages or after QUIET_MS of quiet. Results are validated,
 * merged per user and persisted. Raw text never leaves memory except in the LLM request.
 */
import type { Clock } from "../clock";
import type { Logger } from "../log";
import type { LLMClient } from "../llm/types";
import type { Store } from "../store/store";
import type { RollingBuffer } from "./buffer";
import { describeConstraint } from "./describe";
import { buildBatch, validateExtraction, type BlockedConstraint } from "./extraction";
import { decideMerge } from "./merge";
import type { TraceSink } from "./trace";
import type { Constraint } from "./types";

export const BATCH_SIZE = 10;
export const QUIET_MS = 60_000;
export const CONTEXT_SIZE = 5;

export interface StoredResult {
  constraint: Constraint;
  action: "insert" | "update" | "skip";
}

export interface FlushResult {
  stored: StoredResult[];
  blocked: BlockedConstraint[];
}

interface Pending {
  messageIds: string[];
  lastAt: number;
}

export class ExtractionPipeline {
  private readonly pending = new Map<string, Pending>();
  private readonly inflight = new Map<string, Promise<FlushResult>>();

  constructor(
    private readonly deps: {
      store: Store;
      llm: () => LLMClient;
      buffer: RollingBuffer;
      clock: Clock;
      log: Logger;
      trace: TraceSink;
      batchSize?: number;
      quietMs?: number;
    },
  ) {}

  get batchSize() {
    return this.deps.batchSize ?? BATCH_SIZE;
  }
  get quietMs() {
    return this.deps.quietMs ?? QUIET_MS;
  }

  enqueue(groupId: string, messageId: string): void {
    const now = this.deps.clock.now().getTime();
    const p = this.pending.get(groupId) ?? { messageIds: [], lastAt: now };
    p.messageIds.push(messageId);
    p.lastAt = now;
    this.pending.set(groupId, p);
    this.deps.trace({
      type: "batch_queued",
      groupId,
      size: p.messageIds.length,
      batchSize: this.batchSize,
      flushAt: new Date(now + this.quietMs).toISOString(),
    });
  }

  pendingCount(groupId: string): number {
    return this.pending.get(groupId)?.messageIds.length ?? 0;
  }

  pendingInfo(groupId: string): { size: number; flushAt: string | null } {
    const p = this.pending.get(groupId);
    if (!p || p.messageIds.length === 0) return { size: 0, flushAt: null };
    return { size: p.messageIds.length, flushAt: new Date(p.lastAt + this.quietMs).toISOString() };
  }

  dueGroups(now: Date): string[] {
    const out: string[] = [];
    for (const [g, p] of this.pending) {
      if (p.messageIds.length === 0) continue;
      if (p.messageIds.length >= this.batchSize || now.getTime() - p.lastAt >= this.quietMs) out.push(g);
    }
    return out;
  }

  dropUser(userId: string, groupId?: string) {
    for (const [g, p] of this.pending) {
      if (groupId && g !== groupId) continue;
      p.messageIds = p.messageIds.filter((id) => this.deps.buffer.get(g, id)?.userId !== userId);
    }
  }

  /** Forgets the group's queued messages without extracting them (a listening session ended). */
  clear(groupId: string) {
    this.pending.delete(groupId);
  }

  /**
   * Listening sessions: reads the whole conversation since `since` in one pass when someone plans,
   * so short replies ("also can lah", "onz") are read with everything they answer.
   */
  async extractConversation(groupId: string, since: string): Promise<FlushResult> {
    const { buffer, store } = this.deps;
    const inflight = this.inflight.get(groupId);
    if (inflight) await inflight.catch(() => undefined);
    this.pending.delete(groupId);
    const group = store.getGroup(groupId);
    if (!group) return { stored: [], blocked: [] };
    const batch = buffer.list(groupId).filter((m) => m.at >= since && !store.getMember(groupId, m.userId)?.optedOut);
    if (batch.length === 0) return { stored: [], blocked: [] };
    return this.run(groupId, group.tz, [], [...batch]);
  }

  /** Extracts from one message that is addressed to the bot and not in the buffer ("@bot add Sat 3pm"). */
  async extractOne(groupId: string, msg: { messageId: string; userId: string; at: string; text: string }): Promise<FlushResult> {
    const group = this.deps.store.getGroup(groupId);
    if (!group) return { stored: [], blocked: [] };
    return this.run(groupId, group.tz, [], [msg]);
  }

  /** Flushes the group's pending batch (concurrent calls share one in-flight flush). */
  flush(groupId: string): Promise<FlushResult> {
    const existing = this.inflight.get(groupId);
    if (existing) return existing.then(() => this.flush(groupId));
    const p = this.doFlush(groupId).finally(() => this.inflight.delete(groupId));
    this.inflight.set(groupId, p);
    return p;
  }

  private async doFlush(groupId: string): Promise<FlushResult> {
    const pending = this.pending.get(groupId);
    this.pending.delete(groupId);
    const { buffer, store } = this.deps;
    const group = store.getGroup(groupId);
    if (!pending || pending.messageIds.length === 0 || !group) return { stored: [], blocked: [] };

    const batch = pending.messageIds
      .map((id) => buffer.get(groupId, id))
      .filter((m): m is NonNullable<typeof m> => Boolean(m))
      .filter((m) => !store.getMember(groupId, m.userId)?.optedOut);
    if (batch.length === 0) return { stored: [], blocked: [] };
    const batchIds = new Set(batch.map((m) => m.messageId));
    const context = buffer
      .before(groupId, batch[0]!.messageId, CONTEXT_SIZE)
      .filter((m) => !batchIds.has(m.messageId) && !store.getMember(groupId, m.userId)?.optedOut);
    return this.run(groupId, group.tz, context, batch);
  }

  private async run(
    groupId: string,
    tz: string,
    context: { messageId: string; userId: string; at: string; text: string }[],
    batch: { messageId: string; userId: string; at: string; text: string }[],
  ): Promise<FlushResult> {
    const { store, clock, log, trace } = this.deps;
    const llm = this.deps.llm();
    const { request, messages } = buildBatch(context, batch, tz);
    trace({ type: "llm_call", groupId, purpose: "extract", size: batch.length, model: llm.model });
    const t0 = Date.now();
    let response: unknown;
    try {
      response = await llm.extract(request);
    } catch (err) {
      const name = err instanceof Error ? err.constructor.name : "Error";
      log.warn("llm.extract_failed", { groupId, errorName: name, provider: llm.name });
      trace({ type: "llm_error", groupId, purpose: "extract", errorName: name });
      return { stored: [], blocked: [] };
    }
    const returned = (response as { constraints?: unknown[] })?.constraints?.length ?? 0;
    trace({ type: "llm_done", groupId, purpose: "extract", ms: Date.now() - t0, returned });

    const now = clock.now();
    const { kept, blocked } = validateExtraction(response, messages, { groupId, tz, now });
    for (const b of blocked) {
      trace({ type: "constraint_blocked", groupId, messageId: b.messageId, reason: b.reason, detail: b.detail });
      if (b.reason === "attribution") store.logEvent(groupId, "blocked_attribution", now.toISOString());
    }

    const stored: StoredResult[] = [];
    for (const k of kept) {
      const existing = store.listConstraints(groupId, k.constraint.userId);
      const decision = decideMerge(existing, k.constraint);
      let c: Constraint;
      if (decision.action === "insert") {
        c = store.insertConstraint(k.constraint, now.toISOString());
      } else if (decision.action === "update") {
        store.updateConstraint(decision.existingId, decision.patch);
        c = store.getConstraint(decision.existingId)!;
      } else {
        c = store.getConstraint(decision.existingId)!;
      }
      stored.push({ constraint: c, action: decision.action });
      trace({
        type: "constraint_kept",
        groupId,
        messageId: k.messageId,
        action: decision.action,
        constraint: c,
        description: describeConstraint(c, tz),
      });
    }
    log.info("extract.batch", {
      groupId,
      count: batch.length,
      kept: stored.length,
      blocked: blocked.length,
      ms: Date.now() - t0,
      provider: llm.name,
    });
    return { stored, blocked };
  }
}
