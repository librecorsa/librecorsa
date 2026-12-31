//! `VehiclePhysics.substep`: one 2 kHz sub-step of the rigid body: corner kinematics and ground contact, the 3D
//! double-wishbone solve, springs, dampers, bump rubbers, the anti-roll bar and heave, the tyres (vertical load,
//! relaxation, grip, combined slip, aligning and overturning moments, patch twist), the rack torque, the hubs, the
//! drivetrain, the aero and the plank, then gravity and the semi-implicit integration, and the barriers.

use core::f64::consts::PI;

use lc_math::det64;
use lc_track::patch_load::compute_overturning_moment_nm;
use lc_track::surfaces::surface_drag_n;
use lc_track::{EnvelopedContact, EnvelopingPatch3x5, GroundHit, GroundQuery, SurfaceKind};

use super::contact::WallQuery;
use super::helpers::*;
use super::math3d::{Quat, Vec3};
use super::state::{VehicleInputs, VehiclePhysics};
use crate::aero_road_frame::road_normal_strut_scale;
use crate::brake_hydraulics::{brush_peak_brake_slip_ratio, brush_peak_drive_slip_ratio};
use crate::brush_tyre::{
    BrushForces, BrushTyre, brush_forces, brush_peak_slip_tan, brush_relaxation_length, brush_slip_stiffness, brush_speed_grip,
};
use crate::flat_spot::{FLAT_SPOT_ACTIVE_SEVERITY, FLAT_SPOT_SYNTHETIC_FFB_SHARE, FlatSpotSample, evaluate_flat_spot_geometry};
use crate::js;
use crate::kerb_hits::step_kerb_hit;
use crate::kernels::relaxation::relax;
use crate::road_texture::{RoadTextureSlope, road_texture_height_m};
use crate::sim_realism::realism_thermal_grip;
use crate::steering_torque::{
    KingpinGeometry, PATCH_HALF_WIDTH_SHARE, PATCH_TWIST_DAMPING_S, TyreLoads, contact_half_length_m, driver_rack_torque_nm,
    kingpin_moment_nm, patch_twist_stiffness, rack_trail_share, spin_friction_arm_m, step_patch_twist,
};
use crate::suspension_compliance::{WheelComplianceState, step_wheel_compliance};
use crate::suspension_kinematics::solve_axle_kinematics_3d;
use crate::tyre_aux::tyre_centrifugal_growth_m;
use crate::tyre_flash_thermal::evaluate_dry_overheat_grip;
use crate::v4::PhysicsModel;
use super::body_ground::WHEEL_LEAN_UP;
use crate::v4::belt::{BeltLoads, BeltParams, LongitudinalLink, PatchCoupling};
use crate::v4::brush_v4::{
    BrushV4Input, BrushV4Output, BrushV4Params, brush_v4_curve, hold_slips, rack_pneumatic_trail, smooth_sign, stored_slip,
};
use crate::v4::suspension_v4::{
    AxleV4, BODY_ACC_LIMIT_MS2, HEAVE_INERTER_BASE_KG, HubAxleStep, V4SuspensionParams, corner_damper, damper_knee_scale,
    heave_inertance_kg, join_solid_axle, solid_axle_at, step_hub_axle,
};
use crate::kernels::inerter::{Damper4Way, Packer};
use crate::v4::thermal_v4::tread_condition_grip;
use crate::v4::wet_v4::{WetV4Input, WetV4Output, wet_v4};
use crate::wet_tyres::{
    SLICK_TRAITS, dynamic_bristle_relaxation_scale, evaluate_wlf_grip_multiplier, hydrodynamic_drag_n, surface_wet_multiplier,
    wet_grip_factor, wet_pneumatic_trail_scale,
};

/// V4: the rolling speed (m/s) under which the contact's slip lag is solved in its deflection form (it holds a car at
/// rest); above it, the relaxation towards the slip ratio.
const V4_MIN_RELAX_SPEED_MS: f64 = 1.0;
/// V4: the shortest relaxation length (m). The belt's own lateral and wind-up compliance carries the carcass's lag,
/// so the tread's is about the patch half-length.
const V4_MIN_RELAXATION_M: f64 = 0.05;
/// V4: the slip over which the camber grip's "into the force" sign turns smoothly (tan α).
const V4_FORCE_SIGN_EPS: f64 = 0.01;
/// V4: the most of a corner's unsprung mass the belt may take.
const V4_BELT_MAX_UNSPRUNG_SHARE: f64 = 0.4;
/// V4: the least share of the wheel's spin inertia the rim keeps, a guard on a wheel lighter than its tyre's belt (this
/// model's own; no car of the fleet reaches it: with the rim's step implicit, none needs a floor).
const V4_RIM_MIN_SPIN_SHARE: f64 = 0.1;

/// V4: the least share of a tyre's relaxation length the belt's lateral compliance carries (where the data's length
/// is about the patch's own).
const V4_BELT_RELAX_MIN_SHARE: f64 = 0.25;
/// V4: the bounds of the belt's lateral and roll springs against the sidewall rule's when tied to the relaxation
/// length: at most a quarter as stiff, and the lateral mode at most this high (Hz).
const V4_BELT_RELAX_SCALE_MIN: f64 = 0.25;
const V4_BELT_LAT_FREQ_MAX_HZ: f64 = 250.0;

/// V4: what ties a belt's lateral stiffness to its tyre's relaxation length, at the corner's static load.
#[derive(Clone, Copy, Debug)]
struct BeltRelaxationTie {
    /// The tyre's small-slip cornering stiffness there (N/rad).
    cornering_stiffness: f64,
    /// The relaxation length the belt's lateral compliance is to carry (m).
    belt_sigma_m: f64,
    /// The loaded radius the belt's roll swings the patch at (m).
    loaded_radius_m: f64,
}

/// V4: the tie of a brush tyre's belt to its relaxation length at the corner's static load `fz_ref`.
///
/// A brush on a flexible carcass relaxes over the tread's length plus the carcass's lateral compliance times the
/// cornering stiffness, `σ = σ_tread + C_α (1/k_y + r_l²/k_roll)` (the rigid ring and brush; the relaxation length
/// measured on a rig is the cornering stiffness over the lateral stiffness). The tyre's data carries its relaxation
/// length, which the TS model runs on through [`brush_relaxation_length`]; the belt's springs from the sidewall rule
/// alone lagged 1.6–5.5 times longer. So at the static load and small slip, V4's `σ_tread + C_α c_lat` is the TS
/// model's length there, the belt carrying at least [`V4_BELT_RELAX_MIN_SHARE`] of it. Off that load and slip the
/// lag follows the brush's own stiffness (longer with load, shorter toward the peak). `None`: no usable data, the
/// sidewall rule alone.
fn v4_belt_relaxation_tie(
    tyre: &TyreRuntime,
    bt: &crate::brush_tyre::BrushTyre,
    fz_ref: f64,
    radius: f64,
    vertical_rate: f64,
) -> Option<BeltRelaxationTie> {
    if !(fz_ref > 0.0 && vertical_rate > 0.0 && radius > 0.0 && bt.relaxation_length > 0.0 && bt.relaxation_length.is_finite()) {
        return None;
    }
    let deflection = fz_ref / vertical_rate;
    let tread = js::max(lc_track::enveloping::patch_half_length_m(radius, deflection), V4_MIN_RELAXATION_M);
    let target = brush_relaxation_length(bt, fz_ref, 0.0);
    let belt_sigma_m = js::max(target - tread, V4_BELT_RELAX_MIN_SHARE * target);
    let tan_peak = brush_peak_slip_tan(bt, fz_ref, 1.0, 1.0);
    let cornering_stiffness = brush_slip_stiffness(bt, tan_peak) * tyre_peak_mu(tyre, fz_ref, TyreAxis::Y) * fz_ref;
    let loaded_radius_m = radius - js::min(deflection, 0.5 * radius);
    let ok = cornering_stiffness > 0.0 && cornering_stiffness.is_finite() && belt_sigma_m > 0.0 && belt_sigma_m.is_finite();
    ok.then_some(BeltRelaxationTie { cornering_stiffness, belt_sigma_m, loaded_radius_m })
}

/// V4: the share of the tread's damper's explicit step `c·h / m` (the belt's mass) held to, as the bump rubber's.
const V4_TREAD_DAMP_STEP_MAX: f64 = 0.65;

/// V4: the belt of a tyre (`radius`, `rim_radius`, `width`, its own mass `tyre_kg` where known) on a hub of
/// `unsprung_kg` and a wheel of spin inertia `wheel_inertia` (the config's whole wheel, the belt's part of it with it:
/// the rim spins the rest), and its springs at `psi` against `optimal_psi`. `vertical_rate` (N/m) and `vertical_damping` (N s/m) are the whole tyre's: the sidewall's
/// radial damper takes the share of it its spring takes of the rate, `c_v k_z / k_v`, so the tread and the sidewall in
/// series keep the tyre's measured damping (two spring-dampers of one time constant `c/k` in series are one of that
/// time constant). The belt's own 8 % is its floor.
#[allow(clippy::too_many_arguments)]
fn v4_belt(
    radius: f64,
    rim_radius: f64,
    width: f64,
    tyre_kg: Option<f64>,
    construction: crate::v4::belt::TyreConstruction,
    unsprung_kg: f64,
    wheel_inertia: f64,
    psi: f64,
    optimal_psi: f64,
    vertical_rate: f64,
    vertical_damping: f64,
    tie: Option<BeltRelaxationTie>,
) -> (BeltParams, [f64; 6]) {
    let mut p = BeltParams::for_tyre_of_mass(radius, rim_radius, width, tyre_kg, construction);
    let cap = V4_BELT_MAX_UNSPRUNG_SHARE * unsprung_kg;
    let spin_cap = (1.0 - V4_RIM_MIN_SPIN_SHARE) * wheel_inertia;
    let f = js::min(if p.mass_kg > cap { cap / p.mass_kg } else { 1.0 }, if wheel_inertia > 0.0 && p.inertia[1] > spin_cap { spin_cap / p.inertia[1] } else { 1.0 });
    if f < 1.0 {
        // A lighter belt with the same natural frequencies
        p.mass_kg *= f;
        for v in p.inertia.iter_mut().chain(p.k0.iter_mut()).chain(p.c.iter_mut()) {
            *v *= f;
        }
    }
    if let Some(t) = tie {
        // The lateral and roll springs (in their sidewall rule's ratio) so the belt carries its share of the tyre's
        // relaxation length: C_α c_lat = σ_belt
        let f = t.cornering_stiffness * p.lateral_compliance_m_per_n(t.loaded_radius_m) / t.belt_sigma_m;
        let ratio = V4_BELT_LAT_FREQ_MAX_HZ / p.lateral_frequency_hz();
        let f = js::min(js::max(f, V4_BELT_RELAX_SCALE_MIN), ratio * ratio);
        if f.is_finite() {
            p.scale_lateral(f);
        }
    }
    let k = p.stiffness(psi, optimal_psi);
    if vertical_rate > 0.0 {
        p.c[2] = js::max(p.c[2], vertical_damping * k[2] / vertical_rate);
    }
    (p, k)
}

/// JS `a || b` for a number: `b` when `a` is 0 or NaN.
#[inline]
pub(crate) fn or_js(a: f64, b: f64) -> f64 {
    if a != 0.0 && !a.is_nan() { a } else { b }
}

/// A `Float32Array` of 16 sectors read as doubles.
#[inline]
fn sectors_f64(s: &[f32; 16]) -> [f64; 16] {
    let mut o = [0.0; 16];
    for (d, &v) in o.iter_mut().zip(s) {
        *d = f64::from(v);
    }
    o
}

