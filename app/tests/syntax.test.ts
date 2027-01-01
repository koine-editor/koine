import assert from "node:assert/strict";
import { completionResult, syntaxExtension } from "../src/syntax";
import { accentForeground, clampFloat, clampNumber, isHexAccent, settings } from "../src/app/settings";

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
assert.equal(triggered.options[0].apply, "@alpha");
assert.equal(completionResult(context("al") as never, items, "@"), null);
assert.equal(completionResult(context("al", true) as never, items, "@")?.options.length, 2);
assert.equal(completionResult(context("#al") as never, items, "@"), null);

const heading = completionResult(
  context("He") as never,
  [{ label: "Heading", insert: "= Heading", detail: null }],
  null,
);
assert.ok(heading);
assert.equal(heading.options[0].apply, "= Heading");

assert.ok(syntaxExtension({ rules: [{ pattern: "^%.*$", token: "comment" }], completionTrigger: null }));
assert.deepEqual(syntaxExtension({ rules: [], completionTrigger: null }), []);

assert.equal(clampNumber("42", 10, 100, 50), 42);
assert.equal(clampNumber(999, 10, 100, 50), 100);
assert.equal(clampFloat(1.234, 1.2, 2.2, 1.6), 1.23);
assert.equal(isHexAccent("#0062ff"), true);
assert.equal(isHexAccent("blue"), false);
assert.equal(accentForeground("#ffffff"), "#111111");
assert.equal(accentForeground("#000000"), "#ffffff");
assert.equal(settings.fontSize, 14);
console.log("syntax and settings tests: ok");
