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
