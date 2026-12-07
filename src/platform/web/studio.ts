/**
 * Demo Studio session: drives the real engine through an in-memory chat platform with five
 * personas, collects trace events, and builds UI snapshots (chats, brain, heatmap, privacy).
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DateTime } from "luxon";
import { DemoClock, HOUR } from "../../clock";
import { describeConstraint } from "../../core/describe";
import { computeStats } from "../../core/metrics";
import { buildRequest, RANGE_LABEL } from "../../core/request";
import { voteTimers, preEventAt } from "../../core/schedule";
import { pickTop, scoreGrid } from "../../core/slots";
import type { TraceEvent } from "../../core/trace";
import { BUFFER_MAX_AGE_MS, BUFFER_MAX_MESSAGES } from "../../core/buffer";
import { durationLabel, letter } from "../../core/render";
import { AnthropicLLM } from "../../llm/anthropic";
import { hasAnthropicCredentials } from "../../llm/factory";
import { HeuristicLLM } from "../../llm/heuristic";
import { GullibleLLM } from "../../llm/gullible";
import type { LLMClient } from "../../llm/types";
import type { Logger } from "../../log";
import { Session, type Persona } from "../../sim/session";
import type { StoredMessage } from "../memory/memory";
import type {
  ChatMsg,
  ClientAction,
  LlmMode,
  HeatmapView,
  PersonaView,
  PlanView,
  StudioSnapshot,
  TableView,
  TimerView,
  TraceView,
} from "./protocol";

export const STUDIO_TZ = "Asia/Singapore";

export const STUDIO_PERSONAS: (Persona & { color: string; emoji: string })[] = [
  { id: "ana", name: "Ana", username: "ana", admin: true, color: "#338ced", emoji: "👩🏻‍🎤" },
  { id: "ben", name: "Ben", username: "benny", color: "#e76624", emoji: "🧔🏽" },
  { id: "chloe", name: "Chloe", username: "chloe", color: "#00a888", emoji: "👩🏼‍✈️" },
  { id: "dev", name: "Dev", username: "devr", color: "#d28e05", emoji: "👨🏾‍🍳" },
  { id: "maya", name: "Maya", username: "maya", color: "#e24d8b", emoji: "👩🏻‍🎓" },
];

/** Next Wednesday 10:00 in Singapore, so "this weekend" is always in the future. */
export function studioStart(now = new Date()): Date {
  let d = DateTime.fromJSDate(now).setZone(STUDIO_TZ).startOf("day").plus({ days: 1 });
  while (d.weekday !== 3) d = d.plus({ days: 1 });
  return d.set({ hour: 10 }).toJSDate();
}

export class DemoStudio {
  session!: Session;
  clock!: DemoClock;
  private traces: TraceView[] = [];
  private seq = 0;
  private toasts: { id: number; persona: string; text: string }[] = [];
  private toastSeq = 0;
  private mode: LlmMode = "heuristic";
  private readonly heuristic = new HeuristicLLM();
  private readonly gullible = new GullibleLLM(this.heuristic);
  private anthropic: LLMClient | null = null;
  private dbPath = "";
  private onChange: () => void = () => {};

  constructor(
    private readonly log: Logger,
    private readonly model: string,
  ) {
    this.reset();
  }

  setListener(fn: () => void) {
    this.onChange = fn;
  }

  get llm(): LLMClient {
    if (this.mode === "anthropic") {
      this.anthropic ??= new AnthropicLLM(this.model);
      return this.anthropic;
    }
    if (this.mode === "gullible") return this.gullible;
    return this.heuristic;
  }

  reset() {
    if (this.session) {
      this.session.close();
      this.cleanupDb();
    }
    this.traces = [];
    this.toasts = [];
    this.clock = new DemoClock(studioStart());
    // A real file on disk, so the privacy scan can prove no message text reaches it.
    this.dbPath = join(tmpdir(), `slotbot-studio-${process.pid}-${Date.now()}.db`);
    this.session = new Session({
      groupId: "web:weekend-crew",
      title: "🌴 Weekend Crew",
      tz: STUDIO_TZ,
      personas: STUDIO_PERSONAS,
      llm: () => this.llm,
      clock: this.clock,
      dbPath: this.dbPath,
      log: this.log,
      userPrefix: "web",
      trace: (e) => this.onTrace(e),
    });
    this.session.platform.onChange(() => this.onChange());
    void this.session.addBot().then(() => this.onChange());
  }

