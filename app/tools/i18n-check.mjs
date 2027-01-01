import fs from "node:fs";
const read = (name) => JSON.parse(fs.readFileSync(new URL(`../src/locales/${name}`, import.meta.url), "utf8"));
const en = read("en.json");
const zh = read("zh-CN.json");
const enKeys = Object.keys(en).sort();
const zhKeys = Object.keys(zh).sort();
const missingZh = enKeys.filter((key) => !(key in zh));
const missingEn = zhKeys.filter((key) => !(key in en));
if (missingZh.length || missingEn.length) {
  console.error("i18n-check: key mismatch", { missingZh, missingEn });
  process.exit(1);
}
const placeholders = (value) => [...String(value).matchAll(/\{[a-zA-Z0-9_]+\}/g)].map((m) => m[0]).sort().join(",");
for (const key of enKeys) {
  if (placeholders(en[key]) !== placeholders(zh[key])) {
    console.error(`i18n-check: placeholder mismatch for ${key}`);
    process.exit(1);
  }
  if (!key.startsWith("settings.lang") && /[\u3400-\u9fff]/.test(en[key])) {
    console.error(`i18n-check: English string contains CJK for ${key}`);
    process.exit(1);
  }
}
console.log(`i18n-check: ok (${enKeys.length} keys)`);
