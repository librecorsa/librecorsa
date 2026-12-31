//! Cars already let down onto their springs. A car put on the road is first held there while its springs and tyres find
//! their rest ([`VehiclePhysics::reset`], 1.8 s of its own time), and that is nearly all of what a spawn costs. A spawned
//! car comes from its [`SpawnInputs`] and the ground alone, so the same car at the same spot always comes to rest in the
//! same state: a race started again takes its grid from here instead of settling it again, and
//! [`SimWorld::settle_ahead`] settles a whole grid at once on the thread pool before its cars are spawned one by one.
//!
//! The car is built by a function that is given those inputs and not the world, so nothing it reads can be missing from
//! what two spawns are compared by. Nothing is approximated: a car taken from here is a copy of the one the spawn would
//! have made.

use std::sync::{Arc, Weak};

use lc_sim::PhysicsModel;
use lc_sim::config::CarPhysicsConfig;
use lc_sim::config::builtin::{GarageTables, builtin_car};
use lc_sim::setup_wire::ChassisSetup;
use lc_sim::sim_realism::SimRealismFlags;
use lc_sim::v4::belt::TyreConstruction;
use lc_sim::vehicle::contact::WallQuery;
use lc_sim::vehicle::{Vec3, VehiclePhysics, VehiclePhysicsOptions};
use lc_track::{FlatGroundQuery, GroundQuery, TrackColliderQuery, TrackWallQuery};

use super::{Ground, MAX_GRID_CARS, SetupBase, SimWorld, SlotGarage, WorldError, apply_chassis_setup, grid_place};
use crate::circuit::{CircuitRules, OvertakingRules};
use crate::session::{TyreChoice, WeatherSample, apply_low_grip};

/// Cars kept: a full grid, and the player's other starts. The one longest unused goes first.
const KEPT_CARS: usize = MAX_GRID_CARS + 12;

/// Where a car is about to be spawned ([`SimWorld::spawn_car`]'s arguments, its unused height left out).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SpawnPlace {
    pub car_idx: usize,
    pub vehicle_code: u32,
    pub x: f64,
    pub z: f64,
    pub yaw_rad: f64,
    pub speed_ms: f64,
}

impl SpawnPlace {
    /// Places from the page: six numbers each, grid place, vehicle code, x, z, heading and speed.
    ///
    /// # Errors
    /// Not six numbers each, or a grid place or a code that is not a whole number from 0.
    pub fn list(numbers: &[f64]) -> Result<Vec<Self>, String> {
        if numbers.len() % 6 != 0 {
            return Err(format!("places: {} numbers, not six a car", numbers.len()));
        }
        numbers
            .chunks_exact(6)
            .map(|c| {
                Ok(Self { car_idx: whole(c[0], "grid place")? as usize, vehicle_code: whole(c[1], "vehicle code")?, x: c[2], z: c[3], yaw_rad: c[4], speed_ms: c[5] })
            })
            .collect()
    }
}

/// `v` as the whole number it is.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn whole(v: f64, what: &str) -> Result<u32, String> {
    let n = v as u32;
    if f64::from(n).to_bits() == v.to_bits() { Ok(n) } else { Err(format!("places: {what} {v}")) }
}

/// All that a spawned car's state at rest comes from, besides what it stands on.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct SpawnInputs {
    /// x, z, heading and speed, as bits.
    pose: [u64; 4],
    model: PhysicsModel,
    air_density: Option<f64>,
    weather: Option<WeatherSample>,
    pub(super) tyres: TyreChoice,
    water_mm: f64,
    wind_xz: [f64; 2],
    overtaking: OvertakingRules,
    package_deg: [f64; 2],
    realism: SimRealismFlags,
    setup: ChassisSetup,
    /// The car's id (a registration's `carId`, else the built-in's), for V4's own values.
    pub(super) car_id: Option<String>,
    /// How its tyres are built, where its registration says (over its id's).
    pub(super) construction: Option<TyreConstruction>,
    tables: GarageTables,
    config: CarPhysicsConfig,
    circuit: Option<Arc<CircuitRules>>,
}

