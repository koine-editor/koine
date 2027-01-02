use serde::Serialize;
use std::ffi::OsStr;
use std::io::Read as _;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::tool_paths::{self, ToolPaths};

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_COMMANDS: usize = 32;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolProbe {
    pub command: String,
    pub found: bool,
    pub version: String,
}

fn first_line(stdout: &str, stderr: &str) -> String {
    let text = if stdout.trim().is_empty() {
        stderr
    } else {
        stdout
    };
    let line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    line.chars().take(200).collect()
}

fn run_version(program: &OsStr, arg: &str, path_env: &OsStr) -> Result<(bool, String), std::io::Error> {
    let mut child = Command::new(program)
        .arg(arg)
        .env("PATH", path_env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() >= PROBE_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Ok((false, String::new()));
        }
        std::thread::sleep(Duration::from_millis(25));
    };
    let mut stdout = String::new();
    let mut stderr = String::new();
    if let Some(mut pipe) = child.stdout.take() {
        let _ = pipe.read_to_string(&mut stdout);
    }
    if let Some(mut pipe) = child.stderr.take() {
        let _ = pipe.read_to_string(&mut stderr);
    }
    Ok((status.success(), first_line(&stdout, &stderr)))
}

pub(super) fn probe_one_with(command: &str, paths: &ToolPaths) -> ToolProbe {
    let program = tool_paths::resolve_program(command, paths);
    let path_env = tool_paths::path_env(paths);
    let mut spawned = false;
    let mut fallback = String::new();
    for arg in ["--version", "-V", "-v"] {
        match run_version(&program, arg, &path_env) {
            Ok((ok, line)) => {
                spawned = true;
                if ok && !line.is_empty() {
                    return ToolProbe {
                        command: command.to_string(),
                        found: true,
                        version: line,
                    };
                }
                if fallback.is_empty() && !line.is_empty() {
                    fallback = line;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return ToolProbe {
                    command: command.to_string(),
                    found: false,
                    version: String::new(),
                };
            }
            Err(_) => {}
        }
    }
    ToolProbe {
        command: command.to_string(),
        found: spawned,
        version: fallback,
    }
}

pub(super) fn probe_blocking_with(commands: &[String], paths: &ToolPaths) -> Result<Vec<ToolProbe>, String> {
    if commands.len() > MAX_COMMANDS {
        return Err("too many tools to check".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for command in commands {
        let name = command.trim();
        if !tool_paths::valid_command(name) {
            return Err(format!("invalid tool command '{command}'"));
        }
        if seen.insert(name.to_string()) {
            out.push(probe_one_with(name, paths));
        }
    }
    Ok(out)
}

pub(super) fn probe_blocking(commands: &[String]) -> Result<Vec<ToolProbe>, String> {
    probe_blocking_with(commands, &tool_paths::current())
}

#[tauri::command]
pub async fn probe_tools(commands: Vec<String>) -> Result<Vec<ToolProbe>, String> {
    tauri::async_runtime::spawn_blocking(move || probe_blocking(&commands))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_tool_command_names() {
        assert!(tool_paths::valid_command("typst"));
        assert!(tool_paths::valid_command("asciidoctor-pdf"));
        assert!(tool_paths::valid_command("g++"));
        assert!(!tool_paths::valid_command(""));
        assert!(!tool_paths::valid_command("/usr/bin/typst"));
        assert!(!tool_paths::valid_command("../typst"));
        assert!(!tool_paths::valid_command("typst --version"));
        assert!(!tool_paths::valid_command("echo; rm"));
    }

    #[test]
    fn rejects_unsafe_commands_before_probing() {
        let bad = vec!["typst;rm".to_string()];
        assert!(probe_blocking(&bad).is_err());
        let too_many = vec!["a".to_string(); MAX_COMMANDS + 1];
        assert!(probe_blocking(&too_many).is_err());
    }

    #[test]
    fn missing_command_is_reported_as_not_found() {
        let result = probe_blocking_with(
            &["koine-tool-that-does-not-exist-xyz".to_string()],
            &ToolPaths::new(),
        )
        .unwrap();
        assert_eq!(result.len(), 1);
        assert!(!result[0].found);
        assert!(result[0].version.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn probes_custom_executable_and_directory_paths() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("koine-tool-path-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let script = |name: &str, version: &str| {
            let path = root.join(name);
            fs::write(&path, format!("#!/bin/sh\necho {name} {version}\n")).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        let renamed = script("latexmk-custom", "9.9.9");
        let mut paths = ToolPaths::new();
        paths.insert("latexmk".into(), renamed.to_string_lossy().into_owned());
        let probes = probe_blocking_with(&["latexmk".to_string()], &paths).unwrap();
        assert!(probes[0].found);
        assert_eq!(probes[0].version, "latexmk-custom 9.9.9");

        script("dir-tool", "1.2.3");
        let mut dir_paths = ToolPaths::new();
        dir_paths.insert("dir-tool".into(), root.to_string_lossy().into_owned());
        let probes = probe_blocking_with(&["dir-tool".to_string()], &dir_paths).unwrap();
        assert!(probes[0].found);
        assert_eq!(probes[0].version, "dir-tool 1.2.3");
        let _ = fs::remove_dir_all(&root);
    }
}
