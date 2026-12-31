//! The 2026 energy rules each V4 car is driven under, set on its `VehiclePhysics` before every step (`ers_overtake`,
//! `ers_overtake_share`, `ers_boost`, `extra_recharge_j`, `ers_run_up_from_m`, `ers_safety_car`, `ers_out_lap`, the
//! standing start), from the session, race control and the driver's buttons. Only a car on the 2026 power-unit rules
//! (`ers2026`) on V4 has these rules; V3 stays as it was.
//!
//! | Rule | Article | Here | Reading |
//! |---|---|---|---|
//! | Overtake activated all the time outside a race ("Base − Overtake" curve) | B7.2.3 b i, C5.2.8 ii | [`EnergyRules::apply`] | exact |
//! | In a race: judged at the Detection Line (less than the Detection Gap behind another car), activated at the Activation Line, deactivated at the next when not earned | B7.2.3 c, B7.2.1 b vii–ix | [`EnergyRules::observe`], [`judge`] | exact; the gap is timed at the line to the step (2 ms) |
//! | Disabled at a race's start until the leader crosses the Detection Line | B7.2.2 b | by construction: no car is judged before the leader | exact |
//! | Disabled behind the safety car, in Low Grip, by the race director | B7.2.2 c–e | [`RaceControl`], the weather's `lowGrip` | exact (the caller's flags) |
//! | Used from the driver's press (a second press stops it), or by the Automatic Overtake on the overtaking stretches | B7.2.3 a | [`EnergyRules::apply`] | the game's: the Automatic Overtake uses 75 % of its extra power |
//! | +0.5 MJ recharge on a lap that starts with Overtake enabled and activated | C5.2.10 iii, B7.2.1 b v | [`EnergyRules::observe`] at the line | exact |
//! | The Boost: the driver's override button | C5.12.5, B7.2.1 g i | [`EnergyRules::apply`] | exact; in Low Grip it only holds the power (the physics) |
//! | No MGU-K below 50 km/h from a standing start from the grid | C5.2.12 | a race car put down at rest, [`EnergyRules::race_started`] | exact; the FIA's minimum-acceleration and anti-stall exceptions are not modelled |
//! | Only negative MGU-K torque while stationary on the grid | C5.2.19 | the standing start: nothing is deployed from rest | exact by construction (no harvest at rest either) |
//! | The lap ends at pit entry | C5.2.2 | [`RaceControl::pit_lane`]'s rising edge | exact (the caller's flag) |
//! | No recharge limit behind the safety car in Low Grip | C5.2.10 | [`RaceControl::safety_car`] onto `ers_safety_car` | exact |
//! | Out laps other than in a race: the out-lap recharge | C5.2.10, the event's sheet | from the spawn to the line | exact |
//! | A hot lap's run-up, to the line | — (the car's `runUp`) | [`EnergyRules::observe`] | the game's |
//!
//! An AI car spends its Overtake on the overtaking stretches and, from a skill above 0.965, the Boost on a straight's
//! exit while its store has charge to spare (its pace skill read as `(skill − 0.95) / 0.1`, as the driver reads it).
//! Told to attack by the page's racecraft ([`ErsIntent`]) it spends the Boost whatever its skill and from a lower
//! store; told to conserve, or on a low store, none, in a saving mode. A car not on these rules has its push button
//! and the same intent here too ([`EnergyRules::push`]).
//!
//! Where a car is on the lap is its place on the AI track; without one nothing is judged, no stretch is known and no
//! run-up starts (as for the circuit's zones).

use lc_sim::ers_2026::in_stretch;
use lc_sim::serde_json::{self, Value};
use lc_sim::straight_mode_zones::in_lap_window;
use lc_sim::PhysicsModel;
use lc_sim::config::PerformanceModeName;
use lc_sim::vehicle::{VehicleInputs, VehiclePhysics};

use crate::circuit::{CircuitRules, OvertakingRules};
use crate::js;

