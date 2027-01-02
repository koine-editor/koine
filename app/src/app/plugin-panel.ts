import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t } from "../i18n";
import { settings, persistSettings, DEFAULT_SETTINGS } from "./settings";
import { state } from "./state";
import type { PluginPanelInfo } from "./types";
import { view } from "./editor";
import { persistActiveTab, renderDocTabList, updateTitle } from "./docs";
import { runAnalysis } from "./sidebar";
import { attachResizer } from "./layout";
import { setStatus } from "./ui";
import { renderMarkdown } from "./panel-markdown";
import { initPluginReview } from "./editor-review";

interface PanelItem {
  label?: string;
  command?: string;
  args?: Record<string, unknown>;
  style?: string;
  disabled?: boolean;
  value?: unknown;
  tone?: string;
  title?: string;
  subtitle?: string;
  badge?: string;
}

interface PanelBlock {
  kind?: string;
  text?: string;
  tone?: string;
  from?: string;
  copy?: boolean;
  title?: string;
  subtitle?: string;
  lines?: { op?: string; text?: string }[];
  items?: PanelItem[];
  label?: string;
  placeholder?: string;
  submitLabel?: string;
  command?: string;
  args?: Record<string, unknown>;
  value?: string;
  chips?: PanelItem[];
  hint?: string;
  multiline?: boolean;
  disabled?: boolean;
  streaming?: boolean;
}

let panels: PluginPanelInfo[] = [];
let sidebar: HTMLElement;
let resizer: HTMLElement;
let tabs: HTMLElement;
let content: HTMLElement;
let toggleBtn: HTMLButtonElement;
let renderToken = 0;
let commandBusy = false;

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function panelKey(panel: PluginPanelInfo): string {
  return `${panel.pluginId}:${panel.panelId}`;
}

function currentPanel(): PluginPanelInfo | null {
  if (!panels.length) return null;
  return (
    panels.find((panel) => panelKey(panel) === settings.pluginPanelActive) ?? panels[0]
  );
}

export function documentSnapshot() {
  const selection = view.state.selection.main;
  return {
    path: state.currentPath,
    text: view.state.doc.toString(),
    selectionText: view.state.sliceDoc(selection.from, selection.to),
    selectionFrom: selection.from,
    selectionTo: selection.to,
    dirty: state.dirty,
  };
}

function applyPanelWidth() {
  const width = Math.min(640, Math.max(220, settings.pluginPanelWidth));
  document.documentElement.style.setProperty("--plugin-panel-width", `${width}px`);
}

function applyVisibility(animate = false) {
  const hasPanels = panels.length > 0;
  const visible = hasPanels && settings.pluginPanelVisible;
  toggleBtn.classList.toggle("active", visible);
  toggleBtn.setAttribute("aria-expanded", String(visible));
  if (!hasPanels) {
    sidebar.hidden = true;
    resizer.hidden = true;
    sidebar.classList.add("collapsed");
    resizer.classList.add("collapsed");
    sidebar.inert = true;
    resizer.tabIndex = -1;
    applyPanelWidth();
    return;
  }
  const wasHidden = sidebar.hidden;
  sidebar.hidden = false;
  resizer.hidden = false;
  sidebar.inert = !visible;
  resizer.tabIndex = visible ? 0 : -1;
  resizer.setAttribute("aria-hidden", String(!visible));
  if (animate && visible && wasHidden) {
    sidebar.classList.add("collapsed");
    resizer.classList.add("collapsed");
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (settings.pluginPanelVisible && panels.length > 0 && !sidebar.hidden) {
          sidebar.classList.remove("collapsed");
          resizer.classList.remove("collapsed");
        }
      });
    });
  } else {
    sidebar.classList.toggle("collapsed", !visible);
    resizer.classList.toggle("collapsed", !visible);
  }
  applyPanelWidth();
}

