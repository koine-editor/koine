#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod log_parser;
mod native_dialog;
mod paths;
mod plugin_lua;
mod plugin_package;
mod plugins;
mod ui_themes;
mod update;

#[cfg(target_os = "linux")]
mod gtk4_dialogs;

use log_parser::{parse_latex_log, Diagnostic};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;


fn default_timeout_secs() -> u64 {
    180
}

#[derive(Debug, Clone, Deserialize)]
struct Profile {
    #[serde(default)]
    id: String,
    cmd: Vec<String>,
    #[serde(default)]
    artifact: Option<String>,
    #[serde(default)]
    stdout: Option<String>,
    #[serde(default)]
    log: Option<String>,
    #[serde(default)]
    log_format: Option<String>,
    #[serde(default)]
    watch: bool,
    #[serde(default = "default_timeout_secs")]
    timeout_secs: u64,
}

#[derive(Debug, Serialize)]
struct BuildResult {
    ok: bool,
    code: i32,
    log: String,
    artifact: Option<String>,
    artifact_path: Option<String>,
    diagnostics: Vec<Diagnostic>,
    cancelled: bool,
    timed_out: bool,
    watching: bool,
}

#[derive(Debug, Clone, Serialize)]
struct BuildEvent {
    stream: String,
    line: String,
}

struct ActiveBuild {
    pid: u32,
    cancel: Arc<AtomicBool>,
}

fn active_build() -> &'static Mutex<Option<ActiveBuild>> {
    static ACTIVE: OnceLock<Mutex<Option<ActiveBuild>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(None))
}

struct BuildGuard;

impl Drop for BuildGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = active_build().lock() {
            *guard = None;
        }
    }
}

struct ActiveWatch {
    pid: u32,
    cancel: Arc<AtomicBool>,
}

fn active_watch() -> &'static Mutex<Option<ActiveWatch>> {
    static ACTIVE: OnceLock<Mutex<Option<ActiveWatch>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(None))
}

fn stop_active_watch() {
    if let Ok(mut guard) = active_watch().lock() {
        if let Some(watch) = guard.take() {
            watch.cancel.store(true, Ordering::SeqCst);
            terminate_group(watch.pid);
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct WatchStateEvent {
    running: bool,
    path: String,
    code: Option<i32>,
    cancelled: bool,
    error: Option<String>,
}

#[cfg(unix)]
fn terminate_group(pid: u32) {
    unsafe {
        libc::kill(-(pid as i32), libc::SIGTERM);
    }
}

#[cfg(unix)]
fn kill_group(pid: u32) {
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
    }
}

#[cfg(not(unix))]
fn terminate_group(_pid: u32) {}

#[cfg(not(unix))]
fn kill_group(_pid: u32) {}

struct Ctx {
    file: String,
    name: String,
    stem: String,
    dir: String,
    out: String,
}

fn source_ctx(source: &Path) -> Result<Ctx, String> {
    let source = fs::canonicalize(source).map_err(|e| format!("{}: {e}", source.display()))?;
    let dir = source.parent().ok_or("no parent directory")?.to_path_buf();
    let name = source
        .file_name()
        .ok_or("no file name")?
        .to_string_lossy()
        .to_string();
    let stem = source
        .file_stem()
        .ok_or("no file stem")?
        .to_string_lossy()
        .to_string();
    let out = dir.join(".koine");
    fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    Ok(Ctx {
        file: source.to_string_lossy().to_string(),
        name,
        stem,
        dir: dir.to_string_lossy().to_string(),
        out: out.to_string_lossy().to_string(),
    })
}

fn expand(template: &str, ctx: &Ctx) -> String {
    template
        .replace("{file}", &ctx.file)
        .replace("{name}", &ctx.name)
        .replace("{stem}", &ctx.stem)
        .replace("{dir}", &ctx.dir)
        .replace("{out}", &ctx.out)
}

fn project_profile(source: &Path) -> Result<Option<Profile>, String> {
    let mut dir = source.parent();
    while let Some(d) = dir {
        let config = d.join("koine.toml");
        if config.is_file() {
            let text =
                fs::read_to_string(&config).map_err(|e| format!("{}: {e}", config.display()))?;
            let profile: Profile =
                toml::from_str(&text).map_err(|e| format!("{}: {e}", config.display()))?;
            return Ok(Some(profile));
        }
        dir = d.parent();
    }
    Ok(None)
}

fn plugin_profile(plugin_id: &str, source: &Path) -> Result<Profile, String> {
    let ctx = source_ctx(source)?;
    let build_ctx = plugin_lua::BuildCtx {
        file: ctx.file.clone(),
        name: ctx.name.clone(),
        stem: ctx.stem.clone(),
        dir: ctx.dir.clone(),
        out: ctx.out.clone(),
    };
    let spec = plugins::build_spec(plugin_id, &build_ctx)?;
    Ok(Profile {
        id: plugin_id.to_string(),
        cmd: spec.cmd,
        artifact: spec.artifact,
        stdout: spec.stdout,
        log: spec.log,
        log_format: spec.log_format,
        watch: spec.watch,
        timeout_secs: spec.timeout_secs.unwrap_or_else(default_timeout_secs),
    })
}

fn load_profile(source: &Path, profile_override: Option<&str>) -> Result<Profile, String> {
    if let Some(id) = profile_override {
        return plugin_profile(id, source);
    }
    if let Some(profile) = project_profile(source)? {
        return Ok(profile);
    }
    let name = source
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let plugin_id = plugins::match_plugin_for_path(source).ok_or_else(|| {
        format!(
            "no plugin handles '{name}': import a .knx plugin in Settings -> Plugins or add koine.toml"
        )
    })?;
    plugin_profile(&plugin_id, source)
}

fn artifact_path(source: &Path, profile_override: Option<&str>) -> Result<Option<String>, String> {
    let ctx = source_ctx(source)?;
    let profile = load_profile(source, profile_override)?;
    Ok(profile.artifact.map(|t| expand(&t, &ctx)))
}

fn child_path() -> std::ffi::OsString {
    let mut paths = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        paths.push(PathBuf::from(home).join(".local/bin"));
    }
    if let Some(path) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&path));
    }
    std::env::join_paths(paths).unwrap_or_default()
}

