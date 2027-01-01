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
import { $, aboutCredits, aboutCreditsList, aboutError, aboutHome, aboutLicense, aboutLicenseText, aboutUpdate, aboutVersion, settingsScroll, updateAvailable, updateAvailableTitle, updateBlocker, updateCancelBtn, updateCheckBtn, updateCurrent, updateDevCommand, updateError, updateInstallBtn, updateKind, updateLatest, updateMessage, updateMethod, updateNotes, updateProgress, updateProgressBar, updateProgressLabel, updateProgressSize, updateProgressTrack, updateReleaseBtn } from "./dom";
import { settings } from "./settings";
import { state } from "./state";
import type { AppUpdateInstallResult, AppUpdateStatus } from "./types";
import { setStatus } from "./ui";
import { view } from "./editor";
import { saveTab } from "./docs";
import { build } from "./build";

export function renderAboutCredits() {
  aboutLicenseText.textContent = ABOUT_LICENSE;
  aboutCreditsList.replaceChildren();
  for (const group of CREDIT_GROUPS) {
    const section = document.createElement("section");
    section.className = "about-credit-group";
    const title = document.createElement("h4");
    title.className = "about-credit-group-title";
    title.textContent = t(group.titleKey);
    section.appendChild(title);
    const list = document.createElement("div");
    list.className = "about-credit-list";
    for (const item of group.items) {
      const row = document.createElement("div");
      row.className = "about-credit-item";
      const head = document.createElement("div");
      head.className = "about-credit-head";
      const name = document.createElement("button");
      name.type = "button";
      name.className = "about-credit-name";
      name.title = item.url;
      name.textContent = item.name;
      name.addEventListener("click", () => void openAboutLink(item.url));
      head.appendChild(name);
      const license = document.createElement("span");
      license.className = "about-credit-license";
      license.textContent = item.license;
      head.appendChild(license);
      const purpose = document.createElement("div");
      purpose.className = "about-credit-purpose";
      purpose.textContent = t(item.purposeKey);
      row.append(head, purpose);
      list.appendChild(row);
    }
    section.appendChild(list);
    aboutCreditsList.appendChild(section);
  }
}

export async function openAboutLink(url: string) {
  aboutError.hidden = true;
  aboutError.textContent = "";
  try {
    await invoke("open_url", { url });
  } catch (e) {
    aboutError.textContent = t("about.openFailed", { error: String(e) });
    aboutError.hidden = false;
  }
}

export function showAboutView(view: "home" | "update" | "credits" | "license") {
  aboutHome.hidden = view !== "home";
  aboutUpdate.hidden = view !== "update";
  aboutCredits.hidden = view !== "credits";
  aboutLicense.hidden = view !== "license";
  if (view === "home") {
    aboutError.hidden = true;
    aboutError.textContent = "";
  }
  if (view === "update") {
    renderUpdatePane();
    if (!state.appUpdateInstalling) void checkAppUpdate();
  }
  settingsScroll.scrollTop = 0;
}

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const level = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  const amount = value / 1024 ** level;
  return `${amount >= 10 || level === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[level]}`;
}

