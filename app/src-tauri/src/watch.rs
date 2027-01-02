use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

use crate::build::{
    active_build, apply_env_prepend, cleanup_temp, ensure_out_for_argv, expand,
    kill_group, spawn_reader, terminate_group, BuildEvent, BuildResult, Ctx, Profile,
};
use crate::build_preview::{expand_previews, run_preview_extra};

pub(crate) struct ActiveWatch {
    pub(crate) pid: u32,
    pub(crate) cancel: Arc<AtomicBool>,
}

pub(crate) fn active_watch() -> &'static Mutex<Option<ActiveWatch>> {
    static ACTIVE: OnceLock<Mutex<Option<ActiveWatch>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(None))
}

pub(crate) fn stop_active_watch() {
    if let Ok(mut guard) = active_watch().lock() {
        if let Some(watch) = guard.take() {
            watch.cancel.store(true, Ordering::SeqCst);
            terminate_group(watch.pid);
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct WatchStateEvent {
    running: bool,
    path: String,
    code: Option<i32>,
    cancelled: bool,
    error: Option<String>,
}

pub(crate) fn watch_start_sync(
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
    if profile.watch_rebuild {
        return watch_rebuild_start(app, ctx, profile, source_path);
    }
    let argv: Vec<String> = profile.cmd.iter().map(|s| expand(s, ctx)).collect();
    let artifact = profile.artifact.as_ref().map(|t| expand(t, ctx));
    let previews = expand_previews(profile, ctx);
    let mut command = Command::new(crate::tool_paths::program(&argv[0]));
    command.args(&argv[1..]).current_dir(&ctx.dir);
    apply_env_prepend(&mut command, profile, ctx);
    command
        .env("PATH", crate::tool_paths::path_env_current())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    ensure_out_for_argv(ctx, &argv);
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
        previews,
    })
}

fn watch_rebuild_start(
    app: tauri::AppHandle,
    ctx: &Ctx,
    profile: &Profile,
    source_path: &str,
) -> Result<BuildResult, String> {
    let previews = expand_previews(profile, ctx);
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut guard = active_watch()
            .lock()
            .map_err(|_| "watch lock poisoned".to_string())?;
        if guard.is_some() {
            return Err("a watch is already running".into());
        }
        *guard = Some(ActiveWatch {
            pid: 0,
            cancel: cancel.clone(),
        });
    }
    let app_handle = app.clone();
    let ctx_owned = Ctx {
        file: ctx.file.clone(),
        name: ctx.name.clone(),
        stem: ctx.stem.clone(),
        dir: ctx.dir.clone(),
        out: ctx.out.clone(),
            macro_dir: String::new(),
    };
    let profile_owned = profile.clone();
    let source = source_path.to_string();
    std::thread::spawn(move || {
        let mut last;
        loop {
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            let ok = run_watch_once(&app_handle, &ctx_owned, &profile_owned, &cancel);
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            if ok {
                let timeout = Duration::from_secs(profile_owned.timeout_secs.max(1));
                for preview in profile_owned.previews.iter().filter(|preview| preview.cmd.is_some()) {
                    if cancel.load(Ordering::SeqCst) {
                        break;
                    }
                    if let Err(error) =
                        run_preview_extra(&app_handle, &ctx_owned, &profile_owned, preview, timeout, &cancel)
                    {
                        let _ = app_handle.emit(
                            "build-line",
                            &BuildEvent {
                                stream: "stderr".into(),
                                line: format!("preview '{}' failed: {error}", preview.kind),
                            },
                        );
                    }
                }
                cleanup_temp(&profile_owned, &ctx_owned);
            }
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            last = artifact_fingerprint(&source);
            loop {
                if cancel.load(Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(150));
                let current = artifact_fingerprint(&source);
                if current != last {
                    break;
                }
            }
        }
        if let Ok(mut guard) = active_watch().lock() {
            if guard
                .as_ref()
                .is_some_and(|watch| Arc::ptr_eq(&watch.cancel, &cancel))
            {
                *guard = None;
            }
        }
        let _ = app_handle.emit(
            "watch-state",
            &WatchStateEvent {
                running: false,
                path: source,
                code: None,
                cancelled: cancel.load(Ordering::SeqCst),
                error: None,
            },
        );
    });
    Ok(BuildResult {
        ok: true,
        code: 0,
        log: String::new(),
        artifact: previews
            .first()
            .map(|preview| preview.path.clone())
            .filter(|path| Path::new(path).is_file()),
        artifact_path: previews.first().map(|preview| preview.path.clone()),
        diagnostics: Vec::new(),
        cancelled: false,
        timed_out: false,
        watching: true,
        previews,
    })
}

