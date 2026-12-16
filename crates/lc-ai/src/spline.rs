//! The track as the AI reads it (`ai-track.ts`): flat arrays on a fixed ≈ 2 m periodic grid along the centreline,
//! built once per circuit, and the lookups the field makes on them every step without touching the heap (a car's
//! place on the lap, a point across the road, the road's heading) plus the circuit's air.
//!
//! Lateral offsets are + right, as `lateralOffsetM` everywhere; the right vector is the horizontal tangent turned a
//! quarter clockwise, `(−tz, tx)`, which is how the circuits' own samples place their racing line beside the
//! centreline. Curvature is + turning right; headings are three.js yaw, `atan2(tx, tz)`, as `VehiclePhysics` reads its
//! own.

use lc_math::det64;

use crate::js;

/// `AI_TRACK_DS`: the grid's spacing aimed for (m).
pub const AI_TRACK_DS: f64 = 2.0;

/// The reference ambient the circuits' air density is quoted at (°C), as the TS field's `AMBIENT_C`.
pub const REFERENCE_AMBIENT_C: f64 = 27.0;

/// One centreline sample of a circuit, as its track data gives it: the samples are evenly spaced round the lap, the
/// first at the start line.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CenterlineSample {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// Road width (m).
    pub width: f64,
    /// Banking (rad, + raises the left edge: a right-hander banked into the turn).
    pub bank_rad: f64,
    pub kerb_l: bool,
    pub kerb_r: bool,
}

/// `AiTrack`.
#[derive(Clone, Debug, PartialEq)]
pub struct AiTrack {
    pub length_m: f64,
    pub ds: f64,
    pub n: usize,
    /// Centreline world position.
    pub x: Vec<f64>,
    pub y: Vec<f64>,
    pub z: Vec<f64>,
    /// Horizontal unit tangent and horizontal unit right vector.
    pub tx: Vec<f64>,
    pub tz: Vec<f64>,
    pub rx: Vec<f64>,
    pub rz: Vec<f64>,
    /// Centreline horizontal curvature (1/m, + turning right).
    pub kappa: Vec<f64>,
    /// Road width (m) and banking (rad).
    pub width: Vec<f64>,
    pub bank: Vec<f64>,
    /// Longitudinal slope (rad, + uphill) and vertical curvature d²y/ds² (1/m: + in a dip, − over a crest).
    pub slope: Vec<f64>,
    pub vcurv: Vec<f64>,
    /// Kerb on the left / right edge (0/1).
    pub kerb_l: Vec<u8>,
    pub kerb_r: Vec<u8>,
}

/// Where a point is on the track ([`AiTrack::project`]): its lap distance and offset across the road (m, + right),
/// and the road there.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TrackProjection {
    pub s: f64,
    pub lateral_m: f64,
    pub tx: f64,
    pub tz: f64,
    pub rx: f64,
    pub rz: f64,
    pub width: f64,
    pub bank: f64,
    pub kappa: f64,
    pub slope: f64,
}

/// `Math.round` (halves up).
#[inline]
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// `gridIndex`: the periodic grid index nearest lap distance `s`.
#[must_use]
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
pub fn grid_index(s: f64, ds: f64, n: usize) -> usize {
    let nf = n as f64;
    let k = js_round(s / ds) % nf;
    let k = (k + nf) % nf;
    if k.is_finite() { (k as usize).min(n - 1) } else { 0 }
}

/// `sampleGrid`: linear interpolation of a periodic grid array at lap distance `s`.
#[must_use]
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
pub fn sample_grid(arr: &[f64], s: f64, ds: f64) -> f64 {
    let n = arr.len();
    let nf = n as f64;
    let k = s / ds;
    let f = k.floor();
    let t = k - f;
    let i0f = ((f % nf) + nf) % nf;
    let i0 = if i0f.is_finite() { (i0f as usize).min(n - 1) } else { 0 };
    let i1 = (i0 + 1) % n;
    let (a, b) = (arr[i0], arr[i1]);
    if t == 0.0 || a == b {
        return a;
    }
    if !a.is_finite() || !b.is_finite() {
        return if a.is_finite() { a } else { b };
    }
    a + (b - a) * t
}

