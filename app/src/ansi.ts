interface Style {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  reverse: boolean;
}

const ANSI_COLORS = [
  "#1b1b1b",
  "#c0392b",
  "#27ae60",
  "#b8860b",
  "#2f6fb0",
  "#8e44ad",
  "#168f9a",
  "#b8b8b8",
  "#666666",
  "#e74c3c",
  "#2ecc71",
  "#e0b84c",
  "#5dade2",
  "#af7ac5",
  "#48c9b0",
  "#ffffff",
];

function emptyStyle(): Style {
  return { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, reverse: false };
}

function color256(index: number): string {
  if (index < 16) return ANSI_COLORS[index] ?? "#b8b8b8";
  if (index < 232) {
    const value = index - 16;
    const r = Math.floor(value / 36);
    const g = Math.floor((value % 36) / 6);
    const b = value % 6;
    const level = (part: number) => (part === 0 ? 0 : 55 + part * 40);
    return `rgb(${level(r)}, ${level(g)}, ${level(b)})`;
  }
  const gray = 8 + (index - 232) * 10;
  return `rgb(${gray}, ${gray}, ${gray})`;
}

function applySgr(style: Style, params: string): Style {
  const values = params === "" ? [0] : params.split(";").map((part) => Number(part || "0"));
  let out = { ...style };
  for (let index = 0; index < values.length; index += 1) {
    const code = Number.isFinite(values[index]) ? values[index] : 0;
    if (code === 0) out = emptyStyle();
    else if (code === 1) out.bold = true;
    else if (code === 2) out.dim = true;
    else if (code === 3) out.italic = true;
    else if (code === 4) out.underline = true;
    else if (code === 7) out.reverse = true;
    else if (code === 22) {
      out.bold = false;
      out.dim = false;
    } else if (code === 23) out.italic = false;
    else if (code === 24) out.underline = false;
    else if (code === 27) out.reverse = false;
    else if (code >= 30 && code <= 37) out.fg = ANSI_COLORS[code - 30] ?? null;
    else if (code === 39) out.fg = null;
    else if (code >= 40 && code <= 47) out.bg = ANSI_COLORS[code - 30] ?? null;
    else if (code === 49) out.bg = null;
    else if (code >= 90 && code <= 97) out.fg = ANSI_COLORS[code - 90 + 8] ?? null;
    else if (code >= 100 && code <= 107) out.bg = ANSI_COLORS[code - 100 + 8] ?? null;
    else if (code === 38 || code === 48) {
      const target = code === 38 ? "fg" : "bg";
      const mode = values[index + 1];
      if (mode === 5) {
        out[target] = color256(values[index + 2] ?? 0);
        index += 2;
      } else if (mode === 2) {
        const r = Math.min(255, Math.max(0, values[index + 2] ?? 0));
        const g = Math.min(255, Math.max(0, values[index + 3] ?? 0));
        const b = Math.min(255, Math.max(0, values[index + 4] ?? 0));
        out[target] = `rgb(${r}, ${g}, ${b})`;
        index += 4;
      }
    }
  }
  return out;
}

function styleKey(style: Style): string {
  return `${style.fg}|${style.bg}|${style.bold}|${style.dim}|${style.italic}|${style.underline}|${style.reverse}`;
}

function makeSpan(style: Style, text: string): HTMLSpanElement | Text {
  if (!style.fg && !style.bg && !style.bold && !style.dim && !style.italic && !style.underline && !style.reverse) {
    return document.createTextNode(text);
  }
  const span = document.createElement("span");
  span.textContent = text;
  if (style.bold) span.style.fontWeight = "700";
  if (style.dim) span.style.opacity = "0.7";
  if (style.italic) span.style.fontStyle = "italic";
  if (style.underline) span.style.textDecoration = "underline";
  if (style.reverse) {
    span.style.color = style.bg ?? "#111111";
    span.style.backgroundColor = style.fg ?? "#eeeeee";
  } else {
    if (style.fg) span.style.color = style.fg;
    if (style.bg) span.style.backgroundColor = style.bg;
  }
  return span;
}

export function renderTerminalText(container: HTMLElement, input: string) {
  container.replaceChildren();
  const fragment = document.createDocumentFragment();
  let style = emptyStyle();
  let buffer = "";
  let bufferKey = styleKey(style);
  let activeStyle = style;
  let pendingOverstrike: string | null = null;
  let lastPlain = "";

  const flush = () => {
    if (!buffer) return;
    fragment.appendChild(makeSpan(activeStyle, buffer));
    buffer = "";
  };
  const appendChar = (ch: string) => {
    let charStyle = style;
    if (pendingOverstrike !== null) {
      if (pendingOverstrike === "_") charStyle = { ...style, underline: true };
      else if (pendingOverstrike === ch) charStyle = { ...style, bold: true };
      pendingOverstrike = null;
    }
    const key = styleKey(charStyle);
    if (key !== bufferKey) {
      flush();
      bufferKey = key;
    }
    if (!buffer) activeStyle = charStyle;
    buffer += ch;
    lastPlain = ch;
  };

  let index = 0;
  while (index < input.length) {
    const ch = input[index];
    if (ch === "\u001b") {
      if (input[index + 1] === "[") {
        const match = input.slice(index + 2).match(/^[0-9;?]*m/);
        if (match) {
          flush();
          style = applySgr(style, match[0].slice(0, -1).replace(/^\?/, ""));
          bufferKey = styleKey(style);
          index += 2 + match[0].length;
          continue;
        }
      }
      index += 1;
      continue;
    }
    if (ch === "\b") {
      if (buffer.length > 0) {
        pendingOverstrike = buffer[buffer.length - 1];
        buffer = buffer.slice(0, -1);
      } else if (lastPlain) {
        pendingOverstrike = lastPlain;
      }
      index += 1;
      continue;
    }
    if (ch === "\r") {
      index += 1;
      continue;
    }
    appendChar(ch);
    index += 1;
  }
  flush();
  container.appendChild(fragment);
}
