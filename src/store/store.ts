import { and, eq, gte, inArray, lt, desc, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import type { Db } from "../db/client";
import * as t from "../db/schema";
import {
  DEFAULT_SETTINGS,
  type Constraint,
  type Group,
  type GroupSettings,
  type ListenSession,
  type Member,
  type NewConstraint,
  type Plan,
  type PlanFlags,
  type PlanRequest,
  type PlanStatus,
  type Slot,
  type Vote,
  type VoteValue,
} from "../core/types";

export function shortId(bytes = 5): string {
  return randomBytes(bytes).toString("hex");
}

export interface MetricEvent {
  id: number;
  groupId: string | null;
  type: string;
  ts: string;
  payload: Record<string, unknown>;
}

/** Synchronous repository over SQLite (better-sqlite3). */
export class Store {
  constructor(readonly db: Db) {}

  // ---------- groups ----------
  getGroup(id: string): Group | null {
    const row = this.db.select().from(t.groups).where(eq(t.groups.id, id)).get();
    return row ? toGroup(row) : null;
  }

  ensureGroup(id: string, tz: string, title: string | null, now: string): Group {
    const existing = this.getGroup(id);
    if (existing) {
      if (title && title !== existing.title) {
        this.db.update(t.groups).set({ title }).where(eq(t.groups.id, id)).run();
        existing.title = title;
      }
      return existing;
    }
    this.db
      .insert(t.groups)
      .values({
        id,
        title,
        tz,
        enabled: false,
        settingsJson: JSON.stringify(DEFAULT_SETTINGS),
        createdAt: now,
      })
      .run();
    return this.getGroup(id)!;
  }

  updateGroup(
    id: string,
    patch: Partial<{
      enabled: boolean;
      tz: string;
      settings: GroupSettings;
      lastIntentPromptAt: string | null;
      listen: ListenSession | null;
    }>,
  ) {
    const { settings, listen, ...rest } = patch;
    this.db
      .update(t.groups)
      .set({
        ...rest,
        ...(settings ? { settingsJson: JSON.stringify(settings) } : {}),
        ...(listen !== undefined ? { listenJson: listen ? JSON.stringify(listen) : null } : {}),
      })
      .where(eq(t.groups.id, id))
      .run();
  }

  bumpMsgCount(id: string): number {
    this.db
      .update(t.groups)
      .set({ msgCount: sql`${t.groups.msgCount} + 1` })
      .where(eq(t.groups.id, id))
      .run();
    return this.getGroup(id)?.msgCount ?? 0;
  }

  listGroups(): Group[] {
    return this.db.select().from(t.groups).all().map(toGroup);
  }

  // ---------- members ----------
  upsertMember(
    groupId: string,
    userId: string,
    displayName: string,
    username: string | null | undefined,
    now: string,
  ): Member {
    this.db
      .insert(t.members)
      .values({ groupId, userId, displayName, username: username ?? null, lastSeen: now })
      .onConflictDoUpdate({
        target: [t.members.groupId, t.members.userId],
        set: { displayName, username: username ?? null, lastSeen: now, removed: false },
      })
      .run();
    return this.getMember(groupId, userId)!;
  }

  getMember(groupId: string, userId: string): Member | null {
    const row = this.db
      .select()
      .from(t.members)
      .where(and(eq(t.members.groupId, groupId), eq(t.members.userId, userId)))
      .get();
    return row ? toMember(row) : null;
  }

  listMembers(groupId: string): Member[] {
    return this.db
      .select()
      .from(t.members)
      .where(eq(t.members.groupId, groupId))
      .all()
      .map(toMember)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  setMemberFlags(groupId: string, userId: string, patch: Partial<{ optedOut: boolean; removed: boolean }>) {
    this.db
      .update(t.members)
      .set(patch)
      .where(and(eq(t.members.groupId, groupId), eq(t.members.userId, userId)))
      .run();
  }

  /** Delete everything stored about a user, across all groups. */
  forgetUser(userId: string) {
    this.db.delete(t.constraints).where(eq(t.constraints.userId, userId)).run();
    this.db.delete(t.votes).where(eq(t.votes.userId, userId)).run();
    this.db.delete(t.members).where(eq(t.members.userId, userId)).run();
  }

  // ---------- constraints ----------
  insertConstraint(c: NewConstraint, now: string): Constraint {
    const id = shortId(4);
    this.db
      .insert(t.constraints)
      .values({
        id,
        groupId: c.groupId,
        userId: c.userId,
        kind: c.kind,
        start: c.start,
        end: c.end,
        recurrence: c.recurrence ? JSON.stringify(c.recurrence) : null,
        confidence: c.confidence,
        confirmed: c.confirmed,
        sourceMessageId: c.sourceMessageId,
        expiresAt: c.expiresAt,
        createdAt: now,
      })
      .run();
    return this.getConstraint(id)!;
  }

  updateConstraint(id: string, patch: Partial<Omit<Constraint, "id" | "groupId" | "userId">>) {
    const { recurrence, ...rest } = patch;
    this.db
      .update(t.constraints)
      .set({
        ...rest,
        ...(recurrence !== undefined
          ? { recurrence: recurrence ? JSON.stringify(recurrence) : null }
          : {}),
      })
      .where(eq(t.constraints.id, id))
      .run();
  }

  getConstraint(id: string): Constraint | null {
    const row = this.db.select().from(t.constraints).where(eq(t.constraints.id, id)).get();
    return row ? toConstraint(row) : null;
  }

  deleteConstraint(id: string) {
    this.db.delete(t.constraints).where(eq(t.constraints.id, id)).run();
  }

  deleteConstraintsBySource(groupId: string, userId: string, sourceMessageId: string) {
    this.db
      .delete(t.constraints)
      .where(
        and(
          eq(t.constraints.groupId, groupId),
          eq(t.constraints.userId, userId),
          eq(t.constraints.sourceMessageId, sourceMessageId),
        ),
      )
      .run();
  }

  /** Drop a user's inferred (unconfirmed) constraints in a group; vote-derived ones stay. */
  deleteInferredConstraints(groupId: string, userId: string) {
    this.db
      .delete(t.constraints)
      .where(
        and(
          eq(t.constraints.groupId, groupId),
          eq(t.constraints.userId, userId),
          eq(t.constraints.confirmed, false),
        ),
      )
      .run();
  }

  /** Ending a listening session with /cancel: drop what was inferred from the chat since it started (votes stay). */
  deleteInferredConstraintsSince(groupId: string, since: string): number {
    return this.db
      .delete(t.constraints)
      .where(and(eq(t.constraints.groupId, groupId), eq(t.constraints.confirmed, false), gte(t.constraints.createdAt, since)))
      .run().changes;
  }

  /** A new listening session starts from a clean slate: drop the group's inferred notes (vote-derived ones stay). */
  deleteGroupInferredConstraints(groupId: string): number {
    return this.db
      .delete(t.constraints)
      .where(and(eq(t.constraints.groupId, groupId), eq(t.constraints.confirmed, false)))
      .run().changes;
  }

  listConstraints(groupId: string, userId?: string): Constraint[] {
    const where = userId
      ? and(eq(t.constraints.groupId, groupId), eq(t.constraints.userId, userId))
      : eq(t.constraints.groupId, groupId);
    return this.db
      .select()
      .from(t.constraints)
      .where(where)
      .all()
      .map(toConstraint)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  deleteExpiredConstraints(now: string): number {
    const res = this.db.delete(t.constraints).where(lt(t.constraints.expiresAt, now)).run();
    return res.changes;
  }

  // ---------- plans / slots / votes ----------
  createPlan(p: {
    groupId: string;
    organizerId: string;
    request: PlanRequest;
    deadline: string;
    now: string;
    intentMsgCount: number;
  }): Plan {
    const id = shortId(4);
    this.db
      .insert(t.plans)
      .values({
        id,
        groupId: p.groupId,
        organizerId: p.organizerId,
        requestJson: JSON.stringify(p.request),
        status: "voting",
        round: 1,
        deadline: p.deadline,
        createdAt: p.now,
        roundStartedAt: p.now,
        intentMsgCount: p.intentMsgCount,
      })
      .run();
    return this.getPlan(id)!;
  }

  getPlan(id: string): Plan | null {
    const row = this.db.select().from(t.plans).where(eq(t.plans.id, id)).get();
    return row ? toPlan(row) : null;
  }

  updatePlan(
    id: string,
    patch: Partial<{
      request: PlanRequest;
      status: PlanStatus;
      round: number;
      deadline: string;
      roundStartedAt: string;
      voteMsgRef: string | null;
      lockedSlotId: number | null;
      flags: PlanFlags;
    }>,
  ) {
    const { request, flags, ...rest } = patch;
    this.db
      .update(t.plans)
      .set({
        ...rest,
        ...(request ? { requestJson: JSON.stringify(request) } : {}),
        ...(flags ? { flagsJson: JSON.stringify(flags) } : {}),
      })
      .where(eq(t.plans.id, id))
      .run();
  }

  /** The open vote, if any ("awaiting_organizer" is a legacy v1 status, still open until decided). */
  activePlan(groupId: string): Plan | null {
    const row = this.db
      .select()
      .from(t.plans)
      .where(and(eq(t.plans.groupId, groupId), inArray(t.plans.status, ["voting", "awaiting_organizer", "confirming"])))
      .orderBy(desc(t.plans.createdAt))
      .get();
    return row ? toPlan(row) : null;
  }

  latestPlan(groupId: string): Plan | null {
    const row = this.db
      .select()
      .from(t.plans)
      .where(eq(t.plans.groupId, groupId))
      .orderBy(desc(t.plans.createdAt))
      .get();
    return row ? toPlan(row) : null;
  }

  listPlans(groupId?: string): Plan[] {
    const q = this.db.select().from(t.plans);
    const rows = groupId ? q.where(eq(t.plans.groupId, groupId)).all() : q.all();
    return rows.map(toPlan);
  }

  listOpenPlans(): Plan[] {
    return this.db
      .select()
      .from(t.plans)
      .where(inArray(t.plans.status, ["voting", "awaiting_organizer", "confirming", "locked"]))
      .all()
      .map(toPlan);
  }

  insertSlots(planId: string, round: number, items: Omit<Slot, "id" | "planId" | "round">[]): Slot[] {
    for (const s of items) {
      this.db.insert(t.slots).values({ planId, round, ...s }).run();
    }
    return this.listSlots(planId, round);
  }

  listSlots(planId: string, round?: number): Slot[] {
    const where =
      round === undefined
        ? eq(t.slots.planId, planId)
        : and(eq(t.slots.planId, planId), eq(t.slots.round, round));
    return this.db
      .select()
      .from(t.slots)
      .where(where)
      .all()
      .sort((a, b) => a.round - b.round || a.idx - b.idx);
  }

  updateSlot(id: number, patch: Partial<Pick<Slot, "start" | "end" | "score" | "label">>) {
    if (Object.keys(patch).length) this.db.update(t.slots).set(patch).where(eq(t.slots.id, id)).run();
  }

  /** Removes one option and its votes (an option the chat ruled out). */
  deleteSlot(id: number) {
    this.db.delete(t.votes).where(eq(t.votes.slotId, id)).run();
    this.db.delete(t.slots).where(eq(t.slots.id, id)).run();
  }

  getSlot(id: number): Slot | null {
    return this.db.select().from(t.slots).where(eq(t.slots.id, id)).get() ?? null;
  }

  upsertVote(slotId: number, userId: string, value: VoteValue, now: string) {
    this.db
      .insert(t.votes)
      .values({ slotId, userId, value, updatedAt: now })
      .onConflictDoUpdate({ target: [t.votes.slotId, t.votes.userId], set: { value, updatedAt: now } })
      .run();
  }

  deleteVote(slotId: number, userId: string) {
    this.db.delete(t.votes).where(and(eq(t.votes.slotId, slotId), eq(t.votes.userId, userId))).run();
  }

  /** Replaces a round's options (organizer adjust before any votes). */
  deleteSlots(planId: string, round: number) {
    const ids = this.listSlots(planId, round).map((s) => s.id);
    if (ids.length) this.db.delete(t.votes).where(inArray(t.votes.slotId, ids)).run();
    this.db.delete(t.slots).where(and(eq(t.slots.planId, planId), eq(t.slots.round, round))).run();
  }

  getVote(slotId: number, userId: string): Vote | null {
    return (
      (this.db
        .select()
        .from(t.votes)
        .where(and(eq(t.votes.slotId, slotId), eq(t.votes.userId, userId)))
        .get() as Vote | undefined) ?? null
    );
  }

  listVotes(slotIds: number[]): Vote[] {
    if (slotIds.length === 0) return [];
    return this.db.select().from(t.votes).where(inArray(t.votes.slotId, slotIds)).all() as Vote[];
  }

  // ---------- events ----------
  logEvent(groupId: string | null, type: string, ts: string, payload: Record<string, unknown> = {}) {
    this.db.insert(t.events).values({ groupId, type, ts, payloadJson: JSON.stringify(payload) }).run();
  }

  listEvents(groupId?: string): MetricEvent[] {
    const q = this.db.select().from(t.events);
    const rows = groupId ? q.where(eq(t.events.groupId, groupId)).all() : q.all();
    return rows.map((r) => ({
      id: r.id,
      groupId: r.groupId,
      type: r.type,
      ts: r.ts,
      payload: JSON.parse(r.payloadJson) as Record<string, unknown>,
    }));
  }
}

// ---------- row mappers ----------
function toGroup(r: typeof t.groups.$inferSelect): Group {
  return {
    id: r.id,
    title: r.title,
    tz: r.tz,
    enabled: r.enabled,
    settings: { ...DEFAULT_SETTINGS, ...(JSON.parse(r.settingsJson) as Partial<GroupSettings>) },
    msgCount: r.msgCount,
    lastIntentPromptAt: r.lastIntentPromptAt,
    listen: r.listenJson ? (JSON.parse(r.listenJson) as ListenSession) : null,
    createdAt: r.createdAt,
  };
}

function toMember(r: typeof t.members.$inferSelect): Member {
  return {
    groupId: r.groupId,
    userId: r.userId,
    displayName: r.displayName,
    username: r.username,
    optedOut: r.optedOut,
    removed: r.removed,
    lastSeen: r.lastSeen,
  };
}

function toConstraint(r: typeof t.constraints.$inferSelect): Constraint {
  return {
    id: r.id,
    groupId: r.groupId,
    userId: r.userId,
    kind: r.kind,
    start: r.start,
    end: r.end,
    recurrence: r.recurrence ? JSON.parse(r.recurrence) : null,
    confidence: r.confidence,
    confirmed: r.confirmed,
    sourceMessageId: r.sourceMessageId,
    expiresAt: r.expiresAt,
    createdAt: r.createdAt,
  };
}

function toPlan(r: typeof t.plans.$inferSelect): Plan {
  return {
    id: r.id,
    groupId: r.groupId,
    organizerId: r.organizerId,
    request: JSON.parse(r.requestJson) as PlanRequest,
    status: r.status,
    round: r.round,
    deadline: r.deadline,
    createdAt: r.createdAt,
    roundStartedAt: r.roundStartedAt,
    voteMsgRef: r.voteMsgRef,
    lockedSlotId: r.lockedSlotId,
    intentMsgCount: r.intentMsgCount,
    flags: JSON.parse(r.flagsJson) as PlanFlags,
  };
}