/// V4: a corner's belt against its tyre's relaxation length ([`VehiclePhysics::v4_belt_relaxation`]).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BeltRelaxationReport {
    /// The tyre data's relaxation length (m).
    pub data_m: f64,
    /// The TS model's at the load read and small slip (m).
    pub ts_m: f64,
    /// The tread's own (the patch half-length, at least V4's floor) (m).
    pub tread_m: f64,
    /// V4's whole relaxation length at that load, the tread's plus the belt's, from the sidewall rule alone (m).
    pub v4_untied_m: f64,
    /// V4's whole relaxation length at that load, the belt tied at the static one (m).
    pub v4_m: f64,
    /// The scale on the belt's lateral and roll springs.
    pub scale: f64,
    /// The lateral mode's frequency, untied and tied (Hz).
    pub lateral_hz: [f64; 2],
    /// The load read (N) and the small-slip cornering stiffness there (N/rad).
    pub fz_n: f64,
    pub cornering_stiffness: f64,
}

impl VehiclePhysics {
    /// V4: corner `i`'s belt against its tyre's relaxation length at the static load (a readout; nothing is changed).
    /// `None` for a tyre with no brush data or no usable relaxation length.
    #[must_use]
    pub fn v4_belt_relaxation(&self, i: usize) -> Option<BeltRelaxationReport> {
        self.v4_belt_relaxation_at(i, 1.0)
    }

    /// As [`Self::v4_belt_relaxation`], at `load_share` times the static load: the belt's springs as the tie sets them
    /// (at the static load), the tread, the cornering stiffness and the TS model's length at this load.
    #[must_use]
    pub fn v4_belt_relaxation_at(&self, i: usize, load_share: f64) -> Option<BeltRelaxationReport> {
        let w = self.wheels.get(i)?;
        let ax_i = if w.is_front { 0 } else { 1 };
        let tyre = &self.tyre_by_compound[self.tyre_index].1[ax_i];
        let bt = tyre.brush.as_ref()?;
        let geo = if w.is_front { &tyre.data.front } else { &tyre.data.rear };
        let fz_static = self.static_corner_load(w.is_front);
        let rate = self.tyre_vertical_rate(w);
        let t = v4_belt_relaxation_tie(tyre, bt, fz_static, geo.radius, rate)?;
        let opt = tyre.data.pressure_data.optimal_psi;
        let axle = &self.axles[ax_i];
        let tyre_kg = self.v4_tyre_mass_kg.map(|m| m[ax_i]);
        let belt = |tie| v4_belt(geo.radius, geo.rim_radius, geo.width, tyre_kg, self.v4_tyre_construction, axle.unsprung_mass, axle.wheel_inertia, opt, opt, rate, tyre.data.model_data.vertical_damping, tie).0;
        let (untied, tied) = (belt(None), belt(Some(t)));
        // The tread, the cornering stiffness and the loaded radius at this load, on the springs set at the static one
        let fz = load_share * fz_static;
        let at = v4_belt_relaxation_tie(tyre, bt, fz, geo.radius, rate)?;
        let tread = js::max(lc_track::enveloping::patch_half_length_m(geo.radius, fz / rate), V4_MIN_RELAXATION_M);
        Some(BeltRelaxationReport {
            data_m: bt.relaxation_length,
            ts_m: brush_relaxation_length(bt, fz, 0.0),
            tread_m: tread,
            v4_untied_m: tread + at.cornering_stiffness * untied.lateral_compliance_m_per_n(at.loaded_radius_m),
            v4_m: tread + at.cornering_stiffness * tied.lateral_compliance_m_per_n(at.loaded_radius_m),
            scale: tied.k0[1] / untied.k0[1],
            lateral_hz: [untied.lateral_frequency_hz(), tied.lateral_frequency_hz()],
            fz_n: fz,
            cornering_stiffness: at.cornering_stiffness,
        })
    }
}

/// V4, an AI-lite car: how far the road under a hub has to leave the plane it was on to be an edge (m), and the change
/// of slope that is one at speed. A kerb's face or a rumble strip's tooth rises 10 % and more; a road's crests, dips
/// and mesh facets change by less than this from one probe to the next.
const EDGE_MIN_M: f64 = 0.001;
const EDGE_SLOPE: f64 = 0.04;

/// The shortest lever about the kingpin (m) the stiffness is read on: under it the patch sits about on the axis.
const MIN_KINGPIN_LEVER_M: f64 = 0.005;

/// V4: the angle (rad, + left) a front wheel's steering gives way by: the torque on its kingpin over the linkage's
/// stiffness. The side force `fy` acts there by the mechanical trail, and the aligning moment `mz` carries the tyre's own
/// trail, which falls away toward the limit. The data states the give per newton (`rad_per_n`) at small slip, where the
/// tyre's trail is a third of the patch's half-length `half_length_m`: that sets the stiffness, at the load the wheel has.
fn v4_compliance_rad(rad_per_n: f64, fy: f64, mz: f64, mech_trail_m: f64, half_length_m: f64) -> f64 {
    let lever = mech_trail_m + half_length_m / 3.0;
    if lever < MIN_KINGPIN_LEVER_M {
        return -rad_per_n * fy;
    }
    -rad_per_n * (fy * mech_trail_m - mz) / lever
}

