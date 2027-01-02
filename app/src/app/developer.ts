import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import { aboutVersion, settingsNav, settingsPages, settingsScroll, settingsBackdrop } from "./dom";
import { setSettingsPage } from "./settings-ui";
import { persistSettings, settings } from "./settings";
import { applyVisualSettings } from "./layout";
import { setStatus } from "./ui";

interface BridgeStatus {
  running: boolean;
  port: number;
  whitelist: string[];
  sessions: number;
  passwordSet: boolean;
  developerMode: boolean;
}

const WARNINGS = [
  "devBridge.warning1",
  "devBridge.warning2",
  "devBridge.warning3",
  "devBridge.warning4",
  "devBridge.warning5",
];

let status: BridgeStatus | null = null;
let dialogOpen = false;
let phase: "warning" | "form" = "warning";
let warningStep = 0;
let target = 0;
let busy = false;
let versionClicks = 0;
let versionTimer: number | undefined;

let page: HTMLDivElement;
let navButton: HTMLButtonElement;
let stateText: HTMLElement;
let metaText: HTMLElement;
let enableButton: HTMLButtonElement;
let disableButton: HTMLButtonElement;
let revokeButton: HTMLButtonElement;
let leaveButton: HTMLButtonElement;
let dialog: HTMLDivElement;
let dialogTitle: HTMLElement;
let warningPhase: HTMLDivElement;
let formPhase: HTMLDivElement;
let warningText: HTMLElement;
let keypad: HTMLDivElement;
let instruction: HTMLElement;
let progress: HTMLDivElement;
let passwordInput: HTMLInputElement;
let portInput: HTMLInputElement;
let whitelistInput: HTMLTextAreaElement;
let formError: HTMLElement;
let confirmButton: HTMLButtonElement;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function localized(key: string): HTMLElement {
  const node = el("span");
  node.dataset.i18n = key;
  node.textContent = t(key);
  return node;
}

function button(id: string, key: string, className = "small-btn"): HTMLButtonElement {
  const node = el("button", className);
  node.type = "button";
  node.id = id;
  node.dataset.i18n = key;
  node.textContent = t(key);
  return node;
}

function setupPage() {
  navButton = document.querySelector<HTMLButtonElement>("#settings-nav-developer")!;
  page = el("div", "settings-page") as HTMLDivElement;
  page.dataset.page = "developer";
  page.hidden = true;
  const card = el("div", "settings-card");
  const statusRow = el("div", "setting-row static");
  const stateWrap = el("span", "dev-bridge-status-text");
  stateText = el("strong");
  stateText.id = "dev-bridge-state";
  metaText = el("span");
  metaText.id = "dev-bridge-meta";
  stateWrap.append(stateText, metaText);
  statusRow.append(localized("devBridge.status"), stateWrap);
  const controlRow = el("div", "setting-row static");
  const controls = el("span", "setting-control dev-bridge-actions");
  enableButton = button("dev-bridge-enable", "devBridge.enable");
  disableButton = button("dev-bridge-disable", "devBridge.disable");
  revokeButton = button("dev-bridge-revoke", "devBridge.revoke");
  leaveButton = button("dev-bridge-leave", "devBridge.leave");
  controls.append(enableButton, disableButton, revokeButton, leaveButton);
  controlRow.append(localized("devBridge.control"), controls);
  const hintRow = el("div", "setting-row static");
  const hint = el("code", "dev-bridge-cli", "node tools/koine-dev.mjs doctor");
  const hintWrap = el("span", "dev-bridge-hint");
  hintWrap.append(localized("devBridge.cliHint"), hint);
  hintRow.append(localized("devBridge.status"), hintWrap);
  const selectRow = el("label", "setting-row");
  const selectControl = el("span", "setting-control");
  const selectToggle = el("input", "switch") as HTMLInputElement;
  selectToggle.type = "checkbox";
  selectToggle.id = "dev-selectable-text";
  selectToggle.checked = settings.selectableUiText;
  selectToggle.addEventListener("change", () => {
    settings.selectableUiText = selectToggle.checked;
    persistSettings();
    applyVisualSettings();
  });
  selectControl.appendChild(selectToggle);
  selectRow.append(localized("devBridge.selectableText"), selectControl);
  card.append(statusRow, controlRow, hintRow, selectRow);
  const note = el("p", "dev-bridge-page-note");
  note.dataset.i18n = "devBridge.note";
  note.textContent = t("devBridge.note");
  page.append(card, note);
  settingsScroll.appendChild(page);
  settingsPages.push(page);
  enableButton.addEventListener("click", () => openDialog());
  disableButton.addEventListener("click", () => void disableBridge());
  revokeButton.addEventListener("click", () => void revokeSessions());
  leaveButton.addEventListener("click", () => void leaveDeveloperMode());
  navButton.addEventListener("click", () => void refreshStatus());
}

