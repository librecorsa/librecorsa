//! The archive reader's guarantees, each checked on the bytes actually written: what is unpacked lands inside the
//! staging folder, links are never made nor written through, bombs stop at the bounds, and a password, a split archive
//! or a damaged one is told as Go tells it (`launcher/archives_test.go`).

mod common;

use std::io::{Cursor, Write};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use common::TempDir;
use lc_desktop::archives::{Archive, ArchiveError, ArchiveFormat, ArchiveMember, ConfinedDir, Limits, UnpackWriter, sniff_archive};
use lc_desktop::imports::{ArchiveScanner, ArchiveTree, ImportTree, KIND_AC_CAR, detect_import, find_items, list_imports};

/// One entry of a test archive: a file (`body`), a folder (a name ending in `/`), or a symbolic link (`link`, `body`
/// its target).
#[derive(Clone)]
struct Entry {
    name: String,
    body: Vec<u8>,
    link: bool,
}

fn file(name: &str, body: &str) -> Entry {
    Entry { name: name.into(), body: body.as_bytes().to_vec(), link: false }
}

fn link(name: &str, target: &str) -> Entry {
    Entry { name: name.into(), body: target.as_bytes().to_vec(), link: true }
}

/// A car of the original game's files, in a folder of that name under prefix.
fn car_files(prefix: &str, car: &str) -> Vec<Entry> {
    vec![file(&format!("{prefix}{car}/data.acd"), "acd"), file(&format!("{prefix}{car}/{car}.kn5"), "kn5 model"), file(&format!("{prefix}{car}/ui/ui_car.json"), "{}")]
}

fn zip_of(entries: &[Entry]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for e in entries {
        if e.link {
            w.add_symlink(e.name.as_str(), String::from_utf8_lossy(&e.body), opts).unwrap();
        } else if e.name.ends_with('/') {
            w.add_directory(e.name.as_str(), opts).unwrap();
        } else {
            w.start_file(e.name.as_str(), opts).unwrap();
            w.write_all(&e.body).unwrap();
        }
    }
    w.finish().unwrap().into_inner()
}

/// A zip with a car's file and one entry named `name` exactly (written under a placeholder of the same length, then
/// patched in, so no writer's own checks stand in the way).
fn zip_named(name: &[u8]) -> Vec<u8> {
    let placeholder = "q".repeat(name.len());
    let mut b = zip_of(&[file("car/data.acd", "x"), file(&placeholder, "evil")]);
    let ph = placeholder.as_bytes();
    let mut i = 0;
    let mut patched = 0;
    while i + ph.len() <= b.len() {
        if &b[i..i + ph.len()] == ph {
            b[i..i + ph.len()].copy_from_slice(name);
            i += ph.len();
            patched += 1;
        } else {
            i += 1;
        }
    }
    assert_eq!(patched, 2, "the name is in the local and the central header");
    b
}

/// Sets the password flag on every entry of a zip (its local and central headers).
fn mark_encrypted(mut b: Vec<u8>) -> Vec<u8> {
    for i in 0..b.len().saturating_sub(10) {
        if b[i..].starts_with(b"PK\x03\x04") {
            b[i + 6] |= 1;
        } else if b[i..].starts_with(b"PK\x01\x02") {
            b[i + 8] |= 1;
        }
    }
    b
}

fn vint(b: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        b.push((v as u8) | 0x80);
        v >>= 7;
    }
    b.push(v as u8);
}

fn rar_block(out: &mut Vec<u8>, typ: u64, flags: u64, fields: &[u8], data_size: usize) {
    let mut h = Vec::new();
    vint(&mut h, typ);
    vint(&mut h, flags);
    if flags & 2 != 0 {
        vint(&mut h, data_size as u64);
    }
    h.extend_from_slice(fields);
    let mut sized = Vec::new();
    vint(&mut sized, h.len() as u64);
    sized.extend_from_slice(&h);
    out.extend_from_slice(&crc32fast::hash(&sized).to_le_bytes());
    out.extend_from_slice(&sized);
}

