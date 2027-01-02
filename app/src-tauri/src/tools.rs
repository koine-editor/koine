use serde::Serialize;
use std::io::Read as _;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_COMMANDS: usize = 32;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolProbe {
    pub command: String,
    pub found: bool,
    pub version: String,
}

fn valid_command(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'+'))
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

fn run_version(command: &str, arg: &str) -> Result<(bool, String), std::io::Error> {
    let mut child = Command::new(command)
        .arg(arg)
        .env("PATH", crate::build::child_path())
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

pub(super) fn probe_one(command: &str) -> ToolProbe {
    let mut spawned = false;
    let mut fallback = String::new();
    for arg in ["--version", "-V", "-v"] {
        match run_version(command, arg) {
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

pub(super) fn probe_blocking(commands: &[String]) -> Result<Vec<ToolProbe>, String> {
    if commands.len() > MAX_COMMANDS {
        return Err("too many tools to check".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for command in commands {
        let name = command.trim();
        if !valid_command(name) {
            return Err(format!("invalid tool command '{command}'"));
        }
        if seen.insert(name.to_string()) {
            out.push(probe_one(name));
        }
    }
    Ok(out)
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
        assert!(valid_command("typst"));
        assert!(valid_command("asciidoctor-pdf"));
        assert!(valid_command("g++"));
        assert!(!valid_command(""));
        assert!(!valid_command("/usr/bin/typst"));
        assert!(!valid_command("../typst"));
        assert!(!valid_command("typst --version"));
        assert!(!valid_command("echo; rm"));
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
        let result = probe_blocking(&["koine-tool-that-does-not-exist-xyz".to_string()]).unwrap();
        assert_eq!(result.len(), 1);
        assert!(!result[0].found);
        assert!(result[0].version.is_empty());
    }
}
