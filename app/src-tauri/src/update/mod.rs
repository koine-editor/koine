use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Emitter;

const RELEASES_INDEX_URL: &str =
    "https://api.github.com/repos/koine-editor/koine/releases?per_page=30";
const RELEASES_DOWNLOAD_PREFIX: &str =
    "https://github.com/koine-editor/koine/releases/download/";
const RELEASES_PAGE: &str = "https://github.com/koine-editor/koine/releases";
const DEV_UPDATE_COMMAND: &str =
    "git pull --ff-only && cd app && npm ci && npm run build && cd src-tauri && cargo build --release";

const INDEX_LIMIT: u64 = 1024 * 1024;
const MANIFEST_LIMIT: u64 = 1024 * 1024;
const PACKAGE_LIMIT: u64 = 256 * 1024 * 1024;
const CHECK_TIMEOUT_SECS: u64 = 30;
const DOWNLOAD_TIMEOUT_SECS: u64 = 600;

static CHECKING: AtomicBool = AtomicBool::new(false);
static INSTALLING: AtomicBool = AtomicBool::new(false);
static CANCEL_DOWNLOAD: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum InstallKind {
    #[serde(rename = "dev")]
    Dev,
    #[serde(rename = "deb")]
    Deb,
    #[serde(rename = "rpm")]
    Rpm,
    #[serde(rename = "appimage")]
    AppImage,
    #[serde(rename = "exe")]
    Exe,
    #[serde(rename = "exeinstall")]
    ExeInstall,
    #[serde(rename = "macapp")]
    MacApp,
}

impl InstallKind {
    fn id(self) -> &'static str {
        match self {
            Self::Dev => "dev",
            Self::Deb => "deb",
            Self::Rpm => "rpm",
            Self::AppImage => "appimage",
            Self::Exe => "exe",
            Self::ExeInstall => "exeinstall",
            Self::MacApp => "macapp",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value.to_ascii_lowercase().as_str() {
            "dev" => Some(Self::Dev),
            "deb" => Some(Self::Deb),
            "rpm" => Some(Self::Rpm),
            "appimage" => Some(Self::AppImage),
            "exe" => Some(Self::Exe),
            "exeinstall" => Some(Self::ExeInstall),
            "macapp" => Some(Self::MacApp),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum InstallBlocker {
    DevBuild,
    MissingPackage,
    MoveToApplications,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current_version: String,
    pub latest_version: String,
    pub package_kind: InstallKind,
    pub available: bool,
    pub can_install: bool,
    pub install_blocker: Option<InstallBlocker>,
    pub release_url: String,
    pub notes: String,
    pub asset_name: Option<String>,
    pub install_command: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub message: String,
    pub restart_required: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadProgress {
    pub phase: String,
    pub downloaded: u64,
    pub total: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct ReleaseEntry {
    #[serde(default)]
    tag_name: String,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    assets: Vec<ReleaseAssetLink>,
}

#[derive(Debug, Deserialize)]
struct ReleaseAssetLink {
    name: String,
    browser_download_url: String,
}

#[derive(Debug, Clone, Deserialize)]
struct UpdateAsset {
    url: String,
    sha256: String,
    file: String,
    #[serde(default)]
    #[allow(dead_code)]
    signature: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct ChannelManifest {
    version: String,
    #[serde(default)]
    release_url: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    packages: BTreeMap<String, UpdateAsset>,
}

#[derive(Debug, Deserialize)]
struct UpdateEnvelope {
    schema: u32,
    channels: BTreeMap<String, Option<ChannelManifest>>,
}

struct SingleFlight<'a>(&'a AtomicBool);

impl<'a> SingleFlight<'a> {
    fn acquire(flag: &'a AtomicBool, busy: &str) -> Result<Self, String> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| busy.to_string())?;
        Ok(Self(flag))
    }
}

impl Drop for SingleFlight<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}


mod channel;
mod install;
#[cfg(test)]
mod tests;

use channel::{
    fetch_bytes, fetch_channel_manifest, normalize_channel, normalize_release_url, safe_filename,
    select_package, validate_channel_manifest,
};
use install::{current_install_kind, install_command, mac_bundle_ready, schedule_install};

fn current_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn check_blocking(channel: &str, rules: &str) -> Result<UpdateStatus, String> {
    let manifest = fetch_channel_manifest(channel, rules)?;
    let kind = current_install_kind();
    let package = select_package(&manifest, kind);
    let asset_name = package.map(|package| package.file.clone());
    let has_package = package.is_some();
    let current = current_version();
    let available = version_greater(&manifest.version, &current);
    let blocker = if !available {
        None
    } else if kind == InstallKind::Dev {
        Some(InstallBlocker::DevBuild)
    } else if !has_package {
        Some(InstallBlocker::MissingPackage)
    } else if kind == InstallKind::MacApp && !mac_bundle_ready() {
        Some(InstallBlocker::MoveToApplications)
    } else {
        None
    };
    Ok(UpdateStatus {
        current_version: current,
        latest_version: manifest.version,
        package_kind: kind,
        available,
        can_install: available && blocker.is_none(),
        install_blocker: blocker,
        release_url: normalize_release_url(&manifest.release_url),
        notes: manifest.notes,
        asset_name,
        install_command: install_command(kind),
    })
}

fn install_blocking(
    channel: &str,
    rules: &str,
    mut emit: impl FnMut(DownloadProgress),
) -> Result<InstallResult, String> {
    if CANCEL_DOWNLOAD.load(Ordering::SeqCst) {
        return Err("Update download was cancelled".into());
    }
    let status = check_blocking(channel, rules)?;
    let kind = status.package_kind;
    if kind == InstallKind::Dev {
        return Err(format!(
            "Development builds do not install updates automatically. Run: {DEV_UPDATE_COMMAND}"
        ));
    }
    if !status.available {
        return Err("Koine is already up to date".into());
    }
    if let Some(blocker) = status.install_blocker {
        return Err(match blocker {
            InstallBlocker::MoveToApplications => {
                "Move Koine to the Applications folder to enable automatic updates".to_string()
            }
            InstallBlocker::MissingPackage => {
                "The update manifest has no package for this installation type".to_string()
            }
            InstallBlocker::DevBuild => "Development builds do not install updates".to_string(),
        });
    }
    let manifest = fetch_channel_manifest(channel, rules)?;
    validate_channel_manifest(&manifest)?;
    let package = select_package(&manifest, kind)
        .ok_or_else(|| "The update manifest has no package for this installation type".to_string())?;
    let bytes = fetch_bytes(
        &package.url,
        PACKAGE_LIMIT,
        DOWNLOAD_TIMEOUT_SECS,
        Some(&CANCEL_DOWNLOAD),
        rules,
        |progress| emit(progress),
    )?;
    if CANCEL_DOWNLOAD.load(Ordering::SeqCst) {
        return Err("Update download was cancelled".into());
    }
    let digest = format!("{:x}", Sha256::digest(&bytes));
    if digest != package.sha256.to_ascii_lowercase() {
        return Err(format!(
            "Update package verification failed: expected {}, received {digest}",
            package.sha256
        ));
    }
    let directory = std::env::temp_dir().join("koine-update");
    fs::create_dir_all(&directory)
        .map_err(|e| format!("Could not create the update directory: {e}"))?;
    let file = directory.join(safe_filename(&package.file));
    fs::write(&file, &bytes).map_err(|e| format!("Could not write the update package: {e}"))?;
    let size = bytes.len() as u64;
    emit(DownloadProgress {
        phase: "installing".into(),
        downloaded: size,
        total: Some(size),
    });
    schedule_install(kind, &file, &manifest.version)?;
    Ok(InstallResult {
        message: "The update is ready. Koine will restart to finish installing.".into(),
        restart_required: true,
    })
}

#[tauri::command]
pub async fn update_check(
    channel: Option<String>,
    rules: Option<String>,
) -> Result<UpdateStatus, String> {
    let _flight = SingleFlight::acquire(&CHECKING, "An update check is already running")?;
    let channel = normalize_channel(channel.as_deref());
    let rules = rules.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || check_blocking(channel, &rules))
        .await
        .map_err(|e| format!("Update check worker failed: {e}"))?
}

#[tauri::command]
pub async fn update_install(
    app: tauri::AppHandle,
    channel: Option<String>,
    rules: Option<String>,
) -> Result<InstallResult, String> {
    let _flight = SingleFlight::acquire(
        &INSTALLING,
        "An update is already downloading or installing",
    )?;
    CANCEL_DOWNLOAD.store(false, Ordering::SeqCst);
    let channel = normalize_channel(channel.as_deref());
    let rules = rules.unwrap_or_default();
    let emitter = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        install_blocking(channel, &rules, |progress| {
            let _ = emitter.emit("update-progress", progress);
        })
    })
    .await
    .map_err(|e| format!("Update install worker failed: {e}"))?;
    CANCEL_DOWNLOAD.store(false, Ordering::SeqCst);
    result
}

#[tauri::command]
pub fn update_cancel() {
    CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);
}

