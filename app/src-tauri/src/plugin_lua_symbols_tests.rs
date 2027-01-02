use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

use crate::plugin_lua::PluginRuntime;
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

#[test]
fn official_plugins_declare_symbol_catalogs() {
    for id in ["tex", "typst", "roff", "man", "asciidoc", "qmd", "bibtex"] {
        let Some(runtime) = load_official(id) else {
            return;
        };
        assert!(runtime.has_symbols(), "{id} should declare symbols");
        let menu = runtime
            .call_symbols()
            .unwrap()
            .unwrap_or_else(|| panic!("{id} should return a symbol menu"));
        assert_eq!(menu.groups.len(), 7, "{id}");
        let mut ids = HashSet::new();
        let mut total = 0;
        for group in &menu.groups {
            assert!(!group.id.is_empty());
            assert!(!group.label.trim().is_empty());
            assert!(!group.items.is_empty());
            for item in &group.items {
                total += 1;
                assert!(ids.insert(item.id.clone()), "{id} duplicate {}", item.id);
                assert!(!item.label.is_empty());
                assert!(!item.insert.is_empty());
            }
        }
        assert_eq!(total, 365, "{id}");
        if id == "typst" {
            let alpha = menu.groups[0]
                .items
                .iter()
                .find(|item| item.id == "greek.alpha")
                .unwrap();
            assert_eq!(alpha.insert, "#sym.alpha ");
            assert_eq!(alpha.label, "\u{3b1}");
        }
        if id == "roff" {
            let alpha = menu.groups[0]
                .items
                .iter()
                .find(|item| item.id == "greek.alpha")
                .unwrap();
            assert_eq!(alpha.insert, "\\[u03B1]");
        }
        if id == "qmd" {
            let alpha = menu.groups[0]
                .items
                .iter()
                .find(|item| item.id == "greek.alpha")
                .unwrap();
            assert_eq!(alpha.insert, "$\\alpha $");
        }
    }
}

#[test]
fn symbol_group_labels_follow_plugin_language_pack() {
    let _guard = crate::plugin_i18n::LOCALE_TEST_LOCK.lock().unwrap();
    crate::plugin_i18n::set_locale(Some("zh-CN"));
    let Some(runtime) = load_official("tex") else {
        crate::plugin_i18n::set_locale(Some("en"));
        return;
    };
    let menu = runtime.call_symbols().unwrap().unwrap();
    assert_eq!(menu.groups[0].label, "\u{5e0c}\u{814a}\u{5b57}\u{6bcd}");
    crate::plugin_i18n::set_locale(Some("en"));
}

#[test]
fn bundled_modules_are_cached_and_confined_to_the_plugin() {
    let root = std::env::temp_dir().join(format!("koine-module-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    fs::write(root.join("helper.lua"), "return { value = \"ok\" }\n").unwrap();
    fs::write(
        root.join("main.lua"),
        r#"
local helper = koine.require("helper")
assert(helper == koine.require("helper"))
koine.language.define({
  symbols = function()
    return {
      groups = {
        { id = "g", label = "G", items = {
          { id = "x", label = "X", insert = helper.value },
        } },
      },
    }
  end,
})
"#,
    )
    .unwrap();
    let manifest = parse_manifest_text(
        "plugin = { id = \"module-demo\", name = \"Module\", api = \"v1.3\", capabilities = [\"language\"] }\n",
    )
    .unwrap();
    let runtime = PluginRuntime::load(&manifest, &root, Default::default()).unwrap();
    let menu = runtime.call_symbols().unwrap().unwrap();
    assert_eq!(menu.groups[0].items[0].insert, "ok");

    fs::write(root.join("main.lua"), "koine.require(\"../helper\")\n").unwrap();
    let error = PluginRuntime::load(&manifest, &root, Default::default()).err().unwrap();
    assert!(error.contains("invalid module name"), "{error}");
    fs::write(root.join("main.lua"), "koine.require(\"missing\")\n").unwrap();
    let error = PluginRuntime::load(&manifest, &root, Default::default()).err().unwrap();
    assert!(error.contains("cannot load module"), "{error}");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn invalid_symbol_declarations_are_rejected() {
    let root = std::env::temp_dir().join(format!("koine-symbol-bad-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let manifest = parse_manifest_text(
        "plugin = { id = \"symbol-bad\", name = \"Bad\", api = \"v1.3\", capabilities = [\"language\"] }\n",
    )
    .unwrap();
    let cases = [
        (
            r#"groups = { { id = "g", label = "G", items = {
                { id = "a", label = "A", insert = "x" },
                { id = "a", label = "B", insert = "y" } } } }"#,
            "duplicate item id",
        ),
        (
            r#"groups = { { id = "g", label = "G", items = {
                { id = "a", label = "A" } } } }"#,
            "must declare 'insert'",
        ),
        (
            r#"groups = { { id = "g", label = "G", items = {
                { id = "a", label = "A", insert = "" } } } }"#,
            "must declare 'insert'",
        ),
        (
            r#"groups = { { id = "g", label = "G", items = {
                { id = "a", label = "A", insert = "x", template = "yes" } } } }"#,
            "template must be a boolean",
        ),
    ];
    for (fields, expected) in cases {
        fs::write(
            root.join("main.lua"),
            format!("koine.language.define({{ symbols = function() return {{ {fields} }} end }})\n"),
        )
        .unwrap();
        let runtime = PluginRuntime::load(&manifest, &root, Default::default()).unwrap();
        let error = runtime
            .call_symbols()
            .expect_err("invalid symbol menu should be rejected");
        assert!(error.contains(expected), "{error}");
    }
    let _ = fs::remove_dir_all(&root);
}
