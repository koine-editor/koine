use base64::Engine as _;
use ed25519_dalek::{Signature, Verifier as _, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub const HOST_API: &str = "v1.0";
pub const MANIFEST_FILE: &str = "plugin.toml";
pub const SIGNATURE_FILE: &str = "koine-signature.toml";
pub const PACKAGE_EXT: &str = "knx";
pub const PACKAGE_TOTAL_LIMIT: u64 = 32 * 1024 * 1024;
pub const PACKAGE_FILE_LIMIT: u64 = 16 * 1024 * 1024;
pub const PACKAGE_ENTRY_LIMIT: usize = 2048;
pub const PACKAGE_PATH_LIMIT: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct ApiVersion {
    pub major: u32,
    pub minor: u32,
}

impl ApiVersion {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let text = raw.trim();
        let rest = text
            .strip_prefix('v')
            .ok_or_else(|| format!("api version must look like v1.0, got '{raw}'"))?;
        let (major, minor) = rest
            .split_once('.')
            .ok_or_else(|| format!("api version must look like v1.0, got '{raw}'"))?;
        let major = major
            .parse::<u32>()
            .map_err(|_| format!("api version must look like v1.0, got '{raw}'"))?;
        let minor = minor
            .parse::<u32>()
            .map_err(|_| format!("api version must look like v1.0, got '{raw}'"))?;
        Ok(Self { major, minor })
    }

    pub fn host() -> Self {
        Self::parse(HOST_API).expect("host api version is valid")
    }
}

pub fn check_api(plugin_id: &str, plugin_api: &str) -> Result<ApiVersion, String> {
    let api = ApiVersion::parse(plugin_api)
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))?;
    let host = ApiVersion::host();
    if api.major != host.major {
        return Err(format!(
            "plugin '{plugin_id}' targets API {} but this app supports {}; please contact the plugin author",
            plugin_api, HOST_API
        ));
    }
    if api.minor > host.minor {
        return Err(format!(
            "plugin '{plugin_id}' requires API {} but this app supports {}; please update Koine or contact the plugin author",
            plugin_api, HOST_API
        ));
    }
    Ok(api)
}

fn default_version() -> String {
    "0.0.0".to_string()
}

