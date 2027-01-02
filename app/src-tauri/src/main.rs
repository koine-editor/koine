#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod build;
mod build_preview;
mod build_run;
mod dev_bridge;
mod download_rules;
mod file_watch;
mod plugin_lua_diagnostics;
mod plugin_lua_symbols;
mod native_dialog;
mod paths;
mod plugin_diff;
mod plugin_host;
mod plugin_i18n;
mod plugin_lua;
mod plugin_lua_build;
mod plugin_lua_ext;
mod plugin_lua_insert;
mod plugin_lua_net;
mod plugin_package;
mod plugins;
mod synctex;
mod tools;
mod ui_themes;
mod update;
mod watch;

#[cfg(target_os = "linux")]
mod gtk4_dialogs;

use build::{active_build, artifact_path, build_sync, terminate_group, BuildResult, PreviewOutput};
use build_preview::resolved_previews;
use std::sync::atomic::Ordering;
use std::fs;
use std::path::Path;
use watch::{active_watch, watch_artifacts};

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    let text = fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))?;
    file_watch::note_file_read(&path);
    Ok(text)
}

#[tauri::command]
fn write_text(path: String, text: String) -> Result<(), String> {
    fs::write(&path, text).map_err(|e| format!("{path}: {e}"))?;
    file_watch::note_file_written(&path);
    Ok(())
}

#[tauri::command]
fn read_bytes(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn resolve_artifact(path: String, profile_id: Option<String>) -> Result<Option<String>, String> {
    Ok(artifact_path(Path::new(&path), profile_id.as_deref())?
        .filter(|p| Path::new(p).is_file()))
}

#[tauri::command]
fn resolve_previews(path: String, profile_id: Option<String>) -> Result<Vec<PreviewOutput>, String> {
    let outputs = resolved_previews(Path::new(&path), profile_id.as_deref())?;
    Ok(outputs
        .into_iter()
        .filter(|preview| Path::new(&preview.path).is_file())
        .collect())
}

#[tauri::command]
async fn build(
    app: tauri::AppHandle,
    path: String,
    timeout_secs: Option<u64>,
    profile_id: Option<String>,
) -> Result<BuildResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        build_sync(app, &path, timeout_secs, profile_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_build() {
    if let Ok(guard) = active_build().lock() {
        if let Some(active) = guard.as_ref() {
            active.cancel.store(true, Ordering::SeqCst);
            terminate_group(active.pid);
        }
    }
    if let Ok(guard) = active_watch().lock() {
        if let Some(watch) = guard.as_ref() {
            watch.cancel.store(true, Ordering::SeqCst);
            terminate_group(watch.pid);
        }
    }
}


#[tauri::command]
fn synctex_forward(
    file: String,
    line: u32,
    column: Option<u32>,
    pdf: String,
) -> Result<Option<synctex::SynctexPoint>, String> {
    synctex::synctex_forward(file, line, column, pdf)
}

#[tauri::command]
fn synctex_inverse(
    pdf: String,
    page: u32,
    x: f64,
    y: f64,
) -> Result<Option<synctex::SynctexLocation>, String> {
    synctex::synctex_inverse(pdf, page, x, y)
}

#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn app_quit(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("unsupported link".into());
    }
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let mut command = std::process::Command::new("explorer");
    command
        .arg(trimmed)
        .spawn()
        .map_err(|e| format!("failed to open link: {e}"))?;
    Ok(())
}

#[tauri::command]
fn initial_file() -> Option<String> {
    std::env::args().skip(1).find(|a| !a.starts_with('-'))
}

#[tauri::command]
fn native_titlebar_height() -> Option<f64> {
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("sw_vers")
            .arg("-productVersion")
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&output.stdout);
        let major = text.trim().split('.').next()?.parse::<u32>().ok()?;
        Some(if major >= 26 { 32.0 } else { 28.0 })
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

