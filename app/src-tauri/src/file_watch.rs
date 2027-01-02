use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Emitter;

type Fingerprint = Option<(u64, u128)>;

struct DocumentWatch {
    paths: HashSet<String>,
    baseline: HashMap<String, Fingerprint>,
}

fn state() -> &'static Mutex<DocumentWatch> {
    static STATE: OnceLock<Mutex<DocumentWatch>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(DocumentWatch {
            paths: HashSet::new(),
            baseline: HashMap::new(),
        })
    })
}

fn fingerprint(path: &str) -> Fingerprint {
    crate::watch::artifact_fingerprint(path)
}

pub(crate) fn note_file_read(path: &str) {
    if let Ok(mut guard) = state().lock() {
        guard.baseline.insert(path.to_string(), fingerprint(path));
    }
}

pub(crate) fn note_file_written(path: &str) {
    if let Ok(mut guard) = state().lock() {
        guard.baseline.insert(path.to_string(), fingerprint(path));
    }
}

#[tauri::command]
pub fn watch_documents(paths: Vec<String>) {
    let Ok(mut guard) = state().lock() else {
        return;
    };
    let wanted: HashSet<String> = paths
        .into_iter()
        .filter(|path| !path.trim().is_empty())
        .collect();
    let removed: Vec<String> = guard
        .baseline
        .keys()
        .filter(|path| !wanted.contains(*path))
        .cloned()
        .collect();
    for path in removed {
        guard.baseline.remove(&path);
    }
    guard.paths = wanted;
    let missing: Vec<String> = guard
        .paths
        .iter()
        .filter(|path| !guard.baseline.contains_key(*path))
        .cloned()
        .collect();
    for path in missing {
        let current = fingerprint(&path);
        guard.baseline.insert(path, current);
    }
}

#[derive(Clone, Serialize)]
struct DocumentChangedEvent {
    path: String,
}

fn collect_changes() -> Vec<String> {
    let Ok(mut guard) = state().lock() else {
        return Vec::new();
    };
    let paths: Vec<String> = guard.paths.iter().cloned().collect();
    let mut changed = Vec::new();
    for path in paths {
        let current = fingerprint(&path);
        match guard.baseline.get(&path) {
            Some(previous) => {
                if *previous != current {
                    guard.baseline.insert(path.clone(), current);
                    changed.push(path);
                }
            }
            None => {
                guard.baseline.insert(path, current);
            }
        }
    }
    changed
}

pub(crate) fn watch_documents_loop(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        for path in collect_changes() {
            let _ = app.emit("document-changed", DocumentChangedEvent { path });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn detects_external_changes_but_not_own_saves() {
        let path = std::env::temp_dir().join(format!("koine-file-watch-{}.txt", std::process::id()));
        let name = path.to_string_lossy().into_owned();
        fs::write(&path, "one").unwrap();
        note_file_read(&name);
        watch_documents(vec![name.clone()]);
        assert!(collect_changes().is_empty());
        fs::write(&path, "one two").unwrap();
        assert_eq!(collect_changes(), vec![name.clone()]);
        assert!(collect_changes().is_empty());
        fs::write(&path, "one two three").unwrap();
        note_file_written(&name);
        assert!(collect_changes().is_empty());
        watch_documents(Vec::new());
        let _ = fs::remove_file(&path);
    }
}
