use base64::Engine as _;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};
use tauri::Emitter;

const MAX_CSS_BYTES: u64 = 8 * 1024 * 1024;
const MAX_ASSET_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ASSET_TOTAL: u64 = 48 * 1024 * 1024;
const WATCH_INTERVAL: Duration = Duration::from_millis(700);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiThemeInfo {
    pub id: String,
    pub name: String,
}

fn config_dir() -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .ok_or_else(|| "APPDATA is not set".to_string())?;
        Ok(base.join("koine"))
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| "HOME is not set".to_string())?;
        Ok(home.join("Library").join("Application Support").join("koine"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME") {
            if !xdg.is_empty() {
                return Ok(PathBuf::from(xdg).join("koine"));
            }
        }
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| "HOME is not set".to_string())?;
        Ok(home.join(".config").join("koine"))
    }
}

pub fn ui_themes_dir() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("themes").join("ui"))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn theme_id_from_source(path: &Path) -> String {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    let mut out = String::new();
    for ch in stem.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out.truncate(64);
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        out.push_str("theme");
    }
    out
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

fn list_in(dir: &Path) -> Result<Vec<UiThemeInfo>, String> {
    let mut out = Vec::new();
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(out),
        Err(error) => return Err(format!("{}: {error}", dir.display())),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("css") || !path.is_file() {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !valid_id(id) {
            continue;
        }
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
    read_limited(&dir.join(format!("{id}.css")), MAX_CSS_BYTES)
}

fn import_in(dir: &Path, source: &Path) -> Result<UiThemeInfo, String> {
    let css = read_limited(source, MAX_CSS_BYTES)?;
    let base = source.parent().unwrap_or_else(|| Path::new("."));
    let css = inline_assets(&css, base);
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let id = theme_id_from_source(source);
    let target = dir.join(format!("{id}.css"));
    fs::write(&target, css).map_err(|e| format!("{}: {e}", target.display()))?;
    Ok(UiThemeInfo {
        id: id.clone(),
        name: id,
    })
}

fn remove_in(dir: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("invalid interface style id".to_string());
    }
    let path = dir.join(format!("{id}.css"));
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("{}: {error}", path.display())),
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

fn fingerprint(dir: &Path) -> Vec<(String, u64, u128)> {
    let mut files = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("css") {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            files.push((
                entry.file_name().to_string_lossy().into_owned(),
                meta.len(),
                modified,
            ));
        }
    }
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

#[cfg(test)]
mod tests {
    use super::*;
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

    #[test]
    fn validates_ids_and_derives_names() {
        assert!(valid_id("nord-dark"));
        assert!(valid_id("a"));
        assert!(!valid_id(""));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id("a.css"));
        assert!(!valid_id("this-id-is-far-too-long-to-be-a-valid-interface-style-identifier-xx"));
        assert_eq!(
            theme_id_from_source(Path::new("/tmp/My Theme (1).css")),
            "my-theme-1"
        );
        assert_eq!(theme_id_from_source(Path::new("/tmp/theme.css")), "theme");
        assert_eq!(
            theme_id_from_source(Path::new("/tmp/\u{4e2d}\u{6587}.css")),
            "theme"
        );
    }

    #[test]
    fn import_list_read_remove_roundtrip() {
        let root = temp_dir("roundtrip");
        let src = root.join("My Theme.css");
        let font = root.join("font.woff2");
        fs::write(&font, [1u8, 2, 3]).unwrap();
        fs::write(
            &src,
            "body { background: url(\"font.woff2\"); } .x { background: url(https://example.com/a.png); } .y { background: url('data:image/png;base64,AA=='); }",
        )
        .unwrap();
        let themes = root.join("themes");
        let info = import_in(&themes, &src).unwrap();
        assert_eq!(info.id, "my-theme");
        assert_eq!(info.name, "my-theme");
        let listed = list_in(&themes).unwrap();
        assert_eq!(listed, vec![info.clone()]);
        let css = read_in(&themes, "my-theme").unwrap();
        assert!(css.contains("url(\"data:font/woff2;base64,AQID\")"), "{css}");
        assert!(css.contains("url(https://example.com/a.png)"), "{css}");
        assert!(css.contains("url('data:image/png;base64,AA==')"), "{css}");
        assert!(read_in(&themes, "../my-theme").is_err());
        remove_in(&themes, "my-theme").unwrap();
        assert!(list_in(&themes).unwrap().is_empty());
        assert!(read_in(&themes, "my-theme").is_err());
        remove_in(&themes, "my-theme").unwrap();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn percent_decodes_asset_names() {
        assert_eq!(percent_decode("space%20name.svg").as_deref(), Some("space name.svg"));
        assert_eq!(percent_decode("plain.svg").as_deref(), Some("plain.svg"));
        assert!(percent_decode("bad%zz.svg").is_none());
    }
}
