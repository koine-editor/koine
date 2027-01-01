use crate::paths;
use crate::plugin_lua::{BuildCtx, BuildSpec, PluginRuntime};
use crate::plugin_package::{
    check_api, collect_plugin_files, load_completions, load_icon, load_toml_file, parse_manifest_text,
    read_package, save_toml_file, today_utc, validate_update_url, verify_signature, write_package,
    CompletionItem, InstalledStore, ManifestFile, PluginRecord, SettingDecl, SettingValue,
    SignatureInfo, TrustStore, TrustedKey, MANIFEST_FILE, PACKAGE_EXT,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const UPDATE_MANIFEST_LIMIT: u64 = 1024 * 1024;
const UPDATE_DOWNLOAD_LIMIT: u64 = 40 * 1024 * 1024;
const IMPORT_FILE_LIMIT: u64 = 48 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginHooks {
    pub build: bool,
    pub format: bool,
    pub symbol: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingView {
    pub key: String,
    pub kind: String,
    pub label: String,
    pub help: String,
    pub placeholder: Option<String>,
    pub secret: bool,
    pub multiline: bool,
    pub options: Vec<String>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: Option<f64>,
    pub unit: String,
    pub default: Option<SettingValue>,
    pub value: SettingValue,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub api: String,
    pub description: String,
    pub authors: Vec<String>,
    pub license: String,
    pub source: String,
    pub removable: bool,
    pub enabled: bool,
    pub loaded: bool,
    pub load_error: Option<String>,
    pub signature: String,
    pub key_id: Option<String>,
    pub trusted: bool,
    pub extensions: Vec<String>,
    pub syntax: String,
    pub capabilities: Vec<String>,
    pub hooks: PluginHooks,
    pub outline: Vec<crate::plugin_package::OutlineRule>,
    pub settings: Vec<SettingView>,
    pub completion: Vec<CompletionItem>,
    pub icon: Option<String>,
    pub update_manifest: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    pub signature: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedKeyView {
    pub key_id: String,
    pub name: String,
    pub public_key: String,
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub id: String,
    pub name: String,
    pub current_version: String,
    pub version: String,
    pub notes: String,
    pub sha256: String,
    pub url: String,
    pub file: String,
    pub size: Option<u64>,
    pub api: Option<String>,
}

struct PluginEntry {
    manifest: ManifestFile,
    dir: PathBuf,
    source: &'static str,
    enabled: bool,
    signature: String,
    signer: Option<SignatureInfo>,
    trusted: bool,
    loaded: bool,
    load_error: Option<String>,
    runtime: Option<PluginRuntime>,
    has_build: bool,
    has_format: bool,
    has_symbol: bool,
    settings: BTreeMap<String, SettingValue>,
    completions: Vec<CompletionItem>,
    icon: Option<String>,
}

#[derive(Default)]
struct Registry {
    entries: Vec<PluginEntry>,
}

static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();

fn registry() -> &'static Mutex<Registry> {
    REGISTRY.get_or_init(|| Mutex::new(Registry::default()))
}

fn default_for_decl(decl: &SettingDecl) -> SettingValue {
    decl.default_value()
}

fn type_matches(kind: &str, value: &SettingValue) -> bool {
    match kind {
        "text" | "select" => matches!(value, SettingValue::Str(_)),
        "number" | "range" => matches!(value, SettingValue::Int(_) | SettingValue::Float(_)),
        "toggle" => matches!(value, SettingValue::Bool(_)),
        _ => false,
    }
}

fn effective_settings(
    manifest: &ManifestFile,
    stored: &BTreeMap<String, SettingValue>,
) -> BTreeMap<String, SettingValue> {
    let mut out = BTreeMap::new();
    for decl in &manifest.settings {
        let value = stored
            .get(&decl.key)
            .filter(|value| type_matches(&decl.kind, value))
            .cloned()
            .unwrap_or_else(|| default_for_decl(decl));
        out.insert(decl.key.clone(), value);
    }
    out
}

fn settings_path(id: &str) -> Result<PathBuf, String> {
    Ok(paths::plugin_settings_dir()?.join(format!("{id}.toml")))
}

fn read_stored_settings(id: &str) -> BTreeMap<String, SettingValue> {
    settings_path(id)
        .map(|path| load_toml_file::<BTreeMap<String, SettingValue>>(&path))
        .unwrap_or_default()
}

fn plugin_child_dirs(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if root.join(MANIFEST_FILE).is_file() {
        out.push(root.to_path_buf());
        return out;
    }
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() && path.join(MANIFEST_FILE).is_file() {
                out.push(path);
            }
        }
    }
    out.sort();
    out
}

