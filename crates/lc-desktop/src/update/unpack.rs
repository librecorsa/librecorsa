//! Unpacking an update's archive, after its size and SHA-256 matched the signed manifest (`launcher/update_unpack.go`).
//! Every entry is held to the rules the converter's tools are: a relative path with forward slashes and no `.`, `..`
//! or empty segment, drive letter, backslash or control character, inside the one folder the archive is meant to
//! hold, and only folders and regular files. An entry that breaks a rule (a link above all, or a name that would land
//! outside) fails the whole update rather than being passed over: a release's packer writes nothing else.
//!
//! Go writes through `os.Root`, which std has no safe equivalent of. Here the destination must be a new folder, each
//! folder on an entry's way is checked to be a real folder (not a link) before it is used, and each file is created
//! new (`create_new`, which never follows a link at the last name): no link can be in the tree but one another
//! process puts there while it unpacks.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;

use flate2::read::MultiGzDecoder;

/// Bounds on what an update may unpack to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UnpackLimits {
    /// The most entries
    pub entries: usize,
    /// The most bytes, all files together
    pub bytes: u64,
}

impl Default for UnpackLimits {
    fn default() -> Self {
        Self { entries: 200_000, bytes: 16 << 30 }
    }
}

/// Why an archive wasn't unpacked.
#[derive(Debug)]
pub enum UnpackError {
    /// An entry an update may not hold (a link, a name outside the folder, one twice, over a limit)
    Unsafe(String),
    /// Anything else: an archive that can't be read, a folder that can't be written
    Other(String),
}

impl std::fmt::Display for UnpackError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unsafe(why) => write!(f, "the update's archive holds an entry it may not: {why}"),
            Self::Other(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for UnpackError {}

impl From<io::Error> for UnpackError {
    fn from(e: io::Error) -> Self {
        Self::Other(e.to_string())
    }
}

/// Whether an archive member's name stays inside the folder it is extracted to: relative, forward slashes, no `.`,
/// `..` or empty segment, no drive letter or control character, at most 512 bytes (`isSafeArchivePath`).
#[must_use]
pub fn is_safe_archive_path(name: &str) -> bool {
    if name.is_empty() || name.len() > 512 || name.starts_with('/') || name.contains(['\\', ':']) {
        return false;
    }
    if name.chars().any(|c| c < '\u{20}' || c == '\u{7f}') {
        return false;
    }
    name.strip_suffix('/').unwrap_or(name).split('/').all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

/// Unpacks `archive` (format `zip` or `tar.gz`) into `dest`, which must not exist. Every entry must be inside the
/// folder `top`.
///
/// # Errors
/// [`UnpackError::Unsafe`] for an entry an update may not hold or a limit passed; [`UnpackError::Other`] when `dest`
/// is there already, the archive can't be read or a file can't be written. What was unpacked before stays in `dest`
/// for the caller to remove.
pub fn unpack_update(archive: &Path, format: &str, top: &str, dest: &Path, limits: UnpackLimits) -> Result<(), UnpackError> {
    make_dir(dest, 0o700)?;
    let mut u = Unpacker { root: dest, top, limits, entries: 0, bytes: 0, saw_top: false };
    match format {
        "zip" => u.zip(archive)?,
        "tar.gz" => u.tar_gz(archive)?,
        other => return Err(UnpackError::Other(format!("unknown archive format {other:?}"))),
    }
    if !u.saw_top {
        return Err(UnpackError::Other(format!("the update's archive doesn't hold {top}/")));
    }
    Ok(())
}

/// Creates one folder (with `mode` on Unix), failing when anything is there.
fn make_dir(p: &Path, mode: u32) -> io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), mode).create(p);
    #[cfg(not(unix))]
    {
        let _ = mode;
        fs::create_dir(p)
    }
}

struct Unpacker<'a> {
    root: &'a Path,
    top: &'a str,
    limits: UnpackLimits,
    entries: usize,
    bytes: u64,
    saw_top: bool,
}

