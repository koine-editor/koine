export type PluginApiHint = "update" | "contact" | null;

function parseApi(value: string): [number, number] | null {
  const match = /^v(\d+)\.(\d+)$/.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2])];
}

export function pluginApiHint(required: string, supported: string): PluginApiHint {
  const want = parseApi(required);
  const have = parseApi(supported);
  if (!want || !have) return null;
  if (want[0] > have[0] || (want[0] === have[0] && want[1] > have[1])) return "update";
  if (want[0] < have[0]) return "contact";
  return null;
}

export function pluginApiHintFromError(error: unknown, hostFallback = ""): PluginApiHint {
  const versions = String(error).match(/v\d+\.\d+/g) ?? [];
  const required = versions[0] ?? "";
  const supported = versions[1] ?? hostFallback;
  return pluginApiHint(required, supported);
}

export function pluginApiHintKey(hint: PluginApiHint): string | null {
  if (hint === "update") return "plugins.apiUpdateHint";
  if (hint === "contact") return "plugins.apiContactHint";
  return null;
}
