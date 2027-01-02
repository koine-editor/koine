use super::*;
mod tests {
    use super::*;

    fn sample_manifest(api: &str) -> String {
        format!(
            "[plugin]\nid = \"demo\"\nname = \"Demo\"\nversion = \"0.1.0\"\napi = \"{api}\"\nextensions = [\"demo\"]\ncapabilities = [\"build\", \"settings.own\"]\n\n[[settings]]\nkey = \"renderer\"\nkind = \"select\"\nlabel = \"Renderer\"\noptions = [\"a\", \"b\"]\ndefault = \"a\"\n"
        )
    }

    #[test]
    fn checks_api_major_and_minor_compatibility() {
        assert!(check_api("demo", "v1.0").is_ok());
        assert!(check_api("demo", "v1.1").is_ok());
        assert!(check_api("demo", "v1.2").is_ok());
        assert!(check_api("demo", "v1.3").is_ok());
        assert!(check_api("demo", "v1.4").is_ok());
        assert!(check_api("demo", "v1.5").is_err());
        assert!(check_api("demo", "v2.0").is_err());
        assert!(check_api("demo", "1.0").is_err());
        assert_eq!(ApiVersion::host(), ApiVersion { major: 1, minor: 4 });
    }

    #[test]
    fn manifest_validates_and_rejects_bad_values() {
        let manifest = parse_manifest_text(&sample_manifest("v1.0")).unwrap();
        assert_eq!(manifest.plugin.id, "demo");
        assert_eq!(
            manifest.settings[0].default,
            Some(SettingValue::Str("a".into()))
        );
        assert!(parse_manifest_text(&sample_manifest("v1.1")).is_ok());
        assert!(parse_manifest_text(&sample_manifest("v1.2")).is_ok());
        assert!(parse_manifest_text(&sample_manifest("v1.5")).is_err());
        assert!(parse_manifest_text(&sample_manifest("v1.0").replace("build", "bogus")).is_err());
        assert!(parse_manifest_text(&sample_manifest("v1.0").replace("select", "slider")).is_err());
    }

    #[test]
    fn validates_related_file_rules() {
        let text = format!(
            "{}[[related]]\npattern = '\\\\(?:input|include)\\s*\\{{([^}}]+)\\}}'\nextension = \"tex\"\n",
            sample_manifest("v1.0")
        );
        let manifest = parse_manifest_text(&text).unwrap();
        assert_eq!(manifest.related.len(), 1);
        assert_eq!(manifest.related[0].target_group, 1);
        assert_eq!(manifest.related[0].extension.as_deref(), Some("tex"));
        let bad = format!("{}[[related]]\npattern = '('\n", sample_manifest("v1.0"));
        assert!(parse_manifest_text(&bad).is_err());
        let bad_group = format!(
            "{}[[related]]\npattern = '(x)'\ntarget_group = 0\n",
            sample_manifest("v1.0")
        );
        assert!(parse_manifest_text(&bad_group).is_err());
        let bad_ext = format!(
            "{}[[related]]\npattern = '(x)'\nextension = \"../tex\"\n",
            sample_manifest("v1.0")
        );
        assert!(parse_manifest_text(&bad_ext).is_err());
    }

    #[test]
    fn signed_package_roundtrip_and_tamper_detection() {
        let signing = ed25519_dalek::SigningKey::from_bytes(&[7u8; 32]);
        let public = signing.verifying_key().to_bytes();
        let files = vec![
            (MANIFEST_FILE.to_string(), sample_manifest("v1.0").into_bytes()),
            ("main.lua".to_string(), b"koine.log.info('hi')".to_vec()),
        ];
        let digest = payload_digest(&files);
        use ed25519_dalek::Signer as _;
        let signature = signing.sign(&digest);
        let info = SignatureInfo {
            algorithm: "ed25519".into(),
            key_id: key_id_for(&public),
            public_key: base64::engine::general_purpose::STANDARD.encode(public),
            signature: base64::engine::general_purpose::STANDARD.encode(signature.to_bytes()),
            signed_at: "2026-01-01".into(),
        };
        let bytes = write_package(&files, Some(&info)).unwrap();
        let parsed = read_package(&bytes).unwrap();
        assert_eq!(parsed.signature.as_ref(), Some(&info));
        assert_eq!(parsed.manifest.plugin.id, "demo");

        let mut tampered = files.clone();
        tampered[1].1 = b"evil()".to_vec();
        let bytes = write_package(&tampered, Some(&info)).unwrap();
        assert!(read_package(&bytes).is_err());

        let unsigned = write_package(&files, None).unwrap();
        let parsed = read_package(&unsigned).unwrap();
        assert!(parsed.signature.is_none());
    }