function renderTabs() {
  tabs.replaceChildren();
  const active = currentPanel();
  for (const panel of panels) {
    const btn = createElement("button", "plugin-panel-tab");
    btn.type = "button";
    btn.dataset.key = panelKey(panel);
    btn.setAttribute("role", "tab");
    const isActive = active && panelKey(panel) === panelKey(active);
    btn.classList.toggle("active", Boolean(isActive));
    btn.setAttribute("aria-selected", String(Boolean(isActive)));
    if (panel.icon) {
      const img = createElement("img", "plugin-panel-tab-icon");
      img.src = panel.icon;
      img.alt = "";
      btn.appendChild(img);
    }
    btn.appendChild(createElement("span", "", panel.title || panel.pluginName));
    btn.addEventListener("click", () => {
      settings.pluginPanelActive = panelKey(panel);
      persistSettings();
      renderTabs();
      void renderActivePanel();
    });
    tabs.appendChild(btn);
  }
}

function copyButton(text: string): HTMLButtonElement {
  const btn = createElement("button", "plugin-panel-copy", t("pluginPanel.copy"));
  btn.type = "button";
  btn.addEventListener("click", () => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    btn.textContent = t("pluginPanel.copied");
    window.setTimeout(() => {
      btn.textContent = t("pluginPanel.copy");
    }, 1200);
  });
  return btn;
}

async function runCommand(command: string, args: Record<string, unknown> = {}) {
  const panel = currentPanel();
  if (!panel || commandBusy) return;
  commandBusy = true;
  content.classList.add("busy");
  try {
    await invoke("plugin_panel_command", {
      pluginId: panel.pluginId,
      panelId: panel.panelId,
      command,
      args,
      document: documentSnapshot(),
    });
    commandBusy = false;
    content.classList.remove("busy");
    await renderActivePanel();
  } catch (error) {
    commandBusy = false;
    content.classList.remove("busy");
    content.appendChild(createElement("div", "plugin-panel-error", t("pluginPanel.commandFailed", { error: String(error) })));
  }
}

function renderButtons(block: PanelBlock) {
  const row = createElement("div", "plugin-panel-buttons");
  for (const item of block.items ?? []) {
    if (!item.label || !item.command) continue;
    const btn = createElement("button", "small-btn plugin-panel-button", item.label);
    btn.type = "button";
    if (item.style === "danger") btn.classList.add("danger");
    if (item.style === "primary") btn.classList.add("primary");
    btn.disabled = Boolean(item.disabled);
    btn.addEventListener("click", () => void runCommand(item.command ?? "", item.args ?? {}));
    row.appendChild(btn);
  }
  return row;
}

function renderInput(block: PanelBlock) {
  const outer = createElement("div", "plugin-panel-input-wrap");
  const card = createElement("div", "plugin-panel-input-card");
  if (block.label) card.appendChild(createElement("div", "plugin-panel-input-label", block.label));
  const input = createElement("textarea", "plugin-panel-input");
  input.rows = block.multiline ? 3 : 2;
  input.placeholder = block.placeholder ?? "";
  input.value = block.value ?? "";
  input.disabled = Boolean(block.disabled);
  const foot = createElement("div", "plugin-panel-input-foot");
  const chips = block.chips ?? [];
  if (chips.length > 0) {
    const chipRow = createElement("div", "plugin-panel-input-chips");
    for (const chip of chips) {
      if (!chip.label || !chip.command) continue;
      const btn = createElement("button", "plugin-panel-chip", chip.label);
      btn.type = "button";
      btn.disabled = Boolean(block.disabled || chip.disabled);
      if (chip.style === "primary") btn.classList.add("primary");
      btn.addEventListener("click", () => void runCommand(chip.command ?? "", chip.args ?? {}));
      chipRow.appendChild(btn);
    }
    foot.appendChild(chipRow);
  }
  const sendLabel = block.submitLabel ?? t("pluginPanel.send");
  const submit = createElement("button", "plugin-panel-send");
  submit.type = "button";
  submit.title = sendLabel;
  submit.setAttribute("aria-label", sendLabel);
  submit.innerHTML =
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const send = () => {
    const value = input.value.trim();
    if (!value || commandBusy || block.disabled) return;
    input.value = "";
    void runCommand(block.command ?? "send", { ...(block.args ?? {}), text: value });
  };
  submit.addEventListener("click", send);
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    if (block.multiline) {
      if (!event.ctrlKey && !event.metaKey) return;
    } else if (event.shiftKey) {
      return;
    }
    event.preventDefault();
    send();
  });
  input.addEventListener("input", () => {
    submit.disabled = Boolean(block.disabled) || !input.value.trim();
  });
  submit.disabled = Boolean(block.disabled) || !input.value.trim();
  foot.appendChild(submit);
  card.append(input, foot);
  outer.appendChild(card);
  if (block.hint) outer.appendChild(createElement("div", "plugin-panel-input-hint", block.hint));
  return outer;
}

