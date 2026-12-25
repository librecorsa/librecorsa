//! Kerb hits, ported from `kerb-hits.ts`: a tyre's load against its own mean
//! over the last few hundredths of a second is the road's shape hitting it;
//! its rms, how often hard hits come, and whether they keep coming give what
//! the rumble and the rack feel of a kerb. Allocation-free.

use lc_math::det64;

use crate::js;

pub const KERB_HIT_TAU_S: f64 = 0.02;
pub const KERB_HIT_FAST_TAU_S: f64 = 0.002;
pub const KERB_HIT_FULL_SHARE: f64 = 0.5;
pub const KERB_HIT_FELT_SHARE: f64 = 0.25;
pub const KERB_HIT_COUNT_SHARE: f64 = 0.15;
pub const KERB_HIT_LEVEL_TAU_S: f64 = 0.06;
pub const KERB_HIT_RATE_HOLD_S: f64 = 0.25;
pub const KERB_FEEL_FULL_LEVEL: f64 = 0.8;

/// `KerbHitState` (see the TS for each field).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct KerbHitState {
    pub load_fast_n: f64,
    pub load_mean_n: f64,
    pub hit_n: f64,
    pub hit_pow_n2: f64,
    pub hit_rate_hz: f64,
    pub since_hit_s: f64,
    pub armed: bool,
    pub since_felt_s: f64,
    pub felt_run: f64,
    pub felt_armed: bool,
}

/// `createKerbHitState`.
impl Default for KerbHitState {
    fn default() -> Self {
        Self {
            load_fast_n: 0.0,
            load_mean_n: 0.0,
            hit_n: 0.0,
            hit_pow_n2: 0.0,
            hit_rate_hz: 0.0,
            since_hit_s: 1.0,
            armed: true,
            since_felt_s: 1.0,
            felt_run: 0.0,
            felt_armed: true,
        }
    }
}

/// `createKerbHitState`.
#[must_use]
pub fn create_kerb_hit_state() -> KerbHitState {
    KerbHitState::default()
}

/// `stepKerbHit`: one sub-step `h` (s) of a tyre at load `fz_n` on its
/// corner's static load `static_n`; no hit in the air.
pub fn step_kerb_hit(s: &mut KerbHitState, fz_n: f64, grounded: bool, static_n: f64, h: f64) {
    let gate = KERB_HIT_COUNT_SHARE * static_n;
    s.load_fast_n += (fz_n - s.load_fast_n) * (1.0 - det64::exp(-h / KERB_HIT_FAST_TAU_S));
    s.load_mean_n += (s.load_fast_n - s.load_mean_n) * (1.0 - det64::exp(-h / KERB_HIT_TAU_S));
    s.hit_n = if grounded { s.load_fast_n - s.load_mean_n } else { 0.0 };
    s.hit_pow_n2 += (s.hit_n * s.hit_n - s.hit_pow_n2) * (1.0 - det64::exp(-h / KERB_HIT_LEVEL_TAU_S));
    s.since_hit_s += h;
    s.since_felt_s += h;
    if s.hit_n < 0.0 {
        s.felt_armed = true;
    }
    if s.felt_armed && s.hit_n > KERB_HIT_FELT_SHARE * static_n {
        s.felt_armed = false;
        s.felt_run = if s.since_felt_s < KERB_HIT_RATE_HOLD_S { s.felt_run + 1.0 } else { 1.0 };
        s.since_felt_s = 0.0;
    }
    // A hit counts once: on crossing the gate after the load has come back under its mean
    if s.hit_n < 0.0 {
        s.armed = true;
    }
    if s.armed && s.hit_n > gate {
        s.armed = false;
        let gap_hz = 1.0 / js::max(s.since_hit_s, 1e-3);
        s.hit_rate_hz = if s.since_hit_s < KERB_HIT_RATE_HOLD_S {
            if s.hit_rate_hz > 0.0 { 0.6 * s.hit_rate_hz + 0.4 * gap_hz } else { gap_hz }
        } else {
            0.0
        };
        s.since_hit_s = 0.0;
    } else if s.since_hit_s > KERB_HIT_RATE_HOLD_S {
        s.hit_rate_hz = 0.0;
    }
}

/// `rawKerbHitLevel`: the hits' rms over the full-hit load, at most 1.5.
#[must_use]
pub fn raw_kerb_hit_level(s: &KerbHitState, static_n: f64) -> f64 {
    if static_n > 0.0 { js::min(1.5, s.hit_pow_n2.sqrt() / (KERB_HIT_FULL_SHARE * static_n)) } else { 0.0 }
}

/// `kerbHitLevel`: what a tyre feels of the road's shape, 0..1, while hard
/// hits keep coming.
#[must_use]
pub fn kerb_hit_level(s: &KerbHitState, static_n: f64) -> f64 {
    if s.felt_run >= 2.0 && s.since_felt_s < KERB_HIT_RATE_HOLD_S {
        js::min(1.0, raw_kerb_hit_level(s, static_n) / KERB_FEEL_FULL_LEVEL)
    } else {
        0.0
    }
}
