use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use mlua::{Function, Lua, LuaSerdeExt, Table, Value};
use serde::Serialize;

use crate::plugin_diff::{self, Patch};
use crate::plugin_host;
use crate::plugin_lua_net;
use crate::plugin_package::ManifestFile;

const MAX_PANELS: usize = 8;
const MAX_PANEL_COMMANDS: usize = 32;
const MAX_DATA_BYTES: usize = 4 * 1024 * 1024;
const MAX_PANEL_JSON_BYTES: usize = 1024 * 1024;
const MAX_MODULE_BYTES: u64 = 1024 * 1024;

pub struct PanelDef {
    pub id: String,
    pub title: String,
    pub render: Function,
    pub commands: HashMap<String, Function>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelDescriptor {
    pub id: String,
    pub title: String,
}

fn valid_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn has_capability(manifest: &ManifestFile, capability: &str) -> bool {
    manifest
        .plugin
        .capabilities
        .iter()
        .any(|value| value == capability)
}

fn runtime_error(error: impl std::fmt::Display) -> mlua::Error {
    mlua::Error::RuntimeError(error.to_string())
}

fn install_json(lua: &Lua, koine: &Table) -> Result<(), String> {
    let json = lua.create_table().map_err(|e| e.to_string())?;
    let decode = lua
        .create_function(|lua, text: String| {
            if text.len() > 16 * 1024 * 1024 {
                return Err(runtime_error("JSON text is too large"));
            }
            let value: serde_json::Value = serde_json::from_str(&text).map_err(runtime_error)?;
            lua.to_value(&value).map_err(runtime_error)
        })
        .map_err(|e| e.to_string())?;
    let encode = lua
        .create_function(|lua, value: Value| {
            let json: serde_json::Value = lua.from_value(value).map_err(runtime_error)?;
            serde_json::to_string(&json).map_err(runtime_error)
        })
        .map_err(|e| e.to_string())?;
    json.set("decode", decode).map_err(|e| e.to_string())?;
    json.set("encode", encode).map_err(|e| e.to_string())?;
    koine.set("json", json).map_err(|e| e.to_string())
}

fn install_http(lua: &Lua, koine: &Table) -> Result<(), String> {
    let http = plugin_lua_net::build(lua)?;
    koine.set("http", http).map_err(|e| e.to_string())
}

fn install_document(lua: &Lua, koine: &Table, plugin_id: &str) -> Result<(), String> {
    let document = lua.create_table().map_err(|e| e.to_string())?;
    let get_text = lua
        .create_function(|_, ()| Ok(plugin_host::document().map(|doc| doc.text).unwrap_or_default()))
        .map_err(|e| e.to_string())?;
    let get_path = lua
        .create_function(|_, ()| Ok(plugin_host::document().and_then(|doc| doc.path)))
        .map_err(|e| e.to_string())?;
    let get_dirty = lua
        .create_function(|_, ()| Ok(plugin_host::document().is_some_and(|doc| doc.dirty)))
        .map_err(|e| e.to_string())?;
    let get_selection = lua
        .create_function(|lua, ()| {
            let table = lua.create_table()?;
            let doc = plugin_host::document();
            let text = doc.as_ref().map(|value| value.selection_text.clone()).unwrap_or_default();
            let from = doc.as_ref().map(|value| value.selection_from).unwrap_or(0);
            let to = doc.as_ref().map(|value| value.selection_to).unwrap_or(0);
            table.set("text", text)?;
            table.set("from", from)?;
            table.set("to", to)?;
            Ok(table)
        })
        .map_err(|e| e.to_string())?;
    document.set("get_text", get_text).map_err(|e| e.to_string())?;
    document.set("get_path", get_path).map_err(|e| e.to_string())?;
    document.set("get_dirty", get_dirty).map_err(|e| e.to_string())?;
    document.set("get_selection", get_selection).map_err(|e| e.to_string())?;
    let owner_id = plugin_id.to_string();
    let replace_text = lua
        .create_function(move |_, text: String| {
            plugin_host::replace_document_text(&owner_id, text).map_err(runtime_error)?;
            Ok(true)
        })
        .map_err(|e| e.to_string())?;
    document.set("replace_text", replace_text).map_err(|e| e.to_string())?;
    koine.set("document", document).map_err(|e| e.to_string())
}

fn install_paths(lua: &Lua, koine: &Table, plugin_id: &str) -> Result<(), String> {
    let paths = lua.create_table().map_err(|e| e.to_string())?;
    let owner = plugin_id.to_string();
    let koine_dir = lua
        .create_function(move |_, name: String| {
            if name.is_empty()
                || name.len() > 32
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                return Err(runtime_error("invalid Koine directory name"));
            }
            let dir = crate::paths::config_dir()
                .map_err(runtime_error)?
                .join(&name)
                .join(&owner);
            fs::create_dir_all(&dir).map_err(runtime_error)?;
            Ok(dir.to_string_lossy().into_owned())
        })
        .map_err(|e| e.to_string())?;
    paths
        .set("koine_dir", koine_dir)
        .map_err(|e| e.to_string())?;
    koine.set("paths", paths).map_err(|e| e.to_string())
}

