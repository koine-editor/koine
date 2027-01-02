import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import { enhanceSelects } from "../selects";
import { $, pluginSettingsForm, pluginSettingsMark, pluginSettingsName, pluginSettingsVersion, settingsBackdrop } from "./dom";
import { state } from "./state";
import type { PluginInfo } from "./types";
import { renderPluginPage, replacePlugin, setPluginMark, showPluginMessage } from "./plugins-render";
import { setStatus } from "./ui";
import { buildSettingsFor, pluginBuildOverridden, resetPluginBuildSettings, updatePluginBuildSetting } from "./plugin-build";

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

async function openMacroDirectory(pluginId: string) {
  try {
    await invoke("plugin_macro_open", { id: pluginId });
  } catch (error) {
    showPluginMessage(t("plugins.settingFailed", { error: String(error) }), true);
  }
}

async function importMacroFiles(plugin: PluginInfo, accept: string[]) {
  const title = t("plugins.importFiles", { extensions: accept.map((ext) => `.${ext}`).join(", ") });
  try {
    const picked = await invoke<string[] | null>("dialog_native", {
      request: {
        mode: "open",
        title,
        filters: [{ name: title, extensions: accept }],
        multiple: true,
      },
    });
    if (!picked || picked.length === 0) return;
    const copied = await invoke<string[]>("plugin_macro_import", {
      id: plugin.id,
      accept,
      files: picked,
    });
    const message = t("plugins.importedFiles", { count: copied.length });
    showPluginMessage(message);
    setStatus(message);
  } catch (error) {
    showPluginMessage(t("plugins.settingFailed", { error: String(error) }), true);
  }
}

function isSettingDisabled(plugin: PluginInfo, key: string): boolean {
  const values = new Map<string, unknown>();
  for (const setting of plugin.settings) values.set(setting.key, setting.value);
  const current = plugin.settings.find((setting) => setting.key === key);
  if (!current) return false;
  return (current.disabledWhen ?? []).some((condition) => {
    const value = values.get(condition.key);
    if (typeof condition.equals === "boolean") return value === condition.equals;
    if (typeof condition.equals === "number") return Number(value) === condition.equals;
    return String(value ?? "") === String(condition.equals);
  });
}

function renderFileSetting(plugin: PluginInfo, setting: PluginInfo["settings"][number]): HTMLElement {
  const control = document.createElement("span");
  control.className = "setting-control plugin-file-control";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "text-input";
  input.spellcheck = false;
  input.value = String(setting.value ?? "");
  if (setting.placeholder) input.placeholder = setting.placeholder;
  input.setAttribute("aria-label", setting.label);
  bindDebouncedText(input, (value) => {
    void updatePluginSetting(plugin.id, setting.key, value.trim());
  });
  const browse = document.createElement("button");
  browse.type = "button";
  browse.className = "small-btn";
  browse.textContent = t("plugins.browse");
  browse.addEventListener("click", () => {
    void (async () => {
      try {
        const picked = await invoke<string[] | null>("dialog_native", {
          request: {
            mode: "open",
            title: t("plugins.browseFile", { label: setting.label }),
            multiple: false,
          },
        });
        const path = picked?.[0];
        if (!path) return;
        input.value = path;
        await updatePluginSetting(plugin.id, setting.key, path);
      } catch (error) {
        showPluginMessage(t("plugins.settingFailed", { error: String(error) }), true);
      }
    })();
  });
  control.append(input, browse);
  return control;
}

function renderDirectorySetting(plugin: PluginInfo, key: string, accept: string[]): HTMLElement {
  const control = document.createElement("span");
  control.className = "setting-control plugin-dir-control";
  const path = document.createElement("code");
  path.className = "plugin-dir-path";
  path.textContent = String(plugin.settings.find((setting) => setting.key === key)?.value ?? "");
  const open = document.createElement("button");
  open.type = "button";
  open.className = "small-btn";
  open.textContent = t("plugins.openDirectory");
  open.addEventListener("click", () => void openMacroDirectory(plugin.id));
  const imp = document.createElement("button");
  imp.type = "button";
  imp.className = "small-btn";
  imp.textContent = t("plugins.importFiles", { extensions: accept.map((ext) => `.${ext}`).join(", ") });
  imp.addEventListener("click", () => void importMacroFiles(plugin, accept));
  control.append(path, open, imp);
  return control;
}


export async function updatePluginSetting(
  pluginId: string,
  key: string,
  value: string | number | boolean,
) {
  const previous = state.plugins.find((plugin) => plugin.id === pluginId);
  const setting = previous?.settings.find((item) => item.key === key);
  try {
    const updated = await invoke<PluginInfo>("plugin_set_setting", {
      id: pluginId,
      key,
      value,
    });
    replacePlugin(updated);
    if (
      setting &&
      (setting.kind === "toggle" || setting.kind === "select") &&
      !settingsBackdrop.hidden &&
      state.settingsPage === "plugins" &&
      state.pluginSettingsId === pluginId
    ) {
      renderPluginSettingsView();
    }
  } catch (e) {
    showPluginMessage(t("plugins.settingFailed", { error: String(e) }), true);
  }
}

