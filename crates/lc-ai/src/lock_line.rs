//! A line within a car's steering: where the line it is given turns tighter than its full lock can take it, the quickest
//! one near it that it can steer.
//!
//! The circuits' lines are made for cars that can turn on them. A few can't: the 2001 Audi R8's road wheels turn 10°, so
//! it needs a 15 m radius, and Monaco's hairpin is driven on 6 m. On full lock such a car ran wide into the barrier and
//! stood there, every lap. Its driver opens the corner up instead, and the field's others keep their line.
//!
//! Where the road has no room even for that, the car is lent the lock its widest way round needs: real cars run a rack
//! of their own at Monaco for its hairpin. Only an AI's car ([`crate::world::SimWorld::enable_ai_driver_on_line`]).

use crate::js;
use crate::planner::{CarLimits, G, turn_on, turn_through};
use crate::spline::AiTrack;

/// The moves off the line are smooth between knots this far apart (m) …
const KNOT_M: f64 = 10.0;
/// … from this far before a bend that is too tight to this far after it.
const REACH_M: f64 = 80.0;
/// The car's middle stays this far inside the road's edges (m), or as near them as its line is.
const EDGE_M: f64 = 1.8;
/// The share of its full lock a car that can't turn on its line is asked for: the rest is for holding it there.
const LOCK_USED: f64 = 0.85;

/// How far past the tightest turn asked for is near enough (a share of it).
const DONE: f64 = 0.01;
/// Goes over a bend this often, and where the road has no room for the turn asked for, …
const SWEEPS: usize = 40;
/// … asks for one this much tighter, at most this often.
const TIGHTER: f64 = 1.04;
const TIGHTER_MOST: usize = 20;

/// The quickest path is looked for in steps of these (m), over the knots at most this often each.
const STEPS_M: [f64; 4] = [0.5, 0.25, 0.12, 0.06];
const ROUNDS: usize = 12;
/// Its time is taken from this far before the moves to this far after them (m): what they do to the next bend counts.
const PAST_M: f64 = 80.0;
/// What a point turning tighter than asked costs it (s, times its share past that, squared): a hundredth past, 2 ms.
const PAST_S: f64 = 20.0;
/// The speed the car's limits are read at for it, a tight bend's, and the most it does between two (m/s).
const SLOW_MS: f64 = 15.0;
const FAST_MS: f64 = 60.0;

/// The uniform cubic B-spline's weight `u` knots from its middle: its curves turn smoothly and stay between their knots.
fn weight(u: f64) -> f64 {
    let u = u.abs();
    if u < 1.0 {
        (4.0 - 6.0 * u * u + 3.0 * u * u * u) / 6.0
    } else if u < 2.0 {
        (2.0 - u) * (2.0 - u) * (2.0 - u) / 6.0
    } else {
        0.0
    }
}

/// A line within a car's steering ([`line_within`]).
pub struct LockLine {
    /// m across, + right, one per grid point.
    pub line: Vec<f64>,
    /// The curvature the car has to reach on full lock for the line's tightest turn to take [`LOCK_USED`] of it (1/m): its
    /// own, or more where the road has no room for so wide a turn.
    pub lock_kappa: f64,
}

