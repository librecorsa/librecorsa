//! The tread band as a rigid ring on the sidewall: six degrees of freedom against the rim, each on its own spring and
//! damper, the springs set by the live inflation pressure.
//!
//! Frame: the wheel carrier's, on the contact plane: `x` along the wheel's heading, `y` to its left (the spin axis),
//! `z` along the road normal. The belt's state is its displacement from the rim (`disp`, + toward each axis), its
//! rotation against the rim (`rot`: `rx` roll about the heading, `ry` wind-up about the spin axis, `rz` yaw twist about
//! the normal) and their rates. The road's loads reach the belt at the contact patch; the rim feels what the sidewall
//! springs and dampers carry, [`RimReaction`].
//!
//! - Stiffness: each axis's from a natural frequency of the belt on its sidewall (rim held), in the measured
//!   51–85 Hz band of rigid-ring tyre models: a tall, soft sidewall (a 13-inch rim) at the low end, a short, stiff one
//!   (an 18-inch rim) at the high end. Mass and moments from the tyre's own mass where known, else from its size; the
//!   belt's spin moment is part of the wheel's (the rim spins the rest), not added to it.
//! - Pressure: the inflation gas carries most of the sidewall's stiffness, so each spring scales with the pressure
//!   against the optimum, `k_i = k_i0 · clamp((1 + c_i p_rel) · collapse, 0.20, 1.45)`; a puncture (pressure under
//!   [`COLLAPSE_SHARE`] of the optimum) collapses the carcass to the floor without a division by zero.
//! - Gyroscopic coupling: the ring spins at the wheel's `ω`, so turning its spin axis takes a torque:
//!   `I_x ω̇_x = M_x − k ϕ_x − c ω_x + I_y ω ω_z` and `I_z ω̇_z = M_z − k ϕ_z − c ω_z − I_y ω ω_x` (roll–yaw precession, the
//!   shimmy a spinning front wheel feeds the rack). In the carrier's non-rotating frame a rigid ring's translations do
//!   not couple to its spin.
//! - Integration: semi-implicit Euler with implicit damping and a half-implicit spring on every axis,
//!   `v' = (v + dt (F − k x)/m) / (1 + dt c/m + ½ dt² k/m)`, `x' = x + dt v'`, unconditionally stable for any
//!   stiffness and step (the update's amplification never exceeds one); roll and yaw are solved together as one exact
//!   2 × 2 implicit system with the gyroscopic terms, stable at any spin.

use lc_math::det64;

/// How a tyre is built, which sets its mass per square metre of tread and sidewall where its own mass is not known
/// ([`Self::areal_density_kg_m2`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum TyreConstruction {
    /// A radial racing slick (a modern racing car's; the default).
    #[default]
    RadialSlick,
    /// A bias-ply (cross-ply) racing tyre: a 1960s-70s racing car's, a kart's.
    BiasSlick,
    /// A Formula One slick: lighter for its size than other radial slicks.
    F1Slick,
    /// A treaded road or historic tyre.
    Treaded,
}

impl TyreConstruction {
    /// Mass per square metre of tread and sidewall (kg/m²), from published tyre weights against the area
    /// `2π r w + 2π (r² − r_rim²)`: Hoosier radial slicks 9.9–10.0, bias-ply slicks 8.7–9.1, treaded DOT and road
    /// tyres 11.1–11.7 (hoosiertire.com circuit racing; summitracing.com 295/30-18; five 185/60 R14 retail listings);
    /// Pirelli's 13-inch F1 tyres without the rim, 9.5 kg front (305/670) and 11.5 kg rear (405/670) as Motorsport.com
    /// reports them, 8.1–8.3 (the 18-inch tyre alone is not published, so it is carried at that figure).
    #[must_use]
    pub fn areal_density_kg_m2(self) -> f64 {
        match self {
            Self::RadialSlick => 10.0,
            Self::BiasSlick => 9.0,
            Self::F1Slick => 8.5,
            Self::Treaded => 11.5,
        }
    }

