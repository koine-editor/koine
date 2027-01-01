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
import { $, accentSwatches, editorPane, previewPane, settingZoom, sidebar, workspace } from "./dom";
import { ACCENTS, DEFAULT_SETTINGS, PDF_BACKGROUNDS, accentForeground, clampFloat, clampNumber, isHexAccent, isPresetAccent, persistSettings, settings } from "./settings";
import { state } from "./state";
import { setStatus } from "./ui";
import { applyEditorExtensions, resolvedTheme } from "./editor";
import { viewer } from "./viewer";
import { syncThemeIcons } from "./ui-theme";
import { build } from "./build";

export function applySplit() {
  const mode = workspace.dataset.mode;
  if (mode === "preview") {
    editorPane.style.flex = "0 0 0";
    previewPane.style.flex = "1 1 0";
  } else if (mode === "edit") {
    editorPane.style.flex = "1 1 0";
    previewPane.style.flex = "0 0 0";
  } else {
    editorPane.style.flex = `${settings.splitRatio} 1 0`;
    previewPane.style.flex = `${1 - settings.splitRatio} 1 0`;
  }
}

export function setSidebarWidth(width: number) {
  const workspaceWidth = workspace.getBoundingClientRect().width || 1000;
  const max = Math.max(160, Math.min(520, Math.round(workspaceWidth * 0.6)));
  settings.sidebarWidth = clampNumber(width, 160, max, DEFAULT_SETTINGS.sidebarWidth);
  document.documentElement.style.setProperty(
    "--sidebar-width",
    `${settings.sidebarWidth}px`,
  );
}

export function setSplitRatio(ratio: number) {
  settings.splitRatio = clampFloat(ratio, 0.2, 0.8, DEFAULT_SETTINGS.splitRatio);
  applySplit();
}

export function setBuildPanelHeight(height: number) {
  const max = Math.max(80, Math.min(600, Math.round(window.innerHeight * 0.6)));
  settings.buildPanelHeight = clampNumber(height, 80, max, DEFAULT_SETTINGS.buildPanelHeight);
  document.documentElement.style.setProperty(
    "--build-panel-height",
    `${settings.buildPanelHeight}px`,
  );
}

export function attachResizer(
  handle: HTMLElement,
  onDrag: (event: PointerEvent) => void,
  onEnd: () => void,
) {
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    document.documentElement.classList.add("resizing");
    const move = (ev: PointerEvent) => onDrag(ev);
    const finish = (ev: PointerEvent) => {
      try {
        handle.releasePointerCapture(ev.pointerId);
      } catch {
        // pointer capture already released
      }
      handle.classList.remove("dragging");
      document.documentElement.classList.remove("resizing");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("pointercancel", finish);
      onEnd();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  });
}

export function applyUiZoom() {
  if (state.appliedUiZoom === settings.zoom) return;
  state.appliedUiZoom = settings.zoom;
  void invoke("set_ui_zoom", { scale: settings.zoom / 100 }).catch(() => {});
}

export function setUiZoom(value: number) {
  const next = clampNumber(value, 50, 300, DEFAULT_SETTINGS.zoom);
  settings.zoom = next;
  persistSettings();
  applyUiZoom();
  settingZoom.value = String(next);
  setStatus(t("status.zoom", { zoom: next }));
}

export function adjustUiZoom(delta: number) {
  setUiZoom(settings.zoom + delta);
}

