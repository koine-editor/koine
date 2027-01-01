use base64::Engine as _;
use ed25519_dalek::{Signature, Verifier as _, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use super::{
    hex, parse_manifest_text, validate_relative_path, validate_update_url, ManifestFile,
    PluginMeta, SignatureBlock, SignatureInfo, MANIFEST_FILE, PACKAGE_ENTRY_LIMIT,
    PACKAGE_FILE_LIMIT, PACKAGE_TOTAL_LIMIT, SIGNATURE_FILE,
};

pub fn payload_digest(files: &[(String, Vec<u8>)]) -> [u8; 32] {
    let mut order: Vec<usize> = (0..files.len()).collect();
    order.sort_by(|a, b| files[*a].0.as_bytes().cmp(files[*b].0.as_bytes()));
    let mut hasher = Sha256::new();
    for index in order {
        let (path, content) = &files[index];
        hasher.update(path.as_bytes());
        hasher.update([0u8]);
        hasher.update(Sha256::digest(content));
    }
    hasher.finalize().into()
}

pub fn key_id_for(public_key: &[u8]) -> String {
    hex(&Sha256::digest(public_key)[..8])
}

pub fn verify_signature(info: &SignatureInfo, files: &[(String, Vec<u8>)]) -> Result<(), String> {
    if info.algorithm != "ed25519" {
        return Err(format!(
            "unsupported signature algorithm '{}'",
            info.algorithm
        ));
    }
    let public_key = base64::engine::general_purpose::STANDARD
        .decode(info.public_key.trim())
        .map_err(|_| "public_key is not valid base64".to_string())?;
    let key_bytes: [u8; 32] = public_key
        .try_into()
        .map_err(|_| "public_key must be 32 bytes".to_string())?;
    let expected_key_id = key_id_for(&key_bytes);
    if expected_key_id != info.key_id.to_ascii_lowercase() {
        return Err("key_id does not match public_key".into());
    }
    let signature = base64::engine::general_purpose::STANDARD
        .decode(info.signature.trim())
        .map_err(|_| "signature is not valid base64".to_string())?;
    let signature_bytes: [u8; 64] = signature
        .try_into()
        .map_err(|_| "signature must be 64 bytes".to_string())?;
    let key = VerifyingKey::from_bytes(&key_bytes)
        .map_err(|_| "public_key is not a valid ed25519 key".to_string())?;
    let signature = Signature::from_bytes(&signature_bytes);
    let digest = payload_digest(files);
    key.verify(&digest, &signature)
        .map_err(|_| "signature does not match the package payload".to_string())
}

#[derive(Debug)]
pub struct ParsedPackage {
    pub manifest: ManifestFile,
    pub files: Vec<(String, Vec<u8>)>,
    pub signature: Option<SignatureInfo>,
}

pub fn read_package(bytes: &[u8]) -> Result<ParsedPackage, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("not a valid .knx package: {e}"))?;
    if archive.len() > PACKAGE_ENTRY_LIMIT {
        return Err(format!(
            "package has too many entries (limit {PACKAGE_ENTRY_LIMIT})"
        ));
    }
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut signature: Option<SignatureInfo> = None;
    let mut total: u64 = 0;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("cannot read package entry: {e}"))?;
        let raw_name = entry.name().to_string();
        if entry.is_dir() {
            let trimmed = raw_name.trim_end_matches('/');
            if !trimmed.is_empty() && !validate_relative_path(trimmed) {
                return Err(format!("package contains an unsafe path '{raw_name}'"));
            }
            continue;
        }
        if !validate_relative_path(&raw_name) {
            return Err(format!("package contains an unsafe path '{raw_name}'"));
        }
        if entry.size() > PACKAGE_FILE_LIMIT {
            return Err(format!("package entry '{raw_name}' is too large"));
        }
        let mut data = Vec::new();
        entry
            .by_ref()
            .take(PACKAGE_FILE_LIMIT + 1)
            .read_to_end(&mut data)
            .map_err(|e| format!("cannot read package entry '{raw_name}': {e}"))?;
        if data.len() as u64 > PACKAGE_FILE_LIMIT {
            return Err(format!("package entry '{raw_name}' is too large"));
        }
        total += data.len() as u64;
        if total > PACKAGE_TOTAL_LIMIT {
            return Err("package exceeds the 32 MiB extraction limit".into());
        }
        if raw_name == SIGNATURE_FILE {
            if signature.is_some() {
                return Err(format!("package contains more than one {SIGNATURE_FILE}"));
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
        .ok_or_else(|| "package is missing plugin.toml at its root".to_string())?;
    let manifest_text = std::str::from_utf8(manifest_bytes)
        .map_err(|_| "plugin.toml is not valid UTF-8".to_string())?;
    let manifest = parse_manifest_text(manifest_text)?;
    let entry_present = files
        .iter()
        .any(|(name, _)| name == &manifest.plugin.entry);
    if !entry_present {
        return Err(format!(
            "package is missing its entry file '{}'",
            manifest.plugin.entry
        ));
    }
    if let Some(info) = &signature {
        verify_signature(info, &files).map_err(|e| format!("signature verification failed: {e}"))?;
    }
    Ok(ParsedPackage {
        manifest,
        files,
        signature,
    })
}

pub fn signature_toml(info: &SignatureInfo) -> Result<String, String> {
    toml::to_string(&SignatureBlock {
        signature: info.clone(),
    })
    .map_err(|e| e.to_string())
}

fn walk_dir(
    base: &Path,
    dir: &Path,
    out: &mut Vec<(String, Vec<u8>)>,
    total: &mut u64,
) -> Result<(), String> {
    let entries =
        fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') || name == "__pycache__" || name == "node_modules" {
            continue;
        }
        let meta = fs::symlink_metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            walk_dir(base, &path, out, total)?;
            continue;
        }
        if !meta.is_file() || name == SIGNATURE_FILE {
            continue;
        }
        if meta.len() > PACKAGE_FILE_LIMIT {
            return Err(format!("{} is too large to package", path.display()));
        }
        let rel = path
            .strip_prefix(base)
            .map_err(|_| "path escaped plugin directory".to_string())?;
        let rel_str = rel
            .components()
            .map(|part| part.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        if !validate_relative_path(&rel_str) {
            return Err(format!("unsafe path in plugin directory: {rel_str}"));
        }
        let data = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        *total += data.len() as u64;
        if *total > PACKAGE_TOTAL_LIMIT {
            return Err("plugin directory exceeds the 32 MiB package limit".into());
        }
        out.push((rel_str, data));
        if out.len() > PACKAGE_ENTRY_LIMIT {
            return Err("plugin directory has too many files".into());
        }
    }
    Ok(())
}