/// A RAR 5 archive of stored files (and folders, names ending in `/`): enough of the format for the reader, written
/// by hand as no RAR writer is free to use (Go's `rarOf`).
fn rar_of(entries: &[Entry]) -> Vec<u8> {
    let mut out = b"Rar!\x1a\x07\x01\x00".to_vec();
    rar_block(&mut out, 1, 0, &[0], 0);
    for e in entries {
        let dir = e.name.ends_with('/');
        let name = e.name.trim_end_matches('/');
        let mut fields = Vec::new();
        vint(&mut fields, if dir { 0x0001 } else { 0x0004 });
        vint(&mut fields, e.body.len() as u64);
        vint(&mut fields, 0x20);
        if !dir {
            fields.extend_from_slice(&crc32fast::hash(&e.body).to_le_bytes());
        }
        vint(&mut fields, 0);
        vint(&mut fields, 0);
        vint(&mut fields, name.len() as u64);
        fields.extend_from_slice(name.as_bytes());
        if dir {
            rar_block(&mut out, 2, 0, &fields, 0);
        } else {
            rar_block(&mut out, 2, 2, &fields, e.body.len());
            out.extend_from_slice(&e.body);
        }
    }
    rar_block(&mut out, 5, 0, &[0], 0);
    out
}

/// A 7z of the entries (each in a block of its own, LZMA2), links as Unix symbolic links in the attributes.
fn sevenz_of(entries: &[Entry]) -> Vec<u8> {
    let mut w = sevenz_rust2::ArchiveWriter::new(Cursor::new(Vec::new())).unwrap();
    for e in entries {
        if e.name.ends_with('/') {
            w.push_archive_entry::<&[u8]>(sevenz_rust2::ArchiveEntry::new_directory(e.name.trim_end_matches('/')), None).unwrap();
            continue;
        }
        let mut entry = sevenz_rust2::ArchiveEntry::new_file(&e.name);
        if e.link {
            entry.has_windows_attributes = true;
            entry.windows_attributes = 0x8000 | (0o120_777 << 16);
        }
        w.push_archive_entry(entry, Some(e.body.as_slice())).unwrap();
    }
    w.finish().unwrap().into_inner()
}

/// A solid 7z of the files: one block for them all.
fn solid_7z_of(entries: &[Entry]) -> Vec<u8> {
    let mut w = sevenz_rust2::ArchiveWriter::new(Cursor::new(Vec::new())).unwrap();
    let list = entries.iter().map(|e| sevenz_rust2::ArchiveEntry::new_file(&e.name)).collect();
    let readers = entries.iter().map(|e| sevenz_rust2::SourceReader::from(e.body.as_slice())).collect();
    w.push_archive_entries(list, readers).unwrap();
    w.finish().unwrap().into_inner()
}

/// A 7z (LZMA2, solid) made by 7-Zip of three small files: pack/readme.txt ("For personal use only."),
/// pack/content/cars/c7/c7.kn5 and pack/content/cars/c7/data/car.ini (Go's `small7z`).
const SMALL_7Z: &str = "N3q8ryccAAQYOofq2QAAAAAAAAAiAAAAAAAAADsjIoABACJhIGNhcltIRUFERVJdRm9yIHBlcnNvbmFsIHVzZSBvbmx5LgAAAIEzB64P0Hif/J8/R0EFh4ajQDx9Fv65TPNS9qZWMMyLJbGUAZCtSq2beDak/9DVT565e/oMNjRbWtmEA2x+rkbVZlmuIstL4UfjUgFn7LIJzIQa4289sB3p0V8ttxnNAdXYvW3GQpeXQeBpYv0oB234p0YcoD29Eh8/ZNlTOgAICtb676miLHVTeJlDXfo/NC15c4exYzexS6giSljtLlSAQkFMPKh+EC1xJ0A76CAAFwYnAQmAsgAHCwEAASMDAQEFXQAQAAAMge4KAXiykPAAAA==";

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/archives").join(name)).unwrap()
}

struct Setup {
    _tmp: TempDir,
    src: ConfinedDir,
    dest: ConfinedDir,
    outside: std::path::PathBuf,
}

/// A folder holding the archive (`src`), a staging folder (`dest`) and one beside them that nothing may reach.
fn setup(name: &str, bytes: &[u8]) -> Setup {
    let tmp = TempDir::new("archives");
    for d in ["src", "dest", "outside"] {
        std::fs::create_dir_all(tmp.0.join(d)).unwrap();
    }
    std::fs::write(tmp.0.join("src").join(name), bytes).unwrap();
    Setup { src: ConfinedDir::open(tmp.0.join("src")).unwrap(), dest: ConfinedDir::open(tmp.0.join("dest")).unwrap(), outside: tmp.0.join("outside"), _tmp: tmp }
}

fn open(s: &Setup, name: &str) -> Archive {
    open_with(s, name, &Limits::default())
}

fn open_with(s: &Setup, name: &str, limits: &Limits) -> Archive {
    let format = sniff_archive(&s.src.read_head(name, 8).unwrap()).expect("an archive");
    Archive::open(&s.src, name, format, limits).unwrap()
}

fn all(e: &ArchiveMember) -> Option<String> {
    Some(e.path.clone())
}

