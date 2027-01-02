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
import { applyTranslations, getLocale, setLocale, t, type Locale } from "../i18n";
import { ABOUT_LICENSE, CREDIT_GROUPS } from "../about";
import { completionResult, syntaxExtension, type PluginSyntax } from "../syntax";
import { $, settingsBackdrop } from "./dom";
import { settings } from "./settings";
import { state } from "./state";
import type { ExportReport, PluginInfo, TrustedKeyInfo, UpdateInfo } from "./types";
import { setStatus } from "./ui";
import { applyEditorLanguage } from "./editor";
import { refreshTrustedKeys, renderPluginPage, renderPluginUpdates, replacePlugin, showPluginMessage, updatePluginTabState } from "./plugins-render";
import { save } from "./docs";
import { renderProfileOptions, updateProfileChip } from "./profile";
import { renderSymbols } from "./sidebar";
import { refreshPluginPanels } from "./plugin-panel";
import { pluginApiHint, pluginApiHintFromError, pluginApiHintKey } from "./plugin-api";

let announcedIncompatible = "";

function apiHintSuffix(error: unknown): string {
  const fallback = state.plugins.find((plugin) => plugin.hostApi)?.hostApi ?? "";
  const key = pluginApiHintKey(pluginApiHintFromError(error, fallback));
  return key ? `\n${t(key)}` : "";
}

function notifyIncompatiblePlugins() {
  const incompatible = state.plugins.filter((plugin) => plugin.apiSupported === false);
  const key = incompatible.map((plugin) => `${plugin.id}@${plugin.api}`).join(",");
  if (!incompatible.length) {
    announcedIncompatible = "";
    return;
  }
  if (key === announcedIncompatible) return;
  announcedIncompatible = key;
  const hintKey = incompatible.some((plugin) => pluginApiHint(plugin.api, plugin.hostApi) === "update")
    ? "plugins.apiUpdateHint"
    : "plugins.apiContactHint";
  setStatus(t("plugins.apiStartup", { count: incompatible.length, hint: t(hintKey) }));
}

export async function refreshPlugins(render = true, panels = true) {
  try {
    state.plugins = await invoke<PluginInfo[]>("plugins_list", { locale: getLocale() });
  } catch {
    state.plugins = [];
  }
  notifyIncompatiblePlugins();
  renderProfileOptions();
  updateProfileChip();
  if (state.currentPath) applyEditorLanguage();
  renderSymbols();
  if (panels) await refreshPluginPanels();
  if (render && !settingsBackdrop.hidden) {
    if (state.settingsPage === "plugins") await refreshTrustedKeys();
    renderPluginPage();
  }
}

export async function importPluginPackage() {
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
    state.pluginImporting = true;
    updatePluginTabState();
    const info = await invoke<PluginInfo>("plugin_import", { path });
    state.pluginImporting = false;
    await refreshPlugins();
    const message = t("plugins.imported", { name: info.name, version: info.version });
    showPluginMessage(message);
    setStatus(message);
  } catch (e) {
    state.pluginImporting = false;
    updatePluginTabState();
    showPluginMessage(t("plugins.importFailed", { error: String(e) }) + apiHintSuffix(e), true);
  }
}

export async function exportPluginPackage(plugin: PluginInfo) {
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

export async function trustPlugin(plugin: PluginInfo) {
  state.pluginBusyId = plugin.id;
  renderPluginPage();
  try {
    const updated = await invoke<PluginInfo>("plugin_trust", { id: plugin.id });
    replacePlugin(updated);
    await refreshPlugins();
    showPluginMessage(t("plugins.trusted", { keyId: updated.keyId ?? "" }));
  } catch (e) {
    showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
  } finally {
    state.pluginBusyId = null;
    if (!settingsBackdrop.hidden && state.settingsPage === "plugins") renderPluginPage();
  }
}

export async function uninstallPlugin(plugin: PluginInfo) {
  if (!window.confirm(t("plugins.confirmUninstall", { name: plugin.name }))) return;
  state.pluginBusyId = plugin.id;
  renderPluginPage();
  try {
    await invoke("plugin_uninstall", { id: plugin.id });
    if (state.pluginSettingsId === plugin.id) state.pluginSettingsId = null;
    delete state.pluginUpdateStates[plugin.id];
    await refreshPlugins();
    showPluginMessage(t("plugins.uninstalled", { name: plugin.name }));
  } catch (e) {
    showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
  } finally {
    state.pluginBusyId = null;
    if (!settingsBackdrop.hidden && state.settingsPage === "plugins") renderPluginPage();
  }
}

export async function openPluginFolder() {
  try {
    await invoke("plugin_open_folder");
  } catch (e) {
    showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
  }
}

export async function saveTrustRename(keyId: string, name: string) {
  try {
    await invoke("trusted_key_rename", { keyId, name });
    state.trustRenameKeyId = null;
    await refreshTrustedKeys();
    showPluginMessage(t("plugins.renamed", { keyId }));
  } catch (e) {
    showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
  }
}

export async function forgetTrustedKey(key: TrustedKeyInfo) {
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

export async function checkPluginUpdates() {
  const candidates = state.plugins.filter((plugin) => plugin.updateManifest);
  if (candidates.length === 0) {
    state.pluginUpdatesChecked = true;
    renderPluginPage();
    return;
  }
  state.pluginUpdatesChecked = false;
  for (const plugin of candidates) {
    state.pluginUpdateStates[plugin.id] = { status: "checking" };
  }
  if (state.pluginTab === "updates") renderPluginPage();
  else updatePluginTabState();
  await Promise.all(
    candidates.map(async (plugin) => {
      try {
        const info = await invoke<UpdateInfo | null>("plugin_check_update", {
          id: plugin.id,
          rules: settings.downloadRules,
        });
        state.pluginUpdateStates[plugin.id] = info ? { status: "available", info } : { status: "none" };
      } catch (e) {
        state.pluginUpdateStates[plugin.id] = { status: "error", error: String(e) };
      }
      if (state.pluginTab === "updates" && state.pluginSettingsId === null) renderPluginUpdates();
      updatePluginTabState();
    }),
  );
  state.pluginUpdatesChecked = true;
  if (state.pluginTab === "updates" && state.pluginSettingsId === null) renderPluginUpdates();
  updatePluginTabState();
}

export async function applyPluginUpdate(plugin: PluginInfo) {
  state.pluginUpdateStates[plugin.id] = { status: "updating" };
  renderPluginPage();
  try {
    const updated = await invoke<PluginInfo>("plugin_update", {
      id: plugin.id,
      rules: settings.downloadRules,
    });
    delete state.pluginUpdateStates[plugin.id];
    replacePlugin(updated);
    await refreshPlugins();
    const message = t("plugins.updated", { name: updated.name, version: updated.version });
    showPluginMessage(message);
    setStatus(message);
  } catch (e) {
    state.pluginUpdateStates[plugin.id] = { status: "error", error: String(e) };
    showPluginMessage(t("plugins.updateFailed", { error: String(e) }) + apiHintSuffix(e), true);
    if (!settingsBackdrop.hidden && state.settingsPage === "plugins") renderPluginPage();
  }
}

export async function updateAllPlugins() {
  const available = state.plugins.filter(
    (plugin) => state.pluginUpdateStates[plugin.id]?.status === "available",
  );
  for (const plugin of available) {
    await applyPluginUpdate(plugin);
  }
}
