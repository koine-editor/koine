# Koine

BSD-2-Clause. 一个 UNIX 哲学的多格式排版编辑器：左源码、右 PDF，构建是数据/可执行模块。

当前是**可启动原型**（语言支持全部由 `.knx` Lua 插件提供；官方 Typst / LaTeX / Roff 插件源码在独立仓库 `koine-editor/koine-plugins`，发布包默认不带任何插件）：

- Tauri 2 + Rust 后端
- 界面参考 Setzer 与 TeXShop 的布局（只借鉴设计，未使用其代码）：顶栏、格式工具栏、左侧结构/日志/统计侧栏、右侧 PDF 预览
- 左侧 CodeMirror 6 编辑源码，右侧 PDF.js 预览
- 语法高亮：Typst 用 Lezer 解析器（含补全、折叠、缩进），LaTeX 用 legacy mode，Roff 用 legacy troff mode
- 章节大纲自动提取（规则由插件清单声明：Typst `=` 标题 / LaTeX `\section` / Roff `.SH` 等），点击跳转
- 格式工具栏：标题、粗体、斜体、代码、数学、列表、链接（由插件 `language` 钩子决定插入内容）
- PDF 预览工具栏：翻页、页码输入、缩放、适应宽度、重新加载
- 日志标签页：解析构建诊断（file:line: message / Typst 诊断），错误计数，可点击跳转，可展开原始输出
- 统计标签页与状态栏：行数、词数、字符数、光标行列、构建状态
- 编辑 / 分栏 / 预览 三种视图模式；`F2` 切换侧栏
- 可拖动分隔条：侧栏|编辑器、编辑器|预览（鼠标拖动；聚焦后 `←/→` 微调；双击复位；宽度与分栏比例持久化）
- 设置页（右上角齿轮）：左侧导航 + 搜索（跨页过滤）+ 右侧分组卡片
  - 外观：主题、界面语言、界面字体、强调色（蓝/绿/紫/橙/红预设 + 自定义取色，自动计算前景色）、界面缩放（50–300%，`Ctrl+=` / `Ctrl+-` / `Ctrl+0`）、界面风格（导入外部 CSS）、编辑器配色色卡（跟随主题 / One Dark / Solarized Dark/Light / GitHub Light）
  - 界面风格 CSS：设置「界面风格」里点「导入 CSS…」；文件复制到配置目录 `~/.config/koine/themes/ui/<id>.css`（macOS 为 `~/Library/Application Support/koine/themes/ui/`，Windows 为 `%APPDATA%\koine\themes\ui\`），相对 `url()` 图片/字体会在导入时内联为 data URI；直接改配置目录里的 CSS 会热重载，无需重启
  - 编辑器：编辑器字体、字号、行距、缩进宽度、开关项（自动换行、显示行号、高亮当前行）
  - 预览：PDF 默认缩放、PDF 背景
  - 构建：保存后自动构建、构建超时、构建时显示日志（总是 / 仅错误和警告 / 从不）
  - 设置持久化在 `localStorage`
- 构建生命周期：输出流式显示、运行中可停止（杀进程组）、超时自动终止、防重入；LaTeX 读取 `.log` 解析错误/警告/badbox
- 底部问题面板：摘要行（耗时、警告/badbox 计数）、表格行（类型/文件/行号/消息）、点击跳转、原始输出开关、高度可拖动
- 符号面板（侧栏「符号」或 `F3`）：带回边的七列网格版式（参考 Nota）、分区可折叠、顶部搜索过滤、最近使用；希腊字母、箭头、数学符号、文本符号、结构模板；点击按当前语言插件插入（LaTeX 命令 / Typst 字符 / Roff 字符）
- 插件系统：一个语言一个 Lua 插件（`plugin.toml` + `main.lua`）；每个插件独立 Lua state、按能力装配 API（`build` / `settings.own` / `language`）、指令预算与 64 MiB 内存上限；默认不内置插件
- 插件设置：清单 `[[settings]]` 声明设置项（`text` / `toggle` / `select` / `range` / `number`，含 `help` / `placeholder` / `secret` / `multiline` / 范围与单位），宿主在「设置 → 插件 → 设置」里绘制表单写入 `~/.config/koine/plugin-settings/<id>.toml`，保存后热生效
- 插件管理（设置 → 插件）：已安装 / 更新 / 信任三个标签；`.knx` 包导入导出、启用/停用、卸载；Ed25519 包签名与载荷摘要、TOFU 信任库 `~/.config/koine/trusted-keys.toml`（重命名/忘记）、签名者连续性；`[update]` 更新源 + `latest.json` 检查更新/全部更新
- 官方插件仓库：https://github.com/koine-editor/koine-plugins （`plugins/` 源码、`tools/` 打包/验签/清单/自检脚本、`compatibility.json`、`latest.json`、`docs/plugins.md`）；开发态自动发现 `KOINE_PLUGINS_DIR`、仓库 `plugins/` 或同级克隆 `../koine-plugins/plugins`
- 平台窗口外观：Linux/Windows 无系统边框、自绘标题栏与最小化/最大化/关闭（Linux 另有八向缩放手柄）；macOS 使用原生覆盖式标题栏与系统红绿灯，并为红绿灯留出左侧空间；全屏时自动收好这些留白
- 系统原生文件对话框：Linux 先调用独立的 GTK4 辅助进程（`koine-gtk4-dialogs`），再回退到 XDG Desktop Portal；macOS/Windows 用系统原生对话框（rfd）
- 自绘下拉菜单（设置内所有 select）：键盘可操作、强调色高亮
- 放映模式：预览工具栏「放映」或 `F5` 全屏放映编译产物（PDF）；`←/→/Space/PgUp/PgDn/Home/End/点击` 翻页，`B` 黑屏，`Esc` 退出并回到当前页
- 国际化：文案集中在 `src/locales/*.json`，代码仅含 ASCII 字符（中文以 `\uXXXX` 转义存储）
- 打开 / 保存（`Ctrl/Cmd+S`）、构建并预览（`Ctrl/Cmd+B`）
- 构建由插件的 `koine.build.define` 返回构建描述（命令、产物、日志、stdout、超时）；项目根放 `koine.toml` 仍可作为项目级覆盖

## 运行

需要 Rust、Node.js，以及 Linux 上的 WebKitGTK 4.1 开发包（GTK4 开发包用于构建对话框辅助进程 `src-tauri/src/bin/koine-gtk4-dialogs.rs`，它与主程序同目录生成；找不到该辅助进程时自动回退到 XDG Portal）。

```sh
npm install
npm run tauri dev
```

本机（宿主机缺 `pkg-config`/WebKit 开发头）可以在 `tauri-dev` 容器里跑：

```sh
podman start tauri-dev
podman exec -w "$PWD" tauri-dev bash -lc 'npm run tauri dev'
```

开发态运行时会自动发现同级克隆的 `../koine-plugins/plugins`（或用 `KOINE_PLUGINS_DIR` 指定；本地克隆 `git clone https://github.com/koine-editor/koine-plugins`），因此可以直接打开 `samples/typst/hello.typ`、`samples/latex/hello.tex` 或 `.roff` 文件，点「构建并预览」。发布包默认不带插件，需要在「设置 → 插件」导入 `.knx` 包；插件格式与工具见 https://github.com/koine-editor/koine-plugins 的 `docs/plugins.md`。
也可以带路径启动，直接打开并显示已有产物：`koine samples/typst/hello.typ`。

### 切换到 LaTeX

默认按当前文件的扩展名在已启用的语言插件中匹配（`.typ` → Typst，`.tex` → LaTeX，`.roff` → Roff 等，由插件清单的 `extensions` 声明）。工具栏右侧的语言标签是一个下拉框：列出已安装的语言插件，可以手动指定（按文件路径记住），选「跟随扩展名」恢复自动；没有匹配插件时显示「未安装插件」。手动指定优先于项目里的 `koine.toml`，跟随扩展名时 `koine.toml` 优先于插件。也可以用启动参数指定文件。

## 设置与国际化

点击右上角齿轮打开设置，可切换主题、界面语言、编辑器字号、自动换行和 PDF 默认缩放。界面文案在 `src/locales/zh-CN.json` 与 `src/locales/en.json`；新增文案时两个文件一起加 key，代码里用 `t("key")` 或 `data-i18n="key"`。所有源代码文件只使用 ASCII 字符。

## 构建配置

构建配置来自语言插件：插件在 `main.lua` 里通过 `koine.build.define(function(ctx) ... end)` 返回命令、产物、日志文件、stdout 和超时；设置项通过 `koine.settings.get(key)` 读取（例如 LaTeX 的渲染器与命令、Roff 的宏包）。
项目目录（或上级目录）放 `koine.toml` 仍可作为项目级覆盖（优先级：手动选的语言插件 > `koine.toml` > 按扩展名匹配的插件）：

```toml
id = "my-doc"
cmd = ["typst", "compile", "--root", "{dir}", "{file}", "{out}/{stem}.pdf"]
artifact = "{out}/{stem}.pdf"
# 可选：日志文件（存在时解析成结构化诊断）
# log = "{out}/{stem}.log"
# 可选：把进程 stdout 写入文件（如 groff）
# stdout = "{out}/{stem}.pdf"
# 可选：构建超时秒数（设置页里的超时优先生效）
# timeout_secs = 180
```

占位符：`{file}` 绝对路径、`{name}` 文件名、`{stem}` 无扩展名、`{dir}` 目录、`{out}` 输出目录（`<dir>/.koine`）。

## 下一步

- 连续模式（`typst watch` 等）与产物监听自动刷新
- SyncTeX 正向/反向跳转
- 多文档标签、root 文件解析、最近文件

## 许可证

BSD-2-Clause，见 `LICENSE`。
