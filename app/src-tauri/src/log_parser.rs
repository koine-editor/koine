use regex::Regex;
use serde::Serialize;
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Diagnostic {
    pub severity: String,
    pub kind: String,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub message: String,
    pub raw: String,
}

struct Patterns {
    file_line: Regex,
    bang: Regex,
    line_marker: Regex,
    warning: Regex,
    badbox: Regex,
    input_line: Regex,
    tex_context: Regex,
}

fn patterns() -> &'static Patterns {
    static PATTERNS: OnceLock<Patterns> = OnceLock::new();
    PATTERNS.get_or_init(|| Patterns {
        file_line: Regex::new(r"^(.+?):(\d+):\s*(.*)$").unwrap(),
        bang: Regex::new(r"^!\s*(.*)$").unwrap(),
        line_marker: Regex::new(r"^l\.(\d+)").unwrap(),
        warning: Regex::new(r"^(LaTeX(?: Font)?|Package\s+\S+|Class\s+\S+)\s+(Warning|Error):\s*(.*)$")
            .unwrap(),
        badbox: Regex::new(r"^(Overfull|Underfull)\s+\\[hv]box\b.*$").unwrap(),
        input_line: Regex::new(r"(?:on input line|in paragraph at lines?|at lines?|at line)\s+(\d+)")
            .unwrap(),
        tex_context: Regex::new(r"\(([^()\s]+\.(?:tex|ltx))").unwrap(),
    })
}

fn severity_for(message: &str) -> &'static str {
    let lower = message.to_lowercase();
    if lower.contains("error") || message.starts_with('!') {
        "error"
    } else if lower.contains("warning") {
        "warning"
    } else {
        "info"
    }
}

pub fn latex_wants_rerun(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    const MARKERS: &[&str] = &[
        "rerun to get",
        "rerun latex",
        "label(s) may have changed",
        "citation(s) may have changed",
        "there were undefined references",
    ];
    MARKERS.iter().any(|marker| lower.contains(marker))
}

