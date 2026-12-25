//! Determinism golden: a fixed stream of 10,000 input vectors through every
//! deterministic function, hashed as little-endian `f64` bits with SHA-256.
//! Native and wasm32 builds must report the same digest.
//!
//! Per vector `k` (inputs from one xorshift64* stream seeded with [`GOLDEN_SEED`]):
//! 19 `det64` results, 14 `det32` results (widened exactly to `f64`), a Rodrigues
//! rotation (3), a quaternion rotation (3), a 3-sphere intersection (6) and two
//! exponential relaxation values. Every value goes through
//! [`crate::canonicalize_f64`] before hashing. The stream is prefixed with the
//! ASCII tag `lc-math/determinism-golden/v1` and the vector count as `u64` LE.

use sha2::{Digest, Sha256};

use crate::{canonicalize_f64, det32, det64, rodrigues_rotate, sphere3_intersect, Quat, Vec3};

/// Number of input vectors.
pub const GOLDEN_VECTORS: usize = 10_000;
/// xorshift64* seed.
pub const GOLDEN_SEED: u64 = 0x9E37_79B9_7F4A_7C15;

const TAG: &[u8] = b"lc-math/determinism-golden/v1";

/// Digest plus the checks made while generating it.
#[derive(Clone, Copy, Debug)]
pub struct GoldenReport {
    /// SHA-256 of the canonical output stream.
    pub digest: [u8; 32],
    /// Vectors hashed.
    pub vectors: usize,
    /// `f64` values hashed.
    pub values: usize,
    /// Worst `| |p − c_i| − r_i |` over every 3-sphere solution, metres.
    pub max_sphere_residual_m: f64,
    /// 3-sphere cases that returned `None` (expected 0: every case has a solution).
    pub sphere_misses: usize,
}

struct XorShift64Star(u64);

impl XorShift64Star {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    /// Uniform in `[0, 1)` from the top 53 bits (exact conversion).
    fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 * (1.0 / 9_007_199_254_740_992.0)
    }

    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.unit()
    }

    fn vec3(&mut self, lo: f64, hi: f64) -> Vec3 {
        Vec3::new(self.range(lo, hi), self.range(lo, hi), self.range(lo, hi))
    }

    fn unit_vec3(&mut self) -> Vec3 {
        loop {
            let v = self.vec3(-1.0, 1.0);
            let l2 = v.length_sq();
            if l2 > 1e-2 && l2 <= 1.0 {
                return v / det64::sqrt(l2);
            }
        }
    }
}

struct Hasher {
    sha: Sha256,
    values: usize,
}

impl Hasher {
    fn f64(&mut self, x: f64) {
        self.sha.update(canonicalize_f64(x).to_bits().to_le_bytes());
        self.values += 1;
    }

    fn f32(&mut self, x: f32) {
        self.f64(f64::from(x));
    }

    fn vec3(&mut self, v: Vec3) {
        self.f64(v.x);
        self.f64(v.y);
        self.f64(v.z);
    }
}

