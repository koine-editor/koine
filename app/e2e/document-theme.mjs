export async function testDocumentTheme(client, waitFor) {
  const evaluate = (expression) => client.evaluate(expression);
await client.evaluate(`document.querySelector('#settings-nav button[data-page="editor"]').click()`);
await waitFor(
  client,
  "document theme controls",
  `Array.from(document.querySelector("#setting-document-theme")?.options ?? []).some((option) => option.value === "demo-doc") === true
    && document.querySelectorAll("#doc-theme-colors input[data-doc-color]").length === 12`,
);
const docMenu = await client.evaluate(`(() => {
  const button = document.querySelector("#doc-theme-manage");
  button.click();
  const menu = document.querySelector("#doc-theme-menu");
  const buttonRect = button.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const itemRect = document.querySelector("#doc-theme-folder").getBoundingClientRect();
  const hit = document.elementFromPoint(itemRect.left + itemRect.width / 2, itemRect.top + itemRect.height / 2);
  const visible = menu.hidden === false
    && menuRect.top >= buttonRect.bottom
    && menuRect.bottom <= window.innerHeight
    && menu.contains(hit);
  button.click();
  return { visible, hidden: menu.hidden };
})()`);
if (!docMenu.visible || !docMenu.hidden) {
  throw new Error(`document theme manage menu is clipped or hidden: ${JSON.stringify(docMenu)}`);
}
const docOptions = await client.evaluate(`Array.from(document.querySelector("#setting-document-theme").options).map((option) => option.value)`);
if (docOptions.join(",") !== ",latex-code,demo-doc") {
  throw new Error(`unexpected document themes: ${JSON.stringify(docOptions)}`);
}
await client.evaluate(`(() => {
  const select = document.querySelector("#setting-document-theme");
  select.value = "demo-doc";
  select.dispatchEvent(new Event("change", { bubbles: true }));
})()`);
await waitFor(
  client,
  "document theme applied",
  `document.documentElement.dataset.documentStyle === "demo-doc"
    && getComputedStyle(document.documentElement).getPropertyValue("--doc-editor-bg").trim() === "#123456"`,
);
await client.evaluate(`(() => {
  const font = document.querySelector("#setting-doc-theme-font");
  font.value = "monospace";
  font.dispatchEvent(new Event("input", { bubbles: true }));
  const color = document.querySelector('#doc-theme-colors input[data-doc-color="background"]');
  color.value = "#654321";
  color.dispatchEvent(new Event("input", { bubbles: true }));
})()`);
const docOverrides = await waitFor(
  client,
  "document theme overrides applied",
  `(() => {
    const root = document.documentElement;
    const mode = root.dataset.theme === "dark" ? "dark" : "light";
    const stored = JSON.parse(localStorage.getItem("koine.settings") || "{}").documentThemeCustom?.[mode];
    if (root.style.getPropertyValue("--doc-editor-font") !== "monospace" || root.style.getPropertyValue("--doc-editor-bg") !== "#654321" || stored?.background !== "#654321") return null;
    return { font: root.style.getPropertyValue("--doc-editor-font"), background: root.style.getPropertyValue("--doc-editor-bg"), stored: stored.background };
  })()`,
);
if (!docOverrides || docOverrides.stored !== "#654321") {
  throw new Error(`document theme overrides did not persist: ${JSON.stringify(docOverrides)}`);
}
await client.evaluate(`document.querySelector("#doc-theme-overrides-reset").click()`);
await waitFor(
  client,
  "document theme overrides reset",
  `document.documentElement.style.getPropertyValue("--doc-editor-font") === ""
    && document.documentElement.style.getPropertyValue("--doc-editor-bg") === ""`,
);
await client.evaluate(`(() => {
  const select = document.querySelector("#setting-document-theme");
  select.value = "latex-code";
  select.dispatchEvent(new Event("change", { bubbles: true }));
})()`);
await waitFor(
  client,
  "document theme restored",
  `document.documentElement.dataset.documentStyle === "latex-code"
    && getComputedStyle(document.documentElement).getPropertyValue("--doc-editor-bg").trim() === "#f7f4ee"`,
);
}
