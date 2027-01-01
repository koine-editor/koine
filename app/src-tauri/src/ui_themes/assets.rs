use base64::Engine as _;
use std::fs;
use std::path::Path;

const MAX_ASSET_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ASSET_TOTAL: u64 = 48 * 1024 * 1024;


// shortcut: relative @import is not expanded on import; add recursive inlining if themes need it
pub(super) fn inline_assets(css: &str, base: &Path) -> String {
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

pub(super) fn url_argument(css: &str, mut at: usize) -> Option<(String, usize)> {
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

pub(super) fn resolve_asset(raw: &str, base: &Path, total: &mut u64) -> Option<String> {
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

pub(super) fn percent_decode(input: &str) -> Option<String> {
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

pub(super) fn mime_for(path: &Path) -> &'static str {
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