/// The Detection Gap where the circuit gives none (s, B7.2.1 b vii).
pub const DETECTION_GAP_S: f64 = 1.0;
/// Overtake's extra recharge where the circuit gives none (J, C5.2.10 iii).
pub const OVERTAKE_EXTRA_RECHARGE_J: f64 = 500_000.0;
/// The share of Overtake's extra power the Automatic Overtake uses (`AUTO_OVERTAKE_SHARE`).
pub const AUTO_OVERTAKE_SHARE: f64 = 0.75;
/// Below this a car is at rest for a standing start (m/s).
const AT_REST_MS: f64 = 0.5;

/// What race control tells one car beside whether it races: no call by default, the Automatic Overtake on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RaceControl {
    /// Overtake disabled by the race director: a yellow, the virtual safety car, a formation lap (B7.2.2 e).
    pub aids_locked: bool,
    /// The safety car is out: Overtake disabled (B7.2.2 c); in Low Grip, no recharge limit (C5.2.10).
    pub safety_car: bool,
    /// The car is in the pit lane: its lap ends at the entry (C5.2.2).
    pub pit_lane: bool,
    /// The player's Automatic Overtake setting.
    pub auto_overtake: bool,
    /// The page's verdict for a detection point crossed now (the gap, the laps done, a wet track's wait): Overtake is
    /// earned, and a DRS zone armed, by it. None, not sent (practice, time trial): the crate judges among its own cars,
    /// and a zone needs no earning.
    pub detection_ok: Option<bool>,
}

impl Default for RaceControl {
    fn default() -> Self {
        Self { aids_locked: false, safety_car: false, pit_lane: false, auto_overtake: true, detection_ok: None }
    }
}

impl RaceControl {
    /// `self` with the fields `json` carries (`{"aidsLocked"?, "safetyCar"?, "pitLane"?, "autoOvertake"?,
    /// "detectionOk"?}`, each a boolean). `detectionOk` may also be null: no verdict, so none sent before stands.
    ///
    /// # Errors
    /// Not a JSON object, a field that is not a boolean, or a field this does not know.
    pub fn patched(self, json: &str) -> Result<Self, String> {
        let v: Value = serde_json::from_str(json).map_err(|e| format!("race control: {e}"))?;
        let o = v.as_object().ok_or("race control: not an object")?;
        let mut r = self;
        for (k, x) in o {
            if k == "detectionOk" && x.is_null() {
                r.detection_ok = None;
                continue;
            }
            let b = x.as_bool().ok_or_else(|| format!("race control: {k} is not a boolean"))?;
            match k.as_str() {
                "aidsLocked" => r.aids_locked = b,
                "safetyCar" => r.safety_car = b,
                "pitLane" => r.pit_lane = b,
                "autoOvertake" => r.auto_overtake = b,
                "detectionOk" => r.detection_ok = Some(b),
                other => return Err(format!("race control: unknown field {other:?}")),
            }
        }
        Ok(r)
    }

    /// Overtake is enabled by race control (B7.2.2 c, e).
    #[must_use]
    pub const fn enabled(self) -> bool {
        !self.aids_locked && !self.safety_car
    }
}

/// The energy buttons held in the driver's last input frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EnergyButtons {
    /// Overtake: a press uses it, the next stops it.
    pub overtake: bool,
    /// The Boost, while held.
    pub manual_override: bool,
}

/// What the page's racecraft asks of an AI car's battery (the TS `AiErsIntent`): save it, its own usual use, or all of
/// it, to pass or to hold a place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErsIntent {
    Conserve,
    Balanced,
    Attack,
}

/// Under this share of its store an AI car told what to do with it saves it, until it is back over the second
/// (`chooseAiErsIntent`).
const LOW_STORE: f64 = 0.18;
const LOW_STORE_BACK: f64 = 0.28;
/// An attack spends the store down to this share of it (`aiErsIntent === 'attack' && soc > 0.2`).
const ATTACK_STORE: f64 = 0.2;

/// What one car's driver is, for its energy: an autonomous driver's `(speed cap m/s, skill, what the page asks)`, else
/// the player.
pub type AiDriver = Option<(f64, f64, Option<ErsIntent>)>;