fn dev_plugin_roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(env) = std::env::var_os("KOINE_PLUGINS_DIR") {
        roots.extend(std::env::split_paths(&env));
    }
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd.join("plugins"));
        roots.push(cwd.join("..").join("plugins"));
        roots.push(cwd.join("..").join("koine-plugins").join("plugins"));
        roots.push(cwd.join("..").join("..").join("koine-plugins").join("plugins"));
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut current = exe.parent().map(Path::to_path_buf);
        for _ in 0..7 {
            let Some(dir) = current else {
                break;
            };
            roots.push(dir.join("plugins"));
            roots.push(dir.join("koine-plugins").join("plugins"));
            current = dir.parent().map(Path::to_path_buf);
        }
    }
    let mut seen = HashSet::new();
    let mut dirs = Vec::new();
    for root in roots {
        let canonical = fs::canonicalize(&root).ok();
        let Some(root) = canonical else {
            continue;
        };
        if !seen.insert(root.clone()) {
            continue;
        }
        dirs.extend(plugin_child_dirs(&root));
    }
    dirs
}

fn placeholder_entry(dir: &Path, source: &'static str, error: String) -> PluginEntry {
    let id = dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("plugin")
        .to_string();
    let manifest = ManifestFile {
        plugin: crate::plugin_package::PluginMeta {
            id: id.clone(),
            name: id.clone(),
            version: String::new(),
            api: String::new(),
            description: String::new(),
            authors: Vec::new(),
            license: String::new(),
            entry: "main.lua".into(),
            syntax: None,
            extensions: Vec::new(),
            capabilities: Vec::new(),
            completion: None,
            icon: None,
        },
        settings: Vec::new(),
        outline: Vec::new(),
        update: None,
    };
    PluginEntry {
        manifest,
        dir: dir.to_path_buf(),
        source,
        enabled: false,
        signature: "unsigned".into(),
        signer: None,
        trusted: false,
        loaded: false,
        load_error: Some(error),
        runtime: None,
        has_build: false,
        has_format: false,
        has_symbol: false,
        settings: BTreeMap::new(),
        completions: Vec::new(),
        icon: None,
    }
}

fn load_entry(
    dir: &Path,
    source: &'static str,
    records: &InstalledStore,
    trust: &TrustStore,
) -> PluginEntry {
    let manifest_path = dir.join(MANIFEST_FILE);
    let text = match fs::read_to_string(&manifest_path) {
        Ok(text) => text,
        Err(error) => {
            return placeholder_entry(
                dir,
                source,
                format!("cannot read plugin.toml: {error}"),
            )
        }
    };
    let manifest = match parse_manifest_text(&text) {
        Ok(manifest) => manifest,
        Err(error) => return placeholder_entry(dir, source, error),
    };
    let completions = match load_completions(dir, &manifest) {
        Ok(items) => items,
        Err(error) => return placeholder_entry(dir, source, error),
    };
    let icon = match load_icon(dir, &manifest) {
        Ok(icon) => icon,
        Err(error) => return placeholder_entry(dir, source, error),
    };
    let id = manifest.plugin.id.clone();
    let record = records.plugins.get(&id);
    let enabled = if source == "dev" {
        true
    } else {
        record.map(|r| r.enabled).unwrap_or(cfg!(debug_assertions))
    };
    let signer = if source == "dev" {
        None
    } else {
        record.and_then(|r| r.signer.clone())
    };
    let trusted = signer
        .as_ref()
        .is_some_and(|info| trust.keys.contains_key(&info.key_id));
    let signature = if signer.is_some() {
        if trusted {
            "verified".to_string()
        } else {
            "unknown".to_string()
        }
    } else {
        "unsigned".to_string()
    };
    let stored = read_stored_settings(&id);
    let settings = effective_settings(&manifest, &stored);
    let mut entry = PluginEntry {
        manifest,
        dir: dir.to_path_buf(),
        source,
        enabled,
        signature,
        signer,
        trusted,
        loaded: false,
        load_error: None,
        runtime: None,
        has_build: false,
        has_format: false,
        has_symbol: false,
        settings,
        completions,
        icon,
    };
    if entry.enabled {
        match PluginRuntime::load(&entry.manifest, &entry.dir, entry.settings.clone()) {
            Ok(runtime) => {
                entry.has_build = runtime.has_build();
                entry.has_format = runtime.has_format();
                entry.has_symbol = runtime.has_symbol();
                entry.runtime = Some(runtime);
                entry.loaded = true;
            }
            Err(error) => {
                entry.load_error = Some(error);
            }
        }
    }
    entry
}

