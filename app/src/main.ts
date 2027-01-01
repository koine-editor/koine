import "./styles.css";
import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { StreamLanguage, indentUnit } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { troff } from "@codemirror/legacy-modes/mode/troff";
import { asciidocMode, bibtexMode } from "./modes";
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
  type OutlineRule,
  type LogEntry,
  type OutlineItem,
} from "./analysis";
import { applyTranslations, setLocale, t, type Locale } from "./i18n";
import { ABOUT_LICENSE, CREDIT_GROUPS } from "./about";

interface BuildResult {
  ok: boolean;
  code: number;
  log: string;
  artifact: string | null;
  artifact_path?: string | null;
  diagnostics?: LogEntry[];
  cancelled?: boolean;
  timed_out?: boolean;
  watching?: boolean;
}

interface WatchStateEvent {
  running: boolean;
  path: string;
  code: number | null;
  cancelled: boolean;
  error: string | null;
}

interface SynctexPoint {
  page: number;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
}

interface SynctexLocation {
  file: string;
  line: number;
  column: number | null;
}

interface CompletionItem {
  label: string;
  insert: string | null;
  detail: string | null;
}

interface AppUpdateStatus {
  currentVersion: string;
  latestVersion: string;
  packageKind: string;
  available: boolean;
  canInstall: boolean;
  installBlocker: string | null;
  releaseUrl: string;
  notes: string;
  assetName: string | null;
  installCommand: string;
}

interface AppUpdateInstallResult {
  message: string;
  restartRequired: boolean;
}

interface AppUpdateProgress {
  phase: string;
  downloaded: number;
  total: number | null;
}

interface DocTab {
  path: string;
  state: EditorState;
  dirty: boolean;
}

interface BuildLineEvent {
  stream: string;
  line: string;
}

type Tab = "outline" | "symbols" | "stats";

interface PluginHooks {
  build: boolean;
  format: boolean;
  symbol: boolean;
}

interface PluginSetting {
  key: string;
  kind: "text" | "number" | "range" | "toggle" | "select";
  label: string;
  help: string;
  placeholder: string | null;
  secret: boolean;
  multiline: boolean;
  options: string[];
  min: number | null;
  max: number | null;
  step: number | null;
  unit: string;
  default: string | number | boolean | null;
  value: string | number | boolean;
}

interface PluginInfo {
  id: string;
  name: string;
  version: string;
  api: string;
  description: string;
  authors: string[];
  license: string;
  source: "user" | "dev";
  removable: boolean;
  enabled: boolean;
  loaded: boolean;
  loadError: string | null;
  signature: "verified" | "unknown" | "unsigned";
  keyId: string | null;
  trusted: boolean;
  extensions: string[];
  syntax: string;
  capabilities: string[];
  hooks: PluginHooks;
  outline: OutlineRule[];
  settings: PluginSetting[];
  completion: CompletionItem[];
  icon: string | null;
  updateManifest: string | null;
}

interface TrustedKeyInfo {
  keyId: string;
  name: string;
  publicKey: string;
  addedAt: string;
}

interface UpdateInfo {
  id: string;
  name: string;
  currentVersion: string;
  version: string;
  notes: string;
  sha256: string;
  url: string;
  file: string;
  size: number | null;
  api: string | null;
}

interface ExportReport {
  signature: "kept" | "dropped" | "none";
  path: string;
}

type PluginUpdateState =
  | { status: "checking" | "updating" }
  | { status: "none" }
  | { status: "error"; error: string }
  | { status: "available"; info: UpdateInfo };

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
const pdfPages = $<HTMLDivElement>("#pdf-pages");
const pdfEmpty = $<HTMLDivElement>("#pdf-empty");
const syncForwardBtn = $<HTMLButtonElement>("#sync-forward");
const recentSep = $<HTMLDivElement>("#recent-sep");
const recentLabel = $<HTMLDivElement>("#recent-label");
const recentList = $<HTMLDivElement>("#recent-list");
const docTabbar = $<HTMLDivElement>("#doc-tabbar");
const docTabButton = $<HTMLButtonElement>("#doc-tab-button");
const docTabLabel = $<HTMLSpanElement>("#doc-tab-label");
const docRootBadge = $<HTMLSpanElement>("#doc-root-badge");
const docTabNew = $<HTMLButtonElement>("#doc-tab-new");
const docTabPopup = $<HTMLDivElement>("#doc-tab-popup");
const docTabList = $<HTMLDivElement>("#doc-tab-list");
const docRootSet = $<HTMLButtonElement>("#doc-root-set");
const docRootChoices = $<HTMLDivElement>("#doc-root-choices");
const docRootUnset = $<HTMLButtonElement>("#doc-root-unset");
const profileChip = $<HTMLButtonElement>("#profile-chip");
const profileChipLabel = $<HTMLSpanElement>("#profile-chip-label");
const profileChipIcon = $<HTMLImageElement>("#profile-chip-icon");
const profileMenu = $<HTMLDivElement>("#profile-menu");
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
const settingsScroll = $<HTMLDivElement>("#settings-scroll");
const aboutHome = $<HTMLDivElement>("#about-home");
const aboutCredits = $<HTMLDivElement>("#about-credits");
const aboutLicense = $<HTMLDivElement>("#about-license");
const aboutUpdate = $<HTMLDivElement>("#about-update");
const aboutCreditsList = $<HTMLDivElement>("#about-credits-list");
const aboutLicenseText = $<HTMLPreElement>("#about-license-text");
const aboutVersion = $<HTMLSpanElement>("#about-version");
const aboutError = $<HTMLParagraphElement>("#about-error");
const updateCurrent = $<HTMLSpanElement>("#update-current");
const updateLatest = $<HTMLSpanElement>("#update-latest");
const updateKind = $<HTMLSpanElement>("#update-kind");
const updateMethod = $<HTMLSpanElement>("#update-method");
const updateAvailable = $<HTMLDivElement>("#update-available");
const updateAvailableTitle = $<HTMLDivElement>("#update-available-title");
const updateNotes = $<HTMLPreElement>("#update-notes");
const updateBlocker = $<HTMLParagraphElement>("#update-blocker");
const updateDevCommand = $<HTMLPreElement>("#update-dev-command");
const updateMessage = $<HTMLParagraphElement>("#update-message");
const updateError = $<HTMLParagraphElement>("#update-error");
const updateProgress = $<HTMLDivElement>("#update-progress");
const updateProgressTrack = $<HTMLDivElement>("#update-progress-track");
const updateProgressBar = $<HTMLSpanElement>("#update-progress-bar");
const updateProgressLabel = $<HTMLSpanElement>("#update-progress-label");
const updateProgressSize = $<HTMLSpanElement>("#update-progress-size");
const updateCheckBtn = $<HTMLButtonElement>("#update-check");
const updateInstallBtn = $<HTMLButtonElement>("#update-install");
const updateCancelBtn = $<HTMLButtonElement>("#update-cancel");
const updateReleaseBtn = $<HTMLButtonElement>("#update-release");

let appUpdateStatus: AppUpdateStatus | null = null;
let appUpdateChecking = false;
let appUpdateInstalling = false;
let appUpdateCanceling = false;
let appUpdateProgress: AppUpdateProgress | null = null;
let appUpdateMessage = "";
let appUpdateError = "";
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
const settingUpdateChannel = $<HTMLSelectElement>("#setting-update-channel");
const pluginImportBtn = $<HTMLButtonElement>("#plugin-import");
const pluginOpenFolderBtn = $<HTMLButtonElement>("#plugin-open-folder");
const pluginCheckUpdatesBtn = $<HTMLButtonElement>("#plugin-check-updates");
const pluginUpdateAllBtn = $<HTMLButtonElement>("#plugin-update-all");
const pluginUpdateCount = $<HTMLSpanElement>("#plugin-update-count");
const pluginMessage = $<HTMLDivElement>("#plugin-message");
const pluginList = $<HTMLDivElement>("#plugin-list");
const pluginUpdateList = $<HTMLDivElement>("#plugin-update-list");
const pluginTabButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>(".plugin-tab"),
);
const pluginTabInstalled = $<HTMLDivElement>("#plugin-tab-installed");
const pluginTabUpdates = $<HTMLDivElement>("#plugin-tab-updates");
const pluginTabTrust = $<HTMLDivElement>("#plugin-tab-trust");
const pluginSettingsView = $<HTMLElement>("#plugin-settings-view");
const pluginSettingsBackBtn = $<HTMLButtonElement>("#plugin-settings-back");
const pluginSettingsMark = $<HTMLSpanElement>("#plugin-settings-mark");
const pluginSettingsName = $<HTMLElement>("#plugin-settings-name");
const pluginSettingsVersion = $<HTMLSpanElement>("#plugin-settings-version");
const pluginSettingsForm = $<HTMLDivElement>("#plugin-settings-form");
const trustedKeysEl = $<HTMLDivElement>("#trusted-keys");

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
  updateChannel: "stable" | "unstable";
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
  updateChannel: "stable",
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
      updateChannel: parsed.updateChannel === "unstable" ? "unstable" : "stable",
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
  const syntax = activePlugin(path)?.syntax ?? "";
  if (syntax === "typst") return typst_lezer();
  if (syntax === "latex") return StreamLanguage.define(stex);
  if (syntax === "roff") return StreamLanguage.define(troff);
  if (syntax === "bibtex") return StreamLanguage.define(bibtexMode);
  if (syntax === "asciidoc") return StreamLanguage.define(asciidocMode);
  return [];
}

