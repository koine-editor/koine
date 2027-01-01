import { StreamLanguage, type StreamParser } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";

export interface SyntaxRule {
  pattern: string;
  token: string;
  sol?: boolean;
}

export interface NewlineRule {
  pattern: string;
  insert: string;
}

export interface IndentRule {
  pattern: string;
}

export interface EnvironmentRule {
  begin: string;
  end: string;
  endPrefix?: string | null;
}

export interface PairRule {
  open: string;
  close: string;
}

export interface PluginSyntax {
  rules: SyntaxRule[];
  completionTrigger: string | null;
  newline?: NewlineRule[];
  indent?: IndentRule[];
  environment?: EnvironmentRule[];
  pair?: PairRule[];
  wordChars?: string | null;
  lineComment?: string | null;
}

export interface CompletionEntry {
  label: string;
  insert: string | null;
  detail: string | null;
}

interface CompiledRule {
  regex: RegExp;
  token: string;
}

function compileRules(rules: SyntaxRule[], sol: boolean): CompiledRule[] {
  const out: CompiledRule[] = [];
  for (const rule of rules) {
    if (Boolean(rule.sol) !== sol) continue;
    try {
      out.push({ regex: new RegExp(rule.pattern), token: rule.token });
    } catch {
      // Invalid rules are rejected by the host; ignore any that still slip through.
    }
  }
  return out;
}

function matchRule(stream: { string: string; pos: number; match: (text: string, consume?: boolean, caseInsensitive?: boolean) => boolean | RegExpMatchArray | null }, regex: RegExp): boolean {
  const match = stream.string.slice(stream.pos).match(regex);
  if (!match || match.index !== 0 || match[0].length === 0) return false;
  stream.match(match[0], true, true);
  return true;
}

export function syntaxExtension(syntax: PluginSyntax | null | undefined): Extension {
  const extensions: Extension[] = [];
  const rules = syntax?.rules ?? [];
  if (rules.length) {
    const solRules = compileRules(rules, true);
    const inlineRules = compileRules(rules, false);
    const parser: StreamParser<Record<string, never>> = {
      startState: () => ({}),
      token(stream) {
        if (stream.sol()) {
          for (const rule of solRules) {
            if (matchRule(stream, rule.regex)) return rule.token;
          }
        }
        if (stream.eatSpace()) return null;
        for (const rule of inlineRules) {
          if (matchRule(stream, rule.regex)) return rule.token;
        }
        stream.next();
        return null;
      },
    };
    extensions.push(StreamLanguage.define(parser));
  }
  const data: Record<string, unknown> = {};
  if (syntax?.wordChars) data.wordChars = syntax.wordChars;
  if (syntax?.lineComment) data.commentTokens = { line: syntax.lineComment };
  if (Object.keys(data).length) {
    extensions.push(EditorState.languageData.of(() => [data]));
  }
  return extensions.length === 1 ? extensions[0] : extensions;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function completionCursorOffset(text: string): number {
  let pair = -1;
  for (const candidate of ["{}", "[]", "<>", "\"\""]) {
    const index = text.indexOf(candidate);
    if (index >= 0 && (pair < 0 || index < pair)) pair = index;
  }
  if (pair >= 0) return pair + 1;
  const blank = /\n[ \t]*\n/.exec(text);
  if (blank) return blank.index + blank[0].length - 1;
  return text.length;
}

function applyCompletionText(text: string) {
  const offset = completionCursorOffset(text);
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + offset },
    });
  };
}

function matchAtStart(pattern: string, text: string): string | null {
  try {
    const match = new RegExp(pattern).exec(text);
    if (match && match.index === 0 && match[0].length > 0) return match[0];
  } catch {
    // Invalid rules are rejected by the host; ignore any that still slip through.
  }
  return null;
}

export interface ContinuationResult {
  insert: string;
  autoIndent: number;
}

export function indentPrefix(
  lineBefore: string,
  rules: IndentRule[] | null | undefined,
): string | null {
  if (rules?.length) {
    for (const rule of rules) {
      const prefix = matchAtStart(rule.pattern, lineBefore);
      if (prefix) return prefix;
    }
  }
  const indent = /^[ \t]*/.exec(lineBefore)?.[0] ?? "";
  return indent.length ? indent : null;
}

