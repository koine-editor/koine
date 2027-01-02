<p align="center">
  <img src="docs/images/koine-icon.svg" width="92" alt="Koine 图标">
</p>

<h1 align="center">Koine</h1>

<p align="center">
  一个遵循 UNIX 与 KISS 理念、面向文档源码与排版页面的模块化编辑器。
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="https://github.com/koine-editor/koine/releases">下载</a> ·
  <a href="https://github.com/koine-editor/koine-plugins">插件</a> ·
  <a href="https://github.com/koine-editor/koine-themes">主题</a>
</p>

<p align="center">
  <img alt="许可证" src="https://img.shields.io/badge/license-BSD--2--Clause-2e3440?style=flat-square">
  <img alt="平台" src="https://img.shields.io/badge/platforms-Linux%20%7C%20Windows%20%7C%20macOS-5e6272?style=flat-square">
  <img alt="状态" src="https://img.shields.io/badge/status-prototype-eda870?style=flat-square">
  <a href="https://github.com/koine-editor/koine-plugins">
    <img alt="插件" src="https://img.shields.io/badge/plugins-koine--plugins-6f42c1?style=flat-square">
  </a>
  <a href="https://github.com/koine-editor/koine-themes">
    <img alt="主题" src="https://img.shields.io/badge/themes-koine--themes-0f9d9a?style=flat-square">
  </a>
</p>

<p align="center">
  <img src="docs/images/koine-editor.png" width="960" alt="在 Koine 中编辑 Typst 文档，右侧显示实时 PDF 预览，并带有插件插入菜单与构建工具栏">
</p>

## 获取 Koine

