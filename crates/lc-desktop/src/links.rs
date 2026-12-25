//! What the app is opened with besides its options: a `librecorsa://` link, or a file.
//!
//! - **Links.** `librecorsa://join/<code>` opens the app (or brings it to the front) and gives the online room's code
//!   to the game, which treats it as it treats a `?room=` invite. The code is checked with the rule the Join button
//!   on a Discord profile uses ([`crate::presence::valid_room_code`]: three to six capital letters and digits, taken
//!   as they are). Nothing else is taken: another path (`librecorsa://app/…` is the App Store app's own origin inside
//!   its web view, not a link to this app), a query, a fragment, a user, a port or an escape is ignored and logged.
//! - **Files.** Only a type that is LibreCorsa's own would be opened ([`OWN_FILE_TYPES`]), and LibreCorsa has none yet:
//!   setups, ghost laps and results are `.json`, `.csv` or `.txt`, clips are video, telemetry is MoTeC's `.ld` and
//!   `.ldx`, mods are `.zip`, `.7z` or `.rar`, and all of those belong to other programs too. So no file is opened this
//!   way, and no file type is registered with the system.
//!
//! A link reaches a running app through the hand-over ([`crate::instance`]); the page takes it from the [`LinkInbox`]
//! (`POST /__launcher/links`). A link the app starts with goes on to the page in the first address it opens
//! ([`crate::session::Session::open_url_with_room`]).

use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use tokio::sync::watch;

use crate::presence::valid_room_code;

/// The scheme the app registers with the system.
pub const SCHEME: &str = "librecorsa";
/// The one path taken: `librecorsa://join/<code>`.
pub const JOIN_HOST: &str = "join";
/// The longest link read (a join link is 23 characters).
pub const MAX_LINK_BYTES: usize = 256;
/// The file types (extensions, lowercase, without the dot) that are LibreCorsa's own and that it opens: none yet.
pub const OWN_FILE_TYPES: &[&str] = &[];
/// The longest a page's call waits for a link.
pub const MAX_WAIT: Duration = Duration::from_secs(30);

/// A link the app takes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Link {
    /// Join the online room with this code
    Join(String),
}

/// Why a word isn't a link the app takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkError {
    /// Not a `librecorsa:` link
    NotALink,
    /// Too long, not plain printable ASCII, or with a part a join link never has (`//` missing, a query, a fragment,
    /// a user, an escape)
    Malformed,
    /// A link to something the app doesn't do
    UnknownPath,
    /// `join/` with something that isn't a room's code
    BadRoom,
}

impl std::fmt::Display for LinkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::NotALink => "not a librecorsa:// link",
            Self::Malformed => "not a link LibreCorsa reads",
            Self::UnknownPath => "a link to something LibreCorsa doesn't do",
            Self::BadRoom => "not a room's code",
        })
    }
}

impl std::error::Error for LinkError {}

/// Whether `word` starts with the app's scheme, in any case.
#[must_use]
pub fn is_link(word: &str) -> bool {
    word.get(..SCHEME.len() + 1).is_some_and(|p| p.eq_ignore_ascii_case(&format!("{SCHEME}:")))
}

/// Reads a `librecorsa://` link. The scheme and `join` may be in any case (systems change them); the room's code is
/// taken exactly as written, with one trailing `/` allowed after it.
///
/// # Errors
/// [`LinkError`]: why it isn't taken.
pub fn parse_link(word: &str) -> Result<Link, LinkError> {
    if !is_link(word) {
        return Err(LinkError::NotALink);
    }
    if word.len() > MAX_LINK_BYTES || !word.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(LinkError::Malformed);
    }
    let Some(rest) = word[SCHEME.len() + 1..].strip_prefix("//") else {
        return Err(LinkError::Malformed);
    };
    if rest.contains(['?', '#', '@', '%', '\\']) {
        return Err(LinkError::Malformed);
    }
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    if !host.eq_ignore_ascii_case(JOIN_HOST) {
        return Err(LinkError::UnknownPath);
    }
    let code = path.strip_suffix('/').unwrap_or(path);
    if !valid_room_code(code) {
        return Err(LinkError::BadRoom);
    }
    Ok(Link::Join(code.to_owned()))
}

/// Whether `path` is a file of a type LibreCorsa opens ([`OWN_FILE_TYPES`], by its extension): none yet.
#[must_use]
pub fn is_own_file_type(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| OWN_FILE_TYPES.iter().any(|t| t.eq_ignore_ascii_case(e)))
}

