use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};
use tauri::Emitter;

use crate::plugin_package::{
    check_api, validate_relative_path, verify_signature, SignatureBlock, SignatureInfo,
};

const MAX_CSS_BYTES: u64 = 8 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;
const MAX_ASSET_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ASSET_TOTAL: u64 = 48 * 1024 * 1024;
const MAX_PACKAGE_TOTAL: u64 = 64 * 1024 * 1024;
const MAX_PACKAGE_FILE: u64 = 32 * 1024 * 1024;
const MAX_PACKAGE_ENTRIES: usize = 4096;
const WATCH_INTERVAL: Duration = Duration::from_millis(700);
const MANIFEST_FILE: &str = "manifest.toml";
const SIGNATURE_FILE: &str = "koine-signature.toml";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiThemeInfo {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
struct ThemeManifest {
    #[serde(default)]
    schema: u32,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    api: String,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    interface: Option<ThemeSection>,
}

#[derive(Debug, Deserialize)]
struct ThemeSection {
    #[serde(default)]
    entry: String,
}

struct ThemePackage {
    manifest: ThemeManifest,
    files: Vec<(String, Vec<u8>)>,
    #[allow(dead_code)]
    signature: Option<SignatureInfo>,
}

pub fn ui_themes_dir() -> Result<PathBuf, String> {
    Ok(crate::paths::config_dir()?.join("themes").join("ui"))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn valid_manifest_id(id: &str) -> bool {
    let mut bytes = id.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    id.len() <= 64
        && (first.is_ascii_lowercase() || first.is_ascii_digit())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'))
}

fn read_limited(path: &Path, max: u64) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("not a file: {}", path.display()));
    }
    if meta.len() > max {
        return Err(format!("file is too large: {}", path.display()));
    }
    fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))
}

fn parse_manifest(text: &str) -> Result<ThemeManifest, String> {
    let manifest: ThemeManifest =
        toml::from_str(text).map_err(|e| format!("invalid theme manifest: {e}"))?;
    if manifest.schema != 1 {
        return Err(format!(
            "unsupported theme manifest schema {}",
            manifest.schema
        ));
    }
    if !valid_manifest_id(&manifest.id) {
        return Err(format!("invalid theme id '{}'", manifest.id));
    }
    if manifest.name.trim().is_empty() {
        return Err("theme manifest has no name".into());
    }
    if manifest.api.trim().is_empty() {
        return Err("theme manifest has no api version".into());
    }
    check_api(&manifest.id, &manifest.api)?;
    Ok(manifest)
}

fn require_interface(manifest: &ThemeManifest) -> Result<&ThemeSection, String> {
    match manifest.kind.as_str() {
        "interface" => manifest
            .interface
            .as_ref()
            .ok_or_else(|| "theme manifest is missing its [interface] section".to_string()),
        "document" => Err(
            "this package is a document theme, not an interface theme; import it under Settings -> Editor -> Editor theme"
                .into(),
        ),
        "language" => Err(
            "this package is a language plugin, not an interface theme; import it under Settings -> Plugins"
                .into(),
        ),
        other => Err(format!(
            "unsupported theme package kind '{other}'; expected kind = \"interface\""
        )),
    }
}

fn resolve_reference(entry: &str, raw: &str) -> Result<String, String> {
    let cleaned = raw.split(['?', '#']).next().unwrap_or(raw).trim();
    let decoded =
        percent_decode(cleaned).ok_or_else(|| format!("invalid asset path '{raw}' in theme CSS"))?;
    if decoded.is_empty()
        || decoded.starts_with('/')
        || decoded.contains('\\')
        || decoded.contains(':')
    {
        return Err(format!("unsafe asset path '{raw}' in theme CSS"));
    }
    let mut segments: Vec<String> = Vec::new();
    if let Some(index) = entry.rfind('/') {
        for part in entry[..index].split('/') {
            if !part.is_empty() {
                segments.push(part.to_string());
            }
        }
    }
    for part in decoded.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if segments.pop().is_none() {
                    return Err(format!("asset path '{raw}' escapes the theme package"));
                }
            }
            value => segments.push(value.to_string()),
        }
    }
    if segments.is_empty() {
        return Err(format!("asset path '{raw}' is empty"));
    }
    Ok(segments.join("/"))
}

