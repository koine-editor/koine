import "./styles.css";
import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { StreamLanguage, indentUnit } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { typst_lezer } from "codemirror-lang-typst/lezer";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PdfViewer, type PdfState } from "./pdf";
import { Presenter } from "./present";
import { editorPaletteExtensions, palettePreview, type EditorPalette } from "./editor-themes";
import { SYMBOL_CATEGORIES, findSymbol, type SymbolItem } from "./symbols";
import { enhanceSelects, refreshSelects, resetSelect } from "./selects";
import {
  computeStats,
  extensionOf,
  parseLog,
  parseOutline,
  type LogEntry,
  type OutlineItem,
} from "./analysis";
import { applyTranslations, setLocale, t, type Locale } from "./i18n";

interface BuildResult {
  ok: boolean;
  code: number;
  log: string;
  artifact: string | null;
  diagnostics?: LogEntry[];
  cancelled?: boolean;
  timed_out?: boolean;
}

interface BuildLineEvent {
  stream: string;
  line: string;
}

type Tab = "outline" | "symbols" | "stats";

const $ = <T extends HTMLElement>(selector: string): T =>
  document.querySelector<T>(selector)!;

const platform: "macos" | "windows" | "linux" = (() => {
  const p = navigator.platform || "";
  const ua = navigator.userAgent || "";
  if (/Mac|iPhone|iPad/.test(p) || /Mac OS X/.test(ua)) return "macos";
  if (/^Win/i.test(p) || /Windows/.test(ua)) return "windows";
  return "linux";
})();
document.documentElement.dataset.platform = platform;
document.documentElement.dataset.windowChrome = platform === "macos" ? "native" : "app";

const toggleSidebarBtn = $<HTMLButtonElement>("#toggle-sidebar");
const toggleSymbolsBtn = $<HTMLButtonElement>("#toggle-symbols");
const toggleBuildPanelBtn = $<HTMLButtonElement>("#toggle-build-panel");
const openBtn = $<HTMLButtonElement>("#open");
const openPopup = $<HTMLDivElement>("#open-popup");
const menuOpen = $<HTMLButtonElement>("#menu-open");
const menuNew = $<HTMLButtonElement>("#menu-new");
const menuSave = $<HTMLButtonElement>("#menu-save");
const newFileBtn = $<HTMLButtonElement>("#new-file");
const winMinBtn = $<HTMLButtonElement>("#win-min");
const winMaxBtn = $<HTMLButtonElement>("#win-max");
const winCloseBtn = $<HTMLButtonElement>("#win-close");
const windowResizeEls = Array.from(
  document.querySelectorAll<HTMLElement>(".window-resize"),
);
const saveBtn = $<HTMLButtonElement>("#save");
const buildBtn = $<HTMLButtonElement>("#build");
const welcomeOpenBtn = $<HTMLButtonElement>("#welcome-open");
const docTitle = $<HTMLDivElement>("#doc-title");
const docPath = $<HTMLDivElement>("#doc-path");
const workspace = $<HTMLElement>("#workspace");
const sidebar = $<HTMLElement>("#sidebar");
const editorPane = $<HTMLElement>("#editor-pane");
const previewPane = $<HTMLElement>("#preview-pane");
const sidebarResizer = $<HTMLDivElement>("#sidebar-resizer");
const splitResizer = $<HTMLDivElement>("#split-resizer");
const buildPanel = $<HTMLElement>("#build-panel");
const buildResizer = $<HTMLDivElement>("#build-resizer");
const buildSummary = $<HTMLSpanElement>("#build-summary");
const buildList = $<HTMLDivElement>("#build-list");
const buildRaw = $<HTMLPreElement>("#build-raw");
const toggleRawBtn = $<HTMLButtonElement>("#toggle-raw");
const buildCloseBtn = $<HTMLButtonElement>("#build-close");
const symbolsRoot = $<HTMLDivElement>("#symbols-root");
const symbolSearchInput = $<HTMLInputElement>("#symbol-search");
const statusEl = $<HTMLSpanElement>("#status");
const buildStateEl = $<HTMLSpanElement>("#build-state");
const cursorPosEl = $<HTMLSpanElement>("#cursor-pos");
const statsMiniEl = $<HTMLSpanElement>("#doc-stats-mini");

const outlineList = $<HTMLUListElement>("#outline-list");
const outlineEmpty = $<HTMLDivElement>("#outline-empty");

const statLines = $<HTMLSpanElement>("#stat-lines");
const statWords = $<HTMLSpanElement>("#stat-words");
const statChars = $<HTMLSpanElement>("#stat-chars");

const pagePrev = $<HTMLButtonElement>("#page-prev");
const pageNext = $<HTMLButtonElement>("#page-next");
const pageInput = $<HTMLInputElement>("#page-input");
const pageTotal = $<HTMLSpanElement>("#page-total");
const zoomOutBtn = $<HTMLButtonElement>("#zoom-out");
const zoomInBtn = $<HTMLButtonElement>("#zoom-in");
const zoomLabel = $<HTMLSpanElement>("#zoom-label");
const fitWidthBtn = $<HTMLButtonElement>("#fit-width");
const presentBtn = $<HTMLButtonElement>("#present");
const presentation = $<HTMLDivElement>("#presentation");
const presentCanvas = $<HTMLCanvasElement>("#present-canvas");
const presentHud = $<HTMLDivElement>("#present-hud");
const reloadPdfBtn = $<HTMLButtonElement>("#reload-pdf");
const pdfPane = $<HTMLDivElement>("#pdf-pane");
const pdfCanvas = $<HTMLCanvasElement>("#pdf-canvas");
const pdfEmpty = $<HTMLDivElement>("#pdf-empty");
const profileChip = $<HTMLButtonElement>("#profile-chip");
const profileChipLabel = $<HTMLSpanElement>("#profile-chip-label");
const profileMenu = $<HTMLDivElement>("#profile-menu");
const profileOptions = Array.from(
  profileMenu.querySelectorAll<HTMLButtonElement>(".profile-option"),
);
const openSettingsBtn = $<HTMLButtonElement>("#open-settings");
const settingsBackdrop = $<HTMLDivElement>("#settings-backdrop");
const settingsCloseBtn = $<HTMLButtonElement>("#settings-close");
const settingsDoneBtn = $<HTMLButtonElement>("#settings-done");
const settingsResetBtn = $<HTMLButtonElement>("#settings-reset");
const settingTheme = $<HTMLSelectElement>("#setting-theme");
const settingFontSize = $<HTMLInputElement>("#setting-font-size");
const settingLineWrap = $<HTMLInputElement>("#setting-line-wrap");
const settingPdfZoom = $<HTMLInputElement>("#setting-pdf-zoom");
const settingLocale = $<HTMLSelectElement>("#setting-locale");
const settingUiFont = $<HTMLInputElement>("#setting-ui-font");
const settingZoom = $<HTMLInputElement>("#setting-zoom");
const settingUiStyle = $<HTMLSelectElement>("#setting-ui-style");
const accentSwatches = $<HTMLDivElement>("#accent-swatches");
const uiStyleImportBtn = $<HTMLButtonElement>("#ui-style-import");
const uiStyleRemoveBtn = $<HTMLButtonElement>("#ui-style-remove");
const settingsSearch = $<HTMLInputElement>("#settings-search");
const settingsNav = $<HTMLElement>("#settings-nav");
const settingsPageTitle = $<HTMLHeadingElement>("#settings-page-title");
const paletteGrid = $<HTMLDivElement>("#palette-grid");
const settingsEmpty = $<HTMLDivElement>("#settings-empty");
const settingsPages = Array.from(
  document.querySelectorAll<HTMLDivElement>(".settings-page"),
);
const settingFontFamily = $<HTMLInputElement>("#setting-font-family");
const settingLineHeight = $<HTMLInputElement>("#setting-line-height");
const settingTabSize = $<HTMLInputElement>("#setting-tab-size");
const settingShowLineNumbers = $<HTMLInputElement>("#setting-show-line-numbers");
const settingHighlightLine = $<HTMLInputElement>("#setting-highlight-line");
const settingPdfBg = $<HTMLSelectElement>("#setting-pdf-bg");
const settingAutoBuild = $<HTMLInputElement>("#setting-auto-build");
const settingBuildTimeout = $<HTMLInputElement>("#setting-build-timeout");
const settingAutoShowLog = $<HTMLSelectElement>("#setting-auto-show-log");

type ThemeSetting = "system" | "light" | "dark";
type AutoShowLog = "always" | "problems" | "never";
type PdfBg = "theme" | "dark" | "black" | "light" | "white";