fn unpack_all(a: &Archive, dest: &ConfinedDir, w: &mut UnpackWriter) -> Result<(), ArchiveError> {
    a.unpack(&AtomicBool::new(false), dest, &mut all, w)
}

fn read(dir: &ConfinedDir, rel: &str) -> String {
    std::fs::read_to_string(dir.path().join(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
}

/// Every file under a folder, with its size.
fn tree(dir: &Path) -> Vec<(String, u64)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let e = e.unwrap();
            let m = std::fs::symlink_metadata(e.path()).unwrap();
            if m.is_dir() {
                stack.push(e.path());
            } else {
                out.push((e.path().strip_prefix(dir).unwrap().to_string_lossy().replace('\\', "/"), m.len()));
            }
        }
    }
    out.sort();
    out
}

// Go's TestUnpackZip
#[test]
fn zip_unpacks_what_is_asked_and_leaves_out_links_and_device_names() {
    let mut entries = car_files("pack/content/cars/", "my_car");
    entries.extend([
        file("pack/Read me.txt", "personal use only"),
        file("pack\\content\\cars\\my_car\\data\\extra.ini", "backslashes"),
        link("pack/content/cars/my_car/skin.dds", "/etc/passwd"),
        file("pack/content/cars/my_car/CON.txt", "a device name"),
        file("pack/content/cars/my_car/bell\u{7}.txt", "a control character"),
        file("pack/__MACOSX/._x", "junk"),
    ]);
    let s = setup("pack.zip", &zip_of(&entries));
    let a = open(&s, "pack.zip");
    assert!(a.format == ArchiveFormat::Zip && !a.encrypted && a.unsafe_name.is_none(), "{a:?}");
    let skipped = Arc::new(Mutex::new(Vec::<String>::new()));
    let sk = Arc::clone(&skipped);
    let mut w = UnpackWriter::new(a.unpack_limit()).on_skip(move |what| sk.lock().unwrap().push(what.to_string()));
    a.unpack(&AtomicBool::new(false), &s.dest, &mut |e| e.path.strip_prefix("pack/content/cars/").map(str::to_string), &mut w).unwrap();
    for (name, want) in [("my_car/data.acd", "acd"), ("my_car/data/extra.ini", "backslashes"), ("my_car/my_car.kn5", "kn5 model")] {
        assert_eq!(read(&s.dest, name), want, "{name}");
    }
    assert!(std::fs::symlink_metadata(s.dest.path().join("my_car/skin.dds")).is_err(), "the link was unpacked");
    assert!(!s.dest.path().join("Read me.txt").exists(), "an entry not asked for was unpacked");
    let names: Vec<String> = tree(s.dest.path()).into_iter().map(|(n, _)| n).collect();
    assert_eq!(names, ["my_car/data.acd", "my_car/data/extra.ini", "my_car/my_car.kn5", "my_car/ui/ui_car.json"]);
    let skipped = skipped.lock().unwrap().clone();
    assert_eq!(skipped.len(), 3, "{skipped:?}");
    assert!(skipped[0].contains("link") && skipped[1].contains("CON.txt") && skipped[2].contains("bell"), "{skipped:?}");
    assert_eq!(w.written, ("acd".len() + "kn5 model".len() + "{}".len() + "backslashes".len()) as u64);

    // Past the bound, it stops, and nothing past the bound is on disk
    let mut small = UnpackWriter::new(5);
    let err = a.unpack(&AtomicBool::new(false), &s.dest, &mut |e| Some(format!("again/{}", e.path)), &mut small).unwrap_err();
    assert!(err.is_too_big(), "past the bound: {err}");
    let again: u64 = tree(s.dest.path()).iter().filter(|(n, _)| n.starts_with("again/")).map(|(_, l)| l).sum();
    assert!(again <= 5 && small.written <= 5, "{again} bytes written past a bound of 5");
    // A stopped job stops it
    let err = a.unpack(&AtomicBool::new(true), &s.dest, &mut |e| Some(format!("stopped/{}", e.path)), &mut UnpackWriter::new(1 << 30)).unwrap_err();
    assert!(matches!(err, ArchiveError::Stopped), "stopped: {err}");
    assert!(!s.dest.path().join("stopped").join("pack").join("Read me.txt").exists());
}

