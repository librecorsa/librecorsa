//! What a player chooses for an import, and what its converter answers (Go's `launcher/options.go`): the values the
//! release's converter takes, the choices checked against them before they reach its command line, and the lines it
//! says a car's changes, offers and findings in.

use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer, Serialize};

use crate::imports::{ConverterInfo, KIND_AC_CAR, null_default, valid_import_name};

use super::{JobError, cap_lines};

/// [`ImportOptions::physics`]: the car's own, even when it spins or slides on the test drive.
pub const PHYSICS_KEEP: &str = "keep";
/// [`ImportOptions::physics`]: its base model's.
pub const PHYSICS_BASE: &str = "base";
/// [`ImportOptions::skip_fixes`]: all of them.
pub const ALL_FIXES: &str = "all";
/// The most liveries named (the game takes 128 a car).
pub const MAX_SKINS: usize = 128;
/// The longest livery name, in bytes.
pub const MAX_SKIN_NAME: usize = 200;
/// The largest body of a call that carries choices: 128 livery names fit.
pub const MAX_OPTIONS_BODY: usize = 64 << 10;

/// One of the values an option takes, with its name for the panel.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Choice {
    /// What the converter is given.
    #[serde(deserialize_with = "null_default")]
    pub id: String,
    /// Its name.
    #[serde(deserialize_with = "null_default")]
    pub title: String,
}

/// What a release's converter lets a player choose, and its importers' versions (`converter.json`'s `options`, which
/// `launcher/converter/build.mjs` asks the mod tool for). A converter without them takes no choices.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ConverterOptions {
    /// The importers' versions; one that isn't named is at 1.
    #[serde(deserialize_with = "null_default")]
    pub revisions: BTreeMap<String, i64>,
    /// What a car's import takes.
    #[serde(deserialize_with = "null_default")]
    pub car: CarChoices,
}

/// What a car's import takes ([`ConverterOptions::car`]).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CarChoices {
    /// The classes it may race in.
    #[serde(deserialize_with = "null_default")]
    pub classes: Vec<Choice>,
    /// The game's cars whose model it may drive on.
    #[serde(deserialize_with = "null_default")]
    pub bases: Vec<Choice>,
    /// The game's cars it may sound as.
    #[serde(deserialize_with = "null_default")]
    pub sounds: Vec<Choice>,
    /// The changes to its data the importer may make so that it drives.
    #[serde(deserialize_with = "null_default")]
    pub fixes: Vec<String>,
}

impl ConverterInfo {
    /// The version of the converter's importer for a kind.
    #[must_use]
    pub fn revision(&self, kind: &str) -> i64 {
        self.options.as_ref().and_then(|o| o.revisions.get(kind)).copied().unwrap_or(1).max(1)
    }
}

/// A player's choices for a car's import, each empty as the importer decides.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ImportOptions {
    /// The class it races in.
    #[serde(deserialize_with = "null_default", skip_serializing_if = "String::is_empty")]
    pub class: String,
    /// The game's car whose model it drives on.
    #[serde(deserialize_with = "null_default", skip_serializing_if = "String::is_empty")]
    pub base: String,
    /// [`PHYSICS_KEEP`] or [`PHYSICS_BASE`].
    #[serde(deserialize_with = "null_default", skip_serializing_if = "String::is_empty")]
    pub physics: String,
    /// The fixes left out ([`ALL_FIXES`], or by name).
    #[serde(deserialize_with = "null_default", skip_serializing_if = "Vec::is_empty")]
    pub skip_fixes: Vec<String>,
    /// The livery folders to take, the first the paint the model is made in.
    #[serde(deserialize_with = "null_default", skip_serializing_if = "Vec::is_empty")]
    pub skins: Vec<String>,
    /// The game's car it sounds as.
    #[serde(deserialize_with = "null_default", skip_serializing_if = "String::is_empty")]
    pub sound: String,
}

/// Reads [`ImportOptions`] from a call's body, where a field that isn't one of them is refused (a file written by a
/// later launcher may have more: there they are passed over).
///
/// # Errors
/// When it isn't an object of these fields.
pub fn options_of_a_call<'de, D: Deserializer<'de>>(d: D) -> Result<ImportOptions, D::Error> {
    #[derive(Default, Deserialize)]
    #[serde(default, deny_unknown_fields, rename_all = "camelCase")]
    struct Call {
        #[serde(deserialize_with = "null_default")]
        class: String,
        #[serde(deserialize_with = "null_default")]
        base: String,
        #[serde(deserialize_with = "null_default")]
        physics: String,
        #[serde(deserialize_with = "null_default")]
        skip_fixes: Vec<String>,
        #[serde(deserialize_with = "null_default")]
        skins: Vec<String>,
        #[serde(deserialize_with = "null_default")]
        sound: String,
    }
    let c: Call = null_default(d)?;
    Ok(ImportOptions { class: c.class, base: c.base, physics: c.physics, skip_fixes: c.skip_fixes, skins: c.skins, sound: c.sound })
}