impl VehiclePhysics {
    /// `substep`: one sub-step of `h` seconds. `query_ground`: probe the ground under each wheel (else ride the plane
    /// captured at the step's first sub-step); `probe_dt`: the time since the last probe; `first_of_step`: the outer
    /// step's first sub-step.
    #[allow(clippy::too_many_arguments, clippy::too_many_lines)]
    pub fn substep(
        &mut self,
        h: f64,
        inp: &VehicleInputs,
        query_ground: bool,
        probe_dt: f64,
        first_of_step: bool,
        ground: &dyn GroundQuery,
        walls: Option<&dyn WallQuery>,
        ers_brake_ahead_at: Option<&dyn Fn(f64) -> f64>,
    ) {
        self.update_basis();
        self.force = Vec3::new(0.0, 0.0, 0.0);
        self.torque = Vec3::new(0.0, 0.0, 0.0);
        let up_y = js::max(0.3, self.ey.y);

        // ---- corner kinematics & ground contact
        let twisting = self.torsion_k > 0.0;
        // V4: the hubs step a whole axle at a time, through the suspension's own solve
        let v4_hubs = self.model == PhysicsModel::V4;
        let mut strut_scales = [1.0f64; 4];
        for i in 0..4 {
            let phi = if twisting { self.axle_twist_rad(self.wheels[i].is_front) } else { 0.0 };
            let q = self.quaternion;
            let pos = self.position;
            let av = self.angular_velocity;
            let vel = self.velocity;
            let front_share = self.torsion_front_share;
            let twist_vel = self.chassis_twist_vel_rad_s;
            let w = &mut self.wheels[i];
            let mut hw = w.hardpoint;
            if twisting {
                // The axle structure's own roll about body +Z through the CG: the hardpoint moves by φ (ez × r)
                hw.x -= phi * w.hardpoint.y;
                hw.y += phi * w.hardpoint.x;
            }
            hw.apply_quaternion(q).add(pos);
            w.hardpoint_world = hw;
            let mut r = Vec3::default();
            r.sub_vectors(hw, pos);
            let mut hv = Vec3::default();
            hv.cross_vectors(av, r).add(vel);
            if twisting {
                let rate = (if w.is_front { 1.0 - front_share } else { -front_share }) * twist_vel;
                let mut t = Vec3::new(-rate * w.hardpoint.y, rate * w.hardpoint.x, 0.0);
                t.apply_quaternion(q);
                hv.add(t);
            }
            w.hardpoint_vel = hv;
        }
        for i in 0..4 {
            if query_ground {
                let mut grounded = if self.model == PhysicsModel::V4 { self.v4_envelope(i, ground) } else { self.query_contact_patch(i, ground) };
                if v4_hubs && grounded {
                    // A car on its side or its roof is off its treads
                    let g = &self.wheels[i].ground;
                    grounded = self.ey.x * g.nx + self.ey.y * g.ny + self.ey.z * g.nz >= WHEEL_LEAN_UP;
                }
                let w = &mut self.wheels[i];
                w.grounded = grounded;
                if grounded {
                    self.climb_step(i, probe_dt);
                    let w = &mut self.wheels[i];
                    w.ground_ref_x = w.hardpoint_world.x;
                    w.ground_ref_y = w.ground.height;
                    w.ground_ref_z = w.hardpoint_world.z;
                } else {
                    w.contact_y = f64::NAN;
                }
            } else if self.wheels[i].grounded {
                // Project onto the tangent plane captured at substep 0 so grades/banking have zero sawtooth step
                let w = &mut self.wheels[i];
                let g = &mut w.ground;
                let ny = js::max(0.2, g.ny);
                let plane_y =
                    w.ground_ref_y - (g.nx * (w.hardpoint_world.x - w.ground_ref_x) + g.nz * (w.hardpoint_world.z - w.ground_ref_z)) / ny;
                g.height = plane_y;
                w.contact_y = plane_y;
            }
            let ey = self.ey;
            let steer_jacking = self.front_steer_jacking;
            let drop_l = self.front_kin.left.steer_hub_drop_m;
            let drop_r = self.front_kin.right.steer_hub_drop_m;
            let w = &mut self.wheels[i];
            let gn = Vec3::new(w.ground.nx, w.ground.ny, w.ground.nz);
            let strut_scale = road_normal_strut_scale(w.grounded, gn.to_array(), ey.to_array(), up_y);
            strut_scales[i] = strut_scale;
            w.compression = w.static_hub_dist - (w.hardpoint_world.y - w.hub_y) * strut_scale;
            // The upright turned about its kingpin holds the wheel centre lower (or higher) against the body
            if steer_jacking && w.is_front {
                w.compression += if w.is_left { drop_l } else { drop_r };
            }
            w.compression_vel = (w.hub_vy - w.hardpoint_vel.y) * strut_scale;
        }

        // ---- 3D double-wishbone + steering tie-rod kinematics (an AI-lite car solves them on its outer step's first
        // sub-step only, the rear only when its travel has moved)
        let kin_reused = self.ai_lite_physics && !first_of_step && AI_LITE_LEVERS.kinematics_once_per_step;
        if v4_hubs && self.v4_susp.params.is_none() {
            self.build_v4_suspension();
        }
        if !kin_reused {
            let fr = self.tyre(0).data.front.radius;
            let rr = self.tyre(1).data.rear.radius;
            let (l0, l1, l2, l3) = (
                or_js(self.wheels[0].loaded_radius, fr),
                or_js(self.wheels[1].loaded_radius, fr),
                or_js(self.wheels[2].loaded_radius, rr),
                or_js(self.wheels[3].loaded_radius, rr),
            );
            // V4: the closed-form wishbones (the V3 table for an axle they cannot model)
            let v4_axles = if v4_hubs { self.v4_susp.params.as_ref().map(|p| &p.axles) } else { None };
            if let Some([ax, _]) = v4_axles {
                let z = [self.wheels[0].compression, self.wheels[1].compression];
                ax.solve_axle(z, -inp.steer * self.max_steer_rad, self.config.chassis.track_width_front, [l0, l1], &mut self.front_kin);
            } else {
                solve_axle_kinematics_3d(
                    &self.front_susp_hardpoints,
                    self.wheels[0].compression,
                    self.wheels[1].compression,
                    -inp.steer * self.max_steer_rad,
                    self.config.chassis.track_width_front,
                    l0,
                    l1,
                    &mut self.front_kin,
                );
            }
            let z_l = self.wheels[2].compression;
            let z_r = self.wheels[3].compression;
            let key = self.rear_kin_key;
            let cached = self.ai_lite_physics
                && AI_LITE_LEVERS.rear_kinematics_cache
                && (z_l - key[0]).abs() <= REAR_KIN_CACHE_M
                && (z_r - key[1]).abs() <= REAR_KIN_CACHE_M
                && (l2 - key[2]).abs() <= REAR_KIN_CACHE_M
                && (l3 - key[3]).abs() <= REAR_KIN_CACHE_M;
            if !cached {
                if let Some([_, ax]) = v4_axles {
                    ax.solve_axle([z_l, z_r], 0.0, self.config.chassis.track_width_rear, [l2, l3], &mut self.rear_kin);
                    if self.v4_solid_rear_axle.is_some() {
                        join_solid_axle([z_l, z_r], self.config.chassis.track_width_rear, &mut self.rear_kin);
                    }
                } else {
                    solve_axle_kinematics_3d(
                        &self.rear_susp_hardpoints,
                        z_l,
                        z_r,
                        0.0,
                        self.config.chassis.track_width_rear,
                        l2,
                        l3,
                        &mut self.rear_kin,
                    );
                }
                self.rear_kin_key = [z_l, z_r, l2, l3];
            }
        }

        // ---- suspension forces (+ = pushes the body up and the hub down)
        let v_pitch = 0.5
            * (0.5 * (self.wheels[0].compression_vel + self.wheels[1].compression_vel)
                - 0.5 * (self.wheels[2].compression_vel + self.wheels[3].compression_vel));
        for ai in 0..2 {
            let axle = &self.axles[ai];
            let s = &axle.spec;
            let d = &axle.dampers;
            let knee = d.fast_threshold_ms;
            let rebound_knee = d.fast_rebound_threshold_ms.unwrap_or(knee);
            let kin_axle = if ai == 0 { &self.front_kin } else { &self.rear_kin };
            let bs = &s.bump_stop;
            let free_travel = js::max(0.002, bs.range - bs.packer_gap.unwrap_or(0.0));
            // The bump rubber's damping is held to what the hub's explicit step follows (1 − c·h / m ≥ 0.65)
            let rubber_damp_max = (0.35 * axle.unsprung_mass) / h;
            // V4: where a solid axle's springs stand, it moves less than its wheels do as it tilts
            let solid = if ai == 1 && v4_hubs { self.v4_solid_rear_axle } else { None };
            let at_springs = solid.map(|s| {
                let (l, r) = (&self.wheels[2], &self.wheels[3]);
                [solid_axle_at(s, [l.compression, r.compression]), solid_axle_at(s, [l.compression_vel, r.compression_vel])]
            });
            for side in 0..2 {
                let w = &mut self.wheels[ai * 2 + side];
                let (z, zv) = at_springs.map_or((w.compression, w.compression_vel), |[z, v]| (z[side], v[side]));
                // The rocker's leverage: the wheel rate × leverage², the damper's force × leverage at the shaft speed ×
                // leverage, so its knee is the shaft's own. 1 at static ride height
                let mr = if side == 0 { kin_axle.left.motion_ratio_norm } else { kin_axle.right.motion_ratio_norm };
                let mut f = mr * mr * spring_force(w.spring_preload + z, &s.springs);
                let into_rubber = z - free_travel;
                if into_rubber > 0.0 {
                    f += if v4_hubs {
                        // V4: the rubber's elastic force here, its damping implicit in the hub solve
                        bs.rate * into_rubber + bs.progression * into_rubber * into_rubber
                    } else {
                        bump_rubber_force(bs, into_rubber, zv, rubber_damp_max)
                    };
                }
                if let Some(hard) = bs.hard_stop.as_ref()
                    && z > hard.range
                {
                    f += hard.rate * (z - hard.range);
                }
                let past_droop = -s.droop_travel - z;
                if past_droop > 0.0 {
                    f -= DROOP_STOP_RATE * past_droop + DROOP_STOP_DAMP * js::max(0.0, -zv);
                }
                if !v4_hubs {
                    f += mr * damper_force(&d.base, mr * zv, knee, rebound_knee);
                }
                w.suspension_force = f;
                w.bump_stop_travel = free_travel - z;
            }
            if let Some(s) = solid {
                let at_wheels = solid_axle_at(s, [self.wheels[2].suspension_force, self.wheels[3].suspension_force]);
                self.wheels[2].suspension_force = at_wheels[0];
                self.wheels[3].suspension_force = at_wheels[1];
            }
            let (lc, rc) = (self.wheels[ai * 2].compression, self.wheels[ai * 2 + 1].compression);
            let (lv, rv) = (self.wheels[ai * 2].compression_vel, self.wheels[ai * 2 + 1].compression_vel);
            let arb = s.arb * (lc - rc);
            let roll = damper_force(&d.roll, 0.5 * (lv - rv), knee, knee);
            let mut both = 0.0;
            if axle.heave_active {
                let heave = 0.5 * (lc + rc);
                let hv = 0.5 * (lv + rv);
                let hx = js::max(0.0, heave - axle.heave_free_m);
                let heave_knee = d.heave_fast_threshold_ms.unwrap_or(knee);
                let heave_rebound = d.heave_fast_rebound_threshold_ms.or(d.heave_fast_threshold_ms).unwrap_or(rebound_knee);
                let fh = (s.heave.rate + s.heave.progressive_rate.unwrap_or(0.0) * hx) * hx
                    + s.heave.packer_rate * js::max(0.0, heave - s.heave.packer_gap)
                    + damper_force(&d.heave, hv, heave_knee, heave_rebound);
                both = 0.5 * fh;
            }
            let fp = damper_force(&d.pitch, if ai == 0 { v_pitch } else { -v_pitch }, knee, knee);
            // Applied in the TS's order: ARB + roll, then heave, then pitch
            let l = &mut self.wheels[ai * 2];
            l.suspension_force += arb + roll;
            if axle.heave_active {
                l.suspension_force += both;
            }
            l.suspension_force += 0.5 * fp;
            let r = &mut self.wheels[ai * 2 + 1];
            r.suspension_force -= arb + roll;
            if axle.heave_active {
                r.suspension_force += both;
            }
            r.suspension_force += 0.5 * fp;
        }

        // ---- tyres: vertical, hubs, horizontal forces
        let mut tyre_torque = [0.0f64; 4];
        // V4: each belt's longitudinal step, a line in its rim's spin that the drivetrain's step solves with, and the
        // damping it puts on that spin (N m s)
        let mut belt_links: [Option<LongitudinalLink>; 4] = [None; 4];
        let mut rim_damping = [0.0f64; 4];
        // V4: each hub's road load, explicit link force and mass, for the axle solve
        let mut v4_hub_loads = [[0.0f64; 3]; 4];
        let mut across_jack = [0.0f64; 4];
        let mut ffb_mz = 0.0;
        let road_texture = ground.micro_texture() && !(self.ai_lite_physics && AI_LITE_LEVERS.skip_road_texture);
        let (ex, ey, ez) = (self.ex, self.ey, self.ez);
        // V4: the road's plane under the car, which each patch lies square below its wheel on
        let road_normal = if v4_hubs { self.v4_road_normal() } else { None };
        for i in 0..4 {
            let mut w = self.wheels[i].clone();
            let ax_i = if w.is_front { 0 } else { 1 };
            let kin = if w.is_front {
                if w.is_left { self.front_kin.left } else { self.front_kin.right }
            } else if w.is_left {
                self.rear_kin.left
            } else {
                self.rear_kin.right
            };
            let unsprung_mass = self.axles[ax_i].unsprung_mass;
            let wheel_inertia = self.axles[ax_i].wheel_inertia;
            let mut static_camber = self.axles[ax_i].spec.static_camber;
            if self.model == PhysicsModel::V4 {
                static_camber += self.v4_camber_trim_deg[ax_i];
            }
            let static_load = self.static_corner_load(w.is_front);
            let w_water_mm = self.wheel_water_depth_mm(i);
            let w_wetness = self.wheel_wetness(i);
            let vertical_rate = self.tyre_vertical_rate(&w);
            let twist_phi = if twisting { self.axle_twist_rad(w.is_front) } else { 0.0 };
            let tyre = &self.tyre_by_compound[self.tyre_index].1[ax_i];
            let geo = if w.is_front { &tyre.data.front } else { &tyre.data.rear };
            let geo_width = geo.width;
            let model = &tyre.data.model_data;
            let g = w.ground;
            // V4 (a brush tyre): its own belt, flat spots, water and tread condition
            let v4 = self.model == PhysicsModel::V4 && tyre.brush.is_some();
            // A tyre whose data states its growth with spin runs on the grown radius: contact, rolling radius and all
            let r0 = geo.radius + geo.radius_growth_per_rad_s.unwrap_or(0.0) * js::min(w.omega.abs(), MAX_GROWTH_SPIN_RADS);
            let d_r = if geo.radius_growth_per_rad_s.is_some() { 0.0 } else { tyre_centrifugal_growth_m(w.omega) };
            let mut flat_s = FlatSpotSample::default();
            let flat = if v4 {
                // V4: the 64-bin profile read through the patch
                let fs = self.v4_heat.flat[i].sample(w.rotation_rad, w.omega, r0, w.patch_half_length_m);
                flat_s.radius_drop_m = fs.radius_drop_m;
                flat_s.radius_drop_rate_ms = fs.radius_drop_rate_ms;
                fs.radius_drop_m > 0.0
            } else if w.flat_spot_severity > FLAT_SPOT_ACTIVE_SEVERITY {
                let wear = sectors_f64(&w.circumferential_wear);
                evaluate_flat_spot_geometry(w.flat_spot_severity, w.rotation_rad, w.omega, &wear, r0, w.patch_half_length_m, &mut flat_s);
                true
            } else {
                false
            };
            let flat_drop_m = if flat { flat_s.radius_drop_m } else { 0.0 };
            w.flat_spot_radius_drop_m = flat_drop_m;
            let r_eff = r0 - flat_drop_m;
            w.vertical_rate = vertical_rate;
            // V4: the belt on its sidewall, its springs at this pressure, its mass out of the hub's
            let belt = if v4 {
                // The tie, worked out again only when its inputs change
                let key = [self.tyre_index as u64, static_load.to_bits(), geo.radius.to_bits(), vertical_rate.to_bits()];
                let memo = &mut self.v4.belt_ties[i];
                if memo.key != key {
                    let t = tyre.brush.as_ref().and_then(|bt| v4_belt_relaxation_tie(tyre, bt, static_load, geo.radius, vertical_rate));
                    *memo = crate::v4::belt::BeltTieMemo { key, tie: t.map(|t| [t.cornering_stiffness, t.belt_sigma_m, t.loaded_radius_m]) };
                }
                let tie = memo.tie.map(|[cornering_stiffness, belt_sigma_m, loaded_radius_m]| BeltRelaxationTie { cornering_stiffness, belt_sigma_m, loaded_radius_m });
                Some(v4_belt(
                    geo.radius,
                    geo.rim_radius,
                    geo_width,
                    self.v4_tyre_mass_kg.map(|m| m[ax_i]),
                    self.v4_tyre_construction,
                    unsprung_mass,
                    wheel_inertia,
                    w.pressure_psi,
                    tyre.data.pressure_data.optimal_psi,
                    vertical_rate,
                    model.vertical_damping,
                    tie,
                ))
            } else {
                None
            };
            // The rim spins what of the wheel's inertia the belt does not
            self.v4.belt_spin_inertia[i] = belt.as_ref().map_or(0.0, |(bp, _)| bp.inertia[1]);

            // The solved upright's angle against the rack's nominal one: its Ackermann and bump steer, as toe-in
            let rack_steer = if w.is_front { -inp.steer * self.max_steer_rad } else { 0.0 };
            w.toe_rad = (if w.is_left { -1.0 } else { 1.0 }) * (kin.wheel_steer_rad - rack_steer) + self.damage_toe_rad[i];
            w.caster_trail_m = kin.kingpin_trail_m;
            w.scrub_radius_m = kin.kingpin_scrub_m;

            let mut fz = 0.0;
            let mut delta = 0.0;
            if w.grounded {
                // Road micro-texture (and any per-circuit concrete slab profile, off the pit lane) under the patch
                let profile = if g.surface == SurfaceKind::Pitlane { None } else { self.road_profile };
                let seam_scale = if self.ai_far_detail { 0.5 } else { 1.0 };
                let mut slope = RoadTextureSlope::default();
                let road_dz = if road_texture {
                    road_texture_height_m(w.hardpoint_world.x, w.hardpoint_world.z, w.patch_half_length_m, Some(&mut slope), profile, seam_scale)
                } else {
                    0.0
                };
                let road_vy = if road_texture { slope.dhdx * w.hardpoint_vel.x + slope.dhdz * w.hardpoint_vel.z } else { 0.0 };
                delta = r_eff - (w.hub_y - g.height - road_dz) * g.ny;
                let v_rel_n = w.hardpoint_vel.x * g.nx
                    + (w.hub_vy - road_vy) * g.ny
                    + w.hardpoint_vel.z * g.nz
                    + if flat { flat_s.radius_drop_rate_ms } else { 0.0 };
                if let Some((bp, bk)) = belt.as_ref() {
                    // V4: the tread in series with the sidewall, k_t = k_v k_z / (k_z − k_v), keeps the tyre's static rate;
                    // its damper takes the tyre's damping in the same share, c_v k_t / k_v (the sidewall's the rest,
                    // `v4_belt`), so the tyre keeps its damping too. Held to what the belt's explicit step follows
                    let b = &self.v4.belts[i];
                    let k_z = bk[2];
                    let k_t = w.vertical_rate * k_z / js::max(k_z - w.vertical_rate, 0.2 * k_z);
                    let c_t = if w.vertical_rate > 0.0 {
                        js::min(model.vertical_damping * k_t / w.vertical_rate, V4_TREAD_DAMP_STEP_MAX * bp.mass_kg / h)
                    } else {
                        0.0
                    };
                    let tread = delta - b.disp[2];
                    if tread > 0.0 {
                        fz = js::max(0.0, k_t * tread - c_t * (v_rel_n + b.vel[2]));
                    }
                } else if delta > 0.0 {
                    fz = js::max(0.0, w.vertical_rate * delta - model.vertical_damping * v_rel_n);
                }
            }
            w.fz = fz;
            step_kerb_hit(&mut w.kerb_hit, fz, w.grounded, static_load, h);
            w.deflection = js::max(0.0, delta);
            w.loaded_radius = r_eff - w.deflection + d_r * 0.25;
            w.rolling_radius = js::max(MIN_ROLLING_RADIUS_M, r_eff - w.deflection / 3.0);

            // Wheel frame on the contact plane: the solved upright's road-wheel angle, the setup's static toe and any
            // damage toe
            let static_toe = if w.is_front { self.static_toe_rad.front } else { self.static_toe_rad.rear };
            w.steer_rad = kin.wheel_steer_rad + (if w.is_left { -1.0 } else { 1.0 }) * (static_toe + self.damage_toe_rad[i]);
            if w.is_front && self.steer_compliance_rad_per_n > 0.0 {
                // The lateral force bends the steering toward straight; filtered (~15 ms) so the force loop stays stable.
                // V4: by its torque on the kingpin, which the tyre's own trail drops out of toward the limit
                let target = if v4 {
                    v4_compliance_rad(self.steer_compliance_rad_per_n, w.fy, self.v4.patch_mz[i], w.caster_trail_m, w.patch_half_length_m)
                } else {
                    -self.steer_compliance_rad_per_n * w.fy
                };
                w.compliance_rad += (target - w.compliance_rad) * js::min(1.0, h / STEER_COMPLIANCE_TAU_S);
                w.steer_rad += w.compliance_rad;
            }
            let axle_comp = &self.axle_compliance[ax_i];
            if axle_comp.active {
                let mut cs =
                    WheelComplianceState { camber_compliance_rad: w.camber_compliance_rad, rear_toe_compliance_rad: w.rear_toe_compliance_rad };
                step_wheel_compliance(&mut cs, axle_comp, w.is_left, w.fx, w.fy, h);
                w.camber_compliance_rad = cs.camber_compliance_rad;
                w.rear_toe_compliance_rad = cs.rear_toe_compliance_rad;
                if !w.is_front {
                    w.steer_rad += w.rear_toe_compliance_rad;
                }
            }
            let n = Vec3::new(g.nx, g.ny, g.nz);
            let mut fw = ez;
            fw.multiply_scalar(det64::cos(w.steer_rad)).add_scaled_vector(ex, det64::sin(w.steer_rad));
            fw.add_scaled_vector(n, -fw.dot(n)).normalize();
            let mut lw = Vec3::default();
            lw.cross_vectors(n, fw);
            let mut p = Vec3::new(w.hardpoint_world.x, if w.grounded { g.height } else { w.hub_y - r0 }, w.hardpoint_world.z);
            if let Some(road) = road_normal {
                // The patch's force acts square below the wheel, not plumb below it
                let mut d = Vec3::default();
                d.sub_vectors(w.hardpoint_world, p);
                let off = d.dot(road);
                d.add_scaled_vector(road, -off);
                p.add(d);
            }
            let mut r = Vec3::default();
            r.sub_vectors(p, self.position);
            let mut v = Vec3::default();
            v.cross_vectors(self.angular_velocity, r).add(self.velocity);
            let vx = v.dot(fw);
            let vy = v.dot(lw);
            let abs_vx = vx.abs();
            w.vx = vx;
            w.vy = vy;

            // Camber relative to the road, leaning toward +left (rad)
            let lean_body = det64::asin(clamp(ey.dot(lw), -1.0, 1.0)) - twist_phi;
            w.camber_left_rad = (if w.is_left { 1.0 } else { -1.0 }) * (static_camber * DEG2RAD + kin.upright_camber_rad)
                + lean_body
                + w.camber_compliance_rad;

            // Relaxation-length carcass: slip ratio and tan(slip angle), implicit in |vx|
            let rim = w.omega * w.rolling_radius;
            let vsx = rim - vx;
            w.slip_vel_x = vsx;
            // V4: the belt's own motion at the patch adds to the slip velocities
            let (vsx_p, vy_p) = if v4 {
                let pv = self.v4.belts[i].patch_velocity(w.rolling_radius, w.loaded_radius);
                (vsx - pv[0], vy + pv[1])
            } else {
                (vsx, vy)
            };
            // V4: how much of the slip this sub-step's lag takes up, per m/s of patch velocity (the patch's grip on the
            // belt's motion, solved implicitly in the belt)
            let mut v4_slip_gain = 0.0;
            if v4 {
                // V4: both slips relax exactly over about the patch half-length
                let lag = &mut self.v4.slip_lag;
                if fz > 0.0 && abs_vx >= V4_MIN_RELAX_SPEED_MS {
                    let v_reg = abs_vx;
                    let sigma = js::max(lc_track::enveloping::patch_half_length_m(r0, w.deflection), V4_MIN_RELAXATION_M);
                    let f = lc_math::relaxation_factor(v_reg, h, sigma);
                    v4_slip_gain = (1.0 - f) / v_reg;
                    let (long, lat) = hold_slips(vsx_p / v_reg, vy_p / v_reg);
                    lag.slip_long[i] = relax(lag.slip_long[i], long, f);
                    lag.slip_lat[i] = relax(lag.slip_lat[i], lat, f);
                } else if fz > 0.0 {
                    // Slower than that, the lag is the same law solved exactly, σ ds/dt = v_slip − |vx| s, with the
                    // real rolling speed: at rest it adds up the patch's slide, a deflection, so the tread holds the car
                    // by its static friction as the V3 tyre does (the TS tyre's carcass deflection). Relaxing at a
                    // floor speed instead let a braked car slide down a slope at a steady creep (1.2 mm/s on 10 %)
                    let sigma = js::max(lc_track::enveloping::patch_half_length_m(r0, w.deflection), V4_MIN_RELAXATION_M);
                    let f = lc_math::relaxation_factor(abs_vx, h, sigma);
                    // (1 − f) / |vx|, → h / σ at rest (series below x = 1e-4, where the difference loses its digits)
                    let x = abs_vx * h / sigma;
                    v4_slip_gain = if x < 1e-4 { (h / sigma) * (1.0 - 0.5 * x + x * x / 6.0) } else { (1.0 - f) / abs_vx };
                    (lag.slip_long[i], lag.slip_lat[i]) =
                        hold_slips(lag.slip_long[i] * f + v4_slip_gain * vsx_p, lag.slip_lat[i] * f + v4_slip_gain * vy_p);
                } else {
                    let air_decay = det64::exp(-h / AIR_SLIP_DECAY_TAU_S);
                    lag.slip_long[i] *= air_decay;
                    lag.slip_lat[i] *= air_decay;
                }
                w.slip_ratio = lag.slip_long[i];
                w.tan_slip_angle = lag.slip_lat[i];
            } else if fz > 0.0 {
                let (rx, ry) = if let Some(b) = tyre.brush.as_ref() {
                    // A brush tyre's lag: both slips follow over the same length, from its load and how far it has slid
                    let l = brush_relaxation_length(b, fz, w.combined_slip) * dynamic_bristle_relaxation_scale(tyre.fz0, tyre.fz0, w_wetness);
                    (l, l)
                } else {
                    let rx = model.relaxation_length_x * dynamic_bristle_relaxation_scale(fz, tyre.fz0, w_wetness);
                    let ry = model.relaxation_length_y
                        * tyre_cornering_stiffness_load_factor(tyre, fz)
                        * dynamic_bristle_relaxation_scale(tyre.fz0, tyre.fz0, w_wetness);
                    (rx, ry)
                };
                w.slip_ratio = (w.slip_ratio + (h * vsx) / rx) / (1.0 + (h * abs_vx) / rx);
                w.tan_slip_angle = (w.tan_slip_angle + (h * vy) / ry) / (1.0 + (h * abs_vx) / ry);
                w.slip_ratio = clamp(w.slip_ratio, -5.0, 5.0);
                w.tan_slip_angle = clamp(w.tan_slip_angle, -5.0, 5.0);
            } else {
                let air_decay = det64::exp(-h / AIR_SLIP_DECAY_TAU_S);
                w.slip_ratio *= air_decay;
                w.tan_slip_angle *= air_decay;
            }
            w.slip_angle_rad = det64::atan(w.tan_slip_angle);

            let mut fx = 0.0;
            let mut fy = 0.0;
            // V4: the water under each strip
            let mut wv4: Option<WetV4Output> = None;
            // V4: the brush's longitudinal and cornering slip stiffness this sub-step, and total patch sliding power
            let mut output_mz = 0.0;
            let mut v4_stiffness = [0.0f64; 2];
            let mut v4_patch_power_w = 0.0;
            // The driver's share of this wheel's steer angle (the rest is toe and compliance)
            let cmd_steer_rad = if w.is_front { -inp.steer * self.max_steer_rad } else { 0.0 };
            if fz > 0.0 {
                let td = &tyre.data;
                let cam = &td.camber_data;
                let inward = if w.is_left { -1.0 } else { 1.0 };
                let mut sh = w.band_load_shares;
                compute_band_load_shares(
                    &mut sh,
                    inward * w.camber_left_rad,
                    w.pressure_psi,
                    td.pressure_data.optimal_psi,
                    td.thermal_data.pressure_heat.as_ref().map_or(0.0, |p| p.crown_gain),
                    tyre_centrifugal_growth_m(w.omega),
                    td.thermal_data.strip_camber_shift.unwrap_or(STRIP_CAMBER_SHIFT),
                    (inward * w.fy) / js::max(500.0, fz),
                );
                w.band_load_shares = sh;
                let k = if tyre.brush.is_some() { GRIP_TEMP_SURFACE_SHARE } else { 1.0 };
                let g0 = tyre.thermal.evaluate(w.band_carcass_temps_c[0] + k * (w.band_temps_c[0] - w.band_carcass_temps_c[0]));
                let g1 = tyre.thermal.evaluate(w.band_carcass_temps_c[1] + k * (w.band_temps_c[1] - w.band_carcass_temps_c[1]));
                let g2 = tyre.thermal.evaluate(w.band_carcass_temps_c[2] + k * (w.band_temps_c[2] - w.band_carcass_temps_c[2]));
                let thermal_raw = sh[0] * g0 + sh[1] * g1 + sh[2] * g2;
                // The compound's own curve is V4's one law of grip against temperature; V3 adds a sliding-overheat law
                let dry_overheat_raw = if self.model == PhysicsModel::V4 {
                    1.0
                } else {
                    evaluate_dry_overheat_grip(
                        &w.band_temps_c,
                        &w.band_flash_c,
                        &w.band_carcass_temps_c,
                        &sh,
                        tyre.peak_window_c[1],
                        tyre.dry_overheat_sensitivity,
                    )
                };
                let thermal = realism_thermal_grip(thermal_raw * dry_overheat_raw, &self.realism);
                let pressure_grip = tyre_pressure_grip(&td.pressure_data, w.pressure_psi);
                w.thermal_grip = thermal;
                // Wear, graining, blistering, dirt and flat-spots
                let tread_grip = if v4 {
                    // V4: curing, the blister cliff and graining, below
                    1.0
                } else if tyre.brush.is_some() {
                    1.0 / (1.0 + 0.2 * w.blister_level)
                } else {
                    (1.0 - 0.08 * w.grain_level) * (1.0 - 0.12 * w.blister_level)
                };
                let wg = w.band_wear_grip;
                let hg = w.band_heat_grip;
                let life_grip = sh[0] * wg[0] * hg[0] + sh[1] * wg[1] * hg[1] + sh[2] * wg[2] * hg[2];
                let degradation = life_grip * tread_grip * (1.0 - 0.18 * w.dirty_level) * (1.0 - 0.05 * w.flat_spot_severity);
                w.condition_grip = thermal * pressure_grip * degradation;
                // Water: the tyre's response and the surface's
                let severity = self.realism.wet_severity;
                let traits = td.wet_traits.as_ref().unwrap_or(&SLICK_TRAITS);
                if v4 && w_water_mm > 0.0 {
                    let wi = WetV4Input {
                        fz,
                        shares: sh,
                        half_length_m: lc_track::enveloping::patch_half_length_m(r0, w.deflection),
                        width_m: geo_width,
                        pressure_psi: w.pressure_psi,
                        water_mm: w_water_mm,
                        speed_ms: abs_vx,
                        wear: w.wear,
                        severity,
                    };
                    wv4 = Some(wet_v4(traits, &wi));
                }
                let wet = if w_water_mm > 0.0 {
                    // V4: the film's grip; its aquaplaning is the strips' lift, in the brush
                    let film = if let Some(o) = wv4.as_ref() { o.film_grip } else { wet_grip_factor(traits, w_water_mm, abs_vx, severity, w.wear) };
                    film * surface_wet_multiplier(g.props.wet_friction, w_wetness, severity)
                } else {
                    1.0
                };
                let wlf_mult = if w_wetness > 0.0 {
                    evaluate_wlf_grip_multiplier(traits, w.surface_temp_c, js::hypot(vsx, vy), fz, w_wetness)
                } else {
                    1.0
                };
                let mut base = thermal * wlf_mult * pressure_grip * degradation * g.grip * self.wheel_evo_grip[i] * wet * self.damage_grip[i];
                if v4 {
                    let c = &self.v4_heat.corners[i];
                    base *= tread_condition_grip(c.xi_cure, w.grain_level, w.blister_level, &tyre.v4_cure);
                }

                // V4: camber's own slip, fading in with rolling
                let v4_tan_camber =
                    if v4 { det64::sin(w.camber_left_rad) * cam.camber_gain * js::min(1.0, abs_vx / CAMBER_THRUST_FULL_MS) } else { 0.0 };
                // Camber grip: leaning into the force direction (force opposes the slip); V4's sign turns smoothly
                let force_sign = if v4 {
                    -smooth_sign(w.tan_slip_angle - v4_tan_camber, V4_FORCE_SIGN_EPS)
                } else if w.tan_slip_angle > 0.0 {
                    -1.0
                } else {
                    1.0
                };
                let g_into = w.camber_left_rad * force_sign;
                let camber_grip = if let Some(l) = tyre.camber_lut.as_ref() {
                    clamp(l.evaluate(-g_into * RAD2DEG), 0.6, 1.1)
                } else {
                    clamp(1.0 + cam.dcamber0 * g_into + cam.dcamber1 * g_into * g_into, 0.7, 1.1)
                };
                let g_abs = w.camber_left_rad.abs();
                let camber_grip_x = clamp(1.0 + cam.dcamber0_x * g_abs + cam.dcamber1_x * g_abs * g_abs, 0.7, 1.1);
                // Peak μ at this load
                let d_y = tyre_peak_mu(tyre, fz, TyreAxis::Y);
                let d_x = tyre_peak_mu(tyre, fz, TyreAxis::X);
                // Each strip carries its share of the load on a third of the width
                let strip = strip_load_grip(&sh, g0, g1, g2, thermal_raw);
                let brake_mod = if w.slip_ratio < 0.0 { 1.0 + tyre.brake_dx_mod } else { 1.0 };
                let mut mu_y = d_y * base * camber_grip * strip;
                let mut mu_x = d_x * brake_mod * base * camber_grip_x * strip;

                let tan_peak;
                let s;
                let cfa;
                let cfk;
                let mut v4o = BrushV4Output::default();
                let mut v4_half_length_m = 0.0;
                if let (true, Some(bt)) = (v4, tyre.brush.as_ref()) {
                    // V4: the three-strip brush on the lagged slips, the belt's motion and the road's unevenness
                    tan_peak = brush_peak_slip_tan(bt, fz, base, w.pressure_psi / td.pressure_data.optimal_psi) * (1.0 + w.grain_level);
                    let dz = self.v4.strip_dz[i];
                    // Lifted strips shed their grip load; the water wedge shortens the patch
                    let (grip_load, grip_shares, length_scale) =
                        wv4.as_ref().map_or((1.0, sh, 1.0), |o| (o.grip_load_share, o.grip_shares, o.half_length_scale));
                    v4_half_length_m = lc_track::enveloping::patch_half_length_m(r0, w.deflection) * length_scale;
                    // The brush's strips peak together at the data's peak slip, its small-slip stiffness the compound's
                    let bp = BrushV4Params {
                        tan_peak,
                        long_stiffness_mult: bt.long_stiffness_mult,
                        half_length_m: v4_half_length_m,
                        width_m: geo_width,
                        slide: tyre.v4_slide.built(self.v4_tyre_construction).at(w_wetness),
                        strip_rate_n_m: w.vertical_rate / 3.0,
                    };
                    if abs_vx < V4_MIN_RELAX_SPEED_MS {
                        // At walking pace the lag is a deflection the tread stores: no more than it can hold
                        let (k, t) = stored_slip(&bp, bt.exponent, w.slip_ratio, w.tan_slip_angle, js::hypot(vsx, vy), V4_MIN_RELAX_SPEED_MS);
                        self.v4.slip_lag.slip_long[i] = k;
                        self.v4.slip_lag.slip_lat[i] = t;
                        w.slip_ratio = k;
                        w.tan_slip_angle = t;
                        w.slip_angle_rad = det64::atan(t);
                    }
                    let bi = BrushV4Input {
                        fz: fz * grip_load,
                        mu_x,
                        mu_y,
                        kappa: w.slip_ratio,
                        tan_alpha: w.tan_slip_angle,
                        tan_alpha_camber: v4_tan_camber,
                        inward,
                        shares: grip_shares,
                        // The probe's strips run right to left; a left wheel's inner strip is its right one
                        strip_dz: if w.is_left { dz } else { [dz[2], dz[1], dz[0]] },
                        vsx: vsx_p,
                        vsy: vy_p,
                        surface_ms: rim,
                    };
                    brush_v4_curve(&bp, Some(bt), &bi, &mut v4o);
                    // The strips' sliding work, for the heat step and lockup flat-spot abrasion
                    for st in 0..3 {
                        self.v4.strip_energy_j[i][st] += v4o.strip_power_w[st] * h;
                        v4_patch_power_w += v4o.strip_power_w[st];
                    }
                    fx = v4o.fx;
                    fy = v4o.fy;
                    s = v4o.slip_norm;
                    cfa = v4o.cornering_stiffness;
                    cfk = v4o.long_stiffness;
                    v4_stiffness = [v4o.long_stiffness, v4o.cornering_stiffness];
                } else if let Some(bt) = tyre.brush.as_ref() {
                    // Peak slip angle from the load, the grip state and the pressure; a grained tread peaks later
                    tan_peak = brush_peak_slip_tan(bt, fz, base, w.pressure_psi / td.pressure_data.optimal_psi) * (1.0 + w.grain_level);
                    // Camber thrust (toward the lean) as a shift of the slip angle, fading in with rolling
                    let camber_shift = det64::sin(w.camber_left_rad) * cam.camber_gain * js::min(1.0, abs_vx / CAMBER_THRUST_FULL_MS);
                    let eff_slip_angle =
                        clamp(det64::atan(w.tan_slip_angle) - camber_shift, -MAX_EFF_SLIP_ANGLE_RAD, MAX_EFF_SLIP_ANGLE_RAD);
                    let tan_eff = det64::tan(eff_slip_angle);
                    let mut brush = BrushForces::default();
                    brush_forces(bt, w.slip_ratio, tan_eff, tan_peak, &mut brush);
                    s = brush.slip_norm;
                    // A brush tyre loses grip with its sliding speed
                    let speed_grip = brush_speed_grip(bt, js::hypot(vsx, vy), s);
                    mu_y *= speed_grip;
                    mu_x *= speed_grip;
                    fx = mu_x * fz * brush.fx;
                    fy = -mu_y * fz * brush.fy;
                    cfa = mu_y * fz * brush_slip_stiffness(bt, tan_peak);
                    cfk = mu_x * fz * brush_slip_stiffness(bt, tan_peak / bt.long_stiffness_mult);
                } else {
                    // Peak slip angle at this load; a warm carcass is softer, so it peaks later
                    tan_peak = tyre_peak_slip_tan(tyre, fz) / tyre_carcass_stiffness_factor(&td.thermal_data, w.core_temp_c);
                    // Camber thrust (toward the lean) as an equivalent slip-angle shift
                    let gc = clamp(w.camber_left_rad, -tyre.camber_thrust_limit, tyre.camber_thrust_limit);
                    let thrust = cam.camber_gain * (cam.contact_camber_c1 * gc - cam.contact_camber_c2 * gc * gc * gc);
                    let bc = tyre.b * tyre.c;
                    let tan_eff = w.tan_slip_angle - (thrust * tan_peak) / js::max(1e-3, mu_y * bc);
                    // Combined slip
                    let mut comb = CombinedSlip::default();
                    combined_slip_forces(tyre, model, w.slip_ratio / tyre.peak_slip_ratio, tan_eff / tan_peak, &mut comb);
                    fx = mu_x * fz * comb.fx;
                    fy = -mu_y * fz * comb.fy;
                    s = js::hypot(comb.sx, comb.sy);
                    cfa = (mu_y * fz * bc) / tyre.tan_peak_angle;
                    cfk = (mu_x * fz * bc) / tyre.peak_slip_ratio;
                    w.cornering_stiffness = (mu_y * fz * bc) / tan_peak;
                }
                if tyre.brush.is_some() {
                    w.cornering_stiffness = cfa;
                }
                w.mu_y = mu_y;
                w.mu_x = mu_x;
                w.grip_state = base;
                // What the aids and the drivers aim at. V4: where the force is highest (the data's peak, V4's tyres
                // carrying no fullness); V3: the data's peak, as the TS car
                let peak_share = if v4 { tyre.brush.as_ref().map_or(1.0, BrushTyre::force_peak_share) } else { 1.0 };
                let tan_aim = tan_peak * peak_share;
                w.peak_slip_angle_rad = det64::atan(tan_aim);
                if let Some(bt) = tyre.brush.as_ref() {
                    w.peak_brake_slip_ratio = brush_peak_brake_slip_ratio(tan_aim, bt.long_stiffness_mult);
                    w.peak_drive_slip_ratio = brush_peak_drive_slip_ratio(tan_aim, bt.long_stiffness_mult);
                } else {
                    w.peak_brake_slip_ratio = tyre.peak_slip_ratio;
                    w.peak_drive_slip_ratio = tyre.peak_slip_ratio;
                }
                w.combined_slip = s;
                w.slip_of_peak = s / peak_share;

                // Low-speed contact damping (keeps a parked car from ringing on the carcass spring)
                let max_x = mu_x * fz;
                let max_y = mu_y * fz;
                let inv_max_x = if max_x > 0.0 { 1.0 / max_x } else { 0.0 };
                let inv_max_y = if max_y > 0.0 { 1.0 / max_y } else { 0.0 };
                let slip_use = js::hypot(fx * inv_max_x, fy * inv_max_y);
                let fade = js::max(0.0, 1.0 - abs_vx / LOW_SPEED_FADE_MS);
                let mut use_ = slip_use;
                if fade > 0.0 {
                    fx += fade * LOW_SPEED_DAMPING * mu_x * fz * vsx;
                    fy -= fade * LOW_SPEED_DAMPING * mu_y * fz * vy;
                    // V4: a tread that slides holds no more than sliding leaves it. Damped up to the whole peak, a wheel
                    // spinning on the spot, or a car at 80 degrees to its travel, had all of its grip back
                    let most = if s > 1.0 && v4o.sliding_grip > 0.0 { v4o.sliding_grip } else { 1.0 };
                    let limit = js::max(most, slip_use);
                    use_ = js::hypot(fx * inv_max_x, fy * inv_max_y);
                    if use_ > limit {
                        fx *= limit / use_;
                        fy *= limit / use_;
                    }
                }
                // Telemetry only: share of the friction ellipse in use (1 = on it)
                w.circle_fraction = js::min(use_, 1.0);

                // Self-aligning moment: pneumatic trail collapsing toward the limit and over standing water
                let wet_trail_mult = if !v4 && w_water_mm > 0.0 { wet_pneumatic_trail_scale(traits, w_water_mm, abs_vx, w.wear) } else { 1.0 };
                // The pneumatic trail at zero slip is a third of the patch half-length, or the tyre's own share of it
                w.patch_half_length_m = contact_half_length_m(r0, w.deflection);
                let trail0 = model.trail_share.map_or(w.patch_half_length_m / 3.0, |t| w.patch_half_length_m * t);
                if v4 {
                    // V4: the patch's bare brush aligning moment drives the belt and steering compliance; the rack feels
                    // the progressive blended trail on the same wet-shortened patch half-length (wet loss applied once).
                    self.v4.patch_mz[i] = v4o.mz_align;
                    w.mz = v4o.mz_align;
                    w.mz_rack = -v4o.fy * rack_pneumatic_trail(v4_half_length_m, v4o.slip_norm);
                    // Keep the measured rack and patch channels intact. Shape only what goes to the wheel.
                    if w.is_front {
                        let theta = crate::v4::brush_v4::rack_output_theta(v4o.slip_norm);
                        output_mz = if theta == v4o.slip_norm { w.mz_rack } else { -v4o.fy * rack_pneumatic_trail(v4_half_length_m, theta) };
                    }
                    w.mx = v4o.mx_overturn;
                    w.pneumatic_trail_m = v4o.pneumatic_trail_m;
                    w.sliding_fraction = v4o.sliding_fraction;
                } else {
                    w.mz = -fy * trail0 * wet_trail_mult * js::max(0.0, 1.0 - s);
                    // The rack's: the same trail, falling away earlier toward the limit
                    w.mz_rack = -fy * trail0 * wet_trail_mult * rack_trail_share(s, false);
                    let sigma_y0 = if let Some(bt) = tyre.brush.as_ref() {
                        brush_relaxation_length(bt, fz, 0.0)
                    } else {
                        model.relaxation_length_y * tyre_cornering_stiffness_load_factor(tyre, fz)
                    };
                    w.mx = compute_overturning_moment_nm(fz, fy, geo_width, inward, &sh, cfa, sigma_y0);
                }

                // Patch twist (parking torque)
                let patch_b = PATCH_HALF_WIDTH_SHARE * geo_width;
                let k_twist =
                    patch_twist_stiffness(cfa, cfk, model.relaxation_length_y, model.relaxation_length_x, w.patch_half_length_m, patch_b);
                let max_twist = if k_twist > 0.0 {
                    (0.5 * (mu_x + mu_y) * fz * spin_friction_arm_m(w.patch_half_length_m, patch_b)) / k_twist
                } else {
                    0.0
                };
                // The wheel's yaw rate over the road: the driver's steering, the toe / compliance angle's own change, and
                // the body's yaw
                let own_steer_delta = if w.twist_steer_rad.is_finite() { w.steer_rad - cmd_steer_rad - w.twist_steer_rad } else { 0.0 };
                let psi_rate = (if w.is_front { self.cmd_steer_rate_rad_s } else { 0.0 }) + own_steer_delta / h + self.angular_velocity.dot(n);
                w.twist_rad = step_patch_twist(w.twist_rad, psi_rate * h, abs_vx * h, w.patch_half_length_m, max_twist);
                let twist_rate = psi_rate - (abs_vx / js::max(1e-3, w.patch_half_length_m)) * w.twist_rad;
                let m_twist_max = k_twist * max_twist;
                w.mz_twist = -clamp(k_twist * (w.twist_rad + PATCH_TWIST_DAMPING_S * twist_rate), -m_twist_max, m_twist_max);
                // Parked hysteresis damping fades out once rolling; the car body keeps `mz_twist` untouched
                w.mz_twist_rack = if fade > 0.0 {
                    -clamp(k_twist * (w.twist_rad + fade * PATCH_TWIST_DAMPING_S * twist_rate), -m_twist_max, m_twist_max)
                } else {
                    -clamp(k_twist * w.twist_rad, -m_twist_max, m_twist_max)
                };
            } else {
                w.combined_slip = 0.0;
                w.slip_of_peak = 0.0;
                w.circle_fraction = 0.0;
                w.patch_half_length_m = 0.0;
                w.cornering_stiffness = 0.0;
                w.mz = 0.0;
                w.mz_rack = 0.0;
                w.mz_twist = 0.0;
                w.mz_twist_rack = 0.0;
                w.twist_rad = 0.0;
                w.mx = 0.0;
                w.pneumatic_trail_m = 0.0;
                w.sliding_fraction = 0.0;
                if v4 {
                    self.v4.patch_mz[i] = 0.0;
                }
            }
            w.twist_steer_rad = w.steer_rad - cmd_steer_rad;
            let mut fz_hub = fz;
            if let Some((bp, bk)) = belt.as_ref() {
                // V4: the road's loads drive the belt; the wheel's spin, the hub and the body feel its sidewall
                let rl = w.loaded_radius;
                // The belt rides the hub's accelerating frame: its weight and inertia along the normal
                let fz_frame = -bp.mass_kg * (self.v4.hub_acc[i] + G) * g.ny;
                let loads = BeltLoads { force: [fx, fy, fz + fz_frame], moment: [rl * fy + w.mx, -w.rolling_radius * fx, w.mz] };
                let b = &mut self.v4.belts[i];
                let pc = PatchCoupling {
                    c_long: v4_stiffness[0] * v4_slip_gain,
                    c_lat: v4_stiffness[1] * v4_slip_gain,
                    r_roll: w.rolling_radius,
                    r_loaded: rl,
                };
                let (rr, link) = b.step_coupled_rim(bp, bk, &loads, w.omega, h, &pc);
                // The rim's torque from the belt at its spin unchanged, and how it falls as the rim's spin rises: the
                // hub's longitudinal pull is the belt's at the rim's spin before the step (the rim's own change reaches
                // it the next step)
                tyre_torque[i] = rr.my_rim;
                if let Some(l) = link {
                    rim_damping[i] = js::max(0.0, -l.torque[1]);
                }
                belt_links[i] = link;
                fx = rr.fx_rim;
                fy = rr.fy_rim;
                fz_hub = rr.fz_rim;
                // The hub takes the rim's yaw moment; the rack keeps the patch's aligning moment. The rim's carries the
                // spinning belt's roll-yaw precession (its roll mode rung by the road's lateral load), 30-120 Hz that
                // a static rack, with no steering column, inertia or friction to filter it, passed to the wheel five
                // times as rough as the V3 rack (one Istanbul lap); the patch's moment keeps everything below 12 Hz
                w.mz = rr.mz_rim;
                // The sidewall's roll moment less the lateral force's own lever, and the load off the belt's lateral shift
                w.mx = rr.mx_rim - rl * rr.fy_rim + fz * (b.disp[1] + rl * b.rot[0]);
            } else {
                tyre_torque[i] = -fx * w.rolling_radius;
            }
            // Per-wheel hydrodynamic water-wedge drag: acts on the hub/chassis
            let hydro_drag = if v4 {
                // V4: the water the tread cannot clear, ploughed
                w.hydroplane_ratio = wv4.as_ref().map_or(0.0, |o| o.hydroplane_ratio);
                w.water_flux = wv4.as_ref().map_or(0.0, |o| o.water_flux_l_s);
                if vx > 0.5 { wv4.as_ref().map_or(0.0, |o| o.drag_n) } else { 0.0 }
            } else if w_water_mm > 0.0 && vx > 0.5 {
                hydrodynamic_drag_n(w_water_mm, abs_vx, geo_width, fz)
            } else {
                0.0
            };
            fx -= hydro_drag;
            w.fx = fx;
            w.fy = fy;
            // Rack torque: each front tyre's road loads about its kingpin axis, plus the flat-spot shake
            if w.is_front {
                let kp_geo = KingpinGeometry {
                    kpi_rad: kin.kpi_rad,
                    caster_rad: kin.caster_rad,
                    scrub_radius_m: kin.kingpin_scrub_m,
                    caster_trail_m: kin.kingpin_trail_m,
                };
                let inboard = if w.is_left { -1.0 } else { 1.0 };
                let loads = TyreLoads { fx, fy, fz, mz: (if v4 { output_mz } else { w.mz_rack }) + w.mz_twist_rack, mx: w.mx };
                let tyre_kingpin_nm = kingpin_moment_nm(ex.to_array(), ey.to_array(), ez.to_array(), n.to_array(), fw.to_array(), lw.to_array(), inboard, w.steer_rad, w.loaded_radius, &kp_geo, &loads);
                w.gyro_steer_nm = self.wheel_gyro_steer_nm(&w, fw);
                // A kerb's hit pushes the patch back at the scrub radius
                let kerb_strike_nm = if w.kerb_hit.hit_n != 0.0 {
                    let kl = TyreLoads { fx: -KERB_STRIKE_FX_PER_N * w.kerb_hit.hit_n, fy: 0.0, fz: 0.0, mz: 0.0, mx: 0.0 };
                    kingpin_moment_nm(ex.to_array(), ey.to_array(), ez.to_array(), n.to_array(), fw.to_array(), lw.to_array(), inboard, w.steer_rad, w.loaded_radius, &kp_geo, &kl)
                } else {
                    0.0
                };
                // V4's flat shakes the rack through the belt and the load; no synthetic thump on top
                let flat_shake_nm = if !v4 && w.flat_spot_severity > FLAT_SPOT_ACTIVE_SEVERITY && w.grounded && fz > 0.0 {
                    let wear = sectors_f64(&w.circumferential_wear);
                    FLAT_SPOT_SYNTHETIC_FFB_SHARE * flat_spot_thump_nm(w.flat_spot_severity, w.rotation_rad, w.omega, static_load, &wear)
                } else {
                    0.0
                };
                ffb_mz += (tyre_kingpin_nm + flat_shake_nm + w.gyro_steer_nm + kerb_strike_nm) * kin.tie_rod_leverage_norm;
            }

            // Loose ground (gravel, grass) ploughs against the contact patch's motion, outside the friction circle
            let mut drag_x = 0.0;
            let mut drag_y = 0.0;
            let patch_speed = js::hypot(vx, vy);
            let drag_n = surface_drag_n(g.props.rolling_resistance, fz, patch_speed);
            if drag_n > 0.0 {
                drag_x = (-drag_n * vx) / patch_speed;
                drag_y = (-drag_n * vy) / patch_speed;
            }

            // Tyre forces reach the body through the links: across at the contact patch, and up / down as the links'
            // jacking force
            let mut f = fw;
            f.multiply_scalar(fx + drag_x).add_scaled_vector(lw, fy + drag_y);
            self.add_force_at(f, p);
            let mz_body = w.mz + w.mz_twist;
            if mz_body != 0.0 {
                self.torque.add_scaled_vector(n, mz_body);
            }
            if w.mx != 0.0 {
                self.torque.add_scaled_vector(fw, w.mx);
            }
            if twisting {
                let tz = self.roll_moment_of(f, p) + mz_body * n.dot(ez) + w.mx * fw.dot(ez);
                if w.is_front {
                    self.roll_torque_front += tz;
                } else {
                    self.roll_torque_rear += tz;
                }
            }
            // Contact force in the body frame, inboard (body +X is inboard on the right) and forward
            let in_x = if w.is_left { -1.0 } else { 1.0 };
            let f_in = in_x * (f.dot(ex) + fz_hub * n.dot(ex));
            let f_fwd = f.dot(ez) + fz_hub * n.dot(ez);
            let t_drive = w.drive_torque_nm.abs();
            let f_drive = if t_drive > 0.0 { (t_drive / (t_drive + w.brake_torque_nm)) * (fx + hydro_drag) * fw.dot(ez) } else { 0.0 };
            // The unsprung mass's own inertia acts at the hub
            let sf_in = in_x * self.body_specific_force.dot(ex);
            let sf_fwd = self.body_specific_force.dot(ez);
            let jack = f_in * kin.contact_inboard_per_bump + (f_fwd - f_drive) * kin.contact_forward_per_bump + f_drive * kin.hub_forward_per_bump
                - unsprung_mass * (sf_in * kin.hub_inboard_per_bump + sf_fwd * kin.hub_forward_per_bump);

            // Hub: tyre normal force up; spring, damper and link forces down, and up on the body at the hardpoint
            let link = w.suspension_force - jack;
            let hub_mass = belt.as_ref().map_or(unsprung_mass, |(bp, _)| unsprung_mass - bp.mass_kg);
            if v4 {
                self.v4.strip_time_s[i] += h;
                // A locked wheel scrubs the tread under its patch: r0 matches sample(), hub vx preserves lock
                // detection, v4_patch_power_w uses actual sliding patch force and slip velocity, gated by wear scale.
                self.v4_heat.flat[i].abrade(
                    w.rotation_rad,
                    w.omega,
                    r0,
                    vx,
                    w.slip_ratio,
                    v4_patch_power_w,
                    w.patch_half_length_m,
                    self.realism.tyre_wear_scale,
                    h,
                );
            }
            if v4_hubs {
                v4_hub_loads[i] = [fz_hub, link, hub_mass];
                if self.v4_solid_rear_axle.is_some() && !w.is_front {
                    across_jack[i] = f_in * kin.contact_inboard_per_bump - unsprung_mass * sf_in * kin.hub_inboard_per_bump;
                }
            } else {
                let hub_acc = (fz_hub * g.ny - link * ey.y) / hub_mass - G;
                if v4 {
                    self.v4.hub_acc[i] = hub_acc;
                }
                w.hub_vy += hub_acc * h;
                w.hub_y += w.hub_vy * h;
                let f2 = Vec3::new(fz_hub * g.nx, link * ey.y, fz_hub * g.nz);
                let hw = w.hardpoint_world;
                self.add_force_at(f2, hw);
                if twisting {
                    let tz = self.roll_moment_of(f2, hw);
                    if w.is_front {
                        self.roll_torque_front += tz;
                    } else {
                        self.roll_torque_rear += tz;
                    }
                }
            }
            self.wheels[i] = w;
        }
        if v4_hubs {
            if self.v4_solid_rear_axle.is_some() {
                // A solid axle takes its lateral force to the body in one place, on the centreline: it tilts the axle, and
                // doesn't lift the body as a loaded wheel's own arm does
                let lift = 0.5 * (across_jack[2] + across_jack[3]);
                v4_hub_loads[2][1] += lift;
                v4_hub_loads[3][1] += lift;
            }
            self.v4_step_hubs(h, twisting, &v4_hub_loads, &strut_scales);
        }
        if v4_hubs {
            self.add_mass_moments_v4(h, twisting);
        } else if self.config.chassis.unsprung_inertia_at_hubs == Some(true) {
            self.add_hub_inertia_moments(h, twisting);
        }
        if twisting {
            self.step_chassis_twist(h);
        }
        // The rim feels the driver's share of the rack torque, the power steering's assist taking the rest
        let driver_nm = driver_rack_torque_nm(ffb_mz, self.velocity.dot(self.ez), self.power_steering.as_ref());
        let u = driver_nm / self.ffb_reference_nm;
        self.telemetry.ffb_torque_norm = if self.model == PhysicsModel::V4 && u.abs() > 0.70 {
            let d = u.abs() - 0.70;
            u.signum() * (0.70 + 0.30 * d / (0.30 + d))
        } else {
            clamp(u, -1.0, 1.0)
        };
        self.ffb_sum += self.telemetry.ffb_torque_norm;
        self.ffb_samples += 1;
        self.ffb_step_sum += self.telemetry.ffb_torque_norm;
        self.ffb_step_samples += 1;

        // ---- drivetrain, brakes and wheel spin
        self.solve_drivetrain(h, inp, &tyre_torque, &rim_damping, ers_brake_ahead_at);
        for (i, link) in belt_links.iter().enumerate() {
            if let Some(l) = link {
                let omega = self.wheels[i].omega;
                self.v4.belts[i].finish_longitudinal(l, omega, h);
            }
        }

        // ---- aero, then the plank if the floor reaches the road
        if self.config.aero.rh_map.is_some() {
            self.apply_map_aero(h);
        } else if self.model == PhysicsModel::V4 {
            self.apply_aero_v4(h);
        } else {
            self.apply_aero(h);
        }
        self.apply_plank_contact(h, first_of_step, ground);

        // ---- gravity and integration
        // Acceleration less gravity, for the next sub-step's unsprung inertia
        self.body_specific_force =
            Vec3::new(self.force.x / self.total_mass_kg, self.force.y / self.sprung_mass_kg, self.force.z / self.total_mass_kg);
        self.force.y -= self.sprung_mass_kg * G;
        // The fuel's weight acts at the tank, not at the CG: the moment of that offset (V4's is in its mass moments)
        if !v4_hubs
            && let Some(tank) = self.config.chassis.fuel_tank.as_ref()
            && self.fuel_kg > 0.0
        {
            let mut r = Vec3::new(0.0, tank.y, tank.z);
            r.apply_quaternion(self.quaternion);
            let mut t = Vec3::default();
            t.cross_vectors(r, Vec3::new(0.0, -self.fuel_kg * G, 0.0));
            self.torque.add(t);
        }
        self.velocity.x += (self.force.x / self.total_mass_kg) * h;
        self.velocity.z += (self.force.z / self.total_mass_kg) * h;
        self.velocity.y += (self.force.y / self.sprung_mass_kg) * h;
        self.wall_prev_cg = self.position;
        self.wall_prev_quat = self.quaternion;
        let vel = self.velocity;
        self.position.add_scaled_vector(vel, h);

        // ω̇ = I⁻¹(τ − ω × (Iω + h)), with I in body axes and h the spinning wheels' angular momentum (body frame)
        let mut qd = self.quaternion;
        qd.invert();
        let mut wb = self.angular_velocity;
        wb.apply_quaternion(qd);
        let mut tb = self.torque;
        tb.apply_quaternion(qd);
        let inertia = self.inertia_body;
        let mut hx = 0.0;
        let mut hz = 0.0;
        for w in &self.wheels {
            let spin = self.axles[if w.is_front { 0 } else { 1 }].wheel_inertia * w.omega;
            hx += spin * det64::cos(w.steer_rad);
            hz -= spin * det64::sin(w.steer_rad);
        }
        if self.model == PhysicsModel::V4 {
            // V4: the moment that spins a wheel up or down turns the car the other way: without it the brakes and the
            // engine could not pitch a car in the air, nor take their share of the load transfer on the road. A car
            // held for its settle has its wheels' speeds set, not driven
            if let Some([x, z]) = self.v4.wheel_spin {
                tb.x -= (hx - x) / h;
                tb.z -= (hz - z) / h;
            }
            self.v4.wheel_spin = if self.pinned_for_settle { None } else { Some([hx, hz]) };
        }
        let lx = inertia.x * wb.x + hx;
        let ly = inertia.y * wb.y;
        let lz = inertia.z * wb.z + hz;
        let gx = wb.y * lz - wb.z * ly;
        let gy = wb.z * lx - wb.x * lz;
        let gz = wb.x * ly - wb.y * lx;
        wb.x += ((tb.x - gx) / inertia.x) * h;
        wb.y += ((tb.y - gy) / inertia.y) * h;
        wb.z += ((tb.z - gz) / inertia.z) * h;
        wb.apply_quaternion(self.quaternion);
        self.angular_velocity = wb;

        let ox = self.angular_velocity.x * 0.5 * h;
        let oy = self.angular_velocity.y * 0.5 * h;
        let oz = self.angular_velocity.z * 0.5 * h;
        let q = self.quaternion;
        let mut dq = Quat::new(ox, oy, oz, 0.0);
        dq.multiply(q);
        self.quaternion.set(q.x + dq.x, q.y + dq.y, q.z + dq.z, q.w + dq.w).normalize();

        for w in &mut self.wheels {
            w.rotation_rad = (w.rotation_rad + w.omega * h) % (2.0 * PI);
        }

        if !self.pinned_for_settle {
            if v4_hubs {
                self.v4_body_on_road(h, ground);
            }
            self.apply_wall_contacts(walls, ground);
        }
    }
}

