<p align="center">
  <img src="docs/images/koine-icon.svg" width="92" alt="Koine icon">
</p>

<h1 align="center">Koine</h1>

<p align="center">
  A modular editor for document source and typeset pages, built on UNIX and KISS ideas.
</p>

<p align="center">
  <strong>English</strong> ·
  <a href="README.zh-CN.md">Chinese (Simplified)</a> ·
  <a href="https://github.com/koine-editor/koine/releases">Releases</a> ·
  <a href="https://github.com/koine-editor/koine-plugins">Plugins</a> ·
  <a href="https://github.com/koine-editor/koine-themes">Themes</a>
</p>

<p align="center">
  <img alt="License" src="https://img.shields.io/badge/license-BSD--2--Clause-2e3440?style=flat-square">
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Linux%20%7C%20Windows%20%7C%20macOS-5e6272?style=flat-square">
  <img alt="Status" src="https://img.shields.io/badge/status-prototype-eda870?style=flat-square">
  <a href="https://github.com/koine-editor/koine-plugins">
    <img alt="Plugins" src="https://img.shields.io/badge/plugins-koine--plugins-6f42c1?style=flat-square">
  </a>
  <a href="https://github.com/koine-editor/koine-themes">
    <img alt="Themes" src="https://img.shields.io/badge/themes-koine--themes-0f9d9a?style=flat-square">
  </a>
</p>

<p align="center">
  <img src="docs/images/koine-editor.png" width="960" alt="Koine editing a Typst document with the live PDF preview, plugin Insert menu and Build toolbar">
</p>

## Get Koine

