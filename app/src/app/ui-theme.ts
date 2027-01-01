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
import { $, settingUiStyle } from "./dom";
import { persistSettings, settings } from "./settings";
import { state } from "./state";
import type { UiThemeInfo } from "./types";
import { setStatus } from "./ui";
import { syncSettingsControls } from "./settings-ui";

export function syncThemeIcons() {
  const computed = getComputedStyle(document.documentElement);
  document.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => {
    const name = el.dataset.icon ?? "";
    const value = name ? computed.getPropertyValue(`--icon-${name}`).trim() : "";
    const hasIcon = value.length > 0;
    el.classList.toggle("has-theme-icon", hasIcon);
    if (hasIcon) el.style.setProperty("--ui-icon", `var(--icon-${name})`);
    else el.style.removeProperty("--ui-icon");
  });
}

export const userUiStyleEl = document.createElement("style");

export async function applyUiStyle(force = false) {
  const id = settings.uiStyle;
  if (!force && state.appliedUiStyleId === id) return;
  if (!id) {
    state.appliedUiStyleId = "";
    state.uiStyleLoadToken += 1;
    userUiStyleEl.textContent = "";
    document.documentElement.dataset.uiStyle = "carbon";
    syncThemeIcons();
    return;
  }
  const token = ++state.uiStyleLoadToken;
  try {
    const css = await invoke<string>("ui_theme_read", { id });
    if (token !== state.uiStyleLoadToken) return;
    userUiStyleEl.textContent = css;
    document.documentElement.dataset.uiStyle = id;
    state.appliedUiStyleId = id;
    syncThemeIcons();
  } catch {
    if (token !== state.uiStyleLoadToken) return;
    state.appliedUiStyleId = null;
    userUiStyleEl.textContent = "";
    document.documentElement.dataset.uiStyle = "carbon";
    syncThemeIcons();
    if (settings.uiStyle === id) {
      settings.uiStyle = "";
      persistSettings();
      renderUiThemeOptions();
      syncSettingsControls();
    }
  }
}

export function renderUiThemeOptions() {
  settingUiStyle.replaceChildren();
  const def = document.createElement("option");
  def.value = "";
  def.textContent = t("settings.uiStyleDefault");
  settingUiStyle.appendChild(def);
  for (const theme of state.uiThemes) {
    const option = document.createElement("option");
    option.value = theme.id;
    option.textContent = theme.name;
    settingUiStyle.appendChild(option);
  }
  settingUiStyle.value = state.uiThemes.some((theme) => theme.id === settings.uiStyle)
    ? settings.uiStyle
    : "";
  resetSelect(settingUiStyle);
}

export async function refreshUiThemes(force = false) {
  try {
    state.uiThemes = await invoke<UiThemeInfo[]>("ui_themes_list");
  } catch {
    state.uiThemes = [];
  }
  if (settings.uiStyle && !state.uiThemes.some((theme) => theme.id === settings.uiStyle)) {
    settings.uiStyle = "";
    persistSettings();
  }
  renderUiThemeOptions();
  syncSettingsControls();
  await applyUiStyle(force);
}

export async function importUiStyle() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "open",
        title: t("settings.uiStyleImport"),
        filters: [{ name: "Koine theme package", extensions: ["kns"] }],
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

export async function openUiStyleFolder() {
  try {
    await invoke("ui_themes_open_folder");
  } catch (e) {
    setStatus(t("status.uiStyleFailed", { error: String(e) }));
  }
}

export async function removeUiStyle() {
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

userUiStyleEl.id = "koine-user-ui-style";

document.head.appendChild(userUiStyleEl);
