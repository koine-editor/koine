import { invoke } from "@tauri-apps/api/core";
import { getLocale, t } from "../i18n";
import { localized } from "./onboarding-state";
import { pluginTabTools } from "./dom";
import { settings } from "./settings";
import { browseToolPath, probeToolCommands, saveToolPath } from "./tool-paths";
import type { CatalogPlugin, ToolProbe } from "./types";

interface ToolEntry {
  command: string;
  plugins: string[];
  description: string;
}

let catalog: CatalogPlugin[] | null = null;
let loading = false;
let loadError = "";
let probing = false;
let probes: Record<string, ToolProbe> = {};
let probeToken = 0;

function entriesFromCatalog(): ToolEntry[] {
  const map = new Map<string, ToolEntry>();
  for (const plugin of catalog ?? []) {
    for (const tool of plugin.tools ?? []) {
      for (const raw of tool.commands ?? []) {
        const command = raw.trim();
        if (!command) continue;
        const existing = map.get(command);
        if (existing) {
          if (!existing.plugins.includes(plugin.name)) existing.plugins.push(plugin.name);
          continue;
        }
        map.set(command, {
          command,
          plugins: [plugin.name],
          description: localized(tool.description, getLocale()),
        });
      }
    }
  }
  for (const command of Object.keys(settings.toolPaths)) {
    if (!map.has(command)) {
      map.set(command, { command, plugins: [], description: "" });
    }
  }
  return Array.from(map.values());
}

export function toolSearchText(): string {
  return entriesFromCatalog()
    .map((entry) => `${entry.command} ${entry.plugins.join(" ")} ${entry.description}`)
    .join(" ");
}

async function refreshProbes(entries: ToolEntry[]): Promise<void> {
  const token = ++probeToken;
  probing = true;
  const result = await probeToolCommands(entries.map((entry) => entry.command));
  if (token !== probeToken) return;
  probes = result;
  probing = false;
}

async function startLoad(): Promise<void> {
  loading = true;
  loadError = "";
  renderPluginTools();
  try {
    catalog = await invoke<CatalogPlugin[]>("plugin_catalog", { rules: settings.downloadRules });
  } catch (error) {
    catalog = null;
    loadError = String(error);
  }
  loading = false;
  if (catalog) await refreshProbes(entriesFromCatalog());
  renderPluginTools();
}

function toolStatus(command: string): { text: string; className: string } {
  if (probing && !probes[command]) return { text: t("ob.checking"), className: "neutral" };
  const probe = probes[command];
  if (probe?.found) {
    return {
      text: probe.version ? `${t("tools.found")} \u00b7 ${probe.version}` : t("tools.found"),
      className: "found",
    };
  }
  return { text: t("tools.missing"), className: "missing" };
}

function button(label: string, className: string, onClick: () => void, disabled = false) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = label;
  el.disabled = disabled;
  el.addEventListener("click", onClick);
  return el;
}

export function renderPluginTools(): void {
  const host = pluginTabTools;
  host.replaceChildren();
  const note = document.createElement("p");
  note.className = "settings-note tool-path-note";
  note.textContent = t("tools.note");
  host.appendChild(note);
  if (!catalog) {
    if (loadError) {
      const error = document.createElement("div");
      error.className = "plugin-empty plugin-error";
      error.textContent = t("tools.loadFailed", { error: loadError });
      host.appendChild(error);
      host.appendChild(button(t("tools.retry"), "small-btn", () => void startLoad()));
    } else {
      const loadingEl = document.createElement("div");
      loadingEl.className = "plugin-empty";
      loadingEl.textContent = t("tools.loading");
      host.appendChild(loadingEl);
      if (!loading) void startLoad();
    }
    return;
  }
  const entries = entriesFromCatalog();
  if (entries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "plugin-empty";
    empty.textContent = t("tools.empty");
    host.appendChild(empty);
    return;
  }
  const head = document.createElement("div");
  head.className = "tool-path-head";
  head.appendChild(button(t("ob.checkAgain"), "small-btn", () => {
    void (async () => {
      await refreshProbes(entriesFromCatalog());
      renderPluginTools();
    })();
  }, probing));
  host.appendChild(head);
  const list = document.createElement("div");
  list.className = "tool-path-list";
  for (const entry of entries) {
    const row = document.createElement("div");
    row.className = "tool-path-row";
    row.dataset.search = `${entry.command} ${entry.plugins.join(" ")} ${entry.description}`;
    const info = document.createElement("div");
    info.className = "tool-path-info";
    const command = document.createElement("code");
    command.className = "tool-path-command";
    command.textContent = entry.command;
    const meta = document.createElement("span");
    meta.className = "tool-path-meta";
    meta.textContent = entry.plugins.length ? entry.plugins.join(" \u00b7 ") : t("tools.customTool");
    if (entry.description) meta.title = entry.description;
    const status = document.createElement("span");
    const state = toolStatus(entry.command);
    status.className = `tool-path-status ${state.className}`;
    status.textContent = state.text;
    info.append(command, meta, status);
    const control = document.createElement("div");
    control.className = "tool-path-control";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "text-input tool-path-input";
    input.spellcheck = false;
    input.value = settings.toolPaths[entry.command] ?? "";
    const placeholder = t("tools.pathPlaceholder", { command: entry.command });
    input.placeholder = placeholder;
    input.title = placeholder;
    input.setAttribute("aria-label", placeholder);
    const commit = async (value: string) => {
      input.value = value;
      await saveToolPath(entry.command, value);
      await refreshProbes(entriesFromCatalog());
      renderPluginTools();
    };
    input.addEventListener("change", () => void commit(input.value));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        input.blur();
      }
    });
    control.appendChild(input);
    control.appendChild(button(t("tools.browse"), "small-btn", () => {
      void (async () => {
        const picked = await browseToolPath(entry.command, t("tools.browseTitle", { command: entry.command }));
        if (picked) await commit(picked);
      })();
    }));
    control.appendChild(button(t("tools.clear"), "small-btn", () => void commit(""), !settings.toolPaths[entry.command]));
    row.append(info, control);
    list.appendChild(row);
  }
  host.appendChild(list);
}