fn spawn_reader<R: std::io::Read + Send + 'static>(
    pipe: R,
    stream: &'static str,
    tx: mpsc::Sender<BuildEvent>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let reader = std::io::BufReader::new(pipe);
        for line in reader.lines().map_while(Result::ok) {
            if tx
                .send(BuildEvent {
                    stream: stream.to_string(),
                    line,
                })
                .is_err()
            {
                break;
            }
        }
    })
}

fn build_sync(
    app: tauri::AppHandle,
    path: &str,
    timeout_override: Option<u64>,
    profile_override: Option<&str>,
) -> Result<BuildResult, String> {
    let source = Path::new(path);
    let ctx = source_ctx(source)?;
    let profile = load_profile(source, profile_override)?;
    if profile.cmd.is_empty() {
        return Err(format!("build profile '{}' has an empty cmd", profile.id));
    }
    if profile.watch {
        return watch_start_sync(app, &ctx, &profile, path);
    }
    stop_active_watch();
    let argv: Vec<String> = profile.cmd.iter().map(|s| expand(s, &ctx)).collect();
    let artifact = profile.artifact.as_ref().map(|t| expand(t, &ctx));

    if active_build()
        .lock()
        .map_err(|_| "build lock poisoned".to_string())?
        .is_some()
    {
        return Err("a build is already running".into());
    }

    let cancel = Arc::new(AtomicBool::new(false));
    let mut command = Command::new(&argv[0]);
    command
        .args(&argv[1..])
        .current_dir(&ctx.dir)
        .env("PATH", child_path())
        .stdin(Stdio::null())
        .stderr(Stdio::piped());

    if let Some(stdout_tmpl) = &profile.stdout {
        let stdout_path = PathBuf::from(expand(stdout_tmpl, &ctx));
        if let Some(parent) = stdout_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let file = fs::File::create(&stdout_path).map_err(|e| e.to_string())?;
        command.stdout(Stdio::from(file));
    } else {
        command.stdout(Stdio::piped());
    }

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }

    let mut child = command
        .spawn()
        .map_err(|e| format!("failed to start {}: {e}", argv[0]))?;
    let pid = child.id();

    {
        let mut guard = active_build()
            .lock()
            .map_err(|_| "build lock poisoned".to_string())?;
        if guard.is_some() {
            terminate_group(pid);
            let _ = child.wait();
            return Err("a build is already running".into());
        }
        *guard = Some(ActiveBuild {
            pid,
            cancel: cancel.clone(),
        });
    }
    let _build_guard = BuildGuard;

    let (tx, rx) = mpsc::channel::<BuildEvent>();
    let mut threads = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        threads.push(spawn_reader(stdout, "stdout", tx.clone()));
    }
    if let Some(stderr) = child.stderr.take() {
        threads.push(spawn_reader(stderr, "stderr", tx.clone()));
    }
    drop(tx);

    let timeout = Duration::from_secs(timeout_override.unwrap_or(profile.timeout_secs).max(1));
    let started = Instant::now();
    let mut cancelled = false;
    let mut timed_out = false;
    let mut hard_killed = false;
    let mut kill_deadline: Option<Instant> = None;
    let mut output = String::new();

    let status = loop {
        while let Ok(event) = rx.try_recv() {
            let _ = app.emit("build-line", &event);
            output.push_str(&event.line);
            output.push('\n');
        }

        if !cancelled && cancel.load(Ordering::SeqCst) {
            cancelled = true;
            terminate_group(pid);
            #[cfg(not(unix))]
            {
                let _ = child.kill();
            }
            kill_deadline = Some(Instant::now() + Duration::from_secs(2));
        }
        if !cancelled && !timed_out && started.elapsed() > timeout {
            timed_out = true;
            terminate_group(pid);
            #[cfg(not(unix))]
            {
                let _ = child.kill();
            }
            kill_deadline = Some(Instant::now() + Duration::from_secs(2));
        }
        if !hard_killed {
            if let Some(deadline) = kill_deadline {
                if Instant::now() >= deadline {
                    kill_group(pid);
                    hard_killed = true;
                }
            }
        }

        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None => std::thread::sleep(Duration::from_millis(25)),
        }
    };

    for handle in threads {
        let _ = handle.join();
    }
    while let Ok(event) = rx.try_recv() {
        let _ = app.emit("build-line", &event);
        output.push_str(&event.line);
        output.push('\n');
    }

    let mut diagnostics = Vec::new();
    let mut log_text = output;
    if let Some(log_tmpl) = &profile.log {
        let log_path = PathBuf::from(expand(log_tmpl, &ctx));
        if let Ok(file_log) = fs::read_to_string(&log_path) {
            if !file_log.trim().is_empty() {
                if profile.log_format.is_none() || profile.log_format.as_deref() == Some("latex") {
                    diagnostics = parse_latex_log(&file_log, Some(&ctx.name));
                }
                log_text = file_log;
            }
        }
    }
    if timed_out {
        log_text.push_str("\n[build timed out]\n");
    } else if cancelled {
        log_text.push_str("\n[build cancelled]\n");
    }

    let ok = status.success() && !cancelled && !timed_out;
    Ok(BuildResult {
        ok,
        code: status.code().unwrap_or(-1),
        log: log_text,
        artifact: artifact.clone().filter(|p| Path::new(p).is_file()),
        artifact_path: artifact,
        diagnostics,
        cancelled,
        timed_out,
        watching: false,
    })
}

