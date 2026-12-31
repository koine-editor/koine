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

const LATEX_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
};

export function parseOutline(text: string, path: string | null): OutlineItem[] {
  const ext = extensionOf(path);
  const items: OutlineItem[] = [];
  const lines = text.split("\n");

  if (ext === "tex") {
    const re = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*\{([^}]*)\}/;
    lines.forEach((line, i) => {
      const m = line.match(re);
      if (m) items.push({ level: LATEX_LEVELS[m[1]] ?? 0, line: i + 1, title: m[2].trim() });
    });
    return items;
  }

  if (ext === "typ") {
    const re = /^\s*(=+)\s+(.*?)\s*$/;
    lines.forEach((line, i) => {
      const m = line.match(re);
      if (m) {
        const title = m[2].replace(/[*_`]/g, "").trim();
        items.push({ level: Math.max(0, m[1].length - 1), line: i + 1, title });
      }
    });
  }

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

export function parseLog(log: string): LogEntry[] {
  const entries: LogEntry[] = [];
  let typstMessage = "";
  let typstSeverity: LogSeverity = "error";

  for (const line of log.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const typstHead = trimmed.match(/^(error|warning):\s*(.*)$/);
    if (typstHead) {
      typstSeverity = typstHead[1] as LogSeverity;
      typstMessage = typstHead[2];
      continue;
    }

    const typstLoc = trimmed.match(/^\u250c\u2500\s+(.+):(\d+):(\d+)$/);
    if (typstLoc) {
      entries.push({
        severity: typstSeverity,
        file: typstLoc[1],
        line: Number(typstLoc[2]),
        column: Number(typstLoc[3]),
        message: typstMessage || trimmed,
        raw: line,
      });
      typstMessage = "";
      continue;
    }

    const fileLine = line.match(/^(.+?):(\d+):\s+(.*)$/);
    if (fileLine && fileLine[1].trim()) {
      const message = fileLine[3];
      let severity: LogSeverity = "info";
      if (/error/i.test(message) || message.startsWith("!")) severity = "error";
      else if (/warning/i.test(message)) severity = "warning";
      entries.push({
        severity,
        file: fileLine[1],
        line: Number(fileLine[2]),
        message,
        raw: line,
      });
      continue;
    }

    const latexWarn = trimmed.match(/^(?:LaTeX|Package\s+\S+|Class\s+\S+)\s+(Warning|Error):\s*(.*)$/);
    if (latexWarn) {
      entries.push({
        severity: latexWarn[1] === "Error" ? "error" : "warning",
        message: latexWarn[2],
        raw: line,
      });
    }
  }

  return entries;
}
