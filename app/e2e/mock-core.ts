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
  api: "v1.4",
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
  apiSupported: true,
  hostApi: "v1.4",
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
  hooks: { build: true, format: false, symbols: true, insert: true },
  outline: [{ pattern: "^=+\\s+(.+)$", level: 0, title_group: 1 }],
  related: [{ pattern: "^@include\\s+(\\S+)", target_group: 1, extension: "demo" }],
  settings: [
    {
      key: "mode",
      kind: "toggle",
      label: "Use custom mode",
      help: "Master toggle",
      placeholder: null,
      group: "General",
      disabledWhen: [],
      accept: [],
      optionLabels: [],
      secret: false,
      multiline: false,
      options: [],
      min: null,
      max: null,
      step: null,
      unit: "",
      default: false,
      value: false,
    },
    {
      key: "detail",
      kind: "text",
      label: "Detail text",
      help: "Disabled when custom mode is off",
      placeholder: null,
      group: "Options",
      disabledWhen: [{ key: "mode", equals: false }],
      accept: [],
      optionLabels: [],
      secret: false,
      multiline: false,
      options: [],
      min: null,
      max: null,
      step: null,
      unit: "",
      default: "hello",
      value: "hello",
    },
    {
      key: "macro_dir",
      kind: "directory",
      label: "Macro folder",
      help: "Imported files",
      placeholder: null,
      group: "Options",
      disabledWhen: [],
      accept: ["sty"],
      optionLabels: [],
      secret: false,
      multiline: false,
      options: [],
      min: null,
      max: null,
      step: null,
      unit: "",
      default: "",
      value: "/tmp/koine/macros/demo",
    },
    {
      key: "executable",
      kind: "file",
      label: "Executable",
      help: "Path to the tool binary",
      placeholder: "/path/to/demo",
      group: "Options",
      disabledWhen: [],
      accept: [],
      optionLabels: [],
      secret: false,
      multiline: false,
      options: [],
      min: null,
      max: null,
      step: null,
      unit: "",
      default: "",
      value: "/opt/demo",
    },
  ],
  completion: [
    { label: "alpha", insert: "@alpha{}", detail: "Alpha command" },
    { label: "alphabet", insert: "@alphabet", detail: "Alphabet command" },
    { label: "beta", insert: "@beta", detail: "Beta command" },
  ],
  icon: null,
  updateManifest: null,
};

const iconSvg =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAzMiAzMiI+PHJlY3Qgd2lkdGg9IjMyIiBoZWlnaHQ9IjMyIiBmaWxsPSIjMzMzIi8+PC9zdmc+";

const catalogPlugin = (id: string, name: string, ext: string, tools: unknown[]) => ({
  id,
  name,
  version: "0.1.0",
  api: "v1.0",
  description: { en: `${name} documents`, zh: `${name} \u6587\u6863` },
  extensions: [ext],
  icon: iconSvg,
  tools,
  docs: "https://koine-editor.github.io/",
  url: `https://example.com/${id}-0.1.0.knx`,
  sha256: "a".repeat(64),
  file: `${id}-0.1.0.knx`,
  size: 1234,
  keyId: "e2e-key",
});

const guides = {
  en: {
    linux: [
      { title: "Install", description: "Run the package manager command.", code: "sudo apt install demo" },
      { title: "Verify", description: "Check the version.", code: "demo --version" },
    ],
    macos: [{ title: "Install", description: "Use Homebrew.", code: "brew install demo" }],
    windows: [{ title: "Install", description: "Use Winget.", code: "winget install Demo" }],
  },
  zh: {
    linux: [{ title: "\u5b89\u88c5", description: "\u8fd0\u884c\u5b89\u88c5\u547d\u4ee4\u3002", code: "sudo apt install demo" }],
    macos: [{ title: "\u5b89\u88c5", description: "\u4f7f\u7528 Homebrew\u3002", code: "brew install demo" }],
    windows: [{ title: "\u5b89\u88c5", description: "\u4f7f\u7528 Winget\u3002", code: "winget install Demo" }],
  },
};

const catalog = [
  catalogPlugin("alpha", "Alpha", "alpha", [
    {
      id: "tool",
      label: "demo",
      commands: ["koine-present-tool"],
      description: { en: "Present demo tool", zh: "\u5df2\u5b58\u5728\u7684\u6f14\u793a\u5de5\u5177" },
      guides,
    },
    {
      id: "missing",
      label: "demo-missing",
      commands: ["koine-missing-tool"],
      description: { en: "Missing demo tool", zh: "\u7f3a\u5931\u7684\u6f14\u793a\u5de5\u5177" },
      guides,
    },
  ]),
  catalogPlugin("beta", "Beta", "beta", [
    {
      id: "tool",
      label: "beta-tool",
      commands: ["koine-beta-tool"],
      description: { en: "Beta tool", zh: "Beta \u5de5\u5177" },
      guides,
    },
  ]),
];

