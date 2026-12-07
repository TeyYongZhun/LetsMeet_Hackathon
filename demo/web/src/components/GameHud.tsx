import { useEffect, useRef, useState } from "react";
import confetti from "canvas-confetti";
import type { StudioSnapshot } from "../../../../src/platform/web/protocol";
import { ACHIEVEMENTS, levelOf, questOf, reactionOf, type Mood } from "../game";
import type { Game, GameToast } from "../useGame";
import { Mascot } from "./Mascot";

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const MOOD_LABEL: Record<Mood, string> = {
  sleepy: "😴 napping",
  happy: "😊 chillin'",
  curious: "👀 curious",
  thinking: "🤔 thinking",
  proud: "✨ proud",
  shield: "🛡️ defending",
  party: "🎉 partying",
  shrug: "🙈 ignoring",
  sad: "🥲 bummed",
};

/** Reveals a line letter by letter, like a game dialogue box. */
export function Typewriter({ text }: { text: string }) {
  const [n, setN] = useState(text.length);
  useEffect(() => {
    if (reduced()) {
      setN(text.length);
      return;
    }
    setN(0);
    let i = 0;
    const step = Math.max(8, Math.min(22, 900 / text.length));
    const h = setInterval(() => {
      i += 1;
      setN(i);
      if (i >= text.length) clearInterval(h);
    }, step);
    return () => clearInterval(h);
  }, [text]);
  return (
    <span className="typewriter" aria-label={text}>
      <span aria-hidden>{text.slice(0, n)}</span>
      <span className="tw-ghost" aria-hidden>
        {text.slice(n)}
      </span>
    </span>
  );
}

export function GameHud({ state, game }: { state: StudioSnapshot; game: Game }) {
  const { mood, line } = reactionOf(state);
  const lv = levelOf(game.xp);
  const quest = questOf(state);
  const got = ACHIEVEMENTS.filter((a) => game.unlocked.has(a.id)).length;

  return (
    <div className="hud">
      <div className="hud-buddy">
        <div className="buddy-stage">
          <Mascot mood={mood} size={92} />
        </div>
        <div className="speech" role="status" aria-live="polite">
          <div className="speech-name">
            Meetie <span>· the LetsMeet bot, thinking out loud</span>
            <span className={`speech-mood mood-${mood}`} key={mood}>
              {MOOD_LABEL[mood]}
            </span>
          </div>
          <div className="speech-line">
            <Typewriter text={line} />
          </div>
        </div>
      </div>

      <div className="hud-level">
        <div className="lv-top">
          <span className="lv-badge" key={lv.n}>
            LV {lv.n}
          </span>
          <span className="lv-title">{lv.title}</span>
          <span className="lv-xp">
            <strong>{game.xp}</strong> XP
            {game.gain && (
              <span className="xp-pop" key={game.gain.key}>
                +{game.gain.amount}
              </span>
            )}
          </span>
        </div>
        <div className="xp-bar" role="progressbar" aria-label="Experience" aria-valuemin={lv.floor} aria-valuemax={lv.next ?? game.xp} aria-valuenow={game.xp}>
          <div className="xp-fill" style={{ width: `${Math.max(3, lv.pct * 100)}%` }} />
        </div>
        <div className="lv-next">
          <span>{lv.next ? `${lv.next - game.xp} XP to level ${lv.n + 1}` : "Max level. Legendary!"}</span>
          <span className="lv-trophies">
            🏆 {got}/{ACHIEVEMENTS.length} trophies
          </span>
        </div>
        <div className="trophies" aria-label={`Trophies: ${got} of ${ACHIEVEMENTS.length}`}>
          {ACHIEVEMENTS.map((a) => {
            const on = game.unlocked.has(a.id);
            return (
              <span key={a.id} className={`trophy ${on ? "on" : ""}`} tabIndex={0} aria-label={`${a.name}${on ? "" : " (locked)"}: ${a.desc}`}>
                <span className="trophy-icon">{on ? a.icon : "?"}</span>
                <span className="trophy-tip" role="tooltip">
                  <strong>
                    {on ? a.icon : "🔒"} {a.name}
                  </strong>
                  {a.desc}
                </span>
              </span>
            );
          })}
        </div>
      </div>

      <div className={`quest ${quest.done ? "complete" : ""}`}>
        <div className="quest-head">
          <span className="quest-tag">🗺️ Quest</span>
          <strong>Get the {state.group.title.replace(/^[^\p{L}\p{N}]+/u, "")} together</strong>
          <span className="quest-count">
            {Math.min(quest.current, quest.steps.length)}/{quest.steps.length}
          </span>
        </div>
        <div className="quest-track">
          <div className="quest-rail">
            <div className="quest-fill" style={{ width: `${quest.progress * 100}%` }} />
          </div>
          <ol className="quest-steps">
            {quest.steps.map((s, i) => (
              <li key={s.label} className={`qs ${s.done ? "done" : i === quest.current ? "current" : ""}`}>
                <span className="qs-dot">{s.done ? <span className="qs-check">✓</span> : s.icon}</span>
                <span className="qs-label">{s.label}</span>
                <span className="qs-sub">{s.sub}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

/** At most three on screen; the rest wait their turn. */
export function GameToasts({ toasts, onDone }: { toasts: GameToast[]; onDone: (key: number) => void }) {
  return (
    <div className="game-toasts" aria-live="polite">
      {toasts.slice(0, 3).map((t, i) => (
        <ToastCard key={t.key} t={t} delay={i * 350} onDone={onDone} />
      ))}
    </div>
  );
}

function ToastCard({ t, delay: initialDelay, onDone }: { t: GameToast; delay: number; onDone: (key: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Fixed at mount, so a toast moving up the stack keeps its timer and doesn't re-burst.
  const [delay] = useState(initialDelay);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const burst = setTimeout(() => {
      const r = ref.current?.getBoundingClientRect();
      if (!r || reduced()) return;
      void confetti({
        particleCount: t.kind === "level" ? 70 : 36,
        spread: 70,
        startVelocity: 26,
        scalar: 0.75,
        ticks: 120,
        origin: { x: (r.left + 30) / innerWidth, y: (r.top + r.height / 2) / innerHeight },
        colors: ["#ffc94d", "#ff8fb1", "#b3a4ff", "#5be3c0", "#7cc4ff"],
      });
    }, delay + 120);
    const bye = setTimeout(() => done.current(t.key), delay + 3800);
    return () => {
      clearTimeout(burst);
      clearTimeout(bye);
    };
  }, [t, delay]);

  return (
    <div ref={ref} className={`game-toast gt-${t.kind}`} style={{ animationDelay: `${delay}ms` }} onClick={() => onDone(t.key)}>
      <span className="gt-medal" style={{ animationDelay: `${delay + 150}ms` }}>
        {t.kind === "trophy" ? t.a.icon : "⭐"}
      </span>
      <span className="gt-text">
        <span className="gt-kicker">{t.kind === "trophy" ? "Trophy unlocked!" : "Level up!"}</span>
        <strong>{t.kind === "trophy" ? t.a.name : `Level ${t.n} · ${t.title}`}</strong>
        <span className="gt-desc">{t.kind === "trophy" ? t.a.desc : "Meetie is getting good at this."}</span>
      </span>
    </div>
  );
}
