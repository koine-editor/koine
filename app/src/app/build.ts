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
import {
  computeStats,
  extensionOf,
  parseLog,
  parseOutline,
  type OutlineRule,
  type LogEntry,
  type OutlineItem,
} from "../analysis";
import { applyTranslations, setLocale, t, type Locale } from "../i18n";
import { ABOUT_LICENSE, CREDIT_GROUPS } from "../about";
import { completionResult, syntaxExtension, type PluginSyntax } from "../syntax";
import { buildBtn, buildList, buildRaw, buildSummary } from "./dom";
import { settings } from "./settings";
import { state } from "./state";
import type { BuildResult, SynctexLocation, SynctexPoint } from "./types";
import { setBuildState, setStatus } from "./ui";
import { view } from "./editor";
import { syncSupported, viewer } from "./viewer";
import { baseName, effectiveRoot, loadPdfFromPath, openPath, saveTab } from "./docs";
import { profileOverride } from "./profile";
import { goToLine, renderLog, severityKind, showBuildPanel } from "./sidebar";

export async function cancelBuild() {
  setStatus(t("status.stopping"));
  try {
    await invoke("cancel_build");
  } catch (e) {
    setStatus(t("status.buildFailedError", { error: String(e) }));
  }
}

export function scheduleWatchSave() {
  window.clearTimeout(state.watchSaveTimer);
  state.watchSaveTimer = window.setTimeout(() => {
    void saveWatchedTabs();
  }, 300);
}

export async function saveWatchedTabs() {
  if (!state.watchRunning) return;
  for (const tab of state.docTabs) {
    if (!tab.dirty) continue;
    if (!(await saveTab(tab.path))) return;
  }
}

export async function stopWatch() {
  window.clearTimeout(state.watchSaveTimer);
  if (!state.watchRunning) return;
  setStatus(t("status.stopping"));
  try {
    await invoke("cancel_build");
  } catch (e) {
    setStatus(t("status.watchFailed", { error: String(e) }));
  }
}

export async function build() {
  if (!state.currentPath || state.buildRunning || state.watchRunning) return;
  const target = effectiveRoot() ?? state.currentPath;
  for (const tab of state.docTabs) {
    if (tab.dirty && !(await saveTab(tab.path))) return;
  }
  const showLog = settings.autoShowLog;
  const startedAt = performance.now();
  state.buildRunning = true;
  state.liveLog = "";
  buildBtn.disabled = false;
  buildBtn.textContent = t("app.stop");
  setBuildState(t("build.building"));
  setStatus(t("status.building"));
  state.buildSummaryState = { key: "build.building" };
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
      state.watchRunning = true;
      state.watchPath = target;
      state.buildSummaryState = { key: "build.watching" };
      buildSummary.textContent = t("build.watching");
      setBuildState(t("build.watching"));
      setStatus(t("status.watching"));
      if (res.artifact_path) {
        state.watchArtifact = res.artifact_path;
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
      state.buildSummaryState =
        warningCount > 0
          ? { key: "build.summaryOk", vars: { time: seconds, count: warningCount } }
          : { key: "build.summaryOkClean", vars: { time: seconds } };
    } else if (res.cancelled) {
      state.buildSummaryState = {
        key: "build.summaryCancelled",
        vars: { time: seconds },
      };
    } else if (res.timed_out) {
      state.buildSummaryState = {
        key: "build.summaryTimeout",
        vars: { time: seconds },
      };
    } else if (errorCount > 0) {
      state.buildSummaryState = {
        key: "build.summaryFail",
        vars: { code: res.code, time: seconds, count: errorCount },
      };
    } else {
      state.buildSummaryState = {
        key: "build.summaryFailClean",
        vars: { code: res.code, time: seconds },
      };
    }
    buildSummary.textContent = t(state.buildSummaryState.key, state.buildSummaryState.vars);
    if (showLog === "always" || (showLog === "problems" && hasProblems)) {
      showBuildPanel();
    }
    if (res.artifact_path) {
      state.watchArtifact = res.artifact_path;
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
    state.buildSummaryState = null;
    buildSummary.textContent = t("status.buildFailedError", { error: raw });
    if (showLog !== "never") showBuildPanel();
    setBuildState(t("build.failed"));
    setStatus(t("status.buildFailedError", { error: raw }));
  } finally {
    state.buildRunning = false;
    buildBtn.disabled = !state.currentPath;
    buildBtn.textContent = state.watchRunning ? t("app.stop") : t("app.build");
  }
}

export async function forwardSync() {
  if (!syncSupported()) return;
  if (!state.currentPath || !state.currentArtifact) {
    setStatus(t("status.synctexUnavailable"));
    return;
  }
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  const column = sel.head - line.from + 1;
  try {
    const point = await invoke<SynctexPoint | null>("synctex_forward", {
      file: state.currentPath,
      line: line.number,
      column,
      pdf: state.currentArtifact,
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

export async function inverseSync(clientX: number, clientY: number) {
  if (!syncSupported()) return;
  if (!state.currentArtifact) {
    setStatus(t("status.synctexUnavailable"));
    return;
  }
  try {
    const point = await viewer.pdfPointFromClient(clientX, clientY);
    if (!point) return;
    const result = await invoke<SynctexLocation | null>("synctex_inverse", {
      pdf: state.currentArtifact,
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
