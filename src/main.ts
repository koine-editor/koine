import "./styles.css";
import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { typst_lezer } from "codemirror-lang-typst/lezer";
import { oneDark } from "@codemirror/theme-one-dark";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { PdfViewer, type PdfState } from "./pdf";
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
}

type Tab = "outline" | "log" | "stats";

const $ = <T extends HTMLElement>(selector: string): T =>
  document.querySelector<T>(selector)!;

const toggleSidebarBtn = $<HTMLButtonElement>("#toggle-sidebar");
const openBtn = $<HTMLButtonElement>("#open");
const saveBtn = $<HTMLButtonElement>("#save");
const buildBtn = $<HTMLButtonElement>("#build");
const welcomeOpenBtn = $<HTMLButtonElement>("#welcome-open");
const docTitle = $<HTMLDivElement>("#doc-title");
const docPath = $<HTMLDivElement>("#doc-path");
const workspace = $<HTMLElement>("#workspace");
const sidebar = $<HTMLElement>("#sidebar");
const editorPane = $<HTMLElement>("#editor-pane");
const statusEl = $<HTMLSpanElement>("#status");
const buildStateEl = $<HTMLSpanElement>("#build-state");
const cursorPosEl = $<HTMLSpanElement>("#cursor-pos");
const statsMiniEl = $<HTMLSpanElement>("#doc-stats-mini");

const outlineList = $<HTMLUListElement>("#outline-list");
const outlineEmpty = $<HTMLDivElement>("#outline-empty");
const logList = $<HTMLUListElement>("#log-list");
const logEmpty = $<HTMLDivElement>("#log-empty");
const logBadge = $<HTMLSpanElement>("#log-badge");
const logRawWrap = $<HTMLDetailsElement>("#log-raw-wrap");
const logRaw = $<HTMLPreElement>("#log-raw");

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
const reloadPdfBtn = $<HTMLButtonElement>("#reload-pdf");
const pdfPane = $<HTMLDivElement>("#pdf-pane");
const pdfCanvas = $<HTMLCanvasElement>("#pdf-canvas");
const pdfEmpty = $<HTMLDivElement>("#pdf-empty");
const profileChip = $<HTMLSpanElement>("#profile-chip");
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

type ThemeSetting = "system" | "light" | "dark";

interface Settings {
  theme: ThemeSetting;
  locale: Locale;
  fontSize: number;
  lineWrap: boolean;
  pdfZoom: number;
}

const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  locale: "zh-CN",
  fontSize: 14,
  lineWrap: false,
  pdfZoom: 100,
};
const SETTINGS_KEY = "koine.settings";

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      theme:
        parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system"
          ? parsed.theme
          : DEFAULT_SETTINGS.theme,
      fontSize: clampNumber(parsed.fontSize, 10, 24, DEFAULT_SETTINGS.fontSize),
      lineWrap:
        typeof parsed.lineWrap === "boolean" ? parsed.lineWrap : DEFAULT_SETTINGS.lineWrap,
      pdfZoom: clampNumber(parsed.pdfZoom, 40, 400, DEFAULT_SETTINGS.pdfZoom),
      locale:
        parsed.locale === "en" || parsed.locale === "zh-CN"
          ? parsed.locale
          : DEFAULT_SETTINGS.locale,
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

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "var(--editor-font-size)",
    backgroundColor: "var(--editor-bg)",
    color: "var(--fg)",
  },
  ".cm-scroller": {
    fontFamily:
      'ui-monospace, "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace',
    lineHeight: "1.65",
  },
  ".cm-content": { padding: "10px 0", caretColor: "var(--fg)" },
  ".cm-gutters": {
    backgroundColor: "var(--editor-bg)",
    color: "var(--muted)",
    border: "none",
    paddingRight: "4px",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 14px" },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--active-line)",
    color: "var(--fg)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "var(--selection)",
  },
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
  return resolvedTheme() === "dark" ? [oneDark] : [];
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
let analysisTimer: number | undefined;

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
  if (settings.theme === "system") applyVisualSettings();
});

