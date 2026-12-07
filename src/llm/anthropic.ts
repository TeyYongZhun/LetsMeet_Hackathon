import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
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

/**
 * Real model via the Anthropic SDK with structured outputs. Credentials come from the
 * environment (ANTHROPIC_API_KEY, or an `ant auth login` profile).
 * A refusal or unparsable output is treated as "nothing extracted".
 */
export class AnthropicLLM implements LLMClient {
  readonly name = "anthropic";
  private readonly client: Anthropic;

  constructor(
    readonly model: string,
    client?: Anthropic,
  ) {
    this.client = client ?? new Anthropic();
  }

  async extract(req: ExtractionRequest): Promise<ExtractionResponse> {
    if (req.messages.every((m) => m.contextOnly)) return { constraints: [] };
    const res = await this.client.messages.parse({
      model: this.model,
      max_tokens: 4096,
      system: EXTRACTION_SYSTEM,
      messages: [{ role: "user", content: renderExtractionInput(req) }],
      output_config: { effort: "low", format: zodOutputFormat(ExtractionResponseSchema) },
    });
    if (res.stop_reason === "refusal" || !res.parsed_output) return { constraints: [] };
    return res.parsed_output;
  }

  async classifyIntent(req: IntentRequest): Promise<IntentResponse> {
    if (req.messages.length === 0) return { items: [] };
    const res = await this.client.messages.parse({
      model: this.model,
      max_tokens: 1024,
      system: INTENT_SYSTEM,
      messages: [{ role: "user", content: renderIntentInput(req) }],
      output_config: { effort: "low", format: zodOutputFormat(IntentResponseSchema) },
    });
    if (res.stop_reason === "refusal" || !res.parsed_output) return { items: [] };
    return res.parsed_output;
  }
}
