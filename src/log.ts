/**
 * Structured logger that cannot carry chat text.
 *
 * Only allow-listed field names are written, and string values are truncated. There is no
 * "text"/"message"/"content" field, so raw messages cannot reach logs by accident.
 */
export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
type Primitive = string | number | boolean | null | undefined;
export type LogFields = Partial<Record<AllowedField, Primitive>>;

const ALLOWED = [
  "groupId",
  "userId",
  "planId",
  "slotId",
  "constraintId",
  "messageId",
  "count",
  "kept",
  "blocked",
  "ms",
  "kind",
  "status",
  "round",
  "model",
  "provider",
  "reason",
  "errorCode",
  "errorName",
  "port",
  "url",
  "tz",
] as const;
type AllowedField = (typeof ALLOWED)[number];
const ALLOWED_SET = new Set<string>(ALLOWED);
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

export type LogSink = (line: string) => void;

export class Logger {
  constructor(
    private level: LogLevel = "info",
    private sink: LogSink = (line) => process.stderr.write(line + "\n"),
  ) {}

  setLevel(level: LogLevel) {
    this.level = level;
  }

  debug(event: string, fields?: LogFields) {
    this.write("debug", event, fields);
  }
  info(event: string, fields?: LogFields) {
    this.write("info", event, fields);
  }
  warn(event: string, fields?: LogFields) {
    this.write("warn", event, fields);
  }
  error(event: string, fields?: LogFields) {
    this.write("error", event, fields);
  }

  private write(level: LogLevel, event: string, fields?: LogFields) {
    if (ORDER[level] < ORDER[this.level]) return;
    const safe: Record<string, Primitive> = {};
    for (const [k, v] of Object.entries(fields ?? {})) {
      if (!ALLOWED_SET.has(k) || v === undefined) continue;
      safe[k] = typeof v === "string" ? v.slice(0, 80) : v;
    }
    const evt = event.replace(/[^\w.:-]/g, "").slice(0, 60);
    this.sink(JSON.stringify({ t: new Date().toISOString(), level, evt, ...safe }));
  }
}

export const silentLogger = new Logger("silent");
