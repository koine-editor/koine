use crate::plugin_lua_diagnostics::Diagnostic;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::plugin_lua::PreviewSpec;
use crate::build_preview::{expand_previews, normalize_profile, run_preview_extra};
use crate::watch::{stop_active_watch, watch_start_sync};

const MAX_BUILD_PASSES: u32 = 4;

pub(crate) fn default_timeout_secs() -> u64 {
    180
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Profile {
    #[serde(default)]
    pub(crate) id: String,
    #[serde(skip)]
    pub(crate) plugin_id: Option<String>,
    pub(crate) cmd: Vec<String>,
    #[serde(default)]
    pub(crate) artifact: Option<String>,
    #[serde(default)]
    pub(crate) stdout: Option<String>,
    #[serde(default)]
    pub(crate) log: Option<String>,
    #[serde(default)]
    pub(crate) watch: bool,
    #[serde(default)]
    pub(crate) watch_rebuild: bool,
    #[serde(default = "default_timeout_secs")]
    pub(crate) timeout_secs: u64,
    #[serde(default)]
    pub(crate) previews: Vec<PreviewSpec>,
    #[serde(default)]
    pub(crate) cleanup: Vec<String>,
    #[serde(default)]
    pub(crate) env_prepend: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub(crate) rerun: bool,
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
    pub(crate) macro_dir: String,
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
    Ok(Ctx {
        file: source.to_string_lossy().to_string(),
        name,
        stem,
        dir: dir.to_string_lossy().to_string(),
        out: out.to_string_lossy().to_string(),
        macro_dir: String::new(),
    })
}

pub(crate) fn expand(template: &str, ctx: &Ctx) -> String {
    template
        .replace("{file}", &ctx.file)
        .replace("{name}", &ctx.name)
        .replace("{stem}", &ctx.stem)
        .replace("{dir}", &ctx.dir)
        .replace("{macro_dir}", &ctx.macro_dir)
        .replace("{out}", &ctx.out)
}

pub(crate) fn attach_plugin_dirs(ctx: &mut Ctx, plugin_id: &str) {
    if let Ok(dir) = crate::paths::plugin_macros_dir(plugin_id) {
        ctx.macro_dir = dir.to_string_lossy().into_owned();
    }
}

fn prepend_path(prefix: &str, base: std::ffi::OsString) -> String {
    let sep = if cfg!(windows) { ";" } else { ":" };
    let base = base.to_string_lossy();
    if base.is_empty() {
        prefix.to_string()
    } else if prefix.ends_with(sep) {
        format!("{prefix}{base}")
    } else {
        format!("{prefix}{sep}{base}")
    }
}

pub(crate) fn profile_path_env(profile: &Profile, ctx: &Ctx) -> std::ffi::OsString {
    let base = child_path();
    match profile.env_prepend.get("PATH") {
        Some(prefix) => prepend_path(&expand(prefix, ctx), base).into(),
        None => base,
    }
}

pub(crate) fn apply_env_prepend(command: &mut std::process::Command, profile: &Profile, ctx: &Ctx) {
    let sep = if cfg!(windows) { ";" } else { ":" };
    for (key, prefix) in &profile.env_prepend {
        let expanded = expand(prefix, ctx);
        if key == "PATH" {
            command.env("PATH", prepend_path(&expanded, child_path()));
            continue;
        }
        let existing = std::env::var(key).unwrap_or_default();
        let value = if existing.is_empty() {
            expanded
        } else {
            format!("{expanded}{sep}{existing}")
        };
        command.env(key, value);
    }
}

pub(crate) fn ensure_out_for_argv(ctx: &Ctx, argv: &[String]) {
    if !ctx.out.is_empty() && argv.iter().any(|arg| arg.contains(&ctx.out)) {
        let _ = fs::create_dir_all(&ctx.out);
    }
}

fn cleanup_path(template: &str, ctx: &Ctx) -> Option<PathBuf> {
    let expanded = expand(template, ctx);
    let raw = Path::new(&expanded);
    let path = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        Path::new(&ctx.dir).join(raw)
    };
    if path
        .components()
        .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return None;
    }
    let dir = Path::new(&ctx.dir);
    let out = Path::new(&ctx.out);
    if !path.starts_with(dir) && !path.starts_with(out) {
        return None;
    }
    Some(path)
}

