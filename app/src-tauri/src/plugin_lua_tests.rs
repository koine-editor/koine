use std::sync::{Arc, Mutex};
use std::thread;
use super::*;
use crate::plugin_package::{parse_manifest_text, SettingValue};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

static AI_TEST_LOCK: Mutex<()> = Mutex::new(());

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
    table.set("watch_rebuild", true).unwrap();
    table.set("rerun", true).unwrap();
    let cleanup = lua.create_table().unwrap();
    cleanup.set(1, "{dir}/{stem}.aux").unwrap();
    cleanup.set(2, "{dir}/{stem}.log").unwrap();
    table.set("cleanup", cleanup).unwrap();
    let spec = parse_build_spec(Value::Table(table)).unwrap();
    assert!(spec.watch);
    assert!(spec.watch_rebuild);
    assert!(spec.rerun);
    assert_eq!(spec.previews.len(), 2);
    assert_eq!(spec.previews[0].kind, "html");
    assert_eq!(spec.previews[1].kind, "text");
    assert_eq!(spec.cleanup, vec!["{dir}/{stem}.aux", "{dir}/{stem}.log"]);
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

#[test]
fn official_tex_build_writes_pdf_beside_source_and_cleans_temp_files() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../koine-plugins/plugins/tex");
    if !root.is_dir() {
        return;
    }
    let manifest = parse_manifest_text(&fs::read_to_string(root.join("plugin.toml")).unwrap()).unwrap();
    let defaults: BTreeMap<String, SettingValue> = manifest
        .settings
        .iter()
        .map(|decl| (decl.key.clone(), decl.default_value()))
        .collect();
    let ctx = BuildCtx {
        file: "/tmp/doc.tex".into(),
        name: "doc.tex".into(),
        stem: "doc".into(),
        dir: "/tmp".into(),
        out: "/tmp/.koine".into(),
    };
    let runtime = PluginRuntime::load(&manifest, &root, defaults.clone()).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.artifact.as_deref(), Some("{dir}/{stem}.pdf"));
    assert!(spec.cmd.iter().any(|arg| arg == "{name}"));
    assert!(!spec.cmd.iter().any(|arg| arg.contains(".koine")));
    assert!(spec.cleanup.iter().any(|path| path == "{dir}/{stem}.aux"));
    assert!(!spec.cleanup.iter().any(|path| path.contains("synctex")));
    assert!(!spec.rerun);

    let sep = if cfg!(windows) { ";" } else { ":" };
    assert_eq!(
        spec.env_prepend.get("TEXINPUTS").map(String::as_str),
        Some(format!("{{macro_dir}}//{sep}").as_str())
    );
    assert!(spec.cmd.iter().any(|arg| arg == "-synctex=1"));
    assert!(spec.cmd.iter().any(|arg| arg == "-interaction=nonstopmode"));

    let mut custom = defaults.clone();
    custom.insert("custom_command".into(), SettingValue::Bool(true));
    custom.insert(
        "command".into(),
        SettingValue::Str("mytex -x {name}".into()),
    );
    custom.insert("inject_macro_path".into(), SettingValue::Bool(false));
    let runtime = PluginRuntime::load(&manifest, &root, custom).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd, vec!["mytex", "-x", "{name}"]);
    assert!(spec.rerun);
    assert!(spec.env_prepend.is_empty());

    let mut xelatex = defaults.clone();
    xelatex.insert("renderer".into(), SettingValue::Str("xelatex".into()));
    xelatex.insert("synctex".into(), SettingValue::Bool(false));
    xelatex.insert("shell_escape".into(), SettingValue::Bool(true));
    xelatex.insert("interaction".into(), SettingValue::Str("errorstopmode".into()));
    xelatex.insert("extra_args".into(), SettingValue::Str("-jobname=demo".into()));
    let runtime = PluginRuntime::load(&manifest, &root, xelatex).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd[0], "xelatex");
    assert!(!spec.cmd.iter().any(|arg| arg == "-synctex=1"));
    assert!(spec.cmd.iter().any(|arg| arg == "-shell-escape"));
    assert!(spec.cmd.iter().any(|arg| arg == "-interaction=errorstopmode"));
    assert!(spec.cmd.iter().any(|arg| arg == "-jobname=demo"));
    assert_eq!(spec.cmd.last().map(String::as_str), Some("{name}"));
    assert!(spec.rerun);

    let mut xelatex_path = defaults.clone();
    xelatex_path.insert("renderer".into(), SettingValue::Str("xelatex".into()));
    xelatex_path.insert(
        "xelatex_path".into(),
        SettingValue::Str("/opt/tex/bin/xelatex".into()),
    );
    xelatex_path.insert(
        "latexmk_path".into(),
        SettingValue::Str("/opt/tex/bin/latexmk".into()),
    );
    let runtime = PluginRuntime::load(&manifest, &root, xelatex_path).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd[0], "/opt/tex/bin/xelatex");
    assert_eq!(
        spec.env_prepend.get("PATH").map(String::as_str),
        Some("/opt/tex/bin:")
    );

    let mut lualatex = defaults.clone();
    lualatex.insert("renderer".into(), SettingValue::Str("lualatex".into()));
    let runtime = PluginRuntime::load(&manifest, &root, lualatex).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd[0], "lualatex");
    assert_eq!(spec.log.as_deref(), Some("{dir}/{stem}.log"));
    assert!(spec.rerun);

    let mut tectonic = defaults.clone();
    tectonic.insert("renderer".into(), SettingValue::Str("tectonic".into()));
    let runtime = PluginRuntime::load(&manifest, &root, tectonic).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd[0], "tectonic");
    assert!(spec.cmd.contains(&"--outdir".to_string()));
    assert!(!spec.cmd.iter().any(|arg| arg.contains("synctex")));
    assert!(spec.log.is_none());

    let mut keep = defaults;
    keep.insert("clean_temp".into(), SettingValue::Bool(false));
    let runtime = PluginRuntime::load(&manifest, &root, keep).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert!(spec.cleanup.is_empty());
}