  cleanupDb() {
    for (const f of [this.dbPath, `${this.dbPath}-wal`, `${this.dbPath}-shm`]) {
      try {
        if (f && existsSync(f)) rmSync(f);
      } catch {
        /* locked on Windows until closed */
      }
    }
  }

  private onTrace(e: TraceEvent) {
    const messageId = "messageId" in e ? (e.messageId ?? null) : null;
    let persona: string | null = null;
    let text: string | undefined;
    if (messageId) {
      const m = this.session?.platform.messages(this.session.groupId).find((x) => x.id === messageId);
      if (m) {
        persona = this.session.personaByUid(m.from)?.id ?? null;
        text = m.text;
      }
    }
    const data: Record<string, unknown> = { ...e };
    if (e.type === "constraint_kept") {
      data.persona = this.session.personaByUid(e.constraint.userId)?.id;
      data.constraint = undefined;
      data.confidence = e.constraint.confidence;
      data.kind = e.constraint.kind;
    }
    this.traces.push({ seq: ++this.seq, at: this.clock.now().toISOString(), type: e.type, messageId, persona, text, data });
    if (this.traces.length > 250) this.traces.splice(0, this.traces.length - 250);
    this.onChange();
  }

  private toast(persona: string, text?: string) {
    if (!text) return;
    this.toasts.push({ id: ++this.toastSeq, persona, text });
    if (this.toasts.length > 8) this.toasts.shift();
  }

  async act(a: ClientAction): Promise<void> {
    const s = this.session;
    switch (a.t) {
      case "say":
        if (a.text.trim()) await s.say(a.persona, a.text.trim().slice(0, 500));
        break;
      case "tap": {
        const msg = s.platform.messages(a.chatId).find((m) => m.id === a.messageId);
        if (msg) this.toast(a.persona, (await s.tap(a.persona, msg, a.data)).toast);
        break;
      }
      case "travel":
        await this.travel(Math.max(0, Math.min(a.ms, 30 * 24 * HOUR)));
        break;
      case "travelTo": {
        const t = this.timers().find((x) => x.key === a.key);
        if (t) await this.travel(Date.parse(t.at) - this.clock.now().getTime() + 1000);
        break;
      }
      case "flush":
        await s.flush();
        break;
      case "reset":
        this.reset();
        break;
      case "llm":
        this.mode = a.mode === "anthropic" ? (hasAnthropicCredentials() ? "anthropic" : "heuristic") : a.mode === "gullible" ? "gullible" : "heuristic";
        break;
    }
    this.onChange();
  }

  private async travel(ms: number) {
    let left = ms;
    while (left > 0) {
      const step = Math.min(left, 20 * 60_000);
      this.clock.advance(step);
      left -= step;
      await this.session.tick();
    }
  }

  async tick() {
    await this.session.tick();
  }

  timers(): TimerView[] {
    const s = this.session;
    const plan = s.store.latestPlan(s.groupId);
    const now = this.clock.now().toISOString();
    const out: TimerView[] = [];
    const info = s.engine.ctx.pipeline.pendingInfo(s.groupId);
    if (info.flushAt) out.push({ key: "flush", label: "Batch flush", at: info.flushAt });
    if (plan && (plan.status === "voting" || plan.status === "awaiting_organizer")) {
      const t = voteTimers(plan);
      if (!plan.flags.reminded) out.push({ key: "reminder", label: "Vote reminder", at: t.reminder });
      if (!plan.flags.deadlineHandled) out.push({ key: "deadline", label: "Voting deadline", at: t.deadline });
    }
    if (plan?.status === "locked" && plan.lockedSlotId) {
      const slot = s.store.getSlot(plan.lockedSlotId);
      if (slot) {
        if (!plan.flags.preEventReminded) out.push({ key: "pre", label: "24h-before reminder", at: preEventAt(slot.start) });
        out.push({ key: "event", label: "The hangout", at: slot.start });
      }
    }
    return out.filter((t) => t.at > now || t.key === "flush").sort((a, b) => a.at.localeCompare(b.at));
  }

  // ---------- snapshot ----------

