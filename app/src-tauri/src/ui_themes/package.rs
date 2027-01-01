use serde::Deserialize;
use std::collections::HashSet;
use std::fs;
use std::io::{Cursor, Read};
use std::path::Path;

use crate::plugin_package::{
    check_api, validate_relative_path, verify_signature, SignatureBlock, SignatureInfo,
};

use super::assets::{percent_decode, url_argument};

pub(super) const MAX_CSS_BYTES: u64 = 8 * 1024 * 1024;
pub(super) const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;
pub(super) const MAX_PACKAGE_TOTAL: u64 = 64 * 1024 * 1024;
const MAX_PACKAGE_FILE: u64 = 32 * 1024 * 1024;
const MAX_PACKAGE_ENTRIES: usize = 4096;
pub(super) const MANIFEST_FILE: &str = "manifest.toml";
const SIGNATURE_FILE: &str = "koine-signature.toml";

#[derive(Debug, Deserialize)]
pub(super) struct ThemeManifest {
    #[serde(default)]
    schema: u32,
    #[serde(default)]
    pub(super) kind: String,
    #[serde(default)]
    pub(super) id: String,
    #[serde(default)]
    pub(super) name: String,
    #[serde(default)]
    api: String,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    pub(super) interface: Option<ThemeSection>,
    #[serde(default)]
    pub(super) document: Option<ThemeSection>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ThemeSection {
    #[serde(default)]
    pub(super) entry: String,
}

pub(super) struct ThemePackage {
    pub(super) manifest: ThemeManifest,
    pub(super) files: Vec<(String, Vec<u8>)>,
    #[allow(dead_code)]
    signature: Option<SignatureInfo>,
}
pub(super) fn valid_manifest_id(id: &str) -> bool {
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

pub(super) fn read_limited(path: &Path, max: u64) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("not a file: {}", path.display()));
    }
    if meta.len() > max {
        return Err(format!("file is too large: {}", path.display()));
    }
    fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))
}

pub(super) fn parse_manifest(text: &str) -> Result<ThemeManifest, String> {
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

pub(super) fn require_section<'a>(
    manifest: &'a ThemeManifest,
    expected: &str,
) -> Result<&'a ThemeSection, String> {
    match expected {
        "interface" => match manifest.kind.as_str() {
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
        },
        "document" => match manifest.kind.as_str() {
            "document" => manifest
                .document
                .as_ref()
                .ok_or_else(|| "theme manifest is missing its [document] section".to_string()),
            "interface" => Err(
                "this package is an interface theme, not a document theme; import it under Settings -> Appearance -> Interface style"
                    .into(),
            ),
            "language" => Err(
                "this package is a language plugin, not a document theme; import it under Settings -> Plugins"
                    .into(),
            ),
            other => Err(format!(
                "unsupported theme package kind '{other}'; expected kind = \"document\""
            )),
        },
        other => Err(format!("unsupported theme axis '{other}'")),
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

pub(super) fn read_theme_package(bytes: &[u8], kind: &str) -> Result<ThemePackage, String> {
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
    let section = require_section(&manifest, kind)?;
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