interface Settings {
  theme: ThemeSetting;
  locale: Locale;
  uiFontFamily: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  accent: string;
  editorPalette: EditorPalette;
  zoom: number;
  uiStyle: string;
  lineWrap: boolean;
  showLineNumbers: boolean;
  highlightCurrentLine: boolean;
  tabSize: number;
  pdfZoom: number;
  pdfBackground: PdfBg;
  autoShowLog: AutoShowLog;
  autoBuildOnSave: boolean;
  buildTimeout: number;
  sidebarWidth: number;
  splitRatio: number;
  buildPanelHeight: number;
}

const ACCENTS: Record<string, { light: string; dark: string }> = {
  blue: { light: "#2b6cb0", dark: "#4a8fd4" },
  green: { light: "#2f7d4f", dark: "#57b37e" },
  purple: { light: "#6b46c1", dark: "#a78bfa" },
  orange: { light: "#b45309", dark: "#e09a4a" },
  red: { light: "#b83232", dark: "#e06c5e" },
};

const HEX_ACCENT_RE = /^#[0-9a-fA-F]{6}$/;

function isHexAccent(value: string): boolean {
  return HEX_ACCENT_RE.test(value);
}

function isPresetAccent(value: string): boolean {
  return Object.prototype.hasOwnProperty.call(ACCENTS, value);
}

function accentForeground(hex: string): string {
  const channel = (offset: number) => parseInt(hex.slice(offset, offset + 2), 16) / 255;
  const linear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance =
    0.2126 * linear(channel(1)) + 0.7152 * linear(channel(3)) + 0.0722 * linear(channel(5));
  return luminance > 0.179 ? "#111111" : "#ffffff";
}

const PDF_BACKGROUNDS: Record<PdfBg, string | null> = {
  theme: null,
  dark: "#4a4c4f",
  black: "#151515",
  light: "#d7d7d3",
  white: "#eeeeea",
};

const EDITOR_PALETTES: EditorPalette[] = [
  "auto",
  "one-dark",
  "solarized-dark",
  "solarized-light",
  "github-light",
];

const DEFAULT_EDITOR_FONT =
  'ui-monospace, "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace';
const DEFAULT_UI_FONT =
  'system-ui, -apple-system, "Segoe UI", "Noto Sans CJK SC", sans-serif';

const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  locale: "zh-CN",
  uiFontFamily: "",
  fontFamily: "",
  fontSize: 14,
  lineHeight: 1.65,
  accent: "blue",
  editorPalette: "auto",
  zoom: 100,
  uiStyle: "",
  lineWrap: false,
  showLineNumbers: true,
  highlightCurrentLine: true,
  tabSize: 4,
  pdfZoom: 100,
  pdfBackground: "theme",
  autoShowLog: "always",
  autoBuildOnSave: false,
  buildTimeout: 180,
  sidebarWidth: 248,
  splitRatio: 0.5,
  buildPanelHeight: 180,
};
const SETTINGS_KEY = "koine.settings";

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampFloat(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
}

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const palette = EDITOR_PALETTES.includes(parsed.editorPalette as EditorPalette)
      ? (parsed.editorPalette as EditorPalette)
      : DEFAULT_SETTINGS.editorPalette;
    return {
      theme:
        parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system"
          ? parsed.theme
          : DEFAULT_SETTINGS.theme,
      locale:
        parsed.locale === "en" || parsed.locale === "zh-CN"
          ? parsed.locale
          : DEFAULT_SETTINGS.locale,
      uiFontFamily:
        typeof parsed.uiFontFamily === "string"
          ? parsed.uiFontFamily
          : DEFAULT_SETTINGS.uiFontFamily,
      fontFamily:
        typeof parsed.fontFamily === "string"
          ? parsed.fontFamily
          : DEFAULT_SETTINGS.fontFamily,
      fontSize: clampNumber(parsed.fontSize, 10, 24, DEFAULT_SETTINGS.fontSize),
      lineHeight: clampFloat(parsed.lineHeight, 1.2, 2.2, DEFAULT_SETTINGS.lineHeight),
      accent:
        typeof parsed.accent === "string" &&
        (isPresetAccent(parsed.accent) || isHexAccent(parsed.accent))
          ? parsed.accent
          : DEFAULT_SETTINGS.accent,
      editorPalette: palette,
      zoom: clampNumber(parsed.zoom, 50, 300, DEFAULT_SETTINGS.zoom),
      uiStyle:
        typeof parsed.uiStyle === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(parsed.uiStyle)
          ? parsed.uiStyle
          : DEFAULT_SETTINGS.uiStyle,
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
      pdfBackground:
        parsed.pdfBackground === "dark" ||
        parsed.pdfBackground === "black" ||
        parsed.pdfBackground === "light" ||
        parsed.pdfBackground === "white" ||
        parsed.pdfBackground === "theme"
          ? parsed.pdfBackground
          : DEFAULT_SETTINGS.pdfBackground,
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
      sidebarWidth: clampNumber(parsed.sidebarWidth, 160, 520, DEFAULT_SETTINGS.sidebarWidth),
      splitRatio: clampFloat(parsed.splitRatio, 0.2, 0.8, DEFAULT_SETTINGS.splitRatio),
      buildPanelHeight: clampNumber(
        parsed.buildPanelHeight,
        80,
        600,
        DEFAULT_SETTINGS.buildPanelHeight,
      ),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

let settings = loadSettings();

function persistSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // storage unavailable; settings stay in memory for this session
  }
}

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const languageCompartment = new Compartment();
const themeCompartment = new Compartment();
const wrapCompartment = new Compartment();
const tabCompartment = new Compartment();

const editorTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--editor-font-size)" },
  ".cm-scroller": {
    fontFamily: "var(--editor-font)",
    lineHeight: "var(--editor-line-height)",
  },
  ".cm-content": { padding: "10px 0" },
  ".cm-gutters": { border: "none", paddingRight: "4px" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 14px" },
  "&.cm-focused": { outline: "none" },
  ".cm-tooltip": {
    border: "1px solid var(--border)",
    backgroundColor: "var(--pane)",
    color: "var(--fg)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-fg)",
  },
});

function resolvedTheme(): "light" | "dark" {
  if (settings.theme === "light" || settings.theme === "dark") return settings.theme;
  return darkQuery.matches ? "dark" : "light";
}

function themeExtensions(): Extension[] {
  return editorPaletteExtensions(settings.editorPalette, resolvedTheme() === "dark");
}

function tabExtensions(): Extension[] {
  return [
    EditorState.tabSize.of(settings.tabSize),
    indentUnit.of(" ".repeat(settings.tabSize)),
  ];
}

function languageExtension(path: string | null): Extension {
  const ext = extensionOf(path);
  if (ext === "typ") return typst_lezer();
  if (ext === "tex") return StreamLanguage.define(stex);
  return [];
}

let currentPath: string | null = null;
let dirty = false;
let suppressDirty = false;
let buildRunning = false;
let sidebarVisible = true;
let activeTab: Tab = "outline";
let settingsPage = "appearance";
let analysisTimer: number | undefined;
let liveLog = "";
let presenting = false;
let currentArtifact: string | null = null;

const setStatus = (text: string) => {
  statusEl.textContent = text;
};

const setBuildState = (text: string) => {
  buildStateEl.textContent = text;
};

function makeState(doc: string, path: string | null): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      basicSetup,
      languageCompartment.of(languageExtension(path)),
      themeCompartment.of(themeExtensions()),
      wrapCompartment.of(settings.lineWrap ? EditorView.lineWrapping : []),
      tabCompartment.of(tabExtensions()),
      editorTheme,
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          if (!suppressDirty) {
            setDirty(true);
            scheduleAnalysis();
          }
        }
        if (update.selectionSet || update.docChanged) updateCursorPos();
      }),
    ],
  });
}

const view = new EditorView({
  state: makeState("", null),
  parent: $("#editor"),
});

darkQuery.addEventListener("change", () => {
  if (settings.theme === "system") {
    applyVisualSettings();
    renderAccentSwatches();
  }
});

const viewer = new PdfViewer(pdfCanvas, pdfPane, pdfEmpty);
const presenter = new Presenter(presentCanvas, presentation, presentHud);
viewer.onChange = (state: PdfState) => {
  pageInput.value = String(state.page);
  pageInput.disabled = !state.hasDoc;
  pageTotal.textContent = `/ ${state.pages}`;
  zoomLabel.textContent = `${state.zoom}%`;
  pagePrev.disabled = !state.hasDoc || state.page <= 1;
  pageNext.disabled = !state.hasDoc || state.page >= state.pages;
  zoomOutBtn.disabled = !state.hasDoc;
  zoomInBtn.disabled = !state.hasDoc;
  fitWidthBtn.disabled = !state.hasDoc;
  presentBtn.disabled = !state.hasDoc;
  reloadPdfBtn.disabled = !state.hasDoc;
};
viewer.clear();