function setupDialog() {
  dialog = el("div", "dev-bridge-backdrop") as HTMLDivElement;
  dialog.id = "dev-bridge-dialog";
  dialog.hidden = true;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  const box = el("section", "dev-bridge-dialog");
  const header = el("header");
  const heading = el("div");
  const kicker = el("span", "dev-bridge-kicker");
  kicker.dataset.i18n = "devBridge.kicker";
  kicker.textContent = t("devBridge.kicker");
  dialogTitle = el("h2");
  heading.append(kicker, dialogTitle);
  const close = el("button", "dev-bridge-close", "\u00d7");
  close.type = "button";
  close.setAttribute("aria-label", t("devBridge.close"));
  close.addEventListener("click", closeDialog);
  header.append(heading, close);

  warningPhase = el("div", "dev-bridge-warning-phase") as HTMLDivElement;
  warningPhase.id = "dev-bridge-warning-phase";
  warningText = el("p", "dev-bridge-warning");
  warningText.id = "dev-bridge-warning";
  keypad = el("div", "dev-bridge-pad") as HTMLDivElement;
  keypad.id = "dev-bridge-pad";
  keypad.setAttribute("aria-label", t("devBridge.keypad"));
  instruction = el("p", "dev-bridge-instruction");
  instruction.id = "dev-bridge-instruction";
  progress = el("div", "dev-bridge-progress") as HTMLDivElement;
  progress.id = "dev-bridge-progress";
  progress.setAttribute("aria-hidden", "true");
  warningPhase.append(warningText, keypad, instruction, progress);

  formPhase = el("div", "dev-bridge-form") as HTMLDivElement;
  formPhase.id = "dev-bridge-form-phase";
  formPhase.hidden = true;
  const passwordLabel = el("label");
  passwordLabel.append(localized("devBridge.password"));
  passwordInput = el("input");
  passwordInput.type = "password";
  passwordInput.autocomplete = "new-password";
  passwordLabel.append(passwordInput);
  const portLabel = el("label");
  portLabel.append(localized("devBridge.port"));
  portInput = el("input");
  portInput.inputMode = "numeric";
  portLabel.append(portInput);
  const whitelistLabel = el("label");
  whitelistLabel.append(localized("devBridge.whitelist"));
  whitelistInput = el("textarea");
  whitelistInput.rows = 4;
  whitelistLabel.append(whitelistInput);
  const note = el("p", "dev-bridge-note");
  note.dataset.i18n = "devBridge.note";
  note.textContent = t("devBridge.note");
  formError = el("p", "dev-bridge-error");
  formError.id = "dev-bridge-error";
  formError.hidden = true;
  const footer = el("footer");
  const cancel = button("dev-bridge-cancel", "devBridge.cancel");
  cancel.addEventListener("click", closeDialog);
  confirmButton = button("dev-bridge-confirm", "devBridge.start");
  confirmButton.addEventListener("click", () => void enableBridge());
  footer.append(cancel, confirmButton);
  formPhase.append(passwordLabel, portLabel, whitelistLabel, note, formError, footer);

  box.append(header, warningPhase, formPhase);
  dialog.appendChild(box);
  dialog.addEventListener("pointerdown", (event) => {
    if (event.target === dialog) closeDialog();
  });
  document.body.appendChild(dialog);
}

function randomValue(length: number, avoid = -1): number {
  let index = avoid;
  while (index === avoid) {
    const values = new Uint32Array(1);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(values);
      index = (values[0] ?? 0) % length;
    } else {
      index = Math.floor(Math.random() * length);
    }
  }
  return index;
}

