/** Wire protocol between the Demo Studio server and the browser UI (types only). */
import type { Button, MessageKind } from "../../core/platform";

export interface ChatMsg {
  id: string;
  chatId: string;
  from: string; // "bot" | personaId
  fromName: string;
  text: string;
  buttons: Button[][];
  kind?: MessageKind;
  meta?: Record<string, unknown>;
  at: string;
  edits: number;
  file?: { url: string; filename: string; size: number };
}

export interface PersonaView {
  id: string;
  uid: string;
  name: string;
  username?: string;
  admin: boolean;
  optedOut: boolean;
  color: string;
  emoji: string;
}

export interface TraceView {
  seq: number;
  at: string;
  type: string;
  messageId?: string | null;
  persona?: string | null;
  text?: string;
  data: Record<string, unknown>;
}

export interface ConstraintView {
  id: string;
  persona: string;
  name: string;
  kind: string;
  description: string;
  confidence: number;
  confirmed: boolean;
  expiresAt: string;
  source: string;
}

export interface HeatCell {
  day: string;
  time: string;
  start: string;
  end: string;
  expected: number;
  free: number;
  total: number;
  hardFail: boolean;
  people: { persona: string; name: string; p: number; reason: string }[];
}

export interface HeatmapView {
  label: string;
  durationMin: number;
  days: { key: string; label: string }[];
  times: string[];
  cells: HeatCell[];
  picks: { letter: string; day: string; time: string; label: string }[];
  source: "plan" | "preview";
}

export interface PlanView {
  id: string;
  status: string;
  round: number;
  deadline: string;
  createdAt: string;
  organizer: string;
  quorum: number;
  rosterSize: number;
  voted: number;
  must: string[];
  lockedSlotId: number | null;
  /** Persona ids who tapped "None work" this round (the demo shows each viewer their own state). */
  noneBy: string[];
  slots: { id: number; letter: string; when: string; label: string; yes: string[]; cant: number }[];
}

export interface TableView {
  name: string;
  columns: string[];
  rows: (string | number | null)[][];
}

export interface StatsView {
  plansCreated: number;
  plansLocked: number;
  lockedByMostVotes: number;
  medianMinutesToLock: number | null;
  medianMessagesToLock: number | null;
  stillOnPct: number | null;
  optOutRate: number | null;
  muteCount: number;
  promptDeclineRate: number | null;
  blockedAttributions: number;
}

export interface TimerView {
  key: string;
  label: string;
  at: string;
}

export interface StudioSnapshot {
  now: string;
  tz: string;
  llm: { name: string; model: string; mode: LlmMode; claudeAvailable: boolean };
  group: { id: string; title: string; enabled: boolean; msgCount: number };
  personas: PersonaView[];
  chats: { group: ChatMsg[] };
  traces: TraceView[];
  pipeline: { pending: number; batchSize: number; flushAt: string | null; quietMs: number };
  constraints: ConstraintView[];
  heatmap: HeatmapView | null;
  plan: PlanView | null;
  privacy: {
    tables: TableView[];
    buffer: { count: number; max: number; oldestAgeMs: number | null; maxAgeMs: number };
    scan: { messages: number; bytes: number; matches: number; file: string };
  };
  stats: StatsView;
  timers: TimerView[];
  toasts: { id: number; persona: string; text: string }[];
}

export type LlmMode = "heuristic" | "gullible" | "anthropic";

export type ClientActionBody =
  | { t: "say"; persona: string; text: string }
  | { t: "tap"; persona: string; chatId: string; messageId: string; data: string }
  | { t: "travel"; ms: number }
  | { t: "travelTo"; key: string }
  | { t: "flush" }
  | { t: "reset" }
  | { t: "llm"; mode: LlmMode };

/** Actions may carry an id; the server answers { t: "done", id } once it has been applied. */
export type ClientAction = ClientActionBody & { id?: number };

export type ServerMessage =
  | { t: "snapshot"; state: StudioSnapshot }
  | { t: "clock"; now: string }
  | { t: "busy"; value: boolean }
  | { t: "done"; id: number; ok: boolean };
