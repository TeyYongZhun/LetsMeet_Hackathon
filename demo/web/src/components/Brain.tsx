import type { StudioSnapshot, TraceView } from "../../../../src/platform/web/protocol";
import { relative } from "../format";
import { xpFor } from "../game";
import type { Act } from "../useStudio";
import { Avatar } from "./Message";

interface Span {
  start: number;
  end: number;
  kind: string;
}

type Step = { seq: number; icon: string; text: string; tone?: "good" | "bad" | "muted" | "info"; detail?: string; xp?: number };

type Card =
  | { type: "msg"; seq: number; messageId: string; persona: string | null; text: string; spans: Span[]; steps: Step[] }
  | { type: "llm"; seq: number; purpose: string; size: number; model: string; ms?: number; returned?: number; error?: string; xp?: number }
  | { type: "event"; seq: number; icon: string; text: string; detail?: string; xp?: number; step?: string };

function Xp({ n, tone }: { n?: number; tone?: string }) {
  if (!n) return null;
  return <span className={`xp-chip ${tone === "bad" ? "defend" : ""}`}>{tone === "bad" ? `🛡️ +${n} XP` : `+${n} XP`}</span>;
}

const BLOCK_REASON: Record<string, string> = {
  attribution: "the model tried to put this on someone else. Only the author's own availability can be stored.",
  context_only: "it came from a context-only message, not the one being read.",
  unknown_source: "it pointed at a message that doesn't exist.",
  schema: "the model's output was malformed.",
  bad_time: "the times didn't make sense.",
  incomplete: "it was missing times.",
  out_of_range: "it was too far from when the message was sent.",
  too_many: "more than 5 constraints came from one message.",
  expired: "it was already in the past.",
  opted_out: "the author opted out.",
};

const ENGINE: Record<string, string> = {
  enabled: "✅",
  plan_created: "🗳",
  vote: "🗳",
  options: "⚙️",
  reminder: "⏰",
  deadline: "⌛",
  early_close: "🙌",
  plan_locked: "🔒",
  new_round: "🔁",
  round_failed: "😅",
  cancelled: "✖",
  pre_event: "📅",
  dropout: "😬",
  back_in: "🎉",
  kept: "👍",
  intent_rate_limited: "⏳",
};

function buildCards(traces: TraceView[]): Card[] {
  const cards: Card[] = [];
  const byMsg = new Map<string, Extract<Card, { type: "msg" }>>();
  let lastMsg: Extract<Card, { type: "msg" }> | null = null;
  let openLlm: Extract<Card, { type: "llm" }> | null = null;
  for (const t of traces) {
    const d = t.data as Record<string, unknown>;
    const msgCard = () => {
      const id = t.messageId!;
      let c = byMsg.get(id);
      if (!c) {
        c = { type: "msg", seq: t.seq, messageId: id, persona: t.persona ?? null, text: t.text ?? "(message)", spans: [], steps: [] };
        byMsg.set(id, c);
        cards.push(c);
      }
      lastMsg = c;
      return c;
    };
    switch (t.type) {
      case "ignored":
        if (t.messageId) msgCard().steps.push({ seq: t.seq, icon: "🙈", text: d.reason === "opted_out" ? "Ignored: the author opted out" : "Ignored: not enabled yet", tone: "muted" });
        break;
      case "prefilter": {
        if (!t.messageId) break;
        const c = msgCard();
        c.spans = (d.matches as Span[]) ?? [];
        const text = d.availability
          ? "Prefilter: looks like availability → queued for the model"
          : d.intent
            ? "Prefilter: sounds like a plan → intent check"
            : "Prefilter: nothing time-related → skipped, never sent to the model";
        c.steps.push({ seq: t.seq, icon: d.availability || d.intent ? "🔎" : "🙈", text, tone: d.availability || d.intent ? "info" : "muted", xp: xpFor(t) });
        break;
      }
      case "batch_queued":
        if (lastMsg) (lastMsg as Extract<Card, { type: "msg" }>).steps.push({ seq: t.seq, icon: "📦", text: `Batch ${d.size}/${d.batchSize}: flushes at 10 messages or after 60s of quiet`, tone: "muted" });
        break;
      case "llm_call":
        openLlm = { type: "llm", seq: t.seq, purpose: String(d.purpose), size: Number(d.size), model: String(d.model) };
        cards.push(openLlm);
        break;
      case "llm_done":
        if (openLlm) Object.assign(openLlm, { ms: Number(d.ms), returned: Number(d.returned), xp: xpFor(t) });
        openLlm = null;
        break;
      case "llm_error":
        if (openLlm) openLlm.error = String(d.errorName);
        openLlm = null;
        break;
      case "constraint_kept": {
        const step: Step = {
          seq: t.seq,
          icon: d.action === "skip" ? "♻️" : "✅",
          text:
            d.action === "skip"
              ? `Already known: ${d.description}`
              : `${d.action === "update" ? "Merged" : "Kept"}: ${d.description} · ${Math.round(Number(d.confidence) * 100)}% sure`,
          tone: d.action === "skip" ? "muted" : "good",
          xp: xpFor(t),
        };
        if (t.messageId && byMsg.has(t.messageId)) byMsg.get(t.messageId)!.steps.push(step);
        else cards.push({ type: "event", seq: t.seq, icon: step.icon, text: step.text, xp: step.xp });
        break;
      }
      case "constraint_blocked": {
        const step: Step = {
          seq: t.seq,
          icon: "🛡️",
          text: `Blocked by the validator: ${BLOCK_REASON[String(d.reason)] ?? String(d.reason)}`,
          tone: "bad",
          detail: d.detail ? String(d.detail) : undefined,
          xp: xpFor(t),
        };
        if (t.messageId && byMsg.has(t.messageId)) byMsg.get(t.messageId)!.steps.push(step);
        else cards.push({ type: "event", seq: t.seq, icon: "🛡️", text: step.text, detail: step.detail, xp: step.xp, step: "blocked" });
        break;
      }
      case "intent":
        if (t.messageId)
          msgCard().steps.push(
            d.isIntent
              ? { seq: t.seq, icon: "💡", text: `Hangout intent · ${Math.round(Number(d.confidence) * 100)}%${d.rangeHint ? ` · ${String(d.rangeHint).replace(/_/g, " ")}` : ""}`, tone: "info", xp: xpFor(t) }
              : { seq: t.seq, icon: "💬", text: `Not a hangout plan (${Math.round(Number(d.confidence) * 100)}%)`, tone: "muted", xp: xpFor(t) },
          );
        break;
      case "engine":
        cards.push({
          type: "event",
          seq: t.seq,
          icon: ENGINE[String(d.step)] ?? "⚙️",
          text: String(d.step).replace(/_/g, " "),
          detail: d.detail ? String(d.detail) : undefined,
          xp: xpFor(t),
          step: String(d.step),
        });
        break;
    }
  }
  return cards.reverse().slice(0, 80);
}

