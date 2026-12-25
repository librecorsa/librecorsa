//! The one writer a force-feedback device has, and the safety around it:
//!
//! - every force is made finite (NaN and ±∞ → 0), clamped to −1..1 and slew-limited ([`SLEW_PER_S`]);
//! - no fresh input for the idle time ([`IDLE_ZERO_MS`] in process, [`BRIDGE_WATCHDOG_MS`] behind the page bridge) and
//!   the target drops to zero (the output follows within 1/85 s);
//! - [`StopHandle::emergency_stop`] only sets an atomic; the next write sees it, sends neutral and stops the effect;
//! - [`ForceWriter::guarded`] runs a closure under `catch_unwind` and releases the device if it panics;
//! - dropping the writer sends neutral and stops the effect synchronously, errors swallowed.
//!
//! The clock is passed in, so tests step it exactly.

#![forbid(unsafe_code)]

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::backend::{BackendError, FfbDevice};

/// In process (fed by the simulation at 500 Hz): no input for this long (ms) and the force drops to zero.
pub const IDLE_ZERO_MS: u64 = 50;
/// Behind the page bridge (about 60 Hz with jitter): the helpers' watchdog.
pub const BRIDGE_WATCHDOG_MS: u64 = 150;
/// Output slew limit, full scale per second.
pub const SLEW_PER_S: f32 = 85.0;

/// Sets the emergency stop from any thread.
#[derive(Clone, Debug, Default)]
pub struct StopHandle(Arc<AtomicBool>);

