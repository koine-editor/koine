import { listen } from "@tauri-apps/api/event";
import { t } from "../i18n";
import { editorPane } from "./dom";

export interface ReviewDiffLine {
  op?: string;
  text?: string;
}

export interface ReviewActionResult {
  error?: string;
}

export interface ReviewAction {
  label: string;
  run: () => Promise<string | null | void> | string | null | void;
}

export interface EditorReviewSpec {
  title: string;
  text?: string;
  diffLines?: ReviewDiffLine[];
  accept?: ReviewAction;
  reject?: ReviewAction;
  closeLabel?: string;
  onClose?: () => void;
}

interface ActiveReview {
  spec: EditorReviewSpec;
  view: "diff" | "result";
  busy: boolean;
  error: string;
}

interface ReviewEventAction {
  label?: string;
  command?: string;
}

export interface PluginReviewEvent {
  pluginId?: string;
  panelId?: string;
  title?: string;
  text?: string;
  diff?: ReviewDiffLine[];
  accept?: ReviewEventAction;
  reject?: ReviewEventAction;
}

export interface PluginReviewPanel {
  pluginId: string;
  panelId: string;
}

export interface PluginReviewHooks {
  findPanel: (pluginId: string, panelId?: string) => PluginReviewPanel | null;
  runCommand: (panel: PluginReviewPanel, command: string) => Promise<unknown>;
  refreshPanel: () => Promise<void>;
}

let root: HTMLDivElement | null = null;
let active: ActiveReview | null = null;
let keyHandler: ((event: KeyboardEvent) => void) | null = null;
let lastFocus: HTMLElement | null = null;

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

export function lineDiff(before: string, after: string): ReviewDiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  if (n * m <= 1_500_000) {
    const width = m + 1;
    const dp = new Int32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * width + j] =
          a[i] === b[j]
            ? dp[(i + 1) * width + j + 1] + 1
            : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
      }
    }
    const out: ReviewDiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        out.push({ op: " ", text: a[i] });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        out.push({ op: "-", text: a[i] });
        i += 1;
      } else {
        out.push({ op: "+", text: b[j] });
        j += 1;
      }
    }
    while (i < n) out.push({ op: "-", text: a[i++] });
    while (j < m) out.push({ op: "+", text: b[j++] });
    return out;
  }
  let start = 0;
  while (start < n && start < m && a[start] === b[start]) start += 1;
  let endA = n - 1;
  let endB = m - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }
  const out: ReviewDiffLine[] = [];
  for (let k = 0; k < start; k += 1) out.push({ op: " ", text: a[k] });
  for (let k = start; k <= endA; k += 1) out.push({ op: "-", text: a[k] });
  for (let k = start; k <= endB; k += 1) out.push({ op: "+", text: b[k] });
  for (let k = endA + 1; k < n; k += 1) out.push({ op: " ", text: a[k] });
  return out;
}

function ensureRoot(): HTMLDivElement | null {
  if (root) return root;
  if (!editorPane) return null;
  root = document.createElement("div");
  root.id = "editor-review";
  root.className = "editor-review";
  root.hidden = true;
  root.tabIndex = -1;
  editorPane.appendChild(root);
  return root;
}

function hasDiffLines(spec: EditorReviewSpec): boolean {
  return Array.isArray(spec.diffLines) && spec.diffLines.length > 0;
}

function hasResultText(spec: EditorReviewSpec): boolean {
  return typeof spec.text === "string";
}

function renderBody(container: HTMLElement, spec: EditorReviewSpec, view: "diff" | "result") {
  if (view === "diff" && hasDiffLines(spec)) {
    const list = el("div", "editor-review-diff");
    for (const line of spec.diffLines ?? []) {
      const op = line.op === "+" || line.op === "-" ? line.op : " ";
      const row = el(
        "div",
        `editor-review-line ${op === "+" ? "add" : op === "-" ? "del" : "ctx"}`,
      );
      row.append(
        el("span", "editor-review-op", op),
        el("span", "editor-review-code", line.text ?? ""),
      );
      list.appendChild(row);
    }
    container.appendChild(list);
    return;
  }
  container.appendChild(el("pre", "editor-review-text", spec.text ?? ""));
}

