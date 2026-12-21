//! The telemetry export: every stint the player drives on the native sidecar is saved as a MoTeC i2 log
//! ([`crate::motec`]), a `.ld` file and its `.ldx`, in `Documents/LibreCorsa/Telemetry` ([`UserFolders`]).
//!
//! - **On or off:** `enabled` in `<config>/LibreCorsa/telemetry.json` (on by default), shown in the game's settings
//!   (`GET`/`POST /__launcher/telemetry`).
//! - **What is driven:** the page says when a drive with the player's car runs (not a replay, not the menus) and what
//!   to put in the file's head: the car's and the circuit's names, the session, the player's chosen name (only one they
//!   chose, which the leaderboards already show) and the computer's time zone (`POST /__launcher/telemetry/drive`).
//!   Nothing is logged while the page hasn't said a drive runs.
//! - **What is logged:** the sidecar hands each advance's HUD, the player car's pose and race status, and the
//!   advance's per-step force samples to a [`Tap`] ([`crate::sidecar`]). The simulation steps at 500 Hz but publishes
//!   the HUD once per advance, which is once per page frame (60 to 240 times a second) or once per `step` request; the
//!   writer puts those on a fixed 100 Hz grid keyed on the simulation's own step count (the mean of the publishes in
//!   each 10 ms, a straight line between publishes where a 10 ms has none), the slow channels (temperatures,
//!   pressures, fuel) at 10 Hz, and the steering force at 500 Hz, one sample per simulation step.
//! - **Stints:** a stint starts when the car first moves (from the grid, the pit box or a flying start) and ends
//!   when it has stood in the pit lane for [`PIT_STOP_TICKS`], when the drive ends (the page says so, or closes), when
//!   the car is spawned again or the track changes, or when logging is turned off. One that runs [`StintRules::max_ticks`]
//!   is saved and a new one goes on. A stint too short to be one ([`StintRules`]) is dropped. Going back in time
//!   (a flashback) takes the log back with it. When the launcher quits, every stint still running is saved
//!   ([`TelemetryLog::shutdown`]).
//! - **Laps:** from the simulation's own lap clock. When its lap count goes up, the line was crossed the lap's current
//!   time ago (exact, not the frame's time); the clock starting (`current_lap_ms` leaving 0) is a crossing too. Those
//!   are the `.ldx` beacons. A stint that starts in the pit lane has its first lap marked as the out lap, and one that
//!   ends there its last as the in lap. The sector channel follows the lap clock's sector times.
//!
//! The sidecar's thread only copies what it read into a message: the stint is built and written on the writer's own
//! thread.

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lc_sim::abi::{self, CarPoseFrame, CarStatusEntry, FieldFrame, HudFrame, hud_flag, pose_flag};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::motec::{self, LdChannel, LdInfo};
use crate::userfolders::{PlayerFolder, SaveError, UserFolders, clean_file_name};

/// The choice's file in the config folder.
pub const TELEMETRY_PREFS_FILE: &str = "telemetry.json";
/// Simulation steps a second.
pub const STEP_HZ: u32 = 500;
/// The main channels' rate, and the slow ones'.
pub const FAST_HZ: u16 = 100;
pub const SLOW_HZ: u16 = 10;
const FAST_TICKS: u32 = STEP_HZ / FAST_HZ as u32;
const SLOW_TICKS: u32 = STEP_HZ / SLOW_HZ as u32;
/// A stint starts once the car goes faster than this (km/h).
pub const START_SPEED_KMH: f32 = 5.0;
/// Standing (slower than [`STOPPED_KMH`]) in the pit lane this long ends a stint: 3 s.
pub const PIT_STOP_TICKS: u32 = 3 * STEP_HZ;
pub const STOPPED_KMH: f32 = 2.0;
/// A lap clock crossing closer than this to a stint's start is not a lap (1 s).
const MIN_FIRST_BEACON_TICKS: f64 = STEP_HZ as f64;
/// The longest a page may name a car, circuit, session or driver (characters).
pub const MAX_LABEL_CHARS: usize = 64;

/// When a stint is kept.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StintRules {
    /// The shortest kept (steps)
    pub min_ticks: u32,
    /// The car must have gone at least this fast (km/h)
    pub min_top_speed_kmh: f32,
    /// The longest one file holds (steps): 2 h, about 190 MB of samples in memory
    pub max_ticks: u32,
}

impl Default for StintRules {
    fn default() -> Self {
        Self { min_ticks: 10 * STEP_HZ, min_top_speed_kmh: 10.0, max_ticks: 2 * 3600 * STEP_HZ }
    }
}

/// What the player chose.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TelemetryPrefs {
    /// Save every stint as a MoTeC log
    pub enabled: bool,
}

impl Default for TelemetryPrefs {
    fn default() -> Self {
        Self { enabled: true }
    }
}

/// What the page sends to change the choice (`POST /__launcher/telemetry`).
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TelemetryChange {
    #[serde(default)]
    pub enabled: Option<bool>,
}

/// What the page says about the drive (`POST /__launcher/telemetry/drive`): whether one runs, and the names for the
/// file's head.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DriveInfo {
    #[serde(default)]
    pub driving: bool,
    #[serde(default)]
    pub car: String,
    #[serde(default)]
    pub circuit: String,
    /// "Practice", "Race" …
    #[serde(default)]
    pub session: String,
    /// The name the player chose (never an account's id); absent when they haven't chosen one
    #[serde(default)]
    pub driver: Option<String>,
    /// The computer's offset from UTC (minutes, east positive), for the file's date and time
    #[serde(default)]
    pub utc_offset_min: Option<i32>,
}

/// A label the page sent, kept short and on one line.
fn clean_label(s: &str) -> String {
    s.chars().map(|c| if c.is_control() { ' ' } else { c }).take(MAX_LABEL_CHARS).collect::<String>().trim().to_owned()
}

impl DriveInfo {
    /// The labels made safe.
    ///
    /// # Errors
    /// A time zone that isn't one.
    pub fn checked(mut self) -> Result<Self, String> {
        self.car = clean_label(&self.car);
        self.circuit = clean_label(&self.circuit);
        self.session = clean_label(&self.session);
        self.driver = self.driver.as_deref().map(clean_label).filter(|d| !d.is_empty());
        if let Some(o) = self.utc_offset_min {
            if !(-14 * 60..=14 * 60).contains(&o) {
                return Err("utcOffsetMin: not a time zone's offset".to_owned());
            }
        }
        Ok(self)
    }
}

/// `<cfg>/telemetry.json`.
#[must_use]
pub fn prefs_path(cfg: &Path) -> PathBuf {
    cfg.join(TELEMETRY_PREFS_FILE)
}

/// Reads the choice in `cfg`: the default when none is saved, or (with what is wrong) when the file can't be read.
#[must_use]
pub fn read_prefs(cfg: &Path) -> (TelemetryPrefs, Option<String>) {
    let path = prefs_path(cfg);
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return (TelemetryPrefs::default(), None),
        Err(e) => return (TelemetryPrefs::default(), Some(format!("Couldn't read {}: {e} (telemetry is saved as by default)", path.display()))),
    };
    match serde_json::from_slice::<TelemetryPrefs>(&bytes) {
        Ok(p) => (p, None),
        Err(e) => (TelemetryPrefs::default(), Some(format!("{} isn't readable: {e} (telemetry is saved as by default)", path.display()))),
    }
}

