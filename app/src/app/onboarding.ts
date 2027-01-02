import { invoke } from "@tauri-apps/api/core";
import { getLocale, t, type Locale } from "../i18n";
import { aboutVersion, platform } from "./dom";
import { persistSettings, settings } from "./settings";
import { state } from "./state";
import type { CatalogPlugin, CatalogTool, ToolProbe } from "./types";
import { refreshPlugins } from "./plugins-actions";
import { applyLocale } from "./settings-ui";
import { enhanceSelects } from "../selects";
import { applyVisualSettings } from "./layout";
import { button, buttonWithArrow, el, pluginIcon, selectField } from "./onboarding-dom";
import {
  guideSteps,
  loadCachedCatalog,
  localized,
  markOnboardingDone,
  ob,
  saveCachedCatalog,
  shouldShowOnboarding,
  type ObPlatform,
} from "./onboarding-state";

const TOTAL_STEPS = 4;
let onboardingRoot: HTMLElement | null = null;

function root(): HTMLElement {
  if (!onboardingRoot) onboardingRoot = document.getElementById("onboarding");
  if (!onboardingRoot) {
    onboardingRoot = document.createElement("div");
    onboardingRoot.id = "onboarding";
    onboardingRoot.className = "onboarding";
    onboardingRoot.hidden = true;
    document.body.appendChild(onboardingRoot);
  }
  return onboardingRoot;
}
export async function maybeStartOnboarding(): Promise<void> {
  if (shouldShowOnboarding()) await openOnboarding();
}

export async function openOnboarding(force = false): Promise<void> {
  if (ob.open) return;
  if (!force && !shouldShowOnboarding()) return;
  ob.open = true;
  ob.step = 1;
  const cached = loadCachedCatalog();
  if (cached.length > 0) ob.catalog = cached;
  ob.selected = new Set();
  ob.probes = {};
  ob.loading = false;
  ob.loadError = "";
  ob.trusted = false;
  ob.installs = {};
  ob.os = platform === "macos" ? "macos" : platform === "windows" ? "windows" : "linux";
  const host = root();
  host.hidden = false;
  render();
  await loadCatalog();
}

async function loadCatalog() {
  ob.loadError = "";
  if (ob.catalog.length === 0) {
    ob.loading = true;
    render();
  }
  try {
    const catalog = await invoke<CatalogPlugin[]>("plugin_catalog", { rules: settings.downloadRules });
    ob.catalog = catalog;
    if (catalog.length > 0) saveCachedCatalog(catalog);
  } catch (error) {
    if (ob.catalog.length === 0) ob.loadError = String(error);
  } finally {
    ob.loading = false;
    render();
  }
}

function selectedPlugins(): CatalogPlugin[] {
  return ob.catalog.filter((plugin) => ob.selected.has(plugin.id));
}

function installedIds(): Set<string> {
  return new Set(state.plugins.filter((plugin) => plugin.source === "user").map((p) => p.id));
}

function finish() {
  markOnboardingDone();
  ob.open = false;
  const host = root();
  host.hidden = true;
  host.replaceChildren();
}

function skip() { finish(); }

function stepRow(n: number, labelKey: string, descKey: string): HTMLElement {
  const row = el("div", "ob-step-row");
  if (n === ob.step) row.classList.add("active");
  if (n < ob.step) row.classList.add("done");
  const num = el("span", "ob-step-num");
  if (n < ob.step) num.textContent = "\u2713";
  else num.textContent = String(n).padStart(2, "0");
  const copy = el("div");
  copy.append(el("div", "ob-step-label", t(labelKey)), el("div", "ob-step-desc", t(descKey)));
  row.append(num, copy);
  return row;
}