/// `line` (m across, + right, one per grid point of `t`) for a car of these `limits`: where the line turns tighter than
/// its full lock, the quickest path it can steer on [`LOCK_USED`] of that lock, no further off the line than the turn
/// itself takes it, and as near that lock as the road has room for. `None` where the car can turn on the line all the
/// way round.
#[must_use]
#[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub fn line_within(t: &AiTrack, line: &[f64], limits: &CarLimits) -> Option<LockLine> {
    let (n, lock) = (t.n, limits.lock_kappa);
    let knots = (t.length_m / KNOT_M).round() as usize;
    if n < 8 || knots < 8 || line.len() != n || lock <= 0.0 {
        return None;
    }
    let mut b = Bends::new(t, line, knots);
    let tight: Vec<usize> = (0..n).filter(|&i| b.kappa[i].abs() > lock).collect();
    if tight.is_empty() {
        return None;
    }
    let near = round_about(&tight, n, (REACH_M / t.ds).round() as usize);
    // The turn asked for at each point (away from those bends the line stays as it is), the knots that move, and each
    // one's room: the least there is within half a knot of it
    let mut asked: Vec<f64> = (0..n).map(|i| if near[i] { LOCK_USED * lock } else { js::max(LOCK_USED * lock, b.kappa[i].abs()) }).collect();
    let knot = |k: usize| (k as f64 * b.per).round() as usize % n;
    let free: Vec<bool> = (0..knots).map(|k| near[knot(k)]).collect();
    let half = (0.5 * b.per).ceil() as usize;
    let room: Vec<(f64, f64)> = (0..knots)
        .map(|k| {
            (0..=2 * half).fold((f64::NEG_INFINITY, f64::INFINITY), |(lo, hi), d| {
                let q = (knot(k) + n + d - half) % n;
                let w = 0.5 * t.width[q] - EDGE_M;
                (js::max(lo, js::min(0.0, t.cut_l[q] - w - line[q])), js::min(hi, js::max(0.0, w - t.cut_r[q] - line[q])))
            })
        })
        .collect();
    b.weigh(&free);
    b.hold(&near, &free, &room, &mut asked);
    let pace = Pace { lateral: limits.lateral(SLOW_MS, G), braking: limits.braking(SLOW_MS, G), traction: limits.traction(SLOW_MS) };
    for (from, len) in stretches(&near) {
        b.quicken(from, len, &free, &room, &asked, &pace);
    }
    b.hold(&near, &free, &room, &mut asked);
    let tightest = (0..n).filter(|&i| near[i]).fold(0.0, |m, i| js::max(m, b.kappa[i].abs()));
    let lock_kappa = if tightest > (1.0 + DONE) * LOCK_USED * lock { tightest / LOCK_USED } else { lock };
    Some(LockLine { line: b.n, lock_kappa })
}

/// Which of the `n` points of a lap are within `reach` points of one of `at`.
fn round_about(at: &[usize], n: usize, reach: usize) -> Vec<bool> {
    let mut near = vec![false; n];
    for &i in at {
        (0..=2 * reach).for_each(|d| near[(i + n + d - reach % n) % n] = true);
    }
    near
}

/// The runs of points that are `near`: where each starts, and how many points it has.
fn stretches(near: &[bool]) -> Vec<(usize, usize)> {
    let n = near.len();
    if !near.contains(&false) {
        return vec![(0, n)];
    }
    (0..n).filter(|&i| near[i] && !near[(i + n - 1) % n]).map(|i| (i, (0..n).take_while(|d| near[(i + d) % n]).count())).collect()
}

/// What the car has at a slow bend's speed (m/s²).
struct Pace {
    lateral: f64,
    braking: f64,
    traction: f64,
}

impl Pace {
    /// The share of the car's grip that cornering at a speed squared of `vv` on `k` leaves along the road (the friction
    /// ellipse).
    fn left(&self, vv: f64, k: f64) -> f64 {
        let r = js::min(1.0, vv * k / self.lateral);
        js::max(0.0, 1.0 - r * r).sqrt()
    }
}

/// The time over a run of `len` points from `from` on, kept point by point: a move changes only those near it.
struct Run {
    from: usize,
    len: usize,
    kappa: Vec<f64>,
    ds: Vec<f64>,
    /// Speeds squared: what the turn takes, that with the way out of the bends before, and with the braking after.
    corner: Vec<f64>,
    out: Vec<f64>,
    vv: Vec<f64>,
    /// Those speeds, and the time from the run's start (s).
    v: Vec<f64>,
    at_s: Vec<f64>,
    /// The price of turning tighter than asked at each point (s).
    price: Vec<f64>,
}

impl Run {
    fn new(from: usize, len: usize) -> Self {
        let zero = || vec![0.0; len];
        Self { from, len, kappa: zero(), ds: zero(), corner: zero(), out: zero(), vv: zero(), v: zero(), at_s: zero(), price: zero() }
    }

