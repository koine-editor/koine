import assert from "node:assert/strict";
import { expandInsertTemplate, lineIndent } from "../src/app/insert-template";

assert.deepEqual(expandInsertTemplate("plain", "ignored"), { text: "plain", cursor: 5 });
assert.equal(lineIndent("  \tvalue"), "  \t");
assert.equal(lineIndent("value"), "");

assert.deepEqual(expandInsertTemplate("\\section{{selection}${1}}", "Title"), {
  text: "\\section{Title}",
  cursor: 14,
});
assert.deepEqual(expandInsertTemplate("\\cite{{selection}${1}}", "key,other"), {
  text: "\\cite{key,other}",
  cursor: 15,
});
assert.deepEqual(expandInsertTemplate("[{selection}](${1})", "$&"), {
  text: "[$&]()",
  cursor: 5,
});
assert.deepEqual(expandInsertTemplate("a\n  b${1}\nc", "", "  "), {
  text: "a\n    b\n  c",
  cursor: 7,
});
assert.deepEqual(expandInsertTemplate("x${1}y${1}z", ""), {
  text: "xyz",
  cursor: 1,
});
assert.deepEqual(expandInsertTemplate("line\r\nnext${1}", ""), {
  text: "line\nnext",
  cursor: 9,
});
console.log("insert-template tests: ok");