const viewer = new PdfViewer(pdfCanvas, pdfPane, pdfEmpty);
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
  reloadPdfBtn.disabled = !state.hasDoc;
};
viewer.clear();

function applyVisualSettings() {
  document.documentElement.dataset.theme = resolvedTheme();
  document.documentElement.style.setProperty(
    "--editor-font-size",
    `${settings.fontSize}px`,
  );
  view.dispatch({
    effects: [
      themeCompartment.reconfigure(themeExtensions()),
      wrapCompartment.reconfigure(settings.lineWrap ? EditorView.lineWrapping : []),
    ],
  });
  void viewer.applyDefaultZoom(settings.pdfZoom);
}
applyVisualSettings();

function syncSettingsControls() {
  settingTheme.value = settings.theme;
  settingLocale.value = settings.locale;
  settingFontSize.value = String(settings.fontSize);
  settingLineWrap.checked = settings.lineWrap;
  settingPdfZoom.value = String(settings.pdfZoom);
}

function openSettings() {
  syncSettingsControls();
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
  settings.fontSize = clampNumber(settingFontSize.value, 10, 24, DEFAULT_SETTINGS.fontSize);
  settings.lineWrap = settingLineWrap.checked;
  settings.pdfZoom = clampNumber(settingPdfZoom.value, 40, 400, DEFAULT_SETTINGS.pdfZoom);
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
  if (lastLog) renderLog(lastLog.entries, lastLog.raw, lastLog.failed);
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

function updateProfileChip() {
  if (!currentPath) {
    profileChip.textContent = t("chip.noFile");
    return;
  }
  const ext = extensionOf(currentPath);
  if (ext === "typ") profileChip.textContent = "Typst";
  else if (ext === "tex") profileChip.textContent = "LaTeX";
  else profileChip.textContent = t("chip.custom");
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
}

function switchTab(tab: Tab) {
  activeTab = tab;
  document
    .querySelectorAll<HTMLButtonElement>(".sidebar-tabs button[data-tab]")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === tab));
  for (const t of ["outline", "log", "stats"] as const) {
    $(`#tab-${t}`).hidden = t !== tab;
  }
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

let lastLog: { entries: LogEntry[]; raw: string; failed: boolean } | null = null;