    /// Every construction.
    pub const ALL: [Self; 4] = [Self::RadialSlick, Self::BiasSlick, Self::F1Slick, Self::Treaded];

    /// The construction [`Self::as_str`] names; `None` for any other name.
    #[must_use]
    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|c| c.as_str() == name)
    }

    /// The name the coverage readout and a registration's envelope give it.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RadialSlick => "radialSlick",
            Self::BiasSlick => "biasSlick",
            Self::F1Slick => "f1Slick",
            Self::Treaded => "treaded",
        }
    }
}
/// The belt's share of the tyre's mass (the rest is sidewall and bead, moving with the rim).
pub const BELT_MASS_SHARE: f64 = 0.7;
/// Damping ratio of each sidewall mode.
pub const BELT_DAMPING_RATIO: f64 = 0.08;
/// The natural-frequency band of the belt on its sidewall (Hz).
pub const BELT_FREQ_MIN_HZ: f64 = 51.5;
pub const BELT_FREQ_MAX_HZ: f64 = 84.5;
/// The spring part taken implicitly (½: unconditionally stable, the least numerical damping that is).
pub const BELT_THETA_IMPLICIT: f64 = 0.5;
/// Pressure under this share of the optimum is a puncture: the carcass collapses toward [`PRESSURE_SCALE_MIN`].
pub const COLLAPSE_SHARE: f64 = 0.4;
/// Bounds of a spring's pressure scaling.
pub const PRESSURE_SCALE_MIN: f64 = 0.20;
pub const PRESSURE_SCALE_MAX: f64 = 1.45;

/// Axis order of the six springs: longitudinal, lateral, radial, roll, wind-up (pitch), yaw.
pub const AXES: [&str; 6] = ["x", "y", "z", "roll", "pitch", "yaw"];

/// Each axis's frequency against the tyre's base frequency.
const AXIS_FREQ_SHARE: [f64; 6] = [1.0, 0.92, 1.1, 0.86, 0.8, 0.9];
/// Each spring's sensitivity to pressure (`c_i`): the radial and lateral most, the wind-up least.
pub const PRESSURE_SENSITIVITY: [f64; 6] = [0.6, 0.9, 1.0, 0.8, 0.5, 0.8];

/// A belt's physical parameters.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BeltParams {
    /// Belt mass (kg).
    pub mass_kg: f64,
    /// Moments of inertia about the heading, the spin axis and the normal (kg m²).
    pub inertia: [f64; 3],
    /// Springs at the optimum pressure: x, y, z (N/m), roll, pitch, yaw (N m/rad).
    pub k0: [f64; 6],
    /// Dampers: x, y, z (N s/m), roll, pitch, yaw (N m s/rad).
    pub c: [f64; 6],
    /// The base natural frequency the axes are set from (Hz).
    pub base_freq_hz: f64,
}

/// The base natural frequency (Hz) of a tyre whose sidewall is `aspect` (its height over the tread width) tall: a
/// taller sidewall is softer.
#[must_use]
pub fn base_frequency_hz(aspect: f64) -> f64 {
    let a = if aspect.is_finite() { aspect } else { 0.4 };
    (98.0 - 70.0 * a).clamp(BELT_FREQ_MIN_HZ, BELT_FREQ_MAX_HZ)
}

impl BeltParams {
    /// The belt of a radial slick of unloaded `radius`, `rim_radius` and tread `width` (m).
    #[must_use]
    pub fn for_tyre(radius: f64, rim_radius: f64, width: f64) -> Self {
        Self::for_tyre_of_mass(radius, rim_radius, width, None, TyreConstruction::RadialSlick)
    }