fn load_entries() -> Vec<PluginEntry> {
    let records: InstalledStore = paths::records_path()
        .map(|path| load_toml_file(&path))
        .unwrap_or_default();
    let trust: TrustStore = paths::trusted_keys_path()
        .map(|path| load_toml_file(&path))
        .unwrap_or_default();
    let mut entries: BTreeMap<String, PluginEntry> = BTreeMap::new();

    for dir in dev_plugin_roots() {
        let entry = load_entry(&dir, "dev", &records, &trust);
        entries.insert(entry.manifest.plugin.id.clone(), entry);
    }
    let user_root = paths::plugins_dir().ok();
    if let Some(root) = user_root {
        for dir in plugin_child_dirs(&root) {
            let entry = load_entry(&dir, "user", &records, &trust);
            entries.insert(entry.manifest.plugin.id.clone(), entry);
        }
    }
    entries.into_values().collect()
}

pub fn init() {
    reload();
}

fn reload() {
    let entries = load_entries();
    if let Ok(mut guard) = registry().lock() {
        guard.entries = entries;
    }
}

fn info_from_entry(entry: &PluginEntry) -> PluginInfo {
    let settings = entry
        .manifest
        .settings
        .iter()
        .map(|decl| SettingView {
            key: decl.key.clone(),
            kind: decl.kind.clone(),
            label: decl.label.clone(),
            help: decl.help.clone(),
            placeholder: decl.placeholder.clone(),
            secret: decl.secret,
            multiline: decl.multiline,
            options: decl.options.clone(),
            min: decl.min,
            max: decl.max,
            step: decl.step,
            unit: decl.unit.clone(),
            default: Some(default_for_decl(decl)),
            value: entry
                .settings
                .get(&decl.key)
                .cloned()
                .unwrap_or_else(|| default_for_decl(decl)),
        })
        .collect();
    PluginInfo {
        id: entry.manifest.plugin.id.clone(),
        name: entry.manifest.plugin.name.clone(),
        version: entry.manifest.plugin.version.clone(),
        api: entry.manifest.plugin.api.clone(),
        description: entry.manifest.plugin.description.clone(),
        authors: entry.manifest.plugin.authors.clone(),
        license: entry.manifest.plugin.license.clone(),
        source: entry.source.to_string(),
        removable: entry.source == "user",
        enabled: entry.enabled,
        loaded: entry.loaded,
        load_error: entry.load_error.clone(),
        signature: entry.signature.clone(),
        key_id: entry.signer.as_ref().map(|info| info.key_id.clone()),
        trusted: entry.trusted,
        extensions: entry.manifest.plugin.extensions.clone(),
        syntax: entry.manifest.plugin.syntax.clone().unwrap_or_default(),
        capabilities: entry.manifest.plugin.capabilities.clone(),
        hooks: PluginHooks {
            build: entry.has_build,
            format: entry.has_format,
            symbol: entry.has_symbol,
        },
        outline: entry.manifest.outline.clone(),
        settings,
        completion: entry.completions.clone(),
        icon: entry.icon.clone(),
        update_manifest: entry
            .manifest
            .update
            .as_ref()
            .map(|update| update.manifest.clone()),
    }
}

#[tauri::command]
pub fn plugins_list() -> Vec<PluginInfo> {
    match registry().lock() {
        Ok(guard) => guard.entries.iter().map(info_from_entry).collect(),
        Err(_) => Vec::new(),
    }
}

