use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use mlua::{Lua, Value};

use super::*;
use crate::plugin_lua::{BuildCtx, PluginRuntime};
use crate::plugin_package::{parse_manifest_text, SettingValue};

fn load_official(id: &str) -> Option<PluginRuntime> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../plugins/plugins")
        .join(id);
    if !root.is_dir() {
        return None;
    }
    let manifest =
        parse_manifest_text(&fs::read_to_string(root.join("plugin.toml")).unwrap()).unwrap();
    let settings: BTreeMap<String, SettingValue> = manifest
        .settings
        .iter()
        .map(|decl| (decl.key.clone(), decl.default_value()))
        .collect();
    PluginRuntime::load(&manifest, &root, settings).ok()
}

fn ctx() -> BuildCtx {
    BuildCtx {
        file: "/tmp/main.tex".into(),
        name: "main.tex".into(),
        stem: "main".into(),
        dir: "/tmp".into(),
        out: "/tmp/.koine".into(),
    }
}

fn tex_log(text: &str) -> Option<Vec<Diagnostic>> {
    let runtime = load_official("tex")?;
    assert!(runtime.has_diagnostics());
    Some(runtime.call_diagnostics(text, &ctx()).unwrap())
}

#[test]
fn tex_parses_file_line_error() {
    let Some(items) = tex_log("./main.tex:12: LaTeX Error: Undefined control sequence.\n")
    else {
        return;
    };
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].severity, "error");
    assert_eq!(items[0].file.as_deref(), Some("./main.tex"));
    assert_eq!(items[0].line, Some(12));
    assert!(items[0].message.contains("Undefined control sequence"));
}

#[test]
fn tex_parses_bang_error_with_line_marker() {
    let Some(items) =
        tex_log("! LaTeX Error: File `nope.sty' not found.\n\nType X to quit.\nl.5 \\usepackage\n")
    else {
        return;
    };
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].severity, "error");
    assert_eq!(items[0].file.as_deref(), Some("main.tex"));
    assert_eq!(items[0].line, Some(5));
}

#[test]
fn tex_parses_warning_with_input_line() {
    let Some(items) = tex_log(
        "LaTeX Warning: Reference `sec:x' on page 1 undefined on input line 9.\n",
    ) else {
        return;
    };
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].severity, "warning");
    assert_eq!(items[0].line, Some(9));
}

#[test]
fn tex_parses_badbox_line_range() {
    let Some(items) = tex_log(
        "Overfull \\hbox (12.0pt too wide) in paragraph at lines 12--14\n",
    ) else {
        return;
    };
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].severity, "warning");
    assert_eq!(items[0].kind, "badbox");
    assert_eq!(items[0].line, Some(12));
    assert!(items[0].message.starts_with("Overfull"));
}

#[test]
fn tex_attributes_to_last_tex_context() {
    let Some(items) = tex_log(
        "(./chapters/intro.tex\nLaTeX Warning: Reference `x' undefined on input line 7.\n",
    ) else {
        return;
    };
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].file.as_deref(), Some("./chapters/intro.tex"));
    assert_eq!(items[0].line, Some(7));
}

#[test]
fn tex_parses_file_line_error_with_spaces_in_path() {
    let Some(items) = tex_log(
        "./Introduce Koine.tex:264: LaTeX Error: Command \\end{center} invalid in math mode.\n",
    ) else {
        return;
    };
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].severity, "error");
    assert_eq!(items[0].file.as_deref(), Some("./Introduce Koine.tex"));
    assert_eq!(items[0].line, Some(264));
    assert!(items[0].message.contains("invalid in math mode"));
}

#[test]
fn tex_detects_rerun_requests_without_package_header_false_positive() {
    let Some(runtime) = load_official("tex") else {
        return;
    };
    assert!(runtime.has_rerun());
    for text in [
        "Package hyperref Warning: Rerun to get /PageLabels entry.\n",
        "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.\n",
        "Package longtable Warning: Table widths have changed. Rerun LaTeX.\n",
        "LaTeX Warning: There were undefined references.\n",
    ] {
        assert!(runtime.call_rerun(text).unwrap(), "{text}");
    }
    for text in [
        "Package: rerunfilecheck 2025-06-21 v1.11 Rerun checks for auxiliary files (HO)\n",
        "Output written on doc.pdf (1 page).\n",
    ] {
        assert!(!runtime.call_rerun(text).unwrap(), "{text}");
    }
}

#[test]
fn typst_parses_error_location() {
    let Some(runtime) = load_official("typst") else {
        return;
    };
    assert!(runtime.has_diagnostics());
    let log = "error: unknown variable: foo\n  \u{250c}\u{2500} /tmp/doc.typ:3:5\n  \u{2502}\n";
    let items = runtime.call_diagnostics(log, &ctx()).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].severity, "error");
    assert_eq!(items[0].file.as_deref(), Some("/tmp/doc.typ"));
    assert_eq!(items[0].line, Some(3));
    assert_eq!(items[0].column, Some(5));
    assert!(items[0].message.contains("unknown variable"));
}

#[test]
fn plugins_without_build_hooks_report_no_diagnostics_or_rerun() {
    let root = std::env::temp_dir().join(format!("koine-diag-none-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    fs::write(
        root.join("main.lua"),
        "koine.language.define({ format = function() return nil end })\n",
    )
    .unwrap();
    let manifest = parse_manifest_text(
        "plugin = { id = \"diag-none\", name = \"None\", api = \"v1.3\", capabilities = [\"language\"] }\n",
    )
    .unwrap();
    let runtime = PluginRuntime::load(&manifest, &root, Default::default()).unwrap();
    assert!(!runtime.has_diagnostics());
    assert!(!runtime.has_rerun());
    assert!(runtime.call_diagnostics("x", &ctx()).unwrap().is_empty());
    assert!(!runtime.call_rerun("x").unwrap());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn diagnostic_results_are_validated_and_capped() {
    let lua = Lua::new();
    let table = lua.create_table().unwrap();
    let entry = lua.create_table().unwrap();
    entry.set("severity", "error").unwrap();
    entry.set("message", "boom").unwrap();
    table.set(1, entry).unwrap();
    let parsed = parse_diagnostics(Value::Table(table)).unwrap();
    assert_eq!(parsed[0].kind, "error");
    assert_eq!(parsed[0].raw, "boom");

    let bad = lua.create_table().unwrap();
    let entry = lua.create_table().unwrap();
    entry.set("severity", "fatal").unwrap();
    entry.set("message", "boom").unwrap();
    bad.set(1, entry).unwrap();
    assert!(parse_diagnostics(Value::Table(bad))
        .unwrap_err()
        .contains("must be error, warning or info"));

    assert!(parse_diagnostics(Value::String(lua.create_string("x").unwrap())).is_err());
    assert_eq!(log_prefix("short"), "short");
}
