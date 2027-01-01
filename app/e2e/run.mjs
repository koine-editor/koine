import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile, rm, stat } from "node:fs/promises";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, "..");
const dist = resolve(here, "dist");
const mime = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
};

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  for (const candidate of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    if (spawnSync(candidate, ["--version"], { encoding: "utf8" }).status === 0) return candidate;
  }
  throw new Error("Chrome/Chromium not found; set CHROME_BIN to run browser E2E tests");
}

function build() {
  const vite = join(app, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");
  const result = spawnSync(vite, ["build", "--config", "e2e/vite.config.ts", "--logLevel", "warn"], {
    cwd: app,
    encoding: "utf8",
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

async function serve() {
  const server = createServer(async (request, response) => {
    const clean = decodeURIComponent((request.url ?? "/").split("?")[0] || "/");
    const relative = clean === "/" ? "index.html" : clean.replace(/^\/+/, "");
    const candidate = resolve(dist, normalize(relative));
    if (candidate !== dist && !candidate.startsWith(`${dist}${sep}`)) {
      response.writeHead(404);
      response.end("not found");
      return;
    }
    try {
      if (!(await stat(candidate)).isFile()) throw new Error("missing");
      const body = await readFile(candidate);
      response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": mime[extname(candidate)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("not found");
    }
  });
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ok);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("static server has no port");
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

async function freePort() {
  const server = createTcpServer();
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ok);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no free port");
  await new Promise((ok) => server.close(ok));
  return address.port;
}

async function cdp(port) {
  const deadline = Date.now() + 15_000;
  let page;
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
      if (page) break;
    } catch {
      // Chrome not ready yet.
    }
    await new Promise((ok) => setTimeout(ok, 100));
  }
  if (!page) throw new Error("Chrome DevTools endpoint did not become ready");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    socket.addEventListener("open", () => ok(), { once: true });
    socket.addEventListener("error", () => fail(new Error("CDP socket failed")), { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const errors = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") {
      errors.push(message.params?.exceptionDetails?.exception?.description ?? "browser exception");
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
      errors.push((message.params.args ?? []).map((arg) => arg?.value ?? arg?.description ?? "").join(" "));
    }
    if (!message.id) return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  });
  return {
    errors,
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolveSend, reject) => {
        pending.set(id, { reject, resolve: resolveSend });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    async evaluate(expression) {
      const result = await this.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      }
      return result.result?.value;
    },
    close: () => socket.close(),
  };
}

async function waitFor(client, label, expression, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await client.evaluate(expression);
    if (last) return last;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error(`Timed out waiting for ${label}; last=${JSON.stringify(last)}`);
}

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
    const title = await client.evaluate(`document.title`);
    if (!title.includes("demo.demo")) throw new Error(`unexpected title: ${title}`);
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
    await client.evaluate(`document.querySelector(".cm-content").focus()`);
    await client.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "End",
      code: "End",
      windowsVirtualKeyCode: 35,
      nativeVirtualKeyCode: 35,
      modifiers: 2,
    });
    await client.send("Input.insertText", { text: "@al" });
    await waitFor(
      client,
      "completion popup",
      `Array.from(document.querySelectorAll(".cm-tooltip-autocomplete li")).some((li) => li.textContent?.includes("alpha"))`,
    );
    await client.evaluate(`document.querySelector("#open-settings").click()`);
    await waitFor(client, "settings dialog", `document.querySelector("#settings-backdrop")?.hidden === false`);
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
    if (client.errors.length) throw new Error(`browser errors: ${client.errors.join(" | ")}`);
    console.log("e2e: ok (open document, plugin syntax, completion, settings, explicit trust, HTML and terminal previews)");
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