    /// The points of the run (first, last) that are among the `count` grid points from `q` on, of a lap of `n`; the whole
    /// run where they go over its end.
    fn among(&self, q: usize, count: usize, n: usize) -> (usize, usize) {
        let first = (q + n - self.from) % n;
        if first + count > self.len { (0, self.len - 1) } else { (first, first + count - 1) }
    }

    /// The time over the run (s), and the price of turning tighter there than `asked`, after the path changed at its
    /// points `lo` to `hi`.
    fn time(&mut self, b: &Bends, (lo, hi): (usize, usize), asked: &[f64], pace: &Pace) -> f64 {
        let (n, len) = (b.t.n, self.len);
        for d in lo..=hi {
            let q = (self.from + d) % n;
            let (k, next) = (b.kappa[q].abs(), b.at[(q + 1) % n]);
            self.kappa[d] = k;
            self.ds[d] = js::hypot(next.0 - b.at[q].0, next.1 - b.at[q].1);
            self.corner[d] = js::min(FAST_MS * FAST_MS, pace.lateral / js::max(k, 1e-5));
            let past = js::max(0.0, k / asked[q] - 1.0);
            self.price[d] = PAST_S * past * past;
        }
        // Forward, then back, each until it is as it was
        let mut last = hi;
        for d in lo..len {
            let vv = match d {
                0 => self.corner[0],
                _ => js::min(self.corner[d], self.out[d - 1] + 2.0 * pace.traction * pace.left(self.out[d - 1], self.kappa[d - 1]) * self.ds[d - 1]),
            };
            if d > hi && vv.to_bits() == self.out[d].to_bits() {
                break;
            }
            self.out[d] = vv;
            last = d;
        }
        let mut first = lo;
        for d in (0..=last).rev() {
            let vv = if d + 1 == len {
                self.out[d]
            } else {
                js::min(self.out[d], self.vv[d + 1] + 2.0 * pace.braking * pace.left(self.vv[d + 1], self.kappa[d + 1]) * self.ds[d])
            };
            if d < lo && vv.to_bits() == self.vv[d].to_bits() {
                break;
            }
            self.vv[d] = vv;
            self.v[d] = vv.sqrt();
            first = d;
        }
        for d in first.max(1)..len {
            self.at_s[d] = self.at_s[d - 1] + 2.0 * self.ds[d - 1] / (self.v[d - 1] + self.v[d]);
        }
        self.price.iter().fold(self.at_s[len - 1], |all, p| all + p)
    }
}

/// The line being made: `n` as [`line_within`]'s, moved by `moves` at the knots, `per` grid points apart.
struct Bends<'a> {
    t: &'a AiTrack,
    n: Vec<f64>,
    moves: Vec<f64>,
    per: f64,
    /// Each free knot's share in the moves of the points `reach` either side of it ([`Self::share`]).
    reach: usize,
    shares: Vec<f64>,
    /// The path of `n` over the ground, how far each point is from the third before it, the turn through each and the
    /// third either side of it, and the curvature as the plan reads it (`path_geometry`).
    at: Vec<(f64, f64)>,
    chord: Vec<f64>,
    turn: Vec<f64>,
    kappa: Vec<f64>,
}

impl<'a> Bends<'a> {
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn new(t: &'a AiTrack, line: &[f64], knots: usize) -> Self {
        let n = t.n;
        let per = n as f64 / knots as f64;
        let zero = || vec![0.0; n];
        let mut b = Self {
            t,
            n: line.to_vec(),
            moves: vec![0.0; knots],
            per,
            reach: (2.0 * per) as usize + 1,
            shares: Vec::new(),
            at: vec![(0.0, 0.0); n],
            chord: zero(),
            turn: zero(),
            kappa: zero(),
        };
        b.follow(0, n);
        b
    }

    /// The path and its turns after the `count` points of `n` from `q` on changed.
    fn follow(&mut self, q: usize, count: usize) {
        let (t, n) = (self.t, self.t.n);
        let round = |from: usize, count: usize| (0..count.min(n)).map(move |d| (from + d) % n);
        for i in round(q, count) {
            self.at[i] = self.place(i, self.n[i]);
        }
        for i in round(q, count + 3) {
            let (a, b) = (self.at[(i + n - 3) % n], self.at[i]);
            self.chord[i] = js::hypot(b.0 - a.0, b.1 - a.1);
        }
        for i in round(q + n - 3, count + 6) {
            let ahead = (i + 3) % n;
            self.turn[i] = turn_on(t, i, self.at[(i + n - 3) % n], self.at[i], self.at[ahead], self.chord[i], self.chord[ahead]);
        }
        for i in round(q + n - 4, count + 8) {
            self.kappa[i] = (self.turn[(i + n - 1) % n] + self.turn[i] + self.turn[(i + 1) % n]) / 3.0;
        }
    }

