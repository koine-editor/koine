export async function testDiskBanner(client, waitFor) {
  const evaluate = (expression) => client.evaluate(expression);
  const emitChange = () =>
    evaluate(`window.__KOINE_E2E_EMIT__("document-changed", { path: "/e2e/demo.demo" })`);

  await evaluate(`document.querySelector("#save").click()`);
  await waitFor(client, "document saved before disk test", `document.title.startsWith("* ") === false`);
  await emitChange();
  await waitFor(
    client,
    "disk change banner",
    `document.querySelector("#disk-banner")?.hidden === false
      && document.querySelector("#disk-banner-title")?.textContent === "The file has changed on disk."
      && document.querySelector("#disk-banner-reload")?.textContent === "Reload"
      && document.querySelector("#disk-banner-diff")?.textContent === "View differences"
      && document.querySelector("#disk-banner-ignore")?.textContent === "Ignore"
      && document.querySelector("#disk-banner-overwrite")?.hidden === true
      && document.querySelector("#disk-banner-detail")?.hidden === true`,
  );
  await evaluate(`document.querySelector("#disk-banner-ignore").click()`);
  await waitFor(client, "disk banner ignored", `document.querySelector("#disk-banner")?.hidden === true`);

  await evaluate(`document.querySelector(".cm-content").focus()`);
  await client.send("Input.insertText", { text: "X" });
  await waitFor(client, "document dirty for disk conflict", `document.title.startsWith("* ")`);
  await emitChange();
  await waitFor(
    client,
    "disk change conflict banner",
    `document.querySelector("#disk-banner")?.hidden === false
      && document.querySelector("#disk-banner-detail")?.textContent === "You have unsaved changes."
      && document.querySelector("#disk-banner-overwrite")?.hidden === false`,
  );

  await evaluate(`document.querySelector("#disk-banner-diff").click()`);
  await waitFor(
    client,
    "disk differences overlay",
    `document.querySelector("#editor-review")?.hidden === false
      && document.querySelector(".editor-review-title")?.textContent === "Disk and editor differences"
      && document.querySelectorAll(".editor-review-line.add").length + document.querySelectorAll(".editor-review-line.del").length > 0`,
  );
  await evaluate(`document.querySelector(".editor-review-close").click()`);
  await waitFor(
    client,
    "disk differences closed",
    `document.querySelector("#editor-review")?.hidden === true
      && document.querySelector("#disk-banner")?.hidden === false`,
  );

  await evaluate(`window.confirm = () => true`);
  await evaluate(`document.querySelector("#disk-banner-reload").click()`);
  await waitFor(
    client,
    "disk reloaded",
    `document.querySelector("#disk-banner")?.hidden === true
      && document.title.startsWith("* ") === false
      && document.querySelector(".cm-content")?.textContent?.includes("X") === false`,
  );

  await evaluate(`document.querySelector(".cm-content").focus()`);
  await client.send("Input.insertText", { text: "Y" });
  await waitFor(client, "document dirty for overwrite", `document.title.startsWith("* ")`);
  await emitChange();
  await waitFor(
    client,
    "disk overwrite offered",
    `document.querySelector("#disk-banner-overwrite")?.hidden === false`,
  );
  await evaluate(`document.querySelector("#disk-banner-overwrite").click()`);
  await waitFor(
    client,
    "disk overwritten from editor",
    `document.querySelector("#disk-banner")?.hidden === true
      && document.title.startsWith("* ") === false`,
  );
}
