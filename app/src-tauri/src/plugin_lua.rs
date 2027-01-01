use crate::plugin_package::{ManifestFile, SettingValue, HOST_API};
use mlua::{Function, HookTriggers, Lua, LuaOptions, LuaSerdeExt as _, StdLib, Table, Value, VmState};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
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
    pub previews: Vec<PreviewSpec>,
}

#[derive(Default)]
struct HookTable {
    format: Option<Function>,
    symbol: Option<Function>,
}

pub struct PluginRuntime {
    lua: Lua,
    settings: Arc<Mutex<BTreeMap<String, SettingValue>>>,
    remaining: Arc<AtomicI64>,
    build_fn: Option<Function>,
    format_fn: Option<Function>,
    symbol_fn: Option<Function>,
}

fn setting_to_lua(lua: &Lua, value: &SettingValue) -> mlua::Result<Value> {
    match value {
        SettingValue::Bool(b) => Ok(Value::Boolean(*b)),
        SettingValue::Int(i) => Ok(Value::Integer(*i)),
        SettingValue::Float(f) => Ok(Value::Number(*f)),
        SettingValue::Str(s) => Ok(Value::String(lua.create_string(s)?)),
    }
}

fn reset_budget(remaining: &AtomicI64) {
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
                    let mut hooks = holder
                        .lock()
                        .map_err(|_| mlua::Error::RuntimeError("hook lock poisoned".into()))?;
                    hooks.format = format;
                    hooks.symbol = symbol;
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
            }
        };

        Ok(Self {
            lua,
            settings,
            remaining,
            build_fn,
            format_fn: hooks.format,
            symbol_fn: hooks.symbol,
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
}

fn lua_string(value: Value, key: &str) -> Result<Option<String>, String> {
    match value {
        Value::Nil => Ok(None),
        Value::String(s) => Ok(Some(s.to_string_lossy().to_string())),
        _ => Err(format!("build hook field '{key}' must be a string")),
    }
}

fn parse_build_spec(value: Value) -> Result<BuildSpec, String> {
    let table = match value {
        Value::Table(table) => table,
        Value::Nil => return Err("build hook returned nil instead of a table".into()),
        _ => return Err("build hook must return a table".into()),
    };
    let cmd_value: Value = table.get("cmd").map_err(|e| e.to_string())?;
    let cmd = match cmd_value {
        Value::String(s) => shell_split(&s.to_string_lossy())?,
        Value::Table(list) => {
            let mut out = Vec::new();
            for item in list.sequence_values::<Value>() {
                match item.map_err(|e| e.to_string())? {
                    Value::String(s) => out.push(s.to_string_lossy().to_string()),
                    _ => return Err("build hook cmd array must contain only strings".into()),
                }
            }
            out
        }
        _ => return Err("build hook must return cmd as a string or array of strings".into()),
    };
    if cmd.is_empty() || cmd[0].trim().is_empty() {
        return Err("build hook returned an empty command".into());
    }
    let artifact = lua_string(table.get("artifact").map_err(|e| e.to_string())?, "artifact")?;
    let previews = parse_previews(table.get("previews").map_err(|e| e.to_string())?)?;
    let log = lua_string(table.get("log").map_err(|e| e.to_string())?, "log")?;
    let stdout = lua_string(table.get("stdout").map_err(|e| e.to_string())?, "stdout")?;
    let log_format = lua_string(
        table.get("log_format").map_err(|e| e.to_string())?,
        "log_format",
    )?;
    let timeout_secs = match table.get::<Value>("timeout_secs").map_err(|e| e.to_string())? {
        Value::Nil => None,
        Value::Integer(i) if i > 0 => Some(i as u64),
        Value::Number(f) if f > 0.0 => Some(f as u64),
        _ => return Err("build hook field 'timeout_secs' must be a positive number".into()),
    };
    let watch = match table.get::<Value>("watch").map_err(|e| e.to_string())? {
        Value::Nil => false,
        Value::Boolean(value) => value,
        _ => return Err("build hook field 'watch' must be a boolean".into()),
    };
    Ok(BuildSpec {
        cmd,
        artifact,
        log,
        stdout,
        timeout_secs,
        log_format,
        watch,
        previews,
    })
}

fn parse_previews(value: Value) -> Result<Vec<PreviewSpec>, String> {
    let table = match value {
        Value::Nil => return Ok(Vec::new()),
        Value::Table(table) => table,
        _ => return Err("build hook field 'previews' must be an array of tables".into()),
    };
    let mut out = Vec::new();
    for item in table.sequence_values::<Value>() {
        let preview = match item.map_err(|e| e.to_string())? {
            Value::Table(table) => table,
            _ => return Err("build hook field 'previews' must contain tables".into()),
        };
        let kind = lua_string(preview.get("kind").map_err(|e| e.to_string())?, "kind")?
            .ok_or_else(|| "preview entry is missing 'kind'".to_string())?;
        if !matches!(kind.as_str(), "pdf" | "html" | "text" | "terminal") {
            return Err(format!(
                "unknown preview kind '{kind}' (expected pdf, html, text or terminal)"
            ));
        }
        let artifact = lua_string(
            preview.get("artifact").map_err(|e| e.to_string())?,
            "artifact",
        )?
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("preview '{kind}' is missing 'artifact'"))?;
        let cmd = match preview.get::<Value>("cmd").map_err(|e| e.to_string())? {
            Value::Nil => None,
            Value::String(s) => Some(shell_split(&s.to_string_lossy())?),
            Value::Table(list) => {
                let mut args = Vec::new();
                for item in list.sequence_values::<Value>() {
                    match item.map_err(|e| e.to_string())? {
                        Value::String(s) => args.push(s.to_string_lossy().to_string()),
                        _ => return Err("preview cmd array must contain only strings".into()),
                    }
                }
                if args.is_empty() || args[0].trim().is_empty() {
                    return Err("preview cmd cannot be empty".into());
                }
                Some(args)
            }
            _ => return Err("preview cmd must be a string or array of strings".into()),
        };
        let stdout = lua_string(
            preview.get("stdout").map_err(|e| e.to_string())?,
            "stdout",
        )?;
        out.push(PreviewSpec {
            kind,
            artifact,
            cmd,
            stdout,
        });
        if out.len() > 16 {
            return Err("build hook returned too many previews".into());
        }
    }
    Ok(out)
}

