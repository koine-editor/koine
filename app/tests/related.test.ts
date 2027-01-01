import assert from "node:assert/strict";
import { resolveRelated } from "../src/app/related";

const rules = [
  { pattern: "^\\\\input\\{([^}]+)\\}", target_group: 1, extension: "tex" },
  { pattern: "^\\\\include\\{([^}]+)\\}", target_group: 1, extension: "tex" },
  { pattern: "\\{\\{<\\s*include\\s+([^>\\s]+)\\s*>\\}\\}", target_group: 1, extension: "qmd" },
];
const text = [
  "% \\input{commented}",
  "\\input{chapters/intro}",
  "\\include{chapters/intro.tex}",
  "\\input{notes.txt}",
  "{{< include _part.qmd >}}",
  "\\input{../shared/macro}",
].join("\n");
const files = resolveRelated("/work/book/main.tex", text, rules);
assert.deepEqual(files, [
  "/work/book/chapters/intro.tex",
  "/work/book/notes.txt",
  "/work/book/_part.qmd",
  "/work/shared/macro.tex",
]);
assert.deepEqual(resolveRelated("/work/a.tex", "\\input{a}", rules), []);
assert.deepEqual(resolveRelated("/work/a.tex", "\\input{b}", []), []);
assert.deepEqual(
  resolveRelated("C:\\work\\a.tex", "\\input{sub/b}", rules),
  ["C:/work/sub/b.tex"],
);
assert.deepEqual(
  resolveRelated("/work/main.tex", "\\subimport{chapters/}{part}", [
    {
      pattern: "^\\s*\\\\subimport\\s*\\{([^}]*)\\}\\s*\\{([^}]+)\\}",
      prefix_group: 1,
      target_group: 2,
      extension: "tex",
    },
  ]),
  ["/work/chapters/part.tex"],
);
console.log("related files tests: ok");
