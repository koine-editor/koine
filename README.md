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
- 打开 / 保存（`Ctrl/Cmd+S`）、构建并预览（`Ctrl/Cmd+B`）
- 构建命令来自 profile（TOML），核心不做格式判断；项目根放 `koine.toml` 可覆盖内置 profile

## 运行

需要 Rust、Node.js，以及 Linux 上的 WebKitGTK 4.1 开发包。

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

## 构建配置

内置 profile 在 `src-tauri/profiles/`，按扩展名匹配：`*.typ`、`*.tex`。
项目目录（或上级目录）放 `koine.toml` 可覆盖：

```toml
id = "my-doc"
cmd = ["typst", "compile", "--root", "{dir}", "{file}", "{out}/{stem}.pdf"]
artifact = "{out}/{stem}.pdf"
# 可选：把进程 stdout 写入文件（如 groff）
# stdout = "{out}/{stem}.pdf"
```

占位符：`{file}` 绝对路径、`{name}` 文件名、`{stem}` 无扩展名、`{dir}` 目录、`{out}` 输出目录（`<dir>/.koine`）。

## 下一步

- Lua 插件宿主（能力：`build` / `sync` / 命令），替换声明式配置的逃生舱
- 诊断解析（file:line → 问题面板）
- 连续模式（`typst watch` 等）与产物监听自动刷新
- SyncTeX 正向/反向跳转
- 原生菜单、最近文件、设置

## 许可证

BSD-2-Clause，见 `LICENSE`。
