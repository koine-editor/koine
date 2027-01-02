use std::sync::{Arc, Mutex};

use mlua::{Function, Lua, Table, Value};

use crate::plugin_lua::{BuildSpec, PreviewSpec};

pub struct BuildHookApi {
    build: Arc<Mutex<Option<Function>>>,
    diagnostics: Arc<Mutex<Option<Function>>>,
    rerun: Arc<Mutex<Option<Function>>>,
}

impl BuildHookApi {
    pub fn install(lua: &Lua, koine: &Table, enabled: bool) -> Result<Self, String> {
        let api = Self {
            build: Arc::new(Mutex::new(None)),
            diagnostics: Arc::new(Mutex::new(None)),
            rerun: Arc::new(Mutex::new(None)),
        };
        if !enabled {
            return Ok(api);
        }
        let build = lua.create_table().map_err(|e| e.to_string())?;
        for (name, holder) in [
            ("define", api.build.clone()),
            ("diagnostics", api.diagnostics.clone()),
            ("rerun", api.rerun.clone()),
        ] {
            let define = lua
                .create_function(move |_, func: Function| {
                    *holder
                        .lock()
                        .map_err(|_| mlua::Error::RuntimeError("hook lock poisoned".into()))? =
                        Some(func);
                    Ok(())
                })
                .map_err(|e| e.to_string())?;
            build.set(name, define).map_err(|e| e.to_string())?;
        }
        koine.set("build", build).map_err(|e| e.to_string())?;
        Ok(api)
    }

    pub fn take(
        &self,
    ) -> Result<(Option<Function>, Option<Function>, Option<Function>), String> {
        let mut build = self
            .build
            .lock()
            .map_err(|_| "hook lock poisoned".to_string())?;
        let mut diagnostics = self
            .diagnostics
            .lock()
            .map_err(|_| "hook lock poisoned".to_string())?;
        let mut rerun = self
            .rerun
            .lock()
            .map_err(|_| "hook lock poisoned".to_string())?;
        Ok((build.take(), diagnostics.take(), rerun.take()))
    }
}

fn lua_string(value: Value, key: &str) -> Result<Option<String>, String> {
    match value {
        Value::Nil => Ok(None),
        Value::String(s) => Ok(Some(s.to_string_lossy().to_string())),
        _ => Err(format!("build hook field '{key}' must be a string")),
    }
}

pub fn parse_build_spec(value: Value) -> Result<BuildSpec, String> {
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
    let cleanup = parse_cleanup(table.get("cleanup").map_err(|e| e.to_string())?)?;
    let env_prepend = parse_env_prepend(table.get("env_prepend").map_err(|e| e.to_string())?)?;
    let log = lua_string(table.get("log").map_err(|e| e.to_string())?, "log")?;
    let stdout = lua_string(table.get("stdout").map_err(|e| e.to_string())?, "stdout")?;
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
    let watch_rebuild = match table.get::<Value>("watch_rebuild").map_err(|e| e.to_string())? {
        Value::Nil => false,
        Value::Boolean(value) => value,
        _ => return Err("build hook field 'watch_rebuild' must be a boolean".into()),
    };
    let rerun = match table.get::<Value>("rerun").map_err(|e| e.to_string())? {
        Value::Nil => false,
        Value::Boolean(value) => value,
        _ => return Err("build hook field 'rerun' must be a boolean".into()),
    };
    Ok(BuildSpec {
        cmd,
        artifact,
        log,
        stdout,
        timeout_secs,
        watch: watch || watch_rebuild,
        watch_rebuild,
        previews,
        cleanup,
        env_prepend,
        rerun,
    })
}

fn parse_cleanup(value: Value) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    match value {
        Value::Nil => {}
        Value::String(s) => out.push(s.to_string_lossy().to_string()),
        Value::Table(list) => {
            for item in list.sequence_values::<Value>() {
                match item.map_err(|e| e.to_string())? {
                    Value::String(s) => out.push(s.to_string_lossy().to_string()),
                    _ => return Err("build hook cleanup array must contain only strings".into()),
                }
            }
        }
        _ => return Err("build hook field 'cleanup' must be a string or array of strings".into()),
    }
    out.retain(|item| !item.trim().is_empty());
    if out.len() > 64 {
        return Err("build hook returned too many cleanup paths".into());
    }
    Ok(out)
}

fn parse_env_prepend(value: Value) -> Result<std::collections::BTreeMap<String, String>, String> {
    let mut out = std::collections::BTreeMap::new();
    match value {
        Value::Nil => return Ok(out),
        Value::Table(table) => {
            for pair in table.pairs::<String, String>() {
                let (key, value) = pair.map_err(|e| e.to_string())?;
                if key.is_empty()
                    || key.len() > 64
                    || !key
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                {
                    return Err(format!("invalid env_prepend variable name '{key}'"));
                }
                if matches!(key.as_str(), "HOME" | "USERPROFILE" | "SYSTEMROOT" | "WINDIR") {
                    return Err(format!("env_prepend cannot change {key}"));
                }
                if value.len() > 4096 {
                    return Err(format!("env_prepend value for {key} is too long"));
                }
                if out.len() >= 16 {
                    return Err("build hook returned too many env_prepend entries".into());
                }
                out.insert(key, value);
            }
        }
        _ => return Err("build hook env_prepend must be a table of strings".into()),
    }
    Ok(out)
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

