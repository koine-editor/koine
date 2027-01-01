use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

use super::{validate_relative_path, ManifestFile};

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct SyntaxDecl {
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub completion_trigger: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct SyntaxRule {
    pub pattern: String,
    pub token: String,
    #[serde(default)]
    pub sol: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct SyntaxFile {
    #[serde(default)]
    pub rules: Vec<SyntaxRule>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyntaxInfo {
    pub rules: Vec<SyntaxRule>,
    pub completion_trigger: Option<String>,
}

pub fn load_syntax(plugin_dir: &Path, manifest: &ManifestFile) -> Result<SyntaxInfo, String> {
    let Some(decl) = &manifest.syntax else {
        return Ok(SyntaxInfo::default());
    };
    let mut rules = Vec::new();
    if let Some(relative) = &decl.file {
        if !validate_relative_path(relative) {
            return Err(format!(
                "syntax file '{relative}' must be a relative path inside the plugin directory"
            ));
        }
        let path = plugin_dir.join(relative);
        let metadata = fs::metadata(&path)
            .map_err(|e| format!("cannot read syntax file '{relative}': {e}"))?;
        if !metadata.is_file() || metadata.len() > 512 * 1024 {
            return Err(format!("syntax file '{relative}' is missing or too large"));
        }
        let text = fs::read_to_string(&path)
            .map_err(|e| format!("cannot read syntax file '{relative}': {e}"))?;
        let file: SyntaxFile = toml::from_str(&text)
            .map_err(|e| format!("invalid syntax file '{relative}': {e}"))?;
        if file.rules.len() > 512 {
            return Err(format!("syntax file '{relative}' has too many rules"));
        }
        for rule in file.rules {
            if rule.pattern.trim().is_empty() {
                return Err(format!("syntax file '{relative}' has an empty pattern"));
            }
            if rule.token.is_empty()
                || !rule
                    .token
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
            {
                return Err(format!("syntax file '{relative}' has an invalid token '{}'", rule.token));
            }
            regex::Regex::new(&rule.pattern).map_err(|e| {
                format!("syntax file '{relative}' has an invalid pattern '{}': {e}", rule.pattern)
            })?;
            rules.push(rule);
        }
    }
    let completion_trigger = decl.completion_trigger.clone().filter(|value| !value.is_empty());
    if let Some(trigger) = &completion_trigger {
        if trigger.chars().any(char::is_whitespace) || trigger.len() > 8 {
            return Err("completion_trigger must be a short non-whitespace string".into());
        }
    }
    Ok(SyntaxInfo {
        rules,
        completion_trigger,
    })
}