/// Runs the golden and returns the digest with its side checks.
#[must_use]
pub fn determinism_golden_report() -> GoldenReport {
    let mut rng = XorShift64Star(GOLDEN_SEED);
    let mut h = Hasher { sha: Sha256::new(), values: 0 };
    h.sha.update(TAG);
    h.sha.update((GOLDEN_VECTORS as u64).to_le_bytes());
    let mut max_res = 0.0_f64;
    let mut misses = 0usize;

    for _ in 0..GOLDEN_VECTORS {
        // f64, correctly rounded.
        let a = rng.range(-10.0, 10.0);
        let u = rng.range(-1.0, 1.0);
        let b = rng.range(-100.0, 100.0);
        let (y, x) = (rng.range(-5.0, 5.0), rng.range(-5.0, 5.0));
        let e = rng.range(-20.0, 20.0);
        let l = rng.range(1e-6, 1e6);
        let (px, py) = (rng.range(1e-3, 1e3), rng.range(-8.0, 8.0));
        h.f64(det64::sin(a));
        h.f64(det64::cos(a));
        h.f64(det64::tan(a));
        h.f64(det64::asin(u));
        h.f64(det64::acos(u));
        h.f64(det64::atan(b));
        h.f64(det64::atan2(y, x));
        h.f64(det64::exp(e));
        h.f64(det64::exp2(e));
        h.f64(det64::ln(l));
        h.f64(det64::log2(l));
        h.f64(det64::log10(l));
        h.f64(det64::powf(px, py));
        h.f64(det64::sinh(a));
        h.f64(det64::cosh(a));
        h.f64(det64::tanh(a));
        h.f64(det64::hypot(y, x));
        h.f64(det64::cbrt(b));
        h.f64(det64::powf_fast(px, py));

        // f32, alice-det-math.
        let (a32, u32_, b32) = (a as f32, u as f32, b as f32);
        let (y32, x32, e32, l32) = (y as f32, x as f32, (e * 4.0) as f32, l as f32);
        h.f32(det32::sin(a32));
        h.f32(det32::cos(a32));
        h.f32(det32::tan(a32));
        h.f32(det32::asin(u32_));
        h.f32(det32::acos(u32_));
        h.f32(det32::atan(b32));
        h.f32(det32::atan2(y32, x32));
        h.f32(det32::exp(e32));
        h.f32(det32::ln(l32));
        h.f32(det32::log2(l32));
        h.f32(det32::powf(px as f32, py as f32));
        h.f32(det32::tanh(a32));
        h.f32(det32::cbrt(b32));
        h.f32(det32::hypot(y32, x32));

        // Rodrigues and quaternion rotation of the same vector.
        let v = rng.vec3(-2.0, 2.0);
        let k = rng.unit_vec3();
        let ang = rng.range(-core::f64::consts::PI, core::f64::consts::PI);
        h.vec3(rodrigues_rotate(v, k, ang));
        h.vec3(Quat::from_axis_angle(k, ang).rotate(v));

        // 3-sphere intersection built around a known solution, suspension scale.
        let p = rng.vec3(-0.5, 0.5);
        let c1 = p + rng.unit_vec3() * rng.range(0.1, 0.6);
        let c2 = p + rng.unit_vec3() * rng.range(0.1, 0.6);
        let c3 = p + rng.unit_vec3() * rng.range(0.1, 0.6);
        let (r1, r2, r3) = (p.distance(c1), p.distance(c2), p.distance(c3));
        match sphere3_intersect(c1, r1, c2, r2, c3, r3) {
            Some(pair) => {
                h.vec3(pair.pos);
                h.vec3(pair.neg);
                for s in [pair.pos, pair.neg] {
                    for (c, r) in [(c1, r1), (c2, r2), (c3, r3)] {
                        let res = (s.distance(c) - r).abs();
                        if res > max_res {
                            max_res = res;
                        }
                    }
                }
            }
            None => {
                misses += 1;
                for _ in 0..6 {
                    h.f64(f64::NAN);
                }
            }
        }

        // Tyre contact lag, 2 kHz substep.
        let v_reg = rng.range(0.0, 100.0);
        let sigma = rng.range(0.05, 1.0);
        let prev = rng.range(-1.0, 1.0);
        h.f64(crate::relaxation_factor(v_reg, 0.0005, sigma));
        h.f64(crate::relax_exp(prev, 0.0, v_reg, 0.0005, sigma));
    }

    GoldenReport {
        digest: h.sha.finalize().into(),
        vectors: GOLDEN_VECTORS,
        values: h.values,
        max_sphere_residual_m: max_res,
        sphere_misses: misses,
    }
}

/// SHA-256 of the determinism golden stream (see the module docs).
#[must_use]
pub fn determinism_golden_digest() -> [u8; 32] {
    determinism_golden_report().digest
}
