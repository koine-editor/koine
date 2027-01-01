use super::*;

#[derive(Debug, Deserialize)]
struct LatestManifest {
    #[serde(default)]
    schema: u32,
    #[serde(default)]
    plugins: Vec<UpdateEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct UpdateEntry {
    id: String,
    #[serde(default)]
    name: String,
    version: String,
    #[serde(default)]
    api: Option<String>,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    file: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    size: Option<u64>,
}

#[allow(deprecated)]
fn http_agent() -> ureq::Agent {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(20)))
        .user_agent(format!("Koine/{}", env!("CARGO_PKG_VERSION")))
        .build();
    ureq::Agent::new_with_config(config)
}

pub(super) fn http_read(url: &str, limit: u64, rules: &str) -> Result<Vec<u8>, String> {
    let target = crate::download_rules::rewrite(url, rules)?;
    let mut response = http_agent()
        .get(&target)
        .call()
        .map_err(|e| format!("request failed for {target}: {e}"))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!("{target} returned HTTP {status}"));
    }
    let mut reader = response.body_mut().with_config().limit(limit).reader();
    let mut bytes = Vec::new();
    let mut block = [0u8; 32 * 1024];
    loop {
        use std::io::Read as _;
        let read = reader
            .read(&mut block)
            .map_err(|e| format!("failed reading {target}: {e}"))?;
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&block[..read]);
        if bytes.len() as u64 > limit {
            return Err(format!("{target} exceeds download limit"));
        }
    }
    Ok(bytes)
}

fn fetch_latest(url: &str, rules: &str) -> Result<Vec<UpdateEntry>, String> {
    let bytes = http_read(url, UPDATE_MANIFEST_LIMIT, rules)?;
    let text = String::from_utf8(bytes).map_err(|_| "update manifest is not UTF-8".to_string())?;
    let manifest: LatestManifest =
        serde_json::from_str(&text).map_err(|e| format!("invalid update manifest: {e}"))?;
    if manifest.schema != 1 {
        return Err(format!(
            "unsupported update manifest schema {}",
            manifest.schema
        ));
    }
    Ok(manifest.plugins)
}

pub(super) fn parse_version(value: &str) -> Vec<u64> {
    value
        .trim_start_matches('v')
        .split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse::<u64>().ok())
        .collect()
}

pub(super) fn version_gt(candidate: &str, current: &str) -> bool {
    let a = parse_version(candidate);
    let b = parse_version(current);
    for index in 0..a.len().max(b.len()) {
        let x = a.get(index).copied().unwrap_or(0);
        let y = b.get(index).copied().unwrap_or(0);
        if x != y {
            return x > y;
        }
    }
    false
}

fn entry_update_source(id: &str) -> Result<(String, String), String> {
    let guard = registry()
        .lock()
        .map_err(|_| "plugin registry lock poisoned".to_string())?;
    let entry = guard
        .entries
        .iter()
        .find(|entry| entry.manifest.plugin.id == id)
        .ok_or_else(|| format!("plugin '{id}' is not installed"))?;
    let url = entry
        .manifest
        .update
        .as_ref()
        .map(|update| update.manifest.clone())
        .ok_or_else(|| format!("plugin '{id}' does not declare an update source"))?;
    Ok((url, entry.manifest.plugin.version.clone()))
}

#[tauri::command]
pub async fn plugin_check_update(
    id: String,
    rules: Option<String>,
) -> Result<Option<UpdateInfo>, String> {
    let rules = rules.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || check_update_blocking(&id, &rules))
        .await
        .map_err(|e| e.to_string())?
}

pub(super) fn check_update_blocking(id: &str, rules: &str) -> Result<Option<UpdateInfo>, String> {
    let (url, current_version) = entry_update_source(id)?;
    let entries = fetch_latest(&url, rules)?;
    let Some(entry) = entries.into_iter().find(|entry| entry.id == id) else {
        return Ok(None);
    };
    if let Some(api) = &entry.api {
        check_api(id, api)?;
    }
    if !version_gt(&entry.version, &current_version) {
        return Ok(None);
    }
    Ok(Some(UpdateInfo {
        id: id.to_string(),
        name: entry.name,
        current_version,
        version: entry.version,
        notes: entry.notes,
        sha256: entry.sha256,
        url: entry.url,
        file: entry.file,
        size: entry.size,
        api: entry.api,
    }))
}

#[tauri::command]
pub async fn plugin_update(id: String, rules: Option<String>) -> Result<PluginInfo, String> {
    let rules = rules.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || update_blocking(&id, &rules))
        .await
        .map_err(|e| e.to_string())?
}

pub(super) fn update_blocking(id: &str, rules: &str) -> Result<PluginInfo, String> {
    let (url, current_version) = entry_update_source(id)?;
    let entries = fetch_latest(&url, rules)?;
    let entry = entries
        .into_iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| format!("plugin '{id}' is not listed in its update manifest"))?;
    if let Some(api) = &entry.api {
        check_api(id, api)?;
    }
    if !version_gt(&entry.version, &current_version) {
        return Err(format!("plugin '{id}' is already up to date"));
    }
    if entry.sha256.len() != 64 || !entry.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("update manifest entry has an invalid sha256".into());
    }
    let bytes = http_read(&entry.url, UPDATE_DOWNLOAD_LIMIT, rules)?;
    use sha2::{Digest, Sha256};
    let actual = crate::plugin_package::hex(&Sha256::digest(&bytes));
    if !actual.eq_ignore_ascii_case(&entry.sha256) {
        return Err("downloaded package sha256 does not match the update manifest".into());
    }
    install_package_bytes(&bytes)?;
    find_info(id)
}

