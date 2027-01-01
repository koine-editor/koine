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
import { state } from "./state";
import type { FormatSpec } from "./types";
import { setStatus } from "./ui";
import { view } from "./editor";
import { activePlugin } from "./profile";

export function formatPlaceholder(kind: string): string {
  if (kind === "heading") return t("format.headingPlaceholder");
  if (kind === "bold" || kind === "italic") return t("format.textPlaceholder");
  if (kind === "code") return "code";
  if (kind === "math") return "x";
  if (kind === "link") return "https://";
  return "";
}

export async function applyFormat(kind: string) {
  if (!state.currentPath) return;
  const plugin = activePlugin(state.currentPath);
  const sel = view.state.selection.main;
  const selected = view.state.sliceDoc(sel.from, sel.to);
  let spec: FormatSpec | null = null;
  if (plugin?.hooks.format) {
    try {
      spec = await invoke<FormatSpec | null>("plugin_format", {
        pluginId: plugin.id,
        action: kind,
        selection: selected,
      });
    } catch (e) {
      setStatus(String(e));
      return;
    }
  }
  if (!spec) return;

  const wrap = (before: string, after: string, placeholder: string) => {
    const inner = selected || placeholder;
    const insert = before + inner + after;
    const start = sel.from + before.length;
    const end = start + inner.length;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: start, head: end },
    });
    view.focus();
  };

  const linePrefix = (prefix: string) => {
    const line = view.state.doc.lineAt(sel.from);
    const pos = line.from;
    view.dispatch({
      changes: { from: pos, insert: prefix },
      selection: { anchor: sel.from + prefix.length },
    });
    view.focus();
  };

  if (typeof spec.line_prefix === "string") {
    linePrefix(spec.line_prefix);
    return;
  }
  if (typeof spec.before === "string" && typeof spec.after === "string") {
    wrap(spec.before, spec.after, formatPlaceholder(kind));
  }
}
