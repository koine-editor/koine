import { invoke } from "@tauri-apps/api/core";
import { getLocale, t } from "../i18n";
import { state } from "./state";
import { view } from "./editor";
import { activePlugin } from "./profile";
import { setStatus } from "./ui";
import { insertGrid, insertMenuBtn, insertPopup, insertWrap } from "./dom";
import { expandInsertTemplate, lineIndent } from "./insert-template";
import type { InsertItem, InsertMenu } from "./types";

let currentPluginId: string | null = null;
let currentFile: string | null = null;
let currentSelection = "";
let openToken = 0;
let gridHideTimer: number | undefined;
let gridHover = { rows: 2, cols: 2 };

function clearGridTimer() {
  if (gridHideTimer !== undefined) {
    window.clearTimeout(gridHideTimer);
    gridHideTimer = undefined;
  }
}

function closeInsertMenu() {
  clearGridTimer();
  openToken += 1;
  currentPluginId = null;
  currentFile = null;
  currentSelection = "";
  insertPopup.hidden = true;
  insertGrid.hidden = true;
  insertPopup.replaceChildren();
  insertGrid.replaceChildren();
  insertMenuBtn.setAttribute("aria-expanded", "false");
  insertMenuBtn.classList.remove("active");
}

function clampGrid(value: number, min: number, max: number, fallback: number) {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : fallback));
}

function hideInsertGrid() {
  if (insertGrid.contains(document.activeElement)) return;
  clearGridTimer();
  insertGrid.hidden = true;
  insertGrid.replaceChildren();
}

function hideInsertGridSoon() {
  clearGridTimer();
  gridHideTimer = window.setTimeout(hideInsertGrid, 160);
}