    /// As [`Self::for_tyre`], the belt [`BELT_MASS_SHARE`] of a tyre of `tyre_mass_kg` where that is known; else of a
    /// tyre built as `construction`'s mass for its area ([`TyreConstruction::areal_density_kg_m2`]).
    #[must_use]
    pub fn for_tyre_of_mass(radius: f64, rim_radius: f64, width: f64, tyre_mass_kg: Option<f64>, construction: TyreConstruction) -> Self {
        let r = radius.max(0.1);
        let rim = rim_radius.clamp(0.05, r - 0.02);
        let w = width.max(0.05);
        let tau = 2.0 * core::f64::consts::PI;
        let tyre_kg = match tyre_mass_kg {
            Some(m) if m > 0.0 && m.is_finite() => m,
            _ => construction.areal_density_kg_m2() * (tau * r * w + tau * (r * r - rim * rim)),
        };
        let mass = BELT_MASS_SHARE * tyre_kg;
        // A thin ring of the belt's radius: spin axis m r², diameters half that
        let rb = r - 0.01;
        let i_spin = mass * rb * rb;
        let inertia = [0.5 * i_spin, i_spin, 0.5 * i_spin];
        let base = base_frequency_hz((r - rim) / w);
        let m = [mass, mass, mass, inertia[0], inertia[1], inertia[2]];
        let mut k0 = [0.0; 6];
        let mut c = [0.0; 6];
        for i in 0..6 {
            let f = (base * AXIS_FREQ_SHARE[i]).clamp(BELT_FREQ_MIN_HZ, BELT_FREQ_MAX_HZ);
            let om = tau * f;
            k0[i] = m[i] * om * om;
            c[i] = 2.0 * BELT_DAMPING_RATIO * det64::sqrt(k0[i] * m[i]);
        }
        Self { mass_kg: mass, inertia, k0, c, base_freq_hz: base }
    }

    /// Each axis's mass or moment: x, y, z, roll, pitch, yaw.
    #[must_use]
    pub fn masses(&self) -> [f64; 6] {
        [self.mass_kg, self.mass_kg, self.mass_kg, self.inertia[0], self.inertia[1], self.inertia[2]]
    }

    /// Each axis's natural frequency on its sidewall at `pressure_psi` against `optimal_psi` (Hz).
    #[must_use]
    pub fn natural_frequencies_hz(&self, pressure_psi: f64, optimal_psi: f64) -> [f64; 6] {
        let k = self.stiffness(pressure_psi, optimal_psi);
        let m = self.masses();
        let mut f = [0.0; 6];
        for i in 0..6 {
            f[i] = det64::sqrt(k[i] / m[i]) / (2.0 * core::f64::consts::PI);
        }
        f
    }

    /// The contact patch's lateral compliance (m/N) on the lateral and roll springs at the optimum pressure, the roll
    /// swinging the patch at `loaded_radius`: `1/k_y + r_l²/k_roll`.
    #[must_use]
    pub fn lateral_compliance_m_per_n(&self, loaded_radius: f64) -> f64 {
        1.0 / self.k0[1] + loaded_radius * loaded_radius / self.k0[3]
    }

    /// The lateral spring's natural frequency at the optimum pressure (Hz).
    #[must_use]
    pub fn lateral_frequency_hz(&self) -> f64 {
        det64::sqrt(self.k0[1] / self.mass_kg) / (2.0 * core::f64::consts::PI)
    }

    /// The lateral and roll springs scaled by `f`, their dampers by `√f`: each mode keeps its damping ratio.
    pub fn scale_lateral(&mut self, f: f64) {
        let fc = det64::sqrt(f);
        for ax in [1, 3] {
            self.k0[ax] *= f;
            self.c[ax] *= fc;
        }
    }

    /// The six springs at `pressure_psi` against `optimal_psi`.
    #[must_use]
    pub fn stiffness(&self, pressure_psi: f64, optimal_psi: f64) -> [f64; 6] {
        let mut k = [0.0; 6];
        for i in 0..6 {
            k[i] = self.k0[i] * pressure_scale(pressure_psi, optimal_psi, PRESSURE_SENSITIVITY[i]);
        }
        k
    }
}