/// What a car stands on, by identity: the circuit's own collider and barriers, never another load of them.
#[derive(Clone, Debug)]
struct StandsOn {
    flat: Option<FlatGroundQuery>,
    collider: Option<Weak<TrackColliderQuery>>,
    walls: Option<Weak<TrackWallQuery>>,
}

impl StandsOn {
    fn of(ground: &Ground, walls: Option<&Arc<TrackWallQuery>>) -> Self {
        let (flat, collider) = match ground {
            Ground::Flat(g) => (Some(*g), None),
            Ground::Collider(g) => (None, Some(Arc::downgrade(g))),
        };
        Self { flat, collider, walls: walls.map(Arc::downgrade) }
    }

    fn same(&self, o: &Self) -> bool {
        fn same<T>(a: Option<&Weak<T>>, b: Option<&Weak<T>>) -> bool {
            match (a, b) {
                (None, None) => true,
                (Some(a), Some(b)) => a.ptr_eq(b),
                _ => false,
            }
        }
        self.flat == o.flat && same(self.collider.as_ref(), o.collider.as_ref()) && same(self.walls.as_ref(), o.walls.as_ref())
    }
}

/// A car at rest as [`SimWorld::spawn_car`] puts it on the road, with the garage's view of it.
#[derive(Clone, Debug)]
pub(super) struct SettledCar {
    pub(super) inputs: SpawnInputs,
    on: StandsOn,
    pub(super) vehicle: VehiclePhysics,
    pub(super) garage: SlotGarage,
}

impl SettledCar {
    /// The car of `inputs`, let down onto its springs on `ground`.
    fn new(inputs: SpawnInputs, on: StandsOn, ground: &dyn GroundQuery, walls: Option<&dyn WallQuery>) -> Self {
        let i = &inputs;
        let (weather, tyres) = (i.weather, i.tyres);
        let mut config = i.config.clone();
        let mut tables = i.tables;
        // V4's own wheelbase, suspension points, mass, grip and brake torque for a measured car, before the garage and the
        // car are built on the config
        if i.model == PhysicsModel::V4 && let Some(id) = i.car_id.as_deref() {
            crate::v4_calibration::apply_wheelbase(id, &mut config);
            crate::v4_calibration::apply_track_widths(id, &mut config);
            crate::v4_calibration::apply_hardpoints(id, &mut config);
            crate::v4_calibration::apply_mass(id, &mut config);
            crate::v4_calibration::apply_grip_and_brakes(id, &mut config);
            // Its own static toe where its registration gives none, under the garage's changes to it
            if tables.static_toe_deg == [0.0; 2] && let Some(toe) = crate::v4_calibration::static_toe_deg(id) {
                tables.static_toe_deg = toe;
            }
        }
        let mut g = SlotGarage { base: SetupBase::of(&config), tables: Some(tables), chassis: ChassisSetup::default(), race_fuel: false };
        let rho_27 = i.air_density.unwrap_or(config.aero.air_density);
        let mut options = VehiclePhysicsOptions::new(config);
        options.model = i.model;
        if let Some(rho) = i.air_density {
            options.air_density = Some(rho);
        }
        // The place's compound and air, so the start state is built on them. On V4 a place told none (an AI car's) starts
        // on the one the player's car does
        let start = (i.model == PhysicsModel::V4).then(|| options.config.v4_start_slot());
        options.compound = tyres.compound.or(start).map(|c| options.config.compound_for_slot(c));
        if let Some(w) = weather {
            options.air_density = Some(w.air_density(rho_27));
            options.ambient_c = Some(w.ambient_c);
            options.track_temp_c = w.track_temp_c;
        }
        let mut v = VehiclePhysics::new(options);
        v.water_mm = i.water_mm;
        v.realism = i.realism;
        if i.wind_xz != [0.0; 2] {
            v.wind_world = Vec3::new(i.wind_xz[0], 0.0, i.wind_xz[1]);
        }
        if let Some(w) = weather {
            w.apply_to(&mut v, rho_27, i.overtaking);
        }
        v.cold_garage_start = tyres.cold_garage_start;
        tyres.apply_camber(&mut v);
        v.set_fuel_mass(tables.starting_fuel_kg(0.0));
        v.set_v4_wing_click_deg(tables.wing_click_deg);
        v.set_v4_aero_package_deg(i.package_deg);
        apply_chassis_setup(&mut v, &mut g, &i.setup);
        CircuitRules::apply_to(i.circuit.as_deref(), i.overtaking, &mut v);
        // Race control's low-grip call, heard (as no call) by every car on the 2026 rules, as the TS sets it each tick
        apply_low_grip(&mut v, weather.is_some_and(|w| w.low_grip), i.overtaking);
        // V4's own curing for the car's measured compounds
        if v.model == PhysicsModel::V4 && let Some(id) = i.car_id.as_deref() {
            for (compound, cure) in crate::v4_calibration::cure_laws(id) {
                v.set_v4_cure(compound, Some(cure));
            }
            v.set_v4_ride_offset_m(crate::v4_calibration::ride_offset_m(id).unwrap_or_default());
            v.set_v4_camber_trim_deg(crate::v4_calibration::camber_trim_deg(id).unwrap_or_default());
            v.set_v4_solid_rear_axle(crate::v4_calibration::solid_rear_axle(id).map(|a| a.spring_base));
            v.set_v4_underside(crate::v4_underside::underside(id));
            v.set_v4_tyre_mass_kg(crate::v4_calibration::tyre_mass_kg(id));
            v.set_v4_tyre_construction(crate::v4_calibration::tyre_construction(id));
            v.set_v4_mass_figures(crate::v4_calibration::mass_figures(id));
            v.set_v4_dirty_air(crate::v4_calibration::dirty_air(id));
            if crate::v4_calibration::inerters_banned(id) {
                v.ban_v4_inerters();
            }
            v.v4_engine_size_l = crate::v4_calibration::engine_size_l(id);
            v.v4_upshift_clutch_nm = crate::v4_calibration::upshift_clutch_nm(id);
            v.v4_upshift_clutch_s = crate::v4_calibration::upshift_clutch_s(id);
            if let Some(s) = crate::v4_calibration::upshift_ramp_s(id) {
                v.v4_upshift_ramp_s = s;
            }
            if let Some([ramps, preload]) = crate::v4_calibration::diff_share(id) {
                v.set_v4_diff_share(ramps, preload);
            }
        }
        if v.model == PhysicsModel::V4 && let Some(c) = i.construction {
            v.set_v4_tyre_construction(c);
        }
        let [x, z, yaw_rad, speed_ms] = i.pose.map(f64::from_bits);
        v.reset(x, z, yaw_rad, speed_ms, false, ground, walls);
        Self { inputs, on, vehicle: v, garage: g }
    }
}

