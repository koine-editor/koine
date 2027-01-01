import type { StreamParser } from "@codemirror/language";

export const bibtexMode: StreamParser<Record<string, never>> = {
  startState: () => ({}),
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.peek() === "%") {
      stream.skipToEnd();
      return "comment";
    }
    if (stream.sol() && stream.peek() === "@") {
      stream.next();
      stream.eatWhile(/[\w-]/);
      if (stream.peek() === "{") stream.next();
      return "keyword";
    }
    if (stream.match(/^[A-Za-z][\w-]*(?=\s*=)/)) return "variable";
    if (stream.match(/^(?:=|\{|\}|,)/)) return "punctuation";
    if (stream.match(/^"(?:[^"\\]|\\.)*"/)) return "string";
    if (stream.match(/^[A-Za-z][\w-]*/)) return "atom";
    if (stream.match(/^-?\d+/)) return "number";
    stream.next();
    return null;
  },
};

export const asciidocMode: StreamParser<Record<string, never>> = {
  startState: () => ({}),
  token(stream) {
    if (stream.sol()) {
      if (stream.match(/^\/\/.*$/)) return "comment";
      if (stream.match(/^=+\s+.*$/)) return "header";
      if (stream.match(/^:[A-Za-z0-9_-]+:.*$/)) return "variable";
      if (stream.match(/^\[.*\]\s*$/)) return "meta";
      if (stream.match(/^(?:-{4,}|\.{4,}|={4,}|\*{4,}|_{4,})\s*$/)) return "meta";
      if (stream.match(/^\s*(?:\*+|-|\.+|\d+\.)\s+/)) return "operator";
    }
    if (stream.eatSpace()) return null;
    if (stream.match(/^https?:\/\/\S+/)) return "url";
    if (stream.match(/^link:[^\[]*\[[^\]]*\]/)) return "link";
    if (stream.match(/^(?:image|include|ifdef|ifndef|endif)::?[^\n]*/)) return "meta";
    if (stream.match(/^\*\*?[^*\n]+\*\*?/)) return "strong";
    if (stream.match(/^__?[^_\n]+__?/)) return "emphasis";
    if (stream.match(/^`[^`\n]+`/)) return "monospace";
    stream.next();
    return null;
  },
};