/// A spring's scaling with the pressure: `clamp((1 + c p_rel) · collapse, 0.20, 1.45)` with
/// `p_rel = (p − p_opt)/p_opt`, `collapse` falling linearly to zero below [`COLLAPSE_SHARE`] of the optimum.
/// Non-decreasing in the pressure; the floor for a flat, a missing or a nonsense reading.
#[must_use]
pub fn pressure_scale(pressure_psi: f64, optimal_psi: f64, sensitivity: f64) -> f64 {
    if optimal_psi.is_nan() || optimal_psi <= 0.0 || !pressure_psi.is_finite() {
        return PRESSURE_SCALE_MIN;
    }
    let p = pressure_psi.max(0.0);
    let p_rel = (p - optimal_psi) / optimal_psi;
    let collapse = (p / (COLLAPSE_SHARE * optimal_psi)).min(1.0);
    ((1.0 + sensitivity * p_rel) * collapse).clamp(PRESSURE_SCALE_MIN, PRESSURE_SCALE_MAX)
}

/// The road's loads on the belt this step, in the carrier frame: forces at the contact patch and the moments they and
/// the patch make about the belt's centre.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BeltLoads {
    /// x, y, z (N).
    pub force: [f64; 3],
    /// Roll, wind-up, yaw (N m).
    pub moment: [f64; 3],
}

impl BeltLoads {
    /// The loads of a patch force (`fx`, `fy`, `fz`) at `loaded_radius` below the belt's centre, with the patch's own
    /// aligning moment `mz` and overturning moment `mx`.
    #[must_use]
    pub fn at_patch(fx: f64, fy: f64, fz: f64, loaded_radius: f64, mx: f64, mz: f64) -> Self {
        // r × F with r = (0, 0, −r_l)
        Self { force: [fx, fy, fz], moment: [loaded_radius * fy + mx, -loaded_radius * fx, mz] }
    }
}

/// What the sidewall carries to the rim: its springs and dampers.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RimReaction {
    pub fx_rim: f64,
    pub fy_rim: f64,
    pub fz_rim: f64,
    pub mx_rim: f64,
    pub my_rim: f64,
    pub mz_rim: f64,
}

/// How the contact patch's grip follows the belt's own motion at the patch (see [`RigidRingBelt::step_coupled`]).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PatchCoupling {
    /// Fall of the longitudinal force per m/s of the belt's forward patch velocity (N s/m).
    pub c_long: f64,
    /// Fall of the lateral force per m/s of the belt's leftward patch velocity (N s/m).
    pub c_lat: f64,
    /// Lever of the wind-up at the patch (the rolling radius, m).
    pub r_roll: f64,
    /// Lever of the roll at the patch (the loaded radius, m).
    pub r_loaded: f64,
}

/// The belt's longitudinal step as a line in the rim's spin change over it, `d = ω' − ω` (rad/s): what the rim's own
/// step solves with, so the belt's wind-up spring and the patch's grip on the rim's spin are taken implicitly.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LongitudinalLink {
    /// The rim's spin the step started from (rad/s).
    pub omega: f64,
    /// The belt's forward velocity after the step, `vel[0] + vel[1] d` (m/s).
    pub vel: [f64; 2],
    /// Its wind-up rate against the rim after the step, `ang_vel[0] + ang_vel[1] d` (rad/s).
    pub ang_vel: [f64; 2],
    /// The torque the belt puts on the rim after the step, `torque[0] + torque[1] d` (N m; `torque[1]` ≤ 0, the
    /// rim's damping on its own spin in N m s).
    pub torque: [f64; 2],
}

/// One belt's state against its rim.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RigidRingBelt {
    /// Displacement x, y, z (m).
    pub disp: [f64; 3],
    /// Rotation roll, wind-up, yaw (rad).
    pub rot: [f64; 3],
    /// Velocity x, y, z (m/s).
    pub vel: [f64; 3],
    /// Angular velocity roll, wind-up, yaw (rad/s).
    pub ang_vel: [f64; 3],
}