fn validate_theme_css(entry: &str, bytes: &[u8], files: &[(String, Vec<u8>)]) -> Result<(), String> {
    let css = std::str::from_utf8(bytes).map_err(|_| "theme CSS is not valid UTF-8".to_string())?;
    let lower_css = css.to_ascii_lowercase();
    if lower_css.contains("@import") {
        return Err("theme CSS must not use @import".into());
    }
    let names: HashSet<&str> = files.iter().map(|(name, _)| name.as_str()).collect();
    let lower = css.to_ascii_lowercase();
    let mut cursor = 0usize;
    while let Some(offset) = lower[cursor..].find("url(") {
        let start = cursor + offset;
        let Some((raw, end)) = url_argument(css, start + 4) else {
            break;
        };
        cursor = end;
        let value = raw.trim();
        let lower_value = value.to_ascii_lowercase();
        if value.is_empty() || lower_value.starts_with("data:") || value.starts_with('#') {
            continue;
        }
        if lower_value.starts_with("http:")
            || lower_value.starts_with("https:")
            || lower_value.starts_with("//")
        {
            return Err(format!("theme CSS must not reference remote resources: {raw}"));
        }
        let target = resolve_reference(entry, value)?;
        if !names.contains(target.as_str()) {
            return Err(format!("theme CSS references a missing asset: {raw}"));
        }
    }
    Ok(())
}

fn read_theme_package(bytes: &[u8]) -> Result<ThemePackage, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("not a valid .kns theme package: {e}"))?;
    if archive.len() > MAX_PACKAGE_ENTRIES {
        return Err(format!(
            "theme package has too many entries (limit {MAX_PACKAGE_ENTRIES})"
        ));
    }
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut signature: Option<SignatureInfo> = None;
    let mut total: u64 = 0;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("cannot read theme package entry: {e}"))?;
        let raw_name = entry.name().to_string();
        if entry.is_dir() {
            let trimmed = raw_name.trim_end_matches('/');
            if !trimmed.is_empty() && !validate_relative_path(trimmed) {
                return Err(format!("theme package contains an unsafe path '{raw_name}'"));
            }
            continue;
        }
        if !validate_relative_path(&raw_name) {
            return Err(format!("theme package contains an unsafe path '{raw_name}'"));
        }
        if !seen.insert(raw_name.clone()) {
            return Err(format!("theme package contains duplicate entry '{raw_name}'"));
        }
        if entry.size() > MAX_PACKAGE_FILE {
            return Err(format!("theme package entry '{raw_name}' is too large"));
        }
        let mut data = Vec::new();
        entry
            .by_ref()
            .take(MAX_PACKAGE_FILE + 1)
            .read_to_end(&mut data)
            .map_err(|e| format!("cannot read theme package entry '{raw_name}': {e}"))?;
        if data.len() as u64 > MAX_PACKAGE_FILE {
            return Err(format!("theme package entry '{raw_name}' is too large"));
        }
        total += data.len() as u64;
        if total > MAX_PACKAGE_TOTAL {
            return Err("theme package exceeds the 64 MiB extraction limit".into());
        }
        if raw_name == SIGNATURE_FILE {
            if signature.is_some() {
                return Err(format!("theme package contains more than one {SIGNATURE_FILE}"));
            }
            let text = String::from_utf8(data)
                .map_err(|_| format!("{SIGNATURE_FILE} is not valid UTF-8"))?;
            let block: SignatureBlock = toml::from_str(&text)
                .map_err(|e| format!("invalid {SIGNATURE_FILE}: {e}"))?;
            signature = Some(block.signature);
        } else {
            files.push((raw_name, data));
        }
    }
    let manifest_bytes = files
        .iter()
        .find(|(name, _)| name == MANIFEST_FILE)
        .map(|(_, data)| data)
        .ok_or_else(|| "theme package is missing manifest.toml at its root".to_string())?;
    let manifest_text = std::str::from_utf8(manifest_bytes)
        .map_err(|_| "manifest.toml is not valid UTF-8".to_string())?;
    let manifest = parse_manifest(manifest_text)?;
    let section = require_interface(&manifest)?;
    if !validate_relative_path(&section.entry) {
        return Err(format!(
            "theme manifest entry '{}' must be a relative path inside the package",
            section.entry
        ));
    }
    let entry = files
        .iter()
        .find(|(name, _)| name == &section.entry)
        .ok_or_else(|| format!("theme package is missing its entry file '{}'", section.entry))?;
    if entry.1.len() as u64 > MAX_CSS_BYTES {
        return Err(format!(
            "theme entry '{}' is too large",
            section.entry
        ));
    }
    validate_theme_css(&section.entry, &entry.1, &files)?;
    if let Some(icon) = &manifest.icon {
        if !validate_relative_path(icon) {
            return Err(format!("theme icon '{icon}' must be a relative path"));
        }
        if !files.iter().any(|(name, _)| name == icon) {
            return Err(format!("theme package is missing its icon file '{icon}'"));
        }
    }
    if let Some(info) = &signature {
        verify_signature(info, &files)
            .map_err(|e| format!("signature verification failed: {e}"))?;
    }
    Ok(ThemePackage {
        manifest,
        files,
        signature,
    })
}