fn parse_version(version: &str) -> ([u64; 3], Vec<String>) {
    let text = version.trim().trim_start_matches('v');
    let (core, prerelease) = text.split_once('-').unwrap_or((text, ""));
    let mut parts = [0u64; 3];
    for (index, piece) in core.split('.').take(3).enumerate() {
        let digits: String = piece.chars().take_while(|c| c.is_ascii_digit()).collect();
        parts[index] = digits.parse().unwrap_or(0);
    }
    (
        parts,
        prerelease
            .split('.')
            .filter(|part| !part.is_empty())
            .map(str::to_string)
            .collect(),
    )
}

fn version_greater(candidate: &str, current: &str) -> bool {
    let (candidate_core, candidate_pre) = parse_version(candidate);
    let (current_core, current_pre) = parse_version(current);
    if candidate_core != current_core {
        return candidate_core > current_core;
    }
    match (candidate_pre.is_empty(), current_pre.is_empty()) {
        (true, true) => false,
        (true, false) => true,
        (false, true) => false,
        (false, false) => prerelease_greater(&candidate_pre, &current_pre),
    }
}

fn prerelease_greater(candidate: &[String], current: &[String]) -> bool {
    for (left, right) in candidate.iter().zip(current) {
        let left_number = left.parse::<u64>().ok();
        let right_number = right.parse::<u64>().ok();
        let ordering = match (left_number, right_number) {
            (Some(a), Some(b)) => a.cmp(&b),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => left.cmp(right),
        };
        if ordering != std::cmp::Ordering::Equal {
            return ordering == std::cmp::Ordering::Greater;
        }
    }
    candidate.len() > current.len()
}