/// One axis: `v' = (v + dt (F − k x)/m) / (1 + dt c/m + θ dt² k/m)`, `x' = x + dt v'`.
#[inline]
fn axis(x: &mut f64, v: &mut f64, f: f64, k: f64, c: f64, m: f64, dt: f64) {
    let num = *v + dt * (f - k * *x) / m;
    let den = 1.0 + dt * c / m + BELT_THETA_IMPLICIT * dt * dt * k / m;
    *v = num / den;
    *x += dt * *v;
}

impl RigidRingBelt {
    /// The sidewall's pull on the rim now (springs and dampers), with stiffness `k`.
    #[must_use]
    pub fn rim_reaction(&self, p: &BeltParams, k: &[f64; 6]) -> RimReaction {
        RimReaction {
            fx_rim: k[0] * self.disp[0] + p.c[0] * self.vel[0],
            fy_rim: k[1] * self.disp[1] + p.c[1] * self.vel[1],
            fz_rim: k[2] * self.disp[2] + p.c[2] * self.vel[2],
            mx_rim: k[3] * self.rot[0] + p.c[3] * self.ang_vel[0],
            my_rim: k[4] * self.rot[1] + p.c[4] * self.ang_vel[1],
            mz_rim: k[5] * self.rot[2] + p.c[5] * self.ang_vel[2],
        }
    }

    /// The belt's velocity correction at the contact patch: its own translation, its wind-up turning the tread
    /// backward under the wheel at the rolling radius (+ wind-up moves the patch −x) and its roll swinging the patch
    /// sideways at the loaded radius.
    #[must_use]
    pub fn patch_velocity(&self, rolling_radius: f64, loaded_radius: f64) -> [f64; 2] {
        [self.vel[0] - rolling_radius * self.ang_vel[1], self.vel[1] + loaded_radius * self.ang_vel[0]]
    }

    /// Advances the belt by `dt` under the road's `loads`, the wheel spinning at `omega` (rad/s, + rolling forward),
    /// with springs `k`; returns what the rim feels after the step.
    pub fn step(&mut self, p: &BeltParams, k: &[f64; 6], loads: &BeltLoads, omega: f64, dt: f64) -> RimReaction {
        self.step_coupled(p, k, loads, omega, dt, &PatchCoupling::default())
    }

    /// [`Self::step`] with the contact patch's grip on the belt's own motion taken implicitly: the road's forces in
    /// `loads` were found at the belt's present [`Self::patch_velocity`], and fall by `c_long` and `c_lat` (N s/m) per
    /// m/s that it gains over the step. Each is a rank-one damper on a pair of the belt's axes (`x` with wind-up,
    /// along `[1, −r_roll]`; `y` with roll, along `[1, r_loaded]`, roll itself turning with yaw), solved in closed form
    /// (Sherman–Morrison), so a stiff patch cannot drive the light belt unstable at any step.
    pub fn step_coupled(&mut self, p: &BeltParams, k: &[f64; 6], loads: &BeltLoads, omega: f64, dt: f64, pc: &PatchCoupling) -> RimReaction {
        let (_, link) = self.step_coupled_rim(p, k, loads, omega, dt, pc);
        if let Some(link) = link {
            self.finish_longitudinal(&link, omega, dt);
        }
        self.rim_reaction(p, k)
    }

