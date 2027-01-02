import assert from "node:assert/strict";
import {
  completionCursorOffset,
  completionResult,
  balancedRangeAt,
  balancedRangeForward,
  enclosingBalancedRange,
  environmentCompletion,
  lineContinuation,
  openEnvironments,
  syntaxExtension,
} from "../src/syntax";
import { accentForeground, clampFloat, clampNumber, isHexAccent, normalizeAccent, normalizePluginBuild, previewBg, settings } from "../src/app/settings";
import { buildSettingsFor } from "../src/app/plugin-build";
import { pluginApiHint, pluginApiHintFromError, pluginApiHintKey } from "../src/app/plugin-api";
import { startupFile } from "../src/app/storage";
import { shouldCollapseResize } from "../src/app/resize";

function context(before: string, explicit = false) {
  return {
    explicit,
    matchBefore(regex: RegExp) {
      const match = before.match(new RegExp(regex.source));
      if (!match || match.index === undefined) return null;
      return { from: match.index, to: before.length, text: match[0] };
    },
  };
}

const items = [
  { label: "alpha", insert: "@alpha", detail: "Alpha" },
  { label: "alphabet", insert: "@alphabet", detail: "Alphabet" },
];

const triggered = completionResult(context("@al") as never, items, "@");
assert.ok(triggered);
assert.equal(triggered.from, 0);
assert.equal(triggered.options.length, 2);
assert.equal(triggered.options[0].label, "alpha");
assert.equal(typeof triggered.options[0].apply, "function");
assert.equal(completionResult(context("al") as never, items, "@"), null);
assert.equal(completionResult(context("al", true) as never, items, "@")?.options.length, 2);
assert.equal(completionResult(context("#al") as never, items, "@"), null);

const heading = completionResult(
  context("He") as never,
  [{ label: "Heading", insert: "= Heading", detail: null }],
  null,
);
assert.ok(heading);
assert.equal(typeof heading.options[0].apply, "function");
assert.equal(completionCursorOffset("\\section{}"), 9);
assert.equal(completionCursorOffset("\\frac{}{}"), 6);
assert.equal(completionCursorOffset("include::[]"), 10);
assert.equal(completionCursorOffset("#import \"\""), 9);
assert.equal(completionCursorOffset(".SH "), 4);
assert.equal(completionCursorOffset("#figure(\n  \n)"), 11);

const newlineRules = [
  { pattern: String.raw`^[ \t]*\\begin\{(?:itemize|enumerate|description)\}[ \t]*$`, insert: "  \\item " },
  { pattern: String.raw`^[ \t]*\\item\b`, insert: "\\item " },
];
const indentRules = [{ pattern: String.raw`^[ \t]*%+[ \t]*` }];
const envRules = [
  {
    begin: String.raw`\\begin\{([^{}]+)\}`,
    end: String.raw`\\end\{([^{}]+)\}`,
    endPrefix: String.raw`\\end\{`,
  },
];
const texSyntax = {
  rules: [{ pattern: "^%.*$", token: "comment" }],
  completionTrigger: "\\",
  newline: newlineRules,
  indent: indentRules,
  environment: envRules,
  wordChars: "\\@",
  lineComment: "%",
};
assert.deepEqual(lineContinuation("    \\item hello", texSyntax), { insert: "\n    \\item ", autoIndent: 0 });
assert.deepEqual(lineContinuation("\\begin{itemize}", texSyntax), { insert: "\n  \\item ", autoIndent: 0 });
assert.deepEqual(lineContinuation("  plain", texSyntax), { insert: "\n  ", autoIndent: 2 });
assert.deepEqual(lineContinuation("  % comment", texSyntax), { insert: "\n  % ", autoIndent: 4 });
assert.equal(lineContinuation("\\itemize", texSyntax), null);
assert.equal(lineContinuation("plain", texSyntax), null);
assert.deepEqual(openEnvironments("\\begin{a}\\begin{b}\n", envRules, "%"), ["a", "b"]);
assert.deepEqual(openEnvironments("\\begin{a}\n\\end{a}", envRules, "%"), []);
assert.deepEqual(openEnvironments("% \\begin{a}\n", envRules, "%"), []);
const envContext = (text: string) => ({
  explicit: false,
  pos: text.length,
  state: { sliceDoc: (from: number, to: number) => text.slice(from, to) },
  matchBefore(regex: RegExp) {
    const match = text.match(regex);
    if (!match || match.index === undefined) return null;
    return { from: match.index, to: text.length, text: match[0] };
  },
});
const pairs = [
  { open: "{", close: "}" },
  { open: "[", close: "]" },
];
assert.deepEqual(balancedRangeForward("a{b[c]d}e", 1, pairs), { from: 1, to: 8 });
assert.deepEqual(balancedRangeAt("a{b[c]d}e", 2, pairs), { from: 1, to: 8 });
assert.deepEqual(balancedRangeAt("a{b[c]d}e", 6, pairs), { from: 3, to: 6 });
assert.deepEqual(balancedRangeAt("a{b[c]d}e", 7, pairs), { from: 1, to: 8 });
assert.deepEqual(enclosingBalancedRange("a{b[c]d}e", 4, pairs), { from: 3, to: 6 });
assert.equal(balancedRangeAt("abc", 1, pairs), null);
const envResult = environmentCompletion(envContext("\\begin{itemize}\n\\end{") as never, texSyntax);
assert.ok(envResult);
assert.equal(envResult.from, "\\begin{itemize}\n\\end{".length);
assert.equal(envResult.options[0].label, "itemize");
assert.equal(environmentCompletion(envContext("\\end{") as never, texSyntax), null);
assert.ok(syntaxExtension(texSyntax));
assert.deepEqual(syntaxExtension({ rules: [], completionTrigger: null }), []);