impl SimWorld {
    /// What a car of `vehicle_code` spawned now at grid place `idx` comes from.
    ///
    /// # Errors
    /// [`WorldError::UnknownVehicle`] or [`WorldError::Config`].
    pub(super) fn spawn_inputs(&self, idx: usize, vehicle_code: u32, pose: [f64; 4]) -> Result<SpawnInputs, WorldError> {
        let builtin = builtin_car(vehicle_code);
        let registered = self.configs.iter().find(|(c, ..)| *c == vehicle_code);
        let id = self.car_ids.iter().find(|(c, ..)| *c == vehicle_code);
        let car_id = match id {
            Some((_, id, _)) => id.clone(),
            None if registered.is_some() => None,
            None => builtin.map(|b| b.model_id.to_string()),
        };
        // A registration's config and tables, else the built-in car's
        let (config, tables) = match registered {
            Some((_, c, g)) => (c.clone(), *g),
            None => {
                let b = builtin.ok_or(WorldError::UnknownVehicle(vehicle_code))?;
                (CarPhysicsConfig::from_json_str(b.json).map_err(WorldError::Config)?, b.garage)
            }
        };
        Ok(SpawnInputs {
            pose: pose.map(f64::to_bits),
            model: self.physics_model,
            air_density: self.air_density,
            weather: self.weather[idx],
            tyres: self.tyres[idx],
            water_mm: self.water_mm,
            wind_xz: self.wind_xz,
            overtaking: self.overtaking[idx],
            package_deg: self.aero[idx].package_deg,
            realism: self.realism,
            setup: self.setups[idx].unwrap_or_default(),
            car_id,
            construction: id.and_then(|e| e.2),
            tables,
            config,
            circuit: self.circuit.clone(),
        })
    }

