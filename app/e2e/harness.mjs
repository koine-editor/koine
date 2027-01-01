import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { createServer as createTcpServer } from "node:net";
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

export function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  for (const candidate of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    if (spawnSync(candidate, ["--version"], { encoding: "utf8" }).status === 0) return candidate;
  }
  throw new Error("Chrome/Chromium not found; set CHROME_BIN to run browser E2E tests");
}

export function build() {
  const vite = join(app, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");
  const result = spawnSync(vite, ["build", "--config", "e2e/vite.config.ts", "--logLevel", "warn"], {
    cwd: app,
    encoding: "utf8",
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

export async function serve() {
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

export async function freePort() {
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

export async function cdp(port) {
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

export async function waitFor(client, label, expression, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await client.evaluate(expression);
    if (last) return last;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error(`Timed out waiting for ${label}; last=${JSON.stringify(last)}`);
}

