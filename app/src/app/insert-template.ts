export interface ExpandedInsertTemplate {
  text: string;
  cursor: number;
}

const CURSOR_MARKER = "${1}";
const CURSOR_SENTINEL = "\u0001";

export function lineIndent(text: string): string {
  const match = /^[ \t]*/.exec(text);
  return match ? match[0] : "";
}

export function expandInsertTemplate(
  template: string,
  selection: string,
  baseIndent = "",
): ExpandedInsertTemplate {
  let text = template.replace(/\r\n/g, "\n");
  const markerAt = text.indexOf(CURSOR_MARKER);
  if (markerAt >= 0) {
    text =
      text.slice(0, markerAt) +
      CURSOR_SENTINEL +
      text.slice(markerAt + CURSOR_MARKER.length).split(CURSOR_MARKER).join("");
  }
  text = text.replace(/\{selection\}/g, () => selection);
  if (baseIndent && text.includes("\n")) {
    const lines = text.split("\n");
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].length > 0) lines[i] = baseIndent + lines[i];
    }
    text = lines.join("\n");
  }
  const sentinelAt = text.indexOf(CURSOR_SENTINEL);
  if (sentinelAt >= 0) {
    return {
      text: text.slice(0, sentinelAt) + text.slice(sentinelAt + 1),
      cursor: sentinelAt,
    };
  }
  return { text, cursor: text.length };
}
