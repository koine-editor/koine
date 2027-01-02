import { invoke } from "@tauri-apps/api/core";
import {
  htmlPreview,
  pdfPane,
  previewEmpty,
  previewTabs,
  reloadPdfBtn,
  textPreview,
} from "./dom";
import { state } from "./state";
import { settings } from "./settings";
import type { PreviewOutput } from "./types";
import { setStatus } from "./ui";
import { t } from "../i18n";
import { renderTerminalText } from "../ansi";
import { updateSyncButton, viewer } from "./viewer";

const PREVIEW_LABELS: Record<string, string> = {
  pdf: "PDF",
  html: "HTML",
  text: "Terminal",
  terminal: "Terminal",
};

export function previewLabel(kind: string): string {
  return PREVIEW_LABELS[kind] ?? kind.toUpperCase();
}

export function activePreview(): PreviewOutput | null {
  return (
    state.previews.find((preview) => preview.path === state.activePreviewPath) ??
    state.previews[0] ??
    null
  );
}

export function activePreviewKind(): string | null {
  return activePreview()?.kind ?? null;
}

function hideAllPreviewSurfaces() {
  pdfPane.hidden = true;
  htmlPreview.hidden = true;
  textPreview.hidden = true;
  previewEmpty.hidden = true;
}

function showEmptyPreview() {
  hideAllPreviewSurfaces();
  previewEmpty.hidden = false;
  document.documentElement.dataset.previewKind = "";
  state.previewKind = null;
  state.currentArtifact = null;
  reloadPdfBtn.disabled = true;
  updateSyncButton();
}

function renderPreviewTabs() {
  previewTabs.replaceChildren();
  previewTabs.hidden = state.previews.length <= 1;
  for (const preview of state.previews) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `preview-tab${preview.path === state.activePreviewPath ? " active" : ""}`;
    button.textContent = previewLabel(preview.kind);
    button.title = preview.path;
    button.addEventListener("click", () => {
      if (state.activePreviewPath === preview.path) return;
      state.activePreviewPath = preview.path;
      renderPreviewTabs();
      void loadActivePreview();
    });
    previewTabs.appendChild(button);
  }
}

const HTML_LINK_SELECTOR = "a[href]";

function applyHtmlPreviewDisplay() {
  const darkTheme = document.documentElement.dataset.theme === "dark";
  const choice = settings.htmlBackground;
  const fixed = { dark: "#1f1f1d", black: "#111111", light: "#f5f5f2", white: "#ffffff" } as const;
  const bg = choice === "theme" ? (darkTheme ? "#1f1f1d" : "#ffffff") : fixed[choice];
  const dark = choice === "dark" || choice === "black" || (choice === "theme" && darkTheme);
  htmlPreview.style.background = bg;
  const doc = htmlPreview.contentDocument;
  if (!doc) return;
  doc.documentElement.style.zoom = String(settings.htmlZoom / 100);
  doc.documentElement.style.backgroundColor = bg;
  doc.documentElement.style.colorScheme = dark ? "dark" : "light";
  if (doc.body) doc.body.style.backgroundColor = bg;
}

window.addEventListener("koine-preview-settings", applyHtmlPreviewDisplay);

function wireHtmlLinks() {
  const doc = htmlPreview.contentDocument;
  if (!doc) return;
  doc.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const anchor = target?.closest?.(HTML_LINK_SELECTOR) as HTMLAnchorElement | null;
    if (!anchor) return;
    const href = anchor.getAttribute("href") ?? "";
    if (href.startsWith("http://") || href.startsWith("https://")) {
      event.preventDefault();
      void invoke("open_url", { url: href }).catch(() => {});
    }
  });
}