let currentPath: string | null = null;
let docTabs: DocTab[] = [];
let rootPath: string | null = null;
let watchRunning = false;
let watchPath: string | null = null;
let watchArtifact: string | null = null;
let watchSaveTimer: number | undefined;
let recentFiles: string[] = loadRecentFiles();
let plugins: PluginInfo[] = [];
const pluginUpdateStates: Record<string, PluginUpdateState> = {};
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

function pluginCompletionSource(context: CompletionContext): CompletionResult | null {
  const plugin = activePlugin(currentPath);
  const items = plugin?.completion ?? [];
  if (!items.length) return null;
  const syntax = plugin?.syntax ?? "";
  const word = context.matchBefore(/[\\@#:]?[A-Za-z0-9_.*:-]*$/);
  if (!word) return null;
  const raw = word.text;
  let prefix = raw;
  if (syntax === "typst" && prefix.startsWith("#")) prefix = prefix.slice(1);
  if (syntax === "bibtex" && prefix.startsWith("@")) prefix = prefix.slice(1);
  if (syntax === "latex" && prefix.startsWith("\\")) prefix = prefix.slice(1);
  if (!raw && !context.explicit) return null;
  if (!prefix && !context.explicit && !raw) return null;
  if (syntax === "typst" && !raw.startsWith("#") && !context.explicit) return null;
  if (syntax === "bibtex" && !raw.startsWith("@") && !context.explicit) return null;
  if (syntax === "latex" && !raw.startsWith("\\") && !context.explicit) return null;
  const lower = prefix.toLowerCase();
  const options = items
    .filter((item) => item.label.toLowerCase().startsWith(lower))
    .slice(0, 80)
    .map((item) => ({
      label: item.label,
      detail: item.detail ?? undefined,
      apply: item.insert ?? item.label,
      type: "keyword",
    }));
  if (!options.length) return null;
  return {
    from: word.from,
    options,
    filter: false,
    validFor: /^[\\@#:]?[A-Za-z0-9_.*:-]*$/,
  };
}

function makeState(doc: string, path: string | null): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      basicSetup,
      autocompletion({ override: [pluginCompletionSource] }),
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
            if (watchRunning) scheduleWatchSave();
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

function applyEditorExtensions() {
  view.dispatch({
    effects: [
      themeCompartment.reconfigure(themeExtensions()),
      wrapCompartment.reconfigure(settings.lineWrap ? EditorView.lineWrapping : []),
      tabCompartment.reconfigure(tabExtensions()),
      languageCompartment.reconfigure(languageExtension(currentPath)),
    ],
  });
}

function applyEditorLanguage() {
  view.dispatch({
    effects: languageCompartment.reconfigure(languageExtension(currentPath)),
  });
  updateSyncButton();
  runAnalysis();
}

darkQuery.addEventListener("change", () => {
  if (settings.theme === "system") {
    applyVisualSettings();
    renderAccentSwatches();
  }
});

let viewerHasDoc = false;

function syncSupported(): boolean {
  const target = effectiveRoot() ?? currentPath;
  const plugin = activePlugin(target);
  return !!plugin && plugin.capabilities.includes("synctex");
}

function updateSyncButton() {
  const supported = syncSupported();
  syncForwardBtn.hidden = !supported;
  syncForwardBtn.disabled = !supported || !viewerHasDoc;
}

const viewer = new PdfViewer(pdfPages, pdfPane, pdfEmpty);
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
  viewerHasDoc = state.hasDoc;
  updateSyncButton();
};
viewer.clear();

function applySplit() {
  const mode = workspace.dataset.mode;
  if (mode === "preview") {
    editorPane.style.flex = "0 0 0";
    previewPane.style.flex = "1 1 0";
  } else if (mode === "edit") {
    editorPane.style.flex = "1 1 0";
    previewPane.style.flex = "0 0 0";
  } else {
    editorPane.style.flex = `${settings.splitRatio} 1 0`;
    previewPane.style.flex = `${1 - settings.splitRatio} 1 0`;
  }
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
  applyEditorExtensions();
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
  plugins: "settings.plugins",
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

function showPluginMessage(text: string, error = false) {
  pluginMessage.textContent = text;
  pluginMessage.hidden = !text;
  pluginMessage.classList.toggle("error", error);
}

function replacePlugin(updated: PluginInfo) {
  const index = plugins.findIndex((plugin) => plugin.id === updated.id);
  if (index >= 0) plugins[index] = updated;
  else plugins.push(updated);
  plugins.sort((a, b) => a.id.localeCompare(b.id));
}

function pluginInitial(name: string): string {
  return (Array.from(name.trim())[0] ?? "?").toUpperCase();
}

function pluginMark(name: string, icon: string | null = null): HTMLSpanElement {
  const mark = document.createElement("span");
  mark.className = "plugin-mark";
  mark.setAttribute("aria-hidden", "true");
  if (icon) {
    const img = document.createElement("img");
    img.src = icon;
    img.alt = "";
    mark.appendChild(img);
  } else {
    mark.textContent = pluginInitial(name);
  }
  return mark;
}

function setPluginMark(
  mark: HTMLElement,
  name: string,
  icon: string | null = null,
) {
  mark.replaceChildren();
  mark.textContent = "";
  if (icon) {
    const img = document.createElement("img");
    img.src = icon;
    img.alt = "";
    mark.appendChild(img);
  } else {
    mark.textContent = pluginInitial(name);
  }
}

function signatureLabel(plugin: PluginInfo): string {
  if (plugin.signature === "verified") return t("plugins.verified");
  if (plugin.signature === "unknown") return t("plugins.unknownSigner");
  return t("plugins.unsigned");
}

function pluginActionButton(
  label: string,
  onClick: () => void,
  disabled = false,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "small-btn";
  btn.textContent = label;
  btn.disabled = disabled;
  btn.addEventListener("click", onClick);
  return btn;
}

let pluginTab: "installed" | "updates" | "trust" = "installed";
let pluginSettingsId: string | null = null;
let pluginBusyId: string | null = null;
let pluginImporting = false;
let pluginUpdatesChecked = false;
let trustedKeysCache: TrustedKeyInfo[] = [];
let trustRenameKeyId: string | null = null;

function updatePluginTabState() {
  pluginTabButtons.forEach((btn) => {
    const active = btn.dataset.pluginTab === pluginTab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  const states = Object.values(pluginUpdateStates);
  const available = states.filter((state) => state.status === "available").length;
  pluginUpdateCount.hidden = available === 0;
  pluginUpdateCount.textContent = String(available);
  pluginUpdateAllBtn.disabled =
    available === 0 ||
    states.some((state) => state.status === "updating" || state.status === "checking");
  pluginImportBtn.disabled = pluginImporting;
}

function bindDebouncedText(
  input: HTMLInputElement | HTMLTextAreaElement,
  commit: (value: string) => void,
) {
  let timer: number | undefined;
  let lastCommitted = input.value;
  const flush = () => {
    window.clearTimeout(timer);
    timer = undefined;
    if (input.value === lastCommitted) return;
    lastCommitted = input.value;
    commit(input.value);
  };
  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(flush, 350);
  });
  input.addEventListener("blur", flush);
  input.addEventListener("keydown", (event: Event) => {
    const key = (event as KeyboardEvent).key;
    if (key === "Enter" && !(event as KeyboardEvent).isComposing && input.tagName === "INPUT") {
      event.preventDefault();
      flush();
    }
  });
}

async function updatePluginSetting(
  pluginId: string,
  key: string,
  value: string | number | boolean,
) {
  try {
    const updated = await invoke<PluginInfo>("plugin_set_setting", {
      id: pluginId,
      key,
      value,
    });
    replacePlugin(updated);
  } catch (e) {
    showPluginMessage(t("plugins.settingFailed", { error: String(e) }), true);
  }
}

function renderPluginInstalled() {
  pluginList.replaceChildren();
  if (plugins.length === 0) {
    const empty = document.createElement("div");
    empty.className = "plugin-empty";
    empty.textContent = t("plugins.empty");
    pluginList.appendChild(empty);
    return;
  }
  for (const plugin of plugins) {
    const card = document.createElement("article");
    card.className = "plugin-card";
    card.dataset.search = `${plugin.id} ${plugin.name}`;
    const head = document.createElement("div");
    head.className = "plugin-card-head";
    head.appendChild(pluginMark(plugin.name, plugin.icon));
    const copy = document.createElement("div");
    copy.className = "plugin-card-copy";
    const title = document.createElement("div");
    title.className = "plugin-title";
    const name = document.createElement("strong");
    name.textContent = plugin.name;
    const version = document.createElement("span");
    version.className = "plugin-id";
    version.textContent = plugin.version;
    title.append(name, version);
    copy.appendChild(title);
    const desc = document.createElement("p");
    desc.className = "plugin-description";
    desc.textContent = plugin.description || t("plugins.noDescription");
    copy.appendChild(desc);
    head.appendChild(copy);
    card.appendChild(head);

    const badges = document.createElement("div");
    badges.className = "plugin-badges";
    const sigBadge = document.createElement("span");
    sigBadge.className = `plugin-badge ${plugin.signature}`;
    sigBadge.textContent = signatureLabel(plugin);
    badges.appendChild(sigBadge);
    if (plugin.source === "dev") {
      const devBadge = document.createElement("span");
      devBadge.className = "plugin-badge dev";
      devBadge.textContent = t("plugins.devSource");
      badges.appendChild(devBadge);
    }
    const apiBadge = document.createElement("span");
    apiBadge.className = "plugin-badge";
    apiBadge.textContent = plugin.api;
    badges.appendChild(apiBadge);
    for (const capability of plugin.capabilities) {
      const capBadge = document.createElement("span");
      capBadge.className = "plugin-badge cap";
      capBadge.textContent = capability;
      badges.appendChild(capBadge);
    }
    card.appendChild(badges);

    if (plugin.loadError) {
      const error = document.createElement("div");
      error.className = "plugin-error";
      error.textContent = t("plugins.loadError", { error: plugin.loadError });
      card.appendChild(error);
    }

    const updateState = pluginUpdateStates[plugin.id];
    const busy =
      pluginBusyId === plugin.id ||
      updateState?.status === "updating" ||
      updateState?.status === "checking";
    const actions = document.createElement("div");
    actions.className = "plugin-card-footer";
    const buttons = document.createElement("div");
    buttons.className = "plugin-card-actions";
    const settingsBtn = pluginActionButton(
      t("plugins.settings"),
      () => {
        pluginSettingsId = plugin.id;
        renderPluginPage();
      },
      busy || plugin.settings.length === 0,
    );
    if (plugin.settings.length === 0) settingsBtn.title = t("plugins.noSettings");
    buttons.appendChild(settingsBtn);
    if (plugin.updateManifest && updateState?.status === "available") {
      buttons.appendChild(
        pluginActionButton(
          t("plugins.updateTo", { version: updateState.info.version }),
          () => void applyPluginUpdate(plugin),
          busy,
        ),
      );
    }
    if (plugin.signature === "unknown") {
      buttons.appendChild(
        pluginActionButton(t("plugins.trust"), () => void trustPlugin(plugin), busy),
      );
    }
    buttons.appendChild(
      pluginActionButton(
        t("plugins.export"),
        () => void exportPluginPackage(plugin),
        busy,
      ),
    );
    if (plugin.removable) {
      const uninstall = pluginActionButton(
        t("plugins.uninstall"),
        () => void uninstallPlugin(plugin),
        busy,
      );
      uninstall.classList.add("danger");
      buttons.appendChild(uninstall);
    }
    actions.appendChild(buttons);
    if (plugin.removable) {
      const enableLabel = document.createElement("label");
      enableLabel.className = "plugin-enable";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "switch";
      checkbox.checked = plugin.enabled;
      checkbox.disabled = busy;
      checkbox.addEventListener("change", () => {
        void (async () => {
          try {
            const updated = await invoke<PluginInfo>("plugin_set_enabled", {
              id: plugin.id,
              enabled: checkbox.checked,
            });
            replacePlugin(updated);
            await refreshPlugins();
          } catch (e) {
            showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
            checkbox.checked = plugin.enabled;
          }
        })();
      });
      const enableText = document.createElement("span");
      enableText.textContent = plugin.enabled ? t("plugins.enabled") : t("plugins.disabled");
      enableLabel.append(checkbox, enableText);
      actions.appendChild(enableLabel);
    }
    card.appendChild(actions);
    pluginList.appendChild(card);
  }
}

function renderPluginSettingsView() {
  const plugin = plugins.find((entry) => entry.id === pluginSettingsId);
  if (!plugin) {
    pluginSettingsId = null;
    renderPluginPage();
    return;
  }
  setPluginMark(pluginSettingsMark, plugin.name, plugin.icon);
  pluginSettingsName.textContent = plugin.name;
  pluginSettingsVersion.textContent = plugin.version;
  pluginSettingsForm.replaceChildren();
  if (plugin.settings.length === 0) {
    const note = document.createElement("div");
    note.className = "plugin-empty";
    note.textContent = t("plugins.noSettings");
    pluginSettingsForm.appendChild(note);
    return;
  }
  for (const setting of plugin.settings) {
    const row = document.createElement("label");
    row.className = "setting-row";
    row.dataset.search = `${plugin.id} ${plugin.name} ${setting.key} ${setting.label}`;
    const label = document.createElement("span");
    label.className = "plugin-setting-label";
    label.textContent = setting.label;
    if (setting.help) {
      const help = document.createElement("small");
      help.className = "plugin-setting-help";
      help.textContent = setting.help;
      label.appendChild(help);
    }
    row.appendChild(label);
    if (setting.kind === "select") {
      const select = document.createElement("select");
      for (const option of setting.options) {
        const item = document.createElement("option");
        item.value = option;
        item.textContent = option;
        select.appendChild(item);
      }
      select.value = String(setting.value);
      select.addEventListener("change", () => {
        void updatePluginSetting(plugin.id, setting.key, select.value);
      });
      row.appendChild(select);
    } else if (setting.kind === "toggle") {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "switch";
      input.checked = Boolean(setting.value);
      input.addEventListener("change", () => {
        void updatePluginSetting(plugin.id, setting.key, input.checked);
      });
      row.appendChild(input);
    } else if (setting.kind === "range") {
      const wrap = document.createElement("div");
      wrap.className = "plugin-range";
      const input = document.createElement("input");
      input.type = "range";
      input.min = String(setting.min ?? 0);
      input.max = String(setting.max ?? 100);
      input.step = String(setting.step ?? 1);
      input.value = String(Number(setting.value));
      const output = document.createElement("span");
      output.className = "plugin-range-value";
      output.textContent = `${input.value}${setting.unit}`;
      input.addEventListener("input", () => {
        output.textContent = `${input.value}${setting.unit}`;
      });
      input.addEventListener("change", () => {
        void updatePluginSetting(plugin.id, setting.key, Number(input.value));
      });
      wrap.append(input, output);
      row.appendChild(wrap);
    } else if (setting.kind === "number") {
      const input = document.createElement("input");
      input.type = "number";
      input.value = String(setting.value);
      if (setting.min !== null && setting.min !== undefined) input.min = String(setting.min);
      if (setting.max !== null && setting.max !== undefined) input.max = String(setting.max);
      if (setting.step !== null && setting.step !== undefined) input.step = String(setting.step);
      input.addEventListener("change", () => {
        const parsed = Number(input.value);
        void updatePluginSetting(plugin.id, setting.key, Number.isFinite(parsed) ? parsed : 0);
      });
      row.appendChild(input);
    } else {
      const input: HTMLInputElement | HTMLTextAreaElement = setting.multiline
        ? document.createElement("textarea")
        : document.createElement("input");
      if (setting.multiline) {
        (input as HTMLTextAreaElement).rows = 4;
      } else {
        const textInput = input as HTMLInputElement;
        textInput.type = setting.secret ? "password" : "text";
        if (setting.placeholder) textInput.placeholder = setting.placeholder;
      }
      input.className = "text-input";
      input.value = String(setting.value);
      bindDebouncedText(input, (value) => {
        void updatePluginSetting(plugin.id, setting.key, value);
      });
      row.appendChild(input);
    }
    pluginSettingsForm.appendChild(row);
  }
  enhanceSelects(pluginSettingsForm);
}

function renderPluginUpdates() {
  pluginUpdateList.replaceChildren();
  const candidates = plugins.filter((plugin) => plugin.updateManifest);
  if (candidates.length === 0) {
    const note = document.createElement("div");
    note.className = "plugin-empty";
    note.textContent = t("plugins.noUpdateSource");
    pluginUpdateList.appendChild(note);
    return;
  }
  const anyState = candidates.some((plugin) => pluginUpdateStates[plugin.id] !== undefined);
  if (!pluginUpdatesChecked && !anyState) {
    const note = document.createElement("div");
    note.className = "plugin-empty";
    note.textContent = t("plugins.updatesNotChecked");
    pluginUpdateList.appendChild(note);
  }
  for (const plugin of candidates) {
    const item = document.createElement("article");
    item.className = "plugin-update-item";
    const head = document.createElement("div");
    head.className = "plugin-update-head";
    const name = document.createElement("strong");
    name.textContent = plugin.name;
    const version = document.createElement("span");
    version.className = "plugin-id";
    version.textContent = plugin.version;
    head.append(name, version);
    item.appendChild(head);
    const state = pluginUpdateStates[plugin.id];
    if (state) {
      const status = document.createElement("div");
      status.className = "plugin-update-status";
      if (state.status === "checking") {
        status.textContent = t("plugins.checking");
      } else if (state.status === "updating") {
        status.textContent = t("plugins.updating");
      } else if (state.status === "none") {
        status.textContent = t("plugins.noUpdate");
      } else if (state.status === "error") {
        status.className += " plugin-error";
        status.textContent = t("plugins.updateFailed", { error: state.error });
      } else if (state.status === "available") {
        status.textContent = t("plugins.updateTo", { version: state.info.version });
        item.appendChild(status);
        if (state.info.notes) {
          const notes = document.createElement("div");
          notes.className = "plugin-update-notes";
          notes.textContent = state.info.notes;
          item.appendChild(notes);
        }
        const actions = document.createElement("div");
        actions.className = "plugin-card-actions";
        actions.appendChild(
          pluginActionButton(
            t("plugins.updateTo", { version: state.info.version }),
            () => void applyPluginUpdate(plugin),
          ),
        );
        item.appendChild(actions);
        pluginUpdateList.appendChild(item);
        continue;
      }
      item.appendChild(status);
    }
    pluginUpdateList.appendChild(item);
  }
}

function renderPluginTrust() {
  trustedKeysEl.replaceChildren();
  if (trustedKeysCache.length === 0) {
    const note = document.createElement("div");
    note.className = "plugin-empty";
    note.textContent = t("plugins.noTrustedKeys");
    trustedKeysEl.appendChild(note);
    return;
  }
  for (const key of trustedKeysCache) {
    const card = document.createElement("article");
    card.className = "plugin-trust-card";
    const head = document.createElement("div");
    head.className = "plugin-card-head";
    const displayName = key.name.trim() || t("plugins.unnamedSigner");
    head.appendChild(pluginMark(displayName));
    const copy = document.createElement("div");
    copy.className = "plugin-card-copy";
    if (trustRenameKeyId === key.keyId) {
      const input = document.createElement("input");
      input.className = "text-input plugin-trust-rename";
      input.value = key.name;
      input.placeholder = t("plugins.unnamedSigner");
      const save = () => void saveTrustRename(key.keyId, input.value);
      window.requestAnimationFrame(() => input.focus());
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          save();
        } else if (event.key === "Escape") {
          trustRenameKeyId = null;
          renderPluginTrust();
        }
      });
      copy.appendChild(input);
      head.appendChild(copy);
      card.appendChild(head);
      const actions = document.createElement("div");
      actions.className = "plugin-card-actions";
      actions.append(
        pluginActionButton(t("plugins.save"), save),
        pluginActionButton(t("plugins.cancel"), () => {
          trustRenameKeyId = null;
          renderPluginTrust();
        }),
      );
      card.appendChild(actions);
    } else {
      const name = document.createElement("strong");
      name.textContent = displayName;
      const code = document.createElement("code");
      code.className = "plugin-trust-key";
      code.textContent = key.keyId;
      copy.append(name, code);
      if (key.addedAt) {
        const date = document.createElement("span");
        date.className = "plugin-id";
        date.textContent = key.addedAt;
        copy.appendChild(date);
      }
      head.appendChild(copy);
      card.appendChild(head);
      const actions = document.createElement("div");
      actions.className = "plugin-card-actions";
      actions.append(
        pluginActionButton(t("plugins.rename"), () => {
          trustRenameKeyId = key.keyId;
          renderPluginTrust();
        }),
        pluginActionButton(t("plugins.forget"), () => void forgetTrustedKey(key)),
      );
      card.appendChild(actions);
    }
    trustedKeysEl.appendChild(card);
  }
}

