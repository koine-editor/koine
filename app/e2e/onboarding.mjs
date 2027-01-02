export async function testOnboarding(client, waitFor) {
  const evaluate = (expression) => client.evaluate(expression);
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);

  await waitFor(
    client,
    "onboarding auto-open",
    `document.querySelector("#onboarding")?.hidden === false
      && Boolean(document.querySelector("#ob-language") && document.querySelector("#ob-theme"))`,
  );
  const initial = await evaluate(`(() => {
    const lang = document.querySelector("#ob-language");
    const theme = document.querySelector("#ob-theme");
    return {
      langValues: Array.from(lang.options).map((option) => option.value),
      langLabels: Array.from(lang.options).map((option) => option.textContent),
      langSelected: lang.value,
      themeValues: Array.from(theme.options).map((option) => option.value),
      themeSelected: theme.value,
      langRadius: getComputedStyle(lang).borderRadius,
    };
  })()`);
  if (
    JSON.stringify(initial.langValues) !== JSON.stringify(["system", "en", "zh-CN"]) ||
    initial.langLabels[1] !== "English" ||
    initial.langLabels[2] !== "\u7b80\u4f53\u4e2d\u6587" ||
    initial.langSelected !== "system" ||
    JSON.stringify(initial.themeValues) !== JSON.stringify(["system", "light", "dark"]) ||
    initial.themeSelected !== "system" ||
    initial.langRadius !== "4px"
  ) {
    throw new Error(`unexpected onboarding selects: ${JSON.stringify(initial)}`);
  }
  await evaluate(`(() => {
    const select = document.querySelector("#ob-language");
    select.value = "zh-CN";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(
    client,
    "onboarding chinese",
    `document.documentElement.lang === "zh-CN"
      && document.querySelector(".ob-heading h1")?.textContent === "\u6b22\u8fce\u4f7f\u7528 Koine"
      && document.querySelector("#ob-language")?.value === "zh-CN"`,
  );
  const zhLabels = await evaluate(`Array.from(document.querySelector("#ob-language").options).map((option) => option.textContent)`);
  if (JSON.stringify(zhLabels) !== JSON.stringify(["\u8ddf\u968f\u7cfb\u7edf", "English", "\u7b80\u4f53\u4e2d\u6587"])) {
    throw new Error(`language labels are not self-named: ${JSON.stringify(zhLabels)}`);
  }
  await evaluate(`(() => {
    const select = document.querySelector("#ob-language");
    select.value = "en";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(client, "onboarding english", `document.documentElement.lang === "en" && document.querySelector(".ob-heading h1")?.textContent === "Welcome to Koine"`);
  for (const value of ["dark", "light", "system"]) {
    await evaluate(`(() => {
      const select = document.querySelector("#ob-theme");
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    const expectedTheme =
      value === "system"
        ? await evaluate(`matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"`)
        : value;
    await waitFor(
      client,
      `onboarding theme ${value}`,
      `document.documentElement.dataset.theme === ${JSON.stringify(expectedTheme)}
        && JSON.parse(localStorage.getItem("koine.settings") || "{}").theme === ${JSON.stringify(value)}
        && document.querySelector("#ob-theme")?.value === ${JSON.stringify(value)}`,
    );
  }
  await click(".ob-foot .ob-btn-primary");
  await waitFor(client, "onboarding catalog", `document.querySelectorAll(".ob-lang-card").length === 2`);
  const onboardingRadii = await evaluate(`(() => {
    const card = document.querySelector(".ob-lang-card");
    const mark = document.querySelector(".ob-check-mark");
    return {
      card: getComputedStyle(card).borderTopLeftRadius,
      mark: getComputedStyle(mark).borderTopLeftRadius,
    };
  })()`);
  if (onboardingRadii.card !== "4px" || onboardingRadii.mark !== "2px") {
    throw new Error(`onboarding corners do not follow theme radius: ${JSON.stringify(onboardingRadii)}`);
  }
  await evaluate(`document.querySelector('.ob-lang-card[data-id="alpha"]').click()`);
  await waitFor(client, "plugin selected", `document.querySelector('.ob-lang-card[data-id="alpha"]')?.classList.contains("selected") === true`);
  await click(".ob-foot .ob-btn-primary");
  await waitFor(
    client,
    "dependency check",
    `document.querySelectorAll(".ob-dep-row").length === 2
      && document.querySelector(".ob-badge.found")
      && document.querySelector(".ob-badge.missing")
      && !document.querySelector(".ob-badge.neutral")`,
  );
  const probed = await evaluate(`(() => {
    const calls = (window.__KOINE_E2E_CALLS__ || []).filter(([cmd]) => cmd === "probe_tools");
    return calls.length ? calls[calls.length - 1][1] : null;
  })()`);
  if (!probed || JSON.stringify(probed.commands) !== JSON.stringify(["koine-present-tool", "koine-missing-tool"])) {
    throw new Error(`onboarding probed wrong commands: ${JSON.stringify(probed)}`);
  }
  const guide = await evaluate(`({
    code: document.querySelector(".ob-guide code")?.textContent || "",
    docs: Boolean(document.querySelector(".ob-guide-site")),
    activeOs: document.querySelector(".ob-os-tab.active")?.textContent || "",
  })`);
  if (!guide.code.includes("apt install demo") || !guide.docs || !guide.activeOs.includes("Linux")) {
    throw new Error(`onboarding guide missing: ${JSON.stringify(guide)}`);
  }
  await evaluate(`Array.from(document.querySelectorAll(".ob-os-tab")).find((tab) => tab.textContent === "Windows").click()`);
  await waitFor(client, "guide os switch", `document.querySelector(".ob-guide code")?.textContent?.includes("winget install Demo") === true`);
  const installGate = await evaluate(`({
    trusted: document.querySelector(".ob-trust").getAttribute("aria-pressed"),
    disabled: document.querySelector("#ob-install").disabled,
  })`);
  if (installGate.trusted !== "false" || !installGate.disabled) {
    throw new Error(`install was not gated on explicit trust: ${JSON.stringify(installGate)}`);
  }
  await click(".ob-trust");
  await waitFor(client, "trust toggled", `document.querySelector(".ob-trust")?.getAttribute("aria-pressed") === "true" && document.querySelector("#ob-install")?.disabled === false`);
  const beforeInstall = await evaluate(`(window.__KOINE_E2E_CALLS__ || []).filter(([cmd]) => cmd === "plugin_catalog_install").length`);
  if (beforeInstall !== 0) throw new Error(`install happened before confirmation (${beforeInstall})`);
  await click("#ob-install");
  await waitFor(
    client,
    "onboarding install complete",
    `document.querySelectorAll(".ob-done-row").length === 1
      && document.querySelector(".ob-done-detail")?.textContent?.startsWith("Installed \u00b7 1 external")`,
  );
  const installCall = await evaluate(`(() => {
    const calls = (window.__KOINE_E2E_CALLS__ || []).filter(([cmd]) => cmd === "plugin_catalog_install");
    return calls.length === 1 ? calls[0][1] : null;
  })()`);
  if (!installCall || installCall.id !== "alpha" || installCall.trust !== true) {
    throw new Error(`unexpected install call: ${JSON.stringify(installCall)}`);
  }
  await click(".ob-foot .ob-btn-primary");
  await waitFor(client, "onboarding finished", `document.querySelector("#onboarding")?.hidden === true`);
  const marker = await evaluate(`JSON.parse(localStorage.getItem("koine.onboarding") || "null")`);
  if (!marker || marker.version !== 1) throw new Error(`onboarding marker not written: ${JSON.stringify(marker)}`);

  await click("#open-settings");
  await waitFor(client, "settings for about", `document.querySelector("#settings-backdrop")?.hidden === false`);
  await evaluate(`document.querySelector('#settings-nav button[data-page="about"]').click()`);
  await waitFor(client, "about page", `document.querySelector('.settings-page[data-page="about"]')?.hidden === false`);
  const cachedCatalog = await evaluate(`JSON.parse(localStorage.getItem("koine.pluginCatalog") || "[]").length`);
  if (cachedCatalog !== 2) throw new Error(`plugin catalog was not cached (${cachedCatalog})`);
  await evaluate(`window.__KOINE_E2E_CATALOG_FAIL__ = true`);
  await click("#about-open-onboarding");
  await waitFor(client, "onboarding reopened", `document.querySelector("#onboarding")?.hidden === false && Boolean(document.querySelector("#ob-language"))`);
  if (await evaluate(`document.querySelector("#settings-backdrop")?.hidden !== true`)) {
    throw new Error("settings stayed open behind onboarding");
  }
  await click(".ob-foot .ob-btn-primary");
  await waitFor(
    client,
    "onboarding reopened cached catalog",
    `document.querySelectorAll(".ob-lang-card").length === 2
      && document.querySelector(".ob-state-error") === null`,
  );
  await evaluate(`window.__KOINE_E2E_CATALOG_FAIL__ = false`);
  await click(".ob-foot .ob-btn-ghost");
  await waitFor(client, "onboarding skipped", `document.querySelector("#onboarding")?.hidden === true`);

  await click("#open-settings");
  await waitFor(client, "settings for color", `document.querySelector("#settings-backdrop")?.hidden === false`);
  await evaluate(`document.querySelector('#settings-nav button[data-page="appearance"]').click()`);
  await waitFor(client, "accent controls", `Boolean(document.querySelector("#setting-accent-custom") && document.querySelector("#setting-accent-hex") && document.querySelector("#setting-accent-reset"))`);
  const presets = await evaluate(`document.querySelectorAll("#accent-swatches .accent-swatch, #accent-swatches [data-accent]").length`);
  if (presets !== 0) throw new Error(`preset accent swatches still exist (${presets})`);
  const color = await evaluate(`(() => {
    const input = document.querySelector("#setting-accent-hex");
    input.value = "#123abc";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    const stored = JSON.parse(localStorage.getItem("koine.settings") || "{}");
    return {
      accent: document.documentElement.style.getPropertyValue("--accent"),
      fg: document.documentElement.style.getPropertyValue("--accent-fg"),
      stored: stored.accent,
      resetDisabled: document.querySelector("#setting-accent-reset").disabled,
    };
  })()`);
  if (color.accent !== "#123abc" || color.stored !== "#123abc" || !color.fg || color.resetDisabled) {
    throw new Error(`custom accent did not apply: ${JSON.stringify(color)}`);
  }
  const invalid = await evaluate(`(() => {
    const input = document.querySelector("#setting-accent-hex");
    input.value = "not-a-color";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return { value: input.value, accent: document.documentElement.style.getPropertyValue("--accent") };
  })()`);
  if (invalid.accent !== "#123abc" || invalid.value !== "#123abc") {
    throw new Error(`invalid accent was accepted: ${JSON.stringify(invalid)}`);
  }
  await click("#setting-accent-reset");
  const reset = await evaluate(`(() => {
    const stored = JSON.parse(localStorage.getItem("koine.settings") || "{}");
    return {
      accent: document.documentElement.style.getPropertyValue("--accent"),
      stored: stored.accent,
      resetDisabled: document.querySelector("#setting-accent-reset").disabled,
    };
  })()`);
  if (reset.accent !== "" || reset.stored !== "" || !reset.resetDisabled) {
    throw new Error(`accent reset failed: ${JSON.stringify(reset)}`);
  }
  await click("#settings-done");
  await waitFor(client, "settings closed after color", `document.querySelector("#settings-backdrop")?.hidden === true`);
}
