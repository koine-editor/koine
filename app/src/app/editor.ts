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
import { $ } from "./dom";
import { settings } from "./settings";
import { state } from "./state";
import { updateSyncButton } from "./viewer";
import { applyVisualSettings, renderAccentSwatches } from "./layout";
import { setDirty } from "./docs";
import { activePlugin } from "./profile";
import { runAnalysis, scheduleAnalysis, updateCursorPos } from "./sidebar";
import { scheduleWatchSave } from "./build";

export const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

export const languageCompartment = new Compartment();

export const themeCompartment = new Compartment();

export const wrapCompartment = new Compartment();

export const tabCompartment = new Compartment();

export const editorTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--editor-font-size)" },
  ".cm-scroller": {
    fontFamily: "var(--editor-font)",
    lineHeight: "var(--editor-line-height)",
  },
  ".cm-content": { padding: "10px 0" },
  ".cm-gutters": { border: "none", paddingRight: "4px" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 14px" },
  "&.cm-focused": { outline: "none" },
  ".cm-tooltip": {
    border: "1px solid var(--border)",
    backgroundColor: "var(--pane)",
    color: "var(--fg)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-fg)",
  },
});

export function resolvedTheme(): "light" | "dark" {
  if (settings.theme === "light" || settings.theme === "dark") return settings.theme;
  return darkQuery.matches ? "dark" : "light";
}

export function themeExtensions(): Extension[] {
  return editorThemeExtensions();
}

export function tabExtensions(): Extension[] {
  return [
    EditorState.tabSize.of(settings.tabSize),
    indentUnit.of(" ".repeat(settings.tabSize)),
  ];
}

export function languageExtension(path: string | null): Extension {
  return syntaxExtension(activePlugin(path)?.syntax);
}

export function pluginCompletionSource(context: CompletionContext): CompletionResult | null {
  const plugin = activePlugin(state.currentPath);
  return completionResult(
    context,
    plugin?.completion ?? [],
    plugin?.syntax.completionTrigger ?? null,
  );
}

export function makeState(doc: string, path: string | null): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      basicSetup,
      autocompletion({ override: [pluginCompletionSource] }),
      languageCompartment.of(languageExtension(path)),
      themeCompartment.of(themeExtensions()),
      wrapCompartment.of(settings.lineWrap ? EditorView.lineWrapping : []),
      tabCompartment.of(tabExtensions()),
      editorTheme,
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          if (!state.suppressDirty) {
            setDirty(true);
            scheduleAnalysis();
            if (state.watchRunning) scheduleWatchSave();
          }
        }
        if (update.selectionSet || update.docChanged) updateCursorPos();
      }),
    ],
  });
}

export const view = new EditorView({
  state: makeState("", null),
  parent: $("#editor"),
});

export function applyEditorExtensions() {
  view.dispatch({
    effects: [
      themeCompartment.reconfigure(themeExtensions()),
      wrapCompartment.reconfigure(settings.lineWrap ? EditorView.lineWrapping : []),
      tabCompartment.reconfigure(tabExtensions()),
      languageCompartment.reconfigure(languageExtension(state.currentPath)),
    ],
  });
}

export function applyEditorLanguage() {
  view.dispatch({
    effects: languageCompartment.reconfigure(languageExtension(state.currentPath)),
  });
  updateSyncButton();
  runAnalysis();
}

darkQuery.addEventListener("change", () => {
  if (settings.theme === "system") {
    applyVisualSettings();
    renderAccentSwatches();
  }
});
