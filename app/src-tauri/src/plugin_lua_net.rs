use std::io::Read;
use std::time::{Duration, Instant};

use mlua::{Function, Lua, LuaSerdeExt, Table, Value};

const REQUEST_LIMIT: u64 = 2 * 1024 * 1024;
const STREAM_LIMIT: u64 = 8 * 1024 * 1024;
const MAX_HEADERS: usize = 32;
const STREAM_PUSH_INTERVAL: Duration = Duration::from_millis(32);

struct Prepared {
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: String,
    timeout_ms: u64,
}

struct ResponseData {
    code: u16,
    bytes: Vec<u8>,
}

fn validate_url(url: &str) -> Result<(), String> {
    let (scheme, rest) = if let Some(rest) = url.strip_prefix("https://") {
        ("https", rest)
    } else if let Some(rest) = url.strip_prefix("http://") {
        ("http", rest)
    } else {
        return Err("URL must start with https:// (or http:// for localhost)".into());
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("URL has an invalid host".into());
    }
    let host = if let Some(value) = authority.strip_prefix('[') {
        value.split_once(']').map(|(host, _)| host).unwrap_or(value)
    } else {
        authority.split(':').next().unwrap_or(authority)
    };
    if scheme == "http" {
        let loopback = host.eq_ignore_ascii_case("localhost")
            || host == "127.0.0.1"
            || host == "::1";
        if !loopback {
            return Err("http:// is only allowed for localhost".into());
        }
    }
    Ok(())
}

fn parse_spec(lua: &Lua, spec: &Table) -> Result<Prepared, String> {
    let url: String = spec.get("url").map_err(|_| "http request requires url".to_string())?;
    validate_url(&url)?;
    let method = spec
        .get::<Option<String>>("method")
        .ok()
        .flatten()
        .unwrap_or_else(|| "GET".into())
        .to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD") {
        return Err(format!("unsupported HTTP method: {method}"));
    }
    let mut headers = Vec::new();
    if let Ok(Value::Table(table)) = spec.get::<Value>("headers") {
        for pair in table.pairs::<String, String>() {
            let (name, value) = pair.map_err(|e| e.to_string())?;
            if headers.len() >= MAX_HEADERS {
                return Err("too many HTTP headers".into());
            }
            if name.is_empty()
                || name.len() > 128
                || name.contains('\r')
                || name.contains('\n')
                || value.contains('\r')
                || value.contains('\n')
            {
                return Err("invalid HTTP header".into());
            }
            let lower = name.to_ascii_lowercase();
            if matches!(lower.as_str(), "host" | "content-length" | "transfer-encoding") {
                return Err(format!("HTTP header '{name}' is managed by the host"));
            }
            headers.push((name, value));
        }
    }
    let mut body = String::new();
    let json_value: Value = spec.get("json").map_err(|e| e.to_string())?;
    if !matches!(json_value, Value::Nil) {
        let json: serde_json::Value = lua
            .from_value(json_value)
            .map_err(|e| format!("invalid json body: {e}"))?;
        body = serde_json::to_string(&json).map_err(|e| e.to_string())?;
        if !headers.iter().any(|(name, _)| name.eq_ignore_ascii_case("content-type")) {
            headers.push(("content-type".into(), "application/json".into()));
        }
    } else if let Ok(Value::String(text)) = spec.get::<Value>("body") {
        body = text.to_string_lossy().to_string();
    }
    let timeout_ms = spec
        .get::<Option<u64>>("timeout_ms")
        .ok()
        .flatten()
        .unwrap_or(180_000)
        .clamp(1_000, 180_000);
    Ok(Prepared {
        url,
        method,
        headers,
        body,
        timeout_ms,
    })
}

fn run_request(prepared: &Prepared) -> Result<ureq::http::Response<ureq::Body>, String> {
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_millis(prepared.timeout_ms)))
        .http_status_as_error(false)
        .user_agent(format!("Koine/{}", env!("CARGO_PKG_VERSION")))
        .build();
    let agent = ureq::Agent::new_with_config(config);
    let mut builder = ureq::http::Request::builder()
        .method(prepared.method.as_str())
        .uri(&prepared.url);
    for (name, value) in &prepared.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    let request = builder
        .body(prepared.body.clone())
        .map_err(|e| e.to_string())?;
    agent.run(request).map_err(|e| e.to_string())
}

