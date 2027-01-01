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
import { applyTranslations, resolveLocale, setLocale, t, type LocaleSetting } from "../i18n";
import { ABOUT_LICENSE, CREDIT_GROUPS } from "../about";
import { completionResult, syntaxExtension, type PluginSyntax } from "../syntax";
import { $, aboutUpdate, buildSummary, settingAutoBuild, settingAutoShowLog, settingBuildTimeout, settingCursorWidth, settingFontFamily, settingFontSize, settingHighlightLine, settingLineHeight, settingLineWrap, settingLocale, settingPdfBg, settingPdfZoom, settingShowLineNumbers, settingStartup, settingTabSize, settingTheme, settingUiFont, settingUiFontSize, settingUiStyle, settingUpdateChannel, settingDownloadRules, settingsBackdrop, settingsCloseBtn, settingsEmpty, settingsNav, settingsPageTitle, settingsPages, settingsSearch, uiStyleRemoveBtn } from "./dom";
import { DEFAULT_SETTINGS, clampFloat, clampNumber, persistSettings, settings } from "./settings";
import { state } from "./state";
import type { AutoShowLog, PdfBg } from "./types";
import { applyVisualSettings, renderAccentSwatches, updateAccentSelection } from "./layout";
import { renderUiThemeOptions } from "./ui-theme";
import { renderDocumentThemeOptions, syncDocumentThemeControls } from "./document-theme";
import { refreshTrustedKeys, renderPluginPage, showPluginMessage } from "./plugins-render";
import { refreshPlugins } from "./plugins-actions";
import { checkAppUpdate, renderAboutCredits, renderUpdatePane, showAboutView } from "./about";
import { renderDocTabList, renderRecentMenu, updateTitle } from "./docs";
import { renderProfileOptions, updateProfileChip } from "./profile";
import { clearLog, renderLog, renderSymbols, runAnalysis, updateCursorPos } from "./sidebar";
import { build } from "./build";

export const SETTINGS_PAGE_TITLES: Record<string, string> = {
  appearance: "settings.appearance",
  editor: "settings.groupEditor",
  preview: "settings.preview",
  build: "settings.groupBuild",
  network: "settings.network",
  plugins: "settings.plugins",
  developer: "settings.developer",
  about: "settings.about",
};

export function updateSettingsPageTitle() {
  settingsPageTitle.textContent = t(
    SETTINGS_PAGE_TITLES[state.settingsPage] ?? "settings.appearance",
  );
}

export function updateSettingsPageView() {
  const query = settingsSearch.value.trim().toLowerCase();
  if (!query) {
    settingsPages.forEach((page) => {
      page.hidden = page.dataset.page !== state.settingsPage;
      page.querySelectorAll<HTMLElement>(".setting-row").forEach((row) => {
        row.hidden = false;
      });
      page.querySelectorAll<HTMLElement>(".settings-card").forEach((card) => {
        card.hidden = false;
      });
      page
        .querySelectorAll<HTMLElement>(".settings-section-title")
        .forEach((el) => {
          el.hidden = false;
        });
    });
    settingsEmpty.hidden = true;
    return;
  }
  let any = false;
  settingsPages.forEach((page) => {
    if (page.dataset.page === "about") {
      const matched =
        (page.textContent ?? "").toLowerCase().includes(query) ||
        t("settings.about").toLowerCase().includes(query);
      page.hidden = !matched;
      if (matched) any = true;
      return;
    }
    if (page.dataset.page === "plugins") {
      const matched =
        state.plugins.some((plugin) =>
          `${plugin.name} ${plugin.id} ${plugin.description} ${plugin.settings
            .map((setting) => `${setting.label} ${setting.key} ${setting.help}`)
            .join(" ")}`
            .toLowerCase()
            .includes(query),
        ) || t("settings.plugins").toLowerCase().includes(query);
      page.hidden = !matched;
      page.querySelectorAll<HTMLElement>(".setting-row").forEach((row) => {
        row.hidden = false;
      });
      if (matched) any = true;
      return;
    }
    let pageHas = false;
    page.querySelectorAll<HTMLElement>(".setting-row").forEach((row) => {
      const match = (row.textContent ?? "").toLowerCase().includes(query);
      row.hidden = !match;
      if (match) {
        pageHas = true;
        any = true;
      }
    });
    page.querySelectorAll<HTMLElement>(".settings-card").forEach((card) => {
      const visible = Array.from(
        card.querySelectorAll<HTMLElement>(".setting-row"),
      ).some((row) => !row.hidden);
      card.hidden = !visible;
    });
    page
      .querySelectorAll<HTMLElement>(".settings-section-title")
      .forEach((el) => {
        el.hidden = true;
      });
    page.hidden = !pageHas;
  });
  settingsEmpty.hidden = any;
}

export function setSettingsPage(page: string) {
  state.settingsPage = page;
  if (page === "about") showAboutView("home");
  settingsNav
    .querySelectorAll<HTMLButtonElement>("button[data-page]")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.page === page));
  updateSettingsPageTitle();
  updateSettingsPageView();
  if (page === "plugins") {
    renderPluginPage();
    void refreshTrustedKeys();
  }
}

