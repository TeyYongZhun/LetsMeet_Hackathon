/**
 * In-memory rolling buffer of raw group messages: the ONLY place message text lives.
 * Bounded to the last 200 messages or 72 hours per group, whichever is smaller.
 * Never persisted, never logged.
 */
export interface BufferedMessage {
  groupId: string;
  messageId: string;
  userId: string;
  text: string;
  /** ISO UTC send time. */
  at: string;
}

export const BUFFER_MAX_MESSAGES = 200;
export const BUFFER_MAX_AGE_MS = 72 * 60 * 60 * 1000;

export class RollingBuffer {
  private readonly byGroup = new Map<string, BufferedMessage[]>();

  constructor(
    private readonly maxMessages = BUFFER_MAX_MESSAGES,
    private readonly maxAgeMs = BUFFER_MAX_AGE_MS,
  ) {}

  push(msg: BufferedMessage, now: Date): void {
    const list = this.byGroup.get(msg.groupId) ?? [];
    list.push(msg);
    this.byGroup.set(msg.groupId, list);
    this.prune(msg.groupId, now);
  }

  prune(groupId: string, now: Date): void {
    const list = this.byGroup.get(groupId);
    if (!list) return;
    const cutoff = now.getTime() - this.maxAgeMs;
    let kept = list.filter((m) => new Date(m.at).getTime() >= cutoff);
    if (kept.length > this.maxMessages) kept = kept.slice(kept.length - this.maxMessages);
    this.byGroup.set(groupId, kept);
  }

  pruneAll(now: Date): void {
    for (const g of this.byGroup.keys()) this.prune(g, now);
  }

  list(groupId: string): readonly BufferedMessage[] {
    return this.byGroup.get(groupId) ?? [];
  }

  get(groupId: string, messageId: string): BufferedMessage | undefined {
    return this.list(groupId).find((m) => m.messageId === messageId);
  }

  /** Up to `n` messages immediately before `messageId` (for context). */
  before(groupId: string, messageId: string, n: number): BufferedMessage[] {
    const list = this.list(groupId);
    const i = list.findIndex((m) => m.messageId === messageId);
    if (i <= 0) return [];
    return list.slice(Math.max(0, i - n), i);
  }

  purgeUser(userId: string, groupId?: string): void {
    for (const [g, list] of this.byGroup) {
      if (groupId && g !== groupId) continue;
      this.byGroup.set(
        g,
        list.filter((m) => m.userId !== userId),
      );
    }
  }

  clear(groupId?: string): void {
    if (groupId) this.byGroup.delete(groupId);
    else this.byGroup.clear();
  }

  stats(groupId: string, now: Date): { count: number; oldestAgeMs: number | null } {
    const list = this.list(groupId);
    return {
      count: list.length,
      oldestAgeMs: list.length ? now.getTime() - new Date(list[0]!.at).getTime() : null,
    };
  }

  /** All texts currently in memory (used only by the privacy scan that proves none hit disk). */
  allTexts(): string[] {
    return [...this.byGroup.values()].flat().map((m) => m.text);
  }
}
