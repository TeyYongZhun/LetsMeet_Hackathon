/**
 * SQLite schema. Deliberately has NO column that could hold chat message text:
 * only extracted constraints, plan state, votes and metric events.
 */
import { sqliteTable, text, integer, real, primaryKey, index } from "drizzle-orm/sqlite-core";

export const groups = sqliteTable("groups", {
  id: text("id").primaryKey(),
  title: text("title"),
  tz: text("tz").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  settingsJson: text("settings_json").notNull(),
  msgCount: integer("msg_count").notNull().default(0),
  lastIntentPromptAt: text("last_intent_prompt_at"),
  /** The open listening session as JSON (times and ids only, never text), or null. */
  listenJson: text("listen_json"),
  /** Unused since v2 (no DMs); kept so existing databases need no migration. */
  lastDeepLinkPromptAt: text("last_deeplink_prompt_at"),
  createdAt: text("created_at").notNull(),
});

export const members = sqliteTable(
  "members",
  {
    groupId: text("group_id").notNull(),
    userId: text("user_id").notNull(),
    displayName: text("display_name").notNull(),
    username: text("username"),
    optedOut: integer("opted_out", { mode: "boolean" }).notNull().default(false),
    removed: integer("removed", { mode: "boolean" }).notNull().default(false),
    lastSeen: text("last_seen").notNull(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] })],
);

export const constraints = sqliteTable(
  "constraints",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id").notNull(),
    userId: text("user_id").notNull(),
    kind: text("kind", { enum: ["busy", "prefer", "avoid", "budget_low"] }).notNull(),
    start: text("start"),
    end: text("end"),
    recurrence: text("recurrence"),
    confidence: real("confidence").notNull(),
    confirmed: integer("confirmed", { mode: "boolean" }).notNull().default(false),
    sourceMessageId: text("source_message_id"),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull(),
    /** Unused since v2 (no DMs); kept so existing databases need no migration. */
    askedAt: text("asked_at"),
  },
  (t) => [index("constraints_group_user").on(t.groupId, t.userId)],
);

export const plans = sqliteTable("plans", {
  id: text("id").primaryKey(),
  groupId: text("group_id").notNull(),
  organizerId: text("organizer_id").notNull(),
  requestJson: text("request_json").notNull(),
  status: text("status", {
    enum: ["voting", "awaiting_organizer", "confirming", "locked", "failed", "cancelled"],
  }).notNull(),
  round: integer("round").notNull().default(1),
  deadline: text("deadline").notNull(),
  createdAt: text("created_at").notNull(),
  roundStartedAt: text("round_started_at").notNull(),
  voteMsgRef: text("vote_msg_ref"),
  lockedSlotId: integer("locked_slot_id"),
  intentMsgCount: integer("intent_msg_count").notNull().default(0),
  flagsJson: text("flags_json").notNull().default("{}"),
});

export const slots = sqliteTable("slots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  planId: text("plan_id").notNull(),
  round: integer("round").notNull(),
  idx: integer("idx").notNull(),
  start: text("start").notNull(),
  end: text("end").notNull(),
  score: real("score").notNull(),
  label: text("label").notNull(),
});

export const votes = sqliteTable(
  "votes",
  {
    slotId: integer("slot_id").notNull(),
    userId: text("user_id").notNull(),
    value: text("value", { enum: ["yes", "maybe", "cant"] }).notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.slotId, t.userId] })],
);

/** Metric events. Payloads carry counts/ids of plans, never user ids or text. */
export const events = sqliteTable("events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: text("group_id"),
  type: text("type").notNull(),
  ts: text("ts").notNull(),
  payloadJson: text("payload_json").notNull().default("{}"),
});
