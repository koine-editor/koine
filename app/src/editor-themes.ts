import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";

const baseColorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--doc-editor-bg, var(--editor-bg))",
    color: "var(--doc-editor-fg, var(--fg))",
  },
  ".cm-gutters": {
    backgroundColor: "var(--doc-editor-bg, var(--editor-bg))",
    color: "var(--doc-editor-gutter, var(--muted))",
    border: "none",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--doc-editor-active-line, var(--active-line))",
  },
  "&.cm-editor.has-selection .cm-activeLine": {
    backgroundColor: "transparent",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--doc-editor-active-line, var(--active-line))",
    color: "var(--doc-editor-fg, var(--fg))",
  },
  "&.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-editor .cm-selectionLayer .cm-selectionBackground": {
    backgroundColor: "var(--doc-editor-selection, var(--selection))",
  },
  ".cm-content": {
    caretColor: "var(--doc-editor-fg, var(--fg))",
  },
  "&.cm-editor .cm-cursor, &.cm-editor .cm-dropCursor": {
    borderLeftColor: "var(--doc-editor-fg, var(--fg))",
    borderLeftWidth: "var(--editor-cursor-width, 2px)",
    marginLeft: "calc(var(--editor-cursor-width, 2px) / -2)",
  },
});

const highlight = HighlightStyle.define([
  {
    tag: [
      t.keyword,
      t.modifier,
      t.operatorKeyword,
      t.controlKeyword,
      t.definitionKeyword,
    ],
    color: "var(--doc-syntax-keyword, var(--accent))",
  },
  {
    tag: [t.string, t.special(t.string), t.regexp, t.escape],
    color: "var(--doc-syntax-string, var(--accent))",
  },
  {
    tag: [t.comment, t.lineComment, t.blockComment],
    color: "var(--doc-syntax-comment, var(--muted))",
    fontStyle: "italic",
  },
  {
    tag: [t.number, t.bool, t.null],
    color: "var(--doc-syntax-number, var(--accent))",
  },
  {
    tag: [
      t.typeName,
      t.className,
      t.namespace,
      t.function(t.variableName),
      t.definition(t.variableName),
    ],
    color: "var(--doc-syntax-function, var(--accent))",
  },
  {
    tag: [t.heading, t.strong, t.macroName],
    color: "var(--doc-syntax-keyword, var(--accent))",
    fontWeight: "600",
  },
  {
    tag: [t.link, t.url, t.tagName, t.labelName],
    color: "var(--doc-syntax-tag, var(--accent))",
  },
  {
    tag: [
      t.attributeName,
      t.attributeValue,
      t.propertyName,
      t.atom,
      t.meta,
      t.processingInstruction,
    ],
    color: "var(--doc-syntax-tag, var(--accent))",
  },
  {
    tag: [t.operator, t.punctuation, t.bracket, t.brace, t.squareBracket, t.paren],
    color: "var(--doc-syntax-attr, var(--doc-editor-fg, var(--fg)))",
  },
  {
    tag: [t.emphasis],
    fontStyle: "italic",
  },
  {
    tag: [t.invalid],
    color: "var(--danger)",
  },
]);

export function editorThemeExtensions(): Extension[] {
  return [baseColorTheme, syntaxHighlighting(highlight)];
}
