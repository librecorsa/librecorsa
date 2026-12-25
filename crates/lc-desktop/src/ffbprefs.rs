//! The desktop app's force-feedback choices, kept in `<config>/LibreCorsa/ffb.json` beside `window.json` and shown in
//! the game's settings (`GET`/`POST /__launcher/ffb`), and the car's rotation the page asks for while it drives
//! (`POST /__launcher/wheel-range`):
//!
//! - **500 Hz playout** (`playout`, off by default): every simulation step's force reaches the wheel at its own 2 ms
//!   tick ([`lc_input::playout`]) rather than the newest of each page frame. `--ffb-playout` (`=false` too) sets it for
//!   one run over the saved choice. Off until a real-wheel A/B says otherwise: force-feedback feel changes need one.
//! - **Match the car's steering rotation** (`matchCarRotation`, on by default): while a car is driven, a wheel the
//!   launcher drives whose protocol has a documented rotation command (a classic Logitech wheel, macOS and Linux) is
//!   set to the car's steering lock, and the player's own rotation is put back whenever the wheel is let go of. The
//!   page says the car's lock and the player's rotation; the wheel's state says what was set ([`crate::wheel`]), and the
//!   page steers with that while it is set.
//!
//! A file that can't be read gives the defaults and a note (the next change writes it whole): it never stops the
//! launcher starting.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use lc_input::backend::RangeRequest;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::wheel::Wheel;

/// The choices' file in the config folder.
pub const FFB_PREFS_FILE: &str = "ffb.json";
/// The rotations the page may ask for (deg, lock to lock): a kart's lock to the widest base's.
pub const MIN_RANGE_DEG: f64 = 40.0;
pub const MAX_RANGE_DEG: f64 = 3600.0;

/// What the player chose.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FfbPrefs {
    /// The 500 Hz playout
    pub playout: bool,
    /// Set the wheel to the car's steering rotation while driving
    pub match_car_rotation: bool,
}

impl Default for FfbPrefs {
    fn default() -> Self {
        Self { playout: false, match_car_rotation: true }
    }
}

/// `<cfg>/ffb.json`.
#[must_use]
pub fn prefs_path(cfg: &Path) -> PathBuf {
    cfg.join(FFB_PREFS_FILE)
}

/// Reads the choices in `cfg`: the defaults when none are saved, or (with what is wrong) when the file can't be read.
#[must_use]
pub fn read_prefs(cfg: &Path) -> (FfbPrefs, Option<String>) {
    let path = prefs_path(cfg);
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return (FfbPrefs::default(), None),
        Err(e) => return (FfbPrefs::default(), Some(format!("Couldn't read {}: {e} (force feedback runs as it did before)", path.display()))),
    };
    match serde_json::from_slice::<FfbPrefs>(&bytes) {
        Ok(p) => (p, None),
        Err(e) => (FfbPrefs::default(), Some(format!("{} isn't readable: {e} (force feedback runs as it did before)", path.display()))),
    }
}

/// Saves the choices in `cfg`, whole.
///
/// # Errors
/// When the folder or the file can't be written.
pub fn write_prefs(cfg: &Path, prefs: &FfbPrefs) -> io::Result<()> {
    let mut text = serde_json::to_vec_pretty(prefs).map_err(io::Error::other)?;
    text.push(b'\n');
    crate::window::write_whole(&prefs_path(cfg), &text)
}

/// What the page sends to change the choices (`POST /__launcher/ffb`): either or both.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FfbChange {
    #[serde(default)]
    pub playout: Option<bool>,
    #[serde(default)]
    pub match_car_rotation: Option<bool>,
}

/// What the page sends as a drive starts and ends (`POST /__launcher/wheel-range`): the car's steering lock and the
/// player's own rotation (deg, lock to lock), or `carDeg: null` when no car is driven.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CarRange {
    #[serde(default)]
    pub car_deg: Option<f64>,
    #[serde(default)]
    pub player_deg: Option<f64>,
}