#[test]
fn zip_traversal_names_refuse_the_whole_archive() {
    for name in [&b"../evil"[..], b"../../evil.txt", b"car/../../evil", b"/etc/passwd", b"C:\\evil", b"C:evil", b"\\\\server\\share\\evil", b"..\\evil", b"a\x00b"] {
        let s = setup("slip.zip", &zip_named(name));
        let a = open(&s, "slip.zip");
        assert_eq!(a.unsafe_name.as_deref().map(str::as_bytes), Some(name), "{name:?} not caught");
        let err = unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)).unwrap_err();
        assert!(matches!(err, ArchiveError::Unsafe(_)), "{name:?}: {err}");
        assert!(err.to_string().contains("outside its folder"));
        assert!(tree(s.dest.path()).is_empty(), "{name:?}: something was written");
        assert!(tree(&s.outside).is_empty());
        assert!(!s.outside.parent().unwrap().join("evil").exists() && !s.outside.parent().unwrap().join("evil.txt").exists());
    }
}

#[test]
fn writer_refuses_paths_that_leave_the_staging_folder() {
    let s = setup("x.zip", &zip_of(&[file("a.txt", "a")]));
    let a = open(&s, "x.zip");
    for to in ["../outside/x", "/tmp/x", "C:/x", "a/../../x", ""] {
        let err = a.unpack(&AtomicBool::new(false), &s.dest, &mut |_| Some(to.to_string()), &mut UnpackWriter::new(1 << 20)).unwrap_err();
        assert!(matches!(err, ArchiveError::Unsafe(_)), "{to:?}: {err}");
    }
    assert!(tree(&s.outside).is_empty() && tree(s.dest.path()).is_empty());
}

#[test]
fn zip_symlink_entry_is_skipped_never_made() {
    let s = setup("links.zip", &zip_of(&[file("car/real.txt", "real"), link("car/escape", "../../outside"), link("car/passwd", "/etc/passwd")]));
    let a = open(&s, "links.zip");
    assert_eq!(a.entries.iter().filter(|e| e.link).count(), 2);
    let skipped = Arc::new(Mutex::new(0));
    let sk = Arc::clone(&skipped);
    let mut w = UnpackWriter::new(1 << 20).on_skip(move |_| *sk.lock().unwrap() += 1);
    unpack_all(&a, &s.dest, &mut w).unwrap();
    assert_eq!(*skipped.lock().unwrap(), 2);
    assert_eq!(tree(s.dest.path()), [("car/real.txt".to_string(), 4)]);
    // Left out of the tree the importer reads too
    let tree = ArchiveTree::new(&a);
    assert!(tree.files.contains_key("car/real.txt") && !tree.files.contains_key("car/escape"));
}

#[test]
fn sevenz_symlink_entry_is_skipped() {
    let s = setup("links.7z", &sevenz_of(&[file("car/real.txt", "real"), link("car/escape", "/etc/passwd")]));
    let a = open(&s, "links.7z");
    assert!(a.entries.iter().any(|e| e.link && e.path == "car/escape"), "{:?}", a.entries);
    unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)).unwrap();
    assert_eq!(tree(s.dest.path()), [("car/real.txt".to_string(), 4)]);
}

#[cfg(unix)]
#[test]
fn links_already_in_the_staging_folder_are_never_written_through() {
    // A file that is a link to one outside, and a folder that is a link to one outside
    let s = setup("car.zip", &zip_of(&[file("car/data.acd", "acd"), file("dir/inside.txt", "x")]));
    std::fs::write(s.outside.join("victim.txt"), "keep").unwrap();
    std::fs::create_dir_all(s.dest.path().join("car")).unwrap();
    std::os::unix::fs::symlink(s.outside.join("victim.txt"), s.dest.path().join("car/data.acd")).unwrap();
    let a = open(&s, "car.zip");
    let err = a.unpack(&AtomicBool::new(false), &s.dest, &mut |e| (e.path == "car/data.acd").then(|| e.path.clone()), &mut UnpackWriter::new(1 << 20)).unwrap_err();
    assert!(matches!(err, ArchiveError::Twice(_)), "{err}");
    assert_eq!(std::fs::read_to_string(s.outside.join("victim.txt")).unwrap(), "keep");

    std::os::unix::fs::symlink(&s.outside, s.dest.path().join("dir")).unwrap();
    let err = a.unpack(&AtomicBool::new(false), &s.dest, &mut |e| (e.path == "dir/inside.txt").then(|| e.path.clone()), &mut UnpackWriter::new(1 << 20)).unwrap_err();
    assert!(matches!(err, ArchiveError::Write { .. }), "{err}");
    assert!(!s.outside.join("inside.txt").exists(), "written through a folder link");
    // A dangling link is refused as well
    std::os::unix::fs::symlink(s.outside.join("nothing-yet"), s.dest.path().join("new.txt")).unwrap();
    let err = a.unpack(&AtomicBool::new(false), &s.dest, &mut |e| (e.path == "car/data.acd").then(|| "new.txt".to_string()), &mut UnpackWriter::new(1 << 20)).unwrap_err();
    assert!(matches!(err, ArchiveError::Twice(_)), "{err}");
    assert!(!s.outside.join("nothing-yet").exists());
}

