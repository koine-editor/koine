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
  private renderGeneration = 0;
  private tasks: RenderTask[] = [];
  private canvases: HTMLCanvasElement[] = [];
  private pageBaseHeights: number[] = [];

  onChange: (state: PdfState) => void = () => {};

  constructor(
    private pagesEl: HTMLElement,
    private pane: HTMLElement,
    private empty: HTMLElement,
  ) {
    this.pane.addEventListener("scroll", () => this.updatePageFromScroll(), { passive: true });
  }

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

  private cancelRenders() {
    for (const task of this.tasks) {
      try {
        task.cancel();
      } catch {
        // render task already finished
      }
    }
    this.tasks = [];
  }

  private updatePageFromScroll() {
    if (!this.doc || this.canvases.length === 0) return;
    const paneRect = this.pane.getBoundingClientRect();
    const anchor = paneRect.top + paneRect.height * 0.35;
    let current = 1;
    for (let index = 0; index < this.canvases.length; index += 1) {
      const rect = this.canvases[index].getBoundingClientRect();
      if (rect.top <= anchor) current = index + 1;
      else break;
    }
    if (this.pane.scrollTop + this.pane.clientHeight >= this.pane.scrollHeight - 2) {
      current = this.pages;
    }
    if (current !== this.page) {
      this.page = Math.min(Math.max(1, current), this.pages);
      this.emit();
    }
  }

  clear() {
    this.generation += 1;
    this.renderGeneration += 1;
    this.cancelRenders();
    if (this.doc) {
      void this.doc.destroy();
      this.doc = null;
    }
    this.pages = 0;
    this.page = 1;
    this.canvases = [];
    this.pageBaseHeights = [];
    this.pagesEl.replaceChildren();
    this.empty.hidden = false;
    this.emit();
  }

  async load(bytes: Uint8Array) {
    const gen = ++this.generation;
    this.cancelRenders();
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
    this.pane.scrollTop = 0;
    await this.renderAll();
  }

  private async renderAll() {
    if (!this.doc) return;
    const gen = this.generation;
    const renderGen = ++this.renderGeneration;
    this.cancelRenders();
    this.pagesEl.replaceChildren();
    this.canvases = [];
    this.pageBaseHeights = [];
    const scale = this.zoom / 100;
    const dpr = window.devicePixelRatio || 1;
    for (let number = 1; number <= this.pages; number += 1) {
      const page = await this.doc.getPage(number);
      if (gen !== this.generation || renderGen !== this.renderGeneration) return;
      const viewport = page.getViewport({ scale });
      const base = page.getViewport({ scale: 1 });
      const canvas = document.createElement("canvas");
      canvas.className = "pdf-page-canvas";
      canvas.dataset.page = String(number);
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      this.pagesEl.appendChild(canvas);
      this.canvases.push(canvas);
      this.pageBaseHeights.push(base.height);
      const task = page.render({
        canvas,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      this.tasks.push(task);
      try {
        await task.promise;
      } catch (e) {
        const name = (e as { name?: string }).name;
        if (name === "RenderingCancelledException" || gen !== this.generation || renderGen !== this.renderGeneration) {
          return;
        }
        throw e;
      }
      if (gen !== this.generation || renderGen !== this.renderGeneration) return;
    }
    this.tasks = [];
    this.emit();
  }

  private scrollToPage(n: number, smooth = false) {
    const canvas = this.canvases[n - 1];
    if (!canvas) return;
    const paneRect = this.pane.getBoundingClientRect();
    const rect = canvas.getBoundingClientRect();
    const top = rect.top - paneRect.top + this.pane.scrollTop;
    this.pane.scrollTo({
      top: Math.max(0, top - 8),
      behavior: smooth ? "smooth" : "auto",
    });
  }

  async setPage(n: number) {
    if (!this.doc) return;
    const target = Math.min(Math.max(1, Math.trunc(n)), this.pages);
    this.page = target;
    this.scrollToPage(target);
    this.emit();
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
    const page = this.page;
    this.zoom = target;
    this.emit();
    await this.renderAll();
    this.page = Math.min(Math.max(1, page), this.pages);
    this.scrollToPage(this.page);
    this.emit();
  }

  async zoomIn() {
    await this.setZoom(this.zoom * 1.1);
  }

  async zoomOut() {
    await this.setZoom(this.zoom / 1.1);
  }

  async jumpToPoint(pageNumber: number, x: number, y: number) {
    if (!this.doc) return;
    const target = Math.min(Math.max(1, Math.trunc(pageNumber)), this.pages);
    this.page = target;
    this.emit();
    const canvas = this.canvases[target - 1];
    const baseHeight = this.pageBaseHeights[target - 1];
    if (!canvas || baseHeight === undefined) return;
    const page = await this.doc.getPage(target);
    const viewport = page.getViewport({ scale: this.zoom / 100 });
    const [vx, vy] = viewport.convertToViewportPoint(x, baseHeight - y);
    const canvasRect = canvas.getBoundingClientRect();
    const paneRect = this.pane.getBoundingClientRect();
    const pointX = canvasRect.left - paneRect.left + this.pane.scrollLeft + vx;
    const pointY = canvasRect.top - paneRect.top + this.pane.scrollTop + vy;
    this.pane.scrollTo({
      left: Math.max(0, pointX - this.pane.clientWidth / 2),
      top: Math.max(0, pointY - this.pane.clientHeight / 2),
      behavior: "smooth",
    });
  }

  async pdfPointFromClient(
    clientX: number,
    clientY: number,
  ): Promise<{ page: number; x: number; y: number } | null> {
    if (!this.doc) return null;
    let target = this.page;
    for (let index = 0; index < this.canvases.length; index += 1) {
      const rect = this.canvases[index].getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        target = index + 1;
        break;
      }
    }
    const canvas = this.canvases[target - 1];
    const baseHeight = this.pageBaseHeights[target - 1];
    if (!canvas || baseHeight === undefined) return null;
    const page = await this.doc.getPage(target);
    const rect = canvas.getBoundingClientRect();
    const cssX = clientX - rect.left;
    const cssY = clientY - rect.top;
    const viewport = page.getViewport({ scale: this.zoom / 100 });
    const [pdfX, pdfY] = viewport.convertToPdfPoint(cssX, cssY);
    return { page: target, x: pdfX, y: baseHeight - pdfY };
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
    if (!this.doc || this.pages === 0) return;
    const page = await this.doc.getPage(this.page);
    const base = page.getViewport({ scale: 1 });
    const available = this.pane.clientWidth - 48;
    if (available > 0) await this.setZoom((available / base.width) * 100);
  }

  async reload() {
    if (!this.doc) return;
    const page = this.page;
    await this.renderAll();
    this.page = Math.min(Math.max(1, page), this.pages);
    this.scrollToPage(this.page);
    this.emit();
  }
}
