use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::Emitter;

use crate::build::{
    ensure_out_for_argv, expand, kill_group, load_profile, source_ctx, spawn_reader,
    terminate_group, BuildEvent, Ctx, PreviewOutput, Profile, apply_env_prepend};
use crate::plugin_lua::PreviewSpec;

pub(crate) fn normalize_profile(profile: &mut Profile) {
    if profile.previews.is_empty() {
        if let Some(artifact) = &profile.artifact {
            profile.previews.push(PreviewSpec {
                kind: "pdf".into(),
                artifact: artifact.clone(),
                cmd: None,
                stdout: None,
            });
        }
    }
    if profile.artifact.is_none() {
        profile.artifact = profile.previews.first().map(|preview| preview.artifact.clone());
    }
}

pub(crate) fn expand_previews(profile: &Profile, ctx: &Ctx) -> Vec<PreviewOutput> {
    let mut out: Vec<PreviewOutput> = profile
        .previews
        .iter()
        .map(|preview| PreviewOutput {
            kind: preview.kind.clone(),
            path: expand(&preview.artifact, ctx),
        })
        .collect();
    if out.is_empty() {
        if let Some(artifact) = &profile.artifact {
            out.push(PreviewOutput {
                kind: "pdf".into(),
                path: expand(artifact, ctx),
            });
        }
    }
    out
}

pub(crate) fn resolved_previews(
    source: &Path,
    profile_override: Option<&str>,
) -> Result<Vec<PreviewOutput>, String> {
    let mut ctx = source_ctx(source)?;
    let profile = load_profile(source, profile_override)?;
    if !profile.id.is_empty() {
        crate::build::attach_plugin_dirs(&mut ctx, &profile.id);
    }
    Ok(expand_previews(&profile, &ctx))
}


pub(crate) fn run_preview_extra(
    app: &tauri::AppHandle,
    ctx: &Ctx,
    profile: &Profile,
    preview: &PreviewSpec,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<(bool, String), String> {
    let template = preview
        .cmd
        .as_ref()
        .ok_or_else(|| "preview has no command".to_string())?;
    let argv: Vec<String> = template.iter().map(|s| expand(s, ctx)).collect();
    if argv.is_empty() || argv[0].trim().is_empty() {
        return Err("empty preview command".into());
    }
    let mut command = Command::new(crate::tool_paths::program(&argv[0]));
    command.args(&argv[1..]).current_dir(&ctx.dir);
    apply_env_prepend(&mut command, profile, ctx);
    command
        .env("PATH", crate::tool_paths::path_env_current())
        .stdin(Stdio::null())
        .stderr(Stdio::piped());
    if let Some(stdout_tmpl) = &preview.stdout {
        let stdout_path = PathBuf::from(expand(stdout_tmpl, ctx));
        if let Some(parent) = stdout_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let file = fs::File::create(&stdout_path).map_err(|e| e.to_string())?;
        command.stdout(Stdio::from(file));
    } else {
        command.stdout(Stdio::piped());
    }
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
    let (tx, rx) = mpsc::channel::<BuildEvent>();
    let mut threads = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        threads.push(spawn_reader(stdout, "stdout", tx.clone()));
    }
    if let Some(stderr) = child.stderr.take() {
        threads.push(spawn_reader(stderr, "stderr", tx.clone()));
    }
    drop(tx);
    let started = Instant::now();
    let mut cancelled = false;
    let mut timed_out = false;
    let mut hard_killed = false;
    let mut kill_deadline: Option<Instant> = None;
    let status = loop {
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
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None => std::thread::sleep(Duration::from_millis(25)),
        }
    };
    for handle in threads {
        let _ = handle.join();
    }
    let mut text = String::new();
    while let Ok(event) = rx.try_recv() {
        let _ = app.emit("build-line", &event);
        text.push_str(&event.line);
        text.push('\n');
    }
    Ok((status.success() && !cancelled && !timed_out, text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin_lua::PreviewSpec;

    fn ctx() -> Ctx {
        Ctx {
            file: "/tmp/doc.1".into(),
            name: "doc.1".into(),
            stem: "doc".into(),
            dir: "/tmp".into(),
            out: "/tmp/.koine".into(),
            macro_dir: String::new(),
        }
    }

    #[test]
    fn normalizes_default_pdf_preview() {
        let mut profile = Profile {
            id: "demo".into(),
            cmd: vec!["true".into()],
            artifact: Some("{out}/{stem}.pdf".into()),
            stdout: None,
            log: None,
            log_format: None,
            watch: false,
            watch_rebuild: false,
            timeout_secs: 60,
            previews: Vec::new(),
            env_prepend: Default::default(),
            rerun: false,
            cleanup: Vec::new(),
        };
        normalize_profile(&mut profile);
        assert_eq!(profile.previews.len(), 1);
        assert_eq!(profile.previews[0].kind, "pdf");
        let previews = expand_previews(&profile, &ctx());
        assert_eq!(previews[0].path, "/tmp/.koine/doc.pdf");
    }

    #[test]
    fn expands_declared_previews_in_order() {
        let profile = Profile {
            id: "man".into(),
            cmd: vec!["true".into()],
            artifact: Some("{out}/{stem}.html".into()),
            stdout: None,
            log: None,
            log_format: None,
            watch: false,
            watch_rebuild: false,
            timeout_secs: 60,
            env_prepend: Default::default(),
            rerun: false,
            cleanup: Vec::new(),
            previews: vec![
                PreviewSpec {
                    kind: "html".into(),
                    artifact: "{out}/{stem}.html".into(),
                    cmd: None,
                    stdout: None,
                },
                PreviewSpec {
                    kind: "text".into(),
                    artifact: "{out}/{stem}.txt".into(),
                    cmd: Some(vec!["mandoc".into()]),
                    stdout: None,
                },
            ],
        };
        let previews = expand_previews(&profile, &ctx());
        assert_eq!(previews.len(), 2);
        assert_eq!(previews[0].kind, "html");
        assert_eq!(previews[1].path, "/tmp/.koine/doc.txt");
    }
}