fn install_data(lua: &Lua, koine: &Table, plugin_id: &str) -> Result<(), String> {
    let data_dir = plugin_host::plugin_data_dir(plugin_id)?;
    let data = lua.create_table().map_err(|e| e.to_string())?;
    let read_dir: Arc<PathBuf> = Arc::new(data_dir.clone());
    let read = lua
        .create_function(move |lua, name: String| {
            if !plugin_host::valid_data_name(&name) {
                return Err(runtime_error("invalid plugin data file name"));
            }
            let path = read_dir.join(&name);
            let metadata = match fs::metadata(&path) {
                Ok(value) => value,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(Value::Nil)
                }
                Err(error) => return Err(runtime_error(error)),
            };
            if !metadata.is_file() || metadata.len() > MAX_DATA_BYTES as u64 {
                return Err(runtime_error("plugin data file is too large"));
            }
            let text = fs::read_to_string(&path).map_err(runtime_error)?;
            Ok(Value::String(lua.create_string(&text)?))
        })
        .map_err(|e| e.to_string())?;
    let write_dir = Arc::new(data_dir);
    let write = lua
        .create_function(move |_, (name, text): (String, String)| {
            if !plugin_host::valid_data_name(&name) {
                return Err(runtime_error("invalid plugin data file name"));
            }
            if text.len() > MAX_DATA_BYTES {
                return Err(runtime_error("plugin data file is too large"));
            }
            fs::create_dir_all(write_dir.as_path()).map_err(runtime_error)?;
            let path = write_dir.join(&name);
            let mut options = fs::OpenOptions::new();
            options.create(true).write(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            use std::io::Write as _;
            let mut file = options.open(&path).map_err(runtime_error)?;
            file.write_all(text.as_bytes()).map_err(runtime_error)?;
            Ok(true)
        })
        .map_err(|e| e.to_string())?;
    data.set("read", read).map_err(|e| e.to_string())?;
    data.set("write", write).map_err(|e| e.to_string())?;
    koine.set("data", data).map_err(|e| e.to_string())
}

fn install_diff(lua: &Lua, koine: &Table) -> Result<(), String> {
    let diff = lua.create_table().map_err(|e| e.to_string())?;
    let extract = lua
        .create_function(|lua, text: String| {
            let value = plugin_diff::extract(&text).map_err(runtime_error)?;
            lua.to_value(&value).map_err(runtime_error)
        })
        .map_err(|e| e.to_string())?;
    let apply = lua
        .create_function(|lua, (text, patches): (String, Value)| {
            let result = lua.create_table()?;
            let patches: Vec<Patch> = lua.from_value(patches).map_err(runtime_error)?;
            match plugin_diff::apply(&text, &patches) {
                Ok(next) => {
                    result.set("ok", true)?;
                    result.set("text", next)?;
                }
                Err(error) => {
                    result.set("ok", false)?;
                    result.set("error", error)?;
                }
            }
            Ok(result)
        })
        .map_err(|e| e.to_string())?;
    diff.set("extract", extract).map_err(|e| e.to_string())?;
    diff.set("apply", apply).map_err(|e| e.to_string())?;
    koine.set("diff", diff).map_err(|e| e.to_string())
}

