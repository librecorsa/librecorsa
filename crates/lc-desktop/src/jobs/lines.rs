//! The lines a converter writes for the player (`docs/importing-mods.md`, "What the converter prints"), read as Go's
//! patterns read them: its steps (`==> <step>`), its progress in the running step (`progress: <n>% <what>`), its
//! warnings, its last word (`done:` / `failed:`), a test's findings (`result:` / `problem:`), an exception's last line,
//! the package check's problems and what an importer says about the source's licence.

use super::options::{CarFinding, JobFix, parse_car_finding, parse_fix};

/// What one line of the converter says.
#[derive(Clone, Debug, PartialEq)]
pub enum ConverterLine {
    /// `==> <title>`: a step begins
    Step(String),
    /// `progress: <n>% <what>`, the percent within 0 to 100
    Progress(f64, String),
    /// `warning: <sentence>`
    Warning(String),
    /// `done: <summary>`
    Done(String),
    /// `failed: <reason>`
    Failed(String),
    /// `result: <sentence>` (a test's)
    Result(String),
    /// `problem: <sentence>` (a test's)
    Problem(String),
    /// `fix: {…}`: a change to a car's data so that it drives
    Fix(JobFix),
    /// `offer: keep-physics`: the car's own physics may be kept all the same
    Offer,
    /// `car: {…}`: what a check found out of a car
    Car(Box<CarFinding>),
}

/// What Go's `\s` matches.
fn is_re_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\x0c' | '\r')
}

fn skip_space(s: &str) -> &str {
    s.trim_start_matches(is_re_space)
}

/// `<prefix>\s*(.+)$`, the capture trimmed: the text after `prefix` (and the spaces after it), when there is any.
fn after(s: &str, prefix: &str) -> Option<String> {
    let rest = s.strip_prefix(prefix)?;
    (!rest.is_empty()).then(|| rest.trim().to_owned())
}

