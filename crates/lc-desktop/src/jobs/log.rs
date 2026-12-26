//! A job's log: the last lines its programs wrote (Go's `ringLog`).
//!
//! Carriage returns (a progress bar redrawn in place) end a line as a newline does, colour codes are taken out, and a
//! very long line is cut. A program's two streams come through two pipes, each with a line of its own in the making,
//! so a half line of one is never spliced into the other's. A hook, while one is set, hears each line the programs
//! write as it ends (not the launcher's own), outside the log's lock, and whole up to [`MAX_HEARD_LINE`]: what a check
//! found out of a car is one line that names its liveries, which the log's cut would leave no JSON.

use std::borrow::Cow;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// The longest line kept whole; a longer one is cut there and marked with `…`.
pub const MAX_LOG_LINE: usize = 2000;
/// The most of a line a hook hears.
pub const MAX_HEARD_LINE: usize = 128 << 10;

/// What hears each line a program writes.
pub type LineHook = Arc<dyn Fn(&str) + Send + Sync>;

/// The streams a program writes: its output and its errors.
pub const STREAMS: usize = 2;

struct Inner {
    lines: VecDeque<String>,
    total: usize,
    partial: [Vec<u8>; STREAMS],
    hook: Option<LineHook>,
}

/// The last lines a job's programs wrote, and how many there have been.
pub struct RingLog {
    max: usize,
    inner: Mutex<Inner>,
}

impl std::fmt::Debug for RingLog {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RingLog").field("max", &self.max).finish_non_exhaustive()
    }
}

impl RingLog {
    /// A log keeping the last `max` lines.
    #[must_use]
    pub fn new(max: usize) -> Self {
        Self { max, inner: Mutex::new(Inner { lines: VecDeque::new(), total: 0, partial: [Vec::new(), Vec::new()], hook: None }) }
    }

    /// How many lines it keeps.
    #[must_use]
    pub fn max(&self) -> usize {
        self.max
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes what a program wrote on one of its streams (0 its output, 1 its errors).
    pub fn write(&self, stream: usize, p: &[u8]) {
        let stream = stream.min(STREAMS - 1);
        let (ended, hook) = {
            let mut inner = self.lock();
            let mut ended = Vec::new();
            for &b in p {
                if b == b'\n' || b == b'\r' {
                    if let Some(line) = end_line(&mut inner, self.max, stream) {
                        ended.push(line);
                    }
                    continue;
                }
                if inner.partial[stream].len() < MAX_HEARD_LINE {
                    inner.partial[stream].push(b);
                }
            }
            (ended, inner.hook.clone())
        };
        if let Some(hook) = hook {
            for line in &ended {
                hook(line);
            }
        }
    }

    /// Sets (or with `None`, removes) what hears each line.
    pub fn set_hook(&self, hook: Option<LineHook>) {
        self.lock().hook = hook;
    }

    /// Writes a line of the launcher's own (a line a program left unfinished is ended first).
    pub fn add(&self, line: impl Into<String>) {
        let mut inner = self.lock();
        for stream in 0..STREAMS {
            end_line(&mut inner, self.max, stream);
        }
        push(&mut inner, self.max, line.into());
    }

    /// Ends the lines a program left unfinished.
    pub fn flush(&self) {
        let (ended, hook) = {
            let mut inner = self.lock();
            let ended: Vec<String> = (0..STREAMS).filter_map(|s| end_line(&mut inner, self.max, s)).collect();
            (ended, inner.hook.clone())
        };
        if let Some(hook) = hook {
            for line in &ended {
                hook(line);
            }
        }
    }

    /// How many lines there have been.
    #[must_use]
    pub fn count(&self) -> usize {
        self.lock().total
    }

    /// The last `n` lines, and how many there have been.
    #[must_use]
    pub fn tail(&self, n: usize) -> (Vec<String>, usize) {
        let inner = self.lock();
        let from = inner.lines.len().saturating_sub(n);
        (inner.lines.iter().skip(from).cloned().collect(), inner.total)
    }
}

/// `line` as the log keeps it.
#[must_use]
pub fn cut_line(line: &str) -> Cow<'_, str> {
    if line.len() <= MAX_LOG_LINE {
        return line.into();
    }
    let mut cut = MAX_LOG_LINE;
    while !line.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}…", &line[..cut]).into()
}

