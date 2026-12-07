/**
 * Platform-agnostic domain types. Nothing in src/core may import from src/platform.
 * All instants are ISO-8601 UTC strings; local wall-clock values are documented as such.
 */

export type ConstraintKind = "busy" | "prefer" | "avoid" | "budget_low";
export const CONSTRAINT_KINDS: readonly ConstraintKind[] = ["busy", "prefer", "avoid", "budget_low"];

/** Luxon weekday numbers: 1 = Monday ... 7 = Sunday. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** A weekly pattern in the group's local time, e.g. late shifts Mon-Fri 14:00-23:00. */
export interface Recurrence {
  weekdays: Weekday[];
  /** Local wall-clock "HH:mm". */
  startTime: string;
  /** Local wall-clock "HH:mm"; "24:00" allowed for end of day. */
  endTime: string;
  /** UTC instant after which the pattern stops applying. */
  validUntil: string;
}

export interface Constraint {
  id: string;
  groupId: string;
  userId: string;
  kind: ConstraintKind;
  start: string | null;
  end: string | null;
  recurrence: Recurrence | null;
  confidence: number;
  confirmed: boolean;
  /** Platform message id the constraint came from, or "vote:<slotId>". Never message text. */
  sourceMessageId: string | null;
  expiresAt: string;
  createdAt: string;
}

export type NewConstraint = Omit<Constraint, "id" | "createdAt">;

export interface Member {
  groupId: string;
  userId: string;
  displayName: string;
  username: string | null;
  optedOut: boolean;
  removed: boolean;
  lastSeen: string;
}

/** An allowed planning window in local time, e.g. Fri+Sat 18:00-23:00. */
export interface TimeWindow {
  weekdays: Weekday[];
  start: string;
  end: string;
}

export interface GroupSettings {
  windows: TimeWindow[];
  priorNoData: number;
  priorOptedOut: number;
  deadlineHours: number;
  defaultDurationMin: number;
  quorumPct: number;
  tightPenalty: number;
}

export const DEFAULT_SETTINGS: GroupSettings = {
  windows: [
    { weekdays: [5, 6], start: "18:00", end: "23:00" },
    { weekdays: [6, 7], start: "11:00", end: "20:00" },
  ],
  priorNoData: 0.7,
  priorOptedOut: 0.5,
  deadlineHours: 24,
  defaultDurationMin: 180,
  quorumPct: 0.6,
  tightPenalty: 0.5,
};

/**
 * A listening session (LISTEN_MODE=session): someone tagged the bot, so it reads the chat until
 * someone plans (/plan), stops it (/cancel), or `until` passes. Outside a session it reads nothing.
 */
export interface ListenSession {
  since: string;
  until: string;
  /** Who started it. */
  by: string;
  /** The "I'm listening" message, edited when the session ends. */
  msgRef: string | null;
}

export interface Group {
  id: string;
  title: string | null;
  tz: string;
  enabled: boolean;
  settings: GroupSettings;
  msgCount: number;
  lastIntentPromptAt: string | null;
  /** The open listening session, if any (session mode only). */
  listen: ListenSession | null;
  createdAt: string;
}

export type RangeHint =
  | "this_weekend"
  | "next_weekend"
  | "this_week"
  | "next_week"
  | "tonight"
  | "tomorrow"
  | "next_14_days";

export interface PlanRequest {
  /** Local date "yyyy-MM-dd", inclusive. */
  rangeStart: string;
  /** Local date "yyyy-MM-dd", inclusive. */
  rangeEnd: string;
  rangeHint: RangeHint | null;
  durationMin: number;
  mustAttend: string[];
  targetHeadcount: number | null;
  /** Planned at the end of a listening session: the options come from times people said in the chat. */
  fromChat?: boolean;
  /** When that session started: only what was said since then becomes an option. */
  chatSince?: string;
}

/** "awaiting_organizer" is legacy (v1 asked the organizer by DM); such plans are auto-decided on the next tick. */
/** "confirming": a time won the vote and the organizer is asked for a final yes/no before it locks. */
export type PlanStatus = "voting" | "awaiting_organizer" | "confirming" | "locked" | "failed" | "cancelled";

export interface PlanFlags {
  /** The mid-vote reminder went out. */
  reminded?: boolean;
  deadlineHandled?: boolean;
  preEventReminded?: boolean;
  /** The 1h-before reminder went out. */
  soonReminded?: boolean;
  dropAlerted?: boolean;
  lockMsgRef?: string;
  lockedAt?: string;
  /** When the hangout intent was first noticed (for the time-to-lock metric). */
  intentAt?: string;
  /** Locked by "most votes" when voting closed, rather than by reaching the lock rule. */
  forced?: boolean;
  /** Roster size when this round started: the quorum is frozen so it can't drift mid-vote. */
  rosterAtStart?: number;
  /** Final check before locking: the winning slot, whether it won on "most votes", the question's message, and timers. */
  confirmSlotId?: number;
  confirmForced?: boolean;
  confirmMsgRef?: string;
  confirmAskedAt?: string;
  confirmReminded?: boolean;
}

export interface Plan {
  id: string;
  groupId: string;
  organizerId: string;
  request: PlanRequest;
  status: PlanStatus;
  round: number;
  deadline: string;
  createdAt: string;
  roundStartedAt: string;
  voteMsgRef: string | null;
  lockedSlotId: number | null;
  intentMsgCount: number;
  flags: PlanFlags;
}

export interface Slot {
  id: number;
  planId: string;
  round: number;
  idx: number;
  start: string;
  end: string;
  score: number;
  label: string;
}

/** "yes" = this time works; "cant" = written on every option by "None work" (and by "I can't make it"). */
export type VoteValue = "yes" | "cant";

export interface Vote {
  slotId: number;
  userId: string;
  value: VoteValue;
  updatedAt: string;
}

/** Why a person got the probability they did for a slot (internal only, never rendered in groups). */
export type AvailabilityReason =
  | "confirmed_busy"
  | "inferred_busy"
  | "avoid"
  | "prefer"
  | "prior"
  | "opted_out";

export interface PersonAvailability {
  userId: string;
  p: number;
  reason: AvailabilityReason;
}

export interface ScoredSlot {
  start: string;
  end: string;
  /** Local date "yyyy-MM-dd" of the slot start. */
  dayKey: string;
  /** Local "HH:mm" of the slot start. */
  localStart: string;
  score: number;
  expected: number;
  freeCount: number;
  tightCount: number;
  total: number;
  hardFail: boolean;
  people: PersonAvailability[];
  /** From a listening session: how many people named this exact start time (0 = part of a whole day). */
  stated?: number;
  /** From a listening session: how many people said a time that includes this start. */
  chatCan?: number;
}

export interface RankedSlot extends ScoredSlot {
  letter: string;
  label: string;
}
