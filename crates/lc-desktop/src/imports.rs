//! The import folder: what is in it, as the Mods panel lists it (`launcher/imports.go`).
//!
//! The import folder is where a player puts another game's circuit or car, to be converted into a mod package by the
//! converter bundled with a release (`launcher/converter/build.mjs`). What is in it is recognised by what it holds,
//! wherever that is: a folder, a folder inside a folder with readmes and templates (`content/cars/<car>`), an archive,
//! an archive inside an archive. Each circuit or car found is an item of its own.
//!
//! Go reads the folder through `os.Root`; here every path goes through [`ConfinedDir`], which refuses a link at any
//! segment and keeps every path inside the import folder.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::fs::Metadata;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Instant, UNIX_EPOCH};

use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};

use crate::archives::{Archive, ArchiveError, ArchiveFormat, ArchiveMember, ConfinedDir, Limits, MAX_IMPORT_ENTRIES, UnpackWriter, is_archive_name, is_link, is_other_archive_name, sniff_archive};
use crate::guard::guarded;
use crate::jobs::options::ConverterOptions;

/// The README written into a new import folder (and a release's, by `build.mjs`).
pub const IMPORT_README: &str = include_str!("../../../launcher/import-readme.txt");

/// The importers (`scripts/mods/importers/<kind>.ts`) a folder can be recognised for. Released launchers and pages
/// name them too: they never change.
pub const KIND_AC_TRACK: &str = "ac-track";
/// A car of the original game.
pub const KIND_AC_CAR: &str = "ac-car";
/// A Speed Dreams circuit.
pub const KIND_SD_TRACK: &str = "sd-track";
/// A Speed Dreams car.
pub const KIND_SD_CAR: &str = "sd-car";
/// A circuit modelled in Blender: its .glb export beside its settings.
pub const KIND_BLENDER_TRACK: &str = "blender-track";
/// Nothing recognised.
pub const KIND_UNKNOWN: &str = "unknown";
/// An archive the launcher can't look into (yet: still being read, or of a format it doesn't read).
pub const KIND_ARCHIVE: &str = "archive";
/// Another file.
pub const KIND_FILE: &str = "file";
/// A link: not followed, so never converted.
pub const KIND_LINK: &str = "link";

/// One thing in the import folder, as the Mods panel lists it (Go's `importEntry`, same JSON). `kind`, `source` and
/// `available` describe it as a whole, as released pages read them: its one item's, the first of several, or what it
/// is when it holds none.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ImportEntry {
    /// Its name in the import folder.
    pub name: String,
    /// What it is (`KIND_*`).
    pub kind: String,
    /// The first item's path in the entry (its file for a Blender export's .glb), when there is one.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub source: String,
    /// False when the release's converter has no importer for the kind.
    pub available: bool,
    /// The entry's format when it is an archive (`"zip"`, `"7z"`, `"rar"`).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub archive: String,
    /// The circuits and cars found in it, each converted on its own.
    pub items: Vec<ImportItem>,
    /// Why what it holds can't be read (a password, a damaged archive), in the player's words.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub problem: String,
    /// An archive still being read: the list is asked for again shortly.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub scanning: bool,
}

/// One circuit or car found in an entry of the import folder (Go's `importItem`, same JSON).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ImportItem {
    /// Where it is in the entry: `""` for the entry itself, else forward-slash segments, an archive inside being one of
    /// them (`"pack.rar/content/cars/my_car"`). The launcher finds it again by it; the panel shows it.
    pub path: String,
    /// Its folder's name (an archive's, less the extension, when the item is all of it).
    pub name: String,
    /// What it is (`KIND_*`).
    pub kind: String,
    /// The release's converter has an importer for it.
    pub available: bool,
    /// It is unpacked to be converted.
    #[serde(rename = "inArchive", skip_serializing_if = "std::ops::Not::not")]
    pub in_archive: bool,
    /// The importer's input inside the folder, for an importer that takes a file (a Blender export's .glb).
    #[serde(skip)]
    pub file: String,
}

/// What the import folder's checks refuse, in Go's words (`errLinkInImport`, `errNoImporter`, `errBadImportArg`,
/// `errNoItem`, `errScanning`, and `checkImportTree`'s).
#[derive(Debug)]
#[non_exhaustive]
pub enum ImportError {
    /// This folder isn't one the converter knows.
    NoImporter,
    /// Not a folder in the import folder.
    BadImportArg,
    /// That circuit or car isn't in it any more.
    NoItem,
    /// An archive is still being read.
    Scanning,
    /// A folder (`name`) holds a link (at `path`, when known): the converter reads files by their paths, so a link
    /// could hand it a file from anywhere on the computer.
    Link {
        /// The folder, as the player knows it (empty: said by the caller).
        name: String,
        /// The link, in it.
        path: Option<String>,
    },
    /// A folder holds more files and folders than are walked.
    TooMany {
        /// The folder.
        name: String,
    },
    /// A folder holds something that is neither a file nor a folder (a device, a pipe).
    NotAFile {
        /// The folder.
        name: String,
        /// What it is, in it.
        path: String,
    },
    /// The folder couldn't be read.
    Io(io::Error),
}

impl fmt::Display for ImportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let lead = |f: &mut fmt::Formatter<'_>, name: &str| if name.is_empty() { Ok(()) } else { write!(f, "{name} ") };
        match self {
            Self::NoImporter => f.write_str("this folder isn't one the converter knows"),
            Self::BadImportArg => f.write_str("not a folder in the import folder"),
            Self::NoItem => f.write_str("that circuit or car isn't in it any more"),
            Self::Scanning => f.write_str("the launcher is still looking inside it: try again in a moment"),
            Self::Link { name, path } => {
                lead(f, name)?;
                f.write_str("holds a link")?;
                match path {
                    Some(p) => write!(f, " ({p}): copy the files themselves"),
                    None => Ok(()),
                }
            }
            Self::TooMany { name } => {
                lead(f, name)?;
                write!(f, "holds more than {MAX_IMPORT_ENTRIES} files and folders")
            }
            Self::NotAFile { name, path } => {
                lead(f, name)?;
                write!(f, "holds {path}, which is not a file")
            }
            Self::Io(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for ImportError {}

// ---------------------------------------------------------------------------------------------------------------------
// The folder and its README

/// Makes the import folder, with a README on what goes in it if it has none (or an earlier launcher's, unchanged). The
/// README is written whole (a temporary file renamed over it).
///
/// # Errors
/// When the folder can't be made or the README written.
pub fn make_import_dir(dir: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let readme = dir.join("README.txt");
    match std::fs::symlink_metadata(&readme) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Ok(m) if m.is_file() && !is_link(&m) && m.len() < 64 << 10 && earlier_readme(&readme) => {}
        _ => return Ok(()),
    }
    let text = crate::system_text(IMPORT_README);
    let tmp = dir.join(format!(".README.txt.{}.tmp", crate::random_hex(6)));
    let written = (|| {
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, &readme)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

/// The SHA-256s of the READMEs earlier launchers wrote (with LF line ends). One of them, as it was written, is replaced
/// by this launcher's (an old one says to unzip archives first); one the player changed stays.
const EARLIER_IMPORT_READMES: [&str; 2] = ["a51668fbdfc74e2b780707a5a01179cd59e2f8c7c8f03cc88245e0f374ca2478", "78208147afeb93145731e22ab5f7569d7c1d85ee78a4a6c41dd40cbd0cb2494f"];

/// Whether a README is one an earlier launcher wrote, unchanged.
fn earlier_readme(file: &Path) -> bool {
    let Ok(b) = std::fs::read(file) else {
        return false;
    };
    let mut lf = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\r' && b.get(i + 1) == Some(&b'\n') {
            i += 1;
            continue;
        }
        lf.push(b[i]);
        i += 1;
    }
    EARLIER_IMPORT_READMES.contains(&hex(&Sha256::digest(&lf)).as_str())
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Whether name can be a folder directly in the import folder: one path segment, no `.` or `..`, no hidden file,
/// separator, drive letter or control character, at most 255 bytes; on Windows, no name Windows can't create.
#[must_use]
pub fn valid_import_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 255 || name == "." || name == ".." || name.starts_with('.') {
        return false;
    }
    // On Windows also no device name (NUL.zip opens the device) and no trailing dot or space, which it drops
    !name.contains(['/', '\\', ':']) && !name.chars().any(char::is_control) && (!cfg!(windows) || crate::archives::portable_path(name))
}

/// name, or `"<name> (2)<ext>"` and on, the first not in the import folder (`None` past a hundred).
#[must_use]
pub fn free_import_name(root: &ConfinedDir, name: &str) -> Option<String> {
    let ext = name.rfind('.').map_or("", |i| &name[i..]);
    let stem = &name[..name.len() - ext.len()];
    for i in 1..=100 {
        let try_name = if i > 1 { format!("{stem} ({i}){ext}") } else { name.to_string() };
        if !valid_import_name(&try_name) {
            continue;
        }
        if matches!(root.lstat(&try_name), Err(e) if e.kind() == io::ErrorKind::NotFound) {
            return Some(try_name);
        }
    }
    None
}

/// What an archiver or a file manager adds that no package means to carry (`src/lib/mods/zip-reader.ts`
/// `isArchiveJunk`; a copy of `launcher/mods.go`'s).
#[must_use]
pub fn is_archive_junk(p: &str) -> bool {
    let base = p.rsplit('/').next().unwrap_or(p);
    p.starts_with("__MACOSX/") || p.contains("/__MACOSX/") || base == ".DS_Store" || base.eq_ignore_ascii_case("Thumbs.db")
}

// ---------------------------------------------------------------------------------------------------------------------
// Listing

/// Lists the import folder's entries, each with what it holds, sorted by name whatever the case. Hidden files and the
/// README are left out. Archives are read by the scanner: one not read by the deadline is listed as still scanning.
/// It blocks up to the deadline: call it off the async runtime.
///
/// # Errors
/// When the import folder can't be read.
pub fn list_imports(root: &ConfinedDir, importers: &[String], sc: &ArchiveScanner, deadline: Instant) -> io::Result<Vec<ImportEntry>> {
    let entries = root.read_dir("", usize::MAX)?;
    let mut list = Vec::new();
    for e in entries {
        if !valid_import_name(&e.name) || e.name.eq_ignore_ascii_case("README.txt") || is_archive_junk(&e.name) {
            continue;
        }
        list.push(detect_import(root, &e.name, importers, sc, deadline));
    }
    sc.forget_unused();
    list.sort_by_cached_key(|e| e.name.to_lowercase());
    Ok(list)
}

/// Recognises one entry of the import folder: what it is, and the circuits and cars in it. It never follows a link: a
/// folder that is one, or that holds one where it is looked at, isn't looked into.
#[must_use]
pub fn detect_import(root: &ConfinedDir, name: &str, importers: &[String], sc: &ArchiveScanner, deadline: Instant) -> ImportEntry {
    let mut entry = ImportEntry { name: name.to_string(), kind: KIND_UNKNOWN.to_string(), ..ImportEntry::default() };
    let Ok(info) = root.lstat(name) else {
        return entry;
    };
    if is_link(&info) {
        entry.kind = KIND_LINK.to_string();
        return entry;
    } else if info.is_file() {
        let format = root.read_head(name, 8).and_then(|h| sniff_archive(&h));
        if let Some(format) = format {
            entry.kind = KIND_ARCHIVE.to_string();
            entry.archive = format.as_str().to_string();
            let Some(scan) = sc.scan(name, &info, format, deadline) else {
                entry.scanning = true;
                return entry;
            };
            entry.problem = sentence(&scan.problem);
            entry.items.clone_from(&scan.items);
            for it in &mut entry.items {
                it.in_archive = true;
            }
        } else if is_other_archive_name(name) {
            entry.kind = KIND_ARCHIVE.to_string();
            entry.problem = "The launcher unpacks .zip, .7z and .rar archives: unpack this one yourself into a folder here.".to_string();
            return entry;
        } else if is_archive_name(name) {
            entry.kind = KIND_ARCHIVE.to_string();
            entry.problem = "It isn't the archive its name says: it may be damaged, cut short or still downloading.".to_string();
            return entry;
        } else {
            entry.kind = KIND_FILE.to_string();
            return entry;
        }
    } else if info.is_dir() {
        let Ok(sub) = root.sub(name) else {
            return entry;
        };
        let (found, archives) = find_items(&RootTree(&sub), name);
        entry.items = found;
        // Archives in the folder (a download unpacked once, holding the archive with the car): looked into in turn
        for rel in archives {
            let Ok(ainfo) = sub.lstat(&rel) else { continue };
            if is_link(&ainfo) || !ainfo.is_file() {
                continue;
            }
            let Some(format) = sub.read_head(&rel, 8).and_then(|h| sniff_archive(&h)) else {
                continue;
            };
            let Some(scan) = sc.scan(&format!("{name}/{rel}"), &ainfo, format, deadline) else {
                entry.scanning = true;
                continue;
            };
            for it in &scan.items {
                let mut it = it.clone();
                it.path = join_item_path(&rel, &it.path);
                it.in_archive = true;
                entry.items.push(it);
            }
            if !scan.problem.is_empty() && entry.problem.is_empty() {
                entry.problem = sentence(&format!("{} (in {})", scan.problem, base_name(&rel)));
            }
        }
        // Nothing to convert: what it holds instead, when that tells
        if entry.items.is_empty() && entry.problem.is_empty() && !entry.scanning {
            entry.problem = describe_unknown(&RootTree(&sub));
        }
        // A version of another car that keeps no model of its own, whose parent is another entry of the import folder
        if entry.items.is_empty() && parent_car(&RootTree(&sub), "").is_some_and(|p| is_car_with_model(&RootTree(root), "", &p)) {
            entry.items = vec![ImportItem { name: name.to_string(), kind: KIND_AC_CAR.to_string(), ..ImportItem::default() }];
            entry.problem.clear();
        }
    } else {
        return entry;
    }
    entry.items.truncate(MAX_ITEMS);
    for it in &mut entry.items {
        it.available = importers.contains(&it.kind);
    }
    if let Some(first) = entry.items.first() {
        entry.kind.clone_from(&first.kind);
        entry.available = first.available;
        entry.source = join_item_path(name, &first.path);
        if !first.file.is_empty() {
            entry.source = format!("{}/{}", entry.source, first.file);
        }
    }
    entry
}

/// The circuits and cars listed for one entry (a pack of thousands lists its first ones).
pub const MAX_ITEMS: usize = 500;

/// Joins an item's path to the folder or archive it is in.
#[must_use]
pub fn join_item_path(dir: &str, p: &str) -> String {
    match (dir.is_empty(), p.is_empty()) {
        (true, _) => p.to_string(),
        (_, true) => dir.to_string(),
        _ => format!("{dir}/{p}"),
    }
}

/// The last segment of a slash path.
fn base_name(p: &str) -> &str {
    p.rsplit('/').next().unwrap_or(p)
}

/// The folder of a slash path (`""` for the top).
fn dir_name(p: &str) -> &str {
    p.rsplit_once('/').map_or("", |(d, _)| d)
}

/// The extension of a name, its dot included (`""` when it has none).
fn ext_of(name: &str) -> &str {
    name.rfind('.').map_or("", |i| &name[i..])
}

/// An archive's name less its extension: the folder name of an item that is the whole archive.
#[must_use]
pub fn archive_base(name: &str) -> String {
    let base = base_name(name);
    let ext = ext_of(base);
    if !ext.is_empty() && base.len() > ext.len() { base[..base.len() - ext.len()].to_string() } else { base.to_string() }
}

/// Makes a reason a sentence for the panel: its first letter up, a full stop at its end.
#[must_use]
pub fn sentence(reason: &str) -> String {
    let s = reason.trim();
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return String::new();
    };
    let mut out: String = first.to_uppercase().collect();
    out.push_str(chars.as_str());
    if !out.ends_with('.') {
        out.push('.');
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------------
// Trees: folders and archives alike

/// One entry of a tree's folder. A link, or anything else that isn't a plain file or folder, is neither `dir` nor
/// `regular`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TreeEntry {
    /// Its name.
    pub name: String,
    /// A folder.
    pub dir: bool,
    /// A plain file.
    pub regular: bool,
}

/// A tree of folders a circuit or a car is recognised in: a folder of the import folder (links never followed) or an
/// archive's directory.
pub trait ImportTree {
    /// A folder's entries (`""` for the top), sorted by name.
    fn list(&self, dir: &str) -> Vec<TreeEntry>;
    /// Up to `n` bytes of a file (`None` when it can't be read).
    fn head(&self, file: &str, n: u64) -> Option<Vec<u8>>;
}

/// A folder, through a [`ConfinedDir`].
#[derive(Clone, Copy, Debug)]
pub struct RootTree<'a>(pub &'a ConfinedDir);

