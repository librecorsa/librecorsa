//! "Add to Steam" against fake Steam folders (`launcher/steamvdf_test.go`, `launcher/steam_test.go`): the binary VDF
//! read and written back byte for byte, every other shortcut and field kept, one LibreCorsa entry per account, the
//! art in the grid folder, and nothing written while Steam runs. The Steam found is always the test's, never this
//! computer's.

mod common;

use std::path::{Path, PathBuf};

use common::TempDir;
use lc_desktop::steam::{self, APP_NAME, BACKUP_SUFFIX, GRID_ART, Os, STEAM_DIR_ENV, Steam, SteamError, SteamStatus};
use lc_desktop::steamvdf::{self, END, END_ALT, MAP, MAX_DEPTH, Node, field, field_str, field_u32, parse, set_int32, set_string};

/// A binary VDF built by hand, apart from the code under test.
#[derive(Default)]
struct Vdf(Vec<u8>);

impl Vdf {
    fn key(&mut self, t: u8, k: &str) -> &mut Self {
        self.0.push(t);
        self.0.extend_from_slice(k.as_bytes());
        self.0.push(0);
        self
    }
    fn str(&mut self, k: &str, s: &str) -> &mut Self {
        self.key(0x01, k);
        self.0.extend_from_slice(s.as_bytes());
        self.0.push(0);
        self
    }
    fn i32(&mut self, k: &str, n: u32) -> &mut Self {
        self.key(0x02, k);
        self.0.extend_from_slice(&n.to_le_bytes());
        self
    }
    fn raw(&mut self, t: u8, k: &str, v: &[u8]) -> &mut Self {
        self.key(t, k);
        self.0.extend_from_slice(v);
        self
    }
    fn open(&mut self, k: &str) -> &mut Self {
        self.key(0x00, k)
    }
    fn end(&mut self) -> &mut Self {
        self.0.push(0x08);
        self
    }
}

/// An entry as Steam writes one, in its order.
fn steam_entry(v: &mut Vdf, key: &str, appid: u32, name: &str, exe: &str, dir: &str) {
    v.open(key)
        .i32("appid", appid)
        .str("AppName", name)
        .str("Exe", exe)
        .str("StartDir", dir)
        .str("icon", "")
        .str("ShortcutPath", "")
        .str("LaunchOptions", "--fast")
        .i32("IsHidden", 0)
        .i32("AllowDesktopConfig", 1)
        .i32("AllowOverlay", 1)
        .i32("OpenVR", 0)
        .i32("Devkit", 0)
        .str("DevkitGameID", "")
        .i32("DevkitOverrideAppID", 0)
        .i32("LastPlayTime", 1_732_000_000)
        .str("FlatpakAppID", "");
    v.open("tags").str("0", "favorite").str("1", "Racing").end();
    v.end();
}