fn list_in(dir: &Path) -> Result<Vec<UiThemeInfo>, String> {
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
            if manifest.kind != "interface" || manifest.interface.is_none() {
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

fn read_in(dir: &Path, id: &str) -> Result<String, String> {
    if !valid_id(id) {
        return Err("invalid interface style id".to_string());
    }
    let theme_dir = dir.join(id);
    if theme_dir.is_dir() {
        let manifest_text = read_limited(&theme_dir.join(MANIFEST_FILE), MAX_MANIFEST_BYTES)?;
        let manifest = parse_manifest(&manifest_text)?;
        let section = require_interface(&manifest)?;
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

fn import_in(dir: &Path, source: &Path) -> Result<UiThemeInfo, String> {
    let meta = fs::metadata(source).map_err(|e| format!("{}: {e}", source.display()))?;
    if !meta.is_file() {
        return Err(format!("not a file: {}", source.display()));
    }
    if meta.len() > MAX_PACKAGE_TOTAL * 2 {
        return Err("theme package file is too large".into());
    }
    let bytes = fs::read(source).map_err(|e| format!("{}: {e}", source.display()))?;
    let package = read_theme_package(&bytes)?;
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
fn inline_assets(css: &str, base: &Path) -> String {
    let lower = css.to_ascii_lowercase();
    let mut out = String::with_capacity(css.len());
    let mut cursor = 0usize;
    let mut total = 0u64;
    while let Some(offset) = lower[cursor..].find("url(") {
        let start = cursor + offset;
        let Some((raw, end)) = url_argument(css, start + 4) else {
            break;
        };
        out.push_str(&css[cursor..start]);
        let replacement = resolve_asset(&raw, base, &mut total)
            .map(|data| format!("url(\"{data}\")"))
            .unwrap_or_else(|| css[start..end].to_string());
        out.push_str(&replacement);
        cursor = end;
    }
    out.push_str(&css[cursor..]);
    out
}

fn url_argument(css: &str, mut at: usize) -> Option<(String, usize)> {
    let bytes = css.as_bytes();
    while at < bytes.len() && bytes[at].is_ascii_whitespace() {
        at += 1;
    }
    if at >= bytes.len() {
        return None;
    }
    let quote = bytes[at];
    if quote == b'"' || quote == b'\'' {
        at += 1;
        let start = at;
        while at < bytes.len() && bytes[at] != quote {
            at += 1;
        }
        if at >= bytes.len() {
            return None;
        }
        let raw = css[start..at].to_string();
        at += 1;
        while at < bytes.len() && bytes[at].is_ascii_whitespace() {
            at += 1;
        }
        if at >= bytes.len() || bytes[at] != b')' {
            return None;
        }
        Some((raw, at + 1))
    } else {
        let start = at;
        while at < bytes.len() && bytes[at] != b')' {
            at += 1;
        }
        if at >= bytes.len() {
            return None;
        }
        Some((css[start..at].trim().to_string(), at + 1))
    }
}

fn resolve_asset(raw: &str, base: &Path, total: &mut u64) -> Option<String> {
    let value = raw.trim();
    let lower = value.to_ascii_lowercase();
    if value.is_empty()
        || lower.starts_with("data:")
        || lower.starts_with("http:")
        || lower.starts_with("https:")
        || lower.starts_with("//")
        || lower.starts_with('#')
        || value.starts_with('/')
        || value.chars().nth(1) == Some(':')
    {
        return None;
    }
    let cleaned = value.split(['?', '#']).next().unwrap_or(value);
    let decoded = percent_decode(cleaned)?;
    let path = base.join(decoded);
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_ASSET_BYTES || *total + meta.len() > MAX_ASSET_TOTAL {
        return None;
    }
    let bytes = fs::read(&path).ok()?;
    *total += bytes.len() as u64;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{};base64,{encoded}", mime_for(&path)))
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn mime_for(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("eot") => "application/vnd.ms-fontobject",
        _ => "application/octet-stream",
    }
}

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

pub fn watch(app: tauri::AppHandle) {
    let Ok(dir) = ui_themes_dir() else {
        return;
    };
    let _ = fs::create_dir_all(&dir);
    std::thread::spawn(move || {
        let mut last = fingerprint(&dir);
        loop {
            std::thread::sleep(WATCH_INTERVAL);
            let current = fingerprint(&dir);
            if current != last {
                last = current;
                let _ = app.emit("ui-themes-changed", ());
            }
        }
    });
}

#[tauri::command]
pub fn ui_themes_list() -> Result<Vec<UiThemeInfo>, String> {
    list_in(&ui_themes_dir()?)
}

#[tauri::command]
pub fn ui_theme_read(id: String) -> Result<String, String> {
    read_in(&ui_themes_dir()?, &id)
}

#[tauri::command]
pub fn ui_theme_import(path: String) -> Result<UiThemeInfo, String> {
    import_in(&ui_themes_dir()?, Path::new(&path))
}

#[tauri::command]
pub fn ui_theme_remove(id: String) -> Result<(), String> {
    remove_in(&ui_themes_dir()?, &id)
}

#[tauri::command]
pub fn ui_themes_open_folder() -> Result<(), String> {
    let dir = ui_themes_dir()?;
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let mut command = std::process::Command::new("explorer");
    command
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("failed to open {}: {e}", dir.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin_package::write_package;
    use std::sync::atomic::{AtomicU32, Ordering};

    static NEXT_TMP: AtomicU32 = AtomicU32::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "koine-ui-themes-{}-{}-{}",
            tag,
            std::process::id(),
            NEXT_TMP.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn package_bytes(kind: &str, id: &str, entry: &str, css: &str, extra: &[(&str, &[u8])]) -> Vec<u8> {
        let manifest = format!(
            "schema = 1\nkind = \"{kind}\"\nid = \"{id}\"\nname = \"Test Theme\"\nversion = \"0.1.0\"\napi = \"v1.0\"\nlicense = \"BSD-2-Clause\"\n\n[interface]\nentry = \"{entry}\"\n"
        );
        let mut files: Vec<(String, Vec<u8>)> = vec![
            (MANIFEST_FILE.to_string(), manifest.into_bytes()),
            (entry.to_string(), css.as_bytes().to_vec()),
        ];
        for (name, data) in extra {
            files.push(((*name).to_string(), data.to_vec()));
        }
        write_package(&files, None).unwrap()
    }

    #[test]
    fn validates_ids() {
        assert!(valid_id("nord-dark"));
        assert!(valid_id("a"));
        assert!(!valid_id(""));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id("a.css"));
        assert!(valid_manifest_id("carbon"));
        assert!(valid_manifest_id("latex-code"));
        assert!(!valid_manifest_id("Bad"));
        assert!(!valid_manifest_id("../x"));
    }

    #[test]
    fn imports_package_reads_inlined_assets_and_removes() {
        let root = temp_dir("roundtrip");
        let themes = root.join("themes");
        let css = "[data-ui-style=\"demo\"] { background: url(\"./assets/a.svg\"); }";
        let bytes = package_bytes("interface", "demo", "theme.css", css, &[("assets/a.svg", b"<svg/>")]);
        let source = root.join("demo.kns");
        fs::write(&source, &bytes).unwrap();
        let info = import_in(&themes, &source).unwrap();
        assert_eq!(info.id, "demo");
        assert_eq!(info.name, "Test Theme");
        let listed = list_in(&themes).unwrap();
        assert_eq!(listed, vec![info.clone()]);
        let read = read_in(&themes, "demo").unwrap();
        assert!(read.contains("data:image/svg+xml;base64,"), "{read}");
        assert!(!read.contains("./assets/a.svg"), "{read}");
        // Re-import replaces the package atomically.
        let bytes2 = package_bytes("interface", "demo", "theme.css", css, &[("assets/a.svg", b"<svg/>")]);
        fs::write(&source, &bytes2).unwrap();
        import_in(&themes, &source).unwrap();
        remove_in(&themes, "demo").unwrap();
        assert!(list_in(&themes).unwrap().is_empty());
        assert!(read_in(&themes, "demo").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_wrong_kind_and_unsafe_packages() {
        let root = temp_dir("reject");
        let themes = root.join("themes");
        let document = package_bytes("document", "doc", "theme.css", "body {}", &[]);
        let source = root.join("doc.kns");
        fs::write(&source, &document).unwrap();
        let err = import_in(&themes, &source).unwrap_err();
        assert!(err.contains("document theme"), "{err}");
        let language = package_bytes("language", "lang", "theme.css", "body {}", &[]);
        fs::write(&source, &language).unwrap();
        let err = import_in(&themes, &source).unwrap_err();
        assert!(err.contains("language plugin"), "{err}");
        let remote = package_bytes(
            "interface",
            "bad",
            "theme.css",
            "body { background: url(https://example.com/a.png); }",
            &[],
        );
        fs::write(&source, &remote).unwrap();
        let err = import_in(&themes, &source).unwrap_err();
        assert!(err.contains("remote"), "{err}");
        let missing = package_bytes(
            "interface",
            "missing",
            "theme.css",
            "body { background: url(\"./assets/none.svg\"); }",
            &[],
        );
        fs::write(&source, &missing).unwrap();
        let err = import_in(&themes, &source).unwrap_err();
        assert!(err.contains("missing asset"), "{err}");
        let mut files: Vec<(String, Vec<u8>)> = vec![(MANIFEST_FILE.to_string(), b"bad".to_vec())];
        files.push(("../evil".to_string(), b"x".to_vec()));
        let evil = write_package(&files, None).unwrap();
        fs::write(&source, &evil).unwrap();
        let err = import_in(&themes, &source).unwrap_err();
        assert!(err.contains("unsafe path"), "{err}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_css_themes_still_read() {
        let root = temp_dir("legacy");
        let themes = root.join("themes");
        fs::create_dir_all(&themes).unwrap();
        fs::write(themes.join("old.css"), "body { color: red; }").unwrap();
        let listed = list_in(&themes).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "old");
        assert_eq!(read_in(&themes, "old").unwrap(), "body { color: red; }");
        remove_in(&themes, "old").unwrap();
        assert!(list_in(&themes).unwrap().is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn percent_decodes_asset_names() {
        assert_eq!(percent_decode("space%20name.svg").as_deref(), Some("space name.svg"));
        assert_eq!(percent_decode("plain.svg").as_deref(), Some("plain.svg"));
        assert!(percent_decode("bad%zz.svg").is_none());
    }
}