function appendPluginBuildRows(pluginId: string) {
  const prefs = buildSettingsFor(pluginId);
  const heading = document.createElement("div");
  heading.className = "plugin-settings-group";
  heading.textContent = t("plugins.buildGroup");
  pluginSettingsForm.appendChild(heading);

  const autoRow = document.createElement("label");
  autoRow.className = "setting-row";
  autoRow.dataset.search = `${pluginId} ${t("settings.autoBuild")}`;
  autoRow.appendChild(Object.assign(document.createElement("span"), { textContent: t("settings.autoBuild") }));
  const autoInput = document.createElement("input");
  autoInput.type = "checkbox";
  autoInput.className = "switch";
  autoInput.checked = prefs.autoBuildOnSave;
  const refreshBuildStatus = () => {
    const overridden = pluginBuildOverridden(pluginId);
    statusText.textContent = t(overridden ? "settings.pluginBuildOverridden" : "settings.pluginBuildUsingDefaults");
    resetBuildBtn.hidden = !overridden;
  };
  autoInput.addEventListener("change", () => {
    updatePluginBuildSetting(pluginId, "autoBuildOnSave", autoInput.checked);
    refreshBuildStatus();
  });
  autoRow.appendChild(autoInput);
  pluginSettingsForm.appendChild(autoRow);

  const timeoutRow = document.createElement("label");
  timeoutRow.className = "setting-row";
  timeoutRow.dataset.search = `${pluginId} ${t("settings.buildTimeout")}`;
  timeoutRow.appendChild(Object.assign(document.createElement("span"), { textContent: t("settings.buildTimeout") }));
  const timeoutInput = document.createElement("input");
  timeoutInput.type = "number";
  timeoutInput.min = "10";
  timeoutInput.max = "3600";
  timeoutInput.step = "10";
  timeoutInput.value = String(prefs.buildTimeout);
  timeoutInput.addEventListener("change", () => {
    updatePluginBuildSetting(pluginId, "buildTimeout", Number(timeoutInput.value));
    refreshBuildStatus();
  });
  timeoutRow.appendChild(timeoutInput);
  pluginSettingsForm.appendChild(timeoutRow);

  const logRow = document.createElement("label");
  logRow.className = "setting-row";
  logRow.dataset.search = `${pluginId} ${t("settings.autoShowLog")}`;
  logRow.appendChild(Object.assign(document.createElement("span"), { textContent: t("settings.autoShowLog") }));
  const logSelect = document.createElement("select");
  for (const [value, key] of [
    ["always", "settings.logAlways"],
    ["problems", "settings.logProblems"],
    ["never", "settings.logNever"],
  ] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = t(key);
    logSelect.appendChild(option);
  }
  logSelect.value = prefs.autoShowLog;
  logSelect.addEventListener("change", () => {
    updatePluginBuildSetting(pluginId, "autoShowLog", logSelect.value as "always" | "problems" | "never");
    refreshBuildStatus();
  });
  logRow.appendChild(logSelect);
  pluginSettingsForm.appendChild(logRow);

  const statusWrap = document.createElement("div");
  statusWrap.className = "plugin-build-status";
  const statusText = document.createElement("span");
  statusText.className = "plugin-build-status-text";
  const resetBuildBtn = document.createElement("button");
  resetBuildBtn.type = "button";
  resetBuildBtn.className = "small-btn plugin-build-reset";
  resetBuildBtn.textContent = t("settings.pluginBuildReset");
  resetBuildBtn.addEventListener("click", () => {
    resetPluginBuildSettings(pluginId);
    refreshBuildStatus();
    setStatus(t("settings.pluginBuildResetDone"));
    renderPluginSettingsView();
  });
  statusWrap.append(statusText, resetBuildBtn);
  pluginSettingsForm.appendChild(statusWrap);
  refreshBuildStatus();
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
  if (plugin.settings.length === 0 && !plugin.hooks.build) {
    const note = document.createElement("div");
    note.className = "plugin-empty";
    note.textContent = t("plugins.noSettings");
    pluginSettingsForm.appendChild(note);
    return;
  }
  let lastGroup = "";
  for (const setting of plugin.settings) {
    if (setting.group && setting.group !== lastGroup) {
      const heading = document.createElement("div");
      heading.className = "plugin-settings-group";
      heading.textContent = setting.group;
      pluginSettingsForm.appendChild(heading);
      lastGroup = setting.group;
    }
    const disabled = isSettingDisabled(plugin, setting.key);
    const staticRow = setting.kind === "directory" || setting.kind === "file";
    const row = document.createElement(staticRow ? "div" : "label");
    row.className = `setting-row${disabled ? " disabled" : ""}`;
    if (staticRow) row.classList.add("static");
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
    if (setting.kind === "directory") {
      row.appendChild(renderDirectorySetting(plugin, setting.key, setting.accept ?? []));
    } else if (setting.kind === "file") {
      row.appendChild(renderFileSetting(plugin, setting));
    } else if (setting.kind === "select") {
      const select = document.createElement("select");
      const labels = setting.optionLabels ?? [];
      setting.options.forEach((option, index) => {
        const item = document.createElement("option");
        item.value = option;
        item.textContent = labels[index] ?? option;
        select.appendChild(item);
      });
      select.value = String(setting.value);
      select.disabled = disabled;
      select.addEventListener("change", () => {
        void updatePluginSetting(plugin.id, setting.key, select.value);
      });
      row.appendChild(select);
    } else if (setting.kind === "toggle") {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "switch";
      input.checked = Boolean(setting.value);
      input.disabled = disabled;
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
      input.disabled = disabled;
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
      input.disabled = disabled;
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
      input.disabled = disabled;
      bindDebouncedText(input, (value) => {
        void updatePluginSetting(plugin.id, setting.key, value);
      });
      row.appendChild(input);
    }
    pluginSettingsForm.appendChild(row);
  }
  if (plugin.hooks.build) appendPluginBuildRows(plugin.id);
  enhanceSelects(pluginSettingsForm);
  pluginSettingsForm.querySelectorAll<HTMLElement>(".setting-row.disabled").forEach((row) => {
    row.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>(
      "input, select, textarea, button",
    ).forEach((control) => {
      control.disabled = true;
    });
  });
}
