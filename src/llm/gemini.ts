import { GoogleGenAI, ThinkingLevel, type GenerateContentParameters } from "@google/genai";
import { z } from "zod";
import { EXTRACTION_SYSTEM, INTENT_SYSTEM, renderExtractionInput, renderIntentInput } from "./prompts";
import {
  ExtractionResponseSchema,
  IntentResponseSchema,
  type ExtractionRequest,
  type ExtractionResponse,
  type IntentRequest,
  type IntentResponse,
  type LLMClient,
} from "./types";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

/** The one SDK call this client makes. GoogleGenAI's `models` fits it; tests pass a fake. */
export interface GeminiGenerate {
  generateContent(params: GenerateContentParameters): Promise<{ text?: string | undefined }>;
}

/** Zod schema → JSON Schema for `responseJsonSchema`. Gemini doesn't use the `$schema` key, so it's dropped. */
export function geminiJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

const EXTRACTION_JSON_SCHEMA = geminiJsonSchema(ExtractionResponseSchema);
const INTENT_JSON_SCHEMA = geminiJsonSchema(IntentResponseSchema);

/**
 * Gemini via the Google Gen AI SDK, with structured JSON output. Same prompts and output schema
 * as the Claude client, and the same rule: a blocked, truncated or unparsable answer means
 * "nothing extracted". API errors are thrown; the pipeline and planning code catch them.
 * The model's output is validated again in code (core/extraction.ts) before anything is stored.
 */
export class GeminiLLM implements LLMClient {
  readonly name = "gemini";
  private readonly models: GeminiGenerate;

  constructor(
    readonly model: string,
    apiKey: string,
    models?: GeminiGenerate,
  ) {
    // Retry overload and rate-limit errors (408, 429, 5xx) a few times; give up on a stuck call.
    this.models =
      models ??
      new GoogleGenAI({
        apiKey,
        httpOptions: { timeout: 30_000, retryOptions: { attempts: 3, initialDelay: 1, maxDelay: 8 } },
      }).models;
  }

  async extract(req: ExtractionRequest): Promise<ExtractionResponse> {
    if (req.messages.every((m) => m.contextOnly)) return { constraints: [] };
    const out = await this.ask(EXTRACTION_SYSTEM, renderExtractionInput(req), ExtractionResponseSchema, EXTRACTION_JSON_SCHEMA, 8192);
    return out ?? { constraints: [] };
  }

  async classifyIntent(req: IntentRequest): Promise<IntentResponse> {
    if (req.messages.length === 0) return { items: [] };
    const out = await this.ask(INTENT_SYSTEM, renderIntentInput(req), IntentResponseSchema, INTENT_JSON_SCHEMA, 4096);
    return out ?? { items: [] };
  }

  private async ask<T>(
    system: string,
    input: string,
    schema: z.ZodType<T>,
    jsonSchema: Record<string, unknown>,
    maxOutputTokens: number,
  ): Promise<T | null> {
    const res = await this.models.generateContent({
      model: this.model,
      contents: input,
      config: {
        systemInstruction: system,
        responseMimeType: "application/json",
        responseJsonSchema: jsonSchema,
        // LOW is accepted by every current Gemini model and keeps latency and cost down.
        // The token cap includes thinking tokens, so it is generous; only used tokens are billed.
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        maxOutputTokens,
      },
    });
    // No text: the prompt or answer was blocked (safety), or the token cap was hit before any output.
    const text = res.text;
    if (!text) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return null; // truncated or malformed JSON
    }
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }
}
