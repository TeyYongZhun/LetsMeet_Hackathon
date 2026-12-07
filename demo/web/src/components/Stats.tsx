import type { StudioSnapshot } from "../../../../src/platform/web/protocol";
import { minutes, pct } from "../format";
import { ACHIEVEMENTS, levelOf } from "../game";
import type { Game } from "../useGame";

export function Stats({ state, game }: { state: StudioSnapshot; game: Game }) {
  const s = state.stats;
  const tiles: { icon: string; label: string; value: string; note: string }[] = [
    { icon: "🚀", label: "Plans started", value: String(s.plansCreated), note: "from intent prompts and /plan" },
    { icon: "🔒", label: "Plans locked", value: String(s.plansLocked), note: "enough people picked the same time" },
    { icon: "⚖️", label: "Locked by most votes", value: String(s.lockedByMostVotes), note: "decided automatically when voting closed" },
    { icon: "⏱️", label: "Median time to lock", value: minutes(s.medianMinutesToLock), note: "from hangout intent to lock" },
    { icon: "💬", label: "Median messages to lock", value: s.medianMessagesToLock === null ? "–" : String(Math.round(s.medianMessagesToLock)), note: "group messages between intent and lock" },
    { icon: "✅", label: "Still on at 24h reminder", value: pct(s.stillOnPct), note: "locked plans not rescheduled" },
    { icon: "🚪", label: "Opt-out rate", value: pct(s.optOutRate), note: "members who opted out" },
    { icon: "👢", label: "Bot removed", value: String(s.muteCount), note: "times kicked from the group: the strongest mute signal" },
    { icon: "🙅", label: "Prompt declined", value: pct(s.promptDeclineRate), note: '"No thanks" on "find a time?"' },
    { icon: "🛡️", label: "Blocked attributions", value: String(s.blockedAttributions), note: "model output about someone else, dropped" },
  ];
  const lv = levelOf(game.xp);
  const got = ACHIEVEMENTS.filter((a) => game.unlocked.has(a.id)).length;
  return (
    <div className="stats">
      <div className="score-hero">
        <div className="score-lv">
          <span>LV</span>
          <strong>{lv.n}</strong>
        </div>
        <div>
          <div className="score-title">{lv.title}</div>
          <div className="muted">
            {game.xp} XP earned this session · {got}/{ACHIEVEMENTS.length} trophies
          </div>
        </div>
      </div>

      <h3 className="section-title">📊 Admin scoreboard</h3>
      <p className="muted small">
        How planning is going in this group. Computed from the <code>events</code> table, which holds counts and ids only, never user text.
      </p>
      <div className="tiles">
        {tiles.map((t) => (
          <div className="tile" key={t.label}>
            <div className="tile-top">
              <span className="tile-icon">{t.icon}</span>
              <span className="tile-label">{t.label}</span>
            </div>
            <div className="tile-value">{t.value}</div>
            <div className="tile-note">{t.note}</div>
          </div>
        ))}
      </div>

      <h3 className="section-title">🏆 Trophy case</h3>
      <div className="trophy-case">
        {ACHIEVEMENTS.map((a) => {
          const on = game.unlocked.has(a.id);
          return (
            <div key={a.id} className={`case-item ${on ? "on" : ""}`}>
              <span className="case-medal">{on ? a.icon : "🔒"}</span>
              <div>
                <strong>{on ? a.name : "???"}</strong>
                <div className="muted small">{a.desc}</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