function showInsertGrid(item: InsertItem, anchor: HTMLElement) {
  const picker = item.picker;
  if (!picker || picker.kind !== "grid") return;
  clearGridTimer();
  insertGrid.replaceChildren();
  const minRows = picker.minRows;
  const minCols = picker.minCols;
  const maxRows = picker.maxRows;
  const maxCols = picker.maxCols;
  gridHover = {
    rows: clampGrid(3, minRows, maxRows, minRows),
    cols: clampGrid(3, minCols, maxCols, minCols),
  };
  const title = document.createElement("div");
  title.className = "insert-grid-title";
  title.textContent = item.label;
  insertGrid.appendChild(title);
  const grid = document.createElement("div");
  grid.className = "insert-grid";
  grid.style.gridTemplateColumns = `repeat(${maxCols}, 22px)`;
  const cells: HTMLButtonElement[] = [];
  const paint = () => {
    for (const cell of cells) {
      const row = Number(cell.dataset.row);
      const col = Number(cell.dataset.col);
      cell.classList.toggle(
        "on",
        row >= minRows && row <= gridHover.rows && col >= minCols && col <= gridHover.cols,
      );
    }
  };
  for (let row = 1; row <= maxRows; row++) {
    for (let col = 1; col <= maxCols; col++) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "insert-grid-cell";
      cell.dataset.row = String(row);
      cell.dataset.col = String(col);
      cell.setAttribute("aria-label", t("insert.gridSize", { rows: row, cols: col }));
      cell.addEventListener("pointerenter", () => {
        const rows = clampGrid(row, minRows, maxRows, gridHover.rows);
        const cols = clampGrid(col, minCols, maxCols, gridHover.cols);
        if (rows === gridHover.rows && cols === gridHover.cols) return;
        gridHover = { rows, cols };
        rowsInput.value = String(rows);
        colsInput.value = String(cols);
        paint();
      });
      cell.addEventListener("click", (event) => {
        event.stopPropagation();
        const rows = clampGrid(row, minRows, maxRows, gridHover.rows);
        const cols = clampGrid(col, minCols, maxCols, gridHover.cols);
        rowsInput.value = String(rows);
        colsInput.value = String(cols);
        gridHover = { rows, cols };
        paint();
        void applyInsertItem(item, { rows, cols });
      });
      cells.push(cell);
      grid.appendChild(cell);
    }
  }
  const form = document.createElement("div");
  form.className = "insert-grid-form";
  const field = (labelKey: string, fieldName: "rows" | "cols", min: number, max: number, value: number) => {
    const wrap = document.createElement("label");
    wrap.className = "insert-grid-field";
    const label = document.createElement("span");
    label.textContent = t(labelKey);
    const input = document.createElement("input");
    input.type = "number";
    input.className = "insert-grid-input";
    input.dataset.field = fieldName;
    input.min = String(min);
    input.max = String(max);
    input.step = "1";
    input.inputMode = "numeric";
    input.value = String(value);
    input.setAttribute("aria-label", t(labelKey));
    wrap.append(label, input);
    return { wrap, input };
  };
  const rowsField = field("insert.rows", "rows", minRows, maxRows, gridHover.rows);
  const colsField = field("insert.cols", "cols", minCols, maxCols, gridHover.cols);
  const rowsInput = rowsField.input;
  const colsInput = colsField.input;
  const times = document.createElement("span");
  times.className = "insert-grid-times";
  times.textContent = "\u00d7";
  const applyBtn = document.createElement("button");
  applyBtn.type = "button";
  applyBtn.className = "insert-grid-apply";
  applyBtn.textContent = t("insert.apply");
  form.append(rowsField.wrap, times, colsField.wrap, applyBtn);
  const syncInputs = (clampValues: boolean) => {
    const parsedRows = Number.parseInt(rowsInput.value, 10);
    const parsedCols = Number.parseInt(colsInput.value, 10);
    if (clampValues) {
      const rows = clampGrid(parsedRows, minRows, maxRows, gridHover.rows);
      const cols = clampGrid(parsedCols, minCols, maxCols, gridHover.cols);
      rowsInput.value = String(rows);
      colsInput.value = String(cols);
      gridHover = { rows, cols };
      paint();
      return;
    }
    if (!Number.isFinite(parsedRows) || !Number.isFinite(parsedCols)) return;
    if (parsedRows < minRows || parsedRows > maxRows) return;
    if (parsedCols < minCols || parsedCols > maxCols) return;
    gridHover = { rows: parsedRows, cols: parsedCols };
    paint();
  };
  const applyFromForm = () => {
    const rows = clampGrid(Number.parseInt(rowsInput.value, 10), minRows, maxRows, gridHover.rows);
    const cols = clampGrid(Number.parseInt(colsInput.value, 10), minCols, maxCols, gridHover.cols);
    rowsInput.value = String(rows);
    colsInput.value = String(cols);
    gridHover = { rows, cols };
    paint();
    void applyInsertItem(item, { rows, cols });
  };
  for (const input of [rowsInput, colsInput]) {
    input.addEventListener("input", () => syncInputs(false));
    input.addEventListener("change", () => syncInputs(true));
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      applyFromForm();
    });
  }
  applyBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    applyFromForm();
  });
  insertGrid.append(grid, form);
  insertGrid.hidden = false;
  paint();
  const rect = anchor.getBoundingClientRect();
  const width = insertGrid.offsetWidth || 212;
  const height = insertGrid.offsetHeight || 216;
  let left = rect.right + 1;
  if (left + width > window.innerWidth - 6) left = rect.left - width - 1;
  let top = rect.top - 4;
  if (top + height > window.innerHeight - 6) top = window.innerHeight - height - 6;
  insertGrid.style.left = `${Math.max(6, left)}px`;
  insertGrid.style.top = `${Math.max(6, top)}px`;
}

function insertTemplateIntoEditor(template: string) {
  const sel = view.state.selection.main;
  const selected = view.state.sliceDoc(sel.from, sel.to);
  const line = view.state.doc.lineAt(sel.from);
  const expanded = expandInsertTemplate(template, selected, lineIndent(line.text));
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: expanded.text },
    selection: { anchor: sel.from + expanded.cursor },
    userEvent: "input",
  });
  view.focus();
}

