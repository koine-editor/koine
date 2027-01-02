import { t } from "../i18n";
import { settings } from "./settings";
import { browseToolPath, saveToolPath } from "./tool-paths";
import { button, el } from "./onboarding-dom";
import type { CatalogTool } from "./types";

export function toolPathEditor(tool: CatalogTool, onChanged: () => void): HTMLElement {
  const wrap = el("div", "ob-path-box");
  wrap.appendChild(el("div", "ob-path-hint", t("tools.onboardingHint")));
  for (const raw of tool.commands ?? []) {
    const command = raw.trim();
    if (!command) continue;
    const row = el("div", "ob-path-row");
    row.appendChild(el("code", "ob-path-command", command));
    const input = el("input", "ob-path-input") as HTMLInputElement;
    input.type = "text";
    input.spellcheck = false;
    input.value = settings.toolPaths[command] ?? "";
    const placeholder = t("tools.pathPlaceholder", { command });
    input.placeholder = placeholder;
    input.title = placeholder;
    input.setAttribute("aria-label", placeholder);
    const commit = async (value: string) => {
      input.value = value;
      await saveToolPath(command, value);
      onChanged();
    };
    input.addEventListener("change", () => void commit(input.value));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        input.blur();
      }
    });
    row.appendChild(input);
    row.appendChild(
      button(t("tools.browse"), "ob-link", () => {
        void (async () => {
          const picked = await browseToolPath(command, t("tools.browseTitle", { command }));
          if (picked) await commit(picked);
        })();
      }),
    );
    wrap.appendChild(row);
  }
  return wrap;
}
