import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { indentUnit } from "@codemirror/language";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PdfViewer, type PdfState } from "../pdf";
import { Presenter } from "../present";
import { editorThemeExtensions } from "../editor-themes";
import { enhanceSelects, refreshSelects, resetSelect } from "../selects";
import {
  computeStats,
  extensionOf,
  parseOutline,
  type OutlineRule,
  type LogEntry,
  type OutlineItem,
} from "../analysis";
import { applyTranslations, getLocale, setLocale, t, type Locale } from "../i18n";
import { ABOUT_LICENSE, CREDIT_GROUPS } from "../about";
import { completionResult, syntaxExtension, type PluginSyntax } from "../syntax";
import { $, buildBody, buildBtn, buildList, buildPanel, buildRaw, buildResizer, buildSummary, cursorPosEl, editorPane, outlineEmpty, outlineList, saveBtn, sidebar, statChars, statLines, statWords, statsMiniEl, symbolSearchInput, symbolsRoot, toggleRawBtn, toggleSidebarBtn, toggleSymbolsBtn, workspace } from "./dom";
import { state } from "./state";
import { RECENT_SYMBOLS_KEY } from "./storage";
import type { SeverityKind, SymbolGroup, SymbolItem, SymbolMenu, Tab } from "./types";
import { setStatus } from "./ui";
import { view } from "./editor";
import { applySplit } from "./layout";
import { activePlugin } from "./profile";
import { build } from "./build";
import { renderFiles } from "./files-panel";

export function setDocumentOpen(open: boolean) {
  saveBtn.disabled = !open;
  buildBtn.disabled = !open;
  document
    .querySelectorAll<HTMLButtonElement>(".fmt, #insert-link")
    .forEach((btn) => (btn.disabled = !open));
  editorPane.classList.toggle("is-empty", !open);
}

export function setViewMode(mode: string) {
  workspace.dataset.mode = mode;
  document
    .querySelectorAll<HTMLButtonElement>("#view-modes button")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.mode === mode));
  applySplit();
}

export function toggleSidebar() {
  state.sidebarVisible = !state.sidebarVisible;
  sidebar.classList.toggle("collapsed", !state.sidebarVisible);
  sidebar.setAttribute("aria-hidden", String(!state.sidebarVisible));
  if (state.sidebarVisible) sidebar.removeAttribute("inert");
  else sidebar.setAttribute("inert", "");
  toggleSidebarBtn.classList.toggle("active", state.sidebarVisible);
  toggleSidebarBtn.setAttribute("aria-expanded", String(state.sidebarVisible));
  toggleSymbolsBtn.classList.toggle("active", state.sidebarVisible && state.activeTab === "symbols");
}

export function switchTab(tab: Tab) {
  state.activeTab = tab;
  document
    .querySelectorAll<HTMLButtonElement>(".sidebar-tabs button[data-tab]")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === tab));
  for (const t of ["files", "outline", "symbols", "stats"] as const) {
    $(`#tab-${t}`).hidden = t !== tab;
  }
  toggleSymbolsBtn.classList.toggle("active", state.sidebarVisible && tab === "symbols");
}

export function toggleSymbols() {
  if (state.sidebarVisible && state.activeTab === "symbols") {
    toggleSidebar();
    return;
  }
  if (!state.sidebarVisible) toggleSidebar();
  switchTab("symbols");
}

export function updateCursorPos() {
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  cursorPosEl.textContent = t("cursor.pos", {
    line: line.number,
    col: sel.head - line.from + 1,
  });
}

export function scheduleAnalysis() {
  window.clearTimeout(state.analysisTimer);
  state.analysisTimer = window.setTimeout(runAnalysis, 100);
}

export function runAnalysis() {
  const text = view.state.doc.toString();
  renderOutline(parseOutline(text, activePlugin(state.currentPath)?.outline ?? []));
  renderFiles(text);
  const stats = computeStats(text);
  statLines.textContent = String(stats.lines);
  statWords.textContent = String(stats.words);
  statChars.textContent = String(stats.chars);
  statsMiniEl.textContent = t("stats.mini", {
    lines: stats.lines,
    chars: stats.chars,
  });
}

