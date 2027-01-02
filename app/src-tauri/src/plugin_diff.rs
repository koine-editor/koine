use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const FENCE_OPEN: &str = "```koine-diff";
const MAX_PATCHES: usize = 64;
const MAX_LINES: usize = 4000;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Patch {
    #[serde(default)]
    pub remove: Vec<String>,
    #[serde(default)]
    pub add: Vec<String>,
}

fn parse_patch_block(content: &str) -> Result<Patch, String> {
    let mut patch = Patch::default();
    let raw: Vec<&str> = content.lines().collect();
    let mut start = 0;
    let mut end = raw.len();
    while start < end && raw[start].trim().is_empty() {
        start += 1;
    }
    while end > start && raw[end - 1].trim().is_empty() {
        end -= 1;
    }
    let mut last_op: Option<char> = None;
    for line in &raw[start..end] {
        if line.trim().is_empty() {
            if patch.remove.len() + patch.add.len() >= MAX_LINES {
                return Err("koine-diff block has too many lines".into());
            }
            match last_op {
                Some('-') => patch.remove.push(String::new()),
                Some('+') => patch.add.push(String::new()),
                _ => {}
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix('-') {
            patch.remove.push(rest.to_string());
            last_op = Some('-');
        } else if let Some(rest) = line.strip_prefix('+') {
            patch.add.push(rest.to_string());
            last_op = Some('+');
        } else {
            return Err(format!("invalid koine-diff line: {line}"));
        }
        if patch.remove.len() + patch.add.len() > MAX_LINES {
            return Err("koine-diff block has too many lines".into());
        }
    }
    Ok(patch)
}

pub fn extract(model_text: &str) -> Result<Value, String> {
    let mut reply = model_text.trim_end().to_string();
    let mut patches = Vec::new();
    let mut remaining = model_text;
    let mut first = true;
    while let Some(start) = remaining.find(FENCE_OPEN) {
        let after_marker = &remaining[start + FENCE_OPEN.len()..];
        let content_start = after_marker
            .find('\n')
            .ok_or_else(|| "unclosed koine-diff fence".to_string())?;
        let content_and_rest = &after_marker[content_start + 1..];
        let end = content_and_rest
            .find("\n```")
            .or_else(|| content_and_rest.find("```"))
            .ok_or_else(|| "unclosed koine-diff fence".to_string())?;
        let content = &content_and_rest[..end];
        let patch = parse_patch_block(content)?;
        if !patch.remove.is_empty() || !patch.add.is_empty() {
            patches.push(patch);
        }
        if patches.len() > MAX_PATCHES {
            return Err("too many koine-diff blocks".into());
        }
        if first {
            reply = remaining[..start].trim_end().to_string();
            first = false;
        }
        let mut next = end + 3;
        if content_and_rest[next..].starts_with('\n') {
            next += 1;
        }
        remaining = &content_and_rest[next..];
    }
    Ok(json!({ "reply": reply, "patches": patches }))
}

fn line_matches(left: &str, right: &str, mode: u8) -> bool {
    match mode {
        0 => left == right,
        1 => left.trim_end() == right.trim_end(),
        _ => left.trim() == right.trim(),
    }
}

fn find_block(lines: &[String], needle: &[String]) -> Option<usize> {
    if needle.is_empty() || needle.len() > lines.len() {
        return None;
    }
    for mode in 0..3 {
        if let Some(index) = (0..=lines.len() - needle.len()).find(|&index| {
            lines[index..index + needle.len()]
                .iter()
                .zip(needle)
                .all(|(left, right)| line_matches(left, right, mode))
        }) {
            return Some(index);
        }
    }
    None
}

pub fn apply(document: &str, patches: &[Patch]) -> Result<String, String> {
    let crlf = document.contains("\r\n");
    let normalized = if crlf {
        document.replace("\r\n", "\n")
    } else {
        document.to_string()
    };
    let mut lines: Vec<String> = normalized.split('\n').map(str::to_string).collect();
    for patch in patches {
        if patch.remove.is_empty() {
            if patch.add.is_empty() {
                continue;
            }
            let mut text = lines.join("\n");
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            text.push_str(&patch.add.join("\n"));
            text.push('\n');
            lines = text.split('\n').map(str::to_string).collect();
            continue;
        }
        let Some(index) = find_block(&lines, &patch.remove) else {
            return Err("patch lines were not found verbatim in the current document".into());
        };
        lines.splice(index..index + patch.remove.len(), patch.add.clone());
    }
    let result = lines.join("\n");
    Ok(if crlf {
        result.replace('\n', "\r\n")
    } else {
        result
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_reply_and_patches() {
        let text = "Here is the edit.\n\n```koine-diff\n-old\n+new\n```\n";
        let value = extract(text).unwrap();
        assert_eq!(value["reply"], "Here is the edit.");
        let patches: Vec<Patch> = serde_json::from_value(value["patches"].clone()).unwrap();
        assert_eq!(
            patches,
            vec![Patch {
                remove: vec!["old".into()],
                add: vec!["new".into()]
            }]
        );
        assert!(extract("no changes").unwrap()["patches"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn applies_exact_contiguous_lines_atomically() {
        let document = "alpha\nbeta\ngamma\n";
        let patches = vec![
            Patch {
                remove: vec!["beta".into()],
                add: vec!["BETA".into(), "beta2".into()],
            },
            Patch {
                remove: vec![],
                add: vec!["delta".into()],
            },
        ];
        assert_eq!(
            apply(document, &patches).unwrap(),
            "alpha\nBETA\nbeta2\ngamma\ndelta\n"
        );
        let bad = vec![Patch {
            remove: vec!["missing".into()],
            add: vec!["x".into()],
        }];
        assert!(apply(document, &bad).is_err());
    }

    #[test]
    fn invalid_block_lines_are_rejected() {
        assert!(extract("```koine-diff\nnot a diff\n```").is_err());
        assert!(extract("```koine-diff\n-old").is_err());
    }

    #[test]
    fn keeps_blank_lines_and_normalizes_crlf() {
        let text = "```koine-diff\n-alpha\n-\n-beta\n+ALPHA\n+\n+BETA\n```\n";
        let value = extract(text).unwrap();
        let patches: Vec<Patch> = serde_json::from_value(value["patches"].clone()).unwrap();
        assert_eq!(patches[0].remove, vec!["alpha", "", "beta"]);
        assert_eq!(patches[0].add, vec!["ALPHA", "", "BETA"]);
        assert_eq!(
            apply("alpha\r\n\r\nbeta\r\n", &patches).unwrap(),
            "ALPHA\r\n\r\nBETA\r\n"
        );
    }

    #[test]
    fn tolerates_whitespace_and_unprefixed_blank_lines() {
        let text = "```koine-diff\n-old one\n\n-old two\n+new\n```";
        let value = extract(text).unwrap();
        let patches: Vec<Patch> = serde_json::from_value(value["patches"].clone()).unwrap();
        assert_eq!(
            apply("old one  \n   \n  old two\n", &patches).unwrap(),
            "new\n"
        );
        let indented = vec![Patch {
            remove: vec!["item".into()],
            add: vec!["ITEM".into()],
        }];
        assert_eq!(
            apply("head\n    item\n", &indented).unwrap(),
            "head\nITEM\n"
        );
    }
}