  private personaViews(): PersonaView[] {
    const s = this.session;
    return STUDIO_PERSONAS.map((p) => ({
      id: p.id,
      uid: s.uid(p.id),
      name: p.name,
      username: p.username,
      admin: Boolean(p.admin),
      optedOut: s.store.getMember(s.groupId, s.uid(p.id))?.optedOut ?? false,
      color: p.color,
      emoji: p.emoji,
    }));
  }

  private chatMsg(m: StoredMessage): ChatMsg {
    const persona = this.session.personaByUid(m.from);
    return {
      id: m.id,
      chatId: m.chatId,
      from: m.from === "bot" ? "bot" : (persona?.id ?? m.from),
      fromName: m.from === "bot" ? "LetsMeet" : (persona?.name ?? m.from),
      text: m.text,
      buttons: m.buttons,
      kind: m.kind,
      meta: m.meta,
      at: m.at,
      edits: m.edits,
      file: m.file ? { url: `/files/${m.file.id}`, filename: m.file.filename, size: m.file.size } : undefined,
    };
  }

  private heatmap(): HeatmapView | null {
    const s = this.session;
    const group = s.store.getGroup(s.groupId);
    if (!group) return null;
    const plan = s.store.latestPlan(s.groupId);
    const now = this.clock.now();
    const request = plan ? plan.request : buildRequest("this_weekend", now, group.tz, group.settings);
    const roster = s.engine.ctx.roster(s.groupId);
    const members = roster.length
      ? roster.map((m) => ({ userId: m.userId, optedOut: m.optedOut }))
      : STUDIO_PERSONAS.map((p) => ({ userId: s.uid(p.id), optedOut: false }));
    const nowIso = now.toISOString();
    const inputs = {
      members,
      constraints: s.store.listConstraints(s.groupId).filter((c) => c.expiresAt > nowIso),
      request,
      settings: group.settings,
      tz: group.tz,
      now,
    };
    const grid = scoreGrid(inputs);
    const days = [...new Set(grid.map((g) => g.dayKey))].map((key) => ({
      key,
      label: DateTime.fromISO(key, { zone: group.tz }).toFormat("ccc d"),
    }));
    const times = [...new Set(grid.map((g) => g.localStart))].sort();
    let picks: HeatmapView["picks"];
    if (plan) {
      picks = s.store.listSlots(plan.id, plan.round).map((sl) => {
        const g = grid.find((x) => x.start === sl.start);
        const local = DateTime.fromISO(sl.start).setZone(group.tz);
        return { letter: letter(sl.idx), day: g?.dayKey ?? local.toISODate()!, time: g?.localStart ?? local.toFormat("HH:mm"), label: sl.label };
      });
    } else {
      picks = pickTop(grid).map((p) => ({ letter: p.letter, day: p.dayKey, time: p.localStart, label: p.label }));
    }
    const nameOf = (uid: string) => s.personaByUid(uid);
    return {
      label: `${request.rangeHint ? RANGE_LABEL[request.rangeHint] : "next 2 weeks"} · ${durationLabel(request.durationMin)} slots`,
      durationMin: request.durationMin,
      days,
      times,
      cells: grid.map((g) => ({
        day: g.dayKey,
        time: g.localStart,
        start: g.start,
        end: g.end,
        expected: g.expected,
        free: g.freeCount,
        total: g.total,
        hardFail: g.hardFail,
        people: g.people.map((p) => ({ persona: nameOf(p.userId)?.id ?? p.userId, name: nameOf(p.userId)?.name ?? "?", p: p.p, reason: p.reason })),
      })),
      picks,
      source: plan ? "plan" : "preview",
    };
  }

  private planView(): PlanView | null {
    const s = this.session;
    const plan = s.store.latestPlan(s.groupId);
    if (!plan) return null;
    const view = s.engine.ctx.voteView(plan);
    const slots = view.tallies.map((t) => t.slot);
    const noneBy = slots.length
      ? STUDIO_PERSONAS.filter((p) => slots.every((sl) => s.store.getVote(sl.id, s.uid(p.id))?.value === "cant")).map((p) => p.id)
      : [];
    return {
      id: plan.id,
      status: plan.status,
      round: plan.round,
      deadline: plan.deadline,
      createdAt: plan.createdAt,
      organizer: view.organizer.name,
      quorum: view.quorum,
      rosterSize: view.rosterSize,
      voted: view.voted,
      must: view.must.map((m) => m.name),
      lockedSlotId: plan.lockedSlotId,
      noneBy,
      slots: view.tallies.map((t) => ({
        id: t.slot.id,
        letter: letter(t.slot.idx),
        when: DateTime.fromISO(t.slot.start).setZone(view.tz).toFormat("ccc d · h:mm a"),
        label: t.slot.label,
        yes: t.yes.map((p) => p.name),
        cant: t.cant,
      })),
    };
  }

