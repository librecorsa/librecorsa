//! One item of the import folder copied or unpacked into a private folder before it is converted (Go's
//! `launcher/staging.go`, `copyTreeInto`, `treeSize`). The copy is what the converter reads: what is in the import folder
//! can change while it runs, minutes later, without reaching it. Everything is read through [`ConfinedDir`] (nothing
//! outside the import folder can be reached, whatever is swapped in) and written as new files into a folder no one
//! else can write to.
//!
//! A car is put there as the original game lays cars out, with what its author left outside its own folder and the
//! converter reads:
//!
//! ```text
//! <private folder>/
//!   content/cars/<car>/          the car itself (any other item: <private folder>/<item>/)
//!   content/cars/<other car>/    a car it shares its model or its sound with, as the converter names it (`needs`)
//!   extension/config, textures   the extension's files from the top of the archive the car came in
//!   tmp/                         the converter's own temporary files, so nothing of a stopped one is left behind
//! ```

use std::fmt;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Instant;

use crate::archives::{Archive, ArchiveError, ArchiveMember, ConfinedDir, Limits, UnpackWriter, is_archive_name, is_link, portable_path, sniff_archive};
use crate::imports::{ArchiveTree, ImportError, ImportItem, ImportTree, KIND_AC_CAR, RootTree, detect_folder, eq_fold, join_item_path, list_imports, valid_import_name};
use crate::toolchain::Tool;

use super::{Job, MAX_TEXT_BYTES, MAX_TEXTS, MAX_WARNINGS, RingLog, STOPPED, Shared, make_temp_dir, private_dir_builder, remove_any};

/// The text error for a file of the import folder replaced while it was copied.
const CHANGED_WHILE_COPIED: &str = "changed while it was copied: convert it again";
/// Where a car goes in the private folder.
const CARS_DIR: &str = "content/cars";
/// The most other cars brought along for one car.
const MAX_NEIGHBOURS: usize = 3;
/// The most of the extension's files brought along for a car: a mod's own are a few megabytes, and a whole game
/// folder's, which most of a car's config never names, can be gigabytes.
const MAX_EXTENSION_BYTES: u64 = 512 << 20;

/// Why an item, or something beside it, wasn't copied.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum StageError {
    /// Nothing is there.
    NoItem,
    /// A write found no room.
    DiskFull,
    /// Anything else, in the player's words.
    Other(String),
}

impl fmt::Display for StageError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NoItem => ImportError::NoItem.fmt(f),
            Self::DiskFull => f.write_str("the disk the launcher keeps its files on is full: free some space, then convert it again (a circuit can take several gigabytes while it is converted)"),
            Self::Other(e) => f.write_str(e),
        }
    }
}

impl std::error::Error for StageError {}

/// Whether a write found no room (`ENOSPC`; on Windows `ERROR_HANDLE_DISK_FULL` or `ERROR_DISK_FULL`).
fn is_disk_full(e: &io::Error) -> bool {
    e.kind() == io::ErrorKind::StorageFull
}

impl From<io::Error> for StageError {
    fn from(e: io::Error) -> Self {
        if is_disk_full(&e) { Self::DiskFull } else { Self::Other(e.to_string()) }
    }
}

impl From<ArchiveError> for StageError {
    fn from(e: ArchiveError) -> Self {
        match &e {
            ArchiveError::Write { source, .. } | ArchiveError::Io(source) if is_disk_full(source) => Self::DiskFull,
            _ => Self::Other(e.to_string()),
        }
    }
}

impl From<ImportError> for StageError {
    fn from(e: ImportError) -> Self {
        match e {
            ImportError::NoItem => Self::NoItem,
            ImportError::Io(e) => e.into(),
            other => Self::Other(other.to_string()),
        }
    }
}

fn stopped() -> StageError {
    StageError::Other(STOPPED.into())
}

/// Puts a line of the converter's in the player's words: the copy's path, which means nothing to them, becomes the
/// item's name.
#[derive(Clone, Debug, Default)]
pub struct Words {
    /// The path as the system writes it, and with forward slashes when that is another way
    paths: Vec<String>,
    name: String,
}

