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

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct NewlineRule {
    pub pattern: String,
    pub insert: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct IndentRule {
    pub pattern: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct PairRule {
    pub open: String,
    pub close: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct EnvironmentRule {
    pub begin: String,
    pub end: String,
    #[serde(default, rename = "endPrefix", alias = "end_prefix")]
    pub end_prefix: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct SyntaxFile {
    #[serde(default)]
    pub rules: Vec<SyntaxRule>,
    #[serde(default)]
    pub newline: Vec<NewlineRule>,
    #[serde(default)]
    pub indent: Vec<IndentRule>,
    #[serde(default)]
    pub environment: Vec<EnvironmentRule>,
    #[serde(default)]
    pub pair: Vec<PairRule>,
    #[serde(default)]
    pub word_chars: Option<String>,
    #[serde(default)]
    pub line_comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyntaxInfo {
    pub rules: Vec<SyntaxRule>,
    pub completion_trigger: Option<String>,
    pub newline: Vec<NewlineRule>,
    pub indent: Vec<IndentRule>,
    pub environment: Vec<EnvironmentRule>,
    pub pair: Vec<PairRule>,
    pub word_chars: Option<String>,
    pub line_comment: Option<String>,
}

pub fn load_syntax(plugin_dir: &Path, manifest: &ManifestFile) -> Result<SyntaxInfo, String> {
    let Some(decl) = &manifest.syntax else {
        return Ok(SyntaxInfo::default());
    };
    let mut rules = Vec::new();
    let mut newline = Vec::new();
    let mut indent = Vec::new();
    let mut environment = Vec::new();
    let mut pair = Vec::new();
    let mut word_chars = None;
    let mut line_comment = None;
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
        if file.newline.len() > 64 {
            return Err(format!("syntax file '{relative}' has too many newline rules"));
        }
        for rule in file.newline {
            if rule.pattern.trim().is_empty() {
                return Err(format!("syntax file '{relative}' has an empty newline pattern"));
            }
            if rule.insert.is_empty() || rule.insert.len() > 256 || rule.insert.contains('\n') {
                return Err(format!(
                    "syntax file '{relative}' has an invalid newline insert"
                ));
            }
            regex::Regex::new(&rule.pattern).map_err(|e| {
                format!(
                    "syntax file '{relative}' has an invalid newline pattern '{}': {e}",
                    rule.pattern
                )
            })?;
            newline.push(rule);
        }
        if file.indent.len() > 32 {
            return Err(format!("syntax file '{relative}' has too many indent rules"));
        }
        for rule in file.indent {
            if rule.pattern.trim().is_empty() {
                return Err(format!("syntax file '{relative}' has an empty indent pattern"));
            }
            regex::Regex::new(&rule.pattern).map_err(|e| {
                format!(
                    "syntax file '{relative}' has an invalid indent pattern '{}': {e}",
                    rule.pattern
                )
            })?;
            indent.push(rule);
        }
        if file.environment.len() > 8 {
            return Err(format!("syntax file '{relative}' has too many environment rules"));
        }
        for rule in file.environment {
            for (field, pattern) in [("begin", &rule.begin), ("end", &rule.end)] {
                if pattern.trim().is_empty() {
                    return Err(format!(
                        "syntax file '{relative}' has an empty environment {field} pattern"
                    ));
                }
                let re = regex::Regex::new(pattern).map_err(|e| {
                    format!(
                        "syntax file '{relative}' has an invalid environment {field} pattern '{pattern}': {e}"
                    )
                })?;
                if re.captures_len() < 2 {
                    return Err(format!(
                        "syntax file '{relative}' environment {field} pattern needs a capture group"
                    ));
                }
            }
            if let Some(prefix) = &rule.end_prefix {
                if prefix.trim().is_empty() {
                    return Err(format!(
                        "syntax file '{relative}' has an empty environment end_prefix"
                    ));
                }
                regex::Regex::new(prefix).map_err(|e| {
                    format!(
                        "syntax file '{relative}' has an invalid environment end_prefix '{prefix}': {e}"
                    )
                })?;
            }
            environment.push(rule);
        }
        if file.pair.len() > 16 {
            return Err(format!("syntax file '{relative}' has too many delimiter pairs"));
        }
        for rule in file.pair {
            if rule.open.chars().count() != 1
                || rule.close.chars().count() != 1
                || rule.open == rule.close
            {
                return Err(format!("syntax file '{relative}' has an invalid delimiter pair"));
            }
            pair.push(rule);
        }
        word_chars = file
            .word_chars
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if let Some(chars) = &word_chars {
            if chars.len() > 32 || chars.contains(char::is_whitespace) {
                return Err(format!("syntax file '{relative}' has invalid word_chars"));
            }
        }
        line_comment = file
            .line_comment
            .filter(|value| !value.trim().is_empty());
        if let Some(comment) = &line_comment {
            if comment.len() > 8 || comment.contains('\n') {
                return Err(format!("syntax file '{relative}' has invalid line_comment"));
            }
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
        newline,
        indent,
        environment,
        pair,
        word_chars,
        line_comment,
    })
}
