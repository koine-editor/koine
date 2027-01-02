use crate::plugin_lua_ext::{install as install_ext, PanelDef, PanelDescriptor};
use crate::plugin_lua_insert::InsertAction;
use crate::plugin_package::{ManifestFile, SettingDecl, SettingValue, HOST_API};
use crate::plugin_i18n;
use mlua::{Function, HookTriggers, Lua, LuaOptions, LuaSerdeExt as _, StdLib, Table, Value, VmState};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

const MEMORY_LIMIT: usize = 64 * 1024 * 1024;
const INSTRUCTION_BUDGET: i64 = 20_000_000;
const HOOK_STEP: u32 = 10_000;
const MAX_SOURCE_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuildCtx {
    pub file: String,
    pub name: String,
    pub stem: String,
    pub dir: String,
    pub out: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PreviewSpec {
    pub kind: String,
    pub artifact: String,
    #[serde(default)]
    pub cmd: Option<Vec<String>>,
    #[serde(default)]
    pub stdout: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BuildSpec {
    pub cmd: Vec<String>,
    #[serde(default)]
    pub artifact: Option<String>,
    #[serde(default)]
    pub log: Option<String>,
    #[serde(default)]
    pub stdout: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    #[serde(default)]
    pub log_format: Option<String>,
    #[serde(default)]
    pub watch: bool,
    #[serde(default)]
    pub watch_rebuild: bool,
    #[serde(default)]
    pub previews: Vec<PreviewSpec>,
    #[serde(default)]
    pub cleanup: Vec<String>,
    #[serde(default)]
    pub env_prepend: BTreeMap<String, String>,
    #[serde(default)]
    pub rerun: bool,
}

#[derive(Default)]
struct HookTable {
    format: Option<Function>,
    symbol: Option<Function>,
    insert: Option<Function>,
}

pub struct PluginRuntime {
    pub(crate) lua: Lua,
    plugin_id: String,
    settings: Arc<Mutex<BTreeMap<String, SettingValue>>>,
    pub(crate) remaining: Arc<AtomicI64>,
    build_fn: Option<Function>,
    format_fn: Option<Function>,
    symbol_fn: Option<Function>,
    pub(crate) insert_fn: Option<Function>,
    pub(crate) insert_actions: Mutex<HashMap<String, InsertAction>>,
    panels: Vec<PanelDef>,
}

fn setting_to_lua(lua: &Lua, value: &SettingValue) -> mlua::Result<Value> {
    match value {
        SettingValue::Bool(b) => Ok(Value::Boolean(*b)),
        SettingValue::Int(i) => Ok(Value::Integer(*i)),
        SettingValue::Float(f) => Ok(Value::Number(*f)),
        SettingValue::Str(s) => Ok(Value::String(lua.create_string(s)?)),
    }
}

pub(crate) fn reset_budget(remaining: &AtomicI64) {
    remaining.store(INSTRUCTION_BUDGET, Ordering::SeqCst);
}

impl PluginRuntime {
    pub fn load(
        manifest: &ManifestFile,
        plugin_dir: &Path,
        settings: BTreeMap<String, SettingValue>,
    ) -> Result<Self, String> {
        let lua = Lua::new_with(
            StdLib::COROUTINE | StdLib::TABLE | StdLib::STRING | StdLib::UTF8 | StdLib::MATH,
            LuaOptions::default(),
        )
        .map_err(|e| format!("Lua init failed: {e}"))?;
        lua.set_memory_limit(MEMORY_LIMIT)
            .map_err(|e| format!("Lua memory limit failed: {e}"))?;

        let remaining = Arc::new(AtomicI64::new(INSTRUCTION_BUDGET));
        let hook_remaining = remaining.clone();
        lua.set_global_hook(
            HookTriggers::new().every_nth_instruction(HOOK_STEP),
            move |_, _| {
                let left = hook_remaining.fetch_sub(HOOK_STEP as i64, Ordering::SeqCst)
                    - HOOK_STEP as i64;
                if left <= 0 {
                    return Err(mlua::Error::RuntimeError(
                        "Lua instruction budget exceeded".into(),
                    ));
                }
                Ok(VmState::Continue)
            },
        )
        .map_err(|e| format!("Lua hook setup failed: {e}"))?;

        let globals = lua.globals();
        for name in ["dofile", "loadfile", "load", "require", "package", "io", "os"] {
            globals
                .set(name, Value::Nil)
                .map_err(|e| format!("Lua sandbox setup failed: {e}"))?;
        }

        let settings = Arc::new(Mutex::new(settings));
        let capabilities = &manifest.plugin.capabilities;
        let koine = lua
            .create_table()
            .map_err(|e| format!("Lua table setup failed: {e}"))?;
        koine
            .set("api_version", HOST_API)
            .map_err(|e| e.to_string())?;
        koine
            .set("version", env!("CARGO_PKG_VERSION"))
            .map_err(|e| e.to_string())?;
        koine
            .set("plugin_id", manifest.plugin.id.as_str())
            .map_err(|e| e.to_string())?;
        koine
            .set("path_sep", if cfg!(windows) { ";" } else { ":" })
            .map_err(|e| e.to_string())?;
        let packs = Arc::new(plugin_i18n::load_packs(plugin_dir, &manifest.plugin.langs));
        let translate = lua
            .create_function(move |_, text: String| Ok(plugin_i18n::lookup(&packs, &text)))
            .map_err(|e| e.to_string())?;
        globals.set("T", translate.clone()).map_err(|e| e.to_string())?;
        koine.set("t", translate).map_err(|e| e.to_string())?;

        let log = lua.create_table().map_err(|e| e.to_string())?;
        for level in ["info", "warn", "error"] {
            let level_name = level.to_string();
            let logger = lua
                .create_function(move |_, message: Value| {
                    let text = match message {
                        Value::String(s) => s.to_string_lossy().to_string(),
                        other => format!("{other:?}"),
                    };
                    eprintln!("[plugin:{level_name}] {text}");
                    Ok(())
                })
                .map_err(|e| e.to_string())?;
            log.set(level, logger).map_err(|e| e.to_string())?;
        }
        koine.set("log", log).map_err(|e| e.to_string())?;

        if capabilities.iter().any(|c| c == "settings.own") {
            let settings_table = lua.create_table().map_err(|e| e.to_string())?;
            let defaults: BTreeMap<String, SettingValue> = manifest
                .settings
                .iter()
                .filter_map(|decl| {
                    decl.default
                        .clone()
                        .map(|value| (decl.key.clone(), value))
                })
                .collect();
            let handle_get = settings.clone();
            let defaults_get = defaults.clone();
            let get = lua
                .create_function(move |lua, key: String| {
                    let map = handle_get.lock().map_err(|_| {
                        mlua::Error::RuntimeError("plugin settings lock poisoned".into())
                    })?;
                    let value = map.get(&key).cloned().or_else(|| defaults_get.get(&key).cloned());
                    match value {
                        Some(value) => setting_to_lua(lua, &value),
                        None => Ok(Value::Nil),
                    }
                })
                .map_err(|e| e.to_string())?;
            settings_table
                .set("get", get)
                .map_err(|e| e.to_string())?;
            let handle_all = settings.clone();
            let all = lua
                .create_function(move |lua, ()| {
                    let table = lua.create_table()?;
                    let map = handle_all.lock().map_err(|_| {
                        mlua::Error::RuntimeError("plugin settings lock poisoned".into())
                    })?;
                    for (key, value) in map.iter() {
                        table.set(key.as_str(), setting_to_lua(lua, value)?)?;
                    }
                    Ok(table)
                })
                .map_err(|e| e.to_string())?;
            settings_table
                .set("all", all)
                .map_err(|e| e.to_string())?;
            let schema: BTreeMap<String, SettingDecl> = manifest
                .settings
                .iter()
                .map(|decl| (decl.key.clone(), decl.clone()))
                .collect();
            let set_id = manifest.plugin.id.clone();
            let handle_set = settings.clone();
            let set = lua
                .create_function(move |_, (key, value): (String, Value)| {
                    let decl = schema
                        .get(&key)
                        .ok_or_else(|| mlua::Error::RuntimeError(format!("unknown setting '{key}'")))?;
                    let parsed = match value {
                        Value::Boolean(b) => SettingValue::Bool(b),
                        Value::Integer(i) => SettingValue::Int(i),
                        Value::Number(f) => SettingValue::Float(f),
                        Value::String(text) => SettingValue::Str(text.to_string_lossy().to_string()),
                        _ => {
                            return Err(mlua::Error::RuntimeError(format!(
                                "setting '{key}' has an unsupported value"
                            )))
                        }
                    };
                    let type_ok = match decl.kind.as_str() {
                        "text" | "select" | "file" => matches!(parsed, SettingValue::Str(_)),
                        "number" | "range" => {
                            matches!(parsed, SettingValue::Int(_) | SettingValue::Float(_))
                        }
                        "toggle" => matches!(parsed, SettingValue::Bool(_)),
                        _ => false,
                    };
                    if !type_ok {
                        return Err(mlua::Error::RuntimeError(format!(
                            "setting '{key}' expects a {} value",
                            decl.kind
                        )));
                    }
                    if decl.kind == "select" {
                        if let SettingValue::Str(text) = &parsed {
                            if !decl.options.contains(text) {
                                return Err(mlua::Error::RuntimeError(format!(
                                    "setting '{key}' is not one of its options"
                                )));
                            }
                        }
                    }
                    if matches!(decl.kind.as_str(), "number" | "range") {
                        let numeric = match &parsed {
                            SettingValue::Int(value) => *value as f64,
                            SettingValue::Float(value) => *value,
                            _ => 0.0,
                        };
                        if let Some(min) = decl.min {
                            if numeric < min {
                                return Err(mlua::Error::RuntimeError(format!(
                                    "setting '{key}' must be at least {min}"
                                )));
                            }
                        }
                        if let Some(max) = decl.max {
                            if numeric > max {
                                return Err(mlua::Error::RuntimeError(format!(
                                    "setting '{key}' must be at most {max}"
                                )));
                            }
                        }
                    }
                    let mut map = handle_set.lock().map_err(|_| {
                        mlua::Error::RuntimeError("plugin settings lock poisoned".into())
                    })?;
                    map.insert(key.clone(), parsed);
                    let path = crate::paths::plugin_settings_dir()
                        .and_then(|dir| {
                            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                            Ok(dir.join(format!("{set_id}.toml")))
                        })
                        .map_err(mlua::Error::RuntimeError)?;
                    crate::plugin_package::save_toml_file(&path, &*map)
                        .map_err(mlua::Error::RuntimeError)?;
                    crate::plugin_host::emit(
                        "plugin-settings-changed",
                        serde_json::json!({ "pluginId": set_id, "key": key }),
                    );
                    Ok(true)
                })
                .map_err(|e| e.to_string())?;
            settings_table
                .set("set", set)
                .map_err(|e| e.to_string())?;
            koine
                .set("settings", settings_table)
                .map_err(|e| e.to_string())?;
        }

        let build_holder: Arc<Mutex<Option<Function>>> = Arc::new(Mutex::new(None));
        if capabilities.iter().any(|c| c == "build") {
            let build = lua.create_table().map_err(|e| e.to_string())?;
            let holder = build_holder.clone();
            let define = lua
                .create_function(move |_, func: Function| {
                    *holder
                        .lock()
                        .map_err(|_| mlua::Error::RuntimeError("hook lock poisoned".into()))? =
                        Some(func);
                    Ok(())
                })
                .map_err(|e| e.to_string())?;
            build.set("define", define).map_err(|e| e.to_string())?;
            koine.set("build", build).map_err(|e| e.to_string())?;
        }

        let language_holder: Arc<Mutex<HookTable>> = Arc::new(Mutex::new(HookTable::default()));
        if capabilities.iter().any(|c| c == "language") {
            let language = lua.create_table().map_err(|e| e.to_string())?;
            let holder = language_holder.clone();
            let define = lua
                .create_function(move |_, spec: Table| {
                    let format: Option<Function> = spec.get("format")?;
                    let symbol: Option<Function> = spec.get("symbol")?;
                    let insert: Option<Function> = spec.get("insert")?;
                    let mut hooks = holder
                        .lock()
                        .map_err(|_| mlua::Error::RuntimeError("hook lock poisoned".into()))?;
                    hooks.format = format;
                    hooks.symbol = symbol;
                    hooks.insert = insert;
                    Ok(())
                })
                .map_err(|e| e.to_string())?;
            language
                .set("define", define)
                .map_err(|e| e.to_string())?;
            koine
                .set("language", language)
                .map_err(|e| e.to_string())?;
        }

        let panel_holder = Arc::new(Mutex::new(Vec::new()));
        install_ext(
            &lua,
            &koine,
            manifest,
            &manifest.plugin.id,
            panel_holder.clone(),
        )?;
        globals.set("koine", koine).map_err(|e| e.to_string())?;

        let entry_path = plugin_dir.join(&manifest.plugin.entry);
        let meta = fs::metadata(&entry_path)
            .map_err(|e| format!("cannot read entry '{}': {e}", manifest.plugin.entry))?;
        if meta.len() > MAX_SOURCE_BYTES {
            return Err(format!(
                "entry '{}' exceeds the 1 MiB source limit",
                manifest.plugin.entry
            ));
        }
        let source = fs::read_to_string(&entry_path)
            .map_err(|e| format!("cannot read entry '{}': {e}", manifest.plugin.entry))?;
        reset_budget(&remaining);
        lua.load(&source)
            .set_name(format!("@{}", manifest.plugin.entry))
            .exec()
            .map_err(|e| format!("plugin '{}' failed to load: {e}", manifest.plugin.id))?;

        let build_fn = build_holder
            .lock()
            .map_err(|_| "hook lock poisoned".to_string())?
            .take();
        let hooks = {
            let mut hooks = language_holder
                .lock()
                .map_err(|_| "hook lock poisoned".to_string())?;
            HookTable {
                format: hooks.format.take(),
                symbol: hooks.symbol.take(),
                insert: hooks.insert.take(),
            }
        };

        let panels = std::mem::take(
            &mut *panel_holder
                .lock()
                .map_err(|_| "panel lock poisoned".to_string())?,
        );
        Ok(Self {
            lua,
            plugin_id: manifest.plugin.id.clone(),
            settings,
            remaining,
            build_fn,
            format_fn: hooks.format,
            symbol_fn: hooks.symbol,
            insert_fn: hooks.insert,
            insert_actions: Mutex::new(HashMap::new()),
            panels,
        })
    }

    pub fn has_build(&self) -> bool {
        self.build_fn.is_some()
    }

    pub fn has_format(&self) -> bool {
        self.format_fn.is_some()
    }

    pub fn has_symbol(&self) -> bool {
        self.symbol_fn.is_some()
    }

    pub fn set_settings(&self, settings: BTreeMap<String, SettingValue>) {
        if let Ok(mut guard) = self.settings.lock() {
            *guard = settings;
        }
    }

    pub fn call_build(&self, ctx: &BuildCtx) -> Result<BuildSpec, String> {
        let func = self
            .build_fn
            .as_ref()
            .ok_or_else(|| "plugin did not register a build hook".to_string())?;
        reset_budget(&self.remaining);
        let table = self.lua.create_table().map_err(|e| e.to_string())?;
        table
            .set("file", ctx.file.as_str())
            .map_err(|e| e.to_string())?;
        table
            .set("name", ctx.name.as_str())
            .map_err(|e| e.to_string())?;
        table
            .set("stem", ctx.stem.as_str())
            .map_err(|e| e.to_string())?;
        table
            .set("dir", ctx.dir.as_str())
            .map_err(|e| e.to_string())?;
        table
            .set("out", ctx.out.as_str())
            .map_err(|e| e.to_string())?;
        let value: Value = func.call(table).map_err(|e| format!("build hook failed: {e}"))?;
        parse_build_spec(value)
    }

    pub fn call_format(
        &self,
        action: &str,
        selection: &str,
    ) -> Result<Option<serde_json::Value>, String> {
        let Some(func) = &self.format_fn else {
            return Ok(None);
        };
        reset_budget(&self.remaining);
        let value: Value = func
            .call((action, selection))
            .map_err(|e| format!("format hook failed: {e}"))?;
        if matches!(value, Value::Nil) {
            return Ok(None);
        }
        let json: serde_json::Value = self
            .lua
            .from_value(value)
            .map_err(|e| format!("format hook returned an invalid value: {e}"))?;
        Ok(Some(json))
    }

    pub fn call_symbol(&self, item: serde_json::Value) -> Result<Option<String>, String> {
        let Some(func) = &self.symbol_fn else {
            return Ok(None);
        };
        reset_budget(&self.remaining);
        let argument = self
            .lua
            .to_value(&item)
            .map_err(|e| format!("symbol argument error: {e}"))?;
        let value: Value = func
            .call(argument)
            .map_err(|e| format!("symbol hook failed: {e}"))?;
        match value {
            Value::Nil => Ok(None),
            Value::String(s) => Ok(Some(s.to_string_lossy().to_string())),
            _ => Err("symbol hook must return a string or nil".into()),
        }
    }

    pub fn panels(&self) -> Vec<PanelDescriptor> {
        self.panels
            .iter()
            .map(|panel| PanelDescriptor {
                id: panel.id.clone(),
                title: panel.title.clone(),
            })
            .collect()
    }

    pub fn render_panel(&self, panel_id: &str) -> Result<serde_json::Value, String> {
        let panel = self
            .panels
            .iter()
            .find(|panel| panel.id == panel_id)
            .ok_or_else(|| format!("plugin '{}' has no panel '{panel_id}'", self.plugin_id))?;
        reset_budget(&self.remaining);
        let value: Value = panel
            .render
            .call(())
            .map_err(|e| format!("panel '{panel_id}' render failed: {e}"))?;
        if matches!(value, Value::Nil) {
            return Ok(serde_json::json!([]));
        }
        let json: serde_json::Value = self
            .lua
            .from_value(value)
            .map_err(|e| format!("panel '{panel_id}' returned invalid blocks: {e}"))?;
        Ok(json)
    }

    pub fn call_panel_command(
        &self,
        panel_id: &str,
        command: &str,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let panel = self
            .panels
            .iter()
            .find(|panel| panel.id == panel_id)
            .ok_or_else(|| format!("plugin '{}' has no panel '{panel_id}'", self.plugin_id))?;
        let func = panel
            .commands
            .get(command)
            .ok_or_else(|| format!("panel '{panel_id}' has no command '{command}'"))?;
        reset_budget(&self.remaining);
        let argument = if args.is_null() {
            Value::Nil
        } else {
            self.lua
                .to_value(args)
                .map_err(|e| format!("panel command argument error: {e}"))?
        };
        let value: Value = func
            .call(argument)
            .map_err(|e| format!("panel command '{command}' failed: {e}"))?;
        if matches!(value, Value::Nil) {
            return Ok(serde_json::Value::Null);
        }
        let json: serde_json::Value = self
            .lua
            .from_value(value)
            .map_err(|e| format!("panel command '{command}' returned invalid value: {e}"))?;
        Ok(json)
    }
}

use crate::plugin_lua_build::parse_build_spec;
#[cfg(test)]
use crate::plugin_lua_build::shell_split;

#[cfg(test)]
#[path = "plugin_lua_tests.rs"]
mod tests;