fn default_entry() -> String {
    "main.lua".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ManifestFile {
    pub plugin: PluginMeta,
    #[serde(default)]
    pub settings: Vec<SettingDecl>,
    #[serde(default)]
    pub outline: Vec<OutlineRule>,
    #[serde(default)]
    pub update: Option<UpdateDecl>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PluginMeta {
    pub id: String,
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    pub api: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub license: String,
    #[serde(default = "default_entry")]
    pub entry: String,
    #[serde(default)]
    pub syntax: Option<String>,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub completion: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct CompletionItem {
    pub label: String,
    #[serde(default)]
    pub insert: Option<String>,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CompletionFile {
    #[serde(default)]
    pub items: Vec<CompletionItem>,
}

pub fn load_completions(
    plugin_dir: &Path,
    manifest: &ManifestFile,
) -> Result<Vec<CompletionItem>, String> {
    let Some(relative) = &manifest.plugin.completion else {
        return Ok(Vec::new());
    };
    let path = plugin_dir.join(relative);
    let metadata = fs::metadata(&path)
        .map_err(|e| format!("cannot read completion file '{relative}': {e}"))?;
    if metadata.len() > 2 * 1024 * 1024 {
        return Err(format!("completion file '{relative}' is too large"));
    }
    let text = fs::read_to_string(&path)
        .map_err(|e| format!("cannot read completion file '{relative}': {e}"))?;
    let file: CompletionFile =
        toml::from_str(&text).map_err(|e| format!("invalid completion file '{relative}': {e}"))?;
    if file.items.len() > 5000 {
        return Err(format!("completion file '{relative}' has too many items"));
    }
    for item in &file.items {
        if item.label.trim().is_empty() {
            return Err(format!(
                "completion file '{relative}' has an item with an empty label"
            ));
        }
    }
    Ok(file.items)
}

pub fn load_icon(plugin_dir: &Path, manifest: &ManifestFile) -> Result<Option<String>, String> {
    let Some(relative) = &manifest.plugin.icon else {
        return Ok(None);
    };
    let mime = match relative.rsplit('.').next().map(|ext| ext.to_ascii_lowercase()) {
        Some(ext) if ext == "svg" => "image/svg+xml",
        Some(ext) if ext == "png" => "image/png",
        Some(ext) if ext == "jpg" || ext == "jpeg" => "image/jpeg",
        Some(ext) if ext == "webp" => "image/webp",
        _ => {
            return Err(format!(
                "icon '{relative}' must be an .svg, .png, .jpg or .webp file"
            ))
        }
    };
    let path = plugin_dir.join(relative);
    let metadata = fs::metadata(&path)
        .map_err(|e| format!("cannot read icon file '{relative}': {e}"))?;
    if !metadata.is_file() || metadata.len() > 512 * 1024 {
        return Err(format!("icon file '{relative}' is missing or too large"));
    }
    let bytes =
        fs::read(&path).map_err(|e| format!("cannot read icon file '{relative}': {e}"))?;
    Ok(Some(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum SettingValue {
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SettingDecl {
    pub key: String,
    pub kind: String,
    pub label: String,
    #[serde(default)]
    pub help: String,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub secret: bool,
    #[serde(default)]
    pub multiline: bool,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default)]
    pub step: Option<f64>,
    #[serde(default)]
    pub unit: String,
    #[serde(default)]
    pub default: Option<SettingValue>,
    #[serde(default)]
    pub default_text: Option<String>,
    #[serde(default)]
    pub default_on: Option<bool>,
}

impl SettingDecl {
    pub fn default_value(&self) -> SettingValue {
        match self.kind.as_str() {
            "text" => SettingValue::Str(
                self.default_text
                    .clone()
                    .or_else(|| match &self.default {
                        Some(SettingValue::Str(value)) => Some(value.clone()),
                        _ => None,
                    })
                    .unwrap_or_default(),
            ),
            "toggle" => SettingValue::Bool(
                self.default_on
                    .or(match &self.default {
                        Some(SettingValue::Bool(value)) => Some(*value),
                        _ => None,
                    })
                    .unwrap_or(false),
            ),
            "select" => SettingValue::Str(
                match &self.default {
                    Some(SettingValue::Str(value)) => value.clone(),
                    _ => self.options.first().cloned().unwrap_or_default(),
                },
            ),
            "range" | "number" => match &self.default {
                Some(value @ (SettingValue::Int(_) | SettingValue::Float(_))) => value.clone(),
                _ => SettingValue::Int(0),
            },
            _ => SettingValue::Str(String::new()),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct OutlineRule {
    pub pattern: String,
    #[serde(default)]
    pub level: Option<i32>,
    #[serde(default)]
    pub title_group: Option<usize>,
    #[serde(default)]
    pub level_group: Option<usize>,
    #[serde(default)]
    pub level_offset: Option<i32>,
    #[serde(default)]
    pub strip_marks: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct UpdateDecl {
    pub manifest: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct SignatureBlock {
    pub signature: SignatureInfo,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct SignatureInfo {
    pub algorithm: String,
    pub key_id: String,
    pub public_key: String,
    pub signature: String,
    #[serde(default)]
    pub signed_at: String,
}

pub fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub fn validate_relative_path(name: &str) -> bool {
    if name.is_empty() || name.len() > PACKAGE_PATH_LIMIT {
        return false;
    }
    if name.starts_with('/') || name.contains('\\') || name.contains('\0') || name.contains(':') {
        return false;
    }
    name.split('/')
        .all(|part| !part.is_empty() && part != "." && part != "..")
}

pub fn validate_update_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.starts_with("https://") && trimmed.len() > 8 {
        return Ok(());
    }
    let loopback = [
        "http://127.0.0.1",
        "http://localhost",
        "http://[::1]",
    ]
    .iter()
    .any(|prefix| {
        trimmed
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('/') || rest.starts_with(':'))
    });
    if loopback {
        return Ok(());
    }
    Err("update manifest URL must use HTTPS (loopback HTTP is allowed for development)".into())
}

const CAPABILITIES: &[&str] = &["build", "settings.own", "language", "synctex"];

pub fn validate_manifest(manifest: &ManifestFile) -> Result<(), String> {
    let meta = &manifest.plugin;
    let id = &meta.id;
    if id.is_empty() {
        return Err("plugin id cannot be empty".into());
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err(format!(
            "plugin id '{id}' may only use lowercase letters, digits, '.', '-' and '_'"
        ));
    }
    if meta.name.trim().is_empty() {
        return Err(format!("plugin '{id}': name cannot be empty"));
    }
    if !validate_relative_path(&meta.entry) {
        return Err(format!(
            "plugin '{id}': entry '{}' must be a relative path inside the plugin directory",
            meta.entry
        ));
    }
    check_api(id, &meta.api)?;
    for capability in &meta.capabilities {
        if !CAPABILITIES.contains(&capability.as_str()) {
            return Err(format!(
                "plugin '{id}': unknown capability '{capability}' (known: build, settings.own, language, synctex)"
            ));
        }
    }
    for ext in &meta.extensions {
        if ext.trim().is_empty()
            || ext.contains('/')
            || ext.contains('\\')
            || ext.contains('.')
            || ext.chars().any(char::is_whitespace)
        {
            return Err(format!(
                "plugin '{id}': invalid extension '{ext}' (use bare extensions like tex, or 1..9)"
            ));
        }
    }
    let mut keys = HashSet::new();
    for setting in &manifest.settings {
        let key = &setting.key;
        if key.is_empty()
            || !key
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(format!(
                "plugin '{id}': setting key '{key}' must use lowercase letters, digits and '_'"
            ));
        }
        if !keys.insert(key.clone()) {
            return Err(format!("plugin '{id}': duplicate setting key '{key}'"));
        }
        if setting.label.trim().is_empty() {
            return Err(format!("plugin '{id}': setting '{key}' needs a label"));
        }
        match setting.kind.as_str() {
            "text" => {
                if let Some(default) = &setting.default {
                    if !matches!(default, SettingValue::Str(_)) {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' is text but its default is not a string"
                        ));
                    }
                }
            }
            "number" | "range" => {
                if let Some(default) = &setting.default {
                    if !matches!(default, SettingValue::Int(_) | SettingValue::Float(_)) {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' is {} but its default is not a number",
                            setting.kind
                        ));
                    }
                }
                if let (Some(min), Some(max)) = (setting.min, setting.max) {
                    if min > max {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' has min greater than max"
                        ));
                    }
                }
                if let Some(step) = setting.step {
                    if step <= 0.0 {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' step must be positive"
                        ));
                    }
                }
            }
            "toggle" => {
                if let Some(default) = &setting.default {
                    if !matches!(default, SettingValue::Bool(_)) {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' is toggle but its default is not a boolean"
                        ));
                    }
                }
            }
            "select" => {
                if setting.options.is_empty() {
                    return Err(format!(
                        "plugin '{id}': setting '{key}' is select but has no options"
                    ));
                }
                if let Some(default) = &setting.default {
                    match default {
                        SettingValue::Str(value) if setting.options.contains(value) => {}
                        _ => {
                            return Err(format!(
                                "plugin '{id}': setting '{key}' default must be one of its options"
                            ));
                        }
                    }
                }
            }
            other => {
                return Err(format!(
                    "plugin '{id}': setting '{key}' has unknown kind '{other}' (text, number, range, toggle, select)"
                ));
            }
        }
    }
    for rule in &manifest.outline {
        regex::Regex::new(&rule.pattern)
            .map_err(|e| format!("plugin '{id}': invalid outline pattern: {e}"))?;
    }
    if let Some(completion) = &meta.completion {
        if !validate_relative_path(completion) {
            return Err(format!(
                "plugin '{id}': completion '{}' must be a relative path inside the plugin directory",
                completion
            ));
        }
    }
    if let Some(icon) = &meta.icon {
        if !validate_relative_path(icon) {
            return Err(format!(
                "plugin '{id}': icon '{}' must be a relative path inside the plugin directory",
                icon
            ));
        }
    }
    if let Some(update) = &manifest.update {
        validate_update_url(&update.manifest)?;
    }
    Ok(())
}

