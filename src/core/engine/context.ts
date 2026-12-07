import type { Clock } from "../../clock";
import type { Logger } from "../../log";
import type { LLMClient } from "../../llm/types";
import type { Store } from "../../store/store";
import { RollingBuffer } from "../buffer";
import { ExtractionPipeline } from "../pipeline";
import type { ChatPlatform, MessageRef, RichMessage } from "../platform";
import { cantReadMessage, voteMessage, type Person, type SlotTally, type VoteView } from "../render";
import { noTrace, type TraceSink } from "../trace";
import type { Group, Member, Plan, Slot } from "../types";
import { quorumFor, tallyVotes, voterCount } from "../voting";
import { chatCountsFor, chatLabelFor, sessionConstraints } from "../slots";
import { DAY, HOUR } from "../../clock";

export interface EngineDeps {
  store: Store;
  platform: ChatPlatform;
  /** A getter so the LLM can be swapped at runtime (Demo Studio toggle). */
  llm: () => LLMClient;
  clock: Clock;
  log: Logger;
  trace?: TraceSink;
  defaultTz: string;
  batchSize?: number;
  quietMs?: number;
  /** Ask the organizer for a final yes/no before a winning time locks. Default false. */
  confirmBeforeLock?: boolean;
  /**
   * "always" (default): once enabled, read the group continuously and offer to plan on hangout talk.
   * "session": read nothing until someone tags the bot, then read until /plan, /cancel or 24h.
   */
  listenMode?: ListenMode;
}

export type ListenMode = "always" | "session";

export const ROSTER_WINDOW_MS = 30 * DAY;

export function refToString(ref: MessageRef): string {
  return `${ref.chatId}|${ref.messageId}`;
}

export function parseRef(s: string | null | undefined): MessageRef | null {
  if (!s) return null;
  const i = s.lastIndexOf("|");
  return i > 0 ? { chatId: s.slice(0, i), messageId: s.slice(i + 1) } : null;
}

/** Shared state + helpers for the engine's flows. */
export class EngineCtx {
  readonly store: Store;
  readonly platform: ChatPlatform;
  readonly clock: Clock;
  readonly log: Logger;
  readonly trace: TraceSink;
  readonly buffer = new RollingBuffer();
  readonly pipeline: ExtractionPipeline;
  readonly defaultTz: string;
  private readonly llmGetter: () => LLMClient;
  private readonly cantReadWarnedAt = new Map<string, number>();
  readonly confirmBeforeLock: boolean;
  readonly listenMode: ListenMode;

  constructor(deps: EngineDeps) {
    this.store = deps.store;
    this.listenMode = deps.listenMode ?? "always";
    this.platform = deps.platform;
    this.confirmBeforeLock = deps.confirmBeforeLock ?? false;
    this.clock = deps.clock;
    this.log = deps.log;
    this.trace = deps.trace ?? noTrace;
    this.defaultTz = deps.defaultTz;
    this.llmGetter = deps.llm;
    this.pipeline = new ExtractionPipeline({
      store: this.store,
      llm: deps.llm,
      buffer: this.buffer,
      clock: this.clock,
      log: this.log,
      trace: (e) => this.trace(e),
      batchSize: deps.batchSize,
      quietMs: deps.quietMs,
    });
  }

  /** Session mode: the bot only reads the chat between a tag and /plan. */
  get session(): boolean {
    return this.listenMode === "session";
  }

  get llm(): LLMClient {
    return this.llmGetter();
  }

  now(): Date {
    return this.clock.now();
  }

  nowIso(): string {
    return this.clock.now().toISOString();
  }

  group(id: string): Group | null {
    return this.store.getGroup(id);
  }

  /** Roster = members seen in the last 30 days (plus voters, who are upserted on vote), minus removed. */
  roster(groupId: string): Member[] {
    const cutoff = this.now().getTime() - ROSTER_WINDOW_MS;
    return this.store
      .listMembers(groupId)
      .filter((m) => !m.removed && new Date(m.lastSeen).getTime() >= cutoff);
  }

  person(groupId: string, userId: string): Person {
    const m = this.store.getMember(groupId, userId);
    return { userId, name: m?.displayName ?? "Someone" };
  }

  groupTitle(groupId: string): string {
    return this.group(groupId)?.title ?? "your group";
  }

  tallies(plan: Plan): SlotTally[] {
    const slots = this.store.listSlots(plan.id, plan.round);
    const votes = this.store.listVotes(slots.map((s) => s.id));
    return tallyVotes(slots, votes, (u) => this.person(plan.groupId, u));
  }

  /** Lock threshold. Uses the roster size frozen when the round started, so it can't drift mid-vote. */
  quorum(plan: Plan): number {
    const group = this.group(plan.groupId)!;
    const size = plan.flags.rosterAtStart ?? this.roster(plan.groupId).length;
    return quorumFor(plan.request, size, group.settings.quorumPct);
  }

