use std::path::PathBuf;

pub fn config_dir() -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .ok_or_else(|| "APPDATA is not set".to_string())?;
        Ok(base.join("koine"))
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| "HOME is not set".to_string())?;
        Ok(home
            .join("Library")
            .join("Application Support")
            .join("koine"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME") {
            if !xdg.is_empty() {
                return Ok(PathBuf::from(xdg).join("koine"));
            }
        }
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| "HOME is not set".to_string())?;
        Ok(home.join(".config").join("koine"))
    }
}

pub fn plugin_macros_dir(plugin_id: &str) -> Result<PathBuf, String> {
    if plugin_id.is_empty()
        || !plugin_id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err("invalid plugin id for macros directory".into());
    }
    Ok(config_dir()?.join("macros").join(plugin_id))
}

pub fn ensure_plugin_macros_dir(plugin_id: &str) -> Result<PathBuf, String> {
    let dir = plugin_macros_dir(plugin_id)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir)
}

pub fn plugins_dir() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("plugins"))
}

pub fn plugin_settings_dir() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("plugin-settings"))
}

pub fn records_path() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("plugins.toml"))
}

pub fn trusted_keys_path() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("trusted-keys.toml"))
}
