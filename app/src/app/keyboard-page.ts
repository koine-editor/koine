import { t } from "../i18n";

interface ShortcutRow {
  labelKey: string;
  scopeKey: string;
  keys: string[];
}

const SHORTCUTS: ShortcutRow[] = [
  { labelKey: "shortcuts.save", scopeKey: "shortcuts.global", keys: ["Ctrl", "S"] },
  { labelKey: "shortcuts.build", scopeKey: "shortcuts.global", keys: ["Ctrl", "B"] },
  { labelKey: "shortcuts.toggleSidebar", scopeKey: "shortcuts.global", keys: ["F2"] },
  { labelKey: "shortcuts.toggleSymbols", scopeKey: "shortcuts.global", keys: ["F3"] },
  { labelKey: "shortcuts.togglePluginPanel", scopeKey: "shortcuts.global", keys: ["F4"] },
  { labelKey: "shortcuts.uiFontIncrease", scopeKey: "shortcuts.global", keys: ["Ctrl", "="] },
  { labelKey: "shortcuts.uiFontDecrease", scopeKey: "shortcuts.global", keys: ["Ctrl", "-"] },
  { labelKey: "shortcuts.uiFontReset", scopeKey: "shortcuts.global", keys: ["Ctrl", "0"] },
  { labelKey: "shortcuts.acceptCompletion", scopeKey: "shortcuts.editor", keys: ["Tab"] },
  { labelKey: "shortcuts.balanced", scopeKey: "shortcuts.editor", keys: ["Ctrl", "Shift", "B"] },
  { labelKey: "shortcuts.continueLine", scopeKey: "shortcuts.editor", keys: ["Enter"] },
  { labelKey: "shortcuts.smartBackspace", scopeKey: "shortcuts.editor", keys: ["Backspace"] },
];

export function renderShortcutList() {
  const host = document.getElementById("shortcut-list");
  if (!host) return;
  host.replaceChildren();
  for (const row of SHORTCUTS) {
    const item = document.createElement("div");
    item.className = "setting-row shortcut-row";
    const action = document.createElement("span");
    action.className = "shortcut-action";
    action.textContent = t(row.labelKey);
    const scope = document.createElement("span");
    scope.className = "shortcut-scope";
    scope.textContent = t(row.scopeKey);
    const keys = document.createElement("span");
    keys.className = "shortcut-keys";
    row.keys.forEach((key, index) => {
      if (index > 0) {
        const plus = document.createElement("span");
        plus.className = "shortcut-plus";
        plus.textContent = "+";
        keys.appendChild(plus);
      }
      const kbd = document.createElement("kbd");
      kbd.textContent = key;
      keys.appendChild(kbd);
    });
    item.append(action, scope, keys);
    host.appendChild(item);
  }
  filterShortcutList();
}

export function filterShortcutList() {
  const input = document.getElementById("shortcut-search") as HTMLInputElement | null;
  const host = document.getElementById("shortcut-list");
  const empty = document.getElementById("shortcut-empty");
  if (!host) return;
  const query = (input?.value ?? "").trim().toLowerCase();
  let visible = 0;
  host.querySelectorAll<HTMLElement>(".shortcut-row").forEach((row) => {
    const match = !query || (row.textContent ?? "").toLowerCase().includes(query);
    row.hidden = !match;
    if (match) visible += 1;
  });
  if (empty) empty.hidden = visible > 0;
}

export function initKeyboardPage() {
  const input = document.getElementById("shortcut-search") as HTMLInputElement | null;
  if (input) input.addEventListener("input", filterShortcutList);
  renderShortcutList();
}
