import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { state } from "./state";
import { settings } from "./settings";
import type { Tab } from "./types";
import { view } from "./editor";
import {
  closeDoc,
  openPath,
  persistActiveTab,
  renderDocTabList,
  save,
  saveTab,
  updateTitle,
} from "./docs";
import { runAnalysis, setViewMode, switchTab, toggleSidebar } from "./sidebar";
import { build, cancelBuild } from "./build";
import { reloadActivePreview } from "./previews";
import { refreshPlugins } from "./plugins-actions";

type Args = Record<string, unknown>;

interface BridgeRequest {
  requestId: string;
  command: string;
  args?: Args;
}

function docEntry(path: string, dirty: boolean, active: boolean) {
  return {
    id: path,
    path,
    title: path.split(/[\\/]/).pop() ?? path,
    dirty,
    active,
  };
}

function documentEntries() {
  return state.docTabs.map((tab) =>
    docEntry(tab.path, tab.dirty, tab.path === state.currentPath),
  );
}

function activeEntry() {
  if (!state.currentPath) return null;
  return docEntry(state.currentPath, state.dirty, true);
}

function resolveTarget(args: Args): string | null {
  const id = typeof args.id === "string" ? args.id : "";
  const path = typeof args.path === "string" ? args.path : "";
  const value = id || path;
  if (!value || value === "active") return state.currentPath;
  return value;
}

function editorStatus() {
  return {
    app: "Koine",
    active: activeEntry(),
    documents: documentEntries(),
    rootPath: state.rootPath,
    buildRunning: state.buildRunning,
    watchRunning: state.watchRunning,
  };
}

function readDocument(args: Args) {
  const target = resolveTarget(args);
  if (!target) throw new Error("No active document");
  const tab = state.docTabs.find((item) => item.path === target);
  if (!tab) throw new Error(`Document is not open: ${target}`);
  const text = target === state.currentPath ? view.state.doc.toString() : tab.state.doc.toString();
  return {
    id: target,
    path: target,
    title: target.split(/[\\/]/).pop() ?? target,
    text,
    dirty: target === state.currentPath ? state.dirty : tab.dirty,
    active: target === state.currentPath,
  };
}

function writeDocument(args: Args) {
  const target = resolveTarget(args);
  if (!target) throw new Error("No active document");
  if (typeof args.text !== "string") throw new Error("documents.write requires text");
  const text = args.text;
  const tab = state.docTabs.find((item) => item.path === target);
  if (!tab) throw new Error(`Document is not open: ${target}`);
  let changed = false;
  if (target === state.currentPath) {
    const current = view.state.doc.toString();
    if (current !== text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        userEvent: "input",
      });
      persistActiveTab();
      updateTitle();
      renderDocTabList();
      runAnalysis();
      changed = true;
    }
  } else {
    const current = tab.state.doc.toString();
    if (current !== text) {
      tab.state = tab.state.update({
        changes: { from: 0, to: tab.state.doc.length, insert: text },
      }).state;
      tab.dirty = true;
      renderDocTabList();
      changed = true;
    }
  }
  const dirty = target === state.currentPath ? state.dirty : tab.dirty;
  return { id: target, path: target, changed, dirty };
}

async function openDocument(args: Args) {
  const path = typeof args.path === "string" ? args.path.trim() : "";
  if (!path) throw new Error("documents.open requires path");
  await openPath(path);
  if (!state.docTabs.some((tab) => tab.path === path)) {
    throw new Error(`Could not open document: ${path}`);
  }
  return { id: path, path, active: state.currentPath === path };
}

async function invokeCommand(args: Args) {
  const command = typeof args.command === "string" ? args.command : "";
  const extra = (args.args && typeof args.args === "object" ? args.args : {}) as Args;
  switch (command) {
    case "save":
      return { ok: await save() };
    case "saveAll": {
      let saved = 0;
      for (const tab of state.docTabs) {
        if (!tab.dirty) continue;
        if (!(await saveTab(tab.path))) throw new Error(`Could not save ${tab.path}`);
        saved += 1;
      }
      return { ok: true, saved };
    }
    case "build":
      void build();
      return { started: true };
    case "cancelBuild":
      await cancelBuild();
      return { ok: true };
    case "reloadPreview":
      await reloadActivePreview();
      return { ok: true };
    case "setViewMode": {
      const mode = typeof extra.mode === "string" ? extra.mode : "";
      if (!["edit", "split", "preview"].includes(mode)) {
        throw new Error("setViewMode requires mode: edit, split or preview");
      }
      setViewMode(mode);
      return { ok: true, mode };
    }
    case "setSidebarTab": {
      const tab = typeof extra.tab === "string" ? extra.tab : "";
      if (!["files", "outline", "symbols", "stats"].includes(tab)) {
        throw new Error("setSidebarTab requires tab: files, outline, symbols or stats");
      }
      switchTab(tab as Tab);
      return { ok: true, tab };
    }
    case "toggleSidebar":
      toggleSidebar();
      return { ok: true, visible: state.sidebarVisible };
    case "closeDoc": {
      const target = resolveTarget(extra);
      if (!target) throw new Error("closeDoc requires an open document");
      await closeDoc(target);
      return { ok: true, closed: target };
    }
    default:
      throw new Error(`Command is not allowed: ${command || "(empty)"}`);
  }
}

async function handleCommand(request: BridgeRequest): Promise<unknown> {
  const args = request.args ?? {};
  switch (request.command) {
    case "koine_host_editor_status":
      return editorStatus();
    case "koine_host_documents_list":
      return { documents: documentEntries(), active: activeEntry() };
    case "koine_host_documents_read":
      return readDocument(args);
    case "koine_host_documents_write":
      return writeDocument(args);
    case "koine_host_documents_open":
      return openDocument(args);
    case "koine_host_commands_invoke":
      return invokeCommand(args);
    case "koine_host_settings_read":
      return { ...settings };
    case "koine_host_logs_read": {
      const text = state.lastLog?.raw || state.liveLog || "";
      return { text, offset: 0, reset: true };
    }
    case "koine_host_plugins_refresh":
      await refreshPlugins(false);
      return { ok: true };
    default:
      throw new Error(`Unknown host command: ${request.command}`);
  }
}

export async function initDevBridge(): Promise<void> {
  await listen<BridgeRequest>("koine:dev-bridge-command", async (event) => {
    const request = event.payload;
    try {
      const result = await handleCommand(request);
      await invoke("dev_bridge_respond", {
        requestId: request.requestId,
        result,
        error: null,
      });
    } catch (error) {
      await invoke("dev_bridge_respond", {
        requestId: request.requestId,
        result: null,
        error: String(error),
      }).catch(() => {});
    }
  });
}

