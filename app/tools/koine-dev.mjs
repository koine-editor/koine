#!/usr/bin/env node
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import process from "node:process";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 17331;

function usage() {
  return `Koine DevKit - local developer tool for Koine

Usage:
  koine-dev doctor
  koine-dev status
  koine-dev docs
  koine-dev read [path|active]
  koine-dev write [path|active] --file <path|-> 
  koine-dev open <path>
  koine-dev command <name> [--args '<json>']
  koine-dev plugins [list|inspect <id|path>|reload|enable <id>|disable <id>]
  koine-dev logs
  koine-dev settings

Options:
  --host <host>         Bridge host (default ${DEFAULT_HOST})
  --port <port>         Bridge port (default ${DEFAULT_PORT})
  --password <password> Debug password (or KOINE_DEV_PASSWORD)
  --timeout <ms>        Request timeout in milliseconds
  --json                Print machine-readable JSON
  --file <path|->       Input file for write
  --args <json>         Arguments for command
`;
}

function parseArgs(argv) {
  const flags = {
    host: undefined,
    port: undefined,
    password: undefined,
    timeout: undefined,
    json: false,
    file: undefined,
    args: undefined,
    help: false,
  };
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "-h" || arg === "--help") flags.help = true;
    else if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (!(name in flags) || value === undefined) throw new Error(`Unknown or incomplete option: ${arg}`);
      flags[name] = value;
    } else positionals.push(arg);
  }
  return { flags, positionals };
}

async function readConfigFile() {
  const path = resolve(process.cwd(), ".koine-dev.json");
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    return parsed && typeof parsed.koine === "object" ? parsed.koine : {};
  } catch {
    return {};
  }
}

async function configFrom(flags) {
  const file = await readConfigFile();
  const host = flags.host ?? process.env.KOINE_DEV_HOST ?? file.host ?? DEFAULT_HOST;
  const port = Number(flags.port ?? process.env.KOINE_DEV_PORT ?? file.port ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${flags.port ?? process.env.KOINE_DEV_PORT ?? file.port}`);
  }
  const timeoutMs = Number(flags.timeout ?? file.timeoutMs ?? 30000);
  return {
    baseUrl: `http://${host}:${port}`,
    host,
    port,
    password: flags.password ?? process.env.KOINE_DEV_PASSWORD ?? file.password ?? "",
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000,
    json: flags.json,
  };
}