function shell(): { main: HTMLElement } {
  const host = root();
  host.replaceChildren();
  const win = el("div", "ob-window");

  const rail = el("aside", "ob-rail");
  const brand = el("div", "ob-brand");
  const logo = el("img", "ob-brand-logo");
  logo.src = "/koine-icon.svg";
  logo.alt = "";
  const brandText = el("div");
  brandText.append(el("div", "ob-brand-name", "Koine"), el("div", "ob-brand-sub", t("ob.brandSub")));
  brand.append(logo, brandText);
  rail.appendChild(brand);

  const steps = el("nav", "ob-steps");
  steps.setAttribute("aria-label", t("ob.stepsLabel"));
  steps.append(
    stepRow(1, "ob.step1", "ob.step1Desc"),
    stepRow(2, "ob.step2", "ob.step2Desc"),
    stepRow(3, "ob.step3", "ob.step3Desc"),
    stepRow(4, "ob.step4", "ob.step4Desc"),
  );
  rail.appendChild(steps);
  const foot = el("div", "ob-rail-foot");
  foot.append(el("p", "", t("ob.railNote")), el("span", "ob-mono", `Koine ${aboutVersion.textContent || ""}`));
  rail.appendChild(foot);

  const mainWrap = el("div", "ob-main");
  const topbar = el("div", "ob-topbar");
  const crumb = el("span", "ob-crumb", t("ob.stepOf", { step: ob.step, total: TOTAL_STEPS }));
  topbar.appendChild(crumb);
  if (ob.step < TOTAL_STEPS) {
    topbar.appendChild(button(t("ob.topSkip"), "ob-text-btn", skip));
  }
  const main = el("div", "ob-screen");
  mainWrap.append(topbar, main);
  win.append(rail, mainWrap);
  host.appendChild(win);
  return { main };
}

function heading(kickerKey: string, titleKey: string, ledeKey: string, vars?: Record<string, string | number>): HTMLElement {
  const box = el("div", "ob-heading");
  box.append(
    el("div", "ob-kicker", t(kickerKey, { step: ob.step, total: TOTAL_STEPS })),
    el("h1", "", t(titleKey)),
    el("p", "ob-lede", t(ledeKey, vars)),
  );
  return box;
}

function footer(...children: HTMLElement[]): HTMLElement {
  const bar = el("div", "ob-foot");
  for (const child of children) bar.appendChild(child);
  return bar;
}

function renderStep1() {
  const { main } = shell();
  main.appendChild(heading("ob.kicker", "ob.welcomeTitle", "ob.welcomeLede"));
  const fields = el("div", "ob-fields");
  fields.append(
    selectField(
      "ob-language",
      "settings.language",
      [
        ["system", t("settings.langSystem")],
        ["en", t("settings.langEn")],
        ["zh-CN", t("settings.langZh")],
      ],
      settings.locale,
      (value) => {
        settings.locale = value === "system" || value === "en" ? value : "zh-CN";
        persistSettings();
        applyLocale();
        render();
      },
    ),
    selectField(
      "ob-theme",
      "settings.theme",
      [
        ["system", t("settings.themeSystem")],
        ["light", t("settings.themeLight")],
        ["dark", t("settings.themeDark")],
      ],
      settings.theme,
      (value) => {
        settings.theme = value === "light" || value === "dark" ? value : "system";
        persistSettings();
        applyVisualSettings();
        render();
      },
    ),
  );
  main.appendChild(fields);

  main.appendChild(el("div", "ob-flex"));
  main.appendChild(footer(
    el("div", "ob-foot-info", t("ob.localeNote")),
    button(t("ob.skip"), "ob-btn ob-btn-ghost", skip),
    buttonWithArrow(t("ob.continue"), "ob-btn ob-btn-primary", () => {
      ob.step = 2;
      render();
    }),
  ));
}