/// Saves the choice in `cfg`.
///
/// # Errors
/// When the folder or the file can't be written.
pub fn write_prefs(cfg: &Path, prefs: &TelemetryPrefs) -> io::Result<()> {
    let mut text = serde_json::to_vec_pretty(prefs).map_err(io::Error::other)?;
    text.push(b'\n');
    crate::window::write_whole(&prefs_path(cfg), &text)
}

/// What the sidecar read after one advance: the HUD, the player car's pose and race status, its tyre radii (front,
/// rear) and the advance's per-step force samples (the newest is step `tick`).
#[derive(Clone, Debug)]
pub struct Frame {
    pub tick: u32,
    pub hud: HudFrame,
    pub pose: CarPoseFrame,
    pub status: CarStatusEntry,
    pub radii_m: Option<[f64; 2]>,
    pub ffb: Vec<f32>,
}

impl Frame {
    /// The frame in a shared buffer's image after an advance; `None` when the player's car isn't there.
    #[must_use]
    pub fn from_image(image: &[u8], tick: u32, ffb: &[f32], radii_m: Option<[f64; 2]>) -> Option<Self> {
        let pose = CarPoseFrame::read_le(&image[abi::sab_pose_offset(0, 0)..]);
        if pose.flags & pose_flag::VALID == 0 {
            return None;
        }
        let hud = HudFrame::read_le(&image[abi::sab_hud_offset(0)..]);
        let status = CarStatusEntry::read_le(&image[abi::sab_field_offset(0) + core::mem::offset_of!(FieldFrame, cars)..]);
        Some(Self { tick, hud, pose, status, radii_m, ffb: ffb.to_vec() })
    }

    fn in_pit_lane(&self) -> bool {
        // The pit lane's surface under two wheels, or a pit stop under way (2 in the lane, 3 in the box, 4 leaving)
        self.pose.flags & pose_flag::IN_PIT != 0 || matches!(self.status.pit_state, 2..=4)
    }
}

/// Values worked out across frames: the sector the lap clock times now (0 before it times one).
#[derive(Clone, Copy, Debug, Default)]
struct Derived {
    sector: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Rate {
    Fast,
    Slow,
}

/// How a 10 ms (or 100 ms) holding several publishes is written: their mean, or the last (a gear, a flag).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mix {
    Mean,
    Last,
}

/// One channel: its name and unit (our own), rate, mix and where it comes from.
struct Def {
    name: &'static str,
    unit: &'static str,
    rate: Rate,
    mix: Mix,
    get: fn(&Frame, Derived) -> f32,
}

const RAD_TO_DEG: f32 = 180.0 / core::f32::consts::PI;

fn flag(f: &Frame, bit: u32) -> f32 {
    if f.hud.flag_bits & bit != 0 { 1.0 } else { 0.0 }
}

/// A wheel's speed over the ground (km/h): its rpm times its tyre's radius; 0 without radii.
fn wheel_speed<const W: usize>(f: &Frame, _: Derived) -> f32 {
    let r = f.radii_m.map_or(0.0, |r| r[W / 2]);
    #[allow(clippy::cast_possible_truncation)]
    let v = (f64::from(f.hud.wheel_rpm[W]) * r * (2.0 * core::f64::consts::PI / 60.0) * 3.6) as f32;
    v
}

fn slip_ratio<const W: usize>(f: &Frame, _: Derived) -> f32 {
    f.hud.slip_ratio[W] * 100.0
}

fn slip_angle<const W: usize>(f: &Frame, _: Derived) -> f32 {
    f.hud.slip_angle_rad[W] * RAD_TO_DEG
}

fn load<const W: usize>(f: &Frame, _: Derived) -> f32 {
    f.hud.normal_load_n[W]
}

fn travel<const W: usize>(f: &Frame, _: Derived) -> f32 {
    f.hud.susp_travel_m[W] * 1000.0
}

fn surface_temp<const W: usize, const S: usize>(f: &Frame, _: Derived) -> f32 {
    f.hud.tyre_surface_temp_c[W][S]
}

fn core_temp<const W: usize>(f: &Frame, _: Derived) -> f32 {
    f.hud.tyre_carcass_temp_c[W]
}

fn pressure<const W: usize>(f: &Frame, _: Derived) -> f32 {
    f.hud.tyre_pressure_kpa[W]
}

fn brake_temp<const W: usize>(f: &Frame, _: Derived) -> f32 {
    f.hud.brake_disc_temp_c[W]
}

fn wear<const W: usize>(f: &Frame, _: Derived) -> f32 {
    f.hud.tyre_wear[W] * 100.0
}

#[allow(clippy::cast_possible_truncation)]
fn position<const A: usize>(f: &Frame, _: Derived) -> f32 {
    f.pose.pos[A] as f32
}

const fn fast(name: &'static str, unit: &'static str, mix: Mix, get: fn(&Frame, Derived) -> f32) -> Def {
    Def { name, unit, rate: Rate::Fast, mix, get }
}

const fn slow(name: &'static str, unit: &'static str, get: fn(&Frame, Derived) -> f32) -> Def {
    Def { name, unit, rate: Rate::Slow, mix: Mix::Mean, get }
}

