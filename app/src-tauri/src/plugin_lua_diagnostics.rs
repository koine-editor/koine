use mlua::{Table, Value};
use serde::{Deserialize, Serialize};

use crate::plugin_lua::{reset_budget, BuildCtx, PluginRuntime};

pub(crate) const MAX_LOG_BYTES: usize = 2 * 1024 * 1024;
const MAX_DIAGNOSTICS: usize = 512;
const MAX_MESSAGE_BYTES: usize = 4096;
const MAX_RAW_BYTES: usize = 8192;
const MAX_FILE_BYTES: usize = 1024;
const MAX_KIND_BYTES: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Diagnostic {
    pub severity: String,
    pub kind: String,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub message: String,
    pub raw: String,
}

pub(crate) fn log_prefix(text: &str) -> &str {
    if text.len() <= MAX_LOG_BYTES {
        return text;
    }
    let mut end = MAX_LOG_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn optional_string(table: &Table, key: &str, max_bytes: usize) -> Result<Option<String>, String> {
    match table.get::<Value>(key).map_err(|e| e.to_string())? {
        Value::Nil => Ok(None),
        Value::String(text) => {
            let text = text.to_string_lossy().to_string();
            if text.len() > max_bytes {
                return Err(format!("diagnostic field '{key}' exceeds {max_bytes} bytes"));
            }
            if text.contains('\0') {
                return Err(format!("diagnostic field '{key}' cannot contain NUL"));
            }
            Ok(Some(text))
        }
        _ => Err(format!("diagnostic field '{key}' must be a string")),
    }
}

fn required_string(table: &Table, key: &str, max_bytes: usize) -> Result<String, String> {
    optional_string(table, key, max_bytes)?
        .ok_or_else(|| format!("diagnostic entry is missing '{key}'"))
}

fn optional_uint(table: &Table, key: &str) -> Result<Option<u32>, String> {
    match table.get::<Value>(key).map_err(|e| e.to_string())? {
        Value::Nil => Ok(None),
        Value::Integer(value) if value > 0 && value <= u32::MAX as i64 => Ok(Some(value as u32)),
        Value::Number(value) if value > 0.0 && value.fract() == 0.0 && value <= u32::MAX as f64 => {
            Ok(Some(value as u32))
        }
        _ => Err(format!("diagnostic field '{key}' must be a positive integer")),
    }
}

fn parse_diagnostic(value: Value) -> Result<Diagnostic, String> {
    let table = match value {
        Value::Table(table) => table,
        _ => return Err("diagnostic entries must be tables".into()),
    };
    let severity = required_string(&table, "severity", 16)?;
    if !matches!(severity.as_str(), "error" | "warning" | "info") {
        return Err(format!(
            "diagnostic severity '{severity}' must be error, warning or info"
        ));
    }
    let kind = optional_string(&table, "kind", MAX_KIND_BYTES)?
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| severity.clone());
    let file = optional_string(&table, "file", MAX_FILE_BYTES)?;
    let line = optional_uint(&table, "line")?;
    let column = optional_uint(&table, "column")?;
    let message = required_string(&table, "message", MAX_MESSAGE_BYTES)?;
    let raw = optional_string(&table, "raw", MAX_RAW_BYTES)?.unwrap_or_else(|| message.clone());
    Ok(Diagnostic {
        severity,
        kind,
        file,
        line,
        column,
        message,
        raw,
    })
}

pub(crate) fn parse_diagnostics(value: Value) -> Result<Vec<Diagnostic>, String> {
    match value {
        Value::Nil => Ok(Vec::new()),
        Value::Table(list) => {
            let mut out = Vec::new();
            for item in list.sequence_values::<Value>() {
                if out.len() >= MAX_DIAGNOSTICS {
                    return Err(format!("diagnostics hook returned more than {MAX_DIAGNOSTICS} entries"));
                }
                out.push(parse_diagnostic(item.map_err(|e| e.to_string())?)?);
            }
            Ok(out)
        }
        _ => Err("diagnostics hook must return a table of diagnostics or nil".into()),
    }
}

impl PluginRuntime {
    pub fn has_diagnostics(&self) -> bool {
        self.diagnostics_fn.is_some()
    }

    pub fn call_diagnostics(
        &self,
        log: &str,
        ctx: &BuildCtx,
    ) -> Result<Vec<Diagnostic>, String> {
        let Some(func) = &self.diagnostics_fn else {
            return Ok(Vec::new());
        };
        reset_budget(&self.remaining);
        let table = self.build_ctx_table(ctx)?;
        let value: Value = func
            .call((log, table))
            .map_err(|e| format!("diagnostics hook failed: {e}"))?;
        parse_diagnostics(value)
    }

    pub fn has_rerun(&self) -> bool {
        self.rerun_fn.is_some()
    }

    pub fn call_rerun(&self, log: &str) -> Result<bool, String> {
        let Some(func) = &self.rerun_fn else {
            return Ok(false);
        };
        reset_budget(&self.remaining);
        let value: Value = func
            .call(log)
            .map_err(|e| format!("rerun hook failed: {e}"))?;
        match value {
            Value::Boolean(value) => Ok(value),
            Value::Nil => Ok(false),
            _ => Err("rerun hook must return a boolean".into()),
        }
    }
}

#[cfg(test)]
#[path = "plugin_lua_diagnostics_tests.rs"]
mod tests;
