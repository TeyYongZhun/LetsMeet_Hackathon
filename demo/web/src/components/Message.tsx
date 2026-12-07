import type { Button } from "../../../../src/core/platform";
import type { ChatMsg, PersonaView, PlanView } from "../../../../src/platform/web/protocol";
import { msgTime, relative } from "../format";
import { Rich } from "../rich";

export interface MsgCtx {
  tz: string;
  now: string;
  personas: PersonaView[];
  /** Whose phone this is (own messages render on the right). */
  viewer: string | null;
  /** The current plan (X-ray data), used only to show the viewer their own "None work" state. */
  plan?: PlanView | null;
  /** Message ids whose extracted availability the validator blocked (demo X-ray only). */
  blocked?: Set<string>;
  onButton: (msg: ChatMsg, b: Button) => void;
}

interface VoteMeta {
  planId: string;
  round: number;
  status: string;
  quorum: number;
  rosterSize: number;
  voted: number;
  deadline: string;
  organizer: string;
  must: string[];
  durationMin: number;
  rangeLabel: string;
  lockedSlotId: number | null;
  slots: { id: number; letter: string; when: string; label: string; yes: string[] }[];
}

interface LockMeta {
  when: string;
  yes: string[];
  gcalUrl: string;
}

export function Avatar({ p, size = 34 }: { p: PersonaView | undefined; size?: number }) {
  if (!p) {
    return (
      <div className="avatar bot" style={{ width: size, height: size, fontSize: size * 0.5 }} aria-hidden>
        🗓
      </div>
    );
  }
  return (
    <div className="avatar" style={{ width: size, height: size, fontSize: size * 0.52, background: p.color }} aria-hidden>
      {p.emoji}
    </div>
  );
}

export function Message({ m, ctx, compact }: { m: ChatMsg; ctx: MsgCtx; compact?: boolean }) {
  const persona = ctx.personas.find((p) => p.id === m.from);
  const isBot = m.from === "bot";
  const own = !isBot && m.from === ctx.viewer;
  const colorOf = (name: string) => ctx.personas.find((p) => p.name === name)?.color;

  if (m.file) return <FileCard m={m} ctx={ctx} />;

  let body: React.ReactNode;
  if (isBot && m.kind === "vote" && m.meta && (m.meta as unknown as VoteMeta).slots) {
    body = <VoteCard m={m} meta={m.meta as unknown as VoteMeta} ctx={ctx} />;
  } else if (isBot && m.kind === "lock" && m.meta && (m.meta as unknown as LockMeta).when) {
    body = <LockCard m={m} meta={m.meta as unknown as LockMeta} ctx={ctx} />;
  } else {
    body = (
      <>
        <div className="text">
          <Rich text={m.text} mentionColor={colorOf} />
        </div>
        <Keyboard m={m} ctx={ctx} />
      </>
    );
  }

  return (
    <div className={`msg ${isBot ? "from-bot" : own ? "own" : "from-user"} kind-${m.kind ?? "plain"}`}>
      {!own && !compact && <Avatar p={isBot ? undefined : persona} />}
      <div className={`bubble ${m.kind === "vote" || m.kind === "lock" ? "wide" : ""}`}>
        {!own && (
          <div className="sender" style={{ color: isBot ? undefined : persona?.color }}>
            {isBot ? "LetsMeet" : m.fromName}
            {isBot && <span className="bot-tag">bot</span>}
          </div>
        )}
        {body}
        {!isBot && ctx.blocked?.has(m.id) && (
          <div className="xray-flag" title="Only visible in this demo. The real group sees nothing.">
            🛡️ Blocked: you can only change your own availability. <span>X-ray</span>
          </div>
        )}
        <div className="meta-line">
          {m.edits > 0 && <span className="edited">edited</span>}
          <span>{msgTime(m.at, ctx.tz)}</span>
        </div>
      </div>
    </div>
  );
}

