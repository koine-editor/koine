import "./styles.css";
import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { typst_lezer } from "codemirror-lang-typst/lezer";
import { oneDark } from "@codemirror/theme-one-dark";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { PdfViewer, type PdfState } from "./pdf";
import {
  computeStats,
  extensionOf,
  parseLog,
  parseOutline,
  type LogEntry,
  type OutlineItem,
} from "./analysis";

interface BuildResult {
  ok: boolean;
  code: number;
  log: string;
  artifact: string | null;
}

type Tab = "outline" | "log" | "stats";

const $ = <T extends HTMLElement>(selector: string): T =>
  document.querySelector<T>(selector)!;

const toggleSidebarBtn = $<HTMLButtonElement>("#toggle-sidebar");
const openBtn = $<HTMLButtonElement>("#open");
const saveBtn = $<HTMLButtonElement>("#save");
const buildBtn = $<HTMLButtonElement>("#build");
const welcomeOpenBtn = $<HTMLButtonElement>("#welcome-open");
const docTitle = $<HTMLDivElement>("#doc-title");
const docPath = $<HTMLDivElement>("#doc-path");
const workspace = $<HTMLElement>("#workspace");
const sidebar = $<HTMLElement>("#sidebar");
const editorPane = $<HTMLElement>("#editor-pane");
const statusEl = $<HTMLSpanElement>("#status");
const buildStateEl = $<HTMLSpanElement>("#build-state");
const cursorPosEl = $<HTMLSpanElement>("#cursor-pos");
const statsMiniEl = $<HTMLSpanElement>("#doc-stats-mini");

const outlineList = $<HTMLUListElement>("#outline-list");
const outlineEmpty = $<HTMLDivElement>("#outline-empty");
const logList = $<HTMLUListElement>("#log-list");
const logEmpty = $<HTMLDivElement>("#log-empty");
const logBadge = $<HTMLSpanElement>("#log-badge");
const logRawWrap = $<HTMLDetailsElement>("#log-raw-wrap");
const logRaw = $<HTMLPreElement>("#log-raw");

const statLines = $<HTMLSpanElement>("#stat-lines");
const statWords = $<HTMLSpanElement>("#stat-words");
const statChars = $<HTMLSpanElement>("#stat-chars");

const pagePrev = $<HTMLButtonElement>("#page-prev");
const pageNext = $<HTMLButtonElement>("#page-next");
const pageInput = $<HTMLInputElement>("#page-input");
const pageTotal = $<HTMLSpanElement>("#page-total");
const zoomOutBtn = $<HTMLButtonElement>("#zoom-out");
const zoomInBtn = $<HTMLButtonElement>("#zoom-in");
const zoomLabel = $<HTMLSpanElement>("#zoom-label");
const fitWidthBtn = $<HTMLButtonElement>("#fit-width");
const reloadPdfBtn = $<HTMLButtonElement>("#reload-pdf");
const pdfPane = $<HTMLDivElement>("#pdf-pane");
const pdfCanvas = $<HTMLCanvasElement>("#pdf-canvas");
const pdfEmpty = $<HTMLDivElement>("#pdf-empty");

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const languageCompartment = new Compartment();
const themeCompartment = new Compartment();

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "14px",
    backgroundColor: "var(--editor-bg)",
    color: "var(--fg)",
  },
  ".cm-scroller": {
    fontFamily:
      'ui-monospace, "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace',
    lineHeight: "1.65",
  },
  ".cm-content": { padding: "10px 0", caretColor: "var(--fg)" },
  ".cm-gutters": {
    backgroundColor: "var(--editor-bg)",
    color: "var(--muted)",
    border: "none",
    paddingRight: "4px",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 14px" },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--active-line)",
    color: "var(--fg)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "var(--selection)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-tooltip": {
    border: "1px solid var(--border)",
    backgroundColor: "var(--pane)",
    color: "var(--fg)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent)",
    color: "var(--accent-fg)",
  },
});

function themeExtensions(): Extension[] {
  return darkQuery.matches ? [oneDark] : [];
}

function languageExtension(path: string | null): Extension {
  const ext = extensionOf(path);
  if (ext === "typ") return typst_lezer();
  if (ext === "tex") return StreamLanguage.define(stex);
  return [];
}

let currentPath: string | null = null;
let dirty = false;
let suppressDirty = false;
let buildRunning = false;
let sidebarVisible = true;
let activeTab: Tab = "outline";
let analysisTimer: number | undefined;

