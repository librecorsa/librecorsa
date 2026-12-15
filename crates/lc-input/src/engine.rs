//! The real-time force loop: every 2 ms (500 Hz) it takes the newest [`FfbSample`] off the ring, shapes it
//! ([`Shaper`]: low-pass, kerb and ABS tones, direction test, cap, slew) and hands it to the device's one
//! [`ForceWriter`] (idle zero, emergency stop, neutral on every exit).
//!
//! [`Engine::tick`] takes the clock, so tests run it exactly; [`Engine::spawn`] runs it on its own thread at
//! real-time priority (`rt_thread`), absolute deadlines, under `catch_unwind`: a panic in the loop still leaves the
//! wheel neutral and stopped.

#![forbid(unsafe_code)]

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::backend::{BackendError, FfbDevice};
use crate::force_writer::{ForceWriter, StopHandle, WriterConfig};
use crate::ring::{FfbConsumer, FfbSample};
use crate::rt_thread::{self, RtPriority};
use crate::shaper::{Shaper, ShaperEvent};

/// The loop's rate.
pub const RATE_HZ: u32 = 500;

/// How the loop runs.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EngineConfig {
    pub rate_hz: u32,
    /// The output cap, 0..1 (the helpers' `--max`)
    pub max: f64,
    /// Idle and watchdog timing
    pub writer: WriterConfig,
}

impl EngineConfig {
    /// Fed by the simulation in process: 500 Hz, 50 ms idle zero.
    #[must_use]
    pub fn in_process(max: f64) -> Self {
        #[allow(clippy::cast_precision_loss)]
        let rate = RATE_HZ as f32;
        Self { rate_hz: RATE_HZ, max, writer: WriterConfig::in_process(rate) }
    }

    /// Fed by the page bridge: 500 Hz, 150 ms watchdog.
    #[must_use]
    pub fn bridge(max: f64) -> Self {
        #[allow(clippy::cast_precision_loss)]
        let rate = RATE_HZ as f32;
        Self { rate_hz: RATE_HZ, max, writer: WriterConfig::bridge(rate) }
    }

    /// One tick.
    #[must_use]
    pub fn period(&self) -> Duration {
        Duration::from_nanos(1_000_000_000 / u64::from(self.rate_hz.max(1)))
    }
}

/// Something the loop reports (off the real-time path: sent rarely).
#[derive(Clone, Debug, PartialEq)]
pub enum EngineEvent {
    /// The thread's priority, once at start
    Priority(RtPriority),
    /// The direction test started or finished
    Shaper(ShaperEvent),
    /// The device failed; the loop released it and ended
    Lost(BackendError),
    /// The loop panicked; the device was released
    Panicked,
    /// A log line from the device ([`crate::backend::FfbDevice::take_notes`])
    Note(String),
    /// [`Engine::spawn_opening`] could not open the device; the loop never ran
    OpenFailed(BackendError),
}

/// What one tick did.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tick {
    /// The force sent
    pub force: f32,
    /// A sample came off the ring
    pub fresh: bool,
}

/// Loop timing, from [`EngineHandle::join`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EngineStats {
    pub ticks: u64,
    /// Ticks that started more than one period late
    pub overruns: u64,
    /// The latest a tick started after its deadline (µs)
    pub max_late_us: u64,
}

/// The loop's state.
pub struct Engine<D: FfbDevice> {
    shaper: Shaper,
    writer: ForceWriter<D>,
    ring: FfbConsumer,
    t0: Option<Instant>,
    config: EngineConfig,
}

impl<D: FfbDevice> Engine<D> {
    /// A loop driving `device` from `ring`.
    pub fn new(device: D, ring: FfbConsumer, config: EngineConfig) -> Self {
        Self::with_stop(device, ring, config, StopHandle::default())
    }

    fn with_stop(device: D, ring: FfbConsumer, config: EngineConfig, stop: StopHandle) -> Self {
        let watchdog_ms = config.writer.idle_zero.as_secs_f64() * 1000.0;
        Self {
            shaper: Shaper::with_watchdog(f64::from(config.rate_hz), config.max, watchdog_ms),
            writer: ForceWriter::with_stop(device, config.writer, stop),
            ring,
            t0: None,
            config,
        }
    }

