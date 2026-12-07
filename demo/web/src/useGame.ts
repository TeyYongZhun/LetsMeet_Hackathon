import { useCallback, useEffect, useRef, useState } from "react";
import type { StudioSnapshot } from "../../../src/platform/web/protocol";
import { ACHIEVEMENTS, achievementFor, levelOf, stateAchievements, xpFor, type Achievement } from "./game";

export type GameToast = { key: number; kind: "trophy"; a: Achievement } | { key: number; kind: "level"; n: number; title: string };

export interface Game {
  xp: number;
  unlocked: Set<string>;
  /** The latest XP gain, keyed so the "+20 XP" pop re-animates. */
  gain: { key: number; amount: number } | null;
  toasts: GameToast[];
  dismiss: (key: number) => void;
  reset: () => void;
}

/**
 * Accumulates XP and trophies from new traces. Trace seqs are monotonic on the server (even
 * across a reset), so each trace is counted once even though the server keeps only the last 250.
 */
export function useGame(state: StudioSnapshot | null): Game {
  const mem = useRef({ lastSeq: 0, xp: 0, unlocked: new Set<string>(), primed: false, msgs: 0, traces: 0, key: 0 });
  const [view, setView] = useState<{ xp: number; unlocked: Set<string>; gain: Game["gain"] }>({ xp: 0, unlocked: new Set(), gain: null });
  const [toasts, setToasts] = useState<GameToast[]>([]);

  const clear = useCallback(() => {
    const m = mem.current;
    m.xp = 0;
    m.unlocked = new Set();
    setView({ xp: 0, unlocked: new Set(), gain: null });
    setToasts([]);
  }, []);

  useEffect(() => {
    if (!state) return;
    const m = mem.current;
    // A reset clears the server's traces and chat; start the game over with it.
    if (m.primed && (state.traces.length < m.traces || state.chats.group.length < m.msgs)) clear();
    m.traces = state.traces.length;
    m.msgs = state.chats.group.length;

    const before = levelOf(m.xp).n;
    let gain = 0;
    const fresh: string[] = [];
    const unlock = (id: string) => {
      if (m.unlocked.has(id)) return;
      m.unlocked.add(id);
      fresh.push(id);
    };
    for (const t of state.traces) {
      if (t.seq <= m.lastSeq) continue;
      m.lastSeq = t.seq;
      gain += xpFor(t);
      const a = achievementFor(t);
      if (a) unlock(a);
    }
    for (const a of stateAchievements(state)) unlock(a);
    if (!gain && !fresh.length) {
      m.primed = true;
      return;
    }
    m.xp += gain;
    const after = levelOf(m.xp);
    // The first snapshot after a page load only catches up, quietly.
    const loud = m.primed;
    m.primed = true;
    setView({ xp: m.xp, unlocked: new Set(m.unlocked), gain: loud && gain ? { key: ++m.key, amount: gain } : null });
    if (!loud) return;
    const next: GameToast[] = [];
    if (after.n > before) next.push({ key: ++m.key, kind: "level", n: after.n, title: after.title });
    for (const id of fresh) {
      const a = ACHIEVEMENTS.find((x) => x.id === id);
      if (a) next.push({ key: ++m.key, kind: "trophy", a });
    }
    if (next.length) setToasts((ts) => [...ts, ...next].slice(-8));
  }, [state, clear]);

  const dismiss = useCallback((key: number) => setToasts((ts) => ts.filter((t) => t.key !== key)), []);

  return { ...view, toasts, dismiss, reset: clear };
}
