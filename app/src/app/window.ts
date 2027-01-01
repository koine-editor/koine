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
import { $, platform, winCloseBtn, winMaxBtn, winMinBtn, windowResizeEls } from "./dom";

export const appWindow = getCurrentWindow();

export async function syncFullscreenMark() {
  if (platform !== "macos") return;
  try {
    const on = await appWindow.isFullscreen();
    if (on) document.documentElement.dataset.windowFullscreen = "";
    else delete document.documentElement.dataset.windowFullscreen;
  } catch {
    // no window backend
  }
}

export function initWindow(): void {
window.addEventListener(
  "wheel",
  (event) => {
    if (event.ctrlKey || event.metaKey) event.preventDefault();
  },
  { passive: false, capture: true },
);
for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
  window.addEventListener(type, (event) => event.preventDefault(), {
    passive: false,
    capture: true,
  });
}
for (const type of ["touchstart", "touchmove"]) {
  window.addEventListener(
    type,
    (event) => {
      if ((event as TouchEvent).touches.length > 1) event.preventDefault();
    },
    { passive: false, capture: true },
  );
}
if (platform === "macos") {
  void invoke<number | null>("native_titlebar_height")
    .then((height) => {
      if (typeof height === "number") {
        document.documentElement.style.setProperty(
          "--native-titlebar-height",
          `${height}px`,
        );
      }
    })
    .catch(() => {});
}
void appWindow.onResized(() => {
  void syncFullscreenMark();
});
void syncFullscreenMark();
winMinBtn.addEventListener("click", () => {
  void appWindow.minimize().catch(() => {});
});
winMaxBtn.addEventListener("click", () => {
  void appWindow.toggleMaximize().catch(() => {});
});
winCloseBtn.addEventListener("click", () => {
  void appWindow.close().catch(() => {});
});
for (const handle of windowResizeEls) {
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const direction = handle.dataset.resize;
    if (!direction) return;
    void appWindow
      .startResizeDragging(
        direction as Parameters<typeof appWindow.startResizeDragging>[0],
      )
      .catch(() => {});
  });
}
}
