//! The data folder (`launcher/datafolder_test.go`, `launcher/dataapi_test.go`): checking a new folder, the saved
//! choice, moving and switching at the start with everything put back on a failure, and the Data panel's API.

mod common;

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

use common::TempDir;
use lc_desktop::datafolder::{
    ChangeError, DATA_FOLDER_ALT_NAME, DataFolders, DiskOps, DataPlace, MOVE_LOCK_FILE, MOVING_MARKER, MoveOps, PickAnswer, PickError, STAGING_PREFIX, apply_data_change_with,
    copy_file_exact, data_target_for, owned_parts, write_data_choice,
};
use lc_desktop::paths::{DataChoice, DataSource, PendingData, data_choice_path, read_data_choice, resolve_data_root};

/// A default data folder with a profile, the site's files, the toolchain and the launcher's own files.
struct Fixture {
    base: TempDir,
    cfg: PathBuf,
    place: DataPlace,
}

fn write_tree(root: &Path, files: &[(&str, &str)]) {
    for (name, body) in files {
        common::write(&root.join(name), body);
    }
}

fn fixture() -> Fixture {
    let base = TempDir::new("datafolder");
    let cfg = base.0.join("config").join("LibreCorsa");
    write_tree(
        &cfg,
        &[
            ("browser/Default/Preferences", "{\"x\":1}"),
            ("browser/Default/IndexedDB/a.leveldb/01", &"s".repeat(4096)),
            ("browser/Local State", "{}"),
            ("site/files/play.html", "<html>"),
            ("site/meta/play.html.json", "{}"),
            ("toolchain/uv-0.13.9/uv", "uv"),
            ("launcher.log", "log"),
            ("update/state.json", "{}"),
            ("converter/converter.json", "{}"),
            ("window.json", "{}"),
            ("ffb.json", "{}"),
            ("telemetry.json", "{}"),
        ],
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(cfg.join("browser"), std::fs::Permissions::from_mode(0o700)).unwrap();
        // A running browser's lock: a link, which never moves
        std::os::unix::fs::symlink("host-1", cfg.join("browser").join("SingletonLock")).unwrap();
    }
    let place = DataPlace { cfg: cfg.clone(), default_root: cfg.clone(), current: cfg.clone(), owned: owned_parts(false, false), forbidden: vec![base.0.join("app")] };
    Fixture { base, cfg, place }
}

