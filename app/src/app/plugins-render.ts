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
import { $, pluginImportBtn, pluginList, pluginMessage, pluginSettingsForm, pluginSettingsMark, pluginSettingsName, pluginSettingsVersion, pluginSettingsView, pluginTabButtons, pluginTabInstalled, pluginTabTrust, pluginTabUpdates, pluginUpdateAllBtn, pluginUpdateCount, pluginUpdateList, trustedKeysEl } from "./dom";
import { settings } from "./settings";
import { state } from "./state";
import type { PluginInfo, TrustedKeyInfo } from "./types";
import { applyPluginUpdate, exportPluginPackage, forgetTrustedKey, refreshPlugins, saveTrustRename, trustPlugin, uninstallPlugin } from "./plugins-actions";
import { save } from "./docs";

export function showPluginMessage(text: string, error = false) {
  pluginMessage.textContent = text;
  pluginMessage.hidden = !text;
  pluginMessage.classList.toggle("error", error);
}

export function replacePlugin(updated: PluginInfo) {
  const index = state.plugins.findIndex((plugin) => plugin.id === updated.id);
  if (index >= 0) state.plugins[index] = updated;
  else state.plugins.push(updated);
  state.plugins.sort((a, b) => a.id.localeCompare(b.id));
}

export function pluginInitial(name: string): string {
  return (Array.from(name.trim())[0] ?? "?").toUpperCase();
}

export function pluginMark(name: string, icon: string | null = null): HTMLSpanElement {
  const mark = document.createElement("span");
  mark.className = "plugin-mark";
  mark.setAttribute("aria-hidden", "true");
  if (icon) {
    const img = document.createElement("img");
    img.src = icon;
    img.alt = "";
    mark.appendChild(img);
  } else {
    mark.textContent = pluginInitial(name);
  }
  return mark;
}

export function setPluginMark(
  mark: HTMLElement,
  name: string,
  icon: string | null = null,
) {
  mark.replaceChildren();
  mark.textContent = "";
  if (icon) {
    const img = document.createElement("img");
    img.src = icon;
    img.alt = "";
    mark.appendChild(img);
  } else {
    mark.textContent = pluginInitial(name);
  }
}

export function signatureLabel(plugin: PluginInfo): string {
  if (plugin.signature === "verified") return t("plugins.verified");
  if (plugin.signature === "unknown") return t("plugins.unknownSigner");
  return t("plugins.unsigned");
}

export function pluginActionButton(
  label: string,
  onClick: () => void,
  disabled = false,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "small-btn";
  btn.textContent = label;
  btn.disabled = disabled;
  btn.addEventListener("click", onClick);
  return btn;
}

export function updatePluginTabState() {
  pluginTabButtons.forEach((btn) => {
    const active = btn.dataset.pluginTab === state.pluginTab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  const states = Object.values(state.pluginUpdateStates);
  const available = states.filter((state) => state.status === "available").length;
  pluginUpdateCount.hidden = available === 0;
  pluginUpdateCount.textContent = String(available);
  pluginUpdateAllBtn.disabled =
    available === 0 ||
    states.some((state) => state.status === "updating" || state.status === "checking");
  pluginImportBtn.disabled = state.pluginImporting;
}

export function bindDebouncedText(
  input: HTMLInputElement | HTMLTextAreaElement,
  commit: (value: string) => void,
) {
  let timer: number | undefined;
  let lastCommitted = input.value;
  const flush = () => {
    window.clearTimeout(timer);
    timer = undefined;
    if (input.value === lastCommitted) return;
    lastCommitted = input.value;
    commit(input.value);
  };
  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(flush, 350);
  });
  input.addEventListener("blur", flush);
  input.addEventListener("keydown", (event: Event) => {
    const key = (event as KeyboardEvent).key;
    if (key === "Enter" && !(event as KeyboardEvent).isComposing && input.tagName === "INPUT") {
      event.preventDefault();
      flush();
    }
  });
}

export async function updatePluginSetting(
  pluginId: string,
  key: string,
  value: string | number | boolean,
) {
  try {
    const updated = await invoke<PluginInfo>("plugin_set_setting", {
      id: pluginId,
      key,
      value,
    });
    replacePlugin(updated);
  } catch (e) {
    showPluginMessage(t("plugins.settingFailed", { error: String(e) }), true);
  }
}

