import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfState {
  hasDoc: boolean;
  page: number;
  pages: number;
  zoom: number;
}

export class PdfViewer {
  private doc: PDFDocumentProxy | null = null;
  private page = 1;
  private pages = 0;
  private zoom = 100;
  private generation = 0;
  private task: RenderTask | null = null;

  onChange: (state: PdfState) => void = () => {};

  constructor(
    private canvas: HTMLCanvasElement,
    private pane: HTMLElement,
    private empty: HTMLElement,
  ) {}

  get currentPage() {
    return this.page;
  }

  private emit() {
    this.onChange({
      hasDoc: this.doc !== null,
      page: this.page,
      pages: this.pages,
      zoom: this.zoom,
    });
  }

  private cancelRender() {
    if (this.task) {
      try {
        this.task.cancel();
      } catch {
        // render task already finished
      }
      this.task = null;
    }
  }

  clear() {
    this.generation += 1;
    this.cancelRender();
    if (this.doc) {
      void this.doc.destroy();
      this.doc = null;
    }
    this.pages = 0;
    this.page = 1;
    this.canvas.hidden = true;
    this.empty.hidden = false;
    this.emit();
  }

  async load(bytes: Uint8Array) {
    const gen = ++this.generation;
    this.cancelRender();
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    if (gen !== this.generation) {
      void doc.destroy();
      return;
    }
    if (this.doc) void this.doc.destroy();
    this.doc = doc;
    this.pages = doc.numPages;
    this.page = 1;
    this.empty.hidden = true;
    this.canvas.hidden = false;
    this.pane.scrollTop = 0;
    await this.render();
  }

  private async render() {
    if (!this.doc) return;
    const gen = this.generation;
    this.cancelRender();
    const page = await this.doc.getPage(this.page);
    if (gen !== this.generation) return;

    const scale = this.zoom / 100;
    const viewport = page.getViewport({ scale });
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
    this.canvas.style.width = `${Math.floor(viewport.width)}px`;
    this.canvas.style.height = `${Math.floor(viewport.height)}px`;

    const task = page.render({
      canvas: this.canvas,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    });
    this.task = task;
    try {
      await task.promise;
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === "RenderingCancelledException" || gen !== this.generation) return;
      throw e;
    } finally {
      if (this.task === task) this.task = null;
    }
    this.emit();
  }

  async setPage(n: number) {
    if (!this.doc) return;
    const target = Math.min(Math.max(1, Math.trunc(n)), this.pages);
    if (target === this.page) return;
    this.page = target;
    this.pane.scrollTop = 0;
    this.emit();
    await this.render();
  }

  async nextPage() {
    await this.setPage(this.page + 1);
  }

  async prevPage() {
    await this.setPage(this.page - 1);
  }

  async setZoom(percent: number) {
    if (!this.doc) return;
    const target = Math.min(400, Math.max(40, Math.round(percent)));
    if (target === this.zoom) return;
    this.zoom = target;
    this.emit();
    await this.render();
  }

  async zoomIn() {
    await this.setZoom(this.zoom * 1.1);
  }

  async zoomOut() {
    await this.setZoom(this.zoom / 1.1);
  }

  async applyDefaultZoom(percent: number) {
    const target = Math.min(400, Math.max(40, Math.round(percent)));
    if (!this.doc) {
      this.zoom = target;
      this.emit();
      return;
    }
    await this.setZoom(target);
  }

  async fitWidth() {
    if (!this.doc) return;
    const page = await this.doc.getPage(this.page);
    const base = page.getViewport({ scale: 1 });
    const available = this.pane.clientWidth - 48;
    if (available > 0) await this.setZoom((available / base.width) * 100);
  }

  async reload() {
    if (!this.doc) return;
    await this.render();
  }
}