function Highlighted({ text, spans }: { text: string; spans: Span[] }) {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const out: React.ReactNode[] = [];
  let at = 0;
  sorted.forEach((s, i) => {
    if (s.start < at) return;
    if (s.start > at) out.push(text.slice(at, s.start));
    out.push(
      <mark key={i} className={`hl hl-${s.kind}`} title={s.kind}>
        {text.slice(s.start, s.end)}
      </mark>,
    );
    at = s.end;
  });
  out.push(text.slice(at));
  return <>{out}</>;
}

export function Brain({ state, act, now }: { state: StudioSnapshot; act: Act; now: string }) {
  const cards = buildCards(state.traces);
  const traces = state.traces;
  const lastSeq = (types: string[]) => [...traces].reverse().find((t) => types.includes(t.type))?.seq ?? 0;
  const seen = traces.filter((t) => t.type === "prefilter").length;
  const passed = traces.filter((t) => t.type === "prefilter" && (t.data.availability || t.data.intent)).length;
  const kept = traces.filter((t) => t.type === "constraint_kept" && t.data.action !== "skip").length;
  const blocked = traces.filter((t) => t.type === "constraint_blocked").length;
  const lastLlm = [...traces].reverse().find((t) => t.type === "llm_done");
  const persona = (id: string | null) => state.personas.find((p) => p.id === id);
  const { pending, batchSize, flushAt } = state.pipeline;

  const stages = [
    { key: "buffer", icon: "💬", name: "Buffer", value: `${state.privacy.buffer.count}/${state.privacy.buffer.max}`, sub: "in memory only", seq: lastSeq(["prefilter", "ignored"]) },
    { key: "prefilter", icon: "🔎", name: "Prefilter", value: `${passed}/${seen}`, sub: "passed regex", seq: lastSeq(["prefilter"]) },
    {
      key: "batch",
      icon: "📦",
      name: "Batch",
      value: `${pending}/${batchSize}`,
      sub: pending && flushAt ? `flush ${relative(flushAt, now)}` : "empty",
      seq: lastSeq(["batch_queued"]),
    },
    { key: "llm", icon: state.llm.mode === "gullible" ? "🤡" : "🤖", name: "Model", value: state.llm.mode === "anthropic" ? "Claude" : state.llm.mode === "gullible" ? "Fooled" : "Offline", sub: lastLlm ? `${lastLlm.data.ms}ms last call` : state.llm.model, seq: lastSeq(["llm_call", "llm_done"]) },
    { key: "validator", icon: "🛡️", name: "Validator", value: `${kept} ✓ · ${blocked} ✕`, sub: "rules in code", seq: lastSeq(["constraint_kept", "constraint_blocked"]) },
    { key: "store", icon: "🗄️", name: "Store", value: String(state.constraints.length), sub: "constraints, no text", seq: lastSeq(["constraint_kept"]) },
  ];

  return (
    <div className="brain">
      <div className="brain-title">
        <span className="bt-kicker">Level map</span>
        <span className="muted">Every message walks this path. Most never reach the model.</span>
      </div>
      <div className="pipeline" role="list" aria-label="Extraction pipeline">
        {stages.map((s, i) => (
          <div className="stage-wrap" key={s.key} role="listitem">
            <div className={`stage stage-${s.key}`} key={`${s.key}-${s.seq}`} data-pulse={s.seq > 0}>
              <div className="stage-num">{i + 1}</div>
              <div className="stage-icon">{s.icon}</div>
              <div className="stage-name">{s.name}</div>
              <div className="stage-value">{s.value}</div>
              <div className="stage-sub">{s.sub}</div>
              {s.key === "batch" && pending > 0 && (
                <button className="mini-btn" onClick={() => act({ t: "flush" })}>
                  ⚡ Flush now
                </button>
              )}
            </div>
            {i < stages.length - 1 && <div className="arrow" aria-hidden />}
          </div>
        ))}
      </div>

      <div className="hl-legend" aria-label="Prefilter highlight legend">
        <span className="hl hl-day">day</span>
        <span className="hl hl-time">time</span>
        <span className="hl hl-avail">availability</span>
        <span className="hl hl-event">event</span>
        <span className="hl hl-intent">intent</span>
        <span className="muted">· what the regex prefilter matched</span>
      </div>

      <div className="feed">
        {cards.length === 0 && (
          <div className="empty quest-empty">
            <div className="empty-big">🎮</div>
            <strong>Press start!</strong>
            <div>Tap “Enable” in the chat as Ana, then type as anyone. Every step Meetie takes shows up here.</div>
          </div>
        )}
        {cards.map((c) => {
          if (c.type === "msg") {
            const p = persona(c.persona);
            const bad = c.steps.some((s) => s.tone === "bad");
            return (
              <article key={`m${c.messageId}`} className={`feed-card msg-card ${bad ? "under-attack" : ""}`} style={{ ["--pc" as string]: p?.color ?? "#9887ef" }}>
                <div className="feed-msg">
                  <Avatar p={p} size={28} />
                  <div>
                    <div className="feed-who">{p?.name ?? "Someone"}</div>
                    <div className="feed-text">
                      <Highlighted text={c.text} spans={c.spans} />
                    </div>
                  </div>
                </div>
                <ol className="steps">
                  {c.steps.map((s) => (
                    <li key={s.seq} className={`step tone-${s.tone ?? "info"}`}>
                      <span className="step-icon">{s.icon}</span>
                      <span className="step-text">
                        {s.text}
                        {s.detail && <code className="step-detail">{s.detail}</code>}
                      </span>
                      <Xp n={s.xp} tone={s.tone} />
                    </li>
                  ))}
                </ol>
              </article>
            );
          }
          if (c.type === "llm") {
            return (
              <article key={`l${c.seq}`} className={`feed-card llm-card ${c.ms === undefined && !c.error ? "pending" : ""}`}>
                <span className="step-icon">{c.model.includes("fooled") ? "🤡" : "🤖"}</span>
                <span className="step-text">
                  {c.purpose === "intent" ? "Intent check" : `Extraction call · batch of ${c.size}`} → <code>{c.model}</code>
                  {c.error ? <span className="bad"> · failed ({c.error}) → treated as "no constraints"</span> : c.ms !== undefined ? <span className="muted"> · {c.ms}ms · returned {c.returned}</span> : <span className="muted"> · thinking…</span>}
                </span>
                <Xp n={c.xp} />
              </article>
            );
          }
          return (
            <article key={`e${c.seq}`} className={`feed-card event-card ev-${c.step ?? "misc"}`}>
              <span className="step-icon">{c.icon}</span>
              <span className="step-text">
                <strong>{c.text}</strong>
                {c.detail && <span className="muted"> · {c.detail}</span>}
              </span>
              <Xp n={c.xp} tone={c.step === "blocked" ? "bad" : undefined} />
            </article>
          );
        })}
      </div>
    </div>
  );
}