fn find_info(id: &str) -> Result<PluginInfo, String> {
    let guard = registry()
        .lock()
        .map_err(|_| "plugin registry lock poisoned".to_string())?;
    guard
        .entries
        .iter()
        .find(|entry| entry.manifest.plugin.id == id)
        .map(info_from_entry)
        .ok_or_else(|| format!("plugin '{id}' is not installed"))
}

fn load_records() -> InstalledStore {
    paths::records_path()
        .map(|path| load_toml_file(&path))
        .unwrap_or_default()
}

fn save_records(records: &InstalledStore) -> Result<(), String> {
    let path = paths::records_path()?;
    save_toml_file(&path, records)
}

fn load_trust() -> TrustStore {
    paths::trusted_keys_path()
        .map(|path| load_toml_file(&path))
        .unwrap_or_default()
}

fn save_trust(store: &TrustStore) -> Result<(), String> {
    let path = paths::trusted_keys_path()?;
    save_toml_file(&path, store)
}

fn install_package_bytes(bytes: &[u8]) -> Result<String, String> {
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
        runtime.set_settings(next.clone());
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
        .as_ref()
        .ok_or_else(|| format!("plugin '{plugin_id}' is not loaded"))?;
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
    let Some(runtime) = entry.runtime.as_ref() else {
        return Ok(None);
    };
    if !runtime.has_format() {
        return Ok(None);
    }
    runtime
        .call_format(&action, &selection)
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))
}

#[tauri::command]
pub fn plugin_symbol(
    plugin_id: Option<String>,
    item: serde_json::Value,
) -> Result<Option<String>, String> {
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
    let Some(runtime) = entry.runtime.as_ref() else {
        return Ok(None);
    };
    if !runtime.has_symbol() {
        return Ok(None);
    }
    runtime
        .call_symbol(item)
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))
}

#[derive(Debug, Deserialize)]
struct LatestManifest {
    #[serde(default)]
    schema: u32,
    #[serde(default)]
    plugins: Vec<UpdateEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct UpdateEntry {
    id: String,
    #[serde(default)]
    name: String,
    version: String,
    #[serde(default)]
    api: Option<String>,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    file: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    size: Option<u64>,
}

#[allow(deprecated)]
fn http_agent() -> ureq::Agent {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(20)))
        .user_agent(format!("Koine/{}", env!("CARGO_PKG_VERSION")))
        .build();
    ureq::Agent::new_with_config(config)
}

fn http_read(url: &str, limit: u64) -> Result<Vec<u8>, String> {
    validate_update_url(url)?;
    let mut response = http_agent()
        .get(url)
        .call()
        .map_err(|e| format!("request failed for {url}: {e}"))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!("{url} returned HTTP {status}"));
    }
    let mut reader = response.body_mut().with_config().limit(limit).reader();
    let mut bytes = Vec::new();
    let mut block = [0u8; 32 * 1024];
    loop {
        use std::io::Read as _;
        let read = reader
            .read(&mut block)
            .map_err(|e| format!("failed reading {url}: {e}"))?;
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&block[..read]);
        if bytes.len() as u64 > limit {
            return Err(format!("{url} exceeds download limit"));
        }
    }
    Ok(bytes)
}

fn fetch_latest(url: &str) -> Result<Vec<UpdateEntry>, String> {
    let bytes = http_read(url, UPDATE_MANIFEST_LIMIT)?;
    let text = String::from_utf8(bytes).map_err(|_| "update manifest is not UTF-8".to_string())?;
    let manifest: LatestManifest =
        serde_json::from_str(&text).map_err(|e| format!("invalid update manifest: {e}"))?;
    if manifest.schema != 1 {
        return Err(format!(
            "unsupported update manifest schema {}",
            manifest.schema
        ));
    }
    Ok(manifest.plugins)
}

fn parse_version(value: &str) -> Vec<u64> {
    value
        .trim_start_matches('v')
        .split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse::<u64>().ok())
        .collect()
}

fn version_gt(candidate: &str, current: &str) -> bool {
    let a = parse_version(candidate);
    let b = parse_version(current);
    for index in 0..a.len().max(b.len()) {
        let x = a.get(index).copied().unwrap_or(0);
        let y = b.get(index).copied().unwrap_or(0);
        if x != y {
            return x > y;
        }
    }
    false
}

