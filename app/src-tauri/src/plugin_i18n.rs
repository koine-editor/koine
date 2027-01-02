use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

static ACTIVE_LOCALE: OnceLock<Mutex<String>> = OnceLock::new();
#[cfg(test)]
pub(crate) static LOCALE_TEST_LOCK: Mutex<()> = Mutex::new(());

fn locale_lock() -> &'static Mutex<String> {
    ACTIVE_LOCALE.get_or_init(|| Mutex::new("en".to_string()))
}

pub fn set_locale(locale: Option<&str>) {
    let Some(value) = locale.map(str::trim).filter(|value| !value.is_empty()) else {
        return;
    };
    if let Ok(mut guard) = locale_lock().lock() {
        guard.clear();
        guard.push_str(value);
    }
}

pub fn active_locale() -> String {
    locale_lock()
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_else(|_| "en".to_string())
}

pub fn valid_locale_tag(tag: &str) -> bool {
    let mut chars = tag.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_alphabetic()
        && tag.len() <= 20
        && chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

pub fn valid_langs(langs: &[String]) -> bool {
    langs.is_empty()
        || (langs.len() <= 32
            && langs.iter().all(|tag| valid_locale_tag(tag))
            && langs.iter().any(|tag| tag == "en"))
}

pub fn load_packs(
    plugin_dir: &Path,
    langs: &[String],
) -> BTreeMap<String, BTreeMap<String, String>> {
    let mut packs = BTreeMap::new();
    for lang in langs {
        if !valid_locale_tag(lang) {
            continue;
        }
        let path = plugin_dir.join("lang").join(format!("{lang}.toml"));
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(table) = text.parse::<toml::Table>() else {
            continue;
        };
        let mut entries = BTreeMap::new();
        for (key, value) in table {
            if let Some(text) = value.as_str() {
                entries.insert(key, text.to_string());
            }
        }
        packs.insert(lang.clone(), entries);
    }
    packs
}

pub fn lookup(packs: &BTreeMap<String, BTreeMap<String, String>>, source: &str) -> String {
    let locale = active_locale();
    let pack = packs
        .get(&locale)
        .or_else(|| packs.get("en"));
    pack.and_then(|entries| entries.get(source))
        .cloned()
        .unwrap_or_else(|| source.to_string())
}

pub fn lookup_reserved(
    packs: &BTreeMap<String, BTreeMap<String, String>>,
    key: &str,
    fallback: &str,
) -> String {
    let locale = active_locale();
    let pack = packs.get(&locale).or_else(|| packs.get("en"));
    pack.and_then(|entries| entries.get(key))
        .cloned()
        .unwrap_or_else(|| fallback.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_locale_declarations() {
        assert!(valid_langs(&[]));
        assert!(valid_langs(&["en".into(), "zh-CN".into()]));
        assert!(!valid_langs(&["zh-CN".into()]));
        assert!(!valid_langs(&["en".into(), "../zh".into()]));
    }

    #[test]
    fn loads_packs_and_falls_back_to_source() {
        let _guard = LOCALE_TEST_LOCK.lock().unwrap();
        let root = std::env::temp_dir().join(format!("koine-i18n-{}", std::process::id()));
        let lang_dir = root.join("lang");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&lang_dir).unwrap();
        fs::write(
            lang_dir.join("zh-CN.toml"),
            "name = \"Demo ZH\"\n\"Hello\" = \"\u{4f60}\u{597d}\"\n",
        )
        .unwrap();
        let langs = vec!["en".to_string(), "zh-CN".to_string()];
        let packs = load_packs(&root, &langs);
        set_locale(Some("zh-CN"));
        assert_eq!(lookup(&packs, "Hello"), "\u{4f60}\u{597d}");
        assert_eq!(lookup(&packs, "Missing"), "Missing");
        assert_eq!(lookup_reserved(&packs, "name", "Demo"), "Demo ZH");
        set_locale(Some("en"));
        assert_eq!(lookup(&packs, "Hello"), "Hello");
        assert_eq!(lookup_reserved(&packs, "name", "Demo"), "Demo");
        let _ = fs::remove_dir_all(&root);
    }
}
