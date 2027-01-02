use std::collections::{BTreeMap, HashSet};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub(crate) type ToolPaths = BTreeMap<String, String>;

static ACTIVE: OnceLock<Mutex<ToolPaths>> = OnceLock::new();

fn store() -> &'static Mutex<ToolPaths> {
    ACTIVE.get_or_init(|| Mutex::new(ToolPaths::new()))
}

pub(crate) fn valid_command(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'+'))
}

pub(crate) fn sanitize(input: ToolPaths) -> ToolPaths {
    let mut out = ToolPaths::new();
    for (command, path) in input {
        let command = command.trim();
        let path = path.trim();
        if !valid_command(command) || path.is_empty() || path.len() > 4096 || path.contains('\0') {
            continue;
        }
        out.insert(command.to_string(), path.to_string());
    }
    out
}

pub(crate) fn current() -> ToolPaths {
    store()
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub fn set_tool_paths(paths: ToolPaths) -> ToolPaths {
    let clean = sanitize(paths);
    if let Ok(mut guard) = store().lock() {
        *guard = clean.clone();
    }
    clean
}

fn custom_path<'a>(paths: &'a ToolPaths, program: &str) -> Option<&'a str> {
    let key = program.trim();
    if key.is_empty() || key.contains('/') || key.contains('\\') {
        return None;
    }
    paths.get(key).map(String::as_str).filter(|value| !value.is_empty())
}

pub(crate) fn resolve_program(program: &str, paths: &ToolPaths) -> OsString {
    let Some(value) = custom_path(paths, program) else {
        return program.into();
    };
    if Path::new(value).is_dir() {
        return program.into();
    }
    PathBuf::from(value).into_os_string()
}

pub(crate) fn path_env(paths: &ToolPaths) -> OsString {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for value in paths.values() {
        let path = Path::new(value);
        if path.is_dir() {
            dirs.push(path.to_path_buf());
        } else if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                dirs.push(parent.to_path_buf());
            }
        }
    }
    dirs.extend(std::env::split_paths(&crate::build::child_path()));
    let mut seen = HashSet::new();
    let unique: Vec<PathBuf> = dirs.into_iter().filter(|dir| seen.insert(dir.clone())).collect();
    std::env::join_paths(unique).unwrap_or_else(|_| crate::build::child_path())
}

pub(crate) fn program(program: &str) -> OsString {
    resolve_program(program, &current())
}

pub(crate) fn path_env_current() -> OsString {
    path_env(&current())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_and_resolves_tool_paths() {
        let mut raw = ToolPaths::new();
        raw.insert("latexmk".into(), "  /opt/tex/bin/latexmk  ".into());
        raw.insert("bad name".into(), "/tmp/x".into());
        raw.insert("empty".into(), "   ".into());
        let clean = sanitize(raw);
        assert_eq!(clean.len(), 1);
        assert_eq!(clean["latexmk"], "/opt/tex/bin/latexmk");
        assert!(valid_command("asciidoctor-pdf"));
        assert!(!valid_command("../latexmk"));
        assert_eq!(
            resolve_program("latexmk", &clean),
            OsString::from("/opt/tex/bin/latexmk")
        );
        assert_eq!(resolve_program("xelatex", &clean), OsString::from("xelatex"));
        let mut dirs = ToolPaths::new();
        dirs.insert("typst".into(), "/tmp".into());
        assert_eq!(resolve_program("typst", &dirs), OsString::from("typst"));
        let env = path_env(&clean).to_string_lossy().into_owned();
        assert!(env.starts_with("/opt/tex/bin"));
    }
}