export function renderPluginInstalled() {
  pluginList.replaceChildren();
  if (state.plugins.length === 0) {
    const empty = document.createElement("div");
    empty.className = "plugin-empty";
    empty.textContent = t("plugins.empty");
    pluginList.appendChild(empty);
    return;
  }
  for (const plugin of state.plugins) {
    const card = document.createElement("article");
    card.className = "plugin-card";
    card.dataset.search = `${plugin.id} ${plugin.name}`;
    const head = document.createElement("div");
    head.className = "plugin-card-head";
    head.appendChild(pluginMark(plugin.name, plugin.icon));
    const copy = document.createElement("div");
    copy.className = "plugin-card-copy";
    const title = document.createElement("div");
    title.className = "plugin-title";
    const name = document.createElement("strong");
    name.textContent = plugin.name;
    const version = document.createElement("span");
    version.className = "plugin-id";
    version.textContent = plugin.version;
    title.append(name, version);
    copy.appendChild(title);
    const desc = document.createElement("p");
    desc.className = "plugin-description";
    desc.textContent = plugin.description || t("plugins.noDescription");
    copy.appendChild(desc);
    head.appendChild(copy);
    card.appendChild(head);

    const badges = document.createElement("div");
    badges.className = "plugin-badges";
    const sigBadge = document.createElement("span");
    sigBadge.className = `plugin-badge ${plugin.signature}`;
    sigBadge.textContent = signatureLabel(plugin);
    badges.appendChild(sigBadge);
    if (plugin.source === "dev") {
      const devBadge = document.createElement("span");
      devBadge.className = "plugin-badge dev";
      devBadge.textContent = t("plugins.devSource");
      badges.appendChild(devBadge);
    }
    const apiBadge = document.createElement("span");
    apiBadge.className = "plugin-badge";
    apiBadge.textContent = plugin.api;
    badges.appendChild(apiBadge);
    for (const capability of plugin.capabilities) {
      const capBadge = document.createElement("span");
      capBadge.className = "plugin-badge cap";
      capBadge.textContent = capability;
      badges.appendChild(capBadge);
    }
    card.appendChild(badges);

    if (plugin.loadError) {
      const error = document.createElement("div");
      error.className = "plugin-error";
      error.textContent = t("plugins.loadError", { error: plugin.loadError });
      card.appendChild(error);
    }

    const updateState = state.pluginUpdateStates[plugin.id];
    const busy =
      state.pluginBusyId === plugin.id ||
      updateState?.status === "updating" ||
      updateState?.status === "checking";
    const actions = document.createElement("div");
    actions.className = "plugin-card-footer";
    const buttons = document.createElement("div");
    buttons.className = "plugin-card-actions";
    const settingsBtn = pluginActionButton(
      t("plugins.settings"),
      () => {
        state.pluginSettingsId = plugin.id;
        renderPluginPage();
      },
      busy || plugin.settings.length === 0,
    );
    if (plugin.settings.length === 0) settingsBtn.title = t("plugins.noSettings");
    buttons.appendChild(settingsBtn);
    if (plugin.updateManifest && updateState?.status === "available") {
      buttons.appendChild(
        pluginActionButton(
          t("plugins.updateTo", { version: updateState.info.version }),
          () => void applyPluginUpdate(plugin),
          busy,
        ),
      );
    }
    if (plugin.signature === "unknown") {
      buttons.appendChild(
        pluginActionButton(t("plugins.trust"), () => void trustPlugin(plugin), busy),
      );
    }
    buttons.appendChild(
      pluginActionButton(
        t("plugins.export"),
        () => void exportPluginPackage(plugin),
        busy,
      ),
    );
    if (plugin.removable) {
      const uninstall = pluginActionButton(
        t("plugins.uninstall"),
        () => void uninstallPlugin(plugin),
        busy,
      );
      uninstall.classList.add("danger");
      buttons.appendChild(uninstall);
    }
    actions.appendChild(buttons);
    if (plugin.removable) {
      const enableLabel = document.createElement("label");
      enableLabel.className = "plugin-enable";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "switch";
      checkbox.checked = plugin.enabled;
      checkbox.disabled = busy;
      checkbox.addEventListener("change", () => {
        void (async () => {
          try {
            const updated = await invoke<PluginInfo>("plugin_set_enabled", {
              id: plugin.id,
              enabled: checkbox.checked,
            });
            replacePlugin(updated);
            await refreshPlugins();
          } catch (e) {
            showPluginMessage(t("plugins.actionFailed", { error: String(e) }), true);
            checkbox.checked = plugin.enabled;
          }
        })();
      });
      const enableText = document.createElement("span");
      enableText.textContent = plugin.enabled ? t("plugins.enabled") : t("plugins.disabled");
      enableLabel.append(checkbox, enableText);
      actions.appendChild(enableLabel);
    }
    card.appendChild(actions);
    pluginList.appendChild(card);
  }
}