impl Unpacker<'_> {
    /// An entry's name, cleaned of a folder's trailing slash, once it is found safe.
    fn check(&mut self, raw: &[u8]) -> Result<String, UnpackError> {
        self.entries += 1;
        if self.entries > self.limits.entries {
            return Err(UnpackError::Unsafe(format!("more than {} entries", self.limits.entries)));
        }
        let name = std::str::from_utf8(raw).map_err(|_| UnpackError::Unsafe(format!("{:?} isn't UTF-8", String::from_utf8_lossy(raw))))?;
        if !is_safe_archive_path(name) {
            return Err(UnpackError::Unsafe(format!("{name:?}")));
        }
        let clean = name.strip_suffix('/').unwrap_or(name);
        if clean != self.top && !clean.strip_prefix(self.top).is_some_and(|rest| rest.starts_with('/')) {
            return Err(UnpackError::Unsafe(format!("{name:?} is outside {}/", self.top)));
        }
        self.saw_top = true;
        Ok(clean.to_owned())
    }

    /// Makes the folder `name` (slash-separated, checked) and those above it, each a real folder.
    fn dir(&self, name: &str) -> Result<(), UnpackError> {
        let mut p = self.root.to_path_buf();
        for seg in name.split('/') {
            p.push(seg);
            match fs::symlink_metadata(&p) {
                Ok(m) if m.is_dir() => {}
                Ok(_) => return Err(UnpackError::Unsafe(format!("{name:?} is a file and a folder"))),
                Err(e) if e.kind() == io::ErrorKind::NotFound => make_dir(&p, 0o755)?,
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }

    /// Writes one regular file, executable when the archive says so; a name written twice fails.
    fn file(&mut self, name: &str, mode: u32, r: &mut dyn Read) -> Result<(), UnpackError> {
        if let Some((parent, _)) = name.rsplit_once('/') {
            self.dir(parent)?;
        }
        let mut o = OpenOptions::new();
        o.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut o, if mode & 0o111 != 0 { 0o755 } else { 0o644 });
        #[cfg(not(unix))]
        let _ = mode;
        let path = name.split('/').fold(self.root.to_path_buf(), |p, seg| p.join(seg));
        let mut out = match o.open(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Err(UnpackError::Unsafe(format!("{name:?} twice"))),
            Err(e) => return Err(e.into()),
        };
        let left = self.limits.bytes.saturating_sub(self.bytes);
        let n = io::copy(&mut r.take(left.saturating_add(1)), &mut out)?;
        out.flush()?;
        self.bytes = self.bytes.saturating_add(n);
        if n > left {
            return Err(UnpackError::Unsafe(format!("more than {} bytes unpacked", self.limits.bytes)));
        }
        Ok(())
    }

    fn zip(&mut self, archive: &Path) -> Result<(), UnpackError> {
        let mut f = File::open(archive)?;
        let listed = zip_entry_count(&mut f)?;
        let mut zr = zip::ZipArchive::new(f).map_err(|e| UnpackError::Other(format!("the update's archive: {e}")))?;
        // The reader keeps one entry per name: more listed than it holds is a name twice
        if listed.is_some_and(|n| n > zr.len() as u64) {
            return Err(UnpackError::Unsafe("a name twice".to_owned()));
        }
        for i in 0..zr.len() {
            let mut zf = zr.by_index(i).map_err(|e| UnpackError::Other(format!("the update's archive: {e}")))?;
            let raw = zf.name_raw().to_vec();
            let name = self.check(&raw)?;
            let mode = zf.unix_mode().unwrap_or(0);
            let kind = mode & 0o170_000;
            if raw.ends_with(b"/") || kind == 0o040_000 {
                self.dir(&name)?;
            } else if kind == 0 || kind == 0o100_000 {
                self.file(&name, mode, &mut zf)?;
            } else {
                return Err(UnpackError::Unsafe(format!("{name:?} is a {}", type_name(kind))));
            }
        }
        Ok(())
    }

    fn tar_gz(&mut self, archive: &Path) -> Result<(), UnpackError> {
        let mut ar = tar::Archive::new(MultiGzDecoder::new(io::BufReader::new(File::open(archive)?)));
        let entries = ar.entries().map_err(|e| UnpackError::Other(format!("the update's archive: {e}")))?;
        for entry in entries {
            let mut entry = entry.map_err(|e| UnpackError::Other(format!("the update's archive: {e}")))?;
            let kind = entry.header().entry_type();
            if kind == tar::EntryType::XGlobalHeader {
                // Metadata for what follows (a pax global header), not a file
                continue;
            }
            let raw = entry.path_bytes().into_owned();
            let name = self.check(&raw)?;
            let mode = entry.header().mode().unwrap_or(0o644);
            match kind {
                tar::EntryType::Directory => self.dir(&name)?,
                tar::EntryType::Regular => self.file(&name, mode, &mut entry)?,
                // Links (symbolic or hard), devices, FIFOs
                other => return Err(UnpackError::Unsafe(format!("{name:?} is of type {:?}", other.as_byte() as char))),
            }
        }
        Ok(())
    }
}