fn build_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "main",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Koine")
    .inner_size(1280.0, 820.0)
    .min_inner_size(720.0, 480.0);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(any(windows, target_os = "linux"))]
    let builder = builder.decorations(false);
    let _window = builder.build()?;
    #[cfg(target_os = "linux")]
    {
        _window.with_webview(|webview| {
            use gtk::prelude::WidgetExt;
            let view = webview.inner();
            view.connect_event(|_, event| {
                if event.event_type() == gtk::gdk::EventType::TouchpadPinch {
                    gtk::glib::Propagation::Stop
                } else {
                    gtk::glib::Propagation::Proceed
                }
            });
        })?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(dev_bridge::DevBridge::default())
        .setup(|app| {
            plugin_host::set_app(app.handle().clone());
            plugins::init();
            dev_bridge::start_if_enabled(app.handle().clone());
            build_main_window(&app.handle())?;
            plugins::watch(app.handle().clone());
            ui_themes::watch(app.handle().clone());
            watch_artifacts(app.handle().clone());
            file_watch::watch_documents_loop(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_text,
            write_text,
            read_bytes,
            resolve_artifact,
            build,
            cancel_build,
            initial_file,
            app_version,
            app_quit,
            open_url,
            dev_bridge::dev_bridge_status,
            dev_bridge::dev_bridge_set_developer_mode,
            dev_bridge::dev_bridge_enable,
            dev_bridge::dev_bridge_disable,
            dev_bridge::dev_bridge_revoke,
            dev_bridge::dev_bridge_respond,
            update::update_check,
            update::update_install,
            update::update_cancel,
            native_titlebar_height,
            native_dialog::dialog_native,
            watch::watch_artifact,
            watch::watch_previews,
            file_watch::watch_documents,
            resolve_previews,
            synctex_forward,
            synctex_inverse,
            ui_themes::ui_themes_list,
            ui_themes::ui_theme_read,
            ui_themes::ui_theme_import,
            ui_themes::ui_theme_remove,
            ui_themes::ui_themes_open_folder,
            ui_themes::document_themes_list,
            ui_themes::document_theme_read,
            ui_themes::document_theme_import,
            ui_themes::document_theme_remove,
            ui_themes::document_themes_open_folder,
            plugins::macros::plugin_macro_dir,
            plugins::macros::plugin_macro_open,
            plugins::macros::plugin_macro_import,
            plugins::plugins_list,
            plugins::plugin_import,
            plugins::plugin_export,
            plugins::plugin_set_enabled,
            plugins::plugin_uninstall,
            plugins::plugin_trust,
            plugins::trusted_keys,
            plugins::trusted_key_forget,
            plugins::trusted_key_rename,
            plugins::plugin_open_folder,
            plugins::plugin_set_setting,
            plugins::plugin_check_update,
            plugins::plugin_update,
            plugins::plugin_catalog,
            plugins::plugin_catalog_install,
            tools::probe_tools,
            plugins::plugin_format,
            plugins::plugin_symbols,
            plugins::plugin_insert_menu,
            plugins::plugin_insert_action,
            plugins::plugin_panels_list,
            plugins::plugin_panel_render,
            plugins::plugin_panel_command
        ])
        .run(tauri::generate_context!())
        .expect("error while running Koine");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build::{cleanup_temp, expand, load_profile, Ctx, Profile};

    #[test]
    fn expands_placeholders() {
        let ctx = Ctx {
            file: "/p/a.typ".into(),
            name: "a.typ".into(),
            stem: "a".into(),
            dir: "/p".into(),
            out: "/p/.koine".into(),
            macro_dir: String::new(),
        };
        assert_eq!(expand("{out}/{stem}.pdf", &ctx), "/p/.koine/a.pdf");
        assert_eq!(expand("{dir}/{name}", &ctx), "/p/a.typ");
        let mut with_macro = ctx;
        with_macro.macro_dir = "/cfg/koine/macros/tex".into();
        assert_eq!(
            expand("{macro_dir}//:", &with_macro),
            "/cfg/koine/macros/tex//:"
        );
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
        let profile = load_profile(&source, None).unwrap();
        assert_eq!(profile.id, "custom");
        assert_eq!(profile.cmd, vec!["true"]);
        assert!(load_profile(&source, Some("nope")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn cleanup_removes_temp_files_but_keeps_artifacts() {
        let dir = std::env::temp_dir().join(format!("koine-clean-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("doc.tex");
        let pdf = dir.join("doc.pdf");
        let aux = dir.join("doc.aux");
        let log = dir.join("doc.log");
        fs::write(&source, "hi").unwrap();
        fs::write(&pdf, "pdf").unwrap();
        fs::write(&aux, "aux").unwrap();
        fs::write(&log, "log").unwrap();
        let ctx = Ctx {
            file: source.to_string_lossy().to_string(),
            name: "doc.tex".into(),
            stem: "doc".into(),
            dir: dir.to_string_lossy().to_string(),
            out: dir.join(".koine").to_string_lossy().to_string(),
            macro_dir: String::new(),
        };
        let profile = Profile {
            id: "tex".into(),
            plugin_id: None,
            cmd: vec!["true".into()],
            artifact: Some("{dir}/{stem}.pdf".into()),
            stdout: None,
            log: Some("{dir}/{stem}.log".into()),
            watch: false,
            watch_rebuild: false,
            timeout_secs: 60,
            previews: Vec::new(),
            env_prepend: Default::default(),
            rerun: false,
            cleanup: vec![
                "{dir}/{stem}.aux".into(),
                "{dir}/{stem}.log".into(),
                "{dir}/{stem}.pdf".into(),
                "{dir}/../outside".into(),
            ],
        };
        cleanup_temp(&profile, &ctx);
        assert!(!aux.exists());
        assert!(!log.exists());
        assert!(pdf.exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