impl ImportTree for RootTree<'_> {
    fn list(&self, dir: &str) -> Vec<TreeEntry> {
        self.0.read_dir(dir, 4096).unwrap_or_default().into_iter().map(|e| TreeEntry { name: e.name, dir: e.dir, regular: e.regular }).collect()
    }
    fn head(&self, file: &str, n: u64) -> Option<Vec<u8>> {
        self.0.read_head(file, n)
    }
}

/// An archive's directory as folders, its folders made from its files' paths (an archive may list a file without its
/// folder). Links and names left out of unpacking are left out here too.
#[derive(Debug)]
pub struct ArchiveTree<'a> {
    /// The archive.
    pub archive: &'a Archive,
    /// Each folder's entries, sorted by name.
    pub children: BTreeMap<String, Vec<TreeEntry>>,
    /// Its files by path (the first of a name listed twice).
    pub files: BTreeMap<String, ArchiveMember>,
    /// Its folders (`""` the top).
    pub dirs: BTreeSet<String>,
}

impl<'a> ArchiveTree<'a> {
    /// The tree of an archive's directory.
    #[must_use]
    pub fn new(a: &'a Archive) -> Self {
        let mut t = Self { archive: a, children: BTreeMap::new(), files: BTreeMap::new(), dirs: BTreeSet::from([String::new()]) };
        for e in &a.entries {
            if e.dir {
                t.add_dir(&e.path);
                continue;
            }
            if e.link || e.skipped {
                continue;
            }
            let parent = dir_name(&e.path);
            t.add_dir(parent);
            if t.files.contains_key(&e.path) || t.dirs.contains(&e.path) {
                continue;
            }
            t.files.insert(e.path.clone(), e.clone());
            t.children.entry(parent.to_string()).or_default().push(TreeEntry { name: base_name(&e.path).to_string(), dir: false, regular: true });
        }
        for c in t.children.values_mut() {
            c.sort_by(|a, b| a.name.cmp(&b.name));
        }
        t
    }

    fn add_dir(&mut self, p: &str) {
        let mut p = p;
        while !p.is_empty() && !self.dirs.contains(p) {
            self.dirs.insert(p.to_string());
            let parent = dir_name(p);
            self.children.entry(parent.to_string()).or_default().push(TreeEntry { name: base_name(p).to_string(), dir: true, regular: false });
            p = parent;
        }
    }
}

impl ImportTree for ArchiveTree<'_> {
    fn list(&self, dir: &str) -> Vec<TreeEntry> {
        self.children.get(dir).cloned().unwrap_or_default()
    }
    fn head(&self, file: &str, n: u64) -> Option<Vec<u8>> {
        let e = self.files.get(file)?;
        if e.size > 4 << 20 {
            return None;
        }
        self.archive.read_head(e, n)
    }
}

/// How deep the walk through a folder looking for circuits and cars goes.
const MAX_FIND_DEPTH: usize = 8;
/// How many entries it reads in all.
const MAX_FIND_ENTRIES: usize = 50_000;

/// Finds the circuits and cars in a tree: a folder recognised as one is an item (and not looked into further: a
/// circuit's layouts are its own), any other folder is looked into. `top` names the tree's own folder (an item that is
/// the whole tree takes its name). Archives met on the way are returned, to be looked into in turn.
#[must_use]
pub fn find_items(t: &dyn ImportTree, top: &str) -> (Vec<ImportItem>, Vec<String>) {
    struct Walk<'t> {
        t: &'t dyn ImportTree,
        top: &'t str,
        budget: isize,
        items: Vec<ImportItem>,
        archives: Vec<String>,
    }
    fn walk(w: &mut Walk<'_>, dir: &str, depth: usize) {
        let (kind, file) = detect_folder(w.t, dir);
        if kind != KIND_UNKNOWN {
            let name = if dir.is_empty() { w.top.to_string() } else { base_name(dir).to_string() };
            w.items.push(ImportItem { path: dir.to_string(), name, kind: kind.to_string(), file, ..ImportItem::default() });
            return;
        }
        if depth >= MAX_FIND_DEPTH || w.budget <= 0 || w.items.len() >= MAX_ITEMS {
            return;
        }
        let entries = w.t.list(dir);
        w.budget -= isize::try_from(entries.len()).unwrap_or(isize::MAX);
        for e in entries {
            if e.name.starts_with('.') || is_archive_junk(&e.name) || e.name == "__MACOSX" {
                continue;
            }
            let p = join_item_path(dir, &e.name);
            if e.dir {
                walk(w, &p, depth + 1);
            } else if e.regular && is_archive_name(&e.name) {
                w.archives.push(p);
            }
        }
    }
    let mut w = Walk { t, top, budget: MAX_FIND_ENTRIES as isize, items: Vec::new(), archives: Vec::new() };
    walk(&mut w, "", 0);
    (w.items, w.archives)
}

/// Unicode-insensitive name comparison (Go's `strings.EqualFold`, near enough for file names).
pub(crate) fn eq_fold(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b) || a.chars().flat_map(char::to_lowercase).eq(b.chars().flat_map(char::to_lowercase))
}