    /// The emergency stop for this loop's device.
    #[must_use]
    pub fn stop_handle(&self) -> StopHandle {
        self.writer.stop_handle()
    }

    /// The writer (for its output and state).
    #[must_use]
    pub const fn writer(&self) -> &ForceWriter<D> {
        &self.writer
    }

    /// One tick at `now`.
    pub fn tick(&mut self, now: Instant) -> Result<(Tick, Option<ShaperEvent>), BackendError> {
        let t = now.saturating_duration_since(*self.t0.get_or_insert(now)).as_secs_f64();
        let sample = self.ring.drain_latest();
        if let Some(s) = sample {
            if s.flags & FfbSample::FLAG_ZERO != 0 {
                self.shaper.zero();
            } else {
                self.shaper.set_force(t, f64::from(s.force), f64::from(s.kerb), f64::from(s.abs), &[]);
                self.writer.note_input(now);
            }
            if s.flags & FfbSample::FLAG_TEST != 0 {
                self.shaper.request_test(s.flags & FfbSample::FLAG_TEST_INVERTED != 0);
            }
            self.writer.set_rev_leds(s.rev_leds)?;
        }
        // The direction test runs without force input: keep the idle zero off while it does
        if self.shaper.testing() {
            self.writer.note_input(now);
        }
        let (f, event) = self.shaper.next(t);
        #[allow(clippy::cast_possible_truncation)]
        let force = self.writer.write(f as f32, now)?;
        Ok((Tick { force, fresh: sample.is_some() }, event))
    }

    /// Neutral and stop now.
    pub fn release(&mut self) -> Result<(), BackendError> {
        self.writer.release()
    }
}

/// A running loop.
pub struct EngineHandle {
    quit: Arc<AtomicBool>,
    stop: StopHandle,
    events: Receiver<EngineEvent>,
    thread: JoinHandle<EngineStats>,
}

impl EngineHandle {
    /// The emergency stop.
    #[must_use]
    pub fn stop_handle(&self) -> StopHandle {
        self.stop.clone()
    }

    /// What the loop reported since the last call.
    pub fn events(&self) -> Vec<EngineEvent> {
        self.events.try_iter().collect()
    }

    /// Ends the loop (the wheel is released) and returns its timing.
    pub fn join(self) -> (EngineStats, Vec<EngineEvent>) {
        self.quit.store(true, Ordering::SeqCst);
        let stats = self.thread.join().unwrap_or_default();
        (stats, self.events.try_iter().collect())
    }
}