assert.equal(clampNumber("42", 10, 100, 50), 42);
assert.equal(clampNumber(999, 10, 100, 50), 100);
assert.equal(clampFloat(1.234, 1.2, 2.2, 1.6), 1.23);
assert.equal(isHexAccent("#0062ff"), true);
assert.equal(isHexAccent("blue"), false);
assert.equal(normalizeAccent("#AABBCC"), "#aabbcc");
assert.equal(normalizeAccent(" #0062ff "), "#0062ff");
assert.equal(normalizeAccent("blue"), "");
assert.equal(normalizeAccent("red"), "");
assert.equal(normalizeAccent("#12345"), "");
assert.equal(normalizeAccent(undefined), "");
assert.equal(settings.accent, "");
assert.equal(accentForeground("#ffffff"), "#111111");
assert.equal(accentForeground("#000000"), "#ffffff");
assert.equal(settings.fontSize, 14);
assert.equal(settings.downloadRules, "");
assert.equal(settings.documentTheme, "latex-code");
assert.equal(settings.textZoom, 100);
assert.equal(settings.textBackground, "theme");
assert.equal(settings.htmlZoom, 100);
assert.equal(settings.htmlBackground, "theme");
assert.equal(previewBg("dark"), "dark");
assert.equal(previewBg("bogus"), "theme");
assert.equal(settings.documentThemeCustom.light.keyword, "");
assert.equal(settings.documentThemeCustom.fontFamily, "");
assert.deepEqual(settings.pluginBuild, {});
assert.deepEqual(normalizePluginBuild({ demo: { buildTimeout: 999, autoShowLog: "problems", autoBuildOnSave: true }, "../bad": { buildTimeout: 10 } }), { demo: { autoBuildOnSave: true, autoShowLog: "problems", buildTimeout: 999 } });
assert.equal(buildSettingsFor("demo").buildTimeout, 180);
settings.pluginBuild = { demo: { buildTimeout: 300, autoShowLog: "never" } };
assert.equal(buildSettingsFor("demo").buildTimeout, 300);
assert.equal(buildSettingsFor("demo").autoShowLog, "never");
assert.equal(buildSettingsFor("other").buildTimeout, 180);
settings.pluginBuild = {};
assert.equal(pluginApiHint("v1.1", "v1.1"), null);
assert.equal(pluginApiHint("v1.0", "v1.1"), null);
assert.equal(pluginApiHint("v1.2", "v1.1"), "update");
assert.equal(pluginApiHint("v2.0", "v1.1"), "update");
assert.equal(pluginApiHint("v0.9", "v1.1"), "contact");
assert.equal(pluginApiHintFromError("plugin 'x' requires API v2.0, but this host provides v1.1"), "update");
assert.equal(pluginApiHintKey("update"), "plugins.apiUpdateHint");
assert.equal(pluginApiHintKey("contact"), "plugins.apiContactHint");
assert.equal(shouldCollapseResize(159, 160, true), true);
assert.equal(shouldCollapseResize(160, 160, true), false);
assert.equal(shouldCollapseResize(0, 80, true), true);
assert.equal(shouldCollapseResize(0, 80, false), false);
assert.equal(shouldCollapseResize(Number.NaN, 80, true), false);
assert.equal(startupFile("/arg.tex", "last", ["/recent.tex"]), "/arg.tex");
assert.equal(startupFile(null, "last", ["/recent.tex"]), "/recent.tex");
assert.equal(startupFile(null, "last", []), null);
assert.equal(startupFile(null, "none", ["/recent.tex"]), null);
console.log("syntax and settings tests: ok");