impl ImportOptions {
    /// Whether the choices are one car's own: a pack takes the fixes only.
    #[must_use]
    pub fn of_one_car(&self) -> bool {
        !(self.class.is_empty() && self.base.is_empty() && self.physics.is_empty() && self.sound.is_empty() && self.skins.is_empty())
    }

    /// Whether nothing is chosen.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        !self.of_one_car() && self.skip_fixes.is_empty()
    }

    /// Refuses a choice that isn't among the converter's own: only what is listed reaches its command line.
    ///
    /// # Errors
    /// [`JobError::BadOptions`].
    pub fn check(&self, c: Option<&ConverterOptions>) -> Result<(), JobError> {
        if self.is_empty() {
            return Ok(());
        }
        let Some(car) = c.map(|c| &c.car) else {
            return Err(JobError::BadOptions);
        };
        let listed = |id: &str, among: &[Choice]| id.is_empty() || among.iter().any(|x| x.id == id);
        // A folder's name, in a comma-separated list
        let livery = |s: &String| valid_import_name(s) && s.len() <= MAX_SKIN_NAME && !s.contains(',') && s.trim() == s;
        let taken = listed(&self.class, &car.classes)
            && listed(&self.base, &car.bases)
            && listed(&self.sound, &car.sounds)
            && matches!(self.physics.as_str(), "" | PHYSICS_KEEP | PHYSICS_BASE)
            && self.skins.len() <= MAX_SKINS
            && self.skip_fixes.len() <= car.fixes.len() + 1
            && self.skip_fixes.iter().all(|f| f == ALL_FIXES || car.fixes.contains(f))
            && self.skins.iter().all(livery);
        if taken { Ok(()) } else { Err(JobError::BadOptions) }
    }

    /// The mod tool's options for the choices, for a car of the original game (none for anything else).
    #[must_use]
    pub fn flags(&self, kind: &str) -> Vec<String> {
        if kind != KIND_AC_CAR {
            return Vec::new();
        }
        let flag = |name: &str, value: &str| (!value.is_empty()).then(|| format!("--{name}={value}"));
        let physics = match self.physics.as_str() {
            PHYSICS_KEEP => Some("--keep-physics".to_owned()),
            PHYSICS_BASE => Some("--no-physics".to_owned()),
            _ => None,
        };
        let skip = if self.skip_fixes.iter().any(|f| f == ALL_FIXES) { ALL_FIXES.to_owned() } else { self.skip_fixes.join(",") };
        [flag("class", &self.class), flag("base", &self.base), physics, flag("skip-fixes", &skip), flag("skins", &self.skins.join(",")), flag("sound", &self.sound)].into_iter().flatten().collect()
    }
}

/// A change the importer made to a car's data so that it drives (its `fix: {…}` lines).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct JobFix {
    /// The car it was made to, in a pack.
    #[serde(skip_deserializing, skip_serializing_if = "String::is_empty")]
    pub name: String,
    /// Which it is.
    #[serde(deserialize_with = "null_default")]
    pub kind: String,
    /// What it was.
    #[serde(deserialize_with = "null_default")]
    pub from: String,
    /// What it is now.
    #[serde(deserialize_with = "null_default")]
    pub to: String,
    /// Why.
    #[serde(deserialize_with = "null_default")]
    pub why: String,
}

/// A car whose own physics were left out only for how it handles, which the player may keep all the same.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct JobOffer {
    /// The import folder's entry it is in.
    pub folder: String,
    /// Its path in that entry.
    pub item: String,
    /// Its folder's name.
    pub name: String,
}

/// What a check found out of a car (its `car: {…}` line), read into fields of our own so that the panel gets nothing
/// else.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CarFinding {
    /// Its name.
    #[serde(deserialize_with = "null_default")]
    pub name: String,
    /// The game's car whose model it would drive on.
    #[serde(deserialize_with = "null_default")]
    pub base: Choice,
    /// The class it would race in.
    #[serde(deserialize_with = "null_default")]
    pub class: Choice,
    /// `"own"` or `"base"`: whose physics it would drive with.
    #[serde(deserialize_with = "null_default")]
    pub physics: String,
    /// Its own were left out only for how it handles, and may be kept.
    #[serde(deserialize_with = "null_default", skip_serializing_if = "std::ops::Not::not")]
    pub keepable: bool,
    /// It has a sound of its own.
    #[serde(deserialize_with = "null_default")]
    pub own_sound: bool,
    /// Else the game's car it sounds as.
    #[serde(deserialize_with = "null_default")]
    pub sound: String,
    /// Its liveries' folders.
    #[serde(deserialize_with = "null_default")]
    pub liveries: Vec<String>,
}

