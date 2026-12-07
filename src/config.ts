import { z } from "zod";
import { IANAZone } from "luxon";

try {
  // Node >= 20.12 can read .env natively; missing file is fine.
  process.loadEnvFile?.();
} catch {
  /* no .env */
}

const EnvSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().optional().default(""),
  ANTHROPIC_API_KEY: z.string().optional().default(""),
  /** Claude model (used when the provider is anthropic). */
  LLM_MODEL: z.string().optional().default("claude-haiku-5-5"),
  GEMINI_API_KEY: z.string().optional().default(""),
  /** Gemini model (used when the provider is gemini). */
  GEMINI_MODEL: z.string().optional().default("gemini-3.5-flash-lite"),
  LLM_PROVIDER: z.enum(["auto", "gemini", "anthropic", "heuristic"]).optional().default("auto"),
  DATABASE_PATH: z.string().optional().default("./data/slotbot.db"),
  DEFAULT_TZ: z
    .string()
    .optional()
    .default("UTC")
    .refine((tz) => IANAZone.isValidZone(tz), "DEFAULT_TZ must be an IANA timezone like Asia/Singapore"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "silent"]).optional().default("info"),
  /** Ask the organizer for a final yes/no before a winning time locks (Telegram bot). */
  CONFIRM_BEFORE_LOCK: z.enum(["true", "false"]).optional().default("true").transform((v) => v === "true"),
  /**
   * session (default): the bot reads nothing until someone tags it, then reads until /plan, /cancel or 24h.
   * always: once enabled, it reads the group continuously and offers to plan when people talk about meeting.
   */
  LISTEN_MODE: z.enum(["session", "always"]).optional().default("session"),
  DEMO_PORT: z.coerce.number().int().positive().optional().default(4321),
});

export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ""),
  );
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}