fn entry_update_source(id: &str) -> Result<(String, String), String> {
    let guard = registry()
        .lock()
        .map_err(|_| "plugin registry lock poisoned".to_string())?;
    let entry = guard
        .entries
        .iter()
        .find(|entry| entry.manifest.plugin.id == id)
        .ok_or_else(|| format!("plugin '{id}' is not installed"))?;
    let url = entry
        .manifest
        .update
        .as_ref()
        .map(|update| update.manifest.clone())
        .ok_or_else(|| format!("plugin '{id}' does not declare an update source"))?;
    Ok((url, entry.manifest.plugin.version.clone()))
}

#[tauri::command]
pub async fn plugin_check_update(id: String) -> Result<Option<UpdateInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || check_update_blocking(&id))
        .await
        .map_err(|e| e.to_string())?
}

fn check_update_blocking(id: &str) -> Result<Option<UpdateInfo>, String> {
    let (url, current_version) = entry_update_source(id)?;
    let entries = fetch_latest(&url)?;
    let Some(entry) = entries.into_iter().find(|entry| entry.id == id) else {
        return Ok(None);
    };
    if let Some(api) = &entry.api {
        check_api(id, api)?;
    }
    if !version_gt(&entry.version, &current_version) {
        return Ok(None);
    }
    Ok(Some(UpdateInfo {
        id: id.to_string(),
        name: entry.name,
        current_version,
        version: entry.version,
        notes: entry.notes,
        sha256: entry.sha256,
        url: entry.url,
        file: entry.file,
        size: entry.size,
        api: entry.api,
    }))
}

#[tauri::command]
pub async fn plugin_update(id: String) -> Result<PluginInfo, String> {
    tauri::async_runtime::spawn_blocking(move || update_blocking(&id))
        .await
        .map_err(|e| e.to_string())?
}