    /// Where `o` m across the road at grid point `q` is.
    fn place(&self, q: usize, o: f64) -> (f64, f64) {
        (self.t.x[q] + self.t.rx[q] * o, self.t.z[q] + self.t.rz[q] * o)
    }

    /// The curvature at grid point `i` with knot `k` moved `by` further.
    fn kappa_with(&self, i: usize, k: usize, by: f64) -> f64 {
        let n = self.t.n;
        let (each, first) = (2 * self.reach + 1, self.first_of(k));
        let mut p = [(0.0, 0.0); 9];
        for (d, p) in p.iter_mut().enumerate() {
            let q = (i + n + d - 4) % n;
            let from = (q + n - first) % n;
            let share = if from < each { self.shares[k * each + from] } else { 0.0 };
            *p = self.place(q, self.n[q] + by * share);
        }
        let turn = |d: usize| turn_through(self.t, (i + n + d - 4) % n, p[d - 3], p[d], p[d + 3]);
        (turn(3) + turn(4) + turn(5)) / 3.0
    }

    /// Knot `k`'s share in the move at grid point `q`.
    #[allow(clippy::cast_precision_loss)]
    fn share(&self, k: usize, q: usize) -> f64 {
        let all = self.moves.len() as f64;
        let d = q as f64 / self.per - k as f64;
        weight(if d > 0.5 * all {
            d - all
        } else if d < -0.5 * all {
            d + all
        } else {
            d
        })
    }

    /// Works out the shares of the `free` knots.
    fn weigh(&mut self, free: &[bool]) {
        let (n, each) = (self.t.n, 2 * self.reach + 1);
        let mut shares = vec![0.0; free.len() * each];
        for k in (0..free.len()).filter(|&k| free[k]) {
            let first = self.first_of(k);
            for (d, share) in shares[k * each..][..each].iter_mut().enumerate() {
                *share = self.share(k, (first + d) % n);
            }
        }
        self.shares = shares;
    }

    /// The first grid point knot `k` can move.
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn first_of(&self, k: usize) -> usize {
        ((k as f64 * self.per) as usize + self.t.n - self.reach) % self.t.n
    }

    /// Moves knot `k` to `to`. (The path is told by [`Self::follow`].)
    fn put(&mut self, k: usize, to: f64) {
        let by = to - self.moves[k];
        self.moves[k] = to;
        let (n, each, first) = (self.t.n, 2 * self.reach + 1, self.first_of(k));
        for (d, share) in self.shares[k * each..][..each].iter().enumerate() {
            self.n[(first + d) % n] += by * share;
        }
    }

    /// The grid points knots `a` to `b` can move: the first, and how many.
    fn moved_by(&self, a: usize, b: usize) -> (usize, usize) {
        let (n, first) = (self.t.n, self.first_of(a));
        (first, ((self.first_of(b) + n - first) % n + 2 * self.reach + 1).min(n))
    }

