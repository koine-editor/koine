#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const BUILTIN_PROFILES: &[&str] = &[
    include_str!("../profiles/typst.toml"),
    include_str!("../profiles/latex.toml"),
];

#[derive(Debug, Clone, Deserialize)]
struct Profile {
    #[serde(default)]
    id: String,
    #[serde(default, rename = "match")]
    match_patterns: Vec<String>,
    cmd: Vec<String>,
    #[serde(default)]
    artifact: Option<String>,
    #[serde(default)]
    stdout: Option<String>,
}

#[derive(Debug, Serialize)]
struct BuildResult {
    ok: bool,
    code: i32,
    log: String,
    artifact: Option<String>,
}

struct Ctx {
    file: String,
    name: String,
    stem: String,
    dir: String,
    out: String,
}

fn source_ctx(source: &Path) -> Result<Ctx, String> {
    let source = fs::canonicalize(source).map_err(|e| format!("{}: {e}", source.display()))?;
    let dir = source.parent().ok_or("no parent directory")?.to_path_buf();
    let name = source
        .file_name()
        .ok_or("no file name")?
        .to_string_lossy()
        .to_string();
    let stem = source
        .file_stem()
        .ok_or("no file stem")?
        .to_string_lossy()
        .to_string();
    let out = dir.join(".koine");
    fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    Ok(Ctx {
        file: source.to_string_lossy().to_string(),
        name,
        stem,
        dir: dir.to_string_lossy().to_string(),
        out: out.to_string_lossy().to_string(),
    })
}

fn matches_pattern(pattern: &str, name: &str) -> bool {
    match pattern.strip_prefix('*') {
        Some(suffix) => name.ends_with(suffix),
        None => pattern == name,
    }
}

fn expand(template: &str, ctx: &Ctx) -> String {
    template
        .replace("{file}", &ctx.file)
        .replace("{name}", &ctx.name)
        .replace("{stem}", &ctx.stem)
        .replace("{dir}", &ctx.dir)
        .replace("{out}", &ctx.out)
}

fn load_profile(source: &Path) -> Result<Profile, String> {
    let mut dir = source.parent();
    while let Some(d) = dir {
        let config = d.join("koine.toml");
        if config.is_file() {
            let text =
                fs::read_to_string(&config).map_err(|e| format!("{}: {e}", config.display()))?;
            return toml::from_str(&text).map_err(|e| format!("{}: {e}", config.display()));
        }
        dir = d.parent();
    }
    let name = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("no file name")?;
    for raw in BUILTIN_PROFILES {
        let profile: Profile = toml::from_str(raw).map_err(|e| e.to_string())?;
        if profile.match_patterns.iter().any(|p| matches_pattern(p, name)) {
            return Ok(profile);
        }
    }
    Err("no build profile: add a koine.toml next to the file".into())
}

fn artifact_path(source: &Path) -> Result<Option<String>, String> {
    let ctx = source_ctx(source)?;
    let profile = load_profile(source)?;
    Ok(profile.artifact.map(|t| expand(&t, &ctx)))
}

fn child_path() -> std::ffi::OsString {
    let mut paths = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        paths.push(PathBuf::from(home).join(".local/bin"));
    }
    if let Some(path) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&path));
    }
    std::env::join_paths(paths).unwrap_or_default()
}

fn build_sync(path: &str) -> Result<BuildResult, String> {
    let source = Path::new(path);
    let ctx = source_ctx(source)?;
    let profile = load_profile(source)?;
    if profile.cmd.is_empty() {
        return Err(format!("build profile '{}' has an empty cmd", profile.id));
    }
    let argv: Vec<String> = profile.cmd.iter().map(|s| expand(s, &ctx)).collect();
    let artifact = profile.artifact.as_ref().map(|t| expand(t, &ctx));

    let mut command = Command::new(&argv[0]);
    command
        .args(&argv[1..])
        .current_dir(&ctx.dir)
        .env("PATH", child_path())
        .stdin(Stdio::null());

    let mut log = String::new();
    let status = if let Some(stdout_tmpl) = &profile.stdout {
        let stdout_path = PathBuf::from(expand(stdout_tmpl, &ctx));
        if let Some(parent) = stdout_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let file = fs::File::create(&stdout_path).map_err(|e| e.to_string())?;
        command.stdout(Stdio::from(file)).stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .map_err(|e| format!("failed to start {}: {e}", argv[0]))?;
        let mut stderr = Vec::new();
        if let Some(mut pipe) = child.stderr.take() {
            pipe.read_to_end(&mut stderr).map_err(|e| e.to_string())?;
        }
        log.push_str(&String::from_utf8_lossy(&stderr));
        child.wait().map_err(|e| e.to_string())?
    } else {
        let out = command
            .output()
            .map_err(|e| format!("failed to start {}: {e}", argv[0]))?;
        log.push_str(&String::from_utf8_lossy(&out.stdout));
        if !out.stdout.is_empty() && !out.stderr.is_empty() {
            log.push('\n');
        }
        log.push_str(&String::from_utf8_lossy(&out.stderr));
        out.status
    };

    let ok = status.success();
    Ok(BuildResult {
        ok,
        code: status.code().unwrap_or(-1),
        log,
        artifact: artifact.filter(|p| Path::new(p).is_file()),
    })
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn write_text(path: String, text: String) -> Result<(), String> {
    fs::write(&path, text).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn read_bytes(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn resolve_artifact(path: String) -> Result<Option<String>, String> {
    Ok(artifact_path(Path::new(&path))?.filter(|p| Path::new(p).is_file()))
}

#[tauri::command]
async fn build(path: String) -> Result<BuildResult, String> {
    tauri::async_runtime::spawn_blocking(move || build_sync(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn initial_file() -> Option<String> {
    std::env::args().skip(1).find(|a| !a.starts_with('-'))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_text,
            write_text,
            read_bytes,
            resolve_artifact,
            build,
            initial_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running Koine");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_glob() {
        assert!(matches_pattern("*.typ", "a.typ"));
        assert!(!matches_pattern("*.typ", "a.tex"));
        assert!(matches_pattern("Makefile", "Makefile"));
    }

    #[test]
    fn expands_placeholders() {
        let ctx = Ctx {
            file: "/p/a.typ".into(),
            name: "a.typ".into(),
            stem: "a".into(),
            dir: "/p".into(),
            out: "/p/.koine".into(),
        };
        assert_eq!(expand("{out}/{stem}.pdf", &ctx), "/p/.koine/a.pdf");
        assert_eq!(expand("{dir}/{name}", &ctx), "/p/a.typ");
    }

    #[test]
    fn builtin_profiles_parse() {
        for raw in BUILTIN_PROFILES {
            let profile: Profile = toml::from_str(raw).unwrap();
            assert!(!profile.cmd.is_empty());
            assert!(profile.artifact.is_some());
        }
    }

    #[test]
    fn project_config_overrides_builtin() {
        let dir = std::env::temp_dir().join(format!("koine-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("doc.typ");
        fs::write(&source, "= hi").unwrap();
        fs::write(
            dir.join("koine.toml"),
            "id = \"custom\"\ncmd = [\"true\"]\nartifact = \"{out}/{stem}.pdf\"\n",
        )
        .unwrap();
        let profile = load_profile(&source).unwrap();
        assert_eq!(profile.id, "custom");
        assert_eq!(profile.cmd, vec!["true"]);
        fs::remove_dir_all(&dir).unwrap();
    }
}