export function renderUpdatePane() {
  const status = state.appUpdateStatus;
  const current = status?.currentVersion || aboutVersion.textContent || "";
  updateCurrent.textContent = current || "\u2014";
  updateLatest.textContent = status?.latestVersion || "\u2014";
  updateKind.textContent = status ? t(`update.kind.${status.packageKind}`) : "\u2014";
  updateMethod.textContent = status
    ? status.packageKind === "dev"
      ? t("update.method.dev")
      : t(`update.method.${status.packageKind}`)
    : "\u2014";
  const showAvailable = !!status?.available;
  updateAvailable.hidden = !showAvailable;
  if (status && showAvailable) {
    updateAvailableTitle.textContent = t("update.available", { version: status.latestVersion });
    const notes = status.notes.trim();
    updateNotes.textContent = notes;
    updateNotes.hidden = !notes;
  }
  let blocker = "";
  let devCommand = "";
  if (status && !state.appUpdateChecking) {
    if (!status.available) {
      blocker = t("update.upToDate");
    } else if (!status.canInstall) {
      if (status.installBlocker === "dev-build") {
        blocker = t("update.blockerDev");
        devCommand = status.installCommand;
      } else if (status.installBlocker === "move-to-applications") {
        blocker = t("update.blockerMove");
      } else {
        blocker = t("update.blockerMissing");
      }
    }
  }
  updateBlocker.hidden = !blocker;
  updateBlocker.textContent = blocker;
  updateDevCommand.hidden = !devCommand;
  updateDevCommand.textContent = devCommand;
  updateMessage.hidden = !state.appUpdateMessage;
  updateMessage.textContent = state.appUpdateMessage;
  updateError.hidden = !state.appUpdateError;
  updateError.textContent = state.appUpdateError;

  updateCheckBtn.textContent = state.appUpdateChecking
    ? t("update.checking")
    : status
      ? t("update.checkAgain")
      : t("update.check");
  updateCheckBtn.disabled = state.appUpdateChecking || state.appUpdateInstalling;
  updateInstallBtn.hidden = !(status?.available && status.canInstall);
  updateInstallBtn.disabled = state.appUpdateInstalling;
  updateInstallBtn.textContent = state.appUpdateInstalling
    ? t("update.downloading")
    : t("update.install");
  updateCancelBtn.hidden = !(
    state.appUpdateInstalling && state.appUpdateProgress?.phase !== "installing"
  );
  updateCancelBtn.disabled = state.appUpdateCanceling;
  updateCancelBtn.textContent = state.appUpdateCanceling
    ? t("update.canceling")
    : t("update.cancel");
  updateReleaseBtn.hidden = !status?.releaseUrl;

  updateProgress.hidden = !state.appUpdateInstalling;
  if (state.appUpdateInstalling) {
    const progress = state.appUpdateProgress;
    const percent =
      progress?.total && progress.total > 0
        ? Math.min(100, Math.max(0, Math.round((progress.downloaded / progress.total) * 100)))
        : null;
    updateProgressTrack.classList.toggle("indeterminate", percent === null);
    updateProgressBar.style.width =
      progress?.phase === "installing" ? "100%" : percent !== null ? `${percent}%` : "";
    updateProgressLabel.textContent =
      progress?.phase === "installing"
        ? t("update.installing")
        : percent !== null
          ? t("update.downloadingPercent", { percent })
          : progress
            ? t("update.downloading")
            : t("update.preparing");
    updateProgressSize.textContent =
      progress && progress.phase !== "installing" && percent !== null && progress.total
        ? `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`
        : "";
  }
}

export async function checkAppUpdate() {
  if (state.appUpdateChecking || state.appUpdateInstalling) return;
  state.appUpdateChecking = true;
  state.appUpdateError = "";
  state.appUpdateMessage = "";
  renderUpdatePane();
  try {
    state.appUpdateStatus = await invoke<AppUpdateStatus>("update_check", {
      channel: settings.updateChannel,
      rules: settings.downloadRules,
    });
  } catch (e) {
    state.appUpdateStatus = null;
    state.appUpdateError = t("update.failed", { error: String(e) });
  } finally {
    state.appUpdateChecking = false;
    renderUpdatePane();
  }
}

export async function installAppUpdate() {
  if (!state.appUpdateStatus?.canInstall || state.appUpdateInstalling) return;
  for (const tab of state.docTabs) {
    if (tab.dirty && !(await saveTab(tab.path))) return;
  }
  state.appUpdateInstalling = true;
  state.appUpdateCanceling = false;
  state.appUpdateProgress = null;
  state.appUpdateError = "";
  state.appUpdateMessage = "";
  renderUpdatePane();
  try {
    const result = await invoke<AppUpdateInstallResult>("update_install", {
      channel: settings.updateChannel,
      rules: settings.downloadRules,
    });
    state.appUpdateInstalling = false;
    state.appUpdateMessage = t("update.installed");
    renderUpdatePane();
    if (result.restartRequired) {
      setStatus(t("status.updateRestart"));
      window.setTimeout(() => {
        void invoke("app_quit").catch(() => {});
      }, 350);
    }
  } catch (e) {
    const wasCanceling = state.appUpdateCanceling;
    state.appUpdateInstalling = false;
    state.appUpdateCanceling = false;
    state.appUpdateProgress = null;
    if (wasCanceling) state.appUpdateMessage = t("update.canceled");
    else state.appUpdateError = t("update.failed", { error: String(e) });
    renderUpdatePane();
  }
}

export async function cancelAppUpdate() {
  if (!state.appUpdateInstalling || state.appUpdateCanceling) return;
  state.appUpdateCanceling = true;
  state.appUpdateError = "";
  renderUpdatePane();
  try {
    await invoke("update_cancel");
  } catch (e) {
    state.appUpdateCanceling = false;
    state.appUpdateError = t("update.failed", { error: String(e) });
    renderUpdatePane();
  }
}