/// Recognises a folder of a tree by its own files (and its `ui/` and `data/` folders): the importer's kind, and for an
/// importer that takes a file rather than the folder (a Blender export's .glb) that file.
#[must_use]
pub fn detect_folder(t: &dyn ImportTree, dir: &str) -> (&'static str, String) {
    let mut files = Vec::new();
    let mut dirs = Vec::new();
    for e in t.list(dir) {
        if e.dir {
            dirs.push(e.name);
        } else if e.regular {
            files.push(e.name);
        }
    }
    let has = |name: &str| files.iter().any(|f| eq_fold(f, name));
    let find_dir = |name: &str| dirs.iter().find(|d| eq_fold(d, name)).cloned();
    let with_ext = |ext: &str| files.iter().filter(|f| eq_fold(ext_of(f), ext)).cloned().collect::<Vec<_>>();
    let regular_in = |sub: &str, name: &str| t.list(sub).iter().any(|e| e.regular && eq_fold(&e.name, name));
    let kn5 = !with_ext(".kn5").is_empty();

    // The original game's car: its data (packed or not) and its model, or, for a version of another car that keeps none of
    // its own, that car's folder beside it
    let in_data = |name: &str| find_dir("data").is_some_and(|d| regular_in(&join_item_path(dir, &d), name));
    if (has("data.acd") || in_data("car.ini")) && (kn5 || (!dir.is_empty() && parent_car(t, dir).is_some_and(|p| is_car_with_model(t, dir_name(dir), &p)))) {
        return (KIND_AC_CAR, String::new());
    }
    // Its circuit: its model (or the list of its models) and its page in the game's menu, in ui/ or in a layout's
    // folder of ui/
    let models_ini = files.iter().any(|f| {
        let l = f.to_lowercase();
        l.starts_with("models") && l.ends_with(".ini")
    });
    if let (true, Some(ui)) = (kn5 || models_ini, find_dir("ui")) {
        let ui_dir = join_item_path(dir, &ui);
        if regular_in(&ui_dir, "ui_track.json") || t.list(&ui_dir).iter().any(|e| e.dir && regular_in(&join_item_path(&ui_dir, &e.name), "ui_track.json")) {
            return (KIND_AC_TRACK, String::new());
        }
    }
    // ... or, its page missing, its model beside the lane its AI drives or its surfaces
    let lane = || find_dir("ai").map(|d| join_item_path(dir, &d)).is_some_and(|ai| regular_in(&ai, "fast_lane.ai") || regular_in(&ai, "fast_lane.aip"));
    if kn5 && (lane() || in_data("surfaces.ini")) {
        return (KIND_AC_TRACK, String::new());
    }
    // Speed Dreams: a track definition, or a car's settings with a Car section beside its model
    for x in with_ext(".xml") {
        let head = t.head(&join_item_path(dir, &x), 64 * 1024).unwrap_or_default();
        if tag_has_attr(&head, b"params", b"type", b"trackdef") {
            return (KIND_SD_TRACK, String::new());
        }
        if tag_has_attr(&head, b"section", b"name", b"car") && (!with_ext(".acc").is_empty() || !with_ext(".ac").is_empty()) {
            return (KIND_SD_CAR, String::new());
        }
    }
    // A circuit modelled in Blender: its .glb export beside its settings, named alike
    for g in with_ext(".glb") {
        let stem = &g[..g.len() - ext_of(&g).len()];
        if has(&format!("{stem}.json")) {
            return (KIND_BLENDER_TRACK, g);
        }
    }
    (KIND_UNKNOWN, String::new())
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn starts_with_fold(s: &[u8], prefix: &[u8]) -> bool {
    s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix)
}

/// Whether `text` has a tag `<tag …>` with `attr="value"` (either quote) before its `>`, ignoring ASCII case: Go's
/// `(?is)<tag\b[^>]*\battr\s*=\s*["']value["']`.
fn tag_has_attr(text: &[u8], tag: &[u8], attr: &[u8], value: &[u8]) -> bool {
    let space = |b: u8| matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0c);
    let n = text.len();
    for i in 0..n {
        if text[i] != b'<' || !starts_with_fold(&text[i + 1..], tag) {
            continue;
        }
        let after = i + 1 + tag.len();
        if after < n && is_word(text[after]) {
            continue;
        }
        let end = text[after..].iter().position(|&b| b == b'>').map_or(n, |p| after + p);
        for j in after..end {
            if !starts_with_fold(&text[j..end], attr) || (j > 0 && is_word(text[j - 1])) {
                continue;
            }
            let mut k = j + attr.len();
            while k < end && space(text[k]) {
                k += 1;
            }
            if k >= end || text[k] != b'=' {
                continue;
            }
            k += 1;
            while k < end && space(text[k]) {
                k += 1;
            }
            if k >= end || !matches!(text[k], b'"' | b'\'') {
                continue;
            }
            k += 1;
            if starts_with_fold(&text[k..end], value) && matches!(text.get(k + value.len()), Some(b'"' | b'\'')) && k + value.len() < end {
                return true;
            }
        }
    }
    false
}

/// `launcher/imports.go`, where what [`describe_unknown`] says is written with the original game's name. It is read a
/// line at a time, for a checkout may have given it either line end: one look across a line end and a build from such a
/// checkout has no words.
struct GoImports<'a>(&'a str);

const GO_IMPORTS: GoImports<'static> = GoImports(include_str!("../../../launcher/imports.go"));

/// The strings a line of Go quotes, in order (none of those read here holds an escape).
fn quoted(line: &str) -> Vec<&str> {
    line.split('"').skip(1).step_by(2).collect()
}

impl<'a> GoImports<'a> {
    /// What `describeUnknown` answers in the case `case` of its last switch: the pieces around the word it puts in, one
    /// piece when it puts in none.
    fn unknown(&self, case: &str) -> Vec<&'a str> {
        let body = self.0.split_once("func describeUnknown(").map_or("", |(_, b)| b);
        let body = body.split_once("walk(\"\", 0)").map_or("", |(_, b)| b);
        let mut lines = body.lines().map(str::trim);
        if lines.any(|l| l == case) { lines.next().map(quoted).unwrap_or_default() } else { Vec::new() }
    }

    /// `alreadyAPackage`.
    fn package(&self) -> &'a str {
        self.0.lines().find(|l| l.starts_with("const alreadyAPackage = ")).and_then(|l| quoted(l).first().copied()).unwrap_or_default()
    }

    /// `otherGame`: the game each extension is made for.
    fn games(&self) -> BTreeMap<&'a str, &'a str> {
        let mut games = BTreeMap::new();
        let mut exts = Vec::new();
        let body = self.0.split_once("func otherGame(").map_or("", |(_, b)| b);
        for l in body.lines().map(str::trim).take_while(|l| *l != "}") {
            if l.starts_with("case ") {
                exts = quoted(l);
            } else if l.starts_with("return ") {
                games.extend(exts.drain(..).zip(std::iter::repeat(quoted(l).first().copied().unwrap_or_default())));
            }
        }
        games
    }
}

fn unknown_text(case: &str) -> Vec<&'static str> {
    GO_IMPORTS.unknown(case)
}

/// What a package already made for the game is told.
fn already_a_package() -> &'static str {
    GO_IMPORTS.package()
}

/// The game a file of the extension `ext` (lowercase, with its dot) is made for, when that tells.
fn other_game(ext: &str) -> Option<&'static str> {
    static GAMES: LazyLock<BTreeMap<&'static str, &'static str>> = LazyLock::new(|| GO_IMPORTS.games());
    GAMES.get(ext).copied()
}

/// What follows each `"key": "` in `text` (the key's letters in either case with `fold`): its value and all after it.
fn json_value<'a>(text: &'a [u8], key: &str, fold: bool) -> impl Iterator<Item = &'a [u8]> {
    let key = format!("\"{key}\"").into_bytes();
    (0..text.len()).filter_map(move |i| {
        let at = text.get(i..i + key.len())?;
        if !(at == key.as_slice() || fold && at.eq_ignore_ascii_case(&key)) {
            return None;
        }
        let space = |b: &u8| matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0c);
        let skip = |t: &'a [u8]| &t[t.iter().position(|b| !space(b)).unwrap_or(t.len())..];
        let rest = skip(&text[i + key.len()..]).strip_prefix(b":")?;
        skip(rest).strip_prefix(b"\"")
    })
}

/// The car a car's page names as its parent (`"parent": "stock_car"`): the car this one is a version of. Read by its
/// text, since many mods' pages aren't quite JSON: Go's `(?i)"parent"\s*:\s*"([^"\r\n]{1,120})"`.
fn page_parent(page: &[u8]) -> Option<String> {
    json_value(page, "parent", true).find_map(|v| {
        let end = v.iter().position(|b| matches!(b, b'"' | b'\r' | b'\n'))?;
        let name = String::from_utf8_lossy(&v[..end]).into_owned();
        (v[end] == b'"' && (1..=120).contains(&name.chars().count())).then_some(name)
    })
}

/// Whether a `mod.json` is a package's made for the game, by its text: Go's
/// `(?s)^\s*\{.*"id"\s*:\s*"[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*"`.
fn is_package_manifest(text: &[u8]) -> bool {
    let word = |p: &[u8]| {
        let first = p.first().is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
        first && p.iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
    };
    text.iter().find(|b| !matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0c)) == Some(&b'{')
        && json_value(text, "id", false).any(|v| {
            let id = v.iter().position(|&b| b == b'"').map_or(&[][..], |n| &v[..n]);
            id.iter().position(|&b| b == b'.').is_some_and(|dot| word(&id[..dot]) && word(&id[dot + 1..]))
        })
}

/// The car the car folder `dir` of `t` is a version of, when it has car data and no model of its own (`None` when it
/// has a model, no data, or names no parent).
fn parent_car(t: &dyn ImportTree, dir: &str) -> Option<String> {
    let (mut ui, mut data, mut packed) = (None, None, false);
    for e in t.list(dir) {
        let l = e.name.to_lowercase();
        if e.regular && l.ends_with(".kn5") {
            return None;
        } else if e.regular && l == "data.acd" {
            packed = true;
        } else if e.dir && l == "ui" {
            ui = Some(join_item_path(dir, &e.name));
        } else if e.dir && l == "data" {
            data = Some(join_item_path(dir, &e.name));
        }
    }
    let named = |sub: Option<String>, name: &str| {
        let sub = sub?;
        t.list(&sub).into_iter().find(|e| e.regular && eq_fold(&e.name, name)).map(|e| join_item_path(&sub, &e.name))
    };
    let page = named(ui, "ui_car.json")?;
    if !packed && named(data, "car.ini").is_none() {
        return None;
    }
    page_parent(&t.head(&page, 256 * 1024)?).filter(|p| valid_import_name(p))
}

/// Whether the folder `dir` of `t` holds a car folder named `name` (whatever its case) with a model.
fn is_car_with_model(t: &dyn ImportTree, dir: &str, name: &str) -> bool {
    let car = t.list(dir).into_iter().find(|e| e.dir && eq_fold(&e.name, name));
    car.is_some_and(|c| t.list(&join_item_path(dir, &c.name)).iter().any(|f| f.regular && eq_fold(ext_of(&f.name), ".kn5")))
}