impl VehiclePhysics {
    /// V4: the suspension's wishbones from the car's hardpoints, and each axle's base heave inertance (an axle with a
    /// working heave spring has one).
    fn build_v4_suspension(&mut self) {
        let base = |ai: usize| {
            let a = &self.axles[ai];
            if a.heave_active && a.spec.heave.rate > 0.0 { HEAVE_INERTER_BASE_KG[ai] } else { 0.0 }
        };
        self.v4_susp.params = Some(V4SuspensionParams {
            axles: [
                AxleV4::new(&self.front_susp_hardpoints, true, self.v4_ride_offset_m[0]),
                AxleV4::new(&self.rear_susp_hardpoints, false, self.v4_ride_offset_m[1]),
            ],
            heave_inerter_base_kg: [base(0), base(1)],
        });
    }

    /// V4: the normal of the road under the car, from the ground heights under its four wheels: square to both diagonals
    /// between them. One plane for the four, not each patch's own normal, which on a kerb's edge would throw the patch
    /// 15-20 cm sideways. `None` on a level road, and for a car so far over that its wheels span no road.
    fn v4_road_normal(&self) -> Option<Vec3> {
        let at = |i: usize| {
            let w = &self.wheels[i];
            Vec3::new(w.hardpoint_world.x, if w.grounded { w.ground.height } else { w.hub_y - self.tyre_radius_of(w) }, w.hardpoint_world.z)
        };
        let (mut a, mut b, mut n) = (Vec3::default(), Vec3::default(), Vec3::default());
        a.sub_vectors(at(1), at(2));
        b.sub_vectors(at(0), at(3));
        n.cross_vectors(a, b);
        if (n.x == 0.0 && n.z == 0.0) || n.y <= 0.3 * n.length() {
            return None;
        }
        n.normalize();
        Some(n)
    }

