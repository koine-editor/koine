use serde::Serialize;
use std::ffi::OsString;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use crate::build::child_path;

static BUILD_PATH_ENV: OnceLock<Mutex<Option<OsString>>> = OnceLock::new();

pub(crate) fn remember_path_env(value: OsString) {
    let store = BUILD_PATH_ENV.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = store.lock() {
        *guard = Some(value);
    }
}

fn path_env() -> OsString {
    BUILD_PATH_ENV
        .get()
        .and_then(|store| store.lock().ok().and_then(|guard| guard.clone()))
        .unwrap_or_else(child_path)
}

#[derive(Debug, Serialize)]
pub struct SynctexPoint {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: Option<f64>,
    pub height: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct SynctexLocation {
    pub file: String,
    pub line: u32,
    pub column: Option<u32>,
}

fn synctex_fields(output: &str) -> Vec<(String, String)> {
    let mut fields = Vec::new();
    let mut inside = false;
    for line in output.lines() {
        let line = line.trim();
        if line == "SyncTeX result begin" {
            inside = true;
            continue;
        }
        if line == "SyncTeX result end" {
            break;
        }
        if !inside {
            continue;
        }
        if let Some((key, value)) = line.split_once(':') {
            fields.push((key.trim().to_string(), value.trim().to_string()));
        }
    }
    fields
}

pub(crate) fn synctex_forward(
    file: String,
    line: u32,
    column: Option<u32>,
    pdf: String,
) -> Result<Option<SynctexPoint>, String> {
    let input = format!("{}:{}:{}", line.max(1), column.unwrap_or(1).max(1), file);
    let output = Command::new("synctex")
        .args(["view", "-i", &input, "-o", &pdf])
        .env("PATH", path_env())
        .output()
        .map_err(|e| format!("failed to run synctex: {e}"))?;
    let text = String::from_utf8_lossy(&output.stdout);
    let fields = synctex_fields(&text);
    let mut page = None;
    let mut x = None;
    let mut y = None;
    let mut width = None;
    let mut height = None;
    for (key, value) in fields {
        match key.as_str() {
            "Page" => page = value.parse::<u32>().ok(),
            "x" => x = value.parse::<f64>().ok(),
            "y" => y = value.parse::<f64>().ok(),
            "W" => width = value.parse::<f64>().ok(),
            "H" => height = value.parse::<f64>().ok(),
            _ => {}
        }
    }
    Ok(match (page, x, y) {
        (Some(page), Some(x), Some(y)) => Some(SynctexPoint {
            page,
            x,
            y,
            width,
            height,
        }),
        _ => None,
    })
}

pub(crate) fn synctex_inverse(pdf: String, page: u32, x: f64, y: f64) -> Result<Option<SynctexLocation>, String> {
    let spec = format!("{page}:{x:.3}:{y:.3}:{pdf}");
    let output = Command::new("synctex")
        .args(["edit", "-o", &spec])
        .env("PATH", path_env())
        .output()
        .map_err(|e| format!("failed to run synctex: {e}"))?;
    let text = String::from_utf8_lossy(&output.stdout);
    let fields = synctex_fields(&text);
    let mut file = None;
    let mut line = None;
    let mut column = None;
    for (key, value) in fields {
        match key.as_str() {
            "Input" => {
                let path = Path::new(&value);
                file = Some(
                    fs::canonicalize(path)
                        .unwrap_or_else(|_| path.to_path_buf())
                        .to_string_lossy()
                        .into_owned(),
                );
            }
            "Line" => line = value.parse::<u32>().ok(),
            "Column" => column = value.parse::<u32>().ok().filter(|value| *value > 0),
            _ => {}
        }
    }
    Ok(match (file, line) {
        (Some(file), Some(line)) => Some(SynctexLocation {
            file,
            line,
            column,
        }),
        _ => None,
    })
}

