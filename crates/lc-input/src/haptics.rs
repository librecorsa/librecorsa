//! The DualSense HD-haptics synth: the game's audio worklet (`src/lib/input/dualsense-audio-haptics.ts`,
//! `WORKLET_SOURCE`) sample for sample, for the native 48 kHz output (`audio`) and the Bluetooth 0x32 stream
//! ([`crate::dualsense::BtHapticsPacker`]).
//!
//! Each grip mixes phase-locked kerb strikes (a pitch-dropping 115 → 52 Hz body thump with a 215 Hz edge click, the
//! decay set by the strike rate), 58 Hz suspension bumps, rough ground (low-passed noise), a 55 Hz lock-up square, an
//! 85 Hz wheelspin saw, scrub and slide band noise, a 40 Hz impact thump and the engine (a sine and its octave).
//! Parameters glide over 15 ms, so a 60 Hz update never steps; a soft clip keeps stacked cues inside the actuators'
//! range. `tests/haptics_ts.rs` runs the worklet itself in Node and compares.
//!
//! Pure and allocation-free per sample; transcendentals go through `lc_math::det64`.

#![forbid(unsafe_code)]

use lc_math::det64;

const TAU: f64 = std::f64::consts::TAU;
/// Pulses in flight at once; more are dropped (the audio thread never allocates).
pub const MAX_PULSES: usize = 16;

/// What the synth plays, all 0..1 unless noted; L / R are the pad's two grips.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HapticParams {
    /// Master level (the player's strength setting), 0..1.5
    pub gain: f64,
    pub kerb_l: f64,
    pub kerb_r: f64,
    /// Kerb strike rate (Hz)
    pub kerb_hz: f64,
    pub bump_l: f64,
    pub bump_r: f64,
    pub rough_l: f64,
    pub rough_r: f64,
    pub lock_l: f64,
    pub lock_r: f64,
    pub spin_l: f64,
    pub spin_r: f64,
    pub scrub: f64,
    pub slide: f64,
    pub impact: f64,
    pub engine: f64,
    /// Engine vibration frequency (Hz)
    pub engine_hz: f64,
}

impl HapticParams {
    /// Silence, with the worklet's starting rates.
    pub const SILENT: Self = Self {
        gain: 0.0,
        kerb_l: 0.0,
        kerb_r: 0.0,
        kerb_hz: 10.0,
        bump_l: 0.0,
        bump_r: 0.0,
        rough_l: 0.0,
        rough_r: 0.0,
        lock_l: 0.0,
        lock_r: 0.0,
        spin_l: 0.0,
        spin_r: 0.0,
        scrub: 0.0,
        slide: 0.0,
        impact: 0.0,
        engine: 0.0,
        engine_hz: 40.0,
    };

    /// The fields in the worklet's `KEYS` order.
    #[must_use]
    pub const fn to_array(&self) -> [f64; 17] {
        [
            self.gain, self.kerb_l, self.kerb_r, self.kerb_hz, self.bump_l, self.bump_r, self.rough_l, self.rough_r,
            self.lock_l, self.lock_r, self.spin_l, self.spin_r, self.scrub, self.slide, self.impact, self.engine,
            self.engine_hz,
        ]
    }

    /// From the worklet's `KEYS` order.
    #[must_use]
    pub const fn from_array(a: [f64; 17]) -> Self {
        Self {
            gain: a[0],
            kerb_l: a[1],
            kerb_r: a[2],
            kerb_hz: a[3],
            bump_l: a[4],
            bump_r: a[5],
            rough_l: a[6],
            rough_r: a[7],
            lock_l: a[8],
            lock_r: a[9],
            spin_l: a[10],
            spin_r: a[11],
            scrub: a[12],
            slide: a[13],
            impact: a[14],
            engine: a[15],
            engine_hz: a[16],
        }
    }
}

impl Default for HapticParams {
    fn default() -> Self {
        Self::SILENT
    }
}

/// Which grip a pulse plays on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
    Both,
}

/// A one-off sine that carries its own level (a Test plays outside the car, where the gain is 0).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pulse {
    pub side: Side,
    pub seconds: f64,
    pub hz: f64,
    pub amp: f64,
}

#[derive(Clone, Copy, Debug)]
struct LivePulse {
    side: Side,
    left: i64,
    hz: f64,
    amp: f64,
    ph: f64,
}

#[derive(Clone, Copy, Debug, Default)]
struct Phases {
    kerb_l: f64,
    kerb_r: f64,
    strike_l: f64,
    strike_r: f64,
    click_l: f64,
    click_r: f64,
    bump: f64,
    lock: f64,
    spin: f64,
    thump: f64,
    eng: f64,
}

/// The synth's state.
#[derive(Clone, Debug)]
pub struct HapticSynth {
    sample_rate: f64,
    dt: f64,
    glide: f64,
    a_low: f64,
    a_mid: f64,
    target: [f64; 17],
    cur: [f64; 17],
    ph: Phases,
    knock: (f64, f64),
    click: (f64, f64),
    kerb_was: (bool, bool),
    lp: [f64; 6],
    pulses: [Option<LivePulse>; MAX_PULSES],
    n_pulses: usize,
    seed: u32,
}

