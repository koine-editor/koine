use serde::Serialize;
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

use crate::build::{
    active_build, child_path, expand, kill_group, spawn_reader, terminate_group, BuildEvent,
    BuildResult, Ctx, Profile,
};
use crate::build_preview::expand_previews;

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
    let argv: Vec<String> = profile.cmd.iter().map(|s| expand(s, ctx)).collect();
    let artifact = profile.artifact.as_ref().map(|t| expand(t, ctx));
    let previews = expand_previews(profile, ctx);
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
        previews,
    })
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
            last.retain(|path, _| targets.iter().any(|target| target == path));
            for path in targets {
                let fingerprint = artifact_fingerprint(&path);
                if let Some(previous) = last.get(&path) {
                    if *previous != fingerprint {
                        if fingerprint.is_some() {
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