impl StopHandle {
    /// Asks the writer to send neutral and stop the effect at its next write. Only sets an atomic: safe from a signal
    /// handler's thread, a panic hook or the UI.
    pub fn emergency_stop(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    /// True once stopped.
    #[must_use]
    pub fn is_stopped(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// The writer's timing.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WriterConfig {
    /// No fresh input for this long and the target is zero
    pub idle_zero: Duration,
    /// Full scale per second
    pub slew_per_s: f32,
    /// Writes a second (the slew step is `slew_per_s / rate_hz`)
    pub rate_hz: f32,
}

impl WriterConfig {
    /// Fed in process at `rate_hz`: [`IDLE_ZERO_MS`].
    #[must_use]
    pub const fn in_process(rate_hz: f32) -> Self {
        Self { idle_zero: Duration::from_millis(IDLE_ZERO_MS), slew_per_s: SLEW_PER_S, rate_hz }
    }

    /// Fed by the page bridge: [`BRIDGE_WATCHDOG_MS`].
    #[must_use]
    pub const fn bridge(rate_hz: f32) -> Self {
        Self { idle_zero: Duration::from_millis(BRIDGE_WATCHDOG_MS), slew_per_s: SLEW_PER_S, rate_hz }
    }
}

/// Makes a force safe to send: finite, −1..1.
#[must_use]
pub const fn sanitize(force: f32) -> f32 {
    if force.is_finite() { force.clamp(-1.0, 1.0) } else { 0.0 }
}

/// The single writer of one device.
pub struct ForceWriter<D: FfbDevice> {
    device: D,
    config: WriterConfig,
    stop: StopHandle,
    last_input: Option<Instant>,
    output: f32,
    rev_leds: Option<u16>,
    released: bool,
}

impl<D: FfbDevice> ForceWriter<D> {
    /// Takes the device; nothing is written until the first [`ForceWriter::write`].
    pub fn new(device: D, config: WriterConfig) -> Self {
        Self::with_stop(device, config, StopHandle::default())
    }

    /// A writer answering an existing emergency stop (handed out before the device was opened).
    pub const fn with_stop(device: D, config: WriterConfig, stop: StopHandle) -> Self {
        Self { device, config, stop, last_input: None, output: 0.0, rev_leds: None, released: false }
    }

    /// A handle that stops this writer from anywhere.
    #[must_use]
    pub fn stop_handle(&self) -> StopHandle {
        self.stop.clone()
    }

    /// The device.
    #[must_use]
    pub const fn device(&self) -> &D {
        &self.device
    }

    /// The last force sent.
    #[must_use]
    pub const fn output(&self) -> f32 {
        self.output
    }

    /// The device's log lines since the last call.
    pub fn take_notes(&mut self) -> Vec<String> {
        self.device.take_notes()
    }

    /// True once neutral and stop were sent (emergency stop, panic or [`ForceWriter::release`]).
    #[must_use]
    pub const fn is_released(&self) -> bool {
        self.released
    }

    /// Fresh input arrived at `now`: keeps the idle timer from zeroing the force.
    pub fn note_input(&mut self, now: Instant) {
        self.last_input = Some(now);
    }

    /// True when no input arrived within the idle time before `now`.
    #[must_use]
    pub fn idle(&self, now: Instant) -> bool {
        self.last_input.is_none_or(|t| now.saturating_duration_since(t) > self.config.idle_zero)
    }

    /// Sends `target` (made safe, zero when idle, slew-limited) and returns what was sent. After an emergency stop it
    /// releases the device once and then sends nothing, returning 0.
    pub fn write(&mut self, target: f32, now: Instant) -> Result<f32, BackendError> {
        if self.stop.is_stopped() {
            self.release()?;
            return Ok(0.0);
        }
        if self.released {
            return Ok(0.0);
        }
        let target = if self.idle(now) { 0.0 } else { sanitize(target) };
        let step = self.config.slew_per_s / self.config.rate_hz;
        self.output = sanitize(self.output + (target - self.output).clamp(-step, step));
        self.device.write_force(self.output)?;
        Ok(self.output)
    }

    /// Sets the rev LEDs when they change.
    pub fn set_rev_leds(&mut self, leds: u16) -> Result<(), BackendError> {
        if self.released || self.rev_leds == Some(leds) {
            return Ok(());
        }
        self.rev_leds = Some(leds);
        self.device.set_rev_leds(leds)
    }

    /// Neutral force, LEDs off and the effect stopped, once. Both steps run even when the first fails; the first error
    /// is returned.
    pub fn release(&mut self) -> Result<(), BackendError> {
        if self.released {
            return Ok(());
        }
        self.released = true;
        self.output = 0.0;
        let zero = self.device.write_force(0.0);
        if self.rev_leds.is_some_and(|l| l != 0) {
            let _ = self.device.set_rev_leds(0);
        }
        let stop = self.device.stop_and_zero();
        zero.and(stop)
    }

    /// Runs `f` with the writer; if it panics, the device is released and `None` returned.
    pub fn guarded<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> Option<R> {
        match catch_unwind(AssertUnwindSafe(|| f(&mut *self))) {
            Ok(r) => Some(r),
            Err(_) => {
                let _ = self.release();
                None
            }
        }
    }
}

impl<D: FfbDevice> Drop for ForceWriter<D> {
    fn drop(&mut self) {
        let _ = self.release();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::dry_run::{DryEvent, DryRunDevice};

    const RATE: f32 = 500.0;

    fn tick(n: u32) -> Duration {
        Duration::from_micros(2000 * u64::from(n))
    }

    #[test]
    fn clamps_cleans_and_slews() {
        let (dev, log) = DryRunDevice::new();
        let mut w = ForceWriter::new(dev, WriterConfig::in_process(RATE));
        let t0 = Instant::now();
        w.note_input(t0);
        for (i, f) in [5.0, f32::NAN, 1.0, f32::INFINITY, -9.0].into_iter().enumerate() {
            #[allow(clippy::cast_possible_truncation)]
            let sent = w.write(f, t0 + tick(i as u32)).expect("dry run");
            assert!(sent.is_finite() && sent.abs() <= 1.0);
        }
        let forces = log.forces();
        assert_eq!(forces.len(), 5);
        let step = SLEW_PER_S / RATE;
        assert!((forces[0] - step).abs() < 1e-6, "{forces:?}");
        assert!(forces[1].abs() < 1e-6, "NaN is 0: back down a step");
        let mut prev = 0.0;
        for f in forces {
            assert!((f - prev).abs() <= step + 1e-6);
            prev = f;
        }
    }

    #[test]
    fn idle_input_zeroes_after_50_ms() {
        let (dev, log) = DryRunDevice::new();
        let mut w = ForceWriter::new(dev, WriterConfig::in_process(RATE));
        let t0 = Instant::now();
        w.note_input(t0);
        for i in 0..25 {
            w.write(0.5, t0 + tick(i)).expect("dry run");
        }
        assert!((w.output() - 0.5).abs() < 1e-6, "driven within 50 ms");
        for i in 26..40 {
            w.write(0.5, t0 + tick(i)).expect("dry run");
        }
        assert!(w.output().abs() < 1e-6, "zero once idle: {}", w.output());
        assert!(log.forces().iter().all(|f| f.abs() <= 0.5 + 1e-6));
        // Bridge timing: still driven at 100 ms
        let (dev, _) = DryRunDevice::new();
        let mut w = ForceWriter::new(dev, WriterConfig::bridge(RATE));
        w.note_input(t0);
        for i in 0..50 {
            w.write(0.5, t0 + tick(i)).expect("dry run");
        }
        assert!((w.output() - 0.5).abs() < 1e-6);
    }

    #[test]
    fn emergency_stop_releases_once() {
        let (dev, log) = DryRunDevice::new();
        let mut w = ForceWriter::new(dev, WriterConfig::in_process(RATE));
        let stop = w.stop_handle();
        let t0 = Instant::now();
        w.note_input(t0);
        w.write(0.3, t0).expect("dry run");
        std::thread::spawn(move || stop.emergency_stop()).join().expect("thread");
        assert_eq!(w.write(0.3, t0 + tick(1)).expect("dry run"), 0.0);
        assert_eq!(w.write(0.3, t0 + tick(2)).expect("dry run"), 0.0);
        drop(w);
        let ev = log.events();
        assert_eq!(ev[1..], [DryEvent::Force(0.0), DryEvent::StopAndZero], "{ev:?}");
    }

    #[test]
    fn drop_and_panic_send_neutral_and_stop() {
        let (dev, log) = DryRunDevice::new();
        {
            let mut w = ForceWriter::new(dev, WriterConfig::in_process(RATE));
            let t0 = Instant::now();
            w.note_input(t0);
            w.write(0.2, t0).expect("dry run");
            w.set_rev_leds(0b111).expect("dry run");
        }
        assert_eq!(
            log.events()[1..],
            [DryEvent::RevLeds(7), DryEvent::Force(0.0), DryEvent::RevLeds(0), DryEvent::StopAndZero]
        );

        let (dev, log) = DryRunDevice::new();
        let mut w = ForceWriter::new(dev, WriterConfig::in_process(RATE));
        let hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {}));
        let r = w.guarded(|w| {
            let t0 = Instant::now();
            w.note_input(t0);
            w.write(0.4, t0).expect("dry run");
            panic!("the force loop panicked");
        });
        std::panic::set_hook(hook);
        assert!(r.is_none() && w.is_released());
        assert_eq!(log.events().last(), Some(&DryEvent::StopAndZero));
        assert_eq!(log.forces().last(), Some(&0.0));
    }

    #[test]
    fn a_failing_device_still_gets_stop() {
        let (mut dev, log) = DryRunDevice::new();
        dev.fail_after = Some(1);
        let mut w = ForceWriter::new(dev, WriterConfig::in_process(RATE));
        let t0 = Instant::now();
        w.note_input(t0);
        w.write(0.2, t0).expect("first write");
        assert!(matches!(w.write(0.2, t0 + tick(1)), Err(BackendError::Lost(_))));
        assert!(w.release().is_err(), "the zero write failed");
        assert_eq!(log.events().last(), Some(&DryEvent::StopAndZero));
    }
}