function shuffledNumbers(): number[] {
  const values = [1, 2, 3, 4, 5];
  for (let i = values.length - 1; i > 0; i -= 1) {
    const j = randomValue(i + 1);
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

function renderWarning() {
  dialogTitle.textContent = t("devBridge.warningTitle", { step: warningStep + 1 });
  warningText.textContent = t(WARNINGS[warningStep]);
  instruction.textContent = t("devBridge.pressToContinue", { number: target });
  keypad.replaceChildren();
  for (const number of shuffledNumbers()) {
    const key = button("", "");
    key.className = "dev-bridge-key";
    key.removeAttribute("data-i18n");
    key.removeAttribute("id");
    key.textContent = String(number);
    key.addEventListener("click", () => choose(number));
    keypad.appendChild(key);
  }
  progress.replaceChildren();
  for (let index = 0; index < WARNINGS.length; index += 1) {
    const dot = el("span", index <= warningStep ? "is-on" : "");
    progress.appendChild(dot);
  }
}

function renderForm() {
  dialogTitle.textContent = t("devBridge.configTitle");
  warningPhase.hidden = true;
  formPhase.hidden = false;
  formError.hidden = true;
  formError.textContent = "";
  passwordInput.value = "";
  passwordInput.placeholder = status?.passwordSet
    ? t("devBridge.passwordKeep")
    : t("devBridge.passwordPlaceholder");
  portInput.value = String(status?.port || 17331);
  whitelistInput.value =
    status?.whitelist?.length ? status.whitelist.join("\n") : "127.0.0.1\n::1";
  passwordInput.focus();
}

function openDialog() {
  if (!status?.developerMode) return;
  dialogOpen = true;
  phase = "warning";
  warningStep = 0;
  target = randomValue(5) + 1;
  dialog.hidden = false;
  warningPhase.hidden = false;
  formPhase.hidden = true;
  renderWarning();
}

function closeDialog() {
  dialogOpen = false;
  dialog.hidden = true;
}

function choose(number: number) {
  if (!dialogOpen || phase !== "warning") return;
  if (number !== target) {
    closeDialog();
    return;
  }
  if (warningStep === WARNINGS.length - 1) {
    phase = "form";
    renderForm();
    return;
  }
  warningStep += 1;
  let next = randomValue(5) + 1;
  while (next === target) next = randomValue(5) + 1;
  target = next;
  renderWarning();
}

function renderStatus() {
  if (!navButton) return;
  const developerMode = Boolean(status?.developerMode);
  navButton.hidden = !developerMode;
  const running = Boolean(status?.running);
  stateText.textContent = running ? t("devBridge.running") : t("devBridge.off");
  metaText.textContent = running
    ? t("devBridge.runningMeta", {
        port: status?.port ?? 0,
        sessions: status?.sessions ?? 0,
      })
    : t("devBridge.offMeta");
  enableButton.hidden = running;
  disableButton.hidden = !running;
  revokeButton.hidden = !running;
  leaveButton.hidden = !developerMode;
  if (!developerMode && !page.hidden) setSettingsPage("about");
}

async function refreshStatus() {
  try {
    status = await invoke<BridgeStatus>("dev_bridge_status");
  } catch {
    status = null;
  }
  renderStatus();
}

async function enableBridge() {
  if (busy) return;
  const port = Number(portInput.value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    formError.textContent = t("devBridge.invalidPort");
    formError.hidden = false;
    return;
  }
  const whitelist = whitelistInput.value
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (whitelist.length === 0) {
    formError.textContent = t("devBridge.emptyWhitelist");
    formError.hidden = false;
    return;
  }
  busy = true;
  confirmButton.disabled = true;
  confirmButton.textContent = t("devBridge.starting");
  formError.hidden = true;
  try {
    status = await invoke<BridgeStatus>("dev_bridge_enable", {
      password: passwordInput.value || null,
      port,
      whitelist,
    });
    closeDialog();
    renderStatus();
    setStatus(t("devBridge.started", { port: status.port }));
  } catch (error) {
    formError.textContent = t("devBridge.failed", { error: String(error) });
    formError.hidden = false;
  } finally {
    busy = false;
    confirmButton.disabled = false;
    confirmButton.textContent = t("devBridge.start");
  }
}

async function disableBridge() {
  try {
    status = await invoke<BridgeStatus>("dev_bridge_disable");
    setStatus(t("devBridge.stopped"));
  } catch (error) {
    setStatus(t("devBridge.failed", { error: String(error) }));
  }
  renderStatus();
}

async function revokeSessions() {
  try {
    status = await invoke<BridgeStatus>("dev_bridge_revoke");
    setStatus(t("devBridge.revoked"));
  } catch (error) {
    setStatus(t("devBridge.failed", { error: String(error) }));
  }
  renderStatus();
}

async function leaveDeveloperMode() {
  closeDialog();
  try {
    status = await invoke<BridgeStatus>("dev_bridge_set_developer_mode", { enabled: false });
    setStatus(t("devBridge.modeDisabled"));
    setSettingsPage("about");
  } catch (error) {
    setStatus(t("devBridge.failed", { error: String(error) }));
  }
  renderStatus();
}

async function onVersionClick() {
  versionClicks += 1;
  window.clearTimeout(versionTimer);
  versionTimer = window.setTimeout(() => {
    versionClicks = 0;
  }, 1500);
  if (versionClicks < 5) return;
  versionClicks = 0;
  window.clearTimeout(versionTimer);
  try {
    status = await invoke<BridgeStatus>("dev_bridge_set_developer_mode", { enabled: true });
    setStatus(t("devBridge.modeEnabled"));
  } catch (error) {
    setStatus(t("devBridge.failed", { error: String(error) }));
  }
  renderStatus();
}

export function initDeveloperSettings(): void {
  setupPage();
  setupDialog();
  aboutVersion.addEventListener("click", () => void onVersionClick());
  settingsNav.addEventListener("click", (event) => {
    const targetEl = event.target as HTMLElement | null;
    if (targetEl?.closest('button[data-page="developer"]')) void refreshStatus();
  });
  window.addEventListener(
    "keydown",
    (event) => {
      if (!dialogOpen) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeDialog();
        return;
      }
      if (phase === "warning" && /^[1-5]$/.test(event.key)) {
        event.preventDefault();
        choose(Number(event.key));
      }
    },
    true,
  );
  void refreshStatus();
  window.setInterval(() => {
    if (!settingsBackdrop.hidden || dialogOpen) void refreshStatus();
  }, 2000);
}