// Go's TestArchiveNamesAFileTwice: the later one, as unpacking it by hand over the earlier gives
#[test]
fn a_name_twice_gives_the_later_file() {
    for (first, second) in [("car/a.txt", "car\\a.txt"), ("car/a.txt", "car/A.txt")] {
        let s = setup("twice.zip", &zip_of(&[file(first, "one"), file("car/car.kn5", "kn5"), file(second, "two")]));
        let a = open(&s, "twice.zip");
        let skipped = Arc::new(Mutex::new(Vec::new()));
        let told = Arc::clone(&skipped);
        let mut w = UnpackWriter::new(1 << 20).on_skip(move |what| told.lock().unwrap().push(what.to_string()));
        unpack_all(&a, &s.dest, &mut w).unwrap();
        let to = second.replace('\\', "/");
        assert_eq!(read(&s.dest, &to), "two");
        assert_eq!(tree(s.dest.path()).len(), 2);
        assert_eq!(*skipped.lock().unwrap(), [format!("an earlier copy of {to}: the archive has it twice, and the later one is used")]);
    }
}

// From Go's TestFaultsAreContained: a damaged copy of one of Go's 7z library's own test archives (bodgit/sevenzip,
// BSD-3-Clause), which made that library divide by zero. Whatever a reader makes of it, it is that file's problem.
#[test]
fn a_damaged_archive_is_that_files_problem() {
    let s = setup("damaged.7z", include_bytes!("../../../launcher/testdata/damaged-ppmd.7z"));
    std::fs::write(s.src.path().join("good.zip"), zip_of(&car_files("", "car"))).unwrap();
    let list = list_imports(&s.src, &[KIND_AC_CAR.to_string()], &ArchiveScanner::new(s.src.path(), None), Instant::now() + Duration::from_secs(10)).unwrap();
    assert_eq!(list.len(), 2);
    assert!(list[0].name == "damaged.7z" && !list[0].scanning && list[0].items.is_empty(), "{:?}", list[0]);
    assert!(list[1].name == "good.zip" && list[1].items.len() == 1, "{:?}", list[1]);
    // Its directory may read or not; its files don't
    if let Ok(a) = Archive::open(&s.src, "damaged.7z", ArchiveFormat::SevenZ, &Limits::default()) {
        let err = unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)).unwrap_err();
        assert!(err.to_string().contains("damaged"), "{err}");
    }
}

/// Ten megabytes of zeros, deflated to a few kilobytes.
fn bomb() -> Vec<u8> {
    let zeros = String::from_utf8(vec![b'0'; 10 << 20]).unwrap();
    zip_of(&[file("bomb/zeros.txt", &zeros)])
}

#[test]
fn zip_bomb_stops_at_the_ratio_bound() {
    let s = setup("bomb.zip", &bomb());
    let limits = Limits { ratio_floor: 1 << 20, ..Limits::default() };
    let a = open_with(&s, "bomb.zip", &limits);
    let cap = a.unpack_limit();
    assert!(a.size < 64 << 10 && cap == a.size * 200 && cap < 10 << 20, "size {} cap {cap}", a.size);
    let mut w = UnpackWriter::new(cap);
    let err = unpack_all(&a, &s.dest, &mut w).unwrap_err();
    assert!(err.is_too_big(), "{err}");
    assert!(err.to_string().contains("more than the launcher allows"));
    let on_disk: u64 = tree(s.dest.path()).iter().map(|(_, l)| l).sum();
    assert!(on_disk <= cap && w.written <= cap, "{on_disk} bytes on disk past a bound of {cap}");
    // With Go's floor the same archive is in bounds
    assert_eq!(open(&s, "bomb.zip").unpack_limit(), 2 << 30);
}

#[test]
fn zip_bomb_stops_at_a_lowered_total() {
    let s = setup("bomb.zip", &bomb());
    let limits = Limits { max_unpack_bytes: 64 << 10, ..Limits::default() };
    let a = open_with(&s, "bomb.zip", &limits);
    assert_eq!(a.unpack_limit(), 64 << 10);
    let err = unpack_all(&a, &s.dest, &mut UnpackWriter::new(a.unpack_limit())).unwrap_err();
    assert!(err.is_too_big(), "{err}");
    let on_disk: u64 = tree(s.dest.path()).iter().map(|(_, l)| l).sum();
    assert!(on_disk <= 64 << 10, "{on_disk}");
}