const MAX_REVIEW_TEXT_BYTES: usize = 16 * 1024 * 1024;
const MAX_REVIEW_LINES: usize = 20_000;

fn review_action(spec: &Table, key: &str) -> Result<Option<serde_json::Value>, mlua::Error> {
    let action = match spec.get::<Value>(key)? {
        Value::Nil => return Ok(None),
        Value::Table(action) => action,
        _ => return Err(runtime_error(format!("review_diff field '{key}' must be a table"))),
    };
    let label: String = action
        .get("label")
        .map_err(|_| runtime_error(format!("review_diff field '{key}.label' is required")))?;
    let command: String = action
        .get("command")
        .map_err(|_| runtime_error(format!("review_diff field '{key}.command' is required")))?;
    if label.trim().is_empty() || label.len() > 128 {
        return Err(runtime_error(format!("review_diff field '{key}.label' is invalid")));
    }
    if !valid_name(&command) {
        return Err(runtime_error(format!("review_diff field '{key}.command' is invalid")));
    }
    Ok(Some(serde_json::json!({ "label": label, "command": command })))
}

fn install_ui(
    lua: &Lua,
    koine: &Table,
    plugin_id: String,
    panel_holder: Arc<Mutex<Vec<PanelDef>>>,
    can_panel: bool,
) -> Result<(), String> {
    let ui = lua.create_table().map_err(|e| e.to_string())?;
    let notify_id = plugin_id.clone();
    let notify = lua
        .create_function(move |_, (message, level): (String, Option<String>)| {
            plugin_host::notify(&notify_id, &message, level.as_deref().unwrap_or("info"));
            Ok(())
        })
        .map_err(|e| e.to_string())?;
    ui.set("notify", notify).map_err(|e| e.to_string())?;
    if !can_panel {
        koine.set("ui", ui).map_err(|e| e.to_string())?;
        return Ok(());
    }
    let update_id = plugin_id.clone();
    let update_panel = lua
        .create_function(move |lua, (panel_id, blocks): (String, Value)| {
            if !valid_name(&panel_id) {
                return Err(runtime_error("invalid panel id"));
            }
            let blocks: serde_json::Value = lua.from_value(blocks).map_err(runtime_error)?;
            let encoded = serde_json::to_string(&blocks).map_err(runtime_error)?;
            if encoded.len() > MAX_PANEL_JSON_BYTES {
                return Err(runtime_error("panel update is too large"));
            }
            plugin_host::emit(
                "plugin-panel-update",
                serde_json::json!({
                    "pluginId": update_id,
                    "panelId": panel_id,
                    "blocks": blocks,
                }),
            );
            Ok(())
        })
        .map_err(|e| e.to_string())?;
    ui.set("update_panel", update_panel).map_err(|e| e.to_string())?;
    let show_id = plugin_id.clone();
    let show_holder = panel_holder.clone();
    let show_panel = lua
        .create_function(move |_, panel_id: String| {
            let panels = show_holder
                .lock()
                .map_err(|_| runtime_error("panel registry lock poisoned"))?;
            if !panels.iter().any(|panel| panel.id == panel_id) {
                return Err(runtime_error(format!("unknown panel id: {panel_id}")));
            }
            drop(panels);
            plugin_host::emit(
                "plugin-panel-show",
                serde_json::json!({ "pluginId": show_id, "panelId": panel_id }),
            );
            Ok(())
        })
        .map_err(|e| e.to_string())?;
    ui.set("show", show_panel).map_err(|e| e.to_string())?;
    let refresh_id = plugin_id.clone();
    let refresh_holder = panel_holder.clone();
    let refresh = lua
        .create_function(move |_, panel_id: Option<String>| {
            if let Some(panel_id) = &panel_id {
                let panels = refresh_holder
                    .lock()
                    .map_err(|_| runtime_error("panel registry lock poisoned"))?;
                if !panels.iter().any(|panel| panel.id == *panel_id) {
                    return Err(runtime_error(format!("unknown panel id: {panel_id}")));
                }
            }
            plugin_host::emit(
                "plugin-panel-refresh",
                serde_json::json!({ "pluginId": refresh_id, "panelId": panel_id }),
            );
            Ok(())
        })
        .map_err(|e| e.to_string())?;
    ui.set("refresh", refresh).map_err(|e| e.to_string())?;
    let settings_id = plugin_id.clone();
    let open_settings = lua
        .create_function(move |_, ()| {
            plugin_host::emit(
                "plugin-open-settings",
                serde_json::json!({ "pluginId": settings_id }),
            );
            Ok(())
        })
        .map_err(|e| e.to_string())?;
    ui.set("open_settings", open_settings).map_err(|e| e.to_string())?;
    let review_id = plugin_id.clone();
    let review_diff = lua
        .create_function(move |_, spec: Table| {
            let title: String = match spec.get::<Value>("title")? {
                Value::Nil => "Change preview".to_string(),
                Value::String(value) => value.to_str()?.to_string(),
                _ => return Err(runtime_error("review_diff field 'title' must be a string")),
            };
            if title.len() > 128 {
                return Err(runtime_error("review_diff field 'title' is too long"));
            }
            let text: String = spec
                .get("text")
                .map_err(|_| runtime_error("review_diff requires text"))?;
            if text.len() > MAX_REVIEW_TEXT_BYTES {
                return Err(runtime_error("review_diff text is too large"));
            }
            let mut diff: Vec<serde_json::Value> = Vec::new();
            match spec.get::<Value>("diff")? {
                Value::Nil => {}
                Value::Table(list) => {
                    for item in list.sequence_values::<Table>() {
                        let item = item.map_err(runtime_error)?;
                        if diff.len() >= MAX_REVIEW_LINES {
                            return Err(runtime_error("review_diff has too many diff lines"));
                        }
                        let op = match item.get::<Value>("op")? {
                            Value::Nil => " ".to_string(),
                            Value::String(value) => value.to_str()?.to_string(),
                            _ => return Err(runtime_error("review_diff diff op must be a string")),
                        };
                        let line: String = item
                            .get("text")
                            .map_err(|_| runtime_error("review_diff diff line requires text"))?;
                        diff.push(serde_json::json!({ "op": op, "text": line }));
                    }
                }
                _ => return Err(runtime_error("review_diff field 'diff' must be a list")),
            }
            let accept = review_action(&spec, "accept")?;
            let reject = review_action(&spec, "reject")?;
            plugin_host::emit(
                "plugin-review-open",
                serde_json::json!({
                    "pluginId": review_id,
                    "title": title,
                    "text": text,
                    "diff": diff,
                    "accept": accept,
                    "reject": reject,
                }),
            );
            Ok(())
        })
        .map_err(|e| e.to_string())?;
    ui.set("review_diff", review_diff).map_err(|e| e.to_string())?;
    let define = lua
        .create_function(move |_, spec: Table| {
            let id: String = spec.get("id").map_err(|_| runtime_error("panel requires id"))?;
            if !valid_name(&id) {
                return Err(runtime_error("invalid panel id"));
            }
            let title: Option<String> = spec.get("title").ok();
            let title = title.filter(|value| !value.trim().is_empty()).unwrap_or_else(|| id.clone());
            if title.len() > 128 {
                return Err(runtime_error("panel title is too long"));
            }
            let render: Function = spec
                .get("render")
                .map_err(|_| runtime_error("panel requires render function"))?;
            let mut commands = HashMap::new();
            if let Ok(Value::Table(table)) = spec.get::<Value>("commands") {
                for pair in table.pairs::<String, Function>() {
                    let (name, func) = pair.map_err(runtime_error)?;
                    if !valid_name(&name) {
                        return Err(runtime_error("invalid panel command name"));
                    }
                    if commands.len() >= MAX_PANEL_COMMANDS {
                        return Err(runtime_error("too many panel commands"));
                    }
                    commands.insert(name, func);
                }
            }
            let mut panels = panel_holder
                .lock()
                .map_err(|_| runtime_error("panel registry lock poisoned"))?;
            if panels.iter().any(|panel| panel.id == id) {
                return Err(runtime_error(format!("duplicate panel id: {id}")));
            }
            if panels.len() >= MAX_PANELS {
                return Err(runtime_error("too many panels"));
            }
            panels.push(PanelDef {
                id,
                title,
                render,
                commands,
            });
            Ok(())
        })
        .map_err(|e| e.to_string())?;
    ui.set("register_panel", define).map_err(|e| e.to_string())?;
    koine.set("ui", ui).map_err(|e| e.to_string())
}

