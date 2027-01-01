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
import { $, aboutVersion, buildBtn, buildCloseBtn, buildPanel, buildRaw, buildResizer, docRootChoices, docRootSet, docRootUnset, docTabButton, docTabNew, docTabPopup, editorPane, fitWidthBtn, menuNew, menuOpen, menuSave, newFileBtn, openBtn, openPopup, openSettingsBtn, pageInput, pageNext, pagePrev, pdfPages, pluginCheckUpdatesBtn, pluginImportBtn, pluginOpenFolderBtn, pluginSettingsBackBtn, pluginTabButtons, pluginUpdateAllBtn, presentBtn, presentation, previewPane, profileChip, profileMenu, reloadPdfBtn, saveBtn, settingAutoBuild, settingAutoShowLog, settingBuildTimeout, settingFontFamily, settingFontSize, settingHighlightLine, settingLineHeight, settingLineWrap, settingLocale, settingPdfBg, settingPdfZoom, settingShowLineNumbers, settingTabSize, settingTheme, settingUiFont, settingUiStyle, settingUpdateChannel, settingZoom, settingsBackdrop, settingsCloseBtn, settingsDoneBtn, settingsNav, settingsResetBtn, settingsSearch, sidebar, sidebarResizer, splitResizer, syncForwardBtn, toggleBuildPanelBtn, toggleRawBtn, toggleSidebarBtn, toggleSymbolsBtn, uiStyleFolderBtn, uiStyleImportBtn, uiStyleRemoveBtn, updateCancelBtn, updateCheckBtn, updateCurrent, updateInstallBtn, updateReleaseBtn, welcomeOpenBtn, workspace, zoomInBtn, zoomOutBtn } from "./dom";
import { DEFAULT_SETTINGS, persistSettings, settings } from "./settings";
import { state } from "./state";
import type { AppUpdateProgress, BuildLineEvent, Tab, WatchStateEvent } from "./types";
import { setBuildState, setStatus } from "./ui";
import { view } from "./editor";
import { exitPresentation, presenter, startPresentation, viewer } from "./viewer";
import { adjustUiZoom, applyVisualSettings, attachResizer, setBuildPanelHeight, setSidebarWidth, setSplitRatio, setUiZoom } from "./layout";
import { applyUiStyle, importUiStyle, openUiStyleFolder, refreshUiThemes, removeUiStyle } from "./ui-theme";
import { refreshTrustedKeys, renderPluginPage } from "./plugins-render";
import { checkPluginUpdates, importPluginPackage, openPluginFolder, refreshPlugins, updateAllPlugins } from "./plugins-actions";
import { cancelAppUpdate, checkAppUpdate, installAppUpdate, openAboutLink, renderUpdatePane, showAboutView } from "./about";
import { applyLocale, closeSettings, openSettings, setSettingsPage, syncSettingsControls, updateSettingsFromControls, updateSettingsPageView } from "./settings-ui";
import { closeDocTabPopup, closeOpenPopup, newFile, openDocTabPopup, openFile, openPath, renderDocTabList, renderRecentMenu, renderRootChoices, save, updateTitle } from "./docs";
import { chooseProfile, closeProfileMenu, openProfileMenu, profileOptions, updateProfileChip } from "./profile";
import { hideBuildPanel, setDocumentOpen, setViewMode, showBuildPanel, switchTab, toggleSidebar, toggleSymbols, updateCursorPos } from "./sidebar";
import { build, cancelBuild, forwardSync, inverseSync, stopWatch } from "./build";
import { applyFormat } from "./format";
import { initWindow } from "./window";