const setStatus = (text: string) => {
  statusEl.textContent = text;
};

const setBuildState = (text: string) => {
  buildStateEl.textContent = text;
};

function makeState(doc: string, path: string | null): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      basicSetup,
      languageCompartment.of(languageExtension(path)),
      themeCompartment.of(themeExtensions()),
      editorTheme,
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          if (!suppressDirty) {
            setDirty(true);
            scheduleAnalysis();
          }
        }
        if (update.selectionSet || update.docChanged) updateCursorPos();
      }),
    ],
  });
}

const view = new EditorView({
  state: makeState("", null),
  parent: $("#editor"),
});

darkQuery.addEventListener("change", () => {
  view.dispatch({ effects: themeCompartment.reconfigure(themeExtensions()) });
});

const viewer = new PdfViewer(pdfCanvas, pdfPane, pdfEmpty);
viewer.onChange = (state: PdfState) => {
  pageInput.value = String(state.page);
  pageInput.disabled = !state.hasDoc;
  pageTotal.textContent = `/ ${state.pages}`;
  zoomLabel.textContent = `${state.zoom}%`;
  pagePrev.disabled = !state.hasDoc || state.page <= 1;
  pageNext.disabled = !state.hasDoc || state.page >= state.pages;
  zoomOutBtn.disabled = !state.hasDoc;
  zoomInBtn.disabled = !state.hasDoc;
  fitWidthBtn.disabled = !state.hasDoc;
  reloadPdfBtn.disabled = !state.hasDoc;
};
viewer.clear();

function updateTitle() {
  if (!currentPath) {
    docTitle.textContent = "Koine";
    docPath.textContent = "";
    document.title = "Koine";
    return;
  }
  const name = currentPath.split("/").pop() ?? currentPath;
  const dir = currentPath.slice(0, Math.max(0, currentPath.length - name.length - 1));
  docTitle.textContent = `${dirty ? "● " : ""}${name}`;
  docPath.textContent = dir;
  document.title = `${dirty ? "● " : ""}${name} — Koine`;
}

function setDirty(value: boolean) {
  if (dirty === value) return;
  dirty = value;
  updateTitle();
}

function setDocumentOpen(open: boolean) {
  saveBtn.disabled = !open;
  buildBtn.disabled = !open;
  document
    .querySelectorAll<HTMLButtonElement>(".fmt, #insert-link")
    .forEach((btn) => (btn.disabled = !open));
  editorPane.classList.toggle("is-empty", !open);
}

function setViewMode(mode: string) {
  workspace.dataset.mode = mode;
  document
    .querySelectorAll<HTMLButtonElement>("#view-modes button")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.mode === mode));
}

function toggleSidebar() {
  sidebarVisible = !sidebarVisible;
  sidebar.hidden = !sidebarVisible;
  toggleSidebarBtn.classList.toggle("active", sidebarVisible);
}

function switchTab(tab: Tab) {
  activeTab = tab;
  document
    .querySelectorAll<HTMLButtonElement>(".sidebar-tabs button[data-tab]")
    .forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === tab));
  for (const t of ["outline", "log", "stats"] as const) {
    $(`#tab-${t}`).hidden = t !== tab;
  }
}

function updateCursorPos() {
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.head);
  cursorPosEl.textContent = `行 ${line.number}，列 ${sel.head - line.from + 1}`;
}

function scheduleAnalysis() {
  window.clearTimeout(analysisTimer);
  analysisTimer = window.setTimeout(runAnalysis, 100);
}

function runAnalysis() {
  const text = view.state.doc.toString();
  renderOutline(parseOutline(text, currentPath));
  const stats = computeStats(text);
  statLines.textContent = String(stats.lines);
  statWords.textContent = String(stats.words);
  statChars.textContent = String(stats.chars);
  statsMiniEl.textContent = `${stats.lines} 行 · ${stats.chars} 字符`;
}

function renderOutline(items: OutlineItem[]) {
  outlineList.replaceChildren();
  outlineEmpty.hidden = items.length > 0;
  outlineEmpty.textContent = currentPath
    ? "未找到章节标题"
    : "打开文档后显示章节结构";
  for (const item of items) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "outline-item";
    btn.style.paddingLeft = `${10 + item.level * 12}px`;
    btn.textContent = item.title || "(无标题)";
    btn.title = `第 ${item.line} 行`;
    btn.addEventListener("click", () => goToLine(item.line));
    li.appendChild(btn);
    outlineList.appendChild(li);
  }
}