function applySplit() {
  editorPane.style.flex = `${settings.splitRatio} 1 0`;
  previewPane.style.flex = `${1 - settings.splitRatio} 1 0`;
}

function setSidebarWidth(width: number) {
  const workspaceWidth = workspace.getBoundingClientRect().width || 1000;
  const max = Math.max(160, Math.min(520, Math.round(workspaceWidth * 0.6)));
  settings.sidebarWidth = clampNumber(width, 160, max, DEFAULT_SETTINGS.sidebarWidth);
  document.documentElement.style.setProperty(
    "--sidebar-width",
    `${settings.sidebarWidth}px`,
  );
}

function setSplitRatio(ratio: number) {
  settings.splitRatio = clampFloat(ratio, 0.2, 0.8, DEFAULT_SETTINGS.splitRatio);
  applySplit();
}

function setBuildPanelHeight(height: number) {
  const max = Math.max(80, Math.min(600, Math.round(window.innerHeight * 0.6)));
  settings.buildPanelHeight = clampNumber(height, 80, max, DEFAULT_SETTINGS.buildPanelHeight);
  document.documentElement.style.setProperty(
    "--build-panel-height",
    `${settings.buildPanelHeight}px`,
  );
}

function attachResizer(
  handle: HTMLElement,
  onDrag: (event: PointerEvent) => void,
  onEnd: () => void,
) {
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    document.documentElement.classList.add("resizing");
    const move = (ev: PointerEvent) => onDrag(ev);
    const finish = (ev: PointerEvent) => {
      try {
        handle.releasePointerCapture(ev.pointerId);
      } catch {
        // pointer capture already released
      }
      handle.classList.remove("dragging");
      document.documentElement.classList.remove("resizing");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("pointercancel", finish);
      onEnd();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  });
}

let appliedUiZoom = -1;

function applyUiZoom() {
  if (appliedUiZoom === settings.zoom) return;
  appliedUiZoom = settings.zoom;
  void invoke("set_ui_zoom", { scale: settings.zoom / 100 }).catch(() => {});
}

function setUiZoom(value: number) {
  const next = clampNumber(value, 50, 300, DEFAULT_SETTINGS.zoom);
  settings.zoom = next;
  persistSettings();
  applyUiZoom();
  settingZoom.value = String(next);
  setStatus(t("status.zoom", { zoom: next }));
}

function adjustUiZoom(delta: number) {
  setUiZoom(settings.zoom + delta);
}

function applyVisualSettings() {
  const root = document.documentElement;
  const resolved = resolvedTheme();
  root.dataset.theme = resolved;
  root.style.setProperty("--sidebar-width", `${settings.sidebarWidth}px`);
  root.style.setProperty("--build-panel-height", `${settings.buildPanelHeight}px`);
  applySplit();
  root.style.setProperty("--editor-font-size", `${settings.fontSize}px`);
  root.style.setProperty(
    "--editor-font",
    settings.fontFamily.trim() || DEFAULT_EDITOR_FONT,
  );
  root.style.setProperty("--ui-font", settings.uiFontFamily.trim() || DEFAULT_UI_FONT);
  root.style.setProperty("--editor-line-height", String(settings.lineHeight));
  if (isHexAccent(settings.accent)) {
    root.style.setProperty("--accent", settings.accent);
    root.style.setProperty("--accent-fg", accentForeground(settings.accent));
  } else {
    const accent = ACCENTS[settings.accent] ?? ACCENTS.blue;
    root.style.setProperty("--accent", resolved === "dark" ? accent.dark : accent.light);
    root.style.setProperty("--accent-fg", "#ffffff");
  }
  root.dataset.lineNumbers = settings.showLineNumbers ? "on" : "off";
  root.dataset.highlightLine = settings.highlightCurrentLine ? "on" : "off";
  const pdfBg = PDF_BACKGROUNDS[settings.pdfBackground];
  if (pdfBg) root.style.setProperty("--pdf-bg", pdfBg);
  else root.style.removeProperty("--pdf-bg");
  view.dispatch({
    effects: [
      themeCompartment.reconfigure(themeExtensions()),
      wrapCompartment.reconfigure(settings.lineWrap ? EditorView.lineWrapping : []),
      tabCompartment.reconfigure(tabExtensions()),
    ],
  });
  void viewer.applyDefaultZoom(settings.pdfZoom);
  applyUiZoom();
}
applyVisualSettings();

const PALETTE_LABEL_KEYS: Record<EditorPalette, string> = {
  auto: "settings.paletteAuto",
  "one-dark": "settings.paletteOneDark",
  "solarized-dark": "settings.paletteSolarizedDark",
  "solarized-light": "settings.paletteSolarizedLight",
  "github-light": "settings.paletteGithubLight",
};

const ACCENT_LABEL_KEYS: Record<string, string> = {
  blue: "settings.accentBlue",
  green: "settings.accentGreen",
  purple: "settings.accentPurple",
  orange: "settings.accentOrange",
  red: "settings.accentRed",
};

const SETTINGS_PAGE_TITLES: Record<string, string> = {
  appearance: "settings.appearance",
  editor: "settings.groupEditor",
  preview: "settings.preview",
  build: "settings.groupBuild",
  about: "settings.about",
};

function updatePaletteSelection() {
  paletteGrid.querySelectorAll<HTMLButtonElement>(".palette-card").forEach((card) => {
    const selected = card.dataset.palette === settings.editorPalette;
    card.classList.toggle("selected", selected);
    card.setAttribute("aria-pressed", String(selected));
  });
}

function selectPalette(id: EditorPalette) {
  if (settings.editorPalette === id) return;
  settings.editorPalette = id;
  persistSettings();
  applyVisualSettings();
  updatePaletteSelection();
}

function renderPaletteGrid() {
  paletteGrid.replaceChildren();
  const autoColors = [
    "var(--fg)",
    "var(--accent)",
    "var(--muted)",
    "var(--warn)",
    "var(--fg)",
  ];
  EDITOR_PALETTES.forEach((id, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "palette-card";
    card.dataset.palette = id;
    const preview = document.createElement("div");
    preview.className = "palette-preview";
    const info = palettePreview(id);
    preview.style.background = info ? info.bg : "var(--editor-bg)";
    const colors = info ? info.colors : autoColors;
    colors.forEach((color, lineIndex) => {
      const line = document.createElement("div");
      line.className = "palette-line";
      line.style.background = color;
      line.style.width = `${32 + ((lineIndex * 17 + index * 11) % 56)}%`;
      preview.appendChild(line);
    });
    const name = document.createElement("span");
    name.className = "palette-name";
    name.textContent = t(PALETTE_LABEL_KEYS[id]);
    const check = document.createElement("span");
    check.className = "palette-check";
    check.textContent = "\u2713";
    card.append(preview, name, check);
    card.addEventListener("click", () => selectPalette(id));
    paletteGrid.appendChild(card);
  });
  updatePaletteSelection();
}

function presetAccentColor(key: string): string {
  const accent = ACCENTS[key] ?? ACCENTS.blue;
  return resolvedTheme() === "dark" ? accent.dark : accent.light;
}

function updateAccentSelection() {
  accentSwatches
    .querySelectorAll<HTMLButtonElement>("button.accent-swatch")
    .forEach((btn) => {
      const selected = btn.dataset.accent === settings.accent;
      btn.classList.toggle("selected", selected);
      btn.setAttribute("aria-pressed", String(selected));
    });
  const customWrap = accentSwatches.querySelector<HTMLElement>(".accent-swatch-custom");
  const customInput = accentSwatches.querySelector<HTMLInputElement>("#setting-accent-custom");
  if (customWrap && customInput) {
    const customSelected = isHexAccent(settings.accent);
    customWrap.classList.toggle("selected", customSelected);
    customInput.value = customSelected ? settings.accent : presetAccentColor("blue");
  }
}

function selectAccent(value: string) {
  if (!isPresetAccent(value) && !isHexAccent(value)) return;
  const normalized = isHexAccent(value) ? value.toLowerCase() : value;
  if (settings.accent === normalized) return;
  settings.accent = normalized;
  persistSettings();
  applyVisualSettings();
  updateAccentSelection();
}

function renderAccentSwatches() {
  accentSwatches.replaceChildren();
  Object.keys(ACCENTS).forEach((key) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "accent-swatch";
    btn.dataset.accent = key;
    const label = t(ACCENT_LABEL_KEYS[key] ?? "settings.accent");
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.style.background = presetAccentColor(key);
    btn.addEventListener("click", () => selectAccent(key));
    accentSwatches.appendChild(btn);
  });
  const wrap = document.createElement("label");
  wrap.className = "accent-swatch-custom";
  const label = t("settings.accentCustom");
  wrap.title = label;
  const input = document.createElement("input");
  input.type = "color";
  input.id = "setting-accent-custom";
  input.setAttribute("aria-label", label);
  input.addEventListener("input", () => selectAccent(input.value));
  wrap.appendChild(input);
  accentSwatches.appendChild(wrap);
  updateAccentSelection();
}