/// Ends a stream's half line, if it has one: into the log cut, and returned whole.
fn end_line(inner: &mut Inner, max: usize, stream: usize) -> Option<String> {
    if inner.partial[stream].is_empty() {
        return None;
    }
    let bytes = strip_ansi(&inner.partial[stream]);
    inner.partial[stream].clear();
    let line = to_valid_utf8(&bytes);
    if line.trim().is_empty() {
        return None;
    }
    push(inner, max, cut_line(&line).into_owned());
    Some(line)
}

fn push(inner: &mut Inner, max: usize, line: String) {
    inner.total += 1;
    inner.lines.push_back(line);
    while inner.lines.len() > max {
        inner.lines.pop_front();
    }
}

/// Takes out the terminal's colour and cursor codes (`ESC [ <parameters> <intermediates> <final>`).
fn strip_ansi(b: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == 0x1b && b.get(i + 1) == Some(&b'[') {
            let mut j = i + 2;
            while j < b.len() && (b[j].is_ascii_digit() || b[j] == b';' || b[j] == b'?') {
                j += 1;
            }
            while j < b.len() && (0x20..=0x2f).contains(&b[j]) {
                j += 1;
            }
            if j < b.len() && (0x40..=0x7e).contains(&b[j]) {
                i = j + 1;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    out
}

/// The bytes as text, each run of bytes that isn't UTF-8 one `�` (as Go's `strings.ToValidUTF8`).
fn to_valid_utf8(b: &[u8]) -> String {
    let mut out = String::with_capacity(b.len());
    let mut in_invalid = false;
    for chunk in b.utf8_chunks() {
        if !chunk.valid().is_empty() {
            out.push_str(chunk.valid());
            in_invalid = false;
        }
        if !chunk.invalid().is_empty() {
            if !in_invalid {
                out.push('\u{FFFD}');
            }
            in_invalid = true;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // Go's TestRingLog
    #[test]
    fn ring_log() {
        let l = RingLog::new(3);
        l.write(0, b"one\ntwo\r\nthree\x1b[1m!\x1b[0m\rfour\nfi");
        l.flush();
        let (lines, total) = l.tail(10);
        assert_eq!(lines.join("|"), "three!|four|fi");
        assert_eq!(total, 5);
        l.write(0, format!("{}\n", "x".repeat(3 * MAX_LOG_LINE)).as_bytes());
        let (lines, _) = l.tail(1);
        assert!(lines[0].len() <= MAX_LOG_LINE + 4, "a long line kept at {}", lines[0].len());
    }

    #[test]
    fn streams_keep_their_own_half_lines() {
        let l = RingLog::new(10);
        l.write(0, b"out ");
        l.write(1, b"err line\n");
        l.write(0, b"line\n");
        assert_eq!(l.tail(10).0, ["err line", "out line"]);
    }

    #[test]
    fn hook_hears_program_lines_not_the_launchers() {
        let l = RingLog::new(10);
        let heard = Arc::new(Mutex::new(Vec::new()));
        let h = Arc::clone(&heard);
        l.set_hook(Some(Arc::new(move |s: &str| h.lock().unwrap().push(s.to_owned()))));
        l.add("$ node x");
        l.write(0, b"a\n  \nb");
        l.flush();
        l.set_hook(None);
        l.write(0, b"c\n");
        assert_eq!(*heard.lock().unwrap(), ["a", "b"]);
        assert_eq!(l.tail(10), (vec!["$ node x".to_owned(), "a".into(), "b".into(), "c".into()], 4));
        assert_eq!(l.count(), 4);
        // A long line is heard whole, and kept cut
        let h = Arc::clone(&heard);
        l.set_hook(Some(Arc::new(move |s: &str| h.lock().unwrap().push(s.to_owned()))));
        let long = "x".repeat(20 * MAX_LOG_LINE);
        l.write(0, format!("{long}\n").as_bytes());
        assert_eq!(heard.lock().unwrap().last(), Some(&long));
        assert_eq!(l.tail(1).0, [format!("{}…", &long[..MAX_LOG_LINE])]);
    }

    #[test]
    fn invalid_bytes_and_long_lines() {
        assert_eq!(to_valid_utf8(b"a\xff\xfeb\xffc"), "a\u{FFFD}b\u{FFFD}c");
        assert_eq!(strip_ansi(b"\x1b[32mOK\x1b[0m \x1b[2K\x1b[?25l\x1b["), b"OK \x1b[");
        let l = RingLog::new(2);
        let long = "é".repeat(MAX_LOG_LINE);
        l.write(0, long.as_bytes());
        l.flush();
        let (lines, _) = l.tail(1);
        assert!(lines[0].ends_with('…') && lines[0].len() <= MAX_LOG_LINE + 3);
    }
}
