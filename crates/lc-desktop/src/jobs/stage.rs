//! One item of the import folder copied or unpacked into a private folder before it is converted (Go's `stageItem`,
//! `stager`, `copyTreeInto`, `treeSize`). The copy is what the converter reads: what is in the import folder can
//! change while it runs, minutes later, without reaching it. Everything is read through [`ConfinedDir`] (nothing
//! outside the import folder can be reached, whatever is swapped in) and written as new files into a folder no one
//! else can write to.

use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use crate::archives::{Archive, ArchiveError, ArchiveMember, ConfinedDir, Limits, UnpackWriter, is_link, portable_path, sniff_archive};
use crate::imports::{ArchiveTree, ImportError, ImportItem, ImportTree, RootTree, detect_folder, join_item_path, valid_import_name};

use super::{Job, MAX_TEXT_BYTES, MAX_TEXTS, MAX_WARNINGS, STOPPED, Shared, make_temp_dir, private_dir_builder, remove_any};

/// The text error for a file of the import folder replaced while it was copied.
const CHANGED_WHILE_COPIED: &str = "changed while it was copied: convert it again";

/// An item's copy: its folder, and the private folder it is in, removed with everything in it when dropped.
pub struct Staged {
    /// The item's folder in the copy.
    pub path: PathBuf,
    dir: PathBuf,
}

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn no_item() -> String {
    ImportError::NoItem.to_string()
}

fn text(e: impl ToString) -> String {
    e.to_string()
}

/// Whether a file is a readme or a licence to carry along (`.txt`, `.md`, `.rtf`, `.nfo`).
fn is_text_file(name: &str) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else { return false };
    ["txt", "md", "rtf", "nfo"].iter().any(|t| ext.eq_ignore_ascii_case(t))
}

/// A new private folder in the staging folder. What an earlier launcher left there (one that stopped mid-copy) goes
/// first.
fn new_staging(sh: &Shared) -> std::io::Result<PathBuf> {
    sh.tc.make_dir()?;
    let base = sh.staging_dir();
    remove_any(&base)?;
    private_dir_builder(false).create(&base)?;
    make_temp_dir(&base, "import-")
}

/// Copies or unpacks one item of the import folder's entry `name` into a new private folder, as `<that
/// folder>/<item name>`, and returns the item's folder there (removed with it when dropped). The text files met on
/// the way down to it (a readme beside the car's folder, in the archive it came in) are copied into it, so the
/// converter reads what its author wrote about it. It is recognised again in the copy, which is what is converted.
pub fn stage_item(sh: &Shared, job: &Arc<Job>, name: &str, it: &ImportItem) -> Result<Staged, String> {
    let dir = new_staging(sh).map_err(text)?;
    let mut staged = Staged { path: PathBuf::new(), dir: dir.clone() };
    let src = ConfinedDir::open(&sh.import_dir).map_err(text)?;
    let dest = ConfinedDir::open(&dir).map_err(text)?;
    let folder = if valid_import_name(&it.name) { it.name.clone() } else { "item".to_owned() };
    let base = Arc::new(AtomicU64::new(0));
    let (progress_job, progress_base, skip_job) = (Arc::clone(job), Arc::clone(&base), Arc::clone(job));
    let w = UnpackWriter::new(sh.limits.max_unpack_bytes)
        .on_progress(move |n| progress_job.update(|s| s.done = n.saturating_sub(progress_base.load(Ordering::SeqCst))))
        .on_skip(move |what| {
            skip_job.log.add(format!("warning: left out {what}"));
            let w = format!("Left out {what}");
            skip_job.update(|s| {
                if !s.warnings.contains(&w) && s.warnings.len() < MAX_WARNINGS {
                    s.warnings.push(w);
                }
            });
        });
    let mut st = Stager { cancel: &job.ctl.stop, dest, folder, w, base, job, limits: &sh.limits, texts: Vec::new(), nested: 0 };
    let segs: Vec<&str> = if it.path.is_empty() { Vec::new() } else { it.path.split('/').collect() };
    let info = src.lstat(name).map_err(|_| no_item())?;
    if is_link(&info) {
        return Err(ImportError::Link { name: name.to_owned(), path: None }.to_string());
    } else if info.is_dir() {
        let sub = src.sub(name).map_err(text)?;
        st.walk_dir(&sub, &segs)?;
    } else if info.is_file() {
        let format = src.read_head(name, 8).and_then(|h| sniff_archive(&h)).ok_or_else(no_item)?;
        let a = Archive::open(&src, name, format, &sh.limits).map_err(text)?;
        st.w.limit = a.unpack_limit();
        st.walk_archive(&a, &segs)?;
    } else {
        return Err(no_item());
    }
    st.write_texts();
    let (kind, file) = detect_folder(&RootTree(&st.dest), &st.folder);
    if kind != it.kind || file != it.file {
        if it.in_archive {
            return Err(format!("{} wasn't recognised once unpacked (as {kind}): it may be damaged", it.name));
        }
        return Err(format!("{} {CHANGED_WHILE_COPIED}", it.name));
    }
    staged.path = dir.join(&st.folder);
    Ok(staged)
}