#[test]
fn official_roff_build_uses_macro_folder_and_extra_package() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../koine-plugins/plugins/roff");
    if !root.is_dir() {
        return;
    }
    let manifest = parse_manifest_text(&fs::read_to_string(root.join("plugin.toml")).unwrap()).unwrap();
    let defaults: BTreeMap<String, SettingValue> = manifest
        .settings
        .iter()
        .map(|decl| (decl.key.clone(), decl.default_value()))
        .collect();
    let ctx = BuildCtx {
        file: "/tmp/doc.ms".into(),
        name: "doc.ms".into(),
        stem: "doc".into(),
        dir: "/tmp".into(),
        out: "/tmp/.koine".into(),
    };
    let runtime = PluginRuntime::load(&manifest, &root, defaults.clone()).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd[0], "groff");
    assert_eq!(spec.cmd[1], "-Tpdf");
    assert!(spec.cmd.contains(&"-M".to_string()));
    assert!(spec.cmd.contains(&"{macro_dir}".to_string()));
    assert!(spec.cmd.contains(&"-ms".to_string()));
    let mut custom = defaults;
    custom.insert("extra_macro".into(), SettingValue::Str("demo".into()));
    custom.insert(
        "groff_path".into(),
        SettingValue::Str("/opt/groff/bin/groff".into()),
    );
    let runtime = PluginRuntime::load(&manifest, &root, custom).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd[0], "/opt/groff/bin/groff");
    assert!(spec.cmd.contains(&"-mdemo".to_string()));
    assert_eq!(
        spec.env_prepend.get("PATH").map(String::as_str),
        Some("/opt/groff/bin:")
    );
}