/// Every channel but the steering force, in the file's order.
#[allow(clippy::too_many_lines)]
fn defs() -> Vec<Def> {
    use Mix::{Last, Mean};
    let mut d = vec![
        fast("Speed", "km/h", Mean, |f, _| f.hud.speed_kmh),
        fast("Engine RPM", "rpm", Mean, |f, _| f.hud.rpm),
        fast("Gear", "", Last, |f, _| f32::from(f.hud.gear)),
        fast("Throttle", "%", Mean, |f, _| f.hud.throttle * 100.0),
        fast("Brake", "%", Mean, |f, _| f.hud.brake * 100.0),
        fast("Clutch", "%", Mean, |f, _| f.hud.clutch * 100.0),
        fast("Steering", "%", Mean, |f, _| f.hud.steer_norm * 100.0),
        fast("Road Wheel Angle", "deg", Mean, |f, _| f.pose.steer_angle * RAD_TO_DEG),
        fast("Lateral G", "g", Mean, |f, _| f.hud.lat_g),
        fast("Longitudinal G", "g", Mean, |f, _| f.hud.lon_g),
        fast("Vertical G", "g", Mean, |f, _| f.hud.vert_g),
        fast("Yaw Rate", "deg/s", Mean, |f, _| f.hud.yaw_rate_rad_s * RAD_TO_DEG),
        fast("Pitch", "deg", Mean, |f, _| f.hud.pitch_rad * RAD_TO_DEG),
        fast("Roll", "deg", Mean, |f, _| f.hud.roll_rad * RAD_TO_DEG),
        fast("Wheel Speed FL", "km/h", Mean, wheel_speed::<0>),
        fast("Wheel Speed FR", "km/h", Mean, wheel_speed::<1>),
        fast("Wheel Speed RL", "km/h", Mean, wheel_speed::<2>),
        fast("Wheel Speed RR", "km/h", Mean, wheel_speed::<3>),
        fast("Slip Ratio FL", "%", Mean, slip_ratio::<0>),
        fast("Slip Ratio FR", "%", Mean, slip_ratio::<1>),
        fast("Slip Ratio RL", "%", Mean, slip_ratio::<2>),
        fast("Slip Ratio RR", "%", Mean, slip_ratio::<3>),
        fast("Slip Angle FL", "deg", Mean, slip_angle::<0>),
        fast("Slip Angle FR", "deg", Mean, slip_angle::<1>),
        fast("Slip Angle RL", "deg", Mean, slip_angle::<2>),
        fast("Slip Angle RR", "deg", Mean, slip_angle::<3>),
        fast("Tyre Load FL", "N", Mean, load::<0>),
        fast("Tyre Load FR", "N", Mean, load::<1>),
        fast("Tyre Load RL", "N", Mean, load::<2>),
        fast("Tyre Load RR", "N", Mean, load::<3>),
        fast("Ride Height Front", "mm", Mean, |f, _| f.hud.ride_height_front_m * 1000.0),
        fast("Ride Height Rear", "mm", Mean, |f, _| f.hud.ride_height_rear_m * 1000.0),
        fast("Suspension Travel FL", "mm", Mean, travel::<0>),
        fast("Suspension Travel FR", "mm", Mean, travel::<1>),
        fast("Suspension Travel RL", "mm", Mean, travel::<2>),
        fast("Suspension Travel RR", "mm", Mean, travel::<3>),
        fast("Rack Torque", "Nm", Mean, |f, _| f.hud.rack_torque_nm),
        fast("Lap Distance", "m", Last, |f, _| f.hud.track_s_m),
        fast("Track Offset", "m", Mean, |f, _| f.hud.lateral_offset_m),
        fast("Position X", "m", Mean, position::<0>),
        fast("Position Y", "m", Mean, position::<1>),
        fast("Position Z", "m", Mean, position::<2>),
        fast("Lap Number", "", Last, |f, _| f32::from(f.hud.lap_count) + 1.0),
        fast("Lap Time", "s", Last, |f, _| (f.hud.current_lap_ms / 1000.0) as f32),
        fast("Delta To Best", "s", Last, |f, _| f.hud.delta_best_s as f32),
        fast("Sector", "", Last, |_, d| d.sector),
        fast("Pit Lane", "", Last, |f, _| if f.in_pit_lane() { 1.0 } else { 0.0 }),
        fast("Pit Limiter", "", Last, |f, _| flag(f, hud_flag::PIT_LIMITER)),
        fast("TC Active", "", Last, |f, _| flag(f, hud_flag::TC_ACTIVE)),
        fast("ABS Active", "", Last, |f, _| flag(f, hud_flag::ABS_ACTIVE)),
        fast("Wall Contact", "", Last, |f, _| flag(f, hud_flag::WALL_CONTACT)),
        fast("Wheels Off Track", "", Last, |f, _| (f.hud.track_limit_flags & 0xF).count_ones() as f32),
        fast("Downforce Front", "N", Mean, |f, _| f.hud.downforce_n[0]),
        fast("Downforce Rear", "N", Mean, |f, _| f.hud.downforce_n[1]),
        fast("Drag", "N", Mean, |f, _| f.hud.drag_n),
        fast("Brake Bias Front", "%", Mean, |f, _| f.hud.brake_bias_front * 100.0),
        fast("ERS Deploy", "kW", Mean, |f, _| f.hud.ers_deploy_kw),
        fast("ERS Harvest", "kW", Mean, |f, _| f.hud.ers_harvest_kw),
    ];
    d.extend([
        slow("Tyre Temp FL Inner", "C", surface_temp::<0, 0>),
        slow("Tyre Temp FL Middle", "C", surface_temp::<0, 1>),
        slow("Tyre Temp FL Outer", "C", surface_temp::<0, 2>),
        slow("Tyre Temp FR Inner", "C", surface_temp::<1, 0>),
        slow("Tyre Temp FR Middle", "C", surface_temp::<1, 1>),
        slow("Tyre Temp FR Outer", "C", surface_temp::<1, 2>),
        slow("Tyre Temp RL Inner", "C", surface_temp::<2, 0>),
        slow("Tyre Temp RL Middle", "C", surface_temp::<2, 1>),
        slow("Tyre Temp RL Outer", "C", surface_temp::<2, 2>),
        slow("Tyre Temp RR Inner", "C", surface_temp::<3, 0>),
        slow("Tyre Temp RR Middle", "C", surface_temp::<3, 1>),
        slow("Tyre Temp RR Outer", "C", surface_temp::<3, 2>),
        slow("Tyre Core Temp FL", "C", core_temp::<0>),
        slow("Tyre Core Temp FR", "C", core_temp::<1>),
        slow("Tyre Core Temp RL", "C", core_temp::<2>),
        slow("Tyre Core Temp RR", "C", core_temp::<3>),
        slow("Tyre Pressure FL", "kPa", pressure::<0>),
        slow("Tyre Pressure FR", "kPa", pressure::<1>),
        slow("Tyre Pressure RL", "kPa", pressure::<2>),
        slow("Tyre Pressure RR", "kPa", pressure::<3>),
        slow("Brake Temp FL", "C", brake_temp::<0>),
        slow("Brake Temp FR", "C", brake_temp::<1>),
        slow("Brake Temp RL", "C", brake_temp::<2>),
        slow("Brake Temp RR", "C", brake_temp::<3>),
        slow("Tyre Wear FL", "%", wear::<0>),
        slow("Tyre Wear FR", "%", wear::<1>),
        slow("Tyre Wear RL", "%", wear::<2>),
        slow("Tyre Wear RR", "%", wear::<3>),
        slow("Fuel", "kg", |f, _| f.hud.fuel_kg),
        slow("Battery Energy", "kJ", |f, _| f.hud.ers_energy_j / 1000.0),
        slow("Coolant Temp", "C", |f, _| f.hud.coolant_temp_c),
        slow("Air Temp", "C", |f, _| f.hud.ambient_temp_c),
        slow("Track Temp", "C", |f, _| f.hud.track_temp_c),
        slow("Water Depth", "mm", |f, _| f.hud.water_depth_mm),
        slow("Damage", "%", |f, _| f.hud.damage_overall * 100.0),
    ]);
    d
}

/// The steering force channel: one sample per simulation step.
pub const FORCE_CHANNEL: &str = "Steering Force";

/// One rate's channels on a fixed grid of `period` steps from the stint's start: each bin the mean (or last) of the
/// frames in it, a bin no frame fell in the straight line between the frames either side (or the last, held).
struct Grid {
    period: u32,
    mixes: Vec<Mix>,
    data: Vec<Vec<f32>>,
    /// The bin being filled: its index, the sums and how many frames
    open: Option<(u64, Vec<f64>, u32, Vec<f32>)>,
    /// The last frame: its step (from the stint's start) and values
    last: Option<(u32, Vec<f32>)>,
}

impl Grid {
    fn new(period: u32, mixes: Vec<Mix>) -> Self {
        let n = mixes.len();
        Self { period, mixes, data: vec![Vec::new(); n], open: None, last: None }
    }

    fn bins(&self) -> u64 {
        self.data.first().map_or(0, |d| d.len() as u64)
    }

    /// A frame's values at `rel` steps from the stint's start (never before the last frame's).
    fn push(&mut self, rel: u32, values: &[f32]) {
        let bin = u64::from(rel / self.period);
        if let Some((b, sums, n, lasts)) = &mut self.open {
            if *b == bin {
                for (k, v) in values.iter().enumerate() {
                    sums[k] += f64::from(*v);
                    lasts[k] = *v;
                }
                *n += 1;
                self.last = Some((rel, values.to_vec()));
                return;
            }
        }
        self.close();
        // Bins no frame fell in, up to this one
        let from = self.bins();
        if bin > from {
            let period = f64::from(self.period);
            let center = |k: u64| -> f64 { (k as f64 + 0.5) * period };
            for k in from..bin {
                let row: Vec<f32> = match &self.last {
                    Some((t0, v0)) => values
                        .iter()
                        .enumerate()
                        .map(|(i, v1)| {
                            if self.mixes[i] == Mix::Last || rel <= *t0 {
                                return v0[i];
                            }
                            let a = ((center(k) - f64::from(*t0)) / f64::from(rel - *t0)).clamp(0.0, 1.0);
                            #[allow(clippy::cast_possible_truncation)]
                            let v = (f64::from(v0[i]) + (f64::from(*v1) - f64::from(v0[i])) * a) as f32;
                            v
                        })
                        .collect(),
                    None => values.to_vec(),
                };
                for (i, v) in row.into_iter().enumerate() {
                    self.data[i].push(v);
                }
            }
        }
        self.open = Some((bin, values.iter().map(|v| f64::from(*v)).collect(), 1, values.to_vec()));
        self.last = Some((rel, values.to_vec()));
    }