export function syncSettingsControls() {
  settingTheme.value = settings.theme;
  settingLocale.value = settings.locale;
  settingStartup.value = settings.startup;
  settingUiFont.value = settings.uiFontFamily;
  settingUiFontSize.value = String(settings.uiFontSize);
  settingUiStyle.value = settings.uiStyle;
  settingFontFamily.value = settings.fontFamily;
  settingFontSize.value = String(settings.fontSize);
  settingCursorWidth.value = String(settings.cursorWidth);
  settingLineHeight.value = String(settings.lineHeight);
  settingTabSize.value = String(settings.tabSize);
  settingLineWrap.checked = settings.lineWrap;
  settingShowLineNumbers.checked = settings.showLineNumbers;
  settingHighlightLine.checked = settings.highlightCurrentLine;
  settingPdfZoom.value = String(settings.pdfZoom);
  settingPdfBg.value = settings.pdfBackground;
  settingAutoBuild.checked = settings.autoBuildOnSave;
  settingBuildTimeout.value = String(settings.buildTimeout);
  settingAutoShowLog.value = settings.autoShowLog;
  settingUpdateChannel.value = settings.updateChannel;
  settingDownloadRules.value = settings.downloadRules;
  uiStyleRemoveBtn.hidden =
    !settings.uiStyle || !state.uiThemes.some((theme) => theme.id === settings.uiStyle);
  updateAccentSelection();
  syncDocumentThemeControls();
  refreshSelects();
}

export function openSettings() {
  settingsSearch.value = "";
  showPluginMessage("");
  state.pluginTab = "installed";
  state.pluginSettingsId = null;
  state.trustRenameKeyId = null;
  syncSettingsControls();
  renderPluginPage();
  setSettingsPage(state.settingsPage);
  settingsBackdrop.hidden = false;
  settingsCloseBtn.focus();
  if (state.settingsPage === "plugins") void refreshPlugins();
}

export function closeSettings() {
  settingsBackdrop.hidden = true;
}

export function updateSettingsFromControls() {
  settings.theme =
    settingTheme.value === "light" || settingTheme.value === "dark"
      ? settingTheme.value
      : "system";
  const nextLocale: LocaleSetting =
    settingLocale.value === "system" || settingLocale.value === "en"
      ? settingLocale.value
      : "zh-CN";
  const localeChanged = nextLocale !== settings.locale;
  settings.locale = nextLocale;
  settings.startup = settingStartup.value === "last" ? "last" : "none";
  settings.uiFontFamily = settingUiFont.value;
  settings.fontFamily = settingFontFamily.value;
  settings.fontSize = clampNumber(settingFontSize.value, 10, 24, DEFAULT_SETTINGS.fontSize);
  settings.uiFontSize = clampNumber(settingUiFontSize.value, 10, 20, DEFAULT_SETTINGS.uiFontSize);
  settings.cursorWidth = clampNumber(settingCursorWidth.value, 1, 4, DEFAULT_SETTINGS.cursorWidth);
  settings.lineHeight = clampFloat(
    settingLineHeight.value,
    1.2,
    2.2,
    DEFAULT_SETTINGS.lineHeight,
  );
  settings.tabSize = clampNumber(settingTabSize.value, 2, 8, DEFAULT_SETTINGS.tabSize);
  settings.lineWrap = settingLineWrap.checked;
  settings.showLineNumbers = settingShowLineNumbers.checked;
  settings.highlightCurrentLine = settingHighlightLine.checked;
  settings.pdfZoom = clampNumber(settingPdfZoom.value, 40, 400, DEFAULT_SETTINGS.pdfZoom);
  settings.pdfBackground = (
    ["theme", "dark", "black", "light", "white"].includes(settingPdfBg.value)
      ? settingPdfBg.value
      : "theme"
  ) as PdfBg;
  settings.autoShowLog = (
    ["always", "problems", "never"].includes(settingAutoShowLog.value)
      ? settingAutoShowLog.value
      : "always"
  ) as AutoShowLog;
  settings.autoBuildOnSave = settingAutoBuild.checked;
  const nextUpdateChannel: "stable" | "unstable" =
    settingUpdateChannel.value === "unstable" ? "unstable" : "stable";
  const updateChannelChanged = nextUpdateChannel !== settings.updateChannel;
  settings.updateChannel = nextUpdateChannel;
  settings.downloadRules = settingDownloadRules.value.slice(0, 16000);
  settings.buildTimeout = clampNumber(
    settingBuildTimeout.value,
    10,
    3600,
    DEFAULT_SETTINGS.buildTimeout,
  );
  persistSettings();
  applyVisualSettings();
  if (localeChanged) applyLocale();
  syncSettingsControls();
  if (updateChannelChanged) {
    state.appUpdateStatus = null;
    state.appUpdateError = "";
    if (!aboutUpdate.hidden) void checkAppUpdate();
  }
}

export function applyLocale() {
  setLocale(resolveLocale(settings.locale));
  applyTranslations();
  updateTitle();
  renderProfileOptions();
  updateProfileChip();
  updateCursorPos();
  runAnalysis();
  updateSettingsPageTitle();
  renderAccentSwatches();
  renderUiThemeOptions();
  renderDocumentThemeOptions();
  syncDocumentThemeControls();
  renderSymbols();
  renderDocTabList();
  renderRecentMenu();
  renderAboutCredits();
  renderUpdatePane();
  refreshSelects();
  if (state.buildSummaryState) {
    buildSummary.textContent = t(state.buildSummaryState.key, state.buildSummaryState.vars);
  }
  if (state.lastLog) renderLog(state.lastLog.entries, state.lastLog.raw);
  else clearLog();
  if (state.plugins.length > 0) {
    if (!settingsBackdrop.hidden && state.settingsPage === "plugins") void refreshPlugins(true);
    else void refreshPlugins(false, true);
  }
  if (!settingsBackdrop.hidden && state.settingsPage === "plugins") renderPluginPage();
}
