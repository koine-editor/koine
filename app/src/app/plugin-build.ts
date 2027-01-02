import { clampNumber, persistSettings, settings } from "./settings";
import type { AutoShowLog, PluginBuildSettings } from "./types";

export function buildSettingsFor(pluginId: string | null): PluginBuildSettings {
  const override = pluginId ? settings.pluginBuild[pluginId] : undefined;
  return {
    autoBuildOnSave: override?.autoBuildOnSave ?? settings.autoBuildOnSave,
    buildTimeout: override?.buildTimeout ?? settings.buildTimeout,
    autoShowLog: (override?.autoShowLog ?? settings.autoShowLog) as AutoShowLog,
  };
}

export function updatePluginBuildSetting<K extends keyof PluginBuildSettings>(
  pluginId: string,
  key: K,
  value: PluginBuildSettings[K],
) {
  const next = { ...settings.pluginBuild[pluginId] };
  if (key === "autoBuildOnSave") next.autoBuildOnSave = Boolean(value);
  else if (key === "autoShowLog") {
    next.autoShowLog = (
      value === "problems" || value === "never" ? value : "always"
    ) as AutoShowLog;
  } else {
    next.buildTimeout = clampNumber(value, 10, 3600, settings.buildTimeout);
  }
  settings.pluginBuild = { ...settings.pluginBuild, [pluginId]: next };
  persistSettings();
}
