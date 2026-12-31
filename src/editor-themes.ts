import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import { oneDark } from "@codemirror/theme-one-dark";
import type { Extension } from "@codemirror/state";

export type EditorPalette =
  | "auto"
  | "one-dark"
  | "solarized-dark"
  | "solarized-light"
  | "github-light";

interface Palette {
  dark: boolean;
  bg: string;
  fg: string;
  gutter: string;
  active: string;
  selection: string;
  keyword: string;
  string: string;
  comment: string;
  number: string;
  type: string;
  heading: string;
  link: string;
  operator: string;
}

const SOLARIZED_DARK: Palette = {
  dark: true,
  bg: "#002b36",
  fg: "#93a1a1",
  gutter: "#586e75",
  active: "rgba(255, 255, 255, 0.04)",
  selection: "rgba(88, 110, 117, 0.5)",
  keyword: "#859900",
  string: "#2aa198",
  comment: "#586e75",
  number: "#d33682",
  type: "#b58900",
  heading: "#268bd2",
  link: "#268bd2",
  operator: "#6c71c4",
};

const SOLARIZED_LIGHT: Palette = {
  dark: false,
  bg: "#fdf6e3",
  fg: "#586e75",
  gutter: "#93a1a1",
  active: "rgba(0, 0, 0, 0.03)",
  selection: "rgba(147, 161, 161, 0.35)",
  keyword: "#859900",
  string: "#2aa198",
  comment: "#93a1a1",
  number: "#d33682",
  type: "#b58900",
  heading: "#268bd2",
  link: "#268bd2",
  operator: "#6c71c4",
};

const GITHUB_LIGHT: Palette = {
  dark: false,
  bg: "#ffffff",
  fg: "#1f2328",
  gutter: "#6e7781",
  active: "#f6f8fa",
  selection: "#b6d7ff",
  keyword: "#cf222e",
  string: "#0a3069",
  comment: "#6e7781",
  number: "#0550ae",
  type: "#953800",
  heading: "#0550ae",
  link: "#0969da",
  operator: "#8250df",
};

const PALETTES: Record<string, Palette> = {
  "solarized-dark": SOLARIZED_DARK,
  "solarized-light": SOLARIZED_LIGHT,
  "github-light": GITHUB_LIGHT,
};

const baseColorTheme = EditorView.theme({
  "&": { backgroundColor: "var(--editor-bg)", color: "var(--fg)" },
  ".cm-gutters": {
    backgroundColor: "var(--editor-bg)",
    color: "var(--muted)",
    border: "none",
  },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--active-line)",
    color: "var(--fg)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "var(--selection)",
  },
  ".cm-content": { caretColor: "var(--fg)" },
});

function paletteExtensions(palette: Palette): Extension[] {
  const theme = EditorView.theme(
    {
      "&": { backgroundColor: palette.bg, color: palette.fg },
      ".cm-gutters": {
        backgroundColor: palette.bg,
        color: palette.gutter,
        border: "none",
      },
      ".cm-activeLine": { backgroundColor: palette.active },
      ".cm-activeLineGutter": {
        backgroundColor: palette.active,
        color: palette.fg,
      },
      ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
        backgroundColor: palette.selection,
      },
      ".cm-content": { caretColor: palette.fg },
    },
    { dark: palette.dark },
  );
  const highlight = HighlightStyle.define([
    { tag: [t.keyword, t.modifier, t.operatorKeyword], color: palette.keyword },
    { tag: [t.string, t.special(t.string)], color: palette.string },
    {
      tag: [t.comment, t.lineComment, t.blockComment],
      color: palette.comment,
      fontStyle: "italic",
    },
    { tag: [t.number, t.bool, t.null], color: palette.number },
    { tag: [t.typeName, t.className, t.namespace], color: palette.type },
    { tag: [t.heading, t.strong], color: palette.heading, fontWeight: "600" },
    { tag: [t.link, t.url], color: palette.link },
    { tag: [t.operator, t.punctuation], color: palette.operator },
    { tag: [t.emphasis], fontStyle: "italic" },
  ]);
  return [theme, syntaxHighlighting(highlight)];
}

export function editorPaletteExtensions(
  palette: EditorPalette,
  resolvedDark: boolean,
): Extension[] {
  if (palette === "auto") {
    return resolvedDark ? [baseColorTheme, oneDark] : [baseColorTheme];
  }
  if (palette === "one-dark") return [oneDark];
  return paletteExtensions(PALETTES[palette]);
}

export interface PalettePreview {
  bg: string;
  colors: string[];
}

function previewOf(p: Palette): PalettePreview {
  return {
    bg: p.bg,
    colors: [p.fg, p.keyword, p.string, p.number, p.type, p.heading, p.comment],
  };
}

const ONE_DARK_PREVIEW: PalettePreview = {
  bg: "#282c34",
  colors: ["#abb2bf", "#c678dd", "#98c379", "#d19a66", "#e5c07b", "#61afef", "#5c6370"],
};

export function palettePreview(id: EditorPalette): PalettePreview | null {
  if (id === "one-dark") return ONE_DARK_PREVIEW;
  const palette = PALETTES[id];
  return palette ? previewOf(palette) : null;
}