impl Words {
    fn new(path: &Path, name: &str) -> Self {
        let native = path.to_string_lossy().into_owned();
        let slashed = if cfg!(windows) { native.replace('\\', "/") } else { native.clone() };
        let mut paths = vec![native, slashed];
        paths.dedup();
        Self { paths, name: name.to_owned() }
    }

    /// `line` in them.
    #[must_use]
    pub fn of(&self, line: &str) -> String {
        self.paths.iter().fold(line.to_owned(), |l, p| l.replace(p, &self.name))
    }
}

/// An item's copy: its folder, and the private folder it is in, removed with everything in it when dropped. What can't be
/// removed yet (a file another program holds) goes before the next conversion ([`new_staging`]).
#[derive(Debug)]
pub struct Staged {
    /// The item's folder in the copy.
    pub path: PathBuf,
    /// Puts the converter's lines in the player's words.
    pub words: Words,
    dir: PathBuf,
}

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Staged {
    /// The temporary folder of the programs that work on it (`None` when it can't be made: they use the system's).
    #[must_use]
    pub fn temp(&self) -> Option<PathBuf> {
        let tmp = self.dir.join("tmp");
        private_dir_builder(true).create(&tmp).ok().map(|()| tmp)
    }
}

/// Whether a file is a readme or a licence to carry along (`.txt`, `.md`, `.rtf`, `.nfo`).
fn is_text_file(name: &str) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else { return false };
    ["txt", "md", "rtf", "nfo"].iter().any(|t| ext.eq_ignore_ascii_case(t))
}

/// A new private folder in the staging folder. What an earlier launcher left there (one that stopped mid-copy) goes
/// first, as far as it can: a leftover another program still holds open is left for the next time rather than stopping
/// this conversion. Its name is short: Windows' programs may take no path past 260 letters, and a mod's own can be long.
fn new_staging(sh: &Shared) -> io::Result<PathBuf> {
    sh.tc.make_dir()?;
    let base = sh.staging_dir();
    let _ = remove_any(&base);
    if let Err(e) = private_dir_builder(false).create(&base) {
        let m = std::fs::symlink_metadata(&base).map_err(|_| e)?;
        if is_link(&m) || !m.is_dir() {
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, format!("{} isn't a folder", base.display())));
        }
    }
    make_temp_dir(&base, "i")
}

/// Copies or unpacks one item of the import folder's entry `name` into a new private folder, and returns the item's folder
/// there (removed with it when dropped). The text files met on the way down to it (a readme beside the car's folder, in
/// the archive it came in) are copied into it, so the converter reads what its author wrote about it. It is recognised
/// again in the copy, which is what is converted.
///
/// # Errors
/// What stopped it.
pub fn stage_item(sh: &Shared, job: &Arc<Job>, name: &str, it: &ImportItem) -> Result<Staged, StageError> {
    let dir = new_staging(sh)?;
    let folder = if valid_import_name(&it.name) && portable_path(&it.name) { it.name.as_str() } else { "item" };
    let rel = if it.kind == KIND_AC_CAR { format!("{CARS_DIR}/{folder}") } else { folder.to_owned() };
    let mut path = dir.clone();
    path.extend(rel.split('/'));
    let staged = Staged { words: Words::new(&path, &it.name), path, dir };
    let dest = ConfinedDir::open(&staged.dir)?;
    let mut st = Stager::new(sh, job, &dest, &rel, false);
    st.pull(name, &it.path)?;
    st.write_texts();
    if it.kind == KIND_AC_CAR {
        stage_around(sh, job, &dest, &staged, name, it);
        if job.stopped() {
            return Err(stopped());
        }
    }
    let (kind, file) = detect_folder(&RootTree(&dest), &rel);
    if kind != it.kind || file != it.file {
        return Err(StageError::Other(if it.in_archive {
            format!("{} wasn't recognised once unpacked (as {kind}): it may be damaged", it.name)
        } else {
            format!("{} {CHANGED_WHILE_COPIED}", it.name)
        }));
    }
    Ok(staged)
}