fn watch_start_sync(
    app: tauri::AppHandle,
    ctx: &Ctx,
    profile: &Profile,
    source_path: &str,
) -> Result<BuildResult, String> {
    if active_build()
        .lock()
        .map_err(|_| "build lock poisoned".to_string())?
        .is_some()
    {
        return Err("a build is already running".into());
    }
    stop_active_watch();
    let argv: Vec<String> = profile.cmd.iter().map(|s| expand(s, ctx)).collect();
    let artifact = profile.artifact.as_ref().map(|t| expand(t, ctx));
    let mut command = Command::new(&argv[0]);
    command
        .args(&argv[1..])
        .current_dir(&ctx.dir)
        .env("PATH", child_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("failed to start {}: {e}", argv[0]))?;
    let pid = child.id();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut guard = active_watch()
            .lock()
            .map_err(|_| "watch lock poisoned".to_string())?;
        if guard.is_some() {
            terminate_group(pid);
            let _ = child.wait();
            return Err("a watch is already running".into());
        }
        *guard = Some(ActiveWatch {
            pid,
            cancel: cancel.clone(),
        });
    }
    let (tx, rx) = mpsc::channel::<BuildEvent>();
    let mut threads = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        threads.push(spawn_reader(stdout, "stdout", tx.clone()));
    }
    if let Some(stderr) = child.stderr.take() {
        threads.push(spawn_reader(stderr, "stderr", tx.clone()));
    }
    drop(tx);
    let app_handle = app.clone();
    let watch_path = source_path.to_string();
    std::thread::spawn(move || {
        let mut cancelled = false;
        let mut hard_killed = false;
        let mut kill_deadline: Option<Instant> = None;
        let mut exit_code: Option<i32> = None;
        let mut tail = String::new();
        loop {
            while let Ok(event) = rx.try_recv() {
                let _ = app_handle.emit("build-line", &event);
                tail.push_str(&event.line);
                tail.push('\n');
                if tail.len() > 8192 {
                    let cut = tail.len() - 8192;
                    let cut = (cut..tail.len())
                        .find(|index| tail.is_char_boundary(*index))
                        .unwrap_or(tail.len());
                    tail.drain(..cut);
                }
            }
            if !cancelled && cancel.load(Ordering::SeqCst) {
                cancelled = true;
                terminate_group(pid);
                #[cfg(not(unix))]
                {
                    let _ = child.kill();
                }
                kill_deadline = Some(Instant::now() + Duration::from_secs(2));
            }
            if !hard_killed {
                if let Some(deadline) = kill_deadline {
                    if Instant::now() >= deadline {
                        kill_group(pid);
                        hard_killed = true;
                    }
                }
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    exit_code = status.code();
                    break;
                }
                Ok(None) => {}
                Err(_) => break,
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        for handle in threads {
            let _ = handle.join();
        }
        while let Ok(event) = rx.try_recv() {
            let _ = app_handle.emit("build-line", &event);
        }
        if let Ok(mut guard) = active_watch().lock() {
            if guard.as_ref().is_some_and(|watch| watch.pid == pid) {
                *guard = None;
            }
        }
        let error = if cancelled {
            None
        } else if exit_code.is_some_and(|code| code != 0) {
            let lines: Vec<&str> = tail.lines().rev().take(3).collect();
            let summary = lines.into_iter().rev().collect::<Vec<_>>().join("\n");
            Some(if summary.trim().is_empty() {
                format!("watch exited with code {}", exit_code.unwrap_or(-1))
            } else {
                summary
            })
        } else {
            None
        };
        let _ = app_handle.emit(
            "watch-state",
            &WatchStateEvent {
                running: false,
                path: watch_path,
                code: exit_code,
                cancelled,
                error,
            },
        );
    });
    Ok(BuildResult {
        ok: true,
        code: 0,
        log: String::new(),
        artifact: artifact.clone().filter(|p| Path::new(p).is_file()),
        artifact_path: artifact,
        diagnostics: Vec::new(),
        cancelled: false,
        timed_out: false,
        watching: true,
    })
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn write_text(path: String, text: String) -> Result<(), String> {
    fs::write(&path, text).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn read_bytes(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn resolve_artifact(path: String, profile_id: Option<String>) -> Result<Option<String>, String> {
    Ok(artifact_path(Path::new(&path), profile_id.as_deref())?
        .filter(|p| Path::new(p).is_file()))
}

#[tauri::command]
async fn build(
    app: tauri::AppHandle,
    path: String,
    timeout_secs: Option<u64>,
    profile_id: Option<String>,
) -> Result<BuildResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        build_sync(app, &path, timeout_secs, profile_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_build() {
    if let Ok(guard) = active_build().lock() {
        if let Some(active) = guard.as_ref() {
            active.cancel.store(true, Ordering::SeqCst);
            terminate_group(active.pid);
        }
    }
    if let Ok(guard) = active_watch().lock() {
        if let Some(watch) = guard.as_ref() {
            watch.cancel.store(true, Ordering::SeqCst);
            terminate_group(watch.pid);
        }
    }
}

#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn app_quit(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("unsupported link".into());
    }
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let mut command = std::process::Command::new("explorer");
    command
        .arg(trimmed)
        .spawn()
        .map_err(|e| format!("failed to open link: {e}"))?;
    Ok(())
}

#[tauri::command]
fn initial_file() -> Option<String> {
    std::env::args().skip(1).find(|a| !a.starts_with('-'))
}

#[tauri::command]
fn native_titlebar_height() -> Option<f64> {
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("sw_vers")
            .arg("-productVersion")
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&output.stdout);
        let major = text.trim().split('.').next()?.parse::<u32>().ok()?;
        Some(if major >= 26 { 32.0 } else { 28.0 })
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[tauri::command]
fn set_ui_zoom(window: tauri::WebviewWindow, scale: f64) -> Result<(), String> {
    let scale = scale.clamp(0.5, 3.0);
    window
        .as_ref()
        .set_zoom(scale)
        .map_err(|e| format!("failed to set zoom: {e}"))
}

static ARTIFACT_TARGET: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn artifact_target() -> &'static Mutex<Option<String>> {
    ARTIFACT_TARGET.get_or_init(|| Mutex::new(None))
}

#[tauri::command]
fn watch_artifact(path: Option<String>) {
    if let Ok(mut guard) = artifact_target().lock() {
        *guard = path;
    }
}

fn artifact_fingerprint(path: &str) -> Option<(u64, u128)> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    Some((meta.len(), modified))
}

