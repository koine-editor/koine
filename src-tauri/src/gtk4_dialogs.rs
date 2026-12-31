//! GTK4 secondary-dialog bridge.
//!
//! Tauri's webview links GTK3 on Linux, and GTK3 and GTK4 cannot live in one
//! process. File dialogs therefore run in the `koine-gtk4-dialogs` helper,
//! which only links GTK4 and prints the chosen paths as JSON.

use serde::Deserialize;
use std::path::PathBuf;
use std::process::Stdio;

#[derive(Debug, Deserialize)]
struct FileResponse {
    paths: Vec<String>,
}

fn helper_path() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("KOINE_GTK4_DIALOGS") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    let path = std::env::current_exe()
        .ok()?
        .parent()?
        .join("koine-gtk4-dialogs");
    path.is_file().then_some(path)
}

pub fn file_dialog(request: &serde_json::Value) -> Result<Option<Vec<String>>, String> {
    let helper = helper_path().ok_or_else(|| "GTK4 dialog helper is not installed".to_string())?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let request_path = std::env::temp_dir().join(format!(
        "koine-gtk4-file-{}-{stamp}.json",
        std::process::id()
    ));
    let body =
        serde_json::to_vec(request).map_err(|e| format!("GTK4 dialog request failed: {e}"))?;
    std::fs::write(&request_path, body)
        .map_err(|e| format!("GTK4 dialog request write failed: {e}"))?;

    let output = std::process::Command::new(&helper)
        .arg("file")
        .arg(&request_path)
        .stdin(Stdio::null())
        .output();
    let _ = std::fs::remove_file(&request_path);
    let output =
        output.map_err(|e| format!("GTK4 dialog helper failed to start: {e}"))?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if error.is_empty() {
            "GTK4 dialog helper exited with an error".to_string()
        } else {
            error
        });
    }
    let response: FileResponse = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("GTK4 dialog response was invalid: {e}"))?;
    Ok((!response.paths.is_empty()).then_some(response.paths))
}