export function renderPluginSettingsView() {
  const plugin = state.plugins.find((entry) => entry.id === state.pluginSettingsId);
  if (!plugin) {
    state.pluginSettingsId = null;
    renderPluginPage();
    return;
  }
  setPluginMark(pluginSettingsMark, plugin.name, plugin.icon);
  pluginSettingsName.textContent = plugin.name;
  pluginSettingsVersion.textContent = plugin.version;
  pluginSettingsForm.replaceChildren();
  if (plugin.settings.length === 0) {
    const note = document.createElement("div");
    note.className = "plugin-empty";
    note.textContent = t("plugins.noSettings");
    pluginSettingsForm.appendChild(note);
    return;
  }
  for (const setting of plugin.settings) {
    const row = document.createElement("label");
    row.className = "setting-row";
    row.dataset.search = `${plugin.id} ${plugin.name} ${setting.key} ${setting.label}`;
    const label = document.createElement("span");
    label.className = "plugin-setting-label";
    label.textContent = setting.label;
    if (setting.help) {
      const help = document.createElement("small");
      help.className = "plugin-setting-help";
      help.textContent = setting.help;
      label.appendChild(help);
    }
    row.appendChild(label);
    if (setting.kind === "select") {
      const select = document.createElement("select");
      for (const option of setting.options) {
        const item = document.createElement("option");
        item.value = option;
        item.textContent = option;
        select.appendChild(item);
      }
      select.value = String(setting.value);
      select.addEventListener("change", () => {
        void updatePluginSetting(plugin.id, setting.key, select.value);
      });
      row.appendChild(select);
    } else if (setting.kind === "toggle") {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "switch";
      input.checked = Boolean(setting.value);
      input.addEventListener("change", () => {
        void updatePluginSetting(plugin.id, setting.key, input.checked);
      });
      row.appendChild(input);
    } else if (setting.kind === "range") {
      const wrap = document.createElement("div");
      wrap.className = "plugin-range";
      const input = document.createElement("input");
      input.type = "range";
      input.min = String(setting.min ?? 0);
      input.max = String(setting.max ?? 100);
      input.step = String(setting.step ?? 1);
      input.value = String(Number(setting.value));
      const output = document.createElement("span");
      output.className = "plugin-range-value";
      output.textContent = `${input.value}${setting.unit}`;
      input.addEventListener("input", () => {
        output.textContent = `${input.value}${setting.unit}`;
      });
      input.addEventListener("change", () => {
        void updatePluginSetting(plugin.id, setting.key, Number(input.value));
      });
      wrap.append(input, output);
      row.appendChild(wrap);
    } else if (setting.kind === "number") {
      const input = document.createElement("input");
      input.type = "number";
      input.value = String(setting.value);
      if (setting.min !== null && setting.min !== undefined) input.min = String(setting.min);
      if (setting.max !== null && setting.max !== undefined) input.max = String(setting.max);
      if (setting.step !== null && setting.step !== undefined) input.step = String(setting.step);
      input.addEventListener("change", () => {
        const parsed = Number(input.value);
        void updatePluginSetting(plugin.id, setting.key, Number.isFinite(parsed) ? parsed : 0);
      });
      row.appendChild(input);
    } else {
      const input: HTMLInputElement | HTMLTextAreaElement = setting.multiline
        ? document.createElement("textarea")
        : document.createElement("input");
      if (setting.multiline) {
        (input as HTMLTextAreaElement).rows = 4;
      } else {
        const textInput = input as HTMLInputElement;
        textInput.type = setting.secret ? "password" : "text";
        if (setting.placeholder) textInput.placeholder = setting.placeholder;
      }
      input.className = "text-input";
      input.value = String(setting.value);
      bindDebouncedText(input, (value) => {
        void updatePluginSetting(plugin.id, setting.key, value);
      });
      row.appendChild(input);
    }
    pluginSettingsForm.appendChild(row);
  }
  enhanceSelects(pluginSettingsForm);
}

