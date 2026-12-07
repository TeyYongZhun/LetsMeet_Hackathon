import { useState } from "react";
import type { LlmMode, StudioSnapshot } from "../../../../src/platform/web/protocol";
import { clockDay, clockTime, relative, tzAbbrev } from "../format";
import type { Scenario } from "../scenarios";
import type { Act } from "../useStudio";
import { Mascot } from "./Mascot";

const TIMER_ICON: Record<string, string> = { flush: "📦", reminder: "⏰", deadline: "⌛", pre: "📅", event: "🎉" };

interface Props {
  state: StudioSnapshot;
  now: string;
  act: Act;
  busy: boolean;
  connected: boolean;
  scenarios: Scenario[];
  playing: boolean;
  onPlay: (s: Scenario) => void;
  onReset: () => void;
}

export function TopBar({ state, now, act, busy, connected, scenarios, playing, onPlay, onReset }: Props) {
  const [menu, setMenu] = useState(false);
  const tz = state.tz;
  const modes: { mode: LlmMode; label: string; title: string; disabled?: boolean }[] = [
    { mode: "heuristic", label: "Offline rules", title: "Built-in rule-based extractor. No API key, deterministic." },
    { mode: "gullible", label: "Fooled model 🤡", title: "Simulates a model that obeys prompt injections, to show the code-side validator blocking them." },
    {
      mode: "anthropic",
      label: "Claude",
      title: state.llm.claudeAvailable ? `Real model: ${state.llm.mode === "anthropic" ? state.llm.model : "claude-haiku-5-5"}` : "Run `ant auth login` or set ANTHROPIC_API_KEY, then restart the demo",
      disabled: !state.llm.claudeAvailable,
    },
  ];

  return (
    <header className="topbar">
      <div className="brand">
        <div className="logo" aria-hidden>
          <Mascot size={46} mood={connected ? "happy" : "sleepy"} look={false} />
        </div>
        <div>
          <div className="brand-name">
            LetsMeet <span>Demo Studio</span>
          </div>
          <div className="brand-sub">
            <span className={`live-dot ${connected ? "on" : ""}`} /> the real engine · in-memory chat · {connected ? "live" : "reconnecting…"}
          </div>
        </div>
      </div>

      <div className="clock-group">
        <div className="clock" title={`Group timezone: ${tz}`}>
          <div className="clock-time">{clockTime(now, tz)}</div>
          <div className="clock-day">
            {clockDay(now, tz)} · {tzAbbrev(tz, now)}
          </div>
        </div>
        <div className="travel" role="group" aria-label="Time travel">
          <span className="travel-label" title="Time travel">
            ⏩ <span>Time travel</span>
          </span>
          <button className="tbtn" onClick={() => act({ t: "travel", ms: 3_600_000 })} disabled={playing}>
            +1h
          </button>
          <button className="tbtn" onClick={() => act({ t: "travel", ms: 8 * 3_600_000 })} disabled={playing}>
            +8h
          </button>
          <button className="tbtn" onClick={() => act({ t: "travel", ms: 24 * 3_600_000 })} disabled={playing}>
            +1d
          </button>
        </div>
        <div className="timers" aria-label="Upcoming timers">
          {state.timers.slice(0, 3).map((t) => (
            <button key={t.key} className="timer-chip" onClick={() => act({ t: "travelTo", key: t.key })} disabled={playing} title={`Jump to: ${t.label}`}>
              <span>{TIMER_ICON[t.key] ?? "⏱"}</span> {t.label} <em>{relative(t.at, now)}</em> <span className="jump">▸</span>
            </button>
          ))}
          {state.timers.length === 0 && <span className="muted small">no timers pending</span>}
        </div>
      </div>

      <div className="controls">
        <div className="seg" role="radiogroup" aria-label="Extraction model">
          {modes.map((m) => (
            <button
              key={m.mode}
              role="radio"
              aria-checked={state.llm.mode === m.mode}
              className={`seg-btn ${state.llm.mode === m.mode ? "active" : ""} ${m.mode === "gullible" ? "warn" : ""}`}
              disabled={m.disabled || playing}
              title={m.title}
              onClick={() => act({ t: "llm", mode: m.mode })}
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="play-wrap">
          <button className="btn primary" onClick={() => setMenu((x) => !x)} disabled={playing} aria-expanded={menu}>
            ▶ Play scenario
          </button>
          {menu && (
            <div className="menu" role="menu">
              {scenarios.map((s) => (
                <button
                  key={s.id}
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    setMenu(false);
                    onPlay(s);
                  }}
                >
                  <strong>{s.title}</strong>
                  <span>{s.blurb}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <button className="btn ghost" onClick={onReset} disabled={playing} title="Start over with a fresh group">
          ↺ Reset
        </button>
        <span className={`busy ${busy ? "on" : ""}`} aria-live="polite">
          {busy ? "working…" : ""}
        </span>
      </div>
    </header>
  );
}
