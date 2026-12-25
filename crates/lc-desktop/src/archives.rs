//! Archives the player hands the launcher (.zip, .7z, .rar), read in pure Rust with guards against traversal, links and bombs (`launcher/archives.go`).
//!
//! A player drops a .zip, .7z or .rar holding a circuit or a car into the import folder, often in a folder with readmes
//! and templates, sometimes in another archive. An archive is read where it is and never unpacked into the import
//! folder: its directory is read to recognise what it holds (`imports.rs`), and what is converted is unpacked into the
//! launcher's staging folder. Every name is checked before anything is written, links are left out, and what is
//! written is counted and bounded, whatever the archive says its files hold.
//!
//! Folders are reached through [`ConfinedDir`], which stands in for Go's `os.Root`: every path is relative, checked
//! segment by segment, and a link met on the way is refused rather than followed.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fmt;
use std::fs::{self, File, Metadata};
use std::io::{self, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use crate::guard::guarded;

/// The formats the launcher unpacks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ArchiveFormat {
    /// A .zip
    Zip,
    /// A .7z
    SevenZ,
    /// A .rar (RAR 4 or RAR 5)
    Rar,
}

impl ArchiveFormat {
    /// The name the Mods panel shows (`"zip"`, `"7z"`, `"rar"`).
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Zip => "zip",
            Self::SevenZ => "7z",
            Self::Rar => "rar",
        }
    }
}

impl fmt::Display for ArchiveFormat {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Tells an archive by its first bytes, whatever its name says: a 7z or a RAR named .zip is common.
#[must_use]
pub fn sniff_archive(head: &[u8]) -> Option<ArchiveFormat> {
    if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
        Some(ArchiveFormat::Zip)
    } else if head.starts_with(b"7z\xbc\xaf\x27\x1c") {
        Some(ArchiveFormat::SevenZ)
    } else if head.starts_with(b"Rar!\x1a\x07") {
        Some(ArchiveFormat::Rar)
    } else {
        None
    }
}

/// Whether a name is an archive the launcher doesn't unpack (by its name: these have no reliable first bytes worth
/// sniffing for), told to the player as such rather than as "a file": a tarball or another packer's file, or one part
/// of an archive split into several (`.7z.001`, `.r00`, `.z01`).
#[must_use]
pub fn is_other_archive_name(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    const OTHER: [&str; 14] = [".tar", ".gz", ".tgz", ".xz", ".txz", ".bz2", ".tbz", ".tbz2", ".zst", ".lzh", ".arj", ".cab", ".iso", ".dmg"];
    if OTHER.iter().any(|ext| l.ends_with(ext)) {
        return true;
    }
    let Some((stem, last)) = l.rsplit_once('.') else {
        return false;
    };
    // `.7z.001`, `.zip.2`: a part number that isn't all zeros after an archive's extension
    if !last.is_empty() && last.bytes().all(|b| b.is_ascii_digit()) && last.bytes().any(|b| b != b'0') {
        return stem.ends_with(".7z") || stem.ends_with(".zip") || stem.ends_with(".rar");
    }
    // `.r00`, `.z01`
    let b = last.as_bytes();
    b.len() == 3 && (b[0] == b'r' || b[0] == b'z') && b[1].is_ascii_digit() && b[2].is_ascii_digit()
}

/// Whether a name says archive (.zip, .7z, .rar): a file inside an archive is looked into when it has one (its bytes
/// can't be sniffed until it is unpacked).
#[must_use]
pub fn is_archive_name(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    l.ends_with(".zip") || l.ends_with(".7z") || l.ends_with(".rar")
}

/// The bounds on what one item unpacks, in a struct a test can lower. A circuit can be several gigabytes, a car a few
/// hundred megabytes; a zip bomb stops at the ratio bound long before the disk fills.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Limits {
    /// What one item may unpack to in all, whatever its archive's size.
    pub max_unpack_bytes: u64,
    /// What an archive may unpack to, as a multiple of its own size ...
    pub max_ratio: u64,
    /// ... and at least this much, whatever its size.
    pub ratio_floor: u64,
    /// The largest archive inside an archive that is unpacked to be looked into.
    pub max_nested_archive: u64,
    /// The most entries an archive's directory may list.
    pub max_entries: usize,
    /// The most memory a RAR file's decoder may ask for (RAR 7 allows far more than any mod needs).
    pub max_rar_dictionary: u64,
    /// The most memory a 7z decoder (its dictionary or model) may ask for.
    pub max_7z_memory: u64,
}

/// The launcher's bounds (Go's `maxUnpackBytes`, `maxUnpackRatio`, `maxUnpackFloor`, `maxNestedArchive`,
/// `maxImportEntries`, `maxRARDictionary`).
pub const DEFAULT_LIMITS: Limits = Limits {
    max_unpack_bytes: 48 << 30,
    max_ratio: 200,
    ratio_floor: 2 << 30,
    max_nested_archive: 16 << 30,
    max_entries: MAX_IMPORT_ENTRIES,
    max_rar_dictionary: 1 << 30,
    max_7z_memory: 2 << 30,
};

impl Default for Limits {
    fn default() -> Self {
        DEFAULT_LIMITS
    }
}

/// Bounds the files one unpacking writes, and the walk through a folder before it is converted.
pub const MAX_IMPORT_ENTRIES: usize = 200_000;

/// The longest entry name taken, cleaned.
const MAX_ENTRY_PATH: usize = 1024;

/// Why an archive couldn't be read or unpacked, in the player's words (Go's errors, same text).
#[derive(Debug)]
#[non_exhaustive]
pub enum ArchiveError {
    /// Its directory or its files need a password.
    Encrypted,
    /// It names a file to land outside its folder (the first such name).
    Unsafe(String),
    /// It unpacks to more than one item may (with what was over, when that says more).
    TooBig(Option<String>),
    /// One part of an archive split into several files.
    MultiVolume,
    /// It can't be read: damaged, cut short, or (`method`) a compression the launcher doesn't read.
    Damaged {
        /// What the reader said.
        reason: String,
        /// The reader named an unknown compression or feature.
        method: bool,
    },
    /// A file couldn't be written (the disk is full, a name met another): not the archive's fault.
    Write {
        /// Where it was going, in the staging folder.
        rel: String,
        /// What the system said.
        source: io::Error,
    },
    /// The archive names one file twice (or two names this computer takes as one).
    Twice(String),
    /// The job was stopped.
    Stopped,
    /// What was asked for isn't a plain file.
    NotAFile(String),
    /// The format isn't one the launcher reads.
    NotArchive,
    /// The archive couldn't be opened.
    Io(io::Error),
    /// A read failed while a file was being written (`rel`): the archive's fault, worded by [`ArchiveError::damaged`]
    /// once [`Archive::unpack`] sees it.
    Read {
        /// The file being written.
        rel: String,
        /// The read's failure.
        source: io::Error,
    },
}

