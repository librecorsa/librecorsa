//! Track surface table: what each kind of ground does to a tyre, as data.
//! Port of `src/lib/sim/track-surfaces.ts`.
//!
//! - `friction`: tyre grip multiplier in the dry.
//! - `wet_friction`: extra multiplier at full wetness, relative to asphalt in the same water.
//! - `rolling_resistance`: plough drag per newton of load on loose ground ([`surface_drag_n`]).
//! - `bump_height_m` / `bump_length_m`: a ripple along the surface (kerb serrations, grass and gravel bumps).
//! - `bump_rise`: 0 is a sinusoid; above 0, a row of blocks each climbing over this share of `bump_length_m`.
//! - `vibration`: rumble gain for force feedback, haptics and audio.
//! - `valid_track`: counts as the track for track limits.
//! - `max_rise_m`: for a raised surface, the most it may stand above the drivable surface beneath it.
//!
//! A track can override any field per kind ([`resolve_surface_table`]).

use crate::num::{floor, max, min};

/// Kinds of ground, with the wire values the TypeScript side uses for them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum SurfaceKind {
    Road = 0,
    Kerb = 1,
    Sausage = 2,
    Runoff = 3,
    Pitlane = 4,
    Grass = 5,
    Gravel = 6,
}

impl SurfaceKind {
    /// Every kind, in wire order.
    pub const ALL: [Self; 7] = [Self::Road, Self::Kerb, Self::Sausage, Self::Runoff, Self::Pitlane, Self::Grass, Self::Gravel];

    /// The `TrackSurfaceKind` string.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Road => "road",
            Self::Kerb => "kerb",
            Self::Sausage => "sausage",
            Self::Runoff => "runoff",
            Self::Pitlane => "pitlane",
            Self::Grass => "grass",
            Self::Gravel => "gravel",
        }
    }

    /// `isTrackSurfaceKind`: the kind a string names, if any.
    #[must_use]
    pub fn from_name(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.name() == s)
    }

    /// The kind for a wire value.
    #[must_use]
    pub const fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::Road),
            1 => Some(Self::Kerb),
            2 => Some(Self::Sausage),
            3 => Some(Self::Runoff),
            4 => Some(Self::Pitlane),
            5 => Some(Self::Grass),
            6 => Some(Self::Gravel),
            _ => None,
        }
    }
}

/// One surface kind's physics.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SurfaceProps {
    pub friction: f64,
    pub wet_friction: f64,
    pub rolling_resistance: f64,
    pub bump_height_m: f64,
    pub bump_length_m: f64,
    pub bump_rise: f64,
    pub vibration: f64,
    pub valid_track: bool,
    pub max_rise_m: f64,
}

const fn props(friction: f64, wet_friction: f64, rolling_resistance: f64, bump_height_m: f64, bump_length_m: f64, vibration: f64, valid_track: bool) -> SurfaceProps {
    SurfaceProps {
        friction,
        wet_friction,
        rolling_resistance,
        bump_height_m,
        bump_length_m,
        bump_rise: 0.0,
        vibration,
        valid_track,
        max_rise_m: f64::INFINITY,
    }
}

/// Every kind's props, indexed by [`SurfaceKind`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SurfaceTable(pub [SurfaceProps; 7]);

impl SurfaceTable {
    #[must_use]
    pub const fn get(&self, kind: SurfaceKind) -> &SurfaceProps {
        &self.0[kind as usize]
    }
}

impl core::ops::Index<SurfaceKind> for SurfaceTable {
    type Output = SurfaceProps;
    fn index(&self, kind: SurfaceKind) -> &SurfaceProps {
        &self.0[kind as usize]
    }
}

/// `DEFAULT_SURFACE_TABLE`.
pub const DEFAULT_SURFACE_TABLE: SurfaceTable = SurfaceTable([
    // road
    props(1.0, 1.0, 0.0, 0.0, 0.0, 0.0, true),
    // kerb: serrated painted concrete, a 2 mm ripple every 0.65 m, slippery when wet
    props(0.96, 0.72, 0.002, 0.002, 0.65, 1.0, true),
    // sausage
    props(0.85, 0.7, 0.01, 0.0, 0.0, 1.0, false),
    // runoff: paved ground past the track limits
    props(0.92, 0.75, 0.0, 0.0, 0.0, 0.15, false),
    // pitlane
    props(0.97, 0.95, 0.0, 0.0, 0.0, 0.0, false),
    // grass: soft and uneven, very slippery once wet
    props(0.6, 0.55, 0.04, 0.01, 2.4, 0.5, false),
    // gravel: loose stones, the car ploughs in
    props(0.45, 0.9, 0.5, 0.008, 1.1, 0.8, false),
]);

/// One kind's overrides (`Partial<SurfaceProps>`): `None` keeps the default.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SurfacePropsOverride {
    pub friction: Option<f64>,
    pub wet_friction: Option<f64>,
    pub rolling_resistance: Option<f64>,
    pub bump_height_m: Option<f64>,
    pub bump_length_m: Option<f64>,
    pub bump_rise: Option<f64>,
    pub vibration: Option<f64>,
    pub valid_track: Option<bool>,
    pub max_rise_m: Option<f64>,
}

