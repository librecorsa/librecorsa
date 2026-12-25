//! What the installed packages were converted from, and how (`imports.json` in the config folder, Go's
//! `importRecords`): a mod an older converter made can be converted again from the download it came from, as it was
//! chosen the first time. It is kept outside the packages: a package's content hash covers every file in it, and what
//! one player's import folder held or what they chose is nobody else's business when a package is shared.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::archives::ConfinedDir;
use crate::datafolder::write_json_whole;
use crate::imports::{ConverterInfo, ImportEntry, KIND_AC_CAR, eq_fold, null_default, valid_import_name};
use crate::mods::is_package_id;

use super::options::ImportOptions;
use super::packages::{read_converted_package, snapshot_packages};
use super::{Target, lock};

/// `imports.json`'s format.
const FORMAT: i64 = 1;

/// Names the folder a package was converted from (`scripts/mods/lib/manifest-file.ts` `IMPORTED_FROM`).
const IMPORTED_FROM_FILE: &str = "imported-from.txt";
/// The size one is less than.
const MAX_IMPORTED_FROM: u64 = 1024;

/// What an installed package was converted from, and how.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ImportRecord {
    /// The importer's kind.
    #[serde(deserialize_with = "null_default")]
    pub kind: String,
    /// The import folder's entry.
    #[serde(deserialize_with = "null_default")]
    pub folder: String,
    /// The circuit or car in it.
    #[serde(deserialize_with = "null_default", skip_serializing_if = "String::is_empty")]
    pub item: String,
    /// A circuit's racing lines.
    #[serde(deserialize_with = "null_default", skip_serializing_if = "String::is_empty")]
    pub lines: String,
    /// What was chosen for a car.
    #[serde(deserialize_with = "null_default", skip_serializing_if = "ImportOptions::is_empty")]
    pub options: ImportOptions,
    /// The importer's version.
    #[serde(deserialize_with = "null_default")]
    pub revision: i64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct RecordsFile {
    #[serde(deserialize_with = "null_default")]
    format: i64,
    #[serde(deserialize_with = "null_default")]
    packages: BTreeMap<String, ImportRecord>,
}

/// What was read of a package, by its `mod.json`'s stamp.
struct PackageFacts {
    stamp: String,
    name: String,
    /// The folder it was converted from
    from: String,
    /// It holds a car
    car: bool,
}

struct Memory {
    by_id: BTreeMap<String, ImportRecord>,
    facts: BTreeMap<String, PackageFacts>,
}

/// An installed package an older version of its importer made, which is worth converting again (Go's `olderPackage`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct OlderPackage {
    /// Its id.
    pub package: String,
    /// Its name.
    pub name: String,
    /// What it was converted from is in the import folder, there to be converted again.
    pub found: bool,
    #[serde(skip)]
    pub(super) target: Option<Target>,
}

/// The launcher's memory of its conversions.
pub struct ImportRecords {
    /// `None`: kept in memory only
    path: Option<PathBuf>,
    /// Read when it is first asked for
    memory: Mutex<Option<Memory>>,
}

impl ImportRecords {
    /// The records in `path` (`None`: none kept past this run).
    #[must_use]
    pub fn new(path: Option<PathBuf>) -> Self {
        Self { path, memory: Mutex::new(None) }
    }

    fn load(&self) -> Memory {
        let mut m = Memory { by_id: BTreeMap::new(), facts: BTreeMap::new() };
        let Some(path) = &self.path else { return m };
        let b = match std::fs::read(path) {
            Ok(b) => b,
            Err(e) => {
                if e.kind() != io::ErrorKind::NotFound {
                    eprintln!("imports: ignoring unreadable {}: {e}", path.display());
                }
                return m;
            }
        };
        match serde_json::from_slice::<RecordsFile>(&b) {
            Ok(f) if f.format == FORMAT => m.by_id = f.packages.into_iter().filter(|(id, _)| is_package_id(id)).collect(),
            Ok(f) => eprintln!("imports: ignoring {} (format {})", path.display(), f.format),
            Err(e) => eprintln!("imports: ignoring {}: {e}", path.display()),
        }
        m
    }

