//! The ground under a tyre as its contact patch feels it: five ground samples
//! (patch centre, leading and trailing ends, two tread edges) folded into one
//! enveloped effective road height and a plane-fit normal. Port of
//! `src/lib/sim/f12026-car/ContactPatch.ts`.
//!
//! The effective-road model of Zegelaar (1998), Schmeitz (2004) and Pacejka
//! (Tire and Vehicle Dynamics, ch. 10): a tandem two-point follower spaced about
//! the patch length, riding on cams the shape of the tyre's unloaded profile.
//!
//! - Height: the centre raised by the largest of the fore-aft pair's mean rise
//!   (texture shorter than the patch averages out), the tread-edge pair's mean
//!   rise (one shoulder up a raised edge lifts the tyre) and the higher fore-aft
//!   rise less the cam drop `c` (a step taller than `c` meets the tyre's arc);
//!   never lowered, so a seam or hole cannot pull the tyre into it.
//! - Normal: the plane through the samples that reach the enveloped height
//!   (within [`CONTACT_TOL_M`]). A sample in a slot or past a drop tilts nothing;
//!   the slope is capped at `max_slope`.
//! - Surface and grip come from the centre sample.
//!
//! No heap: the five points and hits live on the stack.

use crate::ground::{GroundHit, GroundQuery};
use crate::num::{max, min};
use lc_math::det64::sqrt;

/// A sample within this of the enveloped contact height carries the tyre (m).
pub const CONTACT_TOL_M: f64 = 0.003;

/// The centre's own surface agrees with the local sample plane when their slopes
/// differ by no more than this (rise over run, about 3°).
pub const OWN_SLOPE_TOL: f64 = 0.05;

/// The smaller-magnitude of two slopes when they agree in sign, else zero (minmod).
fn gentler(a: f64, b: f64) -> f64 {
    if a > 0.0 && b > 0.0 {
        return if a < b { a } else { b };
    }
    if a < 0.0 && b < 0.0 {
        return if a > b { a } else { b };
    }
    0.0
}

/// Slope along one axis from a pair of samples (a ahead / left, b behind / right)
/// and whichever of them touch (`pairSlope` in the TS).
#[allow(clippy::too_many_arguments, clippy::fn_params_excessive_bools)]
fn pair_slope(ra: f64, rb: f64, in_a: bool, in_b: bool, lift: f64, half: f64, s0: f64, centre_in: bool, own_agrees: bool) -> f64 {
    if in_a && in_b {
        return s0 + (ra - rb) / (2.0 * half);
    }
    if in_a {
        return s0 + (ra - lift) / half;
    }
    if in_b {
        return s0 + (lift - rb) / half;
    }
    if centre_in || own_agrees { s0 } else { 0.0 }
}

/// A tyre's contact patch geometry.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ContactPatch {
    /// Half the patch length (m): the leading and trailing samples sit this far ahead and behind.
    pub half_length: f64,
    /// Half the tread width (m): the edge samples sit this far left and right.
    pub half_width: f64,
    /// Unloaded tyre radius (m), the cams' profile.
    pub tyre_radius: f64,
    /// Steepest ground slope (rise over run) the normal may take.
    pub max_slope: f64,
}

impl ContactPatch {
    /// [`query_contact_patch`] with this geometry.
    #[allow(clippy::too_many_arguments)]
    pub fn envelope<G: GroundQuery + ?Sized>(&self, ground: &G, x: f64, z: f64, probe_y: f64, fwd_x: f64, fwd_z: f64, out: &mut GroundHit) -> bool {
        query_contact_patch(ground, x, z, probe_y, fwd_x, fwd_z, self.half_length, self.half_width, self.tyre_radius, self.max_slope, out)
    }
}

