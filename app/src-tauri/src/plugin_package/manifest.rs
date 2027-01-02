use std::collections::HashSet;

use super::{
    check_api, validate_relative_path, validate_update_url, ManifestFile, SettingValue,
};
use crate::plugin_i18n;

const CAPABILITIES: &[&str] = &[
    "build",
    "settings.own",
    "language",
    "synctex",
    "network.http",
    "document.read",
    "document.write",
    "ui.panel",
    "ui.notify",
    "data.own",
];

pub fn validate_manifest(manifest: &ManifestFile) -> Result<(), String> {
    let meta = &manifest.plugin;
    let id = &meta.id;
    if id.is_empty() {
        return Err("plugin id cannot be empty".into());
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err(format!(
            "plugin id '{id}' may only use lowercase letters, digits, '.', '-' and '_'"
        ));
    }
    if meta.name.trim().is_empty() {
        return Err(format!("plugin '{id}': name cannot be empty"));
    }
    if !validate_relative_path(&meta.entry) {
        return Err(format!(
            "plugin '{id}': entry '{}' must be a relative path inside the plugin directory",
            meta.entry
        ));
    }
    check_api(id, &meta.api)?;
    if !plugin_i18n::valid_langs(&meta.langs) {
        return Err(format!(
            "plugin '{id}': langs must be a list of locale tags that includes 'en'"
        ));
    }
    for capability in &meta.capabilities {
        if !CAPABILITIES.contains(&capability.as_str()) {
            return Err(format!(
                "plugin '{id}': unknown capability '{capability}' (known: build, settings.own, language, synctex, network.http, document.read, document.write, ui.panel, ui.notify, data.own)"
            ));
        }
    }
    for ext in &meta.extensions {
        if ext.trim().is_empty()
            || ext.contains('/')
            || ext.contains('\\')
            || ext.contains('.')
            || ext.chars().any(char::is_whitespace)
        {
            return Err(format!(
                "plugin '{id}': invalid extension '{ext}' (use bare extensions like tex, or 1..9)"
            ));
        }
    }
    let mut keys = HashSet::new();
    for setting in &manifest.settings {
        let key = &setting.key;
        if key.is_empty()
            || !key
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(format!(
                "plugin '{id}': setting key '{key}' must use lowercase letters, digits and '_'"
            ));
        }
        if !keys.insert(key.clone()) {
            return Err(format!("plugin '{id}': duplicate setting key '{key}'"));
        }
        if setting.label.trim().is_empty() {
            return Err(format!("plugin '{id}': setting '{key}' needs a label"));
        }
        match setting.kind.as_str() {
            "text" | "file" => {
                if let Some(default) = &setting.default {
                    if !matches!(default, SettingValue::Str(_)) {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' is text but its default is not a string"
                        ));
                    }
                }
            }
            "number" | "range" => {
                if let Some(default) = &setting.default {
                    if !matches!(default, SettingValue::Int(_) | SettingValue::Float(_)) {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' is {} but its default is not a number",
                            setting.kind
                        ));
                    }
                }
                if let (Some(min), Some(max)) = (setting.min, setting.max) {
                    if min > max {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' has min greater than max"
                        ));
                    }
                }
                if let Some(step) = setting.step {
                    if step <= 0.0 {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' step must be positive"
                        ));
                    }
                }
            }
            "toggle" => {
                if let Some(default) = &setting.default {
                    if !matches!(default, SettingValue::Bool(_)) {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' is toggle but its default is not a boolean"
                        ));
                    }
                }
            }
            "directory" => {
                if setting.accept.is_empty() {
                    return Err(format!(
                        "plugin '{id}': setting '{key}' is a directory without accepted extensions"
                    ));
                }
                for ext in &setting.accept {
                    if ext.trim().is_empty()
                        || !ext
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    {
                        return Err(format!(
                            "plugin '{id}': setting '{key}' has an invalid accepted extension '{ext}'"
                        ));
                    }
                }
            }
            "select" => {
                if setting.options.is_empty() {
                    return Err(format!(
                        "plugin '{id}': setting '{key}' is select but has no options"
                    ));
                }
                if let Some(default) = &setting.default {
                    match default {
                        SettingValue::Str(value) if setting.options.contains(value) => {}
                        _ => {
                            return Err(format!(
                                "plugin '{id}': setting '{key}' default must be one of its options"
                            ));
                        }
                    }
                }
            }
            other => {
                return Err(format!(
                    "plugin '{id}': setting '{key}' has unknown kind '{other}' (text, number, range, toggle, select, directory, file)"
                ));
            }
        }
        for condition in &setting.disabled_when {
            if condition.key.is_empty() || !keys.contains(&condition.key) {
                return Err(format!(
                    "plugin '{id}': setting '{key}' disabled_when references unknown key '{}'",
                    condition.key
                ));
            }
        }
    }
    for rule in &manifest.outline {
        regex::Regex::new(&rule.pattern)
            .map_err(|e| format!("plugin '{id}': invalid outline pattern: {e}"))?;
    }
    if manifest.related.len() > 64 {
        return Err(format!("plugin '{id}': has too many related-file rules"));
    }
    for rule in &manifest.related {
        regex::Regex::new(&rule.pattern)
            .map_err(|e| format!("plugin '{id}': invalid related-file pattern: {e}"))?;
        if rule.target_group == 0 {
            return Err(format!("plugin '{id}': related-file target_group must be at least 1"));
        }
        if rule.prefix_group == Some(0) {
            return Err(format!("plugin '{id}': related-file prefix_group must be at least 1"));
        }
        if let Some(extension) = &rule.extension {
            if extension.is_empty()
                || extension.len() > 16
                || !extension
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            {
                return Err(format!(
                    "plugin '{id}': related-file extension '{extension}' is invalid"
                ));
            }
        }
    }
    if let Some(completion) = &meta.completion {
        if !validate_relative_path(completion) {
            return Err(format!(
                "plugin '{id}': completion '{}' must be a relative path inside the plugin directory",
                completion
            ));
        }
    }
    if let Some(syntax) = &manifest.syntax {
        if let Some(file) = &syntax.file {
            if !validate_relative_path(file) {
                return Err(format!(
                    "plugin '{id}': syntax file '{}' must be a relative path inside the plugin directory",
                    file
                ));
            }
        }
        if let Some(trigger) = &syntax.completion_trigger {
            if trigger.chars().any(char::is_whitespace) || trigger.len() > 8 {
                return Err(format!(
                    "plugin '{id}': completion_trigger must be a short non-whitespace string"
                ));
            }
        }
    }
    if let Some(icon) = &meta.icon {
        if !validate_relative_path(icon) {
            return Err(format!(
                "plugin '{id}': icon '{}' must be a relative path inside the plugin directory",
                icon
            ));
        }
    }
    if let Some(update) = &manifest.update {
        validate_update_url(&update.manifest)?;
    }
    Ok(())
}

pub fn parse_manifest_text(text: &str) -> Result<ManifestFile, String> {
    let manifest: ManifestFile =
        toml::from_str(text).map_err(|e| format!("invalid plugin.toml: {e}"))?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