/// How many entries a zip's central directory lists (its end record's count, or the zip64 end record's), when the
/// records are found.
fn zip_entry_count(f: &mut File) -> io::Result<Option<u64>> {
    use std::io::{Seek, SeekFrom};
    const EOCD: [u8; 4] = [0x50, 0x4b, 0x05, 0x06];
    const LOCATOR: [u8; 4] = [0x50, 0x4b, 0x06, 0x07];
    const EOCD64: [u8; 4] = [0x50, 0x4b, 0x06, 0x06];
    let len = f.metadata()?.len();
    let tail_len = len.min(65_535 + 22);
    f.seek(SeekFrom::Start(len - tail_len))?;
    let mut tail = vec![0u8; usize::try_from(tail_len).unwrap_or(0)];
    f.read_exact(&mut tail)?;
    let Some(at) = tail.windows(4).rposition(|w| w == EOCD) else { return Ok(None) };
    let Some(eocd) = tail.get(at..at + 22) else { return Ok(None) };
    let n = u16::from_le_bytes([eocd[10], eocd[11]]);
    if n != 0xFFFF {
        return Ok(Some(n.into()));
    }
    let Some(loc) = at.checked_sub(20).and_then(|s| tail.get(s..at)) else { return Ok(None) };
    if loc[..4] != LOCATOR {
        return Ok(None);
    }
    let mut off = [0u8; 8];
    off.copy_from_slice(&loc[8..16]);
    f.seek(SeekFrom::Start(u64::from_le_bytes(off)))?;
    let mut rec = [0u8; 40];
    if f.read_exact(&mut rec).is_err() || rec[..4] != EOCD64 {
        return Ok(None);
    }
    let mut total = [0u8; 8];
    total.copy_from_slice(&rec[32..40]);
    Ok(Some(u64::from_le_bytes(total)))
}

fn type_name(kind: u32) -> &'static str {
    match kind {
        0o120_000 => "symbolic link",
        0o140_000 => "socket",
        0o060_000 => "device",
        0o020_000 => "character device",
        0o010_000 => "named pipe",
        _ => "special file",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_archive_paths() {
        for ok in ["LibreCorsa", "LibreCorsa/", "LibreCorsa/game/index.html", "a b/c"] {
            assert!(is_safe_archive_path(ok), "{ok}");
        }
        let long = "a/".repeat(257);
        for bad in ["", "/etc", "../x", "a/../b", "a/./b", "a//b", "a\\b", "C:/x", "a\u{1}b", "a\u{7f}", long.as_str()] {
            assert!(!is_safe_archive_path(bad), "{bad:?}");
        }
    }
}
