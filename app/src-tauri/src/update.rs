use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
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

fn env_override(name: &str, fallback: &str) -> String {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| fallback.to_string())
}

fn releases_index_url() -> String {
    env_override("KOINE_UPDATE_INDEX_URL", RELEASES_INDEX_URL)
}

fn download_prefix() -> String {
    env_override("KOINE_UPDATE_PREFIX", RELEASES_DOWNLOAD_PREFIX)
}

fn release_page_base() -> String {
    env_override("KOINE_UPDATE_RELEASE_PAGE", RELEASES_PAGE)
}

fn normalize_channel(channel: Option<&str>) -> &'static str {
    match channel.unwrap_or("stable").trim().to_ascii_lowercase().as_str() {
        "unstable" | "prerelease" => "unstable",
        _ => "stable",
    }
}

#[allow(deprecated)]
fn http_agent(timeout_secs: u64) -> Result<ureq::Agent, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(timeout_secs)))
        .user_agent(format!("Koine/{}", env!("CARGO_PKG_VERSION")))
        .build();
    Ok(ureq::Agent::new_with_config(config))
}

fn fetch_bytes(
    url: &str,
    limit: u64,
    timeout_secs: u64,
    cancel: Option<&AtomicBool>,
    mut progress: impl FnMut(DownloadProgress),
) -> Result<Vec<u8>, String> {
    crate::plugin_package::validate_update_url(url)?;
    if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
        return Err("Update download was cancelled".into());
    }
    let mut response = http_agent(timeout_secs)?
        .get(url)
        .call()
        .map_err(|e| format!("request failed for {url}: {e}"))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!("{url} returned HTTP {status}"));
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
            .map_err(|e| format!("failed reading {url}: {e}"))?;
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&block[..read]);
        let len = bytes.len() as u64;
        if len > limit {
            return Err(format!("{url} exceeds download limit"));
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

fn should_emit_progress(now: u64, previous: u64, total: Option<u64>) -> bool {
    if now == 0 || previous == 0 {
        return true;
    }
    match total.filter(|value| *value > 0) {
        Some(total) => now.saturating_mul(100) / total != previous.saturating_mul(100) / total,
        None => now.saturating_sub(previous) >= 512 * 1024,
    }
}

fn safe_filename(name: &str) -> String {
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

fn is_version_tag(tag: &str) -> bool {
    tag.strip_prefix('v')
        .and_then(|value| value.chars().next())
        .is_some_and(|first| first.is_ascii_digit())
}

fn release_is_eligible(release: &ReleaseEntry, channel: &str) -> bool {
    !release.draft
        && is_version_tag(&release.tag_name)
        && (channel == "unstable") == release.prerelease
        && release.assets.iter().any(|asset| asset.name == "latest.json")
}

fn is_version_string(version: &str) -> bool {
    let text = version.trim().trim_start_matches('v');
    !text.is_empty()
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
}

fn validate_channel_manifest(manifest: &ChannelManifest) -> Result<(), String> {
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

fn select_package<'a>(
    manifest: &'a ChannelManifest,
    kind: InstallKind,
) -> Option<&'a UpdateAsset> {
    manifest.packages.get(kind.id()).or_else(|| {
        manifest
            .packages
            .get(&format!("{}-{}", kind.id(), std::env::consts::ARCH))
    })
}

fn parse_manifest(bytes: &[u8], channel: &str) -> Result<ChannelManifest, String> {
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

fn fetch_channel_manifest(channel: &str) -> Result<ChannelManifest, String> {
    let index_url = releases_index_url();
    let index_bytes = fetch_bytes(
        &index_url,
        INDEX_LIMIT,
        CHECK_TIMEOUT_SECS,
        None,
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
        |_| {},
    )?;
    parse_manifest(&manifest_bytes, channel)
}

fn normalize_release_url(release_url: &str) -> String {
    let base = release_page_base();
    if release_url.starts_with(&base) {
        release_url.to_string()
    } else {
        base
    }
}

fn install_command(kind: InstallKind) -> String {
    match kind {
        InstallKind::Dev => DEV_UPDATE_COMMAND.to_string(),
        InstallKind::Deb => "pkexec apt-get install -y <downloaded .deb>".to_string(),
        InstallKind::Rpm => "pkexec dnf install -y <downloaded .rpm>".to_string(),
        InstallKind::AppImage => "Replace the current AppImage after exit and restart".to_string(),
        InstallKind::Exe => "Replace the portable executable after exit and restart".to_string(),
        InstallKind::ExeInstall => "Run the installer and restart".to_string(),
        InstallKind::MacApp => "Replace the application bundle after exit and restart".to_string(),
    }
}

fn current_install_kind() -> InstallKind {
    if let Ok(value) = std::env::var("KOINE_PACKAGE_KIND") {
        if let Some(kind) = InstallKind::parse(&value) {
            return kind;
        }
    }
    if cfg!(debug_assertions) {
        return InstallKind::Dev;
    }
    if std::env::var_os("APPIMAGE").is_some_and(|value| !value.is_empty()) {
        return InstallKind::AppImage;
    }
    platform_install_kind()
}

fn exe_under_target() -> bool {
    std::env::current_exe()
        .ok()
        .is_some_and(|exe| exe.to_string_lossy().contains("/target/"))
}

fn command_succeeds(program: &str, args: &[&str]) -> bool {
    Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(target_os = "linux")]
fn platform_install_kind() -> InstallKind {
    if exe_under_target() {
        return InstallKind::Dev;
    }
    if command_succeeds("dpkg-query", &["-W", "koine"]) {
        return InstallKind::Deb;
    }
    if command_succeeds("rpm", &["-q", "koine"]) {
        return InstallKind::Rpm;
    }
    let os_release = fs::read_to_string("/etc/os-release")
        .unwrap_or_default()
        .to_ascii_lowercase();
    if os_release.contains("debian") || os_release.contains("ubuntu") {
        InstallKind::Deb
    } else if os_release.contains("fedora")
        || os_release.contains("rhel")
        || os_release.contains("centos")
        || os_release.contains("suse")
    {
        InstallKind::Rpm
    } else {
        InstallKind::Dev
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn platform_install_kind() -> InstallKind {
    if exe_under_target() {
        InstallKind::Dev
    } else {
        InstallKind::Dev
    }
}

#[cfg(any(target_os = "macos", test))]
fn app_bundle_from_executable(executable: &Path) -> Option<PathBuf> {
    let macos = executable.parent()?;
    if macos.file_name()?.to_str()? != "MacOS" {
        return None;
    }
    let contents = macos.parent()?;
    if contents.file_name()?.to_str()? != "Contents" {
        return None;
    }
    let bundle = contents.parent()?;
    if bundle.extension().and_then(|value| value.to_str()) != Some("app") {
        return None;
    }
    Some(bundle.to_path_buf())
}

#[cfg(target_os = "macos")]
fn platform_install_kind() -> InstallKind {
    if exe_under_target() {
        return InstallKind::Dev;
    }
    if std::env::current_exe()
        .ok()
        .and_then(|exe| app_bundle_from_executable(&exe))
        .is_some()
    {
        InstallKind::MacApp
    } else {
        InstallKind::Dev
    }
}

#[cfg(target_os = "macos")]
fn mac_bundle_ready() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let Some(bundle) = app_bundle_from_executable(&exe) else {
        return false;
    };
    let text = bundle.to_string_lossy();
    if text.split('/').any(|part| part == "Volumes") {
        return false;
    }
    if text.contains("AppTranslocation") {
        return false;
    }
    let parent = bundle.parent().map(Path::to_path_buf);
    let Some(parent) = parent else {
        return false;
    };
    let probe = parent.join(format!(".koine-update-probe-{}", std::process::id()));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(file) => {
            drop(file);
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[cfg(not(target_os = "macos"))]
fn mac_bundle_ready() -> bool {
    true
}

#[cfg(target_os = "windows")]
fn platform_install_kind() -> InstallKind {
    if exe_under_target() {
        return InstallKind::Dev;
    }
    if let Ok(exe) = std::env::current_exe() {
        let dir = exe.parent().map(Path::to_path_buf);
        if dir
            .as_ref()
            .is_some_and(|dir| dir.join("koine-portable.marker").is_file())
        {
            return InstallKind::Exe;
        }
        if let Some(name) = exe.file_name().and_then(|value| value.to_str()) {
            let lower = name.to_ascii_lowercase();
            if lower.ends_with("portable.exe") {
                return InstallKind::Exe;
            }
        }
    }
    InstallKind::ExeInstall
}

fn current_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn check_blocking(channel: &str) -> Result<UpdateStatus, String> {
    let manifest = fetch_channel_manifest(channel)?;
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
    mut emit: impl FnMut(DownloadProgress),
) -> Result<InstallResult, String> {
    if CANCEL_DOWNLOAD.load(Ordering::SeqCst) {
        return Err("Update download was cancelled".into());
    }
    let status = check_blocking(channel)?;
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
    let manifest = fetch_channel_manifest(channel)?;
    validate_channel_manifest(&manifest)?;
    let package = select_package(&manifest, kind)
        .ok_or_else(|| "The update manifest has no package for this installation type".to_string())?;
    let bytes = fetch_bytes(
        &package.url,
        PACKAGE_LIMIT,
        DOWNLOAD_TIMEOUT_SECS,
        Some(&CANCEL_DOWNLOAD),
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
    schedule_install(kind, &file)?;
    Ok(InstallResult {
        message: "The update is ready. Koine will restart to finish installing.".into(),
        restart_required: true,
    })
}

#[cfg(unix)]
fn spawn_script(script: &str, args: &[OsString]) -> Result<(), String> {
    use std::os::unix::process::CommandExt as _;
    let mut command = Command::new("sh");
    command
        .arg("-c")
        .arg(script)
        .arg("koine-update");
    for arg in args {
        command.arg(arg);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not start the update installer: {e}"))
}

#[cfg(target_os = "linux")]
fn schedule_linux_appimage(file: &Path) -> Result<(), String> {
    let target = std::env::var_os("APPIMAGE")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| "APPIMAGE is not set, so the current AppImage cannot be replaced".to_string())?;
    spawn_script(
        "while kill -0 \"$1\" 2>/dev/null; do sleep 1; done; mv -f \"$3\" \"$2\" && chmod +x \"$2\" && nohup \"$2\" >/tmp/koine-update-restart.log 2>&1 &",
        &[
            std::process::id().to_string().into(),
            target.into_os_string(),
            file.as_os_str().to_os_string(),
        ],
    )
}

#[cfg(target_os = "linux")]
fn schedule_linux_package(command: &str, file: &Path) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("Could not locate the current executable: {e}"))?;
    let log = std::env::temp_dir().join("koine-update-install.log");
    let script = format!(
        "while kill -0 \"$1\" 2>/dev/null; do sleep 1; done; {command} && nohup \"$3\" >>\"$4\" 2>&1 &"
    );
    spawn_script(
        &script,
        &[
            std::process::id().to_string().into(),
            file.as_os_str().to_os_string(),
            exe.into_os_string(),
            log.into_os_string(),
        ],
    )
}

#[cfg(target_os = "windows")]
fn ps_quote(path: &Path) -> String {
    path.to_string_lossy().replace('\'', "''")
}

#[cfg(target_os = "windows")]
fn schedule_windows_portable(file: &Path) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("Could not locate the current executable: {e}"))?;
    let script_path = std::env::temp_dir().join("koine-apply-update.ps1");
    let script = format!(
        "$p={}; Wait-Process -Id $p -ErrorAction SilentlyContinue; $s='{}'; $d='{}'; \
         if ($s -match '\\.zip$') {{ $t=Join-Path $env:TEMP 'koine-update-extract'; \
           Remove-Item $t -Recurse -Force -ErrorAction SilentlyContinue; \
           Expand-Archive -LiteralPath $s -DestinationPath $t -Force; \
           $r=Get-ChildItem $t -Recurse -Filter 'koine.exe' | Select-Object -First 1; \
           if (-not $r) {{ throw 'portable package does not contain koine.exe' }}; \
           Copy-Item -Path (Join-Path $r.DirectoryName '*') -Destination (Split-Path $d) -Recurse -Force }} \
         else {{ Move-Item -LiteralPath $s -Destination $d -Force }}; \
         Start-Process -FilePath '{}'",
        std::process::id(),
        ps_quote(file),
        ps_quote(&exe),
        ps_quote(&exe),
    );
    fs::write(&script_path, script)
        .map_err(|e| format!("Could not write the update script: {e}"))?;
    Command::new("powershell")
        .args([
            "-NoProfile",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&script_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not start the update script: {e}"))
}

#[cfg(target_os = "macos")]
fn schedule_mac_app(file: &Path) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("Could not locate the current executable: {e}"))?;
    let bundle = app_bundle_from_executable(&exe)
        .ok_or_else(|| "Koine is not running from a macOS application bundle".to_string())?;
    let parent = bundle
        .parent()
        .ok_or_else(|| "The application bundle has no parent directory".to_string())?;
    let staging = parent.join(format!(".koine-update-staging-{}", std::process::id()));
    spawn_script(
        "while kill -0 \"$1\" 2>/dev/null; do sleep 1; done; rm -rf \"$4\"; mkdir -p \"$4\" && ditto -x -k \"$3\" \"$4\" && app=$(find \"$4\" -maxdepth 1 -name '*.app' -print | head -n 1) && [ -n \"$app\" ] && rm -rf \"$2\" && mv \"$app\" \"$2\" && open \"$2\"",
        &[
            std::process::id().to_string().into(),
            bundle.into_os_string(),
            file.as_os_str().to_os_string(),
            staging.into_os_string(),
        ],
    )
}

fn schedule_install(kind: InstallKind, file: &Path) -> Result<(), String> {
    match kind {
        InstallKind::Dev => Err("Development builds do not install updates".into()),
        #[cfg(target_os = "linux")]
        InstallKind::AppImage => schedule_linux_appimage(file),
        #[cfg(target_os = "linux")]
        InstallKind::Deb => schedule_linux_package(
            "pkexec apt-get install -y \"$2\" >>\"$4\" 2>&1",
            file,
        ),
        #[cfg(target_os = "linux")]
        InstallKind::Rpm => schedule_linux_package(
            "if command -v dnf >/dev/null 2>&1; then pkexec dnf install -y \"$2\" >>\"$4\" 2>&1; elif command -v zypper >/dev/null 2>&1; then pkexec zypper --non-interactive install \"$2\" >>\"$4\" 2>&1; else pkexec rpm -Uvh --replacepkgs \"$2\" >>\"$4\" 2>&1; fi",
            file,
        ),
        #[cfg(target_os = "windows")]
        InstallKind::Exe => schedule_windows_portable(file),
        #[cfg(target_os = "windows")]
        InstallKind::ExeInstall => Command::new(file)
            .arg("/S")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Could not start the installer: {e}")),
        #[cfg(target_os = "macos")]
        InstallKind::MacApp => schedule_mac_app(file),
        other => Err(format!(
            "{} updates are not supported on this platform",
            other.id()
        )),
    }
}

#[tauri::command]
pub async fn update_check(channel: Option<String>) -> Result<UpdateStatus, String> {
    let _flight = SingleFlight::acquire(&CHECKING, "An update check is already running")?;
    let channel = normalize_channel(channel.as_deref());
    tauri::async_runtime::spawn_blocking(move || check_blocking(channel))
        .await
        .map_err(|e| format!("Update check worker failed: {e}"))?
}

#[tauri::command]
pub async fn update_install(
    app: tauri::AppHandle,
    channel: Option<String>,
) -> Result<InstallResult, String> {
    let _flight = SingleFlight::acquire(
        &INSTALLING,
        "An update is already downloading or installing",
    )?;
    CANCEL_DOWNLOAD.store(false, Ordering::SeqCst);
    let channel = normalize_channel(channel.as_deref());
    let emitter = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        install_blocking(channel, |progress| {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn compares_versions() {
        assert!(version_greater("0.2.0", "0.1.0"));
        assert!(version_greater("0.10.0", "0.9.0"));
        assert!(version_greater("1.0.0", "1.0.0-beta.9"));
        assert!(version_greater("0.2.0-beta.2", "0.2.0-beta.1"));
        assert!(!version_greater("0.1.0", "0.1.0"));
        assert!(!version_greater("0.2.0-beta", "0.2.0"));
    }

    #[test]
    fn selects_release_channel() {
        let release = |tag: &str, prerelease: bool, manifest: bool| ReleaseEntry {
            tag_name: tag.into(),
            prerelease,
            draft: false,
            assets: if manifest {
                vec![ReleaseAssetLink {
                    name: "latest.json".into(),
                    browser_download_url: "https://example.com/latest.json".into(),
                }]
            } else {
                Vec::new()
            },
        };
        assert!(release_is_eligible(&release("v0.2.0", false, true), "stable"));
        assert!(!release_is_eligible(&release("v0.2.0", true, true), "stable"));
        assert!(release_is_eligible(&release("v0.2.0-beta", true, true), "unstable"));
        assert!(!release_is_eligible(&release("notes", true, true), "unstable"));
        assert!(!release_is_eligible(&release("v0.2.0", false, false), "stable"));
    }

    #[test]
    fn validates_manifest_packages() {
        let _guard = ENV_LOCK.lock().unwrap();
        let manifest = ChannelManifest {
            version: "0.2.0".into(),
            release_url: format!("{RELEASES_PAGE}/tag/v0.2.0"),
            notes: String::new(),
            packages: BTreeMap::from([(
                "deb-x86_64".into(),
                UpdateAsset {
                    url: format!("{RELEASES_DOWNLOAD_PREFIX}v0.2.0/Koine.deb"),
                    sha256: "a".repeat(64),
                    file: "Koine.deb".into(),
                    signature: None,
                },
            )]),
        };
        validate_channel_manifest(&manifest).unwrap();
        let mut bad = manifest.clone();
        bad.packages.get_mut("deb-x86_64").unwrap().url = "https://example.com/a.deb".into();
        assert!(validate_channel_manifest(&bad).is_err());
        let mut bad_hash = manifest.clone();
        bad_hash.packages.get_mut("deb-x86_64").unwrap().sha256 = "xyz".into();
        assert!(validate_channel_manifest(&bad_hash).is_err());
    }

    #[test]
    fn finds_arch_specific_package() {
        let manifest = ChannelManifest {
            version: "0.2.0".into(),
            release_url: String::new(),
            notes: String::new(),
            packages: BTreeMap::from([(
                format!("appimage-{}", std::env::consts::ARCH),
                UpdateAsset {
                    url: format!("{RELEASES_DOWNLOAD_PREFIX}v0.2.0/Koine.AppImage"),
                    sha256: "b".repeat(64),
                    file: "Koine.AppImage".into(),
                    signature: None,
                },
            )]),
        };
        assert!(select_package(&manifest, InstallKind::AppImage).is_some());
        assert!(select_package(&manifest, InstallKind::Deb).is_none());
    }

    #[test]
    fn sanitizes_package_names() {
        assert_eq!(safe_filename("../../evil.deb"), "evil.deb");
        assert_eq!(safe_filename("Koine 0.2?.AppImage"), "Koine_0.2_.AppImage");
    }

    #[test]
    fn detects_bundle_paths() {
        let bundle = app_bundle_from_executable(Path::new(
            "/Applications/Koine.app/Contents/MacOS/koine",
        ));
        assert_eq!(bundle.as_deref(), Some(Path::new("/Applications/Koine.app")));
        assert!(app_bundle_from_executable(Path::new("/tmp/koine")).is_none());
    }

    #[test]
    fn serializes_kinds_and_blockers() {
        assert_eq!(
            serde_json::to_string(&InstallKind::ExeInstall).unwrap(),
            "\"exeinstall\""
        );
        assert_eq!(
            serde_json::to_string(&InstallBlocker::DevBuild).unwrap(),
            "\"dev-build\""
        );
    }

    #[test]
    fn checks_against_local_release_index() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::Arc;

        let _guard = ENV_LOCK.lock().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let base = format!("http://127.0.0.1:{port}");
        let manifest = serde_json::json!({
            "schema": 2,
            "channels": {
                "stable": {
                    "version": "0.2.0",
                    "release_url": format!("{RELEASES_PAGE}/tag/v0.2.0"),
                    "notes": "Test notes",
                    "packages": {
                        format!("appimage-{}", std::env::consts::ARCH): {
                            "url": format!("{base}/Koine.AppImage"),
                            "sha256": "c".repeat(64),
                            "file": "Koine.AppImage"
                        }
                    }
                },
                "unstable": null
            }
        });
        let index = serde_json::json!([{
            "tag_name": "v0.2.0",
            "prerelease": false,
            "draft": false,
            "assets": [{ "name": "latest.json", "browser_download_url": format!("{base}/latest.json") }]
        }]);
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = stop.clone();
        let manifest_text = manifest.to_string();
        let index_text = index.to_string();
        let server = std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            while !stop_thread.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut buf = [0u8; 4096];
                        let _ = stream.read(&mut buf);
                        let request = String::from_utf8_lossy(&buf);
                        let body = if request.starts_with("GET /latest.json ") {
                            manifest_text.as_str()
                        } else if request.starts_with("GET /releases") {
                            index_text.as_str()
                        } else {
                            ""
                        };
                        let status = if body.is_empty() { "404 Not Found" } else { "200 OK" };
                        let response = format!(
                            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(response.as_bytes());
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        std::env::set_var("KOINE_UPDATE_INDEX_URL", format!("{base}/releases"));
        std::env::set_var("KOINE_UPDATE_PREFIX", format!("{base}/"));
        std::env::set_var("KOINE_PACKAGE_KIND", "appimage");
        let result = check_blocking("stable");
        std::env::remove_var("KOINE_UPDATE_INDEX_URL");
        std::env::remove_var("KOINE_UPDATE_PREFIX");
        std::env::remove_var("KOINE_PACKAGE_KIND");
        stop.store(true, Ordering::SeqCst);
        server.join().unwrap();
        let status = result.unwrap();
        assert_eq!(status.latest_version, "0.2.0");
        assert!(status.available);
        assert!(status.can_install);
        assert_eq!(status.package_kind, InstallKind::AppImage);
        assert_eq!(status.asset_name.as_deref(), Some("Koine.AppImage"));
    }
}