interface UiThemeInfo {
  id: string;
  name: string;
}

let uiThemes: UiThemeInfo[] = [];
let appliedUiStyleId: string | null = null;
let uiStyleLoadToken = 0;
const userUiStyleEl = document.createElement("style");
userUiStyleEl.id = "koine-user-ui-style";
document.head.appendChild(userUiStyleEl);

async function applyUiStyle(force = false) {
  const id = settings.uiStyle;
  if (!force && appliedUiStyleId === id) return;
  if (!id) {
    appliedUiStyleId = "";
    uiStyleLoadToken += 1;
    userUiStyleEl.textContent = "";
    return;
  }
  const token = ++uiStyleLoadToken;
  try {
    const css = await invoke<string>("ui_theme_read", { id });
    if (token !== uiStyleLoadToken) return;
    userUiStyleEl.textContent = css;
    appliedUiStyleId = id;
  } catch {
    if (token !== uiStyleLoadToken) return;
    appliedUiStyleId = null;
    userUiStyleEl.textContent = "";
    if (settings.uiStyle === id) {
      settings.uiStyle = "";
      persistSettings();
      renderUiThemeOptions();
      syncSettingsControls();
    }
  }
}

function renderUiThemeOptions() {
  settingUiStyle.replaceChildren();
  const def = document.createElement("option");
  def.value = "";
  def.textContent = t("settings.uiStyleDefault");
  settingUiStyle.appendChild(def);
  for (const theme of uiThemes) {
    const option = document.createElement("option");
    option.value = theme.id;
    option.textContent = theme.name;
    settingUiStyle.appendChild(option);
  }
  settingUiStyle.value = uiThemes.some((theme) => theme.id === settings.uiStyle)
    ? settings.uiStyle
    : "";
  resetSelect(settingUiStyle);
}

async function refreshUiThemes(force = false) {
  try {
    uiThemes = await invoke<UiThemeInfo[]>("ui_themes_list");
  } catch {
    uiThemes = [];
  }
  if (settings.uiStyle && !uiThemes.some((theme) => theme.id === settings.uiStyle)) {
    settings.uiStyle = "";
    persistSettings();
  }
  renderUiThemeOptions();
  syncSettingsControls();
  await applyUiStyle(force);
}

async function importUiStyle() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "open",
        title: t("settings.uiStyleImport"),
        filters: [{ name: "CSS", extensions: ["css"] }],
        multiple: false,
      },
    });
    const path = picked?.[0];
    if (!path) return;
    const info = await invoke<UiThemeInfo>("ui_theme_import", { path });
    settings.uiStyle = info.id;
    persistSettings();
    await refreshUiThemes(true);
    setStatus(t("status.uiStyleImported", { name: info.name }));
  } catch (e) {
    setStatus(t("status.uiStyleFailed", { error: String(e) }));
  }
}

async function removeUiStyle() {
  const id = settings.uiStyle;
  if (!id) return;
  try {
    await invoke("ui_theme_remove", { id });
    settings.uiStyle = "";
    persistSettings();
    await refreshUiThemes(true);
    setStatus(t("status.uiStyleRemoved"));
  } catch (e) {
    setStatus(t("status.uiStyleFailed", { error: String(e) }));
  }
}

function updateSettingsPageTitle() {
  settingsPageTitle.textContent = t(
    SETTINGS_PAGE_TITLES[settingsPage] ?? "settings.appearance",
  );
}

function updateSettingsPageView() {
  const query = settingsSearch.value.trim().toLowerCase();
  if (!query) {
    settingsPages.forEach((page) => {
      page.hidden = page.dataset.page !== settingsPage;
      page.querySelectorAll<HTMLElement>(".setting-row").forEach((row) => {
        row.hidden = false;
      });
      page.querySelectorAll<HTMLElement>(".settings-card").forEach((card) => {
        card.hidden = false;
      });
      page
        .querySelectorAll<HTMLElement>(".settings-section-title, .palette-grid")
        .forEach((el) => {
          el.hidden = false;
        });
    });
    settingsEmpty.hidden = true;
    return;
  }
  let any = false;
  settingsPages.forEach((page) => {
    let pageHas = false;
    page.querySelectorAll<HTMLElement>(".setting-row").forEach((row) => {
      const match = (row.textContent ?? "").toLowerCase().includes(query);
      row.hidden = !match;
      if (match) {
        pageHas = true;
        any = true;
      }
    });
    page.querySelectorAll<HTMLElement>(".settings-card").forEach((card) => {
      const visible = Array.from(
        card.querySelectorAll<HTMLElement>(".setting-row"),
      ).some((row) => !row.hidden);
      card.hidden = !visible;
    });
    page
      .querySelectorAll<HTMLElement>(".settings-section-title, .palette-grid")
      .forEach((el) => {
        el.hidden = true;
      });
    page.hidden = !pageHas;
  });
  settingsEmpty.hidden = any;
}

function setSettingsPage(page: string) {
  settingsPage = page;
  settingsNav
    .querySelectorAll<HTMLButtonElement>("button[data-page]")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.page === page));
  updateSettingsPageTitle();
  updateSettingsPageView();
}

function syncSettingsControls() {
  settingTheme.value = settings.theme;
  settingLocale.value = settings.locale;
  settingUiFont.value = settings.uiFontFamily;
  settingZoom.value = String(settings.zoom);
  settingUiStyle.value = settings.uiStyle;
  settingFontFamily.value = settings.fontFamily;
  settingFontSize.value = String(settings.fontSize);
  settingLineHeight.value = String(settings.lineHeight);
  settingTabSize.value = String(settings.tabSize);
  settingLineWrap.checked = settings.lineWrap;
  settingShowLineNumbers.checked = settings.showLineNumbers;
  settingHighlightLine.checked = settings.highlightCurrentLine;
  settingPdfZoom.value = String(settings.pdfZoom);
  settingPdfBg.value = settings.pdfBackground;
  settingAutoBuild.checked = settings.autoBuildOnSave;
  settingBuildTimeout.value = String(settings.buildTimeout);
  settingAutoShowLog.value = settings.autoShowLog;
  uiStyleRemoveBtn.hidden =
    !settings.uiStyle || !uiThemes.some((theme) => theme.id === settings.uiStyle);
  updatePaletteSelection();
  updateAccentSelection();
  refreshSelects();
}

function openSettings() {
  settingsSearch.value = "";
  syncSettingsControls();
  setSettingsPage(settingsPage);
  settingsBackdrop.hidden = false;
  settingsCloseBtn.focus();
}

function closeSettings() {
  settingsBackdrop.hidden = true;
}

function updateSettingsFromControls() {
  settings.theme =
    settingTheme.value === "light" || settingTheme.value === "dark"
      ? settingTheme.value
      : "system";
  const nextLocale: Locale = settingLocale.value === "en" ? "en" : "zh-CN";
  const localeChanged = nextLocale !== settings.locale;
  settings.locale = nextLocale;
  settings.uiFontFamily = settingUiFont.value;
  settings.fontFamily = settingFontFamily.value;
  settings.fontSize = clampNumber(settingFontSize.value, 10, 24, DEFAULT_SETTINGS.fontSize);
  settings.lineHeight = clampFloat(
    settingLineHeight.value,
    1.2,
    2.2,
    DEFAULT_SETTINGS.lineHeight,
  );
  settings.tabSize = clampNumber(settingTabSize.value, 2, 8, DEFAULT_SETTINGS.tabSize);
  settings.lineWrap = settingLineWrap.checked;
  settings.showLineNumbers = settingShowLineNumbers.checked;
  settings.highlightCurrentLine = settingHighlightLine.checked;
  settings.zoom = clampNumber(settingZoom.value, 50, 300, DEFAULT_SETTINGS.zoom);
  settings.pdfZoom = clampNumber(settingPdfZoom.value, 40, 400, DEFAULT_SETTINGS.pdfZoom);
  settings.pdfBackground = (
    ["theme", "dark", "black", "light", "white"].includes(settingPdfBg.value)
      ? settingPdfBg.value
      : "theme"
  ) as PdfBg;
  settings.autoShowLog = (
    ["always", "problems", "never"].includes(settingAutoShowLog.value)
      ? settingAutoShowLog.value
      : "always"
  ) as AutoShowLog;
  settings.autoBuildOnSave = settingAutoBuild.checked;
  settings.buildTimeout = clampNumber(
    settingBuildTimeout.value,
    10,
    3600,
    DEFAULT_SETTINGS.buildTimeout,
  );
  persistSettings();
  applyVisualSettings();
  if (localeChanged) applyLocale();
  syncSettingsControls();
}

