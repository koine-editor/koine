import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import { enhanceSelects, refreshSelects, resetSelect } from "../selects";
import {
  DOC_COLOR_KEYS,
  emptyDocumentThemeCustom,
  isHexAccent,
  persistSettings,
  settings,
} from "./settings";
import { state } from "./state";
import { setStatus } from "./ui";
import type { DocThemeColors, UiThemeInfo } from "./types";
import { placePopup } from "./popup-menu";

const DEFAULT_THEME = "";
const LATEX_CODE_THEME = "latex-code";

const COLOR_FIELDS: { key: keyof DocThemeColors; cssVar: string; labelKey: string }[] = [
  { key: "background", cssVar: "--doc-editor-bg", labelKey: "settings.docColorBackground" },
  { key: "foreground", cssVar: "--doc-editor-fg", labelKey: "settings.docColorForeground" },
  { key: "gutter", cssVar: "--doc-editor-gutter", labelKey: "settings.docColorGutter" },
  { key: "activeLine", cssVar: "--doc-editor-active-line", labelKey: "settings.docColorActiveLine" },
  { key: "selection", cssVar: "--doc-editor-selection", labelKey: "settings.docColorSelection" },
  { key: "comment", cssVar: "--doc-syntax-comment", labelKey: "settings.docColorComment" },
  { key: "keyword", cssVar: "--doc-syntax-keyword", labelKey: "settings.docColorKeyword" },
  { key: "string", cssVar: "--doc-syntax-string", labelKey: "settings.docColorString" },
  { key: "number", cssVar: "--doc-syntax-number", labelKey: "settings.docColorNumber" },
  { key: "function", cssVar: "--doc-syntax-function", labelKey: "settings.docColorFunction" },
  { key: "attr", cssVar: "--doc-syntax-attr", labelKey: "settings.docColorAttr" },
  { key: "tag", cssVar: "--doc-syntax-tag", labelKey: "settings.docColorTag" },
];

export const userDocStyleEl = document.createElement("style");
userDocStyleEl.id = "document-theme-style";
document.head.appendChild(userDocStyleEl);

function currentMode(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function colorInputValue(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(value)) return value;
  if (/^#[0-9a-f]{3}$/.test(value)) {
    return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
  }
  const rgb = value.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]]
      .map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0"))
      .join("");
    return `#${hex}`;
  }
  return "#808080";
}

export function applyDocumentOverrides() {
  const root = document.documentElement;
  const mode = currentMode();
  const colors = settings.documentThemeCustom[mode];
  for (const field of COLOR_FIELDS) {
    const value = colors[field.key];
    if (isHexAccent(value)) root.style.setProperty(field.cssVar, value);
    else root.style.removeProperty(field.cssVar);
  }
  const font = settings.documentThemeCustom.fontFamily.trim();
  if (font) root.style.setProperty("--doc-editor-font", font);
  else root.style.removeProperty("--doc-editor-font");
}

function makeElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function initDocumentThemeSettings() {
  const host = document.getElementById("document-theme-settings");
  if (!host) return;
  host.replaceChildren();
  host.classList.add("document-theme-settings");

  const themeCard = makeElement("div", "settings-card");
  const themeRow = makeElement("div", "setting-row static");
  const themeLabel = makeElement("span", "", "Document theme");
  themeLabel.dataset.i18n = "settings.documentTheme";
  const themeControl = makeElement("span", "setting-control settings-manage-wrap");
  const select = makeElement("select");
  select.id = "setting-document-theme";
  const manageBtn = makeElement("button", "small-btn", "Manage themes...");
  manageBtn.type = "button";
  manageBtn.id = "doc-theme-manage";
  manageBtn.dataset.i18n = "settings.manageThemes";
  const menu = makeElement("div", "settings-manage-menu");
  menu.id = "doc-theme-menu";
  menu.hidden = true;
  const importBtn = makeElement("button", "small-btn", "Import theme...");
  importBtn.type = "button";
  importBtn.id = "doc-theme-import";
  importBtn.dataset.i18n = "settings.docThemeImport";
  const folderBtn = makeElement("button", "small-btn", "Open folder");
  folderBtn.type = "button";
  folderBtn.id = "doc-theme-folder";
  folderBtn.dataset.i18n = "settings.docThemeFolder";
  const removeBtn = makeElement("button", "small-btn", "Remove");
  removeBtn.type = "button";
  removeBtn.id = "doc-theme-remove";
  removeBtn.hidden = true;
  removeBtn.dataset.i18n = "settings.docThemeRemove";
  menu.append(importBtn, folderBtn, removeBtn);
  themeControl.append(select, manageBtn, menu);
  themeRow.append(themeLabel, themeControl);
  themeCard.appendChild(themeRow);

  const customCard = makeElement("div", "settings-card");
  const fontRow = makeElement("label", "setting-row");
  const fontLabel = makeElement("span", "", "Document theme font");
  fontLabel.dataset.i18n = "settings.docThemeFont";
  const fontInput = makeElement("input", "text-input");
  fontInput.id = "setting-doc-theme-font";
  fontInput.type = "text";
  fontInput.placeholder = "ui-monospace, Menlo, monospace";
  fontRow.append(fontLabel, fontInput);

  const toggle = makeElement("button", "doc-theme-disclosure");
  toggle.type = "button";
  toggle.id = "doc-theme-toggle";
  toggle.setAttribute("aria-expanded", "false");
  const toggleTitle = makeElement("span", "doc-theme-disclosure-title");
  const caret = makeElement("span", "doc-theme-disclosure-caret");
  caret.setAttribute("aria-hidden", "true");
  caret.textContent = "\u25b8";
  const toggleLabel = makeElement("span", "", "Custom colors (advanced)");
  toggleLabel.dataset.i18n = "settings.docThemeColors";
  toggleTitle.append(caret, toggleLabel);
  const summary = makeElement("span", "doc-theme-disclosure-summary", "Light / Dark");
  summary.dataset.i18n = "settings.docThemeAdvancedSummary";
  toggle.append(toggleTitle, summary);

  const panel = makeElement("div", "doc-theme-advanced");
  panel.id = "doc-theme-colors-panel";
  panel.hidden = true;
  const modeNote = makeElement("div", "settings-note");
  modeNote.id = "doc-theme-mode-note";
  const grid = makeElement("div", "doc-theme-color-grid");
  grid.id = "doc-theme-colors";
  for (const field of COLOR_FIELDS) {
    const item = makeElement("label", "doc-color-field");
    const label = makeElement("span", "", field.labelKey);
    label.dataset.i18n = field.labelKey;
    const control = makeElement("span", "doc-color-control");
    const input = makeElement("input");
    input.type = "color";
    input.dataset.docColor = field.key;
    input.setAttribute("aria-label", field.key);
    const clear = makeElement("button", "doc-color-clear", "\u00d7");
    clear.type = "button";
    clear.dataset.docColorClear = field.key;
    clear.title = "Use theme color";
    clear.dataset.i18nTitle = "settings.docThemeColorClear";
    control.append(input, clear);
    item.append(label, control);
    grid.appendChild(item);
  }
  const resetBtn = makeElement("button", "small-btn", "Reset customizations");
  resetBtn.type = "button";
  resetBtn.id = "doc-theme-overrides-reset";
  resetBtn.dataset.i18n = "settings.docThemeResetCustom";
  const foot = makeElement("div", "doc-theme-advanced-foot");
  foot.appendChild(resetBtn);
  panel.append(modeNote, grid, foot);
  customCard.append(fontRow, toggle, panel);
  host.append(themeCard, customCard);

  renderDocumentThemeOptions();
  enhanceSelects(host);

  const closeMenu = () => {
    menu.hidden = true;
    manageBtn.setAttribute("aria-expanded", "false");
  };
  manageBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = menu.hidden;
    menu.hidden = !open;
    manageBtn.setAttribute("aria-expanded", String(open));
    if (open) placePopup(manageBtn, menu);
  });
  for (const button of [importBtn, folderBtn, removeBtn]) {
    button.addEventListener("click", closeMenu);
  }
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest(".document-theme-settings .settings-manage-wrap")) closeMenu();
  });
  window.addEventListener("resize", closeMenu);
  host.closest(".settings-scroll")?.addEventListener("scroll", closeMenu, { passive: true });
  toggle.addEventListener("click", () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    caret.textContent = open ? "\u25be" : "\u25b8";
  });
  select.addEventListener("change", () => {
    settings.documentTheme = select.value;
    persistSettings();
    void applyDocumentStyle(true);
  });
  importBtn.addEventListener("click", () => void importDocumentTheme());
  folderBtn.addEventListener("click", () => void openDocumentThemesFolder());
  removeBtn.addEventListener("click", () => void removeDocumentTheme());
  fontInput.addEventListener("input", () => {
    settings.documentThemeCustom.fontFamily = fontInput.value.slice(0, 200);
    persistSettings();
    applyDocumentOverrides();
  });
  grid.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement | null;
    const key = target?.dataset.docColor as keyof DocThemeColors | undefined;
    if (!target || !key || !DOC_COLOR_KEYS.includes(key)) return;
    settings.documentThemeCustom[currentMode()][key] = normalizeColor(target.value);
    persistSettings();
    applyDocumentOverrides();
    syncDocumentThemeControls();
  });
  grid.addEventListener("click", (event) => {
    const target = event.target as HTMLButtonElement | null;
    const key = target?.dataset.docColorClear as keyof DocThemeColors | undefined;
    if (!target || !key || !DOC_COLOR_KEYS.includes(key)) return;
    settings.documentThemeCustom[currentMode()][key] = "";
    persistSettings();
    applyDocumentOverrides();
    syncDocumentThemeControls();
  });
  resetBtn.addEventListener("click", () => {
    settings.documentThemeCustom = emptyDocumentThemeCustom();
    persistSettings();
    applyDocumentOverrides();
    syncDocumentThemeControls();
  });
  syncDocumentThemeControls();
}

