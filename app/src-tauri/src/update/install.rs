use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use super::*;
use super::channel::fetch_bytes;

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
    std::env::current_exe()
        .ok()
        .is_some_and(|exe| exe.to_string_lossy().contains("/target/"))
}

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
pub(super) fn schedule_windows_portable(file: &Path) -> Result<(), String> {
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
pub(super) fn schedule_mac_app(file: &Path) -> Result<(), String> {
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

pub(super) fn schedule_install(kind: InstallKind, file: &Path) -> Result<(), String> {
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