function goToLine(line: number) {
  const doc = view.state.doc;
  const n = Math.max(1, Math.min(doc.lines, line));
  const pos = doc.line(n).from;
  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "center" }),
  });
  view.focus();
}

function clearLog() {
  logList.replaceChildren();
  logBadge.hidden = true;
  logBadge.textContent = "";
  logEmpty.hidden = false;
  logEmpty.textContent = "尚无构建日志";
  logRawWrap.hidden = true;
  logRawWrap.open = false;
  logRaw.textContent = "";
}

function jumpToLog(entry: LogEntry) {
  if (!entry.line || !currentPath) return;
  const currentName = currentPath.split("/").pop();
  const entryName = (entry.file ?? "").split("/").pop();
  if (currentName && entryName && currentName !== entryName) {
    setStatus(`位置在 ${entry.file}:${entry.line}（当前未打开该文件）`);
    return;
  }
  goToLine(entry.line);
}

function renderLog(entries: LogEntry[], raw: string, failed: boolean) {
  logList.replaceChildren();
  const errors = entries.filter((e) => e.severity === "error").length;
  const warnings = entries.filter((e) => e.severity === "warning").length;
  const count = errors || warnings;
  logBadge.hidden = count === 0;
  logBadge.textContent = count > 0 ? String(count) : "";
  logBadge.classList.toggle("warn", errors === 0);

  logEmpty.hidden = entries.length > 0;
  logEmpty.textContent = failed ? "构建失败，请查看原始输出" : "构建成功，没有诊断信息";
  logRawWrap.hidden = !raw.trim();
  logRawWrap.open = failed;
  logRaw.textContent = raw;

  for (const entry of entries) {
    const li = document.createElement("li");
    li.className = `log-entry ${entry.severity}`;
    const msg = document.createElement("div");
    msg.className = "log-msg";
    msg.textContent = entry.message || entry.raw;
    li.appendChild(msg);
    if (entry.file || entry.line) {
      const loc = document.createElement("div");
      loc.className = "log-loc";
      loc.textContent = `${entry.file ?? ""}${entry.line ? `:${entry.line}` : ""}${
        entry.column ? `:${entry.column}` : ""
      }`;
      li.appendChild(loc);
      li.classList.add("clickable");
      li.addEventListener("click", () => jumpToLog(entry));
    }
    logList.appendChild(li);
  }
}

async function save(): Promise<boolean> {
  if (!currentPath) return false;
  try {
    await invoke("write_text", {
      path: currentPath,
      text: view.state.doc.toString(),
    });
    setDirty(false);
    setStatus("已保存");
    runAnalysis();
    return true;
  } catch (e) {
    setStatus(`保存失败：${e}`);
    return false;
  }
}

async function loadPdfFromPath(path: string): Promise<boolean> {
  try {
    const bytes = await invoke<number[]>("read_bytes", { path });
    await viewer.load(new Uint8Array(bytes));
    return true;
  } catch (e) {
    setStatus(`PDF 加载失败：${e}`);
    console.error(e);
    return false;
  }
}

async function openPath(path: string) {
  try {
    const text = await invoke<string>("read_text", { path });
    currentPath = path;
    suppressDirty = true;
    view.setState(makeState(text, path));
    suppressDirty = false;
    setDirty(false);
    setDocumentOpen(true);
    updateTitle();
    clearLog();
    setBuildState("");
    runAnalysis();
    updateCursorPos();
    const existing = await invoke<string | null>("resolve_artifact", { path });
    if (existing) {
      setStatus("已打开");
      await loadPdfFromPath(existing);
    } else {
      viewer.clear();
      setStatus("已打开（未构建）");
    }
  } catch (e) {
    setStatus(`打开失败：${e}`);
  }
}

async function openFile() {
  const selected = await open({
    multiple: false,
    filters: [
      {
        name: "Documents",
        extensions: ["tex", "typ", "txt"],
      },
    ],
  });
  if (!selected || Array.isArray(selected)) return;
  await openPath(selected);
}

