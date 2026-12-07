import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import confetti from "canvas-confetti";
import type { Button } from "../../../src/core/platform";
import type { ChatMsg } from "../../../src/platform/web/protocol";
import { Availability } from "./components/Availability";
import { Brain } from "./components/Brain";
import { GameHud, GameToasts, Typewriter } from "./components/GameHud";
import { Mascot } from "./components/Mascot";
import type { MsgCtx } from "./components/Message";
import { Phone } from "./components/Phone";
import { Privacy } from "./components/Privacy";
import { Stats } from "./components/Stats";
import { TopBar } from "./components/TopBar";
import { reactionOf } from "./game";
import { SCENARIOS, type Scenario, type ScenarioApi, type Spot, type XrayTab } from "./scenarios";
import { useGame } from "./useGame";
import { useStudio } from "./useStudio";

const TABS: { id: XrayTab; icon: string; label: string }[] = [
  { id: "brain", icon: "🧠", label: "Brain" },
  { id: "availability", icon: "📅", label: "Availability" },
  { id: "privacy", icon: "🔐", label: "Privacy" },
  { id: "stats", icon: "🏆", label: "Scoreboard" },
];

const LEVEL_CARDS = [
  { kicker: "Level 1", icon: "🌴", tone: "teal" },
  { kicker: "Level 2", icon: "🔥", tone: "amber" },
  { kicker: "Boss level", icon: "🛡️", tone: "pink" },
];

interface Playback {
  scenario: Scenario;
  index: number;
  caption: string;
  principle?: string;
  paused: boolean;
}