function renderStep2() {
  const { main } = shell();
  main.appendChild(heading("ob.kicker", "ob.langTitle", "ob.langLede"));

  if (ob.loading) {
    main.appendChild(el("div", "ob-state-box", t("ob.loadingCatalog")));
    return;
  }
  if (ob.loadError) {
    const box = el("div", "ob-state-box ob-state-error");
    box.append(el("p", "", t("ob.catalogFailed", { error: ob.loadError })));
    box.appendChild(button(t("ob.retry"), "ob-btn ob-btn-secondary", () => void loadCatalog()));
    main.appendChild(box);
    main.appendChild(el("div", "ob-flex"));
    main.appendChild(footer(
      el("div", "ob-foot-info", t("ob.catalogFailedSkip")),
      button(t("ob.skip"), "ob-btn ob-btn-ghost", skip),
      button(t("ob.back"), "ob-btn ob-btn-secondary", () => {
        ob.step = 1;
        render();
      }),
    ));
    return;
  }
  const languagePlugins = ob.catalog.filter((plugin) => plugin.extensions.length > 0);
  if (languagePlugins.length === 0) {
    main.appendChild(el("div", "ob-state-box", t("ob.noPlugins")));
  }

  const installed = installedIds();
  const grid = el("div", "ob-lang-grid");
  for (const plugin of languagePlugins) {
    const card = el("button", `ob-lang-card${ob.selected.has(plugin.id) ? " selected" : ""}`);
    card.type = "button";
    card.setAttribute("aria-pressed", String(ob.selected.has(plugin.id)));
    card.dataset.id = plugin.id;
    const copy = el("span", "ob-lang-copy");
    const name = el("span", "ob-lang-name", plugin.name);
    if (installed.has(plugin.id)) name.appendChild(el("span", "ob-installed", t("ob.installed")));
    const ext = el("span", "ob-lang-ext", plugin.extensions.map((value) => `.${value}`).join("  "));
    const desc = el("span", "ob-lang-desc", localized(plugin.description, getLocale()));
    copy.append(name, ext, desc);
    const mark = el("span", "ob-check-mark");
    mark.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.2 4.7 9 10 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"/></svg>';
    card.append(pluginIcon(plugin), copy, mark);
    card.addEventListener("click", () => {
      if (ob.selected.has(plugin.id)) ob.selected.delete(plugin.id);
      else ob.selected.add(plugin.id);
      ob.trusted = false;
      render();
    });
    grid.appendChild(card);
  }
  main.appendChild(grid);

  const chosen = selectedPlugins();
  main.appendChild(el("div", "ob-flex"));
  const info = el("div", "ob-foot-info");
  if (chosen.length) {
    const strong = el("strong", "", chosen.map((p) => p.name).join(" \u00b7 "));
    info.append(document.createTextNode(`${t("ob.selectedPrefix")}: `), strong);
  } else {
    info.textContent = t("ob.selectedNone");
  }
  main.appendChild(footer(
    info,
    button(t("ob.skip"), "ob-btn ob-btn-ghost", skip),
    button(t("ob.back"), "ob-btn ob-btn-secondary", () => {
      ob.step = 1;
      render();
    }),
    buttonWithArrow(t("ob.nextCheck"), "ob-btn ob-btn-primary", () => {
      ob.step = 3;
      render();
      void probeSelected();
    }),
  ));
}

async function probeSelected() {
  const commands = new Set<string>();
  for (const plugin of selectedPlugins()) {
    for (const tool of plugin.tools) {
      for (const command of tool.commands) commands.add(command);
    }
  }
  ob.probing = true;
  render();
  if (commands.size === 0) {
    ob.probes = {};
    ob.probing = false;
    render();
    return;
  }
  try {
    const list = await invoke<ToolProbe[]>("probe_tools", { commands: Array.from(commands) });
    const next: Record<string, ToolProbe> = {};
    for (const probe of list) next[probe.command] = probe;
    ob.probes = next;
  } catch (error) {
    ob.probes = {};
    ob.loadError = String(error);
  } finally {
    ob.probing = false;
    if (ob.open && ob.step === 3) render();
  }
}

function guideElement(plugin: CatalogPlugin, tool: CatalogTool, locale: Locale): HTMLElement | null {
  const steps = guideSteps(tool, locale, ob.os);
  if (steps.length === 0) return null;
  const guide = el("div", "ob-guide");
  const head = el("div", "ob-guide-head");
  const title = el("div", "ob-guide-title");
  title.append(el("span", "ob-dot"), el("span", "", t("ob.installSteps", { command: tool.label || tool.commands.join(" / ") })));
  head.appendChild(title);
  const docs = plugin.docs || "https://koine-editor.github.io/";
  if (docs.startsWith("https://")) {
    const link = button(`${t("ob.docsLink")} \u2197`, "ob-link", () => {
      void invoke("open_url", { url: docs }).catch(() => {});
    });
    link.classList.add("ob-guide-site");
    head.appendChild(link);
  }
  guide.appendChild(head);
  const list = el("ol", "ob-guide-list");
  steps.forEach((step, index) => {
    const item = el("li", "ob-guide-step");
    item.appendChild(el("span", "ob-guide-num", String(index + 1).padStart(2, "0")));
    const body = el("div", "ob-guide-body");
    const desc = el("div", "ob-guide-desc");
    desc.append(el("strong", "", step.title), document.createTextNode(step.description));
    body.appendChild(desc);
    if (step.code) {
      const row = el("div", "ob-code-row");
      row.appendChild(el("code", "", step.code));
      const copy = button(t("ob.copy"), "ob-code-copy", () => {
        void navigator.clipboard?.writeText(step.code).catch(() => {});
        copy.textContent = t("ob.copied");
        window.setTimeout(() => {
          copy.textContent = t("ob.copy");
        }, 1200);
      });
      row.appendChild(copy);
      body.appendChild(row);
    }
    item.appendChild(body);
    list.appendChild(item);
  });
  guide.appendChild(list);
  const gfoot = el("div", "ob-guide-foot");
  gfoot.appendChild(el("span", "ob-guide-note", t("ob.guideNote")));
  gfoot.appendChild(button(t("ob.checkAgain"), "ob-link", () => void probeSelected()));
  guide.appendChild(gfoot);
  return guide;
}