pub(crate) fn cleanup_temp(profile: &Profile, ctx: &Ctx) {
    let mut protected: Vec<PathBuf> = Vec::new();
    if let Some(artifact) = &profile.artifact {
        protected.push(PathBuf::from(expand(artifact, ctx)));
    }
    for preview in &profile.previews {
        protected.push(PathBuf::from(expand(&preview.artifact, ctx)));
    }
    for template in &profile.cleanup {
        let Some(path) = cleanup_path(template, ctx) else {
            continue;
        };
        if protected.iter().any(|item| *item == path) {
            continue;
        }
        if path.is_file() {
            let _ = fs::remove_file(&path);
        }
    }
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
        plugin_id: Some(plugin_id.to_string()),
        cmd: spec.cmd,
        artifact: spec.artifact,
        stdout: spec.stdout,
        log: spec.log,
        watch: spec.watch,
        watch_rebuild: spec.watch_rebuild,
        timeout_secs: spec.timeout_secs.unwrap_or_else(default_timeout_secs),
        previews: spec.previews,
        cleanup: spec.cleanup,
        env_prepend: spec.env_prepend,
        rerun: spec.rerun,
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
    let mut ctx = source_ctx(source)?;
    let profile = load_profile(source, profile_override)?;
    if !profile.id.is_empty() {
        attach_plugin_dirs(&mut ctx, &profile.id);
    }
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

fn plugin_build_ctx(ctx: &Ctx) -> crate::plugin_lua::BuildCtx {
    crate::plugin_lua::BuildCtx {
        file: ctx.file.clone(),
        name: ctx.name.clone(),
        stem: ctx.stem.clone(),
        dir: ctx.dir.clone(),
        out: ctx.out.clone(),
    }
}

pub(crate) fn build_sync(
    app: tauri::AppHandle,
    path: &str,
    timeout_override: Option<u64>,
    profile_override: Option<&str>,
) -> Result<BuildResult, String> {
    let source = Path::new(path);
    let mut ctx = source_ctx(source)?;
    let profile = load_profile(source, profile_override)?;
    if !profile.id.is_empty() {
        attach_plugin_dirs(&mut ctx, &profile.id);
    }
    crate::synctex::remember_path_env(profile_path_env(&profile, &ctx));
    if profile.cmd.is_empty() {
        return Err(format!("build profile '{}' has an empty cmd", profile.id));
    }
    if profile.watch {
        return watch_start_sync(app, &ctx, &profile, path);
    }
    stop_active_watch();
    let argv: Vec<String> = profile.cmd.iter().map(|s| expand(s, &ctx)).collect();
    let preview_outputs = expand_previews(&profile, &ctx);

    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut guard = active_build()
            .lock()
            .map_err(|_| "build lock poisoned".to_string())?;
        if guard.is_some() {
            return Err("a build is already running".into());
        }
        *guard = Some(ActiveBuild {
            pid: 0,
            cancel: cancel.clone(),
        });
    }
    let _build_guard = BuildGuard;

    let timeout = Duration::from_secs(timeout_override.unwrap_or(profile.timeout_secs).max(1));
    let deadline = Instant::now() + timeout;
    let mut output = String::new();
    let mut code;
    let mut success;
    let mut cancelled;
    let mut timed_out;
    let mut passes = 0;
    loop {
        passes += 1;
        let outcome = crate::build_run::run_command_pass(
            &app, &argv, &ctx, &profile, &cancel, deadline,
        )?;
        output.push_str(&outcome.output);
        code = outcome.code;
        success = outcome.success;
        cancelled = outcome.cancelled;
        timed_out = outcome.timed_out;
        if !success || cancelled || timed_out || !profile.rerun || passes >= MAX_BUILD_PASSES {
            break;
        }
        let log_text = read_log_file(&profile, &ctx).unwrap_or_else(|| outcome.output.clone());
        let wants_rerun = match profile.plugin_id.as_deref() {
            Some(plugin_id) => match crate::plugins::build_rerun(
                plugin_id,
                crate::plugin_lua_diagnostics::log_prefix(&log_text),
            ) {
                Ok(value) => value,
                Err(error) => {
                    eprintln!("[plugin:{plugin_id}] rerun hook failed: {error}");
                    false
                }
            },
            None => false,
        };
        if !wants_rerun || cancel.load(Ordering::SeqCst) {
            if cancel.load(Ordering::SeqCst) {
                cancelled = true;
            }
            break;
        }
    }

    let mut diagnostics = Vec::new();
    let mut log_text = output;
    if let Some(file_log) = read_log_file(&profile, &ctx) {
        log_text = file_log;
    }
    if let Some(plugin_id) = profile.plugin_id.as_deref() {
        if !log_text.trim().is_empty() {
            let capped = crate::plugin_lua_diagnostics::log_prefix(&log_text);
            let build_ctx = plugin_build_ctx(&ctx);
            match crate::plugins::build_diagnostics(plugin_id, capped, &build_ctx) {
                Ok(items) => diagnostics = items,
                Err(error) => eprintln!("[plugin:{plugin_id}] diagnostics hook failed: {error}"),
            }
        }
    }
    if timed_out {
        log_text.push_str("\n[build timed out]\n");
    } else if cancelled {
        log_text.push_str("\n[build cancelled]\n");
    }

    let mut extra_failed = false;
    if success && !cancelled && !timed_out {
        let extra_timeout = timeout;
        for preview in profile.previews.iter().filter(|preview| preview.cmd.is_some()) {
            match run_preview_extra(&app, &ctx, &profile, preview, extra_timeout, &cancel) {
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

    cleanup_temp(&profile, &ctx);
    let ok = success && !cancelled && !timed_out && !extra_failed;
    let available: Vec<PreviewOutput> = preview_outputs
        .into_iter()
        .filter(|preview| Path::new(&preview.path).is_file())
        .collect();
    let artifact_path = available.first().map(|preview| preview.path.clone());
    Ok(BuildResult {
        ok,
        code,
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

fn read_log_file(profile: &Profile, ctx: &Ctx) -> Option<String> {
    let log_tmpl = profile.log.as_ref()?;
    let log_path = PathBuf::from(expand(log_tmpl, ctx));
    let text = fs::read_to_string(log_path).ok()?;
    (!text.trim().is_empty()).then_some(text)
}