export function lineContinuation(
  lineBefore: string,
  syntax: PluginSyntax | null | undefined,
): ContinuationResult | null {
  const indent = /^[ \t]*/.exec(lineBefore)?.[0] ?? "";
  for (const rule of syntax?.newline ?? []) {
    let matched = false;
    try {
      matched = new RegExp(rule.pattern).test(lineBefore);
    } catch {
      // Invalid rules are rejected by the host; ignore any that still slip through.
    }
    if (matched) return { insert: `\n${indent}${rule.insert}`, autoIndent: 0 };
  }
  const prefix = indentPrefix(lineBefore, syntax?.indent);
  if (!prefix) return null;
  return { insert: `\n${prefix}`, autoIndent: prefix.length };
}

function stripLineComments(text: string, prefix: string | null | undefined): string {
  if (!prefix) return text;
  const chars = text.split("");
  let index = 0;
  while (index < text.length) {
    if (text.startsWith(prefix, index)) {
      let slashes = 0;
      for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) slashes++;
      if (slashes % 2 === 1) {
        index += prefix.length;
        continue;
      }
      while (index < chars.length && chars[index] !== "\n") {
        chars[index] = " ";
        index++;
      }
      continue;
    }
    index++;
  }
  return chars.join("");
}

export function openEnvironments(
  text: string,
  rules: EnvironmentRule[] | null | undefined,
  lineComment?: string | null,
): string[] {
  if (!rules?.length) return [];
  const cleaned = stripLineComments(text, lineComment);
  const events: { index: number; end: number; kind: "begin" | "end"; name: string }[] = [];
  for (const rule of rules) {
    for (const [kind, pattern] of [
      ["begin", rule.begin],
      ["end", rule.end],
    ] as const) {
      let regex: RegExp;
      try {
        regex = new RegExp(pattern, "g");
      } catch {
        continue;
      }
      let match: RegExpExecArray | null;
      while ((match = regex.exec(cleaned))) {
        if (match[0].length === 0) {
          regex.lastIndex++;
          continue;
        }
        const name = (match[1] ?? "").trim();
        if (!name) continue;
        events.push({ index: match.index, end: match.index + match[0].length, kind, name });
      }
    }
  }
  events.sort((a, b) => a.index - b.index || b.end - a.end);
  const stack: string[] = [];
  for (const event of events) {
    if (event.kind === "begin") {
      stack.push(event.name);
    } else if (stack[stack.length - 1] === event.name) {
      stack.pop();
    } else {
      const index = stack.lastIndexOf(event.name);
      if (index >= 0) stack.length = index;
    }
  }
  return stack;
}

function pairForOpen(ch: string, pairs: PairRule[]): PairRule | null {
  return pairs.find((pair) => pair.open === ch) ?? null;
}

function pairForClose(ch: string, pairs: PairRule[]): PairRule | null {
  return pairs.find((pair) => pair.close === ch) ?? null;
}

export function balancedRangeForward(
  doc: string,
  from: number,
  pairs: PairRule[] | null | undefined,
): { from: number; to: number } | null {
  if (!pairs?.length || from < 0 || from >= doc.length) return null;
  const first = pairForOpen(doc[from], pairs);
  if (!first) return null;
  const stack: string[] = [first.close];
  for (let i = from + 1; i < doc.length; i++) {
    const ch = doc[i];
    if (stack[stack.length - 1] === ch) {
      stack.pop();
      if (!stack.length) return { from, to: i + 1 };
      continue;
    }
    const open = pairForOpen(ch, pairs);
    if (open) stack.push(open.close);
  }
  return null;
}

export function balancedRangeAt(
  doc: string,
  pos: number,
  pairs: PairRule[] | null | undefined,
): { from: number; to: number } | null {
  if (!pairs?.length) return null;
  for (const candidate of [pos, pos - 1]) {
    if (candidate < 0 || candidate >= doc.length) continue;
    const ch = doc[candidate];
    if (!pairForOpen(ch, pairs) && !pairForClose(ch, pairs)) continue;
    if (pairForOpen(ch, pairs)) {
      const range = balancedRangeForward(doc, candidate, pairs);
      if (range) return range;
    } else {
      const openChar = pairForClose(ch, pairs)?.open;
      if (!openChar) continue;
      const stack: string[] = [openChar];
      for (let i = candidate - 1; i >= 0; i--) {
        const cur = doc[i];
        if (stack[stack.length - 1] === cur) {
          stack.pop();
          if (!stack.length) return { from: i, to: candidate + 1 };
          continue;
        }
        const close = pairForClose(cur, pairs);
        if (close) stack.push(close.open);
      }
    }
  }
  return null;
}