fn update_blocking(id: &str) -> Result<PluginInfo, String> {
    let (url, current_version) = entry_update_source(id)?;
    let entries = fetch_latest(&url)?;
    let entry = entries
        .into_iter()
        .find(|entry| entry.id == id)
        .ok_or_else(|| format!("plugin '{id}' is not listed in its update manifest"))?;
    if let Some(api) = &entry.api {
        check_api(id, api)?;
    }
    if !version_gt(&entry.version, &current_version) {
        return Err(format!("plugin '{id}' is already up to date"));
    }
    if entry.sha256.len() != 64 || !entry.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("update manifest entry has an invalid sha256".into());
    }
    let bytes = http_read(&entry.url, UPDATE_DOWNLOAD_LIMIT)?;
    use sha2::{Digest, Sha256};
    let actual = crate::plugin_package::hex(&Sha256::digest(&bytes));
    if !actual.eq_ignore_ascii_case(&entry.sha256) {
        return Err("downloaded package sha256 does not match the update manifest".into());
    }
    install_package_bytes(&bytes)?;
    find_info(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions_numerically() {
        assert!(version_gt("0.1.1", "0.1.0"));
        assert!(version_gt("0.2.0", "0.1.9"));
        assert!(version_gt("1.0.0", "0.9.9"));
        assert!(!version_gt("0.1.0", "0.1.0"));
        assert!(!version_gt("0.1.0", "0.1.1"));
    }

    static TEST_ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn install_trust_export_and_uninstall_signed_package() {
        let _env = TEST_ENV_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!(
            "koine-plugin-install-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let previous = std::env::var_os("XDG_CONFIG_HOME");
        std::env::set_var("XDG_CONFIG_HOME", &root);

        let bytes = fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/fixture.knx"),
        )
        .unwrap();
        let id = install_package_bytes(&bytes).unwrap();
        assert_eq!(id, "fixture");
        let info = find_info("fixture").unwrap();
        assert_eq!(info.signature, "unknown");
        assert!(!info.trusted);
        assert_eq!(info.settings.len(), 4);
        assert_eq!(info.settings[0].kind, "range");
        assert_eq!(info.settings[0].value, SettingValue::Int(3));
        assert_eq!(info.settings[1].value, SettingValue::Bool(true));
        assert_eq!(info.settings[2].value, SettingValue::Str("hello".into()));
        assert_eq!(info.settings[3].value, SettingValue::Str("a".into()));

        // Signer continuity: an unsigned replacement of the same id is rejected.
        let parsed = read_package(&bytes).unwrap();
        let unsigned = write_package(&parsed.files, None).unwrap();
        assert!(install_package_bytes(&unsigned).is_err());

        let trusted = plugin_trust("fixture".into()).unwrap();
        assert_eq!(trusted.signature, "verified");
        assert!(trusted.trusted);
        assert!(trusted.key_id.is_some());

        // Settings persist outside the plugin directory and hot-update the runtime.
        let updated =
            plugin_set_setting("fixture".into(), "scale".into(), serde_json::json!(7)).unwrap();
        assert_eq!(updated.settings[0].value, SettingValue::Int(7));
        assert!(
            plugin_set_setting("fixture".into(), "scale".into(), serde_json::json!(99)).is_err()
        );

        // Export keeps a still-valid signature, drops it after the payload changes.
        let kept_path = root.join("kept.knx");
        let kept = plugin_export(
            "fixture".into(),
            kept_path.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert_eq!(kept.signature, "kept");
        assert!(read_package(&fs::read(&kept_path).unwrap())
            .unwrap()
            .signature
            .is_some());

        let plugin_dir = paths::plugins_dir().unwrap().join("fixture");
        fs::write(plugin_dir.join("main.lua"), b"koine.log.info('changed')").unwrap();
        let dropped_path = root.join("dropped.knx");
        let dropped = plugin_export(
            "fixture".into(),
            dropped_path.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert_eq!(dropped.signature, "dropped");
        assert!(read_package(&fs::read(&dropped_path).unwrap())
            .unwrap()
            .signature
            .is_none());

        plugin_uninstall("fixture".into()).unwrap();
        assert!(find_info("fixture").is_err());

        match previous {
            Some(value) => std::env::set_var("XDG_CONFIG_HOME", value),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn updates_from_local_manifest_and_preserves_settings() {
        use sha2::{Digest, Sha256};
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::Arc;

        let _env = TEST_ENV_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!(
            "koine-plugin-update-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let previous = std::env::var_os("XDG_CONFIG_HOME");
        std::env::set_var("XDG_CONFIG_HOME", &root);

        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures");
        let old_bytes = fs::read(fixtures.join("updatable-1.0.0.knx")).unwrap();
        let new_bytes = fs::read(fixtures.join("updatable-1.1.0.knx")).unwrap();
        install_package_bytes(&old_bytes).unwrap();
        let initial = find_info("updatable").unwrap();
        assert_eq!(initial.version, "1.0.0");
        plugin_set_setting("updatable".into(), "note".into(), serde_json::json!("keep me"))
            .unwrap();

        let sha = crate::plugin_package::hex(&Sha256::digest(&new_bytes));
        let latest = format!(
            r#"{{"schema":1,"plugins":[{{"id":"updatable","name":"Updatable","version":"1.1.0","api":"v1.0","file":"updatable-1.1.0.knx","sha256":"{sha}","url":"http://127.0.0.1:45731/updatable-1.1.0.knx","notes":"Test notes"}}]}}"#
        );
        let listener = TcpListener::bind("127.0.0.1:45731").unwrap();
        let shared = Arc::new((latest, new_bytes));
        let server = shared.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else {
                    break;
                };
                let mut buf = [0u8; 4096];
                let count = stream.read(&mut buf).unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..count]);
                let path = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/");
                let body = if path == "/latest.json" {
                    server.0.clone().into_bytes()
                } else if path == "/updatable-1.1.0.knx" {
                    server.1.clone()
                } else {
                    b"not found".to_vec()
                };
                let status = if path.starts_with('/') && body != b"not found" {
                    "200 OK"
                } else {
                    "404 Not Found"
                };
                let header = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&body);
            }
        });

        let update = check_update_blocking("updatable").unwrap().unwrap();
        assert_eq!(update.version, "1.1.0");
        assert_eq!(update.notes, "Test notes");
        let updated = update_blocking("updatable").unwrap();
        assert_eq!(updated.version, "1.1.0");
        assert_eq!(
            updated.settings[0].value,
            SettingValue::Str("keep me".into())
        );
        assert_eq!(updated.signature, "unknown");
        plugin_uninstall("updatable".into()).unwrap();

        match previous {
            Some(value) => std::env::set_var("XDG_CONFIG_HOME", value),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
        let _ = fs::remove_dir_all(&root);
    }
}