async function loadActivePreview() {
  const token = ++state.previewLoadToken;
  state.previews = [...state.previews];
  const previousKind = state.previewKind;
  const previousPath = state.activePreviewPath;
  let active = activePreview();
  if (active && state.activePreviewPath !== active.path) {
    state.activePreviewPath = active.path;
  }
  if (!active) {
    viewer.clear();
    htmlPreview.removeAttribute("srcdoc");
    textPreview.replaceChildren();
    showEmptyPreview();
    return;
  }
  const kind = active.kind;
  const isReload = previousKind === kind && previousPath === active.path;
  state.previewKind = kind;
  state.activePreviewPath = active.path;
  document.documentElement.dataset.previewKind = kind;
  const previousArtifact = state.currentArtifact;
  const previousPage = viewer.currentPage;
  reloadPdfBtn.disabled = false;
  try {
    if (kind === "pdf") {
      if (!isReload) {
        hideAllPreviewSurfaces();
        pdfPane.hidden = false;
      }
      state.currentArtifact = active.path;
      updateSyncButton();
      const bytes = await invoke<number[]>("read_bytes", { path: active.path });
      if (token !== state.previewLoadToken) return;
      await viewer.load(new Uint8Array(bytes));
      if (token !== state.previewLoadToken) return;
      if (previousArtifact === active.path && previousPage > 1) {
        try {
          await viewer.setPage(previousPage);
        } catch {
          // keep the first page when restoring fails
        }
      }
      state.currentArtifact = active.path;
      updateSyncButton();
      return;
    }
    if (kind === "html") {
      if (!isReload) {
        hideAllPreviewSurfaces();
        previewEmpty.hidden = false;
      }
      state.currentArtifact = null;
      updateSyncButton();
      const html = await invoke<string>("read_text", { path: active.path });
      if (token !== state.previewLoadToken) return;
      const scroll =
        isReload && !htmlPreview.hidden ? htmlPreview.contentWindow?.scrollY ?? 0 : 0;
      if (!isReload) {
        previewEmpty.hidden = true;
        htmlPreview.hidden = false;
      }
      htmlPreview.onload = () => {
        wireHtmlLinks();
        applyHtmlPreviewDisplay();
        if (scroll > 0) htmlPreview.contentWindow?.scrollTo(0, scroll);
      };
      htmlPreview.srcdoc = html;
      return;
    }
    if (kind === "text" || kind === "terminal") {
      if (!isReload) {
        hideAllPreviewSurfaces();
        previewEmpty.hidden = false;
      }
      state.currentArtifact = null;
      updateSyncButton();
      const text = await invoke<string>("read_text", { path: active.path });
      if (token !== state.previewLoadToken) return;
      const scroll = isReload ? textPreview.scrollTop : 0;
      if (!isReload) {
        previewEmpty.hidden = true;
        textPreview.hidden = false;
      }
      renderTerminalText(textPreview, text);
      textPreview.scrollTop = scroll;
      return;
    }
    showEmptyPreview();
  } catch (e) {
    if (token !== state.previewLoadToken) return;
    viewer.clear();
    htmlPreview.removeAttribute("srcdoc");
    textPreview.replaceChildren();
    showEmptyPreview();
    if (!state.watchRunning) setStatus(t("status.previewFailed", { error: String(e) }));
  }
}

export async function reloadActivePreview() {
  await loadActivePreview();
}

export function setPreviews(previews: PreviewOutput[], watch = true) {
  const seen = new Set<string>();
  state.previews = previews.filter((preview) => {
    if (!preview.path || seen.has(preview.path)) return false;
    seen.add(preview.path);
    return true;
  });
  if (!state.previews.some((preview) => preview.path === state.activePreviewPath)) {
    state.activePreviewPath = state.previews[0]?.path ?? null;
  }
  renderPreviewTabs();
  void loadActivePreview();
  if (watch) {
    void invoke("watch_previews", {
      paths: state.previews.map((preview) => preview.path),
    }).catch(() => {});
  }
}

export function clearPreviews() {
  state.previews = [];
  state.activePreviewPath = null;
  state.previewLoadToken += 1;
  viewer.clear();
  htmlPreview.removeAttribute("srcdoc");
  textPreview.replaceChildren();
  renderPreviewTabs();
  showEmptyPreview();
  void invoke("watch_previews", { paths: [] }).catch(() => {});
}

export function handleArtifactChanged(path: string) {
  if (state.buildRunning) return;
  if (state.activePreviewPath === path) void loadActivePreview();
}
