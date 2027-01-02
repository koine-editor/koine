use super::*;
use std::path::Path;
use std::time::Duration;
use super::channel::*;
use super::install::*;
mod tests {
    use super::*;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn compares_versions() {
        assert!(version_greater("0.2.0", "0.1.0"));
        assert!(version_greater("0.10.0", "0.9.0"));
        assert!(version_greater("1.0.0", "1.0.0-beta.9"));
        assert!(version_greater("0.2.0-beta.2", "0.2.0-beta.1"));
        assert!(!version_greater("0.1.0", "0.1.0"));
        assert!(!version_greater("0.2.0-beta", "0.2.0"));
    }

    #[test]
    fn selects_release_channel() {
        let release = |tag: &str, prerelease: bool, manifest: bool| ReleaseEntry {
            tag_name: tag.into(),
            prerelease,
            draft: false,
            assets: if manifest {
                vec![ReleaseAssetLink {
                    name: "latest.json".into(),
                    browser_download_url: "https://example.com/latest.json".into(),
                }]
            } else {
                Vec::new()
            },
        };
        assert!(release_is_eligible(&release("v0.2.0", false, true), "stable"));
        assert!(!release_is_eligible(&release("v0.2.0", true, true), "stable"));
        assert!(release_is_eligible(&release("v0.2.0-beta", true, true), "unstable"));
        assert!(!release_is_eligible(&release("notes", true, true), "unstable"));
        assert!(!release_is_eligible(&release("v0.2.0", false, false), "stable"));
    }

    #[test]
    fn validates_manifest_packages() {
        let _guard = ENV_LOCK.lock().unwrap();
        let manifest = ChannelManifest {
            version: "0.2.0".into(),
            release_url: format!("{RELEASES_PAGE}/tag/v0.2.0"),
            notes: String::new(),
            packages: BTreeMap::from([(
                "deb-x86_64".into(),
                UpdateAsset {
                    url: format!("{RELEASES_DOWNLOAD_PREFIX}v0.2.0/Koine.deb"),
                    sha256: "a".repeat(64),
                    file: "Koine.deb".into(),
                    signature: None,
                },
            )]),
        };
        validate_channel_manifest(&manifest).unwrap();
        let mut bad = manifest.clone();
        bad.packages.get_mut("deb-x86_64").unwrap().url = "https://example.com/a.deb".into();
        assert!(validate_channel_manifest(&bad).is_err());
        let mut bad_hash = manifest.clone();
        bad_hash.packages.get_mut("deb-x86_64").unwrap().sha256 = "xyz".into();
        assert!(validate_channel_manifest(&bad_hash).is_err());
    }

    #[test]
    fn finds_arch_specific_package() {
        let manifest = ChannelManifest {
            version: "0.2.0".into(),
            release_url: String::new(),
            notes: String::new(),
            packages: BTreeMap::from([(
                format!("appimage-{}", std::env::consts::ARCH),
                UpdateAsset {
                    url: format!("{RELEASES_DOWNLOAD_PREFIX}v0.2.0/Koine.AppImage"),
                    sha256: "b".repeat(64),
                    file: "Koine.AppImage".into(),
                    signature: None,
                },
            )]),
        };
        assert!(select_package(&manifest, InstallKind::AppImage).is_some());
        assert!(select_package(&manifest, InstallKind::Deb).is_none());
    }

    #[test]
    fn sanitizes_package_names() {
        assert_eq!(safe_filename("../../evil.deb"), "evil.deb");
        assert_eq!(safe_filename("Koine 0.2?.AppImage"), "Koine_0.2_.AppImage");
    }

    #[test]
    fn detects_bundle_paths() {
        let bundle = app_bundle_from_executable(Path::new(
            "/Applications/Koine.app/Contents/MacOS/koine",
        ));
        assert_eq!(bundle.as_deref(), Some(Path::new("/Applications/Koine.app")));
        assert!(app_bundle_from_executable(Path::new("/tmp/koine")).is_none());
    }

    #[test]
    fn validates_mac_update_archive_paths() {
        use std::io::Write as _;
        let root = std::env::temp_dir().join(format!("koine-zip-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let good = root.join("good.zip");
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&good).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        writer
            .start_file("Koine.app/Contents/Info.plist", options)
            .unwrap();
        writer.write_all(b"plist").unwrap();
        writer.finish().unwrap();
        validate_update_archive(&good).unwrap();

        let bad = root.join("bad.zip");
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&bad).unwrap());
        writer.start_file("../escape", options).unwrap();
        writer.write_all(b"escape").unwrap();
        writer.finish().unwrap();
        assert!(validate_update_archive(&bad).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn serializes_kinds_and_blockers() {
        assert_eq!(
            serde_json::to_string(&InstallKind::ExeInstall).unwrap(),
            "\"exeinstall\""
        );
        assert_eq!(
            serde_json::to_string(&InstallBlocker::DevBuild).unwrap(),
            "\"dev-build\""
        );
    }

    #[test]
    fn checks_against_local_release_index() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::Arc;

        let _guard = ENV_LOCK.lock().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let base = format!("http://127.0.0.1:{port}");
        let manifest = serde_json::json!({
            "schema": 2,
            "channels": {
                "stable": {
                    "version": "99.0.0",
                    "release_url": format!("{RELEASES_PAGE}/tag/v99.0.0"),
                    "notes": "Test notes",
                    "packages": {
                        format!("appimage-{}", std::env::consts::ARCH): {
                            "url": format!("{base}/Koine.AppImage"),
                            "sha256": "c".repeat(64),
                            "file": "Koine.AppImage"
                        }
                    }
                },
                "unstable": null
            }
        });
        let index = serde_json::json!([{
            "tag_name": "v99.0.0",
            "prerelease": false,
            "draft": false,
            "assets": [{ "name": "latest.json", "browser_download_url": format!("{base}/latest.json") }]
        }]);
        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = stop.clone();
        let manifest_text = manifest.to_string();
        let index_text = index.to_string();
        let server = std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            while !stop_thread.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let mut buf = [0u8; 4096];
                        let _ = stream.read(&mut buf);
                        let request = String::from_utf8_lossy(&buf);
                        let body = if request.starts_with("GET /latest.json ") {
                            manifest_text.as_str()
                        } else if request.starts_with("GET /releases") {
                            index_text.as_str()
                        } else {
                            ""
                        };
                        let status = if body.is_empty() { "404 Not Found" } else { "200 OK" };
                        let response = format!(
                            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(response.as_bytes());
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });
        std::env::set_var("KOINE_UPDATE_INDEX_URL", format!("{base}/releases"));
        std::env::set_var("KOINE_UPDATE_PREFIX", format!("{base}/"));
        std::env::set_var("KOINE_PACKAGE_KIND", "appimage");
        let result = check_blocking("stable", "");
        std::env::remove_var("KOINE_UPDATE_INDEX_URL");
        std::env::remove_var("KOINE_UPDATE_PREFIX");
        std::env::remove_var("KOINE_PACKAGE_KIND");
        stop.store(true, Ordering::SeqCst);
        server.join().unwrap();
        let status = result.unwrap();
        assert_eq!(status.latest_version, "99.0.0");
        assert!(status.available);
        assert!(status.can_install);
        assert_eq!(status.package_kind, InstallKind::AppImage);
        assert_eq!(status.asset_name.as_deref(), Some("Koine.AppImage"));
    }
}