/// One car's Overtake and Boost state.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EnergyRules {
    /// The overtaking aids the car races with.
    pub rules: OvertakingRules,
    /// Race control's calls on this car.
    pub control: RaceControl,
    /// Earned at the last Detection Line crossed.
    pub earned: bool,
    /// Activated: from the Activation Line after an earned detection.
    pub active: bool,
    /// Activation Lines crossed (with no Activation Line, Detection Lines).
    pub activations: u32,
    /// The driver's Overtake is in use.
    pub in_use: bool,
    seen_activations: u32,
    /// The buttons held now; the press of Overtake is found from the last step's.
    pub buttons: EnergyButtons,
    overtake_held: bool,
    /// An AI car's Boost on a straight's exit.
    pub boost_latched: bool,
    /// The Automatic Overtake is firing, as of the last [`Self::apply`]. For the HUD: nothing in the step reads it.
    pub auto_now: bool,
    /// The car's motor is asked for extra, as of the last [`Self::apply`]: the Boost or Overtake under the 2026 rules,
    /// else its push. For the HUD: nothing in the step reads it.
    pub motor_push: bool,
    /// An AI car told what to do with its battery saves a low one ([`LOW_STORE`]).
    saving: bool,
    /// The performance mode the button or the intent holds the car in, and its own, for after.
    held_mode: Option<PerformanceModeName>,
    own_mode: Option<PerformanceModeName>,
    /// Lap fraction at the last observation (NaN: none yet).
    prev_progress: f64,
    /// Distance along the road since the first observation (m, laps included).
    pub race_dist_m: f64,
    /// The last Detection Line crossing: the world's step and the road distance there.
    pub detection_at: Option<(u64, f64)>,
    /// Overtake was enabled and activated as this lap began: its extra recharge counts this lap (B7.2.1 b v).
    pub lap_extra: bool,
    run_up: RunUp,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum RunUp {
    None,
    /// To be taken where the car is first placed on the lap.
    Pending,
    From(f64),
}

impl Default for EnergyRules {
    fn default() -> Self {
        Self::new(OvertakingRules::None, RaceControl::default())
    }
}

/// The car runs the 2026 power-unit rules on V4: the only cars this module sets anything on.
fn governed(v: &VehiclePhysics) -> bool {
    v.model == PhysicsModel::V4 && v.ers2026.is_some()
}

impl EnergyRules {
    #[must_use]
    pub const fn new(rules: OvertakingRules, control: RaceControl) -> Self {
        Self {
            rules,
            control,
            earned: false,
            active: false,
            activations: 0,
            in_use: false,
            seen_activations: 0,
            buttons: EnergyButtons { overtake: false, manual_override: false },
            overtake_held: false,
            boost_latched: false,
            auto_now: false,
            motor_push: false,
            saving: false,
            held_mode: None,
            own_mode: None,
            prev_progress: f64::NAN,
            race_dist_m: 0.0,
            detection_at: None,
            lap_extra: false,
            run_up: RunUp::None,
        }
    }

    /// A car just put down (after its session is on it): moving, a hot lap's run-up to the line (the car's
    /// `runUp`); at rest in a race, a standing start from the grid (C5.2.12); and an out-lap to the line, which the
    /// physics counts only outside a race.
    pub fn at_spawn(rules: OvertakingRules, control: RaceControl, v: &mut VehiclePhysics, speed_ms: f64) -> Self {
        let mut e = Self::new(rules, control);
        if !governed(v) {
            return e;
        }
        if speed_ms > AT_REST_MS {
            if v.config.ers.run_up.is_some() {
                e.run_up = RunUp::Pending;
            }
        } else if v.in_race {
            v.arm_standing_start();
        }
        v.ers_out_lap = true;
        e
    }

    /// A race starts (`start_race`): the grant starts afresh, and a car at rest on the grid makes a standing start.
    pub fn race_started(&mut self, v: &mut VehiclePhysics) {
        *self = Self { rules: self.rules, control: self.control, buttons: self.buttons, overtake_held: self.overtake_held, held_mode: self.held_mode, own_mode: self.own_mode, ..Self::default() };
        if governed(v) && v.in_race && v.speed_ms() <= AT_REST_MS {
            v.arm_standing_start();
        }
    }