async function applyInsertItem(item: InsertItem, params: Record<string, number> | null) {
  const pluginId = currentPluginId;
  const file = currentFile;
  const selection = currentSelection;
  if (!pluginId || !file) return;
  try {
    const template = await invoke<string | null>("plugin_insert_action", {
      pluginId,
      itemId: item.id,
      params,
      file,
      selection,
      locale: getLocale(),
    });
    if (template !== null) insertTemplateIntoEditor(template);
  } catch (e) {
    setStatus(t("insert.failed", { error: String(e) }));
  } finally {
    closeInsertMenu();
  }
}

function renderInsertMenu(menu: InsertMenu) {
  insertPopup.replaceChildren();
  let first = true;
  for (const group of menu.groups) {
    if (!first) {
      const sep = document.createElement("div");
      sep.className = "insert-sep";
      insertPopup.appendChild(sep);
    }
    first = false;
    const head = document.createElement("div");
    head.className = "insert-group-label";
    head.textContent = group.label;
    insertPopup.appendChild(head);
    for (const item of group.items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "insert-item";
      btn.setAttribute("role", "menuitem");
      btn.dataset.itemId = item.id;
      const glyph = document.createElement("span");
      glyph.className = "insert-glyph";
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = item.glyph ?? "";
      btn.appendChild(glyph);
      const label = document.createElement("span");
      label.className = "insert-label";
      label.textContent = item.label;
      btn.appendChild(label);
      if (item.hint) {
        const hint = document.createElement("span");
        hint.className = "insert-hint";
        hint.textContent = item.hint;
        btn.appendChild(hint);
      }
      const gridPicker = item.picker?.kind === "grid";
      if (gridPicker) {
        const arrow = document.createElement("span");
        arrow.className = "insert-arrow";
        arrow.setAttribute("aria-hidden", "true");
        btn.appendChild(arrow);
      }
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (gridPicker) showInsertGrid(item, btn);
        else void applyInsertItem(item, null);
      });
      btn.addEventListener("pointerenter", () => {
        if (gridPicker) showInsertGrid(item, btn);
        else hideInsertGridSoon();
      });
      btn.addEventListener("pointerleave", () => {
        if (gridPicker) hideInsertGridSoon();
      });
      insertPopup.appendChild(btn);
    }
  }
}

async function openInsertMenu() {
  if (!state.currentPath) return;
  const plugin = activePlugin(state.currentPath);
  if (!plugin?.hooks.insert) return;
  const token = ++openToken;
  const sel = view.state.selection.main;
  const selection = view.state.sliceDoc(sel.from, sel.to);
  let menu: InsertMenu | null;
  try {
    menu = await invoke<InsertMenu | null>("plugin_insert_menu", {
      pluginId: plugin.id,
      file: state.currentPath,
      selection,
      locale: getLocale(),
    });
  } catch (e) {
    setStatus(t("insert.failed", { error: String(e) }));
    return;
  }
  if (token !== openToken) return;
  if (!menu || menu.groups.length === 0) {
    closeInsertMenu();
    return;
  }
  currentPluginId = plugin.id;
  currentFile = state.currentPath;
  currentSelection = selection;
  renderInsertMenu(menu);
  insertPopup.hidden = false;
  insertMenuBtn.setAttribute("aria-expanded", "true");
  insertMenuBtn.classList.add("active");
}

export function initPluginInsertMenu() {
  insertMenuBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!insertPopup.hidden) {
      closeInsertMenu();
      return;
    }
    void openInsertMenu();
  });
  insertGrid.addEventListener("pointerenter", clearGridTimer);
  insertGrid.addEventListener("pointerleave", hideInsertGridSoon);
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as Node | null;
    if (target && insertWrap.contains(target)) return;
    if (!insertPopup.hidden || !insertGrid.hidden) closeInsertMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || (insertPopup.hidden && insertGrid.hidden)) return;
    event.preventDefault();
    closeInsertMenu();
    insertMenuBtn.focus();
  });
  window.addEventListener("resize", closeInsertMenu);
}
