//! A car's outline at barrier height from its config alone, and its box for
//! car-to-car contact, ported from `f12026-car/body-outline.ts` and
//! `contact-box.ts`, with the convex-hull and outline-edge helpers of
//! `f12026-car/TrackColliderQuery.ts` they and `VehiclePhysics` use.
//!
//! Outlines are built once per car (they allocate); the hull's sort is a
//! stable insertion sort on (x, z), which is V8's order for finite points.

use alloc::vec::Vec;

use crate::config::{CarPhysicsConfig, TyresCompoundData};
use crate::js;

/// A point in the car's frame (x left, z forward, from the CG; m).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct OutlinePoint {
    pub x: f64,
    pub z: f64,
}

/// `ContactBox`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ContactBox {
    pub half_length_m: f64,
    pub half_width_m: f64,
    /// How far the box's centre is ahead of the CG (m, − behind it).
    pub centre_ahead_m: f64,
    /// The farthest the box reaches from the CG (m).
    pub reach_m: f64,
}

fn box_of(half_length_m: f64, half_width_m: f64, centre_ahead_m: f64) -> ContactBox {
    ContactBox { half_length_m, half_width_m, centre_ahead_m, reach_m: js::hypot(half_length_m + centre_ahead_m.abs(), half_width_m) }
}

/// `DEFAULT_CONTACT_BOX`: 5 × 1.95 m, centred on the CG.
#[must_use]
pub fn default_contact_box() -> ContactBox {
    box_of(2.5, 0.975, 0.0)
}

/// `contactBoxOfOutline`: the box round an outline's points.
#[must_use]
pub fn contact_box_of_outline(points: &[OutlinePoint]) -> ContactBox {
    if points.is_empty() {
        return default_contact_box();
    }
    let mut half_width = 0.0;
    let mut front = f64::NEG_INFINITY;
    let mut rear = f64::INFINITY;
    for p in points {
        half_width = js::max(half_width, p.x.abs());
        front = js::max(front, p.z);
        rear = js::min(rear, p.z);
    }
    box_of(0.5 * (front - rear), half_width, 0.5 * (front + rear))
}

/// `convexHullIndices`: the hull's corners (Andrew's monotone chain) as
/// indices into `pts`, counter-clockwise from the leftmost-lowest.
#[must_use]
pub fn convex_hull_indices(pts: &[OutlinePoint]) -> Vec<usize> {
    // `(a, b) => a.x - b.x || a.z - b.z`: a stable sort on x, then z
    let before = |i: usize, j: usize| {
        let dx = pts[i].x - pts[j].x;
        let d = if dx == 0.0 || dx.is_nan() { pts[i].z - pts[j].z } else { dx };
        d < 0.0
    };
    let mut order: Vec<usize> = (0..pts.len()).collect();
    for k in 1..order.len() {
        let mut m = k;
        while m > 0 && before(order[m], order[m - 1]) {
            order.swap(m, m - 1);
            m -= 1;
        }
    }
    let cross = |o: usize, a: usize, b: usize| {
        (pts[a].x - pts[o].x) * (pts[b].z - pts[o].z) - (pts[a].z - pts[o].z) * (pts[b].x - pts[o].x)
    };
    let half = |idx: &mut dyn Iterator<Item = usize>| {
        let mut h: Vec<usize> = Vec::new();
        for i in idx {
            while h.len() >= 2 && cross(h[h.len() - 2], h[h.len() - 1], i) <= 0.0 {
                h.pop();
            }
            h.push(i);
        }
        h.pop();
        h
    };
    let mut out = half(&mut order.iter().copied());
    out.extend(half(&mut order.iter().rev().copied()));
    out
}

/// Floats per edge `write_outline_edges` writes: the outward unit normal and `c`.
pub const OUTLINE_EDGE_STRIDE: usize = 3;