    /// V4: steps each axle's two hubs together over `h` (`loads`: each hub's road load along the normal's vertical
    /// part, explicit link force and mass), their dampers, bump-rubber damping and heave inerter implicit. Each body
    /// hardpoint takes the force that changed its hub's momentum.
    fn v4_step_hubs(&mut self, h: f64, twisting: bool, loads: &[[f64; 3]; 4], strut_scales: &[f64; 4]) {
        // How upright the car is, held to the same 0.3 the strut's geometry above uses: past 72° of tilt the two must
        // agree, or a hub's spring drives it away from its place instead of back to it
        let ey_y = js::max(0.3, self.ey.y);
        // The hardpoints' vertical acceleration over the last sub-step: what the inerter passes on from the body
        let mut a_hp = [0.0f64; 4];
        let dy = &mut self.v4_susp.dynamics;
        for i in 0..4 {
            let vy = self.wheels[i].hardpoint_vel.y;
            if dy.hardpoint_vel_valid {
                a_hp[i] = clamp((vy - dy.hardpoint_vel_y_prev[i]) / h, -BODY_ACC_LIMIT_MS2, BODY_ACC_LIMIT_MS2);
            }
            dy.hardpoint_vel_y_prev[i] = vy;
        }
        dy.hardpoint_vel_valid = true;
        dy.hardpoint_acc_y = a_hp;
        let setup = self.v4_susp.setup;
        let base = self.v4_susp.params.as_ref().map_or([0.0; 2], |p| p.heave_inerter_base_kg);
        let rubber = BUMP_RUBBER_DEFAULTS;
        for ai in 0..2 {
            let axle = &self.axles[ai];
            let d = &axle.dampers;
            let knee = d.fast_threshold_ms;
            let rebound_knee = d.fast_rebound_threshold_ms.unwrap_or(knee);
            let knee_scale = damper_knee_scale(setup.damper_knee_pct[ai]);
            let b = if self.v4_inerters_banned { 0.0 } else { heave_inertance_kg(base[ai], setup.heave_inerter_pct[ai]) };
            let bs = &axle.spec.bump_stop;
            let free_travel = js::max(0.002, bs.range - bs.packer_gap.unwrap_or(0.0));
            let kin = if ai == 0 { &self.front_kin } else { &self.rear_kin };
            let idle = Damper4Way { bump_slow: 0.0, bump_fast: 0.0, bump_knee_ms: 1.0, rebound_slow: 0.0, rebound_fast: 0.0, rebound_knee_ms: 1.0 };
            let mut step = HubAxleStep {
                hub_kg: [1.0; 2],
                compression: [0.0; 2],
                compression_vel: [0.0; 2],
                force_n: [0.0; 2],
                damper: [idle; 2],
                packer: [Packer { gap_m: 1.0, k: 0.0, c: 0.0 }; 2],
                inertance_kg: b,
            };
            let a_axle = a_hp[2 * ai] + a_hp[2 * ai + 1];
            let solid = if ai == 1 { self.v4_solid_rear_axle } else { None };
            let z_springs = solid.map(|s| solid_axle_at(s, [self.wheels[2].compression, self.wheels[3].compression]));
            for side in 0..2 {
                let w = &self.wheels[2 * ai + side];
                let [fz_hub, link, m] = loads[2 * ai + side];
                let mr = if side == 0 { kin.left.motion_ratio_norm } else { kin.right.motion_ratio_norm };
                let into = z_springs.map_or(w.compression, |z| z[side]) - free_travel;
                step.hub_kg[side] = m;
                step.compression[side] = w.compression;
                step.compression_vel[side] = w.compression_vel;
                step.force_n[side] = fz_hub * w.ground.ny - link * ey_y - m * G + 0.25 * b * a_axle;
                step.damper[side] = corner_damper(&d.base, knee, rebound_knee, mr, knee_scale);
                step.packer[side] = Packer {
                    gap_m: free_travel,
                    k: 0.0,
                    c: if into > 0.0 {
                        let c = bs.damper.unwrap_or(rubber.damper) + bs.rising_damper.unwrap_or(rubber.rising_damper) * into;
                        // The rubber isn't bonded to the damper's body: letting go, it can lose its push but not pull
                        let push = (bs.rate + bs.progression * into) * into;
                        if w.compression_vel < 0.0 { js::min(c, push / -w.compression_vel) } else { c }
                    } else {
                        0.0
                    },
                };
            }
            if let Some(s) = solid {
                // The kernel damps each hub at its own speed; a solid axle's dampers move by their spread as it tilts, and
                // the difference, always the smaller part of the kernel's, goes in here
                let v = step.compression_vel;
                let vs = solid_axle_at(s, v);
                let own = solid_axle_at(s, [step.damper[0].force(vs[0]), step.damper[1].force(vs[1])]);
                for side in 0..2 {
                    step.force_n[side] += step.damper[side].force(v[side]) - own[side];
                }
            }
            let v1 = step_hub_axle(&step, h);
            let mut rel_acc = 0.0;
            for side in 0..2 {
                let i = 2 * ai + side;
                let [fz_hub, link, m] = loads[i];
                let dv = (v1[side] - step.compression_vel[side]) / js::max(0.2, strut_scales[i]);
                let acc = dv / h;
                rel_acc += 0.5 * (acc - a_hp[i]);
                self.v4.hub_acc[i] = acc;
                let w = &mut self.wheels[i];
                w.hub_vy += dv;
                w.hub_y += w.hub_vy * h;
                let g = w.ground;
                // The link's force on the body: all that changed the hub's momentum, the inerter's reaction included
                let link_y = fz_hub * g.ny - m * (acc + G);
                w.suspension_force += link_y / ey_y - link;
                let f2 = Vec3::new(fz_hub * g.nx, link_y, fz_hub * g.nz);
                let hw = w.hardpoint_world;
                self.add_force_at(f2, hw);
                if twisting {
                    let tz = self.roll_moment_of(f2, hw);
                    if ai == 0 {
                        self.roll_torque_front += tz;
                    } else {
                        self.roll_torque_rear += tz;
                    }
                }
            }
            let dy = &mut self.v4_susp.dynamics;
            dy.inertance_kg[ai] = b;
            dy.inerter_force_n[ai] = -0.5 * b * rel_acc;
        }
    }

