export async function testPluginPanel(client, waitFor) {
  const evaluate = (expression) => client.evaluate(expression);
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);

  await waitFor(
    client,
    "rightmost plugin panel visible",
    `document.querySelector("#plugin-sidebar")?.hidden === false
      && document.querySelector("#toggle-plugins")?.hidden === false
      && document.querySelector("#plugin-sidebar .plugin-panel-tab")?.textContent === "Demo AI"
      && document.querySelector("#plugin-panel-content")?.textContent?.includes("Panel ready")
      && document.querySelectorAll("#plugin-sidebar .plugin-panel-tab").length === 2`,
  );
  const layout = await evaluate(`(() => {
    const preview = document.querySelector("#preview-pane").getBoundingClientRect();
    const plugin = document.querySelector("#plugin-sidebar").getBoundingClientRect();
    const transition = getComputedStyle(document.querySelector("#plugin-sidebar")).transitionDuration;
    return { previewRight: preview.right, pluginLeft: plugin.left, pluginRight: plugin.right, width: innerWidth, transition };
  })()`);
  if (layout.transition === "0s") throw new Error("plugin panel has no open/close transition");
  if (layout.pluginLeft < layout.previewRight - 1 || layout.pluginRight > layout.width + 1) {
    throw new Error(`plugin panel is not to the right of preview: ${JSON.stringify(layout)}`);
  }
  await evaluate(`Array.from(document.querySelectorAll(".plugin-panel-tab")).find((tab) => tab.textContent === "Tools").click()`);
  await waitFor(
    client,
    "shared feature plugin panel",
    `document.querySelector("#plugin-panel-content")?.textContent?.includes("Feature plugin panel shared in the same sidebar") === true
      && document.querySelector(".plugin-panel-fields")?.textContent?.includes("demo.demo") === true
      && document.querySelector(".plugin-panel-list")?.textContent?.includes("notes.txt") === true
      && document.querySelector(".plugin-panel-heading")?.textContent === "Options"`,
  );
  await evaluate(`Array.from(document.querySelectorAll(".plugin-panel-tab")).find((tab) => tab.textContent === "Demo AI").click()`);
  await waitFor(
    client,
    "chat panel active again",
    `document.querySelector("#plugin-panel-content")?.textContent?.includes("Panel ready") === true
      && document.querySelector("#plugin-panel-content .plugin-panel-chip")?.textContent === "Preset"
      && document.querySelector("#plugin-panel-content .plugin-panel-input-hint") !== null`,
  );
  await evaluate(`(() => {
    const input = document.querySelector(".plugin-panel-input");
    input.value = "Hello";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await click(".plugin-panel-send");
  await waitFor(
    client,
    "plugin panel chat reply",
    `document.querySelector("#plugin-panel-content")?.textContent?.includes("Echo: Hello") === true
      && document.querySelector("#plugin-panel-content .plugin-panel-markdown strong")?.textContent === "Hello"
      && document.querySelector("#plugin-panel-content .plugin-panel-message.user")?.textContent?.includes("Hello") === true
      && document.querySelector("#plugin-panel-content .plugin-panel-copy") !== null`,
  );
  await evaluate(`Array.from(document.querySelectorAll(".plugin-panel-chip")).find((btn) => btn.textContent === "Preset").click()`);
  await waitFor(
    client,
    "plugin panel preset reply",
    `document.querySelector("#plugin-panel-content")?.textContent?.includes("Preset reply") === true`,
  );
  await evaluate(`(() => {
    const input = document.querySelector(".plugin-panel-input");
    input.value = "change something";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await click(".plugin-panel-send");
  await waitFor(
    client,
    "plugin panel diff block",
    `document.querySelector("#plugin-panel-content .plugin-panel-diff")?.textContent?.includes("old") === true
      && Array.from(document.querySelectorAll(".plugin-panel-button")).some((btn) => btn.textContent === "Apply changes")`,
  );
  await evaluate(`Array.from(document.querySelectorAll(".plugin-panel-button")).find((btn) => btn.textContent === "Apply changes").click()`);
  await waitFor(
    client,
    "plugin panel change applied",
    `document.querySelector("#plugin-panel-content")?.textContent?.includes("Applied.") === true
      && !document.querySelector("#plugin-panel-content .plugin-panel-diff")`,
  );
  await click("#plugin-panel-close");
  await waitFor(
    client,
    "plugin panel closed",
    `document.querySelector("#plugin-sidebar")?.classList.contains("collapsed") === true
      && document.querySelector("#plugin-resizer")?.classList.contains("collapsed") === true
      && document.querySelector("#plugin-sidebar")?.getBoundingClientRect().width === 0`,
  );
  await click("#toggle-plugins");
  await waitFor(
    client,
    "plugin panel reopened",
    `document.querySelector("#plugin-sidebar")?.classList.contains("collapsed") === false
      && document.querySelector("#plugin-sidebar")?.hidden === false
      && Math.abs(document.querySelector("#plugin-sidebar")?.getBoundingClientRect().width - 320) < 1`,
  );
  await click("#plugin-panel-close");
  await waitFor(
    client,
    "plugin panel closed again",
    `document.querySelector("#plugin-sidebar")?.classList.contains("collapsed") === true
      && document.querySelector("#plugin-sidebar")?.getBoundingClientRect().width === 0`,
  );
  await evaluate(`window.__KOINE_E2E_EMIT__("plugin-open-settings", { pluginId: "demo" })`);
  await waitFor(
    client,
    "plugin settings panel opened in Settings",
    `document.querySelector("#settings-backdrop")?.hidden === false
      && document.querySelector('.settings-page[data-page="plugins"]')?.hidden === false
      && document.querySelector("#plugin-settings-view")?.hidden === false`,
  );
  await waitFor(
    client,
    "plugin settings groups and disabled row",
    `Array.from(document.querySelectorAll("#plugin-settings-form .plugin-settings-group")).map((el) => el.textContent).join(",") === "General,Options,Build behavior"
      && document.querySelector("#plugin-settings-form .setting-row.disabled input[type=text]")?.disabled === true
      && document.querySelector("#plugin-settings-form .plugin-dir-path")?.textContent === "/tmp/koine/macros/demo"`,
  );
  await evaluate(`document.querySelector("#plugin-settings-form input.switch").click()`);
  await waitFor(
    client,
    "plugin setting toggle enables dependent row",
    `document.querySelector("#plugin-settings-form .setting-row.disabled") === null
      && document.querySelector("#plugin-settings-form input[type=text]")?.disabled === false`,
  );
  await evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll("#plugin-settings-form .setting-row"));
    const auto = rows[rows.length - 3].querySelector("input.switch");
    auto.click();
    const timeout = rows[rows.length - 2].querySelector("input[type=number]");
    timeout.value = "240";
    timeout.dispatchEvent(new Event("change", { bubbles: true }));
    const log = rows[rows.length - 1].querySelector("select");
    log.value = "problems";
    log.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(
    client,
    "per-plugin build settings persist",
    `(() => {
      const prefs = JSON.parse(localStorage.getItem("koine.settings") || "{}").pluginBuild?.demo;
      return prefs?.autoBuildOnSave === true && prefs?.buildTimeout === 240 && prefs?.autoShowLog === "problems";
    })()`,
  );
  const radii = await evaluate(`(() => ({
    dialog: getComputedStyle(document.querySelector("#settings-dialog")).borderRadius,
    tab: getComputedStyle(document.querySelector(".plugin-tab.active")).borderRadius,
    form: getComputedStyle(document.querySelector(".plugin-settings-form")).borderRadius,
    mark: getComputedStyle(document.querySelector(".plugin-mark")).borderRadius,
  }))()`);
  if (Object.values(radii).some((value) => value !== "0px")) {
    throw new Error(`settings surfaces keep hardcoded rounded corners: ${JSON.stringify(radii)}`);
  }
  await click("#plugin-settings-back");
  await waitFor(client, "plugin tabs restored", `document.querySelector("#plugin-tab-installed")?.hidden === false`);
  await click('.plugin-tab[data-plugin-tab="tools"]');
  await waitFor(
    client,
    "tool path rows",
    `document.querySelectorAll("#plugin-tab-tools .tool-path-row").length === 3
      && Array.from(document.querySelectorAll("#plugin-tab-tools .tool-path-status.found")).length === 1
      && Array.from(document.querySelectorAll("#plugin-tab-tools .tool-path-status.missing")).length === 2`,
  );
  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll("#plugin-tab-tools .tool-path-row")).find((el) => el.querySelector(".tool-path-command")?.textContent === "koine-missing-tool");
    const input = row.querySelector(".tool-path-input");
    input.value = "/opt/custom/koine-missing-tool";
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(
    client,
    "custom tool path applies",
    `(() => {
      const row = Array.from(document.querySelectorAll("#plugin-tab-tools .tool-path-row")).find((el) => el.querySelector(".tool-path-command")?.textContent === "koine-missing-tool");
      const stored = JSON.parse(localStorage.getItem("koine.settings") || "{}").toolPaths || {};
      const calls = (window.__KOINE_E2E_CALLS__ || []).filter(([cmd]) => cmd === "set_tool_paths");
      const last = calls.length ? calls[calls.length - 1][1]?.paths : null;
      return row?.querySelector(".tool-path-status.found")?.textContent?.includes("custom 1.0")
        && stored["koine-missing-tool"] === "/opt/custom/koine-missing-tool"
        && last?.["koine-missing-tool"] === "/opt/custom/koine-missing-tool";
    })()`,
  );
  await evaluate(`document.querySelector('#settings-nav button[data-page="preview"]').click()`);
  await waitFor(
    client,
    "text and html preview options",
    `document.querySelector('.settings-page[data-page="preview"]')?.hidden === false
      && Boolean(document.querySelector("#setting-text-zoom") && document.querySelector("#setting-text-bg")
        && document.querySelector("#setting-html-zoom") && document.querySelector("#setting-html-bg"))`,
  );
  await evaluate(`(() => {
    const setValue = (selector, value, event = "change") => {
      const input = document.querySelector(selector);
      input.value = value;
      input.dispatchEvent(new Event(event, { bubbles: true }));
    };
    setValue("#setting-text-zoom", "150");
    setValue("#setting-text-bg", "dark");
    setValue("#setting-html-zoom", "125");
    setValue("#setting-html-bg", "black");
  })()`);
  await waitFor(
    client,
    "preview options persist and apply",
    `(() => {
      const stored = JSON.parse(localStorage.getItem("koine.settings") || "{}");
      const root = getComputedStyle(document.documentElement);
      return stored.textZoom === 150 && stored.textBackground === "dark"
        && stored.htmlZoom === 125 && stored.htmlBackground === "black"
        && root.getPropertyValue("--text-preview-zoom").trim() === "1.5"
        && root.getPropertyValue("--text-preview-bg").trim() === "#1f1f1d";
    })()`,
  );
  await evaluate(`document.querySelector('#settings-nav button[data-page="appearance"]').click()`);
  await click("#settings-done");
  await waitFor(client, "settings closed after plugin settings", `document.querySelector("#settings-backdrop")?.hidden === true`);
}