function renderPluginPage() {
  updatePluginTabState();
  const inSettings = pluginSettingsId !== null;
  pluginTabInstalled.hidden = inSettings || pluginTab !== "installed";
  pluginTabUpdates.hidden = inSettings || pluginTab !== "updates";
  pluginTabTrust.hidden = inSettings || pluginTab !== "trust";
  pluginSettingsView.hidden = !inSettings;
  if (inSettings) {
    renderPluginSettingsView();
    return;
  }
  if (pluginTab === "installed") renderPluginInstalled();
  else if (pluginTab === "updates") renderPluginUpdates();
  else renderPluginTrust();
}

async function refreshTrustedKeys() {
  try {
    trustedKeysCache = await invoke<TrustedKeyInfo[]>("trusted_keys");
  } catch {
    trustedKeysCache = [];
  }
  if (pluginTab === "trust" && pluginSettingsId === null) renderPluginTrust();
}

async function refreshPlugins(render = true) {
  try {
    plugins = await invoke<PluginInfo[]>("plugins_list");
  } catch {
    plugins = [];
  }
  renderProfileOptions();
  updateProfileChip();
  if (currentPath) applyEditorLanguage();
  renderSymbols();
  if (render && !settingsBackdrop.hidden) {
    if (settingsPage === "plugins") await refreshTrustedKeys();
    renderPluginPage();
  }
}

