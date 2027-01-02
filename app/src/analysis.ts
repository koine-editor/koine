export interface OutlineItem {
  level: number;
  line: number;
  title: string;
}

export interface DocStats {
  lines: number;
  words: number;
  chars: number;
}

export type LogSeverity = "error" | "warning" | "info";

export interface LogEntry {
  severity: LogSeverity;
  kind?: string;
  file?: string;
  line?: number;
  column?: number;
  message: string;
  raw: string;
}

export function extensionOf(path: string | null): string {
  if (!path) return "";
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

export interface OutlineRule {
  pattern: string;
  level?: number;
  title_group?: number;
  level_group?: number;
  level_offset?: number;
  strip_marks?: boolean;
}

export function parseOutline(text: string, rules: OutlineRule[] = []): OutlineItem[] {
  const items: OutlineItem[] = [];
  if (rules.length === 0) return items;
  const compiled = rules.map((rule) => ({ rule, re: new RegExp(rule.pattern) }));
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    for (const { rule, re } of compiled) {
      const match = line.match(re);
      if (!match) continue;
      const titleGroup = rule.title_group ?? 1;
      let title = (match[titleGroup] ?? "").trim();
      if (rule.strip_marks) title = title.replace(/[*_`]/g, "").trim();
      if (!title) continue;
      let level = rule.level ?? 0;
      if (rule.level_group !== undefined) {
        const marks = match[rule.level_group] ?? "";
        level = marks.length + (rule.level_offset ?? 0);
      }
      items.push({ level: Math.max(0, level), line: index + 1, title });
      break;
    }
  });
  return items;
}

export function computeStats(text: string): DocStats {
  const lines = text.length === 0 ? 0 : text.split("\n").length;
  const latinWords = text.match(/[A-Za-z0-9_]+/g)?.length ?? 0;
  const cjkChars = text.match(/[\u3400-\u9fff]/g)?.length ?? 0;
  return {
    lines,
    words: latinWords + cjkChars,
    chars: [...text].length,
  };
}