    /// The open bin written.
    fn close(&mut self) {
        if let Some((_, sums, n, lasts)) = self.open.take() {
            for (i, d) in self.data.iter_mut().enumerate() {
                #[allow(clippy::cast_possible_truncation)]
                d.push(if self.mixes[i] == Mix::Mean { (sums[i] / f64::from(n)) as f32 } else { lasts[i] });
            }
        }
    }

    /// Back to `rel` steps from the start: bins from there on are dropped.
    fn rewind(&mut self, rel: u32) {
        self.open = None;
        #[allow(clippy::cast_possible_truncation)]
        let keep = (rel / self.period) as usize;
        for d in &mut self.data {
            d.truncate(keep);
        }
        let kept = self.bins();
        self.last = (kept > 0).then(|| {
            #[allow(clippy::cast_possible_truncation)]
            let at = (kept as u32 - 1) * self.period + self.period / 2;
            (at, self.data.iter().map(|d| d[d.len() - 1]).collect())
        });
    }
}

/// The lap clock's crossings in a stint.
#[derive(Debug, Default)]
struct Laps {
    /// Crossings, in steps (fractional) from the stint's start
    beacons: Vec<f64>,
    /// The lap ending at each crossing: its time (s) and whether it was invalid; `None` for the clock starting
    laps: Vec<Option<(f64, bool)>>,
    /// The last frame's lap count, current lap time (ms) and first two sector times (ms)
    prev: Option<(u16, f64, [f32; 2])>,
    sector: u8,
    /// The lap under way was made invalid
    invalid: bool,
}

impl Laps {
    fn observe(&mut self, rel: u32, h: &HudFrame) {
        let now = f64::from(rel);
        let ms_to_steps = |ms: f64| ms * f64::from(STEP_HZ) / 1000.0;
        let lap_invalid = h.flag_bits & hud_flag::LAP_INVALID != 0;
        if let Some((count, cur_ms, sectors)) = self.prev {
            let crossing = if h.lap_count > count {
                Some(Some((h.last_lap_ms / 1000.0, self.invalid)))
            } else if cur_ms <= 0.0 && h.current_lap_ms > 0.0 {
                Some(None)
            } else {
                None
            };
            if let Some(lap) = crossing {
                let at = now - ms_to_steps(h.current_lap_ms.max(0.0));
                if at >= MIN_FIRST_BEACON_TICKS && self.beacons.last().is_none_or(|b| at > *b) {
                    self.beacons.push(at);
                    self.laps.push(lap);
                }
                self.sector = 1;
                self.invalid = false;
            }
            if self.sector > 0 {
                if h.sector_times_ms[0] > 0.0 && h.sector_times_ms[0] != sectors[0] {
                    self.sector = 2;
                }
                if h.sector_times_ms[1] > 0.0 && h.sector_times_ms[1] != sectors[1] {
                    self.sector = 3;
                }
            }
        }
        self.invalid |= lap_invalid;
        self.prev = Some((h.lap_count, h.current_lap_ms, [h.sector_times_ms[0], h.sector_times_ms[1]]));
    }

    fn rewind(&mut self, rel: u32) {
        let keep = self.beacons.iter().take_while(|b| **b < f64::from(rel)).count();
        self.beacons.truncate(keep);
        self.laps.truncate(keep);
        self.prev = None;
    }

    /// The fastest timed lap: its number as MoTeC i2 counts laps (the first segment is lap 1) and its time; valid laps
    /// first.
    fn fastest(&self) -> Option<(usize, f64)> {
        let timed = || self.laps.iter().enumerate().filter_map(|(i, l)| l.map(|(t, bad)| (i + 1, t, bad))).filter(|(_, t, _)| *t > 0.0);
        let best = |valid_only: bool| timed().filter(|(_, _, bad)| !valid_only || !bad).min_by(|a, b| a.1.total_cmp(&b.1)).map(|(n, t, _)| (n, t));
        best(true).or_else(|| best(false))
    }
}

/// One stint being logged.
struct Stint {
    start_tick: u32,
    last_tick: u32,
    started: SystemTime,
    drive: DriveInfo,
    from_pits: bool,
    fast: Grid,
    slow: Grid,
    force: Vec<f32>,
    laps: Laps,
    top_speed: f32,
    stopped_in_pits_since: Option<u32>,
    defs: Vec<Def>,
}

impl Stint {
    fn start(frame: &Frame, drive: DriveInfo, started: SystemTime) -> Self {
        let defs = defs();
        let mixes = |r: Rate| defs.iter().filter(|d| d.rate == r).map(|d| d.mix).collect::<Vec<_>>();
        let (fast, slow) = (Grid::new(FAST_TICKS, mixes(Rate::Fast)), Grid::new(SLOW_TICKS, mixes(Rate::Slow)));
        Self {
            start_tick: frame.tick,
            last_tick: frame.tick,
            started,
            drive,
            from_pits: frame.in_pit_lane(),
            fast,
            slow,
            force: Vec::new(),
            laps: Laps::default(),
            top_speed: 0.0,
            stopped_in_pits_since: None,
            defs,
        }
    }

    fn push(&mut self, f: &Frame) {
        let rel = f.tick - self.start_tick;
        self.laps.observe(rel, &f.hud);
        let d = Derived { sector: f32::from(self.laps.sector) };
        let values = |r: Rate| self.defs.iter().filter(|x| x.rate == r).map(|x| (x.get)(f, d)).collect::<Vec<f32>>();
        let (fv, sv) = (values(Rate::Fast), values(Rate::Slow));
        self.fast.push(rel, &fv);
        self.slow.push(rel, &sv);
        // The force samples: steps tick-n+1 ..= tick, the stint's from its start step; a gap held at the last value
        let n = f.ffb.len() as u32;
        if n > 0 {
            let first = i64::from(rel) - i64::from(n) + 1;
            let skip = usize::try_from((-first).max(0)).unwrap_or(0).min(f.ffb.len());
            let at = usize::try_from(first.max(0)).unwrap_or(0);
            if at > self.force.len() {
                let hold = self.force.last().copied().unwrap_or(0.0);
                self.force.resize(at, hold);
            }
            self.force.truncate(at);
            self.force.extend(f.ffb[skip..].iter().map(|v| v * 100.0));
        }
        self.top_speed = self.top_speed.max(f.hud.speed_kmh);
        self.last_tick = f.tick;
    }

    /// Back to step `tick` (a flashback), which is after the stint's start.
    fn rewind(&mut self, tick: u32) {
        let rel = tick - self.start_tick;
        self.fast.rewind(rel);
        self.slow.rewind(rel);
        self.force.truncate(rel as usize + 1);
        self.laps.rewind(rel);
        self.last_tick = tick;
        self.stopped_in_pits_since = None;
    }

    fn kept(&self, rules: &StintRules) -> bool {
        self.last_tick - self.start_tick >= rules.min_ticks && self.top_speed >= rules.min_top_speed_kmh
    }