impl ArchiveError {
    /// A reader's failure, worded for the player as Go's `damaged` does (a split archive told as such).
    #[must_use]
    pub fn damaged(reason: impl Into<String>, method: bool) -> Self {
        let reason = reason.into();
        if reason.contains("volume") {
            return Self::MultiVolume;
        }
        Self::Damaged { reason, method }
    }

    /// Whether this is [`ArchiveError::TooBig`].
    #[must_use]
    pub fn is_too_big(&self) -> bool {
        matches!(self, Self::TooBig(_))
    }
}

impl fmt::Display for ArchiveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Encrypted => f.write_str("it is password-protected, so the launcher can't unpack it: if you have the password, unpack it yourself into a folder here"),
            Self::Unsafe(name) => write!(f, "it holds a file named to land outside its folder, so it isn't unpacked ({name})"),
            Self::TooBig(None) => f.write_str("it unpacks to more than the launcher allows for one circuit or car"),
            Self::TooBig(Some(what)) => write!(f, "it unpacks to more than the launcher allows for one circuit or car: {what}"),
            Self::MultiVolume => f.write_str("it is one part of an archive split into several files: unpack the parts yourself into a folder here (7-Zip or WinRAR can)"),
            Self::Damaged { reason, method: true } => write!(f, "it can't be read ({reason}): it may be damaged or cut short, or use a compression the launcher doesn't read; unpack it yourself into a folder here"),
            Self::Damaged { reason, method: false } => write!(f, "it can't be read ({reason}): it may be damaged or cut short; unpack it yourself into a folder here"),
            Self::Write { rel, source } => write!(f, "{rel}: couldn't be written ({source})"),
            Self::Twice(rel) => write!(f, "{rel} is in it twice (or under two names this computer takes as one)"),
            Self::Stopped => f.write_str("stopped"),
            Self::NotAFile(name) => write!(f, "{name} is not a file"),
            Self::NotArchive => f.write_str("not an archive the launcher reads"),
            Self::Io(e) => write!(f, "{e}"),
            Self::Read { rel, source } => write!(f, "{rel}: {source}"),
        }
    }
}

impl std::error::Error for ArchiveError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Write { source, .. } | Self::Read { source, .. } | Self::Io(source) => Some(source),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Names

/// Cleans an entry's name into a relative path with forward slashes (`""` for the archive's own root); `None` when it
/// would land outside the folder it is unpacked into: absolute, on a drive (`C:\x`, `C:x`), a UNC path, through `..`,
/// or holding a NUL byte. A backslash is a separator, as Windows archivers write them.
#[must_use]
pub fn archive_path(name: &str) -> Option<String> {
    let p = name.replace('\\', "/");
    let b = p.as_bytes();
    if p.starts_with('/') || (b.len() >= 2 && b[1] == b':') || p.contains('\0') {
        return None;
    }
    let mut segs = Vec::new();
    for seg in p.split('/') {
        match seg {
            "" | "." => {}
            ".." => return None,
            s => segs.push(s),
        }
    }
    let out = segs.join("/");
    (out.len() <= MAX_ENTRY_PATH).then_some(out)
}

/// Whether every segment of a cleaned path is a name every system can create: no character Windows refuses, no
/// control character, no trailing dot or space (which Windows drops, so two names would meet), no device name.
#[must_use]
pub fn portable_path(p: &str) -> bool {
    p.split('/').all(|seg| {
        if seg.len() > 255 || seg.contains([':', '*', '?', '"', '<', '>', '|']) || seg.chars().any(char::is_control) {
            return false;
        }
        if seg.ends_with('.') || seg.ends_with(' ') {
            return false;
        }
        let stem = seg.split('.').next().unwrap_or("");
        !reserved_name(stem.trim())
    })
}

/// A Windows device name, which Windows keeps whatever extension follows it.
fn reserved_name(stem: &str) -> bool {
    let l = stem.to_lowercase();
    if matches!(l.as_str(), "con" | "prn" | "aux" | "nul") {
        return true;
    }
    let (Some(rest), true) = (l.strip_prefix("com").or_else(|| l.strip_prefix("lpt")), l.len() > 3) else {
        return false;
    };
    let mut chars = rest.chars();
    matches!((chars.next(), chars.next()), (Some('0'..='9' | '¹' | '²' | '³'), None))
}

// ---------------------------------------------------------------------------------------------------------------------
// Folders, kept to

/// A folder every path is kept inside of: Go's `os.Root`, made of explicit checks. Paths are relative, `/` between
/// segments (`""` or `"."` is the folder itself); a `..`, an absolute path or a drive is refused, and a link met on the
/// way, at any segment, is refused rather than followed. Files are created only new (`create_new`), so nothing is ever
/// written through a link that is already there.
#[derive(Clone, Debug)]
pub struct ConfinedDir {
    root: PathBuf,
}

/// One entry of a folder read through a [`ConfinedDir`]. A link, or anything else that isn't a plain file or folder, is
/// neither `dir` nor `regular`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DirItem {
    /// Its name.
    pub name: String,
    /// A folder (not a link to one).
    pub dir: bool,
    /// A plain file.
    pub regular: bool,
    /// A symbolic link, a junction or another reparse point.
    pub link: bool,
}

/// Whether metadata (from `symlink_metadata`) is a link of any kind: a symbolic link, or on Windows any reparse point
/// (a junction, a mount point).
#[must_use]
pub fn is_link(m: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    m.file_type().is_symlink()
}

fn refused(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, what.to_string())
}

impl ConfinedDir {
    /// Opens a folder (the path itself may be reached through a link, as Go's `os.OpenRoot` allows).
    ///
    /// # Errors
    /// When it isn't a folder or can't be read.
    pub fn open(root: impl Into<PathBuf>) -> io::Result<Self> {
        let root = root.into();
        if !fs::metadata(&root)?.is_dir() {
            return Err(io::Error::new(io::ErrorKind::NotADirectory, format!("{} is not a folder", root.display())));
        }
        Ok(Self { root })
    }