#[test]
fn entry_and_file_counts_are_bounded() {
    let entries: Vec<Entry> = (0..20).map(|i| file(&format!("many/{i}.txt"), "x")).collect();
    let s = setup("many.zip", &zip_of(&entries));
    let format = ArchiveFormat::Zip;
    let err = Archive::open(&s.src, "many.zip", format, &Limits { max_entries: 10, ..Limits::default() }).unwrap_err();
    assert!(err.is_too_big(), "{err}");
    let a = open(&s, "many.zip");
    let mut w = UnpackWriter::new(1 << 20);
    w.max_files = 5;
    let err = unpack_all(&a, &s.dest, &mut w).unwrap_err();
    assert!(err.to_string().ends_with("more than 5 files"), "{err}");
    assert_eq!(tree(s.dest.path()).len(), 5);
    // The same for a RAR, through its reader's own bound
    let s = setup("many.rar", &rar_of(&entries));
    let err = Archive::open(&s.src, "many.rar", ArchiveFormat::Rar, &Limits { max_entries: 10, ..Limits::default() }).unwrap_err();
    assert!(err.is_too_big(), "{err}");
}

// Go's TestArchiveRefusals
#[test]
fn encrypted_and_cut_short_zips_are_told() {
    let locked = mark_encrypted(zip_of(&[file("car/data.acd", "x")]));
    let s = setup("locked.zip", &locked);
    let a = open(&s, "locked.zip");
    assert!(a.encrypted);
    let err = unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)).unwrap_err();
    assert!(matches!(err, ArchiveError::Encrypted) && err.to_string().contains("password"), "{err}");

    let cut = zip_of(&car_files("", "car"))[..40].to_vec();
    let s = setup("cut.zip", &cut);
    let err = Archive::open(&s.src, "cut.zip", ArchiveFormat::Zip, &Limits::default()).unwrap_err();
    assert!(err.to_string().contains("damaged"), "{err}");

    // Listed with the reason, and nothing to convert
    let tmp = TempDir::new("refusals");
    std::fs::write(tmp.0.join("slip.zip"), zip_named(b"../../evil.txt")).unwrap();
    std::fs::write(tmp.0.join("locked.zip"), &locked).unwrap();
    std::fs::write(tmp.0.join("cut.zip"), &cut).unwrap();
    let root = ConfinedDir::open(&tmp.0).unwrap();
    let sc = ArchiveScanner::new(&tmp.0, None);
    for (name, want) in [("slip.zip", "outside its folder"), ("locked.zip", "password"), ("cut.zip", "damaged")] {
        let e = detect_import(&root, name, &[KIND_AC_CAR.to_string()], &sc, Instant::now() + Duration::from_secs(5));
        assert!(e.kind == "archive" && e.items.is_empty() && e.problem.contains(want), "{name}: {e:?}");
    }
}

// Go's TestUnpack7z
#[test]
fn sevenz_made_by_7zip_named_zip() {
    let b = base64::engine::general_purpose::STANDARD.decode(SMALL_7Z).unwrap();
    let s = setup("c7.zip", &b);
    let a = open(&s, "c7.zip");
    assert!(a.format == ArchiveFormat::SevenZ && !a.encrypted, "{a:?}");
    let (items, _) = find_items(&ArchiveTree::new(&a), "c7");
    assert_eq!(items.len(), 1);
    assert_eq!((items[0].path.as_str(), items[0].name.as_str(), items[0].kind.as_str()), ("pack/content/cars/c7", "c7", KIND_AC_CAR));
    unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)).unwrap();
    assert_eq!(read(&s.dest, "pack/readme.txt"), "For personal use only.");
    assert_eq!(read(&s.dest, "pack/content/cars/c7/data/car.ini"), "[HEADER]");
}