    /// V4: the ground under wheel `i` from the 3 × 5 enveloping patch: its plane, its surface and the road's unevenness
    /// across the tread. An AI-lite car probes at the hub alone until the road leaves the slope it was on by more than
    /// a smooth road does ([`EDGE_MIN_M`], [`EDGE_SLOPE`]): from that edge on it reads the patch until the patch is
    /// clear of it. On its side or nose-down any car probes at the hub alone. False when nothing is under it.
    fn v4_envelope(&mut self, i: usize, ground: &dyn GroundQuery) -> bool {
        let p = self.wheels[i].hardpoint_world;
        let probe_y = p.y + GROUND_PROBE_UP_M;
        self.v4.strip_dz[i] = [0.0; 3];
        self.v4.kerb_fraction[i] = 0.0;
        // (before the heading: its sine and cosine cost more than the probe)
        if self.ai_lite_physics && !self.ai_edge_near(i, ground, probe_y) {
            return self.wheels[i].grounded;
        }
        let (ex, ez) = (self.ex, self.ez);
        let w = &self.wheels[i];
        let tyre = self.tyre(if w.is_front { 0 } else { 1 });
        let geo = if w.is_front { &tyre.data.front } else { &tyre.data.rear };
        let patch = EnvelopingPatch3x5::for_tyre(geo.radius, w.deflection, geo.width);
        let c = det64::cos(w.steer_rad);
        let s = det64::sin(w.steer_rad);
        let fx = ez.x * c + ex.x * s;
        let fz = ez.z * c + ex.z * s;
        let fl = det64::sqrt(fx * fx + fz * fz);
        if fl < 1e-3 {
            return ground.query(p.x, p.z, probe_y, &mut self.wheels[i].ground);
        }
        let mut env = EnvelopedContact {
            hit: GroundHit::default(),
            slope_eff: 0.0,
            road_camber_eff: 0.0,
            strip_dz: [0.0; 3],
            kerb_fraction: 0.0,
            hits: 0,
        };
        if !patch.envelope(ground, p.x, p.z, probe_y, fx / fl, fz / fl, &mut env) {
            return false;
        }
        self.wheels[i].ground = env.hit;
        self.v4.strip_dz[i] = env.strip_dz;
        self.v4.kerb_fraction[i] = env.kerb_fraction;
        true
    }

