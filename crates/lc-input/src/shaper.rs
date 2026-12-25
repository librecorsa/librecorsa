//! Force shaping, as the bridge helpers do it (`scripts/ffb-bridge/FfbHelperMac.c` and `FfbHelper.cs` `ForceShaper`):
//! the page's force arrives at about 60 Hz and goes to the wheel at the loop's rate (500 Hz here) through
//!
//! 1. its sub-frames, one a tick, then the frame's force (the page's 60 Hz frame carries the physics steps between);
//! 2. a watchdog: no force line for [`WATCHDOG_MS`] and force, kerb and ABS fall to zero;
//! 3. a 4 ms low-pass ([`SMOOTH_TAU_S`]) that takes the steps out of the upsampled force;
//! 4. the kerb buzz (36 Hz sine) and the ABS pulse (16 Hz square) on top;
//! 5. the direction test, which replaces all of that for 2.3 s;
//! 6. the `--max` cap and an [`SLEW_PER_S`] slew limit.
//!
//! The clock is passed in (seconds, any origin), so tests step it exactly. Sines go through `lc_math::det64`.
//!
//! [`parse_helper_line`] reads the helper's stdin lines (`F`, `T`, `Z`, `Q`) the way the helpers do.

#![forbid(unsafe_code)]

use crate::protocol::MAX_SUBFRAMES;

/// No force line for this long (ms) and the force fades to zero: the bridge's deadman.
pub const WATCHDOG_MS: f64 = 150.0;
/// The low-pass time constant (s).
pub const SMOOTH_TAU_S: f64 = 0.004;
/// Output slew limit, full scale per second: fast enough for the kerb buzz, slow enough that no step is a jolt.
pub const SLEW_PER_S: f64 = 85.0;
pub const KERB_HZ: f64 = 36.0;
pub const KERB_AMPLITUDE: f64 = 0.5;
pub const ABS_HZ: f64 = 16.0;
pub const ABS_AMPLITUDE: f64 = 0.4;
/// Direction test: a held pull each way (s), the gap between (s) and its level before the cap.
pub const TEST_PULL_S: f64 = 1.0;
pub const TEST_GAP_S: f64 = 0.3;
pub const TEST_LEVEL: f64 = 0.25;
/// The force input's clamp (the page may ask a little past full scale; the cap takes it back).
pub const FORCE_IN_MAX: f64 = 1.5;

const TAU: f64 = std::f64::consts::TAU;

/// One line from the bridge on the helper's stdin.
#[derive(Clone, Debug, PartialEq)]
pub enum HelperCommand {
    /// `F <force> <kerb> <abs> [subframes…]`, clamped as the helpers clamp it; non-finite numbers read as 0
    Force { force: f64, kerb: f64, abs: f64, subframes: Vec<f64> },
    /// `T [sign]`: the direction test, inverted when the sign is negative
    Test { inverted: bool },
    /// `Z`: forget the force (zero now)
    Zero,
    /// `Q`: quit
    Quit,
}

/// Leading numbers of `s`, as C's repeated `strtod` takes them: stops at the first thing that is not a number.
fn leading_numbers(s: &str, max: usize) -> Vec<f64> {
    s.split_ascii_whitespace()
        .map_while(|w| w.parse::<f64>().ok())
        .take(max)
        .map(|x| if x.is_finite() { x } else { 0.0 })
        .collect()
}

/// Reads one helper input line (without its newline); `None` for anything else.
#[must_use]
pub fn parse_helper_line(line: &str) -> Option<HelperCommand> {
    let line = line.strip_suffix('\r').unwrap_or(line);
    let rest = line.get(1..)?;
    match line.as_bytes().first()? {
        b'F' => {
            let v = leading_numbers(rest, 3 + MAX_SUBFRAMES);
            let at = |i: usize| v.get(i).copied();
            Some(HelperCommand::Force {
                force: at(0).map_or(0.0, |x| x.clamp(-FORCE_IN_MAX, FORCE_IN_MAX)),
                kerb: at(1).map_or(0.0, |x| x.clamp(0.0, 1.0)),
                abs: at(2).map_or(0.0, |x| x.clamp(0.0, 1.0)),
                subframes: v.iter().skip(3).map(|x| x.clamp(-FORCE_IN_MAX, FORCE_IN_MAX)).collect(),
            })
        }
        b'T' => Some(HelperCommand::Test { inverted: leading_numbers(rest, 1).first().is_some_and(|&s| s < 0.0) }),
        b'Z' => Some(HelperCommand::Zero),
        b'Q' => Some(HelperCommand::Quit),
        _ => None,
    }
}