function normalizeColor(value: string): string {
  const trimmed = value.trim().toLowerCase();
  return isHexAccent(trimmed) ? trimmed : "";
}

export function renderDocumentThemeOptions() {
  const select = document.getElementById("setting-document-theme") as HTMLSelectElement | null;
  if (!select) return;
  select.replaceChildren();
  const options: [string, string][] = [
    [DEFAULT_THEME, t("settings.docThemeDefault")],
    [LATEX_CODE_THEME, t("settings.docThemeLatex")],
    ...state.documentThemes.map((theme): [string, string] => [theme.id, theme.name]),
  ];
  for (const [value, label] of options) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  }
  const valid = options.some(([value]) => value === settings.documentTheme);
  select.value = valid ? settings.documentTheme : LATEX_CODE_THEME;
  resetSelect(select);
}

export function syncDocumentThemeControls() {
  const select = document.getElementById("setting-document-theme") as HTMLSelectElement | null;
  if (!select) return;
  const host = select.closest(".document-theme-settings");
  if (select.options.length === 0) renderDocumentThemeOptions();
  const valid = Array.from(select.options).some((option) => option.value === settings.documentTheme);
  select.value = valid ? settings.documentTheme : LATEX_CODE_THEME;
  if (host) refreshSelects(host);
  const removeBtn = document.getElementById("doc-theme-remove") as HTMLButtonElement | null;
  if (removeBtn) {
    const imported = state.documentThemes.some((theme) => theme.id === settings.documentTheme);
    removeBtn.hidden = !imported;
  }
  const fontInput = document.getElementById("setting-doc-theme-font") as HTMLInputElement | null;
  if (fontInput && document.activeElement !== fontInput) {
    fontInput.value = settings.documentThemeCustom.fontFamily;
  }
  const mode = currentMode();
  const note = document.getElementById("doc-theme-mode-note");
  if (note) {
    note.textContent = t("settings.docThemeColorsMode", {
      mode: t(mode === "dark" ? "settings.themeDark" : "settings.themeLight"),
    });
  }
  const rootStyle = getComputedStyle(document.documentElement);
  const colors = settings.documentThemeCustom[mode];
  if (host) {
    host.querySelectorAll<HTMLInputElement>("input[data-doc-color]").forEach((input) => {
      const key = input.dataset.docColor as keyof DocThemeColors | undefined;
      if (!key) return;
      const field = COLOR_FIELDS.find((item) => item.key === key);
      if (!field) return;
      const override = colors[key];
      input.value = isHexAccent(override)
        ? override
        : colorInputValue(rootStyle.getPropertyValue(field.cssVar));
      const clear = host.querySelector<HTMLButtonElement>(`[data-doc-color-clear="${key}"]`);
      if (clear) clear.disabled = !isHexAccent(override);
    });
  }
}