export function renderOutline(items: OutlineItem[]) {
  outlineList.replaceChildren();
  outlineEmpty.hidden = items.length > 0;
  outlineEmpty.textContent = state.currentPath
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

export function goToLine(line: number) {
  const doc = view.state.doc;
  const n = Math.max(1, Math.min(doc.lines, line));
  const pos = doc.line(n).from;
  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "center" }),
  });
  view.focus();
}

export function showBuildPanel() {
  buildPanel.hidden = false;
  buildResizer.hidden = false;
}

export function hideBuildPanel() {
  buildPanel.hidden = true;
  buildResizer.hidden = true;
}

export function updateRawToggle() {
  const rawVisible = !buildRaw.hidden;
  const key = rawVisible ? "log.visual" : "log.raw";
  toggleRawBtn.dataset.i18n = key;
  toggleRawBtn.dataset.i18nTitle = key;
  toggleRawBtn.textContent = t(key);
  toggleRawBtn.title = t(key);
}

export function setRawVisible(visible: boolean) {
  buildRaw.hidden = !visible;
  buildList.hidden = visible;
  updateRawToggle();
}

export function toggleRawOutput() {
  setRawVisible(buildRaw.hidden);
}

export function clearLog() {
  state.lastLog = null;
  state.buildSummaryState = null;
  buildSummary.textContent = "";
  buildList.replaceChildren();
  buildRaw.textContent = "";
  setRawVisible(false);
  hideBuildPanel();
}

export function jumpToLog(entry: LogEntry) {
  if (!entry.line || !state.currentPath) return;
  const currentName = state.currentPath.split("/").pop();
  const entryName = (entry.file ?? "").split("/").pop();
  if (currentName && entryName && currentName !== entryName) {
    setStatus(
      t("outline.otherFile", { file: entry.file ?? "", line: entry.line }),
    );
    return;
  }
  goToLine(entry.line);
}

export function severityKind(entry: LogEntry): SeverityKind {
  if (entry.kind === "badbox") return "badbox";
  if (entry.kind === "error" || entry.severity === "error") return "error";
  if (entry.severity === "warning") return "warning";
  return "info";
}

export const SEVERITY_META: Record<SeverityKind, { glyph: string; key: string }> = {
  error: { glyph: "\u2715", key: "build.severityError" },
  warning: { glyph: "\u26a0", key: "build.severityWarning" },
  badbox: { glyph: "B", key: "build.severityBadbox" },
  info: { glyph: "i", key: "build.severityInfo" },
};

export function renderLog(entries: LogEntry[], raw: string) {
  state.lastLog = { entries, raw };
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
  setRawVisible(entries.length === 0);
  if (!buildRaw.hidden) buildBody.scrollTop = buildBody.scrollHeight;
}

let symbolGroups: SymbolGroup[] = [];
let symbolMenuKey = "";
let symbolLoadToken = 0;

function findSymbolEntry(id: string): SymbolItem | null {
  for (const group of symbolGroups) {
    const found = group.items.find((item) => item.id === id);
    if (found) return found;
  }
  return null;
}

export function rememberSymbol(id: string) {
  state.recentSymbols = [id, ...state.recentSymbols.filter((value) => value !== id)].slice(0, 12);
  try {
    localStorage.setItem(RECENT_SYMBOLS_KEY, JSON.stringify(state.recentSymbols));
  } catch {
    // storage unavailable
  }
}

export function symbolMatches(entry: SymbolItem, query: string): boolean {
  if (!query) return true;
  return (
    entry.label.toLowerCase().includes(query) ||
    entry.insert.toLowerCase().includes(query) ||
    (entry.hint ?? "").toLowerCase().includes(query) ||
    entry.id.toLowerCase().includes(query)
  );
}