    /// [`Self::step_coupled`] with the longitudinal pair left to the rim's own step: the radial and lateral axes
    /// stepped, and the longitudinal pair's [`LongitudinalLink`] (none for no step), which
    /// [`Self::finish_longitudinal`] takes once the rim's spin at the step's end is known. The rim's reaction returned
    /// has the longitudinal pair at the rim's spin unchanged.
    pub fn step_coupled_rim(&mut self, p: &BeltParams, k: &[f64; 6], loads: &BeltLoads, omega: f64, dt: f64, pc: &PatchCoupling) -> (RimReaction, Option<LongitudinalLink>) {
        if dt.is_nan() || dt <= 0.0 {
            return (self.rim_reaction(p, k), None);
        }
        let th = BELT_THETA_IMPLICIT;
        let diag = |m: f64, c: f64, kk: f64| m + dt * c + th * dt * dt * kk;
        let c_lat = if pc.c_lat.is_finite() { pc.c_lat.max(0.0) } else { 0.0 };

        // Radial: one axis
        axis(&mut self.disp[2], &mut self.vel[2], loads.force[2], k[2], p.c[2], p.mass_kg, dt);

        // Longitudinal and wind-up: a line in the rim's spin at the step's end
        let link = self.longitudinal_link(p, k, loads, omega, dt, pc);

        // Lateral, roll and yaw: roll and yaw coupled by the spinning ring's precession,
        //   (I_x + dt c_x + θ dt² k_x) ω_x' − dt G ω_z' = I_x ω_x + dt (M_x − k_x ϕ_x)
        //   dt G ω_x' + (I_z + dt c_z + θ dt² k_z) ω_z' = I_z ω_z + dt (M_z − k_z ϕ_z),   G = I_y ω,
        // and lateral with roll by the patch, u = [1, r_loaded, 0]
        {
            let g = if omega.is_finite() { p.inertia[1] * omega } else { 0.0 };
            let ay = diag(p.mass_kg, p.c[1], k[1]);
            let a11 = diag(p.inertia[0], p.c[3], k[3]);
            let a22 = diag(p.inertia[2], p.c[5], k[5]);
            let a12 = -dt * g;
            let a21 = dt * g;
            let det = a11 * a22 - a12 * a21;
            // A⁻¹ on (y, ω_x, ω_z)
            let solve = |v: [f64; 3]| [v[0] / ay, (v[1] * a22 - a12 * v[2]) / det, (a11 * v[2] - a21 * v[1]) / det];
            let u = [1.0, pc.r_loaded, 0.0];
            let uv = u[0] * self.vel[1] + u[1] * self.ang_vel[0];
            let b = [
                p.mass_kg * self.vel[1] + dt * (loads.force[1] - k[1] * self.disp[1]) + dt * c_lat * u[0] * uv,
                p.inertia[0] * self.ang_vel[0] + dt * (loads.moment[0] - k[3] * self.rot[0]) + dt * c_lat * u[1] * uv,
                p.inertia[2] * self.ang_vel[2] + dt * (loads.moment[2] - k[5] * self.rot[2]),
            ];
            let y = solve(b);
            let z = solve(u);
            let s = dt * c_lat * (u[0] * y[0] + u[1] * y[1]) / (1.0 + dt * c_lat * (u[0] * z[0] + u[1] * z[1]));
            self.vel[1] = y[0] - s * z[0];
            self.ang_vel[0] = y[1] - s * z[1];
            self.ang_vel[2] = y[2] - s * z[2];
            self.disp[1] += dt * self.vel[1];
            self.rot[0] += dt * self.ang_vel[0];
            self.rot[2] += dt * self.ang_vel[2];
        }
        let mut rr = self.rim_reaction(p, k);
        let (v, w) = (link.vel[0], link.ang_vel[0]);
        rr.fx_rim = k[0] * (self.disp[0] + dt * v) + p.c[0] * v;
        rr.my_rim = k[4] * (self.rot[1] + dt * w) + p.c[4] * w;
        (rr, Some(link))
    }