    /// The `.ld` and `.ldx` files, and the file name's stem.
    fn files(mut self, in_pits: bool) -> (String, Vec<u8>, String) {
        self.fast.close();
        self.slow.close();
        let (mut fast, mut slow) = (self.fast.data.into_iter(), self.slow.data.into_iter());
        let mut channels: Vec<LdChannel> = Vec::with_capacity(self.defs.len() + 1);
        for d in &self.defs {
            let (data, rate_hz) = match d.rate {
                Rate::Fast => (fast.next().unwrap_or_default(), FAST_HZ),
                Rate::Slow => (slow.next().unwrap_or_default(), SLOW_HZ),
            };
            channels.push(LdChannel { name: d.name.to_owned(), unit: d.unit.to_owned(), rate_hz, data });
        }
        channels.push(LdChannel { name: FORCE_CHANNEL.to_owned(), unit: "%".to_owned(), rate_hz: 500, data: self.force });

        let offset_s = i64::from(self.drive.utc_offset_min.unwrap_or(0)) * 60;
        let secs = self.started.duration_since(UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(0)) + offset_s;
        let (y, mo, da, h, mi, s) = civil(secs);
        let laps_total = self.laps.beacons.len() + 1;
        let mut details: Vec<(String, String)> = vec![("Total Laps".to_owned(), laps_total.to_string())];
        if let Some((n, t)) = self.laps.fastest() {
            details.push(("Fastest Time".to_owned(), motec::lap_time_text(t)));
            details.push(("Fastest Lap".to_owned(), n.to_string()));
        }
        if self.from_pits {
            details.push(("Out Lap".to_owned(), "1".to_owned()));
        }
        if in_pits {
            details.push(("In Lap".to_owned(), laps_total.to_string()));
        }
        for (id, v) in [("Venue", &self.drive.circuit), ("Vehicle", &self.drive.car), ("Session", &self.drive.session)] {
            if !v.is_empty() {
                details.push((id.to_owned(), v.clone()));
            }
        }
        if let Some(d) = &self.drive.driver {
            details.push(("Driver".to_owned(), d.clone()));
        }
        let beacons: Vec<f64> = self.laps.beacons.iter().map(|b| b * 1_000_000.0 / f64::from(STEP_HZ)).collect();
        let duration_s = f64::from(self.last_tick - self.start_tick) / f64::from(STEP_HZ);
        let info = LdInfo {
            driver: self.drive.driver.clone().unwrap_or_default(),
            vehicle: self.drive.car.clone(),
            venue: self.drive.circuit.clone(),
            event: "LibreCorsa".to_owned(),
            session: self.drive.session.clone(),
            comment: format!(
                "LibreCorsa desktop app {}. Channels at {FAST_HZ} Hz from the simulation's frames (a mean where several fall in 10 ms, a straight line between them where none does), temperatures, pressures and fuel at {SLOW_HZ} Hz, the steering force at 500 Hz (every simulation step).",
                crate::RELEASE_VERSION
            ),
            short_comment: format!("{} laps, {:.0} s", self.laps.beacons.len(), duration_s),
            date: format!("{da:02}/{mo:02}/{y:04}"),
            time: format!("{h:02}:{mi:02}:{s:02}"),
            vehicle_type: "Car".to_owned(),
            vehicle_comment: String::new(),
        };
        // A name with a slash ("488 GT3/GTE") would otherwise lose all before it, the date too, as the folder cleans it
        let name = |s: &str| if s.is_empty() { None } else { Some(s.replace(['/', '\\'], "-")) };
        let label = [name(&self.drive.circuit), name(&self.drive.car)].into_iter().flatten().collect::<Vec<_>>().join(" - ");
        let stem = format!("{y:04}-{mo:02}-{da:02} {h:02}-{mi:02}-{s:02}{}{label}", if label.is_empty() { "" } else { " " });
        (stem, motec::ld_bytes(&info, &channels), motec::ldx_text(&beacons, &details))
    }
}

/// Days since 1970 to a civil date (Howard Hinnant's `civil_from_days`), with the time of day: (year, month, day, hour,
/// minute, second) for `secs` seconds since 1970.
fn civil(secs: i64) -> (i64, u32, u32, u32, u32, u32) {
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let parts = (m as u32, d as u32, (rem / 3600) as u32, (rem % 3600 / 60) as u32, (rem % 60) as u32);
    (y, parts.0, parts.1, parts.2, parts.3, parts.4)
}

/// Writes `ld` and `ldx` as a new pair in the Telemetry folder, both under one free stem near `stem`.
///
/// # Errors
/// The folder's or the disk's.
pub fn save_pair(folders: &UserFolders, stem: &str, ld: &[u8], ldx: &[u8]) -> Result<PathBuf, SaveError> {
    if (ld.len() + ldx.len()) as u64 > PlayerFolder::Telemetry.max_bytes() {
        return Err(SaveError::TooBig);
    }
    const T: PlayerFolder = PlayerFolder::Telemetry;
    let dir = folders.ensure(T)?;
    let taken = |name: &str| fs::symlink_metadata(dir.join(name)).is_ok();
    for n in 1..=100 {
        let base = if n == 1 { stem.to_owned() } else { format!("{stem} ({n})") };
        let (Some(ld_name), Some(ldx_name)) = (clean_file_name(T, &format!("{base}.ld")), clean_file_name(T, &format!("{base}.ldx"))) else {
            return Err(SaveError::BadName);
        };
        // A stem neither file of the pair has yet (a lone `.ld` or `.ldx` of a name is never paired with another)
        if taken(&ld_name) || taken(&ldx_name) {
            continue;
        }
        let ld_file = folders.create_new(T, &ld_name)?;
        let ldx_file = match folders.create_new(T, &ldx_name) {
            Ok(f) => f,
            Err(e) => {
                drop(ld_file.file);
                let _ = fs::remove_file(&ld_file.path);
                return Err(e);
            }
        };
        if ld_file.name != ld_name || ldx_file.name != ldx_name {
            // Made meanwhile by something else: both go, and the next stem is tried
            for f in [ld_file, ldx_file] {
                drop(f.file);
                let _ = fs::remove_file(&f.path);
            }
            continue;
        }
        let (ld_path, ldx_path) = (ld_file.path.clone(), ldx_file.path.clone());
        let written = [(ld_file.file, ld), (ldx_file.file, ldx)].into_iter().try_for_each(|(mut f, b)| f.write_all(b).and_then(|()| f.sync_all()));
        if let Err(e) = written {
            let _ = fs::remove_file(&ld_path);
            let _ = fs::remove_file(&ldx_path);
            return Err(e.into());
        }
        return Ok(ld_path);
    }
    Err(SaveError::NoFreeName)
}

/// What the writer thread is told.
enum Msg {
    Frame(u64, Box<Frame>),
    /// The session's stint ends (the drive, the car or the track changed, or the session ended)
    End(u64),
    /// The choice or the drive changed
    Wake,
    /// Every stint ends now; the files written are answered
    Flush(Sender<Vec<PathBuf>>),
}

/// What the API and the writer share.
#[derive(Debug, Default)]
struct Shared {
    prefs: TelemetryPrefs,
    /// While the page says a drive runs
    drive: Option<DriveInfo>,
    /// The files written this run, newest last (at most 50)
    saved: Vec<PathBuf>,
    recording: bool,
}

type LogFn = Arc<dyn Fn(&str) + Send + Sync>;

