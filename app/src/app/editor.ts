import { basicSetup } from "codemirror";
import { Compartment, EditorState, Prec, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { acceptCompletion, autocompletion, completionStatus, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { indentUnit } from "@codemirror/language";
import { indentWithTab } from "@codemirror/commands";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PdfViewer, type PdfState } from "../pdf";
import { Presenter } from "../present";
import { editorThemeExtensions } from "../editor-themes";
import { enhanceSelects, refreshSelects, resetSelect } from "../selects";
import { applyTranslations, setLocale, t, type Locale } from "../i18n";
import { ABOUT_LICENSE, CREDIT_GROUPS } from "../about";
import { balancedRangeAt, completionResult, enclosingBalancedRange, environmentCompletion, lineContinuation, openEnvironments, syntaxExtension, type PluginSyntax } from "../syntax";
import { $ } from "./dom";
import { settings } from "./settings";
import { state } from "./state";
import { updateSyncButton } from "./viewer";
import { applyVisualSettings, renderAccentSwatches, setEditorFontSize } from "./layout";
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
  ".cm-tooltip.cm-tooltip-autocomplete > ul": {
    fontFamily: "var(--editor-font)",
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

interface AutoIndentState {
  pos: number;
  length: number;
}

const setAutoIndent = StateEffect.define<AutoIndentState | null>();

const autoIndentField = StateField.define<AutoIndentState | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setAutoIndent)) return effect.value;
    }
    if (!value) return null;
    if (tr.docChanged) return null;
    if (tr.selection) {
      const range = tr.state.selection.main;
      return range.empty && range.head === value.pos + value.length ? value : null;
    }
    return value;
  },
});

export function continueLineOnEnter(view: EditorView): boolean {
  if (completionStatus(view.state) === "active") return false;
  const range = view.state.selection.main;
  if (!range.empty) return false;
  const line = view.state.doc.lineAt(range.head);
  const before = view.state.sliceDoc(line.from, range.head);
  const syntax = activePlugin(state.currentPath)?.syntax;
  const continuation = lineContinuation(before, syntax);
  if (!continuation) return false;
  const anchor = range.head + continuation.insert.length;
  const effects =
    continuation.autoIndent > 0
      ? setAutoIndent.of({ pos: range.head + 1, length: continuation.autoIndent })
      : setAutoIndent.of(null);
  view.dispatch({
    changes: { from: range.head, to: range.head, insert: continuation.insert },
    selection: { anchor },
    userEvent: "input",
    effects,
  });
  return true;
}

export function deleteAutoIndent(view: EditorView): boolean {
  if (completionStatus(view.state) === "active") return false;
  const auto = view.state.field(autoIndentField, false);
  if (!auto) return false;
  const range = view.state.selection.main;
  if (!range.empty || range.head !== auto.pos + auto.length) return false;
  view.dispatch({
    changes: { from: auto.pos, to: auto.pos + auto.length },
    selection: { anchor: auto.pos },
    userEvent: "delete",
    effects: setAutoIndent.of(null),
  });
  return true;
}

export function autoCloseEnvironment(view: EditorView, from: number, text: string): boolean {
  if (text !== "{" || !view.state.selection.main.empty) return false;
  const syntax = activePlugin(state.currentPath)?.syntax;
  const rules = syntax?.environment ?? [];
  if (!rules.length) return false;
  const line = view.state.doc.lineAt(from);
  const lineBefore = view.state.sliceDoc(line.from, from);
  for (const rule of rules) {
    if (!rule.endPrefix) continue;
    let matched = false;
    try {
      matched = new RegExp(`(?:${rule.endPrefix})$`).test(`${lineBefore}{`);
    } catch {
      continue;
    }
    if (!matched) continue;
    const stack = openEnvironments(view.state.sliceDoc(0, from), [rule], syntax?.lineComment);
    const env = stack[stack.length - 1];
    if (!env) return false;
    const insert = `{${env}}`;
    view.dispatch({
      changes: { from, to: from, insert },
      selection: { anchor: from + insert.length },
      userEvent: "input.type",
    });
    return true;
  }
  return false;
}

export function selectBalancedDelimiters(view: EditorView): boolean {
  const pairs = activePlugin(state.currentPath)?.syntax.pair;
  const range = enclosingBalancedRange(view.state.doc.toString(), view.state.selection.main.head, pairs);
  if (!range) return false;
  view.dispatch({
    selection: { anchor: range.from, head: range.to },
    userEvent: "select",
  });
  return true;
}

export function pluginCompletionSource(context: CompletionContext): CompletionResult | null {
  const plugin = activePlugin(state.currentPath);
  const env = environmentCompletion(context, plugin?.syntax);
  if (env) return env;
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
      Prec.highest(
        keymap.of([
          { key: "Tab", run: acceptCompletion },
          { key: "Enter", run: continueLineOnEnter },
          { key: "Backspace", run: deleteAutoIndent },
          { key: "Mod-Shift-b", run: selectBalancedDelimiters },
          indentWithTab,
        ]),
      ),
      Prec.highest(
        EditorView.inputHandler.of((editorView, from, _to, text) =>
          autoCloseEnvironment(editorView, from, text),
        ),
      ),
      autoIndentField,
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
        if (update.selectionSet || update.docChanged) {
          updateCursorPos();
          update.view.dom.classList.toggle(
            "has-selection",
            !update.state.selection.main.empty,
          );
        }
      }),
    ],
  });
}

export const view = new EditorView({
  state: makeState("", null),
  parent: $("#editor"),
});

let editorWheelDelta = 0;

view.contentDOM.addEventListener("dblclick", (event) => {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos === null) return;
  const pairs = activePlugin(state.currentPath)?.syntax.pair;
  const range = balancedRangeAt(view.state.doc.toString(), pos, pairs);
  if (!range) return;
  event.preventDefault();
  view.dispatch({
    selection: { anchor: range.from, head: range.to },
    userEvent: "select.pointer",
  });
});

view.dom.addEventListener(
  "wheel",
  (event) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    editorWheelDelta += event.deltaY;
    const steps = Math.trunc(editorWheelDelta / 120);
    if (!steps) return;
    editorWheelDelta -= steps * 120;
    setEditorFontSize(settings.fontSize - steps);
  },
  { passive: false },
);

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

export function syncSelectionHighlight() {
  view.dom.classList.toggle("has-selection", !view.state.selection.main.empty);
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
