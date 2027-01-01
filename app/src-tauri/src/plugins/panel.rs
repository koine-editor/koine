use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde_json::Value;

use super::*;
use crate::plugin_host::DocumentContext;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginPanelInfo {
    pub plugin_id: String,
    pub plugin_name: String,
    pub panel_id: String,
    pub title: String,
    pub icon: Option<String>,
}

#[tauri::command]
pub fn plugin_panels_list() -> Vec<PluginPanelInfo> {
    let Ok(guard) = registry().lock() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in &guard.entries {
        if !entry.enabled || entry.load_error.is_some() || entry.runtime.is_none() {
            continue;
        }
        if entry
            .manifest
            .plugin
            .capabilities
            .iter()
            .any(|cap| cap == "language")
        {
            continue;
        }
        let plugin_name = plugin_i18n::lookup_reserved(
            &entry.langs,
            "name",
            &entry.manifest.plugin.name,
        );
        for panel in &entry.panels {
            out.push(PluginPanelInfo {
                plugin_id: entry.manifest.plugin.id.clone(),
                plugin_name: plugin_name.clone(),
                panel_id: panel.id.clone(),
                title: plugin_i18n::lookup(&entry.langs, &panel.title),
                icon: entry.icon.clone(),
            });
        }
    }
    out
}

fn runtime_for(plugin_id: &str, panel_id: &str) -> Result<Arc<Mutex<PluginRuntime>>, String> {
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
    if entry
        .manifest
        .plugin
        .capabilities
        .iter()
        .any(|cap| cap == "language")
    {
        return Err(format!(
            "plugin '{plugin_id}' is a language plugin and cannot expose a plugin panel"
        ));
    }
    if let Some(error) = &entry.load_error {
        return Err(format!("plugin '{plugin_id}' failed to load: {error}"));
    }
    if !entry.panels.iter().any(|panel| panel.id == panel_id) {
        return Err(format!("plugin '{plugin_id}' has no panel '{panel_id}'"));
    }
    entry
        .runtime
        .clone()
        .ok_or_else(|| format!("plugin '{plugin_id}' is not loaded"))
}

#[tauri::command]
pub async fn plugin_panel_render(
    plugin_id: String,
    panel_id: String,
    document: Option<DocumentContext>,
) -> Result<Value, String> {
    if let Some(document) = document {
        crate::plugin_host::set_document(document);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = runtime_for(&plugin_id, &panel_id)?;
        let runtime = runtime
            .lock()
            .map_err(|_| "plugin runtime lock poisoned".to_string())?;
        runtime
            .render_panel(&panel_id)
            .map_err(|error| format!("plugin '{plugin_id}': {error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn plugin_panel_command(
    plugin_id: String,
    panel_id: String,
    command: String,
    args: Option<Value>,
    document: Option<DocumentContext>,
) -> Result<Value, String> {
    if let Some(document) = document {
        crate::plugin_host::set_document(document);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = runtime_for(&plugin_id, &panel_id)?;
        let runtime = runtime
            .lock()
            .map_err(|_| "plugin runtime lock poisoned".to_string())?;
        runtime
            .call_panel_command(&panel_id, &command, &args.unwrap_or(Value::Null))
            .map_err(|error| format!("plugin '{plugin_id}': {error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}