async function importPluginPackage() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "open",
        title: t("plugins.importTitle"),
        filters: [{ name: "Koine plugin", extensions: ["knx"] }],
        multiple: false,
      },
    });
    const path = picked?.[0];
    if (!path) return;
    pluginImporting = true;
    updatePluginTabState();
    const info = await invoke<PluginInfo>("plugin_import", { path });
    pluginImporting = false;
    await refreshPlugins();
    const message = t("plugins.imported", { name: info.name, version: info.version });
    showPluginMessage(message);
    setStatus(message);
    if (info.signature === "unknown") {
      const trust = window.confirm(
        t("plugins.trustPrompt", { keyId: info.keyId ?? "", name: info.name }),
      );
      if (trust) {
        const updated = await invoke<PluginInfo>("plugin_trust", { id: info.id });
        replacePlugin(updated);
        await refreshPlugins();
        showPluginMessage(t("plugins.trusted", { keyId: updated.keyId ?? "" }));
      }
    }
  } catch (e) {
    pluginImporting = false;
    updatePluginTabState();
    showPluginMessage(t("plugins.importFailed", { error: String(e) }), true);
  }
}

async function exportPluginPackage(plugin: PluginInfo) {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "save",
        title: t("plugins.exportTitle"),
        defaultPath: `${plugin.id}-${plugin.version}.knx`,
        filters: [{ name: "Koine plugin", extensions: ["knx"] }],
        multiple: false,
      },
    });
    const path = picked?.[0];
    if (!path) return;
    const report = await invoke<ExportReport>("plugin_export", { id: plugin.id, path });
    const key =
      report.signature === "kept"
        ? "plugins.exportKept"
        : report.signature === "dropped"
          ? "plugins.exportDropped"
          : "plugins.exportNone";
    const message = t(key, { path: report.path });
    showPluginMessage(message);
    setStatus(message);
  } catch (e) {
    showPluginMessage(t("plugins.exportFailed", { error: String(e) }), true);
  }
}

async function trustPlugin(plugin: PluginInfo) {
  pluginBusyId = plugin.id;
  renderPluginPage();
  try {
    const updated = await invoke<PluginInfo>("plugin_trust", { id: plugin.id });
    replacePlugin(updated);
    await refreshPlugins();
    showPluginMessage(t("plugins.trusted", { keyId: updated.keyId ?? "" }));
  } catch (e) {
    showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
  } finally {
    pluginBusyId = null;
    if (!settingsBackdrop.hidden && settingsPage === "plugins") renderPluginPage();
  }
}

async function uninstallPlugin(plugin: PluginInfo) {
  if (!window.confirm(t("plugins.confirmUninstall", { name: plugin.name }))) return;
  pluginBusyId = plugin.id;
  renderPluginPage();
  try {
    await invoke("plugin_uninstall", { id: plugin.id });
    if (pluginSettingsId === plugin.id) pluginSettingsId = null;
    delete pluginUpdateStates[plugin.id];
    await refreshPlugins();
    showPluginMessage(t("plugins.uninstalled", { name: plugin.name }));
  } catch (e) {
    showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
  } finally {
    pluginBusyId = null;
    if (!settingsBackdrop.hidden && settingsPage === "plugins") renderPluginPage();
  }
}

async function openPluginFolder() {
  try {
    await invoke("plugin_open_folder");
  } catch (e) {
    showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
  }
}

async function saveTrustRename(keyId: string, name: string) {
  try {
    await invoke("trusted_key_rename", { keyId, name });
    trustRenameKeyId = null;
    await refreshTrustedKeys();
    showPluginMessage(t("plugins.renamed", { keyId }));
  } catch (e) {
    showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
  }
}

async function forgetTrustedKey(key: TrustedKeyInfo) {
  if (!window.confirm(t("plugins.confirmForget", { keyId: key.keyId }))) return;
  try {
    await invoke("trusted_key_forget", { keyId: key.keyId });
    const message = t("plugins.untrusted", { keyId: key.keyId });
    showPluginMessage(message);
    setStatus(message);
    await refreshPlugins();
    await refreshTrustedKeys();
  } catch (e) {
    showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
  }
}

async function checkPluginUpdates() {
  const candidates = plugins.filter((plugin) => plugin.updateManifest);
  if (candidates.length === 0) {
    pluginUpdatesChecked = true;
    renderPluginPage();
    return;
  }
  pluginUpdatesChecked = false;
  for (const plugin of candidates) {
    pluginUpdateStates[plugin.id] = { status: "checking" };
  }
  if (pluginTab === "updates") renderPluginPage();
  else updatePluginTabState();
  await Promise.all(
    candidates.map(async (plugin) => {
      try {
        const info = await invoke<UpdateInfo | null>("plugin_check_update", { id: plugin.id });
        pluginUpdateStates[plugin.id] = info ? { status: "available", info } : { status: "none" };
      } catch (e) {
        pluginUpdateStates[plugin.id] = { status: "error", error: String(e) };
      }
      if (pluginTab === "updates" && pluginSettingsId === null) renderPluginUpdates();
      updatePluginTabState();
    }),
  );
  pluginUpdatesChecked = true;
  if (pluginTab === "updates" && pluginSettingsId === null) renderPluginUpdates();
  updatePluginTabState();
}

async function applyPluginUpdate(plugin: PluginInfo) {
  pluginUpdateStates[plugin.id] = { status: "updating" };
  renderPluginPage();
  try {
    const updated = await invoke<PluginInfo>("plugin_update", { id: plugin.id });
    delete pluginUpdateStates[plugin.id];
    replacePlugin(updated);
    await refreshPlugins();
    const message = t("plugins.updated", { name: updated.name, version: updated.version });
    showPluginMessage(message);
    setStatus(message);
  } catch (e) {
    pluginUpdateStates[plugin.id] = { status: "error", error: String(e) };
    showPluginMessage(t("plugins.updateFailed", { error: String(e) }), true);
    if (!settingsBackdrop.hidden && settingsPage === "plugins") renderPluginPage();
  }
}