    /// The folder's own path.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.root
    }

    /// The segments of a relative path, refused when it would leave the folder.
    fn segments(rel: &str) -> io::Result<Vec<&str>> {
        if rel.is_empty() || rel == "." {
            return Ok(Vec::new());
        }
        let b = rel.as_bytes();
        if rel.starts_with('/') || rel.contains('\0') || (b.len() >= 2 && b[1] == b':') {
            return Err(refused("a path outside the folder"));
        }
        let mut out = Vec::new();
        for seg in rel.split('/') {
            match seg {
                "" | "." => {}
                ".." => return Err(refused("a path outside the folder")),
                s if cfg!(windows) && s.contains(['\\', ':']) => return Err(refused("a path outside the folder")),
                s => out.push(s),
            }
        }
        Ok(out)
    }

    /// The path of the folder segs names, each of its segments checked to be a folder, not a link.
    fn walk(&self, segs: &[&str]) -> io::Result<PathBuf> {
        let mut p = self.root.clone();
        for seg in segs {
            p.push(seg);
            let m = fs::symlink_metadata(&p)?;
            if is_link(&m) {
                return Err(refused("a link is in the way"));
            }
            if !m.is_dir() {
                return Err(io::Error::new(io::ErrorKind::NotADirectory, "not a folder"));
            }
        }
        Ok(p)
    }

    /// The full path of rel, its parent folders checked (rel itself may be anything, or nothing yet).
    ///
    /// # Errors
    /// When rel would leave the folder, or a parent is a link or isn't a folder.
    pub fn resolve(&self, rel: &str) -> io::Result<PathBuf> {
        let segs = Self::segments(rel)?;
        match segs.split_last() {
            None => Ok(self.root.clone()),
            Some((last, parents)) => Ok(self.walk(parents)?.join(last)),
        }
    }

    /// The metadata of rel itself (a link is reported as one, not followed).
    ///
    /// # Errors
    /// As [`ConfinedDir::resolve`], and when rel isn't there.
    pub fn lstat(&self, rel: &str) -> io::Result<Metadata> {
        fs::symlink_metadata(self.resolve(rel)?)
    }

    /// The folder rel as a [`ConfinedDir`] of its own (a folder, not a link).
    ///
    /// # Errors
    /// When it isn't a folder, or a link is on the way.
    pub fn sub(&self, rel: &str) -> io::Result<Self> {
        Ok(Self { root: self.walk(&Self::segments(rel)?)? })
    }

    /// The entries of the folder rel, sorted by name, at most `max` of them (read in the folder's own order); names
    /// that aren't UTF-8 are left out.
    ///
    /// # Errors
    /// When rel isn't a folder, or a link is on the way.
    pub fn read_dir(&self, rel: &str, max: usize) -> io::Result<Vec<DirItem>> {
        let dir = self.walk(&Self::segments(rel)?)?;
        let mut out = Vec::new();
        for e in fs::read_dir(dir)? {
            if out.len() >= max {
                break;
            }
            let e = e?;
            let Ok(name) = e.file_name().into_string() else {
                continue;
            };
            // On every system DirEntry::metadata doesn't follow a link
            let Ok(m) = e.metadata() else {
                continue;
            };
            let link = is_link(&m);
            out.push(DirItem { name, dir: !link && m.is_dir(), regular: !link && m.is_file(), link });
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    /// Opens the plain file rel to read, refused when it is a link (or was swapped for one while it was opened).
    ///
    /// # Errors
    /// When it isn't a plain file, or a link is on the way.
    pub fn open_file(&self, rel: &str) -> io::Result<(File, Metadata)> {
        let p = self.resolve(rel)?;
        let walked = fs::symlink_metadata(&p)?;
        if is_link(&walked) || !walked.is_file() {
            return Err(refused("not a plain file"));
        }
        let f = File::open(&p)?;
        let opened = f.metadata()?;
        if !same_file(&walked, &opened) {
            return Err(refused("changed while it was opened"));
        }
        Ok((f, opened))
    }

    /// Up to `n` bytes of the plain file rel (`None` for a link, another kind of file, or one that can't be read).
    #[must_use]
    pub fn read_head(&self, rel: &str, n: u64) -> Option<Vec<u8>> {
        let (f, _) = self.open_file(rel).ok()?;
        let mut b = Vec::new();
        f.take(n).read_to_end(&mut b).ok()?;
        Some(b)
    }

    /// Makes the folder rel and those it is in (`0700` on Unix), each a folder already there or made now: a link or a
    /// file in the way is refused.
    ///
    /// # Errors
    /// When rel would leave the folder, something other than a folder is in the way, or a folder can't be made.
    pub fn mkdir_all(&self, rel: &str) -> io::Result<()> {
        let mut p = self.root.clone();
        for seg in Self::segments(rel)? {
            p.push(seg);
            match fs::symlink_metadata(&p) {
                Ok(m) if is_link(&m) => return Err(refused("a link is in the way")),
                Ok(m) if m.is_dir() => continue,
                Ok(_) => return Err(io::Error::new(io::ErrorKind::NotADirectory, "a file is in the way")),
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
            if let Err(e) = private_dir_builder().create(&p) {
                // Made meanwhile: checked again
                let m = fs::symlink_metadata(&p).map_err(|_| e)?;
                if is_link(&m) || !m.is_dir() {
                    return Err(refused("a link is in the way"));
                }
            }
        }
        Ok(())
    }

    /// Creates the new file rel (`0600` on Unix) in a folder already there: a file, a folder or a link of that name
    /// fails with [`io::ErrorKind::AlreadyExists`], so nothing is written through a link.
    ///
    /// # Errors
    /// As above, and when rel would leave the folder or a link is on the way.
    pub fn create_new(&self, rel: &str) -> io::Result<File> {
        let p = self.resolve(rel)?;
        let mut o = fs::OpenOptions::new();
        o.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            o.mode(0o600);
        }
        o.open(p)
    }

    /// Removes rel: a file or a link itself, or a folder with everything in it (links in it removed, never followed).
    /// Nothing there is no error.
    ///
    /// # Errors
    /// When rel would leave the folder, a link is on the way, or it can't be removed.
    pub fn remove_all(&self, rel: &str) -> io::Result<()> {
        if Self::segments(rel)?.is_empty() {
            return Err(refused("the folder itself"));
        }
        let p = match self.resolve(rel) {
            Ok(p) => p,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        };
        match fs::symlink_metadata(&p) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
            Ok(m) if m.is_dir() && !is_link(&m) => fs::remove_dir_all(&p),
            Ok(m) if m.is_dir() => fs::remove_dir(&p).or_else(|_| fs::remove_file(&p)),
            Ok(_) => fs::remove_file(&p),
        }
    }
}

