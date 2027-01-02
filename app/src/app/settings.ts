import type { DocThemeColors, DocumentThemeCustom, PdfBg, PluginBuildOverrides, Settings } from "./types";

export const HEX_ACCENT_RE = /^#[0-9a-fA-F]{6}$/;
export function isHexAccent(value: string): boolean {
  return HEX_ACCENT_RE.test(value);
}
export function normalizeAccent(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return isHexAccent(trimmed) ? trimmed.toLowerCase() : "";
}
export function accentForeground(hex: string): string {
  const channel = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16) / 255;
  const linear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance =
    0.2126 * linear(channel(1)) + 0.7152 * linear(channel(3)) + 0.0722 * linear(channel(5));
  return luminance > 0.179 ? "#111111" : "#ffffff";
}
export const PDF_BACKGROUNDS: Record<PdfBg, string | null> = {
  theme: null,
  dark: "#4a4c4f",
  black: "#151515",
  light: "#d7d7d3",
  white: "#eeeeea",
};
export const TEXT_PREVIEW_BACKGROUNDS: Record<PdfBg, { bg: string; fg: string } | null> = {
  theme: null,
  dark: { bg: "#1f1f1d", fg: "#e8e8e3" },
  black: { bg: "#111111", fg: "#eeeeea" },
  light: { bg: "#f5f5f2", fg: "#1d1d1b" },
  white: { bg: "#ffffff", fg: "#111111" },
};
export function previewBg(value: unknown, fallback: PdfBg = "theme"): PdfBg {
  return value === "theme" || value === "dark" || value === "black" || value === "light" || value === "white"
    ? value
    : fallback;
}
export const DOC_COLOR_KEYS: (keyof DocThemeColors)[] = [
  "background",
  "foreground",
  "gutter",
  "activeLine",
  "selection",
  "comment",
  "keyword",
  "string",
  "number",
  "function",
  "attr",
  "tag",
];
export function emptyDocThemeColors(): DocThemeColors {
  return {
    background: "",
    foreground: "",
    gutter: "",
    activeLine: "",
    selection: "",
    comment: "",
    keyword: "",
    string: "",
    number: "",
    function: "",
    attr: "",
    tag: "",
  };
}
export function emptyDocumentThemeCustom(): DocumentThemeCustom {
  return { fontFamily: "", light: emptyDocThemeColors(), dark: emptyDocThemeColors() };
}
export const TOOL_COMMAND_RE = /^[A-Za-z0-9_.+-]{1,64}$/;
export function normalizeToolPaths(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== "object") return out;
  for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
    const key = rawKey.trim();
    const path = typeof rawValue === "string" ? rawValue.trim() : "";
    if (!TOOL_COMMAND_RE.test(key) || !path || path.length > 4096 || path.includes("\0")) continue;
    out[key] = path;
  }
  return out;
}
export function normalizePluginBuild(value: unknown): Record<string, PluginBuildOverrides> {
  const out: Record<string, PluginBuildOverrides> = {};
  if (!value || typeof value !== "object") return out;
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) || !raw || typeof raw !== "object") continue;
    const source = raw as Record<string, unknown>;
    const entry: PluginBuildOverrides = {};
    if (typeof source.autoBuildOnSave === "boolean") entry.autoBuildOnSave = source.autoBuildOnSave;
    if (source.autoShowLog === "always" || source.autoShowLog === "problems" || source.autoShowLog === "never") {
      entry.autoShowLog = source.autoShowLog;
    }
    if (source.buildTimeout !== undefined) {
      entry.buildTimeout = clampNumber(source.buildTimeout, 10, 3600, 180);
    }
    if (Object.keys(entry).length > 0) out[id] = entry;
  }
  return out;
}
function normalizeDocThemeColors(value: unknown): DocThemeColors {
  const out = emptyDocThemeColors();
  if (!value || typeof value !== "object") return out;
  const source = value as Record<string, unknown>;
  for (const key of DOC_COLOR_KEYS) out[key] = normalizeAccent(source[key]);
  return out;
}
function normalizeDocumentThemeCustom(value: unknown): DocumentThemeCustom {
  const out = emptyDocumentThemeCustom();
  if (!value || typeof value !== "object") return out;
  const source = value as Record<string, unknown>;
  if (typeof source.fontFamily === "string") out.fontFamily = source.fontFamily.slice(0, 200);
  out.light = normalizeDocThemeColors(source.light);
  out.dark = normalizeDocThemeColors(source.dark);
  return out;
}
export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  locale: "system",
  startup: "none",
  uiFontFamily: "",
  fontFamily: "",
  fontSize: 14,
  uiFontSize: 13,
  cursorWidth: 2,
  lineHeight: 1.65,
  accent: "",
  uiStyle: "",
  documentTheme: "latex-code",
  documentThemeCustom: emptyDocumentThemeCustom(),
  lineWrap: false,
  showLineNumbers: true,
  highlightCurrentLine: true,
  tabSize: 4,
  pdfZoom: 100,
  pdfBackground: "theme",
  textZoom: 100,
  textBackground: "theme",
  htmlZoom: 100,
  htmlBackground: "theme",
  autoShowLog: "always",
  autoBuildOnSave: false,
  buildTimeout: 180,
  pluginBuild: {},
  toolPaths: {},
  updateChannel: "unstable",
  downloadRules: "",
  sidebarWidth: 248,
  splitRatio: 0.5,
  buildPanelHeight: 180,
  pluginPanelWidth: 320,
  pluginPanelVisible: true,
  pluginPanelActive: "",
};
export const SETTINGS_KEY = "koine.settings";
export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}
export function clampFloat(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
}
export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      theme:
        parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system"
          ? parsed.theme
          : DEFAULT_SETTINGS.theme,
      locale:
        parsed.locale === "system" || parsed.locale === "en" || parsed.locale === "zh-CN"
          ? parsed.locale
          : DEFAULT_SETTINGS.locale,
      startup: parsed.startup === "last" ? "last" : "none",
      uiFontFamily:
        typeof parsed.uiFontFamily === "string"
          ? parsed.uiFontFamily
          : DEFAULT_SETTINGS.uiFontFamily,
      fontFamily:
        typeof parsed.fontFamily === "string"
          ? parsed.fontFamily
          : DEFAULT_SETTINGS.fontFamily,
      fontSize: clampNumber(parsed.fontSize, 10, 24, DEFAULT_SETTINGS.fontSize),
      uiFontSize: clampNumber(parsed.uiFontSize, 10, 20, DEFAULT_SETTINGS.uiFontSize),
      cursorWidth: clampNumber(parsed.cursorWidth, 1, 4, DEFAULT_SETTINGS.cursorWidth),
      lineHeight: clampFloat(parsed.lineHeight, 1.2, 2.2, DEFAULT_SETTINGS.lineHeight),
      accent: normalizeAccent(parsed.accent),
      uiStyle:
        typeof parsed.uiStyle === "string" &&
        /^[a-z0-9][a-z0-9._-]{0,63}$/.test(parsed.uiStyle)
          ? parsed.uiStyle
          : DEFAULT_SETTINGS.uiStyle,
      documentTheme:
        typeof parsed.documentTheme === "string" &&
        (/^(latex-code)?$/.test(parsed.documentTheme) ||
          /^[a-z0-9][a-z0-9._-]{0,63}$/.test(parsed.documentTheme))
          ? parsed.documentTheme
          : DEFAULT_SETTINGS.documentTheme,
      documentThemeCustom: normalizeDocumentThemeCustom(parsed.documentThemeCustom),
      lineWrap:
        typeof parsed.lineWrap === "boolean" ? parsed.lineWrap : DEFAULT_SETTINGS.lineWrap,
      showLineNumbers:
        typeof parsed.showLineNumbers === "boolean"
          ? parsed.showLineNumbers
          : DEFAULT_SETTINGS.showLineNumbers,
      highlightCurrentLine:
        typeof parsed.highlightCurrentLine === "boolean"
          ? parsed.highlightCurrentLine
          : DEFAULT_SETTINGS.highlightCurrentLine,
      tabSize: clampNumber(parsed.tabSize, 2, 8, DEFAULT_SETTINGS.tabSize),
      pdfZoom: clampNumber(parsed.pdfZoom, 40, 400, DEFAULT_SETTINGS.pdfZoom),
      pdfBackground: previewBg(parsed.pdfBackground, DEFAULT_SETTINGS.pdfBackground),
      textZoom: clampNumber(parsed.textZoom, 40, 400, DEFAULT_SETTINGS.textZoom),
      textBackground: previewBg(parsed.textBackground, DEFAULT_SETTINGS.textBackground),
      htmlZoom: clampNumber(parsed.htmlZoom, 40, 400, DEFAULT_SETTINGS.htmlZoom),
      htmlBackground: previewBg(parsed.htmlBackground, DEFAULT_SETTINGS.htmlBackground),
      autoShowLog:
        parsed.autoShowLog === "always" ||
        parsed.autoShowLog === "problems" ||
        parsed.autoShowLog === "never"
          ? parsed.autoShowLog
          : DEFAULT_SETTINGS.autoShowLog,
      autoBuildOnSave:
        typeof parsed.autoBuildOnSave === "boolean"
          ? parsed.autoBuildOnSave
          : DEFAULT_SETTINGS.autoBuildOnSave,
      buildTimeout: clampNumber(parsed.buildTimeout, 10, 3600, DEFAULT_SETTINGS.buildTimeout),
      pluginBuild: normalizePluginBuild(parsed.pluginBuild),
      toolPaths: normalizeToolPaths(parsed.toolPaths),
      updateChannel: parsed.updateChannel === "stable" ? "stable" : "unstable",
      downloadRules:
        typeof parsed.downloadRules === "string"
          ? parsed.downloadRules.slice(0, 16000)
          : DEFAULT_SETTINGS.downloadRules,
      sidebarWidth: clampNumber(parsed.sidebarWidth, 160, 520, DEFAULT_SETTINGS.sidebarWidth),
      splitRatio: clampFloat(parsed.splitRatio, 0.2, 0.95, DEFAULT_SETTINGS.splitRatio),
      buildPanelHeight: clampNumber(
        parsed.buildPanelHeight,
        80,
        600,
        DEFAULT_SETTINGS.buildPanelHeight,
      ),
      pluginPanelWidth: clampNumber(
        parsed.pluginPanelWidth,
        220,
        640,
        DEFAULT_SETTINGS.pluginPanelWidth,
      ),
      pluginPanelVisible:
        typeof parsed.pluginPanelVisible === "boolean"
          ? parsed.pluginPanelVisible
          : DEFAULT_SETTINGS.pluginPanelVisible,
      pluginPanelActive:
        typeof parsed.pluginPanelActive === "string" ? parsed.pluginPanelActive : "",
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}
export const settings = loadSettings();
export function persistSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // storage unavailable; settings stay in memory for this session
  }
}