async function updateAllPlugins() {
  const available = plugins.filter(
    (plugin) => pluginUpdateStates[plugin.id]?.status === "available",
  );
  for (const plugin of available) {
    await applyPluginUpdate(plugin);
  }
}

function updateSettingsPageTitle() {
  settingsPageTitle.textContent = t(
    SETTINGS_PAGE_TITLES[settingsPage] ?? "settings.appearance",
  );
}

function renderAboutCredits() {
  aboutLicenseText.textContent = ABOUT_LICENSE;
  aboutCreditsList.replaceChildren();
  for (const group of CREDIT_GROUPS) {
    const section = document.createElement("section");
    section.className = "about-credit-group";
    const title = document.createElement("h4");
    title.className = "about-credit-group-title";
    title.textContent = t(group.titleKey);
    section.appendChild(title);
    const list = document.createElement("div");
    list.className = "about-credit-list";
    for (const item of group.items) {
      const row = document.createElement("div");
      row.className = "about-credit-item";
      const head = document.createElement("div");
      head.className = "about-credit-head";
      const name = document.createElement("button");
      name.type = "button";
      name.className = "about-credit-name";
      name.title = item.url;
      name.textContent = item.name;
      name.addEventListener("click", () => void openAboutLink(item.url));
      head.appendChild(name);
      const license = document.createElement("span");
      license.className = "about-credit-license";
      license.textContent = item.license;
      head.appendChild(license);
      const purpose = document.createElement("div");
      purpose.className = "about-credit-purpose";
      purpose.textContent = t(item.purposeKey);
      row.append(head, purpose);
      list.appendChild(row);
    }
    section.appendChild(list);
    aboutCreditsList.appendChild(section);
  }
}

async function openAboutLink(url: string) {
  aboutError.hidden = true;
  aboutError.textContent = "";
  try {
    await invoke("open_url", { url });
  } catch (e) {
    aboutError.textContent = t("about.openFailed", { error: String(e) });
    aboutError.hidden = false;
  }
}

function showAboutView(view: "home" | "update" | "credits" | "license") {
  aboutHome.hidden = view !== "home";
  aboutUpdate.hidden = view !== "update";
  aboutCredits.hidden = view !== "credits";
  aboutLicense.hidden = view !== "license";
  if (view === "home") {
    aboutError.hidden = true;
    aboutError.textContent = "";
  }
  if (view === "update") {
    renderUpdatePane();
    if (!appUpdateInstalling) void checkAppUpdate();
  }
  settingsScroll.scrollTop = 0;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const level = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  const amount = value / 1024 ** level;
  return `${amount >= 10 || level === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[level]}`;
}

function renderUpdatePane() {
  const status = appUpdateStatus;
  const current = status?.currentVersion || aboutVersion.textContent || "";
  updateCurrent.textContent = current || "\u2014";
  updateLatest.textContent = status?.latestVersion || "\u2014";
  updateKind.textContent = status ? t(`update.kind.${status.packageKind}`) : "\u2014";
  updateMethod.textContent = status
    ? status.packageKind === "dev"
      ? t("update.method.dev")
      : t(`update.method.${status.packageKind}`)
    : "\u2014";
  const showAvailable = !!status?.available;
  updateAvailable.hidden = !showAvailable;
  if (status && showAvailable) {
    updateAvailableTitle.textContent = t("update.available", { version: status.latestVersion });
    const notes = status.notes.trim();
    updateNotes.textContent = notes;
    updateNotes.hidden = !notes;
  }
  let blocker = "";
  let devCommand = "";
  if (status && !appUpdateChecking) {
    if (!status.available) {
      blocker = t("update.upToDate");
    } else if (!status.canInstall) {
      if (status.installBlocker === "dev-build") {
        blocker = t("update.blockerDev");
        devCommand = status.installCommand;
      } else if (status.installBlocker === "move-to-applications") {
        blocker = t("update.blockerMove");
      } else {
        blocker = t("update.blockerMissing");
      }
    }
  }
  updateBlocker.hidden = !blocker;
  updateBlocker.textContent = blocker;
  updateDevCommand.hidden = !devCommand;
  updateDevCommand.textContent = devCommand;
  updateMessage.hidden = !appUpdateMessage;
  updateMessage.textContent = appUpdateMessage;
  updateError.hidden = !appUpdateError;
  updateError.textContent = appUpdateError;

  updateCheckBtn.textContent = appUpdateChecking
    ? t("update.checking")
    : status
      ? t("update.checkAgain")
      : t("update.check");
  updateCheckBtn.disabled = appUpdateChecking || appUpdateInstalling;
  updateInstallBtn.hidden = !(status?.available && status.canInstall);
  updateInstallBtn.disabled = appUpdateInstalling;
  updateInstallBtn.textContent = appUpdateInstalling
    ? t("update.downloading")
    : t("update.install");
  updateCancelBtn.hidden = !(
    appUpdateInstalling && appUpdateProgress?.phase !== "installing"
  );
  updateCancelBtn.disabled = appUpdateCanceling;
  updateCancelBtn.textContent = appUpdateCanceling
    ? t("update.canceling")
    : t("update.cancel");
  updateReleaseBtn.hidden = !status?.releaseUrl;

  updateProgress.hidden = !appUpdateInstalling;
  if (appUpdateInstalling) {
    const progress = appUpdateProgress;
    const percent =
      progress?.total && progress.total > 0
        ? Math.min(100, Math.max(0, Math.round((progress.downloaded / progress.total) * 100)))
        : null;
    updateProgressTrack.classList.toggle("indeterminate", percent === null);
    updateProgressBar.style.width =
      progress?.phase === "installing" ? "100%" : percent !== null ? `${percent}%` : "";
    updateProgressLabel.textContent =
      progress?.phase === "installing"
        ? t("update.installing")
        : percent !== null
          ? t("update.downloadingPercent", { percent })
          : progress
            ? t("update.downloading")
            : t("update.preparing");
    updateProgressSize.textContent =
      progress && progress.phase !== "installing" && percent !== null && progress.total
        ? `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`
        : "";
  }
}

async function checkAppUpdate() {
  if (appUpdateChecking || appUpdateInstalling) return;
  appUpdateChecking = true;
  appUpdateError = "";
  appUpdateMessage = "";
  renderUpdatePane();
  try {
    appUpdateStatus = await invoke<AppUpdateStatus>("update_check", {
      channel: settings.updateChannel,
    });
  } catch (e) {
    appUpdateStatus = null;
    appUpdateError = t("update.failed", { error: String(e) });
  } finally {
    appUpdateChecking = false;
    renderUpdatePane();
  }
}

async function installAppUpdate() {
  if (!appUpdateStatus?.canInstall || appUpdateInstalling) return;
  for (const tab of docTabs) {
    if (tab.dirty && !(await saveTab(tab.path))) return;
  }
  appUpdateInstalling = true;
  appUpdateCanceling = false;
  appUpdateProgress = null;
  appUpdateError = "";
  appUpdateMessage = "";
  renderUpdatePane();
  try {
    const result = await invoke<AppUpdateInstallResult>("update_install", {
      channel: settings.updateChannel,
    });
    appUpdateInstalling = false;
    appUpdateMessage = t("update.installed");
    renderUpdatePane();
    if (result.restartRequired) {
      setStatus(t("status.updateRestart"));
      window.setTimeout(() => {
        void invoke("app_quit").catch(() => {});
      }, 350);
    }
  } catch (e) {
    const wasCanceling = appUpdateCanceling;
    appUpdateInstalling = false;
    appUpdateCanceling = false;
    appUpdateProgress = null;
    if (wasCanceling) appUpdateMessage = t("update.canceled");
    else appUpdateError = t("update.failed", { error: String(e) });
    renderUpdatePane();
  }
}

async function cancelAppUpdate() {
  if (!appUpdateInstalling || appUpdateCanceling) return;
  appUpdateCanceling = true;
  appUpdateError = "";
  renderUpdatePane();
  try {
    await invoke("update_cancel");
  } catch (e) {
    appUpdateCanceling = false;
    appUpdateError = t("update.failed", { error: String(e) });
    renderUpdatePane();
  }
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
    if (page.dataset.page === "about") {
      const matched =
        (page.textContent ?? "").toLowerCase().includes(query) ||
        t("settings.about").toLowerCase().includes(query);
      page.hidden = !matched;
      if (matched) any = true;
      return;
    }
    if (page.dataset.page === "plugins") {
      const matched =
        plugins.some((plugin) =>
          `${plugin.name} ${plugin.id} ${plugin.description} ${plugin.settings
            .map((setting) => `${setting.label} ${setting.key} ${setting.help}`)
            .join(" ")}`
            .toLowerCase()
            .includes(query),
        ) || t("settings.plugins").toLowerCase().includes(query);
      page.hidden = !matched;
      page.querySelectorAll<HTMLElement>(".setting-row").forEach((row) => {
        row.hidden = false;
      });
      if (matched) any = true;
      return;
    }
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
  if (page === "about") showAboutView("home");
  settingsNav
    .querySelectorAll<HTMLButtonElement>("button[data-page]")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.page === page));
  updateSettingsPageTitle();
  updateSettingsPageView();
  if (page === "plugins") {
    renderPluginPage();
    void refreshTrustedKeys();
  }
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
  settingUpdateChannel.value = settings.updateChannel;
  uiStyleRemoveBtn.hidden =
    !settings.uiStyle || !uiThemes.some((theme) => theme.id === settings.uiStyle);
  updatePaletteSelection();
  updateAccentSelection();
  refreshSelects();
}