fn private_dir_builder() -> fs::DirBuilder {
    let b = fs::DirBuilder::new();
    #[cfg(unix)]
    let b = {
        use std::os::unix::fs::DirBuilderExt;
        let mut b = b;
        b.mode(0o700);
        b
    };
    b
}

/// Whether two metadata are of one file: its device and inode on Unix; elsewhere, its kind, size and time.
fn same_file(a: &Metadata, b: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        a.dev() == b.dev() && a.ino() == b.ino()
    }
    #[cfg(not(unix))]
    {
        a.is_file() == b.is_file() && a.len() == b.len() && a.modified().ok() == b.modified().ok()
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Archives

/// One entry of an archive's directory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchiveMember {
    /// Its cleaned name: relative, forward slashes.
    pub path: String,
    /// Its size, as the directory says.
    pub size: u64,
    /// A folder.
    pub dir: bool,
    /// A symbolic or hard link, a junction or a file copy: never unpacked.
    pub link: bool,
    /// A name no file system takes everywhere (a reserved device name, a `?`, a control character): left out.
    pub skipped: bool,
    /// Its index in the archive's own list.
    pub index: usize,
}

enum Reader {
    Zip(Box<zip::ZipArchive<BufReader<File>>>),
    SevenZ { archive: Box<sevenz_rust2::Archive>, source: BufReader<File> },
    Rar(Box<rar_reader::Archive<BufReader<File>>>),
    /// Its directory couldn't be read for want of a password
    None,
}

/// An open archive, read from a [`ConfinedDir`]. Reading is through `&self` (one thread at a time), so a tree made of
/// its directory and its unpacking can be held together.
pub struct Archive {
    /// Its format.
    pub format: ArchiveFormat,
    /// Its size on disk.
    pub size: u64,
    /// Its directory, links and names left out of unpacking included (marked so).
    pub entries: Vec<ArchiveMember>,
    /// The first entry named to land outside its folder (`..`, an absolute path): the archive isn't unpacked.
    pub unsafe_name: Option<String>,
    /// Its directory or its files need a password.
    pub encrypted: bool,
    limits: Limits,
    reader: RefCell<Reader>,
}

impl fmt::Debug for Archive {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Archive")
            .field("format", &self.format)
            .field("size", &self.size)
            .field("entries", &self.entries.len())
            .field("unsafe_name", &self.unsafe_name)
            .field("encrypted", &self.encrypted)
            .finish_non_exhaustive()
    }
}

/// How 7z says it wants a password.
fn sevenz_encrypted(e: &sevenz_rust2::Error) -> bool {
    matches!(e, sevenz_rust2::Error::PasswordRequired | sevenz_rust2::Error::MaybeBadPassword(_))
}

fn sevenz_error(e: sevenz_rust2::Error) -> ArchiveError {
    use sevenz_rust2::Error as E;
    if sevenz_encrypted(&e) {
        return ArchiveError::Encrypted;
    }
    let method = matches!(e, E::UnsupportedCompressionMethod(_) | E::Unsupported(_) | E::ExternalUnsupported);
    if let E::EntryLimitExceeded { .. } | E::TotalSizeLimitExceeded { .. } = e {
        return ArchiveError::TooBig(None);
    }
    ArchiveError::damaged(e.to_string(), method)
}

fn zip_error(e: zip::result::ZipError) -> ArchiveError {
    use zip::result::ZipError as E;
    match e {
        E::UnsupportedArchive(msg) if msg == E::PASSWORD_REQUIRED => ArchiveError::Encrypted,
        E::InvalidPassword => ArchiveError::Encrypted,
        E::InvalidArchive(_) | E::UnsupportedArchive(_) | E::CompressionMethodNotSupported(_) => ArchiveError::damaged(e.to_string(), true),
        e => ArchiveError::damaged(e.to_string(), false),
    }
}

fn rar_error(e: rar_reader::Error) -> ArchiveError {
    use rar_reader::{Error as E, LimitKind, Unsupported as U};
    match e {
        E::Unsupported(U::EncryptedData | U::EncryptedHeaders) => ArchiveError::Encrypted,
        E::MissingVolume(_) | E::WrongVolume { .. } | E::NotFirstVolume => ArchiveError::MultiVolume,
        E::Limit(LimitKind::Entries | LimitKind::EntrySize | LimitKind::TotalSize | LimitKind::Ratio) => ArchiveError::TooBig(None),
        E::Unsupported(_) => ArchiveError::damaged(e.to_string(), true),
        e => ArchiveError::damaged(e.to_string(), false),
    }
}

/// A 7z entry's attributes: a link when it is a Windows reparse point, or carries a Unix mode that is a symbolic link.
fn sevenz_link(f: &sevenz_rust2::ArchiveEntry) -> bool {
    if !f.has_windows_attributes {
        return false;
    }
    let a = f.windows_attributes;
    a & 0x400 != 0 || (a & 0x8000 != 0 && (a >> 16) & 0o170_000 == 0o120_000)
}

fn sevenz_dir(f: &sevenz_rust2::ArchiveEntry) -> bool {
    if f.is_directory {
        return true;
    }
    if !f.has_windows_attributes {
        return false;
    }
    let a = f.windows_attributes;
    a & 0x10 != 0 || (a & 0x8000 != 0 && (a >> 16) & 0o170_000 == 0o040_000)
}