/// The export, shared by the sidecar's sessions, the API and `main`.
pub struct TelemetryLog {
    cfg: PathBuf,
    folders: Arc<UserFolders>,
    shared: Arc<Mutex<Shared>>,
    /// On, and a drive runs: the sessions' frames are wanted
    gate: Arc<AtomicBool>,
    tx: Mutex<Option<Sender<Msg>>>,
    thread: Mutex<Option<JoinHandle<()>>>,
    next_session: AtomicU64,
}

impl std::fmt::Debug for TelemetryLog {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TelemetryLog").field("cfg", &self.cfg).finish_non_exhaustive()
    }
}

fn lock(m: &Mutex<Shared>) -> MutexGuard<'_, Shared> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl TelemetryLog {
    /// The export with the choice in `cfg` (read now: the note says what was wrong with it), saving in `folders`, its
    /// writer thread started.
    ///
    /// # Errors
    /// When the OS refuses the thread.
    pub fn start(cfg: &Path, folders: Arc<UserFolders>, rules: StintRules, log: impl Fn(&str) + Send + Sync + 'static) -> io::Result<(Arc<Self>, Option<String>)> {
        let (prefs, note) = read_prefs(cfg);
        let shared = Arc::new(Mutex::new(Shared { prefs, ..Shared::default() }));
        let (tx, rx) = channel::<Msg>();
        let writer = Writer { shared: Arc::clone(&shared), folders: Arc::clone(&folders), rules, sessions: BTreeMap::new(), owner: None, log: Arc::new(log) };
        let thread = std::thread::Builder::new().name("lc-telemetry".to_owned()).spawn(move || writer.run(&rx))?;
        let t = Arc::new(Self {
            cfg: cfg.to_path_buf(),
            folders,
            shared,
            gate: Arc::new(AtomicBool::new(false)),
            tx: Mutex::new(Some(tx)),
            thread: Mutex::new(Some(thread)),
            next_session: AtomicU64::new(1),
        });
        Ok((t, note))
    }

    fn send(&self, m: Msg) -> bool {
        self.tx.lock().unwrap_or_else(PoisonError::into_inner).as_ref().is_some_and(|tx| tx.send(m).is_ok())
    }

    fn regate(&self, s: &Shared) {
        self.gate.store(s.prefs.enabled && s.drive.is_some(), Ordering::SeqCst);
    }

    /// A tap for one sidecar session.
    #[must_use]
    pub fn tap(self: &Arc<Self>) -> Tap {
        Tap { log: Arc::clone(self), session: self.next_session.fetch_add(1, Ordering::SeqCst), sent: false }
    }

    /// The choice now.
    #[must_use]
    pub fn prefs(&self) -> TelemetryPrefs {
        lock(&self.shared).prefs
    }

    /// Makes `change` and saves it.
    ///
    /// # Errors
    /// `(500, code, message)` when it can't be saved.
    pub fn update(&self, change: TelemetryChange) -> Result<(), (u16, &'static str, String)> {
        let mut s = lock(&self.shared);
        if let Some(on) = change.enabled {
            if on != s.prefs.enabled {
                let next = TelemetryPrefs { enabled: on };
                write_prefs(&self.cfg, &next).map_err(|e| (500, "write", format!("Couldn't save {}: {e}", prefs_path(&self.cfg).display())))?;
                s.prefs = next;
            }
        }
        self.regate(&s);
        drop(s);
        self.send(Msg::Wake);
        Ok(())
    }

    /// What the page says about the drive: one runs (with its names), or none does.
    pub fn set_drive(&self, drive: DriveInfo) {
        let mut s = lock(&self.shared);
        s.drive = drive.driving.then_some(drive);
        self.regate(&s);
        drop(s);
        self.send(Msg::Wake);
    }

    /// What `GET /__launcher/telemetry` answers: the choice, the folder, whether a stint is being logged and the last
    /// file saved.
    #[must_use]
    pub fn info(&self) -> Value {
        let s = lock(&self.shared);
        json!({
            "prefs": s.prefs,
            "dir": self.folders.dir(PlayerFolder::Telemetry),
            "recording": s.recording,
            "last": s.saved.last().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned()),
        })
    }

    /// The files written this run, oldest first.
    #[must_use]
    pub fn saved(&self) -> Vec<PathBuf> {
        lock(&self.shared).saved.clone()
    }

    /// Ends every stint now and waits (at most `wait`) until they are written; the files written.
    #[must_use]
    pub fn flush(&self, wait: Duration) -> Vec<PathBuf> {
        let (tx, rx) = channel();
        if !self.send(Msg::Flush(tx)) {
            return Vec::new();
        }
        rx.recv_timeout(wait).unwrap_or_default()
    }

    /// As the launcher quits: every stint written (waiting at most `wait`), and the writer stopped.
    pub fn shutdown(&self, wait: Duration) -> Vec<PathBuf> {
        let written = self.flush(wait);
        self.gate.store(false, Ordering::SeqCst);
        drop(self.tx.lock().unwrap_or_else(PoisonError::into_inner).take());
        if let Some(t) = self.thread.lock().unwrap_or_else(PoisonError::into_inner).take() {
            // Idle once flushed: its queue ends with the sender
            let _ = t.join();
        }
        written
    }
}

/// One sidecar session's tap: what it hands the writer after each advance.
pub struct Tap {
    log: Arc<TelemetryLog>,
    session: u64,
    /// Frames were sent since the last end
    sent: bool,
}

impl std::fmt::Debug for Tap {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Tap").field("session", &self.session).finish_non_exhaustive()
    }
}

impl Tap {
    /// After an advance that ended on step `tick` with force samples `ffb`: the frame, when a drive is logged.
    /// `radii` is asked only then.
    pub fn frame(&mut self, image: &[u8], tick: u32, ffb: &[f32], radii: impl FnOnce() -> Option<[f64; 2]>) {
        if !self.log.gate.load(Ordering::Relaxed) {
            return;
        }
        if let Some(f) = Frame::from_image(image, tick, ffb, radii()) {
            self.sent = self.log.send(Msg::Frame(self.session, Box::new(f)));
        }
    }

    /// The session's stint (if any) ends: the car or the track changed, or the session ends.
    pub fn end(&mut self) {
        if self.sent {
            self.sent = false;
            self.log.send(Msg::End(self.session));
        }
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        self.end();
    }
}

/// The writer thread's state.
struct Writer {
    shared: Arc<Mutex<Shared>>,
    folders: Arc<UserFolders>,
    rules: StintRules,
    sessions: BTreeMap<u64, Stint>,
    /// The session whose stint is logged: one at a time
    owner: Option<u64>,
    log: LogFn,
}

impl Writer {
    fn run(mut self, rx: &Receiver<Msg>) {
        while let Ok(m) = rx.recv() {
            match m {
                Msg::Frame(session, f) => self.frame(session, &f),
                Msg::End(session) => {
                    self.end(session, false);
                }
                Msg::Wake => {
                    if self.drive().is_none() {
                        self.end_all();
                    }
                }
                Msg::Flush(reply) => {
                    let _ = reply.send(self.end_all());
                }
            }
        }
        self.end_all();
    }

    /// The drive, while one runs and logging is on.
    fn drive(&self) -> Option<DriveInfo> {
        let s = lock(&self.shared);
        if s.prefs.enabled { s.drive.clone() } else { None }
    }

