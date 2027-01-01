import { t } from "../i18n";
import { filesEmpty, filesList } from "./dom";
import { activePlugin } from "./profile";
import { resolveRelated } from "./related";
import { state } from "./state";

let openHandler: ((path: string) => void) | null = null;

export function setFilesOpenHandler(handler: (path: string) => void) {
  openHandler = handler;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function renderFiles(currentText: string) {
  filesList.replaceChildren();
  const rootOpen =
    state.rootPath && state.docTabs.some((tab) => tab.path === state.rootPath)
      ? state.rootPath
      : null;
  const basePath = rootOpen ?? state.currentPath;
  if (!basePath) {
    filesEmpty.textContent = t("files.emptyNoFile");
    filesEmpty.hidden = false;
    return;
  }
  const baseTab = state.docTabs.find((tab) => tab.path === basePath);
  const text =
    basePath === state.currentPath ? currentText : baseTab?.state.doc.toString() ?? currentText;
  const plugin = activePlugin(basePath);
  const paths = [basePath, ...resolveRelated(basePath, text, plugin?.related ?? [])];
  filesEmpty.textContent = t("files.empty");
  filesEmpty.hidden = paths.length > 1;
  for (const path of paths) {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = `files-item${path === state.currentPath ? " active" : ""}`;
    button.title = path;
    if (path === state.currentPath) button.setAttribute("aria-current", "page");
    const icon = document.createElement("span");
    icon.className = "files-item-icon";
    icon.innerHTML =
      '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 1.5h5l3 3V14.5H4z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M9 1.5v3h3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
    const label = document.createElement("span");
    label.className = "files-item-label";
    label.textContent = baseName(path);
    button.append(icon, label);
    button.addEventListener("click", () => openHandler?.(path));
    row.appendChild(button);
    filesList.appendChild(row);
  }
}
