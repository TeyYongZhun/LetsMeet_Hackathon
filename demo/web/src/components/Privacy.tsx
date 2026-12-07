import { useState } from "react";
import type { StudioSnapshot } from "../../../../src/platform/web/protocol";
import { duration } from "../format";

const COLUMN_NOTES: Record<string, string> = {
  source_message_id: "a platform message id, never the text",
  payload_json: "counts and ids only",
  request_json: "range, duration, must-attend, headcount",
  display_name: "for the vote card",
};

export function Privacy({ state }: { state: StudioSnapshot }) {
  const { scan, buffer, tables } = state.privacy;
  const [table, setTable] = useState("constraints");
  const t = tables.find((x) => x.name === table) ?? tables[0]!;
  const ok = scan.matches === 0;
  const bufPct = buffer.count / buffer.max;
  const agePct = buffer.oldestAgeMs === null ? 0 : buffer.oldestAgeMs / buffer.maxAgeMs;

  return (
    <div className="privacy">
      <div className={`scan-hero ${ok ? "ok" : "bad"}`}>
        <div className="shield-badge" aria-hidden>
          <svg viewBox="0 0 100 112" width="96" height="108">
            <defs>
              <linearGradient id="shield-g" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={ok ? "#5be3c0" : "#ff8a8a"} />
                <stop offset="1" stopColor={ok ? "#0aac6b" : "#dc3c3d"} />
              </linearGradient>
            </defs>
            <path d="M50 4 L92 18 V52 C92 80 72 98 50 108 C28 98 8 80 8 52 V18 Z" fill="url(#shield-g)" stroke="rgba(255,255,255,.55)" strokeWidth="3" />
            <path d="M50 14 L82 25 V52 C82 74 67 88 50 96 Z" fill="#fff" opacity="0.14" />
          </svg>
          <span className="shield-num">{scan.matches}</span>
        </div>
        <div className="scan-text">
          <div className="scan-title">{ok ? "Privacy shield holding: 0 messages on disk" : `${scan.matches} message${scan.matches === 1 ? "" : "s"} found on disk`}</div>
          <div className="hp">
            <span className="hp-label">HP</span>
            <span className="hp-bar">
              <span style={{ width: ok ? "100%" : "0%" }} />
            </span>
            <span className="hp-val">{ok ? "full" : "broken"}</span>
          </div>
          <div className="muted">
            Live check: every one of the {scan.messages} message{scan.messages === 1 ? "" : "s"} typed in this demo (and every 3-word run of it) is searched
            for in the SQLite file and its WAL ({(scan.bytes / 1024).toFixed(0)} KB) on each update.
          </div>
          <span className={`status ${ok ? "good" : "critical"}`}>{ok ? "✓ Verified: no raw text stored" : "✕ Text found on disk"}</span>
        </div>
      </div>

      <div className="meters">
        <div className="meter-block">
          <div className="meter-label">
            <span>💬 In-memory buffer</span>
            <strong>
              {buffer.count} / {buffer.max} messages
            </strong>
          </div>
          <div className="meter big">
            <div className="meter-fill" style={{ width: `${bufPct * 100}%` }} />
          </div>
          <div className="muted small">Raw text lives here only, for the model's context. It disappears on restart and is never written anywhere.</div>
        </div>
        <div className="meter-block">
          <div className="meter-label">
            <span>⌛ Oldest message in memory</span>
            <strong>
              {duration(buffer.oldestAgeMs)} / {duration(buffer.maxAgeMs)}
            </strong>
          </div>
          <div className="meter big">
            <div className="meter-fill" style={{ width: `${Math.min(1, agePct) * 100}%` }} />
          </div>
          <div className="muted small">Pruned at 200 messages or 72h, whichever comes first. Try time travel.</div>
        </div>
      </div>

      <h3 className="section-title">What's actually on disk</h3>
      <div className="table-tabs" role="tablist">
        {tables.map((x) => (
          <button key={x.name} role="tab" aria-selected={x.name === t.name} className={`tab-chip ${x.name === t.name ? "active" : ""}`} onClick={() => setTable(x.name)}>
            {x.name} <span className="count">{x.rows.length}</span>
          </button>
        ))}
      </div>
      <div className="db-table-wrap">
        <table className="db-table">
          <thead>
            <tr>
              {t.columns.map((c) => (
                <th key={c} title={COLUMN_NOTES[c]}>
                  {c}
                  {COLUMN_NOTES[c] && <span className="col-note">ⓘ</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.length === 0 && (
              <tr>
                <td colSpan={t.columns.length} className="muted">
                  (empty)
                </td>
              </tr>
            )}
            {t.rows.map((r, i) => (
              <tr key={i}>
                {r.map((v, j) => (
                  <td key={j} title={v === null ? "null" : String(v)}>
                    {v === null ? <span className="null">null</span> : String(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="guarantees">
        <li>✓ No table has a column that can hold message text</li>
        <li>✓ Logs only accept allow-listed fields such as ids and counts</li>
        <li>✓ The "because …" in private checks is held in memory only</li>
        <li>✓ Constraints expire 24h after they end, never later than 14 days</li>
      </ul>
    </div>
  );
}
