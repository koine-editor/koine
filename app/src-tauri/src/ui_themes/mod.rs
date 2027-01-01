use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};
use tauri::Emitter;

use crate::plugin_package::validate_relative_path;

mod assets;
mod package;

use assets::inline_assets;
use package::{
    parse_manifest, read_limited, read_theme_package, require_section, MAX_CSS_BYTES,
    MAX_MANIFEST_BYTES, MAX_PACKAGE_TOTAL, MANIFEST_FILE,
};
#[cfg(test)]
use assets::percent_decode;
#[cfg(test)]
use package::valid_manifest_id;

const WATCH_INTERVAL: Duration = Duration::from_millis(700);
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiThemeInfo {
    pub id: String,
    pub name: String,
}


pub fn ui_themes_dir() -> Result<PathBuf, String> {
    Ok(crate::paths::config_dir()?.join("themes").join("ui"))
}

pub fn document_themes_dir() -> Result<PathBuf, String> {
    Ok(crate::paths::config_dir()?.join("themes").join("document"))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn list_in(dir: &Path, kind: &str) -> Result<Vec<UiThemeInfo>, String> {
    let mut out: Vec<UiThemeInfo> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(out),
        Err(error) => return Err(format!("{}: {error}", dir.display())),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let manifest_path = path.join(MANIFEST_FILE);
            let Ok(text) = read_limited(&manifest_path, MAX_MANIFEST_BYTES) else {
                continue;
            };
            let Ok(manifest) = parse_manifest(&text) else {
                continue;
            };
            let valid_section = match kind {
                "interface" => manifest.interface.is_some(),
                "document" => manifest.document.is_some(),
                _ => false,
            };
            if manifest.kind != kind || !valid_section {
                continue;
            }
            if seen.insert(manifest.id.clone()) {
                out.push(UiThemeInfo {
                    id: manifest.id,
                    name: manifest.name,
                });
            }
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("css") || !path.is_file() {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !valid_id(id) || seen.contains(id) {
            continue;
        }
        seen.insert(id.to_string());
        out.push(UiThemeInfo {
            id: id.to_string(),
            name: id.to_string(),
        });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

fn read_in(dir: &Path, id: &str, kind: &str) -> Result<String, String> {
    if !valid_id(id) {
        return Err("invalid interface style id".to_string());
    }
    let theme_dir = dir.join(id);
    if theme_dir.is_dir() {
        let manifest_text = read_limited(&theme_dir.join(MANIFEST_FILE), MAX_MANIFEST_BYTES)?;
        let manifest = parse_manifest(&manifest_text)?;
        let section = require_section(&manifest, kind)?;
        if !validate_relative_path(&section.entry) {
            return Err("theme entry path is invalid".into());
        }
        let css_path = theme_dir.join(&section.entry);
        let css = read_limited(&css_path, MAX_CSS_BYTES)?;
        let base = css_path.parent().unwrap_or(&theme_dir);
        return Ok(inline_assets(&css, base));
    }
    let legacy = dir.join(format!("{id}.css"));
    if legacy.is_file() {
        return read_limited(&legacy, MAX_CSS_BYTES);
    }
    Err(format!("interface style '{id}' was not found"))
}

fn import_in(dir: &Path, source: &Path, kind: &str) -> Result<UiThemeInfo, String> {
    let meta = fs::metadata(source).map_err(|e| format!("{}: {e}", source.display()))?;
    if !meta.is_file() {
        return Err(format!("not a file: {}", source.display()));
    }
    if meta.len() > MAX_PACKAGE_TOTAL * 2 {
        return Err("theme package file is too large".into());
    }
    let bytes = fs::read(source).map_err(|e| format!("{}: {e}", source.display()))?;
    let package = read_theme_package(&bytes, kind)?;
    let id = package.manifest.id.clone();
    let name = package.manifest.name.clone();
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let nonce = format!(
        "{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let staging = dir.join(format!(".{id}.staging-{nonce}"));
    let backup = dir.join(format!(".{id}.backup-{nonce}"));
    let target = dir.join(&id);
    let write_result = (|| -> Result<(), String> {
        fs::create_dir_all(&staging).map_err(|e| format!("{}: {e}", staging.display()))?;
        for (relative, data) in &package.files {
            let path = staging.join(relative);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
            }
            fs::write(&path, data).map_err(|e| format!("{}: {e}", path.display()))?;
        }
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_dir_all(&staging);
        return Err(error);
    }
    let had_existing = target.exists();
    if had_existing {
        if let Err(error) = fs::rename(&target, &backup) {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!("cannot replace existing theme: {error}"));
        }
    }
    if let Err(error) = fs::rename(&staging, &target) {
        if had_existing {
            let _ = fs::rename(&backup, &target);
        }
        let _ = fs::remove_dir_all(&staging);
        return Err(format!("cannot install theme: {error}"));
    }
    if had_existing {
        let _ = fs::remove_dir_all(&backup);
    }
    let legacy = dir.join(format!("{id}.css"));
    if legacy.is_file() {
        let _ = fs::remove_file(legacy);
    }
    Ok(UiThemeInfo { id, name })
}

fn remove_in(dir: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("invalid interface style id".to_string());
    }
    let theme_dir = dir.join(id);
    if theme_dir.is_dir() {
        fs::remove_dir_all(&theme_dir).map_err(|e| format!("{}: {e}", theme_dir.display()))?;
    }
    let legacy = dir.join(format!("{id}.css"));
    match fs::remove_file(&legacy) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("{}: {error}", legacy.display())),
    }
}