    /// Takes the curvature at the points `near` back to the one `asked` of each, with the least moves of the `free` knots
    /// that do it, none past its `room`; `asked` grows where the road has none for it.
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn hold(&mut self, near: &[bool], free: &[bool], room: &[(f64, f64)], asked: &mut [f64]) {
        let (n, knots) = (self.t.n, self.moves.len());
        let mine: Vec<usize> = (0..n).filter(|&i| near[i]).collect();
        for _ in 0..=TIGHTER_MOST {
            let mut over = Vec::new();
            for _ in 0..SWEEPS {
                over.clear();
                for &i in &mine {
                    let k0 = self.kappa[i];
                    let past = k0.abs() - asked[i];
                    if past <= 0.0 {
                        continue;
                    }
                    if past > DONE * asked[i] {
                        over.push(i);
                    }
                    // How each knot round it turns the point, and the least change of them all that takes it back
                    let first = (i as f64 / self.per) as usize + knots - 2;
                    let mut turn = [0.0; 6];
                    for (d, g) in turn.iter_mut().enumerate() {
                        let k = (first + d) % knots;
                        if free[k] {
                            *g = (self.kappa_with(i, k, 0.01) - k0) / 0.01;
                        }
                    }
                    let all: f64 = turn.iter().map(|g| g * g).sum();
                    if all < 1e-12 {
                        continue;
                    }
                    let step = if k0 > 0.0 { -past } else { past } / all;
                    let mut moved = false;
                    for (d, g) in turn.iter().enumerate() {
                        let k = (first + d) % knots;
                        let to = js::clamp(self.moves[k] + step * g, room[k].0, room[k].1);
                        if to != self.moves[k] {
                            self.put(k, to);
                            moved = true;
                        }
                    }
                    if moved {
                        let (q, count) = self.moved_by(first % knots, (first + 5) % knots);
                        self.follow(q, count);
                    }
                }
                if over.is_empty() {
                    return;
                }
            }
            let tighter = round_about(&over, n, (REACH_M / self.t.ds).round() as usize);
            (0..n).filter(|&i| tighter[i]).for_each(|i| asked[i] *= TIGHTER);
        }
    }

    /// Moves the free knots of the `len` points from `from` on to where the car is quickest through them.
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn quicken(&mut self, from: usize, len: usize, free: &[bool], room: &[(f64, f64)], asked: &[f64], pace: &Pace) {
        let (n, knots) = (self.t.n, self.moves.len());
        let first = (from as f64 / self.per).ceil() as usize;
        let mine: Vec<usize> = (0..knots).map(|d| (first + d) % knots).take_while(|&k| free[k]).collect();
        // No further off the line than the turn itself took it: not all of a road's width is road everywhere
        let most = mine.iter().fold(0.0, |m, &k| js::max(m, self.moves[k].abs()));
        let past = (PAST_M / self.t.ds).round() as usize;
        let mut run = Run::new((from + n - past % n) % n, (len + 2 * past).min(n));
        let mut best = run.time(self, (0, run.len - 1), asked, pace);
        // The knots taken back since the run was last timed
        let mut back = (usize::MAX, 0);
        for step in STEPS_M {
            for _ in 0..ROUNDS {
                let was = best;
                for i in 0..mine.len() {
                    // (a knot alone, and with one and with two either side of it: past a bend at its limit, one can't move)
                    for wide in 0..3 {
                        for by in [step, -step] {
                            let round = i.saturating_sub(wide)..(i + wide + 1).min(mine.len());
                            let mut before = [0.0; 5];
                            for (j, m) in round.clone().zip(&mut before) {
                                let k = mine[j];
                                *m = self.moves[k];
                                let to = self.moves[k] + by * (1.0 - j.abs_diff(i) as f64 / (wide + 1) as f64);
                                self.put(k, js::clamp(to, js::max(room[k].0, -most), js::min(room[k].1, most)));
                            }
                            let (a, b) = (round.start.min(back.0), (round.end - 1).max(back.1));
                            let (q, count) = self.moved_by(mine[a], mine[b]);
                            self.follow(q, count);
                            let now = run.time(self, run.among((q + n - 4) % n, (count + 8).min(n), n), asked, pace);
                            back = (usize::MAX, 0);
                            if now < best - 1e-5 {
                                best = now;
                            } else {
                                back = (round.start, round.end - 1);
                                round.zip(before).for_each(|(j, m)| self.put(mine[j], m));
                            }
                        }
                    }
                }
                if was - best < 1e-3 {
                    break;
                }
            }
        }
        if back.0 <= back.1 {
            let (q, count) = self.moved_by(mine[back.0], mine[back.1]);
            self.follow(q, count);
        }
    }
}

#[cfg(test)]
mod tests {
    use core::f64::consts::PI;

    use lc_math::det64;