fn watch_artifacts(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut current_path: Option<String> = None;
        let mut last: Option<(u64, u128)> = None;
        loop {
            std::thread::sleep(Duration::from_millis(500));
            let target = artifact_target().lock().ok().and_then(|guard| guard.clone());
            match target {
                None => {
                    current_path = None;
                    last = None;
                }
                Some(path) if current_path.as_deref() != Some(path.as_str()) => {
                    last = artifact_fingerprint(&path);
                    current_path = Some(path);
                }
                Some(path) => {
                    let fingerprint = artifact_fingerprint(&path);
                    if fingerprint != last {
                        last = fingerprint;
                        if fingerprint.is_some() {
                            let _ = app.emit("artifact-changed", &path);
                        }
                    }
                }
            }
        }
    });
}

#[derive(Debug, Serialize)]
struct SynctexPoint {
    page: u32,
    x: f64,
    y: f64,
    width: Option<f64>,
    height: Option<f64>,
}

#[derive(Debug, Serialize)]
struct SynctexLocation {
    file: String,
    line: u32,
    column: Option<u32>,
}

fn synctex_fields(output: &str) -> Vec<(String, String)> {
    let mut fields = Vec::new();
    let mut inside = false;
    for line in output.lines() {
        let line = line.trim();
        if line == "SyncTeX result begin" {
            inside = true;
            continue;
        }
        if line == "SyncTeX result end" {
            break;
        }
        if !inside {
            continue;
        }
        if let Some((key, value)) = line.split_once(':') {
            fields.push((key.trim().to_string(), value.trim().to_string()));
        }
    }
    fields
}

