import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, cdp, findChrome, freePort, serve, waitFor } from "./harness.mjs";
import { testOnboarding } from "./onboarding.mjs";
import { testDeveloper } from "./developer.mjs";
import { testPluginPanel } from "./plugin-panel.mjs";
import { testDocumentTheme } from "./document-theme.mjs";

async function main() {
  build();
  const { server, url } = await serve();
  const port = await freePort();
  const profile = join(tmpdir(), `koine-e2e-${process.pid}-${Date.now()}`);
  const chrome = spawn(
    findChrome(),
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--hide-scrollbars",
      "--window-size=1440,900",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let client;
  try {
    client = await cdp(port);
    await client.send("Runtime.enable");
    await client.send("Page.enable");
    await client.send("Page.navigate", { url });
    await waitFor(client, "editor", `Boolean(document.querySelector(".cm-content"))`);
    await waitFor(
      client,
      "demo document",
      `document.querySelector(".cm-content")?.textContent?.includes("@alpha 42") === true`,
    );
    await testOnboarding(client, waitFor);
    await testDeveloper(client, waitFor);
    await testPluginPanel(client, waitFor);
    const title = await client.evaluate(`document.title`);
    if (!title.includes("demo.demo")) throw new Error(`unexpected title: ${title}`);
    await client.evaluate(`document.querySelector('.sidebar-tabs button[data-tab="files"]').click()`);
    await waitFor(
      client,
      "related files list",
      `(() => {
        const rows = Array.from(document.querySelectorAll(".files-item"));
        return rows.length === 2
          && rows[0].textContent === "demo.demo"
          && rows[0].classList.contains("active")
          && rows[1].textContent === "extra.demo";
      })()`,
    );
    await client.evaluate(`document.querySelectorAll(".files-item")[1].click()`);
    await waitFor(
      client,
      "related file opened",
      `document.title.includes("extra.demo")
        && document.querySelectorAll(".files-item").length === 1
        && document.querySelector(".files-item")?.textContent === "extra.demo"`,
    );
    await client.evaluate(`document.querySelector("#doc-tab-button").click()`);
    await waitFor(client, "doc switcher open", `document.querySelector("#doc-tab-popup")?.hidden === false`);
    await client.evaluate(`Array.from(document.querySelectorAll(".doc-tab-open")).find((btn) => btn.textContent.includes("demo.demo"))?.click()`);
    await waitFor(client, "doc switched back", `document.title.includes("demo.demo") && document.querySelector("#doc-tab-popup")?.hidden === true`);
    await client.evaluate(`document.querySelector('.sidebar-tabs button[data-tab="outline"]').click()`);
    const zoomLock = await client.evaluate(`(() => {
      const wheel = new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, cancelable: true, bubbles: true });
      window.dispatchEvent(wheel);
      const normal = new WheelEvent("wheel", { deltaY: 120, cancelable: true, bubbles: true });
      window.dispatchEvent(normal);
      const gesture = new Event("gesturestart", { cancelable: true });
      window.dispatchEvent(gesture);
      return { wheel: wheel.defaultPrevented, normal: normal.defaultPrevented, gesture: gesture.defaultPrevented };
    })()`);
    if (!zoomLock.wheel || zoomLock.normal || !zoomLock.gesture) {
      throw new Error(`native zoom lock failed: ${JSON.stringify(zoomLock)}`);
    }
    const highlighted = await client.evaluate(`(() => {
      const spans = Array.from(document.querySelectorAll(".cm-line span"));
      return {
        count: spans.length,
        italic: spans.some((span) => span.textContent?.includes("e2e comment") && getComputedStyle(span).fontStyle === "italic"),
        heading: spans.some((span) => span.textContent?.includes("Demo Heading") && getComputedStyle(span).fontWeight !== "400"),
      };
    })()`);
    if (!highlighted.count || !highlighted.italic || !highlighted.heading) {
      throw new Error(`syntax highlighting not applied: ${JSON.stringify(highlighted)}`);
    }
    const radius = await client.evaluate(`(() => {
      const style = getComputedStyle(document.querySelector("#toggle-sidebar"));
      return {
        uiStyle: document.documentElement.dataset.uiStyle,
        corner: style.borderTopLeftRadius,
        radiusVar: getComputedStyle(document.documentElement).getPropertyValue("--radius").trim(),
      };
    })()`);
    if (radius.uiStyle !== "koine" || radius.radiusVar !== "2px" || radius.corner !== "2px") {
      throw new Error(`icon button radius does not follow theme: ${JSON.stringify(radius)}`);
    }
    await client.evaluate(`document.querySelector(".cm-content").focus()`);
    const cursorStyle = await waitFor(
      client,
      "editor cursor",
      `(() => {
        const el = document.querySelector(".cm-editor .cm-cursor");
        if (!el) return null;
        const probe = document.createElement("div");
        probe.style.color = "var(--doc-editor-fg)";
        document.body.appendChild(probe);
        const result = {
          width: getComputedStyle(el).borderLeftWidth,
          color: getComputedStyle(el).borderLeftColor,
          expected: getComputedStyle(probe).color,
        };
        probe.remove();
        return result;
      })()`,
    );
    if (cursorStyle.width !== "2px" || cursorStyle.color !== cursorStyle.expected) {
      throw new Error(`editor cursor is not clearly themed: ${JSON.stringify(cursorStyle)}`);
    }
    await client.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "End",
      code: "End",
      windowsVirtualKeyCode: 35,
      nativeVirtualKeyCode: 35,
      modifiers: 8,
    });
    const selection = await waitFor(
      client,
      "selection layer",
      `(() => {
        const el = document.querySelector(".cm-editor.cm-focused .cm-selectionLayer .cm-selectionBackground");
        if (!el) return null;
        const probe = document.createElement("div");
        probe.style.backgroundColor = "var(--doc-editor-selection)";
        document.body.appendChild(probe);
        const result = {
          actual: getComputedStyle(el).backgroundColor,
          expected: getComputedStyle(probe).backgroundColor,
        };
        probe.remove();
        return result;
      })()`,
    );
    if (selection.actual !== selection.expected) {
      throw new Error(`selection color does not use document theme: ${JSON.stringify(selection)}`);
    }
    await client.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "End",
      code: "End",
      windowsVirtualKeyCode: 35,
      nativeVirtualKeyCode: 35,
      modifiers: 2,
    });
    await client.send("Input.insertText", { text: "@" });
    await waitFor(
      client,
      "completion popup",
      `document.querySelectorAll(".cm-tooltip-autocomplete li").length === 3`,
    );
    await client.send("Input.insertText", { text: "a" });
    await client.send("Input.insertText", { text: "l" });
    await waitFor(
      client,
      "filtered completion popup",
      `(() => {
        const items = Array.from(document.querySelectorAll(".cm-tooltip-autocomplete li"));
        return items.length === 2
          && items.every((li) => li.textContent?.includes("alpha"))
          && !items.some((li) => li.textContent?.includes("beta"));
      })()`,
    );
    const completionFont = await client.evaluate(`(() => {
      const list = document.querySelector(".cm-tooltip-autocomplete > ul");
      const probe = document.createElement("div");
      probe.style.fontFamily = "var(--editor-font)";
      document.body.appendChild(probe);
      const result = {
        actual: list ? getComputedStyle(list).fontFamily : null,
        expected: getComputedStyle(probe).fontFamily,
      };
      probe.remove();
      return result;
    })()`);
    if (!completionFont.actual || completionFont.actual !== completionFont.expected) {
      throw new Error(`completion popup does not use editor font: ${JSON.stringify(completionFont)}`);
    }
    await client.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
      nativeVirtualKeyCode: 9,
    });
    await client.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
      nativeVirtualKeyCode: 9,
    });
    await waitFor(
      client,
      "Tab completion",
      `(() => {
        const lines = Array.from(document.querySelectorAll(".cm-line"));
        return lines[lines.length - 1]?.textContent === "@alpha{}";
      })()`,
    );
    await client.send("Input.insertText", { text: "x" });
    await waitFor(
      client,
      "completion cursor inside braces",
      `(() => {
        const lines = Array.from(document.querySelectorAll(".cm-line"));
        return lines[lines.length - 1]?.textContent === "@alpha{x}";
      })()`,
    );
    await client.evaluate(`document.querySelector("#open-settings").click()`);
    await waitFor(client, "settings dialog", `document.querySelector("#settings-backdrop")?.hidden === false`);
    const navIcons = await client.evaluate(`(() => {
      const buttons = Array.from(document.querySelectorAll("#settings-nav button[data-page]"));
      return {
        count: buttons.length,
        icons: buttons.filter((button) => button.querySelector(".icon-slot svg")).length,
        themed: document.querySelector('#settings-nav button[data-page="appearance"]')?.classList.contains("has-theme-icon") === true,
        width: document.querySelector('#settings-nav button[data-page="appearance"] .icon-slot')?.getBoundingClientRect().width,
      };
    })()`);
    if (navIcons.count !== navIcons.icons || !navIcons.themed || navIcons.width !== 16) {
      throw new Error(`settings navigation icons are missing: ${JSON.stringify(navIcons)}`);
    }
    const startupSetting = await client.evaluate(`(() => {
      const select = document.querySelector("#setting-startup");
      const values = Array.from(select.options).map((option) => option.value);
      select.value = "last";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      const stored = JSON.parse(localStorage.getItem("koine.settings") || "{}").startup;
      select.value = "none";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return { values, stored };
    })()`);
    if (startupSetting.values.join(",") !== "none,last" || startupSetting.stored !== "last") {
      throw new Error(`startup setting did not persist: ${JSON.stringify(startupSetting)}`);
    }
    const proxySetting = await client.evaluate(`(() => {
      document.querySelector('#settings-nav button[data-page="network"]').click();
      const input = document.querySelector("#setting-download-rules");
      const pageVisible = document.querySelector('.settings-page[data-page="network"]')?.hidden === false;
      const rule = "https://github.com/ => https://gh-proxy.com/https://github.com/";
      input.value = rule;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      const stored = JSON.parse(localStorage.getItem("koine.settings") || "{}").downloadRules;
      input.value = "";
      input.dispatchEvent(new Event("change", { bubbles: true }));
      document.querySelector('#settings-nav button[data-page="appearance"]').click();
      return { pageVisible, stored, expected: rule };
    })()`);
    if (!proxySetting.pageVisible || proxySetting.stored !== proxySetting.expected) {
      throw new Error(`download proxy setting did not persist: ${JSON.stringify(proxySetting)}`);
    }
    const styleRow = await client.evaluate(`(() => {
      document.querySelector("#ui-style-manage")?.click();
      const heights = ["#setting-ui-style + .custom-select .custom-select-button", "#ui-style-import", "#ui-style-folder"].map((sel) => document.querySelector(sel)?.getBoundingClientRect().height);
      const control = getComputedStyle(document.documentElement).getPropertyValue("--control-height").trim();
      document.querySelector("#ui-style-manage")?.click();
      return { heights, control };
    })()`);
    if (styleRow.control !== "28px" || styleRow.heights.some((h) => h !== 28)) {
      throw new Error(`theme row controls are not equal height: ${JSON.stringify(styleRow)}`);
    }
    const typeScale = await client.evaluate(`(() => {
      const before = {
        root: getComputedStyle(document.documentElement).fontSize,
        editor: getComputedStyle(document.querySelector(".cm-editor")).fontSize,
      };
      const setValue = (id, value) => {
        const input = document.querySelector(id);
        input.value = value;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      };
      setValue("#setting-ui-font-size", "16");
      const afterUi = {
        root: getComputedStyle(document.documentElement).fontSize,
        nav: getComputedStyle(document.querySelector("#settings-nav button")).fontSize,
        editor: getComputedStyle(document.querySelector(".cm-editor")).fontSize,
      };
      setValue("#setting-font-size", "18");
      const afterEditor = {
        root: getComputedStyle(document.documentElement).fontSize,
        editor: getComputedStyle(document.querySelector(".cm-editor")).fontSize,
      };
      setValue("#setting-cursor-width", "3");
      const cursorWidth = getComputedStyle(document.querySelector(".cm-editor .cm-cursor")).borderLeftWidth;
      setValue("#setting-cursor-width", "2");
      setValue("#setting-ui-font-size", "13");
      setValue("#setting-font-size", "14");
      return { before, afterUi, afterEditor, cursorWidth };
    })()`);
    if (
      typeScale.before.root !== "13px" ||
      typeScale.before.editor !== "14px" ||
      typeScale.afterUi.root !== "16px" ||
      typeScale.afterUi.nav !== "16px" ||
      typeScale.afterUi.editor !== "14px" ||
      typeScale.afterEditor.root !== "16px" ||
      typeScale.afterEditor.editor !== "18px" ||
      typeScale.cursorWidth !== "3px"
    ) {
      throw new Error(`font size settings do not apply independently: ${JSON.stringify(typeScale)}`);
    }
    await testDocumentTheme(client, waitFor);
    await client.evaluate(`document.querySelector('#settings-nav button[data-page="plugins"]').click()`);
    await waitFor(
      client,
      "plugin trust action",
      `document.querySelector("#plugin-list")?.textContent?.includes("Demo") === true && Boolean(document.querySelector("#plugin-list .plugin-badge.unknown"))`,
    );
    const trustCalls = await client.evaluate(
      `(window.__KOINE_E2E_CALLS__ || []).filter(([cmd]) => cmd === "plugin_trust").length`,
    );
    if (trustCalls !== 0) throw new Error(`plugin trust was granted automatically (${trustCalls} calls)`);
    await client.evaluate(`document.querySelector("#settings-done").click()`);
    await waitFor(client, "settings closed", `document.querySelector("#settings-backdrop")?.hidden === true`);
    await client.evaluate(`document.querySelector("#build").click()`);
    await waitFor(
      client,
      "preview tabs",
      `document.querySelectorAll("#preview-tabs .preview-tab").length === 2`,
    );
    const labels = await client.evaluate(
      `Array.from(document.querySelectorAll("#preview-tabs .preview-tab")).map((btn) => btn.textContent)`,
    );
    if (labels.join(",") !== "HTML,Terminal") throw new Error(`unexpected preview tabs: ${labels}`);
    const visualState = await client.evaluate(`({
      listHidden: document.querySelector("#build-list").hidden,
      rawHidden: document.querySelector("#build-raw").hidden,
      labelKey: document.querySelector("#toggle-raw").dataset.i18n,
      rows: document.querySelectorAll("#build-list .build-row").length,
    })`);
    if (visualState.listHidden || !visualState.rawHidden || visualState.labelKey !== "log.raw" || visualState.rows !== 1) {
      throw new Error(`visual build output not shown by default: ${JSON.stringify(visualState)}`);
    }
    await client.evaluate(`document.querySelector("#toggle-raw").click()`);
    const rawState = await waitFor(
      client,
      "raw build output",
      `(() => {
        const raw = document.querySelector("#build-raw");
        if (raw.hidden || !document.querySelector("#build-list").hidden) return null;
        return {
          labelKey: document.querySelector("#toggle-raw").dataset.i18n,
          text: raw.textContent,
          font: getComputedStyle(raw).fontFamily,
        };
      })()`,
    );
    if (rawState.labelKey !== "log.visual" || !rawState.text.includes("Build log sample") || !/monospace|Typewriter/i.test(rawState.font)) {
      throw new Error(`raw build output state is wrong: ${JSON.stringify(rawState)}`);
    }
    await client.evaluate(`document.querySelector("#toggle-raw").click()`);
    await waitFor(
      client,
      "visual build output restored",
      `document.querySelector("#build-list").hidden === false
        && document.querySelector("#build-raw").hidden === true
        && document.querySelector("#toggle-raw").dataset.i18n === "log.raw"`,
    );
    const htmlText = await waitFor(
      client,
      "html preview",
      `document.querySelector("#html-preview")?.contentDocument?.querySelector("#e2e-html")?.textContent || ""`,
    );
    if (htmlText !== "Man page preview") throw new Error(`unexpected html preview: ${htmlText}`);
    await client.evaluate(`document.querySelectorAll("#preview-tabs .preview-tab")[1].click()`);
    await waitFor(
      client,
      "terminal preview",
      `document.querySelector("#text-preview")?.hidden === false && document.querySelector("#text-preview")?.textContent?.includes("Bold: koine")`,
    );
    const forms = await client.evaluate(`({
      pageHidden: document.querySelector("#page-prev").getBoundingClientRect().width === 0,
      iframeHidden: document.querySelector("#html-preview").hidden,
      mono: /monospace|Typewriter/i.test(getComputedStyle(document.querySelector("#text-preview")).fontFamily),
    })`);
    if (!forms.pageHidden || !forms.iframeHidden || !forms.mono) throw new Error(`preview surfaces not isolated: ${JSON.stringify(forms)}`);
    await client.evaluate(`document.querySelector(".cm-content").focus()`);
    for (const [key, code, keyCode, modifiers] of [
      ["Home", "Home", 36, 2],
      ["ArrowDown", "ArrowDown", 40, 0],
      ["End", "End", 35, 0],
    ]) {
      await client.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key,
        code,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
        modifiers,
      });
      await client.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key,
        code,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
        modifiers,
      });
    }
    await client.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await client.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await waitFor(
      client,
      "newline continuation",
      `Array.from(document.querySelectorAll(".cm-line")).some((line) => line.textContent === "= ")`,
    );

    async function key(key, code, keyCode, modifiers = 0) {
      await client.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key,
        code,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
        modifiers,
      });
      await client.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key,
        code,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
        modifiers,
      });
    }
    await key("End", "End", 35, 2);
    await client.send("Input.insertText", { text: "\\begin{demo}\n\\end" });
    await client.send("Input.insertText", { text: "{" });
    await waitFor(
      client,
      "environment autocomplete",
      `(() => {
        const lines = Array.from(document.querySelectorAll(".cm-line"));
        return lines[lines.length - 1]?.textContent === "\\\\end{demo}";
      })()`,
    );

    await key("End", "End", 35, 2);
    await client.send("Input.insertText", { text: "\n    plain" });
    await key("Enter", "Enter", 13);
    await waitFor(
      client,
      "auto indent",
      `(() => {
        const line = document.querySelector(".cm-content")?.textContent || "";
        return line.includes("    plain") && line.endsWith("    ");
      })()`,
    );
    await key("Backspace", "Backspace", 8);
    await waitFor(
      client,
      "smart backspace",
      `(() => {
        const lines = Array.from(document.querySelectorAll(".cm-line"));
        return lines[lines.length - 1]?.textContent === "";
      })()`,
    );
    const wheel = await client.evaluate(`(() => {
      const target = document.querySelector(".cm-content");
      const event = new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, cancelable: true, bubbles: true });
      target.dispatchEvent(event);
      return {
        prevented: event.defaultPrevented,
        fontSize: getComputedStyle(document.querySelector(".cm-editor")).fontSize,
      };
    })()`);
    if (!wheel.prevented || wheel.fontSize !== "15px") {
      throw new Error(`Ctrl+wheel editor font size failed: ${JSON.stringify(wheel)}`);
    }

    async function dragResizer(selector, toX, toY, inspect, release) {
      const start = await client.evaluate(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      await client.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x, y: start.y });
      await client.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: start.x,
        y: start.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await client.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: toX,
        y: toY,
        button: "left",
        buttons: 1,
      });
      await waitFor(client, "resize armed", inspect);
      await client.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: toX,
        y: toY,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      await waitFor(client, "resize collapsed", release);
    }

    await dragResizer(
      "#sidebar-resizer",
      4,
      300,
      `(() => {
        const guide = document.getElementById("collapse-guide")?.getBoundingClientRect();
        const handle = document.getElementById("sidebar-resizer")?.getBoundingClientRect();
        return document.body.classList.contains("sidebar-collapse-armed")
          && getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width").trim() === "160px"
          && guide && handle && Math.abs(guide.top - handle.top) < 2 && Math.abs(guide.height - handle.height) < 2;
      })()`,
      `document.body.classList.contains("sidebar-collapse-armed") === false
        && document.querySelector("#sidebar").classList.contains("collapsed")`,
    );
    await client.evaluate(`document.querySelector("#toggle-sidebar").click()`);
    await waitFor(
      client,
      "sidebar restored width",
      `document.querySelector("#sidebar").classList.contains("collapsed") === false
        && getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width").trim() === "248px"`,
    );

    const viewport = await client.evaluate(`({ w: innerWidth, h: innerHeight })`);
    await dragResizer(
      "#build-resizer",
      300,
      viewport.h - 2,
      `document.body.classList.contains("build-collapse-armed")
        && getComputedStyle(document.documentElement).getPropertyValue("--build-panel-height").trim() === "80px"`,
      `document.body.classList.contains("build-collapse-armed") === false
        && document.querySelector("#build-panel").hidden === true`,
    );
    await client.evaluate(`document.querySelector("#toggle-build-panel").click()`);
    await waitFor(
      client,
      "build panel restored height",
      `document.querySelector("#build-panel").hidden === false
        && getComputedStyle(document.documentElement).getPropertyValue("--build-panel-height").trim() === "180px"`,
    );

    await dragResizer(
      "#split-resizer",
      viewport.w - 20,
      300,
      `document.body.classList.contains("preview-collapse-armed")`,
      `document.body.classList.contains("preview-collapse-armed") === false
        && document.querySelector("#workspace").dataset.mode === "edit"`,
    );
    await client.evaluate(`document.querySelector('#view-modes button[data-mode="split"]').click()`);
    await waitFor(client, "split mode restored", `document.querySelector("#workspace").dataset.mode === "split"`);
    if (client.errors.length) throw new Error(`browser errors: ${client.errors.join(" | ")}`);
    console.log("e2e: ok (onboarding, developer bridge, rightmost plugin panel, open document, plugin syntax, completion, settings, custom accent, explicit trust, HTML and terminal previews)");
  } finally {
    client?.close();
    chrome.kill("SIGKILL");
    server.close();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(`e2e: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
