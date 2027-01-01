import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { nextPresentationPosition, previousPresentationPosition } from "./present-state";

export class Presenter {
  private doc: PDFDocumentProxy | null = null;
  private page = 1;
  private pages = 0;
  private generation = 0;
  private renderId = 0;
  private task: RenderTask | null = null;
  private blank = false;
  private ended = false;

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

  get isEnded() {
    return this.ended;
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
    this.ended = false;
    this.overlay.classList.remove("blank", "ended");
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
    this.ended = false;
    this.overlay.classList.remove("blank", "ended");
  }

  toggleBlank() {
    if (!this.doc || this.ended) return;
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
    this.ended = false;
    this.overlay.classList.remove("ended");
    this.updateHud();
    await this.render();
  }

  private showEnd() {
    if (!this.doc) return;
    this.page = this.pages;
    this.ended = true;
    this.blank = false;
    this.overlay.classList.remove("blank");
    this.overlay.classList.add("ended");
    this.updateHud();
  }

  async next() {
    if (!this.doc) return;
    const position = nextPresentationPosition(this.page, this.pages, this.ended);
    if (position.ended) {
      if (!this.ended) this.showEnd();
      return;
    }
    if (position.page !== this.page) await this.showPage(position.page);
  }

  async prev() {
    if (!this.doc) return;
    if (this.ended) {
      this.ended = false;
      this.overlay.classList.remove("ended");
      return;
    }
    const position = previousPresentationPosition(this.page, this.pages, this.ended);
    if (position.page !== this.page) await this.showPage(position.page);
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
    const renderId = ++this.renderId;
    this.cancelRender();
    const page = await this.doc.getPage(this.page);
    if (gen !== this.generation || renderId !== this.renderId) return;

    const base = page.getViewport({ scale: 1 });
    const width = this.overlay.clientWidth;
    const height = this.overlay.clientHeight;
    const scale = Math.min(width / base.width, height / base.height);
    const viewport = page.getViewport({ scale: scale > 0 ? scale : 1 });
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.max(1, Math.floor(viewport.width * dpr));
    const pixelHeight = Math.max(1, Math.floor(viewport.height * dpr));
    const buffer = document.createElement("canvas");
    buffer.width = pixelWidth;
    buffer.height = pixelHeight;

    const task = page.render({
      canvas: buffer,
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
    if (gen !== this.generation || renderId !== this.renderId) return;

    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;
    this.canvas.style.width = `${Math.floor(viewport.width)}px`;
    this.canvas.style.height = `${Math.floor(viewport.height)}px`;
    const ctx = this.canvas.getContext("2d");
    if (ctx) ctx.drawImage(buffer, 0, 0);
    buffer.width = 0;
    buffer.height = 0;
    this.updateHud();
  }
}