function openSettings() {
  settingsSearch.value = "";
  showPluginMessage("");
  pluginTab = "installed";
  pluginSettingsId = null;
  trustRenameKeyId = null;
  syncSettingsControls();
  renderPluginPage();
  setSettingsPage(settingsPage);
  settingsBackdrop.hidden = false;
  settingsCloseBtn.focus();
  if (settingsPage === "plugins") void refreshPlugins();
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
  const nextUpdateChannel: "stable" | "unstable" =
    settingUpdateChannel.value === "unstable" ? "unstable" : "stable";
  const updateChannelChanged = nextUpdateChannel !== settings.updateChannel;
  settings.updateChannel = nextUpdateChannel;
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
  if (updateChannelChanged) {
    appUpdateStatus = null;
    appUpdateError = "";
    if (!aboutUpdate.hidden) void checkAppUpdate();
  }
}

function applyLocale() {
  setLocale(settings.locale);
  applyTranslations();
  updateTitle();
  renderProfileOptions();
  updateProfileChip();
  updateCursorPos();
  runAnalysis();
  updateSettingsPageTitle();
  renderPaletteGrid();
  renderAccentSwatches();
  renderUiThemeOptions();
  renderSymbols();
  renderDocTabList();
  renderRecentMenu();
  renderAboutCredits();
  renderUpdatePane();
  refreshSelects();
  if (buildSummaryState) {
    buildSummary.textContent = t(buildSummaryState.key, buildSummaryState.vars);
  }
  if (lastLog) renderLog(lastLog.entries, lastLog.raw);
  else clearLog();
  if (!settingsBackdrop.hidden && settingsPage === "plugins") renderPluginPage();
}

function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

function updateTitle() {
  if (!currentPath) {
    docTitle.hidden = false;
    docPath.hidden = false;
    docTitle.textContent = "Koine";
    docPath.textContent = "";
    document.title = "Koine";
    docTabLabel.textContent = "";
    return;
  }
  const name = baseName(currentPath);
  const dir = currentPath.slice(0, Math.max(0, currentPath.length - name.length - 1));
  docTitle.hidden = true;
  docPath.hidden = true;
  docTitle.textContent = `${dirty ? "* " : ""}${name}`;
  docPath.textContent = dir;
  document.title = `${dirty ? "* " : ""}${name} - Koine`;
  docTabLabel.textContent = `${dirty ? "* " : ""}${name}`;
  const root = effectiveRoot();
  const magic = magicRootFor(currentPath);
  const specialRoot =
    (rootPath !== null && root === rootPath) ||
    (magic !== null && magic !== currentPath && root === magic);
  docRootBadge.hidden = !specialRoot || root !== currentPath;
  updateSyncButton();
}

function setDirty(value: boolean) {
  if (dirty === value) return;
  dirty = value;
  const tab = docTabs.find((item) => item.path === currentPath);
  if (tab) {
    tab.dirty = value;
    tab.state = view.state;
  }
  updateTitle();
  renderDocTabList();
}

function normalizePath(path: string): string {
  const parts = path.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `${path.startsWith("/") ? "/" : ""}${out.join("/")}`;
}

function magicRootFor(path: string | null): string | null {
  if (!path) return null;
  const tab = docTabs.find((item) => item.path === path);
  if (!tab) return null;
  const text = tab.state.doc.sliceString(0, Math.min(4096, tab.state.doc.length));
  const match = text.match(/^[ \t]*%+\s*!TEX\s+root\s*=\s*(.+?)\s*$/mi);
  if (!match) return null;
  const value = match[1].replace(/^["']|["']$/g, "").trim();
  if (!value) return null;
  if (value.startsWith("/")) return normalizePath(value);
  const base = path.slice(0, path.lastIndexOf("/") + 1);
  return normalizePath(base + value);
}

function effectiveRoot(): string | null {
  if (!currentPath) return null;
  if (rootPath && docTabs.some((tab) => tab.path === rootPath)) return rootPath;
  return magicRootFor(currentPath) ?? currentPath;
}

function persistActiveTab() {
  if (!currentPath) return;
  const tab = docTabs.find((item) => item.path === currentPath);
  if (tab) {
    tab.state = view.state;
    tab.dirty = dirty;
  }
}

function renderDocTabbar() {
  docTabbar.hidden = !currentPath || docTabs.length === 0;
  docTabButton.setAttribute("aria-expanded", String(!docTabPopup.hidden));
  docRootUnset.hidden = rootPath === null;
  updateTitle();
  renderDocTabList();
}

function renderDocTabList() {
  docTabList.replaceChildren();
  const root = effectiveRoot();
  const magic = magicRootFor(currentPath);
  const specialRoot =
    rootPath !== null || (magic !== null && magic !== currentPath);
  for (const tab of docTabs) {
    const row = document.createElement("div");
    row.className = `doc-tab-row${tab.path === currentPath ? " active" : ""}`;
    const open = document.createElement("button");
    open.type = "button";
    open.className = "doc-tab-open";
    open.setAttribute("role", "menuitem");
    open.textContent = `${tab.dirty ? "* " : ""}${baseName(tab.path)}`;
    open.title = tab.path;
    open.addEventListener("click", () => {
      closeDocTabPopup();
      void switchDoc(tab.path);
    });
    row.appendChild(open);
    if (specialRoot && tab.path === root) {
      const badge = document.createElement("span");
      badge.className = "doc-tab-root";
      badge.textContent = t("tab.root");
      row.appendChild(badge);
    }
    const close = document.createElement("button");
    close.type = "button";
    close.className = "doc-tab-close";
    close.setAttribute("aria-label", t("tab.close"));
    close.textContent = "\u00d7";
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      closeDocTabPopup();
      void closeDoc(tab.path);
    });
    row.appendChild(close);
    docTabList.appendChild(row);
  }
}

function renderRootChoices() {
  docRootChoices.replaceChildren();
  for (const tab of docTabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "doc-tab-action";
    btn.textContent = baseName(tab.path);
    btn.addEventListener("click", () => {
      rootPath = tab.path;
      closeDocTabPopup();
      updateTitle();
      renderDocTabList();
      setStatus(t("tab.rootSet", { name: baseName(tab.path) }));
    });
    docRootChoices.appendChild(btn);
  }
}

function closeDocTabPopup() {
  docTabPopup.hidden = true;
  docRootChoices.hidden = true;
  docTabButton.setAttribute("aria-expanded", "false");
}

function openDocTabPopup() {
  if (!currentPath) return;
  renderDocTabList();
  docRootChoices.hidden = true;
  docRootUnset.hidden = rootPath === null;
  docTabPopup.hidden = false;
  docTabButton.setAttribute("aria-expanded", "true");
}

const RECENT_FILES_KEY = "koine.recentFiles";

function loadRecentFiles(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_FILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string").slice(0, 10);
  } catch {
    return [];
  }
}

function renderRecentMenu() {
  recentList.replaceChildren();
  const empty = recentFiles.length === 0;
  recentSep.hidden = empty;
  recentLabel.hidden = empty;
  for (const path of recentFiles) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "header-popup-item recent-item";
    btn.setAttribute("role", "menuitem");
    btn.title = path;
    btn.textContent = baseName(path);
    btn.addEventListener("click", () => {
      closeOpenPopup();
      void openPath(path);
    });
    recentList.appendChild(btn);
  }
}

function rememberRecent(path: string) {
  recentFiles = [path, ...recentFiles.filter((value) => value !== path)].slice(0, 10);
  try {
    localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(recentFiles));
  } catch {
    // storage unavailable: recent list stays in memory
  }
  renderRecentMenu();
}

const PROFILE_OVERRIDES_KEY = "koine.profileOverrides";