function renderFields(block: PanelBlock): HTMLElement {
  const wrap = createElement("div", "plugin-panel-fields");
  for (const item of block.items ?? []) {
    const row = createElement("div", "plugin-panel-field");
    row.appendChild(createElement("span", "plugin-panel-field-label", item.label ?? ""));
    row.appendChild(
      createElement("span", `plugin-panel-field-value${item.tone ? ` ${item.tone}` : ""}`, String(item.value ?? "")),
    );
    wrap.appendChild(row);
  }
  return wrap;
}

function renderList(block: PanelBlock): HTMLElement {
  const list = createElement("div", "plugin-panel-list");
  for (const item of block.items ?? []) {
    const row = createElement("div", `plugin-panel-list-item${item.tone ? ` ${item.tone}` : ""}`);
    const head = createElement("div", "plugin-panel-list-head");
    head.appendChild(createElement("strong", "", item.title ?? item.label ?? ""));
    if (item.badge) head.appendChild(createElement("span", "plugin-panel-list-badge", item.badge));
    row.appendChild(head);
    if (item.subtitle) row.appendChild(createElement("div", "plugin-panel-list-sub", item.subtitle));
    list.appendChild(row);
  }
  return list;
}

function renderMessage(block: PanelBlock): HTMLElement {
  const from = block.from === "user" ? "user" : block.from === "error" ? "error" : "ai";
  const row = createElement("div", `plugin-panel-message ${from}${block.streaming ? " streaming" : ""}`);
  if (from !== "user") {
    row.appendChild(
      createElement("span", "plugin-panel-message-who", from === "error" ? t("pluginPanel.errorRole") : t("pluginPanel.ai")),
    );
  }
  const body = createElement("div", "plugin-panel-message-body");
  if (from === "ai") {
    body.appendChild(renderMarkdown(block.text ?? ""));
  } else {
    body.textContent = block.text ?? "";
  }
  row.appendChild(body);
  if (block.copy && block.text) {
    const actions = createElement("div", "plugin-panel-message-actions");
    actions.appendChild(copyButton(block.text));
    row.appendChild(actions);
  }
  return row;
}

function renderBlock(block: PanelBlock): HTMLElement | null {
  if (!block || typeof block !== "object") return null;
  switch (block.kind) {
    case "text": {
      const node = createElement("div", `plugin-panel-text${block.tone ? ` ${block.tone}` : ""}`);
      node.textContent = block.text ?? "";
      return node;
    }
    case "heading":
      return createElement("h3", "plugin-panel-heading", block.text ?? "");
    case "hero": {
      const hero = createElement("div", "plugin-panel-hero");
      hero.appendChild(createElement("strong", "", block.title ?? ""));
      if (block.subtitle) hero.appendChild(createElement("span", "", block.subtitle));
      return hero;
    }
    case "fields":
      return renderFields(block);
    case "list":
      return renderList(block);
    case "empty":
      return createElement("div", "plugin-panel-empty", block.text ?? "");
    case "separator":
      return createElement("div", "plugin-panel-separator");
    case "message":
      return renderMessage(block);
    case "diff": {
      const card = createElement("div", "plugin-panel-diff");
      card.appendChild(createElement("div", "plugin-panel-diff-title", block.title ?? t("pluginPanel.changes")));
      const list = createElement("div", "plugin-panel-diff-lines");
      for (const line of block.lines ?? []) {
        const op = line.op === "+" || line.op === "-" ? line.op : " ";
        const row = createElement("div", `plugin-panel-diff-line ${op === "+" ? "add" : op === "-" ? "del" : "ctx"}`);
        row.textContent = `${op} ${line.text ?? ""}`;
        list.appendChild(row);
      }
      card.appendChild(list);
      return card;
    }
    case "buttons":
      return renderButtons(block);
    case "input":
      return renderInput(block);
    default:
      return null;
  }
}