pub fn collect_plugin_files(dir: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    let mut out = Vec::new();
    let mut total = 0u64;
    walk_dir(dir, dir, &mut out, &mut total)?;
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

pub fn write_package(
    files: &[(String, Vec<u8>)],
    signature: Option<&SignatureInfo>,
) -> Result<Vec<u8>, String> {
    let cursor = Cursor::new(Vec::new());
    let mut writer = zip::ZipWriter::new(cursor);
    let options: zip::write::FileOptions<'_, ()> = zip::write::FileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in files {
        writer
            .start_file(name.as_str(), options)
            .map_err(|e| e.to_string())?;
        writer.write_all(data).map_err(|e| e.to_string())?;
    }
    if let Some(info) = signature {
        let text = signature_toml(info)?;
        writer
            .start_file(SIGNATURE_FILE, options)
            .map_err(|e| e.to_string())?;
        writer.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    }
    let cursor = writer.finish().map_err(|e| e.to_string())?;
    Ok(cursor.into_inner())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TrustStore {
    #[serde(default)]
    pub keys: BTreeMap<String, TrustedKey>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrustedKey {
    #[serde(default)]
    pub name: String,
    pub public_key: String,
    #[serde(default)]
    pub added_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct InstalledStore {
    #[serde(default)]
    pub plugins: BTreeMap<String, PluginRecord>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PluginRecord {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub signer: Option<SignatureInfo>,
}

pub fn load_toml_file<T: for<'de> Deserialize<'de> + Default>(path: &Path) -> T {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| toml::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn save_toml_file<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let text = toml::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

pub fn today_utc() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}")
}

