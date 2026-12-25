//! `/mods/_index.json` from a mods folder on disk, as the Go launcher makes it (`launcher/mods_test.go`): the content
//! hashes, the remembered hashes reused on the next launch, a changed file hashed again, links and escaping paths kept
//! out, and the README in a new folder.

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use common::{TempDir, write};
use lc_desktop::mods::{self, HashFileFn, ModsFolder, ModsOptions};

// The vector from src/lib/mods/mod-manifest.ts packageHash: mod.json = `{"a":1}`, ring/track.glb = `glb-bytes`
const VECTOR_PACKAGE: &str = "0a87214af104da9524508e9dd80ac73d8479d7ce1ef462857e6bda7d202aaa4a";

/// `<tmp>/mods` with the vector package (and the junk a file manager leaves in it), a second package, and what isn't a
/// package; `<tmp>/secret.txt` beside it; the cache path in `<tmp>/config`.
fn fixture() -> (TempDir, PathBuf, PathBuf) {
    let t = TempDir::new("mods-index");
    let mods = t.0.join("mods");
    for (name, body) in [
        ("acme.ring/mod.json", "{\"a\":1}"),
        ("acme.ring/ring/track.glb", "glb-bytes"),
        ("acme.ring/.DS_Store", "finder"),
        ("acme.ring/ring/Thumbs.db", "explorer"),
        ("acme.ring/__MACOSX/._mod.json", "fork"),
        ("zed.car/mod.json", "{\"car\":true}"),
        ("zed.car/body/car.glb", "car-bytes"),
        ("zed.car/body/paint/livery.webp", "RIFF"),
        ("Acme.Caps/mod.json", "{}"),
        ("acme.nomod/track.glb", "x"),
        ("acme.dirmod/mod.json/x", "mod.json is a folder"),
        ("README.txt", "drop packages here"),
        ("_catalogue/catalogue.json", "{\"format\":1,\"packages\":[]}"),
    ] {
        write(&mods.join(name), body);
    }
    write(&t.0.join("secret.txt"), "TOP SECRET");
    let cache = mods::mod_hashes_cache_path(&t.0.join("config"));
    (t, mods, cache)
}

fn index(m: &ModsFolder) -> serde_json::Value {
    serde_json::from_slice(&m.index_json()).unwrap()
}

fn hash_of<'a>(idx: &'a serde_json::Value, id: &str) -> Option<&'a str> {
    idx["packages"].as_array().unwrap().iter().find(|p| p["id"] == id).and_then(|p| p["hash"].as_str())
}

/// A folder whose file hashes are counted.
fn counted(mods: &Path, cache: &Path) -> (ModsFolder, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let c = Arc::clone(&calls);
    let hook: HashFileFn = Arc::new(move |p: &Path| {
        c.fetch_add(1, Ordering::SeqCst);
        mods::hash_file(p)
    });
    let m = ModsFolder::with_options(mods, Some(cache.to_path_buf()), ModsOptions { hash_file: Some(hook), wait_budget: Duration::from_secs(10), ..ModsOptions::default() }).unwrap();
    (m, calls)
}

#[test]
fn index_of_a_folder() {
    let (_t, mods, cache) = fixture();
    let (m, _) = counted(&mods, &cache);
    m.start_warm();
    let body = String::from_utf8(m.index_json()).unwrap();
    let car = hash_of(&serde_json::from_str(&body).unwrap(), "zed.car").unwrap().to_owned();
    assert_eq!(body, format!("{{\"format\":1,\"packages\":[{{\"id\":\"acme.ring\",\"hash\":\"{VECTOR_PACKAGE}\"}},{{\"id\":\"zed.car\",\"hash\":\"{car}\"}}]}}"));
    // zed.car's hash is the same recipe over its three files, sorted by path
    let sums: Vec<(String, String)> = ["body/car.glb", "body/paint/livery.webp", "mod.json"]
        .iter()
        .map(|p| ((*p).to_owned(), mods::hash_file(&mods.join("zed.car").join(p)).unwrap()))
        .collect();
    assert_eq!(car, mods::hash_package(&sums));
    assert_eq!(mods::INDEX_HEADERS[0], ("content-type", "application/json"));
}

#[test]
fn remembered_hashes_reused_on_the_next_launch() {
    let (_t, mods, cache) = fixture();
    let (m1, first) = counted(&mods, &cache);
    m1.start_warm();
    assert_eq!(hash_of(&index(&m1), "acme.ring"), Some(VECTOR_PACKAGE));
    m1.close();
    assert_eq!(first.load(Ordering::SeqCst), 5);
    assert!(cache.is_file());
    // The cache lives with the launcher, never in the mods folder
    assert!(!fs::read_dir(&mods).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains("hash")));

    // Second launch: nothing read
    let (m2, second) = counted(&mods, &cache);
    m2.start_warm();
    let idx = index(&m2);
    assert_eq!(hash_of(&idx, "acme.ring"), Some(VECTOR_PACKAGE));
    assert!(hash_of(&idx, "zed.car").is_some());
    m2.close();
    assert_eq!(second.load(Ordering::SeqCst), 0);
    assert_eq!(m2.files_hashed(), 0);
}