export async function applyDocumentStyle(force = false) {
  const id = settings.documentTheme;
  if (!force && state.appliedDocumentThemeId === id) {
    applyDocumentOverrides();
    syncDocumentThemeControls();
    return;
  }
  const token = ++state.documentThemeLoadToken;
  const root = document.documentElement;
  if (id === DEFAULT_THEME || id === LATEX_CODE_THEME) {
    state.appliedDocumentThemeId = id;
    userDocStyleEl.textContent = "";
    root.dataset.documentStyle = id || "default";
    applyDocumentOverrides();
    syncDocumentThemeControls();
    return;
  }
  try {
    const css = await invoke<string>("document_theme_read", { id });
    if (token !== state.documentThemeLoadToken) return;
    userDocStyleEl.textContent = css;
    root.dataset.documentStyle = id;
    state.appliedDocumentThemeId = id;
    applyDocumentOverrides();
    syncDocumentThemeControls();
  } catch {
    if (token !== state.documentThemeLoadToken) return;
    state.appliedDocumentThemeId = null;
    userDocStyleEl.textContent = "";
    root.dataset.documentStyle = LATEX_CODE_THEME;
    settings.documentTheme = LATEX_CODE_THEME;
    persistSettings();
    renderDocumentThemeOptions();
    applyDocumentOverrides();
    syncDocumentThemeControls();
  }
}

export async function refreshDocumentThemes(force = false) {
  try {
    state.documentThemes = await invoke<UiThemeInfo[]>("document_themes_list");
  } catch {
    state.documentThemes = [];
  }
  const valid =
    settings.documentTheme === DEFAULT_THEME ||
    settings.documentTheme === LATEX_CODE_THEME ||
    state.documentThemes.some((theme) => theme.id === settings.documentTheme);
  if (!valid) {
    settings.documentTheme = LATEX_CODE_THEME;
    persistSettings();
  }
  renderDocumentThemeOptions();
  syncDocumentThemeControls();
  await applyDocumentStyle(force);
}

export async function importDocumentTheme() {
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "open",
        title: t("settings.docThemeImport"),
        filters: [{ name: "Koine theme package", extensions: ["kns"] }],
        multiple: false,
      },
    });
    const path = picked?.[0];
    if (!path) return;
    const info = await invoke<UiThemeInfo>("document_theme_import", { path });
    settings.documentTheme = info.id;
    persistSettings();
    await refreshDocumentThemes(true);
  } catch (error) {
    setStatus(t("settings.docThemeImportFailed", { error: String(error) }));
  }
}

export async function openDocumentThemesFolder() {
  try {
    await invoke("document_themes_open_folder");
  } catch (error) {
    setStatus(t("settings.docThemeImportFailed", { error: String(error) }));
  }
}

export async function removeDocumentTheme() {
  const id = settings.documentTheme;
  if (!state.documentThemes.some((theme) => theme.id === id)) return;
  try {
    await invoke("document_theme_remove", { id });
    settings.documentTheme = LATEX_CODE_THEME;
    persistSettings();
    await refreshDocumentThemes(true);
  } catch (error) {
    setStatus(t("settings.docThemeImportFailed", { error: String(error) }));
  }
}