测试版本通过 [GitHub Releases](https://github.com/koine-editor/koine/releases)
的 unstable 通道发布，当前最新测试版本为 `v0.3.1-unstable`。可在发布页下载
对应平台安装包，或按下面的步骤从源码构建。

## Koine 是什么

Koine 是一个自由、开源、模块化的编辑器，面向 LaTeX、Typst、Roff、BibTeX、
AsciiDoc 以及其他文档格式。它使用 Tauri 2、Rust 后端和 TypeScript WebView
前端构建，采用 [BSD 2-Clause](LICENSE) 许可证。

窗口左侧保留文档源码，右侧显示排版结果。语言支持不内置在核心里：每一种格式
都由一个小型 Lua 插件描述，以 `.knx` 包的形式安装。应用默认不附带任何语言
插件；官方的 Typst、TeX、Roff、BibTeX 和 AsciiDoc 插件位于独立的
[koine-plugins](https://github.com/koine-editor/koine-plugins) 仓库。

Koine 遵循 UNIX 与 KISS 理念：保持核心小巧，把清晰的部分组合起来，让插件和
CSS 主题包来描述格式与外观，而不是在编辑器里不断增加特例。

## 界面

<p align="center">
  <img src="docs/images/koine-settings.png" width="900" alt="外观设置：界面主题与风格、强调色和界面字体">
</p>

<p align="center">
  <sub>外观设置：界面主题与风格、强调色、字体排版与主题包管理。</sub>
</p>

| 插件声明的插入菜单 | 表格网格选择器 |
|:---:|:---:|
| <img src="docs/images/koine-insert-menu.png" width="460" alt="由当前语言插件提供的插入菜单"> | <img src="docs/images/koine-insert-grid.png" width="460" alt="带行列输入框的表格网格选择器"> |
| 插入菜单由当前语言插件声明 | 支持手动输入行列数的表格选择器 |

| 构建设置 | 快捷键参考 |
|:---:|:---:|
| <img src="docs/images/koine-settings-build.png" width="460" alt="包含全局默认值与逐插件覆盖的构建设置"> | <img src="docs/images/koine-settings-keyboard.png" width="460" alt="可搜索的快捷键参考表"> |
| 构建默认值与逐插件覆盖 | 可搜索的快捷键参考 |

| 编辑器设置 | 语言插件 |
|:---:|:---:|
| <img src="docs/images/koine-settings-editor.png" width="460" alt="编辑器代码字体、显示选项与文档主题设置"> | <img src="docs/images/koine-plugins.png" width="460" alt="显示已安装语言插件与能力标签的插件管理器"> |
| 编辑器字体、显示选项与文档主题 | 插件管理器 |

## 独特能力

- **源码与页面并排。** 左侧是 CodeMirror 6 编辑器，右侧是连续多页的 PDF.js
  预览；支持页码跟踪、缩放、适应宽度、重新加载以及全屏演示模式（`F5`）。
- **格式由插件提供。** Typst、TeX/LaTeX、Roff、BibTeX 与 AsciiDoc 支持来自
  `.knx` Lua 插件，包含语法高亮、大纲规则、补全、格式工具栏动作和构建命令。
- **连续模式与 SyncTeX。** 插件可以声明 `watch = true` 的命令；有改动的文档
  会自动保存，让监听进程重新构建，并在产物变化时自动刷新预览。正向与反向
  SyncTeX 由插件能力声明控制是否启用。
- **写作工具。** 大纲、带搜索与最近使用记录的 340+ 符号面板、格式工具栏、
  插件提供的补全，以及可点击跳转的结构化构建诊断。
- **多文档。** 文档标签页、类似 Setzer 的文档切换器、显式根文档或魔法注释
  `% !TEX root = ...`、最近打开文件以及逐文件语言覆盖。
- **界面主题与文档主题。** 外观拆分为两条独立轴线：界面主题控制外壳、对话框、
  图标与字体；文档主题控制源码编辑区的配色、语法色板、行号栏与字体排版。
  界面主题在 设置 -> 外观 -> 界面风格 中以 `.kns` 主题包导入；主题包在
  `manifest.toml` 中声明类型，若从错误的导入入口导入会被拒绝。随包默认提供
  Carbon 界面主题与 LaTeX Code 文档主题。
- **原生平台体验。** Linux 与 Windows 使用自绘无边框窗口，macOS 使用原生
  覆盖式标题栏；使用原生文件对话框，以及可用键盘操作的自绘下拉框。
- **内置更新。** 更新器检查 GitHub Releases 的稳定或不稳定通道，校验
  SHA-256，并为 AppImage、deb/rpm、Windows 便携版/安装版或 macOS `.app`
  执行安装。
- **下载代理规则。** 设置 -> 网络支持按行配置 URL 重写规则（文字前缀或
  `/模式/标志`），用于应用更新与插件下载请求，可配合 GitHub 镜像使用。
  原始地址会先经过校验，替换后的地址仍必须是 HTTPS 或本机回环 HTTP。
- **双语界面。** 英文与简体中文界面文案位于 `app/src/locales/*.json`；源码
  文件保持仅使用 ASCII 字符。

## 主题与插件

**主题**是 `.kns` ZIP 包，根目录的 `manifest.toml` 必须声明唯一的类型：
`interface`、`document` 或 `language`。界面主题替换应用程序外壳；文档主题替换
源码编辑区的颜色、语法色板、行号栏和排版。官方主题包括 Carbon（默认界面）、
Adwaita、macOS、Windows 11 以及 LaTeX Code（文档主题）。详见
[koine-themes](https://github.com/koine-editor/koine-themes) 与
[`.kns` 包规范](https://github.com/koine-editor/koine-themes/blob/main/docs/theme-package.md)。

**插件**是 `.knx` 包，其中包含 `plugin.toml` 和运行在沙箱中的 `main.lua`。
清单可以声明能力（`build`、`settings.own`、`language`、`synctex`）、插件
设置、大纲规则、补全、图标以及可选的更新清单。包可以使用 Ed25519 签名，并通过
首次使用即信任（TOFU）的密钥库进行校验。详见
[koine-plugins](https://github.com/koine-editor/koine-plugins) 与
[插件文档](https://github.com/koine-editor/koine-plugins/blob/main/docs/plugins.md)。

## Koine 生态

| 仓库 | 内容 |
|---|---|
| [koine](https://github.com/koine-editor/koine) | 桌面应用：Tauri 2 外壳、Rust 后端与 TypeScript 界面 |
| [koine-plugins](https://github.com/koine-editor/koine-plugins) | 官方 Typst、TeX、Roff、BibTeX 与 AsciiDoc 插件 |
| [koine-themes](https://github.com/koine-editor/koine-themes) | 官方界面与文档主题，以及 `.kns` 格式规范 |

## 从源码构建

需要 Rust、Node.js；在 Linux 上还需要 WebKitGTK 4.1 开发包（原生对话框辅助程序
使用 GTK4）。Windows 使用 WebView2，macOS 使用系统 WebView。

```sh
cd app
npm install
npm run tauri dev
```

仓库根目录的开发启动脚本封装了本地的 Podman `tauri-dev` 环境，可以打开可见、
后台或无声窗口：

```sh
tools/openwindow.sh                     # 前台可见窗口
tools/openwindow.sh -d                  # 后台运行；--stop 关闭
tools/openwindow.sh --headless          # 在容器内使用 Xvfb :99
tools/openwindow.sh --no-build -- samples/typst/hello.typ
```

开发期间，Koine 会从 `KOINE_PLUGINS_DIR`、`plugins/` 或相邻签出的
`../plugins/plugins` 发现插件。发布版本不附带插件和第三方主题；请在
设置页面导入主题包或插件包。

构建来自语言插件。文档所在目录或其任意上级目录中的 `koine.toml` 可以覆盖
构建配置（优先级：手动选择的语言插件 > `koine.toml` > 按扩展名匹配的插件）：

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

占位符：`{file}` 绝对路径，`{name}` 文件名，`{stem}` 不含扩展名的文件名，
`{dir}` 所在目录，`{out}` 输出目录（`<dir>/.koine`）。

官方 PDF 插件默认把 `<stem>.pdf` 写到源文件同目录。TeX 插件默认在每次构建后
删除辅助临时文件；可在其插件设置中关闭“删除临时文件”以保留它们
（SyncTeX 文件始终保留）。`{out}` 仍可用于辅助或预览输出。

## 更新

发布清单使用 schema 2，由 `tools/make-update-manifest.py` 生成；每次发布提供
一个 `latest.json` 资源，包含稳定与不稳定通道。下载大小上限为 256 MiB，
会校验 SHA-256，并在应用退出后应用更新。开发构建只显示源码更新命令，不执行
安装。本地测试时，开发构建支持以下环境变量覆盖：
`KOINE_UPDATE_INDEX_URL`、`KOINE_UPDATE_PREFIX`、
`KOINE_UPDATE_RELEASE_PAGE` 和 `KOINE_PACKAGE_KIND`。

## 参与贡献

欢迎提交 Issue 和 Pull Request。请保持源码文件与注释仅使用 ASCII 字符，
把界面文案同时添加到两个语言文件并通过 `t("key")` 或 `data-i18n="key"`
使用，并在运行中的应用里验证改动。

## 许可证

Koine 采用 [BSD 2-Clause 许可证](LICENSE)。第三方组件、字体、图标及其他资源
保留各自许可证；应用内“关于”页面列出了随包附带的致谢信息。

## 其他支持

本项目认可并支持 [LINUX DO 社区](https://linux.do/)。

感谢 LINUX DO 为开发者提供分享技术知识与开源工作的平台。
