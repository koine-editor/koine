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
    for line in content.lines() {
        if line.trim().is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix('-') {
            patch.remove.push(rest.to_string());
        } else if let Some(rest) = line.strip_prefix('+') {
            patch.add.push(rest.to_string());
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

fn find_block(lines: &[String], needle: &[String]) -> Option<usize> {
    if needle.is_empty() || needle.len() > lines.len() {
        return None;
    }
    (0..=lines.len() - needle.len()).find(|&index| lines[index..index + needle.len()] == *needle)
}

pub fn apply(document: &str, patches: &[Patch]) -> Result<String, String> {
    let mut lines: Vec<String> = document.split('\n').map(str::to_string).collect();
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
    Ok(lines.join("\n"))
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
        assert_eq!(patches, vec![Patch { remove: vec!["old".into()], add: vec!["new".into()] }]);
        assert!(extract("no changes").unwrap()["patches"].as_array().unwrap().is_empty());
    }

    #[test]
    fn applies_exact_contiguous_lines_atomically() {
        let document = "alpha\nbeta\ngamma\n";
        let patches = vec![
            Patch { remove: vec!["beta".into()], add: vec!["BETA".into(), "beta2".into()] },
            Patch { remove: vec![], add: vec!["delta".into()] },
        ];
        assert_eq!(apply(document, &patches).unwrap(), "alpha\nBETA\nbeta2\ngamma\ndelta\n");
        let bad = vec![Patch { remove: vec!["missing".into()], add: vec!["x".into()] }];
        assert!(apply(document, &bad).is_err());
    }

    #[test]
    fn invalid_block_lines_are_rejected() {
        assert!(extract("```koine-diff\nnot a diff\n```").is_err());
        assert!(extract("```koine-diff\n-old").is_err());
    }
}
