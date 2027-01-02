use super::updates::http_read;
use super::*;
use serde_json::Value;

const DEFAULT_CATALOG_URL: &str =
    "https://raw.githubusercontent.com/koine-editor/koine-plugins/main/latest.json";
const CATALOG_LIMIT: u64 = 2 * 1024 * 1024;
const ICON_LIMIT: usize = 512 * 1024;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogTool {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub commands: Vec<String>,
    #[serde(default)]
    pub description: Value,
    #[serde(default)]
    pub guides: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogPlugin {
    pub id: String,
    pub name: String,
    pub version: String,
    pub api: Option<String>,
    pub description: Value,
    pub extensions: Vec<String>,
    pub icon: Option<String>,
    pub tools: Vec<CatalogTool>,
    pub docs: Option<String>,
    pub url: String,
    pub sha256: String,
    pub file: String,
    pub size: Option<u64>,
    pub key_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawManifest {
    #[serde(default)]
    schema: u32,
    #[serde(default)]
    host_api: Option<String>,
    #[serde(default)]
    plugins: Vec<RawEntry>,
}

#[derive(Debug, Deserialize)]
struct RawEntry {
    id: String,
    #[serde(default)]
    name: String,
    version: String,
    #[serde(default)]
    api: Option<String>,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    file: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    description: Value,
    #[serde(default)]
    extensions: Vec<String>,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    tools: Vec<CatalogTool>,
    #[serde(default)]
    docs: Option<String>,
    #[serde(default)]
    key_id: Option<String>,
}

fn catalog_url() -> String {
    std::env::var("KOINE_PLUGIN_CATALOG_URL")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_CATALOG_URL.to_string())
}

fn valid_icon(icon: &str) -> bool {
    icon.starts_with("data:image/svg+xml;base64,") || icon.starts_with("data:image/png;base64,")
}

pub(super) fn parse_catalog(text: &str) -> Result<Vec<CatalogPlugin>, String> {
    let manifest: RawManifest =
        serde_json::from_str(text).map_err(|e| format!("invalid plugin catalog: {e}"))?;
    if manifest.schema != 1 {
        return Err(format!(
            "unsupported plugin catalog schema {}",
            manifest.schema
        ));
    }
    if let Some(api) = &manifest.host_api {
        check_api("catalog", api)?;
    }
    if manifest.plugins.len() > 64 {
        return Err("plugin catalog has too many entries".into());
    }
    let mut out = Vec::new();
    for entry in manifest.plugins {
        if entry.id.trim().is_empty() {
            return Err("plugin catalog entry has an empty id".into());
        }
        if entry.tools.len() > 8 {
            return Err(format!("plugin '{}' declares too many tools", entry.id));
        }
        let mut extensions: Vec<String> = entry
            .extensions
            .into_iter()
            .filter(|ext| !ext.trim().is_empty() && ext.len() <= 32)
            .take(32)
            .collect();
        extensions.sort();
        extensions.dedup();
        let icon = entry.icon.filter(|icon| {
            icon.len() <= ICON_LIMIT
                && (valid_icon(icon) || icon.starts_with("https://"))
        });
        out.push(CatalogPlugin {
            id: entry.id,
            name: entry.name,
            version: entry.version,
            api: entry.api,
            description: entry.description,
            extensions,
            icon,
            tools: entry.tools,
            docs: entry.docs.filter(|url| url.starts_with("https://")),
            url: entry.url,
            sha256: entry.sha256,
            file: entry.file,
            size: entry.size,
            key_id: entry.key_id,
        });
    }
    Ok(out)
}

fn fetch_catalog(rules: &str) -> Result<Vec<CatalogPlugin>, String> {
    let url = catalog_url();
    let bytes = http_read(&url, CATALOG_LIMIT, rules)?;
    let text =
        String::from_utf8(bytes).map_err(|_| "plugin catalog is not UTF-8".to_string())?;
    parse_catalog(&text)
}

#[tauri::command]
pub async fn plugin_catalog(rules: Option<String>) -> Result<Vec<CatalogPlugin>, String> {
    let rules = rules.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || fetch_catalog(&rules))
        .await
        .map_err(|e| e.to_string())?
}