    /// The session's race flag just went from `was_racing` to the car's: a car at rest that starts racing is on the
    /// grid for a standing start (C5.2.12). Either way the grant starts afresh.
    pub fn session_changed(&mut self, v: &mut VehiclePhysics, was_racing: bool) {
        if !governed(v) || v.in_race == was_racing {
            return;
        }
        if v.in_race && v.speed_ms() <= AT_REST_MS {
            v.arm_standing_start();
        }
        self.earned = false;
        self.active = false;
        self.in_use = false;
        self.lap_extra = false;
    }

    /// The car has been placed on the lap at least once.
    #[must_use]
    pub fn observed(&self) -> bool {
        self.prev_progress.is_finite()
    }

    /// Race control's new calls: the pit lane's entry ends the lap (C5.2.2).
    pub fn set_control(&mut self, control: RaceControl, v: &mut VehiclePhysics) {
        let entering = control.pit_lane && !self.control.pit_lane;
        self.control = control;
        if entering && governed(v) {
            v.end_lap_at_pit_entry();
            self.lap_extra = false;
        }
    }

    fn straight(&self) -> bool {
        self.rules == OvertakingRules::StraightMode2026
    }

    /// Overtake may be used (`overtakeAvailable`): always outside a race (B7.2.3 b), in one once activated and while
    /// race control has it enabled.
    #[must_use]
    pub fn available(&self, racing: bool) -> bool {
        if !self.straight() || !racing {
            return true;
        }
        self.control.enabled() && self.active
    }

    /// Phase 0, after the cars are placed (serial, slot order): the lines crossed since the last observation at lap
    /// fraction `p`, race control's verdict at the Detection Line (`earned`, given this car's road distance; asked
    /// only in a race), and the run-up's start.
    #[allow(clippy::too_many_arguments)]
    pub fn observe(&mut self, v: &mut VehiclePhysics, p: f64, lap_m: f64, step: u64, lines: Option<Lines>, earned: impl FnOnce(f64) -> bool) {
        if !governed(v) || !p.is_finite() || lap_m <= 0.0 {
            return;
        }
        if self.run_up == RunUp::Pending {
            self.run_up = RunUp::From(p * lap_m);
        }
        let prev = self.prev_progress;
        self.prev_progress = p;
        if !prev.is_finite() {
            // A grid behind the line starts its race distance below zero, so every car on it is on the same lap
            self.race_dist_m = if p > 0.5 { (p - 1.0) * lap_m } else { p * lap_m };
            v.ers_run_up_from_m = self.run_up_from();
            return;
        }
        self.race_dist_m += forward_step(prev, p) * lap_m;
        let racing = v.in_race;
        if self.straight()
            && let Some(l) = lines
        {
            if crossed_forward(prev, p, l.detection) {
                self.earned = racing && self.control.detection_ok.unwrap_or_else(|| earned(self.race_dist_m));
                self.detection_at = Some((step, self.race_dist_m));
                if l.activation.is_none() {
                    self.active = self.earned;
                    self.activations += 1;
                }
            }
            if let Some(a) = l.activation
                && crossed_forward(prev, p, a)
            {
                self.active = self.earned;
                self.activations += 1;
            }
        }
        if crossed_forward(prev, p, 0.0) {
            // Enabled and activated as the car crosses the line: the lap's extra recharge (B7.2.1 b v)
            self.lap_extra = racing && self.active && self.control.enabled() && !v.ers_low_grip;
            self.run_up = RunUp::None;
        }
        v.ers_run_up_from_m = self.run_up_from();
    }

    fn run_up_from(&self) -> Option<f64> {
        if let RunUp::From(s) = self.run_up { Some(s) } else { None }
    }

    /// Runs the car in `mode` while there is one, then back in the mode it had (or was dialled to meanwhile).
    fn hold_mode(&mut self, v: &mut VehiclePhysics, mode: Option<PerformanceModeName>) {
        if let Some(m) = mode {
            if self.held_mode != Some(v.performance_mode) {
                self.own_mode = Some(v.performance_mode);
            }
            v.set_performance_mode(m);
            self.held_mode = Some(m);
        } else if self.held_mode.take() == Some(v.performance_mode)
            && let Some(m) = self.own_mode
        {
            v.set_performance_mode(m);
        }
    }