function renderBlocks(blocks: unknown) {
  content.replaceChildren();
  if (!Array.isArray(blocks) || blocks.length === 0) {
    content.appendChild(createElement("div", "plugin-panel-empty", t("pluginPanel.empty")));
    return;
  }
  for (const block of blocks) {
    const node = renderBlock(block as PanelBlock);
    if (node) content.appendChild(node);
  }
  content.scrollTop = content.scrollHeight;
}

async function renderActivePanel() {
  const panel = currentPanel();
  const token = ++renderToken;
  if (!panel) {
    content.replaceChildren();
    return;
  }
  settings.pluginPanelActive = panelKey(panel);
  try {
    const blocks = await invoke<unknown>("plugin_panel_render", {
      pluginId: panel.pluginId,
      panelId: panel.panelId,
      document: documentSnapshot(),
    });
    if (token === renderToken) renderBlocks(blocks);
  } catch (error) {
    if (token !== renderToken) return;
    content.replaceChildren(
      createElement("div", "plugin-panel-error", t("pluginPanel.error", { error: String(error) })),
    );
  }
}

export async function refreshPluginPanels(): Promise<void> {
  if (!sidebar) return;
  try {
    panels = await invoke<PluginPanelInfo[]>("plugin_panels_list");
  } catch {
    panels = [];
  }
  if (!panels.some((panel) => panelKey(panel) === settings.pluginPanelActive)) {
    settings.pluginPanelActive = panels.length ? panelKey(panels[0]) : "";
  }
  toggleBtn.hidden = panels.length === 0;
  renderTabs();
  applyVisibility();
  if (!sidebar.hidden) await renderActivePanel();
}

export function togglePluginPanel(): void {
  if (!panels.length) return;
  settings.pluginPanelVisible = !settings.pluginPanelVisible;
  persistSettings();
  applyVisibility(true);
  if (settings.pluginPanelVisible) void renderActivePanel();
}

