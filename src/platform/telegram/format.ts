import type { Button } from "../../core/platform";

const MENTION = /\{\{u:([^|}]+)\|([^}]*)\}\}/g;

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function inline(s: string): string {
  return escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/gs, "<b>$1</b>")
    .replace(/__(.+?)__/gs, "<i>$1</i>");
}

/** Converts the engine's neutral markup to Telegram HTML (parse_mode: "HTML"). */
export function toTelegramHtml(text: string): string {
  let out = "";
  let last = 0;
  MENTION.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MENTION.exec(text))) {
    out += inline(text.slice(last, m.index));
    const userId = m[1]!;
    const name = escapeHtml(m[2]!);
    const numeric = userId.startsWith("tg:") ? userId.slice(3) : null;
    out += numeric && /^\d+$/.test(numeric) ? `<a href="tg://user?id=${numeric}">${name}</a>` : name;
    last = m.index + m[0].length;
  }
  out += inline(text.slice(last));
  return out;
}

export function toInlineKeyboard(buttons: Button[][] | undefined) {
  if (!buttons?.length) return undefined;
  return {
    inline_keyboard: buttons.map((row) =>
      row.map((b) => (b.url ? { text: b.label, url: b.url } : { text: b.label, callback_data: (b.data ?? "noop").slice(0, 64) })),
    ),
  };
}