/// Says what a download with no circuit or car in it holds instead, from what players pass around beside cars and
/// circuits: a package that needs no converting, an update for a car or a circuit (its data without its model), a model
/// without the files that make it a car or a circuit, liveries, sounds, a mod for another game, an app, an extension's
/// add-on, the original game's manager's presets, or an installer. Empty when nothing tells.
#[must_use]
pub fn describe_unknown(t: &dyn ImportTree) -> String {
    #[derive(Default)]
    struct Seen {
        package: bool,
        kn5: bool,
        car_data: bool,
        track_data: bool,
        skins: bool,
        sounds: bool,
        apps: bool,
        extension: bool,
        presets: bool,
        files: bool,
        game: Option<&'static str>,
        installer: Option<String>,
        budget: isize,
    }
    fn walk(t: &dyn ImportTree, s: &mut Seen, dir: &str, depth: usize) {
        let entries = t.list(dir);
        s.budget -= isize::try_from(entries.len()).unwrap_or(isize::MAX);
        let within = base_name(dir).to_lowercase();
        for e in entries {
            let l = e.name.to_lowercase();
            let p = join_item_path(dir, &e.name);
            s.files |= e.regular;
            if e.regular && l.ends_with(".kn5") {
                s.kn5 = true;
            } else if e.regular && (l == "data.acd" || (l == "car.ini" && within == "data")) {
                s.car_data = true;
            } else if e.regular && (l == "ui_track.json" || l == "surfaces.ini" || l.starts_with("fast_lane.ai") || (within == "ai" && l.ends_with(".ai"))) {
                s.track_data = true;
            } else if e.regular && matches!(l.as_str(), "skin.ini" | "ui_skin.json" | "livery.png") {
                s.skins = true;
            } else if e.regular && l.ends_with(".bank") {
                s.sounds = true;
            } else if e.regular && l.ends_with(".cmpreset") {
                s.presets = true;
            } else if e.regular && l == "mod.json" && t.head(&p, 64 * 1024).is_some_and(|b| is_package_manifest(&b)) {
                s.package = true;
            } else if e.regular && (l.ends_with(".exe") || l.ends_with(".msi")) && s.installer.is_none() {
                s.installer = Some(e.name.clone());
            } else if e.regular && s.game.is_none() {
                s.game = other_game(ext_of(&l));
            } else if e.dir && l == "skins" {
                s.skins = true;
            } else if e.dir && l == "apps" && t.list(&p).iter().any(|x| x.dir && (eq_fold(&x.name, "lua") || eq_fold(&x.name, "python"))) {
                s.apps = true;
            } else if e.dir && l == "extension" {
                s.extension = true;
            } else if e.dir && l == "content manager" {
                s.presets = true;
            }
            if e.dir && depth < MAX_FIND_DEPTH && s.budget > 0 && !e.name.starts_with('.') && e.name != "__MACOSX" {
                walk(t, s, &p, depth + 1);
            }
        }
    }
    let mut s = Seen { budget: MAX_FIND_ENTRIES as isize, ..Seen::default() };
    walk(t, &mut s, "", 0);
    let says = |case: &str| unknown_text(case).concat();
    if s.package {
        already_a_package().to_string()
    } else if s.car_data && !s.kn5 {
        says("case carData && !kn5:")
    } else if s.kn5 {
        says("case kn5:")
    } else if s.track_data {
        says("case trackData:")
    } else if s.skins {
        says("case skins:")
    } else if s.sounds {
        says("case sounds:")
    } else if let Some(game) = s.game {
        unknown_text("case game != \"\":").join(game)
    } else if s.apps {
        says("case apps:")
    } else if s.extension {
        says("case extension:")
    } else if s.presets {
        says("case cmPresets:")
    } else if let Some(installer) = s.installer {
        unknown_text("case installer != \"\":").join(installer.as_str())
    } else if !s.files {
        says("case !files:")
    } else {
        String::new()
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The scanner

/// Makes a private folder to unpack an archive found inside an archive into (removed once read).
pub type TmpDirFn = dyn Fn() -> io::Result<PathBuf> + Send + Sync;

/// What one archive holds.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ScanResult {
    /// The circuits and cars in it.
    pub items: Vec<ImportItem>,
    /// Why some or all of it couldn't be read (or what it holds instead), unworded: [`sentence`] makes it the panel's.
    pub problem: String,
}

struct Scan {
    result: Mutex<Option<Arc<ScanResult>>>,
    done: Condvar,
    /// Asked for by the latest list (one that isn't is forgotten)
    used: AtomicBool,
}

struct ScannerInner {
    import_dir: PathBuf,
    tmp_dir: Option<Box<TmpDirFn>>,
    limits: Limits,
    closed: AtomicBool,
    /// Archives being read now, at most SLOTS
    busy: Mutex<usize>,
    freed: Condvar,
    scans: Mutex<BTreeMap<String, Arc<Scan>>>,
}

/// Archives read at once.
const SLOTS: usize = 2;

/// How many archives deep a circuit or a car is looked for (an archive in an archive in an archive).
pub const MAX_ARCHIVE_DEPTH: usize = 3;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Reads the archives of the import folder in the background (two at once, each on a thread of its own), and
/// remembers what each holds while it keeps its size and time. Reading a directory is quick; an archive inside an
/// archive has to be unpacked (into a private folder, then removed) to be read, which can take a while, so the list
/// doesn't wait for it. Clones share one scanner.
#[derive(Clone)]
pub struct ArchiveScanner {
    inner: Arc<ScannerInner>,
}

impl fmt::Debug for ArchiveScanner {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ArchiveScanner").field("import_dir", &self.inner.import_dir).finish_non_exhaustive()
    }
}

impl ArchiveScanner {
    /// A scanner of the import folder at `import_dir`; `tmp_dir` makes the private folders archives inside archives
    /// are unpacked into (`None`: those aren't looked into).
    #[must_use]
    pub fn new(import_dir: impl Into<PathBuf>, tmp_dir: Option<Box<TmpDirFn>>) -> Self {
        Self::with_limits(import_dir, tmp_dir, Limits::default())
    }

    /// As [`ArchiveScanner::new`], with other bounds.
    #[must_use]
    pub fn with_limits(import_dir: impl Into<PathBuf>, tmp_dir: Option<Box<TmpDirFn>>, limits: Limits) -> Self {
        Self {
            inner: Arc::new(ScannerInner {
                import_dir: import_dir.into(),
                tmp_dir,
                limits,
                closed: AtomicBool::new(false),
                busy: Mutex::new(0),
                freed: Condvar::new(),
                scans: Mutex::new(BTreeMap::new()),
            }),
        }
    }

    /// Stops the archives being read (those waiting their turn end with "the launcher is closing").
    pub fn close(&self) {
        self.inner.closed.store(true, Ordering::SeqCst);
        let _busy = lock(&self.inner.busy);
        self.inner.freed.notify_all();
    }

    /// What the archive at `rel` (in the import folder, `meta` its metadata) holds, read now or remembered; `None`
    /// when it isn't read by the deadline (it goes on reading).
    #[must_use]
    pub fn scan(&self, rel: &str, meta: &Metadata, format: ArchiveFormat, deadline: Instant) -> Option<Arc<ScanResult>> {
        let nanos = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
        let key = format!("{rel}\0{}\0{nanos}\0{format}", meta.len());
        let scan = {
            let mut scans = lock(&self.inner.scans);
            let scan = scans.entry(key).or_insert_with(|| {
                let s = Arc::new(Scan { result: Mutex::new(None), done: Condvar::new(), used: AtomicBool::new(false) });
                let (inner, s2, rel) = (Arc::clone(&self.inner), Arc::clone(&s), rel.to_string());
                let spawned = std::thread::Builder::new().name("lc-archive-scan".into()).spawn(move || inner.run(&s2, &rel, format));
                if let Err(e) = spawned {
                    finish(&s, ScanResult { items: Vec::new(), problem: e.to_string() });
                }
                s
            });
            scan.used.store(true, Ordering::SeqCst);
            Arc::clone(scan)
        };
        let mut result = lock(&scan.result);
        loop {
            if let Some(r) = &*result {
                return Some(Arc::clone(r));
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            result = scan.done.wait_timeout(result, left).unwrap_or_else(PoisonError::into_inner).0;
        }
    }

    /// Forgets the archives the latest list didn't ask for (taken out, or changed) once read.
    pub fn forget_unused(&self) {
        lock(&self.inner.scans).retain(|_, s| {
            let done = lock(&s.result).is_some();
            let keep = !done || s.used.load(Ordering::SeqCst);
            s.used.store(false, Ordering::SeqCst);
            keep
        });
    }
}

fn finish(s: &Scan, r: ScanResult) {
    let mut result = lock(&s.result);
    if result.is_none() {
        *result = Some(Arc::new(r));
    }
    s.done.notify_all();
}

/// Ends a scan however its thread ends (a panic included), and gives its slot back.
struct ScanGuard<'a> {
    inner: &'a ScannerInner,
    scan: &'a Scan,
    slot: bool,
}

impl Drop for ScanGuard<'_> {
    fn drop(&mut self) {
        finish(self.scan, ScanResult { items: Vec::new(), problem: "it couldn't be read".into() });
        if self.slot {
            let mut busy = lock(&self.inner.busy);
            *busy -= 1;
            self.inner.freed.notify_all();
        }
    }
}

/// Why an archive gave nothing, or not all of it.
enum Trouble {
    /// It, or an archive inside it, can't be read.
    Unread(String),
    /// It holds no circuit or car: what it holds instead ([`describe_unknown`]).
    Instead(String),
}

impl Trouble {
    fn into_text(self) -> String {
        match self {
            Self::Unread(s) | Self::Instead(s) => s,
        }
    }
}

impl From<ArchiveError> for Trouble {
    fn from(e: ArchiveError) -> Self {
        Self::Unread(e.to_string())
    }
}

impl From<io::Error> for Trouble {
    fn from(e: io::Error) -> Self {
        Self::Unread(e.to_string())
    }
}

impl ScannerInner {
    fn run(&self, scan: &Scan, rel: &str, format: ArchiveFormat) {
        let mut guard = ScanGuard { inner: self, scan, slot: false };
        {
            let mut busy = lock(&self.busy);
            while *busy >= SLOTS && !self.closed.load(Ordering::SeqCst) {
                busy = self.freed.wait(busy).unwrap_or_else(PoisonError::into_inner);
            }
            if self.closed.load(Ordering::SeqCst) {
                drop(busy);
                finish(scan, ScanResult { items: Vec::new(), problem: "the launcher is closing".into() });
                return;
            }
            *busy += 1;
            guard.slot = true;
        }
        let r = match ConfinedDir::open(&self.import_dir) {
            Err(e) => ScanResult { items: Vec::new(), problem: e.to_string() },
            // A library reading a damaged archive can panic: that archive's problem, never the launcher's end
            Ok(root) => match guarded(|| self.look(&root, rel, format, 0)) {
                Ok((items, problem)) => ScanResult { items, problem: problem.map(Trouble::into_text).unwrap_or_default() },
                Err(_) => ScanResult { items: Vec::new(), problem: ArchiveError::damaged("its files can't be made out", false).to_string() },
            },
        };
        finish(scan, r);
    }