/// `resolveSurfaceTable`: the default table with a track's overrides applied.
#[must_use]
pub fn resolve_surface_table(overrides: &[Option<SurfacePropsOverride>; 7]) -> SurfaceTable {
    let mut out = DEFAULT_SURFACE_TABLE;
    for (p, o) in out.0.iter_mut().zip(overrides) {
        let Some(o) = o else { continue };
        p.friction = o.friction.unwrap_or(p.friction);
        p.wet_friction = o.wet_friction.unwrap_or(p.wet_friction);
        p.rolling_resistance = o.rolling_resistance.unwrap_or(p.rolling_resistance);
        p.bump_height_m = o.bump_height_m.unwrap_or(p.bump_height_m);
        p.bump_length_m = o.bump_length_m.unwrap_or(p.bump_length_m);
        p.bump_rise = o.bump_rise.unwrap_or(p.bump_rise);
        p.vibration = o.vibration.unwrap_or(p.vibration);
        p.valid_track = o.valid_track.unwrap_or(p.valid_track);
        p.max_rise_m = o.max_rise_m.unwrap_or(p.max_rise_m);
    }
    out
}

/// Contact-patch speed (m/s) at which a surface's plough drag is fully built.
pub const SURFACE_DRAG_FULL_SPEED_MS: f64 = 20.0;
/// Above this patch speed (m/s) a tyre skims over loose ground and the plough drag eases off.
pub const SURFACE_DRAG_SKIM_FROM_MS: f64 = 22.0;
/// Patch speed (m/s) by which the skim is complete.
pub const SURFACE_DRAG_SKIM_FULL_MS: f64 = 50.0;
/// Share of the plough drag left once skimming.
pub const SURFACE_DRAG_SKIM_SHARE: f64 = 0.45;

/// `surfaceDragN`: plough drag of a loose surface on one tyre (N, ≥ 0), against the contact
/// patch's velocity over the ground.
#[must_use]
#[allow(clippy::neg_cmp_op_on_partial_ord)]
pub fn surface_drag_n(rolling_resistance: f64, fz_n: f64, patch_speed_ms: f64) -> f64 {
    if !(rolling_resistance > 0.0) || !(fz_n > 0.0) || !(patch_speed_ms > 0.0) {
        return 0.0;
    }
    let x = min(1.0, patch_speed_ms / SURFACE_DRAG_FULL_SPEED_MS);
    let k = min(
        1.0,
        max(0.0, (patch_speed_ms - SURFACE_DRAG_SKIM_FROM_MS) / (SURFACE_DRAG_SKIM_FULL_MS - SURFACE_DRAG_SKIM_FROM_MS)),
    );
    let skim = 1.0 - (1.0 - SURFACE_DRAG_SKIM_SHARE) * k * k * (3.0 - 2.0 * k);
    rolling_resistance * fz_n * x * x * (3.0 - 2.0 * x) * skim
}

/// Kerb cross-section: distance outward from the asphalt edge (m)...
pub const KERB_PROFILE_L: [f64; 5] = [-0.3, 0.05, 0.45, 0.95, 1.35];
/// ...and height above the road (m).
pub const KERB_PROFILE_Z: [f64; 5] = [0.0, 0.018, 0.032, 0.026, 0.0];

/// `kerbProfileM`: kerb height above the road (m) `outward_m` metres outward from the asphalt edge.
#[must_use]
pub fn kerb_profile_m(outward_m: f64) -> f64 {
    let l = &KERB_PROFILE_L;
    let z = &KERB_PROFILE_Z;
    if outward_m <= l[0] || outward_m >= l[l.len() - 1] {
        return 0.0;
    }
    let mut i = 0;
    while outward_m > l[i + 1] {
        i += 1;
    }
    let f = (outward_m - l[i]) / (l[i + 1] - l[i]);
    z[i] + (z[i + 1] - z[i]) * f
}

/// The most of a block's length its climb may take (`bump_rise`).
pub const MAX_BUMP_RISE: f64 = 0.95;

/// `surfaceRippleM`: ripple height of a surface (m) at `along_m` metres along it, scaled by
/// `lateral_fade` (pass 1.0 for the TS default).
#[must_use]
pub fn surface_ripple_m(props: &SurfaceProps, along_m: f64, lateral_fade: f64) -> f64 {
    if props.bump_height_m <= 0.0 || props.bump_length_m <= 0.0 {
        return 0.0;
    }
    if props.bump_rise > 0.0 {
        let rise = min(props.bump_rise, MAX_BUMP_RISE);
        let x = along_m / props.bump_length_m;
        let f = x - floor(x);
        return props.bump_height_m * lateral_fade * if f < rise { f / rise } else { (1.0 - f) / (1.0 - rise) };
    }
    props.bump_height_m * lateral_fade * lc_math::det64::sin((2.0 * core::f64::consts::PI * along_m) / props.bump_length_m)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_round_trip() {
        for (i, k) in SurfaceKind::ALL.into_iter().enumerate() {
            assert_eq!(k as usize, i);
            assert_eq!(SurfaceKind::from_u8(i as u8), Some(k));
            assert_eq!(SurfaceKind::from_name(k.name()), Some(k));
        }
        assert_eq!(SurfaceKind::from_name("constructor"), None);
        assert_eq!(SurfaceKind::from_u8(7), None);
    }

    #[test]
    fn overrides_apply_per_field() {
        let mut o = [None; 7];
        o[SurfaceKind::Kerb as usize] = Some(SurfacePropsOverride { bump_rise: Some(0.2), bump_height_m: Some(0.016), ..Default::default() });
        let t = resolve_surface_table(&o);
        assert_eq!(t[SurfaceKind::Kerb].bump_rise, 0.2);
        assert_eq!(t[SurfaceKind::Kerb].bump_height_m, 0.016);
        assert_eq!(t[SurfaceKind::Kerb].friction, 0.96);
        assert_eq!(t[SurfaceKind::Road], DEFAULT_SURFACE_TABLE[SurfaceKind::Road]);
    }
}