function syncSymbolCatalog() {
  const plugin = state.currentPath ? activePlugin(state.currentPath) : null;
  const key = plugin?.hooks.symbols ? `${plugin.id}:${getLocale()}` : "";
  if (key === symbolMenuKey) return;
  symbolMenuKey = key;
  symbolGroups = [];
  const token = ++symbolLoadToken;
  if (!plugin || !key) return;
  void invoke<SymbolMenu | null>("plugin_symbols", {
    pluginId: plugin.id,
    locale: getLocale(),
  })
    .then((menu) => {
      if (token !== symbolLoadToken || symbolMenuKey !== key) return;
      symbolGroups = menu?.groups ?? [];
      drawSymbols();
    })
    .catch((error) => {
      if (token !== symbolLoadToken || symbolMenuKey !== key) return;
      symbolGroups = [];
      setStatus(String(error));
      drawSymbols();
    });
}

function drawSymbols() {
  const page = $("#tab-symbols");
  const scrollTop = page.scrollTop;
  symbolsRoot.replaceChildren();
  const query = state.symbolSearch.trim().toLowerCase();
  const sections: { key: string; title: string; items: SymbolItem[] }[] = [];
  const recentItems = state.recentSymbols
    .map((id) => findSymbolEntry(id))
    .filter((entry): entry is SymbolItem => entry !== null)
    .filter((entry) => symbolMatches(entry, query));
  if (recentItems.length > 0) {
    sections.push({ key: "recent", title: t("symbols.recent"), items: recentItems });
  }
  for (const group of symbolGroups) {
    const items = group.items.filter((entry) => symbolMatches(entry, query));
    if (items.length > 0) {
      sections.push({ key: group.id, title: group.label, items });
    }
  }
  if (sections.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty symbol-empty";
    empty.textContent = state.currentPath ? t("symbols.empty") : t("symbols.noDoc");
    symbolsRoot.appendChild(empty);
    page.scrollTop = scrollTop;
    return;
  }
  for (const section of sections) {
    const wrap = document.createElement("div");
    wrap.className = "symbol-section";
    const collapsed = !query && state.collapsedSymbolSections.has(section.key);
    const head = document.createElement("button");
    head.type = "button";
    head.className = "symbol-section-head";
    head.setAttribute("aria-expanded", String(!collapsed));
    const caret = document.createElement("span");
    caret.className = "symbol-caret";
    caret.textContent = collapsed ? "\u25b8" : "\u25be";
    const title = document.createElement("span");
    title.className = "symbol-title";
    title.textContent = section.title;
    head.append(caret, title);
    head.addEventListener("click", () => {
      if (query) return;
      if (state.collapsedSymbolSections.has(section.key)) {
        state.collapsedSymbolSections.delete(section.key);
      } else {
        state.collapsedSymbolSections.add(section.key);
      }
      drawSymbols();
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
        btn.title = (entry.hint ?? entry.insert).trim();
        btn.addEventListener("click", () => insertSymbol(entry));
        grid.appendChild(btn);
      }
      wrap.appendChild(grid);
    }
    symbolsRoot.appendChild(wrap);
  }
  page.scrollTop = scrollTop;
}

export function renderSymbols() {
  syncSymbolCatalog();
  drawSymbols();
}

export function refreshSymbols() {
  symbolMenuKey = "";
  renderSymbols();
}

export function insertSymbol(entry: SymbolItem) {
  if (!state.currentPath) {
    setStatus(t("symbols.noDoc"));
    return;
  }
  const sel = view.state.selection.main;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: entry.insert },
    selection: { anchor: sel.from + entry.insert.length },
  });
  view.focus();
  rememberSymbol(entry.id);
  drawSymbols();
}

symbolSearchInput.addEventListener("input", () => {
  state.symbolSearch = symbolSearchInput.value;
  renderSymbols();
});

window.addEventListener("koine-profile-changed", () => renderSymbols());