function renderStep3() {
  const { main } = shell();
  const chosen = selectedPlugins();
  main.appendChild(heading(
    "ob.kicker",
    "ob.checkTitle",
    chosen.length ? "ob.checkLede" : "ob.checkLedeEmpty",
    { count: chosen.length },
  ));

  const chips = el("div", "ob-chips");
  chips.appendChild(el("span", "ob-chips-label", t("ob.selectedPlugins")));
  if (chosen.length === 0) chips.appendChild(el("span", "ob-chips-label", t("ob.selectedNone")));
  for (const plugin of chosen) {
    const chip = el("span", "ob-chip");
    const icon = pluginIcon(plugin);
    icon.classList.add("ob-chip-icon");
    chip.append(icon, el("strong", "", plugin.name));
    chips.appendChild(chip);
  }
  main.appendChild(chips);

  const depHead = el("div", "ob-dep-head");
  depHead.appendChild(el("h2", "ob-dep-title", t("ob.dependencies")));
  const osTabs = el("div", "ob-os-tabs");
  const tabs: [ObPlatform, string][] = [
    ["linux", "Linux"],
    ["macos", "macOS"],
    ["windows", "Windows"],
  ];
  for (const [os, label] of tabs) {
    const tab = el("button", `ob-os-tab${ob.os === os ? " active" : ""}`, os === ob.os ? t("ob.osCurrent", { os: label }) : label);
    tab.type = "button";
    tab.addEventListener("click", () => {
      ob.os = os;
      render();
    });
    osTabs.appendChild(tab);
  }
  depHead.appendChild(osTabs);
  main.appendChild(depHead);

  const list = el("div", "ob-dep-list");
  const tools = chosen.flatMap((plugin) => plugin.tools.map((tool) => ({ plugin, tool })));
  if (chosen.length === 0) {
    list.appendChild(el("div", "ob-dep-row", t("ob.noDependencies")));
  } else if (tools.length === 0) {
    list.appendChild(el("div", "ob-dep-row", t("ob.noDependencies")));
  }
  for (const { plugin, tool } of tools) {
    const matches = tool.commands.map((command) => ob.probes[command]).filter(Boolean) as ToolProbe[];
    const found = matches.filter((probe) => probe.found);
    const row = el("div", `ob-dep-row ${found.length ? "found" : "missing"}`);
    const icon = pluginIcon(plugin);
    icon.classList.add("ob-dep-icon");
    const body = el("div", "ob-dep-main");
    const line = el("div", "ob-dep-line");
    line.append(el("span", "ob-dep-name", plugin.name), el("span", "ob-dep-command", tool.label || tool.commands.join(" / ")));
    if (ob.probing) {
      line.appendChild(el("span", "ob-badge neutral", t("ob.checking")));
    } else if (found.length) {
      line.appendChild(el("span", "ob-badge found", t("ob.found")));
    } else {
      line.appendChild(el("span", "ob-badge missing", t("ob.missing")));
    }
    const detail = el("div", "ob-dep-detail");
    if (found.length) {
      const versions = found.map((probe) => probe.version).filter(Boolean).join(" \u00b7 ");
      detail.textContent = `${versions || tool.commands.join(" / ")} \u2014 ${localized(tool.description, getLocale())}`;
    } else {
      detail.textContent = localized(tool.description, getLocale());
    }
    body.append(line, detail);
    row.append(icon, body);
    list.appendChild(row);
    if (!ob.probing && !found.length) {
      const guide = guideElement(plugin, tool, getLocale());
      if (guide) list.appendChild(guide);
    }
  }
  main.appendChild(list);

  const spacer = el("div", "ob-flex");
  main.appendChild(spacer);

  const keyIds = Array.from(new Set(chosen.map((plugin) => plugin.keyId).filter(Boolean) as string[]));
  const signed = keyIds.length > 0;
  const trust = el("button", `ob-trust${ob.trusted ? " checked" : ""}`);
  trust.type = "button";
  trust.disabled = !signed || chosen.length === 0;
  trust.setAttribute("aria-pressed", String(ob.trusted));
  const check = el("span", "ob-trust-check");
  check.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.2 4.7 9 10 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"/></svg>';
  const copy = el("span", "ob-trust-copy");
  copy.appendChild(el("span", "ob-trust-title", t("ob.trustTitle")));
  copy.appendChild(el("span", "ob-trust-key", signed
    ? `Koine Official Plugins \u00b7 ${t("ob.keyLabel")} ${keyIds.join(", ")}`
    : t("ob.trustUnsigned")));
  copy.appendChild(el("span", "ob-trust-note", t("ob.trustNote")));
  trust.append(check, copy);
  trust.addEventListener("click", () => {
    if (!signed || chosen.length === 0) return;
    ob.trusted = !ob.trusted;
    render();
  });

  const installCount = chosen.filter((plugin) => !installedIds().has(plugin.id)).length;
  const installBtn = buttonWithArrow(
    t(installCount ? "ob.trustInstall" : "ob.continue", { count: installCount }),
    "ob-btn ob-btn-primary",
    () => void installSelected(),
  );
  installBtn.id = "ob-install";
  installBtn.disabled = chosen.length > 0 && ((installCount > 0 && (!ob.trusted || !signed)) || ob.probing);
  main.appendChild(footer(
    trust,
    button(t("ob.back"), "ob-btn ob-btn-secondary", () => {
      ob.step = 2;
      render();
    }),
    button(t("ob.laterInstall"), "ob-btn ob-btn-ghost", () => {
      ob.step = 4;
      render();
    }),
    installBtn,
  ));
}