async function build() {
  if (!currentPath || buildRunning) return;
  if (!(await save())) return;
  buildRunning = true;
  buildBtn.disabled = true;
  buildBtn.textContent = "构建中…";
  setBuildState("构建中…");
  setStatus("构建中…");
  try {
    const res = await invoke<BuildResult>("build", { path: currentPath });
    renderLog(parseLog(res.log), res.log, !res.ok);
    const loaded = res.artifact ? await loadPdfFromPath(res.artifact) : false;
    if (res.ok) {
      setBuildState("构建成功");
      setStatus(loaded ? "构建成功" : "构建成功（无 PDF 产物）");
    } else {
      setBuildState(`构建失败 (${res.code})`);
      setStatus(`构建失败（退出码 ${res.code}）`);
      switchTab("log");
    }
  } catch (e) {
    const raw = String(e);
    renderLog(parseLog(raw), raw, true);
    switchTab("log");
    setBuildState("构建失败");
    setStatus(`构建失败：${raw}`);
  } finally {
    buildRunning = false;
    buildBtn.disabled = !currentPath;
    buildBtn.textContent = "构建";
  }
}

function applyFormat(kind: string) {
  if (!currentPath) return;
  const isLatex = extensionOf(currentPath) === "tex";
  const sel = view.state.selection.main;
  const selected = view.state.sliceDoc(sel.from, sel.to);

  const wrap = (before: string, after: string, placeholder: string) => {
    const inner = selected || placeholder;
    const insert = before + inner + after;
    const start = sel.from + before.length;
    const end = start + inner.length;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: start, head: end },
    });
    view.focus();
  };

  const linePrefix = (prefix: string) => {
    const line = view.state.doc.lineAt(sel.from);
    const pos = line.from;
    view.dispatch({
      changes: { from: pos, insert: prefix },
      selection: { anchor: sel.from + prefix.length },
    });
    view.focus();
  };

  switch (kind) {
    case "heading":
      if (isLatex) wrap("\\section{", "}", "标题");
      else linePrefix("= ");
      break;
    case "bold":
      if (isLatex) wrap("\\textbf{", "}", "文本");
      else wrap("*", "*", "文本");
      break;
    case "italic":
      if (isLatex) wrap("\\emph{", "}", "文本");
      else wrap("_", "_", "文本");
      break;
    case "code":
      if (isLatex) wrap("\\texttt{", "}", "code");
      else wrap("`", "`", "code");
      break;
    case "math":
      wrap("$", "$", "x");
      break;
    case "list":
      if (isLatex) linePrefix("\\item ");
      else linePrefix("- ");
      break;
    case "link":
      if (isLatex) wrap("\\url{", "}", "https://");
      else wrap('#link("', '")', "https://");
      break;
  }
}

document
  .querySelectorAll<HTMLButtonElement>("#view-modes button")
  .forEach((btn) =>
    btn.addEventListener("click", () => setViewMode(btn.dataset.mode ?? "split")),
  );

document
  .querySelectorAll<HTMLButtonElement>(".sidebar-tabs button[data-tab]")
  .forEach((btn) =>
    btn.addEventListener("click", () => switchTab(btn.dataset.tab as Tab)),
  );

document
  .querySelectorAll<HTMLButtonElement>(".fmt")
  .forEach((btn) =>
    btn.addEventListener("click", () => applyFormat(btn.dataset.fmt ?? "")),
  );

toggleSidebarBtn.addEventListener("click", toggleSidebar);
openBtn.addEventListener("click", () => void openFile());
welcomeOpenBtn.addEventListener("click", () => void openFile());
saveBtn.addEventListener("click", () => void save());
buildBtn.addEventListener("click", () => void build());
$("#insert-link").addEventListener("click", () => applyFormat("link"));

pagePrev.addEventListener("click", () => void viewer.prevPage());
pageNext.addEventListener("click", () => void viewer.nextPage());
zoomOutBtn.addEventListener("click", () => void viewer.zoomOut());
zoomInBtn.addEventListener("click", () => void viewer.zoomIn());
fitWidthBtn.addEventListener("click", () => void viewer.fitWidth());
reloadPdfBtn.addEventListener("click", () => void viewer.reload());
pageInput.addEventListener("change", async () => {
  await viewer.setPage(Number(pageInput.value));
  pageInput.value = String(viewer.currentPage);
});

window.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void save();
  } else if (mod && e.key.toLowerCase() === "b") {
    e.preventDefault();
    void build();
  } else if (e.key === "F2") {
    e.preventDefault();
    toggleSidebar();
  }
});

updateTitle();
setDocumentOpen(false);
switchTab("outline");

void (async () => {
  try {
    const path = await invoke<string | null>("initial_file");
    if (path) await openPath(path);
  } catch (e) {
    setStatus(`初始化失败：${e}`);
  }
})();
