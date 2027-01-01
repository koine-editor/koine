//! Download URL replacement rules for app updates and plugin downloads.
//!
//! Each non-empty line is `matcher => replacement`. A plain matcher replaces
//! its first literal occurrence; `/pattern/flags` uses a regular expression.
//! The original URL is validated before rewriting and the rewritten URL must
//! still use HTTPS or loopback HTTP.

use regex::{Regex, RegexBuilder};

enum Rule {
    Literal { from: String, to: String },
    Pattern {
        regex: Regex,
        replacement: String,
        global: bool,
    },
}

fn parse_rules(rules: &str) -> Result<Vec<Rule>, String> {
    let mut parsed = Vec::new();
    for (index, raw) in rules.lines().enumerate() {
        let number = index + 1;
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((matcher, replacement)) = line.split_once("=>") else {
            return Err(format!("Download proxy rule {number} is missing '=>'"));
        };
        let matcher = matcher.trim();
        let replacement = replacement.trim();
        if matcher.is_empty() || replacement.is_empty() {
            return Err(format!("Download proxy rule {number} has an empty side"));
        }
        if matcher.starts_with('/') {
            let Some(end) = matcher.rfind('/').filter(|end| *end > 0) else {
                return Err(format!(
                    "Download proxy rule {number} has an unterminated regular expression"
                ));
            };
            let pattern = &matcher[1..end];
            let flags = &matcher[end + 1..];
            if pattern.is_empty() {
                return Err(format!("Download proxy rule {number} has an empty pattern"));
            }
            if !flags
                .chars()
                .all(|flag| matches!(flag, 'g' | 'i' | 'm' | 's' | 'x'))
            {
                return Err(format!(
                    "Download proxy rule {number} has invalid regular expression flags"
                ));
            }
            let regex = RegexBuilder::new(pattern)
                .case_insensitive(flags.contains('i'))
                .multi_line(flags.contains('m'))
                .dot_matches_new_line(flags.contains('s'))
                .ignore_whitespace(flags.contains('x'))
                .build()
                .map_err(|error| {
                    format!(
                        "Download proxy rule {number} has an invalid regular expression: {error}"
                    )
                })?;
            parsed.push(Rule::Pattern {
                regex,
                replacement: replacement.to_string(),
                global: flags.contains('g'),
            });
        } else {
            parsed.push(Rule::Literal {
                from: matcher.to_string(),
                to: replacement.to_string(),
            });
        }
    }
    Ok(parsed)
}

pub fn rewrite(url: &str, rules: &str) -> Result<String, String> {
    crate::plugin_package::validate_update_url(url)?;
    let parsed = parse_rules(rules)?;
    let mut output = url.to_string();
    for rule in parsed {
        match rule {
            Rule::Literal { from, to } => {
                if let Some(index) = output.find(&from) {
                    output.replace_range(index..index + from.len(), &to);
                }
            }
            Rule::Pattern {
                regex,
                replacement,
                global,
            } => {
                output = if global {
                    regex.replace_all(&output, replacement.as_str()).into_owned()
                } else {
                    regex.replace(&output, replacement.as_str()).into_owned()
                };
            }
        }
    }
    if crate::plugin_package::validate_update_url(&output).is_err() {
        return Err(
            "Download proxy rules produced an insecure URL; rewritten downloads must use HTTPS or loopback HTTP"
                .into(),
        );
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_url_without_rules() {
        assert_eq!(
            rewrite("https://github.com/koine-editor/koine", "").unwrap(),
            "https://github.com/koine-editor/koine"
        );
        assert_eq!(
            rewrite("https://github.com/a", "# comment\n\n").unwrap(),
            "https://github.com/a"
        );
    }

    #[test]
    fn applies_literal_and_pattern_rules_in_order() {
        let rules = "\
https://api.github.com/ => https://gh-proxy.com/https://api.github.com/
https://github.com/ => https://gh-proxy.com/https://github.com/
";
        assert_eq!(
            rewrite("https://api.github.com/repos/koine-editor/koine/releases", rules).unwrap(),
            "https://gh-proxy.com/https://api.github.com/repos/koine-editor/koine/releases"
        );
        assert_eq!(
            rewrite("https://github.com/koine-editor/koine/releases", rules).unwrap(),
            "https://gh-proxy.com/https://github.com/koine-editor/koine/releases"
        );

        let regex_rules = r"/^https:\/\/github\.com\/([^/]+)\/([^/]+)$/ => https://mirror.example/$1/$2";
        assert_eq!(
            rewrite("https://github.com/koine-editor/koine", regex_rules).unwrap(),
            "https://mirror.example/koine-editor/koine"
        );

        let global = "/github/g => gitlab";
        assert_eq!(
            rewrite("https://github.com/github/repo", global).unwrap(),
            "https://gitlab.com/gitlab/repo"
        );
        let first = "/github/ => gitlab";
        assert_eq!(
            rewrite("https://github.com/github/repo", first).unwrap(),
            "https://gitlab.com/github/repo"
        );
    }

    #[test]
    fn rejects_bad_rules_and_insecure_results() {
        for rules in [
            "https://github.com/",
            " => https://proxy.example/",
            "https://github.com/ => ",
            "/(/ => https://proxy.example/",
            "/github/z => https://proxy.example/",
            "/github => https://proxy.example/",
        ] {
            assert!(rewrite("https://github.com/a", rules).is_err(), "{rules}");
        }
        let insecure = "https://github.com/ => http://proxy.example/";
        assert!(rewrite("https://github.com/a", insecure).is_err());
        assert!(rewrite("http://example.com/a", "").is_err());
        assert_eq!(
            rewrite("http://127.0.0.1:8080/a", "/a$/ => b").unwrap(),
            "http://127.0.0.1:8080/b"
        );
    }
}