impl Archive {
    /// Opens the archive `name` in `dir` as `format` says, and reads its directory. An archive that needs a password
    /// to list opens with [`Archive::encrypted`] set and no entries.
    ///
    /// # Errors
    /// When it isn't a plain file, or its directory can't be read ([`ArchiveError::Damaged`],
    /// [`ArchiveError::MultiVolume`], [`ArchiveError::TooBig`] for more than `limits.max_entries` entries).
    pub fn open(dir: &ConfinedDir, name: &str, format: ArchiveFormat, limits: &Limits) -> Result<Self, ArchiveError> {
        let (file, meta) = dir.open_file(name).map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => ArchiveError::Io(e),
            _ => ArchiveError::NotAFile(name.to_string()),
        })?;
        let mut a = Self {
            format,
            size: meta.len(),
            entries: Vec::new(),
            unsafe_name: None,
            encrypted: false,
            limits: limits.clone(),
            reader: RefCell::new(Reader::None),
        };
        let file = BufReader::new(file);
        match format {
            ArchiveFormat::Zip => a.read_zip(file)?,
            ArchiveFormat::SevenZ => a.read_7z(file)?,
            ArchiveFormat::Rar => a.read_rar(dir, name, file)?,
        }
        if a.entries.len() > a.limits.max_entries {
            return Err(ArchiveError::TooBig(Some(format!("more than {} files", a.limits.max_entries))));
        }
        Ok(a)
    }

    fn add(&mut self, raw: &str, size: u64, dir: bool, link: bool, index: usize) {
        match archive_path(raw) {
            None => {
                if self.unsafe_name.is_none() {
                    self.unsafe_name = Some(raw.to_string());
                }
            }
            // The archive's own root ("./")
            Some(p) if p.is_empty() => {}
            Some(p) => {
                let skipped = !portable_path(&p);
                self.entries.push(ArchiveMember { path: p, size, dir, link, skipped, index });
            }
        }
    }

    fn read_zip(&mut self, file: BufReader<File>) -> Result<(), ArchiveError> {
        let z = zip::ZipArchive::new(file).map_err(zip_error)?;
        if z.len() > self.limits.max_entries {
            return Err(ArchiveError::TooBig(Some(format!("more than {} files", self.limits.max_entries))));
        }
        for i in 0..z.len() {
            let e = z.by_index_data(i).map_err(zip_error)?;
            // UTF-8 when it is, else the DOS code page the format began with
            let raw = e.name().map_or_else(|_| String::from_utf8_lossy(e.name_raw()).into_owned(), std::borrow::Cow::into_owned);
            if e.encrypted() {
                self.encrypted = true;
            }
            let mode = e.unix_mode().unwrap_or(0);
            let dir = mode & 0o170_000 == 0o040_000 || raw.ends_with('/') || raw.ends_with('\\');
            let link = mode & 0o170_000 == 0o120_000;
            let size = e.size();
            self.add(&raw, size, dir, link, i);
        }
        *self.reader.get_mut() = Reader::Zip(Box::new(z));
        Ok(())
    }

    fn read_7z(&mut self, mut file: BufReader<File>) -> Result<(), ArchiveError> {
        let kb = usize::try_from(self.limits.max_7z_memory / 1024).unwrap_or(usize::MAX);
        let archive = match sevenz_rust2::Archive::read_with_memory_limit(&mut file, &sevenz_rust2::Password::empty(), kb) {
            Ok(a) => a,
            Err(e) if sevenz_encrypted(&e) => {
                self.encrypted = true;
                return Ok(());
            }
            Err(e) => return Err(sevenz_error(e)),
        };
        if archive.files.len() > self.limits.max_entries {
            return Err(ArchiveError::TooBig(Some(format!("more than {} files", self.limits.max_entries))));
        }
        for (i, f) in archive.files.iter().enumerate() {
            if f.is_anti_item {
                continue;
            }
            if archive.is_file_encrypted(i) {
                self.encrypted = true;
            }
            self.add(&f.name, f.size, sevenz_dir(f), sevenz_link(f), i);
        }
        *self.reader.get_mut() = Reader::SevenZ { archive: Box::new(archive), source: file };
        Ok(())
    }

    fn read_rar(&mut self, dir: &ConfinedDir, name: &str, file: BufReader<File>) -> Result<(), ArchiveError> {
        let mut limits = rar_reader::Limits::default();
        limits.max_memory = self.limits.max_rar_dictionary;
        limits.max_entry_size = self.limits.max_unpack_bytes;
        limits.max_total_size = self.limits.max_unpack_bytes;
        limits.max_ratio = self.limits.max_ratio;
        limits.ratio_floor = self.limits.ratio_floor;
        limits.max_entries = u32::try_from(self.limits.max_entries).unwrap_or(u32::MAX);
        // The other volumes of a set, beside it in the same folder, each a plain file (as Go's reader finds them
        // through os.Root)
        let first = PathBuf::from(name);
        let next = |index: u32| -> io::Result<Option<BufReader<File>>> {
            let Some(p) = rar_reader::volume_path(&first, index) else {
                return Ok(None);
            };
            let Some(rel) = p.to_str().map(|s| s.replace('\\', "/")) else {
                return Ok(None);
            };
            match dir.open_file(&rel) {
                Ok((f, _)) => Ok(Some(BufReader::new(f))),
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
                Err(_) => Ok(None),
            }
        };
        let r = match rar_reader::Archive::with_volumes(file, next, limits) {
            Ok(r) => r,
            Err(rar_reader::Error::Unsupported(rar_reader::Unsupported::EncryptedHeaders)) => {
                self.encrypted = true;
                return Ok(());
            }
            Err(e) => return Err(rar_error(e)),
        };
        for (i, e) in r.entries().iter().enumerate() {
            if e.encrypted {
                self.encrypted = true;
            }
            self.add(&e.name, e.size, e.is_dir(), e.is_link(), i);
        }
        *self.reader.get_mut() = Reader::Rar(Box::new(r));
        Ok(())
    }

    /// What the archive may unpack to in all: its size times the ratio, at least the floor, at most the total.
    #[must_use]
    pub fn unpack_limit(&self) -> u64 {
        let l = &self.limits;
        l.max_unpack_bytes.min(l.ratio_floor.max(self.size.saturating_mul(l.max_ratio)))
    }

    /// The bounds the archive was opened with.
    #[must_use]
    pub fn limits(&self) -> &Limits {
        &self.limits
    }

    /// Up to `n` bytes of a file entry (`None` for a folder, a link, a name left out, or an archive that needs a
    /// password, and when it can't be read: also when a damaged file makes the library that reads it panic).
    #[must_use]
    pub fn read_head(&self, e: &ArchiveMember, n: u64) -> Option<Vec<u8>> {
        if e.dir || e.link || e.skipped || self.encrypted {
            return None;
        }
        guarded(|| self.read_entry(e, n)).ok().flatten()
    }

    fn read_entry(&self, e: &ArchiveMember, n: u64) -> Option<Vec<u8>> {
        let cap = usize::try_from(n).unwrap_or(usize::MAX);
        let mut reader = self.reader.borrow_mut();
        match &mut *reader {
            Reader::Zip(z) => {
                let f = z.by_index(e.index).ok()?;
                let mut b = Vec::new();
                f.take(n).read_to_end(&mut b).ok()?;
                Some(b)
            }
            Reader::SevenZ { archive, source } => {
                let mut out = None;
                let _ = sevenz_each(archive, source, &[e.index], &mut |_, r| {
                    let mut b = Vec::new();
                    r.take(n).read_to_end(&mut b).map_err(|e| sevenz_rust2::Error::Io(e, "".into()))?;
                    out = Some(b);
                    Ok(())
                });
                out
            }
            Reader::Rar(r) => {
                let mut sink = HeadSink { buf: Vec::new(), cap };
                match r.extract(e.index, &mut sink) {
                    Ok(_) => Some(sink.buf),
                    Err(rar_reader::Error::Output(_)) if sink.buf.len() >= cap => Some(sink.buf),
                    Err(_) => None,
                }
            }
            Reader::None => None,
        }
    }

    /// Writes the entries `want` picks into `dest`, each at the path `want` gives, in the archive's order (a solid
    /// archive is read once, front to back). Folders are made as files need them; links and names no system takes
    /// everywhere are left out, and told to the writer's `skip`; so is all but the last of a file the archive has twice.
    /// What is written counts against `w`'s limit.
    ///
    /// # Errors
    /// [`ArchiveError::Encrypted`] and [`ArchiveError::Unsafe`] before anything is written; then
    /// [`ArchiveError::TooBig`] past the writer's limit or file count, [`ArchiveError::Stopped`] once `cancel` is set,
    /// [`ArchiveError::Write`] and [`ArchiveError::Twice`] for the disk, and [`ArchiveError::Damaged`] for the archive.
    pub fn unpack(&self, cancel: &AtomicBool, dest: &ConfinedDir, want: &mut dyn FnMut(&ArchiveMember) -> Option<String>, w: &mut UnpackWriter) -> Result<(), ArchiveError> {
        // The library that reads the format may stop on what a damaged archive told it
        guarded(|| self.unpack_picked(cancel, dest, want, w)).unwrap_or_else(|_| Err(ArchiveError::damaged("its contents can't be made out", false)))
    }

    fn unpack_picked(&self, cancel: &AtomicBool, dest: &ConfinedDir, want: &mut dyn FnMut(&ArchiveMember) -> Option<String>, w: &mut UnpackWriter) -> Result<(), ArchiveError> {
        if self.encrypted {
            return Err(ArchiveError::Encrypted);
        }
        if let Some(name) = &self.unsafe_name {
            return Err(ArchiveError::Unsafe(name.clone()));
        }
        let mut picked: BTreeMap<usize, String> = BTreeMap::new();
        // A file the archive has twice, or under two names Windows takes as one: the later one, as unpacking it by hand
        // over the earlier would leave
        let mut at: BTreeMap<String, usize> = BTreeMap::new();
        for e in &self.entries {
            let Some(to) = want(e) else { continue };
            if e.dir {
                continue;
            }
            if e.link {
                (w.skip)(&format!("a link ({}): links are never unpacked", e.path));
                continue;
            }
            if e.skipped {
                (w.skip)(&format!("{}: a name this computer can't use", e.path));
                continue;
            }
            if let Some(before) = at.insert(to.to_lowercase(), e.index) {
                picked.remove(&before);
                (w.skip)(&format!("an earlier copy of {}: the archive has it twice, and the later one is used", e.path));
            }
            picked.insert(e.index, to);
        }
        if picked.is_empty() {
            return Ok(());
        }
        // A writer's failure as the job sees it: the archive's read failures worded as damage
        let settle = |err: ArchiveError| match err {
            ArchiveError::Read { rel, source } => {
                let enc = source.get_ref().and_then(|e| e.downcast_ref::<sevenz_rust2::Error>()).is_some_and(sevenz_encrypted);
                if enc { ArchiveError::Encrypted } else { ArchiveError::damaged(format!("{rel}: {source}"), false) }
            }
            other => other,
        };
        let mut reader = self.reader.borrow_mut();
        match &mut *reader {
            Reader::Zip(z) => {
                let indices: Vec<usize> = picked.keys().copied().collect();
                for i in indices {
                    if cancel.load(Ordering::Relaxed) {
                        return Err(ArchiveError::Stopped);
                    }
                    let to = picked.remove(&i).unwrap_or_default();
                    let mut f = z.by_index(i).map_err(zip_error)?;
                    w.file(cancel, dest, &to, &mut f).map_err(settle)?;
                }
            }
            Reader::SevenZ { archive, source } => {
                let indices: Vec<usize> = picked.keys().copied().collect();
                let mut failed = None;
                let res = sevenz_each(archive, source, &indices, &mut |i, r| {
                    let to = picked.remove(&i).unwrap_or_default();
                    if let Err(e) = w.file(cancel, dest, &to, r) {
                        failed = Some(settle(e));
                        return Err(sevenz_rust2::Error::Other("stopped".into()));
                    }
                    Ok(())
                });
                if let Some(e) = failed {
                    return Err(e);
                }
                res.map_err(sevenz_error)?;
            }
            Reader::Rar(r) => {
                let indices: Vec<usize> = picked.keys().copied().collect();
                for i in indices {
                    if cancel.load(Ordering::Relaxed) {
                        return Err(ArchiveError::Stopped);
                    }
                    let to = picked.remove(&i).unwrap_or_default();
                    let mut sink = w.create(cancel, dest, &to)?;
                    let res = r.extract(i, &mut sink);
                    if let Some(e) = sink.failed.take() {
                        return Err(e);
                    }
                    match res {
                        Ok(_) => {}
                        Err(rar_reader::Error::Output(e)) => return Err(ArchiveError::Write { rel: to, source: e }),
                        Err(e) => {
                            return Err(match rar_error(e) {
                                ArchiveError::Damaged { reason, method } => ArchiveError::damaged(format!("{to}: {reason}"), method),
                                other => other,
                            });
                        }
                    }
                }
            }
            Reader::None => return Err(ArchiveError::Encrypted),
        }
        if !picked.is_empty() {
            return Err(ArchiveError::damaged("some of its files weren't found where its directory says", false));
        }
        Ok(())
    }
}