    /// The longitudinal pair (`x` and the wind-up against the rim) over a step of `dt`, solved as a line in the rim's
    /// spin at the step's end (see [`LongitudinalLink`]): the road's force falls by `c_long` per m/s the patch gains,
    /// along `u = [1, −r_roll, −r_roll]` on (`x`, wind-up, the rim), and the belt's spin is the rim's and its wind-up's
    /// together, so its inertia turns with the rim's own spin as much as with the wind-up. The state is left as it was;
    /// [`Self::finish_longitudinal`] takes the step once the rim's spin is known.
    #[must_use]
    pub fn longitudinal_link(&self, p: &BeltParams, k: &[f64; 6], loads: &BeltLoads, omega: f64, dt: f64, pc: &PatchCoupling) -> LongitudinalLink {
        let th = BELT_THETA_IMPLICIT;
        let c = if pc.c_long.is_finite() { pc.c_long.max(0.0) } else { 0.0 };
        let r = pc.r_roll;
        let (m, ib) = (p.mass_kg, p.inertia[1]);
        let a0 = m + dt * p.c[0] + th * dt * dt * k[0];
        let a1 = ib + dt * p.c[4] + th * dt * dt * k[4];
        let (v0, w0) = (self.vel[0], self.ang_vel[1]);
        let s0 = v0 - r * w0;
        // [[a0 + h c, −h c r], [−h c r, a1 + h c r²]] (v', w') = b + e (ω' − ω)
        let (m00, m01, m11) = (a0 + dt * c, -dt * c * r, a1 + dt * c * r * r);
        let b = [m * v0 + dt * (loads.force[0] - k[0] * self.disp[0]) + dt * c * s0, ib * w0 + dt * (loads.moment[1] - k[4] * self.rot[1]) - dt * c * r * s0];
        let e = [dt * c * r, -ib - dt * c * r * r];
        let det = m00 * m11 - m01 * m01;
        let solve = |v: [f64; 2]| [(m11 * v[0] - m01 * v[1]) / det, (m00 * v[1] - m01 * v[0]) / det];
        let (y, z) = (solve(b), solve(e));
        // What the rim feels after the step: the wind-up's spring and damper, `k φ' + c φ̇'` with `φ' = φ + h φ̇'`
        let lever = p.c[4] + dt * k[4];
        LongitudinalLink { omega, vel: [y[0], z[0]], ang_vel: [y[1], z[1]], torque: [k[4] * self.rot[1] + lever * y[1], lever * z[1]] }
    }

    /// Takes the longitudinal step [`Self::longitudinal_link`] solved, the rim spinning at `omega` at its end.
    pub fn finish_longitudinal(&mut self, link: &LongitudinalLink, omega: f64, dt: f64) {
        let d = if (omega - link.omega).is_finite() { omega - link.omega } else { 0.0 };
        self.vel[0] = link.vel[0] + link.vel[1] * d;
        self.ang_vel[1] = link.ang_vel[0] + link.ang_vel[1] * d;
        self.disp[0] += dt * self.vel[0];
        self.rot[1] += dt * self.ang_vel[1];
    }