/// `^\s*progress:\s*([0-9]{1,3}(?:\.[0-9]+)?)\s*%\s*(.*)$`
fn progress(s: &str) -> Option<(f64, String)> {
    let rest = skip_space(skip_space(s).strip_prefix("progress:")?);
    let b = rest.as_bytes();
    let mut i = 0;
    while i < b.len() && i < 3 && b[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    if b.get(i) == Some(&b'.') {
        let start = i + 1;
        let mut j = start;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        if j == start {
            return None;
        }
        i = j;
    }
    let number = &rest[..i];
    let what = skip_space(skip_space(&rest[i..]).strip_prefix('%')?);
    let pct: f64 = number.parse().ok()?;
    Some((pct.clamp(0.0, 100.0), what.trim().to_owned()))
}

/// Reads one line of the converter's output, its trailing spaces and tabs left out; `None` for a line that is only
/// for the log.
#[must_use]
pub fn parse_converter_line(line: &str) -> Option<ConverterLine> {
    let line = line.trim_end_matches([' ', '\t']);
    let lead = skip_space(line);
    if let Some(t) = after(lead, "==>") {
        return Some(ConverterLine::Step(t));
    }
    if let Some((p, what)) = progress(line) {
        return Some(ConverterLine::Progress(p, what));
    }
    if let Some(w) = after(lead, "warning:") {
        return Some(ConverterLine::Warning(w));
    }
    if let Some(d) = after(line, "done:") {
        return Some(ConverterLine::Done(d));
    }
    if let Some(f) = after(line, "failed:") {
        return Some(ConverterLine::Failed(f));
    }
    if let Some(r) = after(lead, "result:") {
        return Some(ConverterLine::Result(r));
    }
    if let Some(p) = after(lead, "problem:") {
        return Some(ConverterLine::Problem(p));
    }
    // What a car's import changed or could be asked for, and what a check found out of a car, each JSON or a word
    if line.strip_prefix("offer:").is_some_and(|o| skip_space(o) == "keep-physics") {
        return Some(ConverterLine::Offer);
    }
    if let Some(fix) = line.strip_prefix("fix:").and_then(|j| parse_fix(skip_space(j))) {
        return Some(ConverterLine::Fix(fix));
    }
    line.strip_prefix("car:").and_then(|j| parse_car_finding(skip_space(j))).map(|c| ConverterLine::Car(Box::new(c)))
}

/// `^(?:[A-Za-z_][\w.]*(?:Error|Exception|Exit)|Error|refused):\s*(.+)$`: an exception's last line (`ValueError: …`,
/// `Error: …`) or a refusal; the message, trimmed.
fn error_message(l: &str) -> Option<String> {
    let (head, rest) = l.split_once(':')?;
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '.';
    let typed = ["Error", "Exception", "Exit"].iter().any(|suffix| {
        head.len() > suffix.len() && head.ends_with(suffix) && head.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && head.chars().all(word)
    });
    if !(typed || head == "Error" || head == "refused") || rest.is_empty() {
        return None;
    }
    Some(rest.trim().to_owned())
}

/// The last line of a log that reads as an error's message: a `failed:` line, a refusal (whole), or an exception's
/// last line (its message, without its type). Empty when there is none.
#[must_use]
pub fn last_error_line(lines: &[String]) -> String {
    for l in lines.iter().rev() {
        let l = l.trim();
        if let Some(reason) = after(l, "failed:") {
            return reason;
        }
        if let Some(msg) = error_message(l) {
            if l.starts_with("refused:") {
                return l.to_owned();
            }
            return msg;
        }
    }
    String::new()
}

/// The problems `mod-tool check` reports (`scripts/mods/lib/package-check.ts`): the indented lines under its `FAIL`
/// line.
#[must_use]
pub fn check_problems(lines: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut failing = false;
    for l in lines {
        if l.starts_with("FAIL") {
            failing = true;
        } else if failing && l.starts_with("      ") {
            out.push(l.trim().to_owned());
        } else {
            failing = false;
        }
    }
    out
}

/// Whether a line says something about the source's licence ("for personal use only", "not for redistribution").
fn licence_terms(l: &str) -> bool {
    let l = l.to_lowercase();
    [
        "personal use",
        "private use",
        "noncommercial",
        "non-commercial",
        "not for distribution",
        "not for redistribution",
        "do not share",
        "do not redistribute",
        "do not upload",
        "redistribut",
        "licence",
        "license",
        "copyright",
        "all rights reserved",
    ]
    .iter()
    .any(|t| l.contains(t))
}

/// Whether a line tells someone at a terminal what to type (`--settings <file>`): the panel's player has no command
/// line, so it is left to the log.
fn command_option(l: &str) -> bool {
    let b = l.as_bytes();
    (0..b.len()).any(|i| {
        b[i..].starts_with(b"--") && b.get(i + 2).is_some_and(u8::is_ascii_lowercase) && (i == 0 || is_re_space(char::from(b[i - 1])))
    })
}

/// What an importer says about the source's licence, shown above the log: each such line once, at most 20.
#[must_use]
pub fn licence_lines(lines: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for l in lines {
        let t = l.trim();
        if !t.is_empty() && !t.starts_with("$ ") && licence_terms(t) && !command_option(t) && !out.iter().any(|o| o == t) {
            out.push(t.to_owned());
        }
    }
    cap_lines(out, 20)
}

/// The first `n` lines.
#[must_use]
pub fn cap_lines(mut lines: Vec<String>, n: usize) -> Vec<String> {
    lines.truncate(n);
    lines
}

#[cfg(test)]
mod tests {
    use super::ConverterLine as L;
    use super::*;

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn converter_lines() {
        let cases: [(&str, Option<L>); 22] = [
            ("==> Reading the source", Some(L::Step("Reading the source".into()))),
            ("  ==>   Writing  ", Some(L::Step("Writing".into()))),
            ("==>", None),
            ("progress: 40% textures", Some(L::Progress(40.0, "textures".into()))),
            ("progress: 140% beyond", Some(L::Progress(100.0, "beyond".into()))),
            ("  progress:12.5 %", Some(L::Progress(12.5, String::new()))),
            ("progress: 1000% x", None),
            ("progress: 12.% x", None),
            ("progress: % x", None),
            ("warning: the source has no preview image", Some(L::Warning("the source has no preview image".into()))),
            ("warning:", None),
            ("done: Converted x (1 circuit)", Some(L::Done("Converted x (1 circuit)".into()))),
            ("  done: indented", None),
            ("failed: it broke", Some(L::Failed("it broke".into()))),
            (" failed: indented", None),
            ("result: GT X drives sanely", Some(L::Result("GT X drives sanely".into()))),
            ("problem: Ring: no AI car laps it", Some(L::Problem("Ring: no AI car laps it".into()))),
            ("importing blender-track", None),
            ("FAIL  tests.fail: x", None),
            ("warning:  spaced \t", Some(L::Warning("spaced".into()))),
            ("==>x", Some(L::Step("x".into()))),
            ("result:x", Some(L::Result("x".into()))),
        ];
        for (line, want) in cases {
            assert_eq!(parse_converter_line(line), want, "{line:?}");
        }
        assert_eq!(parse_converter_line("offer: keep-physics "), Some(L::Offer));
        for no in ["offer: more", " offer: keep-physics", "fix: idle", "fix: {}", " fix: {\"kind\":\"idle\",\"why\":\"x\"}", "car: {}", "car: x"] {
            assert_eq!(parse_converter_line(no), None, "{no:?}");
        }
        let fix = parse_converter_line(r#"fix: {"kind":"idle","from":"0 rpm","to":"1000 rpm","why":"Its engine would stall."}"#);
        assert!(matches!(fix, Some(L::Fix(f)) if f.kind == "idle" && f.to == "1000 rpm"));
        let car = parse_converter_line(r#"car: {"name":"C","base":{"id":"amg-gt3","title":"A"}}  "#);
        assert!(matches!(car, Some(L::Car(c)) if c.base.id == "amg-gt3" && c.liveries.is_empty()));
    }

    #[test]
    fn last_error_lines() {
        let tb = strings(&["Traceback (most recent call last):", "  File \"convert.py\", line 10, in <module>", "ValueError: the mesh has no faces"]);
        assert_eq!(last_error_line(&tb), "the mesh has no faces");
        assert_eq!(last_error_line(&strings(&["failed: x", "ValueError: y"])), "y");
        assert_eq!(last_error_line(&strings(&["ValueError: y", "  failed: x  "])), "x");
        assert_eq!(last_error_line(&strings(&["refused: a link"])), "refused: a link");
        assert_eq!(last_error_line(&strings(&["Error: plain"])), "plain");
        assert_eq!(last_error_line(&strings(&["node.SystemExit: bye"])), "bye");
        for no in ["Error:", "9Error: x", "Some Error: x", "Exception: x", "error: x", "working"] {
            assert_eq!(last_error_line(&strings(&[no])), "", "{no:?}");
        }
    }

    #[test]
    fn check_problems_are_the_lines_under_fail() {
        let out = strings(&["OK    a", "FAIL  b", "      tracks[0].country: must be a non-empty string", "      x", "OK c", "      not under a FAIL"]);
        assert_eq!(check_problems(&out), ["tracks[0].country: must be a non-empty string", "x"]);
    }

    // Go's TestLicenceLines
    #[test]
    fn licence_lines_are_the_players() {
        let got = licence_lines(&strings(&[
            "      licence: unknown (the mod states no licence)",
            "FOR PERSONAL USE ONLY. Ring by Ann names no licence that lets a converted copy be shared.",
            "licence to your settings and import again: --settings <file> with {\"credit\": {\"license\": \"Used with permission\"}}.",
            "    (override any of these: --settings <file.json>, e.g. {\"baseAltitudeM\": 120, \"credit\": {\"license\": \"…\"}})",
            "$ node mod-tool.mjs import ac-track licence",
            "==> Reading the car",
        ]));
        assert_eq!(got, ["licence: unknown (the mod states no licence)", "FOR PERSONAL USE ONLY. Ring by Ann names no licence that lets a converted copy be shared."]);
        assert!(command_option("--x") && command_option("a\t--b") && !command_option("a--b") && !command_option("-- b") && !command_option("--B"));
        let many: Vec<String> = (0..30).map(|i| format!("copyright {i}")).collect();
        assert_eq!(licence_lines(&many).len(), 20);
    }
}
