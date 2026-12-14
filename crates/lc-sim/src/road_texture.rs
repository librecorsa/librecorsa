//! Road micro-unevenness the tyres roll over, ported from `road-texture.ts`:
//! ISO 8608's displacement spectrum at a smooth class A level, synthesised as
//! six plane waves at spread headings, each enveloped by the contact patch
//! (sin(ka)/(ka)), plus per-circuit roughness and settled concrete slabs with
//! expansion joints. A function of world position only.
//!
//! The TS builds its sine and sinc tables and band constants with `Math.sin`,
//! `Math.cos` and `Math.pow` at module load; here they are built once with
//! `det64` on first use ([`road_texture_tables`]), so `ROAD_TEXTURE_RMS_M` is
//! the function [`road_texture_rms_m`].

use std::sync::OnceLock;

use lc_math::det64;

use crate::js;

const PI: f64 = core::f64::consts::PI;
const ISO8608_N0: f64 = 0.1;
const ROAD_GD0: f64 = 4e-6;
const LONGEST_WAVELENGTH_M: f64 = 5.0;
const SHORTEST_WAVELENGTH_M: f64 = 0.2;
const BANDS: usize = 6;
const SINC_MAX: f64 = 12.0;
const SINC_STEPS: usize = 1024;
const SIN_BITS: u32 = 12;
const SIN_STEPS: usize = 1 << SIN_BITS;
const SIN_MASK: i32 = (SIN_STEPS - 1) as i32;
const COS_OFFSET: i32 = (SIN_STEPS >> 2) as i32;

/// The tables and band constants (the TS's module-load state).
#[derive(Debug)]
pub struct RoadTextureTables {
    sinc: [f64; SINC_STEPS + 2],
    sin: [f64; SIN_STEPS + 1],
    inv_two_pi_steps: f64,
    pub band_k: [f64; BANDS],
    pub band_kx: [f64; BANDS],
    pub band_kz: [f64; BANDS],
    pub band_amp: [f64; BANDS],
    pub band_phase: [f64; BANDS],
    pub rms_m: f64,
}

#[allow(clippy::cast_precision_loss, reason = "table indices are small")]
fn build_tables() -> RoadTextureTables {
    let mut sinc = [0.0; SINC_STEPS + 2];
    for (i, v) in sinc.iter_mut().enumerate() {
        let x = (i as f64 * SINC_MAX) / SINC_STEPS as f64;
        *v = if x > 0.0 { det64::sin(x) / x } else { 1.0 };
    }
    let mut sin = [0.0; SIN_STEPS + 1];
    for (i, v) in sin.iter_mut().enumerate() {
        *v = det64::sin((i as f64 * 2.0 * PI) / SIN_STEPS as f64);
    }
    let golden_angle = PI * (3.0 - 5.0_f64.sqrt());
    let ratio = js::pow(LONGEST_WAVELENGTH_M / SHORTEST_WAVELENGTH_M, 1.0 / (BANDS as f64 - 1.0));
    let half_band = ratio.sqrt();
    let mut t = RoadTextureTables {
        sinc,
        sin,
        inv_two_pi_steps: SIN_STEPS as f64 / (2.0 * PI),
        band_k: [0.0; BANDS],
        band_kx: [0.0; BANDS],
        band_kz: [0.0; BANDS],
        band_amp: [0.0; BANDS],
        band_phase: [0.0; BANDS],
        rms_m: 0.0,
    };
    for i in 0..BANDS {
        let fi = i as f64;
        let n = 1.0 / (LONGEST_WAVELENGTH_M / js::pow(ratio, fi));
        let dn = n * (half_band - 1.0 / half_band);
        // `x ** 2` is x·x in V8
        let q = ISO8608_N0 / n;
        let gd = ROAD_GD0 * (q * q);
        let k = 2.0 * PI * n;
        let heading = (fi + 0.5) * golden_angle;
        t.band_k[i] = k;
        t.band_kx[i] = k * det64::cos(heading);
        t.band_kz[i] = k * det64::sin(heading);
        t.band_amp[i] = (2.0 * gd * dn).sqrt();
        t.band_phase[i] = 2.0 * PI * ((fi * core::f64::consts::SQRT_2) % 1.0);
    }
    t.rms_m = t.band_amp.iter().fold(0.0, |s, a| s + 0.5 * a * a).sqrt();
    t
}