/// `smoothCircular`: a box of ±`half` points round the loop.
#[allow(clippy::cast_precision_loss)]
fn smooth_circular(a: &[f64], half: usize) -> Vec<f64> {
    let n = a.len();
    let w = (2 * half + 1) as f64;
    (0..n)
        .map(|i| {
            let mut sum = 0.0;
            for k in 0..=2 * half {
                sum += a[(i + n + k - half) % n];
            }
            sum / w
        })
        .collect()
}

/// `Math.sign(x) || 1`.
fn sign_or_one(x: f64) -> f64 {
    if x < 0.0 { -1.0 } else { 1.0 }
}

impl AiTrack {
    /// The AI track of a circuit's track data (its `samples` and `metadata.lengthMeters`, as hosted):
    ///
    /// ```json
    /// {"metadata": {"lengthMeters": 5338}, "samples": [{"p": [x, y, z], "w": 14.2, "b": 0.01, "kL": 1, "kR": 0}, ...]}
    /// ```
    ///
    /// `b` (banking, rad), `kL` and `kR` (a kerb: 1) are optional; other fields are ignored.
    ///
    /// # Errors
    /// Not JSON, a sample of the wrong shape, fewer than 4 samples, or a length that is not a positive number.
    pub fn from_track_data_json(json: &str) -> Result<Self, String> {
        use lc_sim::serde_json::{self, Value};
        let v: Value = serde_json::from_str(json).map_err(|e| format!("track data: {e}"))?;
        let length_m = v.pointer("/metadata/lengthMeters").and_then(Value::as_f64).ok_or("track data: metadata.lengthMeters is not a number")?;
        let list = v.get("samples").and_then(Value::as_array).ok_or("track data: samples is not a list")?;
        let mut samples = Vec::with_capacity(list.len());
        for (i, s) in list.iter().enumerate() {
            let bad = || format!("track data: sample {i} is not {{p: [x, y, z], w, b?, kL?, kR?}}");
            let p = s.get("p").and_then(Value::as_array).filter(|p| p.len() == 3).ok_or_else(bad)?;
            let n = |x: &Value| x.as_f64().filter(|x| x.is_finite());
            let (x, y, z) = (n(&p[0]).ok_or_else(bad)?, n(&p[1]).ok_or_else(bad)?, n(&p[2]).ok_or_else(bad)?);
            let width = s.get("w").and_then(n).ok_or_else(bad)?;
            let bank_rad = match s.get("b") {
                None => 0.0,
                Some(b) => n(b).ok_or_else(bad)?,
            };
            let kerb = |k: &str| s.get(k).and_then(Value::as_u64) == Some(1);
            samples.push(CenterlineSample { x, y, z, width, bank_rad, kerb_l: kerb("kL"), kerb_r: kerb("kR") });
        }
        Self::from_centerline(&samples, length_m).ok_or_else(|| "track data: fewer than 4 samples, or a length that is not > 0".to_string())
    }

