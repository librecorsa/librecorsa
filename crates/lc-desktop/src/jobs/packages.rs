//! The packages a conversion wrote: found by their `mod.json` changing, and read for the credits and licences the
//! Mods panel shows (Go's `snapshotPackages`, `changedPackages`, `readConvertedPackage`).

use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::{Map, Value};

use crate::archives::is_link;
use crate::mods::is_package_id;

/// A package a conversion wrote, with the credit and licence the Mods panel shows (Go's `convertedPackage`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ConvertedPackage {
    /// Its id (its folder's name).
    pub id: String,
    /// Its name.
    pub name: String,
    /// Its version.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub version: String,
    /// Its credit, when it has one with text in it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credit: Option<ConvertedCredit>,
    /// Its circuits and cars, each with its own credit when it has one.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub content: Vec<ConvertedContent>,
}

/// A circuit or car of a converted package (Go's `convertedContent`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ConvertedContent {
    /// `"circuit"` or `"car"`.
    #[serde(rename = "type")]
    pub content_type: String,
    /// Its id.
    pub id: String,
    /// Its name.
    pub name: String,
    /// A circuit's layout, as the game names it (a mod of several layouts is a package of several circuits).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub layout: String,
    /// Its own credit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credit: Option<ConvertedCredit>,
}

/// A credit as the panel shows it: text fields only. A field that isn't text in the `mod.json` (which the package
/// check then reports) is left out rather than passed on, so the panel never gets one it can't show.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ConvertedCredit {
    /// Who made it.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub author: String,
    /// Its licence.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub license: String,
    /// Where its licence is.
    #[serde(rename = "licenseUrl", skip_serializing_if = "String::is_empty")]
    pub license_url: String,
    /// Where it came from.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub url: String,
    /// Its author's page.
    #[serde(rename = "authorUrl", skip_serializing_if = "String::is_empty")]
    pub author_url: String,
    /// A note.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note: String,
}

/// The most of a `mod.json` read.
const MAX_MANIFEST: u64 = 4 << 20;

/// Each package folder's `mod.json` time and size, by package id, before a conversion.
#[must_use]
pub fn snapshot_packages(mods_dir: &Path) -> BTreeMap<String, String> {
    let mut seen = BTreeMap::new();
    let Ok(entries) = std::fs::read_dir(mods_dir) else {
        return seen;
    };
    for e in entries.flatten() {
        let Ok(name) = e.file_name().into_string() else { continue };
        // The entry's own type: a link to a folder isn't a package folder
        if !is_package_id(&name) || !e.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        if let Ok(m) = std::fs::symlink_metadata(mods_dir.join(&name).join("mod.json")) {
            if m.is_file() && !is_link(&m) {
                let nanos = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
                seen.insert(name, format!("{nanos}-{}", m.len()));
            }
        }
    }
    seen
}

/// The packages whose `mod.json` is new or changed since the snapshot, by id.
#[must_use]
pub fn changed_packages(mods_dir: &Path, before: &BTreeMap<String, String>) -> Vec<ConvertedPackage> {
    let mut out = Vec::new();
    for (id, stamp) in snapshot_packages(mods_dir) {
        if before.get(&id) == Some(&stamp) {
            continue;
        }
        if let Some(p) = read_converted_package(&mods_dir.join(&id).join("mod.json")) {
            if p.id == id {
                out.push(p);
            }
        }
    }
    out
}

/// A field as Go's decoder reads it into a string: missing or null is empty, text is itself, anything else is an
/// error (`Err`), which makes the whole manifest unreadable.
fn text_field(obj: &Map<String, Value>, key: &str) -> Result<String, ()> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::String(s)) => Ok(s.clone()),
        Some(_) => Err(()),
    }
}

/// A credit, as Go's `convertedCredit.UnmarshalJSON` reads one: its text fields, nothing when it isn't an object or
/// has no text.
fn credit(v: Option<&Value>) -> Option<ConvertedCredit> {
    let Value::Object(o) = v? else { return None };
    let text = |k: &str| match o.get(k) {
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    };
    let c = ConvertedCredit { author: text("author"), license: text("license"), license_url: text("licenseUrl"), url: text("url"), author_url: text("authorUrl"), note: text("note") };
    (c != ConvertedCredit::default()).then_some(c)
}

/// A list of objects (`null` and missing are empty; a `null` in it is an empty object), or an error.
fn objects(obj: &Map<String, Value>, key: &str) -> Result<Vec<Map<String, Value>>, ()> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(a)) => a
            .iter()
            .map(|v| match v {
                Value::Object(o) => Ok(o.clone()),
                Value::Null => Ok(Map::new()),
                _ => Err(()),
            })
            .collect(),
        Some(_) => Err(()),
    }
}

