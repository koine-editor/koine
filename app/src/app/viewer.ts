import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { indentUnit } from "@codemirror/language";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PdfViewer, type PdfState } from "../pdf";
import { Presenter } from "../present";
import { editorThemeExtensions } from "../editor-themes";
import { SYMBOL_CATEGORIES, findSymbol, type SymbolItem } from "../symbols";
import { enhanceSelects, refreshSelects, resetSelect } from "../selects";
import { applyTranslations, setLocale, t, type Locale } from "../i18n";
import { ABOUT_LICENSE, CREDIT_GROUPS } from "../about";
import { completionResult, syntaxExtension, type PluginSyntax } from "../syntax";
import { $, fitWidthBtn, pageInput, pageNext, pagePrev, pageTotal, pdfEmpty, pdfPages, pdfPane, presentBtn, presentCanvas, presentHud, presentation, reloadPdfBtn, syncForwardBtn, zoomInBtn, zoomLabel, zoomOutBtn } from "./dom";
import { state } from "./state";
import { setStatus } from "./ui";
import { effectiveRoot } from "./docs";
import { activePlugin } from "./profile";
import { syncFullscreenMark } from "./window";

export function syncSupported(): boolean {
  if (state.previewKind !== "pdf") return false;
  const target = effectiveRoot() ?? state.currentPath;
  const plugin = activePlugin(target);
  return !!plugin && plugin.capabilities.includes("synctex");
}

export function updateSyncButton() {
  const supported = syncSupported();
  syncForwardBtn.hidden = !supported;
  syncForwardBtn.disabled = !supported || !state.viewerHasDoc;
}

export const viewer = new PdfViewer(pdfPages, pdfPane, pdfEmpty);

export const presenter = new Presenter(presentCanvas, presentation, presentHud);

export async function startPresentation() {
  if (state.presenting || !state.currentArtifact) return;
  try {
    const bytes = await invoke<number[]>("read_bytes", { path: state.currentArtifact });
    presentation.hidden = false;
    state.presenting = true;
    presentation.focus();
    await presenter.load(new Uint8Array(bytes));
    try {
      await getCurrentWindow().setFullscreen(true);
    } catch {
      // fullscreen not permitted: keep the overlay in the current window
    }
    void syncFullscreenMark();
  } catch (e) {
    state.presenting = false;
    presenter.close();
    presentation.hidden = true;
    setStatus(t("status.pdfFailed", { error: String(e) }));
  }
}

export async function exitPresentation() {
  if (!state.presenting) return;
  const lastPage = presenter.currentPage;
  state.presenting = false;
  presenter.close();
  presentation.hidden = true;
  try {
    await getCurrentWindow().setFullscreen(false);
  } catch {
    // already out of fullscreen
  }
  void syncFullscreenMark();
  try {
    await viewer.setPage(lastPage);
  } catch {
    // ignore page restore failure
  }
}

viewer.onChange = (pdfState: PdfState) => {
  pageInput.value = String(pdfState.page);
  pageInput.disabled = !pdfState.hasDoc;
  pageTotal.textContent = `/ ${pdfState.pages}`;
  zoomLabel.textContent = `${pdfState.zoom}%`;
  pagePrev.disabled = !pdfState.hasDoc || pdfState.page <= 1;
  pageNext.disabled = !pdfState.hasDoc || pdfState.page >= pdfState.pages;
  zoomOutBtn.disabled = !pdfState.hasDoc;
  zoomInBtn.disabled = !pdfState.hasDoc;
  fitWidthBtn.disabled = !pdfState.hasDoc;
  presentBtn.disabled = !pdfState.hasDoc;
  reloadPdfBtn.disabled = !pdfState.hasDoc;
  state.viewerHasDoc = pdfState.hasDoc;
  updateSyncButton();
};

viewer.clear();
