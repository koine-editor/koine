import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(fileURLToPath(new URL(".", import.meta.url)));
const cli = join(here, "koine-dev.mjs");
const password = "test-password-123";
let text = "hello world\n";
const calls = [];

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  const body = raw ? JSON.parse(raw) : {};
  const send = (status, value) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (req.method === "GET" && req.url === "/v1/health") {
    send(200, { ok: true, protocol: 1, app: "Koine", version: "0.1.0-test", features: ["app.info", "editor.status"] });
    return;
  }
  if (req.method === "POST" && req.url === "/v1/auth") {
    if (body.password !== password) {
      send(401, { ok: false, error: { code: "invalid_password", message: "Invalid developer bridge password" } });
      return;
    }
    send(200, { ok: true, token: "test-token" });
    return;
  }
  if (req.method === "POST" && req.url === "/v1/rpc") {
    if (req.headers.authorization !== "Bearer test-token") {
      send(401, { ok: false, error: { code: "unauthorized", message: "Authenticate first" } });
      return;
    }
    calls.push(body.method);
    const result = (value) => send(200, { ok: true, result: value });
    const active = { id: "/work/demo.tex", path: "/work/demo.tex", title: "demo.tex", dirty: false, active: true };
    if (body.method === "app.info") {
      result({ app: "Koine", version: "0.1.0-test", protocol: 1, apiVersion: "v1.0", features: ["editor.status"], plugins: 2 });
      return;
    }
    if (body.method === "editor.status" || body.method === "documents.list") {
      result({ app: "Koine", active, documents: [active], rootPath: null, buildRunning: false, watchRunning: false });
      return;
    }
    if (body.method === "documents.read") {
      result({ ...active, text, dirty: false });
      return;
    }
    if (body.method === "documents.write") {
      text = body.params.text;
      result({ id: active.id, path: active.path, changed: true, dirty: true });
      return;
    }
    if (body.method === "plugins.list") {
      result([{ id: "tex", name: "TeX", version: "0.1.0", source: "dev", loaded: true }]);
      return;
    }
    if (body.method === "commands.invoke") {
      result({ ok: true, command: body.params.command });
      return;
    }
    send(200, { ok: false, error: { code: "rpc_failed", message: `Unknown method: ${body.method}` } });
    return;
  }
  send(404, { ok: false });
});

await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const port = server.address().port;
const env = { ...process.env, KOINE_DEV_PORT: String(port), KOINE_DEV_PASSWORD: password };
const dir = await mkdtemp(join(tmpdir(), "koine-dev-test-"));

function runCli(args, extraEnv = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env: { ...env, ...extraEnv },
      cwd: dir,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolveRun({ code, stdout, stderr }));
  });
}

try {
  const doctor = await runCli(["doctor"]);
  assert.equal(doctor.code, 0, doctor.stderr);
  assert.match(doctor.stdout, /Koine 0\.1\.0-test/);
  assert.match(doctor.stdout, /demo\.tex/);

  const status = await runCli(["status", "--json"]);
  assert.equal(status.code, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).active.title, "demo.tex");

  const read = await runCli(["read"]);
  assert.equal(read.code, 0, read.stderr);
  assert.equal(read.stdout, "hello world\n");

  const input = join(dir, "input.txt");
  await writeFile(input, "updated text\n");
  const write = await runCli(["write", "--file", input]);
  assert.equal(write.code, 0, write.stderr);
  assert.match(write.stdout, /Updated \/work\/demo\.tex/);
  const again = await runCli(["read"]);
  assert.equal(again.stdout, "updated text\n");

  const plugins = await runCli(["plugins", "list"]);
  assert.equal(plugins.code, 0, plugins.stderr);
  assert.match(plugins.stdout, /tex 0\.1\.0/);

  const command = await runCli(["command", "build", "--args", '{"immediate":true}']);
  assert.equal(command.code, 0, command.stderr);
  assert.match(command.stdout, /"command":"build"/);

  const bad = await runCli(["status"], { KOINE_DEV_PASSWORD: "wrong-password" });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /Invalid developer bridge password/);

  const unknown = await runCli(["nonsense"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /Unknown command/);

  const pluginReload = await runCli(["plugins", "reload"]);
  assert.equal(pluginReload.code, 1);
  assert.match(pluginReload.stderr, /Unknown method: plugins\.reload/);

  assert.ok(calls.includes("documents.write"));
  console.log("koine-dev tests: ok");
} finally {
  server.close();
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
