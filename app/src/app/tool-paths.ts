import { invoke } from "@tauri-apps/api/core";
import { settings, persistSettings, TOOL_COMMAND_RE } from "./settings";
import type { ToolProbe } from "./types";

export async function syncToolPaths(): Promise<void> {
  try {
    await invoke("set_tool_paths", { paths: settings.toolPaths });
  } catch {
    // backend unavailable in browser tests; build calls also retry before running
  }
}

export async function saveToolPath(command: string, value: string): Promise<void> {
  if (!TOOL_COMMAND_RE.test(command)) return;
  const path = value.trim().slice(0, 4096);
  if (path) settings.toolPaths[command] = path;
  else delete settings.toolPaths[command];
  persistSettings();
  await syncToolPaths();
}

export async function probeToolCommands(commands: string[]): Promise<Record<string, ToolProbe>> {
  await syncToolPaths();
  if (commands.length === 0) return {};
  try {
    const list = await invoke<ToolProbe[]>("probe_tools", { commands });
    const out: Record<string, ToolProbe> = {};
    for (const probe of list) out[probe.command] = probe;
    return out;
  } catch {
    return {};
  }
}

export async function browseToolPath(command: string, title: string): Promise<string | null> {
  try {
    const request: Record<string, unknown> = { mode: "open", title, multiple: false };
    const picked = await invoke<string[] | null>("dialog_native", { request });
    return picked?.[0] ?? null;
  } catch {
    return null;
  }
}