function applyLocale() {
  setLocale(settings.locale);
  applyTranslations();
  updateTitle();
  updateProfileChip();
  updateCursorPos();
  runAnalysis();
  updateSettingsPageTitle();
  renderPaletteGrid();
  renderAccentSwatches();
  renderUiThemeOptions();
  renderSymbols();
  refreshSelects();
  if (buildSummaryState) {
    buildSummary.textContent = t(buildSummaryState.key, buildSummaryState.vars);
  }
  if (lastLog) renderLog(lastLog.entries, lastLog.raw);
  else clearLog();
}

function updateTitle() {
  if (!currentPath) {
    docTitle.textContent = "Koine";
    docPath.textContent = "";
    document.title = "Koine";
    return;
  }
  const name = currentPath.split("/").pop() ?? currentPath;
  const dir = currentPath.slice(0, Math.max(0, currentPath.length - name.length - 1));
  docTitle.textContent = `${dirty ? "* " : ""}${name}`;
  docPath.textContent = dir;
  document.title = `${dirty ? "* " : ""}${name} - Koine`;
}

function setDirty(value: boolean) {
  if (dirty === value) return;
  dirty = value;
  updateTitle();
}

type BuiltinProfile = "typst" | "latex";

const PROFILE_LABELS: Record<BuiltinProfile, string> = {
  typst: "Typst",
  latex: "LaTeX",
};
const PROFILE_OVERRIDES_KEY = "koine.profileOverrides";

function loadProfileOverrides(): Record<string, BuiltinProfile> {
  try {
    const raw = localStorage.getItem(PROFILE_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, BuiltinProfile> = {};
    for (const [path, value] of Object.entries(parsed)) {
      if (value === "typst" || value === "latex") out[path] = value;
    }
    return out;
  } catch {
    return {};
  }
}

const profileOverrides = loadProfileOverrides();

function persistProfileOverrides() {
  try {
    localStorage.setItem(PROFILE_OVERRIDES_KEY, JSON.stringify(profileOverrides));
  } catch {
    // storage unavailable; overrides stay in memory for this session
  }
}

function autoProfile(path: string | null): BuiltinProfile | null {
  if (!path) return null;
  const ext = extensionOf(path);
  if (ext === "typ") return "typst";
  if (ext === "tex") return "latex";
  return null;
}

function profileOverride(path: string | null): BuiltinProfile | null {
  return path ? profileOverrides[path] ?? null : null;
}

function updateProfileMenuSelection() {
  const override = profileOverride(currentPath);
  profileOptions.forEach((option) => {
    const value = option.dataset.profile ?? "";
    const selected = value === "auto" ? override === null : override === value;
    option.classList.toggle("selected", selected);
    option.setAttribute("aria-selected", String(selected));
  });
}

function closeProfileMenu() {
  if (profileMenu.hidden) return;
  profileMenu.hidden = true;
  profileChip.setAttribute("aria-expanded", "false");
}

function openProfileMenu() {
  if (!currentPath) return;
  updateProfileMenuSelection();
  profileMenu.hidden = false;
  profileChip.setAttribute("aria-expanded", "true");
  const selected = profileOptions.find((option) => option.classList.contains("selected"));
  (selected ?? profileOptions[0])?.focus();
}

function chooseProfile(value: string) {
  closeProfileMenu();
  profileChip.focus();
  if (!currentPath) return;
  if (value === "auto") {
    delete profileOverrides[currentPath];
  } else if (value === "typst" || value === "latex") {
    profileOverrides[currentPath] = value;
  } else {
    return;
  }
  persistProfileOverrides();
  updateProfileChip();
  const name = value === "auto" ? t("chip.auto") : PROFILE_LABELS[value as BuiltinProfile];
  setStatus(t("status.profile", { name }));
}

function updateProfileChip() {
  closeProfileMenu();
  if (!currentPath) {
    profileChipLabel.textContent = t("chip.noFile");
    profileChip.disabled = true;
    updateProfileMenuSelection();
    return;
  }
  profileChip.disabled = false;
  const active = profileOverride(currentPath) ?? autoProfile(currentPath);
  profileChipLabel.textContent = active ? PROFILE_LABELS[active] : t("chip.custom");
  updateProfileMenuSelection();
}

function setDocumentOpen(open: boolean) {
  saveBtn.disabled = !open;
  buildBtn.disabled = !open;
  document
    .querySelectorAll<HTMLButtonElement>(".fmt, #insert-link")
    .forEach((btn) => (btn.disabled = !open));
  editorPane.classList.toggle("is-empty", !open);
}

function setViewMode(mode: string) {
  workspace.dataset.mode = mode;
  document
    .querySelectorAll<HTMLButtonElement>("#view-modes button")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.mode === mode));
}

function toggleSidebar() {
  sidebarVisible = !sidebarVisible;
  sidebar.classList.toggle("collapsed", !sidebarVisible);
  sidebar.setAttribute("aria-hidden", String(!sidebarVisible));
  if (sidebarVisible) sidebar.removeAttribute("inert");
  else sidebar.setAttribute("inert", "");
  toggleSidebarBtn.classList.toggle("active", sidebarVisible);
  toggleSidebarBtn.setAttribute("aria-expanded", String(sidebarVisible));
  toggleSymbolsBtn.classList.toggle("active", sidebarVisible && activeTab === "symbols");
}

function switchTab(tab: Tab) {
  activeTab = tab;
  document
    .querySelectorAll<HTMLButtonElement>(".sidebar-tabs button[data-tab]")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === tab));
  for (const t of ["outline", "symbols", "stats"] as const) {
    $(`#tab-${t}`).hidden = t !== tab;
  }
  toggleSymbolsBtn.classList.toggle("active", sidebarVisible && tab === "symbols");
}

function toggleSymbols() {
  if (sidebarVisible && activeTab === "symbols") {
    toggleSidebar();
    return;
  }
  if (!sidebarVisible) toggleSidebar();
  switchTab("symbols");
}

function updateCursorPos() {
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  cursorPosEl.textContent = t("cursor.pos", {
    line: line.number,
    col: sel.head - line.from + 1,
  });
}

function scheduleAnalysis() {
  window.clearTimeout(analysisTimer);
  analysisTimer = window.setTimeout(runAnalysis, 100);
}

function runAnalysis() {
  const text = view.state.doc.toString();
  renderOutline(parseOutline(text, currentPath));
  const stats = computeStats(text);
  statLines.textContent = String(stats.lines);
  statWords.textContent = String(stats.words);
  statChars.textContent = String(stats.chars);
  statsMiniEl.textContent = t("stats.mini", {
    lines: stats.lines,
    chars: stats.chars,
  });
}

function renderOutline(items: OutlineItem[]) {
  outlineList.replaceChildren();
  outlineEmpty.hidden = items.length > 0;
  outlineEmpty.textContent = currentPath
    ? t("outline.empty")
    : t("outline.emptyNoFile");
  for (const item of items) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "outline-item";
    btn.style.paddingLeft = `${10 + item.level * 12}px`;
    btn.textContent = item.title || t("outline.untitled");
    btn.title = t("outline.lineTitle", { line: item.line });
    btn.addEventListener("click", () => goToLine(item.line));
    li.appendChild(btn);
    outlineList.appendChild(li);
  }
}

function goToLine(line: number) {
  const doc = view.state.doc;
  const n = Math.max(1, Math.min(doc.lines, line));
  const pos = doc.line(n).from;
  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "center" }),
  });
  view.focus();
}

let lastLog: { entries: LogEntry[]; raw: string } | null = null;
let buildSummaryState: { key: string; vars?: Record<string, string | number> } | null = null;

function showBuildPanel() {
  buildPanel.hidden = false;
  buildResizer.hidden = false;
}

function hideBuildPanel() {
  buildPanel.hidden = true;
  buildResizer.hidden = true;
}

function clearLog() {
  lastLog = null;
  buildSummaryState = null;
  buildSummary.textContent = "";
  buildList.replaceChildren();
  buildRaw.textContent = "";
  buildRaw.hidden = true;
  hideBuildPanel();
}

function jumpToLog(entry: LogEntry) {
  if (!entry.line || !currentPath) return;
  const currentName = currentPath.split("/").pop();
  const entryName = (entry.file ?? "").split("/").pop();
  if (currentName && entryName && currentName !== entryName) {
    setStatus(
      t("outline.otherFile", { file: entry.file ?? "", line: entry.line }),
    );
    return;
  }
  goToLine(entry.line);
}

