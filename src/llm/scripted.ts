import type {
  ExtractionRequest,
  ExtractionResponse,
  IntentRequest,
  IntentResponse,
  LLMClient,
  LlmConstraint,
} from "./types";

/** A canned constraint keyed by message text. `user` defaults to the real author; set it to
 * another token to simulate a model that was fooled by a prompt injection. */
export type ScriptedConstraint = Omit<LlmConstraint, "message_ref" | "user"> & { user?: string };

export interface ScriptedOptions {
  /** Full control: return the raw model output for a request. */
  extract?: (req: ExtractionRequest) => ExtractionResponse;
  /** Convenience: canned outputs per exact message text (non-context messages only). */
  byText?: Record<string, ScriptedConstraint[]>;
  /** Messages (exact text, or a predicate) that count as hangout intent. */
  intents?: Record<string, IntentResponse["items"][number]["range_hint"]> | ((text: string) => boolean);
}

/** Deterministic mock LLM for tests, the golden set and fixtures. */
export class ScriptedLLM implements LLMClient {
  readonly name = "scripted";
  readonly model = "scripted-mock";
  readonly calls: { extract: number; intent: number } = { extract: 0, intent: 0 };
  /** Every request seen, for asserting what was (not) sent to the model. */
  readonly seen: ExtractionRequest[] = [];

  constructor(private readonly opts: ScriptedOptions = {}) {}

  async extract(req: ExtractionRequest): Promise<ExtractionResponse> {
    this.calls.extract++;
    this.seen.push(req);
    if (this.opts.extract) return this.opts.extract(req);
    const out: LlmConstraint[] = [];
    for (const m of req.messages) {
      if (m.contextOnly) continue;
      for (const c of this.opts.byText?.[m.text] ?? []) {
        out.push({ ...c, message_ref: m.ref, user: c.user ?? m.author });
      }
    }
    return { constraints: out };
  }

  async classifyIntent(req: IntentRequest): Promise<IntentResponse> {
    this.calls.intent++;
    const intents = this.opts.intents;
    return {
      items: req.messages.map((m) => {
        if (typeof intents === "function") {
          const yes = intents(m.text);
          return { ref: m.ref, is_hangout_intent: yes, confidence: yes ? 0.9 : 0.1, range_hint: null };
        }
        const hit = intents && Object.prototype.hasOwnProperty.call(intents, m.text);
        return {
          ref: m.ref,
          is_hangout_intent: Boolean(hit),
          confidence: hit ? 0.9 : 0.1,
          range_hint: hit ? (intents![m.text] ?? null) : null,
        };
      }),
    };
  }
}
