import { Fragment, type ReactNode } from "react";

/**
 * Renders the engine's neutral markup as React (never innerHTML):
 * **bold**, __italic__, {{u:id|name}} mentions, line breaks.
 */
export function Rich({ text, mentionColor }: { text: string; mentionColor?: (name: string) => string | undefined }) {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, i) => (
        <Fragment key={i}>
          {i > 0 && <br />}
          {inline(line, mentionColor)}
        </Fragment>
      ))}
    </>
  );
}

const TOKEN = /(\*\*(.+?)\*\*|__(.+?)__|\{\{u:[^|}]+\|([^}]+)\}\})/g;

function inline(line: string, mentionColor?: (name: string) => string | undefined): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of line.matchAll(TOKEN)) {
    if (m.index > last) out.push(line.slice(last, m.index));
    if (m[2] !== undefined) out.push(<strong key={k++}>{inline(m[2], mentionColor)}</strong>);
    else if (m[3] !== undefined) out.push(<em key={k++}>{m[3]}</em>);
    else if (m[4] !== undefined) {
      out.push(
        <span key={k++} className="mention" style={{ color: mentionColor?.(m[4]) }}>
          @{m[4]}
        </span>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

/** Plain text (for previews and tooltips). */
export function plain(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1").replace(/\{\{u:[^|}]+\|([^}]+)\}\}/g, "@$1");
}