    /// The car of `inputs` at rest on this world's ground: one kept, else settled now and kept.
    pub(super) fn settled_car(&mut self, inputs: SpawnInputs) -> Arc<SettledCar> {
        let on = StandsOn::of(&self.ground, self.walls.as_ref());
        if let Some(k) = self.settled.iter().position(|c| c.inputs == inputs && c.on.same(&on)) {
            // The last used stays the longest
            self.settled[k..].rotate_left(1);
            return Arc::clone(&self.settled[self.settled.len() - 1]);
        }
        let car = Arc::new(SettledCar::new(inputs, on, self.ground.query(), self.walls.as_deref().map(|w| w as &dyn WallQuery)));
        self.keep_settled(Arc::clone(&car));
        car
    }

    fn keep_settled(&mut self, car: Arc<SettledCar>) {
        // Another circuit's are of no more use
        self.settled.retain(|c| c.on.same(&car.on));
        if self.settled.len() >= KEPT_CARS {
            self.settled.remove(0);
        }
        self.settled.push(car);
    }

    /// Settles cars about to be spawned at `places` on the thread pool, one a thread, and keeps them for those spawns:
    /// each is then a copy. Changes no car in the world, and no spawn's result: a car that is not as said here after all
    /// (another setup by then, another spot) is settled by its spawn. A place whose spawn would be refused is passed
    /// over, for the spawn to say why.
    ///
    /// Returns how many of `places` are still to settle, for another call: the world is not stepped meanwhile, so each
    /// takes no longer than about one car's spawn. 0 at once without a pool of two threads or more, where the spawns
    /// themselves take no longer.
    pub fn settle_ahead(&mut self, places: &[SpawnPlace]) -> usize {
        let at_once = pool_threads();
        if at_once < 2 {
            return 0;
        }
        let on = StandsOn::of(&self.ground, self.walls.as_ref());
        let mut todo: Vec<SpawnInputs> = Vec::new();
        for p in places.iter().take(MAX_GRID_CARS) {
            let pose = [p.x, p.z, p.yaw_rad, p.speed_ms];
            let Ok(idx) = grid_place(p.car_idx) else { continue };
            if !pose.iter().all(|v| v.is_finite()) {
                continue;
            }
            let Ok(inputs) = self.spawn_inputs(idx, p.vehicle_code, pose) else { continue };
            if !todo.contains(&inputs) && !self.settled.iter().any(|c| c.inputs == inputs && c.on.same(&on)) {
                todo.push(inputs);
            }
        }
        let left = todo.len().saturating_sub(at_once);
        todo.truncate(at_once);
        for car in settle_all(todo, &on, &self.ground, self.walls.as_deref()) {
            self.keep_settled(car);
        }
        left
    }

    /// Settled cars kept for later spawns.
    #[must_use]
    pub fn settled_cars(&self) -> usize {
        self.settled.len()
    }
}

/// Threads the cars are settled on at once.
fn pool_threads() -> usize {
    #[cfg(feature = "parallel")]
    {
        rayon::current_num_threads()
    }
    #[cfg(not(feature = "parallel"))]
    {
        1
    }
}

/// Each of `cars` at rest, in their order: across the pool when `parallel` is on. Each is made from its own inputs and the
/// ground, both only read, so any thread count gives the same bits.
fn settle_all(cars: Vec<SpawnInputs>, on: &StandsOn, ground: &Ground, walls: Option<&TrackWallQuery>) -> Vec<Arc<SettledCar>> {
    let settle = |inputs: SpawnInputs| Arc::new(SettledCar::new(inputs, on.clone(), ground.query(), walls.map(|w| w as &dyn WallQuery)));
    #[cfg(feature = "parallel")]
    {
        use rayon::prelude::{IntoParallelIterator, ParallelIterator};
        cars.into_par_iter().map(settle).collect()
    }
    #[cfg(not(feature = "parallel"))]
    {
        cars.into_iter().map(settle).collect()
    }
}