    /// Reads the archive `name` in dir, and those inside it, for circuits and cars.
    fn look(&self, dir: &ConfinedDir, name: &str, format: ArchiveFormat, depth: usize) -> (Vec<ImportItem>, Option<Trouble>) {
        let a = match Archive::open(dir, name, format, &self.limits) {
            Ok(a) => a,
            Err(e) => return (Vec::new(), Some(e.into())),
        };
        if a.encrypted {
            return (Vec::new(), Some(ArchiveError::Encrypted.into()));
        }
        if let Some(u) = &a.unsafe_name {
            return (Vec::new(), Some(ArchiveError::Unsafe(u.clone()).into()));
        }
        let tree = ArchiveTree::new(&a);
        let (mut items, inner) = find_items(&tree, &archive_base(name));
        // What an archive inside it holds instead of a circuit or a car
        let mut within: Option<String> = None;
        let mut problem = None;
        if depth + 1 < MAX_ARCHIVE_DEPTH && self.tmp_dir.is_some() {
            for rel in &inner {
                if self.closed.load(Ordering::SeqCst) {
                    return (items, None);
                }
                let Some(e) = tree.files.get(rel) else { continue };
                let (found, trouble) = self.look_inside(&a, e, depth);
                for mut it in found {
                    it.path = join_item_path(rel, &it.path);
                    items.push(it);
                }
                match trouble {
                    // No fault of the download's: told only when there is nothing to convert in the rest of it either
                    Some(Trouble::Instead(what)) if within.is_none() || what == already_a_package() => within = Some(what),
                    Some(Trouble::Unread(err)) if problem.is_none() => problem = Some(Trouble::Unread(format!("{err} (in {})", base_name(rel)))),
                    _ => {}
                }
            }
        }
        // Nothing to convert in it: what it holds instead, when that tells, else what an archive inside it does
        if items.is_empty() && problem.is_none() {
            let what = describe_unknown(&tree);
            let says = if what.is_empty() { within } else { Some(what) };
            problem = says.map(Trouble::Instead);
        }
        (items, problem)
    }