pub fn shell_split(input: &str) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut has_token = false;
    let mut quote: Option<char> = None;
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some(q) => {
                if ch == q {
                    quote = None;
                } else if ch == '\\' && q == '"' {
                    if let Some(next) = chars.next() {
                        current.push(next);
                    }
                } else {
                    current.push(ch);
                }
            }
            None => {
                if ch.is_whitespace() {
                    if has_token {
                        args.push(std::mem::take(&mut current));
                        has_token = false;
                    }
                } else if ch == '\'' || ch == '"' {
                    quote = Some(ch);
                    has_token = true;
                } else if ch == '\\' {
                    if let Some(next) = chars.next() {
                        current.push(next);
                        has_token = true;
                    }
                } else {
                    current.push(ch);
                    has_token = true;
                }
            }
        }
    }
    if quote.is_some() {
        return Err("unterminated quote in command".into());
    }
    if has_token {
        args.push(current);
    }
    if args.is_empty() {
        return Err("command is empty".into());
    }
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_shell_commands() {
        assert_eq!(
            shell_split("typst compile --root \"/tmp/my dir\" {file}").unwrap(),
            vec!["typst", "compile", "--root", "/tmp/my dir", "{file}"]
        );
        assert_eq!(
            shell_split("groff -Tpdf -Kutf8 -ms doc.ms").unwrap(),
            vec!["groff", "-Tpdf", "-Kutf8", "-ms", "doc.ms"]
        );
        assert!(shell_split("   ").is_err());
        assert!(shell_split("echo \"oops").is_err());
    }

    #[test]
    fn parses_build_preview_specs() {
        let lua = Lua::new();
        let table = lua.create_table().unwrap();
        table.set("cmd", "mandoc -T html {file}").unwrap();
        table.set("artifact", "{out}/{stem}.html").unwrap();
        let previews = lua.create_table().unwrap();
        let html = lua.create_table().unwrap();
        html.set("kind", "html").unwrap();
        html.set("artifact", "{out}/{stem}.html").unwrap();
        let text = lua.create_table().unwrap();
        text.set("kind", "text").unwrap();
        text.set("artifact", "{out}/{stem}.txt").unwrap();
        text.set("cmd", "mandoc -T utf8 {file}").unwrap();
        text.set("stdout", "{out}/{stem}.txt").unwrap();
        previews.set(1, html).unwrap();
        previews.set(2, text).unwrap();
        table.set("previews", previews).unwrap();
        let spec = parse_build_spec(Value::Table(table)).unwrap();
        assert_eq!(spec.previews.len(), 2);
        assert_eq!(spec.previews[0].kind, "html");
        assert_eq!(spec.previews[1].kind, "text");
        assert_eq!(
            spec.previews[1].cmd.as_deref(),
            Some(&["mandoc".to_string(), "-T".to_string(), "utf8".to_string(), "{file}".to_string()][..])
        );
        let bad = lua.create_table().unwrap();
        bad.set("cmd", "true").unwrap();
        let list = lua.create_table().unwrap();
        let entry = lua.create_table().unwrap();
        entry.set("kind", "video").unwrap();
        entry.set("artifact", "out.mp4").unwrap();
        list.set(1, entry).unwrap();
        bad.set("previews", list).unwrap();
        assert!(parse_build_spec(Value::Table(bad)).unwrap_err().contains("unknown preview kind"));
    }
}