/// The tables, built on first use.
pub fn road_texture_tables() -> &'static RoadTextureTables {
    static TABLES: OnceLock<RoadTextureTables> = OnceLock::new();
    TABLES.get_or_init(build_tables)
}

/// `ROAD_TEXTURE_RMS_M`: RMS of the unfiltered texture (m).
#[must_use]
pub fn road_texture_rms_m() -> f64 {
    road_texture_tables().rms_m
}

/// JS `ToInt32`.
fn to_int32(x: f64) -> i32 {
    if !x.is_finite() {
        return 0;
    }
    let m = x.trunc() % 4_294_967_296.0;
    #[allow(clippy::cast_possible_truncation, reason = "|m| < 2^32; wrapping to i32 is ToInt32")]
    let w = m as i64 as i32;
    w
}

fn sinc(t: &RoadTextureTables, x: f64) -> f64 {
    if x >= SINC_MAX {
        return det64::sin(x) / x;
    }
    #[allow(clippy::cast_precision_loss, reason = "1024")]
    let u = (x * SINC_STEPS as f64) / SINC_MAX;
    let i = to_int32(u);
    let at = |k: i32| usize::try_from(k).ok().and_then(|k| t.sinc.get(k).copied()).unwrap_or(f64::NAN);
    at(i) + (at(i + 1) - at(i)) * (u - f64::from(i))
}

/// Slope of the texture (dh/dx, dh/dz) (`RoadTextureSlope`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RoadTextureSlope {
    pub dhdx: f64,
    pub dhdz: f64,
}

/// `ConcreteSlabZone`: a concrete-runway or rough zone (an axis-aligned
/// world XZ rectangle with a smooth edge fade).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ConcreteSlabZone {
    pub cx: f64,
    pub cz: f64,
    pub half_x: f64,
    pub half_z: f64,
    pub fade_m: f64,
    pub roughness_scale: f64,
    pub grid_angle_rad: f64,
    pub slab_length_m: f64,
    pub slab_width_m: f64,
    pub slab_amp_m: f64,
    pub seam_amp_m: f64,
    pub seam_sigma_m: f64,
}

/// `CircuitRoadProfile`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CircuitRoadProfile<'a> {
    pub base_roughness_scale: f64,
    pub slab_zones: &'a [ConcreteSlabZone],
}

const SEBRING_ZONES: [ConcreteSlabZone; 2] = [
    // Turn 1 onto the WWII runway slabs
    ConcreteSlabZone {
        cx: 265.0,
        cz: 205.0,
        half_x: 130.0,
        half_z: 100.0,
        fade_m: 22.0,
        roughness_scale: 2.8,
        grid_angle_rad: 0.14,
        slab_length_m: 7.62,
        slab_width_m: 6.1,
        slab_amp_m: 0.0065,
        seam_amp_m: 0.0038,
        seam_sigma_m: 0.18,
    },
    // Turn 17, Sunset Bend
    ConcreteSlabZone {
        cx: -425.0,
        cz: 390.0,
        half_x: 145.0,
        half_z: 135.0,
        fade_m: 24.0,
        roughness_scale: 3.4,
        grid_angle_rad: -0.18,
        slab_length_m: 7.62,
        slab_width_m: 6.1,
        slab_amp_m: 0.009,
        seam_amp_m: 0.0052,
        seam_sigma_m: 0.18,
    },
];

/// Sebring's former airfield: rougher asphalt and two concrete runway zones.
pub const SEBRING_ROAD_PROFILE: CircuitRoadProfile<'static> =
    CircuitRoadProfile { base_roughness_scale: 1.5, slab_zones: &SEBRING_ZONES };

/// `circuitRoadProfile`: a circuit's bump profile, `None` for the standard
/// smooth asphalt. Only the table's own ids match: the TS's object lookup
/// also finds inherited names such as `constructor`, which are no circuit.
#[must_use]
pub fn circuit_road_profile(track_id: Option<&str>) -> Option<&'static CircuitRoadProfile<'static>> {
    match track_id {
        Some("sebring") => Some(&SEBRING_ROAD_PROFILE),
        _ => None,
    }
}

