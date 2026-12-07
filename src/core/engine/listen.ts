/**
 * Listening sessions (LISTEN_MODE=session). The bot reads nothing in the group until someone
 * tags it. From then on it reads the chat, until one of these happens:
 *   - someone plans (/plan, "@bot plan", or the Plan now button): it stops reading and posts the
 *     times people mentioned;
 *   - someone stops it (/cancel, "@bot stop", or the Stop button): it stops reading and deletes
 *     what it inferred during the session;
 *   - 24h pass without a plan: it stops reading and says so.
 * When a session ends, the in-memory messages are dropped straight away.
 */
import { DAY } from "../../clock";
import type { MessageRef } from "../platform";
import { listenCancelled, listenEnded, listeningMessage, listenTimedOut, type ListenEnd } from "../render";
import type { Group } from "../types";
import { EngineCtx, parseRef, refToString } from "./context";

export const LISTEN_MS = DAY;

interface Who {
  userId: string;
  displayName: string;
  username?: string | null;
}

export class ListenFlow {
  constructor(private readonly ctx: EngineCtx) {}

  active(group: Group | null): boolean {
    return Boolean(group?.listen && group.listen.until > this.ctx.nowIso());
  }

  /** Starts a session. Returns false (after telling the group why) when one can't start. */
  async start(groupId: string, who: Who): Promise<boolean> {
    const { ctx } = this;
    const group = ctx.group(groupId);
    if (!group) return false;
    if (this.active(group)) {
      await this.repost(groupId);
      return false;
    }
    if (ctx.store.activePlan(groupId)) {
      await ctx.say(groupId, { kind: "info", text: "🗳 There's already a vote going. Scroll up to vote!" });
      return false;
    }
    const now = ctx.nowIso();
    ctx.store.upsertMember(groupId, who.userId, who.displayName, who.username, now);
    // Start clean: nothing said before the tag stays in memory, and notes inferred in earlier
    // sessions are dropped, so the options come only from this conversation. (Merging a repeat
    // of an old note into it would otherwise hide that it was said again.)
    ctx.pipeline.clear(groupId);
    ctx.buffer.clear(groupId);
    ctx.store.deleteGroupInferredConstraints(groupId);
    const until = new Date(ctx.now().getTime() + LISTEN_MS).toISOString();
    const listen = { since: now, until, by: who.userId, msgRef: null };
    ctx.store.updateGroup(groupId, { listen });
    const ref = await ctx.say(groupId, listeningMessage({ userId: who.userId, name: who.displayName }, until, group.tz));
    ctx.store.updateGroup(groupId, { listen: { ...listen, msgRef: refToString(ref) } });
    ctx.event(groupId, "listen_started");
    ctx.trace({ type: "engine", groupId, step: "listen_started", detail: "reading the chat until /plan, /cancel or 24h" });
    await ctx.warnIfCantRead(groupId, true);
    return true;
  }

  /**
   * A tag (or /listen) while already listening: posts the "I'm listening" card again as the newest
   * message, with its Plan now / Stop buttons, and removes the old one. The session itself goes on
   * unchanged: same starter, same end time, nothing heard so far is lost.
   */
  async repost(groupId: string): Promise<void> {
    const { ctx } = this;
    const group = ctx.group(groupId);
    if (!group?.listen || !this.active(group)) return;
    const { listen } = group;
    const old = parseRef(listen.msgRef);
    const ref = await ctx.say(groupId, listeningMessage(ctx.person(groupId, listen.by), listen.until, group.tz));
    ctx.store.updateGroup(groupId, { listen: { ...listen, msgRef: refToString(ref) } });
    if (!old) return;
    const gone = ctx.platform.delete ? await ctx.platform.delete(old) : false;
    if (!gone) await ctx.platform.edit(old, { kind: "listen", text: "⬇️ Still listening. See the newest message below." });
  }

  /** Ends the session: stops reading and drops the buffered messages. "cancel" also forgets what was inferred. */
  async stop(groupId: string, why: ListenEnd, by?: Who): Promise<void> {
    const { ctx } = this;
    const group = ctx.group(groupId);
    if (!group?.listen) return;
    const { listen } = group;
    ctx.store.updateGroup(groupId, { listen: null });
    ctx.pipeline.clear(groupId);
    ctx.buffer.clear(groupId);
    const forgot = why === "cancel" ? ctx.store.deleteInferredConstraintsSince(groupId, listen.since) : 0;
    const ref: MessageRef | null = parseRef(listen.msgRef);
    if (ref) await ctx.platform.edit(ref, listenEnded(why, by?.displayName));
    if (why === "cancel") await ctx.say(groupId, listenCancelled());
    if (why === "timeout") await ctx.say(groupId, listenTimedOut());
    ctx.event(groupId, "listen_stopped", { why });
    ctx.trace({ type: "engine", groupId, step: "listen_stopped", detail: why === "cancel" ? `stopped · forgot ${forgot} note(s)` : `stopped (${why})` });
  }

  /** Ends sessions that ran out of time. */
  async tick(): Promise<void> {
    const now = this.ctx.nowIso();
    for (const g of this.ctx.store.listGroups()) {
      if (g.listen && g.listen.until <= now) await this.stop(g.id, "timeout");
    }
  }
}
