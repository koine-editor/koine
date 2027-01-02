use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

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
    pub related: Vec<RelatedRule>,
    #[serde(default)]
    pub update: Option<UpdateDecl>,
    #[serde(default)]
    pub syntax: Option<SyntaxDecl>,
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
    pub extensions: Vec<String>,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub completion: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub langs: Vec<String>,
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

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct SettingCondition {
    pub key: String,
    pub equals: SettingValue,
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
    pub group: String,
    #[serde(default)]
    pub disabled_when: Vec<SettingCondition>,
    #[serde(default)]
    pub accept: Vec<String>,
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
            "text" | "directory" | "file" => SettingValue::Str(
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

fn default_target_group() -> usize {
    1
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RelatedRule {
    pub pattern: String,
    #[serde(default = "default_target_group")]
    pub target_group: usize,
    #[serde(default)]
    pub prefix_group: Option<usize>,
    #[serde(default)]
    pub extension: Option<String>,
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


mod manifest;
mod package;
mod syntax;

pub use manifest::parse_manifest_text;
pub use syntax::{load_syntax, SyntaxDecl, SyntaxInfo};
pub use package::{
    collect_plugin_files, load_toml_file, read_package, save_toml_file, today_utc, verify_signature,
    write_package, InstalledStore, PluginRecord, TrustStore, TrustedKey,
};
#[cfg(test)]
pub use package::{key_id_for, payload_digest};

#[cfg(test)]
mod tests;
