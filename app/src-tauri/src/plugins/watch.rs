use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};
use tauri::Emitter;

use super::{dev_plugin_roots, reload};

const WATCH_INTERVAL: Duration = Duration::from_millis(700);

fn collect_fingerprint(dir: &Path, root: usize, out: &mut Vec<(String, u64, u128)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            collect_fingerprint(&path, root, out);
            continue;
        }
        let relative = path
            .strip_prefix(dir)
            .map(|value| value.to_string_lossy().into_owned())
            .unwrap_or_default();
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        out.push((format!("{root}:{relative}"), meta.len(), modified));
    }
}

fn fingerprint(dirs: &[PathBuf]) -> Vec<(String, u64, u128)> {
    let mut files = Vec::new();
    for (index, dir) in dirs.iter().enumerate() {
        collect_fingerprint(dir, index, &mut files);
    }
    files.sort();
    files
}

pub fn watch(app: tauri::AppHandle) {
    let mut dirs = dev_plugin_roots();
    if let Ok(user_dir) = crate::paths::plugins_dir() {
        dirs.push(user_dir);
    }
    dirs.sort();
    dirs.dedup();
    std::thread::spawn(move || {
        let mut last = fingerprint(&dirs);
        loop {
            std::thread::sleep(WATCH_INTERVAL);
            let current = fingerprint(&dirs);
            if current != last {
                last = current;
                reload();
                let _ = app.emit("plugins-changed", ());
            }
        }
    });
}
