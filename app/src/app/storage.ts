import type { StartupAction } from "./types";

export const RECENT_FILES_KEY = "koine.recentFiles";
export function loadRecentFiles(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_FILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string").slice(0, 10);
  } catch {
    return [];
  }
}
export const PROFILE_OVERRIDES_KEY = "koine.profileOverrides";
export function loadProfileOverrides(): Record<string, string> {
  try {
    const raw = localStorage.getItem(PROFILE_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [path, value] of Object.entries(parsed)) {
      if (typeof value === "string" && /^[a-z0-9._-]{1,64}$/.test(value)) out[path] = value;
    }
    return out;
  } catch {
    return {};
  }
}
export const RECENT_SYMBOLS_KEY = "koine.recentSymbols";
export function loadRecentSymbols(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SYMBOLS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

export function startupFile(
  initial: string | null,
  startup: StartupAction,
  recent: string[],
): string | null {
  if (initial) return initial;
  if (startup === "last" && recent.length > 0) return recent[0];
  return null;
}
