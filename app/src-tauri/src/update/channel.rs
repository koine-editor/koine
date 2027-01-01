use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use super::*;

pub(super) fn env_override(name: &str, fallback: &str) -> String {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| fallback.to_string())
}

pub(super) fn releases_index_url() -> String {
    env_override("KOINE_UPDATE_INDEX_URL", RELEASES_INDEX_URL)
}

pub(super) fn download_prefix() -> String {
    env_override("KOINE_UPDATE_PREFIX", RELEASES_DOWNLOAD_PREFIX)
}

pub(super) fn release_page_base() -> String {
    env_override("KOINE_UPDATE_RELEASE_PAGE", RELEASES_PAGE)
}

pub(super) fn normalize_channel(channel: Option<&str>) -> &'static str {
    match channel.unwrap_or("stable").trim().to_ascii_lowercase().as_str() {
        "unstable" | "prerelease" => "unstable",
        _ => "stable",
    }
}

#[allow(deprecated)]
pub(super) fn http_agent(timeout_secs: u64) -> Result<ureq::Agent, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(timeout_secs)))
        .user_agent(format!("Koine/{}", env!("CARGO_PKG_VERSION")))
        .build();
    Ok(ureq::Agent::new_with_config(config))
}

pub(super) fn fetch_bytes(
    url: &str,
    limit: u64,
    timeout_secs: u64,
    cancel: Option<&AtomicBool>,
    rules: &str,
    mut progress: impl FnMut(DownloadProgress),
) -> Result<Vec<u8>, String> {
    let target = crate::download_rules::rewrite(url, rules)?;
    if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
        return Err("Update download was cancelled".into());
    }
    let mut response = http_agent(timeout_secs)?
        .get(&target)
        .call()
        .map_err(|e| format!("request failed for {target}: {e}"))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!("{target} returned HTTP {status}"));
    }
    let total = response
        .headers()
        .get("content-length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|value| *value > 0);
    let mut reader = response.body_mut().with_config().limit(limit).reader();
    let mut bytes = Vec::new();
    let mut block = [0u8; 64 * 1024];
    let mut last_reported = 0u64;
    loop {
        use std::io::Read as _;
        if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            return Err("Update download was cancelled".into());
        }
        let read = reader
            .read(&mut block)
            .map_err(|e| format!("failed reading {target}: {e}"))?;
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&block[..read]);
        let len = bytes.len() as u64;
        if len > limit {
            return Err(format!("{target} exceeds download limit"));
        }
        if should_emit_progress(len, last_reported, total) {
            last_reported = len;
            progress(DownloadProgress {
                phase: "downloading".into(),
                downloaded: len,
                total,
            });
        }
    }
    Ok(bytes)
}

pub(super) fn should_emit_progress(now: u64, previous: u64, total: Option<u64>) -> bool {
    if now == 0 || previous == 0 {
        return true;
    }
    match total.filter(|value| *value > 0) {
        Some(total) => now.saturating_mul(100) / total != previous.saturating_mul(100) / total,
        None => now.saturating_sub(previous) >= 512 * 1024,
    }
}

pub(super) fn safe_filename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("koine-update.pkg");
    base.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub(super) fn is_version_tag(tag: &str) -> bool {
    tag.strip_prefix('v')
        .and_then(|value| value.chars().next())
        .is_some_and(|first| first.is_ascii_digit())
}

pub(super) fn release_is_eligible(release: &ReleaseEntry, channel: &str) -> bool {
    !release.draft
        && is_version_tag(&release.tag_name)
        && (channel == "unstable") == release.prerelease
        && release.assets.iter().any(|asset| asset.name == "latest.json")
}

pub(super) fn is_version_string(version: &str) -> bool {
    let text = version.trim().trim_start_matches('v');
    !text.is_empty()
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
}

pub(super) fn validate_channel_manifest(manifest: &ChannelManifest) -> Result<(), String> {
    if !is_version_string(&manifest.version) {
        return Err("The update manifest contains an invalid version".into());
    }
    let prefix = download_prefix();
    for (kind, package) in &manifest.packages {
        if !package.url.starts_with(&prefix) {
            return Err(format!(
                "Update package '{kind}' is not hosted on the official release channel"
            ));
        }
        if package.sha256.len() != 64
            || !package
                .sha256
                .chars()
                .all(|c| c.is_ascii_hexdigit())
        {
            return Err(format!("Update package '{kind}' has an invalid SHA-256"));
        }
        if package.file.trim().is_empty() {
            return Err(format!("Update package '{kind}' has no file name"));
        }
    }
    Ok(())
}

pub(super) fn select_package<'a>(
    manifest: &'a ChannelManifest,
    kind: InstallKind,
) -> Option<&'a UpdateAsset> {
    manifest.packages.get(kind.id()).or_else(|| {
        manifest
            .packages
            .get(&format!("{}-{}", kind.id(), std::env::consts::ARCH))
    })
}

pub(super) fn parse_manifest(bytes: &[u8], channel: &str) -> Result<ChannelManifest, String> {
    let envelope: UpdateEnvelope =
        serde_json::from_slice(bytes).map_err(|e| format!("Could not parse the update manifest: {e}"))?;
    if envelope.schema != 2 {
        return Err(format!(
            "Unsupported update manifest version: {}",
            envelope.schema
        ));
    }
    let manifest = envelope
        .channels
        .get(channel)
        .and_then(Clone::clone)
        .ok_or_else(|| format!("The update manifest has no {channel} channel"))?;
    validate_channel_manifest(&manifest)?;
    Ok(manifest)
}

pub(super) fn fetch_channel_manifest(channel: &str, rules: &str) -> Result<ChannelManifest, String> {
    let index_url = releases_index_url();
    let index_bytes = fetch_bytes(
        &index_url,
        INDEX_LIMIT,
        CHECK_TIMEOUT_SECS,
        None,
        rules,
        |_| {},
    )?;
    let releases: Vec<ReleaseEntry> = serde_json::from_slice(&index_bytes)
        .map_err(|e| format!("Could not parse the release index: {e}"))?;
    let release = releases
        .into_iter()
        .find(|release| release_is_eligible(release, channel))
        .ok_or_else(|| format!("No {channel} Koine release is available"))?;
    let manifest_asset = release
        .assets
        .iter()
        .find(|asset| asset.name == "latest.json")
        .ok_or_else(|| "The selected release has no latest.json manifest".to_string())?;
    let prefix = download_prefix();
    if !manifest_asset
        .browser_download_url
        .starts_with(&prefix)
    {
        return Err("The update manifest is not hosted on the official release channel".into());
    }
    let manifest_bytes = fetch_bytes(
        &manifest_asset.browser_download_url,
        MANIFEST_LIMIT,
        CHECK_TIMEOUT_SECS,
        None,
        rules,
        |_| {},
    )?;
    parse_manifest(&manifest_bytes, channel)
}

pub(super) fn normalize_release_url(release_url: &str) -> String {
    let base = release_page_base();
    if release_url.starts_with(&base) {
        release_url.to_string()
    } else {
        base
    }
}