impl HapticSynth {
    /// A silent synth at `sample_rate` (48 000 for the pad).
    #[must_use]
    pub fn new(sample_rate: f64) -> Self {
        let dt = 1.0 / sample_rate;
        let silent = HapticParams::SILENT.to_array();
        Self {
            sample_rate,
            dt,
            glide: 1.0 - det64::exp(-dt / 0.015),
            a_low: 1.0 - det64::exp(-TAU * 60.0 * dt),
            a_mid: 1.0 - det64::exp(-TAU * 180.0 * dt),
            target: silent,
            cur: silent,
            ph: Phases { kerb_r: 0.37, ..Phases::default() },
            knock: (0.0, 0.0),
            click: (0.0, 0.0),
            kerb_was: (false, false),
            lp: [0.0; 6],
            pulses: [None; MAX_PULSES],
            n_pulses: 0,
            seed: 22_222,
        }
    }

    /// New levels to glide to.
    pub fn set_params(&mut self, p: &HapticParams) {
        self.target = p.to_array();
    }

    /// Starts a pulse; false when [`MAX_PULSES`] are already playing.
    pub fn pulse(&mut self, p: &Pulse) -> bool {
        if self.n_pulses == MAX_PULSES {
            return false;
        }
        let n = self.sample_rate * p.seconds;
        // JavaScript's Math.round
        let f = n.floor();
        #[allow(clippy::cast_possible_truncation)]
        let left = (if n - f >= 0.5 { f + 1.0 } else { f }) as i64;
        self.pulses[self.n_pulses] = Some(LivePulse { side: p.side, left, hz: p.hz, amp: p.amp, ph: 0.0 });
        self.n_pulses += 1;
        true
    }

    fn noise(&mut self) -> f64 {
        self.seed = self.seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        f64::from(self.seed) / 2_147_483_648.0 - 1.0
    }

    /// One stereo sample (left grip, right grip), −0.95..0.95.
    #[allow(clippy::similar_names)]
    pub fn next_frame(&mut self) -> (f64, f64) {
        let dt = self.dt;
        for (c, t) in self.cur.iter_mut().zip(&self.target) {
            *c += (t - *c) * self.glide;
        }
        let c = HapticParams::from_array(self.cur);
        let ph = &mut self.ph;

        let k_hz = c.kerb_hz.max(6.0);
        let kr = k_hz * dt;
        let (on_l, on_r) = (c.kerb_l > 0.01, c.kerb_r > 0.01);
        ph.kerb_l += kr;
        if (on_l && !self.kerb_was.0) || ph.kerb_l >= 1.0 {
            if ph.kerb_l >= 1.0 {
                ph.kerb_l -= 1.0;
            }
            if on_l {
                self.knock.0 = 1.0;
                self.click.0 = 1.0;
                ph.strike_l = 0.0;
                ph.click_l = 0.0;
            }
        }
        ph.kerb_r += kr;
        if (on_r && !self.kerb_was.1) || ph.kerb_r >= 1.0 {
            if ph.kerb_r >= 1.0 {
                ph.kerb_r -= 1.0;
            }
            if on_r {
                self.knock.1 = 1.0;
                self.click.1 = 1.0;
                ph.strike_r = 0.0;
                ph.click_r = 0.0;
            }
        }
        self.kerb_was = (on_l, on_r);
        let period_s = 1.0 / k_hz;
        let body_decay = det64::exp(-dt / (period_s * 0.42).clamp(0.009, 0.026));
        let click_decay = det64::exp(-dt / (period_s * 0.14).clamp(0.003, 0.007));
        self.knock.0 *= body_decay;
        self.knock.1 *= body_decay;
        self.click.0 *= click_decay;
        self.click.1 *= click_decay;
        ph.strike_l = (ph.strike_l + (52.0 + 63.0 * self.knock.0) * dt) % 1.0;
        ph.strike_r = (ph.strike_r + (52.0 + 63.0 * self.knock.1) * dt) % 1.0;
        ph.click_l = (ph.click_l + 215.0 * dt) % 1.0;
        ph.click_r = (ph.click_r + 215.0 * dt) % 1.0;
        let kerb_sig_l = self.knock.0 * det64::sin(TAU * ph.strike_l) * 2.35
            + self.click.0 * (det64::sin(TAU * ph.click_l) + 0.35 * det64::sin(TAU * 2.0 * ph.click_l)) * 1.35;
        let kerb_sig_r = self.knock.1 * det64::sin(TAU * ph.strike_r) * 2.35
            + self.click.1 * (det64::sin(TAU * ph.click_r) + 0.35 * det64::sin(TAU * 2.0 * ph.click_r)) * 1.35;

        ph.bump = (ph.bump + 58.0 * dt) % 1.0;
        let bump_w = det64::sin(TAU * ph.bump) * 0.95;

        let (wn1, wn2) = {
            let a = self.noise();
            (a, self.noise())
        };
        let (a_low, a_mid) = (self.a_low, self.a_mid);
        let lp = &mut self.lp;
        lp[0] += (wn1 - lp[0]) * a_low;
        lp[1] += (lp[0] - lp[1]) * a_low;
        lp[2] += (wn2 - lp[2]) * a_low;
        lp[3] += (lp[2] - lp[3]) * a_low;
        lp[4] += (wn1 - lp[4]) * a_mid;
        lp[5] += (wn2 - lp[5]) * a_mid;
        let (rough_nl, rough_nr) = (lp[1] * 12.0, lp[3] * 12.0);
        let (band_l, band_r) = ((lp[4] - lp[1]) * 7.0, (lp[5] - lp[3]) * 7.0);

        let ph = &mut self.ph;
        ph.lock = (ph.lock + 55.0 * dt) % 1.0;
        let lock_w = if ph.lock < 0.5 { 0.5 } else { -0.5 };
        ph.spin = (ph.spin + 85.0 * dt) % 1.0;
        let spin_w = (2.0 * ph.spin - 1.0) * 0.8;
        ph.thump = (ph.thump + 40.0 * dt) % 1.0;
        let thump = det64::sin(TAU * ph.thump);
        ph.eng = (ph.eng + c.engine_hz.max(10.0) * dt) % 1.0;
        let eng = det64::sin(TAU * ph.eng) * 0.7 + det64::sin(TAU * 2.0 * ph.eng) * 0.3;

        let common = c.impact * thump + c.engine * eng;
        let g = c.gain;
        let band = c.scrub * 0.6 + c.slide;
        let mut l = g
            * (common + c.kerb_l * kerb_sig_l + c.bump_l * bump_w + c.rough_l * rough_nl + c.lock_l * lock_w + c.spin_l * spin_w
                + band * band_l);
        let mut r = g
            * (common + c.kerb_r * kerb_sig_r + c.bump_r * bump_w + c.rough_r * rough_nr + c.lock_r * lock_w + c.spin_r * spin_w
                + band * band_r);

        // Newest first, as the worklet walks its list; a finished pulse leaves the others in order
        let mut p = self.n_pulses;
        while p > 0 {
            p -= 1;
            let Some(pu) = self.pulses[p].as_mut() else { continue };
            pu.ph = (pu.ph + pu.hz * dt) % 1.0;
            let v = det64::sin(TAU * pu.ph) * pu.amp;
            if pu.side != Side::Right {
                l += v;
            }
            if pu.side != Side::Left {
                r += v;
            }
            pu.left -= 1;
            if pu.left <= 0 {
                self.pulses.copy_within(p + 1..self.n_pulses, p);
                self.n_pulses -= 1;
                self.pulses[self.n_pulses] = None;
            }
        }

        (det64::tanh(l * 1.2) * 0.95, det64::tanh(r * 1.2) * 0.95)
    }