    /// `aiTrackFor`: the grid of a lap `length_m` long from its evenly spaced centreline `samples` (read between them
    /// as `getSampleAtDistance` does: positions, width and banking linearly, a kerb from the nearer sample). `None`
    /// for fewer than 4 samples or a length that is not a positive finite number.
    #[must_use]
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss, clippy::similar_names)]
    pub fn from_centerline(samples: &[CenterlineSample], length_m: f64) -> Option<Self> {
        let m = samples.len();
        if m < 4 || !length_m.is_finite() || length_m <= 0.0 {
            return None;
        }
        let n = js::max(16.0, js_round(length_m / AI_TRACK_DS)) as usize;
        let ds = length_m / n as f64;
        let h = length_m / m as f64;
        let (mut x, mut y, mut z) = (vec![0.0; n], vec![0.0; n], vec![0.0; n]);
        let (mut width, mut bank) = (vec![0.0; n], vec![0.0; n]);
        let (mut kerb_l, mut kerb_r) = (vec![0u8; n], vec![0u8; n]);
        for i in 0..n {
            let k = (i as f64 * ds) / h;
            let f = k.floor();
            let t = k - f;
            let i0 = (f as usize) % m;
            let i1 = (i0 + 1) % m;
            let (a, b) = (&samples[i0], &samples[i1]);
            let lerp = |p: f64, q: f64| p + (q - p) * t;
            x[i] = lerp(a.x, b.x);
            y[i] = lerp(a.y, b.y);
            z[i] = lerp(a.z, b.z);
            width[i] = lerp(a.width, b.width);
            bank[i] = lerp(a.bank_rad, b.bank_rad);
            let near = if t < 0.5 { a } else { b };
            kerb_l[i] = u8::from(near.kerb_l);
            kerb_r[i] = u8::from(near.kerb_r);
        }
        // Tangents and heading from the positions (central differences over ±2 points); right is the tangent turned
        // a quarter clockwise
        let (mut tx, mut tz, mut rx, mut rz, mut heading) = (vec![0.0; n], vec![0.0; n], vec![0.0; n], vec![0.0; n], vec![0.0; n]);
        for i in 0..n {
            let (a, b) = ((i + n - 2) % n, (i + 2) % n);
            let (dx, dz) = (x[b] - x[a], z[b] - z[a]);
            let l = js::hypot(dx, dz);
            let l = if l > 0.0 { l } else { 1.0 };
            tx[i] = dx / l;
            tz[i] = dz / l;
            rx[i] = -tz[i];
            rz[i] = tx[i];
            heading[i] = det64::atan2(dx, dz);
        }
        // Curvature: heading change per metre over ±3 points, signed + right
        let mut k_raw = vec![0.0; n];
        for i in 0..n {
            let (a, b) = ((i + n - 3) % n, (i + 3) % n);
            let d = heading[b] - heading[a];
            let d = det64::atan2(det64::sin(d), det64::cos(d));
            let toward_right = sign_or_one(tx[b] * rx[i] + tz[b] * rz[i] - (tx[a] * rx[i] + tz[a] * rz[i]));
            k_raw[i] = (d.abs() / (6.0 * ds)) * toward_right;
        }
        let kappa = smooth_circular(&k_raw, 2);
        // Slope and vertical curvature from the heights, smoothed (the scans carry centimetre noise)
        let ys = smooth_circular(&smooth_circular(&y, 3), 3);
        let (mut slope, mut vcurv_raw) = (vec![0.0; n], vec![0.0; n]);
        for i in 0..n {
            let (a, b) = ((i + n - 1) % n, (i + 1) % n);
            slope[i] = det64::atan((ys[b] - ys[a]) / (2.0 * ds));
            let (a5, b5) = ((i + n - 5) % n, (i + 5) % n);
            vcurv_raw[i] = (ys[b5] - 2.0 * ys[i] + ys[a5]) / (25.0 * ds * ds);
        }
        let vcurv = smooth_circular(&vcurv_raw, 3);
        Some(Self { length_m, ds, n, x, y, z, tx, tz, rx, rz, kappa, width, bank, slope, vcurv, kerb_l, kerb_r })
    }

    /// Lap distance wrapped into `[0, length_m)`.
    #[must_use]
    pub fn wrap(&self, s: f64) -> f64 {
        let w = s % self.length_m;
        if w < 0.0 { w + self.length_m } else { w }
    }

    /// The signed lap distance from `from` to `to` along the lap, in `(−L/2, L/2]`.
    #[must_use]
    pub fn delta_s(&self, from: f64, to: f64) -> f64 {
        let d = self.wrap(to - from);
        if d > 0.5 * self.length_m { d - self.length_m } else { d }
    }

    /// `x` (world, m) of the grid sampled at `s`, and so on: the grid arrays read between their points.
    #[must_use]
    pub fn at(&self, arr: &[f64], s: f64) -> f64 {
        sample_grid(arr, s, self.ds)
    }

    /// The world point `lateral_m` right of the centreline at lap distance `s` (its height across a banked road).
    #[must_use]
    pub fn world_pos(&self, s: f64, lateral_m: f64) -> (f64, f64, f64) {
        let ds = self.ds;
        let x = sample_grid(&self.x, s, ds) + sample_grid(&self.rx, s, ds) * lateral_m;
        let z = sample_grid(&self.z, s, ds) + sample_grid(&self.rz, s, ds) * lateral_m;
        let y = sample_grid(&self.y, s, ds) - lateral_m * det64::sin(sample_grid(&self.bank, s, ds));
        (x, y, z)
    }

    /// The road's heading at lap distance `s` (rad, three.js yaw `atan2(tx, tz)`).
    #[must_use]
    pub fn heading_rad(&self, s: f64) -> f64 {
        det64::atan2(sample_grid(&self.tx, s, self.ds), sample_grid(&self.tz, s, self.ds))
    }

    fn dist2(&self, i: usize, x: f64, z: f64) -> f64 {
        let (dx, dz) = (x - self.x[i], z - self.z[i]);
        dx * dx + dz * dz
    }

    /// Where world point (`x`, `z`) is on the lap. With `hint_s` (the car's last place) it searches ±60 m of grid
    /// around it and falls back to the whole lap when the nearest point found sits on that window's edge or more than
    /// a road's width off it; without, it searches the whole lap. The nearest grid point is then refined onto the
    /// nearer of its two segments. No allocation.
    #[must_use]
    #[allow(clippy::cast_precision_loss)]
    pub fn project(&self, x: f64, z: f64, hint_s: Option<f64>) -> TrackProjection {
        const WINDOW: usize = 30;
        let n = self.n;
        // A point that is not finite (a car whose state blew up) is nowhere: it projects as the track's own point at its
        // hint, else at the start, so no search runs on NaN distances
        if !(x.is_finite() && z.is_finite()) {
            let i = hint_s.filter(|h| h.is_finite()).map_or(0, |h| grid_index(h, self.ds, n));
            return self.project(self.x[i], self.z[i], None);
        }
        let mut best = usize::MAX;
        let mut best_d2 = f64::INFINITY;
        if let Some(h) = hint_s.filter(|h| h.is_finite()) {
            let c = grid_index(h, self.ds, n);
            for k in 0..=2 * WINDOW {
                let i = (c + n + k - WINDOW) % n;
                let d2 = self.dist2(i, x, z);
                if d2 < best_d2 {
                    best_d2 = d2;
                    best = i;
                }
            }
            let edge = best == (c + n - WINDOW) % n || best == (c + WINDOW) % n;
            let far = self.width[best] + 20.0;
            if edge || best_d2 > far * far {
                best = usize::MAX;
                best_d2 = f64::INFINITY;
            }
        }
        if best == usize::MAX {
            for i in 0..n {
                let d2 = self.dist2(i, x, z);
                if d2 < best_d2 {
                    best_d2 = d2;
                    best = i;
                }
            }
        }
        // Onto the nearer segment: (best − 1, best) or (best, best + 1)
        let seg = |a: usize, b: usize| {
            let (ax, az) = (self.x[a], self.z[a]);
            let (ex, ez) = (self.x[b] - ax, self.z[b] - az);
            let l2 = ex * ex + ez * ez;
            let u = if l2 > 0.0 { js::clamp(((x - ax) * ex + (z - az) * ez) / l2, 0.0, 1.0) } else { 0.0 };
            let (px, pz) = (ax + ex * u - x, az + ez * u - z);
            (u, px * px + pz * pz)
        };
        let prev = (best + n - 1) % n;
        let next = (best + 1) % n;
        let (u_next, d_next) = seg(best, next);
        let (u_prev, d_prev) = seg(prev, best);
        let k = if d_next <= d_prev { best as f64 + u_next } else { best as f64 - 1.0 + u_prev };
        let s = self.wrap(k * self.ds);
        let ds = self.ds;
        let (cx, cz) = (sample_grid(&self.x, s, ds), sample_grid(&self.z, s, ds));
        let (rx, rz) = (sample_grid(&self.rx, s, ds), sample_grid(&self.rz, s, ds));
        TrackProjection {
            s,
            lateral_m: (x - cx) * rx + (z - cz) * rz,
            tx: sample_grid(&self.tx, s, ds),
            tz: sample_grid(&self.tz, s, ds),
            rx,
            rz,
            width: sample_grid(&self.width, s, ds),
            bank: sample_grid(&self.bank, s, ds),
            kappa: sample_grid(&self.kappa, s, ds),
            slope: sample_grid(&self.slope, s, ds),
        }
    }
}

