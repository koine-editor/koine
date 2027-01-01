use super::*;
use crate::plugin_package::write_package;
use std::sync::atomic::{AtomicU32, Ordering};

static NEXT_TMP: AtomicU32 = AtomicU32::new(0);


    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "koine-ui-themes-{}-{}-{}",
            tag,
            std::process::id(),
            NEXT_TMP.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn package_bytes(kind: &str, id: &str, entry: &str, css: &str, extra: &[(&str, &[u8])]) -> Vec<u8> {
        let section = if kind == "document" { "document" } else { "interface" };
        let manifest = format!(
            "schema = 1\nkind = \"{kind}\"\nid = \"{id}\"\nname = \"Test Theme\"\nversion = \"0.1.0\"\napi = \"v1.0\"\nlicense = \"BSD-2-Clause\"\n\n[{section}]\nentry = \"{entry}\"\n"
        );
        let mut files: Vec<(String, Vec<u8>)> = vec![
            (MANIFEST_FILE.to_string(), manifest.into_bytes()),
            (entry.to_string(), css.as_bytes().to_vec()),
        ];
        for (name, data) in extra {
            files.push(((*name).to_string(), data.to_vec()));
        }
        write_package(&files, None).unwrap()
    }

    #[test]
    fn validates_ids() {
        assert!(valid_id("nord-dark"));
        assert!(valid_id("a"));
        assert!(!valid_id(""));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id("a.css"));
        assert!(valid_manifest_id("carbon"));
        assert!(valid_manifest_id("latex-code"));
        assert!(!valid_manifest_id("Bad"));
        assert!(!valid_manifest_id("../x"));
    }

    #[test]
    fn imports_package_reads_inlined_assets_and_removes() {
        let root = temp_dir("roundtrip");
        let themes = root.join("themes");
        let css = "[data-ui-style=\"demo\"] { background: url(\"./assets/a.svg\"); }";
        let bytes = package_bytes("interface", "demo", "theme.css", css, &[("assets/a.svg", b"<svg/>")]);
        let source = root.join("demo.kns");
        fs::write(&source, &bytes).unwrap();
        let info = import_in(&themes, &source, "interface").unwrap();
        assert_eq!(info.id, "demo");
        assert_eq!(info.name, "Test Theme");
        let listed = list_in(&themes, "interface").unwrap();
        assert_eq!(listed, vec![info.clone()]);
        let read = read_in(&themes, "demo", "interface").unwrap();
        assert!(read.contains("data:image/svg+xml;base64,"), "{read}");
        assert!(!read.contains("./assets/a.svg"), "{read}");
        // Re-import replaces the package atomically.
        let bytes2 = package_bytes("interface", "demo", "theme.css", css, &[("assets/a.svg", b"<svg/>")]);
        fs::write(&source, &bytes2).unwrap();
        import_in(&themes, &source, "interface").unwrap();
        remove_in(&themes, "demo").unwrap();
        assert!(list_in(&themes, "interface").unwrap().is_empty());
        assert!(read_in(&themes, "demo", "interface").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_wrong_kind_and_unsafe_packages() {
        let root = temp_dir("reject");
        let themes = root.join("themes");
        let document = package_bytes("document", "doc", "theme.css", "body {}", &[]);
        let source = root.join("doc.kns");
        fs::write(&source, &document).unwrap();
        let err = import_in(&themes, &source, "interface").unwrap_err();
        assert!(err.contains("document theme"), "{err}");
        let language = package_bytes("language", "lang", "theme.css", "body {}", &[]);
        fs::write(&source, &language).unwrap();
        let err = import_in(&themes, &source, "interface").unwrap_err();
        assert!(err.contains("language plugin"), "{err}");
        let remote = package_bytes(
            "interface",
            "bad",
            "theme.css",
            "body { background: url(https://example.com/a.png); }",
            &[],
        );
        fs::write(&source, &remote).unwrap();
        let err = import_in(&themes, &source, "interface").unwrap_err();
        assert!(err.contains("remote"), "{err}");
        let missing = package_bytes(
            "interface",
            "missing",
            "theme.css",
            "body { background: url(\"./assets/none.svg\"); }",
            &[],
        );
        fs::write(&source, &missing).unwrap();
        let err = import_in(&themes, &source, "interface").unwrap_err();
        assert!(err.contains("missing asset"), "{err}");
        let mut files: Vec<(String, Vec<u8>)> = vec![(MANIFEST_FILE.to_string(), b"bad".to_vec())];
        files.push(("../evil".to_string(), b"x".to_vec()));
        let evil = write_package(&files, None).unwrap();
        fs::write(&source, &evil).unwrap();
        let err = import_in(&themes, &source, "interface").unwrap_err();
        assert!(err.contains("unsafe path"), "{err}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_css_themes_still_read() {
        let root = temp_dir("legacy");
        let themes = root.join("themes");
        fs::create_dir_all(&themes).unwrap();
        fs::write(themes.join("old.css"), "body { color: red; }").unwrap();
        let listed = list_in(&themes, "interface").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "old");
        assert_eq!(read_in(&themes, "old", "interface").unwrap(), "body { color: red; }");
        remove_in(&themes, "old").unwrap();
        assert!(list_in(&themes, "interface").unwrap().is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn imports_document_themes_and_rejects_wrong_axis() {
        let root = temp_dir("document");
        let themes = root.join("themes");
        let css = "[data-document-style=\"doc\"] { --doc-editor-bg: #112233; }";
        let bytes = package_bytes("document", "doc", "theme.css", css, &[]);
        let source = root.join("doc.kns");
        fs::write(&source, &bytes).unwrap();
        let info = import_in(&themes, &source, "document").unwrap();
        assert_eq!(info.id, "doc");
        list_in(&themes, "document").unwrap();
        assert!(read_in(&themes, "doc", "document").unwrap().contains("#112233"));
        list_in(&themes, "interface").unwrap().is_empty();
        let interface = package_bytes("interface", "ui", "theme.css", "body {}", &[]);
        fs::write(&source, &interface).unwrap();
        let err = import_in(&themes, &source, "document").unwrap_err();
        assert!(err.contains("interface theme"), "{err}");
        let err = import_in(&themes, &source, "interface").unwrap();
        assert_eq!(err.id, "ui");
        remove_in(&themes, "doc").unwrap();
        remove_in(&themes, "ui").unwrap();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn percent_decodes_asset_names() {
        assert_eq!(percent_decode("space%20name.svg").as_deref(), Some("space name.svg"));
        assert_eq!(percent_decode("plain.svg").as_deref(), Some("plain.svg"));
        assert!(percent_decode("bad%zz.svg").is_none());
    }