export function Keyboard({ m, ctx, rows }: { m: ChatMsg; ctx: MsgCtx; rows?: Button[][] }) {
  const kb = rows ?? m.buttons;
  if (!kb.length) return null;
  return (
    <div className="keyboard">
      {kb.map((row, i) => (
        <div className="kb-row" key={i}>
          {row.map((b, j) => (
            <button key={j} className={`kb-btn ${b.url ? "link" : ""}`} onClick={() => ctx.onButton(m, b)} title={b.url ?? b.data}>
              {b.label}
              {b.url && <span className="kb-arrow">↗</span>}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function VoteCard({ m, meta, ctx }: { m: ChatMsg; meta: VoteMeta; ctx: MsgCtx }) {
  const closed = m.buttons.length === 0;
  const lockedId = meta.lockedSlotId;
  const max = Math.max(meta.quorum + 1, ...meta.slots.map((s) => s.yes.length), 1);
  const [header = "", note = ""] = m.text.split("\n");
  const me = ctx.personas.find((p) => p.id === ctx.viewer);
  const noneMine = Boolean(me && ctx.plan?.id === meta.planId && ctx.plan.round === meta.round && ctx.plan.noneBy.includes(me.id));
  const extra = m.buttons.slice(meta.slots.length).flat();
  return (
    <div className={`vote-card ${closed ? "closed" : ""}`}>
      <div className="vote-head">
        <Rich text={header} />
      </div>
      <div className="vote-note">
        <Rich text={note} />
      </div>
      {meta.slots.map((s, i) => {
        const locked = lockedId === s.id;
        const mine = Boolean(me && s.yes.includes(me.name));
        const btn = m.buttons[i]?.[0];
        return (
          <div key={s.id} className={`vote-opt ${locked ? "locked" : ""} ${mine ? "mine" : ""}`}>
            <div className="vote-opt-top">
              <span className="letter">{locked ? "🔒" : s.letter}</span>
              <div className="vote-when">
                <div className="when">{s.when}</div>
                <div className="label">{s.label}</div>
              </div>
              <div className="vote-count" aria-label={`${s.yes.length} of ${meta.quorum} picks needed`}>
                <strong>{s.yes.length}</strong>
                <span>/{meta.quorum}</span>
              </div>
            </div>
            <div className="tally" role="img" aria-label={`${s.yes.length} of ${meta.quorum} needed`}>
              <div className="tally-yes" style={{ width: `${(s.yes.length / max) * 100}%` }} />
              <div className="tally-quorum" style={{ left: `${(meta.quorum / max) * 100}%` }} title={`Locks at ${meta.quorum}`} />
            </div>
            <div className="vote-names">
              {s.yes.length ? (
                s.yes.map((n) => (
                  <span key={n} className="yes-chip" style={{ ["--c" as string]: ctx.personas.find((p) => p.name === n)?.color }}>
                    {n}
                  </span>
                ))
              ) : (
                <span className="muted">Nobody yet</span>
              )}
            </div>
            {btn && !closed && (
              <button className={`kb-btn pick-btn ${mine ? "on" : ""}`} aria-pressed={mine} onClick={() => ctx.onButton(m, btn)}>
                {mine ? "✓ You're in" : "I can do this"}
              </button>
            )}
          </div>
        );
      })}
      {!closed && (
        <div className="vote-foot">
          <span>
            🗳 <strong>{meta.voted}</strong> of {meta.rosterSize} voted
          </span>
          <span>🕒 closes {relative(meta.deadline, ctx.now)}</span>
        </div>
      )}
      {!closed && extra.length > 0 && (
        <div className="kb-row vote-extra">
          {extra.map((b, j) => {
            const isNone = b.data?.endsWith(":x");
            return (
              <button key={j} className={`kb-btn ${isNone && noneMine ? "on" : ""}`} aria-pressed={isNone ? noneMine : undefined} onClick={() => ctx.onButton(m, b)}>
                {isNone && noneMine ? "😕 None work (you)" : b.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function LockCard({ m, meta, ctx }: { m: ChatMsg; meta: LockMeta; ctx: MsgCtx }) {
  const lines = m.text.split("\n");
  return (
    <div className="lock-card">
      <div className="lock-badge">🔒 Locked</div>
      <div className="lock-when">{meta.when}</div>
      <div className="lock-sub">
        <Rich text={lines[1] ?? ""} />
      </div>
      <div className="lock-people">
        {meta.yes.map((n) => {
          const p = ctx.personas.find((x) => x.name === n);
          return (
            <span key={n} className="lock-person">
              <Avatar p={p} size={22} /> {n}
            </span>
          );
        })}
      </div>
      <Keyboard m={m} ctx={ctx} />
    </div>
  );
}

function FileCard({ m, ctx }: { m: ChatMsg; ctx: MsgCtx }) {
  const f = m.file!;
  return (
    <div className="msg from-bot">
      <Avatar p={undefined} />
      <div className="bubble file-bubble">
        <div className="sender">
          LetsMeet<span className="bot-tag">bot</span>
        </div>
        <a className="file-card" href={f.url} download={f.filename}>
          <div className="file-icon">
            <span>ICS</span>
          </div>
          <div>
            <div className="file-name">{f.filename}</div>
            <div className="file-size">{(f.size / 1024).toFixed(1)} KB · calendar invite · tap to download</div>
          </div>
        </a>
        <div className="text small">
          <Rich text={m.text} />
        </div>
        <div className="meta-line">
          <span>{msgTime(m.at, ctx.tz)}</span>
        </div>
      </div>
    </div>
  );
}