impl CarRange {
    /// The rotation to ask the wheel for; `None` for no car.
    ///
    /// # Errors
    /// A rotation that isn't one, in plain words.
    pub fn request(&self) -> Result<Option<RangeRequest>, String> {
        let Some(car) = self.car_deg else { return Ok(None) };
        let deg = |what: &str, v: f64| -> Result<u16, String> {
            if v.is_finite() && (MIN_RANGE_DEG..=MAX_RANGE_DEG).contains(&v) {
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                Ok(v.round() as u16)
            } else {
                Err(format!("{what}: not a rotation between {MIN_RANGE_DEG}° and {MAX_RANGE_DEG}°"))
            }
        };
        let player = self.player_deg.ok_or("playerDeg: the player's own rotation is needed to put it back")?;
        Ok(Some(RangeRequest { deg: deg("carDeg", car)?, restore_deg: deg("playerDeg", player)? }))
    }
}

struct State {
    prefs: FfbPrefs,
    car: Option<RangeRequest>,
}

/// The choices and the car's rotation, applied to the wheel; shared by the API and `main`.
pub struct FfbControl {
    cfg: PathBuf,
    wheel: Arc<Wheel>,
    /// `--ffb-playout` given (`=false` too)
    playout_override: Option<bool>,
    /// Whether this launcher can set a wheel's rotation at all
    range_supported: bool,
    state: Mutex<State>,
}

impl std::fmt::Debug for FfbControl {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FfbControl").field("cfg", &self.cfg).field("playout_override", &self.playout_override).finish_non_exhaustive()
    }
}

/// Whether this build can set a wheel's rotation: the classic Logitech commands go out on macOS (HID) and Linux
/// (hid-lg4ff); Windows' DirectInput has no documented command for it.
pub const RANGE_SUPPORTED: bool = cfg!(any(target_os = "macos", target_os = "linux"));

