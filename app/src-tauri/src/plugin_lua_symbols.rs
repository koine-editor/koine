use std::collections::HashSet;

use mlua::{Table, Value};
use serde::{Deserialize, Serialize};

use crate::plugin_lua::{reset_budget, PluginRuntime};

const MAX_GROUPS: usize = 16;
const MAX_ITEMS: usize = 512;
const MAX_INSERT_BYTES: usize = 8192;
const MAX_LABEL_BYTES: usize = 256;
const MAX_HINT_BYTES: usize = 256;
const MAX_ID_BYTES: usize = 64;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolMenu {
    pub groups: Vec<SymbolGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolGroup {
    pub id: String,
    pub label: String,
    pub items: Vec<SymbolItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SymbolItem {
    pub id: String,
    pub label: String,
    pub insert: String,
    #[serde(default)]
    pub hint: Option<String>,
    #[serde(default)]
    pub template: bool,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_BYTES
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn optional_string(value: Value, key: &str) -> Result<Option<String>, String> {
    match value {
        Value::Nil => Ok(None),
        Value::String(text) => Ok(Some(text.to_string_lossy().to_string())),
        _ => Err(format!("symbols hook field '{key}' must be a string")),
    }
}

fn required_text(table: &Table, key: &str, max_bytes: usize, context: &str) -> Result<String, String> {
    let text = optional_string(
        table.get(key).map_err(|e| e.to_string())?,
        key,
    )?
    .map(|value| value.trim().to_string())
    .filter(|value| !value.is_empty())
    .ok_or_else(|| format!("{context} is missing '{key}'"))?;
    if text.len() > max_bytes {
        return Err(format!("{context} '{key}' exceeds {max_bytes} bytes"));
    }
    if text.contains('\0') {
        return Err(format!("{context} '{key}' cannot contain NUL"));
    }
    Ok(text)
}

fn parse_item(table: &Table, seen: &mut HashSet<String>) -> Result<SymbolItem, String> {
    let id = required_text(table, "id", MAX_ID_BYTES, "symbols hook item")?;
    if !valid_id(&id) {
        return Err(format!(
            "symbols hook item id '{id}' must use letters, digits, '.', '_' or '-'"
        ));
    }
    if !seen.insert(id.clone()) {
        return Err(format!("symbols hook returned duplicate item id '{id}'"));
    }
    let label = optional_string(
        table.get("label").map_err(|e| e.to_string())?,
        "label",
    )?
    .filter(|value| !value.is_empty())
    .ok_or_else(|| format!("symbols hook item '{id}' is missing 'label'"))?;
    if label.len() > MAX_LABEL_BYTES {
        return Err(format!("symbols hook item '{id}' label is too long"));
    }
    if label.contains('\0') {
        return Err(format!("symbols hook item '{id}' label cannot contain NUL"));
    }
    let insert = optional_string(
        table.get("insert").map_err(|e| e.to_string())?,
        "insert",
    )?
    .filter(|value| !value.is_empty())
    .ok_or_else(|| format!("symbols hook item '{id}' must declare 'insert'"))?;
    if insert.len() > MAX_INSERT_BYTES {
        return Err(format!(
            "symbols hook item '{id}' insert exceeds {MAX_INSERT_BYTES} bytes"
        ));
    }
    if insert.contains('\0') {
        return Err(format!("symbols hook item '{id}' insert cannot contain NUL"));
    }
    let hint = match table.get::<Value>("hint").map_err(|e| e.to_string())? {
        Value::Nil => None,
        Value::String(text) => {
            let text = text.to_string_lossy().trim().to_string();
            if text.is_empty() {
                None
            } else if text.len() > MAX_HINT_BYTES {
                return Err(format!("symbols hook item '{id}' hint is too long"));
            } else {
                Some(text)
            }
        }
        _ => return Err(format!("symbols hook item '{id}' hint must be a string")),
    };
    let template = match table.get::<Value>("template").map_err(|e| e.to_string())? {
        Value::Nil => false,
        Value::Boolean(value) => value,
        _ => return Err(format!("symbols hook item '{id}' template must be a boolean")),
    };
    Ok(SymbolItem {
        id,
        label,
        insert,
        hint,
        template,
    })
}

pub(crate) fn parse_symbol_menu(value: Value) -> Result<SymbolMenu, String> {
    if matches!(value, Value::Nil) {
        return Ok(SymbolMenu { groups: Vec::new() });
    }
    let Value::Table(root) = value else {
        return Err("symbols hook must return a table like { groups = { ... } }".into());
    };
    let groups_value = root.get::<Value>("groups").map_err(|e| e.to_string())?;
    let Value::Table(groups) = groups_value else {
        if matches!(groups_value, Value::Nil) {
            return Ok(SymbolMenu { groups: Vec::new() });
        }
        return Err("symbols hook field 'groups' must be an array".into());
    };
    let mut seen = HashSet::new();
    let mut seen_groups = HashSet::new();
    let mut out = SymbolMenu { groups: Vec::new() };
    for group_value in groups.sequence_values::<Value>() {
        let group_table = match group_value.map_err(|e| e.to_string())? {
            Value::Table(table) => table,
            _ => return Err("symbols hook groups must contain tables".into()),
        };
        let id = required_text(&group_table, "id", MAX_ID_BYTES, "symbols hook group")?;
        if !valid_id(&id) {
            return Err(format!(
                "symbols hook group id '{id}' must use letters, digits, '.', '_' or '-'"
            ));
        }
        if !seen_groups.insert(id.clone()) {
            return Err(format!("symbols hook returned duplicate group id '{id}'"));
        }
        let label = required_text(&group_table, "label", MAX_LABEL_BYTES, "symbols hook group")?;
        let items_value = group_table
            .get::<Value>("items")
            .map_err(|e| e.to_string())?;
        let Value::Table(items_table) = items_value else {
            return Err("symbols hook group field 'items' must be an array".into());
        };
        let mut items = Vec::new();
        for item_value in items_table.sequence_values::<Value>() {
            if seen.len() >= MAX_ITEMS {
                return Err(format!("symbols hook returned more than {MAX_ITEMS} items"));
            }
            let item_table = match item_value.map_err(|e| e.to_string())? {
                Value::Table(table) => table,
                _ => return Err("symbols hook group items must contain tables".into()),
            };
            items.push(parse_item(&item_table, &mut seen)?);
        }
        if items.is_empty() {
            continue;
        }
        if out.groups.len() >= MAX_GROUPS {
            return Err(format!("symbols hook returned more than {MAX_GROUPS} groups"));
        }
        out.groups.push(SymbolGroup { id, label, items });
    }
    Ok(out)
}

impl PluginRuntime {
    pub fn has_symbols(&self) -> bool {
        self.symbols_fn.is_some()
    }

    pub fn call_symbols(&self) -> Result<Option<SymbolMenu>, String> {
        let Some(func) = &self.symbols_fn else {
            return Ok(None);
        };
        reset_budget(&self.remaining);
        let value: Value = func
            .call(())
            .map_err(|e| format!("symbols hook failed: {e}"))?;
        parse_symbol_menu(value).map(Some)
    }
}

#[cfg(test)]
#[path = "plugin_lua_symbols_tests.rs"]
mod tests;