function loadProfileOverrides(): Record<string, string> {
  try {
    const raw = localStorage.getItem(PROFILE_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [path, value] of Object.entries(parsed)) {
      if (typeof value === "string" && /^[a-z0-9._-]{1,64}$/.test(value)) out[path] = value;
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

function languagePlugins(): PluginInfo[] {
  return plugins.filter(
    (plugin) => plugin.enabled && plugin.loaded && plugin.extensions.length > 0,
  );
}

function autoPlugin(path: string | null): string | null {
  if (!path) return null;
  const ext = extensionOf(path);
  const match = languagePlugins().find((plugin) =>
    plugin.extensions.some((candidate) => candidate.toLowerCase() === ext),
  );
  return match?.id ?? null;
}

function profileOverride(path: string | null): string | null {
  if (!path) return null;
  const id = profileOverrides[path];
  if (!id) return null;
  return languagePlugins().some((plugin) => plugin.id === id) ? id : null;
}

function activePlugin(path: string | null): PluginInfo | null {
  const id = profileOverride(path) ?? autoPlugin(path);
  if (!id) return null;
  return plugins.find((plugin) => plugin.id === id) ?? null;
}

function profileOptions(): HTMLButtonElement[] {
  return Array.from(profileMenu.querySelectorAll<HTMLButtonElement>(".profile-option"));
}

function renderProfileOptions() {
  profileMenu.replaceChildren();
  for (const plugin of languagePlugins()) {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "profile-option";
    option.setAttribute("role", "option");
    option.dataset.profile = plugin.id;
    if (plugin.icon) {
      const img = document.createElement("img");
      img.className = "profile-option-icon";
      img.src = plugin.icon;
      img.alt = "";
      option.appendChild(img);
    }
    const label = document.createElement("span");
    label.textContent = plugin.name;
    option.appendChild(label);
    profileMenu.appendChild(option);
  }
  const auto = document.createElement("button");
  auto.type = "button";
  auto.className = "profile-option";
  auto.setAttribute("role", "option");
  auto.dataset.profile = "auto";
  auto.textContent = t("chip.auto");
  profileMenu.appendChild(auto);
}

function updateProfileMenuSelection() {
  const override = profileOverride(currentPath);
  profileOptions().forEach((option) => {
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
  if (profileOptions().length === 0) renderProfileOptions();
  updateProfileMenuSelection();
  profileMenu.hidden = false;
  profileChip.setAttribute("aria-expanded", "true");
  const options = profileOptions();
  const selected = options.find((option) => option.classList.contains("selected"));
  (selected ?? options[0])?.focus();
}

function chooseProfile(value: string) {
  closeProfileMenu();
  profileChip.focus();
  if (!currentPath) return;
  if (value === "auto") {
    delete profileOverrides[currentPath];
  } else if (languagePlugins().some((plugin) => plugin.id === value)) {
    profileOverrides[currentPath] = value;
  } else {
    return;
  }
  persistProfileOverrides();
  updateProfileChip();
  applyEditorLanguage();
  const name =
    value === "auto"
      ? t("chip.auto")
      : plugins.find((plugin) => plugin.id === value)?.name ?? value;
  setStatus(t("status.profile", { name }));
}

function updateProfileChip() {
  closeProfileMenu();
  if (profileOptions().length === 0) renderProfileOptions();
  if (!currentPath) {
    profileChipLabel.textContent = t("chip.noFile");
    profileChipIcon.hidden = true;
    profileChipIcon.removeAttribute("src");
    profileChip.disabled = true;
    updateProfileMenuSelection();
    return;
  }
  profileChip.disabled = languagePlugins().length === 0;
  const active = activePlugin(currentPath);
  profileChipLabel.textContent = active ? active.name : t("chip.noPlugin");
  if (active?.icon) {
    profileChipIcon.src = active.icon;
    profileChipIcon.hidden = false;
  } else {
    profileChipIcon.hidden = true;
    profileChipIcon.removeAttribute("src");
  }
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
  applySplit();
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
  renderOutline(parseOutline(text, activePlugin(currentPath)?.outline ?? []));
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
        btn.addEventListener("click", () => void insertSymbol(entry));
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

async function insertSymbol(entry: SymbolItem) {
  if (!currentPath) {
    setStatus(t("symbols.noDoc"));
    return;
  }
  const plugin = activePlugin(currentPath);
  let text: string | null = null;
  if (plugin?.hooks.symbol) {
    try {
      text = await invoke<string | null>("plugin_symbol", {
        pluginId: plugin.id,
        item: { id: entry.id, label: entry.label, latex: entry.latex, typst: entry.typst },
      });
    } catch (e) {
      setStatus(String(e));
    }
  }
  if (text === null) {
    if (plugin?.syntax === "latex") text = entry.latex;
    else if (plugin?.syntax === "typst") text = entry.typst;
    else text = entry.label;
  }
  if (!currentPath) return;
  const sel = view.state.selection.main;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: text },
    selection: { anchor: sel.from + text.length },
  });
  view.focus();
  rememberSymbol(entry.id);
  renderSymbols();
}

async function saveTab(path: string): Promise<boolean> {
  const tab = docTabs.find((item) => item.path === path);
  if (!tab) return true;
  if (path === currentPath) tab.state = view.state;
  try {
    await invoke("write_text", {
      path,
      text: tab.state.doc.toString(),
    });
    tab.dirty = false;
    if (path === currentPath) {
      dirty = false;
      updateTitle();
    }
    renderDocTabList();
    return true;
  } catch (e) {
    setStatus(t("status.saveFailed", { error: String(e) }));
    return false;
  }
}

async function save(triggerAutoBuild = true): Promise<boolean> {
  if (!currentPath) return false;
  if (!(await saveTab(currentPath))) return false;
  setStatus(t("status.saved"));
  runAnalysis();
  if (triggerAutoBuild && settings.autoBuildOnSave && !buildRunning && !watchRunning) {
    void build();
  }
  return true;
}

async function loadPdfFromPath(path: string): Promise<boolean> {
  try {
    const page = viewer.currentPage;
    const hadDoc = currentArtifact !== null;
    const bytes = await invoke<number[]>("read_bytes", { path });
    await viewer.load(new Uint8Array(bytes));
    if (hadDoc && page > 1) await viewer.setPage(page);
    currentArtifact = path;
    watchArtifact = path;
    void invoke("watch_artifact", { path }).catch(() => {});
    return true;
  } catch (e) {
    setStatus(t("status.pdfFailed", { error: String(e) }));
    console.error(e);
    return false;
  }
}

async function refreshDocumentArtifact() {
  if (!currentPath) return;
  currentArtifact = null;
  const target = effectiveRoot() ?? currentPath;
  try {
    const existing = await invoke<string | null>("resolve_artifact", {
      path: target,
      profileId: profileOverride(target),
    });
    if (existing) {
      setStatus(t("status.opened"));
      await loadPdfFromPath(existing);
    } else {
      viewer.clear();
      watchArtifact = null;
      void invoke("watch_artifact", { path: null }).catch(() => {});
      setStatus(t("status.openedNoBuild"));
    }
  } catch (e) {
    setStatus(t("status.openFailed", { error: String(e) }));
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

function activateTab(path: string) {
  const tab = docTabs.find((item) => item.path === path);
  if (!tab) return;
  currentPath = path;
  suppressDirty = true;
  view.setState(tab.state);
  suppressDirty = false;
  dirty = tab.dirty;
  setDocumentOpen(true);
  updateTitle();
  updateProfileChip();
  renderDocTabbar();
  clearLog();
  setBuildState("");
  runAnalysis();
  updateCursorPos();
}

async function switchDoc(path: string) {
  if (path === currentPath) return;
  if (watchRunning) await stopWatch();
  persistActiveTab();
  const tab = docTabs.find((item) => item.path === path);
  if (!tab) {
    await openPath(path);
    return;
  }
  activateTab(path);
  await refreshDocumentArtifact();
}

async function closeDoc(path: string) {
  const tab = docTabs.find((item) => item.path === path);
  if (!tab) return;
  if (tab.path === currentPath) {
    tab.state = view.state;
    tab.dirty = dirty;
  }
  if (tab.dirty && !(await saveTab(path))) return;
  const index = docTabs.findIndex((item) => item.path === path);
  docTabs.splice(index, 1);
  if (rootPath === path) rootPath = null;
  if (tab.path !== currentPath) {
    renderDocTabList();
    return;
  }
  if (watchRunning) await stopWatch();
  if (docTabs.length === 0) {
    currentPath = null;
    rootPath = null;
    dirty = false;
    suppressDirty = true;
    view.setState(makeState("", null));
    suppressDirty = false;
    setDocumentOpen(false);
    updateTitle();
    updateProfileChip();
    renderDocTabbar();
    clearLog();
    setBuildState("");
    runAnalysis();
    updateCursorPos();
    currentArtifact = null;
    watchArtifact = null;
    viewer.clear();
    void invoke("watch_artifact", { path: null }).catch(() => {});
    return;
  }
  const next = docTabs[Math.min(index, docTabs.length - 1)];
  activateTab(next.path);
  await refreshDocumentArtifact();
}

async function openPath(path: string) {
  const existing = docTabs.find((item) => item.path === path);
  if (existing) {
    if (path === currentPath) return;
    await switchDoc(path);
    return;
  }
  try {
    const text = await invoke<string>("read_text", { path });
    const tab: DocTab = { path, state: makeState(text, path), dirty: false };
    docTabs.push(tab);
    if (watchRunning) await stopWatch();
    persistActiveTab();
    activateTab(path);
    rememberRecent(path);
    await refreshDocumentArtifact();
  } catch (e) {
    setStatus(t("status.openFailed", { error: String(e) }));
  }
}

async function openFile() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "open",
        filters: [
          {
            name: "Documents",
            extensions: ["tex", "ltx", "typ", "roff", "bib", "adoc", "asciidoc", "ad", "txt"],
          },
        ],
        multiple: true,
      },
    });
    if (!picked) return;
    for (const selected of picked) await openPath(selected);
  } catch (e) {
    setStatus(t("status.openFailed", { error: String(e) }));
  }
}

async function newFile() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "save",
        filters: [{ name: "Documents", extensions: ["typ", "tex", "bib", "adoc", "txt"] }],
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

function scheduleWatchSave() {
  window.clearTimeout(watchSaveTimer);
  watchSaveTimer = window.setTimeout(() => {
    void saveWatchedTabs();
  }, 300);
}

async function saveWatchedTabs() {
  if (!watchRunning) return;
  for (const tab of docTabs) {
    if (!tab.dirty) continue;
    if (!(await saveTab(tab.path))) return;
  }
}

async function stopWatch() {
  window.clearTimeout(watchSaveTimer);
  if (!watchRunning) return;
  setStatus(t("status.stopping"));
  try {
    await invoke("cancel_build");
  } catch (e) {
    setStatus(t("status.watchFailed", { error: String(e) }));
  }
}