/// `slabHash`: a deterministic hash in [−1, 1] of a slab's grid cell.
fn slab_hash(ix: f64, iz: f64) -> f64 {
    let n = to_int32(ix).wrapping_mul(374_761_393).wrapping_add(to_int32(iz).wrapping_mul(668_265_263));
    #[allow(clippy::cast_possible_wrap, clippy::cast_sign_loss, reason = "JS's int32 / uint32 views of one word")]
    let n = (n ^ ((n as u32 >> 13) as i32)).wrapping_mul(1_274_126_177);
    #[allow(clippy::cast_possible_wrap, clippy::cast_sign_loss, reason = "as above")]
    let n = n ^ ((n as u32 >> 16) as i32);
    #[allow(clippy::cast_sign_loss, reason = "`n >>> 0`")]
    let u = n as u32;
    (f64::from(u) / 2_147_483_647.5) - 1.0
}

fn fade5(t: f64) -> f64 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

fn dfade5(t: f64) -> f64 {
    30.0 * t * t * (t - 1.0) * (t - 1.0)
}

/// `zoneWeight`: the zone's weight at (x, z) and its gradient; 0 outside.
fn zone_weight(x: f64, z: f64, zf: &ConcreteSlabZone) -> Option<(f64, f64, f64)> {
    let rx = x - zf.cx;
    let ax = rx.abs();
    if ax >= zf.half_x {
        return None;
    }
    let rz = z - zf.cz;
    let az = rz.abs();
    if az >= zf.half_z {
        return None;
    }
    let inv_fade = 1.0 / js::max(1e-3, zf.fade_m);
    let mx = zf.half_x - ax;
    let mz = zf.half_z - az;
    let (mut wx, mut dwx) = (1.0, 0.0);
    if mx < zf.fade_m {
        let t = mx * inv_fade;
        wx = fade5(t);
        dwx = (if rx >= 0.0 { -1.0 } else { 1.0 }) * dfade5(t) * inv_fade;
    }
    let (mut wz, mut dwz) = (1.0, 0.0);
    if mz < zf.fade_m {
        let t = mz * inv_fade;
        wz = fade5(t);
        dwz = (if rz >= 0.0 { -1.0 } else { 1.0 }) * dfade5(t) * inv_fade;
    }
    Some((wx * wz, dwx * wz, wx * dwz))
}

/// `evalConcreteSlabs`: the zone's slab undulation and joints at (x, z), and
/// their world gradient when `need_slope`.
#[allow(clippy::similar_names, reason = "the TS's names")]
fn eval_concrete_slabs(world_x: f64, world_z: f64, patch_a: f64, seam_scale: f64, zone: &ConcreteSlabZone, need_slope: bool) -> (f64, f64, f64) {
    let ca = det64::cos(zone.grid_angle_rad);
    let sa = det64::sin(zone.grid_angle_rad);
    let lx = world_x - zone.cx;
    let lz = world_z - zone.cz;
    let u = lx * ca + lz * sa;
    let v = -lx * sa + lz * ca;

    let inv_l = 1.0 / zone.slab_length_m;
    let inv_w = 1.0 / zone.slab_width_m;
    let gu = u * inv_l;
    let gv = v * inv_w;
    let iu = gu.floor();
    let iv = gv.floor();
    let fu = gu - iu;
    let fv = gv - iv;

    // 1. Settled slabs: quintic value noise on the slab grid
    let h00 = slab_hash(iu, iv);
    let h10 = slab_hash(iu + 1.0, iv);
    let h01 = slab_hash(iu, iv + 1.0);
    let h11 = slab_hash(iu + 1.0, iv + 1.0);
    let su = fade5(fu);
    let sv = fade5(fv);
    let a0 = h00 + (h10 - h00) * su;
    let a1 = h01 + (h11 - h01) * su;
    let mut h = zone.slab_amp_m * (a0 + (a1 - a0) * sv);
    let (mut dhu, mut dhv) = (0.0, 0.0);
    if need_slope {
        let dsu = dfade5(fu) * inv_l;
        let dsv = dfade5(fv) * inv_w;
        dhu = zone.slab_amp_m * (((h10 - h00) + ((h11 - h01) - (h10 - h00)) * sv) * dsu);
        dhv = zone.slab_amp_m * ((a1 - a0) * dsv);
    }

    // 2. Expansion joints on both slab edges, enveloped by the contact patch
    if zone.seam_amp_m > 0.0 && seam_scale > 0.0 {
        let sig = zone.seam_sigma_m;
        let env = 1.0 / (1.0 + (patch_a / sig) * (patch_a / sig)).sqrt();
        let amp = zone.seam_amp_m * env * seam_scale;
        let inv_two_sig2 = 0.5 / (sig * sig);

        let du = (if fu < 0.5 { fu } else { fu - 1.0 }) * zone.slab_length_m;
        if du.abs() < sig * 4.0 {
            let e = det64::exp(-du * du * inv_two_sig2);
            let lip = 0.35 * (du / sig);
            h += amp * (-1.0 + lip) * e;
            if need_slope {
                dhu += amp * (0.35 / sig - (-1.0 + lip) * (du / (sig * sig))) * e;
            }
        }
        let dv = (if fv < 0.5 { fv } else { fv - 1.0 }) * zone.slab_width_m;
        if dv.abs() < sig * 4.0 {
            let e = det64::exp(-dv * dv * inv_two_sig2);
            let amp_v = 0.55 * amp;
            h += -amp_v * e;
            if need_slope {
                dhv += amp_v * (dv / (sig * sig)) * e;
            }
        }
    }
    if need_slope { (h, dhu * ca - dhv * sa, dhu * sa + dhv * ca) } else { (h, 0.0, 0.0) }
}