/// `queryContactPatch`: the ground under a tyre's contact patch, written into
/// `out` (height, normal, surface tags). False when nothing is under the patch
/// centre (airborne), as a single query would be.
///
/// `(x, z)` is the patch centre, `probe_y` the highest surface considered,
/// `(fwd_x, fwd_z)` the wheel's unit horizontal heading.
#[allow(clippy::too_many_arguments, clippy::many_single_char_names, clippy::similar_names, clippy::neg_cmp_op_on_partial_ord)]
pub fn query_contact_patch<G: GroundQuery + ?Sized>(
    ground: &G,
    x: f64,
    z: f64,
    probe_y: f64,
    fwd_x: f64,
    fwd_z: f64,
    half_length: f64,
    half_width: f64,
    tyre_radius: f64,
    max_slope: f64,
    out: &mut GroundHit,
) -> bool {
    if ground.smooth() || !(half_length > 0.0) || !(half_width > 0.0) {
        return ground.query(x, z, probe_y, out);
    }
    // Left of the heading, horizontal (Y up: up × forward)
    let left_x = fwd_z;
    let left_z = -fwd_x;
    let xs = [x, x + fwd_x * half_length, x - fwd_x * half_length, x + left_x * half_width, x - left_x * half_width];
    let zs = [z, z + fwd_z * half_length, z - fwd_z * half_length, z + left_z * half_width, z - left_z * half_width];
    // hits[0] stands for `out` (the TS aliases it), so it starts as `out` and is written back whatever the result
    let mut hits = [*out, GroundHit::default(), GroundHit::default(), GroundHit::default(), GroundHit::default()];
    let found = match ground.query_many(&xs, &zs, probe_y, &mut hits, 1) {
        // Only the centre needs its surface tags and normal; the outer samples give heights
        Some(mask) => mask,
        None => {
            let mut mask = 0u16;
            for (i, hit) in hits.iter_mut().enumerate() {
                if ground.query(xs[i], zs[i], probe_y, hit) {
                    mask |= 1 << i;
                }
            }
            mask
        }
    };
    *out = hits[0];
    if found & 1 == 0 {
        return false;
    }
    let h_c = out.height;
    // The centre's own normal, before `out` takes the patch's
    let (own_nx, own_ny, own_nz) = (out.nx, out.ny, out.nz);

    // Heights at the patch's ends and tread edges; a sample with no ground under it takes the opposite one's slope
    let lead = if found & 2 != 0 { hits[1].height } else { f64::NAN };
    let trail = if found & 4 != 0 { hits[2].height } else { f64::NAN };
    let left = if found & 8 != 0 { hits[3].height } else { f64::NAN };
    let right = if found & 16 != 0 { hits[4].height } else { f64::NAN };
    let d_lead = if !lead.is_nan() {
        lead - h_c
    } else if !trail.is_nan() {
        h_c - trail
    } else {
        0.0
    };
    let d_trail = if !trail.is_nan() { trail - h_c } else { -d_lead };
    let d_left = if !left.is_nan() {
        left - h_c
    } else if !right.is_nan() {
        h_c - right
    } else {
        0.0
    };
    let d_right = if !right.is_nan() { right - h_c } else { -d_left };

    // The local road plane through the centre, and each sample's rise over it (a hole or drop counts at most `cam` deep)
    let s_along0 = gentler(d_lead / half_length, -d_trail / half_length);
    let s_across0 = gentler(d_left / half_width, -d_right / half_width);
    let l = min(half_length, tyre_radius);
    let cam = tyre_radius - sqrt(tyre_radius * tyre_radius - l * l);
    let r_lead = max(-cam, d_lead - s_along0 * half_length);
    let r_trail = max(-cam, d_trail + s_along0 * half_length);
    let r_left = max(-cam, d_left - s_across0 * half_width);
    let r_right = max(-cam, d_right + s_across0 * half_width);

    let lift = max(max(max(0.0, 0.5 * (r_lead + r_trail)), 0.5 * (r_left + r_right)), max(r_lead, r_trail) - cam);
    out.height = h_c + lift;

    // Plane-fit slope through the samples that reach the enveloped height, capped. The centre's own surface slopes
    // (from its hit's normal) are −(n·axis) / ny.
    let touch = lift - CONTACT_TOL_M;
    let centre_in = lift <= CONTACT_TOL_M;
    let own_along_agrees = (own_nx * fwd_x + own_nz * fwd_z + s_along0 * own_ny).abs() <= OWN_SLOPE_TOL * own_ny;
    let own_across_agrees = (own_nx * left_x + own_nz * left_z + s_across0 * own_ny).abs() <= OWN_SLOPE_TOL * own_ny;
    let s_along = pair_slope(r_lead, r_trail, r_lead >= touch, r_trail >= touch, lift, half_length, s_along0, centre_in, own_along_agrees);
    let s_across = pair_slope(r_left, r_right, r_left >= touch, r_right >= touch, lift, half_width, s_across0, centre_in, own_across_agrees);
    let mut gx = s_along * fwd_x + s_across * left_x;
    let mut gz = s_along * fwd_z + s_across * left_z;
    let g = sqrt(gx * gx + gz * gz);
    if g > max_slope {
        gx *= max_slope / g;
        gz *= max_slope / g;
    }
    let inv = 1.0 / sqrt(1.0 + gx * gx + gz * gz);
    out.nx = -gx * inv;
    out.ny = inv;
    out.nz = -gz * inv;
    true
}
