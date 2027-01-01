use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::paths;

static APP: OnceLock<AppHandle> = OnceLock::new();
static DOCUMENT: Mutex<Option<DocumentContext>> = Mutex::new(None);
static DATA_ROOT: Mutex<Option<PathBuf>> = Mutex::new(None);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentContext {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub selection_text: String,
    #[serde(default)]
    pub selection_from: usize,
    #[serde(default)]
    pub selection_to: usize,
    #[serde(default)]
    pub dirty: bool,
}

pub fn set_app(app: AppHandle) {
    let _ = APP.set(app);
}

pub fn emit(event: &str, payload: Value) -> bool {
    let Some(app) = APP.get() else {
        return false;
    };
    app.emit(event, payload).is_ok()
}

pub fn set_document(document: DocumentContext) {
    if let Ok(mut guard) = DOCUMENT.lock() {
        *guard = Some(document);
    }
}

pub fn document() -> Option<DocumentContext> {
    DOCUMENT.lock().ok().and_then(|guard| guard.clone())
}

pub fn replace_document_text(plugin_id: &str, text: String) -> Result<(), String> {
    if text.len() > 16 * 1024 * 1024 {
        return Err("document text exceeds the 16 MiB limit".into());
    }
    if let Ok(mut guard) = DOCUMENT.lock() {
        if let Some(doc) = guard.as_mut() {
            doc.text = text.clone();
        }
    }
    emit(
        "plugin-document-set",
        json!({ "pluginId": plugin_id, "text": text }),
    );
    Ok(())
}

pub fn notify(plugin_id: &str, message: &str, level: &str) {
    let message: String = message.chars().take(2000).collect();
    emit(
        "plugin-notify",
        json!({ "pluginId": plugin_id, "message": message, "level": level }),
    );
}

pub fn plugin_data_dir(plugin_id: &str) -> Result<PathBuf, String> {
    if plugin_id.is_empty()
        || !plugin_id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err("invalid plugin id for data directory".into());
    }
    if let Ok(guard) = DATA_ROOT.lock() {
        if let Some(root) = guard.as_ref() {
            return Ok(root.join(plugin_id));
        }
    }
    Ok(paths::config_dir()?.join("plugin-data").join(plugin_id))
}

#[cfg(test)]
pub fn set_data_root(root: Option<PathBuf>) {
    if let Ok(mut guard) = DATA_ROOT.lock() {
        *guard = root;
    }
}

pub fn valid_data_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('.')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_names_stay_inside_the_plugin_data_directory() {
        assert!(valid_data_name("chats.txt"));
        assert!(valid_data_name("state-1.json"));
        assert!(!valid_data_name("../secret"));
        assert!(!valid_data_name("a/b"));
        assert!(!valid_data_name(".hidden"));
        assert!(!valid_data_name(""));
        assert!(plugin_data_dir("../bad").is_err());
    }
}
