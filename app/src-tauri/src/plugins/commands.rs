use super::*;

pub(super) fn install_package_bytes(bytes: &[u8]) -> Result<String, String> {
    let parsed = read_package(bytes)?;
    let id = parsed.manifest.plugin.id.clone();
    let mut records = load_records();
    let existing = records.plugins.get(&id).cloned();
    if let Some(previous) = existing.as_ref().and_then(|record| record.signer.as_ref()) {
        match &parsed.signature {
            Some(incoming)
                if incoming.key_id == previous.key_id
                    && incoming.public_key == previous.public_key => {}
            _ => {
                return Err(format!(
                    "plugin '{id}' is already associated with signer {}; an unsigned or differently signed replacement is rejected",
                    previous.key_id
                ))
            }
        }
    }
    let root = paths::plugins_dir()?;
    fs::create_dir_all(&root).map_err(|e| format!("{}: {e}", root.display()))?;
    let pid = std::process::id();
    let temp = root.join(format!(".tmp-{id}-{pid}"));
    let target = root.join(&id);
    let backup = root.join(format!(".old-{id}-{pid}"));
    if temp.exists() {
        fs::remove_dir_all(&temp).map_err(|e| format!("{}: {e}", temp.display()))?;
    }
    fs::create_dir_all(&temp).map_err(|e| format!("{}: {e}", temp.display()))?;
    let write_result = (|| -> Result<(), String> {
        for (name, data) in &parsed.files {
            let dest = temp.join(name);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
            }
            fs::write(&dest, data).map_err(|e| format!("{}: {e}", dest.display()))?;
        }
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_dir_all(&temp);
        return Err(error);
    }
    let had_backup = target.exists();
    if had_backup {
        if backup.exists() {
            let _ = fs::remove_dir_all(&backup);
        }
        fs::rename(&target, &backup).map_err(|e| format!("{}: {e}", target.display()))?;
    }
    if let Err(error) = fs::rename(&temp, &target) {
        if had_backup {
            let _ = fs::rename(&backup, &target);
        }
        let _ = fs::remove_dir_all(&temp);
        return Err(format!("{}: {error}", target.display()));
    }
    if had_backup {
        let _ = fs::remove_dir_all(&backup);
    }
    let enabled = existing.map(|record| record.enabled).unwrap_or(true);
    records.plugins.insert(
        id.clone(),
        PluginRecord {
            enabled,
            signer: parsed.signature.clone(),
        },
    );
    save_records(&records)?;
    reload();
    Ok(id)
}

#[tauri::command]
pub fn plugin_import(path: String) -> Result<PluginInfo, String> {
    let is_knx = Path::new(&path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(PACKAGE_EXT));
    if !is_knx {
        return Err("plugin packages must use the .knx extension".into());
    }
    let meta = fs::metadata(&path).map_err(|e| format!("{path}: {e}"))?;
    if meta.len() > IMPORT_FILE_LIMIT {
        return Err("package file is too large".into());
    }
    let bytes = fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    let id = install_package_bytes(&bytes)?;
    find_info(&id)
}

#[tauri::command]
pub fn plugin_export(id: String, path: String) -> Result<ExportReport, String> {
    let (dir, signer) = {
        let guard = registry()
            .lock()
            .map_err(|_| "plugin registry lock poisoned".to_string())?;
        let entry = guard
            .entries
            .iter()
            .find(|entry| entry.manifest.plugin.id == id)
            .ok_or_else(|| format!("plugin '{id}' is not installed"))?;
        (entry.dir.clone(), entry.signer.clone())
    };
    let files = collect_plugin_files(&dir)?;
    let (keep, status) = match &signer {
        Some(info) => {
            if verify_signature(info, &files).is_ok() {
                (Some(info.clone()), "kept")
            } else {
                (None, "dropped")
            }
        }
        None => (None, "none"),
    };
    let bytes = write_package(&files, keep.as_ref())?;
    if let Some(parent) = Path::new(&path).parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    fs::write(&path, bytes).map_err(|e| format!("{path}: {e}"))?;
    Ok(ExportReport {
        signature: status.to_string(),
        path,
    })
}

#[tauri::command]
pub fn plugin_set_enabled(id: String, enabled: bool) -> Result<PluginInfo, String> {
    let signer = {
        let guard = registry()
            .lock()
            .map_err(|_| "plugin registry lock poisoned".to_string())?;
        let entry = guard
            .entries
            .iter()
            .find(|entry| entry.manifest.plugin.id == id)
            .ok_or_else(|| format!("plugin '{id}' is not installed"))?;
        if entry.source != "user" {
            return Err("development plugins cannot be toggled".into());
        }
        entry.signer.clone()
    };
    let mut records = load_records();
    records.plugins.insert(
        id.clone(),
        PluginRecord {
            enabled,
            signer,
        },
    );
    save_records(&records)?;
    reload();
    find_info(&id)
}

