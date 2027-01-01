# Koine

BSD-2-Clause. A UNIX-philosophy modular editor for LaTeX, Typst, Roff and other document formats: source on the left, PDF on the right, and language support delivered by plugins.

This is a runnable prototype. Language support comes entirely from `.knx` Lua plugins; the official Typst / TeX / Roff / BibTeX / AsciiDoc plugins live in the separate repository [koine-editor/koine-plugins](https://github.com/koine-editor/koine-plugins). Release builds ship with no bundled plugins.

## Features

- Tauri 2 + Rust backend; Vite + TypeScript WebView frontend
- Layout inspired by Setzer and TeXShop (design only, no code reused): header, format toolbar, left outline/symbols/stats sidebar, right PDF preview
- CodeMirror 6 editor on the left, continuous multi-page PDF.js preview on the right (pages stacked top to bottom with scroll-tracked current page)
- Default editor theme "LaTeX Code": CSS-variable document theme styled after the LaTeX code block (warm paper background, ink syntax colors) with the bundled CMU Typewriter font; editor colors are themeable via document CSS instead of a built-in palette picker
- Syntax highlighting: Typst (Lezer parser with completion/folding/indent), TeX/LaTeX (`stex` legacy mode), Roff (legacy `troff` mode), BibTeX and AsciiDoc (custom stream modes)
- Plugin-supplied completion definitions (`completion = "completions.toml"` in the manifest) feed the CodeMirror completion popup
- Outline extraction driven by plugin manifest rules (`=` for Typst, `\section` for TeX, `.SH` for Roff, `@entry` for BibTeX, `=` for AsciiDoc, ...), click to jump
- Format toolbar: heading, bold, italic, code, math, list, link; insertion behavior comes from plugin `language` hooks
- PDF preview toolbar: page navigation, page input, zoom, fit width, reload, forward SyncTeX search (`Ctrl+click` on a PDF page for inverse search); shown only for plugins declaring the `synctex` capability
- Build diagnostics: streaming output, cancellable process groups, timeout, LaTeX `.log` diagnostics (errors/warnings/badbox) with click-to-jump and raw log toggle
- Built-in updates: Settings -> About -> Software Update checks the official GitHub releases (stable / unstable channel), verifies the downloaded package against the manifest SHA-256 and installs it for the current packaging (AppImage replace, deb/rpm via system installer, portable/installer on Windows, .app bundle on macOS, or a source update command for development builds); release manifest schema 2 can be generated with `tools/make-update-manifest.py`
- Continuous mode: plugins can set `watch = true` (for example Typst `typst watch`); the watch process streams output, dirty documents auto-save after a short debounce so the watcher rebuilds, stops on document switch/cancel, and a generic artifact watcher refreshes the preview automatically when the output file changes
- Multi-document tabs with a Setzer-style document switcher dropdown, root document selection (`Set one Document as Root` / magic `% !TEX root = ...`), and recent files in the Open menu
- Stats tab and status bar: line/word/character counts, cursor position, build state
- Edit / Split / Preview view modes; `F2` toggles sidebar, `F3` opens symbols
- Draggable splitters: sidebar|editor, editor|preview, workspace|build panel (keyboard arrows when focused, double-click reset, persisted)
- Settings (gear icon): sidebar navigation, search across pages, grouped cards
  - Appearance: theme, UI language, UI font, accent color (presets + custom picker with automatic foreground contrast), UI zoom (50-300%, `Ctrl+=` / `Ctrl+-` / `Ctrl+0`), interface style (bundled Carbon default with IBM Plex Sans SC/Mono, plus import CSS)
  - Interface style CSS: Settings -> Interface style -> Import CSS...; files are copied to `~/.config/koine/themes/ui/<id>.css` (macOS `~/Library/Application Support/koine/themes/ui/`, Windows `%APPDATA%\koine\themes\ui\`); relative `url()` assets are inlined as data URIs at import; editing files in that directory hot-reloads without restart
  - Editor: font, size, line height, tab size, wrap, line numbers, current-line highlight
  - Preview: default PDF zoom, PDF background
  - Build: auto build on save, build timeout, when to show the build panel (always / problems only / never)
  - Plugins: Installed / Updates / Trust tabs
  - Settings persist in `localStorage`
- Plugin system: one Lua plugin per language (`plugin.toml` + `main.lua`, optional `completions.toml` and `icon.svg`); per-plugin Lua state, capability-assembled API (`build`, `settings.own`, `language`), 20M instruction budget and 64 MiB memory cap; no plugins bundled by default
- Plugin icons: manifests can declare `icon = "icon.svg"` (`.svg` / `.png` / `.jpg` / `.webp`, max 512 KiB); shown in plugin cards, settings header, the language dropdown and the language chip
- Per-plugin settings: manifest `[[settings]]` (`text`, `toggle`, `select`, `range`, `number` with `help`, `placeholder`, `secret`, `multiline`, range and unit); the host renders the form in Settings -> Plugins -> Settings and stores values in `~/.config/koine/plugin-settings/<id>.toml`; changes apply live
- Plugin manager: `.knx` ZIP import/export, enable/disable, uninstall; Ed25519 payload-digest signatures, TOFU trust store `~/.config/koine/trusted-keys.toml` (rename/forget), signer continuity; `[update]` update source + `latest.json` with parallel update checks and update-all
- Build lifecycle: plugin `koine.build.define` returns command, artifact, log, stdout and timeout; project-level `koine.toml` still works as an override
- Symbols sidebar (F3): bordered 7-column grid, collapsible sections, search, recent symbols; 340+ symbols across Greek, arrows, math, delimiters, accents, text symbols and templates; insertion uses plugin hooks to emit native syntax (TeX commands, Typst `#sym.*` names / math functions, groff `\[uXXXX]` escapes, AsciiDoc character references)
- Platform window chrome: Linux/Windows frameless self-drawn titlebar and caption buttons (Linux also has 8-edge resize handles); macOS uses native overlay titlebar with traffic lights and adjusts insets for them; fullscreen insets handled automatically
- Native file dialogs: Linux spawns the separate GTK4 helper `koine-gtk4-dialogs` and falls back to XDG Desktop Portal; macOS/Windows use native dialogs via `rfd`
- Self-drawn dropdowns (all selects in settings): keyboard operable, accent highlight
- Presentation mode: preview toolbar or `F5` full-screen PDF slideshow; `Left/Right/Space/PgUp/PgDn/Home/End/Click` navigate, `B` blanks, `Esc` exits and restores page
- Internationalization: UI strings live in `src/locales/*.json`; source files are ASCII-only (Chinese stored as `\uXXXX` escapes)
- Open / Save (`Ctrl/Cmd+S`), Build and preview (`Ctrl/Cmd+B`)
- Custom status-bar language dropdown lists installed language plugins (explicit choice overrides `koine.toml`; follow-extension lets project config win)

## Layout

```
koine/
├── app/                 # Tauri desktop app
│   ├── index.html       # frontend entry
│   ├── src/             # TypeScript / CSS frontend
│   ├── public/          # static assets (SVG icon)
│   ├── src-tauri/       # Rust backend
│   ├── package.json
│   └── vite.config.ts
├── samples/             # example documents
├── tools/               # openwindow.sh (dev helper)
└── README.md
```

The official plugin repository is separate: https://github.com/koine-editor/koine-plugins (`plugins/`, `tools/pack-plugin.py`, `tools/make-latest.py`, `compatibility.json`, `latest.json`, `docs/plugins.md`).

## Running

Requires Rust, Node.js, and on Linux WebKitGTK 4.1 development packages (GTK4 development packages are used to build the dialog helper `app/src-tauri/src/bin/koine-gtk4-dialogs.rs`, built next to the main binary; if missing, the app falls back to XDG Portal).

```sh
cd app
npm install
npm run tauri dev
```

On this machine (the host lacks `pkg-config`/WebKit headers) run inside the `tauri-dev` container:

```sh
podman start tauri-dev
podman exec -w "$PWD/app" tauri-dev bash -lc 'npm run tauri dev'
```

or use the dev launcher from the repository root:

```sh
tools/openwindow.sh              # foreground visible window
tools/openwindow.sh -d           # detached; --stop closes it
tools/openwindow.sh --headless   # Xvfb :99 inside the container
tools/openwindow.sh -d --no-build -- samples/typst/hello.typ
```

During development the app discovers plugins from `KOINE_PLUGINS_DIR`, `plugins/`, or a sibling checkout `../koine-plugins/plugins` (clone https://github.com/koine-editor/koine-plugins next to this repository). Release builds ship without plugins; import `.knx` packages from Settings -> Plugins. Plugin format, tools and API docs: https://github.com/koine-editor/koine-plugins/blob/main/docs/plugins.md

### Choosing a language

By default Koine matches the file extension against enabled language plugins (`.typ` -> Typst, `.tex` -> TeX, `.roff` -> Roff, `.bib` -> BibTeX, `.adoc` -> AsciiDoc, ... as declared by `extensions` in each manifest). The language dropdown at the right of the toolbar lists installed language plugins and remembers manual choices per file; pick "Follow extension" to return to automatic mode. Without a matching plugin it shows "No plugin". An explicit choice wins over project `koine.toml`; in automatic mode `koine.toml` wins over the plugin. A file path can also be passed on launch.

## Updates

Settings -> About -> Software Update checks the latest release of this repository and shows the current version, latest version, installation type, update method and release notes. Stable releases use tag releases without the prerelease flag; unstable releases use prereleases. Each eligible release serves a `latest.json` asset:

```json
{
  "schema": 2,
  "channels": {
    "stable": {
      "version": "0.2.0",
      "release_url": "https://github.com/koine-editor/koine/releases/tag/v0.2.0",
      "notes": "Release notes...",
      "packages": {
        "appimage-x86_64": {
          "url": "https://github.com/koine-editor/koine/releases/download/v0.2.0/Koine_0.2.0_amd64.AppImage",
          "sha256": "<64 hex characters>",
          "file": "Koine_0.2.0_amd64.AppImage"
        }
      }
    },
    "unstable": null
  }
}
```

Package keys are `deb`, `rpm`, `appimage`, `exe`, `exeinstall` or `macapp`, optionally suffixed with `-<arch>`; the host falls back to the plain kind key. Package URLs must start with `https://github.com/koine-editor/koine/releases/download/`. Downloads are capped at 256 MiB, checked against SHA-256, and applied after the app exits (the app restarts automatically). Development builds show the source update command instead of installing.

Generate a manifest for a release:

```sh
python3 tools/make-update-manifest.py --version 0.2.0 --channel stable \
  --package appimage:x86_64=dist/Koine_0.2.0_amd64.AppImage \
  --package deb:x86_64=dist/koine_0.2.0_amd64.deb \
  --notes-file release-notes.md --output latest.json
```

For local testing, development builds accept `KOINE_UPDATE_INDEX_URL`, `KOINE_UPDATE_PREFIX`, `KOINE_UPDATE_RELEASE_PAGE` and `KOINE_PACKAGE_KIND` environment overrides.

## Settings and i18n

Click the gear icon to open settings. UI strings are in `app/src/locales/zh-CN.json` and `app/src/locales/en.json`; add keys to both files and use `t("key")` or `data-i18n="key"`. All source files are ASCII-only.

## Build configuration

Builds come from language plugins: `main.lua` registers `koine.build.define(function(ctx) ... end)` returning command, artifact, log file, stdout and timeout; settings are read with `koine.settings.get(key)` (for example TeX renderer and command, Roff macro package, Typst continuous mode). A project-level `koine.toml` (in the file's directory or any parent) still overrides the build (precedence: manually chosen language plugin > `koine.toml` > extension-matched plugin):

```toml
id = "my-doc"
cmd = ["typst", "compile", "--root", "{dir}", "{file}", "{out}/{stem}.pdf"]
artifact = "{out}/{stem}.pdf"
# optional: log file (parsed into structured diagnostics)
# log = "{out}/{stem}.log"
# optional: redirect stdout to a file (for example groff)
# stdout = "{out}/{stem}.pdf"
# optional: build timeout in seconds (the settings page timeout takes precedence)
# timeout_secs = 180
# optional: persistent watch command (continuous mode)
# watch = true
```

Placeholders: `{file}` absolute path, `{name}` file name, `{stem}` stem, `{dir}` directory, `{out}` output directory (`<dir>/.koine`).

## License

BSD-2-Clause, see `LICENSE`.