  /** User ids who voted (anything, including "None work") in the current round. */
  voters(plan: Plan): Set<string> {
    const slots = this.store.listSlots(plan.id, plan.round);
    return new Set(this.store.listVotes(slots.map((s) => s.id)).map((v) => v.userId));
  }

  voteView(plan: Plan, closed?: VoteView["closed"]): VoteView {
    const group = this.group(plan.groupId)!;
    const roster = this.roster(plan.groupId);
    const slots = this.store.listSlots(plan.id, plan.round);
    const votes = this.store.listVotes(slots.map((s) => s.id));
    let tallies = tallyVotes(slots, votes, (u) => this.person(plan.groupId, u));
    if (plan.request.fromChat && plan.round === 1) {
      // Keep "who can" in step with the votes: a tap counts as "can" for that time.
      const nowIso = this.nowIso();
      const inputs = {
        members: roster.map((m) => ({ userId: m.userId, optedOut: m.optedOut })),
        constraints: sessionConstraints(plan.request, this.store.listConstraints(plan.groupId).filter((c) => c.expiresAt > nowIso)),
        request: plan.request,
        settings: group.settings,
        tz: group.tz,
        now: this.now(),
      };
      tallies = tallies.map((t) => {
        const yes = new Set(t.yes.map((p) => p.userId));
        return { ...t, slot: { ...t.slot, label: chatLabelFor(chatCountsFor(inputs, t.slot.start, t.slot.end, yes)) } };
      });
    }
    return {
      plan,
      tz: group.tz,
      tallies,
      quorum: this.quorum(plan),
      rosterSize: roster.length,
      voted: voterCount(votes),
      must: plan.request.mustAttend.map((u) => this.person(plan.groupId, u)),
      organizer: this.person(plan.groupId, plan.organizerId),
      closed,
    };
  }

  async renderVote(plan: Plan, closed?: VoteView["closed"]): Promise<void> {
    const ref = parseRef(plan.voteMsgRef);
    if (!ref) return;
    await this.platform.edit(ref, voteMessage(this.voteView(plan, closed)));
  }

  /**
   * Posts the vote card again as the newest message and removes the old one, so after a change
   * ("add Sat 3pm", "start 7pm") the up-to-date card sits at the bottom of the chat.
   */
  async repostVote(plan: Plan): Promise<void> {
    const old = parseRef(plan.voteMsgRef);
    const ref = await this.say(plan.groupId, voteMessage(this.voteView(plan)));
    this.store.updatePlan(plan.id, { voteMsgRef: refToString(ref) });
    if (!old) return;
    const gone = this.platform.delete ? await this.platform.delete(old) : false;
    if (!gone) await this.platform.edit(old, { kind: "info", text: "⬇️ This vote was updated. See the newest card below." });
  }

  async pin(ref: MessageRef | null): Promise<void> {
    if (ref && this.platform.pin) await this.platform.pin(ref);
  }

  async unpin(ref: MessageRef | null): Promise<void> {
    if (ref && this.platform.unpin) await this.platform.unpin(ref);
  }

  async say(groupId: string, msg: RichMessage): Promise<MessageRef> {
    return this.platform.sendGroup(groupId, msg);
  }

  /** Tells the group when the platform isn't delivering its messages (at most every 6h unless forced). */
  async warnIfCantRead(groupId: string, force = false): Promise<void> {
    if (!this.platform.canReadMessages) return;
    const last = this.cantReadWarnedAt.get(groupId);
    if (!force && last !== undefined && this.now().getTime() - last < 6 * HOUR) return;
    if (await this.platform.canReadMessages(groupId)) return;
    this.cantReadWarnedAt.set(groupId, this.now().getTime());
    this.log.warn("platform.cant_read_messages", { groupId });
    await this.say(groupId, cantReadMessage());
  }

  /**
   * Records that a person can't make a slot: an explicit, confirmed busy block (it steers the next
   * round away from that time). Skipped for opted-out members, whose availability isn't stored.
   */
  markCant(groupId: string, userId: string, slot: Slot, optedOut: boolean) {
    const source = `vote:${slot.id}`;
    this.store.deleteConstraintsBySource(groupId, userId, source);
    if (optedOut) return;
    const now = this.nowIso();
    this.store.insertConstraint(
      {
        groupId,
        userId,
        kind: "busy",
        start: slot.start,
        end: slot.end,
        recurrence: null,
        confidence: 1,
        confirmed: true,
        sourceMessageId: source,
        expiresAt: new Date(Math.min(Date.parse(slot.end) + 24 * HOUR, Date.parse(now) + 14 * DAY)).toISOString(),
      },
      now,
    );
  }

  /** Undoes markCant. */
  unmarkCant(groupId: string, userId: string, slot: Slot) {
    this.store.deleteConstraintsBySource(groupId, userId, `vote:${slot.id}`);
  }

  event(groupId: string | null, type: string, payload: Record<string, unknown> = {}) {
    this.store.logEvent(groupId, type, this.nowIso(), payload);
  }
}
