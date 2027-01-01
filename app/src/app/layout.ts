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
import { $, accentSwatches, editorPane, previewPane, settingFontSize, settingUiFontSize, sidebar, workspace } from "./dom";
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

export const SIDEBAR_MIN_WIDTH = 160;
export const BUILD_PANEL_MIN_HEIGHT = 80;

export function setSidebarWidth(width: number) {
  const workspaceWidth = workspace.getBoundingClientRect().width || 1000;
  const max = Math.max(
    SIDEBAR_MIN_WIDTH,
    Math.min(520, Math.round(workspaceWidth * 0.6)),
  );
  settings.sidebarWidth = clampNumber(
    width,
    SIDEBAR_MIN_WIDTH,
    max,
    DEFAULT_SETTINGS.sidebarWidth,
  );
  document.documentElement.style.setProperty(
    "--sidebar-width",
    `${settings.sidebarWidth}px`,
  );
}

export function setSplitRatio(ratio: number) {
  settings.splitRatio = clampFloat(ratio, 0.2, 0.95, DEFAULT_SETTINGS.splitRatio);
  applySplit();
}

export function setBuildPanelHeight(height: number) {
  const max = Math.max(
    BUILD_PANEL_MIN_HEIGHT,
    Math.min(600, Math.round(window.innerHeight * 0.6)),
  );
  settings.buildPanelHeight = clampNumber(
    height,
    BUILD_PANEL_MIN_HEIGHT,
    max,
    DEFAULT_SETTINGS.buildPanelHeight,
  );
  document.documentElement.style.setProperty(
    "--build-panel-height",
    `${settings.buildPanelHeight}px`,
  );
}

export interface ResizerCollapse {
  armClass: string;
  capture: () => void;
  isArmed: (event: PointerEvent) => boolean;
  restore: () => void;
  collapse: () => void;
}

export function attachResizer(
  handle: HTMLElement,
  onDrag: (event: PointerEvent) => void,
  onEnd: () => void,
  collapse?: ResizerCollapse,
) {
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    const root = document.documentElement;
    root.classList.add("resizing");
    root.classList.add(handle.classList.contains("horizontal") ? "resizing-row" : "resizing-col");
    collapse?.capture();
    let armed = false;
    const move = (ev: PointerEvent) => {
      if (collapse) {
        armed = collapse.isArmed(ev);
        document.body.classList.toggle(collapse.armClass, armed);
        if (armed) {
          const guide = document.getElementById("collapse-guide");
          const rect = handle.getBoundingClientRect();
          if (guide) {
            if (handle.classList.contains("horizontal")) {
              guide.style.setProperty("--guide-left", `${Math.round(rect.left)}px`);
              guide.style.setProperty("--guide-width", `${Math.round(rect.width)}px`);
            } else {
              guide.style.setProperty("--guide-top", `${Math.round(rect.top)}px`);
              guide.style.setProperty("--guide-height", `${Math.round(rect.height)}px`);
            }
          }
        }
      }
      onDrag(ev);
    };
    const finish = (ev: PointerEvent) => {
      try {
        handle.releasePointerCapture(ev.pointerId);
      } catch {
        // pointer capture already released
      }
      handle.classList.remove("dragging");
      root.classList.remove("resizing", "resizing-col", "resizing-row");
      if (collapse) document.body.classList.remove(collapse.armClass);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", finish);
      handle.removeEventListener("pointercancel", finish);
      if (collapse) {
        if (ev.type === "pointerup" && armed) {
          collapse.restore();
          collapse.collapse();
          return;
        }
        if (ev.type === "pointercancel") {
          collapse.restore();
          return;
        }
      }
      onEnd();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
  });
}

export function applyUiFontSize() {
  document.documentElement.style.fontSize = `${settings.uiFontSize}px`;
}

export function setEditorFontSize(value: number) {
  const next = clampNumber(value, 10, 24, DEFAULT_SETTINGS.fontSize);
  if (next === settings.fontSize) return;
  settings.fontSize = next;
  persistSettings();
  document.documentElement.style.setProperty("--editor-font-size", `${next}px`);
  settingFontSize.value = String(next);
  setStatus(t("status.editorFontSize", { size: next }));
}

export function setUiFontSize(value: number) {
  const next = clampNumber(value, 10, 20, DEFAULT_SETTINGS.uiFontSize);
  settings.uiFontSize = next;
  persistSettings();
  applyUiFontSize();
  settingUiFontSize.value = String(next);
  setStatus(t("status.uiFontSize", { size: next }));
}

export function adjustUiFontSize(delta: number) {
  setUiFontSize(settings.uiFontSize + delta);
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
  root.style.setProperty("--editor-cursor-width", `${settings.cursorWidth}px`);
  applyUiFontSize();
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