/// Brings what a car leaves outside its own folder: the cars it shares its model or sound with, and the extension's
/// files from the top of its archive. None of it is required: what can't be had is told in the log, and the converter
/// says what it means for the car.
fn stage_around(sh: &Shared, job: &Arc<Job>, dest: &ConfinedDir, staged: &Staged, name: &str, it: &ImportItem) {
    let Some(conv) = &sh.conv else { return };
    // Each car folder the converter wants beside this one is a `needs: <folder>` line
    let out = Arc::new(RingLog::new(50));
    let args = [Shared::mod_tool(conv).into_os_string(), "needs".into(), it.kind.clone().into(), staged.path.clone().into_os_string()];
    if let Err(e) = sh.run_tool(job, &out, Tool::Node, &args, Some(staged)) {
        if !job.stopped() {
            job.log.add(format!("couldn't ask what {} needs beside it: {e}", it.name));
        }
    }
    let own = staged.path.file_name().unwrap_or_default().to_string_lossy();
    let (lines, _) = out.tail(out.max());
    let wanted = lines.iter().filter_map(|l| l.trim().strip_prefix("needs:")).map(str::trim).filter(|n| valid_import_name(n) && portable_path(n) && !eq_fold(n, &own));
    for n in wanted.take(MAX_NEIGHBOURS) {
        let brought = stage_neighbour(sh, job, dest, name, it, n);
        if job.stopped() {
            return;
        }
        job.log.add(match brought {
            Ok(()) => format!("brought the car {n} along: {} uses its files", it.name),
            Err(e) => format!("{} uses files of the car {n}, which couldn't be brought along: {e}", it.name),
        });
    }
    // The extension's files, for a car in content/cars/ of a tree that has an extension/ beside its content/
    let segs: Vec<&str> = it.path.split('/').collect();
    let [top @ .., content, cars, _] = segs.as_slice() else { return };
    if !eq_fold(cars, "cars") || !eq_fold(content, "content") {
        return;
    }
    for sub in ["config", "textures"] {
        let to = format!("extension/{sub}");
        let mut st = Stager::new(sh, job, dest, &to, true);
        st.w.limit = st.w.limit.min(MAX_EXTENSION_BYTES);
        let from = [top, &["extension", sub]].concat().join("/");
        if let Err(e) = st.pull(name, &from) {
            let _ = dest.remove_all(&to);
            if job.stopped() {
                return;
            }
            if e != StageError::NoItem {
                job.log.add(format!("left the extension's {sub} out: {e}"));
            }
        }
    }
}

/// Brings the car folder `n` along with the car `it`: from beside it (in its folder or its archive), else from wherever in
/// the import folder a car of that name is.
fn stage_neighbour(sh: &Shared, job: &Arc<Job>, dest: &ConfinedDir, name: &str, it: &ImportItem, n: &str) -> Result<(), StageError> {
    let to = format!("{CARS_DIR}/{n}");
    let pull = |entry: &str, item: &str| {
        let result = Stager::new(sh, job, dest, &to, true).pull(entry, item);
        if result.is_err() {
            let _ = dest.remove_all(&to);
        }
        result
    };
    if !it.path.is_empty() {
        let beside = it.path.rsplit_once('/').map_or_else(|| n.to_owned(), |(dir, _)| format!("{dir}/{n}"));
        match pull(name, &beside) {
            Err(StageError::NoItem) => {}
            other => return other,
        }
    }
    let importers: &[String] = sh.conv.as_ref().map_or(&[], |c| &c.importers);
    let entries = list_imports(&ConfinedDir::open(&sh.import_dir)?, importers, &sh.scanner, Instant::now() + sh.convert_wait)?;
    for e in &entries {
        if let Some(x) = e.items.iter().find(|x| x.kind == KIND_AC_CAR && eq_fold(&x.name, n)) {
            return pull(&e.name, &x.path);
        }
    }
    Err(StageError::Other("it isn't in the import folder".into()))
}

