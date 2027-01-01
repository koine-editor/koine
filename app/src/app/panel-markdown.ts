// Minimal safe Markdown renderer for plugin panel assistant messages.
// Builds DOM nodes only; never interprets raw HTML.

function appendInline(parent: HTMLElement, text: string) {
  let i = 0;
  let plain = "";
  const flush = () => {
    if (plain) {
      parent.appendChild(document.createTextNode(plain));
      plain = "";
    }
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        const code = document.createElement("code");
        code.textContent = text.slice(i + 1, end);
        parent.appendChild(code);
        i = end + 1;
        continue;
      }
    }
    if (ch === "*" && text[i + 1] === "*") {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        flush();
        const strong = document.createElement("strong");
        appendInline(strong, text.slice(i + 2, end));
        parent.appendChild(strong);
        i = end + 2;
        continue;
      }
    }
    if (ch === "*" && text[i + 1] !== "*" && text[i - 1] !== "*") {
      const end = text.indexOf("*", i + 1);
      if (end > i + 1 && text[end + 1] !== "*") {
        flush();
        const em = document.createElement("em");
        appendInline(em, text.slice(i + 1, end));
        parent.appendChild(em);
        i = end + 1;
        continue;
      }
    }
    if (ch === "[" && text[i + 1] !== "]") {
      const close = text.indexOf("](", i + 1);
      const end = close > i ? text.indexOf(")", close + 2) : -1;
      if (close > i && end > close + 2) {
        const label = text.slice(i + 1, close);
        const url = text.slice(close + 2, end);
        flush();
        if (/^https?:\/\//i.test(url)) {
          const link = document.createElement("a");
          link.textContent = label;
          link.href = url;
          link.target = "_blank";
          link.rel = "noreferrer noopener";
          parent.appendChild(link);
        } else {
          appendInline(parent, label);
        }
        i = end + 1;
        continue;
      }
    }
    plain += ch;
    i += 1;
  }
  flush();
}

function appendLines(parent: HTMLElement, lines: string[]) {
  lines.forEach((line, index) => {
    if (index > 0) parent.appendChild(document.createElement("br"));
    appendInline(parent, line);
  });
}

function isBlockStart(line: string): boolean {
  return (
    /^\s*```/.test(line) ||
    /^#{1,6}\s+/.test(line) ||
    /^>\s?/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+[.)]\s+/.test(line) ||
    /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)
  );
}

export function renderMarkdown(text: string): HTMLElement {
  const root = document.createElement("div");
  root.className = "plugin-panel-markdown";
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = line.match(/^\s*```/);
    if (fence) {
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = codeLines.join("\n");
      pre.appendChild(code);
      root.appendChild(pre);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const node = document.createElement(level <= 2 ? "h4" : "h5");
      appendInline(node, heading[2]);
      root.appendChild(node);
      i += 1;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      root.appendChild(document.createElement("hr"));
      i += 1;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      const quote = document.createElement("blockquote");
      appendLines(quote, quoteLines);
      root.appendChild(quote);
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+/);
    if (bullet) {
      const list = document.createElement("ul");
      while (i < lines.length) {
        const item = lines[i].match(/^\s*[-*+]\s+(.*)$/);
        if (!item) break;
        const li = document.createElement("li");
        appendInline(li, item[1]);
        list.appendChild(li);
        i += 1;
      }
      root.appendChild(list);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const list = document.createElement("ol");
      while (i < lines.length) {
        const item = lines[i].match(/^\s*\d+[.)]\s+(.*)$/);
        if (!item) break;
        const li = document.createElement("li");
        appendInline(li, item[1]);
        list.appendChild(li);
        i += 1;
      }
      root.appendChild(list);
      continue;
    }
    const paraLines: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const p = document.createElement("p");
    appendLines(p, paraLines);
    root.appendChild(p);
  }
  return root;
}
