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
import { SYMBOL_CATEGORIES, findSymbol, type SymbolItem } from "../symbols";
import { enhanceSelects, refreshSelects, resetSelect } from "../selects";
import { applyTranslations, setLocale, t, type Locale } from "../i18n";
import { ABOUT_LICENSE, CREDIT_GROUPS } from "../about";
import { completionResult, syntaxExtension, type PluginSyntax } from "../syntax";
import { $, docPath, docRootBadge, docRootChoices, docRootUnset, docTabButton, docTabLabel, docTabList, docTabPopup, docTabbar, docTitle, openBtn, openPopup, recentLabel, recentList, recentSep } from "./dom";
import { settings } from "./settings";
import { state } from "./state";
import { RECENT_FILES_KEY } from "./storage";
import type { DocTab } from "./types";
import { setBuildState, setStatus } from "./ui";
import { makeState, view } from "./editor";
import { updateSyncButton, viewer } from "./viewer";
import { profileOverride, updateProfileChip } from "./profile";
import { clearLog, runAnalysis, setDocumentOpen, updateCursorPos } from "./sidebar";
import { build, stopWatch } from "./build";

export function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

export function updateTitle() {
  if (!state.currentPath) {
    docTitle.hidden = false;
    docPath.hidden = false;
    docTitle.textContent = "Koine";
    docPath.textContent = "";
    document.title = "Koine";
    docTabLabel.textContent = "";
    return;
  }
  const name = baseName(state.currentPath);
  const dir = state.currentPath.slice(0, Math.max(0, state.currentPath.length - name.length - 1));
  docTitle.hidden = true;
  docPath.hidden = true;
  docTitle.textContent = `${state.dirty ? "* " : ""}${name}`;
  docPath.textContent = dir;
  document.title = `${state.dirty ? "* " : ""}${name} - Koine`;
  docTabLabel.textContent = `${state.dirty ? "* " : ""}${name}`;
  const root = effectiveRoot();
  const magic = magicRootFor(state.currentPath);
  const specialRoot =
    (state.rootPath !== null && root === state.rootPath) ||
    (magic !== null && magic !== state.currentPath && root === magic);
  docRootBadge.hidden = !specialRoot || root !== state.currentPath;
  updateSyncButton();
}

export function setDirty(value: boolean) {
  if (state.dirty === value) return;
  state.dirty = value;
  const tab = state.docTabs.find((item) => item.path === state.currentPath);
  if (tab) {
    tab.dirty = value;
    tab.state = view.state;
  }
  updateTitle();
  renderDocTabList();
}

export function normalizePath(path: string): string {
  const parts = path.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `${path.startsWith("/") ? "/" : ""}${out.join("/")}`;
}

