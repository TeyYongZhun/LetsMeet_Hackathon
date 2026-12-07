import type { Constraint } from "./types";
import type { PrefilterMatch } from "./prefilter";

/**
 * In-memory trace events for the Demo Studio's "bot brain" panel. They are delivered to
 * in-process listeners only and are never logged or persisted.
 */
export type TraceEvent =
  | { type: "ignored"; groupId: string; messageId: string; reason: "not_enabled" | "opted_out" | "not_listening" }
  | {
      type: "prefilter";
      groupId: string;
      messageId: string;
      availability: boolean;
      intent: boolean;
      matches: PrefilterMatch[];
    }
  | { type: "batch_queued"; groupId: string; size: number; batchSize: number; flushAt: string }
  | { type: "llm_call"; groupId: string; purpose: "extract" | "intent"; size: number; model: string }
  | { type: "llm_done"; groupId: string; purpose: "extract" | "intent"; ms: number; returned: number }
  | { type: "llm_error"; groupId: string; purpose: "extract" | "intent"; errorName: string }
  | {
      type: "constraint_kept";
      groupId: string;
      messageId: string | null;
      action: "insert" | "update" | "skip";
      constraint: Constraint;
      description: string;
    }
  | {
      type: "constraint_blocked";
      groupId: string;
      messageId: string | null;
      reason: BlockReason;
      detail?: string;
    }
  | { type: "intent"; groupId: string; messageId: string; isIntent: boolean; confidence: number; rangeHint: string | null }
  | { type: "engine"; groupId: string; step: string; detail?: string };

export type BlockReason =
  | "schema"
  | "unknown_source"
  | "context_only"
  | "attribution"
  | "bad_time"
  | "incomplete"
  | "out_of_range"
  | "too_many"
  | "expired"
  | "opted_out";

export type TraceSink = (e: TraceEvent) => void;
export const noTrace: TraceSink = () => {};
