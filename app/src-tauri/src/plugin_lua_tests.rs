use super::*;
use super::*;

#[test]
fn splits_shell_commands() {
    assert_eq!(
        shell_split("typst compile --root \"/tmp/my dir\" {file}").unwrap(),
        vec!["typst", "compile", "--root", "/tmp/my dir", "{file}"]
    );
    assert_eq!(
        shell_split("groff -Tpdf -Kutf8 -ms doc.ms").unwrap(),
        vec!["groff", "-Tpdf", "-Kutf8", "-ms", "doc.ms"]
    );
    assert!(shell_split("   ").is_err());
    assert!(shell_split("echo \"oops").is_err());
}

#[test]
fn parses_build_preview_specs() {
    let lua = Lua::new();
    let table = lua.create_table().unwrap();
    table.set("cmd", "mandoc -T html {file}").unwrap();
    table.set("artifact", "{out}/{stem}.html").unwrap();
    let previews = lua.create_table().unwrap();
    let html = lua.create_table().unwrap();
    html.set("kind", "html").unwrap();
    html.set("artifact", "{out}/{stem}.html").unwrap();
    let text = lua.create_table().unwrap();
    text.set("kind", "text").unwrap();
    text.set("artifact", "{out}/{stem}.txt").unwrap();
    text.set("cmd", "mandoc -T utf8 {file}").unwrap();
    text.set("stdout", "{out}/{stem}.txt").unwrap();
    previews.set(1, html).unwrap();
    previews.set(2, text).unwrap();
    table.set("previews", previews).unwrap();
    table.set("watch_rebuild", true).unwrap();
    let spec = parse_build_spec(Value::Table(table)).unwrap();
    assert!(spec.watch);
    assert!(spec.watch_rebuild);
    assert_eq!(spec.previews.len(), 2);
    assert_eq!(spec.previews[0].kind, "html");
    assert_eq!(spec.previews[1].kind, "text");
    assert_eq!(
        spec.previews[1].cmd.as_deref(),
        Some(&["mandoc".to_string(), "-T".to_string(), "utf8".to_string(), "{file}".to_string()][..])
    );
    let bad = lua.create_table().unwrap();
    bad.set("cmd", "true").unwrap();
    let list = lua.create_table().unwrap();
    let entry = lua.create_table().unwrap();
    entry.set("kind", "video").unwrap();
    entry.set("artifact", "out.mp4").unwrap();
    list.set(1, entry).unwrap();
    bad.set("previews", list).unwrap();
    assert!(parse_build_spec(Value::Table(bad)).unwrap_err().contains("unknown preview kind"));
}