pub fn parse_manifest_text(text: &str) -> Result<ManifestFile, String> {
    let manifest: ManifestFile =
        toml::from_str(text).map_err(|e| format!("invalid plugin.toml: {e}"))?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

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

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_manifest(api: &str) -> String {
        format!(
            "[plugin]\nid = \"demo\"\nname = \"Demo\"\nversion = \"0.1.0\"\napi = \"{api}\"\nsyntax = \"plain\"\nextensions = [\"demo\"]\ncapabilities = [\"build\", \"settings.own\"]\n\n[[settings]]\nkey = \"renderer\"\nkind = \"select\"\nlabel = \"Renderer\"\noptions = [\"a\", \"b\"]\ndefault = \"a\"\n"
        )
    }

    #[test]
    fn api_versions_start_at_v1_0() {
        assert!(check_api("demo", "v1.0").is_ok());
        assert!(check_api("demo", "v1.1").is_err());
        assert!(check_api("demo", "v2.0").is_err());
        assert!(check_api("demo", "1.0").is_err());
        assert_eq!(ApiVersion::host(), ApiVersion { major: 1, minor: 0 });
    }

    #[test]
    fn manifest_validates_and_rejects_bad_values() {
        let manifest = parse_manifest_text(&sample_manifest("v1.0")).unwrap();
        assert_eq!(manifest.plugin.id, "demo");
        assert_eq!(
            manifest.settings[0].default,
            Some(SettingValue::Str("a".into()))
        );
        assert!(parse_manifest_text(&sample_manifest("v1.5")).is_err());
        assert!(parse_manifest_text(&sample_manifest("v1.0").replace("build", "bogus")).is_err());
        assert!(parse_manifest_text(&sample_manifest("v1.0").replace("select", "slider")).is_err());
    }

    #[test]
    fn signed_package_roundtrip_and_tamper_detection() {
        let signing = ed25519_dalek::SigningKey::from_bytes(&[7u8; 32]);
        let public = signing.verifying_key().to_bytes();
        let files = vec![
            (MANIFEST_FILE.to_string(), sample_manifest("v1.0").into_bytes()),
            ("main.lua".to_string(), b"koine.log.info('hi')".to_vec()),
        ];
        let digest = payload_digest(&files);
        use ed25519_dalek::Signer as _;
        let signature = signing.sign(&digest);
        let info = SignatureInfo {
            algorithm: "ed25519".into(),
            key_id: key_id_for(&public),
            public_key: base64::engine::general_purpose::STANDARD.encode(public),
            signature: base64::engine::general_purpose::STANDARD.encode(signature.to_bytes()),
            signed_at: "2026-01-01".into(),
        };
        let bytes = write_package(&files, Some(&info)).unwrap();
        let parsed = read_package(&bytes).unwrap();
        assert_eq!(parsed.signature.as_ref(), Some(&info));
        assert_eq!(parsed.manifest.plugin.id, "demo");

        let mut tampered = files.clone();
        tampered[1].1 = b"evil()".to_vec();
        let bytes = write_package(&tampered, Some(&info)).unwrap();
        assert!(read_package(&bytes).is_err());

        let unsigned = write_package(&files, None).unwrap();
        let parsed = read_package(&unsigned).unwrap();
        assert!(parsed.signature.is_none());
    }

    #[test]
    fn rejects_unsafe_paths_and_missing_entry() {
        let files = vec![(MANIFEST_FILE.to_string(), sample_manifest("v1.0").into_bytes())];
        let bytes = write_package(&files, None).unwrap();
        assert!(read_package(&bytes).unwrap_err().contains("entry file"));
        assert!(!validate_relative_path("../plugin.toml"));
        assert!(!validate_relative_path("a\\b"));
        assert!(!validate_relative_path("/abs"));
        assert!(validate_relative_path("lua/helper.lua"));
    }

    #[test]
    fn update_urls_require_https_or_loopback() {
        assert!(validate_update_url("https://example.com/latest.json").is_ok());
        assert!(validate_update_url("http://127.0.0.1:8765/latest.json").is_ok());
        assert!(validate_update_url("http://example.com/latest.json").is_err());
        assert!(validate_update_url("file:///tmp/latest.json").is_err());
    }
}