export function magicRootFor(path: string | null): string | null {
  if (!path) return null;
  const tab = state.docTabs.find((item) => item.path === path);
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

export function effectiveRoot(): string | null {
  if (!state.currentPath) return null;
  if (state.rootPath && state.docTabs.some((tab) => tab.path === state.rootPath)) return state.rootPath;
  return magicRootFor(state.currentPath) ?? state.currentPath;
}

export function persistActiveTab() {
  if (!state.currentPath) return;
  const tab = state.docTabs.find((item) => item.path === state.currentPath);
  if (tab) {
    tab.state = view.state;
    tab.dirty = state.dirty;
  }
}

export function renderDocTabbar() {
  docTabbar.hidden = !state.currentPath || state.docTabs.length === 0;
  docTabButton.setAttribute("aria-expanded", String(!docTabPopup.hidden));
  docRootUnset.hidden = state.rootPath === null;
  updateTitle();
  renderDocTabList();
}

export function renderDocTabList() {
  docTabList.replaceChildren();
  const root = effectiveRoot();
  const magic = magicRootFor(state.currentPath);
  const specialRoot =
    state.rootPath !== null || (magic !== null && magic !== state.currentPath);
  for (const tab of state.docTabs) {
    const row = document.createElement("div");
    row.className = `doc-tab-row${tab.path === state.currentPath ? " active" : ""}`;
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

export function renderRootChoices() {
  docRootChoices.replaceChildren();
  for (const tab of state.docTabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "doc-tab-action";
    btn.textContent = baseName(tab.path);
    btn.addEventListener("click", () => {
      state.rootPath = tab.path;
      closeDocTabPopup();
      updateTitle();
      renderDocTabList();
      setStatus(t("tab.rootSet", { name: baseName(tab.path) }));
    });
    docRootChoices.appendChild(btn);
  }
}

export function closeDocTabPopup() {
  docTabPopup.hidden = true;
  docRootChoices.hidden = true;
  docTabButton.setAttribute("aria-expanded", "false");
}

export function openDocTabPopup() {
  if (!state.currentPath) return;
  renderDocTabList();
  docRootChoices.hidden = true;
  docRootUnset.hidden = state.rootPath === null;
  docTabPopup.hidden = false;
  docTabButton.setAttribute("aria-expanded", "true");
}

export function renderRecentMenu() {
  recentList.replaceChildren();
  const empty = state.recentFiles.length === 0;
  recentSep.hidden = empty;
  recentLabel.hidden = empty;
  for (const path of state.recentFiles) {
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

export function rememberRecent(path: string) {
  state.recentFiles = [path, ...state.recentFiles.filter((value) => value !== path)].slice(0, 10);
  try {
    localStorage.setItem(RECENT_FILES_KEY, JSON.stringify(state.recentFiles));
  } catch {
    // storage unavailable: recent list stays in memory
  }
  renderRecentMenu();
}

export async function saveTab(path: string): Promise<boolean> {
  const tab = state.docTabs.find((item) => item.path === path);
  if (!tab) return true;
  if (path === state.currentPath) tab.state = view.state;
  try {
    await invoke("write_text", {
      path,
      text: tab.state.doc.toString(),
    });
    tab.dirty = false;
    if (path === state.currentPath) {
      state.dirty = false;
      updateTitle();
    }
    renderDocTabList();
    return true;
  } catch (e) {
    setStatus(t("status.saveFailed", { error: String(e) }));
    return false;
  }
}

export async function save(triggerAutoBuild = true): Promise<boolean> {
  if (!state.currentPath) return false;
  if (!(await saveTab(state.currentPath))) return false;
  setStatus(t("status.saved"));
  runAnalysis();
  if (triggerAutoBuild && settings.autoBuildOnSave && !state.buildRunning && !state.watchRunning) {
    void build();
  }
  return true;
}

export async function loadPdfFromPath(path: string): Promise<boolean> {
  try {
    const page = viewer.currentPage;
    const hadDoc = state.currentArtifact !== null;
    const bytes = await invoke<number[]>("read_bytes", { path });
    await viewer.load(new Uint8Array(bytes));
    if (hadDoc && page > 1) await viewer.setPage(page);
    state.currentArtifact = path;
    state.watchArtifact = path;
    void invoke("watch_artifact", { path }).catch(() => {});
    return true;
  } catch (e) {
    setStatus(t("status.pdfFailed", { error: String(e) }));
    console.error(e);
    return false;
  }
}

export async function refreshDocumentArtifact() {
  if (!state.currentPath) return;
  state.currentArtifact = null;
  const target = effectiveRoot() ?? state.currentPath;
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
      state.watchArtifact = null;
      void invoke("watch_artifact", { path: null }).catch(() => {});
      setStatus(t("status.openedNoBuild"));
    }
  } catch (e) {
    setStatus(t("status.openFailed", { error: String(e) }));
  }
}

export function activateTab(path: string) {
  const tab = state.docTabs.find((item) => item.path === path);
  if (!tab) return;
  state.currentPath = path;
  state.suppressDirty = true;
  view.setState(tab.state);
  state.suppressDirty = false;
  state.dirty = tab.dirty;
  setDocumentOpen(true);
  updateTitle();
  updateProfileChip();
  renderDocTabbar();
  clearLog();
  setBuildState("");
  runAnalysis();
  updateCursorPos();
}

export async function switchDoc(path: string) {
  if (path === state.currentPath) return;
  if (state.watchRunning) await stopWatch();
  persistActiveTab();
  const tab = state.docTabs.find((item) => item.path === path);
  if (!tab) {
    await openPath(path);
    return;
  }
  activateTab(path);
  await refreshDocumentArtifact();
}

export async function closeDoc(path: string) {
  const tab = state.docTabs.find((item) => item.path === path);
  if (!tab) return;
  if (tab.path === state.currentPath) {
    tab.state = view.state;
    tab.dirty = state.dirty;
  }
  if (tab.dirty && !(await saveTab(path))) return;
  const index = state.docTabs.findIndex((item) => item.path === path);
  state.docTabs.splice(index, 1);
  if (state.rootPath === path) state.rootPath = null;
  if (tab.path !== state.currentPath) {
    renderDocTabList();
    return;
  }
  if (state.watchRunning) await stopWatch();
  if (state.docTabs.length === 0) {
    state.currentPath = null;
    state.rootPath = null;
    state.dirty = false;
    state.suppressDirty = true;
    view.setState(makeState("", null));
    state.suppressDirty = false;
    setDocumentOpen(false);
    updateTitle();
    updateProfileChip();
    renderDocTabbar();
    clearLog();
    setBuildState("");
    runAnalysis();
    updateCursorPos();
    state.currentArtifact = null;
    state.watchArtifact = null;
    viewer.clear();
    void invoke("watch_artifact", { path: null }).catch(() => {});
    return;
  }
  const next = state.docTabs[Math.min(index, state.docTabs.length - 1)];
  activateTab(next.path);
  await refreshDocumentArtifact();
}

export async function openPath(path: string) {
  const existing = state.docTabs.find((item) => item.path === path);
  if (existing) {
    if (path === state.currentPath) return;
    await switchDoc(path);
    return;
  }
  try {
    const text = await invoke<string>("read_text", { path });
    const tab: DocTab = { path, state: makeState(text, path), dirty: false };
    state.docTabs.push(tab);
    if (state.watchRunning) await stopWatch();
    persistActiveTab();
    activateTab(path);
    rememberRecent(path);
    await refreshDocumentArtifact();
  } catch (e) {
    setStatus(t("status.openFailed", { error: String(e) }));
  }
}

export async function openFile() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "open",
        filters: [
          {
            name: "Documents",
            extensions: [...new Set([...state.plugins.flatMap((plugin) => plugin.extensions), "txt"])],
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

export async function newFile() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "save",
        filters: [
          {
            name: "Documents",
            extensions: [...new Set([...state.plugins.flatMap((plugin) => plugin.extensions), "txt"])],
          },
        ],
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

export function closeOpenPopup() {
  openPopup.hidden = true;
  openBtn.setAttribute("aria-expanded", "false");
}