fn execute(prepared: &Prepared) -> Result<ResponseData, String> {
    let mut response = run_request(prepared)?;
    let code = response.status().as_u16();
    let mut bytes = Vec::new();
    let mut reader = response
        .body_mut()
        .with_config()
        .limit(REQUEST_LIMIT)
        .reader();
    let mut block = [0u8; 16 * 1024];
    loop {
        let read = reader.read(&mut block).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&block[..read]);
        if bytes.len() as u64 > REQUEST_LIMIT {
            return Err("HTTP response exceeds the size limit".into());
        }
    }
    Ok(ResponseData { code, bytes })
}

fn response_table(lua: &Lua, result: Result<ResponseData, String>) -> mlua::Result<Table> {
    let table = lua.create_table()?;
    match result {
        Ok(data) => {
            table.set("ok", true)?;
            table.set("code", data.code)?;
            let text = String::from_utf8_lossy(&data.bytes).to_string();
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
                table.set("json", lua.to_value(&json)?)?;
            }
            table.set("text", text)?;
        }
        Err(error) => {
            table.set("ok", false)?;
            table.set("error", error)?;
        }
    }
    Ok(table)
}

pub fn build(lua: &Lua) -> Result<Table, String> {
    let table = lua.create_table().map_err(|e| e.to_string())?;
    let request = lua
        .create_function(|lua, spec: Table| {
            let prepared = match parse_spec(lua, &spec) {
                Ok(value) => value,
                Err(error) => {
                    let result = table_error(lua, &error)?;
                    return Ok(result);
                }
            };
            response_table(lua, execute(&prepared))
        })
        .map_err(|e| e.to_string())?;
    table.set("request", request).map_err(|e| e.to_string())?;
    let stream = lua
        .create_function(|lua, (spec, on_chunk): (Table, Function)| {
            let prepared = match parse_spec(lua, &spec) {
                Ok(value) => value,
                Err(error) => return table_error(lua, &error),
            };
            let outcome = stream_response(lua, &prepared, &on_chunk);
            match outcome {
                Ok(code) => {
                    let result = lua.create_table()?;
                    result.set("ok", true)?;
                    result.set("code", code)?;
                    Ok(result)
                }
                Err(error) => table_error(lua, &error),
            }
        })
        .map_err(|e| e.to_string())?;
    table.set("stream", stream).map_err(|e| e.to_string())?;
    Ok(table)
}

fn table_error(lua: &Lua, error: &str) -> mlua::Result<Table> {
    let table = lua.create_table()?;
    table.set("ok", false)?;
    table.set("error", error)?;
    Ok(table)
}

fn stream_response(lua: &Lua, prepared: &Prepared, on_chunk: &Function) -> Result<u16, String> {
    let mut response = run_request(prepared)?;
    let code = response.status().as_u16();
    let mut reader = response
        .body_mut()
        .with_config()
        .limit(STREAM_LIMIT)
        .reader();
    let mut block = [0u8; 16 * 1024];
    let mut total = 0u64;
    let mut pending = Vec::new();
    let mut last_push = Instant::now();
    loop {
        let read = reader.read(&mut block).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        total += read as u64;
        if total > STREAM_LIMIT {
            return Err("HTTP stream exceeds the size limit".into());
        }
        pending.extend_from_slice(&block[..read]);
        if last_push.elapsed() >= STREAM_PUSH_INTERVAL {
            flush_chunk(lua, on_chunk, &mut pending)?;
            last_push = Instant::now();
        }
    }
    flush_chunk(lua, on_chunk, &mut pending)?;
    Ok(code)
}

fn flush_chunk(lua: &Lua, on_chunk: &Function, pending: &mut Vec<u8>) -> Result<(), String> {
    if pending.is_empty() {
        return Ok(());
    }
    let chunk = lua
        .create_string(pending.as_slice())
        .map_err(|e| e.to_string())?;
    pending.clear();
    on_chunk.call::<()>(chunk).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_require_https_or_loopback_http() {
        assert!(validate_url("https://api.example.com/v1/chat/completions").is_ok());
        assert!(validate_url("http://127.0.0.1:11434/v1").is_ok());
        assert!(validate_url("http://localhost:11434/v1").is_ok());
        assert!(validate_url("http://[::1]:11434/v1").is_ok());
        assert!(validate_url("http://api.example.com/v1").is_err());
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("https://user@example.com/").is_err());
    }
}