    /// Remembers how packages were made, and forgets those that are gone (`installed` says which are there).
    pub fn put(&self, ids: &[String], rec: &ImportRecord, installed: impl Fn(&str) -> bool) {
        let mut memory = lock(&self.memory);
        let m = memory.get_or_insert_with(|| self.load());
        for id in ids {
            m.by_id.insert(id.clone(), rec.clone());
        }
        m.by_id.retain(|id, _| installed(id));
        let Some(path) = &self.path else { return };
        if let Err(e) = write_json_whole(path, &RecordsFile { format: FORMAT, packages: m.by_id.clone() }) {
            eprintln!("imports: can't remember what was converted in {}: {e}", path.display());
        }
    }

    /// The installed packages an older version of their importer made, by name. A package with no record (converted
    /// before the launcher kept any, or on another computer) counts as made by an importer's first version, its source
    /// the item of the import folder with the name of the folder it came from.
    #[must_use]
    pub fn older(&self, conv: &ConverterInfo, mods_dir: &Path, entries: &[ImportEntry]) -> Vec<OlderPackage> {
        let mut out = Vec::new();
        if conv.options.is_none() || !conv.importers.iter().any(|k| conv.revision(k) > 1) {
            return out;
        }
        let mut memory = lock(&self.memory);
        let m = memory.get_or_insert_with(|| self.load());
        for (id, stamp) in snapshot_packages(mods_dir) {
            if m.facts.get(&id).is_none_or(|f| f.stamp != stamp) {
                m.facts.insert(id.clone(), read_facts(mods_dir, &id, stamp));
            }
            let Some(facts) = m.facts.get(&id) else { continue };
            let rec = match m.by_id.get(&id) {
                Some(rec) => rec.clone(),
                // Converted cars and circuits keep their folder's name; the one kind whose importer moved on is told by
                // what the package holds
                None if facts.from.is_empty() || !facts.car => continue,
                None => ImportRecord { kind: KIND_AC_CAR.to_owned(), revision: 1, ..ImportRecord::default() },
            };
            if rec.revision >= conv.revision(&rec.kind) {
                continue;
            }
            let name = if facts.from.is_empty() { rec.item.rsplit('/').next().unwrap_or_default() } else { facts.from.as_str() };
            let target = find(entries, &rec, name).map(|(entry, item)| Target { entry, item, lines: rec.lines.clone(), opts: rec.options.clone() });
            out.push(OlderPackage { name: if facts.name.is_empty() { id.clone() } else { facts.name.clone() }, package: id, found: target.is_some(), target });
        }
        out.sort_by_cached_key(|p| p.name.to_lowercase() + &p.package);
        out
    }
}

/// The item a package came from: the one its record names, else the first of its kind called `name`.
fn find(entries: &[ImportEntry], rec: &ImportRecord, name: &str) -> Option<(String, crate::imports::ImportItem)> {
    let items = || entries.iter().flat_map(|e| e.items.iter().map(move |it| (e, it))).filter(|(_, it)| it.kind == rec.kind && it.available);
    items()
        .find(|(e, it)| !rec.folder.is_empty() && e.name == rec.folder && it.path == rec.item)
        .or_else(|| items().find(|(_, it)| !name.is_empty() && eq_fold(&it.name, name)))
        .map(|(e, it)| (e.name.clone(), it.clone()))
}