async function requestJson(config, path, init = {}) {
  let response;
  try {
    response = await fetch(`${config.baseUrl}${path}`, {
      ...init,
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (error) {
    throw new Error(
      `Cannot reach Koine developer bridge at ${config.baseUrl}: ${error.message}. ` +
        "Enable developer mode and the developer bridge in Koine settings.",
    );
  }
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Invalid response from Koine (${response.status}): ${text.slice(0, 200)}`);
  }
  if (!response.ok) {
    throw new Error(body?.error?.message ?? `Request failed with HTTP ${response.status}`);
  }
  return body;
}

async function health(config) {
  return requestJson(config, "/v1/health");
}

async function login(config) {
  if (!config.password) {
    throw new Error("No debug password. Set KOINE_DEV_PASSWORD or pass --password.");
  }
  const body = await requestJson(config, "/v1/auth", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: config.password }),
  });
  if (!body.token) throw new Error("Koine did not return a session token");
  return body.token;
}

async function rpc(config, method, params = {}) {
  const token = await login(config);
  const body = await requestJson(config, "/v1/rpc", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ method, params }),
  });
  if (!body.ok) throw new Error(body?.error?.message ?? `RPC failed: ${method}`);
  return body.result;
}

function clean(value) {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim();
}

function formatDocument(doc) {
  const flags = [doc.active ? "active" : "", doc.dirty ? "modified" : ""].filter(Boolean);
  const suffix = flags.length ? ` [${flags.join(", ")}]` : "";
  return `${doc.active ? "*" : " "} ${clean(doc.title) || basename(doc.path || "") || "Untitled"}${suffix}\n    ${doc.path ?? "(unsaved)"}`;
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printStatus(status) {
  const active = status.active;
  console.log(`Koine developer bridge`);
  console.log(`Active: ${active ? `${clean(active.title)}${active.dirty ? " (modified)" : ""}` : "none"}`);
  console.log(`Documents (${status.documents?.length ?? 0}):`);
  if (!status.documents?.length) console.log("  No documents are open.");
  else for (const doc of status.documents) console.log(`  ${formatDocument(doc)}`);
  if (status.rootPath) console.log(`Root: ${status.rootPath}`);
  if (status.buildRunning) console.log("Build: running");
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function run(config, positionals, flags) {
  const [command = "help", ...rest] = positionals;
  if (flags.help || command === "help") {
    process.stdout.write(usage());
    return;
  }
  if (command === "doctor") {
    const info = await health(config);
    const app = await rpc(config, "app.info");
    const status = await rpc(config, "editor.status");
    if (config.json) {
      printJson({ health: info, app, status });
      return;
    }
    console.log(`Koine ${app.version} (protocol ${app.protocol}, plugin API ${app.apiVersion})`);
    console.log(`Bridge: ${config.host}:${config.port} / ${info.features.length} features`);
    console.log(`Plugins: ${app.plugins}`);
    printStatus(status);
    return;
  }
  if (command === "status") {
    const status = await rpc(config, "editor.status");
    if (config.json) printJson(status);
    else printStatus(status);
    return;
  }
  if (command === "docs") {
    const result = await rpc(config, "documents.list");
    if (config.json) {
      printJson(result);
      return;
    }
    if (!result.documents?.length) console.log("No documents are open.");
    else for (const doc of result.documents) console.log(formatDocument(doc));
    return;
  }
  if (command === "read") {
    const target = rest[0];
    const result = await rpc(config, "documents.read", target ? { id: target } : {});
    if (config.json) printJson(result);
    else process.stdout.write(result.text);
    return;
  }
  if (command === "write") {
    const target = rest[0];
    if (!flags.file) throw new Error("write requires --file <path|->");
    const text = flags.file === "-" ? await readStdin() : await readFile(flags.file, "utf8");
    const result = await rpc(config, "documents.write", target ? { id: target, text } : { text });
    if (config.json) printJson(result);
    else console.log(`Updated ${result.path}${result.changed ? "" : " (no changes)"}`);
    return;
  }
  if (command === "open") {
    const path = rest[0];
    if (!path) throw new Error("open requires a path");
    const result = await rpc(config, "documents.open", { path: resolve(path) });
    if (config.json) printJson(result);
    else console.log(`Opened ${result.path}`);
    return;
  }
  if (command === "command") {
    const name = rest[0];
    if (!name) throw new Error("command requires a name");
    let args = {};
    if (flags.args) {
      try {
        args = JSON.parse(flags.args);
      } catch (error) {
        throw new Error(`Invalid --args JSON: ${error.message}`);
      }
    }
    const result = await rpc(config, "commands.invoke", { command: name, args });
    if (config.json) printJson(result);
    else console.log(JSON.stringify(result));
    return;
  }
  if (command === "plugins") {
    const sub = rest[0] ?? "list";
    if (sub === "list") {
      const result = await rpc(config, "plugins.list");
      if (config.json) {
        printJson(result);
        return;
      }
      if (!result.length) console.log("No plugins are installed.");
      for (const plugin of result) {
        console.log(`${plugin.id} ${plugin.version} [${plugin.source}] ${plugin.name}${plugin.loaded ? "" : " (not loaded)"}`);
      }
      return;
    }
    if (sub === "inspect") {
      const target = rest[1];
      if (!target) throw new Error("plugins inspect requires an id or path");
      const isPath = target.includes("/") || target.includes("\\") || existsSync(target);
      const result = await rpc(
        config,
        "plugins.inspect",
        isPath ? { path: resolve(target) } : { id: target },
      );
      printJson(result);
      return;
    }
    if (sub === "reload") {
      const result = await rpc(config, "plugins.reload");
      if (config.json) printJson(result);
      else console.log(`Reloaded ${result.plugins?.length ?? 0} plugin(s): ${(result.plugins ?? []).join(", ")}`);
      return;
    }
    if (sub === "enable" || sub === "disable") {
      const id = rest[1];
      if (!id) throw new Error(`plugins ${sub} requires a plugin id`);
      const result = await rpc(config, "plugins.setEnabled", { id, enabled: sub === "enable" });
      if (config.json) printJson(result);
      else console.log(`Plugin ${result.id}: ${result.enabled ? "enabled" : "disabled"}`);
      return;
    }
    throw new Error(`Unknown plugins subcommand: ${sub}`);
  }
  if (command === "logs") {
    const result = await rpc(config, "logs.read", {});
    if (config.json) printJson(result);
    else process.stdout.write(result.text || "(no build log output)\n");
    return;
  }
  if (command === "settings") {
    const result = await rpc(config, "settings.read", {});
    printJson(result);
    return;
  }
  throw new Error(`Unknown command: ${command}`);
}

async function main() {
  try {
    const { flags, positionals } = parseArgs(process.argv.slice(2));
    if (flags.help || positionals[0] === "help" || positionals.length === 0) {
      process.stdout.write(usage());
      return;
    }
    const config = await configFrom(flags);
    await run(config, positionals, flags);
  } catch (error) {
    console.error(`koine-dev: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

main();