/// `segs` as the folders of `t` spell them: a name given in another case (`Content/Cars`, a car named in lower case by the
/// car that needs it) is the one there.
fn fold_segs(t: &dyn ImportTree, segs: &[String]) -> Vec<String> {
    let mut out = segs.to_vec();
    for i in 0..out.len() {
        let entries = t.list(&out[..i].join("/"));
        if entries.iter().any(|e| e.name == out[i]) {
            continue;
        }
        let Some(e) = entries.into_iter().find(|e| eq_fold(&e.name, &out[i])) else { break };
        out[i] = e.name;
    }
    out
}

/// Copies or unpacks one folder (an item, or something beside it) into the staging folder.
struct Stager<'a> {
    cancel: &'a AtomicBool,
    import_dir: &'a Path,
    dest: &'a ConfinedDir,
    /// Where it goes in the staging folder
    folder: String,
    w: UnpackWriter,
    /// What the writer had written when the current copy or unpacking began, for the progress bar
    base: Arc<AtomicU64>,
    job: &'a Job,
    limits: &'a Limits,
    /// The readmes met on the way down, written into the item's folder at the end
    texts: Vec<(String, Vec<u8>)>,
    nested: usize,
}

impl<'a> Stager<'a> {
    /// With `quiet`, what is left out goes to the log only, not among the job's warnings.
    fn new(sh: &'a Shared, job: &'a Arc<Job>, dest: &'a ConfinedDir, folder: &str, quiet: bool) -> Self {
        let base = Arc::new(AtomicU64::new(0));
        let (progress_job, progress_base, skip_job) = (Arc::clone(job), Arc::clone(&base), Arc::clone(job));
        let w = UnpackWriter::new(sh.limits.max_unpack_bytes)
            .on_progress(move |n| progress_job.update(|s| s.done = n.saturating_sub(progress_base.load(Ordering::SeqCst))))
            .on_skip(move |what| {
                skip_job.log.add(format!("warning: left out {what}"));
                if quiet {
                    return;
                }
                let w = format!("Left out {what}");
                skip_job.update(|s| {
                    if !s.warnings.contains(&w) && s.warnings.len() < MAX_WARNINGS {
                        s.warnings.push(w);
                    }
                });
            });
        Self { cancel: &job.ctl.stop, import_dir: &sh.import_dir, dest, folder: folder.to_owned(), w, base, job: job.as_ref(), limits: &sh.limits, texts: Vec::new(), nested: 0 }
    }

    /// Copies or unpacks what is at `item` in the import folder's entry `name` into the folder: [`StageError::NoItem`] when
    /// nothing is there.
    fn pull(&mut self, name: &str, item: &str) -> Result<(), StageError> {
        let src = ConfinedDir::open(self.import_dir)?;
        let segs: Vec<String> = if item.is_empty() { Vec::new() } else { item.split('/').map(str::to_owned).collect() };
        let info = src.lstat(name).map_err(|_| StageError::NoItem)?;
        if is_link(&info) {
            return Err(ImportError::Link { name: name.to_owned(), path: None }.into());
        }
        if info.is_dir() {
            return self.walk_dir(&src.sub(name)?, &segs);
        }
        if !info.is_file() {
            return Err(StageError::NoItem);
        }
        let format = src.read_head(name, 8).and_then(|h| sniff_archive(&h)).ok_or(StageError::NoItem)?;
        let a = Archive::open(&src, name, format, self.limits)?;
        self.w.limit = self.w.limit.min(a.unpack_limit());
        self.walk_archive(&a, &segs)
    }

    /// Starts a copy or an unpacking of `n` bytes, for the progress bar.
    fn total(&mut self, n: u64) {
        self.base.store(self.w.written, Ordering::SeqCst);
        self.job.update(|s| {
            s.done = 0;
            s.total = n;
        });
    }

    fn add_text(&mut self, name: &str, data: Option<Vec<u8>>) {
        let Some(data) = data else { return };
        if self.texts.len() < MAX_TEXTS && !data.is_empty() && data.len() as u64 <= MAX_TEXT_BYTES && portable_path(name) {
            self.texts.push((name.to_owned(), data));
        }
    }