/// `writeOutlineEdges`: a convex outline's edges from its `k` corners in
/// order (`corners`: x, z pairs about a centre inside it); edge i runs from
/// corner i − 1 to corner i, as (nx, nz, c = n · corner), normal outward.
pub fn write_outline_edges(corners: &[f64], k: usize, out: &mut [f64]) {
    if k == 0 {
        return;
    }
    let mut ax = corners[2 * k - 2];
    let mut az = corners[2 * k - 1];
    for i in 0..k {
        let bx = corners[2 * i];
        let bz = corners[2 * i + 1];
        let dx = bx - ax;
        let dz = bz - az;
        let len = {
            let l = js::hypot(dx, dz);
            if l == 0.0 || l.is_nan() { 1.0 } else { l }
        };
        let mut nx = -dz / len;
        let mut nz = dx / len;
        let mut c = nx * ax + nz * az;
        if c < 0.0 {
            nx = -nx;
            nz = -nz;
            c = -c;
        }
        let e = i * OUTLINE_EDGE_STRIDE;
        out[e] = nx;
        out[e + 1] = nz;
        out[e + 2] = c;
        ax = bx;
        az = bz;
    }
}

/// `bodyOutline`: the points a car's barrier probes sit at. Round the convex
/// hull of the body's plan (`plan`: its right half, [half width, z from the
/// axles' midpoint]) and the tyres' corners; without a plan, nose, front
/// wheels, sidepods, rear wheels and tail, right side then left.
#[must_use]
pub fn body_outline(cfg: &CarPhysicsConfig, tyres: &TyresCompoundData, plan: Option<&[[f64; 2]]>) -> Vec<OutlinePoint> {
    let ch = &cfg.chassis;
    let a = ch.wheelbase * (1.0 - ch.front_weight_fraction);
    let b = ch.wheelbase * ch.front_weight_fraction;
    let half_f = ch.track_width_front * 0.5 + 0.5 * tyres.front.width;
    let half_r = ch.track_width_rear * 0.5 + 0.5 * tyres.rear.width;
    if let Some(plan) = plan.filter(|p| !p.is_empty()) {
        let mid = 0.5 * (a - b);
        let mut pts = Vec::new();
        for &[x, z] in plan {
            pts.push(OutlinePoint { x, z: z + mid });
            if x > 0.0 {
                pts.push(OutlinePoint { x: -x, z: z + mid });
            }
        }
        for side in [1.0, -1.0] {
            pts.push(OutlinePoint { x: side * half_f, z: a + tyres.front.radius });
            pts.push(OutlinePoint { x: side * half_f, z: a - tyres.front.radius });
            pts.push(OutlinePoint { x: side * half_r, z: -b + tyres.rear.radius });
            pts.push(OutlinePoint { x: side * half_r, z: -b - tyres.rear.radius });
        }
        return convex_hull_indices(&pts).into_iter().map(|i| pts[i]).collect();
    }
    let nose_z = cfg.aero.wings.iter().fold(a, |m, w| js::max(m, w.position_z)) + 0.3;
    let tail_z = cfg.aero.wings.iter().fold(-b, |m, w| js::min(m, w.position_z)) - 0.3;
    let mut out = Vec::with_capacity(10);
    for side in [1.0, -1.0] {
        for (x, z) in [(half_f, nose_z), (half_f, a), (0.85, 0.0), (half_r, -b), (0.5, tail_z)] {
            out.push(OutlinePoint { x: side * x, z });
        }
    }
    out
}

/// `contactBoxOfBody`: the box round a body-plan outline; the default box
/// without a plan.
#[must_use]
pub fn contact_box_of_body(outline: &[OutlinePoint], plan: Option<&[[f64; 2]]>) -> ContactBox {
    if plan.is_some_and(|p| !p.is_empty()) { contact_box_of_outline(outline) } else { default_contact_box() }
}

/// `contactBoxOfConfig`: the box of a car on `cfg` wearing `plan` (its own
/// body's when `None`) on its soft slot's tyres; `None` when the config has
/// no such compound (the TS throws).
#[must_use]
pub fn contact_box_of_config(cfg: &CarPhysicsConfig, plan: Option<&[[f64; 2]]>) -> Option<ContactBox> {
    let body = plan.or(cfg.chassis.body_plan.as_deref());
    let tyres = cfg.tyre_compounds.get(&cfg.compound_slots.soft)?;
    Some(contact_box_of_body(&body_outline(cfg, tyres, body), body))
}
