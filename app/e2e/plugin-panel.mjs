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
  await evaluate(`Array.from(document.querySelectorAll(".plugin-panel-button")).find((btn) => btn.textContent === "Preview in editor").click()`);
  await waitFor(
    client,
    "editor preview overlay",
    `document.querySelector("#editor-review")?.hidden === false
      && document.querySelector(".editor-review-title")?.textContent === "Change preview"
      && document.querySelectorAll(".editor-review-line.add").length === 1
      && document.querySelectorAll(".editor-review-line.del").length === 1
      && Boolean(document.querySelector(".editor-review-accept"))
      && Boolean(document.querySelector(".editor-review-reject"))`,
  );
  await evaluate(`Array.from(document.querySelectorAll(".editor-review-mode")).find((btn) => btn.textContent === "Result").click()`);
  await waitFor(
    client,
    "editor preview result view",
    `document.querySelector(".editor-review-text")?.textContent?.includes("@alpha 42 changed") === true`,
  );
  await evaluate(`document.querySelector(".editor-review-accept").click()`);
  await waitFor(
    client,
    "plugin panel change applied",
    `document.querySelector("#editor-review")?.hidden === true
      && document.querySelector("#plugin-panel-content")?.textContent?.includes("Applied.") === true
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
  const fileControl = await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll("#plugin-settings-form .setting-row")).find((el) => el.querySelector(".plugin-file-control"));
    return {
      value: row?.querySelector(".plugin-file-control input")?.value,
      placeholder: row?.querySelector(".plugin-file-control input")?.placeholder,
      button: row?.querySelector(".plugin-file-control button")?.textContent,
    };
  })()`);
  if (fileControl.value !== "/opt/demo" || fileControl.placeholder !== "/path/to/demo" || !fileControl.button) {
    throw new Error(`plugin file setting control missing: ${JSON.stringify(fileControl)}`);
  }
  await evaluate(`(() => {
    const input = document.querySelector("#plugin-settings-form .plugin-file-control input");
    input.value = "/opt/custom/demo";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(
    client,
    "plugin file setting persists",
    `(() => {
      const calls = (window.__KOINE_E2E_CALLS__ || []).filter(([cmd]) => cmd === "plugin_set_setting");
      const last = calls.length ? calls[calls.length - 1][1] : null;
      return last?.key === "executable" && last?.value === "/opt/custom/demo";
    })()`,
  );
  const radii = await evaluate(`(() => ({
    dialog: getComputedStyle(document.querySelector("#settings-dialog")).borderRadius,
    tab: getComputedStyle(document.querySelector(".plugin-tab.active")).borderRadius,
    form: getComputedStyle(document.querySelector(".plugin-settings-form")).borderRadius,
    mark: getComputedStyle(document.querySelector(".plugin-mark")).borderRadius,
  }))()`);
  if (
    radii.dialog !== "6px" ||
    radii.tab !== "4px" ||
    radii.form !== "6px" ||
    radii.mark !== "2px"
  ) {
    throw new Error(`settings surfaces do not follow the Koine theme radius: ${JSON.stringify(radii)}`);
  }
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
  await evaluate(`document.querySelector('#settings-nav button[data-page="general"]').click()`);
  await waitFor(
    client,
    "general page language and update channel",
    `document.querySelector('.settings-page[data-page="general"]')?.hidden === false
      && Boolean(document.querySelector('#setting-locale') && document.querySelector('#setting-update-channel'))`,
  );
  await evaluate(`document.querySelector('#settings-nav button[data-page="build"]').click()`);
  await waitFor(
    client,
    "build page global defaults and plugin overrides",
    `document.querySelector('#setting-auto-build')?.checked === false
      && document.querySelector('#setting-build-timeout')?.value === "180"
      && document.querySelector('#setting-auto-show-log')?.value === "always"
      && document.querySelector("#build-plugin-overrides")?.textContent?.includes("Demo")
      && document.querySelector("#build-plugin-overrides .build-override-status")?.classList.contains("custom") === true
      && Array.from(document.querySelectorAll("#build-plugin-overrides button")).some((btn) => btn.textContent === "Reset to default")`,
  );
  await evaluate(`Array.from(document.querySelectorAll("#build-plugin-overrides button")).find((btn) => btn.textContent === "Reset to default").click()`);
  await waitFor(
    client,
    "build plugin override reset",
    `JSON.parse(localStorage.getItem("koine.settings") || "{}").pluginBuild?.demo === undefined
      && document.querySelector("#build-plugin-overrides .build-override-status")?.classList.contains("custom") === false`,
  );
  await evaluate(`document.querySelector('#settings-nav button[data-page="keyboard"]').click()`);
  await waitFor(
    client,
    "keyboard shortcut page",
    `document.querySelector('.settings-page[data-page="keyboard"]')?.hidden === false
      && document.querySelectorAll("#shortcut-list .shortcut-row").length >= 8
      && document.querySelector("#shortcut-list .shortcut-keys kbd") !== null`,
  );
  await evaluate(`(() => {
    const input = document.querySelector("#shortcut-search");
    input.value = "F2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(
    client,
    "keyboard shortcut search filters",
    `Array.from(document.querySelectorAll("#shortcut-list .shortcut-row")).filter((row) => !row.hidden).length === 1`,
  );
  await evaluate(`(() => {
    const input = document.querySelector("#shortcut-search");
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector('#settings-nav button[data-page="appearance"]').click();
    document.querySelector("#settings-reset").click();
  })()`);
  await waitFor(
    client,
    "reset menu opens with page reset enabled",
    `document.querySelector("#settings-reset-menu")?.hidden === false
      && document.querySelector("#settings-reset-page")?.disabled === false`,
  );
  await evaluate(`document.querySelector('#settings-nav button[data-page="appearance"]').click()`);
  await click("#settings-done");
  await waitFor(client, "settings closed after plugin settings", `document.querySelector("#settings-backdrop")?.hidden === true`);

  const originalText = await evaluate(`document.querySelector(".cm-content")?.textContent || ""`);
  await evaluate(`document.querySelector(".cm-content").focus()`);
  await waitFor(
    client,
    "insert menu button visible for plugin hook",
    `document.querySelector("#insert-wrap")?.hidden === false
      && document.querySelector("#insert-menu-btn")?.textContent?.includes("Insert") === true`,
  );
  await click("#insert-menu-btn");
  await waitFor(
    client,
    "plugin insert menu open",
    `document.querySelector("#insert-popup")?.hidden === false
      && document.querySelectorAll("#insert-popup .insert-item").length === 2
      && document.querySelector("#insert-popup .insert-group-label")?.textContent === "Demo insert"
      && document.querySelector('#insert-popup .insert-item[data-item-id="alpha"] .insert-hint')?.textContent === "@alpha"
      && document.querySelector('#insert-popup .insert-item[data-item-id="grid"] .insert-arrow') !== null`,
  );
  const menuArgs = await evaluate(`(() => {
    const call = (window.__KOINE_E2E_CALLS__ || []).filter(([cmd]) => cmd === "plugin_insert_menu").pop();
    return call ? call[1] : null;
  })()`);
  if (!menuArgs || menuArgs.file !== "/e2e/demo.demo" || !menuArgs.locale) {
    throw new Error(`plugin insert menu context missing: ${JSON.stringify(menuArgs)}`);
  }
  await click('#insert-popup .insert-item[data-item-id="alpha"]');
  await waitFor(
    client,
    "plugin insert template applied with cursor placeholder",
    `document.querySelector(".cm-content")?.textContent?.startsWith("@alpha{}") === true
      && document.querySelector("#insert-popup")?.hidden === true`,
  );
  await evaluate(`document.querySelector(".cm-content").focus()`);
  await client.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2,
  });
  await client.send("Input.dispatchKeyEvent", {
    type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2,
  });
  await waitFor(client, "insert template undo", `document.querySelector(".cm-content")?.textContent === ${JSON.stringify(originalText)}`);

  await click("#insert-menu-btn");
  await waitFor(client, "insert menu reopened for grid", `document.querySelector("#insert-popup")?.hidden === false`);
  await click('#insert-popup .insert-item[data-item-id="grid"]');
  await waitFor(
    client,
    "insert grid picker",
    `document.querySelector("#insert-grid")?.hidden === false
      && document.querySelectorAll("#insert-grid .insert-grid-cell").length === 9
      && document.querySelector("#insert-grid .insert-grid-title")?.textContent === "Demo table"`,
  );
  const gridHoverPoint = await evaluate(`(() => {
    const cell = document.querySelector('#insert-grid .insert-grid-cell[data-row="3"][data-col="3"]');
    const rect = cell.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  await client.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: gridHoverPoint.x, y: gridHoverPoint.y });
  await waitFor(
    client,
    "selected grid cell stays accent on hover",
    `(() => {
      const cell = document.querySelector('#insert-grid .insert-grid-cell[data-row="3"][data-col="3"]');
      if (!cell?.classList.contains("on")) return false;
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--accent)";
      document.body.appendChild(probe);
      const expected = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return getComputedStyle(cell).backgroundColor === expected;
    })()`,
  );
  await client.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
  await click('#insert-grid .insert-grid-cell[data-row="2"][data-col="3"]');
  await waitFor(
    client,
    "plugin insert grid render applied",
    `document.querySelector(".cm-content")?.textContent?.startsWith("@table:3x2(") === true
      && document.querySelector("#insert-grid")?.hidden === true
      && document.querySelector("#insert-popup")?.hidden === true`,
  );
  await evaluate(`document.querySelector(".cm-content").focus()`);
  await client.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2,
  });
  await client.send("Input.dispatchKeyEvent", {
    type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2,
  });
  await waitFor(client, "insert grid undo", `document.querySelector(".cm-content")?.textContent === ${JSON.stringify(originalText)}`);

  await click("#insert-menu-btn");
  await waitFor(client, "insert menu reopened for manual grid", `document.querySelector("#insert-popup")?.hidden === false`);
  await click('#insert-popup .insert-item[data-item-id="grid"]');
  await waitFor(
    client,
    "insert grid manual inputs",
    `document.querySelector("#insert-grid")?.hidden === false
      && document.querySelector('#insert-grid .insert-grid-input[data-field="rows"]')?.value === "3"
      && document.querySelector('#insert-grid .insert-grid-input[data-field="cols"]')?.value === "3"
      && document.querySelector("#insert-grid .insert-grid-apply") !== null`,
  );
  await evaluate(`(() => {
    const setValue = (field, value) => {
      const input = document.querySelector('#insert-grid .insert-grid-input[data-field="' + field + '"]');
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    setValue("rows", "1");
    setValue("cols", "2");
  })()`);
  await waitFor(
    client,
    "manual grid inputs highlight cells",
    `document.querySelectorAll("#insert-grid .insert-grid-cell.on").length === 2`,
  );
  await click("#insert-grid .insert-grid-apply");
  await waitFor(
    client,
    "plugin insert manual grid applied",
    `document.querySelector(".cm-content")?.textContent?.startsWith("@table:2x1(") === true
      && document.querySelector("#insert-grid")?.hidden === true`,
  );
  await evaluate(`document.querySelector(".cm-content").focus()`);
  await client.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2,
  });
  await client.send("Input.dispatchKeyEvent", {
    type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2,
  });
  await waitFor(client, "insert manual grid undo", `document.querySelector(".cm-content")?.textContent === ${JSON.stringify(originalText)}`);
}