fn install_require(lua: &Lua, koine: &Table, plugin_dir: &Path) -> Result<(), String> {
    let root = fs::canonicalize(plugin_dir)
        .map_err(|e| format!("cannot resolve plugin directory: {e}"))?;
    let cache = lua.create_table().map_err(|e| e.to_string())?;
    let require = lua
        .create_function(move |lua, name: String| {
            if name.is_empty()
                || name.len() > 64
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                return Err(mlua::Error::RuntimeError("invalid module name".into()));
            }
            let cached: Value = cache.get(name.as_str())?;
            if !matches!(cached, Value::Nil) {
                return Ok(cached);
            }
            let path = root.join(format!("{name}.lua"));
            let canonical = fs::canonicalize(&path).map_err(|e| {
                mlua::Error::RuntimeError(format!("cannot load module '{name}': {e}"))
            })?;
            if !canonical.starts_with(&root) {
                return Err(mlua::Error::RuntimeError(format!(
                    "module '{name}' is outside the plugin directory"
                )));
            }
            let meta = fs::metadata(&canonical).map_err(|e| {
                mlua::Error::RuntimeError(format!("cannot read module '{name}': {e}"))
            })?;
            if !meta.is_file() || meta.len() > MAX_MODULE_BYTES {
                return Err(mlua::Error::RuntimeError(format!(
                    "module '{name}' exceeds the 1 MiB limit"
                )));
            }
            let source = fs::read_to_string(&canonical).map_err(|e| {
                mlua::Error::RuntimeError(format!("cannot read module '{name}': {e}"))
            })?;
            let value: Value = lua
                .load(&source)
                .set_name(format!("@{name}.lua"))
                .eval()
                .map_err(|e| {
                    mlua::Error::RuntimeError(format!("module '{name}' failed: {e}"))
                })?;
            let value = if matches!(value, Value::Nil) {
                Value::Boolean(true)
            } else {
                value
            };
            cache.set(name.as_str(), value.clone())?;
            Ok(value)
        })
        .map_err(|e| e.to_string())?;
    koine.set("require", require).map_err(|e| e.to_string())
}

pub fn install(
    lua: &Lua,
    koine: &Table,
    manifest: &ManifestFile,
    plugin_id: &str,
    plugin_dir: &Path,
    panel_holder: Arc<Mutex<Vec<PanelDef>>>,
) -> Result<(), String> {
    install_json(lua, koine)?;
    install_require(lua, koine, plugin_dir)?;
    install_paths(lua, koine, plugin_id)?;
    if has_capability(manifest, "network.http") {
        install_http(lua, koine)?;
    }
    if has_capability(manifest, "document.read") || has_capability(manifest, "document.write") {
        install_document(lua, koine, plugin_id)?;
    }
    if has_capability(manifest, "document.write") {
        install_diff(lua, koine)?;
    }
    if has_capability(manifest, "data.own") {
        install_data(lua, koine, plugin_id)?;
    }
    if has_capability(manifest, "ui.panel") || has_capability(manifest, "ui.notify") {
        install_ui(
            lua,
            koine,
            plugin_id.to_string(),
            panel_holder,
            has_capability(manifest, "ui.panel"),
        )?;
    }
    Ok(())
}
