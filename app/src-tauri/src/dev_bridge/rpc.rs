use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};
use tauri::AppHandle;

use super::{invoke_frontend, Shared, FEATURES, PROTOCOL};
use crate::plugin_package::{parse_manifest_text, HOST_API};
use crate::plugins;

const MANIFEST_LIMIT: u64 = 1024 * 1024;

fn inspect_plugin(params: &Value) -> Result<Value, String> {
    if let Some(id) = params.get("id").and_then(Value::as_str) {
        let list = plugins::plugins_list(None);
        let plugin = list
            .into_iter()
            .find(|plugin| plugin.id == id)
            .ok_or_else(|| format!("plugin '{id}' is not installed"))?;
        return serde_json::to_value(plugin).map_err(|e| e.to_string());
    }
    let path = params
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| "plugins.inspect requires id or path".to_string())?;
    let mut manifest_path = PathBuf::from(path);
    if manifest_path.is_dir() {
        manifest_path.push("plugin.toml");
    }
    let metadata = fs::metadata(&manifest_path).map_err(|e| format!("{}: {e}", manifest_path.display()))?;
    if !metadata.is_file() || metadata.len() > MANIFEST_LIMIT {
        return Err("plugin manifest is missing or too large".into());
    }
    let text = fs::read_to_string(&manifest_path).map_err(|e| format!("{}: {e}", manifest_path.display()))?;
    let manifest = parse_manifest_text(&text)?;
    Ok(json!({
        "id": manifest.plugin.id,
        "name": manifest.plugin.name,
        "version": manifest.plugin.version,
        "api": manifest.plugin.api,
        "description": manifest.plugin.description,
        "capabilities": manifest.plugin.capabilities,
        "extensions": manifest.plugin.extensions,
        "settings": manifest.settings.len(),
        "outline": manifest.outline.len(),
        "related": manifest.related.len(),
        "hasUpdateManifest": manifest.update.is_some(),
        "path": manifest_path.to_string_lossy(),
    }))
}

fn reload_plugins(app: &AppHandle, shared: &std::sync::Arc<Shared>) -> Result<Value, String> {
    let list = plugins::reload_now();
    let _ = invoke_frontend(app, shared, "koine_host_plugins_refresh", json!({}));
    let ids: Vec<String> = list.iter().map(|plugin| plugin.id.clone()).collect();
    Ok(json!({ "reloaded": true, "plugins": ids, "list": list }))
}

fn set_plugin_enabled(
    app: &AppHandle,
    shared: &std::sync::Arc<Shared>,
    params: &Value,
) -> Result<Value, String> {
    let id = params
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "plugins.setEnabled requires id".to_string())?;
    let enabled = params
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(|| "plugins.setEnabled requires enabled".to_string())?;
    let info = plugins::plugin_set_enabled(id.to_string(), enabled)?;
    let _ = invoke_frontend(app, shared, "koine_host_plugins_refresh", json!({}));
    Ok(json!({ "id": info.id, "enabled": info.enabled, "loaded": info.loaded }))
}

fn frontend_method(app: &AppHandle, shared: &std::sync::Arc<Shared>, method: &str, params: &Value) -> Option<Result<Value, String>> {
    let command = match method {
        "editor.status" => "koine_host_editor_status",
        "documents.list" => "koine_host_documents_list",
        "documents.read" => "koine_host_documents_read",
        "documents.write" => "koine_host_documents_write",
        "documents.open" => "koine_host_documents_open",
        "commands.invoke" => "koine_host_commands_invoke",
        "settings.read" => "koine_host_settings_read",
        "logs.read" => "koine_host_logs_read",
        _ => return None,
    };
    Some(invoke_frontend(app, shared, command, params.clone()))
}

pub(super) fn run_rpc(
    app: &AppHandle,
    shared: &std::sync::Arc<Shared>,
    method: &str,
    params: &Value,
) -> Result<Value, String> {
    if let Some(result) = frontend_method(app, shared, method, params) {
        return result;
    }
    match method {
        "app.info" => Ok(json!({
            "app": "Koine",
            "version": env!("CARGO_PKG_VERSION"),
            "protocol": PROTOCOL,
            "apiVersion": HOST_API,
            "features": FEATURES,
            "plugins": plugins::plugins_list(None).len(),
        })),
        "plugins.list" => serde_json::to_value(plugins::plugins_list(None)).map_err(|e| e.to_string()),
        "plugins.inspect" => inspect_plugin(params),
        "plugins.reload" => reload_plugins(app, shared),
        "plugins.setEnabled" => set_plugin_enabled(app, shared, params),
        "diagnostics.info" => Ok(json!({
            "version": env!("CARGO_PKG_VERSION"),
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "debug": cfg!(debug_assertions),
            "protocol": PROTOCOL,
            "apiVersion": HOST_API,
            "features": FEATURES,
            "plugins": plugins::plugins_list(None).len(),
        })),
        other => Err(format!("Unknown method: {other}")),
    }
}
