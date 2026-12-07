/** Terminal rendering for the CLI simulator: chat bubbles, X-ray tables and an ASCII heatmap. */
import pc from "picocolors";
import { DateTime } from "luxon";
import type { Button } from "../core/platform";
import type { Constraint, ScoredSlot } from "../core/types";
import { describeConstraint } from "../core/describe";

const PALETTE = [pc.magenta, pc.blue, pc.green, pc.yellow, pc.cyan, pc.red];

export function colorFor(index: number): (s: string) => string {
  return PALETTE[index % PALETTE.length]!;
}

/** Neutral markup → ANSI: **bold**, __italic__, {{u:id|name}} mentions. */
export function rich(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, (_, t: string) => pc.bold(t))
    .replace(/__(.+?)__/g, (_, t: string) => pc.italic(t))
    .replace(/\{\{u:[^|}]+\|([^}]+)\}\}/g, (_, n: string) => pc.cyan(`@${n}`));
}

export function buttonsLine(rows: Button[][], indent: string): string {
  if (!rows.length) return "";
  return rows.map((r) => indent + r.map((b) => pc.dim(`[ ${b.label} ]`)).join(" ")).join("\n");
}

export function box(title: string, body: string[], color: (s: string) => string = pc.dim): string {
  const width = Math.max(visibleWidth(title) + 4, ...body.map((l) => visibleWidth(l) + 2), 40);
  const top = color(`╭─ ${title} ${"─".repeat(Math.max(0, width - visibleWidth(title) - 3))}╮`);
  const lines = body.map((l) => `${color("│")} ${l}${" ".repeat(Math.max(0, width - visibleWidth(l) - 1))}${color("│")}`);
  const bottom = color(`╰${"─".repeat(width)}╯`);
  return [top, ...lines, bottom].join("\n");
}

/** Display width: emoji count double, variation selectors and joiners count zero. */
export function visibleWidth(s: string): number {
  let w = 0;
  for (const ch of stripAnsi(s)) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0xfe0f || cp === 0x200d) continue;
    w += cp >= 0x1f000 || (cp >= 0x2600 && cp <= 0x27bf) || (cp >= 0x2b00 && cp <= 0x2bff) || cp === 0x23f0 || cp === 0x23f1 ? 2 : 1;
  }
  return w;
}

export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

export function bar(p: number, width = 10): string {
  const n = Math.round(Math.max(0, Math.min(1, p)) * width);
  const color = p >= 0.9 ? pc.green : p >= 0.6 ? pc.yellow : pc.red;
  return color("█".repeat(n)) + pc.dim("░".repeat(width - n));
}

export function constraintTable(constraints: Constraint[], name: (uid: string) => string, tz: string): string[] {
  if (constraints.length === 0) return [pc.dim("(nothing yet)")];
  return constraints.map((c) => {
    const badge = c.confirmed ? pc.green("✓ from a vote") : pc.dim("· inferred");
    return `${pc.bold(name(c.userId).padEnd(6))} ${describeConstraint(c, tz).padEnd(44)} ${bar(c.confidence)} ${String(Math.round(c.confidence * 100)).padStart(3)}%  ${badge}`;
  });
}

const SHADES = [" ", "░", "▒", "▓", "█"];

/** Day × start-time heatmap of expected attendance, with option letters pinned. */
export function heatmap(grid: ScoredSlot[], picks: { letter: string; start: string }[], tz: string): string[] {
  if (grid.length === 0) return [pc.dim("(no candidate times)")];
  const days = [...new Set(grid.map((g) => g.dayKey))].sort();
  const times = [...new Set(grid.map((g) => g.localStart))].sort();
  const cell = new Map(grid.map((g) => [`${g.dayKey} ${g.localStart}`, g]));
  const pinned = new Map(picks.map((p) => [p.start, p.letter]));
  const colW = 7;
  const head = "       " + days.map((d) => DateTime.fromISO(d, { zone: tz }).toFormat("ccc d").padEnd(colW)).join("");
  const rows = times.map((t) => {
    const cells = days.map((d) => {
      const g = cell.get(`${d} ${t}`);
      if (!g) return " ".repeat(colW);
      const ratio = g.total ? g.expected / g.total : 0;
      const shade = SHADES[Math.min(4, Math.round(ratio * 4))]!;
      const color = g.hardFail ? pc.red : ratio >= 0.8 ? pc.green : ratio >= 0.6 ? pc.yellow : pc.red;
      const pin = pinned.get(g.start);
      const body = pin ? pc.bold(pc.inverse(` ${pin} `)) + color(shade.repeat(2)) : color(shade.repeat(5));
      return body + "  ";
    });
    return `${pc.dim(t)}  ${cells.join("")}`;
  });
  const legend = pc.dim(`expected attendance: ${SHADES.slice(1).join("")} low → high · ${pc.inverse(" A ")} = option on the ballot`);
  return [head, ...rows, "", legend];
}