let devBridgeStatus = {
  running: false,
  port: 17331,
  whitelist: ["127.0.0.1", "::1"],
  sessions: 0,
  passwordSet: false,
  developerMode: false,
};

const panelState = { messages: [] as { from: string; text: string }[], pending: false };

function panelBlocks() {
  const blocks: unknown[] = [];
  if (panelState.messages.length === 0) {
    blocks.push({ kind: "hero", title: "Panel ready", subtitle: "Plugin chat panel" });
  }
  for (const message of panelState.messages) {
    blocks.push({ kind: "message", from: message.from, text: message.text, copy: true });
  }
  if (panelState.pending) {
    blocks.push({ kind: "diff", title: "Proposed changes", lines: [{ op: "-", text: "old" }, { op: "+", text: "new" }] });
    blocks.push({
      kind: "buttons",
      items: [
        { label: "Apply changes", command: "apply_patch", style: "primary" },
        { label: "Discard changes", command: "discard_patch", style: "danger" },
        { label: "Preview in editor", command: "review_patch" },
      ],
    });
  }
  blocks.push({
    kind: "input",
    multiline: true,
    placeholder: "Type a message",
    submitLabel: "Send",
    hint: "Ctrl+Enter to send / Enter for a new line",
    command: "send",
    chips: [{ label: "Preset", command: "preset" }],
  });
  return blocks;
}

const fileText = "% e2e comment\n= Demo Heading\n\n@alpha 42\n@include extra\n";