/// A shortcuts.vdf with several entries: two as Steam writes them, one as an older tool wrote it (lower-case keys,
/// fewer fields, no tags), one with a field of every other type the reader knows (a float, a 64-bit number of each
/// sign, a pointer, a colour, a wide string, a map in the tags, a map ended by the other end byte), and a key that
/// isn't ASCII.
fn shortcuts_fixture() -> Vec<u8> {
    let mut v = Vdf::default();
    v.open("shortcuts");
    steam_entry(&mut v, "0", 0x8A11_C0DE, "Discord", "\"/usr/share/discord/Discord\"", "\"/usr/share/discord/\"");
    v.open("1").i32("appid", 0xF00D_BEEF).str("appname", "Old Tool Game").str("exe", r#""C:\Games\Old\old.exe""#).str("StartDir", r"C:\Games\Old").str("LaunchOptions", "").end();
    steam_entry(&mut v, "2", 0x9ABC_DEF0, "Spore", r#""E:\Games\Sporebin\SporeApp.exe""#, r#""E:\Games\Sporebin\""#);
    v.open("3").i32("appid", 0x8123_4567).str("AppName", "Odd Ünïcode ゲーム").str("Exe", "\"/opt/odd\"");
    v.raw(0x03, "float", &1.5f32.to_le_bytes());
    v.raw(0x07, "u64", &0x0123_4567_89AB_CDEFu64.to_le_bytes());
    v.raw(0x0A, "i64", &(-2i64).to_le_bytes());
    v.raw(0x04, "ptr", &7u32.to_le_bytes());
    v.raw(0x06, "colour", &[1, 2, 3, 4]);
    v.raw(0x05, "wide", &[b'h', 0, b'i', 0, 0, 0]);
    v.open("tags").open("nested").str("deep", "value").end().end();
    v.open("alt").str("k", "v");
    v.0.push(0x0B);
    v.str("ключ", "значение");
    v.end();
    v.end(); // shortcuts
    v.end(); // the file
    v.0
}

fn written(f: &[Node]) -> Vec<u8> {
    let mut out = Vec::new();
    steamvdf::write_fields(&mut out, f);
    out
}

#[test]
fn vdf_round_trip() {
    let b = shortcuts_fixture();
    let f = parse(&b).unwrap();
    assert_eq!(f.to_bytes(), b, "written back differs");
    let sc = field(&f.fields, "shortcuts").unwrap();
    assert_eq!(sc.fields.len(), 4);
    // Keys matched without regard to case
    assert_eq!(field(&sc.fields[1].fields, "AppName").unwrap().str(), "Old Tool Game");
    assert_eq!(field_u32(&sc.fields[0].fields, "appid"), Some(0x8A11_C0DE));
    // Every type the fixture holds is read as that type
    let odd = &sc.fields[3].fields;
    let kinds: Vec<u8> = odd.iter().map(|n| n.kind).collect();
    assert_eq!(kinds, [0x02, 0x01, 0x01, 0x03, 0x07, 0x0A, 0x04, 0x06, 0x05, 0x00, 0x00, 0x01]);
    assert_eq!(field(odd, "wide").unwrap().raw, [b'h', 0, b'i', 0, 0, 0]);
    assert_eq!(field(odd, "alt").unwrap().end, END_ALT);
    assert_eq!(field(odd, "ptr").unwrap().u32(), Some(7));
    assert_eq!(field(odd, "float").unwrap().u32(), None);
    // A file with something after its end keeps it; one that just stops is written so
    let mut trailer = b.clone();
    trailer.extend_from_slice(&[0xAA, 0xBB]);
    for odd in [trailer, b[..b.len() - 1].to_vec(), Vec::new()] {
        let f = parse(&odd).unwrap_or_else(|e| panic!("{:x?}: {e}", &odd[odd.len().saturating_sub(4)..]));
        assert_eq!(f.to_bytes(), odd);
    }
}

#[test]
fn vdf_refuses_what_it_cant_read() {
    let b = shortcuts_fixture();
    let number_at = "\x00shortcuts\x00\x000\x00\x02appid\x00".len() + 2;
    let mut deep = Vdf::default();
    for _ in 0..MAX_DEPTH + 2 {
        deep.open("m");
    }
    let mut deep_closed = Vdf::default();
    for _ in 0..=MAX_DEPTH {
        deep_closed.open("m");
    }
    for _ in 0..=MAX_DEPTH {
        deep_closed.end();
    }
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("cut in a string", b[..30].to_vec()),
        ("cut in a number", b[..number_at].to_vec()),
        ("a map not closed", b[..b.len() - 2].to_vec()),
        ("an unknown type", vec![0x00, b's', 0, 0x09, b'k', 0, 1, 2, 3, 4, 0x08, 0x08]),
        ("type 0x0c", vec![0x0C, b'k', 0, 1, 2, 3, 4]),
        ("a key with no end", vec![0x01, b'k']),
        ("nested too deep", deep.0),
        ("nested too deep, closed", deep_closed.0),
    ];
    for (name, c) in cases {
        let e = parse(&c).expect_err(name);
        assert!(e.to_string().starts_with("not a binary VDF file Steam wrote: "), "{name}: {e}");
    }
    // As deep as it may go is read
    let mut ok = Vdf::default();
    for _ in 0..MAX_DEPTH {
        ok.open("m");
    }
    for _ in 0..MAX_DEPTH {
        ok.end();
    }
    assert_eq!(parse(&ok.0).unwrap().to_bytes(), ok.0);
}

#[test]
fn vdf_set_fields() {
    let mut f = parse(&shortcuts_fixture()).unwrap();
    let sc = steamvdf::field_mut(&mut f.fields, "shortcuts").unwrap();
    let entry = &mut sc.fields[1].fields;
    // In place, keeping the key's spelling and its position
    set_string(entry, "AppName", b"Renamed");
    assert_eq!((entry[1].str().as_ref(), entry[1].key.as_slice()), ("Renamed", b"appname".as_slice()));
    // Missing: appended
    let n = entry.len();
    set_string(entry, "icon", b"/x.png");
    assert_eq!((entry.len(), entry[n].str().as_ref()), (n + 1, "/x.png"));
    set_int32(entry, "appid", 7);
    assert_eq!(field_u32(entry, "appid"), Some(7));
    // A field of another type is replaced where it is
    set_int32(entry, "StartDir", 3);
    assert_eq!((entry[3].kind, entry[3].key.as_slice(), entry[3].u32()), (0x02, b"StartDir".as_slice(), Some(3)));
}

/// A release's art folder with stand-in pictures.
fn test_art(dir: &Path) -> PathBuf {
    let art = dir.join("art");
    for (name, body) in [("librecorsa-icon.ico", "ico"), ("librecorsa-icon-512.png", "icon"), ("librecorsa-icon-256.png", "icon256"), ("librecorsa-logo.svg", "svg")] {
        common::write(&art.join(name), body);
    }
    for a in GRID_ART {
        common::write(&art.join(a.file), &format!("art:{}", a.file));
    }
    art
}

/// A Steam install in a temporary folder with two accounts (and folders that aren't accounts), for a launcher at
/// `exe`.
struct Fake {
    tmp: TempDir,
    root: PathBuf,
    steam: Steam,
}

fn fake(os: Os, exe: &str) -> Fake {
    let tmp = TempDir::new("steam");
    let root = tmp.0.join("Steam");
    for d in ["userdata/12345/config", "userdata/67890", "userdata/0/config", "userdata/anonymous", "userdata/0042", "userdata/+5"] {
        std::fs::create_dir_all(root.join(d)).unwrap();
    }
    let home = tmp.0.join("home");
    std::fs::create_dir_all(&home).unwrap();
    let art = test_art(&tmp.0);
    let dir = root.to_string_lossy().into_owned();
    let steam = Steam {
        os,
        home: Some(home),
        getenv: Box::new(move |k| (k == STEAM_DIR_ENV).then(|| dir.clone())),
        registry_path: Box::new(|| None),
        running: Box::new(|| Ok(false)),
        exe: exe.to_owned(),
        art_dir: Some(art),
        reason: None,
    };
    Fake { tmp, root, steam }
}

const LINUX_EXE: &str = "/home/p/Games/LibreCorsa/librecorsa";

fn read_vdf(file: &Path) -> steamvdf::File {
    parse(&std::fs::read(file).unwrap()).unwrap()
}

fn shortcuts(f: &steamvdf::File) -> &Node {
    field(&f.fields, "shortcuts").unwrap()
}

fn backup_of(file: &Path) -> PathBuf {
    let mut b = file.as_os_str().to_owned();
    b.push(BACKUP_SUFFIX);
    PathBuf::from(b)
}

fn status(s: &Steam) -> (bool, bool, usize, usize, usize, bool) {
    let st = s.status();
    (st.available, st.found, st.accounts, st.added, st.other, st.running)
}

/// A shortcut's id as Steam and the tools make it, checked against an entry BoilR wrote (`steam_shortcuts_util`'s
/// test data): crc32 of the quoted Exe and the name, top bit set.
#[test]
fn app_id() {
    assert_eq!(steam::app_id(br#""F:\EpicExtra\Pikuniku\Pikuniku.exe""#, b"Pikuniku"), 3_523_988_786);
    assert_ne!(steam::app_id(b"\"/x\"", b"y") & 0x8000_0000, 0);
}

#[test]
fn accounts() {
    let f = fake(Os::Linux, LINUX_EXE);
    common::write(&f.root.join("userdata/999"), "a file, not an account");
    common::write(&f.root.join("userdata/7/config/x"), "");
    assert_eq!(steam::steam_accounts(&f.root), ["7", "12345", "67890"]);
    assert!(steam::steam_accounts(&f.tmp.0).is_empty());
}

#[test]
fn next_shortcut_key() {
    let mut m = Node::map("shortcuts");
    assert_eq!(steam::next_shortcut_key(&m), "0");
    m.fields = ["0", "7", "x", "-3"].iter().map(|k| Node::map(k)).collect();
    assert_eq!(steam::next_shortcut_key(&m), "8");
    m.fields.push(Node::map("+9"));
    assert_eq!(steam::next_shortcut_key(&m), "10");
}

/// Parse, add the LibreCorsa entry, write, read again: every unrelated shortcut and every field of every type is the
/// same, byte for byte, and other files in Steam's folders are untouched.
#[test]
fn add_keeps_every_other_entry() {
    let f = fake(Os::Linux, LINUX_EXE);
    let s = &f.steam;
    let fixture = shortcuts_fixture();
    let file = steam::shortcuts_file(&f.root, "12345");
    std::fs::write(&file, &fixture).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();
    // Other files of Steam's, and another game's art in this account and the other
    let untouched = [
        (f.root.join("userdata/12345/config/localconfig.vdf"), "this account's settings"),
        (f.root.join("userdata/12345/config/grid/2886779102p.png"), "another game's cover"),
        (f.root.join("userdata/67890/config/localconfig.vdf"), "the other account's settings"),
        (f.root.join("userdata/0/config/grid/1.png"), "account 0's file"),
        (f.root.join("userdata/anonymous/x.txt"), "not an account"),
    ];
    for (p, body) in &untouched {
        common::write(p, body);
    }
    assert_eq!(status(s), (true, true, 2, 0, 0, false));

    let res = s.add().unwrap();
    assert_eq!((res.result.as_str(), res.accounts), ("added", 2));

    let got = std::fs::read(&file).unwrap();
    // The file as it was, the new entry added at the end of the list: every other byte the same
    let head = &fixture[..fixture.len() - 2];
    assert!(got.starts_with(head) && got.ends_with(&[END, END]), "the old entries changed");
    // Read again, the old entries are the old entries, node for node and byte for byte
    let again = read_vdf(&file);
    let before = parse(&fixture).unwrap();
    let (old, new) = (shortcuts(&before), shortcuts(&again));
    assert_eq!(new.fields.len(), old.fields.len() + 1);
    for (a, b) in old.fields.iter().zip(&new.fields) {
        assert_eq!(a, b);
        assert_eq!(written(std::slice::from_ref(a)), written(std::slice::from_ref(b)));
    }
    let entry = &new.fields[4];
    assert_eq!((entry.key.as_slice(), entry.kind), (b"4".as_slice(), MAP));
    let want_id = steam::app_id(format!("\"{LINUX_EXE}\"").as_bytes(), APP_NAME.as_bytes());
    assert_eq!(field_u32(&entry.fields, "appid"), Some(want_id));
    let keys: Vec<String> = entry.fields.iter().map(|n| String::from_utf8_lossy(&n.key).into_owned()).collect();
    let want = [
        "appid", "AppName", "Exe", "StartDir", "icon", "ShortcutPath", "LaunchOptions", "IsHidden", "AllowDesktopConfig", "AllowOverlay", "OpenVR", "Devkit", "DevkitGameID",
        "DevkitOverrideAppID", "LastPlayTime", "FlatpakAppID", "tags",
    ];
    assert_eq!(keys, want);
    let icon = s.art_dir.as_ref().unwrap().join("librecorsa-icon-512.png");
    for (k, want) in [
        ("AppName", "LibreCorsa"),
        ("Exe", "\"/home/p/Games/LibreCorsa/librecorsa\""),
        ("StartDir", "\"/home/p/Games/LibreCorsa/\""),
        ("icon", icon.to_str().unwrap()),
        ("LaunchOptions", ""),
    ] {
        assert_eq!(field_str(&entry.fields, k), want.as_bytes(), "{k}");
    }
    assert_eq!(field_u32(&entry.fields, "AllowOverlay"), Some(1));
    // The old file is kept beside it, and the file keeps its permissions
    assert_eq!(std::fs::read(backup_of(&file)).unwrap(), fixture, "the backup isn't the old file");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }
    // The account with no shortcuts yet gets a file of its own, with no backup
    let other = steam::shortcuts_file(&f.root, "67890");
    let of = read_vdf(&other);
    assert_eq!(shortcuts(&of).fields.len(), 1);
    assert_eq!(shortcuts(&of).fields[0].key, b"0");
    assert!(!backup_of(&other).exists(), "a backup of a file that wasn't there");
    // The art, by the id, in both accounts; nothing in account 0
    let id = want_id.to_string();
    for a in ["12345", "67890"] {
        let grid = f.root.join("userdata").join(a).join("config/grid");
        for art in GRID_ART {
            let p = grid.join(format!("{id}{}{}", art.slot, art.ext));
            assert_eq!(std::fs::read_to_string(&p).unwrap(), format!("art:{}", art.file), "{}", p.display());
        }
        let pos = std::fs::read_to_string(grid.join(format!("{id}.json"))).unwrap();
        assert_eq!(pos, steam::LOGO_POSITION);
        assert!(pos.contains("\"pinnedPosition\": \"BottomLeft\""));
        // No temporary file left behind
        let names: Vec<String> = std::fs::read_dir(&grid).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert!(names.iter().all(|n| !n.ends_with(".tmp")), "{names:?}");
    }
    assert!(!f.root.join("userdata/0/config/shortcuts.vdf").exists(), "wrote into userdata/0, which is no account");
    for (p, body) in &untouched {
        assert_eq!(std::fs::read_to_string(p).unwrap(), *body, "{}", p.display());
    }
    let (_, _, _, added, other_copies, _) = status(s);
    assert_eq!((added, other_copies), (2, 0));

    // Again: the same entry, brought up to date, never a second one
    let res = s.add().unwrap();
    assert_eq!(res.result, "updated");
    assert_eq!(std::fs::read(&file).unwrap(), got, "adding again changed the file");
}

/// A LibreCorsa entry of another copy (moved, or added by hand) is brought to this one in place: its id, the player's
/// launch options and every other field stay, and its art is replaced.
#[test]
fn updates_an_entry_of_another_copy() {
    let f = fake(Os::Linux, LINUX_EXE);
    let s = &f.steam;
    const OLD_ID: u32 = 0x8111_1111;
    let mut v = Vdf::default();
    v.open("shortcuts");
    steam_entry(&mut v, "0", 0x8A11_C0DE, "Discord", "\"/usr/share/discord/Discord\"", "\"/usr/share/discord/\"");
    steam_entry(&mut v, "1", OLD_ID, "LibreCorsa", "\"/old/place/LibreCorsa/librecorsa\"", "\"/old/place/LibreCorsa/\"");
    v.end().end();
    let file = steam::shortcuts_file(&f.root, "12345");
    std::fs::write(&file, &v.0).unwrap();
    let grid = f.root.join("userdata/12345/config/grid");
    let id = OLD_ID.to_string();
    for (name, body) in [
        (format!("{id}p.png"), "the player's own cover"),
        (format!("{id}_hero.webp"), "the player's own background"),
        (format!("{id}.json"), "the player's own logo position"),
        ("2886779102p.png".to_owned(), "another game's cover"),
    ] {
        common::write(&grid.join(name), body);
    }
    let (_, _, _, added, other_copies, _) = status(s);
    assert_eq!((added, other_copies), (0, 1));
    s.add().unwrap();
    let after = read_vdf(&file);
    let sc = shortcuts(&after);
    assert_eq!(sc.fields.len(), 2, "a second LibreCorsa was added");
    // The other entry is as it was
    let orig = parse(&v.0).unwrap();
    assert_eq!(written(&sc.fields[..1]), written(&shortcuts(&orig).fields[..1]), "the other entry changed");
    let e = &sc.fields[1].fields;
    assert_eq!(field_u32(e, "appid"), Some(OLD_ID), "the entry's id changed");
    for (k, want) in [("Exe", format!("\"{LINUX_EXE}\"")), ("StartDir", "\"/home/p/Games/LibreCorsa/\"".to_owned()), ("LaunchOptions", "--fast".to_owned()), ("AppName", "LibreCorsa".to_owned())] {
        assert_eq!(field_str(e, k), want.as_bytes(), "{k}");
    }
    assert_eq!(field_u32(e, "LastPlayTime"), Some(1_732_000_000));
    assert_eq!(field(e, "tags").unwrap().fields.len(), 2, "the tags went");
    // In its place, its fields in their order
    let old_keys: Vec<&[u8]> = shortcuts(&orig).fields[1].fields.iter().map(|n| n.key.as_slice()).collect();
    let new_keys: Vec<&[u8]> = e.iter().map(|n| n.key.as_slice()).collect();
    assert_eq!(old_keys, new_keys);
    // The art is LibreCorsa's again; the player's pictures in those slots went, another game's and the logo position
    // stay
    assert_eq!(std::fs::read_to_string(grid.join(format!("{id}p.jpg"))).unwrap(), "art:librecorsa-cover-600x900.jpg");
    for gone in [format!("{id}p.png"), format!("{id}_hero.webp")] {
        assert!(!grid.join(&gone).exists(), "{gone} is still there, and Steam may show it instead");
    }
    for (name, want) in [(format!("{id}.json"), "the player's own logo position"), ("2886779102p.png".to_owned(), "another game's cover")] {
        assert_eq!(std::fs::read_to_string(grid.join(&name)).unwrap(), want, "{name}");
    }
    // This account's entry and the other account's new one
    let (_, _, _, added, other_copies, _) = status(s);
    assert_eq!((added, other_copies), (2, 0));
}

#[test]
fn refuses_while_running() {
    let mut f = fake(Os::Linux, LINUX_EXE);
    let fixture = shortcuts_fixture();
    let file = steam::shortcuts_file(&f.root, "12345");
    std::fs::write(&file, &fixture).unwrap();
    f.steam.running = Box::new(|| Ok(true));
    assert!(f.steam.status().running);
    let e = f.steam.add().unwrap_err();
    assert!(matches!(e, SteamError::Running), "{e}");
    assert_eq!(e.code(), "steam-running");
    assert_eq!(std::fs::read(&file).unwrap(), fixture, "the file changed");
    for p in [backup_of(&file), file.parent().unwrap().join("grid"), steam::shortcuts_file(&f.root, "67890")] {
        assert!(!p.exists(), "{} was written", p.display());
    }
    // Not knowing is not writing either
    f.steam.running = Box::new(|| Err(std::io::Error::other("ps failed")));
    let e = f.steam.add().unwrap_err();
    assert_eq!(e.code(), "steam-failed");
    assert!(e.to_string().contains("ps failed"), "{e}");
    assert!(!steam::shortcuts_file(&f.root, "67890").exists(), "wrote without knowing whether Steam runs");
}

#[test]
fn leaves_a_file_it_cant_read() {
    let f = fake(Os::Linux, LINUX_EXE);
    let broken = shortcuts_fixture()[..50].to_vec();
    let file = steam::shortcuts_file(&f.root, "12345");
    std::fs::write(&file, &broken).unwrap();
    assert!(!f.steam.status().problem.is_empty());
    let e = f.steam.add().unwrap_err();
    assert_eq!(e.code(), "steam-failed");
    assert!(e.to_string().contains("12345"), "{e}");
    assert_eq!(std::fs::read(&file).unwrap(), broken, "a file it can't read was written over");
    // The other account still gets the game
    assert_eq!(shortcuts(&read_vdf(&steam::shortcuts_file(&f.root, "67890"))).fields.len(), 1);
    // A file with an unknown type is left too
    let mut unknown = shortcuts_fixture();
    let at = unknown.len() - 3;
    unknown.splice(at..at, [0x09, b'k', 0, 1, 2, 3, 4]);
    std::fs::write(&file, &unknown).unwrap();
    assert!(f.steam.add().is_err());
    assert_eq!(std::fs::read(&file).unwrap(), unknown);
}

#[test]
fn not_found_or_not_available() {
    let mut f = fake(Os::Linux, LINUX_EXE);
    let empty = f.tmp.0.join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    let dir = empty.to_string_lossy().into_owned();
    f.steam.getenv = Box::new(move |k| (k == STEAM_DIR_ENV).then(|| dir.clone()));
    assert!(!f.steam.status().found, "found Steam in an empty folder");
    assert!(matches!(f.steam.add(), Err(SteamError::NotFound)));
    // A Steam with userdata/ but no account
    std::fs::create_dir_all(empty.join("userdata/0")).unwrap();
    assert!(matches!(f.steam.add(), Err(SteamError::NotFound)));
    assert_eq!(Steam::new(Os::Linux, LINUX_EXE, None, true).reason, Some(steam::REASON_DEV));
    let translocated = "/private/var/folders/x/T/AppTranslocation/ABC/d/LibreCorsa.app/Contents/MacOS/librecorsa";
    assert_eq!(Steam::new(Os::MacOs, translocated, None, false).reason, Some(steam::REASON_TRANSLOCATED));
    assert_eq!(Steam::new(Os::Linux, translocated, None, false).reason, None);
    assert!(Steam::new(Os::Linux, "", None, false).reason.is_some(), "no path to add");
    f.steam.reason = Some(steam::REASON_DEV);
    let st = f.steam.status();
    assert!(!st.available && st.reason == "dev", "{st:?}");
    let e = f.steam.add().unwrap_err();
    assert!(matches!(e, SteamError::Unavailable("dev")), "a clone added itself: {e}");
    assert_eq!(e.code(), "unavailable");
}

#[test]
fn windows_entry() {
    let exe = r"C:\Games\LibreCorsa\LibreCorsa.exe";
    let f = fake(Os::Windows, exe);
    // One the player added by hand, the path cased otherwise: it is this launcher's
    let mut v = Vdf::default();
    v.open("shortcuts")
        .open("0")
        .i32("appid", 0x8555_5555)
        .str("AppName", "LibreCorsa Racing")
        .str("Exe", r#""c:\games\librecorsa\librecorsa.exe""#)
        .str("StartDir", r#""c:\games\librecorsa\""#)
        .end()
        .end()
        .end();
    let file = steam::shortcuts_file(&f.root, "12345");
    std::fs::write(&file, &v.0).unwrap();
    assert_eq!(status(&f.steam).3, 1);
    f.steam.add().unwrap();
    let after = read_vdf(&file);
    let e = &shortcuts(&after).fields[0].fields;
    let icon = f.steam.art_dir.as_ref().unwrap().join("librecorsa-icon.ico");
    assert_eq!(field_str(e, "Exe"), br#""C:\Games\LibreCorsa\LibreCorsa.exe""#);
    assert_eq!(field_str(e, "StartDir"), br#""C:\Games\LibreCorsa\""#);
    assert_eq!(field_str(e, "AppName"), b"LibreCorsa Racing");
    assert_eq!(field_str(e, "icon"), icon.to_str().unwrap().as_bytes());
    assert_eq!(field_u32(e, "appid"), Some(0x8555_5555));
    // The other account's new entry: the id from the quoted path
    let other = read_vdf(&steam::shortcuts_file(&f.root, "67890"));
    assert_eq!(field_u32(&shortcuts(&other).fields[0].fields, "appid"), Some(steam::app_id(format!("\"{exe}\"").as_bytes(), b"LibreCorsa")));
}

/// The Flatpak's Steam runs the launcher on the host, through flatpak-spawn.
#[test]
fn flatpak_entry() {
    let mut f = fake(Os::Linux, LINUX_EXE);
    let home = f.steam.home.clone().unwrap();
    let root = home.join(".var/app/com.valvesoftware.Steam/.steam/steam");
    std::fs::create_dir_all(root.join("userdata/12345/config")).unwrap();
    f.steam.getenv = Box::new(|_| None);
    assert_eq!(f.steam.find_root(), Some(root.clone()));
    f.steam.add().unwrap();
    let after = read_vdf(&steam::shortcuts_file(&root, "12345"));
    let mut e = shortcuts(&after).fields[0].clone();
    assert_eq!(field_str(&e.fields, "Exe"), b"flatpak-spawn");
    assert_eq!(field_str(&e.fields, "LaunchOptions"), format!("--host \"{LINUX_EXE}\"").as_bytes());
    assert!(f.steam.runs_launcher(&e.fields), "the entry doesn't count as this launcher's");
    // The player's own options after the path stay through an update; an older copy's path goes
    set_string(&mut e.fields, "LaunchOptions", b"--host \"/old/librecorsa\" --fullscreen");
    f.steam.update_entry(&mut e, &f.steam.target(&root));
    assert_eq!(field_str(&e.fields, "LaunchOptions"), format!("--host \"{LINUX_EXE}\" --fullscreen").as_bytes());
    // A link to the Flatpak's folder is the Flatpak's too
    #[cfg(unix)]
    {
        let link = f.tmp.0.join("link");
        std::os::unix::fs::symlink(&root, &link).unwrap();
        assert!(steam::is_flatpak_steam(&link));
        assert!(!steam::is_flatpak_steam(&f.root));
    }
}

/// The macOS and Linux lists of processes (Steam itself is never touched).
#[test]
fn any_steam_process() {
    let cases: [(Os, &[&str], bool); 5] = [
        (Os::Linux, &["systemd", "bash", "steam", ""], true),
        (Os::Linux, &["steamwebhelper", "steam-runtime-l", "steamos-session"], false),
        (Os::MacOs, &["launchd", "steam_osx"], true),
        (Os::MacOs, &["Steam"], true),
        (Os::MacOs, &["Steam Helper", "steamwebhelper"], false),
    ];
    for (os, names, want) in cases {
        assert_eq!(steam::any_steam_process(names, os), want, "{os:?} {names:?}");
    }
    // This computer's processes can be listed
    let names = steam::process_names(Os::host()).unwrap();
    assert!(!names.is_empty());
}

#[test]
fn status_json() {
    let f = fake(Os::Linux, LINUX_EXE);
    let json = serde_json::to_value(f.steam.status()).unwrap();
    assert_eq!(json, serde_json::json!({"available": true, "found": true, "accounts": 2, "added": 0, "other": 0, "running": false}));
    let back: SteamStatus = serde_json::from_value(json).unwrap();
    assert!(back.reason.is_empty());
    let res = serde_json::to_value(f.steam.add().unwrap()).unwrap();
    assert_eq!(res, serde_json::json!({"result": "added", "accounts": 2}));
}

#[test]
fn atomic_write_keeps_nothing_half_written() {
    let t = TempDir::new("steam-atomic");
    let file = t.0.join("f.bin");
    steam::write_file_atomic(&file, b"one").unwrap();
    steam::write_file_atomic(&file, b"two").unwrap();
    assert_eq!(std::fs::read(&file).unwrap(), b"two");
    steam::copy_file_atomic(&file, &t.0.join("g.bin")).unwrap();
    assert_eq!(std::fs::read(t.0.join("g.bin")).unwrap(), b"two");
    // Into a folder that isn't there: an error, and nothing left
    assert!(steam::write_file_atomic(&t.0.join("no/f.bin"), b"x").is_err());
    let names: Vec<_> = std::fs::read_dir(&t.0).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names.len(), 2, "{names:?}");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o644);
    }
}