#[test]
fn sevenz_written_here_unpacks_and_reads_heads() {
    let mut entries = vec![file("pack/", ""), file("pack/readme.txt", "hello"), file("pack/empty.txt", "")];
    entries.extend(car_files("pack/", "car7"));
    let s = setup("pack.7z", &sevenz_of(&entries));
    let a = open(&s, "pack.7z");
    let tree = ArchiveTree::new(&a);
    assert_eq!(tree.head("pack/readme.txt", 3).as_deref(), Some(&b"hel"[..]));
    // Just one file of the archive
    a.unpack(&AtomicBool::new(false), &s.dest, &mut |e| (e.path == "pack/car7/car7.kn5").then(|| "one/car7.kn5".to_string()), &mut UnpackWriter::new(1 << 20)).unwrap();
    assert_eq!(tree_of(&s.dest), [("one/car7.kn5".to_string(), 9)]);
    unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)).unwrap();
    assert_eq!(read(&s.dest, "pack/readme.txt"), "hello");
    assert_eq!(read(&s.dest, "pack/empty.txt"), "");
    assert_eq!(read(&s.dest, "pack/car7/data.acd"), "acd");

    // Solid: one block, picked from its middle
    let files = [file("s/a.txt", "aaaa"), file("s/e.txt", ""), file("s/b.txt", "bbbb"), file("s/c.txt", "cccc")];
    let s = setup("solid.7z", &solid_7z_of(&files));
    let a = open(&s, "solid.7z");
    a.unpack(&AtomicBool::new(false), &s.dest, &mut |e| Some(format!("all/{}", e.path)), &mut UnpackWriter::new(1 << 20)).unwrap();
    assert_eq!(tree_of(&s.dest), [("all/s/a.txt".to_string(), 4), ("all/s/b.txt".to_string(), 4), ("all/s/c.txt".to_string(), 4), ("all/s/e.txt".to_string(), 0)]);
    s.dest.remove_all("all").unwrap();
    a.unpack(&AtomicBool::new(false), &s.dest, &mut |e| (e.path == "s/b.txt").then(|| e.path.clone()), &mut UnpackWriter::new(1 << 20)).unwrap();
    assert_eq!(tree_of(&s.dest), [("s/b.txt".to_string(), 4)]);
    let mut w = UnpackWriter::new(6);
    let err = a.unpack(&AtomicBool::new(false), &s.dest, &mut |e| Some(format!("again/{}", e.path)), &mut w).unwrap_err();
    assert!(err.is_too_big(), "{err}");
    assert_eq!(w.written, 4, "the second file would pass the bound, and none of it is written");
    assert_eq!(tree_of(&s.dest).iter().filter(|(n, _)| n.starts_with("again/")).map(|(_, l)| l).sum::<u64>(), 4);
}

fn tree_of(d: &ConfinedDir) -> Vec<(String, u64)> {
    tree(d.path())
}

#[test]
fn sevenz_traversal_is_refused() {
    let s = setup("slip.7z", &sevenz_of(&[file("ok.txt", "x"), file("../evil.txt", "evil")]));
    let a = open(&s, "slip.7z");
    assert_eq!(a.unsafe_name.as_deref(), Some("../evil.txt"));
    assert!(matches!(unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)), Err(ArchiveError::Unsafe(_))));
    assert!(tree_of(&s.dest).is_empty() && tree(&s.outside).is_empty());
}

// Go's TestUnpackRAR
#[test]
fn rar5_stored_unpacks() {
    let mut entries = vec![file("mazda/", ""), file("mazda/readme.txt", "hello")];
    entries.extend(car_files("", "mazda"));
    let s = setup("mazda.rar", &rar_of(&entries));
    let a = open(&s, "mazda.rar");
    assert!(a.format == ArchiveFormat::Rar && a.entries.len() == 5, "{:?}", a.entries);
    unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)).unwrap();
    assert_eq!(read(&s.dest, "mazda/mazda.kn5"), "kn5 model");
    assert_eq!(read(&s.dest, "mazda/readme.txt"), "hello");
    let (items, _) = find_items(&ArchiveTree::new(&a), "mazda");
    assert_eq!(items.len(), 1);
    assert_eq!((items[0].path.as_str(), items[0].kind.as_str()), ("mazda", KIND_AC_CAR));
    // Its bound holds as the zip's does
    let s2 = setup("mazda.rar", &rar_of(&entries));
    let mut w = UnpackWriter::new(8);
    let err = unpack_all(&open(&s2, "mazda.rar"), &s2.dest, &mut w).unwrap_err();
    assert!(err.is_too_big(), "{err}");
    assert!(tree_of(&s2.dest).iter().map(|(_, l)| l).sum::<u64>() <= 8 && w.written <= 8);
}

#[test]
fn rar5_traversal_is_refused() {
    let s = setup("slip.rar", &rar_of(&[file("ok.txt", "x"), file("../../evil.txt", "evil")]));
    let a = open(&s, "slip.rar");
    assert_eq!(a.unsafe_name.as_deref(), Some("../../evil.txt"));
    assert!(matches!(unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)), Err(ArchiveError::Unsafe(_))));
    assert!(tree_of(&s.dest).is_empty());
}