    /// Fills interleaved stereo `out` (left, right, left, …).
    pub fn render_stereo(&mut self, out: &mut [f32]) {
        for frame in out.chunks_exact_mut(2) {
            let (l, r) = self.next_frame();
            #[allow(clippy::cast_possible_truncation)]
            {
                frame[0] = l as f32;
                frame[1] = r as f32;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silent_until_driven_and_bounded() {
        let mut s = HapticSynth::new(48_000.0);
        assert!((0..4800).all(|_| s.next_frame() == (0.0, 0.0)));
        let mut loud = HapticParams::SILENT;
        loud.gain = 1.5;
        loud.kerb_l = 1.0;
        loud.impact = 1.0;
        loud.engine = 1.0;
        loud.lock_r = 1.0;
        s.set_params(&loud);
        let mut peak: f64 = 0.0;
        let mut energy = (0.0, 0.0);
        for _ in 0..48_000 {
            let (l, r) = s.next_frame();
            peak = peak.max(l.abs()).max(r.abs());
            energy.0 += l * l;
            energy.1 += r * r;
        }
        assert!(peak <= 0.95 && peak > 0.5, "{peak}");
        assert!(energy.0 > 0.0 && energy.1 > 0.0);
    }

    #[test]
    fn pulses_play_on_their_side_and_end() {
        let mut s = HapticSynth::new(48_000.0);
        assert!(s.pulse(&Pulse { side: Side::Left, seconds: 0.01, hz: 100.0, amp: 0.5 }));
        let frames: Vec<_> = (0..960).map(|_| s.next_frame()).collect();
        assert!(frames[..480].iter().any(|&(l, _)| l.abs() > 0.1));
        assert!(frames.iter().all(|&(_, r)| r == 0.0));
        assert!(frames[480..].iter().all(|&(l, _)| l == 0.0));
        for _ in 0..MAX_PULSES {
            s.pulse(&Pulse { side: Side::Both, seconds: 1.0, hz: 50.0, amp: 0.1 });
        }
        assert!(!s.pulse(&Pulse { side: Side::Both, seconds: 1.0, hz: 50.0, amp: 0.1 }));
    }
}