type SeverityKind = "error" | "warning" | "badbox" | "info";

function severityKind(entry: LogEntry): SeverityKind {
  if (entry.kind === "badbox") return "badbox";
  if (entry.kind === "error" || entry.severity === "error") return "error";
  if (entry.severity === "warning") return "warning";
  return "info";
}

const SEVERITY_META: Record<SeverityKind, { glyph: string; key: string }> = {
  error: { glyph: "\u2715", key: "build.severityError" },
  warning: { glyph: "\u26a0", key: "build.severityWarning" },
  badbox: { glyph: "B", key: "build.severityBadbox" },
  info: { glyph: "i", key: "build.severityInfo" },
};

function renderLog(entries: LogEntry[], raw: string) {
  lastLog = { entries, raw };
  buildList.replaceChildren();
  for (const entry of entries) {
    const kind = severityKind(entry);
    const meta = SEVERITY_META[kind];
    const row = document.createElement("button");
    row.type = "button";
    row.className = "build-row";
    const typeEl = document.createElement("span");
    typeEl.className = `build-type ${kind}`;
    typeEl.textContent = `${meta.glyph} ${t(meta.key)}`;
    const fileEl = document.createElement("span");
    fileEl.className = "build-file";
    const fileName = (entry.file ?? "").split("/").pop() ?? "";
    fileEl.textContent = fileName;
    fileEl.title = entry.file ?? "";
    const lineEl = document.createElement("span");
    lineEl.className = "build-line";
    lineEl.textContent = entry.line ? t("build.line", { line: entry.line }) : "";
    const msgEl = document.createElement("span");
    msgEl.className = "build-msg";
    msgEl.textContent = entry.message || entry.raw;
    msgEl.title = msgEl.textContent;
    row.append(typeEl, fileEl, lineEl, msgEl);
    row.addEventListener("click", () => jumpToLog(entry));
    buildList.appendChild(row);
  }
  buildRaw.textContent = raw;
  buildRaw.hidden = entries.length > 0;
}

const RECENT_SYMBOLS_KEY = "koine.recentSymbols";

function loadRecentSymbols(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SYMBOLS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

let recentSymbols = loadRecentSymbols();

function rememberSymbol(id: string) {
  recentSymbols = [id, ...recentSymbols.filter((value) => value !== id)].slice(0, 12);
  try {
    localStorage.setItem(RECENT_SYMBOLS_KEY, JSON.stringify(recentSymbols));
  } catch {
    // storage unavailable
  }
}

let symbolSearch = "";
const collapsedSymbolSections = new Set<string>();

function symbolMatches(entry: SymbolItem, query: string): boolean {
  if (!query) return true;
  return (
    entry.label.toLowerCase().includes(query) ||
    entry.latex.toLowerCase().includes(query) ||
    entry.typst.toLowerCase().includes(query) ||
    entry.id.toLowerCase().includes(query)
  );
}

function renderSymbols() {
  const page = $("#tab-symbols");
  const scrollTop = page.scrollTop;
  symbolsRoot.replaceChildren();
  const query = symbolSearch.trim().toLowerCase();
  const sections: { key: string; titleKey: string; items: SymbolItem[] }[] = [];
  const recentItems = recentSymbols
    .map((id) => findSymbol(id))
    .filter((entry): entry is SymbolItem => entry !== null)
    .filter((entry) => symbolMatches(entry, query));
  if (recentItems.length > 0) {
    sections.push({ key: "recent", titleKey: "symbols.recent", items: recentItems });
  }
  for (const category of SYMBOL_CATEGORIES) {
    const items = category.items.filter((entry) => symbolMatches(entry, query));
    if (items.length > 0) {
      sections.push({ key: category.id, titleKey: category.titleKey, items });
    }
  }
  if (sections.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty symbol-empty";
    empty.textContent = t("symbols.empty");
    symbolsRoot.appendChild(empty);
    page.scrollTop = scrollTop;
    return;
  }
  for (const section of sections) {
    const wrap = document.createElement("div");
    wrap.className = "symbol-section";
    const collapsed = !query && collapsedSymbolSections.has(section.key);
    const head = document.createElement("button");
    head.type = "button";
    head.className = "symbol-section-head";
    head.setAttribute("aria-expanded", String(!collapsed));
    const caret = document.createElement("span");
    caret.className = "symbol-caret";
    caret.textContent = collapsed ? "\u25b8" : "\u25be";
    const title = document.createElement("span");
    title.className = "symbol-title";
    title.textContent = t(section.titleKey);
    head.append(caret, title);
    head.addEventListener("click", () => {
      if (query) return;
      if (collapsedSymbolSections.has(section.key)) {
        collapsedSymbolSections.delete(section.key);
      } else {
        collapsedSymbolSections.add(section.key);
      }
      renderSymbols();
    });
    wrap.appendChild(head);
    if (!collapsed) {
      const grid = document.createElement("div");
      grid.className = "symbol-grid";
      for (const entry of section.items) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `symbol-btn${entry.template ? " template" : ""}`;
        btn.textContent = entry.label;
        btn.title = entry.latex.trim();
        btn.addEventListener("click", () => insertSymbol(entry));
        grid.appendChild(btn);
      }
      wrap.appendChild(grid);
    }
    symbolsRoot.appendChild(wrap);
  }
  page.scrollTop = scrollTop;
}

symbolSearchInput.addEventListener("input", () => {
  symbolSearch = symbolSearchInput.value;
  renderSymbols();
});

function insertSymbol(entry: SymbolItem) {
  if (!currentPath) {
    setStatus(t("symbols.noDoc"));
    return;
  }
  const isLatex = extensionOf(currentPath) === "tex";
  const text = isLatex ? entry.latex : entry.typst;
  const sel = view.state.selection.main;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: text },
    selection: { anchor: sel.from + text.length },
  });
  view.focus();
  rememberSymbol(entry.id);
  renderSymbols();
}

async function save(triggerAutoBuild = true): Promise<boolean> {
  if (!currentPath) return false;
  try {
    await invoke("write_text", {
      path: currentPath,
      text: view.state.doc.toString(),
    });
    setDirty(false);
    setStatus(t("status.saved"));
    runAnalysis();
    if (triggerAutoBuild && settings.autoBuildOnSave && !buildRunning) {
      void build();
    }
    return true;
  } catch (e) {
    setStatus(t("status.saveFailed", { error: String(e) }));
    return false;
  }
}

async function loadPdfFromPath(path: string): Promise<boolean> {
  try {
    const bytes = await invoke<number[]>("read_bytes", { path });
    await viewer.load(new Uint8Array(bytes));
    currentArtifact = path;
    return true;
  } catch (e) {
    setStatus(t("status.pdfFailed", { error: String(e) }));
    console.error(e);
    return false;
  }
}

async function startPresentation() {
  if (presenting || !currentArtifact) return;
  try {
    const bytes = await invoke<number[]>("read_bytes", { path: currentArtifact });
    presentation.hidden = false;
    presenting = true;
    await presenter.load(new Uint8Array(bytes));
    try {
      await getCurrentWindow().setFullscreen(true);
    } catch {
      // fullscreen not permitted: keep the overlay in the current window
    }
    void syncFullscreenMark();
  } catch (e) {
    presenting = false;
    presenter.close();
    presentation.hidden = true;
    setStatus(t("status.pdfFailed", { error: String(e) }));
  }
}

async function exitPresentation() {
  if (!presenting) return;
  const lastPage = presenter.currentPage;
  presenting = false;
  presenter.close();
  presentation.hidden = true;
  try {
    await getCurrentWindow().setFullscreen(false);
  } catch {
    // already out of fullscreen
  }
  void syncFullscreenMark();
  try {
    await viewer.setPage(lastPage);
  } catch {
    // ignore page restore failure
  }
}

async function openPath(path: string) {
  try {
    const text = await invoke<string>("read_text", { path });
    currentPath = path;
    suppressDirty = true;
    view.setState(makeState(text, path));
    suppressDirty = false;
    setDirty(false);
    setDocumentOpen(true);
    updateTitle();
    updateProfileChip();
    clearLog();
    setBuildState("");
    runAnalysis();
    updateCursorPos();
    currentArtifact = null;
    const existing = await invoke<string | null>("resolve_artifact", {
      path,
      profileId: profileOverride(path),
    });
    if (existing) {
      setStatus(t("status.opened"));
      await loadPdfFromPath(existing);
    } else {
      viewer.clear();
      setStatus(t("status.openedNoBuild"));
    }
  } catch (e) {
    setStatus(t("status.openFailed", { error: String(e) }));
  }
}

async function openFile() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "open",
        filters: [{ name: "Documents", extensions: ["tex", "typ", "txt"] }],
        multiple: false,
      },
    });
    const selected = picked?.[0];
    if (!selected) return;
    await openPath(selected);
  } catch (e) {
    setStatus(t("status.openFailed", { error: String(e) }));
  }
}