async function build() {
  if (!currentPath || buildRunning || watchRunning) return;
  const target = effectiveRoot() ?? currentPath;
  for (const tab of docTabs) {
    if (tab.dirty && !(await saveTab(tab.path))) return;
  }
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
      path: target,
      timeoutSecs: settings.buildTimeout,
      profileId: profileOverride(target),
    });
    if (res.watching) {
      watchRunning = true;
      watchPath = target;
      buildSummaryState = { key: "build.watching" };
      buildSummary.textContent = t("build.watching");
      setBuildState(t("build.watching"));
      setStatus(t("status.watching"));
      if (res.artifact_path) {
        watchArtifact = res.artifact_path;
        void invoke("watch_artifact", { path: res.artifact_path }).catch(() => {});
      }
      if (res.artifact) await loadPdfFromPath(res.artifact);
      else {
        const existing = await invoke<string | null>("resolve_artifact", {
          path: target,
          profileId: profileOverride(target),
        });
        if (existing) await loadPdfFromPath(existing);
      }
      return;
    }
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
    if (res.artifact_path) {
      watchArtifact = res.artifact_path;
      void invoke("watch_artifact", { path: res.artifact_path }).catch(() => {});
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
    buildBtn.textContent = watchRunning ? t("app.stop") : t("app.build");
  }
}

async function forwardSync() {
  if (!syncSupported()) return;
  if (!currentPath || !currentArtifact) {
    setStatus(t("status.synctexUnavailable"));
    return;
  }
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  const column = sel.head - line.from + 1;
  try {
    const point = await invoke<SynctexPoint | null>("synctex_forward", {
      file: currentPath,
      line: line.number,
      column,
      pdf: currentArtifact,
    });
    if (!point) {
      setStatus(t("status.synctexNotFound"));
      return;
    }
    await viewer.jumpToPoint(point.page, point.x, point.y);
    setStatus(t("status.synctexForward", { page: point.page }));
  } catch (e) {
    setStatus(t("status.synctexFailed", { error: String(e) }));
  }
}

async function inverseSync(clientX: number, clientY: number) {
  if (!syncSupported()) return;
  if (!currentArtifact) {
    setStatus(t("status.synctexUnavailable"));
    return;
  }
  try {
    const point = await viewer.pdfPointFromClient(clientX, clientY);
    if (!point) return;
    const result = await invoke<SynctexLocation | null>("synctex_inverse", {
      pdf: currentArtifact,
      page: point.page,
      x: point.x,
      y: point.y,
    });
    if (!result) {
      setStatus(t("status.synctexNotFound"));
      return;
    }
    await openPath(result.file);
    goToLine(result.line);
    setStatus(t("status.synctexInverse", { file: baseName(result.file), line: result.line }));
  } catch (e) {
    setStatus(t("status.synctexFailed", { error: String(e) }));
  }
}

function formatPlaceholder(kind: string): string {
  if (kind === "heading") return t("format.headingPlaceholder");
  if (kind === "bold" || kind === "italic") return t("format.textPlaceholder");
  if (kind === "code") return "code";
  if (kind === "math") return "x";
  if (kind === "link") return "https://";
  return "";
}

interface FormatSpec {
  before?: string;
  after?: string;
  line_prefix?: string;
}

async function applyFormat(kind: string) {
  if (!currentPath) return;
  const plugin = activePlugin(currentPath);
  const sel = view.state.selection.main;
  const selected = view.state.sliceDoc(sel.from, sel.to);
  let spec: FormatSpec | null = null;
  if (plugin?.hooks.format) {
    try {
      spec = await invoke<FormatSpec | null>("plugin_format", {
        pluginId: plugin.id,
        action: kind,
        selection: selected,
      });
    } catch (e) {
      setStatus(String(e));
      return;
    }
  }
  if (!spec) return;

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

  if (typeof spec.line_prefix === "string") {
    linePrefix(spec.line_prefix);
    return;
  }
  if (typeof spec.before === "string" && typeof spec.after === "string") {
    wrap(spec.before, spec.after, formatPlaceholder(kind));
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
  else if (watchRunning) void stopWatch();
  else void build();
});
syncForwardBtn.addEventListener("click", () => void forwardSync());
pdfPages.addEventListener("click", (event) => {
  if (!(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  void inverseSync(event.clientX, event.clientY);
});
docTabButton.addEventListener("click", (event) => {
  event.stopPropagation();
  if (docTabPopup.hidden) openDocTabPopup();
  else closeDocTabPopup();
});
docTabNew.addEventListener("click", (event) => {
  event.stopPropagation();
  closeDocTabPopup();
  void newFile();
});
docRootSet.addEventListener("click", () => {
  renderRootChoices();
  docRootChoices.hidden = !docRootChoices.hidden;
});
docRootUnset.addEventListener("click", () => {
  rootPath = null;
  closeDocTabPopup();
  updateTitle();
  renderDocTabList();
  setStatus(t("tab.rootUnset"));
});
document.addEventListener("pointerdown", (event) => {
  const target = event.target as HTMLElement | null;
  if (!target?.closest("#doc-tabbar")) closeDocTabPopup();
});
$("#insert-link").addEventListener("click", () => applyFormat("link"));

void listen<BuildLineEvent>("build-line", (event) => {
  if (!buildRunning && !watchRunning) return;
  liveLog += `${event.payload.line}\n`;
  buildRaw.textContent = liveLog;
});
void listen<WatchStateEvent>("watch-state", (event) => {
  window.clearTimeout(watchSaveTimer);
  const state = event.payload;
  watchRunning = false;
  watchPath = null;
  buildRunning = false;
  buildBtn.disabled = !currentPath;
  buildBtn.textContent = t("app.build");
  setBuildState("");
  if (state.error) {
    setStatus(t("status.watchFailed", { error: state.error }));
  } else if (state.cancelled) {
    setStatus(t("status.watchStopped"));
  } else {
    setStatus(t("status.watchEnded"));
  }
});
void listen<string>("artifact-changed", (event) => {
  const path = event.payload;
  if (path !== watchArtifact) return;
  void (async () => {
    const page = viewer.currentPage;
    try {
      const bytes = await invoke<number[]>("read_bytes", { path });
      await viewer.load(new Uint8Array(bytes));
      if (page > 1) await viewer.setPage(page);
      currentArtifact = path;
      setStatus(t("status.reloaded"));
    } catch (e) {
      setStatus(t("status.pdfFailed", { error: String(e) }));
    }
  })();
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
pluginImportBtn.addEventListener("click", () => void importPluginPackage());
pluginOpenFolderBtn.addEventListener("click", () => void openPluginFolder());
pluginCheckUpdatesBtn.addEventListener("click", () => void checkPluginUpdates());
pluginUpdateAllBtn.addEventListener("click", () => void updateAllPlugins());
pluginTabButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const next = btn.dataset.pluginTab;
    pluginTab = next === "updates" || next === "trust" ? next : "installed";
    pluginSettingsId = null;
    trustRenameKeyId = null;
    renderPluginPage();
    if (pluginTab === "trust") void refreshTrustedKeys();
  });
});
pluginSettingsBackBtn.addEventListener("click", () => {
  pluginSettingsId = null;
  renderPluginPage();
});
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
  const options = profileOptions();
  const index = options.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "Escape") {
    event.preventDefault();
    closeProfileMenu();
    profileChip.focus();
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    options[(index + 1) % options.length]?.focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    options[(index - 1 + options.length) % options.length]?.focus();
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
$("#about-open-update").addEventListener("click", () => showAboutView("update"));
$("#about-update-back").addEventListener("click", () => showAboutView("home"));
updateCheckBtn.addEventListener("click", () => void checkAppUpdate());
updateInstallBtn.addEventListener("click", () => void installAppUpdate());
updateCancelBtn.addEventListener("click", () => void cancelAppUpdate());
updateReleaseBtn.addEventListener("click", async () => {
  if (!appUpdateStatus?.releaseUrl) return;
  try {
    await invoke("open_url", { url: appUpdateStatus.releaseUrl });
  } catch (e) {
    appUpdateError = t("about.openFailed", { error: String(e) });
    renderUpdatePane();
  }
});
void listen<AppUpdateProgress>("update-progress", (event) => {
  if (!appUpdateInstalling) return;
  appUpdateProgress = event.payload;
  renderUpdatePane();
});
$("#about-open-source").addEventListener("click", () =>
  void openAboutLink("https://github.com/koine-editor/koine"),
);
$("#about-open-plugins").addEventListener("click", () =>
  void openAboutLink("https://github.com/koine-editor/koine-plugins"),
);
$("#about-open-credits").addEventListener("click", () => showAboutView("credits"));
$("#about-open-license").addEventListener("click", () => showAboutView("license"));
$("#about-credits-back").addEventListener("click", () => showAboutView("home"));
$("#about-license-back").addEventListener("click", () => showAboutView("home"));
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
  settingUpdateChannel,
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
renderRecentMenu();
void refreshUiThemes();

void invoke<string>("app_version")
  .then((version) => {
    if (version) {
      aboutVersion.textContent = version;
      updateCurrent.textContent = version;
    }
  })
  .catch(() => {});

void (async () => {
  await refreshPlugins(false);
  try {
    const path = await invoke<string | null>("initial_file");
    if (path) await openPath(path);
  } catch (e) {
    setStatus(t("status.initFailed", { error: String(e) }));
  }
})();