  private tables(): TableView[] {
    const sqlite = this.session.db.sqlite;
    const names = ["groups", "members", "constraints", "plans", "slots", "votes", "events"];
    return names.map((name) => {
      const rows = sqlite.prepare(`select * from ${name} order by rowid desc limit 40`).all() as Record<string, unknown>[];
      const cols = (sqlite.prepare(`select name from pragma_table_info('${name}')`).all() as { name: string }[]).map((c) => c.name);
      return {
        name,
        columns: cols,
        rows: rows.map((r) => cols.map((c) => (r[c] === null || r[c] === undefined ? null : typeof r[c] === "number" ? (r[c] as number) : String(r[c])))),
      };
    });
  }

  /** Searches the on-disk database (and WAL) for every message typed in the demo. */
  privacyScan(): { messages: number; bytes: number; matches: number; file: string } {
    const s = this.session;
    const texts = s.platform
      .messages(s.groupId)
      .filter((m) => m.from !== "bot")
      .map((m) => m.text);
    let blob = "";
    for (const f of [this.dbPath, `${this.dbPath}-wal`]) {
      if (existsSync(f)) blob += readFileSync(f).toString("utf8").toLowerCase();
    }
    let matches = 0;
    for (const t of texts) {
      const norm = t.toLowerCase().trim();
      const words = norm.split(/\s+/);
      const shingles = norm.length >= 8 ? [norm] : [];
      for (let i = 0; i + 3 <= words.length; i++) {
        const sh = words.slice(i, i + 3).join(" ");
        if (sh.length >= 10) shingles.push(sh);
      }
      if (shingles.some((sh) => blob.includes(sh))) matches++;
    }
    return { messages: texts.length, bytes: blob.length, matches, file: this.dbPath };
  }

  snapshot(): StudioSnapshot {
    const s = this.session;
    const group = s.store.getGroup(s.groupId);
    const nowIso = this.clock.now().toISOString();
    const pending = s.engine.ctx.pipeline.pendingInfo(s.groupId);
    const bufferStats = s.engine.ctx.buffer.stats(s.groupId, this.clock.now());
    return {
      now: nowIso,
      tz: group?.tz ?? STUDIO_TZ,
      llm: { name: this.llm.name, model: this.llm.model, mode: this.mode, claudeAvailable: hasAnthropicCredentials() },
      group: { id: s.groupId, title: s.title, enabled: group?.enabled ?? false, msgCount: group?.msgCount ?? 0 },
      personas: this.personaViews(),
      chats: { group: s.groupMessages().map((m) => this.chatMsg(m)) },
      traces: this.traces,
      pipeline: { pending: pending.size, batchSize: s.engine.ctx.pipeline.batchSize, flushAt: pending.flushAt, quietMs: s.engine.ctx.pipeline.quietMs },
      constraints: s.store
        .listConstraints(s.groupId)
        .filter((c) => c.expiresAt > nowIso)
        .map((c) => {
          const p = s.personaByUid(c.userId);
          return {
            id: c.id,
            persona: p?.id ?? c.userId,
            name: p?.name ?? c.userId,
            kind: c.kind,
            description: describeConstraint(c, group?.tz ?? STUDIO_TZ),
            confidence: c.confidence,
            confirmed: c.confirmed,
            expiresAt: c.expiresAt,
            source: c.sourceMessageId?.startsWith("vote:") ? "vote" : "chat",
          };
        }),
      heatmap: this.heatmap(),
      plan: this.planView(),
      privacy: {
        tables: this.tables(),
        buffer: { count: bufferStats.count, max: BUFFER_MAX_MESSAGES, oldestAgeMs: bufferStats.oldestAgeMs, maxAgeMs: BUFFER_MAX_AGE_MS },
        scan: this.privacyScan(),
      },
      stats: computeStats(s.store.listEvents(s.groupId), s.store.listMembers(s.groupId)),
      timers: this.timers(),
      toasts: this.toasts,
    };
  }
}