    /// Writes the texts met on the way into the item's folder, each unless it has a file of that name.
    fn write_texts(&self) {
        for (name, data) in &self.texts {
            if let Ok(mut f) = self.dest.create_new(&format!("{}/{name}", self.folder)) {
                let _ = f.write_all(data);
            }
        }
    }

    /// Notes the text files of a folder on the way down.
    fn dir_texts(&mut self, sub: &ConfinedDir, dir: &str) {
        for e in RootTree(sub).list(dir) {
            if e.regular && is_text_file(&e.name) {
                let data = sub.read_head(&join_item_path(dir, &e.name), MAX_TEXT_BYTES + 1);
                self.add_text(&e.name, data);
            }
        }
    }

    /// Walks down `segs` from a folder of the import folder: through folders, and into an archive when one is on the
    /// way; the folder `segs` ends at is copied.
    fn walk_dir(&mut self, sub: &ConfinedDir, segs: &[String]) -> Result<(), StageError> {
        let segs = fold_segs(&RootTree(sub), segs);
        for i in 0..segs.len() {
            self.dir_texts(sub, &segs[..i].join("/"));
            let p = segs[..=i].join("/");
            let info = sub.lstat(&p).map_err(|_| StageError::NoItem)?;
            if is_link(&info) {
                return Err(ImportError::Link { name: p, path: None }.into());
            }
            if info.is_dir() {
                continue;
            }
            if !info.is_file() {
                return Err(StageError::NoItem);
            }
            let format = sub.read_head(&p, 8).and_then(|h| sniff_archive(&h)).ok_or(StageError::NoItem)?;
            let a = Archive::open(sub, &p, format, self.limits)?;
            self.w.limit = self.w.limit.min(a.unpack_limit());
            return self.walk_archive(&a, &segs[i + 1..]);
        }
        let from = if segs.is_empty() { ".".to_owned() } else { segs.join("/") };
        let size = tree_size(sub, &from, self.limits.max_entries);
        self.total(size);
        copy_tree_into(self.cancel, sub, &from, self.dest, &self.folder, &mut self.w, self.limits.max_entries)
    }

    /// Walks down `segs` in an archive: through its folders, and into an archive inside it when one is on the way
    /// (unpacked beside the item's folder, read, then removed); what is under the folder `segs` ends at is unpacked.
    fn walk_archive(&mut self, a: &Archive, segs: &[String]) -> Result<(), StageError> {
        if a.encrypted {
            return Err(ArchiveError::Encrypted.into());
        }
        if let Some(u) = &a.unsafe_name {
            return Err(ArchiveError::Unsafe(u.clone()).into());
        }
        let tree = ArchiveTree::new(a);
        let segs = fold_segs(&tree, segs);
        for i in 0..segs.len() {
            let dir = segs[..i].join("/");
            for e in tree.list(&dir) {
                let p = join_item_path(&dir, &e.name);
                if e.regular && is_text_file(&e.name) && tree.files.get(&p).is_some_and(|f| f.size <= MAX_TEXT_BYTES) {
                    let data = tree.head(&p, MAX_TEXT_BYTES + 1);
                    self.add_text(&e.name, data);
                }
            }
            let p = segs[..=i].join("/");
            if tree.dirs.contains(&p) {
                continue;
            }
            let Some(e) = tree.files.get(&p) else {
                return Err(StageError::NoItem);
            };
            if i + 1 == segs.len() && !is_archive_name(&p) {
                // A file that is no archive, where a folder was looked for
                return Err(StageError::NoItem);
            }
            if e.size > a.limits().max_nested_archive {
                return Err(ArchiveError::TooBig(None).into());
            }
            self.nested += 1;
            let tmp = format!(".archive-{}", self.nested);
            let base = p.rsplit('/').next().unwrap_or(&p);
            let result = self.walk_nested(a, e, &tmp, base, &segs[i + 1..]);
            let _ = self.dest.remove_all(&tmp);
            return result;
        }
        let prefix = segs.join("/");
        let under = |p: &str| -> Option<String> {
            if prefix.is_empty() {
                return Some(p.to_owned());
            }
            p.strip_prefix(&prefix)?.strip_prefix('/').map(str::to_owned)
        };
        let total = a.entries.iter().filter(|e| !e.dir && e.size > 0 && under(&e.path).is_some()).map(|e| e.size).sum();
        self.total(total);
        self.dest.mkdir_all(&self.folder)?;
        let folder = self.folder.clone();
        a.unpack(self.cancel, self.dest, &mut |e| under(&e.path).map(|rest| format!("{folder}/{rest}")), &mut self.w)?;
        Ok(())
    }