    /// V4, an AI-lite car: probes the ground under wheel `i`'s hub (into `wheels[i].ground` and `grounded`), and
    /// whether an edge is under its tyre: the road left the plane the last probe found, or did so less than a patch's
    /// length ago.
    fn ai_edge_near(&mut self, i: usize, ground: &dyn GroundQuery, probe_y: f64) -> bool {
        let w = &mut self.wheels[i];
        let p = w.hardpoint_world;
        let (dx, dz) = (p.x - w.ground_ref_x, p.z - w.ground_ref_z);
        let expected = w.ground_ref_y - (w.ground.nx * dx + w.ground.nz * dz) / js::max(0.2, w.ground.ny);
        let travel = det64::sqrt(dx * dx + dz * dz);
        let was_down = w.grounded;
        w.grounded = ground.query(p.x, p.z, probe_y, &mut w.ground);
        if !w.grounded {
            return false;
        }
        let left = &mut self.v4.edge_left_m[i];
        *left = if was_down && (w.ground.height - expected).abs() > js::max(EDGE_MIN_M, EDGE_SLOPE * travel) {
            2.0 * lc_track::enveloping::PATCH_HALF_LENGTH_MAX_M
        } else {
            js::max(0.0, *left - travel)
        };
        *left > 0.0
    }
}

