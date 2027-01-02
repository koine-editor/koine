use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use crate::plugin_lua::PluginRuntime;
use crate::plugin_lua_insert::InsertCtx;
use crate::plugin_package::{parse_manifest_text, SettingValue};

fn load_official(id: &str) -> Option<PluginRuntime> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../plugins/plugins")
        .join(id);
    if !root.is_dir() {
        return None;
    }
    let manifest = parse_manifest_text(&fs::read_to_string(root.join("plugin.toml")).unwrap()).unwrap();
    let settings: BTreeMap<String, SettingValue> = manifest
        .settings
        .iter()
        .map(|decl| (decl.key.clone(), decl.default_value()))
        .collect();
    Some(PluginRuntime::load(&manifest, &root, settings).unwrap())
}

#[test]
fn official_plugins_declare_and_resolve_insert_menus() {
    let ctx = InsertCtx::new(Some("/tmp/doc.tex"), Some(""));
    for id in ["tex", "typst", "roff", "man", "asciidoc", "qmd", "bibtex"] {
        let Some(runtime) = load_official(id) else {
            return;
        };
        assert!(runtime.has_insert(), "{id} should declare an insert hook");
        let menu = runtime
            .call_insert_menu(&ctx)
            .unwrap()
            .unwrap_or_else(|| panic!("{id} should return a menu"));
        assert!(!menu.groups.is_empty(), "{id} menu should not be empty");
        let mut total = 0;
        for group in &menu.groups {
            assert!(!group.label.trim().is_empty(), "{id} group label is empty");
            assert!(!group.items.is_empty(), "{id} group is empty");
            for item in &group.items {
                total += 1;
                assert!(!item.label.trim().is_empty(), "{id} item label is empty");
                let result = if let Some(picker) = &item.picker {
                    assert_eq!(picker.kind, "grid");
                    runtime
                        .call_insert_action(&ctx, &item.id, &serde_json::json!({"rows": 2, "cols": 3}))
                        .unwrap()
                } else {
                    runtime
                        .call_insert_action(&ctx, &item.id, &serde_json::Value::Null)
                        .unwrap()
                };
                assert!(
                    !result.trim().is_empty(),
                    "{id} item {} returned an empty template",
                    item.id
                );
                assert!(
                    result.contains("${1}"),
                    "{id} item {} template lacks a cursor placeholder: {result}",
                    item.id
                );
            }
        }
        assert!(total >= 2, "{id} should declare multiple insert items");
        if id == "tex" {
            let table = runtime
                .call_insert_action(&ctx, "table", &serde_json::json!({"rows": 2, "cols": 3}))
                .unwrap();
            assert!(table.contains("\\begin{tabular}{lll}"), "{table}");
            assert!(table.contains("&  &  \\\\"), "{table}");
        }
    }
}

#[test]
fn insert_menu_labels_follow_plugin_language_pack() {
    let _guard = crate::plugin_i18n::LOCALE_TEST_LOCK.lock().unwrap();
    crate::plugin_i18n::set_locale(Some("zh-CN"));
    let Some(runtime) = load_official("tex") else {
        crate::plugin_i18n::set_locale(Some("en"));
        return;
    };
    let menu = runtime
        .call_insert_menu(&InsertCtx::new(Some("/tmp/doc.tex"), Some("")))
        .unwrap()
        .unwrap();
    assert_eq!(menu.groups[0].label, "\u{7ae0}\u{8282}");
    let section = menu.groups[0]
        .items
        .iter()
        .find(|item| item.id == "section")
        .unwrap();
    assert_eq!(section.label, "\u{8282}");
    assert_eq!(section.hint.as_deref(), Some("\\section"));
    crate::plugin_i18n::set_locale(Some("en"));
}
