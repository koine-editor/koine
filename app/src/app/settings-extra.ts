import { t } from "../i18n";
import { applyVisualSettings } from "./layout";
import { DEFAULT_SETTINGS, persistSettings, settings } from "./settings";
import { applyLocale, syncSettingsControls, updateSettingsFromControls, updateSettingsPageView } from "./settings-ui";
import { applyDocumentOverrides, applyDocumentStyle, syncDocumentThemeControls } from "./document-theme";
import { applyUiStyle } from "./ui-theme";
import { renderBuildOverrides } from "./build-page";
import { initKeyboardPage, renderShortcutList } from "./keyboard-page";
import { state } from "./state";
import { placePopup } from "./popup-menu";

const RESETTABLE = new Set(["general", "appearance", "editor", "preview", "build", "network"]);

function deepDefault<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function applySettingsReset() {
  persistSettings();
  applyVisualSettings();
  applyLocale();
  syncSettingsControls();
  void applyUiStyle();
  void applyDocumentStyle(true);
  applyDocumentOverrides();
  syncDocumentThemeControls();
  renderBuildOverrides();
  renderShortcutList();
  updateSettingsPageView();
}

function resetCurrentPage() {
  const d = DEFAULT_SETTINGS;
  switch (state.settingsPage) {
    case "general":
      settings.locale = d.locale;
      settings.startup = d.startup;
      settings.updateChannel = d.updateChannel;
      break;
    case "appearance":
      settings.theme = d.theme;
      settings.uiStyle = d.uiStyle;
      settings.uiFontFamily = d.uiFontFamily;
      settings.uiFontSize = d.uiFontSize;
      settings.accent = d.accent;
      break;
    case "editor":
      settings.fontFamily = d.fontFamily;
      settings.fontSize = d.fontSize;
      settings.cursorWidth = d.cursorWidth;
      settings.lineHeight = d.lineHeight;
      settings.tabSize = d.tabSize;
      settings.lineWrap = d.lineWrap;
      settings.showLineNumbers = d.showLineNumbers;
      settings.highlightCurrentLine = d.highlightCurrentLine;
      settings.documentTheme = d.documentTheme;
      settings.documentThemeCustom = deepDefault(d.documentThemeCustom);
      break;
    case "preview":
      settings.pdfZoom = d.pdfZoom;
      settings.pdfBackground = d.pdfBackground;
      settings.textZoom = d.textZoom;
      settings.textBackground = d.textBackground;
      settings.htmlZoom = d.htmlZoom;
      settings.htmlBackground = d.htmlBackground;
      break;
    case "build":
      settings.autoBuildOnSave = d.autoBuildOnSave;
      settings.buildTimeout = d.buildTimeout;
      settings.autoShowLog = d.autoShowLog;
      break;
    case "network":
      settings.downloadRules = d.downloadRules;
      break;
    default:
      return;
  }
  applySettingsReset();
}

function bindManageMenu(buttonId: string, menuId: string, wrapSelector: string) {
  const button = document.getElementById(buttonId);
  const menu = document.getElementById(menuId);
  if (!button || !menu) return;
  const close = () => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = menu.hidden;
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) placePopup(button, menu);
  });
  menu.querySelectorAll("button").forEach((item) => item.addEventListener("click", close));
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement | null;
    if (menu.hidden) return;
    if (target?.closest(wrapSelector)) return;
    close();
  });
  window.addEventListener("resize", close);
  button.closest(".settings-scroll")?.addEventListener("scroll", close, { passive: true });
}

function bindResetMenu() {
  const button = document.getElementById("settings-reset");
  const menu = document.getElementById("settings-reset-menu");
  const pageBtn = document.getElementById("settings-reset-page") as HTMLButtonElement | null;
  const allBtn = document.getElementById("settings-reset-all");
  if (!button || !menu || !pageBtn || !allBtn) return;
  const close = () => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = menu.hidden;
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    pageBtn.disabled = !RESETTABLE.has(state.settingsPage);
    if (open) {
      const rect = button.getBoundingClientRect();
      menu.style.left = `${Math.max(8, rect.left)}px`;
      menu.style.top = `${Math.max(8, rect.top - menu.offsetHeight - 4)}px`;
    }
  });
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as Node | null;
    if (menu.hidden || !target) return;
    if (menu.contains(target) || button.contains(target)) return;
    close();
  });
  pageBtn.addEventListener("click", () => {
    if (!RESETTABLE.has(state.settingsPage)) return;
    close();
    if (!window.confirm(t("settings.confirmResetPage"))) return;
    resetCurrentPage();
  });
  allBtn.addEventListener("click", () => {
    close();
    if (!window.confirm(t("settings.confirmResetAll"))) return;
    Object.assign(settings, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)));
    applySettingsReset();
  });
}

export function initSettingsExtras() {
  initKeyboardPage();
  bindManageMenu("ui-style-manage", "ui-style-menu", ".settings-manage-wrap");
  bindResetMenu();
  for (const id of ["setting-auto-build", "setting-build-timeout", "setting-auto-show-log"]) {
    document.getElementById(id)?.addEventListener("change", updateSettingsFromControls);
  }
}