#[tauri::command]
pub fn plugin_uninstall(id: String) -> Result<(), String> {
    let dir = {
        let guard = registry()
            .lock()
            .map_err(|_| "plugin registry lock poisoned".to_string())?;
        let entry = guard
            .entries
            .iter()
            .find(|entry| entry.manifest.plugin.id == id)
            .ok_or_else(|| format!("plugin '{id}' is not installed"))?;
        if entry.source != "user" {
            return Err("development plugins cannot be uninstalled".into());
        }
        entry.dir.clone()
    };
    reload();
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let mut records = load_records();
    records.plugins.remove(&id);
    save_records(&records)?;
    reload();
    Ok(())
}

#[tauri::command]
pub fn plugin_trust(id: String) -> Result<PluginInfo, String> {
    let signer = {
        let guard = registry()
            .lock()
            .map_err(|_| "plugin registry lock poisoned".to_string())?;
        let entry = guard
            .entries
            .iter()
            .find(|entry| entry.manifest.plugin.id == id)
            .ok_or_else(|| format!("plugin '{id}' is not installed"))?;
        entry
            .signer
            .clone()
            .ok_or_else(|| "plugin is not signed".to_string())?
    };
    let mut trust = load_trust();
    trust.keys.insert(
        signer.key_id.clone(),
        TrustedKey {
            name: String::new(),
            public_key: signer.public_key.clone(),
            added_at: today_utc(),
        },
    );
    save_trust(&trust)?;
    reload();
    find_info(&id)
}

#[tauri::command]
pub fn trusted_key_rename(key_id: String, name: String) -> Result<(), String> {
    let mut trust = load_trust();
    let key = trust
        .keys
        .get_mut(&key_id)
        .ok_or_else(|| format!("signer {key_id} is not trusted"))?;
    key.name = name.trim().to_string();
    save_trust(&trust)
}

#[tauri::command]
pub fn plugin_open_folder() -> Result<(), String> {
    let dir = paths::plugins_dir()?;
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let mut command = std::process::Command::new("explorer");
    command
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("failed to open {}: {e}", dir.display()))?;
    Ok(())
}

#[tauri::command]
pub fn trusted_keys() -> Vec<TrustedKeyView> {
    let trust = load_trust();
    trust
        .keys
        .into_iter()
        .map(|(key_id, key)| TrustedKeyView {
            key_id,
            name: key.name,
            public_key: key.public_key,
            added_at: key.added_at,
        })
        .collect()
}

#[tauri::command]
pub fn trusted_key_forget(key_id: String) -> Result<(), String> {
    let mut trust = load_trust();
    trust.keys.remove(&key_id);
    save_trust(&trust)?;
    reload();
    Ok(())
}

fn setting_value_from_json(
    decl: &SettingDecl,
    value: &serde_json::Value,
) -> Result<SettingValue, String> {
    let parsed = match value {
        serde_json::Value::Bool(b) => SettingValue::Bool(*b),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SettingValue::Int(i)
            } else if let Some(f) = n.as_f64() {
                SettingValue::Float(f)
            } else {
                return Err(format!("setting '{}' needs a number", decl.key));
            }
        }
        serde_json::Value::String(s) => SettingValue::Str(s.clone()),
        _ => return Err(format!("setting '{}' has an unsupported value", decl.key)),
    };
    if !type_matches(&decl.kind, &parsed) {
        return Err(format!(
            "setting '{}' expects a {} value",
            decl.key, decl.kind
        ));
    }
    if decl.kind == "select" {
        if let SettingValue::Str(text) = &parsed {
            if !decl.options.contains(text) {
                return Err(format!("setting '{}' is not one of its options", decl.key));
            }
        }
    }
    if matches!(decl.kind.as_str(), "number" | "range") {
        let numeric = match &parsed {
            SettingValue::Int(value) => *value as f64,
            SettingValue::Float(value) => *value,
            _ => 0.0,
        };
        if let Some(min) = decl.min {
            if numeric < min {
                return Err(format!("setting '{}' must be at least {min}", decl.key));
            }
        }
        if let Some(max) = decl.max {
            if numeric > max {
                return Err(format!("setting '{}' must be at most {max}", decl.key));
            }
        }
    }
    Ok(parsed)
}

#[tauri::command]
pub fn plugin_set_setting(
    id: String,
    key: String,
    value: serde_json::Value,
) -> Result<PluginInfo, String> {
    let mut guard = registry()
        .lock()
        .map_err(|_| "plugin registry lock poisoned".to_string())?;
    let entry = guard
        .entries
        .iter_mut()
        .find(|entry| entry.manifest.plugin.id == id)
        .ok_or_else(|| format!("plugin '{id}' is not installed"))?;
    if let Some(error) = &entry.load_error {
        return Err(format!("plugin '{id}' failed to load: {error}"));
    }
    let decl = entry
        .manifest
        .settings
        .iter()
        .find(|decl| decl.key == key)
        .cloned()
        .ok_or_else(|| format!("plugin '{id}' has no setting '{key}'"))?;
    let parsed = setting_value_from_json(&decl, &value)?;
    let mut stored = read_stored_settings(&id);
    stored.insert(key.clone(), parsed);
    let next = effective_settings(&entry.manifest, &stored);
    let path = settings_path(&id)?;
    save_toml_file(&path, &next)?;
    if let Some(runtime) = &entry.runtime {
        runtime
            .lock()
            .map_err(|_| "plugin runtime lock poisoned".to_string())?
            .set_settings(next.clone());
    }
    entry.settings = next;
    Ok(info_from_entry(entry))
}