async function newFile() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "save",
        filters: [{ name: "Documents", extensions: ["typ", "tex", "txt"] }],
        multiple: false,
      },
    });
    const path = picked?.[0];
    if (!path) return;
    await invoke("write_text", { path, text: "" });
    await openPath(path);
  } catch (e) {
    setStatus(t("status.openFailed", { error: String(e) }));
  }
}

function closeOpenPopup() {
  openPopup.hidden = true;
  openBtn.setAttribute("aria-expanded", "false");
}

async function cancelBuild() {
  setStatus(t("status.stopping"));
  try {
    await invoke("cancel_build");
  } catch (e) {
    setStatus(t("status.buildFailedError", { error: String(e) }));
  }
}

async function build() {
  if (!currentPath || buildRunning) return;
  if (!(await save(false))) return;
  const showLog = settings.autoShowLog;
  const startedAt = performance.now();
  buildRunning = true;
  liveLog = "";
  buildBtn.disabled = false;
  buildBtn.textContent = t("app.stop");
  setBuildState(t("build.building"));
  setStatus(t("status.building"));
  buildSummaryState = { key: "build.building" };
  buildSummary.textContent = t("build.building");
  buildList.replaceChildren();
  buildRaw.hidden = false;
  buildRaw.textContent = "";
  if (showLog === "always") showBuildPanel();
  try {
    const res = await invoke<BuildResult>("build", {
      path: currentPath,
      timeoutSecs: settings.buildTimeout,
      profileId: profileOverride(currentPath),
    });
    const entries =
      res.diagnostics && res.diagnostics.length > 0
        ? res.diagnostics
        : parseLog(res.log);
    renderLog(entries, res.log);
    const seconds = ((performance.now() - startedAt) / 1000).toFixed(2);
    const errorCount = entries.filter((entry) => severityKind(entry) === "error").length;
    const warningCount = entries.filter((entry) => {
      const kind = severityKind(entry);
      return kind === "warning" || kind === "badbox";
    }).length;
    const hasProblems = entries.length > 0 || !res.ok;
    if (res.ok) {
      buildSummaryState =
        warningCount > 0
          ? { key: "build.summaryOk", vars: { time: seconds, count: warningCount } }
          : { key: "build.summaryOkClean", vars: { time: seconds } };
    } else if (res.cancelled) {
      buildSummaryState = {
        key: "build.summaryCancelled",
        vars: { time: seconds },
      };
    } else if (res.timed_out) {
      buildSummaryState = {
        key: "build.summaryTimeout",
        vars: { time: seconds },
      };
    } else if (errorCount > 0) {
      buildSummaryState = {
        key: "build.summaryFail",
        vars: { code: res.code, time: seconds, count: errorCount },
      };
    } else {
      buildSummaryState = {
        key: "build.summaryFailClean",
        vars: { code: res.code, time: seconds },
      };
    }
    buildSummary.textContent = t(buildSummaryState.key, buildSummaryState.vars);
    if (showLog === "always" || (showLog === "problems" && hasProblems)) {
      showBuildPanel();
    }
    const loaded = res.artifact ? await loadPdfFromPath(res.artifact) : false;
    if (res.ok) {
      setBuildState(t("build.ok"));
      setStatus(loaded ? t("status.buildOk") : t("status.buildOkNoPdf"));
    } else if (res.cancelled) {
      setBuildState(t("build.cancelled"));
      setStatus(t("status.cancelled"));
    } else if (res.timed_out) {
      setBuildState(t("build.timeout"));
      setStatus(t("status.buildTimeout"));
    } else {
      setBuildState(t("build.failedCode", { code: res.code }));
      setStatus(t("status.buildFailed", { code: res.code }));
    }
  } catch (e) {
    const raw = String(e);
    renderLog([], raw);
    buildSummaryState = null;
    buildSummary.textContent = t("status.buildFailedError", { error: raw });
    if (showLog !== "never") showBuildPanel();
    setBuildState(t("build.failed"));
    setStatus(t("status.buildFailedError", { error: raw }));
  } finally {
    buildRunning = false;
    buildBtn.disabled = !currentPath;
    buildBtn.textContent = t("app.build");
  }
}

function applyFormat(kind: string) {
  if (!currentPath) return;
  const isLatex = extensionOf(currentPath) === "tex";
  const sel = view.state.selection.main;
  const selected = view.state.sliceDoc(sel.from, sel.to);

  const wrap = (before: string, after: string, placeholder: string) => {
    const inner = selected || placeholder;
    const insert = before + inner + after;
    const start = sel.from + before.length;
    const end = start + inner.length;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: start, head: end },
    });
    view.focus();
  };

  const linePrefix = (prefix: string) => {
    const line = view.state.doc.lineAt(sel.from);
    const pos = line.from;
    view.dispatch({
      changes: { from: pos, insert: prefix },
      selection: { anchor: sel.from + prefix.length },
    });
    view.focus();
  };

  switch (kind) {
    case "heading":
      if (isLatex) wrap("\\section{", "}", t("format.headingPlaceholder"));
      else linePrefix("= ");
      break;
    case "bold":
      if (isLatex) wrap("\\textbf{", "}", t("format.textPlaceholder"));
      else wrap("*", "*", t("format.textPlaceholder"));
      break;
    case "italic":
      if (isLatex) wrap("\\emph{", "}", t("format.textPlaceholder"));
      else wrap("_", "_", t("format.textPlaceholder"));
      break;
    case "code":
      if (isLatex) wrap("\\texttt{", "}", "code");
      else wrap("`", "`", "code");
      break;
    case "math":
      wrap("$", "$", "x");
      break;
    case "list":
      if (isLatex) linePrefix("\\item ");
      else linePrefix("- ");
      break;
    case "link":
      if (isLatex) wrap("\\url{", "}", "https://");
      else wrap('#link("', '")', "https://");
      break;
  }
}

document
  .querySelectorAll<HTMLButtonElement>("#view-modes button")
  .forEach((btn) =>
    btn.addEventListener("click", () => setViewMode(btn.dataset.mode ?? "split")),
  );

document
  .querySelectorAll<HTMLButtonElement>(".sidebar-tabs button[data-tab]")
  .forEach((btn) =>
    btn.addEventListener("click", () => switchTab(btn.dataset.tab as Tab)),
  );

document
  .querySelectorAll<HTMLButtonElement>(".fmt")
  .forEach((btn) =>
    btn.addEventListener("click", () => applyFormat(btn.dataset.fmt ?? "")),
  );

toggleSidebarBtn.addEventListener("click", toggleSidebar);
toggleSymbolsBtn.addEventListener("click", toggleSymbols);
toggleBuildPanelBtn.addEventListener("click", () => {
  if (buildPanel.hidden) showBuildPanel();
  else hideBuildPanel();
});
buildCloseBtn.addEventListener("click", hideBuildPanel);
toggleRawBtn.addEventListener("click", () => {
  buildRaw.hidden = !buildRaw.hidden;
});

attachResizer(
  sidebarResizer,
  (event) => {
    const left = workspace.getBoundingClientRect().left;
    setSidebarWidth(event.clientX - left);
  },
  () => persistSettings(),
);
attachResizer(
  splitResizer,
  (event) => {
    const editorRect = editorPane.getBoundingClientRect();
    const previewRect = previewPane.getBoundingClientRect();
    const total = editorRect.width + previewRect.width;
    if (total > 0) setSplitRatio((event.clientX - editorRect.left) / total);
  },
  () => persistSettings(),
);
attachResizer(
  buildResizer,
  (event) => {
    const bottom = buildPanel.getBoundingClientRect().bottom;
    setBuildPanelHeight(bottom - event.clientY);
  },
  () => persistSettings(),
);
sidebarResizer.addEventListener("dblclick", () => {
  setSidebarWidth(DEFAULT_SETTINGS.sidebarWidth);
  persistSettings();
});
splitResizer.addEventListener("dblclick", () => {
  setSplitRatio(DEFAULT_SETTINGS.splitRatio);
  persistSettings();
});
buildResizer.addEventListener("dblclick", () => {
  setBuildPanelHeight(DEFAULT_SETTINGS.buildPanelHeight);
  persistSettings();
});
sidebarResizer.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  setSidebarWidth(settings.sidebarWidth + (e.key === "ArrowRight" ? 16 : -16));
  persistSettings();
});
splitResizer.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  setSplitRatio(settings.splitRatio + (e.key === "ArrowRight" ? 0.02 : -0.02));
  persistSettings();
});
buildResizer.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  e.preventDefault();
  setBuildPanelHeight(
    settings.buildPanelHeight + (e.key === "ArrowUp" ? 16 : -16),
  );
  persistSettings();
});
openBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  const willShow = openPopup.hidden;
  openPopup.hidden = !willShow;
  openBtn.setAttribute("aria-expanded", String(willShow));
});
menuOpen.addEventListener("click", () => {
  closeOpenPopup();
  void openFile();
});
menuNew.addEventListener("click", () => {
  closeOpenPopup();
  void newFile();
});
menuSave.addEventListener("click", () => {
  closeOpenPopup();
  void save();
});
newFileBtn.addEventListener("click", () => void newFile());
document.addEventListener("pointerdown", (event) => {
  const target = event.target as HTMLElement | null;
  if (!target?.closest(".hb-menu-wrap")) closeOpenPopup();
});
welcomeOpenBtn.addEventListener("click", () => void openFile());
saveBtn.addEventListener("click", () => void save());
buildBtn.addEventListener("click", () => {
  if (buildRunning) void cancelBuild();
  else void build();
});
$("#insert-link").addEventListener("click", () => applyFormat("link"));