    /// Unpacks the archive `e` inside `a` into `<tmp>/<base>` and walks down `rest` in it.
    fn walk_nested(&mut self, a: &Archive, e: &ArchiveMember, tmp: &str, base: &str, rest: &[String]) -> Result<(), StageError> {
        let rel = format!("{tmp}/{base}");
        self.total(e.size);
        let index = e.index;
        a.unpack(self.cancel, self.dest, &mut |x| (x.index == index).then(|| rel.clone()), &mut self.w)?;
        let format = self.dest.read_head(&rel, 8).and_then(|h| sniff_archive(&h)).ok_or_else(|| StageError::Other(format!("{base} isn't an archive the launcher reads")))?;
        let inner = Archive::open(self.dest, &rel, format, self.limits)?;
        self.walk_archive(&inner, rest)
    }
}

/// Adds up the sizes of the plain files under a folder of `root` (for the progress bar; nothing is opened), counting
/// at most `max` entries.
fn tree_size(root: &ConfinedDir, dir: &str, max: usize) -> u64 {
    let Ok(sub) = root.sub(dir) else { return 0 };
    let (mut n, mut count) = (0u64, 1usize);
    let mut stack = vec![String::new()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = sub.read_dir(&d, max.saturating_add(1)) else { continue };
        for e in entries {
            count += 1;
            if count > max {
                return n;
            }
            let p = join_item_path(&d, &e.name);
            if e.dir {
                stack.push(p);
            } else if e.regular {
                n += sub.lstat(&p).map_or(0, |m| m.len());
            }
        }
    }
    n
}

/// Copies the folder `from` (in `src`; `"."` for `src` itself) to the new folder `to` (in `dst`): its folders and plain
/// files only, each read through [`ConfinedDir`] and refused when it isn't the file the walk found (a file replaced
/// by a link meanwhile). A link, a device or a pipe stops the copy, as `check_import_tree` does; so do more than
/// `max_entries` files and folders, and `cancel`. What is written is counted by `w`.
///
/// # Errors
/// What stopped it, in the player's words (a link: `<folder> holds a link (<path>): copy the files themselves`).
pub fn copy_tree_into(cancel: &AtomicBool, src: &ConfinedDir, from: &str, dst: &ConfinedDir, to: &str, w: &mut UnpackWriter, max_entries: usize) -> Result<(), StageError> {
    let sub = src.sub(from)?;
    match dst.lstat(to) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Ok(_) => return Err(StageError::Other(format!("{to} is already there"))),
        Err(e) => return Err(e.into()),
    }
    dst.mkdir_all(to)?;
    let name = if from.is_empty() || from == "." { to.to_owned() } else { from.rsplit('/').next().unwrap_or(from).to_owned() };
    if cancel.load(Ordering::SeqCst) {
        return Err(stopped());
    }
    let mut copy = Copy { cancel, sub: &sub, dst, to, name, w, count: 1, max: max_entries };
    if copy.count > copy.max {
        return Err(ImportError::TooMany { name: copy.name }.into());
    }
    copy.walk("")
}

struct Copy<'a> {
    cancel: &'a AtomicBool,
    sub: &'a ConfinedDir,
    dst: &'a ConfinedDir,
    to: &'a str,
    name: String,
    w: &'a mut UnpackWriter,
    count: usize,
    max: usize,
}

