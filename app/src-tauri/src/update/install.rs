#[cfg(unix)]
use std::ffi::OsString;
use std::fs;
#[cfg(target_os = "linux")]
use std::path::PathBuf;
use std::path::Path;
use std::process::{Command, Stdio};

use super::*;

pub(super) fn install_command(kind: InstallKind) -> String {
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

pub(super) fn current_install_kind() -> InstallKind {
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

pub(super) fn exe_under_target() -> bool {
    let marker = format!("target{}", std::path::MAIN_SEPARATOR);
    std::env::current_exe()
        .ok()
        .is_some_and(|exe| exe.to_string_lossy().contains(&marker))
}

#[cfg(target_os = "linux")]
pub(super) fn command_succeeds(program: &str, args: &[&str]) -> bool {
    Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(target_os = "linux")]
pub(super) fn platform_install_kind() -> InstallKind {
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
pub(super) fn app_bundle_from_executable(executable: &Path) -> Option<PathBuf> {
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
pub(super) fn mac_bundle_ready() -> bool {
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
pub(super) fn mac_bundle_ready() -> bool {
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

#[cfg(unix)]
pub(super) fn spawn_script(script: &str, args: &[OsString]) -> Result<(), String> {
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
pub(super) fn schedule_linux_appimage(file: &Path) -> Result<(), String> {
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
pub(super) fn schedule_linux_package(command: &str, file: &Path) -> Result<(), String> {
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
pub(super) fn ps_quote(path: &Path) -> String {
    path.to_string_lossy().replace('\'', "''")
}

#[cfg(target_os = "windows")]
fn spawn_powershell(script_path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut command = Command::new("powershell");
    command
        .args([
            "-NoProfile",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(script_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not start the update script: {e}"))
}

#[cfg(target_os = "windows")]
pub(super) fn schedule_windows_portable(file: &Path) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("Could not locate the current executable: {e}"))?;
    let script_path =
        std::env::temp_dir().join(format!("koine-apply-update-{}.ps1", std::process::id()));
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
    spawn_powershell(&script_path)
}

#[cfg(target_os = "windows")]
pub(super) fn schedule_windows_installer(file: &Path) -> Result<(), String> {
    let script_path =
        std::env::temp_dir().join(format!("koine-run-installer-{}.ps1", std::process::id()));
    let script = format!(
        "$p={}; Wait-Process -Id $p -ErrorAction SilentlyContinue; \
         Start-Process -FilePath '{}' -ArgumentList '/P','/UPDATE','/R'",
        std::process::id(),
        ps_quote(file),
    );
    fs::write(&script_path, script)
        .map_err(|e| format!("Could not write the update script: {e}"))?;
    spawn_powershell(&script_path)
}

#[cfg(any(target_os = "macos", test))]
pub(super) fn validate_update_archive(archive: &Path) -> Result<(), String> {
    const MAX_ENTRIES: usize = 6000;
    const MAX_UNPACKED: u64 = 512 * 1024 * 1024;
    let file = fs::File::open(archive)
        .map_err(|e| format!("Could not open the macOS update archive: {e}"))?;
    let mut zip = zip::ZipArchive::new(file)
        .map_err(|e| format!("The macOS update is not a readable ZIP archive: {e}"))?;
    if zip.len() > MAX_ENTRIES {
        return Err(format!("The macOS update has too many entries ({})", zip.len()));
    }
    let mut total = 0u64;
    for index in 0..zip.len() {
        let entry = zip
            .by_index(index)
            .map_err(|e| format!("Could not read macOS update entry {}: {e}", index + 1))?;
        let name = entry.name().replace('\\', "/");
        let relative = name.trim_end_matches('/');
        if relative.is_empty()
            || relative.starts_with('/')
            || relative
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
        {
            return Err(format!("The macOS update contains an unsafe path: {name}"));
        }
        total = total.saturating_add(entry.size());
        if total > MAX_UNPACKED {
            return Err("The macOS update exceeds the allowed extracted size".into());
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(super) fn schedule_mac_app(file: &Path, version: &str) -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("Could not locate the current executable: {e}"))?;
    let bundle = app_bundle_from_executable(&exe)
        .ok_or_else(|| "Koine is not running from a macOS application bundle".to_string())?;
    validate_update_archive(file)?;
    let parent = bundle
        .parent()
        .ok_or_else(|| "The application bundle has no parent directory".to_string())?;
    let pid = std::process::id();
    let staging = parent.join(format!(".koine-update-staging-{pid}"));
    let backup = parent.join(format!(".koine-update-backup-{pid}"));
    let script = "while kill -0 \"$1\" 2>/dev/null; do sleep 1; done\n\
rm -rf \"$4\" \"$5\"\n\
mkdir -p \"$4\" || exit 1\n\
if ! /usr/bin/ditto -x -k \"$3\" \"$4\" >/dev/null 2>&1; then rm -rf \"$4\"; exit 1; fi\n\
app=$(find \"$4\" -maxdepth 1 -type d -name '*.app' -print | head -n 1)\n\
[ -n \"$app\" ] || { rm -rf \"$4\"; exit 1; }\n\
plist=\"$app/Contents/Info.plist\"\n\
[ -f \"$plist\" ] || { rm -rf \"$4\"; exit 1; }\n\
ident=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' \"$plist\" 2>/dev/null || true)\n\
[ \"$ident\" = \"dev.koine.app\" ] || { rm -rf \"$4\"; exit 1; }\n\
ver=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' \"$plist\" 2>/dev/null || true)\n\
[ \"$ver\" = \"$6\" ] || { rm -rf \"$4\"; exit 1; }\n\
if ! mv \"$2\" \"$5\"; then rm -rf \"$4\"; exit 1; fi\n\
if ! mv \"$app\" \"$2\"; then mv \"$5\" \"$2\"; rm -rf \"$4\"; exit 1; fi\n\
rm -rf \"$4\"\n\
/usr/bin/open -n -W \"$2\" >/dev/null 2>&1 &\n\
waiter=$!\n\
sleep 8\n\
if kill -0 \"$waiter\" 2>/dev/null; then rm -rf \"$5\"; else rm -rf \"$2\"; mv \"$5\" \"$2\"; /usr/bin/open -n \"$2\" >/dev/null 2>&1; fi";
    spawn_script(
        script,
        &[
            pid.to_string().into(),
            bundle.into_os_string(),
            file.as_os_str().to_os_string(),
            staging.into_os_string(),
            backup.into_os_string(),
            version.to_string().into(),
        ],
    )
}

pub(super) fn schedule_install(kind: InstallKind, file: &Path, version: &str) -> Result<(), String> {
    let _ = version;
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
        InstallKind::ExeInstall => schedule_windows_installer(file),
        #[cfg(target_os = "macos")]
        InstallKind::MacApp => schedule_mac_app(file, version),
        other => Err(format!(
            "{} updates are not supported on this platform",
            other.id()
        )),
    }
}