#[tauri::command]
fn synctex_forward(
    file: String,
    line: u32,
    column: Option<u32>,
    pdf: String,
) -> Result<Option<SynctexPoint>, String> {
    let input = format!("{}:{}:{}", line.max(1), column.unwrap_or(1).max(1), file);
    let output = Command::new("synctex")
        .args(["view", "-i", &input, "-o", &pdf])
        .env("PATH", child_path())
        .output()
        .map_err(|e| format!("failed to run synctex: {e}"))?;
    let text = String::from_utf8_lossy(&output.stdout);
    let fields = synctex_fields(&text);
    let mut page = None;
    let mut x = None;
    let mut y = None;
    let mut width = None;
    let mut height = None;
    for (key, value) in fields {
        match key.as_str() {
            "Page" => page = value.parse::<u32>().ok(),
            "x" => x = value.parse::<f64>().ok(),
            "y" => y = value.parse::<f64>().ok(),
            "W" => width = value.parse::<f64>().ok(),
            "H" => height = value.parse::<f64>().ok(),
            _ => {}
        }
    }
    Ok(match (page, x, y) {
        (Some(page), Some(x), Some(y)) => Some(SynctexPoint {
            page,
            x,
            y,
            width,
            height,
        }),
        _ => None,
    })
}

#[tauri::command]
fn synctex_inverse(pdf: String, page: u32, x: f64, y: f64) -> Result<Option<SynctexLocation>, String> {
    let spec = format!("{page}:{x:.3}:{y:.3}:{pdf}");
    let output = Command::new("synctex")
        .args(["edit", "-o", &spec])
        .env("PATH", child_path())
        .output()
        .map_err(|e| format!("failed to run synctex: {e}"))?;
    let text = String::from_utf8_lossy(&output.stdout);
    let fields = synctex_fields(&text);
    let mut file = None;
    let mut line = None;
    let mut column = None;
    for (key, value) in fields {
        match key.as_str() {
            "Input" => {
                let path = Path::new(&value);
                file = Some(
                    fs::canonicalize(path)
                        .unwrap_or_else(|_| path.to_path_buf())
                        .to_string_lossy()
                        .into_owned(),
                );
            }
            "Line" => line = value.parse::<u32>().ok(),
            "Column" => column = value.parse::<u32>().ok().filter(|value| *value > 0),
            _ => {}
        }
    }
    Ok(match (file, line) {
        (Some(file), Some(line)) => Some(SynctexLocation {
            file,
            line,
            column,
        }),
        _ => None,
    })
}