/// What a tick has to say, for the log.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ShaperEvent {
    /// "Direction test: pulling right, then left", or "(inverted): pulling left, then right"
    TestStarted { inverted: bool },
    /// "Direction test done: sent up to {peak}% force to the wheel"
    TestDone { peak: f64 },
}

impl ShaperEvent {
    /// The helpers' log line for it.
    #[must_use]
    pub fn log_line(&self) -> String {
        match *self {
            Self::TestStarted { inverted: false } => "Direction test: pulling right, then left".to_owned(),
            Self::TestStarted { inverted: true } => "Direction test (inverted): pulling left, then right".to_owned(),
            Self::TestDone { peak } => format!("Direction test done: sent up to {:.0}% force to the wheel", peak * 100.0),
        }
    }
}

fn smoothstep(e0: f64, e1: f64, x: f64) -> f64 {
    let k = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

/// 0 → 1 → 0 over x = 0..1 with a held top: eased in and out, never a jolt.
#[must_use]
pub fn pull(x: f64) -> f64 {
    smoothstep(0.0, 0.2, x) * (1.0 - smoothstep(0.8, 1.0, x))
}

/// `sin(2π·hz·t)`, with the phase wrapped to one turn first so a long session keeps its precision.
fn osc(hz: f64, t: f64) -> f64 {
    let turns = hz * t;
    lc_math::det64::sin(TAU * (turns - turns.floor()))
}

/// The helpers' shaper, with its input state.
#[derive(Clone, Debug)]
pub struct Shaper {
    dt: f64,
    max: f64,
    watchdog_s: f64,
    smooth_k: f64,
    smoothed: f64,
    output: f64,
    // Input
    force: f64,
    kerb: f64,
    abs: f64,
    sub: [f64; MAX_SUBFRAMES],
    sub_n: usize,
    sub_i: usize,
    stamp: Option<f64>,
    // Direction test
    test_requested: Option<bool>,
    test_start: Option<f64>,
    test_sign: f64,
    test_peak: f64,
}

impl Shaper {
    /// A shaper ticked at `rate_hz`, capped at `max` (0..1), with the bridge's [`WATCHDOG_MS`].
    #[must_use]
    pub fn new(rate_hz: f64, max: f64) -> Self {
        Self::with_watchdog(rate_hz, max, WATCHDOG_MS)
    }

    /// As [`Shaper::new`] with another watchdog (ms).
    #[must_use]
    pub fn with_watchdog(rate_hz: f64, max: f64, watchdog_ms: f64) -> Self {
        let dt = 1.0 / rate_hz;
        Self {
            dt,
            max: max.clamp(0.0, 1.0),
            watchdog_s: watchdog_ms / 1000.0,
            smooth_k: 1.0 - lc_math::det64::exp(-dt / SMOOTH_TAU_S),
            smoothed: 0.0,
            output: 0.0,
            force: 0.0,
            kerb: 0.0,
            abs: 0.0,
            sub: [0.0; MAX_SUBFRAMES],
            sub_n: 0,
            sub_i: 0,
            stamp: None,
            test_requested: None,
            test_start: None,
            test_sign: 1.0,
            test_peak: 0.0,
        }
    }

    /// The cap.
    #[must_use]
    pub const fn max(&self) -> f64 {
        self.max
    }

    /// The last output.
    #[must_use]
    pub const fn output(&self) -> f64 {
        self.output
    }

    /// True while the direction test runs (or is about to).
    #[must_use]
    pub const fn testing(&self) -> bool {
        self.test_start.is_some() || self.test_requested.is_some()
    }

    /// A force frame at `t`: clamps as [`parse_helper_line`] does, so callers may pass raw values. NaN reads as 0.
    pub fn set_force(&mut self, t: f64, force: f64, kerb: f64, abs: f64, subframes: &[f64]) {
        let fin = |x: f64| if x.is_finite() { x } else { 0.0 };
        self.force = fin(force).clamp(-FORCE_IN_MAX, FORCE_IN_MAX);
        self.kerb = fin(kerb).clamp(0.0, 1.0);
        self.abs = fin(abs).clamp(0.0, 1.0);
        self.sub_n = 0;
        self.sub_i = 0;
        for &x in subframes.iter().take(MAX_SUBFRAMES) {
            self.sub[self.sub_n] = fin(x).clamp(-FORCE_IN_MAX, FORCE_IN_MAX);
            self.sub_n += 1;
        }
        self.stamp = Some(t);
    }

    /// Forgets the force (`Z`): the watchdog's state at once; the output still slews down.
    pub fn zero(&mut self) {
        self.force = 0.0;
        self.kerb = 0.0;
        self.abs = 0.0;
        self.sub_n = 0;
        self.sub_i = 0;
        self.stamp = None;
    }

    /// Starts the direction test on the next tick.
    pub fn request_test(&mut self, inverted: bool) {
        self.test_requested = Some(inverted);
    }

    /// Applies one helper command; true for `Q`.
    pub fn apply(&mut self, t: f64, cmd: &HelperCommand) -> bool {
        match cmd {
            HelperCommand::Force { force, kerb, abs, subframes } => self.set_force(t, *force, *kerb, *abs, subframes),
            HelperCommand::Test { inverted } => self.request_test(*inverted),
            HelperCommand::Zero => self.zero(),
            HelperCommand::Quit => return true,
        }
        false
    }

    /// One tick at `t`: the force to send (−max..max, + = turn the rim right) and anything to log.
    pub fn next(&mut self, t: f64) -> (f64, Option<ShaperEvent>) {
        let mut event = None;
        let mut target = if self.sub_i < self.sub_n {
            self.sub_i += 1;
            self.sub[self.sub_i - 1]
        } else {
            self.force
        };
        let (mut kerb, mut abs) = (self.kerb, self.abs);
        if self.stamp.is_none_or(|s| t - s > self.watchdog_s) {
            target = 0.0;
            kerb = 0.0;
            abs = 0.0;
        }
        if let Some(inverted) = self.test_requested.take() {
            self.test_sign = if inverted { -1.0 } else { 1.0 };
            self.test_start = Some(t);
            self.test_peak = 0.0;
            event = Some(ShaperEvent::TestStarted { inverted });
        }

        self.smoothed += (target - self.smoothed) * self.smooth_k;
        let mut f = self.smoothed;
        if kerb > 0.0 {
            f += kerb * KERB_AMPLITUDE * osc(KERB_HZ, t);
        }
        if abs > 0.0 {
            f += abs * ABS_AMPLITUDE * if osc(ABS_HZ, t) >= 0.0 { 1.0 } else { -1.0 };
        }
        if let Some(start) = self.test_start {
            let u = t - start;
            let second = TEST_PULL_S + TEST_GAP_S;
            if u < TEST_PULL_S {
                f = self.test_sign * TEST_LEVEL * pull(u / TEST_PULL_S);
            } else if u < second {
                f = 0.0;
            } else if u < second + TEST_PULL_S {
                f = -self.test_sign * TEST_LEVEL * pull((u - second) / TEST_PULL_S);
            } else {
                self.test_start = None;
                event = Some(ShaperEvent::TestDone { peak: self.test_peak });
            }
        }
        f = f.clamp(-self.max, self.max);
        let step = SLEW_PER_S * self.dt;
        self.output += (f - self.output).clamp(-step, step);
        if self.test_start.is_some() && self.output.abs() > self.test_peak {
            self.test_peak = self.output.abs();
        }
        (self.output, event)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 500.0;

    fn run(s: &mut Shaper, t0: f64, ticks: usize) -> (Vec<f64>, Vec<ShaperEvent>) {
        let mut out = Vec::with_capacity(ticks);
        let mut events = Vec::new();
        for i in 0..ticks {
            #[allow(clippy::cast_precision_loss)]
            let (f, e) = s.next(t0 + i as f64 / RATE);
            out.push(f);
            events.extend(e);
        }
        (out, events)
    }

    #[test]
    fn parses_lines_as_the_helpers_do() {
        assert_eq!(
            parse_helper_line("F 0.5 2 -1 0.1 0.2 x 0.3"),
            Some(HelperCommand::Force { force: 0.5, kerb: 1.0, abs: 0.0, subframes: vec![0.1, 0.2] })
        );
        assert_eq!(
            parse_helper_line("F 9 nan\r"),
            Some(HelperCommand::Force { force: 1.5, kerb: 0.0, abs: 0.0, subframes: vec![] })
        );
        assert_eq!(parse_helper_line("F"), Some(HelperCommand::Force { force: 0.0, kerb: 0.0, abs: 0.0, subframes: vec![] }));
        assert_eq!(parse_helper_line("T -1"), Some(HelperCommand::Test { inverted: true }));
        assert_eq!(parse_helper_line("T"), Some(HelperCommand::Test { inverted: false }));
        assert_eq!(parse_helper_line("Z"), Some(HelperCommand::Zero));
        assert_eq!(parse_helper_line("Q"), Some(HelperCommand::Quit));
        assert_eq!(parse_helper_line("X 1"), None);
        let many = format!("F 0 0 0{}", " 0.1".repeat(40));
        let Some(HelperCommand::Force { subframes, .. }) = parse_helper_line(&many) else { panic!() };
        assert_eq!(subframes.len(), MAX_SUBFRAMES);
    }

    #[test]
    fn steady_force_settles_under_the_cap_and_slew() {
        let mut s = Shaper::new(RATE, 0.25);
        s.set_force(0.0, 1.0, 0.0, 0.0, &[]);
        let (out, _) = run(&mut s, 0.0, 50);
        // Never more than 85/s · 2 ms = 0.17 a tick, never past the cap
        let mut prev = 0.0;
        for &f in &out {
            assert!((f - prev).abs() <= SLEW_PER_S / RATE + 1e-12);
            assert!(f <= 0.25 + 1e-12);
            prev = f;
        }
        assert!((out[49] - 0.25).abs() < 1e-9);
    }

    #[test]
    fn watchdog_fades_to_zero() {
        let mut s = Shaper::new(RATE, 1.0);
        s.set_force(0.0, 0.8, 1.0, 1.0, &[]);
        let (out, _) = run(&mut s, 0.0, 75); // up to 148 ms: still driven
        assert!(out[74].abs() > 0.3);
        let (out, _) = run(&mut s, 0.152, 100); // past 150 ms: the target is 0
        assert!(out[99].abs() < 1e-6, "{}", out[99]);
    }

    #[test]
    fn subframes_one_a_tick_then_the_frame() {
        let mut s = Shaper::with_watchdog(RATE, 1.0, 1e9);
        s.set_force(0.0, 0.0, 0.0, 0.0, &[1.0, 1.0, 1.0]);
        let (out, _) = run(&mut s, 0.0, 3);
        assert!(out[2] > 0.0);
        let (out, _) = run(&mut s, 0.006, 200);
        assert!(out[199].abs() < 1e-6);
    }

    #[test]
    fn kerb_and_abs_add_their_tones() {
        let mut s = Shaper::with_watchdog(10_000.0, 1.0, 1e9);
        s.set_force(0.0, 0.0, 1.0, 0.0, &[]);
        let mut peak: f64 = 0.0;
        for i in 0..10_000 {
            peak = peak.max(s.next(f64::from(i) / 10_000.0).0.abs());
        }
        assert!((peak - KERB_AMPLITUDE).abs() < 0.02, "{peak}");
        let mut s = Shaper::with_watchdog(10_000.0, 1.0, 1e9);
        s.set_force(0.0, 0.0, 0.0, 1.0, &[]);
        // Square: + for the first half period, − for the second (after the slew has caught up)
        let pre: Vec<f64> = (0..625).map(|i| s.next(f64::from(i) / 10_000.0).0).collect();
        assert!((pre[300] - ABS_AMPLITUDE).abs() < 1e-9);
        assert!((pre[420] + ABS_AMPLITUDE).abs() < 1e-9, "{}", pre[420]);
    }

    #[test]
    fn direction_test_right_then_left() {
        let mut s = Shaper::new(RATE, 1.0);
        s.request_test(false);
        let (out, events) = run(&mut s, 0.0, 1200);
        assert_eq!(events.first(), Some(&ShaperEvent::TestStarted { inverted: false }));
        assert!((out[250] - TEST_LEVEL).abs() < 1e-9, "{}", out[250]);
        assert!(out[575].abs() < 1e-9);
        assert!((out[900] + TEST_LEVEL).abs() < 1e-9);
        let Some(ShaperEvent::TestDone { peak }) = events.last() else { panic!("{events:?}") };
        assert!((peak - TEST_LEVEL).abs() < 1e-9);
        assert_eq!(events[1].log_line(), "Direction test done: sent up to 25% force to the wheel");
        assert!(!s.testing());

        let mut s = Shaper::new(RATE, 0.1);
        s.request_test(true);
        let (out, events) = run(&mut s, 0.0, 300);
        assert_eq!(events[0].log_line(), "Direction test (inverted): pulling left, then right");
        assert!((out[250] + 0.1).abs() < 1e-9, "capped at --max");
    }

    #[test]
    fn non_finite_input_reads_as_zero() {
        let mut s = Shaper::new(RATE, 1.0);
        s.set_force(0.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY, &[f64::NAN]);
        let (out, _) = run(&mut s, 0.0, 20);
        assert!(out.iter().all(|f| f.is_finite() && f.abs() < 1e-12));
    }
}