    /// Kinetic plus spring energy (J), for stability checks.
    #[must_use]
    pub fn energy(&self, p: &BeltParams, k: &[f64; 6]) -> f64 {
        let m = p.masses();
        let mut e = 0.0;
        for i in 0..3 {
            e += 0.5 * m[i] * self.vel[i] * self.vel[i] + 0.5 * k[i] * self.disp[i] * self.disp[i];
            e += 0.5 * m[3 + i] * self.ang_vel[i] * self.ang_vel[i] + 0.5 * k[3 + i] * self.rot[i] * self.rot[i];
        }
        e
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gt3() -> BeltParams {
        BeltParams::for_tyre(0.34, 0.2413, 0.315)
    }

    #[test]
    fn frequencies_sit_in_the_band_and_a_tall_sidewall_is_softer() {
        let f1_2007 = BeltParams::for_tyre(0.33, 0.1651, 0.27);
        let gt3 = gt3();
        println!("belt base: 13-inch {:.1} Hz, GT3 18-inch {:.1} Hz; GT3 mass {:.2} kg", f1_2007.base_freq_hz, gt3.base_freq_hz, gt3.mass_kg);
        assert!(f1_2007.base_freq_hz < gt3.base_freq_hz);
        for p in [f1_2007, gt3] {
            for f in p.natural_frequencies_hz(26.3, 26.3) {
                assert!((51.0..=85.0).contains(&f), "{f}");
            }
        }
    }

    #[test]
    fn pressure_scaling_is_monotone_and_bounded() {
        let opt = 26.3;
        for c in PRESSURE_SENSITIVITY {
            let mut last = 0.0;
            for k in 0..=400 {
                let p = f64::from(k) * 0.1;
                let s = pressure_scale(p, opt, c);
                assert!((PRESSURE_SCALE_MIN..=PRESSURE_SCALE_MAX).contains(&s));
                assert!(s >= last);
                last = s;
            }
            assert_eq!(pressure_scale(0.0, opt, c), PRESSURE_SCALE_MIN);
            assert_eq!(pressure_scale(f64::NAN, opt, c), PRESSURE_SCALE_MIN);
            assert_eq!(pressure_scale(opt, opt, c), 1.0);
        }
    }

    #[test]
    fn a_spinning_belt_left_alone_loses_energy() {
        let p = gt3();
        let k = p.stiffness(26.3, 26.3);
        for dt in [0.0005, 0.001, 0.01] {
            let mut b = RigidRingBelt { disp: [0.003, -0.004, 0.002], rot: [0.01, -0.02, 0.015], vel: [0.1; 3], ang_vel: [2.0, -1.0, 3.0] };
            let mut e = b.energy(&p, &k);
            for _ in 0..4000 {
                b.step(&p, &k, &BeltLoads::default(), 300.0, dt);
                let e2 = b.energy(&p, &k);
                assert!(e2 <= e * (1.0 + 1e-12), "dt {dt}: {e} -> {e2}");
                e = e2;
            }
        }
    }

    #[test]
    fn a_stiff_patch_damps_the_belt_at_any_step() {
        // The patch's grip as a damper far past the explicit limit (dt c / m ≈ 30 at 1 kHz): the belt settles
        let p = gt3();
        let k = p.stiffness(26.3, 26.3);
        let pc = PatchCoupling { c_long: 200_000.0, c_lat: 200_000.0, r_roll: 0.33, r_loaded: 0.32 };
        for dt in [0.0005, 0.001, 0.004] {
            let mut b = RigidRingBelt { disp: [0.004, -0.006, 0.0], rot: [0.02, 0.01, -0.01], vel: [1.0, -1.0, 0.0], ang_vel: [5.0, -3.0, 4.0] };
            let mut e = b.energy(&p, &k);
            for _ in 0..4000 {
                // The patch's force against the belt's patch velocity, as the brush gives it at the step's start
                let pv = b.patch_velocity(0.33, 0.32);
                let loads = BeltLoads { force: [-pc.c_long * pv[0], -pc.c_lat * pv[1], 0.0], moment: [0.32 * -pc.c_lat * pv[1], -0.33 * -pc.c_long * pv[0], 0.0] };
                b.step_coupled(&p, &k, &loads, 300.0, dt, &pc);
                let e2 = b.energy(&p, &k);
                assert!(e2 <= e * (1.0 + 1e-9) + 1e-12, "dt {dt}: {e} -> {e2}");
                e = e2;
            }
        }
    }

    #[test]
    fn a_steady_load_settles_to_its_static_deflection() {
        let p = gt3();
        let k = p.stiffness(26.3, 26.3);
        let mut b = RigidRingBelt::default();
        let loads = BeltLoads::at_patch(2000.0, -3000.0, 4000.0, 0.32, 50.0, 30.0);
        let mut r = RimReaction::default();
        for _ in 0..20_000 {
            r = b.step(&p, &k, &loads, 100.0, 0.0005);
        }
        assert!((r.fx_rim - 2000.0).abs() < 1e-6 && (r.fy_rim + 3000.0).abs() < 1e-6 && (r.fz_rim - 4000.0).abs() < 1e-6, "{r:?}");
        assert!((r.my_rim + 0.32 * 2000.0).abs() < 1e-6, "{r:?}");
        assert!((r.mx_rim - loads.moment[0]).abs() < 1e-3 && (r.mz_rim - 30.0).abs() < 1e-3, "{r:?}");
    }
}

/// A belt's tie to its tyre's relaxation length (cornering stiffness N/rad, the belt's share of the length m, the
/// loaded radius m; `None` for none) and the exact inputs it was worked out from: compound, static load, radius and
/// vertical rate, as bits. Worked out again only when one of them changes (pressure, temperature, fuel, compound).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BeltTieMemo {
    pub key: [u64; 4],
    pub tie: Option<[f64; 3]>,
}