export function App() {
  const { state, stateRef, now, busy, connected, act } = useStudio();
  const game = useGame(state);
  const [tab, setTab] = useState<XrayTab>("brain");
  const [viewer, setViewer] = useState("ana");
  const [draft, setDraft] = useState("");
  const [typing, setTyping] = useState<string | null>(null);
  const [spot, setSpot] = useState<Spot>(null);
  const [toast, setToast] = useState<{ persona: string; text: string } | null>(null);
  const [playback, setPlayback] = useState<Playback | null>(null);
  const [welcome, setWelcome] = useState(true);
  const [speed, setSpeed] = useState(1);
  const control = useRef({ stop: false, paused: false, skip: false, speed: 1 });
  const lastToast = useRef(0);
  const seenLocks = useRef<Set<string> | null>(null);
  const phoneRef = useRef<HTMLDivElement>(null);

  // Toasts (button feedback) from the server.
  useEffect(() => {
    const t = state?.toasts.at(-1);
    if (!t || t.id <= lastToast.current) return;
    lastToast.current = t.id;
    setToast({ persona: t.persona, text: t.text });
    const h = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(h);
  }, [state?.toasts]);

  // Confetti when a plan locks.
  useEffect(() => {
    if (!state) return;
    const locks = state.chats.group.filter((m) => m.kind === "lock" && m.meta && (m.meta as { when?: string }).when).map((m) => m.id);
    if (seenLocks.current === null) {
      seenLocks.current = new Set(locks);
      return;
    }
    const fresh = locks.filter((id) => !seenLocks.current!.has(id));
    for (const id of fresh) seenLocks.current.add(id);
    if (fresh.length && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const r = phoneRef.current?.getBoundingClientRect();
      const origin = r ? { x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height * 0.55) / innerHeight } : { x: 0.25, y: 0.6 };
      void confetti({ particleCount: 160, spread: 80, startVelocity: 42, origin, colors: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#9887ef"] });
      setTimeout(() => void confetti({ particleCount: 90, spread: 120, origin, scalar: 0.8 }), 300);
    }
  }, [state]);

  const onButton = useCallback(
    (msg: ChatMsg, b: Button) => {
      if (b.url) {
        window.open(b.url, "_blank", "noopener,noreferrer");
        return;
      }
      if (b.data) void act({ t: "tap", persona: viewer, chatId: msg.chatId, messageId: msg.id, data: b.data });
    },
    [act, viewer],
  );

  const send = useCallback(
    async (text: string) => {
      setDraft("");
      await act({ t: "say", persona: viewer, text });
    },
    [act, viewer],
  );

  // ---------- scenario playback ----------

  const sleep = useCallback(async (ms: number) => {
    const c = control.current;
    let left = ms / c.speed;
    while (left > 0) {
      if (c.stop) throw new Error("stopped");
      if (c.skip) {
        c.skip = false;
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
      if (!c.paused) left -= 50;
    }
  }, []);

  const play = useCallback(
    async (scenario: Scenario) => {
      setWelcome(false);
      control.current = { stop: false, paused: false, skip: false, speed: control.current.speed };
      setPlayback({ scenario, index: 0, caption: "Starting with a fresh group…", paused: false });
      game.reset();
      await act({ t: "reset" });
      await act({ t: "llm", mode: "heuristic" });
      seenLocks.current = null;
      await sleep(900);
      const api: ScenarioApi = {
        act,
        state: () => stateRef.current,
        caption: (caption, principle) => setPlayback((p) => (p ? { ...p, caption, principle } : p)),
        focus: ({ tab: t, spot: s }) => {
          if (t) setTab(t);
          if (s !== undefined) setSpot(s);
        },
        viewer: setViewer,
        type: async (persona, text) => {
          setTyping(persona);
          const step = Math.max(12, Math.min(32, 1100 / text.length));
          for (let i = 1; i <= text.length; i++) {
            setDraft(text.slice(0, i));
            await sleep(step);
          }
          await sleep(220);
          setDraft("");
          setTyping(null);
        },
        sleep,
      };
      try {
        for (const [i, step] of scenario.steps.entries()) {
          setPlayback((p) => (p ? { ...p, index: i, caption: step.caption, principle: step.principle } : p));
          await sleep(500);
          if (step.run) await step.run(api);
          await sleep(step.hold ?? 2200);
        }
        setPlayback((p) => (p ? { ...p, index: scenario.steps.length, caption: "That's the tour! Everything is live: keep chatting, vote, or time travel.", principle: "Your turn" } : p));
        await sleep(3500);
      } catch {
        /* stopped */
      } finally {
        setTyping(null);
        setDraft("");
        setSpot(null);
        setPlayback(null);
      }
    },
    [act, sleep, stateRef, game.reset],
  );

  // ?play=<scenario id> starts a scenario as soon as the studio connects (used to record the demo video).
  const autoplayed = useRef(false);
  useEffect(() => {
    if (autoplayed.current || !state) return;
    const id = new URLSearchParams(window.location.search).get("play");
    const scenario = id ? SCENARIOS.find((s) => s.id === id) : undefined;
    if (!scenario) return;
    autoplayed.current = true;
    void play(scenario);
  }, [state, play]);

  const blocked = useMemo(
    () => new Set((state?.traces ?? []).filter((t) => t.type === "constraint_blocked" && t.data.reason === "attribution" && t.messageId).map((t) => t.messageId!)),
    [state?.traces],
  );

  const ctx: MsgCtx | null = useMemo(
    () => (state && now ? { tz: state.tz, now, personas: state.personas, viewer, plan: state.plan, blocked, onButton } : null),
    [state, now, viewer, blocked, onButton],
  );

  if (!state || !now || !ctx) {
    return (
      <div className="loading">
        <Mascot mood={connected ? "happy" : "sleepy"} size={120} />
        <p>{connected ? "Loading the Demo Studio…" : "Connecting to the Demo Studio server…"}</p>
      </div>
    );
  }

  const narrator = playback ? reactionOf(state).mood : "happy";

  return (
    <div className={`app ${playback ? "is-playing" : ""}`}>
      <TopBar
        state={state}
        now={now}
        act={act}
        busy={busy}
        connected={connected}
        scenarios={SCENARIOS}
        playing={Boolean(playback)}
        onPlay={(s) => void play(s)}
        onReset={() => {
          seenLocks.current = null;
          game.reset();
          void act({ t: "reset" });
        }}
      />
      <main className="columns">
        <div ref={phoneRef} className="col-phone">
          <Phone
            state={state}
            ctx={ctx}
            viewer={viewer}
            setViewer={setViewer}
            draft={draft}
            setDraft={setDraft}
            onSend={(t) => void send(t)}
            typing={typing}
            toast={toast}
            highlight={spot === "phone"}
          />
        </div>
        <section className={`panel xray ${spot === "xray" ? "spotlight" : ""}`} aria-label="X-ray">
          <GameHud state={state} game={game} />
          <div className="xray-head">
            <h2>
              <span aria-hidden>👀</span> X-ray <span className="xray-sub">the bot's-eye view</span>
            </h2>
            <div className="tabs" role="tablist">
              {TABS.map((t) => (
                <button key={t.id} role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? "active" : ""}`} onClick={() => setTab(t.id)}>
                  <span className="tab-icon" aria-hidden>
                    {t.icon}
                  </span>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="xray-body-wrap">
            <div className="xray-body" key={tab}>
              {tab === "brain" && <Brain state={state} act={act} now={now} />}
              {tab === "availability" && <Availability state={state} now={now} />}
              {tab === "privacy" && <Privacy state={state} />}
              {tab === "stats" && <Stats state={state} game={game} />}
            </div>
            <GameToasts toasts={game.toasts} onDone={game.dismiss} />
          </div>
        </section>
      </main>

      {playback && (
        <div className="narration" role="status" aria-live="polite">
          <div className="narr-buddy">
            <Mascot mood={narrator} size={78} />
          </div>
          <div className="narr-main">
            <div className="narr-top">
              <span className="narr-name">Meetie</span>
              {playback.principle && <span className="principle">{playback.principle}</span>}
              <span className="narr-step">
                {playback.scenario.title} · {Math.min(playback.index + 1, playback.scenario.steps.length)}/{playback.scenario.steps.length}
              </span>
            </div>
            <div className="narr-caption">
              <Typewriter text={playback.caption} />
            </div>
            <div className="narr-progress" aria-hidden>
              {playback.scenario.steps.map((_, i) => (
                <span key={i} className={i < playback.index ? "done" : i === playback.index ? "now" : ""} />
              ))}
            </div>
            <div className="narr-controls">
              <button
                className="tbtn"
                onClick={() => {
                  control.current.paused = !control.current.paused;
                  setPlayback((p) => (p ? { ...p, paused: control.current.paused } : p));
                }}
              >
                {playback.paused ? "▶ Resume" : "⏸ Pause"}
              </button>
              <button className="tbtn" onClick={() => (control.current.skip = true)}>
                ⏭ Skip wait
              </button>
              <button
                className="tbtn"
                onClick={() => {
                  const next = speed === 1 ? 2 : 1;
                  setSpeed(next);
                  control.current.speed = next;
                }}
              >
                {speed}× speed
              </button>
              <button className="tbtn danger" onClick={() => (control.current.stop = true)}>
                ⏹ Stop
              </button>
            </div>
          </div>
        </div>
      )}

      {welcome && !playback && (
        <div className="welcome-backdrop" onClick={() => setWelcome(false)}>
          <div className="welcome" role="dialog" aria-modal="true" aria-labelledby="welcome-title" onClick={(e) => e.stopPropagation()}>
            <div className="welcome-hero">
              <Mascot mood="party" size={128} />
              <div className="welcome-bubble">Hi! I'm Meetie. I find a time your friends are actually free. Pick a level! 👇</div>
            </div>
            <h1 id="welcome-title">
              <span className="grad-text">LetsMeet</span> turns “we should hang out” into a real plan.
            </h1>
            <p>
              No polls, no links, no DMs. It reads the group chat <strong>only after an admin opts in</strong>, picks up casual availability, and turns the chat into one
              tap-the-times vote and a calendar invite. Everything here runs on the real engine.
            </p>
            <div className="level-select">
              {SCENARIOS.filter((s) => s.id !== "demo-video").map((s, i) => {
                const card = LEVEL_CARDS[i] ?? LEVEL_CARDS[0]!;
                return (
                  <button key={s.id} className={`level-card tone-${card.tone}`} onClick={() => void play(s)}>
                    <span className="lc-kicker">{card.kicker}</span>
                    <span className="lc-icon" aria-hidden>
                      {card.icon}
                    </span>
                    <strong>{s.title.replace(/^[^\p{L}]+/u, "")}</strong>
                    <small>{s.blurb}</small>
                    <span className="lc-play">▶ Play</span>
                  </button>
                );
              })}
            </div>
            <button className="link-btn" onClick={() => setWelcome(false)}>
              or free play: you're Ana (the admin). Tap “Enable” in the chat →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
