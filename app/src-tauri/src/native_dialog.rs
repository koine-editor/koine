use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeDialogRequest {
    pub mode: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub default_path: Option<String>,
    #[serde(default)]
    pub filters: Vec<DialogFilter>,
    #[serde(default)]
    pub multiple: bool,
}

#[tauri::command]
pub async fn dialog_native(request: NativeDialogRequest) -> Result<Option<Vec<String>>, String> {
    #[cfg(target_os = "linux")]
    {
        // Use the XDG desktop portal first so each desktop environment shows
        // its native file dialog (GTK on GNOME, Plasma/KDE on KDE, ...).
        match portal_dialog(request.clone()).await {
            Ok(paths) => return Ok(paths),
            Err(portal_error) => {
                eprintln!("[koine] file portal unavailable, using GTK4 dialog helper: {portal_error}");
                let payload = serde_json::to_value(&request).map_err(|e| e.to_string())?;
                match crate::gtk4_dialogs::file_dialog(&payload) {
                    Ok(paths) => return Ok(paths),
                    Err(helper_error) => {
                        return Err(format!(
                            "file dialog unavailable: portal: {portal_error}; GTK4 helper: {helper_error}"
                        ));
                    }
                }
            }
        }
    }

    #[cfg(not(target_os = "linux"))]
    {
        tauri::async_runtime::spawn_blocking(move || open_native_dialog(request))
            .await
            .map_err(|e| format!("native dialog task failed: {e}"))
    }
}

#[cfg(not(target_os = "linux"))]
fn open_native_dialog(request: NativeDialogRequest) -> Option<Vec<String>> {
    let mut dialog = rfd::FileDialog::new();
    if let Some(title) = request.title.as_deref() {
        if !title.trim().is_empty() {
            dialog = dialog.set_title(title);
        }
    }

    if let Some(path) = request.default_path.as_deref().map(Path::new) {
        if path.is_dir() {
            dialog = dialog.set_directory(path);
        } else if let Some(parent) = path.parent() {
            if parent.is_dir() {
                dialog = dialog.set_directory(parent);
            }
            if request.mode == "save" {
                if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
                    dialog = dialog.set_file_name(name);
                }
            }
        }
    }

    for filter in &request.filters {
        let extensions = filter
            .extensions
            .iter()
            .map(|ext| ext.trim().trim_start_matches("*.").trim_start_matches('.'))
            .filter(|ext| !ext.is_empty() && *ext != "*")
            .collect::<Vec<_>>();
        if !extensions.is_empty() {
            dialog = dialog.add_filter(&filter.name, &extensions);
        }
    }

    let picked: Vec<PathBuf> = match request.mode.as_str() {
        "save" => dialog.save_file().into_iter().collect(),
        "directory" => dialog.pick_folder().into_iter().collect(),
        _ if request.multiple => dialog.pick_files().unwrap_or_default(),
        _ => dialog.pick_file().into_iter().collect(),
    };

    if picked.is_empty() {
        None
    } else {
        Some(
            picked
                .into_iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect(),
        )
    }
}

#[cfg(target_os = "linux")]
async fn portal_dialog(request: NativeDialogRequest) -> Result<Option<Vec<String>>, String> {
    use ashpd::desktop::file_chooser::{FileFilter, SelectedFiles};
    use ashpd::desktop::{Request as PortalRequest, ResponseError};

    let filters = request
        .filters
        .iter()
        .filter_map(|filter| {
            let mut portal = FileFilter::new(&filter.name);
            let mut any = false;
            for extension in &filter.extensions {
                let extension = extension
                    .trim()
                    .trim_start_matches("*.")
                    .trim_start_matches('.');
                if extension.is_empty() {
                    continue;
                }
                any = true;
                portal = if extension == "*" {
                    portal.glob("*")
                } else {
                    portal.glob(&format!("*.{extension}"))
                };
            }
            any.then_some(portal)
        })
        .collect::<Vec<_>>();

    let default_path = request.default_path.as_deref().map(Path::new);
    let current_folder = default_path.and_then(|path| {
        if path.is_dir() {
            Some(path.to_path_buf())
        } else {
            path.parent().map(Path::to_path_buf)
        }
    });
    let title = request
        .title
        .as_deref()
        .filter(|title| !title.trim().is_empty());

    let portal: PortalRequest<SelectedFiles> = if request.mode == "save" {
        let current_name = default_path
            .and_then(Path::file_name)
            .and_then(std::ffi::OsStr::to_str);
        let mut dialog = SelectedFiles::save_file()
            .title(title)
            .current_name(current_name)
            .filters(filters);
        if let Some(folder) = current_folder {
            dialog = dialog
                .current_folder::<PathBuf>(Some(folder))
                .map_err(|e| format!("Invalid file picker path: {e}"))?;
        }
        dialog
            .send()
            .await
            .map_err(|e| format!("file portal is unavailable: {e}"))?
    } else {
        let mut dialog = SelectedFiles::open_file()
            .title(title)
            .multiple(request.multiple)
            .directory(request.mode == "directory")
            .filters(filters);
        if let Some(folder) = current_folder {
            dialog = dialog
                .current_folder::<PathBuf>(Some(folder))
                .map_err(|e| format!("Invalid file picker path: {e}"))?;
        }
        dialog
            .send()
            .await
            .map_err(|e| format!("file portal is unavailable: {e}"))?
    };

    let selected = match portal.response() {
        Ok(selected) => selected,
        Err(ashpd::Error::Response(ResponseError::Cancelled)) => return Ok(None),
        Err(error) => {
            return Err(format!("file portal returned no result: {error}"));
        }
    };
    let paths = selected
        .uris()
        .iter()
        .filter_map(|uri| uri.to_file_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    Ok((!paths.is_empty()).then_some(paths))
}