export function applyVisualSettings() {
  const root = document.documentElement;
  const resolved = resolvedTheme();
  root.dataset.theme = resolved;
  root.dataset.documentStyle = "latex-code";
  root.dataset.uiStyle = settings.uiStyle || "carbon";
  syncThemeIcons();
  root.style.setProperty("--sidebar-width", `${settings.sidebarWidth}px`);
  root.style.setProperty("--build-panel-height", `${settings.buildPanelHeight}px`);
  applySplit();
  root.style.setProperty("--editor-font-size", `${settings.fontSize}px`);
  if (settings.fontFamily.trim()) {
    root.style.setProperty("--editor-font", settings.fontFamily.trim());
  } else {
    root.style.removeProperty("--editor-font");
  }
  if (settings.uiFontFamily.trim()) {
    root.style.setProperty("--ui-font", settings.uiFontFamily.trim());
  } else {
    root.style.removeProperty("--ui-font");
  }
  root.style.setProperty("--editor-line-height", String(settings.lineHeight));
  if (isHexAccent(settings.accent)) {
    root.style.setProperty("--accent", settings.accent);
    root.style.setProperty("--accent-fg", accentForeground(settings.accent));
  } else if (settings.accent === "blue") {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--accent-fg");
  } else {
    const accent = ACCENTS[settings.accent] ?? ACCENTS.blue;
    root.style.setProperty("--accent", resolved === "dark" ? accent.dark : accent.light);
    root.style.setProperty("--accent-fg", "#ffffff");
  }
  root.dataset.lineNumbers = settings.showLineNumbers ? "on" : "off";
  root.dataset.highlightLine = settings.highlightCurrentLine ? "on" : "off";
  const pdfBg = PDF_BACKGROUNDS[settings.pdfBackground];
  if (pdfBg) root.style.setProperty("--pdf-bg", pdfBg);
  else root.style.removeProperty("--pdf-bg");
  applyEditorExtensions();
  void viewer.applyDefaultZoom(settings.pdfZoom);
  applyUiZoom();
}

export const ACCENT_LABEL_KEYS: Record<string, string> = {
  blue: "settings.accentBlue",
  green: "settings.accentGreen",
  purple: "settings.accentPurple",
  orange: "settings.accentOrange",
  red: "settings.accentRed",
};

export function presetAccentColor(key: string): string {
  const accent = ACCENTS[key] ?? ACCENTS.blue;
  return resolvedTheme() === "dark" ? accent.dark : accent.light;
}

export function updateAccentSelection() {
  accentSwatches
    .querySelectorAll<HTMLButtonElement>("button.accent-swatch")
    .forEach((btn) => {
      const selected = btn.dataset.accent === settings.accent;
      btn.classList.toggle("selected", selected);
      btn.setAttribute("aria-pressed", String(selected));
    });
  const customWrap = accentSwatches.querySelector<HTMLElement>(".accent-swatch-custom");
  const customInput = accentSwatches.querySelector<HTMLInputElement>("#setting-accent-custom");
  if (customWrap && customInput) {
    const customSelected = isHexAccent(settings.accent);
    customWrap.classList.toggle("selected", customSelected);
    customInput.value = customSelected ? settings.accent : presetAccentColor("blue");
  }
}

export function selectAccent(value: string) {
  if (!isPresetAccent(value) && !isHexAccent(value)) return;
  const normalized = isHexAccent(value) ? value.toLowerCase() : value;
  if (settings.accent === normalized) return;
  settings.accent = normalized;
  persistSettings();
  applyVisualSettings();
  updateAccentSelection();
}

export function renderAccentSwatches() {
  accentSwatches.replaceChildren();
  Object.keys(ACCENTS).forEach((key) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "accent-swatch";
    btn.dataset.accent = key;
    const label = t(ACCENT_LABEL_KEYS[key] ?? "settings.accent");
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.style.background = presetAccentColor(key);
    btn.addEventListener("click", () => selectAccent(key));
    accentSwatches.appendChild(btn);
  });
  const wrap = document.createElement("label");
  wrap.className = "accent-swatch-custom";
  const label = t("settings.accentCustom");
  wrap.title = label;
  const input = document.createElement("input");
  input.type = "color";
  input.id = "setting-accent-custom";
  input.setAttribute("aria-label", label);
  input.addEventListener("input", () => selectAccent(input.value));
  wrap.appendChild(input);
  accentSwatches.appendChild(wrap);
  updateAccentSelection();
}
