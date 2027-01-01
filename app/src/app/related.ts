import type { RelatedRule } from "./types";

function baseDir(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
}

function normalizePath(path: string): string {
  const drive = /^[A-Za-z]:/.exec(path)?.[0] ?? "";
  const rest = drive ? path.slice(2) : path;
  const leading = /^[\\/]/.test(rest);
  const stack: string[] = [];
  for (const part of rest.split(/[\\/]+/)) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(part);
  }
  return `${drive}${leading ? "/" : ""}${stack.join("/")}`;
}

function joinPath(baseDocPath: string, relative: string): string {
  const slash = relative.lastIndexOf("/");
  const name = slash >= 0 ? relative.slice(slash + 1) : relative;
  if (!name) return "";
  if (/^[A-Za-z]:/.test(relative) || /^[\\/]/.test(relative)) {
    return normalizePath(relative);
  }
  const dir = baseDir(baseDocPath);
  if (!dir) return normalizePath(relative);
  return normalizePath(`${dir}/${relative}`);
}

function appendExtension(path: string, extension: string): string {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  if (!name || name.includes(".")) return path;
  return `${path}.${extension.replace(/^\./, "")}`;
}

export function resolveRelated(
  baseDocPath: string,
  text: string,
  rules: RelatedRule[] = [],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (rules.length === 0) return out;
  const base = normalizePath(baseDocPath);
  seen.add(base);
  const compiled = rules
    .map((rule) => {
      try {
        return { rule, re: new RegExp(rule.pattern, "g"), group: rule.target_group ?? 1 };
      } catch {
        return null;
      }
    })
    .filter((item): item is { rule: RelatedRule; re: RegExp; group: number } => item !== null);
  for (const line of text.split("\n")) {
    for (const { rule, re, group } of compiled) {
      re.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = re.exec(line)) !== null) {
        if (match[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        let target = (match[group] ?? "").trim();
        if (rule.prefix_group) target = `${match[rule.prefix_group] ?? ""}${target}`.trim();
        if (!target) continue;
        if (rule.extension) target = appendExtension(target, rule.extension);
        const resolved = joinPath(base, target);
        if (!resolved || seen.has(resolved)) continue;
        seen.add(resolved);
        out.push(resolved);
        if (out.length >= 256) return out;
      }
    }
  }
  return out;
}