    /// Unpacks one archive found inside `a` (into a private folder, removed afterwards) and reads it.
    fn look_inside(&self, a: &Archive, e: &ArchiveMember, depth: usize) -> (Vec<ImportItem>, Option<Trouble>) {
        if e.size > self.limits.max_nested_archive {
            return (Vec::new(), Some(ArchiveError::TooBig(None).into()));
        }
        let Some(make) = &self.tmp_dir else {
            return (Vec::new(), None);
        };
        let dir = match make() {
            Ok(d) => d,
            Err(err) => return (Vec::new(), Some(err.into())),
        };
        struct Remove(PathBuf);
        impl Drop for Remove {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _remove = Remove(dir.clone());
        let tmp = match ConfinedDir::open(&dir) {
            Ok(t) => t,
            Err(err) => return (Vec::new(), Some(err.into())),
        };
        let inner = base_name(&e.path).to_string();
        let mut w = UnpackWriter::new(self.limits.max_nested_archive.min(a.unpack_limit()));
        let index = e.index;
        if let Err(err) = a.unpack(&self.closed, &tmp, &mut |x| (x.index == index).then(|| inner.clone()), &mut w) {
            return (Vec::new(), Some(err.into()));
        }
        let Some(format) = tmp.read_head(&inner, 8).and_then(|h| sniff_archive(&h)) else {
            return (Vec::new(), None);
        };
        self.look(&tmp, &inner, format, depth + 1)
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Before a folder is converted

/// Walks a folder of the import folder before it is converted: everything in it must be a plain file or folder (no
/// link, device or pipe), and there is a limit to how many ([`MAX_IMPORT_ENTRIES`]). `name` is its path in the import
/// folder, and names it in the error.
///
/// # Errors
/// [`ImportError::Link`], [`ImportError::NotAFile`], [`ImportError::TooMany`], or [`ImportError::Io`] when it can't be
/// read (a link on the way to it included).
pub fn check_import_tree(root: &ConfinedDir, name: &str) -> Result<(), ImportError> {
    check_tree(root, name, MAX_IMPORT_ENTRIES)
}

fn check_tree(root: &ConfinedDir, name: &str, max: usize) -> Result<(), ImportError> {
    let sub = root.sub(name).map_err(ImportError::Io)?;
    let mut count = 1;
    let mut stack = vec![String::new()];
    while let Some(dir) = stack.pop() {
        let entries = sub.read_dir(&dir, max + 1).map_err(ImportError::Io)?;
        let mut dirs = Vec::new();
        for e in entries {
            count += 1;
            if count > max {
                return Err(ImportError::TooMany { name: name.to_string() });
            }
            let p = join_item_path(&dir, &e.name);
            if e.link {
                return Err(ImportError::Link { name: name.to_string(), path: Some(p) });
            }
            if e.dir {
                dirs.push(p);
            } else if !e.regular {
                return Err(ImportError::NotAFile { name: name.to_string(), path: p });
            }
        }
        // Depth first, in name order
        stack.extend(dirs.into_iter().rev());
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------------
// The release's converter

/// A release's converter (`converter/converter.json`, written by `launcher/converter/build.mjs`).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct ConverterInfo {
    /// Its folder, absolute.
    #[serde(skip)]
    pub dir: PathBuf,
    /// The manifest's format (1).
    pub format: i64,
    /// Its version.
    #[serde(deserialize_with = "null_default")]
    pub version: String,
    /// The mod tool, in its folder.
    #[serde(rename = "modTool", deserialize_with = "null_default")]
    pub mod_tool: String,
    /// The importers it has (`KIND_*`).
    #[serde(deserialize_with = "null_default")]
    pub importers: Vec<String>,
    /// The Python it runs on.
    #[serde(deserialize_with = "null_default")]
    pub python: ConverterPython,
    /// The folders the converters build in before packaging; their folders are removed after a conversion.
    #[serde(deserialize_with = "null_default")]
    pub work: Vec<String>,
    /// What a player may choose for an import, and the importers' versions (`None` from a converter before they were).
    pub options: Option<ConverterOptions>,
    /// Sums the requirements files, so the toolchain fetches the packages again when they change.
    #[serde(skip)]
    pub requirements_hash: String,
}

/// The Python a converter runs on.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct ConverterPython {
    /// Its version (`3.14`).
    #[serde(deserialize_with = "null_default")]
    pub version: String,
    /// Its requirements files, in the converter's folder.
    #[serde(deserialize_with = "null_default")]
    pub requirements: Vec<String>,
}

/// A JSON `null` read as the default, as Go reads it.
pub(crate) fn null_default<'de, D: Deserializer<'de>, T: Deserialize<'de> + Default>(d: D) -> Result<T, D::Error> {
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

/// A relative path with no empty, `.` or `..` segment, backslash, colon, `?`, `#` or control character, at most 240
/// bytes (a copy of `launcher/mods.go`'s `isSafeModPath`).
fn is_safe_mod_path(p: &str) -> bool {
    if p.is_empty() || p.len() > 240 || p.starts_with('/') || p.contains(['\\', ':', '?', '#']) || p.chars().any(char::is_control) {
        return false;
    }
    p.split('/').all(|s| !s.is_empty() && s != "." && s != "..")
}

fn importer_name(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 41 && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit()) && b.iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn python_version(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    let digits = |p: &str, max: usize| !p.is_empty() && p.len() <= max && p.bytes().all(|b| b.is_ascii_digit());
    match parts.as_slice() {
        ["3", minor] => digits(minor, 2),
        ["3", minor, patch] => digits(minor, 2) && digits(patch, 3),
        _ => false,
    }
}

fn bad(msg: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg)
}

/// Reads and checks a converter folder: its manifest, and that the files it names are in it (plain files, reached
/// without a link).
///
/// # Errors
/// When the manifest can't be read or names something it shouldn't, in Go's words.
pub fn load_converter(dir: &Path) -> io::Result<ConverterInfo> {
    let root = ConfinedDir::open(dir)?;
    let read = |rel: &str| -> io::Result<Vec<u8>> {
        let (mut f, _) = root.open_file(rel)?;
        let mut b = Vec::new();
        io::Read::read_to_end(&mut f, &mut b)?;
        Ok(b)
    };
    let b = read("converter.json")?;
    let mut c: ConverterInfo = serde_json::from_slice(&b).map_err(|e| bad(format!("converter.json: {e}")))?;
    if c.format != 1 {
        return Err(bad(format!("converter.json: format {}, this launcher reads 1", c.format)));
    }
    if !is_safe_mod_path(&c.mod_tool) || !c.mod_tool.ends_with(".mjs") {
        return Err(bad(format!("converter.json: modTool {:?}", c.mod_tool)));
    }
    match root.lstat(&c.mod_tool) {
        Ok(m) if m.is_file() && !is_link(&m) => {}
        _ => return Err(bad(format!("converter.json names {}, which isn't there", c.mod_tool))),
    }
    if let Some(name) = c.importers.iter().find(|n| !importer_name(n)) {
        return Err(bad(format!("converter.json: importer {name:?}")));
    }
    if !python_version(&c.python.version) {
        return Err(bad(format!("converter.json: python {:?}", c.python.version)));
    }
    let mut h = Sha256::new();
    for req in &c.python.requirements {
        if !is_safe_mod_path(req) || !req.ends_with(".txt") {
            return Err(bad(format!("converter.json: requirements {req:?}")));
        }
        let data = read(req).map_err(|e| bad(format!("converter.json names {req}: {e}")))?;
        h.update(format!("{req}\t{}\n", hex(&Sha256::digest(&data))).as_bytes());
    }
    c.requirements_hash = hex(&h.finalize());
    if let Some(w) = c.work.iter().find(|w| !is_safe_mod_path(w)) {
        return Err(bad(format!("converter.json: work {w:?}")));
    }
    c.dir = std::path::absolute(dir)?;
    Ok(c)
}

impl ConverterInfo {
    /// Removes what the converters left in their working folders (a conversion that was stopped, or failed before it
    /// packaged): every folder in them, never through a link, so nothing outside is touched. Their files (the empty
    /// circuit list) stay.
    pub fn clear_work(&self) {
        let Ok(root) = ConfinedDir::open(&self.dir) else {
            return;
        };
        for w in &self.work {
            for e in root.read_dir(w, 4096).unwrap_or_default() {
                if e.dir && !e.link {
                    let _ = root.remove_all(&format!("{w}/{}", e.name));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;
    use std::time::Duration;

    struct Tmp(PathBuf);
    impl Tmp {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let k = NEXT.fetch_add(1, Ordering::SeqCst);
            let p = std::env::temp_dir().join(format!("lc-imports-{}-{k}", std::process::id()));
            let _ = std::fs::remove_dir_all(&p);
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn write_files(dir: &Path, files: &[(&str, &str)]) {
        for (name, body) in files {
            let p = dir.join(name);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, body).unwrap();
        }
    }

    fn zip_of(files: &[(&str, &str)]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, body) in files {
            w.start_file(*name, opts).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    fn car_files(prefix: &str, car: &str) -> Vec<(String, String)> {
        vec![(format!("{prefix}{car}/data.acd"), "acd".into()), (format!("{prefix}{car}/{car}.kn5"), "kn5 model".into()), (format!("{prefix}{car}/ui/ui_car.json"), "{}".into())]
    }

    fn strs(v: &[(String, String)]) -> Vec<(&str, &str)> {
        v.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect()
    }

    fn soon() -> Instant {
        Instant::now() + Duration::from_secs(10)
    }

    #[test]
    fn unknown_texts_come_from_go() {
        for (case, says) in [
            ("case carData && !kn5:", "a car's data but not its model"),
            ("case kn5:", "without what makes it a car"),
            ("case trackData:", "none of its models"),
            ("case skins:", "liveries"),
            ("case sounds:", "a car's sounds"),
            ("case apps:", "app (apps/)"),
            ("case extension:", "extension (extension/)"),
            ("case cmPresets:", "presets"),
            ("case !files:", "It is empty"),
        ] {
            let t = unknown_text(case);
            assert_eq!(t.len(), 1, "{case}");
            assert!(t[0].starts_with("It ") && t[0].ends_with('.') && t[0].contains(says) && !t[0].contains('\\'), "{case} {t:?}");
        }
        assert!(unknown_text("case game != \"\":").join("X").starts_with("It is a mod for X, whose files"));
        assert!(unknown_text("case installer != \"\":").join("Setup.exe").starts_with("It holds a program (Setup.exe) rather than"));
        assert!(unknown_text("case nothing:").is_empty());
        assert!(already_a_package().starts_with("It is a LibreCorsa mod already"));
        assert_eq!(other_game(".mas"), other_game(".scn"));
        assert_eq!(other_game(".jbeam"), Some("BeamNG.drive"));
        assert!(other_game(".pak").is_some_and(|g| g.contains("Unreal")));
        assert_eq!((other_game(""), other_game(".txt")), (None, None));
        assert!(GO_IMPORTS.games().iter().all(|(ext, game)| ext.starts_with('.') && !game.is_empty()));

        // Whatever line ends the build's checkout gave the file, the words are there
        let lf = GO_IMPORTS.0.replace("\r\n", "\n");
        let crlf = lf.replace('\n', "\r\n");
        assert_ne!(lf, crlf);
        for go in [GoImports(&lf), GoImports(&crlf)] {
            let cases = ["carData && !kn5", "kn5", "trackData", "skins", "sounds", "game != \"\"", "apps", "extension", "cmPresets", "installer != \"\"", "!files"];
            for case in cases.map(|c| format!("case {c}:")) {
                let t = go.unknown(&case);
                assert!(!t.concat().is_empty() && t == unknown_text(&case), "{case} {t:?}");
            }
            assert_eq!((go.package(), go.games()), (already_a_package(), GO_IMPORTS.games()));
        }
    }

    #[test]
    fn parents_and_manifests_read_by_their_text() {
        assert_eq!(page_parent(br#"{"name": "Evo",, "Parent" : "Stock Car", }"#).as_deref(), Some("Stock Car"));
        assert_eq!(page_parent(b"{\"parent\": \"\", \"parent\":\n\"other\"}").as_deref(), Some("other"));
        for bad in [&b"{\"parent\": null}"[..], b"{\"parent\": \"cut", b"{\"parent\": \"two\nlines\"}", b"{\"parents\": \"x\"}", b""] {
            assert_eq!(page_parent(bad), None, "{:?}", String::from_utf8_lossy(bad));
        }
        assert!(is_package_manifest(br#" {"format": 1, "id": "author.car", "name": "Car"}"#));
        for bad in [r#"{"id": "Author.car"}"#, r#"{"id": "author"}"#, r#"{"id": "author.car.more"}"#, r#"["id": "author.car"]"#, r#"{"ID": "author.car"}"#, r#"{"id": "author."}"#, ""] {
            assert!(!is_package_manifest(bad.as_bytes()), "{bad}");
        }
    }

    // Go's TestDetectOddDownloads: downloads players put here that hold no car or circuit the converter reads say what
    // they are; a version of a car that keeps no model is one when that car is beside it
    #[test]
    fn odd_downloads_say_what_they_are() {
        let d = Tmp::new();
        let parent = r#"{"name": "Evo", "parent": "Stock"}"#;
        write_files(&d.0, &[
            ("rfactor/GameData/Vehicles/F4/F4.mas", "mas"),
            ("rfactor/rFm/F4.rfm", "rfm"),
            ("beam/vehicles/car/car.jbeam", "{}"),
            ("already/author.car/mod.json", r#"{"format": 1, "id": "author.car", "name": "Car"}"#),
            ("npm/mod.json", r#"{"name": "something else"}"#),
            ("sounds/car/sfx/car.bank", "bank"),
            ("livery/redbull/ui_skin.json", "{}"),
            ("lanes/ai/fast_lane.ai", "ai"),
            ("installer/Setup.exe", "MZ"),
            ("versions/cars/evo/data.acd", "acd"),
            ("versions/cars/evo/ui/ui_car.json", parent),
            ("versions/cars/stock/data.acd", "acd"),
            ("versions/cars/stock/stock.kn5", "kn5"),
            ("evo/data.acd", "acd"),
            ("evo/ui/ui_car.json", parent),
            ("no_page/circuit/circuit.kn5", "kn5"),
            ("no_page/circuit/ai/fast_lane.ai", "ai"),
            ("no_page/circuit/data/surfaces.ini", "[SURFACE_0]"),
            ("a/b/c/d/e/f/g/deep_car/data.acd", "acd"),
            ("a/b/c/d/e/f/g/deep_car/deep_car.kn5", "kn5"),
        ]);
        std::fs::create_dir_all(d.0.join("empty/folder")).unwrap();
        let root = ConfinedDir::open(&d.0).unwrap();
        let importers = [KIND_AC_CAR.to_string(), KIND_AC_TRACK.to_string()];
        let list = list_imports(&root, &importers, &ArchiveScanner::new(&d.0, None), soon()).unwrap();
        assert_eq!(list.len(), 13);
        let entry = |name: &str| list.iter().find(|e| e.name == name).unwrap_or_else(|| panic!("{name} not listed"));
        for (name, says) in [
            ("rfactor", "a mod for rFactor"),
            ("beam", "BeamNG.drive"),
            ("already", "LibreCorsa mod already"),
            ("npm", ""),
            ("sounds", "car's sounds"),
            ("livery", "liveries"),
            ("lanes", "none of its models"),
            ("installer", "never runs one"),
            ("empty", "It is empty"),
            ("evo", "a car's data but not its model"),
        ] {
            let e = entry(name);
            assert!(e.items.is_empty() && e.problem.is_empty() == says.is_empty() && e.problem.contains(says), "{name} says {:?}, want {says:?}", e.problem);
        }
        for (name, want) in [("versions", vec!["cars/evo", "cars/stock"]), ("no_page", vec!["circuit"]), ("a", vec!["b/c/d/e/f/g/deep_car"])] {
            assert_eq!(entry(name).items.iter().map(|i| i.path.as_str()).collect::<Vec<_>>(), want, "{name}");
        }
        // An archive inside a download says what it is only when there is nothing to convert beside it
        let pack = |files: &[(&str, &[u8])]| {
            let mut w = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
            let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            for (name, body) in files {
                w.start_file(*name, opts).unwrap();
                w.write_all(body).unwrap();
            }
            w.finish().unwrap().into_inner()
        };
        let pkg = pack(&[("mod.json", br#"{"format": 1, "id": "author.car", "name": "Car"}"#)]);
        let skins = pack(&[("red/ui_skin.json", b"{}")]);
        std::fs::write(d.0.join("bundle.zip"), pack(&[("a skins.zip", &skins), ("b mod.zip", &pkg), ("car.blend", b"BLENDER")])).unwrap();
        std::fs::write(d.0.join("with_skins.zip"), pack(&[("gt_car/data.acd", b"acd"), ("gt_car/gt_car.kn5", b"kn5 model"), ("skins.zip", &skins)])).unwrap();
        let peek = Tmp::new();
        for (name, want, items) in [("bundle.zip", already_a_package(), 0), ("with_skins.zip", "", 1)] {
            let (at, n) = (peek.0.clone(), AtomicU64::new(0));
            let make: Box<TmpDirFn> = Box::new(move || {
                let p = at.join(format!("{name}-{}", n.fetch_add(1, Ordering::SeqCst)));
                std::fs::create_dir(&p)?;
                Ok(p)
            });
            let e = detect_import(&root, name, &importers, &ArchiveScanner::new(&d.0, Some(make)), soon());
            assert_eq!((e.problem.as_str(), e.items.len()), (want, items), "{name}");
        }
        // Once its parent is an entry of the import folder too, the version is a car
        write_files(&d.0, &[("stock/data.acd", "acd"), ("stock/stock.kn5", "kn5")]);
        let e = detect_import(&root, "evo", &importers, &ArchiveScanner::new(&d.0, None), soon());
        assert!(e.kind == KIND_AC_CAR && e.available && e.problem.is_empty(), "evo beside stock: {e:?}");
    }

    #[test]
    fn tag_matchers() {
        assert!(tag_has_attr(br#"<?xml version="1.0"?><!DOCTYPE params SYSTEM "x"><params name="A" type="trackdef" mode="mw">"#, b"params", b"type", b"trackdef"));
        assert!(tag_has_attr(b"<PARAMS\n type = 'TrackDef'>", b"params", b"type", b"trackdef"));
        assert!(!tag_has_attr(br#"<params name="A" type="template">"#, b"params", b"type", b"trackdef"));
        assert!(!tag_has_attr(br#"<params name="A"> type="trackdef""#, b"params", b"type", b"trackdef"));
        assert!(!tag_has_attr(br#"<paramsx type="trackdef">"#, b"params", b"type", b"trackdef"));
        assert!(!tag_has_attr(br#"<params subtype="trackdef">"#, b"params", b"type", b"trackdef"));
        assert!(tag_has_attr(br#"<params><section name="Car"><attnum/>"#, b"section", b"name", b"car"));
        assert!(!tag_has_attr(br#"<section name="Cars">"#, b"section", b"name", b"car"));
    }

    // Go's TestValidImportName
    #[test]
    fn import_names() {
        for n in ["vallelunga", "My Circuit (v2)", "sc-boxer-96", "Ünïcode", "a"] {
            assert!(valid_import_name(n), "{n:?} refused");
        }
        let long = "x".repeat(256);
        for n in ["", ".", "..", ".hidden", "a/b", "a\\b", "C:", "a\u{0}b", "a\nb", "../import", long.as_str()] {
            assert!(!valid_import_name(n), "{n:?} allowed");
        }
        // Names Windows can't create, refused there only
        for n in ["NUL.zip", "con", "COM1.7z", "track.", "track "] {
            assert_eq!(valid_import_name(n), !cfg!(windows), "{n:?}");
        }
    }

    #[test]
    fn free_names() {
        let d = Tmp::new();
        let root = ConfinedDir::open(&d.0).unwrap();
        assert_eq!(free_import_name(&root, "car.zip").as_deref(), Some("car.zip"));
        write_files(&d.0, &[("car.zip", ""), ("car (2).zip", "")]);
        assert_eq!(free_import_name(&root, "car.zip").as_deref(), Some("car (3).zip"));
        write_files(&d.0, &[("plain", "")]);
        assert_eq!(free_import_name(&root, "plain").as_deref(), Some("plain (2)"));
    }

    // Go's TestMakeImportDir
    #[test]
    fn readme_written_kept_and_brought_up_to_date() {
        let d = Tmp::new();
        let dir = d.0.join("import");
        make_import_dir(&dir).unwrap();
        let readme = dir.join("README.txt");
        let b = std::fs::read_to_string(&readme).unwrap();
        assert_eq!(b, crate::system_text(IMPORT_README));
        assert!(b.contains(".7z") && !b.contains("\r\r") && b.contains("\r\n") == cfg!(windows), "{b:?}");
        // A README the player changed is kept
        std::fs::write(&readme, "mine").unwrap();
        make_import_dir(&dir).unwrap();
        assert_eq!(std::fs::read_to_string(&readme).unwrap(), "mine");
        // One an earlier launcher wrote (which says to unzip archives first) is brought up to date
        const TEST_GO: &str = include_str!("../../../launcher/imports_test.go");
        let start = TEST_GO.find("const earlierReadmeText = `").unwrap() + "const earlierReadmeText = `".len();
        let earlier = &TEST_GO[start..start + TEST_GO[start..].find('`').unwrap()];
        let earlier = earlier.replace("\r\n", "\n");
        for written in [earlier.clone(), earlier.replace('\n', "\r\n")] {
            std::fs::write(&readme, written).unwrap();
            make_import_dir(&dir).unwrap();
            assert!(std::fs::read_to_string(&readme).unwrap().contains(".7z"), "the earlier README stayed");
        }
        // Nothing left behind
        let left: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left.len(), 1, "{left:?}");
    }

    // Go's TestDetectImports
    #[test]
    fn detects_each_kind() {
        let d = Tmp::new();
        write_files(&d.0, &[
            ("README.txt", "readme"),
            ("club_circuit/models_club.ini", "[MODEL_0]"),
            ("club_circuit/club_circuit.kn5", "kn5"),
            ("club_circuit/ui/club/ui_track.json", "{}"),
            ("club_circuit/data/surfaces.ini", ""),
            ("plain_kn5_track/plain.kn5", "kn5"),
            ("plain_kn5_track/ui/ui_track.json", "{}"),
            ("track_without_ui/models.ini", ""),
            ("roadster/data.acd", "acd"),
            ("roadster/roadster.kn5", "kn5"),
            ("roadster/ui/ui_car.json", "{}"),
            ("unpacked_car/data/car.ini", "[HEADER]"),
            ("unpacked_car/body.kn5", "kn5"),
            ("car_without_model/data.acd", "acd"),
            ("aalborg/aalborg.xml", r#"<?xml version="1.0"?><!DOCTYPE params SYSTEM "../../../src/libs/tgf/params.dtd"><params name="Aalborg" type="trackdef" mode="mw">"#),
            ("aalborg/aalborg.ac", "AC3Db"),
            ("sc-boxer-96/sc-boxer-96.xml", r#"<params name="Boxer" type="template"><section name="Car"><attnum name="mass" val="1100"/></section></params>"#),
            ("sc-boxer-96/sc-boxer-96.acc", "AC3Db"),
            ("sd_car_without_model/car.xml", r#"<params><section name="Car"></section></params>"#),
            ("other_game/other.erp", "ERP"),
            ("my-circuit/my_circuit.glb", "glTF"),
            ("my-circuit/my_circuit.json", "{}"),
            ("glb_without_settings/thing.glb", "glTF"),
            ("nested_track/nested_track/models.ini", ""),
            ("nested_track/nested_track/ui/ui_track.json", "{}"),
            ("mx5.zip", "PK"),
            ("notes.txt", "hi"),
            ("random/readme.md", ""),
            (".hidden/models.ini", ""),
        ]);
        let want: Vec<(&str, &str, &str)> = vec![
            ("club_circuit", KIND_AC_TRACK, "club_circuit"),
            ("plain_kn5_track", KIND_AC_TRACK, "plain_kn5_track"),
            ("track_without_ui", KIND_UNKNOWN, ""),
            ("roadster", KIND_AC_CAR, "roadster"),
            ("unpacked_car", KIND_AC_CAR, "unpacked_car"),
            ("car_without_model", KIND_UNKNOWN, ""),
            ("aalborg", KIND_SD_TRACK, "aalborg"),
            ("sc-boxer-96", KIND_SD_CAR, "sc-boxer-96"),
            ("sd_car_without_model", KIND_UNKNOWN, ""),
            ("other_game", KIND_UNKNOWN, ""),
            ("my-circuit", KIND_BLENDER_TRACK, "my-circuit/my_circuit.glb"),
            ("glb_without_settings", KIND_UNKNOWN, ""),
            ("nested_track", KIND_AC_TRACK, "nested_track/nested_track"),
            ("mx5.zip", KIND_ARCHIVE, ""),
            ("notes.txt", KIND_FILE, ""),
            ("random", KIND_UNKNOWN, ""),
        ];
        #[cfg(unix)]
        let want = {
            std::os::unix::fs::symlink(d.0.join("roadster"), d.0.join("linked_car")).unwrap();
            [want, vec![("linked_car", KIND_LINK, "")]].concat()
        };
        let root = ConfinedDir::open(&d.0).unwrap();
        let importers = vec![KIND_AC_TRACK.to_string(), KIND_BLENDER_TRACK.to_string()];
        let list = list_imports(&root, &importers, &ArchiveScanner::new(&d.0, None), soon()).unwrap();
        let got: BTreeMap<&str, &ImportEntry> = list.iter().map(|e| (e.name.as_str(), e)).collect();
        for (name, kind, source) in &want {
            let e = got.get(name).unwrap_or_else(|| panic!("{name}: not listed"));
            assert_eq!((e.kind.as_str(), e.source.as_str()), (*kind, *source), "{name}");
            let avail = *kind == KIND_AC_TRACK || *kind == KIND_BLENDER_TRACK;
            assert_eq!(e.available, avail, "{name}");
        }
        assert!(!got.contains_key("README.txt") && !got.contains_key(".hidden"));
        assert_eq!(got.len(), want.len());
        // Sorted whatever the case, and the JSON Go writes
        let names: Vec<_> = list.iter().map(|e| e.name.to_lowercase()).collect();
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(names, sorted);
        let json = serde_json::to_value(got["my-circuit"]).unwrap();
        assert_eq!(json, serde_json::json!({"name": "my-circuit", "kind": "blender-track", "source": "my-circuit/my_circuit.glb", "available": true, "items": [{"path": "", "name": "my-circuit", "kind": "blender-track", "available": true}]}));
        let json = serde_json::to_value(got["mx5.zip"]).unwrap();
        assert_eq!(json, serde_json::json!({"name": "mx5.zip", "kind": "archive", "available": false, "items": [], "problem": "It isn't the archive its name says: it may be damaged, cut short or still downloading."}));
    }

    // Go's TestDetectDoesNotFollowLinksInside
    #[cfg(unix)]
    #[test]
    fn links_inside_are_not_followed() {
        let d = Tmp::new();
        let outside = Tmp::new();
        write_files(&outside.0, &[("real/ui_track.json", "{}"), ("car.ini", "[HEADER]")]);
        write_files(&d.0, &[("track/models.ini", ""), ("car/body.kn5", "kn5")]);
        std::os::unix::fs::symlink(outside.0.join("real"), d.0.join("track/ui")).unwrap();
        std::fs::create_dir(d.0.join("car/data")).unwrap();
        std::os::unix::fs::symlink(outside.0.join("car.ini"), d.0.join("car/data/car.ini")).unwrap();
        let root = ConfinedDir::open(&d.0).unwrap();
        for name in ["track", "car"] {
            let e = detect_import(&root, name, &[], &ArchiveScanner::new(&d.0, None), Instant::now());
            assert_eq!(e.kind, KIND_UNKNOWN, "{name} recognised through a link");
        }
    }

    // Go's TestCheckImportTree
    #[test]
    fn check_tree_refuses_links_and_counts() {
        let d = Tmp::new();
        write_files(&d.0, &[("clean/a/b.txt", "x"), ("clean/c.txt", "y"), ("linked/models.ini", ""), ("secret.txt", "s")]);
        let root = ConfinedDir::open(&d.0).unwrap();
        check_import_tree(&root, "clean").unwrap();
        // The bound: the folder itself, a, a/b.txt, c.txt
        check_tree(&root, "clean", 4).unwrap();
        assert!(matches!(check_tree(&root, "clean", 3), Err(ImportError::TooMany { .. })));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(d.0.join("secret.txt"), d.0.join("linked/texture.dds")).unwrap();
            let err = check_import_tree(&root, "linked").unwrap_err();
            assert!(matches!(&err, ImportError::Link { path: Some(p), .. } if p == "texture.dds"), "{err}");
            assert_eq!(err.to_string(), "linked holds a link (texture.dds): copy the files themselves");
            // A folder reached through a link isn't walked
            std::os::unix::fs::symlink(d.0.join("clean"), d.0.join("via_link")).unwrap();
            assert!(check_import_tree(&root, "via_link").is_err());
        }
    }

    // Go's TestLoadConverter
    #[test]
    fn converter_manifest() {
        let d = Tmp::new();
        write_files(&d.0, &[
            ("converter.json", r#"{"format":1,"version":"0.2.0","modTool":"scripts/mods/mod-tool.mjs","importers":["blender-track","ac-track"],"python":{"version":"3.14","requirements":["scripts/tracks/requirements.txt"]}}"#),
            ("scripts/mods/mod-tool.mjs", ""),
            ("scripts/tracks/requirements.txt", "numpy==2.4.3\n"),
        ]);
        let c = load_converter(&d.0).unwrap();
        assert_eq!((c.mod_tool.as_str(), c.importers.len(), c.python.version.as_str()), ("scripts/mods/mod-tool.mjs", 2, "3.14"));
        assert!(!c.requirements_hash.is_empty() && c.dir.is_absolute());
        let before = c.requirements_hash.clone();
        write_files(&d.0, &[("scripts/tracks/requirements.txt", "numpy==2.4.4\n")]);
        assert_ne!(load_converter(&d.0).unwrap().requirements_hash, before, "a changed requirements file keeps the same hash");
        for (what, manifest) in [
            ("traversal tool", r#"{"format":1,"modTool":"../evil.mjs","python":{"version":"3.14"}}"#),
            ("absolute tool", r#"{"format":1,"modTool":"/bin/sh","python":{"version":"3.14"}}"#),
            ("not a module", r#"{"format":1,"modTool":"scripts/mods/mod-tool.sh","python":{"version":"3.14"}}"#),
            ("missing tool", r#"{"format":1,"modTool":"scripts/other.mjs","python":{"version":"3.14"}}"#),
            ("bad importer", r#"{"format":1,"modTool":"scripts/mods/mod-tool.mjs","importers":["../x"],"python":{"version":"3.14"}}"#),
            ("bad python", r#"{"format":1,"modTool":"scripts/mods/mod-tool.mjs","python":{"version":"3.14; rm -rf"}}"#),
            ("traversal reqs", r#"{"format":1,"modTool":"scripts/mods/mod-tool.mjs","python":{"version":"3.14","requirements":["../../etc/passwd.txt"]}}"#),
            ("another format", r#"{"format":2,"modTool":"scripts/mods/mod-tool.mjs","python":{"version":"3.14"}}"#),
        ] {
            write_files(&d.0, &[("converter.json", manifest)]);
            assert!(load_converter(&d.0).is_err(), "{what}: accepted");
        }
        // Go reads a null list as none
        write_files(&d.0, &[("converter.json", r#"{"format":1,"modTool":"scripts/mods/mod-tool.mjs","importers":null,"python":{"version":"3.14.1"}}"#)]);
        assert!(load_converter(&d.0).unwrap().importers.is_empty());
    }

    // Go's TestClearWork
    #[test]
    fn clear_work_keeps_files_and_what_links_lead_to() {
        let d = Tmp::new();
        let outside = Tmp::new();
        write_files(&d.0, &[
            ("converter.json", r#"{"format":1,"modTool":"scripts/mods/mod-tool.mjs","python":{"version":"3.14"},"work":["public/tracks"]}"#),
            ("scripts/mods/mod-tool.mjs", ""),
            ("public/tracks/index.json", "[]"),
            ("public/tracks/modimport_a_b/track.glb", "x"),
            ("public/tracks/modimport_c_d/data.json", "x"),
        ]);
        write_files(&outside.0, &[("keep/me.txt", "keep")]);
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.0.join("keep"), d.0.join("public/tracks/link")).unwrap();
        let c = load_converter(&d.0).unwrap();
        c.clear_work();
        for e in std::fs::read_dir(d.0.join("public/tracks")).unwrap() {
            let e = e.unwrap();
            assert!(!e.file_type().unwrap().is_dir(), "{:?} is left", e.file_name());
        }
        assert!(d.0.join("public/tracks/index.json").exists(), "the circuit list went too");
        assert_eq!(std::fs::read_to_string(outside.0.join("keep/me.txt")).unwrap(), "keep");
        write_files(&d.0, &[("converter.json", r#"{"format":1,"modTool":"scripts/mods/mod-tool.mjs","python":{"version":"3.14"},"work":["../.."]}"#)]);
        assert!(load_converter(&d.0).is_err(), "a working folder outside the converter was taken");
    }

    // Go's TestScannerDoesNotHoldTheList
    #[test]
    fn scanner_does_not_hold_the_list() {
        let d = Tmp::new();
        let car = car_files("", "car");
        std::fs::write(d.0.join("car.zip"), zip_of(&strs(&car))).unwrap();
        let root = ConfinedDir::open(&d.0).unwrap();
        let sc = ArchiveScanner::new(&d.0, None);
        // Both slots taken: the scan waits
        *lock(&sc.inner.busy) = SLOTS;
        let importers = vec![KIND_AC_CAR.to_string()];
        let e = detect_import(&root, "car.zip", &importers, &sc, Instant::now() + Duration::from_millis(50));
        assert!(e.scanning && e.kind == KIND_ARCHIVE && !e.available, "while read: {e:?}");
        assert_eq!(serde_json::to_value(&e).unwrap()["scanning"], true);
        {
            let mut busy = lock(&sc.inner.busy);
            *busy -= 1;
            sc.inner.freed.notify_all();
        }
        let e = detect_import(&root, "car.zip", &importers, &sc, soon());
        assert!(!e.scanning && e.items.len() == 1 && e.items[0].path == "car" && e.available, "once read: {e:?}");
        assert!(e.items[0].in_archive);
        sc.close();
    }

    #[test]
    fn closing_ends_waiting_scans() {
        let d = Tmp::new();
        std::fs::write(d.0.join("a.zip"), zip_of(&[("x.txt", "x")])).unwrap();
        let root = ConfinedDir::open(&d.0).unwrap();
        let sc = ArchiveScanner::new(&d.0, None);
        *lock(&sc.inner.busy) = SLOTS;
        assert!(detect_import(&root, "a.zip", &[], &sc, Instant::now()).scanning);
        sc.close();
        let e = detect_import(&root, "a.zip", &[], &sc, soon());
        assert_eq!(e.problem, "The launcher is closing.");
    }

    // Go's TestFindItemsAnywhere
    #[test]
    fn finds_items_anywhere() {
        let d = Tmp::new();
        write_files(&d.0, &[
            ("pack/readme.txt", "personal use"),
            ("pack/Template/ao.png", "png"),
            ("pack/content/cars/car_a/data.acd", "acd"),
            ("pack/content/cars/car_a/a.kn5", "kn5"),
            ("pack/content/cars/car_b/data/car.ini", "[HEADER]"),
            ("pack/content/cars/car_b/b.kn5", "kn5"),
            ("pack/content/tracks/ring/ring.kn5", "kn5"),
            ("pack/content/tracks/ring/ui/gp/ui_track.json", "{}"),
            ("pack/content/tracks/ring/gp/data/surfaces.ini", ""),
            ("pack/content/tracks/ring/ui/club/ui_track.json", "{}"),
            ("plain/notes.txt", "nothing here"),
            ("download/Read me.txt", "for personal use"),
        ]);
        let inner_files = car_files("content/cars/", "zipped_car");
        let inner = zip_of(&strs(&inner_files));
        std::fs::write(d.0.join("download/zipped_car.zip"), &inner).unwrap();
        // The archive inside as bytes: written with the zip crate's writer, which takes &[u8] bodies only through
        // write_all
        let mut w = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, body) in [("Read me.txt", b"terms".as_slice()), ("Template/x.png", b"png"), ("inner.zip", &inner)] {
            w.start_file(name, opts).unwrap();
            w.write_all(body).unwrap();
        }
        std::fs::write(d.0.join("MTRacing.zip"), w.finish().unwrap().into_inner()).unwrap();

        let root = ConfinedDir::open(&d.0).unwrap();
        let peek = Tmp::new();
        let peek_dir = peek.0.clone();
        let counter = AtomicU64::new(0);
        let make: Box<TmpDirFn> = Box::new(move || {
            let p = peek_dir.join(format!("scan-{}", counter.fetch_add(1, Ordering::SeqCst)));
            std::fs::create_dir(&p)?;
            Ok(p)
        });
        let sc = ArchiveScanner::new(&d.0, Some(make));
        let importers = vec![KIND_AC_CAR.to_string(), KIND_AC_TRACK.to_string()];
        let list = list_imports(&root, &importers, &sc, soon()).unwrap();
        let mut got: BTreeMap<&str, Vec<String>> = BTreeMap::new();
        for e in &list {
            assert!(!e.scanning, "{} still scanning", e.name);
            for it in &e.items {
                got.entry(e.name.as_str()).or_default().push(format!("{}={}:{}", it.path, it.kind, it.name));
            }
        }
        assert_eq!(got["pack"], ["content/cars/car_a=ac-car:car_a", "content/cars/car_b=ac-car:car_b", "content/tracks/ring=ac-track:ring"]);
        assert_eq!(got["download"], ["zipped_car.zip/content/cars/zipped_car=ac-car:zipped_car"]);
        assert_eq!(got["MTRacing.zip"], ["inner.zip/content/cars/zipped_car=ac-car:zipped_car"]);
        assert!(!got.contains_key("plain"));
        let mt = list.iter().find(|e| e.name == "MTRacing.zip").unwrap();
        assert!(mt.kind == KIND_AC_CAR && mt.available && mt.archive == "zip" && mt.items[0].in_archive, "{mt:?}");
        assert_eq!(mt.source, "MTRacing.zip/inner.zip/content/cars/zipped_car");
        // The archive inside was unpacked to be read, and removed
        assert_eq!(std::fs::read_dir(&peek.0).unwrap().count(), 0);
    }

    // Go's TestDescribeWhatIsNoCar (the RAR archives are in tests/archive_security.rs)
    #[test]
    fn describes_what_is_no_car() {
        let d = Tmp::new();
        std::fs::write(d.0.join("assist.zip"), zip_of(&[("game/extension/lua/joypad-assist/BETA V1/assist.lua", "-- assist"), ("game/extension/lua/joypad-assist/BETA V1/manifest.ini", "[ABOUT]")])).unwrap();
        std::fs::write(d.0.join("Preview presets.zip"), zip_of(&[("Preview presets/AcTools Content Manager/Presets/Custom Previews/1.cmpreset", "{}")])).unwrap();
        std::fs::write(d.0.join("car_mod.zip"), zip_of(&[("car_mod/data.acd", "acd"), ("car_mod/apps/lua/Settings/src/mod.lua", "--"), ("car_mod/extension/ext_config.ini", "")])).unwrap();
        write_files(&d.0, &[
            ("Livery/Livery/Livery/skins/team/preview.jpg", "jpg"),
            ("Livery/Livery/Livery/extension/ext_config.ini", ""),
            ("pack/content/cars/car_a/data.acd", "acd"),
            ("pack/content/cars/car_a/a.kn5", "kn5"),
            ("pack/apps/lua/Car_Settings/src/settings.lua", "--"),
            ("model_only/car.kn5", "kn5"),
            ("app/apps/lua/SomeApp/SomeApp.lua", "-- app"),
            ("notes/readme.txt", "nothing here"),
        ]);
        let root = ConfinedDir::open(&d.0).unwrap();
        let list = list_imports(&root, &[KIND_AC_CAR.to_string()], &ArchiveScanner::new(&d.0, None), soon()).unwrap();
        let want = [
            ("assist.zip", "extension (extension/)"),
            ("Preview presets.zip", "Content Manager presets"),
            ("car_mod.zip", "a car's data but not its model"),
            ("Livery", "liveries"),
            ("model_only", "without what makes it a car"),
            ("app", "app (apps/)"),
            ("pack", ""),
            ("notes", ""),
        ];
        for (name, w) in want {
            let e = list.iter().find(|e| e.name == name).unwrap_or_else(|| panic!("{name} not listed"));
            if w.is_empty() {
                assert!(e.problem.is_empty(), "{name}: {:?}, want nothing said", e.problem);
            } else {
                assert!(e.problem.contains(w), "{name}: {:?}, want it to say {w:?}", e.problem);
                assert!(e.items.is_empty(), "{name}: items {:?}", e.items);
            }
        }
    }

    #[test]
    fn sentences_and_paths() {
        assert_eq!(sentence("  it is closing "), "It is closing.");
        assert_eq!(sentence("ünder."), "Ünder.");
        assert_eq!(sentence(""), "");
        assert_eq!(archive_base("dir/My Car.zip"), "My Car");
        assert_eq!(archive_base(".zip"), ".zip");
        assert_eq!(join_item_path("", "a"), "a");
        assert_eq!(join_item_path("a", ""), "a");
        assert_eq!(join_item_path("a", "b"), "a/b");
        assert!(is_archive_junk("__MACOSX/x") && is_archive_junk("a/__MACOSX/x") && is_archive_junk("x/.DS_Store") && is_archive_junk("THUMBS.DB"));
        assert!(!is_archive_junk("__MACOSX") && !is_archive_junk("a/b"));
        assert!(python_version("3.14") && python_version("3.9.12") && !python_version("3") && !python_version("2.7") && !python_version("3.14.1234"));
        assert!(importer_name("ac-track") && !importer_name("-x") && !importer_name("../x") && !importer_name(&"a".repeat(42)));
    }
}
