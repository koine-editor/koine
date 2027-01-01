use super::*;
use crate::plugin_package::{parse_manifest_text, SettingValue};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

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

    let mut xelatex = defaults.clone();
    xelatex.insert("renderer".into(), SettingValue::Str("xelatex".into()));
    let runtime = PluginRuntime::load(&manifest, &root, xelatex).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert_eq!(spec.cmd[0], "xelatex");
    assert!(spec.rerun);

    let mut keep = defaults;
    keep.insert("clean_temp".into(), SettingValue::Bool(false));
    let runtime = PluginRuntime::load(&manifest, &root, keep).unwrap();
    let spec = runtime.call_build(&ctx).unwrap();
    assert!(spec.cleanup.is_empty());
}