/// Reads what [`ImportRecords::older`] needs of a package: its name, the folder it came from, whether it holds a car.
fn read_facts(mods_dir: &Path, id: &str, stamp: String) -> PackageFacts {
    let from = ConfinedDir::open(mods_dir)
        .ok()
        .and_then(|root| root.read_head(&format!("{id}/{IMPORTED_FROM_FILE}"), MAX_IMPORTED_FROM))
        .filter(|b| (b.len() as u64) < MAX_IMPORTED_FROM)
        .map(|b| String::from_utf8_lossy(&b).trim().to_owned())
        .filter(|from| valid_import_name(from))
        .unwrap_or_default();
    let p = read_converted_package(&mods_dir.join(id).join("mod.json")).unwrap_or_default();
    PackageFacts { stamp, name: p.name, from, car: p.content.iter().any(|c| c.content_type == "car") }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imports::{ImportItem, KIND_AC_TRACK};
    use crate::jobs::options::ConverterOptions;

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lc-desktop-records-{tag}-{}-{}", std::process::id(), crate::random_hex(4)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn package(mods: &Path, id: &str, body: &str, from: &str) {
        let dir = mods.join(id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("mod.json"), body).unwrap();
        if !from.is_empty() {
            std::fs::write(dir.join(IMPORTED_FROM_FILE), from).unwrap();
        }
    }

    fn entry(name: &str, items: &[(&str, &str, &str)]) -> ImportEntry {
        let items = items.iter().map(|(path, name, kind)| ImportItem { path: (*path).into(), name: (*name).into(), kind: (*kind).into(), available: true, ..ImportItem::default() }).collect();
        ImportEntry { name: name.into(), items, ..ImportEntry::default() }
    }

    fn converter() -> ConverterInfo {
        let options: ConverterOptions = serde_json::from_str(r#"{"revisions":{"ac-car":2}}"#).unwrap();
        ConverterInfo { importers: vec![KIND_AC_CAR.into(), KIND_AC_TRACK.into()], options: Some(options), ..ConverterInfo::default() }
    }

    // The file is Go's, byte for byte: one launcher reads what the other wrote
    #[test]
    fn the_file_is_go_s() {
        let base = temp("file");
        let path = base.join("cfg").join("imports.json");
        let r = ImportRecords::new(Some(path.clone()));
        let car = ImportRecord {
            kind: KIND_AC_CAR.into(),
            folder: "a<b>&c.zip".into(),
            item: "content/cars/x".into(),
            options: ImportOptions { class: "gt3".into(), skins: vec!["red".into()], ..ImportOptions::default() },
            revision: 2,
            ..ImportRecord::default()
        };
        r.put(&["z.car".into()], &car, |_| true);
        r.put(&["a.ring".into()], &ImportRecord { kind: KIND_AC_TRACK.into(), folder: "ring".into(), lines: "good".into(), revision: 1, ..ImportRecord::default() }, |_| true);
        let want = concat!(
            "{\n  \"format\": 1,\n  \"packages\": {\n",
            "    \"a.ring\": {\n      \"kind\": \"ac-track\",\n      \"folder\": \"ring\",\n      \"lines\": \"good\",\n      \"revision\": 1\n    },\n",
            "    \"z.car\": {\n      \"kind\": \"ac-car\",\n      \"folder\": \"a\\u003cb\\u003e\\u0026c.zip\",\n      \"item\": \"content/cars/x\",\n",
            "      \"options\": {\n        \"class\": \"gt3\",\n        \"skins\": [\n          \"red\"\n        ]\n      },\n      \"revision\": 2\n    }\n",
            "  }\n}\n"
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), want);
        assert_eq!(std::fs::read_dir(path.parent().unwrap()).unwrap().count(), 1, "a half-written file was left");
        assert_eq!(ImportRecords::new(Some(path.clone())).load().by_id["z.car"], car);
        // A package that is gone is forgotten
        r.put(&[], &ImportRecord::default(), |id| id == "z.car");
        assert_eq!(ImportRecords::new(Some(path)).load().by_id.into_keys().collect::<Vec<_>>(), ["z.car"]);
        let _ = std::fs::remove_dir_all(base);
    }

    // Go's TestImportRecordsOutliveABadFile
    #[test]
    fn records_outlive_a_bad_file() {
        let base = temp("bad");
        let path = base.join("imports.json");
        for body in ["", "{", r#"{"format":2,"packages":{"a.b":{"kind":"ac-car"}}}"#, r#"{"format":1,"packages":[]}"#, r#"{"format":1,"packages":{"a.b":{"kind":7}}}"#] {
            std::fs::write(&path, body).unwrap();
            let r = ImportRecords::new(Some(path.clone()));
            assert!(r.load().by_id.is_empty(), "{body}");
            r.put(&["a.b".into()], &ImportRecord { kind: KIND_AC_CAR.into(), folder: "x".into(), revision: 1, ..ImportRecord::default() }, |_| true);
            assert_eq!(ImportRecords::new(Some(path.clone())).load().by_id["a.b"].folder, "x", "{body}");
        }
        // An id that isn't a package's never becomes a path
        std::fs::write(&path, r#"{"format":1,"packages":{"../x":{"kind":"ac-car"},"a.b":null}}"#).unwrap();
        let m = ImportRecords::new(Some(path.clone())).load();
        assert!(m.by_id.len() <= 1 && !m.by_id.contains_key("../x"));
        // One in memory only
        let r = ImportRecords::new(None);
        r.put(&["a.b".into()], &ImportRecord::default(), |_| true);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn older_packages_and_where_they_came_from() {
        let mods = temp("older");
        let conv = converter();
        package(&mods, "x.recorded", r#"{"id":"x.recorded","name":"b car","cars":[{"id":"c","title":"C"}]}"#, "car_b");
        package(&mods, "x.new", r#"{"id":"x.new","name":"New","cars":[{"id":"c","title":"C"}]}"#, "car_n");
        package(&mods, "x.unknown", r#"{"id":"x.unknown","name":"A Car","cars":[{"id":"c","title":"C"}]}"#, " Car_A \n");
        package(&mods, "x.gone", r#"{"id":"x.gone","name":"","cars":[{"id":"c","title":"C"}]}"#, "car_gone");
        package(&mods, "x.ring", r#"{"id":"x.ring","name":"Ring","tracks":[{"id":"r","name":"R"}]}"#, "ring");
        package(&mods, "x.other", r#"{"id":"x.other","name":"Other","cars":[{"id":"c","title":"C"}]}"#, "");
        let r = ImportRecords::new(None);
        let opts = ImportOptions { class: "gt3".into(), ..ImportOptions::default() };
        let rec = |revision, item: &str| ImportRecord { kind: KIND_AC_CAR.into(), folder: "pack.zip".into(), item: item.into(), options: opts.clone(), revision, ..ImportRecord::default() };
        r.put(&["x.recorded".into()], &rec(1, "cars/car_b"), |_| true);
        r.put(&["x.new".into()], &rec(2, "cars/car_n"), |_| true);
        let entries = [
            entry("loose", &[("", "car_a", KIND_AC_CAR), ("x", "car_b", KIND_AC_CAR)]),
            entry("pack.zip", &[("cars/car_b", "car_b", KIND_AC_CAR), ("cars/car_n", "car_n", KIND_AC_CAR)]),
            entry("ring", &[("", "ring", KIND_AC_TRACK)]),
        ];
        let older = r.older(&conv, &mods, &entries);
        let rows: Vec<(&str, &str, bool)> = older.iter().map(|p| (p.package.as_str(), p.name.as_str(), p.found)).collect();
        assert_eq!(rows, [("x.unknown", "A Car", true), ("x.recorded", "b car", true), ("x.gone", "x.gone", false)]);
        let t = older[0].target.as_ref().unwrap();
        assert_eq!((t.entry.as_str(), t.item.path.as_str(), t.opts.is_empty()), ("loose", "", true));
        let t = older[1].target.as_ref().unwrap();
        assert_eq!((t.entry.as_str(), t.item.path.as_str(), &t.opts), ("pack.zip", "cars/car_b", &opts), "its record names it");
        assert_eq!(serde_json::to_string(&older[2]).unwrap(), r#"{"package":"x.gone","name":"x.gone","found":false}"#);
        // Its download moved: found by its name
        let older = r.older(&conv, &mods, &entries[..1]);
        assert_eq!(older[1].target.as_ref().map(|t| (t.entry.as_str(), t.item.path.as_str())), Some(("loose", "x")));
        // A converter that takes no choices, or whose importers are all at their first version, makes nothing better
        assert!(r.older(&ConverterInfo { options: None, ..converter() }, &mods, &entries).is_empty());
        assert!(r.older(&ConverterInfo { options: Some(ConverterOptions::default()), ..converter() }, &mods, &entries).is_empty());
        let _ = std::fs::remove_dir_all(mods);
    }
}
