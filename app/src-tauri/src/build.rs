use crate::log_parser::{parse_latex_log, Diagnostic};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

use crate::plugin_lua::PreviewSpec;
use crate::build_preview::{expand_previews, normalize_profile, run_preview_extra};
use crate::watch::{stop_active_watch, watch_start_sync};



pub(crate) fn default_timeout_secs() -> u64 {
    180
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Profile {
    #[serde(default)]
    pub(crate) id: String,
    pub(crate) cmd: Vec<String>,
    #[serde(default)]
    pub(crate) artifact: Option<String>,
    #[serde(default)]
    pub(crate) stdout: Option<String>,
    #[serde(default)]
    pub(crate) log: Option<String>,
    #[serde(default)]
    pub(crate) log_format: Option<String>,
    #[serde(default)]
    pub(crate) watch: bool,
    #[serde(default)]
    pub(crate) watch_rebuild: bool,
    #[serde(default = "default_timeout_secs")]
    pub(crate) timeout_secs: u64,
    #[serde(default)]
    pub(crate) previews: Vec<PreviewSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct PreviewOutput {
    pub(crate) kind: String,
    pub(crate) path: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct BuildResult {
    pub(crate) ok: bool,
    pub(crate) code: i32,
    pub(crate) log: String,
    pub(crate) artifact: Option<String>,
    pub(crate) artifact_path: Option<String>,
    pub(crate) diagnostics: Vec<Diagnostic>,
    pub(crate) cancelled: bool,
    pub(crate) timed_out: bool,
    pub(crate) watching: bool,
    pub(crate) previews: Vec<PreviewOutput>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct BuildEvent {
    pub(crate) stream: String,
    pub(crate) line: String,
}

pub(crate) struct ActiveBuild {
    pub(crate) pid: u32,
    pub(crate) cancel: Arc<AtomicBool>,
}

pub(crate) fn active_build() -> &'static Mutex<Option<ActiveBuild>> {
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

#[cfg(unix)]
pub(crate) fn terminate_group(pid: u32) {
    if pid == 0 {
        return;
    }
    unsafe {
        libc::kill(-(pid as i32), libc::SIGTERM);
    }
}

#[cfg(unix)]
pub(crate) fn kill_group(pid: u32) {
    if pid == 0 {
        return;
    }
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
    }
}

#[cfg(not(unix))]
pub(crate) fn terminate_group(_pid: u32) {}

#[cfg(not(unix))]
pub(crate) fn kill_group(_pid: u32) {}

pub(crate) struct Ctx {
    pub(crate) file: String,
    pub(crate) name: String,
    pub(crate) stem: String,
    pub(crate) dir: String,
    pub(crate) out: String,
}

pub(crate) fn source_ctx(source: &Path) -> Result<Ctx, String> {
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

pub(crate) fn expand(template: &str, ctx: &Ctx) -> String {
    template
        .replace("{file}", &ctx.file)
        .replace("{name}", &ctx.name)
        .replace("{stem}", &ctx.stem)
        .replace("{dir}", &ctx.dir)
        .replace("{out}", &ctx.out)
}

pub(crate) fn project_profile(source: &Path) -> Result<Option<Profile>, String> {
    let mut dir = source.parent();
    while let Some(d) = dir {
        let config = d.join("koine.toml");
        if config.is_file() {
            let text =
                fs::read_to_string(&config).map_err(|e| format!("{}: {e}", config.display()))?;
            let mut profile: Profile =
                toml::from_str(&text).map_err(|e| format!("{}: {e}", config.display()))?;
            normalize_profile(&mut profile);
            return Ok(Some(profile));
        }
        dir = d.parent();
    }
    Ok(None)
}

pub(crate) fn plugin_profile(plugin_id: &str, source: &Path) -> Result<Profile, String> {
    let ctx = source_ctx(source)?;
    let build_ctx = crate::plugin_lua::BuildCtx {
        file: ctx.file.clone(),
        name: ctx.name.clone(),
        stem: ctx.stem.clone(),
        dir: ctx.dir.clone(),
        out: ctx.out.clone(),
    };
    let spec = crate::plugins::build_spec(plugin_id, &build_ctx)?;
    let mut profile = Profile {
        id: plugin_id.to_string(),
        cmd: spec.cmd,
        artifact: spec.artifact,
        stdout: spec.stdout,
        log: spec.log,
        log_format: spec.log_format,
        watch: spec.watch,
        watch_rebuild: spec.watch_rebuild,
        timeout_secs: spec.timeout_secs.unwrap_or_else(default_timeout_secs),
        previews: spec.previews,
    };
    normalize_profile(&mut profile);
    Ok(profile)
}

pub(crate) fn load_profile(source: &Path, profile_override: Option<&str>) -> Result<Profile, String> {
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
    let plugin_id = crate::plugins::match_plugin_for_path(source).ok_or_else(|| {
        format!(
            "no plugin handles '{name}': import a .knx plugin in Settings -> Plugins or add koine.toml"
        )
    })?;
    plugin_profile(&plugin_id, source)
}

pub(crate) fn artifact_path(source: &Path, profile_override: Option<&str>) -> Result<Option<String>, String> {
    let ctx = source_ctx(source)?;
    let profile = load_profile(source, profile_override)?;
    Ok(profile.artifact.map(|t| expand(&t, &ctx)))
}

pub(crate) fn child_path() -> std::ffi::OsString {
    let mut paths = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        paths.push(PathBuf::from(home).join(".local/bin"));
    }
    if let Some(path) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&path));
    }
    std::env::join_paths(paths).unwrap_or_default()
}

pub(crate) fn spawn_reader<R: std::io::Read + Send + 'static>(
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

pub(crate) fn build_sync(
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
    let preview_outputs = expand_previews(&profile, &ctx);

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

    let mut extra_failed = false;
    if status.success() && !cancelled && !timed_out {
        let extra_timeout = timeout;
        for preview in profile.previews.iter().filter(|preview| preview.cmd.is_some()) {
            match run_preview_extra(&app, &ctx, preview, extra_timeout, &cancel) {
                Ok((true, text)) => {
                    if !text.trim().is_empty() {
                        log_text.push_str(&text);
                        if !log_text.ends_with('\n') {
                            log_text.push('\n');
                        }
                    }
                }
                Ok((false, text)) => {
                    extra_failed = true;
                    log_text.push_str(&format!("\n[preview '{}' failed]\n", preview.kind));
                    if !text.trim().is_empty() {
                        log_text.push_str(&text);
                    }
                }
                Err(error) => {
                    extra_failed = true;
                    log_text.push_str(&format!("\n[preview '{}' failed: {error}]\n", preview.kind));
                }
            }
        }
    }

    let ok = status.success() && !cancelled && !timed_out && !extra_failed;
    let available: Vec<PreviewOutput> = preview_outputs
        .into_iter()
        .filter(|preview| Path::new(&preview.path).is_file())
        .collect();
    let artifact_path = available.first().map(|preview| preview.path.clone());
    Ok(BuildResult {
        ok,
        code: status.code().unwrap_or(-1),
        log: log_text,
        artifact: artifact_path.clone().filter(|p| Path::new(p).is_file()),
        artifact_path,
        diagnostics,
        cancelled,
        timed_out,
        watching: false,
        previews: available,
    })
}