pub(super) fn install_catalog_blocking(
    id: &str,
    trust: bool,
    rules: &str,
) -> Result<PluginInfo, String> {
    let entries = fetch_catalog(rules)?;
    let entry = entries
        .into_iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| format!("plugin '{id}' is not in the official catalog"))?;
    if let Some(api) = &entry.api {
        check_api(id, api)?;
    }
    if entry.sha256.len() != 64 || !entry.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("catalog entry has an invalid sha256".into());
    }
    if entry.url.trim().is_empty() {
        return Err("catalog entry has no package URL".into());
    }
    let bytes = http_read(&entry.url, UPDATE_DOWNLOAD_LIMIT, rules)?;
    use sha2::{Digest, Sha256};
    let actual = crate::plugin_package::hex(&Sha256::digest(&bytes));
    if !actual.eq_ignore_ascii_case(&entry.sha256) {
        return Err("downloaded package sha256 does not match the plugin catalog".into());
    }
    if trust {
        let parsed = read_package(&bytes)?;
        if parsed.signature.is_none() {
            return Err("the selected plugin package is not signed, so it cannot be trusted".into());
        }
    }
    install_package_bytes(&bytes)?;
    if trust {
        super::commands::plugin_trust(id.to_string())
    } else {
        find_info(id)
    }
}

#[tauri::command]
pub async fn plugin_catalog_install(
    id: String,
    trust: bool,
    rules: Option<String>,
) -> Result<PluginInfo, String> {
    let rules = rules.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || install_catalog_blocking(&id, trust, &rules))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_catalog_and_filters_unsafe_icons() {
        let text = r#"{
          "schema": 1,
          "plugins": [{
            "id": "demo",
            "name": "Demo",
            "version": "0.1.0",
            "description": {"en": "Demo", "zh": "Demo"},
            "extensions": ["demo", "demo", ""],
            "icon": "javascript:alert(1)",
            "tools": [{"id": "demo", "label": "demo", "commands": ["demo"]}],
            "url": "https://example.com/demo.knx",
            "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "file": "demo.knx"
          }]
        }"#;
        let catalog = parse_catalog(text).unwrap();
        assert_eq!(catalog.len(), 1);
        assert_eq!(catalog[0].id, "demo");
        assert_eq!(catalog[0].extensions, vec!["demo"]);
        assert!(catalog[0].icon.is_none());
        assert_eq!(catalog[0].tools[0].commands, vec!["demo"]);
        let bad = parse_catalog(r#"{"schema": 2, "plugins": []}"#);
        assert!(bad.is_err());
        assert!(parse_catalog(r#"{"schema": 1, "host_api": "v1.1", "plugins": []}"#).is_ok());
        assert!(parse_catalog(r#"{"schema": 1, "host_api": "v1.2", "plugins": []}"#).is_ok());
        assert!(parse_catalog(r#"{"schema": 1, "host_api": "v1.9", "plugins": []}"#).is_err());
    }

    #[test]
    fn parses_generated_official_catalog() {
        let repo = std::env::var_os("KOINE_PLUGINS_REPO")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../plugins")
            });
        let path = repo.join("latest.json");
        let text = std::fs::read_to_string(&path).expect("official latest.json exists");
        let catalog = parse_catalog(&text).expect("official latest.json parses");
        assert_eq!(catalog.len(), 8);
        let tex = catalog.iter().find(|entry| entry.id == "tex").unwrap();
        assert!(tex.key_id.as_deref().unwrap_or("").len() >= 16);
        assert!(tex.icon.as_deref().unwrap_or("").starts_with("data:image/svg+xml;base64,"));
        assert!(tex
            .tools
            .iter()
            .any(|tool| tool.commands.iter().any(|cmd| cmd == "latexmk")));
        let qmd = catalog.iter().find(|entry| entry.id == "qmd").unwrap();
        assert_eq!(qmd.name, "Quarto");
        assert!(qmd.icon.as_deref().unwrap_or("").starts_with("data:image/svg+xml;base64,"));
        assert!(catalog.iter().all(|entry| entry.url.starts_with("https://")));
    }
}