pub fn match_plugin_for_path(source: &Path) -> Option<String> {
    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())?;
    let guard = registry().lock().ok()?;
    guard
        .entries
        .iter()
        .find(|entry| {
            entry.enabled
                && entry.load_error.is_none()
                && entry
                    .manifest
                    .plugin
                    .extensions
                    .iter()
                    .any(|candidate| candidate.eq_ignore_ascii_case(&ext))
        })
        .map(|entry| entry.manifest.plugin.id.clone())
}

pub fn build_spec(plugin_id: &str, ctx: &BuildCtx) -> Result<BuildSpec, String> {
    let guard = registry()
        .lock()
        .map_err(|_| "plugin registry lock poisoned".to_string())?;
    let entry = guard
        .entries
        .iter()
        .find(|entry| entry.manifest.plugin.id == plugin_id)
        .ok_or_else(|| format!("plugin '{plugin_id}' is not installed"))?;
    if !entry.enabled {
        return Err(format!("plugin '{plugin_id}' is disabled"));
    }
    if let Some(error) = &entry.load_error {
        return Err(format!("plugin '{plugin_id}' failed to load: {error}"));
    }
    let runtime = entry
        .runtime
        .clone()
        .ok_or_else(|| format!("plugin '{plugin_id}' is not loaded"))?;
    drop(guard);
    let runtime = runtime
        .lock()
        .map_err(|_| "plugin runtime lock poisoned".to_string())?;
    if !runtime.has_build() {
        return Err(format!(
            "plugin '{plugin_id}' does not register a build hook"
        ));
    }
    runtime
        .call_build(ctx)
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))
}

#[tauri::command]
pub fn plugin_format(
    plugin_id: Option<String>,
    action: String,
    selection: String,
) -> Result<Option<serde_json::Value>, String> {
    let Some(plugin_id) = plugin_id else {
        return Ok(None);
    };
    let guard = registry()
        .lock()
        .map_err(|_| "plugin registry lock poisoned".to_string())?;
    let Some(entry) = guard
        .entries
        .iter()
        .find(|entry| entry.manifest.plugin.id == plugin_id)
    else {
        return Ok(None);
    };
    let Some(runtime) = entry.runtime.clone() else {
        return Ok(None);
    };
    drop(guard);
    let runtime = runtime
        .lock()
        .map_err(|_| "plugin runtime lock poisoned".to_string())?;
    if !runtime.has_format() {
        return Ok(None);
    }
    runtime
        .call_format(&action, &selection)
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))
}

pub(crate) fn build_diagnostics(
    plugin_id: &str,
    log: &str,
    ctx: &crate::plugin_lua::BuildCtx,
) -> Result<Vec<crate::plugin_lua_diagnostics::Diagnostic>, String> {
    let Some(runtime) = super::insert::runtime_for(plugin_id)? else {
        return Ok(Vec::new());
    };
    let runtime = runtime
        .lock()
        .map_err(|_| "plugin runtime lock poisoned".to_string())?;
    if !runtime.has_diagnostics() {
        return Ok(Vec::new());
    }
    runtime
        .call_diagnostics(log, ctx)
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))
}

pub(crate) fn build_rerun(plugin_id: &str, log: &str) -> Result<bool, String> {
    let Some(runtime) = super::insert::runtime_for(plugin_id)? else {
        return Ok(false);
    };
    let runtime = runtime
        .lock()
        .map_err(|_| "plugin runtime lock poisoned".to_string())?;
    if !runtime.has_rerun() {
        return Ok(false);
    }
    runtime
        .call_rerun(log)
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))
}

#[tauri::command]
pub fn plugin_symbols(
    plugin_id: Option<String>,
    locale: Option<String>,
) -> Result<Option<crate::plugin_lua_symbols::SymbolMenu>, String> {
    let Some(plugin_id) = plugin_id else {
        return Ok(None);
    };
    plugin_i18n::set_locale(locale.as_deref());
    let Some(runtime) = super::insert::runtime_for(&plugin_id)? else {
        return Ok(None);
    };
    let runtime = runtime
        .lock()
        .map_err(|_| "plugin runtime lock poisoned".to_string())?;
    if !runtime.has_symbols() {
        return Ok(None);
    }
    runtime
        .call_symbols()
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))
}
