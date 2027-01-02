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
import { $, aboutVersion, buildBtn, buildCloseBtn, buildPanel, buildRaw, buildResizer, docRootChoices, docRootSet, docRootUnset, docTabButton, docTabNew, docTabPopup, editorPane, fitWidthBtn, menuNew, menuOpen, menuSave, newFileBtn, openBtn, openPopup, openSettingsBtn, pageInput, pageNext, pagePrev, pdfPages, pluginCheckUpdatesBtn, pluginImportBtn, pluginOpenFolderBtn, pluginSettingsBackBtn, pluginTabButtons, pluginUpdateAllBtn, presentBtn, presentation, previewPane, profileChip, profileMenu, reloadPdfBtn, saveBtn, settingCursorWidth, settingFontFamily, settingFontSize, settingHighlightLine, settingLineHeight, settingLineWrap, settingLocale, settingPdfBg, settingPdfZoom, settingTextBg, settingTextZoom, settingHtmlBg, settingHtmlZoom, settingShowLineNumbers, settingStartup, settingTabSize, settingTheme, settingUiFont, settingUiFontSize, settingUiStyle, settingUpdateChannel, settingDownloadRules, settingsBackdrop, settingsCloseBtn, settingsDoneBtn, settingsNav, settingsResetBtn, settingsSearch, sidebar, sidebarResizer, splitResizer, syncForwardBtn, toggleBuildPanelBtn, toggleRawBtn, toggleSidebarBtn, toggleSymbolsBtn, uiStyleFolderBtn, uiStyleImportBtn, uiStyleRemoveBtn, updateCancelBtn, updateCheckBtn, updateCurrent, updateInstallBtn, updateReleaseBtn, welcomeOpenBtn, workspace, zoomInBtn, zoomOutBtn } from "./dom";
import { DEFAULT_SETTINGS, persistSettings, settings } from "./settings";
import { startupFile } from "./storage";
import { state } from "./state";
import type { AppUpdateProgress, BuildLineEvent, Tab, WatchStateEvent } from "./types";
import { setBuildState, setStatus } from "./ui";
import { view } from "./editor";
import { exitPresentation, presenter, startPresentation, viewer } from "./viewer";
import { adjustUiFontSize, applyVisualSettings, attachResizer, BUILD_PANEL_MIN_HEIGHT, SIDEBAR_MIN_WIDTH, setBuildPanelHeight, setSidebarWidth, setSplitRatio, setUiFontSize } from "./layout";
import { shouldCollapseResize } from "./resize";
import { applyUiStyle, importUiStyle, openUiStyleFolder, refreshUiThemes, removeUiStyle } from "./ui-theme";
import { applyDocumentOverrides, applyDocumentStyle, initDocumentThemeSettings, refreshDocumentThemes, syncDocumentThemeControls } from "./document-theme";
import { refreshTrustedKeys, renderPluginPage } from "./plugins-render";
import { checkPluginUpdates, importPluginPackage, openPluginFolder, refreshPlugins, updateAllPlugins } from "./plugins-actions";
import { cancelAppUpdate, checkAppUpdate, installAppUpdate, openAboutLink, renderUpdatePane, showAboutView } from "./about";
import { applyLocale, closeSettings, openSettings, setSettingsPage, syncSettingsControls, updateSettingsFromControls, updateSettingsPageView } from "./settings-ui";
import { closeDocTabPopup, closeOpenPopup, newFile, openDocTabPopup, openFile, openPath, renderDocTabList, renderRecentMenu, renderRootChoices, save, switchDoc, updateTitle } from "./docs";
import { chooseProfile, closeProfileMenu, openProfileMenu, profileOptions, updateProfileChip } from "./profile";
import { hideBuildPanel, setDocumentOpen, setViewMode, showBuildPanel, switchTab, toggleRawOutput, toggleSidebar, toggleSymbols, updateCursorPos } from "./sidebar";
import { build, cancelBuild, forwardSync, inverseSync, stopWatch } from "./build";
import { applyFormat } from "./format";
import { initWindow } from "./window";
import { handleArtifactChanged, reloadActivePreview } from "./previews";
import { initOnboarding, maybeStartOnboarding, openOnboarding } from "./onboarding";
import { setFilesOpenHandler } from "./files-panel";
import { initDevBridge } from "./dev-bridge";
import { initDeveloperSettings } from "./developer";
import { initPluginPanel, togglePluginPanel } from "./plugin-panel";
import { syncToolPaths } from "./tool-paths";
export function initApp(): void {
  applyVisualSettings();
  void syncToolPaths();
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
  toggleRawBtn.addEventListener("click", toggleRawOutput);
  let previousSidebarWidth = settings.sidebarWidth;
  attachResizer(
    sidebarResizer,
    (event) => {
      const left = workspace.getBoundingClientRect().left;
      setSidebarWidth(event.clientX - left);
    },
    () => persistSettings(),
    {
      armClass: "sidebar-collapse-armed",
      capture: () => {
        previousSidebarWidth = settings.sidebarWidth;
      },
      isArmed: (event) => {
        const left = workspace.getBoundingClientRect().left;
        return shouldCollapseResize(
          event.clientX - left,
          SIDEBAR_MIN_WIDTH,
          state.sidebarVisible,
        );
      },
      restore: () => setSidebarWidth(previousSidebarWidth),
      collapse: () => {
        if (state.sidebarVisible) toggleSidebar();
      },
    },
  );
  let previousSplitRatio = settings.splitRatio;
  const splitMetrics = (event: PointerEvent) => {
    const editorRect = editorPane.getBoundingClientRect();
    const previewRect = previewPane.getBoundingClientRect();
    const total = editorRect.width + previewRect.width;
    const rawEditor = event.clientX - editorRect.left;
    return { total, rawEditor, rawPreview: total - rawEditor };
  };
  attachResizer(
    splitResizer,
    (event) => {
      const { total, rawEditor } = splitMetrics(event);
      if (total <= 0) return;
      const minEditor = total * 0.2;
      const previewMin = Math.min(viewer.minPaneWidth(), total * 0.8);
      const maxEditor = Math.max(minEditor, total - previewMin);
      const editorWidth = Math.min(Math.max(rawEditor, minEditor), maxEditor);
      setSplitRatio(editorWidth / total);
    },
    () => persistSettings(),
    {
      armClass: "preview-collapse-armed",
      capture: () => {
        previousSplitRatio = settings.splitRatio;
      },
      isArmed: (event) => {
        if (workspace.dataset.mode !== "split") return false;
        const { total, rawPreview } = splitMetrics(event);
        if (total <= 0) return false;
        return shouldCollapseResize(rawPreview, viewer.minPaneWidth(), true);
      },
      restore: () => setSplitRatio(previousSplitRatio),
      collapse: () => setViewMode("edit"),
    },
  );
  let previousBuildPanelHeight = settings.buildPanelHeight;
  attachResizer(
    buildResizer,
    (event) => {
      const bottom = buildPanel.getBoundingClientRect().bottom;
      setBuildPanelHeight(bottom - event.clientY);
    },
    () => persistSettings(),
    {
      armClass: "build-collapse-armed",
      capture: () => {
        previousBuildPanelHeight = settings.buildPanelHeight;
      },
      isArmed: (event) => {
        const bottom = buildPanel.getBoundingClientRect().bottom;
        return shouldCollapseResize(
          bottom - event.clientY,
          BUILD_PANEL_MIN_HEIGHT,
          !buildPanel.hidden,
        );
      },
      restore: () => setBuildPanelHeight(previousBuildPanelHeight),
      collapse: () => hideBuildPanel(),
    },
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
    if (state.buildRunning) return;
    handleArtifactChanged(event.payload);
    setStatus(t("status.reloaded"));
  });
  void listen("ui-themes-changed", () => {
    void refreshUiThemes(true);
  });
  void listen("document-themes-changed", () => {
    void refreshDocumentThemes(true);
  });
  void listen("plugins-changed", () => {
    void refreshPlugins();
  });
  pagePrev.addEventListener("click", () => void viewer.prevPage());
  pageNext.addEventListener("click", () => void viewer.nextPage());
  zoomOutBtn.addEventListener("click", () => void viewer.zoomOut());
  zoomInBtn.addEventListener("click", () => void viewer.zoomIn());
  fitWidthBtn.addEventListener("click", () => void viewer.fitWidth());
  presentBtn.addEventListener("click", () => void startPresentation());
  presentation.addEventListener("click", () => {
    if (!state.presenting) return;
    if (presenter.isEnded) void exitPresentation().then(() => view.focus());
    else void presenter.next();
  });
  window.addEventListener("resize", () => {
    if (state.presenting) void presenter.rerender();
  });
  reloadPdfBtn.addEventListener("click", () => void reloadActivePreview());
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
      state.pluginTab = next === "updates" || next === "trust" || next === "tools" ? next : "installed";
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
  $("#about-open-onboarding").addEventListener("click", () => {
    closeSettings();
    void openOnboarding(true);
  });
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
  settingDownloadRules.addEventListener("input", () => {
    settings.downloadRules = settingDownloadRules.value.slice(0, 16000);
    persistSettings();
  });
  for (const control of [
    settingTheme,
    settingLocale,
    settingStartup,
    settingUiFont,
    settingUiFontSize,
    settingFontFamily,
    settingFontSize,
    settingCursorWidth,
    settingLineHeight,
    settingTabSize,
    settingLineWrap,
    settingShowLineNumbers,
    settingHighlightLine,
    settingPdfZoom, settingTextZoom, settingHtmlZoom,
    settingPdfBg, settingTextBg, settingHtmlBg,
    settingUpdateChannel,
    settingDownloadRules,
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
    Object.assign(settings, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)));
    persistSettings();
    applyVisualSettings();
    applyLocale();
    syncSettingsControls();
    void syncToolPaths();
    void applyUiStyle();
    void applyDocumentStyle(true);
    applyDocumentOverrides();
    syncDocumentThemeControls();
  });
  window.addEventListener("keydown", (e) => {
    if (state.presenting) {
      const key = e.key;
      if (key === "Escape") {
        e.preventDefault();
        void exitPresentation().then(() => view.focus());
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
      e.preventDefault();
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
      adjustUiFontSize(1);
      return;
    }
    if (mod && (e.key === "-" || e.key === "_")) {
      e.preventDefault();
      adjustUiFontSize(-1);
      return;
    }
    if (mod && e.key === "0") {
      e.preventDefault();
      setUiFontSize(DEFAULT_SETTINGS.uiFontSize);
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
    } else if (e.key === "F4") {
      e.preventDefault();
      togglePluginPanel();
    }
  });
  document.addEventListener("koine-open-plugin-settings", (event) => {
    const pluginId = (event as CustomEvent<{ pluginId?: string }>).detail?.pluginId;
    openSettings();
    setSettingsPage("plugins");
    if (pluginId) {
      state.pluginSettingsId = pluginId;
      renderPluginPage();
    }
  });
  void listen<{ pluginId: string }>("plugin-settings-changed", () => {
    void refreshPlugins(false, false);
  });
  updateTitle();
  updateProfileChip();
  updateCursorPos();
  setDocumentOpen(false);
  switchTab("outline");
  enhanceSelects();
  initDocumentThemeSettings();
  initDeveloperSettings();
  initPluginPanel();
  void initDevBridge();
  applyLocale();
  setFilesOpenHandler((path) => void switchDoc(path));
  initOnboarding();
  renderRecentMenu();
  void refreshUiThemes();
  void refreshDocumentThemes();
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
      const target = startupFile(path, settings.startup, state.recentFiles);
      if (target) await openPath(target);
    } catch (e) {
      setStatus(t("status.initFailed", { error: String(e) }));
    }
    await maybeStartOnboarding();
  })();
}