function render() {
  if (!active) return;
  const container = ensureRoot();
  if (!container) return;
  const { spec, view, busy, error } = active;
  container.replaceChildren();

  const bar = el("div", "editor-review-bar");
  bar.appendChild(el("strong", "editor-review-title", spec.title));
  if (hasDiffLines(spec) && hasResultText(spec)) {
    const modes = el("div", "editor-review-modes");
    for (const [key, label] of [
      ["diff", t("review.changes")],
      ["result", t("review.result")],
    ] as const) {
      const button = el("button", `editor-review-mode${view === key ? " active" : ""}`, label);
      button.type = "button";
      button.addEventListener("click", () => {
        if (!active || active.view === key) return;
        active.view = key;
        render();
      });
      modes.appendChild(button);
    }
    bar.appendChild(modes);
  }
  bar.appendChild(el("span", "spacer"));
  if (spec.accept) {
    const button = el("button", "small-btn editor-review-accept", spec.accept.label);
    button.type = "button";
    button.disabled = busy;
    button.addEventListener("click", () => void runAction("accept"));
    bar.appendChild(button);
  }
  if (spec.reject) {
    const button = el("button", "small-btn editor-review-reject", spec.reject.label);
    button.type = "button";
    button.disabled = busy;
    button.addEventListener("click", () => void runAction("reject"));
    bar.appendChild(button);
  }
  const closeLabel = spec.closeLabel ?? t("review.close");
  const close = el("button", "flat icon-btn editor-review-close", "\u00d7");
  close.type = "button";
  close.title = closeLabel;
  close.setAttribute("aria-label", closeLabel);
  close.addEventListener("click", closeEditorReview);
  bar.appendChild(close);
  container.appendChild(bar);

  const errorEl = el("div", "editor-review-error", error);
  errorEl.hidden = !error;
  container.appendChild(errorEl);

  const body = el("div", "editor-review-body");
  renderBody(body, spec, view);
  container.appendChild(body);
}

async function runAction(kind: "accept" | "reject") {
  if (!active || active.busy) return;
  const action = kind === "accept" ? active.spec.accept : active.spec.reject;
  if (!action) return;
  active.busy = true;
  active.error = "";
  render();
  try {
    const result = await action.run();
    if (!active) return;
    if (typeof result === "string" && result) {
      active.busy = false;
      active.error = result;
      render();
      return;
    }
    closeEditorReview();
  } catch (failure) {
    if (!active) return;
    active.busy = false;
    active.error = String(failure);
    render();
  }
}

export function openEditorReview(spec: EditorReviewSpec) {
  const container = ensureRoot();
  if (!container) return;
  if (active) closeEditorReview();
  lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  active = {
    spec,
    view: hasDiffLines(spec) ? "diff" : "result",
    busy: false,
    error: "",
  };
  const editor = document.getElementById("editor");
  if (editor) editor.inert = true;
  keyHandler = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !active) return;
    event.preventDefault();
    event.stopPropagation();
    closeEditorReview();
  };
  document.addEventListener("keydown", keyHandler, true);
  render();
  container.hidden = false;
  container.focus({ preventScroll: true });
}

export function closeEditorReview() {
  if (!active) return;
  const spec = active.spec;
  active = null;
  if (root) {
    root.hidden = true;
    root.replaceChildren();
  }
  const editor = document.getElementById("editor");
  if (editor) editor.inert = false;
  if (keyHandler) {
    document.removeEventListener("keydown", keyHandler, true);
    keyHandler = null;
  }
  spec.onClose?.();
  if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
  lastFocus = null;
}

export function initPluginReview(hooks: PluginReviewHooks) {
  void listen<PluginReviewEvent>("plugin-review-open", (event) => {
    const payload = event.payload;
    if (!payload || typeof payload.pluginId !== "string" || typeof payload.text !== "string") {
      return;
    }
    const panel = hooks.findPanel(payload.pluginId, payload.panelId);
    if (!panel) return;
    const action = (item?: ReviewEventAction): ReviewAction | undefined => {
      if (!item || typeof item.command !== "string" || !item.command) return undefined;
      const command = item.command;
      return {
        label:
          typeof item.label === "string" && item.label ? item.label : t("review.apply"),
        run: async (): Promise<string | null> => {
          try {
            const result = await hooks.runCommand(panel, command);
            await hooks.refreshPanel();
            if (result && typeof result === "object" && (result as { ok?: boolean }).ok === false) {
              const message = (result as { error?: unknown }).error;
              return typeof message === "string" && message ? message : t("review.failed");
            }
            return null;
          } catch (failure) {
            return String(failure);
          }
        },
      };
    };
    openEditorReview({
      title: payload.title || t("review.title"),
      text: payload.text,
      diffLines: Array.isArray(payload.diff) ? payload.diff : undefined,
      accept: action(payload.accept),
      reject: action(payload.reject),
    });
  });
}