/// A writer that keeps the first `cap` bytes, then refuses more.
struct HeadSink {
    buf: Vec<u8>,
    cap: usize,
}

impl Write for HeadSink {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        let room = self.cap - self.buf.len();
        if room == 0 {
            return Err(io::Error::other("enough"));
        }
        let n = room.min(b.len());
        self.buf.extend_from_slice(&b[..n]);
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Decodes the 7z entries `wanted` (sorted indices) in order, each handed to `each` with its index: block by block, a
/// block with none of them not decoded at all, and one left once its last wanted entry is read. Wanted entries with no
/// data (empty files outside any block) are handed an empty reader.
fn sevenz_each(archive: &sevenz_rust2::Archive, source: &mut BufReader<File>, wanted: &[usize], each: &mut dyn FnMut(usize, &mut dyn Read) -> Result<(), sevenz_rust2::Error>) -> Result<(), sevenz_rust2::Error> {
    let password = sevenz_rust2::Password::empty();
    let threads = std::thread::available_parallelism().map_or(1, |n| u32::try_from(n.get().min(8)).unwrap_or(1));
    // An empty file between two files of a block is handed over with the block, not again after
    let mut done = std::collections::BTreeSet::new();
    for b in 0..archive.blocks.len() {
        let dec = sevenz_rust2::BlockDecoder::new(threads, b, archive, &password, source);
        let first = archive.stream_map.block_first_file_index.get(b).copied().unwrap_or(0);
        let end = first + dec.entry_count();
        let Some(&last) = wanted.iter().filter(|&&i| i >= first && i < end).max() else {
            continue;
        };
        let mut i = first;
        dec.for_each_entries(&mut |_, r| {
            let index = i;
            i += 1;
            if wanted.binary_search(&index).is_ok() && done.insert(index) {
                each(index, r)?;
            }
            Ok(index < last)
        })?;
    }
    for &index in wanted {
        if !done.contains(&index) && archive.stream_map.file_block_index.get(index).is_some_and(Option::is_none) {
            each(index, &mut io::empty())?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------------
// Writing

/// Writes what archives unpack into the staging folder, counting it against one bound for everything an item unpacks
/// (its archive and any inside it), and reports progress. Every file is new: nothing is replaced, and nothing past the
/// limit is ever written.
pub struct UnpackWriter {
    /// What may be written in all.
    pub limit: u64,
    /// What has been written so far.
    pub written: u64,
    /// The files begun so far.
    pub files: usize,
    /// The most files it writes.
    pub max_files: usize,
    progress: Box<dyn FnMut(u64) + Send>,
    skip: Box<dyn FnMut(&str) + Send>,
    buf: Vec<u8>,
}

impl fmt::Debug for UnpackWriter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("UnpackWriter").field("limit", &self.limit).field("written", &self.written).field("files", &self.files).finish_non_exhaustive()
    }
}

impl UnpackWriter {
    /// A writer bounded at `limit` bytes and [`MAX_IMPORT_ENTRIES`] files, with no progress or skip reports.
    #[must_use]
    pub fn new(limit: u64) -> Self {
        Self { limit, written: 0, files: 0, max_files: MAX_IMPORT_ENTRIES, progress: Box::new(|_| {}), skip: Box::new(|_| {}), buf: Vec::new() }
    }

    /// Reports what has been written in all, as it grows.
    #[must_use]
    pub fn on_progress(mut self, f: impl FnMut(u64) + Send + 'static) -> Self {
        self.progress = Box::new(f);
        self
    }

    /// Reports what is left out (a link, a name this computer can't use), in words.
    #[must_use]
    pub fn on_skip(mut self, f: impl FnMut(&str) + Send + 'static) -> Self {
        self.skip = Box::new(f);
        self
    }

    /// Begins the new file rel in dest (its folders made as needed), counted against the file bound.
    ///
    /// # Errors
    /// [`ArchiveError::TooBig`] past the file bound, [`ArchiveError::Unsafe`] for a path that would leave dest,
    /// [`ArchiveError::Twice`] when the name is taken, [`ArchiveError::Write`] when it can't be made.
    pub fn create<'a>(&'a mut self, cancel: &'a AtomicBool, dest: &ConfinedDir, rel: &str) -> Result<FileSink<'a>, ArchiveError> {
        self.files += 1;
        if self.files > self.max_files {
            return Err(ArchiveError::TooBig(Some(format!("more than {} files", self.max_files))));
        }
        match archive_path(rel) {
            Some(clean) if clean == rel && !clean.is_empty() => {}
            _ => return Err(ArchiveError::Unsafe(rel.to_string())),
        }
        if let Some((dir, _)) = rel.rsplit_once('/') {
            dest.mkdir_all(dir).map_err(|source| ArchiveError::Write { rel: rel.to_string(), source })?;
        }
        let file = dest.create_new(rel).map_err(|source| {
            if source.kind() == io::ErrorKind::AlreadyExists {
                ArchiveError::Twice(rel.to_string())
            } else {
                ArchiveError::Write { rel: rel.to_string(), source }
            }
        })?;
        Ok(FileSink { w: self, file, rel: rel.to_string(), cancel, failed: None })
    }

    /// Writes r into dest at rel, a new file (an archive that names one file twice, or two names that are one on this
    /// computer's file system, fails here rather than one replacing the other). Returns what it wrote.
    ///
    /// # Errors
    /// As [`UnpackWriter::create`]; then [`ArchiveError::TooBig`] before the limit would be passed,
    /// [`ArchiveError::Stopped`] once `cancel` is set, [`ArchiveError::Write`] for the disk and
    /// [`ArchiveError::Read`] for r.
    pub fn file(&mut self, cancel: &AtomicBool, dest: &ConfinedDir, rel: &str, r: &mut dyn Read) -> Result<u64, ArchiveError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(ArchiveError::Stopped);
        }
        let mut buf = std::mem::take(&mut self.buf);
        if buf.is_empty() {
            buf = vec![0; 1 << 20];
        }
        let res = self.copy(cancel, dest, rel, r, &mut buf);
        self.buf = buf;
        res
    }