export function enclosingBalancedRange(
  doc: string,
  pos: number,
  pairs: PairRule[] | null | undefined,
): { from: number; to: number } | null {
  if (!pairs?.length) return null;
  const expected: string[] = [];
  for (let i = Math.min(pos, doc.length) - 1; i >= 0; i--) {
    const ch = doc[i];
    const close = pairForClose(ch, pairs);
    if (close) {
      expected.push(close.open);
      continue;
    }
    const open = pairForOpen(ch, pairs);
    if (!open) continue;
    if (expected.length && expected[expected.length - 1] === open.open) {
      expected.pop();
      continue;
    }
    if (!expected.length) {
      const range = balancedRangeForward(doc, i, pairs);
      if (range && range.to >= pos) return range;
    }
  }
  return null;
}

export function environmentCompletion(
  context: CompletionContext,
  syntax: PluginSyntax | null | undefined,
): CompletionResult | null {
  const rules = syntax?.environment ?? [];
  if (!rules.length) return null;
  for (const rule of rules) {
    if (!rule.endPrefix) continue;
    let match: ReturnType<CompletionContext["matchBefore"]> = null;
    let prefixMatch: RegExpExecArray | null = null;
    try {
      match = context.matchBefore(new RegExp(`(?:${rule.endPrefix})([^\\s{}]*)$`));
      if (!match) continue;
      prefixMatch = new RegExp(`^(?:${rule.endPrefix})`).exec(match.text);
    } catch {
      continue;
    }
    if (!prefixMatch) continue;
    const typedFrom = match.from + prefixMatch[0].length;
    const stack = openEnvironments(
      context.state.sliceDoc(0, typedFrom),
      [rule],
      syntax?.lineComment,
    );
    if (!stack.length) continue;
    const typed = context.state.sliceDoc(typedFrom, context.pos).toLowerCase();
    const unique: string[] = [];
    for (let i = stack.length - 1; i >= 0; i--) {
      const name = stack[i];
      if (!unique.includes(name) && name.toLowerCase().startsWith(typed)) unique.push(name);
    }
    if (!unique.length) continue;
    const hasClose = context.state.sliceDoc(context.pos, context.pos + 1) === "}";
    return {
      from: typedFrom,
      filter: false,
      options: unique.map((name) => ({
        label: name,
        detail: "environment",
        apply: applyCompletionText(hasClose ? name : `${name}}`),
        type: "keyword" as const,
      })),
    };
  }
  return null;
}

export function completionResult(
  context: CompletionContext,
  items: CompletionEntry[],
  trigger: string | null,
): CompletionResult | null {
  if (!items.length) return null;
  const prefixTrigger = trigger ? escapeRegex(trigger) : "";
  const triggerPart = prefixTrigger ? `(?:${prefixTrigger})?` : "";
  const body = "[A-Za-z0-9_.*:-]*";
  const word = context.matchBefore(new RegExp(`${triggerPart}${body}$`));
  if (!word) return null;
  const raw = word.text;
  if (!raw && !context.explicit) return null;
  if (trigger && !raw.startsWith(trigger) && !context.explicit) return null;
  const prefix = trigger && raw.startsWith(trigger) ? raw.slice(trigger.length) : raw;
  if (!prefix && !context.explicit && !raw) return null;
  const lower = prefix.toLowerCase();
  const options = items
    .filter((item) => item.label.toLowerCase().startsWith(lower))
    .slice(0, 80)
    .map((item) => ({
      label: item.label,
      detail: item.detail ?? undefined,
      apply: applyCompletionText(item.insert ?? item.label),
      type: "keyword" as const,
    }));
  if (!options.length) return null;
  return {
    from: word.from,
    options,
    // Filtering is manual, so re-run on each keystroke as the prefix grows.
    filter: false,
  };
}
