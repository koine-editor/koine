import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const mainRoot = path.resolve(here, "../..");
const roots = [mainRoot, ...process.argv.slice(2).map((arg) => path.resolve(arg))];

const skipDirs = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "gen",
  "build",
  ".deps",
  "release",
  "__pycache__",
  "e2e/dist",
]);
const lineExtensions = new Set([
  ".rs", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".html", ".lua", ".py", ".sh",
  ".toml", ".json", ".yml", ".yaml", ".md",
]);
const asciiExtensions = new Set([".rs", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".lua", ".py", ".sh", ".html"]);
const skipFiles = new Set(["package-lock.json", "Cargo.lock"]);
let checked = 0;
let failures = 0;

function walk(root, dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full);
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name) || rel === "app/e2e/dist" || rel === "koine-plugins") continue;
      walk(root, full);
      continue;
    }
    if (!entry.isFile() || skipFiles.has(entry.name)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!lineExtensions.has(ext)) continue;
    if (full.endsWith("docs/theme-package.md") || full.endsWith("README.zh-CN.md")) {
      // Documentation files are still covered by the line limit.
    }
    const text = fs.readFileSync(full, "utf8");
    const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    checked++;
    if (lines >= 600) {
      console.error(`audit-source: ${rel}: ${lines} lines (limit is under 600, root ${root})`);
      failures++;
    }
    if (root === mainRoot && asciiExtensions.has(ext) && !rel.startsWith("app/e2e/dist")) {
      if ([...text].some((ch) => ch.charCodeAt(0) > 127)) {
        console.error(`audit-source: ${rel}: non-ASCII characters in source`);
        failures++;
      }
    }
  }
}

for (const root of roots) {
  if (fs.existsSync(root)) walk(root, root);
}
if (failures) {
  console.error(`audit-source: ${failures} failure(s)`);
  process.exit(1);
}
console.log(`audit-source: ok (${checked} files, all under 600 lines)`);