Test builds are published on [GitHub Releases](https://github.com/koine-editor/koine/releases)
on the unstable channel. The latest test release is `v0.3.1-unstable`; download
the package for your platform there, or build from source below.

## What Koine is

Koine is a free and open-source modular editor for LaTeX, Typst, Roff, BibTeX,
AsciiDoc and other document formats. It is built with Tauri 2, a Rust backend
and a TypeScript WebView frontend, and released under the
[BSD 2-Clause](LICENSE) license.

The window keeps document source on the left and the typeset page on the right.
Language support is not built into the core: each format is described by a
small Lua plugin, installed as a `.knx` package. The application ships with no
language plugins by default, and the official Typst, TeX, Roff, BibTeX and
AsciiDoc plugins live in the separate
[koine-plugins](https://github.com/koine-editor/koine-plugins) repository.

Koine follows UNIX and KISS ideas: keep the core small, compose clear pieces,
and let plugins and CSS theme packages describe formats and appearances instead
of growing special cases in the editor.

## Interface

<p align="center">
  <img src="docs/images/koine-settings.png" width="900" alt="Appearance settings with interface theme, style, accent color and typography">
</p>

<p align="center">
  <sub>Appearance settings: interface theme and style, accent color, typography and theme package management.</sub>
</p>

| Plugin-defined Insert menu | Table grid picker |
|:---:|:---:|
| <img src="docs/images/koine-insert-menu.png" width="460" alt="Insert menu populated by the active language plugin"> | <img src="docs/images/koine-insert-grid.png" width="460" alt="Table grid picker with rows and columns controls"> |
| The active language plugin declares the Insert menu | Table picker with manual rows and columns |

| Build settings | Keyboard shortcuts |
|:---:|:---:|
| <img src="docs/images/koine-settings-build.png" width="460" alt="Build settings with global defaults and per-plugin overrides"> | <img src="docs/images/koine-settings-keyboard.png" width="460" alt="Searchable keyboard shortcut reference"> |
| Build defaults and per-plugin overrides | Searchable keyboard shortcut reference |

| Editor settings | Language plugins |
|:---:|:---:|
| <img src="docs/images/koine-settings-editor.png" width="460" alt="Editor settings for code font, display options and document themes"> | <img src="docs/images/koine-plugins.png" width="460" alt="Plugin manager with installed language plugins and capabilities"> |
| Editor typography, display options and document themes | Plugin manager |

## Distinctive capabilities

- **Source and page together.** A CodeMirror 6 editor on the left and a
  continuous multi-page PDF.js preview on the right, with page tracking, zoom,
  fit width, reload and a full-screen presentation mode (`F5`).
- **Formats delivered by plugins.** Typst, TeX/LaTeX, Roff, BibTeX and AsciiDoc
  support comes from `.knx` Lua plugins with syntax highlighting, outline
  rules, completions, format hooks and build commands.
- **Continuous mode and SyncTeX.** Plugins can declare a `watch = true`
  command; dirty documents auto-save so the watcher rebuilds and the preview
  refreshes when the artifact changes. Forward and inverse SyncTeX are gated by
  a plugin capability.
- **Writing tools.** Outline, a 340+ symbol grid with search and recent
  symbols, format toolbar, plugin-supplied completions, and structured build
  diagnostics with click-to-jump.
- **Multiple documents.** Document tabs, a Setzer-style switcher, explicit root
  selection or magic `% !TEX root = ...`, recent files and per-file language
  overrides.
- **Interface and document themes.** Appearance is split into two independent
  axes. Interface themes style the shell, dialogs, icons and fonts; document
  themes style the source editor. Interface themes are imported as `.kns`
  packages in Settings -> Appearance -> Interface style; a package declares its
  kind in `manifest.toml` and is rejected by the wrong import location. The
  bundled defaults are the Koine interface theme and the LaTeX Code document
  theme.
- **Native platform integration.** Self-drawn frameless window chrome on Linux
  and Windows, native overlay titlebar on macOS, native file dialogs, and
  keyboard-operable self-drawn dropdowns.
- **Built-in updates.** The updater checks GitHub releases on stable or
  unstable channels, verifies SHA-256, and installs AppImage, deb/rpm, Windows
  portable/installer or macOS `.app` packages.
- **Download proxy rules.** Settings -> Network accepts line-based URL rewrite
  rules (literal prefix or `/pattern/flags`) for app update and plugin download
  requests, useful with a GitHub mirror. Original URLs are checked first and
  rewritten URLs must stay HTTPS or loopback HTTP.
- **Bilingual interface.** English and Simplified Chinese UI strings live in
  `app/src/locales/*.json`; source files stay ASCII-only.

## Themes and plugins

**Themes** are `.kns` ZIP packages with a root `manifest.toml` that declares
exactly one kind: `interface`, `document` or `language`. Interface themes
replace the application shell; document themes replace the source editor's
colors, syntax palette, gutter and typography. Official themes include Koine, Carbon
(default interface), Adwaita, macOS, Windows 11 and LaTeX Code (document). See
[koine-themes](https://github.com/koine-editor/koine-themes) and the
[`.kns` package specification](https://github.com/koine-editor/koine-themes/blob/main/docs/theme-package.md).

**Plugins** are `.knx` packages containing `plugin.toml` and a sandboxed
`main.lua`. Manifests declare capabilities (`build`, `settings.own`,
`language`, `synctex`), per-plugin settings, outline rules, completions, icons
and an optional update manifest. Packages can be signed with Ed25519 and are
verified against a trust-on-first-use key store. See
[koine-plugins](https://github.com/koine-editor/koine-plugins) and the
[plugin documentation](https://github.com/koine-editor/koine-plugins/blob/main/docs/plugins.md).

## The Koine ecosystem

| Repository | Contents |
|---|---|
| [koine](https://github.com/koine-editor/koine) | Desktop application: Tauri 2 shell, Rust backend and TypeScript UI |
| [koine-plugins](https://github.com/koine-editor/koine-plugins) | Official Typst, TeX, Roff, BibTeX and AsciiDoc plugins |
| [koine-themes](https://github.com/koine-editor/koine-themes) | Official interface and document themes, and the `.kns` specification |

## Build from source

Requirements: Rust, Node.js, and on Linux WebKitGTK 4.1 development packages
(GTK4 is used for the native dialog helper). Windows uses WebView2 and macOS
uses the system WebView.

```sh
cd app
npm install
npm run tauri dev
```

The development launcher at the repository root wraps the local Podman
`tauri-dev` setup and can open a visible, detached or headless window:

```sh
tools/openwindow.sh                     # foreground visible window
tools/openwindow.sh -d                  # detached; --stop closes it
tools/openwindow.sh --headless          # Xvfb :99 inside the container
tools/openwindow.sh --no-build -- samples/typst/hello.typ
```

During development, Koine discovers plugins from `KOINE_PLUGINS_DIR`,
`plugins/`, the workspace sibling `../plugins/plugins`, or a legacy `../koine-plugins/plugins`. Release builds
ship with no plugins and no third-party themes; import packages from Settings.

Builds come from language plugins. A project-level `koine.toml` in the file's
directory or any parent can override the build (precedence: manually chosen
language plugin > `koine.toml` > extension-matched plugin):

```toml
id = "my-doc"
cmd = ["typst", "compile", "--root", "{dir}", "{file}", "{dir}/{stem}.pdf"]
artifact = "{dir}/{stem}.pdf"
# log = "{dir}/{stem}.log"
# stdout = "{out}/{stem}.pdf"
# timeout_secs = 180
# watch = true
# cleanup = ["{dir}/{stem}.aux", "{dir}/{stem}.log"]
```

Placeholders: `{file}` absolute path, `{name}` file name, `{stem}` stem,
`{dir}` directory, `{out}` output directory (`<dir>/.koine`).

Official PDF plugins write `<stem>.pdf` next to the source file by default.
The TeX plugin deletes auxiliary files after each build; toggle **Delete temporary
files** in its plugin settings to keep them (the SyncTeX file is kept either way).
`{out}` remains available for auxiliary or preview output.

## Updates

Release manifests use schema 2 and are generated with
`tools/make-update-manifest.py`; each release serves a `latest.json` asset with
stable and unstable channels. Downloads are capped at 256 MiB, checked against
SHA-256, and applied after the app exits. Development builds show the source
update command instead of installing. For local testing, development builds
accept `KOINE_UPDATE_INDEX_URL`, `KOINE_UPDATE_PREFIX`,
`KOINE_UPDATE_RELEASE_PAGE` and `KOINE_PACKAGE_KIND` environment overrides.

## Contributing

Issues and pull requests are welcome. Please keep source files and comments
ASCII-only, add UI strings to both locale files with `t("key")` or
`data-i18n="key"`, and verify changes in the running application.

## License

Koine is released under the [BSD 2-Clause License](LICENSE). Third-party
components, fonts, icons and other assets keep their own licenses; the
in-application About page lists the bundled credits.

## Other support

This project recognizes and supports the [LINUX DO community](https://linux.do/).

Thanks to LINUX DO for giving developers a place to share technical knowledge and open-source work.