#[test]
fn official_typst_and_asciidoc_use_configured_tool_paths() {
    let plugins = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../koine-plugins/plugins");
    if !plugins.is_dir() {
        return;
    }
    let ctx = BuildCtx {
        file: "/tmp/doc.typ".into(),
        name: "doc.typ".into(),
        stem: "doc".into(),
        dir: "/tmp".into(),
        out: "/tmp/.koine".into(),
    };
    let typst_root = plugins.join("typst");
    let manifest = parse_manifest_text(&fs::read_to_string(typst_root.join("plugin.toml")).unwrap()).unwrap();
    let mut settings: BTreeMap<String, SettingValue> = manifest
        .settings
        .iter()
        .map(|decl| (decl.key.clone(), decl.default_value()))
        .collect();
    settings.insert("typst_path".into(), SettingValue::Str("/opt/typst/bin/typst".into()));
    let runtime = PluginRuntime::load(&manifest, &typst_root, settings).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd[0], "/opt/typst/bin/typst");
    assert_eq!(spec.cmd[1], "watch");
    assert_eq!(
        spec.env_prepend.get("PATH").map(String::as_str),
        Some("/opt/typst/bin:")
    );

    let asciidoc_root = plugins.join("asciidoc");
    let manifest = parse_manifest_text(&fs::read_to_string(asciidoc_root.join("plugin.toml")).unwrap()).unwrap();
    let mut settings: BTreeMap<String, SettingValue> = manifest
        .settings
        .iter()
        .map(|decl| (decl.key.clone(), decl.default_value()))
        .collect();
    settings.insert(
        "asciidoctor_path".into(),
        SettingValue::Str("/opt/ruby/bin/asciidoctor-pdf".into()),
    );
    let runtime = PluginRuntime::load(&manifest, &asciidoc_root, settings).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd[0], "/opt/ruby/bin/asciidoctor-pdf");
    assert_eq!(
        spec.env_prepend.get("PATH").map(String::as_str),
        Some("/opt/ruby/bin:")
    );
}

#[test]
fn official_ai_plugin_loads_and_renders_panel() {
    let _guard = AI_TEST_LOCK.lock().unwrap();
    let _locale = crate::plugin_i18n::LOCALE_TEST_LOCK.lock().unwrap();
    crate::plugin_i18n::set_locale(Some("en"));
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../koine-plugins/plugins/ai");
    if !root.is_dir() {
        return;
    }
    let manifest =
        crate::plugin_package::parse_manifest_text(&fs::read_to_string(root.join("plugin.toml")).unwrap()).unwrap();
    let settings = manifest
        .settings
        .iter()
        .map(|decl| (decl.key.clone(), decl.default_value()))
        .collect();
    let data_root = std::env::temp_dir().join(format!("koine-ai-data-{}", std::process::id()));
    let _ = fs::remove_dir_all(&data_root);
    fs::create_dir_all(&data_root).unwrap();
    crate::plugin_host::set_data_root(Some(data_root.clone()));
    let runtime = PluginRuntime::load(&manifest, &root, settings).unwrap();
    let panels = runtime.panels();
    assert_eq!(panels.len(), 1);
    assert_eq!(panels[0].id, "chat");
    let blocks = runtime.render_panel("chat").unwrap();
    assert!(blocks.as_array().is_some_and(|items| !items.is_empty()));
    let rendered = blocks.to_string();
    assert!(rendered.contains("\"kind\":\"hero\""));
    assert!(rendered.contains("No API key yet"));
    assert!(rendered.contains("open_settings"));
    crate::plugin_i18n::set_locale(Some("zh-CN"));
    let localized = runtime.render_panel("chat").unwrap().to_string();
    assert!(localized.contains("\u{672a}\u{586b}\u{5199} API \u{5bc6}\u{94a5}"));
    crate::plugin_i18n::set_locale(Some("en"));
    let cleared = runtime
        .call_panel_command("chat", "clear", &serde_json::json!({}))
        .unwrap();
    assert_eq!(cleared["ok"], true);
    crate::plugin_host::set_data_root(None);
    let _ = fs::remove_dir_all(&data_root);
}

