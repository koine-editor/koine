import { StreamLanguage, type StreamParser } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";

export interface SyntaxRule {
  pattern: string;
  token: string;
  sol?: boolean;
}

export interface PluginSyntax {
  rules: SyntaxRule[];
  completionTrigger: string | null;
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
  const rules = syntax?.rules ?? [];
  if (!rules.length) return [];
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
  return StreamLanguage.define(parser);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
      apply: item.insert ?? item.label,
      type: "keyword" as const,
    }));
  if (!options.length) return null;
  return {
    from: word.from,
    options,
    filter: false,
    validFor: new RegExp(`^${triggerPart}${body}$`),
  };
}