/// `airDensityAt`: the standard atmosphere's density at `elevation_m` (kg/m³), as the circuits' air is planned at.
#[must_use]
pub fn circuit_air_density(elevation_m: f64) -> f64 {
    1.225 * det64::powf(1.0 - 2.25577e-5 * elevation_m, 4.25588)
}

/// The circuit's air on the day: [`circuit_air_density`] at `elevation_m`, scaled for an `ambient_c` away from the
/// [`REFERENCE_AMBIENT_C`] it is quoted at (`circuitAirDensity() · (AMBIENT_C + 273.15) / (ambientC + 273.15)`).
#[must_use]
pub fn circuit_air_density_at(elevation_m: f64, ambient_c: f64) -> f64 {
    circuit_air_density(elevation_m) * ((REFERENCE_AMBIENT_C + 273.15) / (ambient_c + 273.15))
}

/// A lap's line given per AI grid point, from offsets given on another even spacing round the same lap (a circuit's
/// own samples): read between them linearly.
#[must_use]
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
pub fn resample_periodic(values: &[f64], track: &AiTrack) -> Vec<f64> {
    let m = values.len();
    if m == 0 {
        return vec![0.0; track.n];
    }
    let h = track.length_m / m as f64;
    (0..track.n)
        .map(|i| {
            let k = (i as f64 * track.ds) / h;
            let f = k.floor();
            let t = k - f;
            let i0 = (f as usize) % m;
            let i1 = (i0 + 1) % m;
            values[i0] + (values[i1] - values[i0]) * t
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A circle of radius `r` driven anticlockwise from above (a left-hander): + y up, three.js axes.
    #[allow(clippy::cast_precision_loss)]
    fn circle(r: f64, m: usize) -> AiTrack {
        let samples: Vec<CenterlineSample> = (0..m)
            .map(|i| {
                let a = 2.0 * core::f64::consts::PI * i as f64 / m as f64;
                // Heading toward +z at a = 0, turning toward +x (left)
                CenterlineSample { x: r - r * det64::cos(a), y: 0.0, z: r * det64::sin(a), width: 12.0, bank_rad: 0.0, kerb_l: false, kerb_r: false }
            })
            .collect();
        AiTrack::from_centerline(&samples, 2.0 * core::f64::consts::PI * r).unwrap()
    }

    #[test]
    fn a_left_hander_curves_left_and_projects_back() {
        let t = circle(100.0, 400);
        assert_eq!(t.n, 314);
        for i in (0..t.n).step_by(17) {
            assert!((t.kappa[i] + 0.01).abs() < 2e-4, "κ {} at {i}", t.kappa[i]);
        }
        // Heading at the start is +z; right is −x there (outside of a left-hander)
        assert!(t.heading_rad(0.0).abs() < 1e-3);
        assert!((t.rx[0] + 1.0).abs() < 1e-3 && t.rz[0].abs() < 1e-3);
        for &(s, lat) in &[(10.0, 3.0), (300.0, -4.5), (617.0, 0.0), (1.0, 2.0)] {
            let (x, _, z) = t.world_pos(s, lat);
            for hint in [None, Some(s + 20.0), Some(s + 300.0)] {
                let p = t.project(x, z, hint);
                assert!(t.delta_s(s, p.s).abs() < 0.05 && (p.lateral_m - lat).abs() < 0.05, "{s} {lat} {hint:?} -> {p:?}");
            }
        }
    }

    #[test]
    fn grid_reads_as_the_ts() {
        let a = [0.0, 10.0, 20.0, 30.0];
        assert_eq!(sample_grid(&a, 3.0, 2.0), 15.0);
        assert_eq!(sample_grid(&a, -1.0, 2.0), 15.0);
        assert_eq!(sample_grid(&a, 7.0, 2.0), 15.0);
        assert_eq!(grid_index(-2.0, 2.0, 4), 3);
        assert_eq!(grid_index(9.0, 2.0, 4), 1);
    }

    #[test]
    fn istanbul_air_is_the_oracle_s() {
        // Istanbul Park at 140 m on a 27.51 °C day: the density the TS field gave its cars in the contact oracle
        let rho = circuit_air_density_at(140.0, 27.509_675_520_414_792);
        assert!((rho - 1.206_571_113_123_999_1).abs() < 1e-12, "{rho}");
    }
}