#[test]
fn rar4_compressed_from_libarchive() {
    let s = setup("normal.rar", &fixture("test_read_format_rar_compress_normal.rar"));
    let a = open(&s, "normal.rar");
    assert!(a.format == ArchiveFormat::Rar && !a.encrypted);
    assert_eq!(a.entries[0].path, "LibarchiveAddingTest.html");
    assert_eq!(a.entries[0].size, 20111);
    unpack_all(&a, &s.dest, &mut UnpackWriter::new(a.unpack_limit())).unwrap();
    let files: Vec<&ArchiveMember> = a.entries.iter().filter(|e| !e.dir && !e.link).collect();
    assert!(files.len() >= 3, "{:?}", a.entries);
    let first = std::fs::read(s.dest.path().join(&a.entries[0].path)).unwrap();
    assert_eq!(first.len(), 20111);
    // Its two copies of the page are the same bytes
    let copy = std::fs::read(s.dest.path().join(&a.entries[3].path)).unwrap();
    assert_eq!(first, copy);
    assert!(first.starts_with(b"<") || first.windows(4).any(|w| w == b"html"));
}

#[test]
fn rar4_encrypted_is_told() {
    let s = setup("locked.rar", &fixture("test_read_format_rar4_encrypted.rar"));
    let a = open(&s, "locked.rar");
    assert!(a.encrypted);
    let err = unpack_all(&a, &s.dest, &mut UnpackWriter::new(1 << 20)).unwrap_err();
    assert!(matches!(err, ArchiveError::Encrypted), "{err}");
    assert!(tree_of(&s.dest).is_empty());
}

#[test]
fn rar_split_into_parts_is_told() {
    let s = setup("car.part1.rar", &fixture("test_rar_multivolume_single_file.part1.rar"));
    let err = Archive::open(&s.src, "car.part1.rar", ArchiveFormat::Rar, &Limits::default()).unwrap_err();
    assert!(matches!(err, ArchiveError::MultiVolume), "{err}");
    assert!(err.to_string().contains("split into several files"));
}

#[test]
fn an_archive_inside_past_its_bound_is_not_unpacked() {
    let inner = zip_of(&car_files("content/cars/", "zipped_car"));
    let outer = {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        w.start_file("inner.zip", opts).unwrap();
        w.write_all(&inner).unwrap();
        w.finish().unwrap().into_inner()
    };
    let tmp = TempDir::new("nested");
    let peek = TempDir::new("peek");
    std::fs::write(tmp.0.join("outer.zip"), &outer).unwrap();
    let root = ConfinedDir::open(&tmp.0).unwrap();
    let make = |dir: std::path::PathBuf| -> Box<lc_desktop::imports::TmpDirFn> {
        let n = std::sync::atomic::AtomicU64::new(0);
        Box::new(move || {
            let p = dir.join(format!("scan-{}", n.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
            std::fs::create_dir(&p)?;
            Ok(p)
        })
    };
    let soon = Instant::now() + Duration::from_secs(10);
    let importers = [KIND_AC_CAR.to_string()];
    // In bounds: found
    let sc = ArchiveScanner::new(&tmp.0, Some(make(peek.0.clone())));
    let e = detect_import(&root, "outer.zip", &importers, &sc, soon);
    assert_eq!(e.items.len(), 1, "{e:?}");
    // The nested bound lowered under the inner archive's size: not unpacked, and told
    let sc = ArchiveScanner::with_limits(&tmp.0, Some(make(peek.0.clone())), Limits { max_nested_archive: 64, ..Limits::default() });
    let e = detect_import(&root, "outer.zip", &importers, &sc, soon);
    assert!(e.items.is_empty() && e.problem.contains("more than the launcher allows") && e.problem.contains("(in inner.zip)"), "{e:?}");
    assert_eq!(std::fs::read_dir(&peek.0).unwrap().count(), 0, "a peek folder was left");
}

// The RAR half of Go's TestDescribeWhatIsNoCar
#[test]
fn rar_downloads_with_no_car_say_what_they_hold() {
    let tmp = TempDir::new("describe");
    std::fs::write(tmp.0.join("SomeApp.rar"), rar_of(&[file("Some App/apps/lua/SomeApp/SomeApp.lua", "-- app")])).unwrap();
    std::fs::write(tmp.0.join("data.rar"), rar_of(&[file("data/car.ini", "[HEADER]"), file("data/aero.ini", "[HEADER]")])).unwrap();
    let root = ConfinedDir::open(&tmp.0).unwrap();
    let list = list_imports(&root, &[KIND_AC_CAR.to_string()], &ArchiveScanner::new(&tmp.0, None), Instant::now() + Duration::from_secs(10)).unwrap();
    let problem = |n: &str| list.iter().find(|e| e.name == n).unwrap().problem.clone();
    assert!(problem("SomeApp.rar").contains("app (apps/)"), "{}", problem("SomeApp.rar"));
    assert!(problem("data.rar").contains("a car's data but not its model"), "{}", problem("data.rar"));
}