export function initApp(): void {
  applyVisualSettings();
  initWindow();
  document
    .querySelectorAll<HTMLButtonElement>("#view-modes button")
    .forEach((btn) =>
      btn.addEventListener("click", () => setViewMode(btn.dataset.mode ?? "split")),
    );
  document
    .querySelectorAll<HTMLButtonElement>(".sidebar-tabs button[data-tab]")
    .forEach((btn) =>
      btn.addEventListener("click", () => switchTab(btn.dataset.tab as Tab)),
    );
  document
    .querySelectorAll<HTMLButtonElement>(".fmt")
    .forEach((btn) =>
      btn.addEventListener("click", () => applyFormat(btn.dataset.fmt ?? "")),
    );
  toggleSidebarBtn.addEventListener("click", toggleSidebar);
  toggleSymbolsBtn.addEventListener("click", toggleSymbols);
  toggleBuildPanelBtn.addEventListener("click", () => {
    if (buildPanel.hidden) showBuildPanel();
    else hideBuildPanel();
  });
  buildCloseBtn.addEventListener("click", hideBuildPanel);
  toggleRawBtn.addEventListener("click", () => {
    buildRaw.hidden = !buildRaw.hidden;
  });
  attachResizer(
    sidebarResizer,
    (event) => {
      const left = workspace.getBoundingClientRect().left;
      setSidebarWidth(event.clientX - left);
    },
    () => persistSettings(),
  );
  attachResizer(
    splitResizer,
    (event) => {
      const editorRect = editorPane.getBoundingClientRect();
      const previewRect = previewPane.getBoundingClientRect();
      const total = editorRect.width + previewRect.width;
      if (total > 0) setSplitRatio((event.clientX - editorRect.left) / total);
    },
    () => persistSettings(),
  );
  attachResizer(
    buildResizer,
    (event) => {
      const bottom = buildPanel.getBoundingClientRect().bottom;
      setBuildPanelHeight(bottom - event.clientY);
    },
    () => persistSettings(),
  );
  sidebarResizer.addEventListener("dblclick", () => {
    setSidebarWidth(DEFAULT_SETTINGS.sidebarWidth);
    persistSettings();
  });
  splitResizer.addEventListener("dblclick", () => {
    setSplitRatio(DEFAULT_SETTINGS.splitRatio);
    persistSettings();
  });
  buildResizer.addEventListener("dblclick", () => {
    setBuildPanelHeight(DEFAULT_SETTINGS.buildPanelHeight);
    persistSettings();
  });
  sidebarResizer.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setSidebarWidth(settings.sidebarWidth + (e.key === "ArrowRight" ? 16 : -16));
    persistSettings();
  });
  splitResizer.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setSplitRatio(settings.splitRatio + (e.key === "ArrowRight" ? 0.02 : -0.02));
    persistSettings();
  });
  buildResizer.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    setBuildPanelHeight(
      settings.buildPanelHeight + (e.key === "ArrowUp" ? 16 : -16),
    );
    persistSettings();
  });
  openBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const willShow = openPopup.hidden;
    openPopup.hidden = !willShow;
    openBtn.setAttribute("aria-expanded", String(willShow));
  });
  menuOpen.addEventListener("click", () => {
    closeOpenPopup();
    void openFile();
  });
  menuNew.addEventListener("click", () => {
    closeOpenPopup();
    void newFile();
  });
  menuSave.addEventListener("click", () => {
    closeOpenPopup();
    void save();
  });
  newFileBtn.addEventListener("click", () => void newFile());
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest(".hb-menu-wrap")) closeOpenPopup();
  });
  welcomeOpenBtn.addEventListener("click", () => void openFile());
  saveBtn.addEventListener("click", () => void save());
  buildBtn.addEventListener("click", () => {
    if (state.buildRunning) void cancelBuild();
    else if (state.watchRunning) void stopWatch();
    else void build();
  });
  syncForwardBtn.addEventListener("click", () => void forwardSync());
  pdfPages.addEventListener("click", (event) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    void inverseSync(event.clientX, event.clientY);
  });
  docTabButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (docTabPopup.hidden) openDocTabPopup();
    else closeDocTabPopup();
  });
  docTabNew.addEventListener("click", (event) => {
    event.stopPropagation();
    closeDocTabPopup();
    void newFile();
  });
  docRootSet.addEventListener("click", () => {
    renderRootChoices();
    docRootChoices.hidden = !docRootChoices.hidden;
  });
  docRootUnset.addEventListener("click", () => {
    state.rootPath = null;
    closeDocTabPopup();
    updateTitle();
    renderDocTabList();
    setStatus(t("tab.rootUnset"));
  });
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest("#doc-tabbar")) closeDocTabPopup();
  });
  $("#insert-link").addEventListener("click", () => applyFormat("link"));
  void listen<BuildLineEvent>("build-line", (event) => {
    if (!state.buildRunning && !state.watchRunning) return;
    state.liveLog += `${event.payload.line}\n`;
    buildRaw.textContent = state.liveLog;
  });
  void listen<WatchStateEvent>("watch-state", (event) => {
    const payload = event.payload;
    window.clearTimeout(state.watchSaveTimer);
    state.watchRunning = false;
    state.watchPath = null;
    state.buildRunning = false;
    buildBtn.disabled = !state.currentPath;
    buildBtn.textContent = t("app.build");
    setBuildState("");
    if (payload.error) {
      setStatus(t("status.watchFailed", { error: payload.error }));
    } else if (payload.cancelled) {
      setStatus(t("status.watchStopped"));
    } else {
      setStatus(t("status.watchEnded"));
    }
  });
  void listen<string>("artifact-changed", (event) => {
    const path = event.payload;
    if (path !== state.watchArtifact) return;
    void (async () => {
      const page = viewer.currentPage;
      try {
        const bytes = await invoke<number[]>("read_bytes", { path });
        await viewer.load(new Uint8Array(bytes));
        if (page > 1) await viewer.setPage(page);
        state.currentArtifact = path;
        setStatus(t("status.reloaded"));
      } catch (e) {
        setStatus(t("status.pdfFailed", { error: String(e) }));
      }
    })();
  });
  void listen("ui-themes-changed", () => {
    void refreshUiThemes(true);
  });
  pagePrev.addEventListener("click", () => void viewer.prevPage());
  pageNext.addEventListener("click", () => void viewer.nextPage());
  zoomOutBtn.addEventListener("click", () => void viewer.zoomOut());
  zoomInBtn.addEventListener("click", () => void viewer.zoomIn());
  fitWidthBtn.addEventListener("click", () => void viewer.fitWidth());
  presentBtn.addEventListener("click", () => void startPresentation());
  presentation.addEventListener("click", () => {
    if (state.presenting) void presenter.next();
  });
  window.addEventListener("resize", () => {
    if (state.presenting) void presenter.rerender();
  });
  reloadPdfBtn.addEventListener("click", () => void viewer.reload());
  pageInput.addEventListener("change", async () => {
    await viewer.setPage(Number(pageInput.value));
    pageInput.value = String(viewer.currentPage);
  });
  openSettingsBtn.addEventListener("click", openSettings);
  pluginImportBtn.addEventListener("click", () => void importPluginPackage());
  pluginOpenFolderBtn.addEventListener("click", () => void openPluginFolder());
  pluginCheckUpdatesBtn.addEventListener("click", () => void checkPluginUpdates());
  pluginUpdateAllBtn.addEventListener("click", () => void updateAllPlugins());
  pluginTabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.pluginTab;
      state.pluginTab = next === "updates" || next === "trust" ? next : "installed";
      state.pluginSettingsId = null;
      state.trustRenameKeyId = null;
      renderPluginPage();
      if (state.pluginTab === "trust") void refreshTrustedKeys();
    });
  });
  pluginSettingsBackBtn.addEventListener("click", () => {
    state.pluginSettingsId = null;
    renderPluginPage();
  });
  profileChip.addEventListener("click", (event) => {
    event.stopPropagation();
    if (profileMenu.hidden) openProfileMenu();
    else closeProfileMenu();
  });
  profileChip.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openProfileMenu();
    } else if (event.key === "Escape") {
      closeProfileMenu();
    }
  });
  profileMenu.addEventListener("click", (event) => {
    const option = (event.target as HTMLElement).closest<HTMLButtonElement>(".profile-option");
    if (!option) return;
    event.stopPropagation();
    chooseProfile(option.dataset.profile ?? "");
  });
  profileMenu.addEventListener("keydown", (event) => {
    const options = profileOptions();
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      closeProfileMenu();
      profileChip.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      options[(index + 1) % options.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      options[(index - 1 + options.length) % options.length]?.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (document.activeElement instanceof HTMLButtonElement) document.activeElement.click();
    } else if (event.key === "Tab") {
      closeProfileMenu();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest("#profile-wrap")) closeProfileMenu();
  });
  $("#about-open-update").addEventListener("click", () => showAboutView("update"));
  $("#about-update-back").addEventListener("click", () => showAboutView("home"));
  updateCheckBtn.addEventListener("click", () => void checkAppUpdate());
  updateInstallBtn.addEventListener("click", () => void installAppUpdate());
  updateCancelBtn.addEventListener("click", () => void cancelAppUpdate());
  updateReleaseBtn.addEventListener("click", async () => {
    if (!state.appUpdateStatus?.releaseUrl) return;
    try {
      await invoke("open_url", { url: state.appUpdateStatus.releaseUrl });
    } catch (e) {
      state.appUpdateError = t("about.openFailed", { error: String(e) });
      renderUpdatePane();
    }
  });
  void listen<AppUpdateProgress>("update-progress", (event) => {
    if (!state.appUpdateInstalling) return;
    state.appUpdateProgress = event.payload;
    renderUpdatePane();
  });
  $("#about-open-source").addEventListener("click", () =>
    void openAboutLink("https://github.com/koine-editor/koine"),
  );
  $("#about-open-plugins").addEventListener("click", () =>
    void openAboutLink("https://github.com/koine-editor/koine-plugins"),
  );
  $("#about-open-credits").addEventListener("click", () => showAboutView("credits"));
  $("#about-open-license").addEventListener("click", () => showAboutView("license"));
  $("#about-credits-back").addEventListener("click", () => showAboutView("home"));
  $("#about-license-back").addEventListener("click", () => showAboutView("home"));
  settingsCloseBtn.addEventListener("click", closeSettings);
  settingsDoneBtn.addEventListener("click", closeSettings);
  settingsBackdrop.addEventListener("click", (e) => {
    if (e.target === settingsBackdrop) closeSettings();
  });
  settingUiStyle.addEventListener("change", () => {
    settings.uiStyle = settingUiStyle.value;
    persistSettings();
    void applyUiStyle();
    syncSettingsControls();
  });
  uiStyleImportBtn.addEventListener("click", () => void importUiStyle());
  uiStyleFolderBtn.addEventListener("click", () => void openUiStyleFolder());
  uiStyleRemoveBtn.addEventListener("click", () => void removeUiStyle());
  for (const control of [
    settingTheme,
    settingLocale,
    settingUiFont,
    settingZoom,
    settingFontFamily,
    settingFontSize,
    settingLineHeight,
    settingTabSize,
    settingLineWrap,
    settingShowLineNumbers,
    settingHighlightLine,
    settingPdfZoom,
    settingPdfBg,
    settingAutoBuild,
    settingBuildTimeout,
    settingAutoShowLog,
    settingUpdateChannel,
  ]) {
    control.addEventListener("change", updateSettingsFromControls);
  }
  settingsNav.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
      "button[data-page]",
    );
    if (!btn) return;
    settingsSearch.value = "";
    setSettingsPage(btn.dataset.page ?? "appearance");
  });
  settingsSearch.addEventListener("input", () => updateSettingsPageView());
  settingsResetBtn.addEventListener("click", () => {
    Object.assign(settings, DEFAULT_SETTINGS);
    persistSettings();
    applyVisualSettings();
    applyLocale();
    syncSettingsControls();
    void applyUiStyle();
  });
  window.addEventListener("keydown", (e) => {
    if (state.presenting) {
      const key = e.key;
      if (key === "Escape") {
        e.preventDefault();
        void exitPresentation();
        return;
      }
      if (
        key === "ArrowRight" ||
        key === "ArrowDown" ||
        key === "PageDown" ||
        key === " " ||
        key === "Enter"
      ) {
        e.preventDefault();
        void presenter.next();
        return;
      }
      if (
        key === "ArrowLeft" ||
        key === "ArrowUp" ||
        key === "PageUp" ||
        key === "Backspace"
      ) {
        e.preventDefault();
        void presenter.prev();
        return;
      }
      if (key === "Home") {
        e.preventDefault();
        void presenter.first();
        return;
      }
      if (key === "End") {
        e.preventDefault();
        void presenter.last();
        return;
      }
      if (key === "b" || key === "B" || key === ".") {
        e.preventDefault();
        presenter.toggleBlank();
        return;
      }
      return;
    }
    if (e.key === "F5") {
      e.preventDefault();
      void startPresentation();
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "=" || e.key === "+")) {
      e.preventDefault();
      adjustUiZoom(10);
      return;
    }
    if (mod && (e.key === "-" || e.key === "_")) {
      e.preventDefault();
      adjustUiZoom(-10);
      return;
    }
    if (mod && e.key === "0") {
      e.preventDefault();
      setUiZoom(DEFAULT_SETTINGS.zoom);
      return;
    }
    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
    } else if (mod && e.key.toLowerCase() === "b") {
      e.preventDefault();
      void build();
    } else if (e.key === "Escape" && !settingsBackdrop.hidden) {
      e.preventDefault();
      closeSettings();
    } else if (e.key === "F2") {
      e.preventDefault();
      toggleSidebar();
    } else if (e.key === "F3") {
      e.preventDefault();
      toggleSymbols();
    }
  });
  updateTitle();
  updateProfileChip();
  updateCursorPos();
  setDocumentOpen(false);
  switchTab("outline");
  enhanceSelects();
  applyLocale();
  renderRecentMenu();
  void refreshUiThemes();
  void invoke<string>("app_version")
    .then((version) => {
      if (version) {
        aboutVersion.textContent = version;
        updateCurrent.textContent = version;
      }
    })
    .catch(() => {});
  void (async () => {
    await refreshPlugins(false);
    try {
      const path = await invoke<string | null>("initial_file");
      if (path) await openPath(path);
    } catch (e) {
      setStatus(t("status.initFailed", { error: String(e) }));
    }
  })();
}