    fn copy(&mut self, cancel: &AtomicBool, dest: &ConfinedDir, rel: &str, r: &mut dyn Read, buf: &mut [u8]) -> Result<u64, ArchiveError> {
        let mut sink = self.create(cancel, dest, rel)?;
        let mut n = 0u64;
        loop {
            let got = match r.read(buf) {
                Ok(0) => break,
                Ok(got) => got,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(source) => return Err(ArchiveError::Read { rel: rel.to_string(), source }),
            };
            sink.push(&buf[..got])?;
            n += got as u64;
        }
        sink.finish()?;
        Ok(n)
    }
}

/// One file being written by an [`UnpackWriter`]: a [`Write`] for readers that push (RAR), which records why it
/// stopped (the limit, a stop, the disk) in `failed`.
pub struct FileSink<'a> {
    w: &'a mut UnpackWriter,
    file: File,
    rel: String,
    cancel: &'a AtomicBool,
    /// Why a write was refused.
    pub failed: Option<ArchiveError>,
}

impl fmt::Debug for FileSink<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FileSink").field("rel", &self.rel).finish_non_exhaustive()
    }
}

impl FileSink<'_> {
    /// Writes b, unless that would pass the limit or the job was stopped.
    ///
    /// # Errors
    /// [`ArchiveError::Stopped`], [`ArchiveError::TooBig`] (nothing of b written), [`ArchiveError::Write`].
    pub fn push(&mut self, b: &[u8]) -> Result<(), ArchiveError> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(ArchiveError::Stopped);
        }
        if self.w.written.saturating_add(b.len() as u64) > self.w.limit {
            return Err(ArchiveError::TooBig(None));
        }
        self.file.write_all(b).map_err(|source| ArchiveError::Write { rel: self.rel.clone(), source })?;
        self.w.written += b.len() as u64;
        (self.w.progress)(self.w.written);
        Ok(())
    }

    /// Closes the file, its data handed to the system.
    ///
    /// # Errors
    /// [`ArchiveError::Write`] when the flush fails.
    pub fn finish(mut self) -> Result<(), ArchiveError> {
        self.file.flush().map_err(|source| ArchiveError::Write { rel: self.rel.clone(), source })
    }
}