export function initPluginPanel(): void {
  const shortcutsRight = document.querySelector(".sb-right");
  if (!shortcutsRight) return;
  toggleBtn = createElement("button", "flat icon-btn active") as HTMLButtonElement;
  toggleBtn.type = "button";
  toggleBtn.id = "toggle-plugins";
  toggleBtn.hidden = true;
  toggleBtn.title = t("pluginPanel.toggle");
  toggleBtn.setAttribute("aria-label", t("pluginPanel.toggle"));
  toggleBtn.dataset.i18nTitle = "pluginPanel.toggle";
  toggleBtn.dataset.i18nLabel = "pluginPanel.toggle";
  toggleBtn.innerHTML =
    '<span class="icon-slot"><span class="ui-icon-mask" aria-hidden="true"></span><span class="ui-icon-fallback"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor"/><line x1="10" y1="2.5" x2="10" y2="13.5" stroke="currentColor"/></svg></span></span>';
  const profile = shortcutsRight.querySelector("#profile-wrap");
  shortcutsRight.insertBefore(toggleBtn, profile);

  resizer = createElement("div", "resizer");
  resizer.id = "plugin-resizer";
  resizer.setAttribute("role", "separator");
  resizer.setAttribute("aria-orientation", "vertical");
  resizer.tabIndex = 0;
  resizer.hidden = true;
  resizer.classList.add("collapsed");

  sidebar = createElement("aside");
  sidebar.id = "plugin-sidebar";
  sidebar.hidden = true;
  sidebar.classList.add("collapsed");
  sidebar.inert = true;
  const header = createElement("header", "plugin-sidebar-header");
  tabs = createElement("nav", "plugin-panel-tabs");
  tabs.setAttribute("role", "tablist");
  const close = createElement("button", "flat icon-btn plugin-panel-close", "\u00d7");
  close.type = "button";
  close.id = "plugin-panel-close";
  close.title = t("pluginPanel.close");
  close.setAttribute("aria-label", t("pluginPanel.close"));
  close.dataset.i18nTitle = "pluginPanel.close";
  close.dataset.i18nLabel = "pluginPanel.close";
  close.addEventListener("click", () => {
    settings.pluginPanelVisible = false;
    persistSettings();
    applyVisibility(true);
  });
  header.append(tabs, close);
  content = createElement("div", "plugin-panel-content");
  content.id = "plugin-panel-content";
  sidebar.append(header, content);

  const workspace = document.querySelector<HTMLElement>("#workspace");
  if (!workspace) return;
  workspace.append(resizer, sidebar);

  toggleBtn.addEventListener("click", togglePluginPanel);
  attachResizer(
    resizer,
    (event) => {
      const rect = workspace.getBoundingClientRect();
      const width = Math.round(rect.right - event.clientX);
      settings.pluginPanelWidth = Math.min(640, Math.max(220, width));
      applyPanelWidth();
    },
    () => persistSettings(),
  );

  void listen<{ pluginId: string; panelId: string; blocks: unknown }>(
    "plugin-panel-update",
    (event) => {
      const panel = currentPanel();
      if (!panel) return;
      const payload = event.payload;
      if (payload.pluginId === panel.pluginId && payload.panelId === panel.panelId) {
        renderBlocks(payload.blocks);
      }
    },
  );
  void listen<{ pluginId: string; message: string; level?: string }>("plugin-notify", (event) => {
    if (event.payload?.message) setStatus(event.payload.message);
  });
  void listen<{ pluginId: string; panelId: string }>("plugin-panel-show", (event) => {
    const panel = panels.find(
      (item) =>
        item.pluginId === event.payload?.pluginId && item.panelId === event.payload?.panelId,
    );
    if (!panel) return;
    settings.pluginPanelActive = panelKey(panel);
    settings.pluginPanelVisible = true;
    persistSettings();
    renderTabs();
    applyVisibility(true);
    void renderActivePanel();
  });
  void listen<{ pluginId: string; panelId?: string | null }>("plugin-panel-refresh", (event) => {
    const panel = currentPanel();
    if (!panel) return;
    const payload = event.payload;
    if (
      payload.pluginId === panel.pluginId &&
      (!payload.panelId || payload.panelId === panel.panelId)
    ) {
      void renderActivePanel();
    }
  });
  void listen<{ pluginId: string }>("plugin-open-settings", (event) => {
    document.dispatchEvent(new CustomEvent("koine-open-plugin-settings", { detail: event.payload }));
  });
  void listen<{ pluginId: string; text: string }>("plugin-document-set", (event) => {
    const text = event.payload?.text;
    if (typeof text !== "string") return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      userEvent: "input",
    });
    persistActiveTab();
    updateTitle();
    renderDocTabList();
    runAnalysis();
    setStatus(t("pluginPanel.documentUpdated"));
  });
  initPluginReview({
    findPanel: (pluginId, panelId) => {
      const found = panels.find(
        (item) => item.pluginId === pluginId && (!panelId || item.panelId === panelId),
      );
      return found ? { pluginId: found.pluginId, panelId: found.panelId } : null;
    },
    runCommand: (panel, command) =>
      invoke("plugin_panel_command", {
        pluginId: panel.pluginId,
        panelId: panel.panelId,
        command,
        args: {},
        document: documentSnapshot(),
      }),
    refreshPanel: renderActivePanel,
  });
  applyPanelWidth();
}

export function resetPluginPanelWidth(): void {
  settings.pluginPanelWidth = DEFAULT_SETTINGS.pluginPanelWidth;
  persistSettings();
  applyPanelWidth();
}