// shortcut: relative @import is not expanded on import; add recursive inlining if themes need it
fn collect_fingerprint(base: &Path, dir: &Path, files: &mut Vec<(String, u64, u128)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            collect_fingerprint(base, &path, files);
            continue;
        }
        let relative = path
            .strip_prefix(base)
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_default();
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        files.push((relative, meta.len(), modified));
    }
}

fn fingerprint(dir: &Path) -> Vec<(String, u64, u128)> {
    let mut files = Vec::new();
    collect_fingerprint(dir, dir, &mut files);
    files.sort();
    files
}

fn watch_dir(app: tauri::AppHandle, dir: PathBuf, event: &'static str) {
    let _ = fs::create_dir_all(&dir);
    std::thread::spawn(move || {
        let mut last = fingerprint(&dir);
        loop {
            std::thread::sleep(WATCH_INTERVAL);
            let current = fingerprint(&dir);
            if current != last {
                last = current;
                let _ = app.emit(event, ());
            }
        }
    });
}

pub fn watch(app: tauri::AppHandle) {
    if let Ok(dir) = ui_themes_dir() {
        watch_dir(app.clone(), dir, "ui-themes-changed");
    }
    if let Ok(dir) = document_themes_dir() {
        watch_dir(app, dir, "document-themes-changed");
    }
}

fn open_folder(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let mut command = std::process::Command::new("explorer");
    command
        .arg(dir)
        .spawn()
        .map_err(|e| format!("failed to open {}: {e}", dir.display()))?;
    Ok(())
}

#[tauri::command]
pub fn ui_themes_list() -> Result<Vec<UiThemeInfo>, String> {
    list_in(&ui_themes_dir()?, "interface")
}

#[tauri::command]
pub fn ui_theme_read(id: String) -> Result<String, String> {
    read_in(&ui_themes_dir()?, &id, "interface")
}

#[tauri::command]
pub fn ui_theme_import(path: String) -> Result<UiThemeInfo, String> {
    import_in(&ui_themes_dir()?, Path::new(&path), "interface")
}

#[tauri::command]
pub fn ui_theme_remove(id: String) -> Result<(), String> {
    remove_in(&ui_themes_dir()?, &id)
}

#[tauri::command]
pub fn ui_themes_open_folder() -> Result<(), String> {
    open_folder(&ui_themes_dir()?)
}

#[tauri::command]
pub fn document_themes_list() -> Result<Vec<UiThemeInfo>, String> {
    list_in(&document_themes_dir()?, "document")
}

#[tauri::command]
pub fn document_theme_read(id: String) -> Result<String, String> {
    read_in(&document_themes_dir()?, &id, "document")
}

#[tauri::command]
pub fn document_theme_import(path: String) -> Result<UiThemeInfo, String> {
    import_in(&document_themes_dir()?, Path::new(&path), "document")
}

#[tauri::command]
pub fn document_theme_remove(id: String) -> Result<(), String> {
    remove_in(&document_themes_dir()?, &id)
}

#[tauri::command]
pub fn document_themes_open_folder() -> Result<(), String> {
    open_folder(&document_themes_dir()?)
}


#[cfg(test)]
mod tests;
