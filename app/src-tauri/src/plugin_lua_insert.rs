use std::collections::HashMap;
use std::path::Path;

use mlua::{Function, LuaSerdeExt as _, Table, Value};
use serde::{Deserialize, Serialize};

use crate::plugin_lua::{reset_budget, PluginRuntime};

const MAX_GROUPS: usize = 12;
const MAX_ITEMS: usize = 64;
const MAX_TEMPLATE_BYTES: usize = 8192;
const MAX_RENDER_BYTES: usize = 16384;
const MAX_GRID: i64 = 6;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InsertMenu {
    pub groups: Vec<InsertGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InsertGroup {
    pub label: String,
    pub items: Vec<InsertItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InsertItem {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub hint: Option<String>,
    #[serde(default)]
    pub glyph: Option<String>,
    #[serde(default)]
    pub picker: Option<InsertPicker>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InsertPicker {
    pub kind: String,
    pub min_rows: u8,
    pub max_rows: u8,
    pub min_cols: u8,
    pub max_cols: u8,
}

#[derive(Clone)]
pub(crate) enum InsertAction {
    Template(String),
    Render(Function),
}

pub(crate) struct ParsedInsertMenu {
    pub menu: InsertMenu,
    pub actions: HashMap<String, InsertAction>,
}

#[derive(Debug, Clone, Default)]
pub struct InsertCtx {
    pub file: String,
    pub name: String,
    pub stem: String,
    pub ext: String,
    pub dir: String,
    pub selection: String,
}

impl InsertCtx {
    pub fn new(file: Option<&str>, selection: Option<&str>) -> Self {
        let path = file.unwrap_or("");
        let parsed = Path::new(path);
        let name = if path.is_empty() {
            String::new()
        } else {
            parsed
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("")
                .to_string()
        };
        let stem = if path.is_empty() {
            String::new()
        } else {
            parsed
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("")
                .to_string()
        };
        let ext = if path.is_empty() {
            String::new()
        } else {
            parsed
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or("")
                .to_ascii_lowercase()
        };
        let dir = if path.is_empty() {
            String::new()
        } else {
            parsed
                .parent()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_default()
        };
        Self {
            file: path.to_string(),
            name,
            stem,
            ext,
            dir,
            selection: selection.unwrap_or("").to_string(),
        }
    }
}

fn lua_string(value: Value, key: &str) -> Result<Option<String>, String> {
    match value {
        Value::Nil => Ok(None),
        Value::String(s) => Ok(Some(s.to_string_lossy().to_string())),
        _ => Err(format!("insert hook field '{key}' must be a string")),
    }
}

fn optional_text(table: &Table, key: &str) -> Result<Option<String>, String> {
    lua_string(table.get(key).map_err(|e| e.to_string())?, key)
}

fn required_text(table: &Table, key: &str, context: &str) -> Result<String, String> {
    optional_text(table, key)?
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("{context} is missing '{key}'"))
}

fn valid_item_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn validate_template(text: String, max_bytes: usize, what: &str) -> Result<String, String> {
    if text.is_empty() {
        return Err(format!("{what} cannot be empty"));
    }
    if text.len() > max_bytes {
        return Err(format!("{what} exceeds {max_bytes} bytes"));
    }
    if text.contains('\0') {
        return Err(format!("{what} cannot contain NUL"));
    }
    Ok(text)
}

fn parse_grid_range(value: Value, field: &str) -> Result<(u8, u8), String> {
    let Value::Table(table) = value else {
        if matches!(value, Value::Nil) {
            return Ok((1, MAX_GRID as u8));
        }
        return Err(format!(
            "insert hook field '{field}' must be a table like {{ 1, 6 }}"
        ));
    };
    let mut numbers = Vec::new();
    for item in table.sequence_values::<Value>() {
        match item.map_err(|e| e.to_string())? {
            Value::Integer(number) if (1..=MAX_GRID).contains(&number) => {
                numbers.push(number as u8)
            }
            Value::Integer(_) => {
                return Err(format!(
                    "insert hook field '{field}' values must be between 1 and {MAX_GRID}"
                ))
            }
            _ => {
                return Err(format!(
                    "insert hook field '{field}' must contain two integers"
                ))
            }
        }
    }
    if numbers.len() != 2 {
        return Err(format!(
            "insert hook field '{field}' must contain exactly two integers"
        ));
    }
    if numbers[0] > numbers[1] {
        return Err(format!(
            "insert hook field '{field}' minimum cannot exceed maximum"
        ));
    }
    Ok((numbers[0], numbers[1]))
}

fn parse_item(table: &Table, actions: &mut HashMap<String, InsertAction>) -> Result<InsertItem, String> {
    let id = required_text(table, "id", "insert hook item")?;
    if !valid_item_id(&id) {
        return Err(format!(
            "insert hook item id '{id}' must use letters, digits, '.', '_' or '-'"
        ));
    }
    if actions.contains_key(&id) {
        return Err(format!("insert hook returned duplicate item id '{id}'"));
    }
    let label = required_text(table, "label", &format!("insert hook item '{id}'"))?;
    if label.len() > 256 {
        return Err(format!("insert hook item '{id}' label is too long"));
    }
    let hint = optional_text(table, "hint")?.filter(|value| !value.is_empty());
    if hint.as_ref().is_some_and(|value| value.len() > 96) {
        return Err(format!("insert hook item '{id}' hint is too long"));
    }
    let glyph = optional_text(table, "glyph")?.filter(|value| !value.is_empty());
    if glyph
        .as_ref()
        .is_some_and(|value| value.chars().count() > 8 || value.len() > 32)
    {
        return Err(format!("insert hook item '{id}' glyph is too long"));
    }
    let template = optional_text(table, "template")?;
    let render = match table.get::<Value>("render").map_err(|e| e.to_string())? {
        Value::Nil => None,
        Value::Function(func) => Some(func),
        _ => {
            return Err(format!(
                "insert hook item '{id}' field 'render' must be a function"
            ))
        }
    };
    if template.is_some() && render.is_some() {
        return Err(format!(
            "insert hook item '{id}' cannot declare both 'template' and 'render'"
        ));
    }
    if template.is_none() && render.is_none() {
        return Err(format!(
            "insert hook item '{id}' must declare 'template' or 'render'"
        ));
    }
    let picker_kind = optional_text(table, "picker")?;
    let picker = match picker_kind.as_deref() {
        None => None,
        Some("grid") => {
            if render.is_none() {
                return Err(format!(
                    "insert hook grid item '{id}' must declare 'render'"
                ));
            }
            let (min_rows, max_rows) =
                parse_grid_range(table.get("rows").map_err(|e| e.to_string())?, "rows")?;
            let (min_cols, max_cols) =
                parse_grid_range(table.get("cols").map_err(|e| e.to_string())?, "cols")?;
            Some(InsertPicker {
                kind: "grid".to_string(),
                min_rows,
                max_rows,
                min_cols,
                max_cols,
            })
        }
        Some(other) => {
            return Err(format!(
                "insert hook item '{id}' has unknown picker '{other}' (expected grid)"
            ))
        }
    };
    let action = match (template, render) {
        (Some(text), None) => InsertAction::Template(validate_template(
            text,
            MAX_TEMPLATE_BYTES,
            &format!("insert hook item '{id}' template"),
        )?),
        (None, Some(func)) => InsertAction::Render(func),
        _ => unreachable!(),
    };
    actions.insert(id.clone(), action);
    Ok(InsertItem {
        id,
        label,
        hint,
        glyph,
        picker,
    })
}

pub(crate) fn parse_insert_menu(value: Value) -> Result<ParsedInsertMenu, String> {
    let mut menu = InsertMenu { groups: Vec::new() };
    let mut actions = HashMap::new();
    if matches!(value, Value::Nil) {
        return Ok(ParsedInsertMenu { menu, actions });
    }
    let Value::Table(root) = value else {
        return Err("insert hook must return a table like { groups = { ... } }".into());
    };
    let groups_value = root.get::<Value>("groups").map_err(|e| e.to_string())?;
    let Value::Table(groups) = groups_value else {
        if matches!(groups_value, Value::Nil) {
            return Ok(ParsedInsertMenu { menu, actions });
        }
        return Err("insert hook field 'groups' must be an array".into());
    };
    let mut group_count = 0usize;
    for group_value in groups.sequence_values::<Value>() {
        let group_table = match group_value.map_err(|e| e.to_string())? {
            Value::Table(table) => table,
            _ => return Err("insert hook groups must contain tables".into()),
        };
        let label = required_text(&group_table, "label", "insert hook group")?;
        if label.len() > 256 {
            return Err("insert hook group label is too long".into());
        }
        let items_value = group_table.get::<Value>("items").map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        match items_value {
            Value::Nil => {}
            Value::Table(items_table) => {
                for item_value in items_table.sequence_values::<Value>() {
                    let item_table = match item_value.map_err(|e| e.to_string())? {
                        Value::Table(table) => table,
                        _ => return Err("insert hook group items must contain tables".into()),
                    };
                    if actions.len() >= MAX_ITEMS {
                        return Err(format!("insert hook returned more than {MAX_ITEMS} items"));
                    }
                    items.push(parse_item(&item_table, &mut actions)?);
                }
            }
            _ => return Err("insert hook field 'items' must be an array".into()),
        }
        if items.is_empty() {
            continue;
        }
        group_count += 1;
        if group_count > MAX_GROUPS {
            return Err(format!("insert hook returned more than {MAX_GROUPS} groups"));
        }
        menu.groups.push(InsertGroup { label, items });
    }
    Ok(ParsedInsertMenu { menu, actions })
}

fn parse_render_template(value: Value, item_id: &str) -> Result<String, String> {
    let text = match value {
        Value::String(s) => s.to_string_lossy().to_string(),
        Value::Table(table) => optional_text(&table, "text")?
            .ok_or_else(|| format!("insert item '{item_id}' render must return text"))?,
        _ => {
            return Err(format!(
                "insert item '{item_id}' render must return a string or {{ text = '...' }}"
            ))
        }
    };
    validate_template(
        text,
        MAX_RENDER_BYTES,
        &format!("insert item '{item_id}' rendered template"),
    )
}

impl PluginRuntime {
    pub fn has_insert(&self) -> bool {
        self.insert_fn.is_some()
    }

    pub fn call_insert_menu(&self, ctx: &InsertCtx) -> Result<Option<InsertMenu>, String> {
        let Some(func) = &self.insert_fn else {
            return Ok(None);
        };
        reset_budget(&self.remaining);
        let ctx_table = self
            .lua
            .create_table()
            .map_err(|e| format!("insert context error: {e}"))?;
        for (key, value) in [
            ("selection", &ctx.selection),
            ("file", &ctx.file),
            ("name", &ctx.name),
            ("stem", &ctx.stem),
            ("ext", &ctx.ext),
            ("dir", &ctx.dir),
        ] {
            ctx_table
                .set(key, value.as_str())
                .map_err(|e| format!("insert context error: {e}"))?;
        }
        let value: Value = func
            .call(ctx_table)
            .map_err(|e| format!("insert hook failed: {e}"))?;
        let parsed = parse_insert_menu(value)?;
        let mut actions = self
            .insert_actions
            .lock()
            .map_err(|_| "insert action lock poisoned".to_string())?;
        *actions = parsed.actions;
        Ok(Some(parsed.menu))
    }

    pub fn call_insert_action(
        &self,
        item_id: &str,
        params: &serde_json::Value,
    ) -> Result<String, String> {
        let action = {
            let actions = self
                .insert_actions
                .lock()
                .map_err(|_| "insert action lock poisoned".to_string())?;
            actions.get(item_id).cloned()
        };
        let Some(action) = action else {
            return Err(format!(
                "insert item '{item_id}' is not available in the current menu"
            ));
        };
        match action {
            InsertAction::Template(text) => Ok(text),
            InsertAction::Render(func) => {
                reset_budget(&self.remaining);
                let argument = if params.is_null() {
                    Value::Table(
                        self.lua
                            .create_table()
                            .map_err(|e| format!("insert argument error: {e}"))?,
                    )
                } else {
                    self.lua
                        .to_value(params)
                        .map_err(|e| format!("insert argument error: {e}"))?
                };
                let value: Value = func
                    .call(argument)
                    .map_err(|e| format!("insert item '{item_id}' render failed: {e}"))?;
                parse_render_template(value, item_id)
            }
        }
    }
}

#[cfg(test)]
#[path = "plugin_lua_insert_tests.rs"]
mod tests;