fn read(p: &Path) -> String {
    std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

fn exists(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok()
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn other_drive(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::Error::other("another drive"))
}

fn rename(a: &Path, b: &Path) -> io::Result<()> {
    std::fs::rename(a, b)
}

/// Runs a change from the fixture's default folder: saved first, as the game saves it, then put in place.
fn move_case(f: &Fixture, to: &Path, take_along: bool, ops: &MoveOps<'_>) -> Result<lc_desktop::datafolder::Applied, ChangeError> {
    let choice = DataChoice { pending: Some(PendingData { dir: s(to), take_along }), ..DataChoice::default() };
    write_data_choice(&f.cfg, &choice).unwrap();
    apply_data_change_with(&f.cfg, &f.cfg, &f.cfg, &choice, &f.place.owned, ops)
}

fn ops<'a>(rename_dir: &'a (dyn Fn(&Path, &Path) -> io::Result<()> + 'a), in_use: &'a (dyn Fn(&Path) -> bool + 'a)) -> MoveOps<'a> {
    MoveOps { rename_dir, copy_file: &copy_file_exact, in_use }
}

/// Everything under `root`, link targets, bytes, permissions and times included: two equal snapshots are the same
/// folder byte for byte.
fn snapshot(root: &Path) -> BTreeMap<PathBuf, String> {
    fn walk(root: &Path, p: &Path, out: &mut BTreeMap<PathBuf, String>) {
        let m = std::fs::symlink_metadata(p).unwrap();
        #[cfg(unix)]
        let mode = std::os::unix::fs::PermissionsExt::mode(&m.permissions());
        #[cfg(not(unix))]
        let mode = u32::from(m.permissions().readonly());
        let rel = p.strip_prefix(root).unwrap().to_path_buf();
        if m.file_type().is_symlink() {
            out.insert(rel, format!("link {}", std::fs::read_link(p).unwrap().display()));
        } else if m.is_dir() {
            out.insert(rel, format!("dir {mode:o}"));
            let mut names: Vec<_> = std::fs::read_dir(p).unwrap().map(|e| e.unwrap().path()).collect();
            names.sort();
            for n in names {
                walk(root, &n, out);
            }
        } else {
            let bytes = std::fs::read(p).unwrap();
            out.insert(rel, format!("file {mode:o} {:?} {bytes:?}", m.modified().unwrap()));
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

#[test]
fn data_choice_file() {
    let base = TempDir::new("choice");
    let cfg = base.0.join("LibreCorsa");
    assert_eq!(read_data_choice(&cfg).unwrap(), DataChoice::default());
    let other = base.0.join("other").join("LibreCorsa");
    let want = DataChoice { dir: s(&other), pending: Some(PendingData { dir: s(&other.join("x")), take_along: true }), last_error: "no".to_owned() };
    write_data_choice(&cfg, &want).unwrap();
    assert_eq!(read_data_choice(&cfg).unwrap(), want);
    // Go's JSON: indented by two, the fields in Go's order, a line end after it
    let text = read(&data_choice_path(&cfg));
    let expect = format!(
        "{{\n  \"dir\": {},\n  \"pending\": {{\n    \"dir\": {},\n    \"move\": true\n  }},\n  \"lastError\": \"no\"\n}}\n",
        serde_json::to_string(&want.dir).unwrap(),
        serde_json::to_string(&want.pending.as_ref().unwrap().dir).unwrap()
    );
    assert_eq!(text, expect);
    // Written whole: no temporary file left beside it
    assert_eq!(std::fs::read_dir(&cfg).unwrap().count(), 1);
    // Nothing to save removes it, and removing it again is no error
    write_data_choice(&cfg, &DataChoice::default()).unwrap();
    assert!(!exists(&data_choice_path(&cfg)));
    write_data_choice(&cfg, &DataChoice::default()).unwrap();
    // A broken file, or one naming a folder without its full path, is an error
    std::fs::write(data_choice_path(&cfg), "{").unwrap();
    assert!(read_data_choice(&cfg).is_err());
    std::fs::write(data_choice_path(&cfg), "{\"dir\":\"relative/LibreCorsa\"}").unwrap();
    assert!(read_data_choice(&cfg).is_err());
}

#[test]
fn data_target() {
    let base = TempDir::new("target");
    let root = base.0.join("drive");
    let cases = [
        (root.clone(), root.join("LibreCorsa")),
        (root.join("Games"), root.join("Games").join("LibreCorsa")),
        (root.join("LibreCorsa"), root.join("LibreCorsa")),
        (PathBuf::from(format!("{}/", s(&root.join("librecorsa")))), root.join("librecorsa")),
        (root.join("Games").join("LibreCorsa"), root.join("Games").join("LibreCorsa")),
        (root.join(DATA_FOLDER_ALT_NAME), root.join(DATA_FOLDER_ALT_NAME)),
    ];
    for (input, want) in cases {
        assert_eq!(data_target_for(&input), want, "{}", input.display());
    }
}

#[test]
fn check_a_new_folder() {
    let f = fixture();
    let pl = &f.place;
    let new_drive = f.base.0.join("D");
    std::fs::create_dir_all(&new_drive).unwrap();

    let c = pl.check(&s(&new_drive));
    assert!(c.problem.is_empty() && c.can_switch && c.can_move && !c.exists, "{c:?}");
    assert_eq!(c.dir, s(&new_drive.join("LibreCorsa")));
    // The profile and the site's files, not the toolchain
    assert_eq!(c.need, i64::try_from("{\"x\":1}".len() + 4096 + 2 + "<html>".len() + 2).unwrap());
    assert!(c.free > 0);

    let problems = [
        (String::new(), "not-absolute"),
        ("relative".to_owned(), "not-absolute"),
        (s(&f.cfg), "same"),
        (s(&f.cfg.join("browser")), "nested"),
        (s(f.cfg.parent().unwrap()), "same"),
        (s(&f.base.0.join("app").join("games")), "launcher"),
    ];
    for (input, want) in problems {
        let got = pl.check(&input);
        assert!(got.problem == want && !got.can_switch && !got.can_move && !got.message.is_empty(), "check({input:?}) = {got:?}, want {want}");
    }
    // A file where the folder would be
    let file = f.base.0.join("F");
    write_tree(&file, &[("LibreCorsa", "x")]);
    assert_eq!(pl.check(&s(&file)).problem, "not-folder");
    // A folder with other things in it can be used, starting fresh, but nothing moves into it
    let busy = f.base.0.join("busy").join("LibreCorsa");
    write_tree(&busy, &[("notes.txt", "mine")]);
    let got = pl.check(&s(&busy));
    assert!(got.can_switch && !got.can_move && got.move_problem == "not-empty" && !got.has_data && got.exists, "{got:?}");
    // One with LibreCorsa data is used as it is
    let other = f.base.0.join("other").join("LibreCorsa");
    write_tree(&other, &[("browser/Local State", "{}")]);
    let got = pl.check(&s(&other));
    assert!(got.can_switch && !got.can_move && got.move_problem == "has-data" && got.has_data, "{got:?}");
    // An unfinished move is the launcher's to clear
    let unfinished = f.base.0.join("unfinished").join("LibreCorsa");
    write_tree(&unfinished, &[(MOVING_MARKER, ""), (".moving-browser/x", "half")]);
    assert!(pl.check(&s(&unfinished)).can_move);
    // From elsewhere, back to the default folder: the launcher's own files there don't count
    let mut away = pl.clone();
    away.current = new_drive.join("LibreCorsa");
    for p in ["browser", "site", "toolchain"] {
        std::fs::remove_dir_all(f.cfg.join(p)).unwrap();
    }
    let got = away.check(&s(f.cfg.parent().unwrap()));
    assert!(got.default && got.can_move && got.dir == s(&f.cfg), "{got:?}");
    // Inside the launcher's own folder (beside the update) is refused
    assert_eq!(away.check(&s(&f.cfg.join("update"))).problem, "launcher");
    #[cfg(unix)]
    if !running_as_root() {
        use std::os::unix::fs::PermissionsExt;
        let locked = f.base.0.join("locked");
        std::fs::create_dir_all(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o500)).unwrap();
        let got = pl.check(&s(&locked));
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(got.problem, "not-writable", "{got:?}");
    }
}

#[cfg(unix)]
fn running_as_root() -> bool {
    rustix::process::getuid().is_root()
}

#[test]
fn check_a_full_drive() {
    let f = fixture();
    let new_drive = f.base.0.join("D");
    std::fs::create_dir_all(&new_drive).unwrap();
    let full = |_: &Path| Ok(1 << 20);
    let other = |_: &Path, _: &Path| false;
    let c = f.place.check_with(&s(&new_drive), &DiskOps { free_space: &full, same_volume: &other });
    assert!(c.can_switch && !c.can_move && c.problem.is_empty() && c.free == 1 << 20, "{c:?}");
    assert_eq!((c.move_problem.as_str(), c.move_message.as_str()), ("no-space", "That drive has 1 MB free, and your data takes 5 KB."));
    // On the same drive the data is renamed, which takes no room
    let same = |_: &Path, _: &Path| true;
    assert!(f.place.check_with(&s(&new_drive), &DiskOps { free_space: &full, same_volume: &same }).can_move);
    // Space that can't be told isn't short
    let unknown = |_: &Path| Err(io::Error::other("no"));
    let c = f.place.check_with(&s(&new_drive), &DiskOps { free_space: &unknown, same_volume: &other });
    assert!(c.can_move && c.free == -1, "{c:?}");
}

#[test]
fn check_json_field_names() {
    let f = fixture();
    let c = f.place.check(&s(&f.cfg));
    let v = serde_json::to_value(&c).unwrap();
    let keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
    let mut want = ["dir", "default", "exists", "hasData", "need", "free", "canSwitch", "canMove", "problem", "message"].map(str::to_owned).to_vec();
    want.sort();
    let mut keys_sorted = keys;
    keys_sorted.sort();
    assert_eq!(keys_sorted, want);
    let busy = f.base.0.join("busy").join("LibreCorsa");
    write_tree(&busy, &[("notes.txt", "mine")]);
    let v = serde_json::to_value(f.place.check(&s(&busy))).unwrap();
    assert_eq!(v["moveProblem"], "not-empty");
    assert!(v["moveMessage"].as_str().is_some_and(|m| !m.is_empty()) && v.get("problem").is_none());
}

#[test]
fn portable_install_pick() {
    // The launcher unzipped in D:\LibreCorsa, and D:\ picked: the data goes beside it, not in it
    let f = fixture();
    let drive = f.base.0.join("D");
    let app = drive.join("LibreCorsa");
    std::fs::create_dir_all(&app).unwrap();
    let mut pl = f.place.clone();
    pl.forbidden = vec![app.clone(), PathBuf::new()];
    let c = pl.check(&s(&drive));
    assert!(c.problem.is_empty() && c.dir == s(&drive.join(DATA_FOLDER_ALT_NAME)) && c.can_move, "{c:?}");
    // The launcher's own folder itself, or one inside it, is still refused
    for input in [app.clone(), app.join("game")] {
        assert_eq!(pl.check(&s(&input)).problem, "launcher", "{}", input.display());
    }
}

#[test]
fn a_move_copies_the_saves_and_the_site_files() {
    let not_in_use = |_: &Path| false;
    for cross_drive in [true, false] {
        let mut f = fixture();
        let to = f.base.0.join("D").join("LibreCorsa");
        let rename_dir: &dyn Fn(&Path, &Path) -> io::Result<()> = if cross_drive { &other_drive } else { &rename };
        let applied = move_case(&f, &to, true, &ops(rename_dir, &not_in_use)).unwrap();
        assert_eq!(applied.root, to);
        assert!(applied.notes.is_empty(), "{:?}", applied.notes);
        assert_eq!(read(&to.join("browser/Default/Preferences")), "{\"x\":1}");
        assert_eq!(read(&to.join("browser/Default/IndexedDB/a.leveldb/01")), "s".repeat(4096));
        assert_eq!(read(&to.join("site/files/play.html")), "<html>");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(to.join("browser")).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700, "the profile isn't the player's alone");
            if cross_drive {
                assert!(!exists(&to.join("browser").join("SingletonLock")), "the browser's lock was copied");
            }
        }
        // The toolchain is downloaded again there, not moved; the old one goes
        assert!(!exists(&to.join("toolchain")) && !exists(&f.cfg.join("toolchain")));
        // Only the parts left; the launcher's own files stay
        for p in ["browser", "site"] {
            assert!(!exists(&f.cfg.join(p)), "the old {p} stayed");
        }
        for p in ["launcher.log", "update/state.json", "converter/converter.json", "window.json", "ffb.json", "telemetry.json"] {
            assert!(exists(&f.cfg.join(p)), "the launcher's own {p} went");
        }
        for p in [MOVING_MARKER.to_owned(), format!("{STAGING_PREFIX}browser"), format!("{STAGING_PREFIX}site")] {
            assert!(!exists(&to.join(&p)), "{p} left in the new folder");
        }
        assert!(!exists(&f.cfg.join(MOVE_LOCK_FILE)), "the lock stayed");
        // data-folder.json names the new folder, nothing pending, and the next start resolves it
        let c = read_data_choice(&f.cfg).unwrap();
        assert_eq!(c, DataChoice { dir: s(&to), ..DataChoice::default() });
        assert_eq!(resolve_data_root("", false, &c, &f.cfg).unwrap(), (to.clone(), DataSource::Saved));

        // And back to the default: the choice file goes
        f.place.current.clone_from(&to);
        let choice = DataChoice { dir: s(&to), pending: Some(PendingData { dir: s(&f.cfg), take_along: true }) , ..DataChoice::default() };
        write_data_choice(&f.cfg, &choice).unwrap();
        let back = apply_data_change_with(&f.cfg, &f.cfg, &to, &choice, &f.place.owned, &ops(rename_dir, &not_in_use)).unwrap();
        assert_eq!(back.root, f.cfg);
        assert_eq!(read(&f.cfg.join("browser/Default/Preferences")), "{\"x\":1}");
        assert!(!exists(&data_choice_path(&f.cfg)), "back at the default, the choice stayed");
        let c = read_data_choice(&f.cfg).unwrap();
        assert_eq!(resolve_data_root("", false, &c, &f.cfg).unwrap(), (f.cfg.clone(), DataSource::Default));
    }
}

/// A move that fails part way, the site's files copying after the profile: the change is dropped with why, the old
/// folder is exactly as it was, and the new one as it was found (not there).
fn assert_rolled_back(f: &Fixture, before: &BTreeMap<PathBuf, String>, to: &Path, result: Result<lc_desktop::datafolder::Applied, ChangeError>, why: &str) {
    let Err(ChangeError::Failed(err)) = result else {
        panic!("a failed copy went through: {result:?}");
    };
    assert!(err.contains(why), "{err}");
    let after = snapshot(&f.cfg);
    // The saved choice is the only file that changed
    let strip = |m: &BTreeMap<PathBuf, String>| m.iter().filter(|(k, _)| k.as_path() != Path::new("data-folder.json")).map(|(k, v)| (k.clone(), v.clone())).collect::<BTreeMap<_, _>>();
    assert_eq!(strip(before), strip(&after), "the old data was touched");
    assert!(!exists(to), "the new folder holds a half move");
    let c = read_data_choice(&f.cfg).unwrap();
    assert!(c.pending.is_none() && c.dir.is_empty() && c.last_error.contains("copying") && c.last_error == err, "{c:?}");
}

#[test]
fn a_failed_copy_rolls_back() {
    let f = fixture();
    let before = snapshot(&f.cfg);
    let to = f.base.0.join("D").join("LibreCorsa");
    let not_in_use = |_: &Path| false;
    let failing = |src: &Path, dst: &Path, mode: u32| {
        if src.ends_with("site/meta/play.html.json") {
            return Err(io::Error::other("the disk is full"));
        }
        copy_file_exact(src, dst, mode)
    };
    let ops = MoveOps { rename_dir: &other_drive, copy_file: &failing, in_use: &not_in_use };
    let result = move_case(&f, &to, true, &ops);
    assert_rolled_back(&f, &before, &to, result, "the disk is full");
}

#[cfg(unix)]
#[test]
fn an_unreadable_file_rolls_back() {
    use std::os::unix::fs::PermissionsExt;
    if running_as_root() {
        return;
    }
    let f = fixture();
    let before = snapshot(&f.cfg);
    let bad = f.cfg.join("site/meta/play.html.json");
    let was = std::fs::metadata(&bad).unwrap().permissions();
    std::fs::set_permissions(&bad, std::fs::Permissions::from_mode(0o000)).unwrap();
    let to = f.base.0.join("D").join("LibreCorsa");
    let not_in_use = |_: &Path| false;
    let result = move_case(&f, &to, true, &ops(&other_drive, &not_in_use));
    std::fs::set_permissions(&bad, was).unwrap();
    assert_rolled_back(&f, &before, &to, result, "copying");
}

#[test]
fn a_move_waits_for_the_browser() {
    let f = fixture();
    let to = f.base.0.join("D").join("LibreCorsa");
    let in_use = |_: &Path| true;
    assert_eq!(move_case(&f, &to, true, &ops(&rename, &in_use)), Err(ChangeError::ProfileInUse));
    assert!(!exists(&to));
    // The change waits for the next start
    let c = read_data_choice(&f.cfg).unwrap();
    assert_eq!(c.pending.map(|p| p.dir), Some(s(&to)));
}

#[test]
fn a_switch_moves_nothing() {
    let f = fixture();
    let to = f.base.0.join("D").join("LibreCorsa");
    let before = snapshot(&f.cfg.join("browser"));
    // A fresh start elsewhere: nothing moves, the old data stays where it is, even with the browser open
    let in_use = |_: &Path| true;
    let applied = move_case(&f, &to, false, &ops(&rename, &in_use)).unwrap();
    assert_eq!(applied.root, to);
    assert!(to.is_dir() && std::fs::read_dir(&to).unwrap().count() == 0);
    assert_eq!(snapshot(&f.cfg.join("browser")), before);
    let c = read_data_choice(&f.cfg).unwrap();
    assert_eq!(c, DataChoice { dir: s(&to), ..DataChoice::default() });
    assert_eq!(resolve_data_root("", false, &c, &f.cfg).unwrap(), (to, DataSource::Saved));
}

#[test]
fn a_change_to_the_same_folder_is_dropped() {
    let f = fixture();
    let not_in_use = |_: &Path| false;
    let r = move_case(&f, &f.cfg, true, &ops(&rename, &not_in_use));
    assert_eq!(r, Err(ChangeError::Failed("the data is in that folder already".to_owned())));
    let c = read_data_choice(&f.cfg).unwrap();
    assert_eq!(c.last_error, "the data is in that folder already");
    assert!(c.pending.is_none());
}

#[test]
fn a_move_clears_an_unfinished_move() {
    let f = fixture();
    let to = f.base.0.join("D").join("LibreCorsa");
    write_tree(&to, &[(MOVING_MARKER, ""), ("browser/half", "x"), (".moving-site/half", "x")]);
    let not_in_use = |_: &Path| false;
    let applied = move_case(&f, &to, true, &ops(&other_drive, &not_in_use)).unwrap();
    assert_eq!(applied.root, to);
    assert!(!exists(&to.join("browser/half")), "the unfinished move's files stayed");
    assert_eq!(read(&to.join("browser/Local State")), "{}");
}

#[test]
fn a_move_refuses_a_folder_with_files() {
    let f = fixture();
    let to = f.base.0.join("D").join("LibreCorsa");
    write_tree(&to, &[("notes.txt", "mine")]);
    let not_in_use = |_: &Path| false;
    assert!(matches!(move_case(&f, &to, true, &ops(&rename, &not_in_use)), Err(ChangeError::Failed(_))));
    assert_eq!(read(&to.join("notes.txt")), "mine");
    assert!(f.cfg.join("browser").is_dir());
}

#[test]
fn a_move_keeps_a_part_an_unfinished_move_renamed() {
    // A move cut short after the profile was renamed in: the only copy is in the new folder
    let f = fixture();
    let to = f.base.0.join("D").join("LibreCorsa");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::rename(f.cfg.join("browser"), to.join("browser")).unwrap();
    write_tree(&to, &[(MOVING_MARKER, ""), (".moving-site/half", "x")]);
    let not_in_use = |_: &Path| false;
    let applied = move_case(&f, &to, true, &ops(&other_drive, &not_in_use)).unwrap();
    assert_eq!(applied.root, to);
    assert_eq!(read(&to.join("browser/Default/Preferences")), "{\"x\":1}");
    assert_eq!(read(&to.join("site/files/play.html")), "<html>");
    for p in [MOVING_MARKER.to_owned(), format!("{STAGING_PREFIX}site")] {
        assert!(!exists(&to.join(&p)), "{p} stayed");
    }
}

#[test]
fn an_unfinished_move_failing_puts_it_back() {
    // The profile renamed in by an unfinished move goes back when the retry fails
    let f = fixture();
    let to = f.base.0.join("D").join("LibreCorsa");
    std::fs::create_dir_all(&to).unwrap();
    std::fs::rename(f.cfg.join("browser"), to.join("browser")).unwrap();
    write_tree(&to, &[(MOVING_MARKER, "")]);
    let not_in_use = |_: &Path| false;
    let failing = |src: &Path, dst: &Path, mode: u32| {
        if src.ends_with("site/meta/play.html.json") {
            return Err(io::Error::other("unreadable"));
        }
        copy_file_exact(src, dst, mode)
    };
    let ops = MoveOps { rename_dir: &other_drive, copy_file: &failing, in_use: &not_in_use };
    assert!(matches!(move_case(&f, &to, true, &ops), Err(ChangeError::Failed(_))));
    assert_eq!(read(&f.cfg.join("browser/Default/Preferences")), "{\"x\":1}", "the profile isn't back where the data stays");
}

#[cfg(unix)]
#[test]
fn the_move_lock() {
    let f = fixture();
    let to = f.base.0.join("D").join("LibreCorsa");
    let not_in_use = |_: &Path| false;
    // Another launcher, still running, is changing the folder: the change waits
    std::fs::write(f.cfg.join(MOVE_LOCK_FILE), format!("{}\n", std::os::unix::process::parent_id())).unwrap();
    assert_eq!(move_case(&f, &to, true, &ops(&rename, &not_in_use)), Err(ChangeError::Locked));
    assert!(!exists(&to));
    assert!(read_data_choice(&f.cfg).unwrap().pending.is_some(), "the change was dropped");
    // One left by a launcher that ended is taken, and let go after
    std::fs::write(f.cfg.join(MOVE_LOCK_FILE), "999999999\n").unwrap();
    assert_eq!(move_case(&f, &to, true, &ops(&rename, &not_in_use)).unwrap().root, to);
    assert!(!exists(&f.cfg.join(MOVE_LOCK_FILE)), "the lock stayed");
}

#[cfg(unix)]
#[test]
fn profile_in_use_reads_the_singleton_lock() {
    use lc_desktop::datafolder::profile_in_use;
    let base = TempDir::new("profile");
    let profile = base.0.join("browser");
    std::fs::create_dir_all(&profile).unwrap();
    assert!(!profile_in_use(&profile), "no lock");
    let lock = profile.join("SingletonLock");
    std::os::unix::fs::symlink(format!("host-{}", std::process::id()), &lock).unwrap();
    assert!(profile_in_use(&profile), "this process");
    std::fs::remove_file(&lock).unwrap();
    std::os::unix::fs::symlink("host-999999999", &lock).unwrap();
    assert!(!profile_in_use(&profile), "a process that ended");
    std::fs::remove_file(&lock).unwrap();
    std::os::unix::fs::symlink("nohyphen", &lock).unwrap();
    assert!(profile_in_use(&profile), "a lock that can't be read counts");
}

#[test]
fn info_json_field_names() {
    let f = fixture();
    let mut d = DataFolders::new(f.place.clone(), f.cfg.clone(), DataSource::Default, &DataChoice::default());
    d.dialog = true;
    let profile = s(&f.cfg.join("browser"));
    d.profile = Box::new(move || profile.clone());
    let v = serde_json::to_value(d.info()).unwrap();
    let mut keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
    keys.sort();
    assert_eq!(keys, ["defaultDir", "dialog", "dir", "fixed", "profile", "profileHere", "size", "source"]);
    assert_eq!(v["dir"], s(&f.cfg));
    assert_eq!(v["source"], "default");
    assert_eq!(v["profileHere"], true);
    assert!(v["size"].as_i64().is_some_and(|n| n > 0));
    // With a change waiting and the last one's error
    let choice = DataChoice { dir: String::new(), pending: Some(PendingData { dir: "/x/LibreCorsa".to_owned(), take_along: true }), last_error: "no".to_owned() };
    let d = DataFolders::new(f.place.clone(), f.cfg.clone(), DataSource::Flag, &choice);
    let v = serde_json::to_value(d.info()).unwrap();
    assert_eq!(v["pending"], serde_json::json!({ "dir": "/x/LibreCorsa", "move": true }));
    assert_eq!((v["lastError"].as_str(), v["fixed"].as_bool(), v["source"].as_str(), v["profile"].as_str()), (Some("no"), Some(true), Some("flag"), Some("")));
}

#[test]
fn the_api() {
    let f = fixture();
    let mut d = DataFolders::new(f.place.clone(), f.cfg.clone(), DataSource::Default, &DataChoice::default());
    d.dialog = true;
    let info = d.info();
    assert!(info.dir == s(&f.cfg) && !info.fixed && info.size > 0 && info.dialog, "{info:?}");
    // The dialog's folder, checked; cancelled; none on this system
    let drive = f.base.0.join("D");
    std::fs::create_dir_all(&drive).unwrap();
    let picked = s(&drive);
    d.pick = Box::new(move |_| Ok(picked.clone()));
    let PickAnswer::Checked(c) = d.pick() else { panic!("pick") };
    assert!(c.dir == s(&drive.join("LibreCorsa")) && c.can_move, "{c:?}");
    d.pick = Box::new(|_| Ok(String::new()));
    assert_eq!(d.pick(), PickAnswer::Cancelled);
    d.pick = Box::new(|_| Err(PickError::NoDialog("none".to_owned())));
    assert_eq!(d.pick(), PickAnswer::NoDialog("none".to_owned()));
    // A typed folder
    assert_eq!(d.check("relative").problem, "not-absolute");
    // Changes refused: a bad mode, a folder that can't take it, while busy, with --data
    let rx = d.restart_requested();
    let code = |r: Result<_, lc_desktop::datafolder::ChangeRefused>| r.map(|_| ()).map_err(|e| (e.status, e.code));
    assert_eq!(code(d.change_mode(&s(&drive), "copy")), Err((400, "body".to_owned())));
    assert_eq!(code(d.change_mode(&s(&f.cfg), "move")), Err((400, "same".to_owned())));
    let busy_folder = f.base.0.join("busy").join("LibreCorsa");
    write_tree(&busy_folder, &[("notes.txt", "mine")]);
    assert_eq!(code(d.change_mode(&s(&busy_folder), "move")), Err((400, "not-empty".to_owned())));
    d.busy = Some(Box::new(|| true));
    assert_eq!(code(d.change_mode(&s(&drive), "move")), Err((409, "busy".to_owned())));
    d.busy = None;
    d.source = DataSource::Flag;
    assert_eq!(code(d.change_mode(&s(&drive), "move")), Err((409, "fixed".to_owned())));
    d.source = DataSource::Default;
    assert!(!*rx.borrow() && !d.restarting(), "a refused change asked for a restart");
    // Taken: saved for the next start, which this one is asked for
    let taken = d.change_mode(&s(&drive), "move").unwrap();
    assert_eq!(taken.dir, s(&drive.join("LibreCorsa")));
    assert!(*rx.borrow() && d.restarting(), "no restart asked for");
    let c = read_data_choice(&f.cfg).unwrap();
    assert_eq!(c, DataChoice { pending: Some(PendingData { dir: s(&drive.join("LibreCorsa")), take_along: true }), ..DataChoice::default() });
    assert_eq!(d.info().pending, c.pending);
    assert_eq!(code(d.change_mode(&s(&drive), "switch")), Err((409, "busy".to_owned())));
    // Nothing moved yet: that is the next start's
    assert!(f.cfg.join("browser").is_dir(), "the data moved under the running launcher");
    // A choice that can't be saved
    let mut blocked = DataFolders::new(f.place.clone(), f.base.0.join("config-file"), DataSource::Default, &DataChoice::default());
    std::fs::write(&blocked.cfg, "a file where the config folder goes").unwrap();
    blocked.dialog = false;
    assert_eq!(code(blocked.change_mode(&s(&drive), "switch")), Err((500, "save-failed".to_owned())));
}

#[cfg(unix)]
#[test]
fn asking_the_browser_to_end() {
    use std::os::unix::process::ExitStatusExt;
    let mut child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
    lc_desktop::datafolder::ask_browser_to_end(child.id()).unwrap();
    assert_eq!(child.wait().unwrap().signal(), Some(15));
    assert!(lc_desktop::datafolder::ask_browser_to_end(0).is_err());
}