    fn frame(&mut self, session: u64, f: &Frame) {
        let Some(drive) = self.drive() else {
            self.end_all();
            return;
        };
        if self.owner.is_some_and(|o| o != session) {
            return;
        }
        if let Some((start, last)) = self.sessions.get(&session).map(|s| (s.start_tick, s.last_tick)) {
            if f.tick < last && f.tick <= start {
                // Back to before it started: nothing of it happened
                self.sessions.remove(&session);
                self.owner = None;
                self.set_recording(false);
            } else if f.tick < last {
                if let Some(s) = self.sessions.get_mut(&session) {
                    s.rewind(f.tick);
                }
            }
        }
        let max_ticks = self.rules.max_ticks;
        if let Some(stint) = self.sessions.get_mut(&session) {
            stint.push(f);
            let stopped_in_pits = f.in_pit_lane() && f.hud.speed_kmh < STOPPED_KMH;
            let since = if stopped_in_pits { Some(stint.stopped_in_pits_since.unwrap_or(f.tick)) } else { None };
            stint.stopped_in_pits_since = since;
            let (in_pits, too_long) = (since.is_some_and(|t| f.tick - t >= PIT_STOP_TICKS), f.tick - stint.start_tick >= max_ticks);
            if in_pits {
                self.end(session, true);
            } else if too_long {
                self.end(session, false);
                self.begin(session, f, drive);
            }
            return;
        }
        if f.hud.speed_kmh > START_SPEED_KMH {
            self.begin(session, f, drive);
        }
    }

    fn begin(&mut self, session: u64, f: &Frame, drive: DriveInfo) {
        let mut stint = Stint::start(f, drive, SystemTime::now());
        stint.push(f);
        self.sessions.insert(session, stint);
        self.owner = Some(session);
        self.set_recording(true);
    }

    fn set_recording(&self, on: bool) {
        lock(&self.shared).recording = on;
    }

    /// The session's stint ends, and is written if it is one.
    fn end(&mut self, session: u64, in_pits: bool) -> Option<PathBuf> {
        let stint = self.sessions.remove(&session)?;
        if self.owner == Some(session) {
            self.owner = None;
            self.set_recording(false);
        }
        if !stint.kept(&self.rules) {
            return None;
        }
        let (stem, ld, ldx) = stint.files(in_pits);
        match save_pair(&self.folders, &stem, &ld, ldx.as_bytes()) {
            Ok(path) => {
                (self.log)(&format!("telemetry: saved {}", path.display()));
                let mut s = lock(&self.shared);
                s.saved.push(path.clone());
                if s.saved.len() > 50 {
                    s.saved.remove(0);
                }
                Some(path)
            }
            Err(e) => {
                (self.log)(&format!("telemetry: couldn't save {stem}.ld: {e}"));
                None
            }
        }
    }

