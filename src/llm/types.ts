import { z } from "zod";

/**
 * What the LLM sees: opaque author tokens (u1, u2...) and message refs (m1, m2...), never
 * platform ids or names. Local times are wall-clock in the group's timezone.
 */
export interface LlmInputMessage {
  ref: string;
  author: string;
  /** e.g. "2026-12-09T14:05" (local, no offset) */
  localTime: string;
  /** e.g. "Wednesday" */
  weekday: string;
  text: string;
  contextOnly: boolean;
}

export interface ExtractionRequest {
  tz: string;
  messages: LlmInputMessage[];
  /** The next two weeks as "Mon 2026-12-07 (tomorrow)", so the model looks dates up instead of computing them. */
  calendar?: string[];
}

export const WEEKDAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

/** Output schema (also sent to the model as a structured-output format). Kept simple on purpose:
 * all real validation happens in code (see core/extraction.ts). */
export const LlmConstraintSchema = z.object({
  message_ref: z.string(),
  user: z.string(),
  kind: z.enum(["busy", "prefer", "avoid", "budget_low"]),
  start_local: z.string().nullable(),
  end_local: z.string().nullable(),
  recurrence: z
    .object({
      weekdays: z.array(z.enum(WEEKDAY_NAMES)),
      start_time: z.string(),
      end_time: z.string(),
      valid_until_local: z.string(),
    })
    .nullable(),
  confidence: z.number(),
});
export type LlmConstraint = z.infer<typeof LlmConstraintSchema>;

export const ExtractionResponseSchema = z.object({
  constraints: z.array(LlmConstraintSchema),
});
export type ExtractionResponse = z.infer<typeof ExtractionResponseSchema>;

export const RANGE_HINTS = [
  "this_weekend",
  "next_weekend",
  "this_week",
  "next_week",
  "tonight",
  "tomorrow",
  "next_14_days",
] as const;

export const IntentItemSchema = z.object({
  ref: z.string(),
  is_hangout_intent: z.boolean(),
  confidence: z.number(),
  range_hint: z.enum(RANGE_HINTS).nullable(),
});
export const IntentResponseSchema = z.object({ items: z.array(IntentItemSchema) });
export type IntentResponse = z.infer<typeof IntentResponseSchema>;

export interface IntentRequest {
  messages: Omit<LlmInputMessage, "contextOnly">[];
}

export interface LLMClient {
  readonly name: string;
  readonly model: string;
  extract(req: ExtractionRequest): Promise<ExtractionResponse>;
  classifyIntent(req: IntentRequest): Promise<IntentResponse>;
}