#[cfg(test)]
mod tests {
    use super::v4_compliance_rad;
    use crate::v4::brush_v4::{BrushV4Input, BrushV4Output, BrushV4Params, brush_v4};

    #[test]
    fn the_steering_gives_the_datas_figure_at_small_slip_and_less_at_the_limit() {
        // A GT3 front: 0.22 degrees a kN, 3 cm of mechanical trail, a 9 cm half-length
        let (k, trail, a) = (0.22_f64.to_radians() / 1000.0, 0.03, 0.09);
        let p = BrushV4Params { tan_peak: 0.12, long_stiffness_mult: 1.15, half_length_m: a, width_m: 0.315, slide: crate::v4::slide_v4::SLICK, strip_rate_n_m: 90_000.0 };
        // The give as a share of the data's figure by the force, at `tan_alpha`
        let share = |tan_alpha: f64| {
            let i = BrushV4Input { fz: 5000.0, mu_x: 1.6, mu_y: 1.6, tan_alpha, inward: -1.0, shares: [1.0 / 3.0; 3], ..Default::default() };
            let mut o = BrushV4Output::default();
            brush_v4(&p, &i, &mut o);
            v4_compliance_rad(k, o.fy, o.mz_align, trail, a) / (-k * o.fy)
        };
        assert!((share(1e-6) - 1.0).abs() < 1e-4, "{}", share(1e-6));
        // It only falls, to the mechanical trail's share once the patch slides
        let got: Vec<f64> = (1..=15).map(|n| share(0.01 * f64::from(n))).collect();
        assert!(got.windows(2).all(|w| w[1] <= w[0] + 1e-12), "{got:?}");
        assert!((share(0.15) - trail / (trail + a / 3.0)).abs() < 1e-12, "{}", share(0.15));
    }

    #[test]
    fn a_patch_about_on_the_kingpin_keeps_the_datas_figure() {
        assert_eq!(v4_compliance_rad(1e-5, 4000.0, -80.0, -0.028, 0.09), -0.04);
    }
}
