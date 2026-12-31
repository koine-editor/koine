# Koine

BSD-2-Clause. 一个 UNIX 哲学的多格式排版编辑器：左源码、右 PDF，构建是数据/可执行模块。

当前是**可启动原型**（初版支持 Typst 和 LaTeX）：

- Tauri 2 + Rust 后端
- 界面参考 Setzer 与 TeXShop 的布局（只借鉴设计，未使用其代码）：顶栏、格式工具栏、左侧结构/日志/统计侧栏、右侧 PDF 预览
- 左侧 CodeMirror 6 编辑源码，右侧 PDF.js 预览
- 语法高亮：Typst 用 Lezer 解析器（含补全、折叠、缩进），LaTeX 用 legacy mode
- 章节大纲自动提取（Typst `=` 标题 / LaTeX `\section` 等），点击跳转
- 格式工具栏：标题、粗体、斜体、代码、数学、列表、链接（按文件类型插入）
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
- 符号面板（侧栏「符号」或 `F3`）：带回边的七列网格版式（参考 Nota）、分区可折叠、顶部搜索过滤、最近使用；希腊字母、箭头、数学符号、文本符号、结构模板；点击按当前语言插入（LaTeX 命令 / Typst 字符）
- 平台窗口外观：Linux/Windows 无系统边框、自绘标题栏与最小化/最大化/关闭（Linux 另有八向缩放手柄）；macOS 使用原生覆盖式标题栏与系统红绿灯，并为红绿灯留出左侧空间；全屏时自动收好这些留白
- 系统原生文件对话框：Linux 先调用独立的 GTK4 辅助进程（`koine-gtk4-dialogs`），再回退到 XDG Desktop Portal；macOS/Windows 用系统原生对话框（rfd）
- 自绘下拉菜单（设置内所有 select）：键盘可操作、强调色高亮
- 放映模式：预览工具栏「放映」或 `F5` 全屏放映编译产物（PDF）；`←/→/Space/PgUp/PgDn/Home/End/点击` 翻页，`B` 黑屏，`Esc` 退出并回到当前页
- 国际化：文案集中在 `src/locales/*.json`，代码仅含 ASCII 字符（中文以 `\uXXXX` 转义存储）
- 打开 / 保存（`Ctrl/Cmd+S`）、构建并预览（`Ctrl/Cmd+B`）
- 构建命令来自 profile（TOML），核心不做格式判断；项目根放 `koine.toml` 可覆盖内置 profile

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

打开 `samples/typst/hello.typ` 或 `samples/latex/hello.tex`，点「构建并预览」。
也可以带路径启动，直接打开并显示已有产物：`koine samples/typst/hello.typ`。

### 切换到 LaTeX

默认按当前文件的扩展名选择构建配置（`.typ` → Typst，`.tex` → LaTeX）。工具栏右侧的语言标签是一个下拉框：可以手动选 `Typst` / `LaTeX` 强制使用对应的内置配置（按文件路径记住），选「跟随扩展名」恢复自动（此时项目里的 `koine.toml` 仍优先生效）。打开任意 `.tex` 文件（例如 `samples/latex/hello.tex`）即默认切到 LaTeX；也可以用启动参数指定文件。

## 设置与国际化

点击右上角齿轮打开设置，可切换主题、界面语言、编辑器字号、自动换行和 PDF 默认缩放。界面文案在 `src/locales/zh-CN.json` 与 `src/locales/en.json`；新增文案时两个文件一起加 key，代码里用 `t("key")` 或 `data-i18n="key"`。所有源代码文件只使用 ASCII 字符。

## 构建配置

内置 profile 在 `src-tauri/profiles/`，按扩展名匹配：`*.typ`、`*.tex`。
项目目录（或上级目录）放 `koine.toml` 可覆盖：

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

- Lua 插件宿主（能力：`build` / `sync` / 命令），替换声明式配置的逃生舱
- 连续模式（`typst watch` 等）与产物监听自动刷新
- SyncTeX 正向/反向跳转
- 多文档标签、root 文件解析、最近文件

## 许可证

BSD-2-Clause，见 `LICENSE`。