void listen<BuildLineEvent>("build-line", (event) => {
  if (!buildRunning) return;
  liveLog += `${event.payload.line}\n`;
  buildRaw.textContent = liveLog;
});
void listen("ui-themes-changed", () => {
  void refreshUiThemes(true);
});

const appWindow = getCurrentWindow();
if (platform === "macos") {
  void invoke<number | null>("native_titlebar_height")
    .then((height) => {
      if (typeof height === "number") {
        document.documentElement.style.setProperty(
          "--native-titlebar-height",
          `${height}px`,
        );
      }
    })
    .catch(() => {});
}
async function syncFullscreenMark() {
  if (platform !== "macos") return;
  try {
    const on = await appWindow.isFullscreen();
    if (on) document.documentElement.dataset.windowFullscreen = "";
    else delete document.documentElement.dataset.windowFullscreen;
  } catch {
    // no window backend
  }
}
void appWindow.onResized(() => {
  void syncFullscreenMark();
});
void syncFullscreenMark();
winMinBtn.addEventListener("click", () => {
  void appWindow.minimize().catch(() => {});
});
winMaxBtn.addEventListener("click", () => {
  void appWindow.toggleMaximize().catch(() => {});
});
winCloseBtn.addEventListener("click", () => {
  void appWindow.close().catch(() => {});
});
for (const handle of windowResizeEls) {
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const direction = handle.dataset.resize;
    if (!direction) return;
    void appWindow
      .startResizeDragging(
        direction as Parameters<typeof appWindow.startResizeDragging>[0],
      )
      .catch(() => {});
  });
}
$("#headerbar").addEventListener("dblclick", (event) => {
  if ((event.target as HTMLElement).closest("button")) return;
  void appWindow.toggleMaximize().catch(() => {});
});

pagePrev.addEventListener("click", () => void viewer.prevPage());
pageNext.addEventListener("click", () => void viewer.nextPage());
zoomOutBtn.addEventListener("click", () => void viewer.zoomOut());
zoomInBtn.addEventListener("click", () => void viewer.zoomIn());
fitWidthBtn.addEventListener("click", () => void viewer.fitWidth());
presentBtn.addEventListener("click", () => void startPresentation());
presentation.addEventListener("click", () => {
  if (presenting) void presenter.next();
});
window.addEventListener("resize", () => {
  if (presenting) void presenter.rerender();
});
reloadPdfBtn.addEventListener("click", () => void viewer.reload());
pageInput.addEventListener("change", async () => {
  await viewer.setPage(Number(pageInput.value));
  pageInput.value = String(viewer.currentPage);
});

openSettingsBtn.addEventListener("click", openSettings);
profileChip.addEventListener("click", (event) => {
  event.stopPropagation();
  if (profileMenu.hidden) openProfileMenu();
  else closeProfileMenu();
});
profileChip.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    openProfileMenu();
  } else if (event.key === "Escape") {
    closeProfileMenu();
  }
});
profileMenu.addEventListener("click", (event) => {
  const option = (event.target as HTMLElement).closest<HTMLButtonElement>(".profile-option");
  if (!option) return;
  event.stopPropagation();
  chooseProfile(option.dataset.profile ?? "");
});
profileMenu.addEventListener("keydown", (event) => {
  const index = profileOptions.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "Escape") {
    event.preventDefault();
    closeProfileMenu();
    profileChip.focus();
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    profileOptions[(index + 1) % profileOptions.length]?.focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    profileOptions[(index - 1 + profileOptions.length) % profileOptions.length]?.focus();
  } else if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.click();
  } else if (event.key === "Tab") {
    closeProfileMenu();
  }
});
document.addEventListener("pointerdown", (event) => {
  const target = event.target as HTMLElement | null;
  if (!target?.closest("#profile-wrap")) closeProfileMenu();
});
settingsCloseBtn.addEventListener("click", closeSettings);
settingsDoneBtn.addEventListener("click", closeSettings);
settingsBackdrop.addEventListener("click", (e) => {
  if (e.target === settingsBackdrop) closeSettings();
});
settingUiStyle.addEventListener("change", () => {
  settings.uiStyle = settingUiStyle.value;
  persistSettings();
  void applyUiStyle();
  syncSettingsControls();
});
uiStyleImportBtn.addEventListener("click", () => void importUiStyle());
uiStyleRemoveBtn.addEventListener("click", () => void removeUiStyle());
for (const control of [
  settingTheme,
  settingLocale,
  settingUiFont,
  settingZoom,
  settingFontFamily,
  settingFontSize,
  settingLineHeight,
  settingTabSize,
  settingLineWrap,
  settingShowLineNumbers,
  settingHighlightLine,
  settingPdfZoom,
  settingPdfBg,
  settingAutoBuild,
  settingBuildTimeout,
  settingAutoShowLog,
]) {
  control.addEventListener("change", updateSettingsFromControls);
}
settingsNav.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
    "button[data-page]",
  );
  if (!btn) return;
  settingsSearch.value = "";
  setSettingsPage(btn.dataset.page ?? "appearance");
});
settingsSearch.addEventListener("input", () => updateSettingsPageView());
settingsResetBtn.addEventListener("click", () => {
  settings = { ...DEFAULT_SETTINGS };
  persistSettings();
  applyVisualSettings();
  applyLocale();
  syncSettingsControls();
  void applyUiStyle();
});

window.addEventListener("keydown", (e) => {
  if (presenting) {
    const key = e.key;
    if (key === "Escape") {
      e.preventDefault();
      void exitPresentation();
      return;
    }
    if (
      key === "ArrowRight" ||
      key === "ArrowDown" ||
      key === "PageDown" ||
      key === " " ||
      key === "Enter"
    ) {
      e.preventDefault();
      void presenter.next();
      return;
    }
    if (
      key === "ArrowLeft" ||
      key === "ArrowUp" ||
      key === "PageUp" ||
      key === "Backspace"
    ) {
      e.preventDefault();
      void presenter.prev();
      return;
    }
    if (key === "Home") {
      e.preventDefault();
      void presenter.first();
      return;
    }
    if (key === "End") {
      e.preventDefault();
      void presenter.last();
      return;
    }
    if (key === "b" || key === "B" || key === ".") {
      e.preventDefault();
      presenter.toggleBlank();
      return;
    }
    return;
  }
  if (e.key === "F5") {
    e.preventDefault();
    void startPresentation();
    return;
  }
  const mod = e.ctrlKey || e.metaKey;
  if (mod && (e.key === "=" || e.key === "+")) {
    e.preventDefault();
    adjustUiZoom(10);
    return;
  }
  if (mod && (e.key === "-" || e.key === "_")) {
    e.preventDefault();
    adjustUiZoom(-10);
    return;
  }
  if (mod && e.key === "0") {
    e.preventDefault();
    setUiZoom(DEFAULT_SETTINGS.zoom);
    return;
  }
  if (mod && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void save();
  } else if (mod && e.key.toLowerCase() === "b") {
    e.preventDefault();
    void build();
  } else if (e.key === "Escape" && !settingsBackdrop.hidden) {
    e.preventDefault();
    closeSettings();
  } else if (e.key === "F2") {
    e.preventDefault();
    toggleSidebar();
  } else if (e.key === "F3") {
    e.preventDefault();
    toggleSymbols();
  }
});

updateTitle();
updateProfileChip();
updateCursorPos();
setDocumentOpen(false);
switchTab("outline");
enhanceSelects();
applyLocale();
void refreshUiThemes();

void (async () => {
  try {
    const path = await invoke<string | null>("initial_file");
    if (path) await openPath(path);
  } catch (e) {
    setStatus(t("status.initFailed", { error: String(e) }));
  }
})();
