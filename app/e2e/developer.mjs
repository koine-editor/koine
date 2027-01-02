export async function testDeveloper(client, waitFor) {
  const evaluate = (expression) => client.evaluate(expression);
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);

  await evaluate(`(() => {
    const send = (requestId, command, args) => {
      window.__KOINE_E2E_EMIT__("koine:dev-bridge-command", { requestId, command, args });
    };
    send("e2e-read", "koine_host_documents_read", { id: "active" });
    send("e2e-status", "koine_host_editor_status", {});
  })()`);
  await waitFor(
    client,
    "bridge document read response",
    `(() => {
      const calls = (window.__KOINE_E2E_CALLS__ || []).filter(([cmd, args]) => cmd === "dev_bridge_respond" && args?.requestId === "e2e-read");
      return calls.length === 1 && String(calls[0][1].result?.text || "").includes("@alpha 42");
    })()`,
  );
  await waitFor(
    client,
    "bridge status response",
    `(() => {
      const calls = (window.__KOINE_E2E_CALLS__ || []).filter(([cmd, args]) => cmd === "dev_bridge_respond" && args?.requestId === "e2e-status");
      return calls.length === 1 && calls[0][1].result?.active?.title === "demo.demo";
    })()`,
  );

  await click("#open-settings");
  await waitFor(client, "settings for developer", `document.querySelector("#settings-backdrop")?.hidden === false`);
  await evaluate(`document.querySelector('#settings-nav button[data-page="about"]').click()`);
  await waitFor(client, "about for developer", `document.querySelector('.settings-page[data-page="about"]')?.hidden === false`);
  for (let i = 0; i < 5; i += 1) await click("#about-version");
  await waitFor(
    client,
    "developer mode enabled",
    `document.querySelector("#settings-nav-developer")?.hidden === false`,
  );
  await click("#settings-nav-developer");
  await waitFor(
    client,
    "developer page",
    `document.querySelector('.settings-page[data-page="developer"]')?.hidden === false
      && document.querySelector("#dev-bridge-state")?.textContent === "Developer bridge is off"`,
  );
  const textSelection = await evaluate(`(() => {
    const toggle = document.querySelector("#dev-selectable-text");
    const label = document.querySelector('.settings-page[data-page="developer"] .setting-row > span');
    const read = () => ({
      dataset: document.documentElement.dataset.uiTextSelectable,
      body: getComputedStyle(document.body).userSelect,
      label: getComputedStyle(label).userSelect,
      stored: JSON.parse(localStorage.getItem("koine.settings") || "{}").selectableUiText,
    });
    const before = read();
    toggle.click();
    const on = read();
    toggle.click();
    const off = read();
    return { before, on, off };
  })()`);
  if (
    textSelection.before.dataset !== "off" ||
    textSelection.before.body !== "none" ||
    textSelection.before.label !== "none" ||
    textSelection.on.dataset !== "on" ||
    textSelection.on.body !== "text" ||
    textSelection.on.label !== "text" ||
    textSelection.on.stored !== true ||
    textSelection.off.dataset !== "off" ||
    textSelection.off.body !== "none" ||
    textSelection.off.label !== "none" ||
    textSelection.off.stored !== false
  ) {
    throw new Error(`selectable interface text toggle failed: ${JSON.stringify(textSelection)}`);
  }
  await click("#dev-bridge-enable");
  await waitFor(client, "bridge dialog", `document.querySelector("#dev-bridge-dialog")?.hidden === false`);
  for (let step = 0; step < 5; step += 1) {
    const target = await evaluate(`(document.querySelector("#dev-bridge-instruction")?.textContent || "").match(/[0-9]+/)?.[0] || ""`);
    if (!target) throw new Error("developer confirmation target missing");
    await evaluate(`Array.from(document.querySelectorAll(".dev-bridge-key")).find((btn) => btn.textContent === ${JSON.stringify(target)}).click()`);
  }
  await waitFor(client, "bridge credentials form", `document.querySelector("#dev-bridge-form-phase")?.hidden === false`);
  await evaluate(`(() => {
    document.querySelector('#dev-bridge-form-phase input[type="password"]').value = "test-password-123";
    document.querySelector("#dev-bridge-confirm").click();
  })()`);
  await waitFor(
    client,
    "developer bridge running",
    `document.querySelector("#dev-bridge-dialog")?.hidden === true
      && document.querySelector("#dev-bridge-state")?.textContent === "Developer bridge is running"
      && document.querySelector("#dev-bridge-meta")?.textContent?.includes("17331")`,
  );
  const enableCall = await evaluate(`(() => {
    const calls = (window.__KOINE_E2E_CALLS__ || []).filter(([cmd]) => cmd === "dev_bridge_enable");
    return calls.length === 1 ? calls[0][1] : null;
  })()`);
  if (!enableCall || enableCall.password !== "test-password-123" || enableCall.port !== 17331) {
    throw new Error(`unexpected developer bridge enable call: ${JSON.stringify(enableCall)}`);
  }
  await click("#dev-bridge-revoke");
  await click("#dev-bridge-disable");
  await waitFor(client, "developer bridge disabled", `document.querySelector("#dev-bridge-state")?.textContent === "Developer bridge is off"`);
  await click("#dev-bridge-leave");
  await waitFor(
    client,
    "developer mode disabled",
    `document.querySelector("#settings-nav-developer")?.hidden === true
      && document.querySelector('.settings-page[data-page="about"]')?.hidden === false`,
  );
  await evaluate(`document.querySelector('#settings-nav button[data-page="appearance"]').click()`);
  await click("#settings-done");
  await waitFor(client, "settings closed after developer", `document.querySelector("#settings-backdrop")?.hidden === true`);
}