/// Copies or unpacks one item into the staging folder.
struct Stager<'a> {
    cancel: &'a AtomicBool,
    dest: ConfinedDir,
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

impl Stager<'_> {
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
    fn walk_dir(&mut self, sub: &ConfinedDir, segs: &[&str]) -> Result<(), String> {
        for i in 0..segs.len() {
            self.dir_texts(sub, &segs[..i].join("/"));
            let p = segs[..=i].join("/");
            let info = sub.lstat(&p).map_err(|_| no_item())?;
            if is_link(&info) {
                return Err(ImportError::Link { name: p, path: None }.to_string());
            }
            if info.is_dir() {
                continue;
            }
            if !info.is_file() {
                return Err(no_item());
            }
            let format = sub.read_head(&p, 8).and_then(|h| sniff_archive(&h)).ok_or_else(no_item)?;
            let a = Archive::open(sub, &p, format, self.limits).map_err(text)?;
            self.w.limit = self.w.limit.min(a.unpack_limit());
            return self.walk_archive(&a, &segs[i + 1..]);
        }
        let from = if segs.is_empty() { ".".to_owned() } else { segs.join("/") };
        let size = tree_size(sub, &from, self.limits.max_entries);
        self.total(size);
        copy_tree_into(self.cancel, sub, &from, &self.dest, &self.folder, &mut self.w, self.limits.max_entries)
    }

    /// Walks down `segs` in an archive: through its folders, and into an archive inside it when one is on the way
    /// (unpacked beside the item's folder, read, then removed); what is under the folder `segs` ends at is unpacked.
    fn walk_archive(&mut self, a: &Archive, segs: &[&str]) -> Result<(), String> {
        if a.encrypted {
            return Err(ArchiveError::Encrypted.to_string());
        }
        if let Some(u) = &a.unsafe_name {
            return Err(ArchiveError::Unsafe(u.clone()).to_string());
        }
        let tree = ArchiveTree::new(a);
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
            let Some(e) = tree.files.get(&p).cloned() else {
                return Err(no_item());
            };
            if e.size > a.limits().max_nested_archive {
                return Err(ArchiveError::TooBig(None).to_string());
            }
            self.nested += 1;
            let tmp = format!(".archive-{}", self.nested);
            let base = p.rsplit('/').next().unwrap_or(&p);
            let result = self.walk_nested(a, &e, &tmp, base, &segs[i + 1..]);
            let _ = self.dest.remove_all(&tmp);
            return result;
        }
        let prefix = segs.join("/");
        let under = |p: &str| -> Option<String> {
            if prefix.is_empty() {
                return Some(p.to_owned());
            }
            p.strip_prefix(&format!("{prefix}/")).map(str::to_owned)
        };
        let total = a.entries.iter().filter(|e| !e.dir && e.size > 0 && under(&e.path).is_some()).map(|e| e.size).sum();
        self.total(total);
        self.dest.mkdir_all(&self.folder).map_err(text)?;
        let folder = self.folder.clone();
        a.unpack(self.cancel, &self.dest, &mut |e| under(&e.path).map(|rest| format!("{folder}/{rest}")), &mut self.w).map_err(text)
    }

    /// Unpacks the archive `e` inside `a` into `<tmp>/<base>` and walks down `rest` in it.
    fn walk_nested(&mut self, a: &Archive, e: &ArchiveMember, tmp: &str, base: &str, rest: &[&str]) -> Result<(), String> {
        let rel = format!("{tmp}/{base}");
        self.total(e.size);
        let index = e.index;
        a.unpack(self.cancel, &self.dest, &mut |x| (x.index == index).then(|| rel.clone()), &mut self.w).map_err(text)?;
        let format = self.dest.read_head(&rel, 8).and_then(|h| sniff_archive(&h)).ok_or_else(|| format!("{base} isn't an archive the launcher reads"))?;
        let inner = Archive::open(&self.dest, &rel, format, self.limits).map_err(text)?;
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
pub fn copy_tree_into(cancel: &AtomicBool, src: &ConfinedDir, from: &str, dst: &ConfinedDir, to: &str, w: &mut UnpackWriter, max_entries: usize) -> Result<(), String> {
    let sub = src.sub(from).map_err(text)?;
    match dst.lstat(to) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Ok(_) => return Err(format!("{to} is already there")),
        Err(e) => return Err(e.to_string()),
    }
    dst.mkdir_all(to).map_err(text)?;
    let name = if from.is_empty() || from == "." { to.to_owned() } else { from.rsplit('/').next().unwrap_or(from).to_owned() };
    if cancel.load(Ordering::SeqCst) {
        return Err(STOPPED.into());
    }
    let mut copy = Copy { cancel, sub: &sub, dst, to, name, w, count: 1, max: max_entries };
    if copy.count > copy.max {
        return Err(ImportError::TooMany { name: copy.name }.to_string());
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
    fn walk(&mut self, dir: &str) -> Result<(), String> {
        let entries = self.sub.read_dir(dir, self.max.saturating_add(1)).map_err(text)?;
        for e in entries {
            if self.cancel.load(Ordering::SeqCst) {
                return Err(STOPPED.into());
            }
            self.count += 1;
            if self.count > self.max {
                return Err(ImportError::TooMany { name: self.name.clone() }.to_string());
            }
            let p = join_item_path(dir, &e.name);
            let target = format!("{}/{p}", self.to);
            if e.link {
                return Err(ImportError::Link { name: self.name.clone(), path: Some(p) }.to_string());
            }
            if e.dir {
                self.dst.mkdir_all(&target).map_err(text)?;
                self.walk(&p)?;
                continue;
            }
            if !e.regular {
                return Err(ImportError::NotAFile { name: self.name.clone(), path: p }.to_string());
            }
            let (mut f, _) = self.sub.open_file(&p).map_err(|err| match err.kind() {
                std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidInput => format!("{}: {p} {CHANGED_WHILE_COPIED}", self.name),
                _ => err.to_string(),
            })?;
            self.w.file(self.cancel, self.dst, &target, &mut f).map_err(text)?;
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
        copy_tree_into(&AtomicBool::new(cancel), &src, name, &dst, name, &mut w, max)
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

    #[test]
    fn tree_size_and_texts() {
        let base = temp("size");
        write(&base.join("a/b.bin"), "12345");
        write(&base.join("a/c/d.bin"), "123");
        let root = ConfinedDir::open(&base).unwrap();
        assert_eq!(tree_size(&root, "a", MAX_IMPORT_ENTRIES), 8);
        assert_eq!(tree_size(&root, "missing", MAX_IMPORT_ENTRIES), 0);
        assert!(is_text_file("Read me.TXT") && is_text_file("x.md") && is_text_file("a.Nfo") && !is_text_file("txt") && !is_text_file("a.pdf"));
        let _ = std::fs::remove_dir_all(base);
    }
}