    use super::*;
    use crate::ggv_tables::GGV_AMG_GT3;
    use crate::planner::path_geometry;
    use crate::spline::CenterlineSample;

    /// Two 300 m straights and two hairpins of 12 m, `width` wide.
    #[allow(clippy::cast_precision_loss)]
    fn hairpins(width: f64) -> AiTrack {
        let (r, straight) = (12.0, 300.0);
        let half = PI * r;
        let len = 2.0 * (straight + half);
        let samples: Vec<CenterlineSample> = (0..700)
            .map(|i| {
                let s = len * f64::from(i) / 700.0;
                let (x, z) = if s < straight {
                    (0.0, s)
                } else if s < straight + half {
                    let a = (s - straight) / r;
                    (r - r * det64::cos(a), straight + r * det64::sin(a))
                } else if s < 2.0 * straight + half {
                    (2.0 * r, straight - (s - straight - half))
                } else {
                    let a = (s - 2.0 * straight - half) / r;
                    (r + r * det64::cos(a), -r * det64::sin(a))
                };
                CenterlineSample { x, y: 0.0, z, width, bank_rad: 0.0, kerb_l: false, kerb_r: false }
            })
            .collect();
        AiTrack::from_centerline(&samples, len).unwrap()
    }

    /// A car that needs `radius` (m) on full lock.
    fn needing(radius: f64) -> CarLimits {
        let mut limits = CarLimits::new(&GGV_AMG_GT3, 1.0);
        limits.lock_kappa = 1.0 / radius;
        limits
    }

    fn tightest(t: &AiTrack, line: &[f64]) -> f64 {
        1.0 / path_geometry(t, line).kappa.iter().fold(0.0, |m, k| js::max(m, k.abs()))
    }

    #[test]
    fn a_car_that_can_turn_on_its_line_keeps_it() {
        let t = hairpins(14.0);
        let line = vec![0.0; t.n];
        assert!(line_within(&t, &line, &needing(0.99 * tightest(&t, &line))).is_none());
        assert!(line_within(&t, &line, &needing(1.01 * tightest(&t, &line))).is_some());
    }

    #[test]
    #[allow(clippy::cast_precision_loss)]
    fn a_hairpin_too_tight_for_a_car_is_opened_up() {
        let t = hairpins(14.0);
        let line = vec![0.0; t.n];
        let LockLine { line: own, lock_kappa } = line_within(&t, &line, &needing(14.0)).unwrap();
        // On 85 % of its lock (to a hundredth or two), inside the road, and only round the hairpins
        assert!(tightest(&t, &own) > 0.97 * 14.0 / 0.85, "{} m", tightest(&t, &own));
        assert!(own.iter().all(|n| n.abs() <= 0.5 * 14.0 - EDGE_M + 1e-9));
        assert!((0..t.n).filter(|&i| (110.0..190.0).contains(&(i as f64 * t.ds))).all(|i| own[i].to_bits() == line[i].to_bits()));
        // … and where that is what the road has room for, its own lock will do
        assert!(lock_kappa < 1.03 / 14.0, "{} m", 1.0 / lock_kappa);
        let fits = needing(12.5);
        assert_eq!(line_within(&t, &line, &fits).unwrap().lock_kappa.to_bits(), fits.lock_kappa.to_bits());
    }

    #[test]
    fn where_the_road_has_no_room_it_is_opened_up_as_far_as_it_has() {
        for width in [3.0, 6.0, 9.0] {
            let t = hairpins(width);
            let line = vec![0.0; t.n];
            let LockLine { line: own, lock_kappa } = line_within(&t, &line, &needing(20.0)).unwrap();
            assert!(own.iter().all(|n| n.abs() <= js::max(0.0, 0.5 * width - EDGE_M) + 1e-9), "{width} m wide");
            assert!(tightest(&t, &own) >= tightest(&t, &line) - 1e-9, "{width} m wide");
            // The lock it needs there takes it round on 85 %, and no more than that
            assert!((LOCK_USED * lock_kappa * tightest(&t, &own) - 1.0).abs() < 1e-9 && lock_kappa > 1.0 / 20.0, "{width} m wide: {} m", 1.0 / lock_kappa);
        }
    }
}