export function renderPluginUpdates() {
  pluginUpdateList.replaceChildren();
  const candidates = state.plugins.filter((plugin) => plugin.updateManifest);
  if (candidates.length === 0) {
    const note = document.createElement("div");
    note.className = "plugin-empty";
    note.textContent = t("plugins.noUpdateSource");
    pluginUpdateList.appendChild(note);
    return;
  }
  const anyState = candidates.some((plugin) => state.pluginUpdateStates[plugin.id] !== undefined);
  if (!state.pluginUpdatesChecked && !anyState) {
    const note = document.createElement("div");
    note.className = "plugin-empty";
    note.textContent = t("plugins.updatesNotChecked");
    pluginUpdateList.appendChild(note);
  }
  for (const plugin of candidates) {
    const item = document.createElement("article");
    item.className = "plugin-update-item";
    const head = document.createElement("div");
    head.className = "plugin-update-head";
    const name = document.createElement("strong");
    name.textContent = plugin.name;
    const version = document.createElement("span");
    version.className = "plugin-id";
    version.textContent = plugin.version;
    head.append(name, version);
    item.appendChild(head);
    const updateState = state.pluginUpdateStates[plugin.id];
    if (updateState) {
      const status = document.createElement("div");
      status.className = "plugin-update-status";
      if (updateState.status === "checking") {
        status.textContent = t("plugins.checking");
      } else if (updateState.status === "updating") {
        status.textContent = t("plugins.updating");
      } else if (updateState.status === "none") {
        status.textContent = t("plugins.noUpdate");
      } else if (updateState.status === "error") {
        status.className += " plugin-error";
        status.textContent = t("plugins.updateFailed", { error: updateState.error });
      } else if (updateState.status === "available") {
        status.textContent = t("plugins.updateTo", { version: updateState.info.version });
        item.appendChild(status);
        if (updateState.info.notes) {
          const notes = document.createElement("div");
          notes.className = "plugin-update-notes";
          notes.textContent = updateState.info.notes;
          item.appendChild(notes);
        }
        const actions = document.createElement("div");
        actions.className = "plugin-card-actions";
        actions.appendChild(
          pluginActionButton(
            t("plugins.updateTo", { version: updateState.info.version }),
            () => void applyPluginUpdate(plugin),
          ),
        );
        item.appendChild(actions);
        pluginUpdateList.appendChild(item);
        continue;
      }
      item.appendChild(status);
    }
    pluginUpdateList.appendChild(item);
  }
}

export function renderPluginTrust() {
  trustedKeysEl.replaceChildren();
  if (state.trustedKeysCache.length === 0) {
    const note = document.createElement("div");
    note.className = "plugin-empty";
    note.textContent = t("plugins.noTrustedKeys");
    trustedKeysEl.appendChild(note);
    return;
  }
  for (const key of state.trustedKeysCache) {
    const card = document.createElement("article");
    card.className = "plugin-trust-card";
    const head = document.createElement("div");
    head.className = "plugin-card-head";
    const displayName = key.name.trim() || t("plugins.unnamedSigner");
    head.appendChild(pluginMark(displayName));
    const copy = document.createElement("div");
    copy.className = "plugin-card-copy";
    if (state.trustRenameKeyId === key.keyId) {
      const input = document.createElement("input");
      input.className = "text-input plugin-trust-rename";
      input.value = key.name;
      input.placeholder = t("plugins.unnamedSigner");
      const save = () => void saveTrustRename(key.keyId, input.value);
      window.requestAnimationFrame(() => input.focus());
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          save();
        } else if (event.key === "Escape") {
          state.trustRenameKeyId = null;
          renderPluginTrust();
        }
      });
      copy.appendChild(input);
      head.appendChild(copy);
      card.appendChild(head);
      const actions = document.createElement("div");
      actions.className = "plugin-card-actions";
      actions.append(
        pluginActionButton(t("plugins.save"), save),
        pluginActionButton(t("plugins.cancel"), () => {
          state.trustRenameKeyId = null;
          renderPluginTrust();
        }),
      );
      card.appendChild(actions);
    } else {
      const name = document.createElement("strong");
      name.textContent = displayName;
      const code = document.createElement("code");
      code.className = "plugin-trust-key";
      code.textContent = key.keyId;
      copy.append(name, code);
      if (key.addedAt) {
        const date = document.createElement("span");
        date.className = "plugin-id";
        date.textContent = key.addedAt;
        copy.appendChild(date);
      }
      head.appendChild(copy);
      card.appendChild(head);
      const actions = document.createElement("div");
      actions.className = "plugin-card-actions";
      actions.append(
        pluginActionButton(t("plugins.rename"), () => {
          state.trustRenameKeyId = key.keyId;
          renderPluginTrust();
        }),
        pluginActionButton(t("plugins.forget"), () => void forgetTrustedKey(key)),
      );
      card.appendChild(actions);
    }
    trustedKeysEl.appendChild(card);
  }
}

export function renderPluginPage() {
  updatePluginTabState();
  const inSettings = state.pluginSettingsId !== null;
  pluginTabInstalled.hidden = inSettings || state.pluginTab !== "installed";
  pluginTabUpdates.hidden = inSettings || state.pluginTab !== "updates";
  pluginTabTrust.hidden = inSettings || state.pluginTab !== "trust";
  pluginSettingsView.hidden = !inSettings;
  if (inSettings) {
    renderPluginSettingsView();
    return;
  }
  if (state.pluginTab === "installed") renderPluginInstalled();
  else if (state.pluginTab === "updates") renderPluginUpdates();
  else renderPluginTrust();
}

export async function refreshTrustedKeys() {
  try {
    state.trustedKeysCache = await invoke<TrustedKeyInfo[]>("trusted_keys");
  } catch {
    state.trustedKeysCache = [];
  }
  if (state.pluginTab === "trust" && state.pluginSettingsId === null) renderPluginTrust();
}
