import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";

export class Presenter {
  private doc: PDFDocumentProxy | null = null;
  private page = 1;
  private pages = 0;
  private generation = 0;
  private task: RenderTask | null = null;
  private blank = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private overlay: HTMLElement,
    private hud: HTMLElement,
  ) {}

  get currentPage() {
    return this.page;
  }

  get pageCount() {
    return this.pages;
  }

  async load(bytes: Uint8Array) {
    this.close();
    const gen = ++this.generation;
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    if (gen !== this.generation) {
      void doc.destroy();
      return;
    }
    this.doc = doc;
    this.pages = doc.numPages;
    this.page = 1;
    this.blank = false;
    this.overlay.classList.remove("blank");
    await this.render();
  }

  close() {
    this.generation += 1;
    this.cancelRender();
    if (this.doc) {
      void this.doc.destroy();
      this.doc = null;
    }
    this.pages = 0;
    this.page = 1;
    this.blank = false;
    this.overlay.classList.remove("blank");
  }

  toggleBlank() {
    if (!this.doc) return;
    this.blank = !this.blank;
    this.overlay.classList.toggle("blank", this.blank);
  }

  private cancelRender() {
    if (this.task) {
      try {
        this.task.cancel();
      } catch {
        // render already finished
      }
      this.task = null;
    }
  }

  private updateHud() {
    this.hud.textContent = `${this.page} / ${this.pages}`;
  }

  async showPage(n: number) {
    if (!this.doc) return;
    const target = Math.min(Math.max(1, Math.trunc(n)), this.pages);
    this.page = target;
    this.updateHud();
    await this.render();
  }

  async next() {
    if (this.page < this.pages) await this.showPage(this.page + 1);
  }

  async prev() {
    if (this.page > 1) await this.showPage(this.page - 1);
  }

  async first() {
    await this.showPage(1);
  }

  async last() {
    await this.showPage(this.pages);
  }

  async rerender() {
    await this.render();
  }

  private async render() {
    if (!this.doc) return;
    const gen = this.generation;
    this.cancelRender();
    const page = await this.doc.getPage(this.page);
    if (gen !== this.generation) return;

    const base = page.getViewport({ scale: 1 });
    const width = this.overlay.clientWidth;
    const height = this.overlay.clientHeight;
    const scale = Math.min(width / base.width, height / base.height);
    const viewport = page.getViewport({ scale: scale > 0 ? scale : 1 });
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
    this.updateHud();
  }
}