    fn end_all(&mut self) -> Vec<PathBuf> {
        let ids: Vec<u64> = self.sessions.keys().copied().collect();
        ids.into_iter().filter_map(|s| self.end(s, false)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-telemetry-{tag}-{}", crate::random_hex(6)));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn frame(tick: u32, speed: f32) -> Frame {
        let mut hud = HudFrame::zeroed();
        hud.speed_kmh = speed;
        hud.rpm = 5000.0;
        hud.wheel_rpm = [600.0; 4];
        let mut pose = CarPoseFrame::zeroed();
        pose.flags = pose_flag::VALID;
        Frame { tick, hud, pose, status: CarStatusEntry::zeroed(), radii_m: Some([0.33, 0.34]), ffb: Vec::new() }
    }

    fn writer(dir: &Path, rules: StintRules) -> (Writer, Arc<Mutex<Shared>>) {
        let shared = Arc::new(Mutex::new(Shared::default()));
        lock(&shared).drive = Some(DriveInfo { driving: true, car: "LC-GT3".into(), circuit: "Test Ring".into(), session: "Practice".into(), driver: None, utc_offset_min: Some(60) });
        let folders = Arc::new(UserFolders::new(dir, None));
        (Writer { shared: Arc::clone(&shared), folders, rules, sessions: BTreeMap::new(), owner: None, log: Arc::new(|_| {}) }, shared)
    }

    fn rules() -> StintRules {
        StintRules { min_ticks: 100, min_top_speed_kmh: 10.0, max_ticks: u32::MAX }
    }

    #[test]
    fn the_grid_means_bins_and_draws_lines_through_empty_ones() {
        let mut g = Grid::new(5, vec![Mix::Mean, Mix::Last]);
        // Two frames in bin 0 (steps 0..5), none in bins 1 and 2, one in bin 3
        g.push(0, &[0.0, 1.0]);
        g.push(4, &[10.0, 2.0]);
        g.push(19, &[25.0, 3.0]);
        g.close();
        assert_eq!(g.data[0].len(), 4);
        assert!((g.data[0][0] - 5.0).abs() < 1e-6, "the mean of 0 and 10");
        // Bin 1's centre is step 7.5: 3.5 of the 15 steps from 4 to 19, so 10 + 15 × 3.5 / 15
        assert!((g.data[0][1] - 13.5).abs() < 1e-5, "{}", g.data[0][1]);
        assert!((g.data[0][2] - 18.5).abs() < 1e-5, "{}", g.data[0][2]);
        assert!((g.data[0][3] - 25.0).abs() < 1e-6);
        assert_eq!(g.data[1], vec![2.0, 2.0, 2.0, 3.0], "a gear is held, never drawn through");
        // A flashback to step 10 keeps bins 0 and 1
        g.rewind(10);
        assert_eq!(g.data[0].len(), 2);
        g.push(10, &[1.0, 4.0]);
        g.close();
        assert_eq!(g.data[0].len(), 3);
        assert_eq!(g.data[1][2], 4.0);
    }

    #[test]
    fn laps_come_from_the_lap_clock() {
        let mut laps = Laps::default();
        let mut h = HudFrame::zeroed();
        // The out lap: the clock doesn't time until the line
        laps.observe(0, &h);
        laps.observe(1000, &h);
        // Crossed at step 990: the clock reads 20 ms at step 1000
        h.current_lap_ms = 20.0;
        laps.observe(1000, &h);
        assert_eq!(laps.beacons, vec![990.0]);
        assert_eq!(laps.laps, vec![None]);
        assert_eq!(laps.sector, 1);
        h.current_lap_ms = 9000.0;
        h.sector_times_ms[0] = 8000.0;
        laps.observe(5500, &h);
        assert_eq!(laps.sector, 2);
        h.flag_bits = hud_flag::LAP_INVALID;
        laps.observe(6000, &h);
        // The lap ends 30 s after it started (step 990 + 15000 = 15990): the clock reads 10 ms at step 15995
        h.lap_count = 1;
        h.last_lap_ms = 30_000.0;
        h.current_lap_ms = 10.0;
        h.flag_bits = 0;
        laps.observe(15_995, &h);
        assert_eq!(laps.beacons, vec![990.0, 15_990.0]);
        assert_eq!(laps.laps[1], Some((30.0, true)), "made invalid during the lap");
        assert_eq!(laps.sector, 1);
        // Gaps between beacons are the lap times
        assert!(((laps.beacons[1] - laps.beacons[0]) / 500.0 - 30.0).abs() < 1e-9);
        h.lap_count = 2;
        h.last_lap_ms = 31_000.0;
        h.current_lap_ms = 4.0;
        laps.observe(31_492, &h);
        assert_eq!(laps.fastest(), Some((3, 31.0)), "the valid lap first, numbered as i2 counts laps");
        laps.rewind(16_000);
        assert_eq!(laps.beacons.len(), 2);
    }

    #[test]
    fn a_stint_starts_when_the_car_moves_and_ends_standing_in_the_pit_lane() {
        let dir = temp("pits");
        let (mut w, shared) = writer(&dir, rules());
        for t in 0..20 {
            w.frame(1, &frame(t * 8, 0.0));
        }
        assert!(w.sessions.is_empty(), "standing still: no stint");
        let mut tick = 200;
        for _ in 0..200 {
            let mut f = frame(tick, 120.0);
            f.ffb = vec![0.5; 8];
            w.frame(1, &f);
            tick += 8;
        }
        assert!(lock(&shared).recording);
        // Into the pit lane and stopped: after 3 s the stint ends, written with its in lap
        let mut f = frame(tick, 1.0);
        f.pose.flags |= pose_flag::IN_PIT;
        for _ in 0..(PIT_STOP_TICKS / 8 + 2) {
            f.tick = tick;
            w.frame(1, &f);
            tick += 8;
        }
        assert!(w.sessions.is_empty());
        let saved = lock(&shared).saved.clone();
        assert_eq!(saved.len(), 1);
        let name = saved[0].file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.ends_with(" Test Ring - LC-GT3.ld"), "{name}");
        let ldx = fs::read_to_string(saved[0].with_extension("ldx")).unwrap();
        assert!(ldx.contains("<String Id=\"In Lap\" Value=\"1\"/>"), "{ldx}");
        assert!(!ldx.contains("Out Lap"), "it started on track");
        let ld = fs::read(&saved[0]).unwrap();
        // 100 Hz over (1600 + 1508) steps from step 200: about 622 samples
        let count = u32::from_le_bytes(ld[motec::META_AT + motec::channel::COUNT..][..4].try_into().unwrap());
        assert!((600..640).contains(&count), "{count}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn short_or_slow_stints_are_dropped_and_a_flashback_rewinds() {
        let dir = temp("short");
        let (mut w, shared) = writer(&dir, StintRules { min_ticks: 1000, ..rules() });
        for t in 0..10 {
            w.frame(1, &frame(t * 10, 50.0));
        }
        w.end(1, false);
        assert!(lock(&shared).saved.is_empty(), "under 2 s: dropped");
        for t in 0..300 {
            w.frame(2, &frame(t * 10, 50.0));
        }
        assert_eq!(w.sessions[&2].fast.bins(), 598);
        // A flashback to step 1500, then on again
        w.frame(2, &frame(1500, 50.0));
        assert_eq!(w.sessions[&2].fast.bins(), 300);
        assert_eq!(w.sessions[&2].last_tick, 1500);
        // Another session waits while this one is logged
        w.frame(3, &frame(1, 50.0));
        assert!(!w.sessions.contains_key(&3));
        // Back to before the stint started: it never happened
        w.frame(2, &frame(0, 50.0));
        assert!(!w.sessions.contains_key(&2) || w.sessions[&2].start_tick == 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn logging_stops_when_the_drive_ends_or_it_is_turned_off() {
        let dir = temp("off");
        let (mut w, shared) = writer(&dir, rules());
        for t in 0..100 {
            w.frame(1, &frame(t * 10, 80.0));
        }
        lock(&shared).prefs.enabled = false;
        w.frame(1, &frame(1000, 80.0));
        assert!(w.sessions.is_empty());
        assert_eq!(lock(&shared).saved.len(), 1, "what was logged while on is saved");
        lock(&shared).prefs.enabled = true;
        lock(&shared).drive = None;
        w.frame(1, &frame(1010, 80.0));
        assert!(w.sessions.is_empty(), "no drive: nothing logged");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn force_samples_follow_the_steps() {
        let dir = temp("force");
        let (mut w, _) = writer(&dir, rules());
        let mut f = frame(100, 50.0);
        f.ffb = vec![0.1, 0.2, 0.3];
        w.frame(1, &f);
        let mut f = frame(104, 50.0);
        f.ffb = vec![0.4, 0.5, 0.6, 0.7];
        w.frame(1, &f);
        // A step request larger than the ring: a gap, held
        let mut f = frame(110, 50.0);
        f.ffb = vec![0.9];
        w.frame(1, &f);
        let force: Vec<i32> = w.sessions[&1].force.iter().map(|v| v.round() as i32).collect();
        assert_eq!(force, vec![30, 40, 50, 60, 70, 70, 70, 70, 70, 70, 90]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_pair_shares_a_stem() {
        let dir = temp("pair");
        let folders = UserFolders::new(&dir, None);
        let t = dir.join("Telemetry");
        fs::create_dir_all(&t).unwrap();
        // A lone .ldx of the first name, and a lone .ld of the second
        fs::write(t.join("run.ldx"), "x").unwrap();
        fs::write(t.join("run (2).ld"), "x").unwrap();
        let p = save_pair(&folders, "run", b"LD", b"LDX").unwrap();
        let stem = p.file_stem().unwrap().to_string_lossy().into_owned();
        assert_eq!(fs::read(&p).unwrap(), b"LD");
        assert_eq!(fs::read(t.join(format!("{stem}.ldx"))).unwrap(), b"LDX");
        assert_eq!(fs::read(t.join("run.ldx")).unwrap(), b"x", "nothing replaced");
        assert!(!t.join("run.ld").exists(), "the half pair was taken away");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn names_with_separators_keep_the_date() {
        let dir = temp("names");
        let (mut w, shared) = writer(&dir, rules());
        lock(&shared).drive = Some(DriveInfo { driving: true, car: "488 GT3/GTE".into(), circuit: "A: B\\C.".into(), ..DriveInfo::default() });
        for k in 0..400 {
            w.frame(1, &frame(k * 5, 120.0));
        }
        w.end_all();
        let saved = lock(&shared).saved.clone();
        assert_eq!(saved.len(), 1);
        let stem = saved[0].file_stem().unwrap().to_string_lossy().into_owned();
        assert!(stem.ends_with(" A- B-C. - 488 GT3-GTE"), "{stem}");
        assert!(stem.as_bytes()[..10].iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() }), "{stem}");
        assert!(saved[0].with_extension("ldx").is_file());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn dates_and_labels() {
        assert_eq!(civil(0), (1970, 1, 1, 0, 0, 0));
        assert_eq!(civil(1_798_380_202), (2026, 12, 27, 14, 3, 22));
        assert_eq!(civil(951_782_400), (2000, 2, 29, 0, 0, 0));
        let d = DriveInfo { driving: true, car: "A\ncar".into(), circuit: "x".repeat(100), session: String::new(), driver: Some("  ".into()), utc_offset_min: Some(180) };
        let d = d.checked().unwrap();
        assert_eq!(d.car, "A car");
        assert_eq!(d.circuit.chars().count(), MAX_LABEL_CHARS);
        assert_eq!(d.driver, None);
        assert!(DriveInfo { utc_offset_min: Some(15 * 60), ..DriveInfo::default() }.checked().is_err());
    }

    #[test]
    fn prefs_default_on_and_survive_a_bad_file() {
        let cfg = temp("prefs");
        assert_eq!(read_prefs(&cfg), (TelemetryPrefs { enabled: true }, None));
        write_prefs(&cfg, &TelemetryPrefs { enabled: false }).unwrap();
        assert!(!read_prefs(&cfg).0.enabled);
        fs::write(prefs_path(&cfg), "nope").unwrap();
        let (p, note) = read_prefs(&cfg);
        assert!(p.enabled && note.unwrap().contains("isn't readable"));
        let _ = fs::remove_dir_all(cfg);
    }

    #[test]
    fn channel_names_fit_and_are_unique() {
        let d = defs();
        let mut names: Vec<&str> = d.iter().map(|x| x.name).chain([FORCE_CHANNEL]).collect();
        assert!(names.iter().all(|n| n.len() < 32 && n.is_ascii()));
        assert!(d.iter().all(|x| x.unit.len() < 8));
        let n = names.len();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), n);
    }
}
