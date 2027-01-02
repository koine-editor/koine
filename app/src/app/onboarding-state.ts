import type { Locale } from "../i18n";
import { platform } from "./dom";
import { SETTINGS_KEY } from "./settings";
import type { CatalogPlugin, CatalogTool, ToolProbe } from "./types";

export const ONBOARDING_KEY = "koine.onboarding";
export const CATALOG_CACHE_KEY = "koine.pluginCatalog";
export type ObPlatform = "linux" | "macos" | "windows";
export type InstallStatus = "pending" | "installing" | "done" | "error";

export interface InstallEntry {
  status: InstallStatus;
  error?: string;
}

export interface GuideStep {
  title: string;
  description: string;
  code: string;
}

export interface OnboardingState {
  open: boolean;
  step: number;
  catalog: CatalogPlugin[];
  loading: boolean;
  loadError: string;
  selected: Set<string>;
  probes: Record<string, ToolProbe>;
  probing: boolean;
  os: ObPlatform;
  trusted: boolean;
  installs: Record<string, InstallEntry>;
}

export const ob: OnboardingState = {
  open: false,
  step: 1,
  catalog: [],
  loading: false,
  loadError: "",
  selected: new Set(),
  probes: {},
  probing: false,
  os: platform === "macos" ? "macos" : platform === "windows" ? "windows" : "linux",
  trusted: false,
  installs: {},
};

export function localized(value: unknown, locale: Locale): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  const order = locale === "zh-CN" ? ["zh", "en"] : ["en", "zh"];
  for (const key of order) {
    if (typeof record[key] === "string" && record[key]) return record[key] as string;
  }
  return "";
}

export function guideSteps(tool: CatalogTool, locale: Locale, os: ObPlatform): GuideStep[] {
  if (!tool.guides || typeof tool.guides !== "object") return [];
  const byLocale = tool.guides as Record<string, unknown>;
  const localeOrder = locale === "zh-CN" ? ["zh", "en"] : ["en", "zh"];
  for (const key of localeOrder) {
    const groups = byLocale[key];
    if (!groups || typeof groups !== "object") continue;
    const steps = (groups as Record<string, unknown>)[os];
    if (Array.isArray(steps)) {
      return steps
        .filter((step): step is Record<string, unknown> => !!step && typeof step === "object")
        .map((step) => ({
          title: typeof step.title === "string" ? step.title : "",
          description: typeof step.description === "string" ? step.description : "",
          code: typeof step.code === "string" ? step.code : "",
        }))
        .filter((step) => step.title || step.description || step.code);
    }
  }
  return [];
}

export function shouldShowOnboarding(): boolean {
  try {
    if (localStorage.getItem(ONBOARDING_KEY)) return false;
    return !localStorage.getItem(SETTINGS_KEY);
  } catch {
    return false;
  }
}

export function markOnboardingDone() {
  try {
    localStorage.setItem(ONBOARDING_KEY, JSON.stringify({ version: 1 }));
  } catch {
    // storage unavailable; the guide may show again next launch
  }
}

export function loadCachedCatalog(): CatalogPlugin[] {
  try {
    const raw = localStorage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is CatalogPlugin => {
      if (!entry || typeof entry !== "object") return false;
      const item = entry as Partial<CatalogPlugin>;
      return (
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        Array.isArray(item.extensions) &&
        Array.isArray(item.tools)
      );
    });
  } catch {
    return [];
  }
}

export function saveCachedCatalog(catalog: CatalogPlugin[]) {
  try {
    localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(catalog));
  } catch {
    // storage unavailable; the catalog is still kept in memory
  }
}