impl<D: FfbDevice + 'static> Engine<D> {
    /// Runs the loop on its own real-time thread until [`EngineHandle::join`], an emergency stop or a device error.
    pub fn spawn(self) -> std::io::Result<EngineHandle> {
        let stop = self.stop_handle();
        Self::spawn_with(stop, move |_| Ok(self))
    }

    /// Like [`Engine::spawn`], but opens the device on the loop's own thread first, for backends whose device belongs
    /// to the thread that opened it (DirectInput's cooperative-level window). A failed open ends the thread with
    /// [`EngineEvent::OpenFailed`].
    pub fn spawn_opening<F>(open: F, ring: FfbConsumer, config: EngineConfig) -> std::io::Result<EngineHandle>
    where
        F: FnOnce() -> Result<D, BackendError> + Send + 'static,
    {
        Self::spawn_with(StopHandle::default(), move |stop| open().map(|d| Self::with_stop(d, ring, config, stop)))
    }

    fn spawn_with<F>(stop: StopHandle, make: F) -> std::io::Result<EngineHandle>
    where
        F: FnOnce(StopHandle) -> Result<Self, BackendError> + Send + 'static,
    {
        let quit = Arc::new(AtomicBool::new(false));
        let (tx, rx) = channel();
        let q = Arc::clone(&quit);
        let s = stop.clone();
        let thread = std::thread::Builder::new().name("lc-ffb-500hz".to_owned()).spawn(move || {
            let mut engine = match make(s) {
                Ok(e) => e,
                Err(e) => {
                    let _ = tx.send(EngineEvent::OpenFailed(e));
                    return EngineStats::default();
                }
            };
            let period = engine.config.period();
            let _ = tx.send(EngineEvent::Priority(rt_thread::promote_current(period)));
            let mut stats = EngineStats::default();
            let run = catch_unwind(AssertUnwindSafe(|| engine.run(period, &q, &tx, &mut stats)));
            if run.is_err() {
                let _ = tx.send(EngineEvent::Panicked);
            }
            let _ = engine.release();
            for note in engine.writer.take_notes() {
                let _ = tx.send(EngineEvent::Note(note));
            }
            stats
        })?;
        Ok(EngineHandle { quit, stop, events: rx, thread })
    }

    fn run(&mut self, period: Duration, quit: &AtomicBool, tx: &Sender<EngineEvent>, stats: &mut EngineStats) {
        let mut deadline = Instant::now();
        while !quit.load(Ordering::Relaxed) && !self.writer.is_released() {
            let now = Instant::now();
            let late = now.saturating_duration_since(deadline);
            stats.max_late_us = stats.max_late_us.max(u64::try_from(late.as_micros()).unwrap_or(u64::MAX));
            if late > period {
                stats.overruns += 1;
                // Skip the missed deadlines rather than bursting to catch up
                deadline = now;
            }
            let result = self.tick(now);
            for note in self.writer.take_notes() {
                let _ = tx.send(EngineEvent::Note(note));
            }
            match result {
                Ok((_, Some(e))) => {
                    let _ = tx.send(EngineEvent::Shaper(e));
                }
                Ok(_) => {}
                Err(e) => {
                    let _ = tx.send(EngineEvent::Lost(e));
                    return;
                }
            }
            stats.ticks += 1;
            deadline += period;
            rt_thread::sleep_until(deadline);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::dry_run::{DryEvent, DryRunDevice};
    use crate::ring::ffb_ring;

    fn at(t0: Instant, tick: u32) -> Instant {
        t0 + Duration::from_micros(2000 * u64::from(tick))
    }

    #[test]
    fn upsamples_60_hz_input_to_500_hz() {
        let (dev, log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(64);
        let mut e = Engine::new(dev, c, EngineConfig::in_process(1.0));
        let t0 = Instant::now();
        for i in 0..500u32 {
            // A new sample every 8 ticks (62.5 Hz)
            if i % 8 == 0 {
                assert!(p.push(FfbSample::force(0.4, 0.0, 0.0)));
            }
            e.tick(at(t0, i)).expect("dry run");
        }
        let forces = log.forces();
        assert_eq!(forces.len(), 500, "one write a tick");
        assert!((forces[499] - 0.4).abs() < 1e-4, "{}", forces[499]);
        let step = 85.0 / 500.0;
        assert!(forces.windows(2).all(|w| (w[1] - w[0]).abs() <= step + 1e-6));
    }

    #[test]
    fn input_stopping_zeroes_the_wheel() {
        let (dev, _log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(64);
        let mut e = Engine::new(dev, c, EngineConfig::in_process(1.0));
        let t0 = Instant::now();
        p.push(FfbSample::force(0.8, 0.0, 0.0));
        for i in 0..20 {
            e.tick(at(t0, i)).expect("dry run");
        }
        assert!(e.writer().output() > 0.7);
        // 50 ms with nothing: zero within the next few ticks
        for i in 20..40 {
            e.tick(at(t0, i)).expect("dry run");
        }
        assert!(e.writer().output().abs() < 1e-6, "{}", e.writer().output());
    }

    #[test]
    fn direction_test_runs_without_input() {
        let (dev, _log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(8);
        let mut e = Engine::new(dev, c, EngineConfig::in_process(1.0));
        let t0 = Instant::now();
        p.push(FfbSample { flags: FfbSample::FLAG_TEST | FfbSample::FLAG_ZERO, ..FfbSample::default() });
        let mut events = Vec::new();
        let mut at_half = 0.0;
        for i in 0..1200 {
            let (tick, ev) = e.tick(at(t0, i)).expect("dry run");
            events.extend(ev);
            if i == 250 {
                at_half = tick.force;
            }
        }
        assert!((at_half - 0.25).abs() < 1e-6, "pulling right at 0.5 s: {at_half}");
        assert_eq!(events.len(), 2, "{events:?}");
    }

    #[test]
    fn rev_leds_only_on_change() {
        let (dev, log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(8);
        let mut e = Engine::new(dev, c, EngineConfig::in_process(1.0));
        let t0 = Instant::now();
        for i in 0..4 {
            p.push(FfbSample { rev_leds: if i < 3 { 0b11 } else { 0b111 }, ..FfbSample::default() });
            e.tick(at(t0, i)).expect("dry run");
        }
        let leds: Vec<_> = log.events().into_iter().filter(|e| matches!(e, DryEvent::RevLeds(_))).collect();
        assert_eq!(leds, [DryEvent::RevLeds(3), DryEvent::RevLeds(7)]);
    }

    #[test]
    fn threaded_loop_runs_near_500_hz_and_releases() {
        let (dev, log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(64);
        let h = Engine::new(dev, c, EngineConfig::in_process(0.5)).spawn().expect("thread");
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(200) {
            p.push(FfbSample::force(0.3, 0.2, 0.0));
            std::thread::sleep(Duration::from_millis(16));
        }
        let (stats, events) = h.join();
        assert!(matches!(events.first(), Some(EngineEvent::Priority(_))), "{events:?}");
        // 200 ms at 500 Hz: about 100 ticks; a loaded test machine may lose some
        assert!((60..=130).contains(&stats.ticks), "{stats:?}");
        let ev = log.events();
        assert_eq!(ev.last(), Some(&DryEvent::StopAndZero));
        assert_eq!(ev[ev.len() - 2], DryEvent::Force(0.0));
        eprintln!("threaded loop: {stats:?}, priority {:?}", events.first());
    }

    #[test]
    fn emergency_stop_ends_the_threaded_loop() {
        let (dev, log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(64);
        let h = Engine::new(dev, c, EngineConfig::in_process(1.0)).spawn().expect("thread");
        p.push(FfbSample::force(1.0, 0.0, 0.0));
        std::thread::sleep(Duration::from_millis(20));
        h.stop_handle().emergency_stop();
        std::thread::sleep(Duration::from_millis(20));
        let n = log.events().len();
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(log.events().len(), n, "nothing written after the stop");
        assert_eq!(log.events().last(), Some(&DryEvent::StopAndZero));
        let _ = h.join();
    }

    #[test]
    fn a_lost_device_ends_the_loop_released() {
        let (mut dev, log) = DryRunDevice::new();
        dev.fail_after = Some(5);
        let (_p, c) = ffb_ring(8);
        let h = Engine::new(dev, c, EngineConfig::in_process(1.0)).spawn().expect("thread");
        std::thread::sleep(Duration::from_millis(50));
        let (stats, events) = h.join();
        assert_eq!(stats.ticks, 5);
        assert!(events.iter().any(|e| matches!(e, EngineEvent::Lost(BackendError::Lost(_)))), "{events:?}");
        assert_eq!(log.events().last(), Some(&DryEvent::StopAndZero));
    }

    #[test]
    fn spawn_opening_opens_on_the_loop_thread() {
        let (dev, log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(8);
        let opener = std::thread::current().id();
        let (tx, rx) = channel();
        let h = Engine::spawn_opening(
            move || {
                let _ = tx.send(std::thread::current().id());
                Ok(dev)
            },
            c,
            EngineConfig::in_process(1.0),
        )
        .expect("thread");
        assert_ne!(rx.recv().expect("opened"), opener, "opened on the loop's thread");
        p.push(FfbSample::force(0.5, 0.0, 0.0));
        std::thread::sleep(Duration::from_millis(20));
        // The stop handed out before the open reaches the opened device
        h.stop_handle().emergency_stop();
        std::thread::sleep(Duration::from_millis(20));
        let (stats, _) = h.join();
        assert!(stats.ticks > 0);
        assert_eq!(log.events().last(), Some(&DryEvent::StopAndZero));
    }

    #[test]
    fn spawn_opening_reports_a_failed_open() {
        let (_p, c) = ffb_ring(8);
        let h = Engine::<DryRunDevice>::spawn_opening(|| Err(BackendError::NotFound("none".into())), c, EngineConfig::in_process(1.0))
            .expect("thread");
        std::thread::sleep(Duration::from_millis(20));
        let (stats, events) = h.join();
        assert_eq!(stats.ticks, 0);
        assert!(matches!(events.as_slice(), [EngineEvent::OpenFailed(BackendError::NotFound(_))]), "{events:?}");
    }
}