    #[test]
    fn rejects_unsafe_paths_and_missing_entry() {
        let files = vec![(MANIFEST_FILE.to_string(), sample_manifest("v1.0").into_bytes())];
        let bytes = write_package(&files, None).unwrap();
        assert!(read_package(&bytes).unwrap_err().contains("entry file"));
        assert!(!validate_relative_path("../plugin.toml"));
        assert!(!validate_relative_path("a\\b"));
        assert!(!validate_relative_path("/abs"));
        assert!(validate_relative_path("lua/helper.lua"));
    }

    #[test]
    fn update_urls_require_https_or_loopback() {
        assert!(validate_update_url("https://example.com/latest.json").is_ok());
        assert!(validate_update_url("http://127.0.0.1:8765/latest.json").is_ok());
        assert!(validate_update_url("http://example.com/latest.json").is_err());
        assert!(validate_update_url("file:///tmp/latest.json").is_err());
    }



    #[test]
    fn syntax_rules_parse_and_validate() {
        let dir = std::env::temp_dir().join(format!("koine-syntax-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("syntax.toml"),
            "word_chars = '@'\nline_comment = \"%\"\n\n[[rules]]\npattern = '^#[A-Za-z]+'\ntoken = \"keyword\"\nsol = true\n\n[[newline]]\npattern = 'item'\ninsert = 'item '\n\n[[indent]]\npattern = '^[ \\t]*%+'\n\n[[environment]]\nbegin = 'B([a-z]+)'\nend = 'E([a-z]+)'\nend_prefix = 'E'\n\n[[pair]]\nopen = \"{\"\nclose = \"}\"\n",
        )
        .unwrap();
        let manifest = parse_manifest_text(
            "[plugin]\nid = \"demo\"\nname = \"Demo\"\napi = \"v1.0\"\n[syntax]\nfile = \"syntax.toml\"\ncompletion_trigger = \"#\"\n",
        )
        .unwrap();
        let syntax = load_syntax(&dir, &manifest).unwrap();
        assert_eq!(syntax.rules.len(), 1);
        assert_eq!(syntax.newline.len(), 1);
        assert_eq!(syntax.newline[0].insert, "item ");
        assert_eq!(syntax.indent.len(), 1);
        assert_eq!(syntax.environment.len(), 1);
        assert_eq!(syntax.environment[0].end_prefix.as_deref(), Some("E"));
        assert_eq!(syntax.pair.len(), 1);
        assert_eq!(syntax.pair[0].open, "{");
        assert_eq!(syntax.word_chars.as_deref(), Some("@"));
        assert_eq!(syntax.line_comment.as_deref(), Some("%"));
        assert_eq!(syntax.completion_trigger.as_deref(), Some("#"));
        fs::write(
            dir.join("syntax.toml"),
            "[[rules]]\npattern = '('\ntoken = \"keyword\"\n",
        )
        .unwrap();
        assert!(load_syntax(&dir, &manifest).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn official_plugins_syntax_files_validate() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../plugins/plugins");
        if !root.is_dir() {
            return;
        }
        for entry in fs::read_dir(&root).unwrap().flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let manifest_text = fs::read_to_string(dir.join(MANIFEST_FILE)).unwrap();
            let manifest = parse_manifest_text(&manifest_text).unwrap();
            let syntax = load_syntax(&dir, &manifest).unwrap();
            if manifest.plugin.capabilities.iter().any(|cap| cap == "language") {
                assert!(!syntax.rules.is_empty(), "{} should define syntax rules", dir.display());
            }
            assert!(load_completions(&dir, &manifest).is_ok());
            assert!(load_icon(&dir, &manifest).is_ok());
        }
    }
}