function clearLog() {
  lastLog = null;
  logList.replaceChildren();
  logBadge.hidden = true;
  logBadge.textContent = "";
  logEmpty.hidden = false;
  logEmpty.textContent = t("log.empty");
  logRawWrap.hidden = true;
  logRawWrap.open = false;
  logRaw.textContent = "";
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

function renderLog(entries: LogEntry[], raw: string, failed: boolean) {
  lastLog = { entries, raw, failed };
  logList.replaceChildren();
  const errors = entries.filter((e) => e.severity === "error").length;
  const warnings = entries.filter((e) => e.severity === "warning").length;
  const count = errors || warnings;
  logBadge.hidden = count === 0;
  logBadge.textContent = count > 0 ? String(count) : "";
  logBadge.classList.toggle("warn", errors === 0);

  logEmpty.hidden = entries.length > 0;
  logEmpty.textContent = failed ? t("log.failedNoRaw") : t("log.okNoDiag");
  logRawWrap.hidden = !raw.trim();
  logRawWrap.open = failed;
  logRaw.textContent = raw;

  for (const entry of entries) {
    const li = document.createElement("li");
    li.className = `log-entry ${entry.severity}`;
    const msg = document.createElement("div");
    msg.className = "log-msg";
    msg.textContent = entry.message || entry.raw;
    li.appendChild(msg);
    if (entry.file || entry.line) {
      const loc = document.createElement("div");
      loc.className = "log-loc";
      loc.textContent = `${entry.file ?? ""}${entry.line ? `:${entry.line}` : ""}${
        entry.column ? `:${entry.column}` : ""
      }`;
      li.appendChild(loc);
      li.classList.add("clickable");
      li.addEventListener("click", () => jumpToLog(entry));
    }
    logList.appendChild(li);
  }
}

async function save(): Promise<boolean> {
  if (!currentPath) return false;
  try {
    await invoke("write_text", {
      path: currentPath,
      text: view.state.doc.toString(),
    });
    setDirty(false);
    setStatus(t("status.saved"));
    runAnalysis();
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
    return true;
  } catch (e) {
    setStatus(t("status.pdfFailed", { error: String(e) }));
    console.error(e);
    return false;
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
    const existing = await invoke<string | null>("resolve_artifact", { path });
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
  const selected = await open({
    multiple: false,
    filters: [
      {
        name: "Documents",
        extensions: ["tex", "typ", "txt"],
      },
    ],
  });
  if (!selected || Array.isArray(selected)) return;
  await openPath(selected);
}

async function build() {
  if (!currentPath || buildRunning) return;
  if (!(await save())) return;
  buildRunning = true;
  buildBtn.disabled = true;
  buildBtn.textContent = t("app.buildBusy");
  setBuildState(t("build.building"));
  setStatus(t("status.building"));
  try {
    const res = await invoke<BuildResult>("build", { path: currentPath });
    renderLog(parseLog(res.log), res.log, !res.ok);
    const loaded = res.artifact ? await loadPdfFromPath(res.artifact) : false;
    if (res.ok) {
      setBuildState(t("build.ok"));
      setStatus(loaded ? t("status.buildOk") : t("status.buildOkNoPdf"));
    } else {
      setBuildState(t("build.failedCode", { code: res.code }));
      setStatus(t("status.buildFailed", { code: res.code }));
      switchTab("log");
    }
  } catch (e) {
    const raw = String(e);
    renderLog(parseLog(raw), raw, true);
    switchTab("log");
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
openBtn.addEventListener("click", () => void openFile());
welcomeOpenBtn.addEventListener("click", () => void openFile());
saveBtn.addEventListener("click", () => void save());
buildBtn.addEventListener("click", () => void build());
$("#insert-link").addEventListener("click", () => applyFormat("link"));

pagePrev.addEventListener("click", () => void viewer.prevPage());
pageNext.addEventListener("click", () => void viewer.nextPage());
zoomOutBtn.addEventListener("click", () => void viewer.zoomOut());
zoomInBtn.addEventListener("click", () => void viewer.zoomIn());
fitWidthBtn.addEventListener("click", () => void viewer.fitWidth());
reloadPdfBtn.addEventListener("click", () => void viewer.reload());
pageInput.addEventListener("change", async () => {
  await viewer.setPage(Number(pageInput.value));
  pageInput.value = String(viewer.currentPage);
});

openSettingsBtn.addEventListener("click", openSettings);
settingsCloseBtn.addEventListener("click", closeSettings);
settingsDoneBtn.addEventListener("click", closeSettings);
settingsBackdrop.addEventListener("click", (e) => {
  if (e.target === settingsBackdrop) closeSettings();
});
for (const control of [
  settingTheme,
  settingLocale,
  settingFontSize,
  settingLineWrap,
  settingPdfZoom,
]) {
  control.addEventListener("change", updateSettingsFromControls);
}
settingsResetBtn.addEventListener("click", () => {
  settings = { ...DEFAULT_SETTINGS };
  persistSettings();
  applyVisualSettings();
  applyLocale();
  syncSettingsControls();
});

window.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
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
  }
});

updateTitle();
updateProfileChip();
updateCursorPos();
setDocumentOpen(false);
switchTab("outline");
applyLocale();

void (async () => {
  try {
    const path = await invoke<string | null>("initial_file");
    if (path) await openPath(path);
  } catch (e) {
    setStatus(t("status.initFailed", { error: String(e) }));
  }
})();