/// What one word the app was opened with is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Word {
    /// A link it takes
    Link(Link),
    /// Something it doesn't take, and why (for the log; the word itself isn't repeated)
    Ignored(String),
}

/// Reads one word the app was opened with: a link it takes, else ignored. A file is never taken ([`OWN_FILE_TYPES`]).
#[must_use]
pub fn read_word(word: &str) -> Word {
    if is_link(word) {
        return match parse_link(word) {
            Ok(l) => Word::Link(l),
            Err(e) => Word::Ignored(e.to_string()),
        };
    }
    if is_own_file_type(Path::new(word)) {
        // Unreachable while LibreCorsa has no file type of its own: one added here gets its import's checks first
        return Word::Ignored("files of this type aren't opened yet".to_owned());
    }
    Word::Ignored("not a link or a file LibreCorsa opens".to_owned())
}

/// The links among `words`, in order; each ignored word is said through `log` (by its position, not repeated).
pub fn links_in(words: &[String], log: &dyn Fn(&str)) -> Vec<Link> {
    let mut out = Vec::new();
    for (i, w) in words.iter().enumerate() {
        match read_word(w) {
            Word::Link(l) => out.push(l),
            Word::Ignored(why) => log(&format!("LibreCorsa ignored what it was opened with (word {}): {why}", i + 1)),
        }
    }
    out
}

/// The room a list of links asks to join: the last one's.
#[must_use]
pub fn room_to_join(links: &[Link]) -> Option<&str> {
    links.iter().rev().map(|l| match l {
        Link::Join(code) => code.as_str(),
    }).next()
}

/// What the page takes from the [`LinkInbox`].
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct Taken {
    /// A room to join, given once
    pub join: Option<String>,
    /// The app is quitting: the page stops asking
    pub closing: bool,
}

/// The links handed to the running app, for its page: a room to join, given once. A newer link replaces one not taken
/// yet.
#[derive(Debug)]
pub struct LinkInbox {
    state: Mutex<Taken>,
    changed: watch::Sender<u64>,
}

impl Default for LinkInbox {
    fn default() -> Self {
        Self { state: Mutex::new(Taken::default()), changed: watch::channel(0).0 }
    }
}