#[test]
fn a_changed_file_is_hashed_again() {
    let (_t, mods, cache) = fixture();
    let (m1, _) = counted(&mods, &cache);
    let before = index(&m1);
    m1.close();

    fs::write(mods.join("zed.car/body/car.glb"), "new-car-bytes").unwrap();
    let (m2, calls) = counted(&mods, &cache);
    let after = index(&m2);
    // Only the changed package is read again, every file of it
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert_eq!(hash_of(&after, "acme.ring"), Some(VECTOR_PACKAGE));
    assert_ne!(hash_of(&after, "zed.car"), hash_of(&before, "zed.car"));
    assert_eq!(hash_of(&after, "zed.car").unwrap().len(), 64);

    // A removed package leaves the cache file too
    fs::remove_dir_all(mods.join("zed.car")).unwrap();
    assert_eq!(index(&m2)["packages"].as_array().unwrap().len(), 1);
    m2.close();
    let disk: serde_json::Value = serde_json::from_slice(&fs::read(&cache).unwrap()).unwrap();
    assert_eq!(disk["format"], 1);
    assert_eq!(disk["packages"].as_object().unwrap().keys().collect::<Vec<_>>(), ["acme.ring"]);
    assert_eq!(disk["packages"]["acme.ring"]["hash"], VECTOR_PACKAGE);
}

#[test]
fn escaping_paths_refused() {
    let (_t, mods, _cache) = fixture();
    let m = ModsFolder::new(&mods, None).unwrap();
    for rest in ["acme.ring/../secret.txt", "acme.ring/ring/../mod.json", "acme.ring//mod.json", "acme.ring/./mod.json", "../secret.txt", "acme.ring/c:/x.json", "acme.ring/a\\b.json"] {
        assert!(m.package_file(rest).is_none(), "{rest}");
    }
    for name in ["../secret.txt", "..", "../acme.ring/mod.json"] {
        assert!(m.catalogue_file(name).is_none(), "{name}");
    }
    assert!(m.package_file("acme.ring/mod.json").is_some());
    assert!(m.catalogue_file("catalogue.json").is_some());
}

#[cfg(unix)]
#[test]
fn links_out_of_a_package_skipped() {
    use std::os::unix::fs::symlink;
    let (t, mods, _cache) = fixture();
    let pkg = mods.join("acme.ring");
    symlink("../../secret.txt", pkg.join("climb.json")).unwrap();
    symlink(t.0.join("secret.txt"), pkg.join("absolute.json")).unwrap();
    symlink("../zed.car/mod.json", pkg.join("other.json")).unwrap();
    symlink("ring", pkg.join("folder-link")).unwrap();
    // A package folder that is a link out of the mods folder isn't one
    fs::create_dir_all(t.0.join("outside.pkg")).unwrap();
    write(&t.0.join("outside.pkg/mod.json"), "{}");
    symlink("../outside.pkg", mods.join("outside.pkg")).unwrap();

    let m = ModsFolder::with_options(&mods, None, ModsOptions { wait_budget: Duration::from_secs(10), ..ModsOptions::default() }).unwrap();
    let idx = index(&m);
    // None of the links counts: the hash is the bare vector's
    assert_eq!(hash_of(&idx, "acme.ring"), Some(VECTOR_PACKAGE));
    assert!(idx["packages"].as_array().unwrap().iter().all(|p| p["id"] != "outside.pkg"));
    for rest in ["acme.ring/climb.json", "acme.ring/absolute.json", "acme.ring/other.json", "outside.pkg/mod.json"] {
        assert!(m.package_file(rest).is_none(), "{rest}");
    }
    // A link inside the package is followed
    symlink("ring/track.glb", pkg.join("inside.glb")).unwrap();
    assert!(m.package_file("acme.ring/inside.glb").is_some());
    assert_ne!(hash_of(&index(&m), "acme.ring"), Some(VECTOR_PACKAGE));
}

#[test]
fn readme_in_a_new_folder() {
    let t = TempDir::new("mods-readme");
    let dir = t.0.join("Documents/LibreCorsa/mods");
    mods::make_mods_dir(&dir).unwrap();
    let text = fs::read_to_string(dir.join(mods::README_FILE)).unwrap();
    assert!(text.starts_with("Mod packages for LibreCorsa"));
    assert_eq!(text.contains("\r\n"), cfg!(windows));
    // An empty folder that is there is a package list of nothing
    let m = ModsFolder::new(&dir, None).unwrap();
    assert_eq!(String::from_utf8(m.index_json()).unwrap(), "{\"format\":1,\"packages\":[]}");
}
