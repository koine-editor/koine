use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};
use tauri::Emitter;

use crate::build::{
    active_build, apply_env_prepend, ensure_out_for_argv, expand, kill_group,
    spawn_reader, terminate_group, BuildEvent, Ctx, Profile,
};

pub(crate) struct PassOutcome {
    pub(crate) success: bool,
    pub(crate) code: i32,
    pub(crate) output: String,
    pub(crate) cancelled: bool,
    pub(crate) timed_out: bool,
}

pub(crate) fn run_command_pass(
    app: &tauri::AppHandle,
    argv: &[String],
    ctx: &Ctx,
    profile: &Profile,
    cancel: &Arc<AtomicBool>,
    deadline: Instant,
) -> Result<PassOutcome, String> {
    if cancel.load(Ordering::SeqCst) {
        return Ok(PassOutcome {
            success: false,
            code: -1,
            output: String::new(),
            cancelled: true,
            timed_out: false,
        });
    }
    let mut command = Command::new(crate::tool_paths::program(&argv[0]));
    command
        .args(&argv[1..])
        .current_dir(&ctx.dir);
    apply_env_prepend(&mut command, profile, ctx);
    command
        .env("PATH", crate::tool_paths::path_env_current())
        .stdin(Stdio::null())
        .stderr(Stdio::piped());

    if let Some(stdout_tmpl) = &profile.stdout {
        let stdout_path = PathBuf::from(expand(stdout_tmpl, ctx));
        if let Some(parent) = stdout_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let file = fs::File::create(&stdout_path).map_err(|e| e.to_string())?;
        command.stdout(Stdio::from(file));
    } else {
        command.stdout(Stdio::piped());
    }

    ensure_out_for_argv(ctx, argv);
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
        let Some(active) = guard.as_mut() else {
            terminate_group(pid);
            #[cfg(not(unix))]
            {
                let _ = child.kill();
            }
            let _ = child.wait();
            return Err("build slot was released before start".into());
        };
        active.pid = pid;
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
        if !cancelled && !timed_out && Instant::now() >= deadline {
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
    if let Ok(mut guard) = active_build().lock() {
        if let Some(active) = guard.as_mut() {
            if active.pid == pid {
                active.pid = 0;
            }
        }
    }

    Ok(PassOutcome {
        success: status.success(),
        code: status.code().unwrap_or(-1),
        output,
        cancelled,
        timed_out,
    })
}
