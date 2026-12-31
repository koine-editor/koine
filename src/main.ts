import "./styles.css";
import { basicSetup } from "codemirror";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import * as pdfjs from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface BuildResult {
  ok: boolean;
  code: number;
  log: string;
  artifact: string | null;
}

const editorParent = document.querySelector<HTMLDivElement>("#editor")!;
const pdfPages = document.querySelector<HTMLDivElement>("#pdf-pages")!;
const statusEl = document.querySelector<HTMLSpanElement>("#status")!;
const pathEl = document.querySelector<HTMLSpanElement>("#path")!;
const logEl = document.querySelector<HTMLPreElement>("#log")!;
const openBtn = document.querySelector<HTMLButtonElement>("#open")!;
const saveBtn = document.querySelector<HTMLButtonElement>("#save")!;
const buildBtn = document.querySelector<HTMLButtonElement>("#build")!;

let currentPath: string | null = null;
let pdfDoc: pdfjs.PDFDocumentProxy | null = null;
let renderGen = 0;

const setStatus = (text: string) => {
  statusEl.textContent = text;
};

function makeState(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      basicSetup,
      keymap.of([
        {
          key: "Mod-s",
          run: () => {
            void save();
            return true;
          },
        },
        {
          key: "Mod-b",
          run: () => {
            void build();
            return true;
          },
        },
      ]),
    ],
  });
}

const view = new EditorView({
  state: makeState(""),
  parent: editorParent,
});

async function save(): Promise<boolean> {
  if (!currentPath) return false;
  try {
    await invoke("write_text", {
      path: currentPath,
      text: view.state.doc.toString(),
    });
    setStatus("已保存");
    return true;
  } catch (e) {
    setStatus(`保存失败：${e}`);
    return false;
  }
}

function clearPdf() {
  renderGen += 1;
  if (pdfDoc) {
    void pdfDoc.destroy();
    pdfDoc = null;
  }
  pdfPages.replaceChildren();
}

async function showPdf(path: string) {
  const gen = ++renderGen;
  setStatus(`加载 ${path} …`);
  try {
    const bytes = await invoke<number[]>("read_bytes", { path });
    if (gen !== renderGen) return;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
    if (gen !== renderGen) {
      void doc.destroy();
      return;
    }
    if (pdfDoc) void pdfDoc.destroy();
    pdfDoc = doc;
    pdfPages.replaceChildren();

    const dpr = window.devicePixelRatio || 1;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      if (gen !== renderGen) return;
      const viewport = page.getViewport({ scale: 1.25 });
      const canvas = document.createElement("canvas");
      canvas.className = "pdf-page";
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      await page.render({
        canvas,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      }).promise;
      if (gen !== renderGen) return;
      pdfPages.appendChild(canvas);
    }
    setStatus(`${doc.numPages} 页`);
  } catch (e) {
    setStatus(`PDF 加载失败：${e}`);
    console.error(e);
  }
}

async function openPath(path: string) {
  try {
    const text = await invoke<string>("read_text", { path });
    currentPath = path;
    pathEl.textContent = path;
    view.setState(makeState(text));
    logEl.hidden = true;
    const existing = await invoke<string | null>("resolve_artifact", {
      path,
    });
    if (existing) {
      await showPdf(existing);
    } else {
      clearPdf();
      setStatus("已打开");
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
  if (!currentPath) {
    setStatus("先打开一个文件");
    return;
  }
  if (!(await save())) return;
  buildBtn.disabled = true;
  setStatus("构建中…");
  try {
    const res = await invoke<BuildResult>("build", { path: currentPath });
    logEl.hidden = false;
    logEl.textContent =
      res.log || (res.ok ? "(无输出)" : `(无输出，退出码 ${res.code})`);
    if (res.artifact) {
      await showPdf(res.artifact);
      setStatus(res.ok ? "构建成功" : `构建失败（退出码 ${res.code}），显示旧产物`);
    } else {
      setStatus(
        res.ok ? "构建完成（无 PDF 产物）" : `构建失败（退出码 ${res.code}）`,
      );
    }
  } catch (e) {
    logEl.hidden = false;
    logEl.textContent = String(e);
    setStatus(`构建失败：${e}`);
  } finally {
    buildBtn.disabled = false;
  }
}

openBtn.addEventListener("click", () => void openFile());
saveBtn.addEventListener("click", () => void save());
buildBtn.addEventListener("click", () => void build());

void (async () => {
  try {
    const path = await invoke<string | null>("initial_file");
    if (path) await openPath(path);
  } catch (e) {
    setStatus(`初始化失败：${e}`);
  }
})();
