use super::*;

fn open_folder(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let mut command = std::process::Command::new("explorer");
    command
        .arg(dir)
        .spawn()
        .map_err(|e| format!("failed to open {}: {e}", dir.display()))?;
    Ok(())
}

#[tauri::command]
pub fn plugin_macro_dir(id: String) -> Result<String, String> {
    Ok(paths::ensure_plugin_macros_dir(&id)?
        .to_string_lossy()
        .into_owned())
}

#[tauri::command]
pub fn plugin_macro_open(id: String) -> Result<(), String> {
    let dir = paths::ensure_plugin_macros_dir(&id)?;
    open_folder(&dir)
}

#[tauri::command]
pub fn plugin_macro_import(
    id: String,
    accept: Vec<String>,
    files: Vec<String>,
) -> Result<Vec<String>, String> {
    if files.is_empty() || files.len() > 64 {
        return Err("select between 1 and 64 files to import".into());
    }
    let allowed: Vec<String> = accept
        .iter()
        .map(|ext| ext.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|ext| {
            !ext.is_empty()
                && ext.len() <= 16
                && ext.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
        .collect();
    if allowed.is_empty() {
        return Err("no accepted file extensions were declared".into());
    }
    let dir = paths::ensure_plugin_macros_dir(&id)?;
    let mut copied = Vec::new();
    let mut total = 0u64;
    for file in files {
        let source = Path::new(&file);
        let meta = fs::metadata(source).map_err(|e| format!("{}: {e}", source.display()))?;
        if !meta.is_file() {
            return Err(format!("{} is not a file", source.display()));
        }
        if meta.len() > 16 * 1024 * 1024 {
            return Err(format!("{} is too large", source.display()));
        }
        total += meta.len();
        if total > 64 * 1024 * 1024 {
            return Err("imported files exceed the 64 MiB total limit".into());
        }
        let Some(name) = source.file_name().and_then(|name| name.to_str()) else {
            return Err(format!("{} has an invalid file name", source.display()));
        };
        let ext = source
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase())
            .unwrap_or_default();
        if !allowed.contains(&ext) {
            return Err(format!("{name} is not one of the accepted file types"));
        }
        if name.starts_with('.') || name.contains('/') || name.contains('\\') {
            return Err(format!("{name} is not a safe file name"));
        }
        let target = dir.join(name);
        let temp = dir.join(format!(".{name}.tmp-{}", std::process::id()));
        fs::copy(source, &temp).map_err(|e| format!("{name}: {e}"))?;
        fs::rename(&temp, &target).map_err(|e| format!("{name}: {e}"))?;
        copied.push(name.to_string());
    }
    Ok(copied)
}