/// Reads a `fix:` line's JSON, its texts cut to a size a panel shows.
#[must_use]
pub fn parse_fix(text: &str) -> Option<JobFix> {
    let f: JobFix = serde_json::from_str(text).ok()?;
    if f.kind.is_empty() || f.why.is_empty() {
        return None;
    }
    Some(JobFix { name: String::new(), kind: cut_text(&f.kind, 40), from: cut_text(&f.from, 200), to: cut_text(&f.to, 200), why: cut_text(&f.why, 1000) })
}

/// Reads a `car:` line's JSON.
#[must_use]
pub fn parse_car_finding(text: &str) -> Option<CarFinding> {
    let mut c: CarFinding = serde_json::from_str(text).ok()?;
    if c.base.id.is_empty() {
        return None;
    }
    c.name = cut_text(&c.name, 200);
    c.liveries = cap_lines(c.liveries, MAX_SKINS);
    Some(c)
}

/// `s` without control characters, cut to `n` bytes at a character's edge.
fn cut_text(s: &str, n: usize) -> String {
    let mut s: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let mut cut = n.min(s.len());
    while !s.is_char_boundary(cut) {
        cut -= 1;
    }
    s.truncate(cut);
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imports::KIND_AC_TRACK;

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_owned()).collect()
    }

    fn test_options() -> ConverterOptions {
        let one = |id: &str, title: &str| vec![Choice { id: id.into(), title: title.into() }];
        ConverterOptions {
            revisions: BTreeMap::from([(KIND_AC_CAR.to_owned(), 2)]),
            car: CarChoices { classes: one("gt3", "GT"), bases: one("amg-gt3", "AMG GT3"), sounds: one("lc26", "LC26"), fixes: strings(&["brake-balance", "idle"]) },
        }
    }

    // Go's TestImportOptionsAreAmongTheConvertersOwn
    #[test]
    fn options_are_among_the_converters_own() {
        let c = test_options();
        let none = ImportOptions::default();
        let good = ImportOptions {
            class: "gt3".into(),
            base: "amg-gt3".into(),
            physics: PHYSICS_KEEP.into(),
            skip_fixes: strings(&["idle"]),
            skins: strings(&["00_red", "Синий #7"]),
            sound: "lc26".into(),
        };
        let base = ImportOptions { physics: PHYSICS_BASE.into(), skip_fixes: strings(&[ALL_FIXES]), ..none.clone() };
        for o in [&none, &good, &base] {
            assert_eq!(o.check(Some(&c)), Ok(()), "{o:?}");
        }
        let skins = |v: &[&str]| ImportOptions { skins: strings(v), ..ImportOptions::default() };
        for o in [
            ImportOptions { class: "--out".into(), ..none.clone() },
            ImportOptions { class: "gt4".into(), ..none.clone() },
            ImportOptions { base: "amg-gt3 --out x".into(), ..none.clone() },
            ImportOptions { sound: "nothing".into(), ..none.clone() },
            ImportOptions { physics: "own".into(), ..none.clone() },
            ImportOptions { skip_fixes: strings(&["engine"]), ..none.clone() },
            ImportOptions { skip_fixes: strings(&["idle"; 4]), ..none.clone() },
            skins(&["a,b"]),
            skins(&["../x"]),
            skins(&[""]),
            skins(&[" a"]),
            skins(&["a\nb"]),
            skins(&["a"; MAX_SKINS + 1]),
        ] {
            assert_eq!(o.check(Some(&c)), Err(JobError::BadOptions), "{o:?} passes");
        }
        assert_eq!(ImportOptions { class: "gt3".into(), ..none.clone() }.check(None), Err(JobError::BadOptions), "a converter without choices takes one");
        assert_eq!(none.check(None), Ok(()));
        assert_eq!(good.flags(KIND_AC_CAR), ["--class=gt3", "--base=amg-gt3", "--keep-physics", "--skip-fixes=idle", "--skins=00_red,Синий #7", "--sound=lc26"]);
        assert_eq!(base.flags(KIND_AC_CAR), ["--no-physics", "--skip-fixes=all"]);
        assert!(none.flags(KIND_AC_CAR).is_empty() && good.flags(KIND_AC_TRACK).is_empty());
        let fixes_only = ImportOptions { skip_fixes: strings(&["idle"]), ..none.clone() };
        assert!(good.of_one_car() && !none.of_one_car() && !fixes_only.of_one_car() && !fixes_only.is_empty());
    }

    #[test]
    fn json_is_go_s() {
        let o = ImportOptions { class: "gt3".into(), skip_fixes: strings(&["all"]), ..ImportOptions::default() };
        assert_eq!(serde_json::to_string(&o).unwrap(), r#"{"class":"gt3","skipFixes":["all"]}"#);
        assert_eq!(serde_json::to_string(&ImportOptions::default()).unwrap(), "{}");
        // A file may hold what a later launcher adds; a call may not
        let text = r#"{"class":"gt3","skins":null,"later":1}"#;
        assert_eq!(serde_json::from_str::<ImportOptions>(text).unwrap().class, "gt3");
        let call = |text: &str| options_of_a_call(&mut serde_json::Deserializer::from_str(text));
        assert!(call(text).is_err());
        assert_eq!(call("null").unwrap(), ImportOptions::default());
        assert_eq!(call(r#"{"class":"gt3","skipFixes":["all"],"skins":null}"#).unwrap(), o);

        let conv: ConverterOptions = serde_json::from_str(r#"{"revisions":{"ac-car":2},"car":{"classes":[{"id":"gt3","title":"GT"}],"bases":null},"later":{}}"#).unwrap();
        assert_eq!(serde_json::to_string(&conv).unwrap(), r#"{"revisions":{"ac-car":2},"car":{"classes":[{"id":"gt3","title":"GT"}],"bases":[],"sounds":[],"fixes":[]}}"#);
        let mut info = ConverterInfo { options: Some(conv), ..ConverterInfo::default() };
        assert_eq!((info.revision(KIND_AC_CAR), info.revision(KIND_AC_TRACK)), (2, 1));
        info.options = None;
        assert_eq!(info.revision(KIND_AC_CAR), 1);
    }

    #[test]
    fn fixes_and_findings() {
        let f = parse_fix(r#"{"kind":"idle","from":"0 rpm","to":"1000 rpm","why":"Its engine\nwould stall.","name":"x","more":1}"#).unwrap();
        assert_eq!(f, JobFix { name: String::new(), kind: "idle".into(), from: "0 rpm".into(), to: "1000 rpm".into(), why: "Its engine would stall.".into() });
        assert_eq!(serde_json::to_string(&f).unwrap(), r#"{"kind":"idle","from":"0 rpm","to":"1000 rpm","why":"Its engine would stall."}"#);
        for bad in [r#"{"kind":"idle"}"#, r#"{"why":"x"}"#, r#"{"kind":7,"why":"x"}"#, "{", r#"{"kind":"a","why":"b"} x"#] {
            assert!(parse_fix(bad).is_none(), "{bad}");
        }
        let long = parse_fix(&format!(r#"{{"kind":"{}","why":"{}"}}"#, "é".repeat(30), "w".repeat(3000))).unwrap();
        assert_eq!((long.kind.len(), long.why.len()), (40, 1000));
        assert_eq!(cut_text("aéb", 2), "a");

        let c = parse_car_finding(r#"{"name":"Car","base":{"id":"amg-gt3","title":"AMG GT3"},"class":{"id":"gt3","title":"GT"},"physics":"base","keepable":true,"ownSound":true,"sound":"lc26","liveries":["red","blue"],"argv":["x"]}"#).unwrap();
        assert_eq!(
            serde_json::to_string(&c).unwrap(),
            r#"{"name":"Car","base":{"id":"amg-gt3","title":"AMG GT3"},"class":{"id":"gt3","title":"GT"},"physics":"base","keepable":true,"ownSound":true,"sound":"lc26","liveries":["red","blue"]}"#
        );
        assert!(parse_car_finding(r#"{"name":"Car"}"#).is_none());
        let many = format!(r#"{{"base":{{"id":"x"}},"liveries":[{}]}}"#, vec![r#""a""#; 200].join(","));
        assert_eq!(parse_car_finding(&many).unwrap().liveries.len(), MAX_SKINS);
        assert!(serde_json::to_string(&parse_car_finding(r#"{"base":{"id":"x"},"liveries":null}"#).unwrap()).unwrap().ends_with(r#""ownSound":false,"sound":"","liveries":[]}"#));
    }
}
