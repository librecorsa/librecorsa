//! The plank's contact window as it travels from the physics to the floor
//! sparks, ported from `plank-contact.ts`: every hop adds its window into the
//! next and only the hop that hands a window on drains its own, so a strike
//! between two sends is never lost. Fixed-size, allocation-free.

use crate::js;

/// The clearance a point with no road under it reads (m).
pub const PLANK_FAR_M: f64 = 1.0;
/// The most points a plank's outline is probed at.
pub const PLANK_OUTLINE_MAX: usize = 10;

/// `PlankOutlineTelemetry`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlankOutlineTelemetry {
    pub count: f64,
    pub points: [f64; 3 * PLANK_OUTLINE_MAX],
    pub skid: [f64; PLANK_OUTLINE_MAX],
    pub min_clearance_m: [f64; PLANK_OUTLINE_MAX],
    pub contact_s: [f64; PLANK_OUTLINE_MAX],
}

/// `newPlankOutline`.
impl Default for PlankOutlineTelemetry {
    fn default() -> Self {
        Self {
            count: 0.0,
            points: [0.0; 3 * PLANK_OUTLINE_MAX],
            skid: [0.0; PLANK_OUTLINE_MAX],
            min_clearance_m: [PLANK_FAR_M; PLANK_OUTLINE_MAX],
            contact_s: [0.0; PLANK_OUTLINE_MAX],
        }
    }
}

/// `PlankContactTelemetry`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlankContactTelemetry {
    pub count: f64,
    pub points: [f64; 12],
    pub half_width_m: f64,
    pub peak_n: [f64; 4],
    pub work_j: [f64; 4],
    pub contact_s: [f64; 4],
    pub min_clearance_m: [f64; 4],
    pub span_s: f64,
    pub outline: Option<PlankOutlineTelemetry>,
}

/// `newPlankContact`.
impl Default for PlankContactTelemetry {
    fn default() -> Self {
        Self {
            count: 0.0,
            points: [0.0; 12],
            half_width_m: 0.0,
            peak_n: [0.0; 4],
            work_j: [0.0; 4],
            contact_s: [0.0; 4],
            min_clearance_m: [PLANK_FAR_M; 4],
            span_s: 0.0,
            outline: None,
        }
    }
}

/// `newPlankContact`.
#[must_use]
pub fn new_plank_contact() -> PlankContactTelemetry {
    PlankContactTelemetry::default()
}

/// `newPlankOutline`.
#[must_use]
pub fn new_plank_outline() -> PlankOutlineTelemetry {
    PlankOutlineTelemetry::default()
}

/// `mergePlankContact`: `from`'s window added into `into`'s.
pub fn merge_plank_contact(into: &mut PlankContactTelemetry, from: &PlankContactTelemetry) {
    into.count = from.count;
    into.half_width_m = from.half_width_m;
    into.points = from.points;
    for k in 0..4 {
        into.peak_n[k] = js::max(into.peak_n[k], from.peak_n[k]);
        into.work_j[k] += from.work_j[k];
        into.contact_s[k] += from.contact_s[k];
        into.min_clearance_m[k] = js::min(into.min_clearance_m[k], from.min_clearance_m[k]);
    }
    into.span_s += from.span_s;
    if let Some(o) = &from.outline {
        merge_plank_outline(into.outline.get_or_insert_with(PlankOutlineTelemetry::default), o);
    }
}

/// `mergePlankOutline`: `from`'s outline added into `into`'s.
pub fn merge_plank_outline(into: &mut PlankOutlineTelemetry, from: &PlankOutlineTelemetry) {
    into.count = from.count;
    into.points = from.points;
    for k in 0..PLANK_OUTLINE_MAX {
        into.skid[k] = from.skid[k];
        into.contact_s[k] += from.contact_s[k];
        into.min_clearance_m[k] = js::min(into.min_clearance_m[k], from.min_clearance_m[k]);
    }
}

/// `drainPlankContact`: the window emptied (its points stay).
pub fn drain_plank_contact(w: &mut PlankContactTelemetry) {
    w.peak_n = [0.0; 4];
    w.work_j = [0.0; 4];
    w.contact_s = [0.0; 4];
    w.min_clearance_m = [PLANK_FAR_M; 4];
    w.span_s = 0.0;
    if let Some(o) = &mut w.outline {
        o.contact_s = [0.0; PLANK_OUTLINE_MAX];
        o.min_clearance_m = [PLANK_FAR_M; PLANK_OUTLINE_MAX];
    }
}

/// `copyPlankContact`.
#[must_use]
pub fn copy_plank_contact(w: &PlankContactTelemetry) -> PlankContactTelemetry {
    let mut out = PlankContactTelemetry::default();
    merge_plank_contact(&mut out, w);
    out
}