async function installSelected() {
  const chosen = selectedPlugins();
  const installed = installedIds();
  ob.installs = {};
  for (const plugin of chosen) {
    ob.installs[plugin.id] = installed.has(plugin.id)
      ? { status: "done" }
      : { status: "pending" };
  }
  ob.step = 4;
  render();
  for (const plugin of chosen) {
    if (ob.installs[plugin.id]?.status !== "pending") continue;
    ob.installs[plugin.id] = { status: "installing" };
    render();
    try {
      await invoke("plugin_catalog_install", {
        id: plugin.id,
        trust: true,
        rules: settings.downloadRules,
      });
      ob.installs[plugin.id] = { status: "done" };
    } catch (error) {
      ob.installs[plugin.id] = { status: "error", error: String(error) };
    }
    render();
  }
  await refreshPlugins(false);
  render();
}

function renderStep4() {
  const { main } = shell();
  main.appendChild(heading("ob.kicker", "ob.readyTitle", "ob.readyLede"));
  const chosen = selectedPlugins();
  const box = el("div", "ob-done-box");
  if (chosen.length === 0) {
    box.appendChild(el("div", "ob-done-row", t("ob.noPlugins")));
  }
  for (const plugin of chosen) {
    const entry = ob.installs[plugin.id] ?? { status: "pending" };
    const row = el("div", "ob-done-row");
    row.appendChild(pluginIcon(plugin));
    const copy = el("div", "ob-done-copy");
    copy.appendChild(el("div", "ob-done-name", plugin.name));
    const tools = plugin.tools.flatMap((tool) => tool.commands);
    const missing = tools.filter((command) => !ob.probes[command]?.found).length;
    let status = t("ob.statusPending");
    if (entry.status === "installing") status = t("ob.statusInstalling");
    else if (entry.status === "done") {
      status = missing
        ? t("ob.statusDoneMissing", { count: missing })
        : t("ob.statusDone");
    } else if (entry.status === "error") {
      status = t("ob.statusFailed", { error: entry.error ?? "" });
    }
    const statusEl = el("div", `ob-done-detail${entry.status === "error" ? " error" : ""}`, status);
    copy.appendChild(statusEl);
    row.appendChild(copy);
    box.appendChild(row);
  }
  main.appendChild(box);
  main.appendChild(el("div", "ob-flex"));

  const failed = chosen.filter((plugin) => ob.installs[plugin.id]?.status === "error");
  const buttons: HTMLElement[] = [];
  if (failed.length) {
    buttons.push(button(t("ob.retryFailed"), "ob-btn ob-btn-secondary", () => void installSelected()));
  }
  buttons.push(buttonWithArrow(t("ob.finish"), "ob-btn ob-btn-primary", finish));
  main.appendChild(footer(
    el("div", "ob-foot-info", t("ob.footPlugins")),
    ...buttons,
  ));
}

function render() {
  if (!ob.open) return;
  const host = root();
  if (ob.step === 1) renderStep1();
  else if (ob.step === 2) renderStep2();
  else if (ob.step === 3) renderStep3();
  else renderStep4();
  enhanceSelects(host);
  const panel = host.querySelector<HTMLElement>(".ob-screen");
  if (panel) panel.scrollTop = 0;
}

export function initOnboarding(): void {
  const host = root();
  host.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !ob.open || ob.step >= 4) return;
    event.preventDefault();
    skip();
  });
}