// shortcut: file context is the last .tex seen in parentheses, upgrade to a paren
// stack when multi-file log attribution needs to be exact.
pub fn parse_latex_log(text: &str, root_name: Option<&str>) -> Vec<Diagnostic> {
    let patterns = patterns();
    let mut out: Vec<Diagnostic> = Vec::new();
    let mut current_file: Option<String> = root_name.map(|s| s.to_string());
    let mut pending_error: Option<usize> = None;

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(cap) = patterns.tex_context.captures(raw_line) {
            current_file = Some(cap[1].to_string());
        }

        if let Some(cap) = patterns.file_line.captures(trimmed) {
            let file = cap[1].to_string();
            let message = cap[3].trim().to_string();
            out.push(Diagnostic {
                severity: severity_for(&message).to_string(),
                kind: severity_for(&message).to_string(),
                file: Some(file),
                line: cap[2].parse::<u32>().ok(),
                column: None,
                message,
                raw: raw_line.to_string(),
            });
            pending_error = None;
            continue;
        }

        if let Some(cap) = patterns.bang.captures(trimmed) {
            out.push(Diagnostic {
                severity: "error".to_string(),
                kind: "error".to_string(),
                file: current_file.clone(),
                line: None,
                column: None,
                message: cap[1].trim().to_string(),
                raw: raw_line.to_string(),
            });
            pending_error = Some(out.len() - 1);
            continue;
        }

        if let Some(cap) = patterns.line_marker.captures(trimmed) {
            if let Some(idx) = pending_error.take() {
                if out[idx].line.is_none() {
                    out[idx].line = cap[1].parse::<u32>().ok();
                    out[idx].raw = format!("{} | {}", out[idx].raw, trimmed);
                }
            }
            continue;
        }

        if patterns.badbox.is_match(trimmed) {
            let line = patterns
                .input_line
                .captures(trimmed)
                .and_then(|c| c[1].parse::<u32>().ok());
            out.push(Diagnostic {
                severity: "warning".to_string(),
                kind: "badbox".to_string(),
                file: current_file.clone(),
                line,
                column: None,
                message: trimmed.to_string(),
                raw: raw_line.to_string(),
            });
            pending_error = None;
            continue;
        }

        if let Some(cap) = patterns.warning.captures(trimmed) {
            let message = cap[3].trim().to_string();
            let severity = if &cap[2] == "Error" { "error" } else { "warning" };
            let line = patterns
                .input_line
                .captures(&message)
                .and_then(|c| c[1].parse::<u32>().ok());
            out.push(Diagnostic {
                severity: severity.to_string(),
                kind: severity.to_string(),
                file: current_file.clone(),
                line,
                column: None,
                message,
                raw: raw_line.to_string(),
            });
            pending_error = None;
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_file_line_error() {
        let log = "./main.tex:12: LaTeX Error: Undefined control sequence.\n";
        let items = parse_latex_log(log, Some("main.tex"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].severity, "error");
        assert_eq!(items[0].file.as_deref(), Some("./main.tex"));
        assert_eq!(items[0].line, Some(12));
        assert!(items[0].message.contains("Undefined control sequence"));
    }

    #[test]
    fn parses_bang_error_with_line_marker() {
        let log = "! LaTeX Error: File `nope.sty' not found.\n\nType X to quit.\nl.5 \\usepackage\n";
        let items = parse_latex_log(log, Some("main.tex"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].severity, "error");
        assert_eq!(items[0].file.as_deref(), Some("main.tex"));
        assert_eq!(items[0].line, Some(5));
    }

    #[test]
    fn parses_warning_with_input_line() {
        let log =
            "LaTeX Warning: Reference `sec:x' on page 1 undefined on input line 9.\n";
        let items = parse_latex_log(log, Some("main.tex"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].severity, "warning");
        assert_eq!(items[0].line, Some(9));
    }

    #[test]
    fn parses_badbox_line_range() {
        let log = "Overfull \\hbox (12.0pt too wide) in paragraph at lines 12--14\n";
        let items = parse_latex_log(log, Some("main.tex"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].severity, "warning");
        assert_eq!(items[0].kind, "badbox");
        assert_eq!(items[0].line, Some(12));
        assert!(items[0].message.starts_with("Overfull"));
    }

    #[test]
    fn attributes_to_last_tex_context() {
        let log = "(./chapters/intro.tex\nLaTeX Warning: Reference `x' undefined on input line 7.\n";
        let items = parse_latex_log(log, Some("main.tex"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].file.as_deref(), Some("./chapters/intro.tex"));
        assert_eq!(items[0].line, Some(7));
    }

    #[test]
    fn parses_file_line_error_with_spaces_in_path() {
        let log = "./Introduce Koine.tex:264: LaTeX Error: Command \\end{center} invalid in math mode.\n";
        let items = parse_latex_log(log, Some("Introduce Koine.tex"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].severity, "error");
        assert_eq!(items[0].file.as_deref(), Some("./Introduce Koine.tex"));
        assert_eq!(items[0].line, Some(264));
        assert!(items[0].message.contains("invalid in math mode"));
    }

    #[test]
    fn detects_rerun_requests_without_package_header_false_positive() {
        assert!(latex_wants_rerun(
            "Package hyperref Warning: Rerun to get /PageLabels entry.\n"
        ));
        assert!(latex_wants_rerun(
            "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.\n"
        ));
        assert!(latex_wants_rerun(
            "Package longtable Warning: Table widths have changed. Rerun LaTeX.\n"
        ));
        assert!(latex_wants_rerun(
            "LaTeX Warning: There were undefined references.\n"
        ));
        assert!(!latex_wants_rerun(
            "Package: rerunfilecheck 2025-06-21 v1.11 Rerun checks for auxiliary files (HO)\n"
        ));
        assert!(!latex_wants_rerun("Output written on doc.pdf (1 page).\n"));
    }
}
