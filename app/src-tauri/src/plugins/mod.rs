use crate::paths;
use crate::plugin_i18n;
use crate::plugin_lua::{BuildCtx, BuildSpec, PluginRuntime};
use crate::plugin_lua_ext::PanelDescriptor;
use crate::plugin_package::{
    check_api, collect_plugin_files, load_completions, load_icon, load_syntax, load_toml_file,
    parse_manifest_text,
    read_package, save_toml_file, today_utc, verify_signature, write_package,
    CompletionItem, InstalledStore, ManifestFile, PluginRecord, SettingCondition, SettingDecl,
    SettingValue, SignatureInfo, SyntaxInfo, TrustStore, TrustedKey, MANIFEST_FILE, PACKAGE_EXT,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

const UPDATE_MANIFEST_LIMIT: u64 = 1024 * 1024;
const UPDATE_DOWNLOAD_LIMIT: u64 = 40 * 1024 * 1024;
const IMPORT_FILE_LIMIT: u64 = 48 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginHooks {
    pub build: bool,
    pub format: bool,
    pub symbols: bool,
    pub insert: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingView {
    pub key: String,
    pub kind: String,
    pub label: String,
    pub help: String,
    pub placeholder: Option<String>,
    pub group: String,
    pub disabled_when: Vec<SettingCondition>,
    pub accept: Vec<String>,
    pub secret: bool,
    pub multiline: bool,
    pub options: Vec<String>,
    pub option_labels: Vec<String>,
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
    pub api_supported: bool,
    pub host_api: String,
    pub extensions: Vec<String>,
    pub syntax: SyntaxInfo,
    pub capabilities: Vec<String>,
    pub hooks: PluginHooks,
    pub outline: Vec<crate::plugin_package::OutlineRule>,
    pub related: Vec<crate::plugin_package::RelatedRule>,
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
    api_supported: bool,
    runtime: Option<Arc<Mutex<PluginRuntime>>>,
    panels: Vec<PanelDescriptor>,
    has_build: bool,
    has_format: bool,
    has_symbols: bool,
    has_insert: bool,
    settings: BTreeMap<String, SettingValue>,
    completions: Vec<CompletionItem>,
    syntax: SyntaxInfo,
    icon: Option<String>,
    langs: BTreeMap<String, BTreeMap<String, String>>,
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
        "text" | "select" | "file" => matches!(value, SettingValue::Str(_)),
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
        let mut current = Some(cwd.as_path());
        for _ in 0..5 {
            let Some(dir) = current else {
                break;
            };
            roots.push(dir.join("plugins"));
            roots.push(dir.join("plugins").join("plugins"));
            roots.push(dir.join("koine-plugins").join("plugins"));
            current = dir.parent();
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut current = exe.parent().map(Path::to_path_buf);
        for _ in 0..7 {
            let Some(dir) = current else {
                break;
            };
            roots.push(dir.join("plugins"));
            roots.push(dir.join("plugins").join("plugins"));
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
            extensions: Vec::new(),
            capabilities: Vec::new(),
            completion: None,
            icon: None,
            langs: Vec::new(),
        },
        settings: Vec::new(),
        outline: Vec::new(),
        related: Vec::new(),
        update: None,
        syntax: None,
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
        api_supported: true,
        runtime: None,
        panels: Vec::new(),
        has_build: false,
        has_format: false,
        has_symbols: false,
        has_insert: false,
        settings: BTreeMap::new(),
        completions: Vec::new(),
        syntax: SyntaxInfo::default(),
        icon: None,
        langs: BTreeMap::new(),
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
        Err(error) => {
            let mut entry = placeholder_entry(dir, source, error);
            if let Some(meta) = crate::plugin_package::peek_plugin_meta(&text) {
                entry.api_supported = check_api(&meta.id, &meta.api).is_ok();
                entry.manifest.plugin = meta;
            }
            return entry;
        }
    };
    let completions = match load_completions(dir, &manifest) {
        Ok(items) => items,
        Err(error) => return placeholder_entry(dir, source, error),
    };
    let icon = match load_icon(dir, &manifest) {
        Ok(icon) => icon,
        Err(error) => return placeholder_entry(dir, source, error),
    };
    let syntax = match load_syntax(dir, &manifest) {
        Ok(syntax) => syntax,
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
    let langs = plugin_i18n::load_packs(&dir, &manifest.plugin.langs);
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
        api_supported: true,
        runtime: None,
        panels: Vec::new(),
        has_build: false,
        has_format: false,
        has_symbols: false,
        has_insert: false,
        settings,
        completions,
        syntax,
        icon,
        langs,
    };
    if entry.enabled {
        match PluginRuntime::load(&entry.manifest, &entry.dir, entry.settings.clone()) {
            Ok(runtime) => {
                entry.has_build = runtime.has_build();
                entry.has_format = runtime.has_format();
                entry.has_symbols = runtime.has_symbols();
                entry.has_insert = runtime.has_insert();
                entry.panels = runtime.panels();
                entry.runtime = Some(Arc::new(Mutex::new(runtime)));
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

    let user_root = paths::plugins_dir().ok();
    if let Some(root) = user_root {
        for dir in plugin_child_dirs(&root) {
            let entry = load_entry(&dir, "user", &records, &trust);
            entries.insert(entry.manifest.plugin.id.clone(), entry);
        }
    }
    for dir in dev_plugin_roots() {
        let entry = load_entry(&dir, "dev", &records, &trust);
        entries.insert(entry.manifest.plugin.id.clone(), entry);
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

pub fn reload_now() -> Vec<PluginInfo> {
    reload();
    plugins_list(None)
}

fn info_from_entry(entry: &PluginEntry) -> PluginInfo {
    let tr = |text: &str| plugin_i18n::lookup(&entry.langs, text);
    let id = &entry.manifest.plugin.id;
    let macro_dir = paths::plugin_macros_dir(id)
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    let settings = entry
        .manifest
        .settings
        .iter()
        .map(|decl| SettingView {
            key: decl.key.clone(),
            kind: decl.kind.clone(),
            label: tr(&decl.label),
            help: tr(&decl.help),
            placeholder: decl.placeholder.as_deref().map(tr),
            group: tr(&decl.group),
            disabled_when: decl.disabled_when.clone(),
            accept: decl.accept.clone(),
            secret: decl.secret,
            multiline: decl.multiline,
            options: decl.options.clone(),
            option_labels: decl.options.iter().map(|option| tr(option)).collect(),
            min: decl.min,
            max: decl.max,
            step: decl.step,
            unit: decl.unit.clone(),
            default: Some(default_for_decl(decl)),
            value: if decl.kind == "directory" {
                SettingValue::Str(macro_dir.clone())
            } else {
                entry
                    .settings
                    .get(&decl.key)
                    .cloned()
                    .unwrap_or_else(|| default_for_decl(decl))
            },
        })
        .collect();
    PluginInfo {
        id: id.clone(),
        name: plugin_i18n::lookup_reserved(&entry.langs, "name", &entry.manifest.plugin.name),
        version: entry.manifest.plugin.version.clone(),
        api: entry.manifest.plugin.api.clone(),
        description: plugin_i18n::lookup_reserved(
            &entry.langs,
            "description",
            &entry.manifest.plugin.description,
        ),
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
        api_supported: entry.api_supported,
        host_api: crate::plugin_package::HOST_API.to_string(),
        extensions: entry.manifest.plugin.extensions.clone(),
        syntax: entry.syntax.clone(),
        capabilities: entry.manifest.plugin.capabilities.clone(),
        hooks: PluginHooks {
            build: entry.has_build,
            format: entry.has_format,
            symbols: entry.has_symbols,
            insert: entry.has_insert,
        },
        outline: entry.manifest.outline.clone(),
        related: entry.manifest.related.clone(),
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
pub fn plugins_list(locale: Option<String>) -> Vec<PluginInfo> {
    plugin_i18n::set_locale(locale.as_deref());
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


mod catalog;
mod commands;
mod insert;
pub mod macros;
mod panel;
mod updates;
mod watch;
#[cfg(test)]
mod tests;

pub use catalog::*;
pub use commands::*;
pub use insert::*;
pub use panel::*;
pub use updates::*;
pub use watch::watch;
