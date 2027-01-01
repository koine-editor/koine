type InvokeArgs = Record<string, unknown> | undefined;

interface E2ECalls {
  calls: [string, InvokeArgs][];
}

const calls: [string, InvokeArgs][] = [];
(window as unknown as E2ECalls & { __KOINE_E2E_CALLS__?: [string, InvokeArgs][] }).__KOINE_E2E_CALLS__ = calls;

const plugin = {
  id: "demo",
  name: "Demo",
  version: "0.1.0",
  api: "v1.0",
  description: "Browser E2E demo plugin",
  authors: ["Koine"],
  license: "BSD-2-Clause",
  source: "dev",
  removable: false,
  enabled: true,
  loaded: true,
  loadError: null,
  signature: "unknown",
  keyId: "e2e-key",
  trusted: false,
  extensions: ["demo"],
  syntax: {
    completionTrigger: "@",
    rules: [
      { pattern: "^%.*$", token: "comment", sol: false },
      { pattern: "^=+\\s+.*$", token: "header", sol: true },
      { pattern: "@[A-Za-z][A-Za-z0-9_-]*", token: "keyword", sol: false },
      { pattern: "\\b[0-9]+\\b", token: "number", sol: false },
    ],
    newline: [{ pattern: "^=+\\s", insert: "= " }],
    indent: [{ pattern: "^[ \\t]*%+[ \\t]*" }],
    environment: [
      {
        begin: "\\\\begin\\{([^{}]+)\\}",
        end: "\\\\end\\{([^{}]+)\\}",
        endPrefix: "\\\\end\\{",
      },
    ],
    pair: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
    ],
    wordChars: "\\@",
    lineComment: "%",
  },
  capabilities: ["language"],
  hooks: { build: false, format: false, symbol: false },
  outline: [{ pattern: "^=+\\s+(.+)$", level: 0, title_group: 1 }],
  settings: [],
  completion: [
    { label: "alpha", insert: "@alpha{}", detail: "Alpha command" },
    { label: "alphabet", insert: "@alphabet", detail: "Alphabet command" },
    { label: "beta", insert: "@beta", detail: "Beta command" },
  ],
  icon: null,
  updateManifest: null,
};

const fileText = "% e2e comment\n= Demo Heading\n\n@alpha 42\n";

export async function invoke(cmd: string, args?: InvokeArgs): Promise<unknown> {
  calls.push([cmd, args]);
  switch (cmd) {
    case "app_version":
      return "0.1.0-e2e";
    case "plugins_list":
      return [plugin];
    case "ui_themes_list":
      return [];
    case "trusted_keys":
      return [];
    case "initial_file":
      return "/e2e/demo.demo";
    case "read_text":
      if (args?.path === "/e2e/preview.html") {
        return "<!doctype html><html><body><h1 id=\"e2e-html\">Man page preview</h1><p><a href=\"https://example.com\">link</a></p></body></html>";
      }
      if (args?.path === "/e2e/preview.txt") {
        return "KOINE(1)\nN\bNA\bAM\bME\bE\nBold: \u001b[1mkoine\u001b[0m\n";
      }
      return fileText;
    case "resolve_previews":
      return [];
    case "watch_previews":
      return null;
    case "build":
      return {
        ok: true,
        code: 0,
        log: "Build log sample\n",
        artifact: null,
        artifact_path: null,
        diagnostics: [
          {
            severity: "warning",
            kind: "warning",
            file: "/e2e/demo.demo",
            line: 2,
            message: "Demo warning",
            raw: "demo.demo:2: warning: Demo warning",
          },
        ],
        cancelled: false,
        timed_out: false,
        watching: false,
        previews: [
          { kind: "html", path: "/e2e/preview.html" },
          { kind: "text", path: "/e2e/preview.txt" },
        ],
      };
    case "resolve_artifact":
      return null;
    case "watch_artifact":
      return null;
    case "dialog_native":
      return null;
    default:
      return null;
  }
}