export async function invoke(cmd: string, args?: InvokeArgs): Promise<unknown> {
  calls.push([cmd, args]);
  switch (cmd) {
    case "app_version":
      return "0.1.0-e2e";
    case "plugins_list":
      return [plugin];
    case "plugin_set_setting": {
      const setting = plugin.settings.find((item: { key: string }) => item.key === args?.key);
      if (setting) (setting as { value: unknown }).value = args?.value;
      return plugin;
    }
    case "plugin_macro_open":
    case "plugin_macro_import":
      return args?.files ?? null;
    case "ui_themes_list":
      return [];
    case "trusted_keys":
      return [];
    case "initial_file":
      return "/e2e/demo.demo";
    case "plugin_panels_list":
      return [
        {
          pluginId: "demo",
          pluginName: "Demo",
          panelId: "chat",
          title: "Demo AI",
          icon: null,
        },
        {
          pluginId: "tools",
          pluginName: "Tools",
          panelId: "info",
          title: "Tools",
          icon: null,
        },
      ];
    case "plugin_panel_render":
      if (args?.panelId === "info") {
        return [
          { kind: "hero", title: "Tools", subtitle: "Feature plugin panel shared in the same sidebar" },
          {
            kind: "fields",
            items: [
              { label: "Document", value: "/e2e/demo.demo" },
              { label: "Lines", value: "12" },
            ],
          },
          { kind: "separator" },
          { kind: "heading", text: "Options" },
          {
            kind: "list",
            items: [{ title: "notes.txt", subtitle: "Workspace file", badge: "txt" }],
          },
          { kind: "empty", text: "No warnings" },
        ];
      }
      return panelBlocks();
    case "plugin_panel_command": {
      const command = String(args?.command ?? "");
      const extra = (args?.args && typeof args.args === "object" ? args.args : {}) as Record<string, unknown>;
      if (command === "send") {
        const text = String(extra.text ?? "");
        panelState.messages.push({ from: "user", text });
        if (text.includes("change")) {
          panelState.pending = true;
          panelState.messages.push({ from: "ai", text: "Prepared changes." });
        } else {
          panelState.messages.push({ from: "ai", text: `Echo: **${text}**` });
        }
      } else if (command === "preset") {
        panelState.messages.push({ from: "user", text: "Use preset" });
        panelState.messages.push({ from: "ai", text: "Preset reply" });
      } else if (command === "apply_patch") {
        panelState.pending = false;
        panelState.messages.push({ from: "ai", text: "Applied." });
      } else if (command === "discard_patch") {
        panelState.pending = false;
        panelState.messages.push({ from: "ai", text: "Discarded." });
      } else if (command === "review_patch") {
        const emit = (
          window as unknown as { __KOINE_E2E_EMIT__?: (event: string, payload: unknown) => void }
        ).__KOINE_E2E_EMIT__;
        emit?.("plugin-review-open", {
          pluginId: String(args?.pluginId ?? "demo"),
          title: "Change preview",
          text: "% e2e comment\n= Demo Heading\n\n@alpha 42 changed\n",
          diff: [
            { op: "-", text: "@alpha 42" },
            { op: "+", text: "@alpha 42 changed" },
          ],
          accept: { label: "Apply changes", command: "apply_patch" },
          reject: { label: "Discard changes", command: "discard_patch" },
        });
      }
      return { ok: true };
    }
    case "plugin_symbols":
      return {
        groups: [
          {
            id: "greek",
            label: "Greek Letters",
            items: [
              { id: "greek.alpha", label: "\u03b1", insert: "@alpha ", hint: "@alpha", template: false },
              { id: "greek.section", label: "H", insert: "@section{}", hint: "@section", template: true },
            ],
          },
        ],
      };
    case "plugin_insert_menu":
      return {
        groups: [
          {
            label: "Demo insert",
            items: [
              { id: "alpha", label: "Alpha block", hint: "@alpha", glyph: "A", picker: null },
              {
                id: "grid",
                label: "Demo table",
                hint: "table",
                glyph: "T",
                picker: { kind: "grid", minRows: 1, maxRows: 3, minCols: 1, maxCols: 3 },
              },
            ],
          },
        ],
      };
    case "plugin_insert_action": {
      const params = (args?.params && typeof args.params === "object" ? args.params : {}) as Record<string, unknown>;
      if (args?.itemId === "alpha") return "@alpha{{selection}${1}}";
      if (args?.itemId === "grid") {
        return "@table:" + String(params.cols ?? 1) + "x" + String(params.rows ?? 1) + "(${1})";
      }
      return null;
    }
    case "dev_bridge_status":
      return { ...devBridgeStatus };
    case "dev_bridge_set_developer_mode": {
      devBridgeStatus = { ...devBridgeStatus, developerMode: Boolean(args?.enabled) };
      if (!args?.enabled) devBridgeStatus = { ...devBridgeStatus, running: false, sessions: 0 };
      return { ...devBridgeStatus };
    }
    case "dev_bridge_enable": {
      if (!devBridgeStatus.developerMode) throw new Error("Developer mode must be enabled");
      if (!args?.password && !devBridgeStatus.passwordSet) {
        throw new Error("Developer bridge password must contain at least 8 characters");
      }
      devBridgeStatus = {
        ...devBridgeStatus,
        running: true,
        passwordSet: true,
        port: Number(args?.port ?? 17331),
        whitelist: Array.isArray(args?.whitelist) ? (args.whitelist as string[]) : devBridgeStatus.whitelist,
      };
      return { ...devBridgeStatus };
    }
    case "dev_bridge_disable":
      devBridgeStatus = { ...devBridgeStatus, running: false, sessions: 0 };
      return { ...devBridgeStatus };
    case "dev_bridge_revoke":
      devBridgeStatus = { ...devBridgeStatus, sessions: 0 };
      return { ...devBridgeStatus };
    case "dev_bridge_respond":
      return true;
    case "document_themes_list":
      return [{ id: "demo-doc", name: "Demo Doc" }];
    case "document_theme_read":
      return args?.id === "demo-doc"
        ? ':root[data-document-style="demo-doc"] { --doc-editor-bg: #123456; --doc-editor-fg: #eeeeee; }'
        : "";
    case "document_theme_import":
      return { id: "demo-doc", name: "Demo Doc" };
    case "document_theme_remove":
    case "document_themes_open_folder":
      return null;
    case "plugin_catalog":
      if ((window as unknown as { __KOINE_E2E_CATALOG_FAIL__?: boolean }).__KOINE_E2E_CATALOG_FAIL__) {
        throw new Error("catalog offline");
      }
      return catalog;
    case "probe_tools": {
      const commands = Array.isArray(args?.commands) ? (args.commands as string[]) : [];
      return commands.map((command) =>
        command === "koine-present-tool"
          ? { command, found: true, version: "1.2.3" }
          : { command, found: false, version: "" },
      );
    }
    case "plugin_catalog_install": {
      const entry = catalog.find((plugin) => plugin.id === args?.id) ?? catalog[0];
      return {
        id: entry.id,
        name: entry.name,
        version: entry.version,
        api: entry.api,
        description: entry.name,
        authors: ["Koine"],
        license: "BSD-2-Clause",
        source: "user",
        removable: true,
        enabled: true,
        loaded: true,
        loadError: null,
        signature: "verified",
        keyId: entry.keyId,
        trusted: Boolean(args?.trust),
        apiSupported: true,
        hostApi: "v1.4",
        extensions: entry.extensions,
        syntax: null,
        capabilities: ["language"],
        hooks: { build: false, format: false, symbols: false, insert: false },
        outline: [],
        related: [],
        settings: [],
        completion: [],
        icon: null,
        updateManifest: null,
      };
    }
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