fn ai_test_runtime(stream: bool, port: u16) -> (PluginRuntime, std::path::PathBuf) {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../koine-plugins/plugins/ai");
    let manifest =
        crate::plugin_package::parse_manifest_text(&fs::read_to_string(root.join("plugin.toml")).unwrap()).unwrap();
    let mut settings: std::collections::BTreeMap<String, SettingValue> = manifest
        .settings
        .iter()
        .map(|decl| (decl.key.clone(), decl.default_value()))
        .collect();
    settings.insert("base_url".into(), SettingValue::Str(format!("http://127.0.0.1:{port}/v1")));
    settings.insert("model".into(), SettingValue::Str("test-model".into()));
    settings.insert("api_key".into(), SettingValue::Str("test-key".into()));
    settings.insert("stream".into(), SettingValue::Bool(stream));
    let data_root = std::env::temp_dir().join(format!(
        "koine-ai-test-{}-{stream}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&data_root);
    fs::create_dir_all(&data_root).unwrap();
    crate::plugin_host::set_data_root(Some(data_root.clone()));
    let runtime = PluginRuntime::load(&manifest, &root, settings).unwrap();
    (runtime, data_root)
}

fn ai_stub_server(streaming: bool) -> (Arc<tiny_http::Server>, u16, thread::JoinHandle<()>) {
    let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
    let port = server.server_addr().to_ip().unwrap().port();
    let handle = server.clone();
    let thread = thread::spawn(move || {
        while let Ok(request) = handle.recv() {
            let mut request = request;
            let mut body = String::new();
            let _ = request.as_reader().read_to_string(&mut body);
            let content = "Here is the edit.\n\n```koine-diff\n-old line\n+new line\n```";
            let response = if streaming {
                let payload = serde_json::json!({
                    "choices": [{ "delta": { "content": content } }]
                });
                format!("data: {}\n\ndata: [DONE]\n\n", serde_json::to_string(&payload).unwrap())
            } else {
                serde_json::json!({
                    "choices": [{ "message": { "content": content } }]
                })
                .to_string()
            };
            let header = tiny_http::Header::from_bytes(
                "Content-Type",
                if streaming { "text/event-stream" } else { "application/json" },
            )
            .unwrap();
            let _ = request.respond(tiny_http::Response::from_string(response).with_header(header));
        }
    });
    (server, port, thread)
}

#[test]
fn official_ai_plugin_proposes_and_applies_changes() {
    let _guard = AI_TEST_LOCK.lock().unwrap();
    let _locale = crate::plugin_i18n::LOCALE_TEST_LOCK.lock().unwrap();
    crate::plugin_i18n::set_locale(Some("en"));
    if !std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../koine-plugins/plugins/ai")
        .is_dir()
    {
        return;
    }
    for streaming in [false, true] {
        let (server, port, thread) = ai_stub_server(streaming);
        let (runtime, data_root) = ai_test_runtime(streaming, port);
        crate::plugin_host::set_document(crate::plugin_host::DocumentContext {
            path: Some("/tmp/ai-test.typ".into()),
            text: "alpha\nold line\nomega".into(),
            ..Default::default()
        });
        let sent = runtime
            .call_panel_command("chat", "send", &serde_json::json!({"text": "Please polish"}))
            .unwrap();
        assert_eq!(sent["ok"], true, "send failed: {sent}");
        let blocks = runtime.render_panel("chat").unwrap();
        assert!(blocks.to_string().contains("diff"));
        assert!(blocks.to_string().contains("\"chips\""));
        assert!(blocks.to_string().contains("\"multiline\":true"));
        assert_eq!(
            crate::plugin_host::document().unwrap().text,
            "alpha\nold line\nomega"
        );
        let applied = runtime
            .call_panel_command("chat", "apply_patch", &serde_json::json!({}))
            .unwrap();
        assert_eq!(applied["ok"], true, "apply failed: {applied}");
        assert_eq!(
            crate::plugin_host::document().unwrap().text,
            "alpha\nnew line\nomega"
        );
        let blocks = runtime.render_panel("chat").unwrap();
        assert!(!blocks.to_string().contains("\"kind\":\"diff\""));
        drop(runtime);
        crate::plugin_host::set_data_root(None);
        server.unblock();
        let _ = thread.join();
        let _ = fs::remove_dir_all(&data_root);
    }
}

#[test]
fn plugin_lua_translates_with_declared_language_pack() {
    let _guard = crate::plugin_i18n::LOCALE_TEST_LOCK.lock().unwrap();
    let root = std::env::temp_dir().join(format!("koine-i18n-lua-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("lang")).unwrap();
    let manifest = crate::plugin_package::parse_manifest_text(
        "plugin = { id = \"i18n-demo\", name = \"I18n Demo\", api = \"v1.0\", langs = [\"en\", \"zh-CN\"] }\n",
    )
    .unwrap();
    fs::write(root.join("main.lua"), "-- i18n demo\n").unwrap();
    fs::write(
        root.join("lang/zh-CN.toml"),
        "name = \"I18n Demo ZH\"\n\"Hello\" = \"\\u4f60\\u597d\"\n",
    )
    .unwrap();
    crate::plugin_i18n::set_locale(Some("zh-CN"));
    let runtime = PluginRuntime::load(&manifest, &root, Default::default()).unwrap();
    let value: String = runtime.lua.load("return T('Hello')").eval().unwrap();
    assert_eq!(value, "\u{4f60}\u{597d}");
    crate::plugin_i18n::set_locale(Some("en"));
    let _ = fs::remove_dir_all(&root);
}