impl LinkInbox {
    fn lock(&self) -> std::sync::MutexGuard<'_, Taken> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn bump(&self) {
        self.changed.send_modify(|v| *v = v.wrapping_add(1));
    }

    /// Puts a room to join for the page.
    pub fn push_join(&self, room: &str) {
        self.lock().join = Some(room.to_owned());
        self.bump();
    }

    /// The app is quitting: every wait ends, saying so.
    pub fn close(&self) {
        self.lock().closing = true;
        self.bump();
    }

    /// Takes what is there now (the room, at most once), waiting up to `wait` ([`MAX_WAIT`] at most) for something.
    pub async fn take(&self, wait: Duration) -> Taken {
        let mut rx = self.changed.subscribe();
        let deadline = tokio::time::Instant::now() + wait.min(MAX_WAIT);
        loop {
            {
                let mut s = self.lock();
                if s.join.is_some() || s.closing {
                    return Taken { join: s.join.take(), closing: s.closing };
                }
            }
            if tokio::time::timeout_at(deadline, rx.changed()).await.is_err() {
                return Taken::default();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_links() {
        for (link, room) in [
            ("librecorsa://join/K7Q2XD", "K7Q2XD"),
            ("librecorsa://join/ABC", "ABC"),
            ("librecorsa://join/K7Q2XD/", "K7Q2XD"),
            ("LibreCorsa://JOIN/123456", "123456"),
        ] {
            assert_eq!(parse_link(link), Ok(Link::Join(room.to_owned())), "{link}");
        }
    }

    #[test]
    fn bad_codes() {
        for link in [
            "librecorsa://join/",
            "librecorsa://join",
            "librecorsa://join/AB",
            "librecorsa://join/ABCDEFG",
            "librecorsa://join/k7q2xd",
            "librecorsa://join/LC-K7Q2XD",
            "librecorsa://join/K7Q2XD//",
            "librecorsa://join/K7Q/2XD",
            "librecorsa://join/K7Q.XD",
            "librecorsa://join/ÄBC",
        ] {
            assert!(matches!(parse_link(link), Err(LinkError::BadRoom | LinkError::Malformed)), "{link}");
        }
    }

    #[test]
    fn unknown_paths() {
        for link in ["librecorsa://app/play", "librecorsa://app", "librecorsa://", "librecorsa://host/K7Q2XD", "librecorsa://join:80/K7Q2XD", "librecorsa:///join/ABC"] {
            assert_eq!(parse_link(link), Err(LinkError::UnknownPath), "{link}");
        }
        assert_eq!(parse_link("https://librecorsa.org/play?room=K7Q2XD"), Err(LinkError::NotALink));
        assert_eq!(parse_link("librecorsa"), Err(LinkError::NotALink));
        assert_eq!(parse_link(""), Err(LinkError::NotALink));
    }

    #[test]
    fn injection_attempts() {
        for link in [
            "librecorsa:join/K7Q2XD",
            "librecorsa://join/K7Q2XD?x=1",
            "librecorsa://join/K7Q2XD#a",
            "librecorsa://user@join/K7Q2XD",
            "librecorsa://join/K7Q%32XD",
            "librecorsa://join/%2e%2e",
            "librecorsa://join/K7Q2XD\n--data=/tmp",
            "librecorsa://join/K7Q2XD --data=/tmp",
            "librecorsa://join/K7Q2XD\u{0}",
            "librecorsa://join\\K7Q2XD",
            "librecorsa://join/K7Q2XD\"",
        ] {
            let r = parse_link(link);
            assert!(r.is_err(), "{link:?}: {r:?}");
        }
        // A quote or a space in the code itself is not a code
        assert!(parse_link("librecorsa://join/K7\"XD").is_err());
        assert_eq!(parse_link(&format!("librecorsa://join/{}", "A".repeat(300))), Err(LinkError::Malformed));
    }

    #[test]
    fn words_the_app_is_opened_with() {
        let words: Vec<String> = ["librecorsa://join/ABC", "librecorsa://app/x", "/tmp/a.zip", "--data=/x", "librecorsa://join/XYZ123"].map(str::to_owned).to_vec();
        let logged = std::cell::RefCell::new(Vec::new());
        let links = links_in(&words, &|l| logged.borrow_mut().push(l.to_owned()));
        assert_eq!(links, [Link::Join("ABC".to_owned()), Link::Join("XYZ123".to_owned())]);
        assert_eq!(room_to_join(&links), Some("XYZ123"));
        let logged = logged.into_inner();
        assert_eq!(logged.len(), 3);
        // The log never repeats what was given
        assert!(logged.iter().all(|l| !l.contains("/tmp") && !l.contains("--data") && !l.contains("app/x")), "{logged:?}");
        assert_eq!(room_to_join(&[]), None);
    }

    #[test]
    fn no_file_type_is_ours_and_none_of_another_programs_is_taken() {
        assert!(OWN_FILE_TYPES.is_empty());
        for ext in ["zip", "7z", "rar", "ld", "ldx", "json", "csv", "txt", "png", "jpg", "webp", "mp4", "webm", "mov", "mkv", "exe", "app", "lctg", "lctw"] {
            let p = format!("/tmp/x.{ext}");
            assert!(!is_own_file_type(Path::new(&p)), "{ext}");
            assert!(!is_own_file_type(Path::new(&p.to_uppercase())), "{ext}");
            assert!(matches!(read_word(&p), Word::Ignored(_)), "{ext}");
        }
        assert!(!is_own_file_type(Path::new("/tmp/noext")));
    }

    #[tokio::test]
    async fn the_inbox_gives_a_room_once_and_says_when_it_closes() {
        let inbox = LinkInbox::default();
        assert_eq!(inbox.take(Duration::ZERO).await, Taken::default());
        inbox.push_join("ABC");
        inbox.push_join("XYZ");
        assert_eq!(inbox.take(Duration::ZERO).await.join.as_deref(), Some("XYZ"));
        assert_eq!(inbox.take(Duration::ZERO).await.join, None);
        // A wait ends when a link comes
        let inbox = std::sync::Arc::new(inbox);
        let i = std::sync::Arc::clone(&inbox);
        let waiting = tokio::spawn(async move { i.take(Duration::from_secs(10)).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        inbox.push_join("K7Q2XD");
        assert_eq!(waiting.await.unwrap().join.as_deref(), Some("K7Q2XD"));
        // And when the app quits
        let i = std::sync::Arc::clone(&inbox);
        let waiting = tokio::spawn(async move { i.take(Duration::from_secs(10)).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        inbox.close();
        assert_eq!(waiting.await.unwrap(), Taken { join: None, closing: true });
    }
}
