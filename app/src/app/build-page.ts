import { t } from "../i18n";
import { state } from "./state";
import { settings } from "./settings";
import { pluginBuildOverridden, resetPluginBuildSettings } from "./plugin-build";
import { setStatus } from "./ui";

function overrideSummary(pluginId: string): string {
  const override = settings.pluginBuild[pluginId] ?? {};
  const parts: string[] = [];
  if (override.autoBuildOnSave !== undefined) {
    parts.push(
      t(override.autoBuildOnSave ? "settings.buildOverrideAutoOn" : "settings.buildOverrideAutoOff"),
    );
  }
  if (override.buildTimeout !== undefined) {
    parts.push(t("settings.buildOverrideTimeout", { seconds: override.buildTimeout }));
  }
  if (override.autoShowLog) {
    const key =
      override.autoShowLog === "always"
        ? "settings.buildOverrideLogAlways"
        : override.autoShowLog === "problems"
          ? "settings.buildOverrideLogProblems"
          : "settings.buildOverrideLogNever";
    parts.push(t(key));
  }
  return parts.join(" \u00b7 ");
}

export function renderBuildOverrides() {
  const host = document.getElementById("build-plugin-overrides");
  if (!host) return;
  host.replaceChildren();
  const plugins = state.plugins.filter((plugin) => plugin.enabled && plugin.loaded && plugin.hooks.build);
  if (plugins.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = t("settings.buildNoPlugins");
    host.appendChild(empty);
    return;
  }
  for (const plugin of plugins) {
    const row = document.createElement("div");
    row.className = "setting-row static build-override-row";
    const name = document.createElement("span");
    name.className = "build-override-name";
    const mark = document.createElement("span");
    mark.className = "plugin-mark";
    mark.setAttribute("aria-hidden", "true");
    if (plugin.icon) {
      const img = document.createElement("img");
      img.src = plugin.icon;
      img.alt = "";
      mark.appendChild(img);
    } else {
      mark.textContent = (Array.from(plugin.name.trim())[0] ?? "?").toUpperCase();
    }
    name.append(mark, document.createTextNode(plugin.name));
    const actions = document.createElement("span");
    actions.className = "setting-control build-override-actions";
    const overridden = pluginBuildOverridden(plugin.id);
    const status = document.createElement("span");
    status.className = overridden ? "build-override-status custom" : "build-override-status";
    status.textContent = overridden ? overrideSummary(plugin.id) : t("settings.pluginBuildUsingDefaults");
    actions.appendChild(status);
    const configure = document.createElement("button");
    configure.type = "button";
    configure.className = "small-btn";
    configure.textContent = t("settings.configure");
    configure.addEventListener("click", () => {
      document.dispatchEvent(
        new CustomEvent("koine-open-plugin-settings", { detail: { pluginId: plugin.id } }),
      );
    });
    actions.appendChild(configure);
    if (overridden) {
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "small-btn";
      reset.textContent = t("settings.resetOverride");
      reset.addEventListener("click", () => {
        resetPluginBuildSettings(plugin.id);
        setStatus(t("settings.pluginBuildResetDone"));
        renderBuildOverrides();
      });
      actions.appendChild(reset);
    }
    row.append(name, actions);
    host.appendChild(row);
  }
}
