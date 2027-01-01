import zh from "./locales/zh-CN.json";
import en from "./locales/en.json";

export type Locale = "zh-CN" | "en";
export type LocaleSetting = "system" | Locale;

export const LOCALES: { id: Locale; labelKey: string }[] = [
  { id: "zh-CN", labelKey: "settings.langZh" },
  { id: "en", labelKey: "settings.langEn" },
];

const messages: Record<Locale, Record<string, string>> = {
  "zh-CN": zh,
  en,
};

let currentLocale: Locale = "zh-CN";

export function detectLocale(): Locale {
  return navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export function resolveLocale(setting: LocaleSetting): Locale {
  return setting === "system" ? detectLocale() : setting;
}

export function setLocale(locale: Locale) {
  currentLocale = locale;
  document.documentElement.lang = locale;
}

export function getLocale(): Locale {
  return currentLocale;
}

export function t(key: string, vars?: Record<string, string | number>): string {
  const template = messages[currentLocale]?.[key] ?? messages["zh-CN"][key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    name in vars ? String(vars[name]) : `{${name}}`,
  );
}

export function applyTranslations(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n ?? "");
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-html]").forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml ?? "");
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle ?? "");
  });
  root
    .querySelectorAll<HTMLElement>("[data-i18n-placeholder]")
    .forEach((el) => {
      el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder ?? ""));
    });
  root.querySelectorAll<HTMLElement>("[data-i18n-label]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.i18nLabel ?? ""));
  });
}
