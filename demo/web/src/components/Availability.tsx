import { useState } from "react";
import type { HeatCell, StudioSnapshot } from "../../../../src/platform/web/protocol";
import { fmt, relative } from "../format";
import { Avatar } from "./Message";

/** Sequential single-hue ramp (dark mode: low recedes toward the surface, high is bright). */
const RAMP = ["#0e3d7e", "#0f4a96", "#1757ac", "#1b64be", "#2370cd", "#257de0", "#338ced", "#519ced", "#6aabf1", "#84b9f3", "#9dc8f7", "#b6d5f8"];
const rampAt = (r: number) => RAMP[Math.max(0, Math.min(RAMP.length - 1, Math.round(r * (RAMP.length - 1))))]!;
const inkOn = (r: number) => (r >= 0.62 ? "#0b0b0b" : "#ffffff");

const REASON: Record<string, string> = {
  confirmed_busy: "confirmed busy",
  inferred_busy: "probably busy",
  avoid: "would rather not",
  prefer: "prefers this",
  prior: "no info · default 70%",
  opted_out: "opted out · neutral 50%",
};

export function Availability({ state, now }: { state: StudioSnapshot; now: string }) {
  const hm = state.heatmap;
  const [hover, setHover] = useState<{ cell: HeatCell; x: number; y: number } | null>(null);
  const tz = state.tz;
  // Stretch the ramp over the values actually on screen (the legend states the range),
  // so a 2.8-vs-3.5 difference is visible instead of everything reading as "mid blue".
  const values = hm?.cells.filter((c) => !c.hardFail).map((c) => c.expected) ?? [];
  const lo = values.length ? Math.min(...values) : 0;
  const hi = values.length ? Math.max(...values) : 1;
  const scale = (v: number) => (v - lo) / Math.max(hi - lo, 0.5);

  return (
    <div className="availability">
      {hm ? (
        <>
          <div className="hm-head">
            <div>
              <h3>Expected attendance</h3>
              <div className="muted">
                {hm.label} · {hm.source === "plan" ? "the current ballot's options are pinned" : "preview: what I'd suggest right now"}
              </div>
            </div>
            <span className="xray-badge" title="Only visible in this demo">
              👁 Demo X-ray · the group never sees this
            </span>
          </div>
          <div className="hm-scroll">
            <div
              className="heatmap"
              style={{ gridTemplateColumns: `52px repeat(${hm.days.length}, minmax(56px, 1fr))` }}
              role="grid"
              aria-label="Expected attendance by day and start time"
              onMouseLeave={() => setHover(null)}
            >
              <div className="hm-corner" />
              {hm.days.map((d) => (
                <div key={d.key} className="hm-day" role="columnheader">
                  {d.label}
                </div>
              ))}
              {hm.times.map((t) => (
                <Row key={t} time={t} hm={hm} scale={scale} onHover={setHover} />
              ))}
            </div>
            {hover && <Tip hover={hover} tz={tz} state={state} />}
          </div>
          <div className="hm-legend">
            <span className="ramp-swatch" style={{ background: `linear-gradient(90deg, ${RAMP.join(",")})` }} />
            <span className="muted">
              {lo.toFixed(1)} → {hi.toFixed(1)} of {state.personas.length} expected
            </span>
            <span className="hatch-swatch" /> <span className="muted">a must-attend person is busy</span>
            <span className="pin-swatch">A</span> <span className="muted">option on the ballot</span>
          </div>
        </>
      ) : (
        <div className="empty">Enable LetsMeet to see availability.</div>
      )}

      <h3 className="section-title">What LetsMeet knows ({state.constraints.length})</h3>
      <div className="constraints">
        {state.constraints.length === 0 && <div className="empty small">Nothing yet. Try "landing Sat 4pm" as Chloe.</div>}
        {state.constraints.map((c) => {
          const p = state.personas.find((x) => x.id === c.persona);
          return (
            <article key={c.id} className="constraint">
              <Avatar p={p} size={30} />
              <div className="c-body">
                <div className="c-top">
                  <strong>{c.name}</strong>
                  <span className={`kind kind-${c.kind}`}>{c.kind.replace("_", " ")}</span>
                  <span className="source">from {c.source === "vote" ? "a vote" : "chat"}</span>
                </div>
                <div className="c-desc">{c.description}</div>
                <div className="c-meter">
                  <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(c.confidence * 100)} aria-label="confidence">
                    <div className="meter-fill" style={{ width: `${c.confidence * 100}%` }} />
                  </div>
                  <span className="meter-val">{Math.round(c.confidence * 100)}%</span>
                  {c.confirmed ? (
                    <span className="status good" title="Tapped on the vote card">✓ confirmed by vote</span>
                  ) : (
                    <span className="status pending" title="A soft guess: it nudges the ranking, the vote decides">
                      · inferred, counts {Math.round(c.confidence * 100)}% busy
                    </span>
                  )}
                  <span className="expires" title={c.expiresAt}>
                    ⌛ expires {relative(c.expiresAt, now)}
                  </span>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

function Row({ time, hm, scale, onHover }: { time: string; hm: NonNullable<StudioSnapshot["heatmap"]>; scale: (v: number) => number; onHover: (h: { cell: HeatCell; x: number; y: number } | null) => void }) {
  return (
    <>
      <div className="hm-time" role="rowheader">
        {time.endsWith(":00") ? time : ""}
      </div>
      {hm.days.map((d) => {
        const cell = hm.cells.find((c) => c.day === d.key && c.time === time);
        if (!cell) return <div key={d.key} className="hm-cell empty-cell" aria-hidden />;
        const r = scale(cell.expected);
        const pin = hm.picks.find((p) => p.day === d.key && p.time === time);
        const show = (el: HTMLElement) => {
          const box = el.getBoundingClientRect();
          const host = el.closest(".hm-scroll")!.getBoundingClientRect();
          onHover({ cell, x: box.left - host.left + box.width / 2, y: box.top - host.top });
        };
        return (
          <div
            key={d.key}
            role="gridcell"
            tabIndex={0}
            className={`hm-cell ${cell.hardFail ? "hard" : ""} ${pin ? "pinned" : ""}`}
            style={{ background: cell.hardFail ? undefined : rampAt(r), color: inkOn(r) }}
            onMouseEnter={(e) => show(e.currentTarget)}
            onFocus={(e) => show(e.currentTarget)}
            onBlur={() => onHover(null)}
            aria-label={`${d.label} ${time}: ${cell.expected.toFixed(1)} of ${cell.total} expected${pin ? `, option ${pin.letter}` : ""}`}
          >
            {pin && <span className="pin">{pin.letter}</span>}
          </div>
        );
      })}
    </>
  );
}

function Tip({ hover, tz, state }: { hover: { cell: HeatCell; x: number; y: number }; tz: string; state: StudioSnapshot }) {
  const c = hover.cell;
  const people = [...c.people].sort((a, b) => a.p - b.p);
  return (
    <div className={`hm-tip ${hover.y < 220 ? "below" : ""}`} style={{ left: hover.x, top: hover.y }} role="tooltip">
      <div className="tip-when">
        {fmt(c.start, tz, { weekday: "short", day: "numeric", month: "short" })} · {fmt(c.start, tz, { hour: "numeric", minute: "2-digit" })}–
        {fmt(c.end, tz, { hour: "numeric", minute: "2-digit" })}
      </div>
      <div className="tip-value">
        <strong>{c.expected.toFixed(1)}</strong> of {c.total} expected · {c.free} likely free
      </div>
      {c.hardFail && <div className="tip-hard">✕ a must-attend person is confirmed busy</div>}
      <ul className="tip-people">
        {people.map((p) => {
          const persona = state.personas.find((x) => x.id === p.persona);
          return (
            <li key={p.persona}>
              <span className="dot" style={{ background: persona?.color }} />
              <span className="tip-name">{p.name}</span>
              <span className="tip-bar">
                <span style={{ width: `${p.p * 100}%` }} />
              </span>
              <span className="tip-p">{Math.round(p.p * 100)}%</span>
              <span className="tip-reason">{REASON[p.reason] ?? p.reason}</span>
            </li>
          );
        })}
      </ul>
      <div className="tip-foot">The group only ever sees "{c.free}/{c.total} likely free".</div>
    </div>
  );
}
