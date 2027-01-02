use std::sync::{Arc, Mutex};

use super::*;
use crate::plugin_lua_insert::{InsertCtx, InsertMenu};

pub(crate) fn runtime_for(plugin_id: &str) -> Result<Option<Arc<Mutex<PluginRuntime>>>, String> {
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
    if !entry.enabled {
        return Err(format!("plugin '{plugin_id}' is disabled"));
    }
    if let Some(error) = &entry.load_error {
        return Err(format!("plugin '{plugin_id}' failed to load: {error}"));
    }
    Ok(entry.runtime.clone())
}

#[tauri::command]
pub fn plugin_insert_menu(
    plugin_id: Option<String>,
    file: Option<String>,
    selection: Option<String>,
    locale: Option<String>,
) -> Result<Option<InsertMenu>, String> {
    let Some(plugin_id) = plugin_id else {
        return Ok(None);
    };
    plugin_i18n::set_locale(locale.as_deref());
    let Some(runtime) = runtime_for(&plugin_id)? else {
        return Ok(None);
    };
    let runtime = runtime
        .lock()
        .map_err(|_| "plugin runtime lock poisoned".to_string())?;
    if !runtime.has_insert() {
        return Ok(None);
    }
    let ctx = InsertCtx::new(file.as_deref(), selection.as_deref());
    runtime
        .call_insert_menu(&ctx)
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))
}

#[tauri::command]
pub fn plugin_insert_action(
    plugin_id: Option<String>,
    item_id: String,
    params: Option<serde_json::Value>,
    file: Option<String>,
    selection: Option<String>,
    locale: Option<String>,
) -> Result<Option<String>, String> {
    let Some(plugin_id) = plugin_id else {
        return Ok(None);
    };
    plugin_i18n::set_locale(locale.as_deref());
    let Some(runtime) = runtime_for(&plugin_id)? else {
        return Ok(None);
    };
    let runtime = runtime
        .lock()
        .map_err(|_| "plugin runtime lock poisoned".to_string())?;
    if !runtime.has_insert() {
        return Ok(None);
    }
    let fallback = serde_json::Value::Null;
    let params = params.as_ref().unwrap_or(&fallback);
    let ctx = InsertCtx::new(file.as_deref(), selection.as_deref());
    runtime
        .call_insert_action(&ctx, &item_id, params)
        .map(Some)
        .map_err(|error| format!("plugin '{plugin_id}': {error}"))
}