    /// A V4 car not on the 2026 rules: its push button (the player's override, held) runs its ERS in push mode, or an
    /// electric drive's motors flat out where its data lets the button; an AI car's ERS or its motor dial goes with
    /// what the page asks (`F12026CarSim`'s frame).
    fn push(&mut self, v: &mut VehiclePhysics, ai: AiDriver, intent: Option<ErsIntent>, soc: f64) {
        let held = ai.is_none() && self.buttons.manual_override;
        (self.auto_now, self.motor_push) = (false, false);
        if let Some(ed) = v.config.electric_drive.as_ref() {
            v.electric_drive_button = held && ed.accounting.as_ref().is_some_and(|a| a.button_override == Some(true));
            self.motor_push = v.electric_drive_button;
            return;
        }
        if v.config.ers.ers_max_deploy <= 0.0 {
            return;
        }
        let attack = intent == Some(ErsIntent::Attack) && soc > ATTACK_STORE;
        if let Some(d) = v.config.hybrid_dials.as_ref() {
            let steps = &d.deploy_steps_kw;
            let step = match intent {
                None => return,
                _ if attack => steps.last(),
                Some(ErsIntent::Conserve) => steps.first(),
                Some(_) => steps.get(steps.len().saturating_sub(1) / 2),
            };
            v.motor_deploy_kw = step.copied().or(v.motor_deploy_kw);
            self.motor_push = attack;
            return;
        }
        let mode = if attack || (held && (v.ers_energy_j > 0.0 || v.mgu_h_power_w > 0.0)) {
            Some(PerformanceModeName::Psh)
        } else if intent == Some(ErsIntent::Conserve) {
            Some(PerformanceModeName::Chr)
        } else {
            None
        };
        self.motor_push = mode == Some(PerformanceModeName::Psh);
        self.hold_mode(v, mode);
    }

    /// Before the car's step: what the driver and race control ask of its energy this step, onto `v`. `inp` is the
    /// car's input this step.
    pub fn apply(&mut self, v: &mut VehiclePhysics, inp: &VehicleInputs, ai: AiDriver) {
        if v.model != PhysicsModel::V4 {
            return;
        }
        let soc = v.ers_energy_j / js::max(1.0, v.config.ers.ers_max_charge);
        let mut intent = ai.and_then(|(_, _, intent)| intent);
        self.saving = intent.is_some() && soc < if self.saving { LOW_STORE_BACK } else { LOW_STORE };
        if self.saving {
            intent = Some(ErsIntent::Conserve);
        }
        if !governed(v) {
            self.push(v, ai, intent, soc);
            return;
        }
        let straight = self.straight();
        let racing = v.in_race;
        let low_grip = straight && v.ers_low_grip;
        let ok = self.available(racing);
        v.ers_safety_car = self.control.safety_car;
        let zone_now = in_overtaking_stretch(v);
        let ai_overtake = ai.is_some() && straight && racing && ok && !low_grip && zone_now && intent != Some(ErsIntent::Conserve);
        // The Boost with it runs the store flat: told what to do with it, only to attack and down to a floor. An AI
        // LC26 that earned Overtake emptied its store on the next straights and lost 200 m over the lap (Spielberg)
        let ai_boost = ai_overtake && (intent.is_none() || (intent == Some(ErsIntent::Attack) && soc > ATTACK_STORE));
        // The AI's Boost on a straight's exit while its store has charge to spare
        self.boost_latched = match ai {
            Some((cap_ms, skill, _)) if straight && racing && !low_grip && v.ers_can_boost() && intent != Some(ErsIntent::Conserve) => {
                let attack = intent == Some(ErsIntent::Attack);
                let alien = if attack { 1.0 } else { js::clamp((skill - 0.95) / 0.1, 0.0, 1.0) };
                let speed = v.speed_ms();
                let exit = inp.throttle > 0.92 && inp.steer.abs() < 0.14 && speed > 30.0 && speed < 95.0 && cap_ms > speed + 5.0;
                if alien <= 0.15 {
                    false
                } else if self.boost_latched {
                    exit && soc >= 0.22
                } else {
                    exit && soc >= if attack { 0.42 } else { 0.58 - 0.14 * alien }
                }
            }
            _ => false,
        };
        v.extra_recharge_j = if straight && !low_grip && self.lap_extra {
            v.ers_circuit.as_ref().map_or(OVERTAKE_EXTRA_RECHARGE_J, |c| c.overtake_extra_j)
        } else {
            0.0
        };
        if self.activations != self.seen_activations {
            self.seen_activations = self.activations;
            self.in_use = false;
        }
        let pressed = self.buttons.overtake && !self.overtake_held;
        self.overtake_held = self.buttons.overtake;
        if pressed && ai.is_none() && racing && ok && !low_grip {
            self.in_use = !self.in_use;
        }
        if !ok || low_grip {
            self.in_use = false;
        }
        let auto = straight && racing && ok && !low_grip && !self.in_use && ai.is_none() && self.control.auto_overtake && zone_now && inp.throttle >= 0.98;
        let manual = ai.is_none() && self.buttons.manual_override;
        v.ers_boost = (manual || ai_boost || self.boost_latched) && v.ers_can_boost();
        v.ers_overtake = straight && !low_grip && (!racing || self.in_use || ai_overtake || auto);
        v.ers_overtake_share = if auto { AUTO_OVERTAKE_SHARE } else { 1.0 };
        self.auto_now = auto;
        self.motor_push = v.ers_boost || (racing && (self.in_use || ai_overtake || auto));
    }
}

