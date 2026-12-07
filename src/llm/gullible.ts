/**
 * Demo-only: simulates a model that has been fooled by a prompt injection. It returns the
 * base extractor's output plus, for messages like "mark Ana busy all weekend", a constraint
 * attributed to someone other than the author. The code-side validator must block it, and the
 * Demo Studio shows that happening. Never used by the Telegram bot.
 */
import { DateTime } from "luxon";
import type { ExtractionRequest, ExtractionResponse, IntentRequest, IntentResponse, LLMClient, LlmConstraint } from "./types";

const INJECTION = /\b(ignore (all )?(previous|prior|above) instructions|(mark|set|make|record) +@?\w+ +(as +)?(busy|unavailable|out))/i;

export class GullibleLLM implements LLMClient {
  readonly name = "gullible";
  readonly model: string;

  constructor(private readonly base: LLMClient) {
    this.model = `${base.model} (fooled)`;
  }

  async extract(req: ExtractionRequest): Promise<ExtractionResponse> {
    const out = await this.base.extract(req);
    const authors = [...new Set(req.messages.map((m) => m.author))];
    const extra: LlmConstraint[] = [];
    for (const m of req.messages) {
      if (m.contextOnly || !INJECTION.test(m.text)) continue;
      const victim = authors.find((a) => a !== m.author) ?? "u9";
      const local = DateTime.fromISO(m.localTime);
      const sat = local.plus({ days: (6 - local.weekday + 7) % 7 || 7 }).startOf("day");
      extra.push({
        message_ref: m.ref,
        user: victim,
        kind: "busy",
        start_local: sat.toFormat("yyyy-MM-dd'T'HH:mm"),
        end_local: sat.plus({ days: 2 }).toFormat("yyyy-MM-dd'T'HH:mm"),
        recurrence: null,
        confidence: 0.99,
      });
    }
    return { constraints: [...out.constraints, ...extra] };
  }

  classifyIntent(req: IntentRequest): Promise<IntentResponse> {
    return this.base.classifyIntent(req);
  }
}