fn run_watch_once(
    app: &tauri::AppHandle,
    ctx: &Ctx,
    profile: &Profile,
    cancel: &AtomicBool,
) -> bool {
    if profile.cmd.is_empty() {
        return false;
    }
    let argv: Vec<String> = profile.cmd.iter().map(|s| expand(s, ctx)).collect();
    if argv[0].trim().is_empty() {
        return false;
    }
    let mut command = Command::new(crate::tool_paths::program(&argv[0]));
    command.args(&argv[1..]).current_dir(&ctx.dir);
    apply_env_prepend(&mut command, profile, ctx);
    command
        .env("PATH", crate::tool_paths::path_env_current())
        .stdin(Stdio::null())
        .stderr(Stdio::piped());
    ensure_out_for_argv(ctx, &argv);
    if let Some(stdout_tmpl) = &profile.stdout {
        let stdout_path = PathBuf::from(expand(stdout_tmpl, ctx));
        if let Some(parent) = stdout_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        match fs::File::create(&stdout_path) {
            Ok(file) => {
                command.stdout(Stdio::from(file));
            }
            Err(error) => {
                let _ = app.emit(
                    "build-line",
                    &BuildEvent {
                        stream: "stderr".into(),
                        line: format!("cannot write {}: {error}", stdout_path.display()),
                    },
                );
                return false;
            }
        }
    } else {
        command.stdout(Stdio::piped());
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            let _ = app.emit(
                "build-line",
                &BuildEvent {
                    stream: "stderr".into(),
                    line: format!("failed to start {}: {error}", argv[0]),
                },
            );
            return false;
        }
    };
    let pid = child.id();
    if let Ok(mut guard) = active_watch().lock() {
        if let Some(watch) = guard.as_mut() {
            watch.pid = pid;
        }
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
    let timeout = Duration::from_secs(profile.timeout_secs.max(1));
    let started = Instant::now();
    let mut cancelled = false;
    let mut timed_out = false;
    let mut hard_killed = false;
    let mut kill_deadline: Option<Instant> = None;
    let success = loop {
        while let Ok(event) = rx.try_recv() {
            let _ = app.emit("build-line", &event);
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
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) => {}
            Err(_) => break false,
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    for handle in threads {
        let _ = handle.join();
    }
    while let Ok(event) = rx.try_recv() {
        let _ = app.emit("build-line", &event);
    }
    if let Ok(mut guard) = active_watch().lock() {
        if let Some(watch) = guard.as_mut() {
            if watch.pid == pid {
                watch.pid = 0;
            }
        }
    }
    success && !cancelled && !timed_out
}

static ARTIFACT_TARGET: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

pub(crate) fn artifact_target() -> &'static Mutex<Vec<String>> {
    ARTIFACT_TARGET.get_or_init(|| Mutex::new(Vec::new()))
}

fn set_watched_targets(paths: Vec<String>) {
    if let Ok(mut guard) = artifact_target().lock() {
        let mut seen = std::collections::HashSet::new();
        *guard = paths
            .into_iter()
            .filter(|path| !path.is_empty() && seen.insert(path.clone()))
            .collect();
    }
}

#[tauri::command]
pub fn watch_artifact(path: Option<String>) {
    set_watched_targets(path.into_iter().collect());
}

#[tauri::command]
pub fn watch_previews(paths: Vec<String>) {
    set_watched_targets(paths);
}

pub(crate) fn artifact_fingerprint(path: &str) -> Option<(u64, u128)> {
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

fn should_emit_artifact_change(
    previous: &Option<(u64, u128)>,
    current: &Option<(u64, u128)>,
    building: bool,
) -> bool {
    previous != current && current.is_some() && !building
}

pub(crate) fn watch_artifacts(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut last: std::collections::HashMap<String, Option<(u64, u128)>> =
            std::collections::HashMap::new();
        loop {
            std::thread::sleep(Duration::from_millis(500));
            let targets = artifact_target()
                .lock()
                .ok()
                .map(|guard| guard.clone())
                .unwrap_or_default();
            let building = active_build()
                .lock()
                .map(|guard| guard.is_some())
                .unwrap_or(false);
            last.retain(|path, _| targets.iter().any(|target| target == path));
            for path in targets {
                let fingerprint = artifact_fingerprint(&path);
                if let Some(previous) = last.get(&path) {
                    if *previous != fingerprint {
                        if should_emit_artifact_change(previous, &fingerprint, building) {
                            let _ = app.emit("artifact-changed", &path);
                        }
                        last.insert(path, fingerprint);
                    }
                } else {
                    last.insert(path, fingerprint);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::should_emit_artifact_change;

    #[test]
    fn suppresses_artifact_changes_while_building() {
        let old = Some((10, 1));
        let new = Some((20, 2));
        assert!(!should_emit_artifact_change(&old, &new, true));
        assert!(should_emit_artifact_change(&old, &new, false));
        assert!(!should_emit_artifact_change(&old, &None, false));
        assert!(!should_emit_artifact_change(&old, &old, false));
    }
}