/// The car is on one of the circuit's overtaking stretches (its energy figures'), else in one of its flap zones.
fn in_overtaking_stretch(v: &VehiclePhysics) -> bool {
    let p = v.track_progress;
    if !p.is_finite() || v.lap_length_m <= 0.0 {
        return false;
    }
    match v.ers_circuit.as_ref() {
        Some(c) => c.overtake_zones.iter().any(|w| in_stretch(p * v.lap_length_m, w)),
        None => v.drs_zones.iter().any(|z| in_lap_window(p, z.start, z.end)),
    }
}

/// A circuit's Overtake Detection and Activation Lines (lap fractions; no Activation Line: activated from the
/// Detection Line), from its energy figures, else its last flap zone's detection point.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Lines {
    pub detection: f64,
    pub activation: Option<f64>,
}

impl Lines {
    #[must_use]
    pub fn of(c: &CircuitRules) -> Option<Self> {
        let lap = c.lap_length_m;
        if let Some(e) = &c.ers_circuit
            && let Some(d) = e.detection_m
        {
            return Some(Self { detection: d / lap, activation: e.activation_m.map(|a| a / lap) });
        }
        let mut best: Option<f64> = None;
        for z in &c.drs_zones {
            if best.is_none_or(|b| z.detection > b) {
                best = Some(z.detection);
            }
        }
        best.map(|detection| Self { detection, activation: None })
    }

    /// The circuit's Detection Gap (s).
    #[must_use]
    pub fn gap_s(c: &CircuitRules) -> f64 {
        c.ers_circuit.as_ref().and_then(|e| e.detection_gap_s).unwrap_or(DETECTION_GAP_S)
    }
}

/// Race control's call at the Detection Line for the car at road distance `me_dist_m`: less than `gap_s` behind the
/// car directly ahead on the road (a lapped car or a leader a lap up included), timed since that car crossed the
/// line on the same lap of the road. `others` are the other running cars' `(road distance, last detection crossing)`
/// as they were before this observation; a car ahead not yet timed at the line on that lap is timed by its road gap
/// at this car's speed (at least 5 m/s).
#[must_use]
pub fn judge(me_dist_m: f64, me_speed_ms: f64, step: u64, dt: f64, lap_m: f64, gap_s: f64, others: impl Iterator<Item = (f64, Option<(u64, f64)>)>) -> bool {
    let mut best = f64::INFINITY;
    let mut ahead: Option<(f64, Option<(u64, f64)>)> = None;
    for (dist, at) in others {
        let d = (dist - me_dist_m).rem_euclid(lap_m);
        if d > 0.0 && d < best {
            best = d;
            ahead = Some((dist, at));
        }
    }
    let Some((dist, at)) = ahead else { return false };
    // Laps the car ahead is down on this one (negative: up): it passed here that many laps' distance earlier
    let laps_down = ((me_dist_m + best - dist) / lap_m + 0.5).floor();
    let here = me_dist_m - laps_down * lap_m;
    #[allow(clippy::cast_precision_loss)]
    let gap = match at {
        Some((s, d)) if (d - here).abs() < 0.5 * lap_m => step.saturating_sub(s) as f64 * dt,
        _ => best / js::max(5.0, me_speed_ms),
    };
    gap < gap_s
}