fn build_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "main",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Koine")
    .inner_size(1280.0, 820.0)
    .min_inner_size(720.0, 480.0);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.decorations(false);
    builder.build()?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            plugins::init();
            build_main_window(&app.handle())?;
            ui_themes::watch(app.handle().clone());
            watch_artifacts(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_text,
            write_text,
            read_bytes,
            resolve_artifact,
            build,
            cancel_build,
            initial_file,
            app_version,
            app_quit,
            open_url,
            update::update_check,
            update::update_install,
            update::update_cancel,
            native_titlebar_height,
            native_dialog::dialog_native,
            set_ui_zoom,
            watch_artifact,
            synctex_forward,
            synctex_inverse,
            ui_themes::ui_themes_list,
            ui_themes::ui_theme_read,
            ui_themes::ui_theme_import,
            ui_themes::ui_theme_remove,
            ui_themes::ui_themes_open_folder,
            plugins::plugins_list,
            plugins::plugin_import,
            plugins::plugin_export,
            plugins::plugin_set_enabled,
            plugins::plugin_uninstall,
            plugins::plugin_trust,
            plugins::trusted_keys,
            plugins::trusted_key_forget,
            plugins::trusted_key_rename,
            plugins::plugin_open_folder,
            plugins::plugin_set_setting,
            plugins::plugin_check_update,
            plugins::plugin_update,
            plugins::plugin_format,
            plugins::plugin_symbol
        ])
        .run(tauri::generate_context!())
        .expect("error while running Koine");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_placeholders() {
        let ctx = Ctx {
            file: "/p/a.typ".into(),
            name: "a.typ".into(),
            stem: "a".into(),
            dir: "/p".into(),
            out: "/p/.koine".into(),
        };
        assert_eq!(expand("{out}/{stem}.pdf", &ctx), "/p/.koine/a.pdf");
        assert_eq!(expand("{dir}/{name}", &ctx), "/p/a.typ");
    }

    #[test]
    fn project_config_overrides_builtin() {
        let dir = std::env::temp_dir().join(format!("koine-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("doc.typ");
        fs::write(&source, "= hi").unwrap();
        fs::write(
            dir.join("koine.toml"),
            "id = \"custom\"\ncmd = [\"true\"]\nartifact = \"{out}/{stem}.pdf\"\n",
        )
        .unwrap();
        let profile = load_profile(&source, None).unwrap();
        assert_eq!(profile.id, "custom");
        assert_eq!(profile.cmd, vec!["true"]);
        assert!(load_profile(&source, Some("nope")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
