import { useEffect, useId, useRef, useState } from "react";
import type { Mood } from "../game";

const INK = "#24204a";

/**
 * Meetie, the LetsMeet mascot: a little calendar page with feelings. Pure SVG, no assets.
 * Pupils follow the pointer; each mood swaps the eyes, mouth and a prop.
 */
export function Mascot({ mood = "happy", size = 72, look = true, className = "" }: { mood?: Mood; size?: number; look?: boolean; className?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const [eye, setEye] = useState({ x: 0, y: 0 });
  const id = useId().replace(/:/g, "");

  useEffect(() => {
    if (!look) return;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height / 2);
        const dist = Math.hypot(dx, dy) || 1;
        const k = Math.min(1, dist / 260);
        setEye({ x: (dx / dist) * 2.6 * k, y: (dy / dist) * 2 * k });
      });
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(raf);
    };
  }, [look]);

  const e = mood === "thinking" ? { x: 2.4, y: -2.6 } : mood === "shrug" ? { x: -2.6, y: 0.6 } : eye;
  const big = mood === "curious";

  return (
    <svg ref={ref} className={`mascot mood-${mood} ${className}`} width={size} height={size} viewBox="0 -10 120 130" role="img" aria-label={`LetsMeet mascot, feeling ${mood}`}>
      <defs>
        <linearGradient id={`b${id}`} x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor="#b3a4ff" />
          <stop offset="1" stopColor="#5b7cf0" />
        </linearGradient>
        <linearGradient id={`h${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff8fb1" />
          <stop offset="1" stopColor="#ffc94d" />
        </linearGradient>
        <linearGradient id={`s${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffe08a" />
          <stop offset="1" stopColor="#f5a524" />
        </linearGradient>
      </defs>
      <ellipse className="m-shadow" cx="60" cy="114" rx="30" ry="4.5" fill="#000" opacity="0.28" />
      <g className="m-float">
        <g className="m-react" key={mood}>
          {/* arms */}
          {mood === "party" || mood === "proud" ? (
            <>
              <path d="M17 70 q-12 -6 -11 -20" stroke="#8b8cf6" strokeWidth="9" strokeLinecap="round" fill="none" />
              <path d="M103 70 q12 -6 11 -20" stroke="#7183f2" strokeWidth="9" strokeLinecap="round" fill="none" />
            </>
          ) : (
            <>
              <path d="M17 74 q-10 5 -8 16" stroke="#8b8cf6" strokeWidth="9" strokeLinecap="round" fill="none" />
              <path d="M103 74 q10 5 8 16" stroke="#7183f2" strokeWidth="9" strokeLinecap="round" fill="none" />
            </>
          )}
          {/* binder rings */}
          <rect x="35" y="6" width="10" height="22" rx="5" fill="#dfe3ff" stroke="#8e95e8" strokeWidth="2" />
          <rect x="75" y="6" width="10" height="22" rx="5" fill="#dfe3ff" stroke="#8e95e8" strokeWidth="2" />
          {/* body + page */}
          <rect x="14" y="17" width="92" height="90" rx="28" fill={`url(#b${id})`} />
          <ellipse cx="33" cy="27" rx="9" ry="4" fill="#fff" opacity="0.35" />
          <rect x="23" y="38" width="74" height="60" rx="21" fill="#fdfcff" />
          {/* cheeks */}
          <ellipse cx="35" cy="77" rx="7.5" ry="4.2" fill="#ff8fb1" opacity="0.6" />
          <ellipse cx="85" cy="77" rx="7.5" ry="4.2" fill="#ff8fb1" opacity="0.6" />
          {/* eyes */}
          <g className="m-eyes">
            {mood === "proud" || mood === "party" ? (
              <>
                <path d="M40 66 q6 -9 12 0" stroke={INK} strokeWidth="4" strokeLinecap="round" fill="none" />
                <path d="M68 66 q6 -9 12 0" stroke={INK} strokeWidth="4" strokeLinecap="round" fill="none" />
              </>
            ) : mood === "sleepy" ? (
              <>
                <path d="M40 63 q6 6 12 0" stroke={INK} strokeWidth="3.6" strokeLinecap="round" fill="none" />
                <path d="M68 63 q6 6 12 0" stroke={INK} strokeWidth="3.6" strokeLinecap="round" fill="none" />
              </>
            ) : (
              <>
                {[46, 74].map((cx) => (
                  <g key={cx} transform={`translate(${e.x} ${e.y})`} style={{ transition: "transform 0.12s ease-out" }}>
                    <ellipse cx={cx} cy="63" rx={big ? 7.2 : 6.2} ry={big ? 8.6 : 7.6} fill={INK} />
                    <circle cx={cx + 2} cy="59.5" r={big ? 2.8 : 2.3} fill="#fff" />
                    <circle cx={cx - 2.2} cy="66.5" r="1.1" fill="#fff" opacity="0.8" />
                  </g>
                ))}
                {mood === "shrug" && (
                  <>
                    <rect x="38" y="52" width="16" height="9" fill="#fdfcff" />
                    <rect x="66" y="52" width="16" height="9" fill="#fdfcff" />
                    <path d="M39 61 h14 M67 61 h14" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
                  </>
                )}
              </>
            )}
          </g>
          {/* brows */}
          {mood === "shield" && <path d="M38 51 l14 5 M82 51 l-14 5" stroke={INK} strokeWidth="3.6" strokeLinecap="round" />}
          {mood === "sad" && <path d="M39 55 l12 -4 M81 55 l-12 -4" stroke={INK} strokeWidth="3.2" strokeLinecap="round" />}
          {/* mouth */}
          {mood === "happy" && <path d="M52 77 q8 8 16 0" stroke={INK} strokeWidth="3.6" strokeLinecap="round" fill="none" />}
          {mood === "proud" && (
            <>
              <path d="M50 75 q10 13 20 0 z" fill={INK} />
              <ellipse cx="60" cy="81.5" rx="4.5" ry="2.4" fill="#ff6b8b" />
            </>
          )}
          {mood === "party" && (
            <>
              <path d="M47 74 q13 18 26 0 z" fill={INK} />
              <ellipse cx="60" cy="83" rx="6" ry="3.2" fill="#ff6b8b" />
            </>
          )}
          {mood === "curious" && <ellipse cx="60" cy="81" rx="4.2" ry="5" fill={INK} />}
          {mood === "thinking" && <path d="M52 81 q4 -3.5 8 0 t8 0" stroke={INK} strokeWidth="3.2" strokeLinecap="round" fill="none" />}
          {mood === "shield" && <path d="M52 81 h16" stroke={INK} strokeWidth="3.6" strokeLinecap="round" />}
          {mood === "shrug" && <path d="M53 80 q7 3.5 14 -2" stroke={INK} strokeWidth="3.4" strokeLinecap="round" fill="none" />}
          {mood === "sad" && <path d="M52 84 q8 -7 16 0" stroke={INK} strokeWidth="3.4" strokeLinecap="round" fill="none" />}
          {mood === "sleepy" && <ellipse cx="60" cy="81" rx="3.2" ry="2.6" fill={INK} />}

          {/* props */}
          {mood === "party" && (
            <g className="m-hat">
              <path d="M60 -5 L75 20 L45 20 Z" fill={`url(#h${id})`} />
              <path d="M53 7 L67 7 M49 14 L71 14" stroke="#fff" strokeWidth="2.4" opacity="0.7" />
              <circle cx="60" cy="-5.5" r="4.2" fill="#fff" />
            </g>
          )}
          {mood === "shield" && (
            <g className="m-shieldprop">
              <path d="M86 70 l14 -6 l14 6 v10 c0 10 -7 16 -14 19 c-7 -3 -14 -9 -14 -19 z" fill={`url(#s${id})`} stroke="#b7791f" strokeWidth="2" />
              <path d="M94 81 l5 5 l9 -10" stroke="#fff" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
            </g>
          )}
          {mood === "sad" && <path className="m-sweat" d="M95 42 q5 7 0 11 q-5 -4 0 -11" fill="#7cc4ff" />}
          {(mood === "curious" || mood === "proud") && (
            <g className="m-sparkle" fill="#ffc94d">
              <path d="M104 22 l2.5 6 l6 2.5 l-6 2.5 l-2.5 6 l-2.5 -6 l-6 -2.5 l6 -2.5 z" />
              <path d="M10 34 l1.6 4 l4 1.6 l-4 1.6 l-1.6 4 l-1.6 -4 l-4 -1.6 l4 -1.6 z" opacity="0.8" />
            </g>
          )}
          {mood === "party" && (
            <g className="m-confetti">
              <rect x="4" y="18" width="5" height="5" rx="1" fill="#ffc94d" transform="rotate(20 6 20)" />
              <rect x="108" y="30" width="5" height="5" rx="1" fill="#5be3c0" transform="rotate(-15 110 32)" />
              <circle cx="102" cy="8" r="3" fill="#ff8fb1" />
              <circle cx="16" cy="4" r="2.6" fill="#7cc4ff" />
            </g>
          )}
        </g>
      </g>
      {mood === "sleepy" && (
        <g className="m-z" fill="#b3a4ff" fontWeight="800" fontFamily="Nunito Variable, system-ui, sans-serif">
          <text x="96" y="22" fontSize="14">z</text>
          <text x="106" y="8" fontSize="18">Z</text>
        </g>
      )}
      {mood === "thinking" && (
        <g className="m-think" fill="#dfe3ff">
          <circle cx="100" cy="24" r="3" />
          <circle cx="106" cy="14" r="4.2" />
          <circle cx="113" cy="2" r="5.4" />
        </g>
      )}
    </svg>
  );
}