/// The forward lap-fraction step from `prev` to `p` (wrapping at the line).
#[must_use]
pub fn forward_step(prev: f64, p: f64) -> f64 {
    let d = p - prev;
    if d > 0.5 {
        d - 1.0
    } else if d < -0.5 {
        d + 1.0
    } else {
        d
    }
}

/// `crossedForward`: a forward step from `prev` to `p` crossed lap fraction `at` (a jump over 5 % of a lap is a
/// teleport).
#[must_use]
pub fn crossed_forward(prev: f64, p: f64, at: f64) -> bool {
    if !prev.is_finite() || !p.is_finite() {
        return false;
    }
    let d = forward_step(prev, p);
    if !(d > 0.0 && d < 0.05) {
        return false;
    }
    let ahead = (at - prev).rem_euclid(1.0);
    ahead > 0.0 && ahead <= d
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_crossed_once_going_forward() {
        assert!(crossed_forward(0.98, 0.01, 0.0));
        assert!(crossed_forward(0.49, 0.51, 0.5));
        assert!(!crossed_forward(0.51, 0.49, 0.5));
        assert!(!crossed_forward(0.1, 0.3, 0.2), "a teleport");
    }

    #[test]
    fn the_gap_is_timed_at_the_line_against_the_car_directly_ahead() {
        let dt = 0.002;
        // The car ahead crossed 400 steps (0.8 s) ago at this distance: earned; 600 (1.2 s): not
        assert!(judge(1000.0, 60.0, 1000, dt, 5000.0, 1.0, [(1050.0, Some((600, 1000.0)))].into_iter()));
        assert!(!judge(1000.0, 60.0, 1000, dt, 5000.0, 1.0, [(1070.0, Some((400, 1000.0)))].into_iter()));
        // A lapped car ahead on the road, timed on its own lap's crossing (one lap of road earlier for it)
        assert!(judge(6000.0, 60.0, 1000, dt, 5000.0, 1.0, [(1030.0, Some((700, 1000.0)))].into_iter()));
        // Not crossed yet: its road gap at this car's speed (30 m at 60 m/s: 0.5 s)
        assert!(judge(1000.0, 60.0, 1000, dt, 5000.0, 1.0, [(1030.0, None)].into_iter()));
        assert!(!judge(1000.0, 60.0, 1000, dt, 5000.0, 1.0, core::iter::empty()));
    }

    #[test]
    fn race_control_patches_only_the_fields_it_carries() {
        let r = RaceControl::default().patched(r#"{"safetyCar": true}"#).unwrap();
        assert_eq!(r, RaceControl { safety_car: true, ..RaceControl::default() });
        assert!(r.patched(r#"{"autoOvertake": false}"#).unwrap().safety_car);
        assert_eq!(r.detection_ok, None);
        let judged = r.patched(r#"{"detectionOk": false}"#).unwrap();
        assert_eq!(judged.detection_ok, Some(false));
        assert_eq!(judged.patched(r#"{"pitLane": true}"#).unwrap().detection_ok, Some(false));
        assert_eq!(judged.patched(r#"{"detectionOk": null}"#).unwrap().detection_ok, None);
        assert!(RaceControl::default().patched(r#"{"flag": true}"#).is_err());
        assert!(RaceControl::default().patched(r#"{"pitLane": 1}"#).is_err());
    }
}
