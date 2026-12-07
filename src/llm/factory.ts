import type { AppConfig } from "../config";
import { AnthropicLLM } from "./anthropic";
import { GeminiLLM } from "./gemini";
import { HeuristicLLM } from "./heuristic";
import type { LLMClient } from "./types";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** True when the Anthropic SDK can probably find credentials (API key, token, or `ant auth login`). */
export function hasAnthropicCredentials(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_PROFILE) return true;
  return existsSync(join(homedir(), ".config", "anthropic"));
}

type LlmConfig = Pick<AppConfig, "LLM_PROVIDER" | "LLM_MODEL" | "GEMINI_API_KEY" | "GEMINI_MODEL">;

/** Which back end `createLLM` uses. `auto` prefers Gemini when GEMINI_API_KEY is set, then Claude, then offline rules. */
export function resolveProvider(cfg: LlmConfig): "gemini" | "anthropic" | "heuristic" {
  if (cfg.LLM_PROVIDER !== "auto") return cfg.LLM_PROVIDER;
  if (cfg.GEMINI_API_KEY) return "gemini";
  return hasAnthropicCredentials() ? "anthropic" : "heuristic";
}

export function createLLM(cfg: LlmConfig): LLMClient {
  const provider = resolveProvider(cfg);
  if (provider === "gemini") {
    if (!cfg.GEMINI_API_KEY) {
      throw new Error("LLM_PROVIDER=gemini needs GEMINI_API_KEY. Create a key at https://aistudio.google.com/apikey and put it in .env");
    }
    return new GeminiLLM(cfg.GEMINI_MODEL, cfg.GEMINI_API_KEY);
  }
  return provider === "anthropic" ? new AnthropicLLM(cfg.LLM_MODEL) : new HeuristicLLM();
}