/// Reads a converted package's `mod.json` (its first JSON value, of at most 4 MiB, as Go's decoder reads it).
#[must_use]
pub fn read_converted_package(file: &Path) -> Option<ConvertedPackage> {
    let f = std::fs::File::open(file).ok()?;
    let mut b = Vec::new();
    f.take(MAX_MANIFEST).read_to_end(&mut b).ok()?;
    let v = serde_json::Deserializer::from_slice(&b).into_iter::<Value>().next()?.ok()?;
    let m = match v {
        Value::Object(m) => m,
        Value::Null => Map::new(),
        _ => return None,
    };
    let read = || -> Result<ConvertedPackage, ()> {
        let mut p = ConvertedPackage { id: text_field(&m, "id")?, name: text_field(&m, "name")?, version: text_field(&m, "version")?, credit: credit(m.get("credit")), content: Vec::new() };
        for t in objects(&m, "tracks")? {
            // Text only, as the credit's fields: the package check reports a layout that isn't
            let layout = match t.get("layout") {
                Some(Value::String(s)) => s.clone(),
                _ => String::new(),
            };
            p.content.push(ConvertedContent { content_type: "circuit".into(), id: text_field(&t, "id")?, name: text_field(&t, "name")?, layout, credit: credit(t.get("credit")) });
        }
        for c in objects(&m, "cars")? {
            p.content.push(ConvertedContent { content_type: "car".into(), id: text_field(&c, "id")?, name: text_field(&c, "title")?, layout: String::new(), credit: credit(c.get("credit")) });
        }
        Ok(p)
    };
    read().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(tag: &str, body: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("lc-desktop-packages-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("mod.json");
        std::fs::write(&file, body).unwrap();
        (dir, file)
    }

    // Go's TestConvertedCreditIsText: a credit field that isn't text is left out, never passed to the panel as
    // something else
    #[test]
    fn converted_credit_is_text() {
        let (dir, file) = temp_file(
            "credit",
            r#"{"id":"a.b","name":"B","credit":{"author":"Someone","license":"CC-BY-4.0","note":{"html":"<b>x</b>"}},
		"tracks":[{"id":"t","name":"T","credit":{"author":7,"license":["x"],"note":"ok"}},{"id":"u","name":"U","credit":"nope"}],
		"cars":[{"id":"c","title":"C","credit":null}]} trailing"#,
        );
        let p = read_converted_package(&file).unwrap();
        assert_eq!(p.credit, Some(ConvertedCredit { author: "Someone".into(), license: "CC-BY-4.0".into(), ..ConvertedCredit::default() }));
        assert_eq!(p.content.len(), 3);
        assert_eq!(p.content[0].credit, Some(ConvertedCredit { note: "ok".into(), ..ConvertedCredit::default() }));
        assert_eq!((&p.content[1].credit, &p.content[2].credit), (&None, &None));
        assert_eq!((p.content[2].content_type.as_str(), p.content[2].name.as_str()), ("car", "C"));

        // A field of the wrong type makes it unreadable, as Go's decoder does; a layout that isn't text is left out
        std::fs::write(&file, r#"{"id":7,"name":"B"}"#).unwrap();
        assert!(read_converted_package(&file).is_none());
        std::fs::write(&file, r#"{"id":"a.b","name":"B","tracks":[{"id":"x","name":"X","layout":7},null]}"#).unwrap();
        let p = read_converted_package(&file).unwrap();
        assert_eq!(p.content.len(), 2);
        assert_eq!(p.content[0].layout, "");
        std::fs::write(&file, r#"{"id":"a.b","tracks":{}}"#).unwrap();
        assert!(read_converted_package(&file).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn json_shape() {
        let p = ConvertedPackage { id: "a.b".into(), name: "B".into(), content: vec![ConvertedContent { content_type: "circuit".into(), id: "r".into(), name: "R".into(), ..Default::default() }], ..Default::default() };
        assert_eq!(serde_json::to_string(&p).unwrap(), r#"{"id":"a.b","name":"B","content":[{"type":"circuit","id":"r","name":"R"}]}"#);
        let c = ConvertedCredit { license_url: "u".into(), author_url: "a".into(), ..Default::default() };
        assert_eq!(serde_json::to_string(&c).unwrap(), r#"{"licenseUrl":"u","authorUrl":"a"}"#);
    }
}