impl FfbControl {
    /// The control for the choices in `cfg` (read now: the note says what was wrong with them), applied to `wheel`
    /// at once; `playout_override` is the command line's.
    #[must_use]
    pub fn new(cfg: &Path, wheel: Arc<Wheel>, playout_override: Option<bool>, range_supported: bool) -> (Self, Option<String>) {
        let (prefs, note) = read_prefs(cfg);
        let c = Self { cfg: cfg.to_path_buf(), wheel, playout_override, range_supported, state: Mutex::new(State { prefs, car: None }) };
        c.apply(&c.lock());
        (c, note)
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn apply(&self, s: &State) {
        self.wheel.set_playout(self.playout_override.unwrap_or(s.prefs.playout));
        self.wheel.set_range(s.car.filter(|_| s.prefs.match_car_rotation && self.range_supported));
    }

    /// The choices now.
    #[must_use]
    pub fn prefs(&self) -> FfbPrefs {
        self.lock().prefs
    }

    /// Whether this launcher can set a wheel's rotation.
    #[must_use]
    pub const fn range_supported(&self) -> bool {
        self.range_supported
    }

    /// Makes `change`, saves it and applies it.
    ///
    /// # Errors
    /// `(500, code, message)` when it can't be saved.
    pub fn update(&self, change: FfbChange) -> Result<(), (u16, &'static str, String)> {
        let mut s = self.lock();
        let mut next = s.prefs;
        if let Some(p) = change.playout {
            next.playout = p;
        }
        if let Some(m) = change.match_car_rotation {
            next.match_car_rotation = m;
        }
        if next != s.prefs {
            write_prefs(&self.cfg, &next).map_err(|e| (500, "write", format!("Couldn't save {}: {e}", prefs_path(&self.cfg).display())))?;
            s.prefs = next;
        }
        self.apply(&s);
        Ok(())
    }

    /// The car's rotation now (`None`: no car driven).
    pub fn set_car(&self, car: Option<RangeRequest>) {
        let mut s = self.lock();
        s.car = car;
        self.apply(&s);
    }

    /// What `GET /__launcher/ffb` answers: the choices, what the command line sets this run (that control does nothing
    /// until then), the playout as it runs, whether the rotation can be set here, and the rotation set now.
    #[must_use]
    pub fn info(&self) -> Value {
        let prefs = self.prefs();
        json!({
            "prefs": prefs,
            "overrides": { "playout": self.playout_override },
            "playout": self.wheel.playout(),
            "rangeSupported": self.range_supported,
            "rangeDeg": self.wheel.state().range_deg,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wheel::WheelSource;
    use lc_input::backend::dry_run::DryRunBackend;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-ffbprefs-{tag}-{}", crate::random_hex(6)));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn wheel() -> Arc<Wheel> {
        Wheel::new(WheelSource::DryRun(Arc::new(DryRunBackend::default())), |_| {})
    }

    #[test]
    fn prefs_round_trip_and_a_bad_file_never_stops_the_start() {
        let cfg = temp("rt");
        assert_eq!(read_prefs(&cfg), (FfbPrefs { playout: false, match_car_rotation: true }, None));
        write_prefs(&cfg, &FfbPrefs { playout: true, match_car_rotation: false }).unwrap();
        assert_eq!(read_prefs(&cfg).0, FfbPrefs { playout: true, match_car_rotation: false });
        // An older file without a field keeps that field's default
        fs::write(prefs_path(&cfg), "{\"playout\":true}").unwrap();
        assert_eq!(read_prefs(&cfg).0, FfbPrefs { playout: true, match_car_rotation: true });
        fs::write(prefs_path(&cfg), "not json").unwrap();
        let (p, note) = read_prefs(&cfg);
        assert_eq!(p, FfbPrefs::default());
        assert!(note.unwrap().contains("isn't readable"));
        let _ = fs::remove_dir_all(cfg);
    }

    #[test]
    fn the_command_line_wins_for_its_run_and_changes_are_saved() {
        let cfg = temp("ov");
        let w = wheel();
        let (c, _) = FfbControl::new(&cfg, Arc::clone(&w), Some(true), true);
        assert!(w.playout(), "--ffb-playout turns it on for this run");
        c.update(FfbChange { playout: Some(false), match_car_rotation: None }).unwrap();
        assert!(w.playout(), "the saved choice waits for a run without the option");
        assert!(!read_prefs(&cfg).0.playout);
        let (c, _) = FfbControl::new(&cfg, Arc::clone(&w), None, true);
        assert!(!w.playout());
        c.update(FfbChange { playout: Some(true), match_car_rotation: None }).unwrap();
        assert!(w.playout());
        assert_eq!(c.info()["prefs"]["playout"], true);
        assert_eq!(c.info()["overrides"]["playout"], Value::Null);
        let _ = fs::remove_dir_all(cfg);
    }

    #[test]
    fn car_ranges_are_checked() {
        let r = |car: Option<f64>, player: Option<f64>| CarRange { car_deg: car, player_deg: player }.request();
        assert_eq!(r(None, None), Ok(None));
        assert_eq!(r(Some(360.4), Some(900.0)), Ok(Some(RangeRequest { deg: 360, restore_deg: 900 })));
        assert!(r(Some(360.0), None).is_err());
        assert!(r(Some(f64::NAN), Some(900.0)).is_err());
        assert!(r(Some(20.0), Some(900.0)).is_err());
        assert!(r(Some(540.0), Some(9000.0)).is_err());
    }

    #[test]
    fn the_rotation_follows_the_choice_and_the_platform() {
        let cfg = temp("range");
        let w = wheel();
        let want = Some(RangeRequest { deg: 360, restore_deg: 900 });
        let (c, _) = FfbControl::new(&cfg, Arc::clone(&w), None, true);
        c.set_car(want);
        assert_eq!(w.range(), want);
        assert!(c.info()["rangeSupported"].as_bool().unwrap());
        c.update(FfbChange { playout: None, match_car_rotation: Some(false) }).unwrap();
        assert_eq!(w.range(), None, "switched off: the wheel keeps its own");
        c.update(FfbChange { playout: None, match_car_rotation: Some(true) }).unwrap();
        assert_eq!(w.range(), want);
        c.set_car(None);
        assert_eq!(w.range(), None, "the drive ended");
        // Where no wheel's rotation can be set (Windows), never asked of the wheel
        let (c, _) = FfbControl::new(&cfg, Arc::clone(&w), None, false);
        c.set_car(want);
        assert_eq!(w.range(), None);
        assert_eq!(c.info()["rangeSupported"], false);
        let _ = fs::remove_dir_all(cfg);
    }
}