impl Write for FileSink<'_> {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        match self.push(b) {
            Ok(()) => Ok(b.len()),
            Err(e) => {
                let msg = e.to_string();
                self.failed = Some(e);
                Err(io::Error::other(msg))
            }
        }
    }
    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffs_by_first_bytes() {
        assert_eq!(sniff_archive(b"PK\x03\x04rest"), Some(ArchiveFormat::Zip));
        assert_eq!(sniff_archive(b"PK\x05\x06"), Some(ArchiveFormat::Zip));
        assert_eq!(sniff_archive(b"7z\xbc\xaf\x27\x1c\x00\x04"), Some(ArchiveFormat::SevenZ));
        assert_eq!(sniff_archive(b"Rar!\x1a\x07\x01\x00"), Some(ArchiveFormat::Rar));
        assert_eq!(sniff_archive(b"Rar!\x1a\x07\x00"), Some(ArchiveFormat::Rar));
        assert_eq!(sniff_archive(b"PK"), None);
        assert_eq!(sniff_archive(b""), None);
        assert_eq!(sniff_archive(b"MZ\x90\x00"), None);
    }

    #[test]
    fn archive_names() {
        for n in ["a.tar", "a.TGZ", "a.tar.gz", "a.7z.001", "a.zip.2", "a.rar.010", "a.r00", "a.Z01", "a.iso", "a.dmg", "a.zst", "a.tbz2"] {
            assert!(is_other_archive_name(n), "{n}");
        }
        for n in ["a.zip", "a.7z.000", "a.part1.rar", "a.r0", "a.r000", "a.txt", "a.7z.x01"] {
            assert!(!is_other_archive_name(n), "{n}");
        }
        assert!(is_archive_name("Car.ZIP") && is_archive_name("x.7z") && is_archive_name("y.rar"));
        assert!(!is_archive_name("x.7z.001") && !is_archive_name("zip"));
    }

    // Go's TestArchivePath
    #[test]
    fn archive_paths() {
        for (input, want) in [
            ("car/data.acd", "car/data.acd"),
            ("car\\data\\car.ini", "car/data/car.ini"),
            ("./car//ui/", "car/ui"),
            ("./", ""),
            ("Ünïcode/ファイル.txt", "Ünïcode/ファイル.txt"),
            ("a/./b", "a/b"),
            ("content/cars/x/y.kn5", "content/cars/x/y.kn5"),
            ("trailing/dir/", "trailing/dir"),
            ("name with spaces/x.ini", "name with spaces/x.ini"),
        ] {
            assert_eq!(archive_path(input).as_deref(), Some(want), "{input}");
        }
        let long = "a/".repeat(600);
        for bad in ["../evil.txt", "car/../../evil", "..\\evil", "/etc/passwd", "\\windows\\x", "C:/x", "c:x", "C:\\evil", "C:evil", "\\\\server\\share\\x", "//server/share", "a\u{0}b", long.as_str()] {
            assert_eq!(archive_path(bad), None, "{bad:?} allowed");
        }
        for p in ["CON", "con.txt", "a/nul", "LPT1.ini", "com²", "a?b", "trailing.", "trailing ", "a:b", "x/\u{1}", "x/a\u{7f}", "x/a\u{85}b"] {
            assert!(!portable_path(p), "{p:?} taken as portable");
        }
        for p in ["console.txt", "a/b c/d.e", "com10", "Ünïcode", "lpt", "auxiliary"] {
            assert!(portable_path(p), "{p:?} refused");
        }
    }

    #[test]
    fn errors_read_as_go_writes_them() {
        assert!(ArchiveError::Encrypted.to_string().contains("password-protected"));
        assert_eq!(ArchiveError::Unsafe("../x".into()).to_string(), "it holds a file named to land outside its folder, so it isn't unpacked (../x)");
        assert!(matches!(ArchiveError::damaged("multi-volume archive continues in next file", false), ArchiveError::MultiVolume));
        let d = ArchiveError::damaged("bad", true).to_string();
        assert!(d.contains("damaged") && d.contains("compression"), "{d}");
        assert_eq!(ArchiveError::TooBig(Some("more than 3 files".into())).to_string(), "it unpacks to more than the launcher allows for one circuit or car: more than 3 files");
    }

    #[test]
    fn limits_default_to_go_values() {
        let l = Limits::default();
        assert_eq!((l.max_unpack_bytes, l.max_ratio, l.ratio_floor, l.max_nested_archive, l.max_entries, l.max_rar_dictionary), (48 << 30, 200, 2 << 30, 16 << 30, 200_000, 1 << 30));
    }
}