impl Copy<'_> {
    /// Copies the folder `dir` (in the source) depth first, in name order, each folder before what is in it.
    fn walk(&mut self, dir: &str) -> Result<(), StageError> {
        let entries = self.sub.read_dir(dir, self.max.saturating_add(1))?;
        for e in entries {
            if self.cancel.load(Ordering::SeqCst) {
                return Err(stopped());
            }
            self.count += 1;
            if self.count > self.max {
                return Err(ImportError::TooMany { name: self.name.clone() }.into());
            }
            let p = join_item_path(dir, &e.name);
            let target = format!("{}/{p}", self.to);
            if e.link {
                return Err(ImportError::Link { name: self.name.clone(), path: Some(p) }.into());
            }
            if e.dir {
                self.dst.mkdir_all(&target)?;
                self.walk(&p)?;
                continue;
            }
            if !e.regular {
                return Err(ImportError::NotAFile { name: self.name.clone(), path: p }.into());
            }
            let (mut f, _) = self.sub.open_file(&p).map_err(|err| match err.kind() {
                io::ErrorKind::NotFound | io::ErrorKind::InvalidInput => StageError::Other(format!("{}: {p} {CHANGED_WHILE_COPIED}", self.name)),
                _ => err.into(),
            })?;
            self.w.file(self.cancel, self.dst, &target, &mut f)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::archives::MAX_IMPORT_ENTRIES;

    fn temp(tag: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("lc-desktop-stage-{tag}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(p: &std::path::Path, body: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
    }

    fn copy(import: &std::path::Path, name: &str, dest: &std::path::Path, cancel: bool, max: usize) -> Result<(), String> {
        let src = ConfinedDir::open(import).unwrap();
        let dst = ConfinedDir::open(dest).unwrap();
        let mut w = UnpackWriter::new(1 << 30);
        copy_tree_into(&AtomicBool::new(cancel), &src, name, &dst, name, &mut w, max).map_err(|e| e.to_string())
    }

    fn listing(dir: &std::path::Path) -> Vec<String> {
        let mut out = Vec::new();
        let mut stack = vec![dir.to_path_buf()];
        while let Some(d) = stack.pop() {
            out.push(d.strip_prefix(dir.parent().unwrap()).unwrap().to_string_lossy().replace('\\', "/"));
            for e in std::fs::read_dir(&d).unwrap().flatten() {
                if e.file_type().unwrap().is_dir() {
                    stack.push(e.path());
                } else {
                    out.push(e.path().strip_prefix(dir.parent().unwrap()).unwrap().to_string_lossy().replace('\\', "/"));
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = e.metadata().unwrap().permissions().mode();
                    assert_eq!(mode & 0o077, 0, "{} is {mode:o}: others may read or write it", e.path().display());
                }
            }
        }
        out.sort();
        out
    }

    // Go's TestCopyImportTree
    #[test]
    fn copy_import_tree() {
        let base = temp("copy");
        let import = base.join("import");
        write(&import.join("circuit/track.kn5"), "kn5");
        write(&import.join("circuit/ui/ui_track.json"), "{}");
        write(&import.join("circuit/ui/layout/outline.png"), "png");
        write(&import.join("other/secret.txt"), "TOP SECRET");
        std::fs::create_dir_all(import.join("circuit/empty")).unwrap();
        let dest = base.join("dest");
        std::fs::create_dir_all(&dest).unwrap();
        copy(&import, "circuit", &dest, false, MAX_IMPORT_ENTRIES).unwrap();
        assert_eq!(listing(&dest.join("circuit")), ["circuit", "circuit/empty", "circuit/track.kn5", "circuit/ui", "circuit/ui/layout", "circuit/ui/layout/outline.png", "circuit/ui/ui_track.json"]);
        assert_eq!(std::fs::read_to_string(dest.join("circuit/ui/layout/outline.png")).unwrap(), "png");

        // More files and folders than allowed stop it
        let dest_many = base.join("dest-many");
        std::fs::create_dir_all(&dest_many).unwrap();
        assert_eq!(copy(&import, "circuit", &dest_many, false, 4).unwrap_err(), "circuit holds more than 200000 files and folders");
        // A stopped job stops the copy
        let dest_stopped = base.join("dest-stopped");
        std::fs::create_dir_all(&dest_stopped).unwrap();
        assert_eq!(copy(&import, "circuit", &dest_stopped, true, MAX_IMPORT_ENTRIES).unwrap_err(), STOPPED);

        #[cfg(unix)]
        {
            // A link in it, to a file outside or inside, stops the copy
            std::os::unix::fs::symlink(import.join("other/secret.txt"), import.join("circuit/ui/skin.dds")).unwrap();
            let dest2 = base.join("dest2");
            std::fs::create_dir_all(&dest2).unwrap();
            let err = copy(&import, "circuit", &dest2, false, MAX_IMPORT_ENTRIES).unwrap_err();
            assert_eq!(err, "circuit holds a link (ui/skin.dds): copy the files themselves");
            assert!(std::fs::read(dest2.join("circuit/ui/skin.dds")).is_err(), "the link's file was copied");
            // And the folder itself as a link isn't opened
            std::fs::remove_file(import.join("circuit/ui/skin.dds")).unwrap();
            std::os::unix::fs::symlink(import.join("other"), import.join("linked")).unwrap();
            let dest3 = base.join("dest3");
            std::fs::create_dir_all(&dest3).unwrap();
            assert!(copy(&import, "linked", &dest3, false, MAX_IMPORT_ENTRIES).is_err(), "a linked folder was copied");
        }
        let _ = std::fs::remove_dir_all(base);
    }

    // Go's TestDiskFullIsSaidPlainly
    #[test]
    fn a_full_disk_is_said_plainly() {
        let full = || io::Error::from(io::ErrorKind::StorageFull);
        let want = "the disk the launcher keeps its files on is full: free some space, then convert it again (a circuit can take several gigabytes while it is converted)";
        for e in [StageError::from(full()), ArchiveError::Write { rel: "a/b".into(), source: full() }.into(), ArchiveError::Io(full()).into(), ImportError::Io(full()).into()] {
            assert_eq!(e, StageError::DiskFull);
            assert_eq!(e.to_string(), want);
        }
        #[cfg(unix)]
        assert_eq!(StageError::from(io::Error::from_raw_os_error(28)), StageError::DiskFull);
        #[cfg(windows)]
        for code in [39, 112] {
            assert_eq!(StageError::from(io::Error::from_raw_os_error(code)), StageError::DiskFull);
        }
        assert_eq!(StageError::from(ArchiveError::Twice("a".into())).to_string(), "a is in it twice (or under two names this computer takes as one)");
        assert_eq!(StageError::from(ImportError::NoItem), StageError::NoItem);
    }

    #[test]
    fn the_copy_s_path_reads_as_the_item() {
        let path = Path::new("t").join("staging").join("i1").join("content").join("cars").join("gt x");
        let words = Words::new(&path, "GT X");
        assert_eq!(words.of(&format!("no model in {}: {}", path.display(), path.join("a.kn5").display())), format!("no model in GT X: {}", Path::new("GT X").join("a.kn5").display()));
        if cfg!(windows) {
            assert_eq!(words.of("t/staging/i1/content/cars/gt x/a.kn5"), "GT X/a.kn5");
        }
        assert_eq!(Words::default().of("as it is"), "as it is");
    }

    #[test]
    fn tree_size_and_texts() {
        let base = temp("size");
        write(&base.join("a/b.bin"), "12345");
        write(&base.join("a/c/d.bin"), "123");
        let root = ConfinedDir::open(&base).unwrap();
        assert_eq!(tree_size(&root, "a", MAX_IMPORT_ENTRIES), 8);
        assert_eq!(tree_size(&root, "missing", MAX_IMPORT_ENTRIES), 0);
        // A name in another case is the one there; past the last that is there, the rest is as asked
        let segs = |v: &[&str]| v.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(fold_segs(&RootTree(&root), &segs(&["A", "C", "D.BIN"])), ["a", "c", "d.bin"]);
        assert_eq!(fold_segs(&RootTree(&root), &segs(&["A", "x", "C"])), ["a", "x", "C"]);
        assert!(is_text_file("Read me.TXT") && is_text_file("x.md") && is_text_file("a.Nfo") && !is_text_file("txt") && !is_text_file("a.pdf"));
        let _ = std::fs::remove_dir_all(base);
    }
}