/// `roadTextureHeightM`: the road's height perturbation (m, + up) at world
/// (x, z) as a tyre of contact half-length `patch_half_length_m` feels it (0
/// for the point height), its gradient into `slope` when given, with a
/// circuit's `profile`; `seam_scale` (the TS's default 1) scales the joints.
#[allow(clippy::similar_names, reason = "the TS's names")]
pub fn road_texture_height_m(
    world_x: f64,
    world_z: f64,
    patch_half_length_m: f64,
    slope: Option<&mut RoadTextureSlope>,
    profile: Option<&CircuitRoadProfile<'_>>,
    seam_scale: f64,
) -> f64 {
    let t = road_texture_tables();
    let need_slope = slope.is_some();
    let (mut h, mut dx, mut dz) = (0.0, 0.0, 0.0);
    let patch_a = if patch_half_length_m > 0.0 { patch_half_length_m } else { 0.0 };
    for i in 0..BANDS {
        let amp = t.band_amp[i] * sinc(t, t.band_k[i] * patch_a);
        let u = (t.band_kx[i] * world_x + t.band_kz[i] * world_z + t.band_phase[i]) * t.inv_two_pi_steps;
        let uf = u.floor();
        let frac = u - uf;
        let idx = to_int32(uf) & SIN_MASK;
        #[allow(clippy::cast_sign_loss, reason = "masked to 0..4095")]
        let (s0, s1) = (t.sin[idx as usize], t.sin[idx as usize + 1]);
        let s_val = s0 + (s1 - s0) * frac;
        h += amp * s_val;
        if need_slope {
            #[allow(clippy::cast_sign_loss, reason = "masked to 0..4095")]
            let c_idx = ((idx + COS_OFFSET) & SIN_MASK) as usize;
            let c_val = t.sin[c_idx] + (t.sin[c_idx + 1] - t.sin[c_idx]) * frac;
            let c = amp * c_val;
            dx += c * t.band_kx[i];
            dz += c * t.band_kz[i];
        }
    }

    if let Some(profile) = profile {
        let mut rough_scale = profile.base_roughness_scale;
        let (mut d_rough_dx, mut d_rough_dz) = (0.0, 0.0);
        let (mut slab_h, mut slab_dx, mut slab_dz) = (0.0, 0.0, 0.0);
        for zone in profile.slab_zones {
            let Some((w, zw_dx, zw_dz)) = zone_weight(world_x, world_z, zone) else { continue };
            if w <= 0.0 {
                continue;
            }
            let extra_rough = zone.roughness_scale - profile.base_roughness_scale;
            rough_scale += w * extra_rough;
            if need_slope {
                d_rough_dx += zw_dx * extra_rough;
                d_rough_dz += zw_dz * extra_rough;
            }
            let (sh, s_dx, s_dz) = eval_concrete_slabs(world_x, world_z, patch_a, seam_scale, zone, need_slope);
            slab_h += w * sh;
            if need_slope {
                slab_dx += w * s_dx + zw_dx * sh;
                slab_dz += w * s_dz + zw_dz * sh;
            }
        }
        if need_slope {
            dx = dx * rough_scale + h * d_rough_dx + slab_dx;
            dz = dz * rough_scale + h * d_rough_dz + slab_dz;
        }
        h = h * rough_scale + slab_h;
    }

    if let Some(s) = slope {
        s.dhdx = dx;
        s.dhdz = dz;
    }
    h
}
