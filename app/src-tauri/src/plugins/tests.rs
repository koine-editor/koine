use super::*;
use super::commands::*;
use super::updates::*;
mod tests {
    use super::*;

    #[test]
    fn compares_versions_numerically() {
        assert!(version_gt("0.1.1", "0.1.0"));
        assert!(version_gt("0.2.0", "0.1.9"));
        assert!(version_gt("1.0.0", "0.9.9"));
        assert!(!version_gt("0.1.0", "0.1.0"));
        assert!(!version_gt("0.1.0", "0.1.1"));
    }

    static TEST_ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn dev_plugins_override_installed_copies_with_the_same_id() {
        let _env = TEST_ENV_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!(
            "koine-plugin-precedence-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&root);
        let user_dir = root.join("config/koine/plugins/precedence");
        let dev_dir = root.join("dev/precedence");
        for (dir, version, name) in [
            (&user_dir, "1.0.0", "Installed"),
            (&dev_dir, "2.0.0", "Checkout"),
        ] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("main.lua"), "-- test\n").unwrap();
            fs::write(
                dir.join("plugin.toml"),
                format!(
                    "[plugin]\nid = \"precedence\"\nname = \"{name}\"\nversion = \"{version}\"\napi = \"v1.0\"\nentry = \"main.lua\"\n"
                ),
            )
            .unwrap();
        }
        let previous_config = std::env::var_os("XDG_CONFIG_HOME");
        let previous_plugins = std::env::var_os("KOINE_PLUGINS_DIR");
        std::env::set_var("XDG_CONFIG_HOME", root.join("config"));
        std::env::set_var("KOINE_PLUGINS_DIR", root.join("dev"));
        let entries = load_entries();
        let entry = entries
            .iter()
            .find(|entry| entry.manifest.plugin.id == "precedence")
            .unwrap();
        assert_eq!(entry.source, "dev");
        assert_eq!(entry.manifest.plugin.version, "2.0.0");
        assert_eq!(entry.manifest.plugin.name, "Checkout");
        match previous_config {
            Some(value) => std::env::set_var("XDG_CONFIG_HOME", value),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
        match previous_plugins {
            Some(value) => std::env::set_var("KOINE_PLUGINS_DIR", value),
            None => std::env::remove_var("KOINE_PLUGINS_DIR"),
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn incompatible_api_manifest_stays_visible_with_error() {
        let _env = TEST_ENV_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!(
            "koine-plugin-incompatible-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&root);
        let dir = root.join("dev/future");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("main.lua"), "-- future\n").unwrap();
        fs::write(
            dir.join("plugin.toml"),
            "[plugin]\nid = \"future\"\nname = \"Future\"\nversion = \"1.0.0\"\napi = \"v9.0\"\nentry = \"main.lua\"\n",
        )
        .unwrap();
        let previous_config = std::env::var_os("XDG_CONFIG_HOME");
        let previous_plugins = std::env::var_os("KOINE_PLUGINS_DIR");
        std::env::set_var("XDG_CONFIG_HOME", root.join("config"));
        std::env::set_var("KOINE_PLUGINS_DIR", root.join("dev"));
        let entries = load_entries();
        let entry = entries
            .iter()
            .find(|entry| entry.manifest.plugin.id == "future")
            .unwrap();
        assert!(!entry.api_supported);
        assert!(!entry.enabled);
        assert!(!entry.loaded);
        assert_eq!(entry.manifest.plugin.name, "Future");
        assert_eq!(entry.manifest.plugin.version, "1.0.0");
        let error = entry.load_error.as_deref().unwrap();
        assert!(error.contains("requires API v9.0"));
        assert!(error.contains("provides v1.4"));
        match previous_config {
            Some(value) => std::env::set_var("XDG_CONFIG_HOME", value),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
        match previous_plugins {
            Some(value) => std::env::set_var("KOINE_PLUGINS_DIR", value),
            None => std::env::remove_var("KOINE_PLUGINS_DIR"),
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn install_trust_export_and_uninstall_signed_package() {
        let _env = TEST_ENV_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!(
            "koine-plugin-install-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let previous = std::env::var_os("XDG_CONFIG_HOME");
        std::env::set_var("XDG_CONFIG_HOME", &root);

        let bytes = fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/fixture.knx"),
        )
        .unwrap();
        let id = install_package_bytes(&bytes).unwrap();
        assert_eq!(id, "fixture");
        let info = find_info("fixture").unwrap();
        assert_eq!(info.signature, "unknown");
        assert!(!info.trusted);
        assert_eq!(info.settings.len(), 4);
        assert_eq!(info.settings[0].kind, "range");
        assert_eq!(info.settings[0].value, SettingValue::Int(3));
        assert_eq!(info.settings[1].value, SettingValue::Bool(true));
        assert_eq!(info.settings[2].value, SettingValue::Str("hello".into()));
        assert_eq!(info.settings[3].value, SettingValue::Str("a".into()));

        // Signer continuity: an unsigned replacement of the same id is rejected.
        let parsed = read_package(&bytes).unwrap();
        let unsigned = write_package(&parsed.files, None).unwrap();
        assert!(install_package_bytes(&unsigned).is_err());

        let trusted = plugin_trust("fixture".into()).unwrap();
        assert_eq!(trusted.signature, "verified");
        assert!(trusted.trusted);
        assert!(trusted.key_id.is_some());

        // Settings persist outside the plugin directory and hot-update the runtime.
        let updated =
            plugin_set_setting("fixture".into(), "scale".into(), serde_json::json!(7)).unwrap();
        assert_eq!(updated.settings[0].value, SettingValue::Int(7));
        assert!(
            plugin_set_setting("fixture".into(), "scale".into(), serde_json::json!(99)).is_err()
        );

        // Export keeps a still-valid signature, drops it after the payload changes.
        let kept_path = root.join("kept.knx");
        let kept = plugin_export(
            "fixture".into(),
            kept_path.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert_eq!(kept.signature, "kept");
        assert!(read_package(&fs::read(&kept_path).unwrap())
            .unwrap()
            .signature
            .is_some());

        let plugin_dir = paths::plugins_dir().unwrap().join("fixture");
        fs::write(plugin_dir.join("main.lua"), b"koine.log.info('changed')").unwrap();
        let dropped_path = root.join("dropped.knx");
        let dropped = plugin_export(
            "fixture".into(),
            dropped_path.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert_eq!(dropped.signature, "dropped");
        assert!(read_package(&fs::read(&dropped_path).unwrap())
            .unwrap()
            .signature
            .is_none());

        plugin_uninstall("fixture".into()).unwrap();
        assert!(find_info("fixture").is_err());

        match previous {
            Some(value) => std::env::set_var("XDG_CONFIG_HOME", value),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn updates_from_local_manifest_and_preserves_settings() {
        use sha2::{Digest, Sha256};
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::Arc;

        let _env = TEST_ENV_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!(
            "koine-plugin-update-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let previous = std::env::var_os("XDG_CONFIG_HOME");
        std::env::set_var("XDG_CONFIG_HOME", &root);

        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures");
        let old_bytes = fs::read(fixtures.join("updatable-1.0.0.knx")).unwrap();
        let new_bytes = fs::read(fixtures.join("updatable-1.1.0.knx")).unwrap();
        install_package_bytes(&old_bytes).unwrap();
        let initial = find_info("updatable").unwrap();
        assert_eq!(initial.version, "1.0.0");
        plugin_set_setting("updatable".into(), "note".into(), serde_json::json!("keep me"))
            .unwrap();

        let sha = crate::plugin_package::hex(&Sha256::digest(&new_bytes));
        let latest = format!(
            r#"{{"schema":1,"plugins":[{{"id":"updatable","name":"Updatable","version":"1.1.0","api":"v1.0","file":"updatable-1.1.0.knx","sha256":"{sha}","url":"http://127.0.0.1:45731/updatable-1.1.0.knx","notes":"Test notes"}}]}}"#
        );
        let listener = TcpListener::bind("127.0.0.1:45731").unwrap();
        let shared = Arc::new((latest, new_bytes));
        let server = shared.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else {
                    break;
                };
                let mut buf = [0u8; 4096];
                let count = stream.read(&mut buf).unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..count]);
                let path = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/");
                let body = if path == "/latest.json" {
                    server.0.clone().into_bytes()
                } else if path == "/updatable-1.1.0.knx" {
                    server.1.clone()
                } else {
                    b"not found".to_vec()
                };
                let status = if path.starts_with('/') && body != b"not found" {
                    "200 OK"
                } else {
                    "404 Not Found"
                };
                let header = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&body);
            }
        });

        let update = check_update_blocking("updatable", "").unwrap().unwrap();
        assert_eq!(update.version, "1.1.0");
        assert_eq!(update.notes, "Test notes");
        let updated = update_blocking("updatable", "").unwrap();
        assert_eq!(updated.version, "1.1.0");
        assert_eq!(
            updated.settings[0].value,
            SettingValue::Str("keep me".into())
        );
        assert_eq!(updated.signature, "unknown");
        plugin_uninstall("updatable".into()).unwrap();

        match previous {
            Some(value) => std::env::set_var("XDG_CONFIG_HOME", value),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn macro_import_copies_accepted_files_into_plugin_directory() {
        let _env = TEST_ENV_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!(
            "koine-plugin-macros-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let previous = std::env::var_os("XDG_CONFIG_HOME");
        std::env::set_var("XDG_CONFIG_HOME", &root);
        let source = root.join("sample.sty");
        fs::write(&source, b"% demo macro\n").unwrap();
        let copied = super::macros::plugin_macro_import(
            "tex".into(),
            vec!["sty".into()],
            vec![source.to_string_lossy().into_owned()],
        )
        .unwrap();
        assert_eq!(copied, vec!["sample.sty".to_string()]);
        let target = paths::plugin_macros_dir("tex").unwrap().join("sample.sty");
        assert_eq!(fs::read(&target).unwrap(), b"% demo macro\n");
        let bad = root.join("other.txt");
        fs::write(&bad, b"nope").unwrap();
        assert!(super::macros::plugin_macro_import(
            "tex".into(),
            vec!["sty".into()],
            vec![bad.to_string_lossy().into_owned()],
        )
        .is_err());
        match previous {
            Some(value) => std::env::set_var("XDG_CONFIG_HOME", value),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn http_read_applies_download_proxy_rules() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let base = format!("http://127.0.0.1:{port}");
        let original = format!("{base}/original");
        let proxied = format!("{base}/proxied");
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let count = stream.read(&mut buf).unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..count]);
            let body = if request.starts_with("GET /proxied ") {
                "proxy ok"
            } else {
                "original"
            };
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(response.as_bytes());
        });
        let rules = format!("{original} => {proxied}");
        let bytes = http_read(&original, 1024, &rules).unwrap();
        assert_eq!(bytes, b"proxy ok");
        server.join().unwrap();
        assert!(http_read(&original, 1024, "https:// => http://proxy.example/").is_err());
    }
}
