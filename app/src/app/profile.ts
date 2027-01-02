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
import { insertWrap, profileChip, profileChipIcon, profileChipLabel, profileMenu } from "./dom";
import { state } from "./state";
import { PROFILE_OVERRIDES_KEY } from "./storage";
import type { PluginInfo } from "./types";
import { setStatus } from "./ui";
import { applyEditorLanguage } from "./editor";

export function persistProfileOverrides() {
  try {
    localStorage.setItem(PROFILE_OVERRIDES_KEY, JSON.stringify(state.profileOverrides));
  } catch {
    // storage unavailable; overrides stay in memory for this session
  }
}

export function languagePlugins(): PluginInfo[] {
  return state.plugins.filter(
    (plugin) => plugin.enabled && plugin.loaded && plugin.extensions.length > 0,
  );
}

export function autoPlugin(path: string | null): string | null {
  if (!path) return null;
  const ext = extensionOf(path);
  const match = languagePlugins().find((plugin) =>
    plugin.extensions.some((candidate) => candidate.toLowerCase() === ext),
  );
  return match?.id ?? null;
}

export function profileOverride(path: string | null): string | null {
  if (!path) return null;
  const id = state.profileOverrides[path];
  if (!id) return null;
  return languagePlugins().some((plugin) => plugin.id === id) ? id : null;
}

export function activePlugin(path: string | null): PluginInfo | null {
  const id = profileOverride(path) ?? autoPlugin(path);
  if (!id) return null;
  return state.plugins.find((plugin) => plugin.id === id) ?? null;
}

export function profileOptions(): HTMLButtonElement[] {
  return Array.from(profileMenu.querySelectorAll<HTMLButtonElement>(".profile-option"));
}

export function renderProfileOptions() {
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

export function updateProfileMenuSelection() {
  const override = profileOverride(state.currentPath);
  profileOptions().forEach((option) => {
    const value = option.dataset.profile ?? "";
    const selected = value === "auto" ? override === null : override === value;
    option.classList.toggle("selected", selected);
    option.setAttribute("aria-selected", String(selected));
  });
}

export function closeProfileMenu() {
  if (profileMenu.hidden) return;
  profileMenu.hidden = true;
  profileChip.setAttribute("aria-expanded", "false");
}

export function openProfileMenu() {
  if (!state.currentPath) return;
  if (profileOptions().length === 0) renderProfileOptions();
  updateProfileMenuSelection();
  profileMenu.hidden = false;
  profileChip.setAttribute("aria-expanded", "true");
  const options = profileOptions();
  const selected = options.find((option) => option.classList.contains("selected"));
  (selected ?? options[0])?.focus();
}

export function chooseProfile(value: string) {
  closeProfileMenu();
  profileChip.focus();
  if (!state.currentPath) return;
  if (value === "auto") {
    delete state.profileOverrides[state.currentPath];
  } else if (languagePlugins().some((plugin) => plugin.id === value)) {
    state.profileOverrides[state.currentPath] = value;
  } else {
    return;
  }
  persistProfileOverrides();
  updateProfileChip();
  applyEditorLanguage();
  const name =
    value === "auto"
      ? t("chip.auto")
      : state.plugins.find((plugin) => plugin.id === value)?.name ?? value;
  setStatus(t("status.profile", { name }));
}

export function updateProfileChip() {
  closeProfileMenu();
  if (profileOptions().length === 0) renderProfileOptions();
  const active = state.currentPath ? activePlugin(state.currentPath) : null;
  insertWrap.hidden = !active?.hooks.insert;
  if (!state.currentPath) {
    profileChipLabel.textContent = t("chip.noFile");
    profileChipIcon.hidden = true;
    profileChipIcon.removeAttribute("src");
    profileChip.disabled = true;
    updateProfileMenuSelection();
    return;
  }
  profileChip.disabled = languagePlugins().length === 0;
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
