//! The real-time force loop: every 2 ms (500 Hz) it takes the newest [`FfbSample`] off the ring, shapes it
//! ([`Shaper`]: low-pass, kerb and ABS tones, direction test, cap, slew) and hands it to the device's one
//! [`ForceWriter`] (idle zero, emergency stop, neutral on every exit).
//!
//! With the 500 Hz playout on ([`PlayoutSwitch`], read every tick, so it can change mid-drive) the loop takes the
//! ring's samples in order instead and plays one a tick from a small queue ([`crate::playout`]): every simulation
//! step's force reaches the wheel at its own tick. A zero still acts on arrival (it empties the queue), and the idle
//! zero still counts from the last sample's arrival.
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
use crate::playout::{Playout, PlayoutConfig, PlayoutSwitch};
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
    /// A sample came off the ring (with the playout on: one was played)
    pub fresh: bool,
    /// The simulation step of that sample, when its feeder said
    pub step: Option<u32>,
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
    playout: Playout,
    /// The playout's switch as the last tick found it
    playout_on: bool,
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
            playout: Playout::new(PlayoutConfig::default(), PlayoutSwitch::default()),
            playout_on: false,
        }
    }

    /// This loop with the 500 Hz playout following `switch` (off until it is set).
    #[must_use]
    pub fn with_playout(mut self, switch: PlayoutSwitch) -> Self {
        self.playout = Playout::new(PlayoutConfig::default(), switch);
        self
    }

    /// The playout's switch and counters.
    #[must_use]
    pub const fn playout_switch(&self) -> &PlayoutSwitch {
        self.playout.switch()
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
        let on = self.playout.switch().is_on();
        if on != self.playout_on {
            self.playout_on = on;
            self.playout.clear();
        }
        let taken = if on { self.take_in_order(t, now)? } else { self.take_latest(t, now)? };
        // The direction test runs without force input: keep the idle zero off while it does
        if self.shaper.testing() {
            self.writer.note_input(now);
        }
        let (f, event) = self.shaper.next(t);
        #[allow(clippy::cast_possible_truncation)]
        let force = self.writer.write(f as f32, now)?;
        Ok((Tick { force, fresh: taken.is_some(), step: taken.and_then(|s| s.tick) }, event))
    }

    /// Without the playout: the newest sample queued, with the one-shot flags of all of them.
    fn take_latest(&mut self, t: f64, now: Instant) -> Result<Option<FfbSample>, BackendError> {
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
        Ok(sample)
    }

    /// With the playout: every sample queued in order (a zero empties the queue at once, a direction test starts at
    /// once), then the oldest one played.
    fn take_in_order(&mut self, t: f64, now: Instant) -> Result<Option<FfbSample>, BackendError> {
        let mut leds = None;
        let mut queued = false;
        while let Some(s) = self.ring.pop() {
            leds = Some(s.rev_leds);
            if s.flags & FfbSample::FLAG_ZERO != 0 {
                self.playout.clear();
                self.shaper.zero();
            } else {
                self.playout.push(s);
                self.writer.note_input(now);
                queued = true;
            }
            if s.flags & FfbSample::FLAG_TEST != 0 {
                self.shaper.request_test(s.flags & FfbSample::FLAG_TEST_INVERTED != 0);
            }
        }
        if queued {
            self.playout.end_burst();
        }
        if let Some(l) = leds {
            self.writer.set_rev_leds(l)?;
        }
        let played = self.playout.play();
        if let Some(s) = played {
            self.shaper.set_force(t, f64::from(s.force), f64::from(s.kerb), f64::from(s.abs), &[]);
        }
        Ok(played)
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
        Self::spawn_opening_with(open, ring, config, PlayoutSwitch::default())
    }

    /// [`Engine::spawn_opening`] with the 500 Hz playout following `playout`.
    pub fn spawn_opening_with<F>(open: F, ring: FfbConsumer, config: EngineConfig, playout: PlayoutSwitch) -> std::io::Result<EngineHandle>
    where
        F: FnOnce() -> Result<D, BackendError> + Send + 'static,
    {
        Self::spawn_with(StopHandle::default(), move |stop| open().map(|d| Self::with_stop(d, ring, config, stop).with_playout(playout)))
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
    use crate::ring::{FfbProducer, ffb_ring};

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

    // ---- The 500 Hz playout ----

    /// One page frame as the sidecar steps it: when it arrives (s from the start) and its steps.
    struct Frame {
        at_s: f64,
        first: u32,
        n: u32,
    }

    /// `frames` frames at `fps`, each stepping its frame time (the rest carried, as the sidecar's `advance`), arriving
    /// `late_s(k)` after its time.
    fn schedule(fps: f64, frames: usize, late_s: impl Fn(usize) -> f64) -> Vec<Frame> {
        let dt = 1.0 / fps;
        let mut carry = 0.0;
        let mut step = 1;
        (0..frames)
            .map(|k| {
                carry += dt;
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let n = (carry / 0.002 + 1e-9).floor() as u32;
                carry -= f64::from(n) * 0.002;
                #[allow(clippy::cast_precision_loss)]
                let f = Frame { at_s: (k as f64 + 1.0) * dt + late_s(k), first: step, n };
                step += n;
                f
            })
            .collect()
    }

    /// A small fixed wobble of ±1.5 ms around each frame's time.
    fn wobble(k: usize) -> f64 {
        #[allow(clippy::cast_precision_loss)]
        let u = ((k * 7919) % 7) as f64 / 6.0;
        (u - 0.5) * 0.003
    }

    fn step_force(step: u32) -> f32 {
        #[allow(clippy::cast_precision_loss)]
        let x = (step % 200) as f32 / 400.0;
        x
    }

    /// Runs `ticks` ticks, pushing each frame's samples (oldest first, with their steps) when it is due.
    fn drive(e: &mut Engine<DryRunDevice>, p: &mut FfbProducer, frames: &[Frame], ticks: u32) -> Vec<Tick> {
        let t0 = Instant::now();
        let mut next = 0;
        (0..ticks)
            .map(|i| {
                let now_s = f64::from(i) * 0.002;
                while next < frames.len() && frames[next].at_s <= now_s + 1e-12 {
                    let f = &frames[next];
                    for st in f.first..f.first + f.n {
                        assert!(p.push(FfbSample::force(step_force(st), 0.0, 0.0).at_tick(st)));
                    }
                    next += 1;
                }
                e.tick(at(t0, i)).expect("dry run").0
            })
            .collect()
    }

    fn playout_engine(capacity: usize) -> (Engine<DryRunDevice>, FfbProducer, crate::backend::dry_run::DryLog, PlayoutSwitch) {
        let (dev, log) = DryRunDevice::new();
        let (p, c) = ffb_ring(capacity);
        let sw = PlayoutSwitch::new(true);
        let e = Engine::new(dev, c, EngineConfig::in_process(1.0)).with_playout(sw.clone());
        (e, p, log, sw)
    }

    fn played_steps(ticks: &[Tick]) -> Vec<u32> {
        ticks.iter().filter_map(|t| t.step).collect()
    }

    #[test]
    fn playout_plays_every_step_in_order_at_60_hz() {
        let (mut e, mut p, log, sw) = playout_engine(1024);
        let frames = schedule(60.0, 70, wobble);
        let total = frames.iter().map(|f| f.n).sum::<u32>();
        let ticks = drive(&mut e, &mut p, &frames, 640);
        let steps = played_steps(&ticks);
        assert_eq!(steps, (1..=total).collect::<Vec<_>>(), "every step once, in order");
        assert_eq!(log.forces().len(), 640, "one write a tick");
        let st = sw.stats();
        assert_eq!((st.pushed, st.played, st.dropped, st.flushed), (u64::from(total), u64::from(total), 0, 0), "{st:?}");
        assert_eq!(st.in_order, st.played - 1);
        assert!(st.max_newest_age_ms <= 20.0, "newest of a frame waits about a frame at most: {st:?}");
    }

    #[test]
    fn playout_latency_by_frame_rate() {
        for fps in [30.0, 60.0, 120.0, 144.0, 240.0] {
            let (mut e, mut p, _log, sw) = playout_engine(1024);
            let frames = schedule(fps, (fps * 2.0) as usize, |k| wobble(k) / 1.5);
            drive(&mut e, &mut p, &frames, 1100);
            let st = sw.stats();
            let frame_ms = 1000.0 / fps;
            eprintln!(
                "playout at {fps} fps: newest sample of a frame {:.1} ms late on average, {:.1} ms at most (frame {frame_ms:.1} ms); \
                 held {} ticks, dropped {}, of {} played",
                st.mean_newest_age_ms, st.max_newest_age_ms, st.held, st.dropped, st.played
            );
            assert!(st.mean_newest_age_ms <= frame_ms + 4.0, "{fps} fps: {st:?}");
            assert!(st.max_age_ms <= 48.0, "{fps} fps: {st:?}");
        }
    }

    #[test]
    fn playout_holds_through_a_late_frame_then_catches_up() {
        let (mut e, mut p, log, sw) = playout_engine(1024);
        let frames = schedule(60.0, 70, |k| if k == 20 { 0.010 } else { 0.0 });
        let ticks = drive(&mut e, &mut p, &frames, 640);
        let st = sw.stats();
        assert!(st.held >= 4, "held the force while frame 20 was late: {st:?}");
        assert!(st.dropped <= 6, "{st:?}");
        // In order throughout: a trim only skips ahead
        let steps = played_steps(&ticks);
        assert!(steps.windows(2).all(|w| w[1] > w[0]), "{steps:?}");
        assert_eq!(st.in_order + st.dropped.min(1), st.played - 1, "{st:?}");
        assert_eq!(log.forces().len(), 640);
        assert!(log.forces().iter().all(|f| f.is_finite()));
    }

    #[test]
    fn playout_skips_ahead_after_a_stalled_frame() {
        let (mut e, mut p, _log, sw) = playout_engine(1024);
        let mut frames = schedule(60.0, 70, |_| 0.0);
        // Frames 31 to 36 never come: frame 37 carries their 100 ms (50 steps), as the sidecar steps a stalled page
        let first = frames[31].first;
        let n: u32 = frames[31..=36].iter().map(|f| f.n).sum::<u32>() + frames[37].n;
        frames[37].first = first;
        frames[37].n = n;
        frames.drain(31..=36);
        let ticks = drive(&mut e, &mut p, &frames, 640);
        let st = sw.stats();
        assert!(st.dropped >= u64::from(n) - 24, "the oldest of the late burst dropped: {st:?}");
        assert!(st.max_depth <= 24 && st.max_age_ms <= 48.0, "{st:?}");
        let steps = played_steps(&ticks);
        assert!(steps.windows(2).all(|w| w[1] > w[0]), "in order");
        let total = frames.iter().map(|f| f.n).sum::<u32>();
        assert_eq!(steps.last(), Some(&total), "caught up to the last step");
    }

    #[test]
    fn a_zero_empties_the_playout_at_once() {
        let (mut e, mut p, _log, sw) = playout_engine(64);
        let t0 = Instant::now();
        for st in 1..=20 {
            p.push(FfbSample::force(0.8, 0.0, 0.0).at_tick(st));
        }
        for i in 0..10 {
            e.tick(at(t0, i)).expect("dry run");
        }
        assert!(e.writer().output() > 0.7);
        assert_eq!(sw.stats().depth, 10);
        p.push(FfbSample { flags: FfbSample::FLAG_ZERO, ..FfbSample::default() });
        let mut out = Vec::new();
        for i in 10..30 {
            out.push(e.tick(at(t0, i)).expect("dry run").0);
        }
        assert_eq!(sw.stats().depth, 0);
        assert_eq!(sw.stats().flushed, 10);
        assert!(out.iter().all(|t| !t.fresh), "nothing queued plays after the zero");
        // The same fall as without the playout, tick for tick
        let (dev, _log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(64);
        let mut plain = Engine::new(dev, c, EngineConfig::in_process(1.0));
        for _ in 1..=20 {
            p.push(FfbSample::force(0.8, 0.0, 0.0));
        }
        for i in 0..10 {
            plain.tick(at(t0, i)).expect("dry run");
        }
        p.push(FfbSample { flags: FfbSample::FLAG_ZERO, ..FfbSample::default() });
        for (i, t) in (10..30).zip(&out) {
            let f = plain.tick(at(t0, i)).expect("dry run").0.force;
            assert!((f - t.force).abs() < 1e-6, "tick {i}: {f} without the playout, {} with", t.force);
        }
        assert!(out.windows(2).all(|w| w[1].force.abs() <= w[0].force.abs()) && out[19].force.abs() < 1e-6);
    }

    #[test]
    fn idle_zero_with_the_playout_on() {
        let (mut e, mut p, _log, sw) = playout_engine(64);
        let t0 = Instant::now();
        let mut step = 1;
        let mut last_arrival = 0;
        let mut out = Vec::new();
        for i in 0..200 {
            if i < 100 && i % 8 == 0 {
                for _ in 0..8 {
                    p.push(FfbSample::force(0.8, 0.0, 0.0).at_tick(step));
                    step += 1;
                }
                last_arrival = i;
            }
            out.push(e.tick(at(t0, i)).expect("dry run").0.force);
        }
        let st = sw.stats();
        assert_eq!(st.played, st.pushed, "every queued sample played before the idle zero: {st:?}");
        // Still driven 40 ms after the last sample came, zero 50 ms after it plus the slew down
        assert!(out[last_arrival as usize + 20] > 0.7, "{}", out[last_arrival as usize + 20]);
        assert!(out[last_arrival as usize + 32].abs() < 1e-6, "{}", out[last_arrival as usize + 32]);
    }

    #[test]
    fn the_playout_switches_mid_drive() {
        let (dev, log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(1024);
        let sw = PlayoutSwitch::default();
        let mut e = Engine::new(dev, c, EngineConfig::in_process(1.0)).with_playout(sw.clone());
        let frames = schedule(60.0, 150, |_| 0.0);
        let t0 = Instant::now();
        let mut next = 0;
        let mut steps = [Vec::new(), Vec::new(), Vec::new()];
        for i in 0..1200u32 {
            let part = (i / 400) as usize;
            sw.set(part == 1);
            let now_s = f64::from(i) * 0.002;
            while next < frames.len() && frames[next].at_s <= now_s + 1e-12 {
                let f = &frames[next];
                for st in f.first..f.first + f.n {
                    p.push(FfbSample::force(0.3, 0.0, 0.0).at_tick(st));
                }
                next += 1;
            }
            if let Some(st) = e.tick(at(t0, i)).expect("dry run").0.step {
                steps[part].push(st);
            }
        }
        assert_eq!(log.forces().len(), 1200, "one write a tick throughout");
        // Off: the newest step of each frame; on: every step; off again: the newest of each frame
        assert!(steps[0].windows(2).all(|w| w[1] - w[0] >= 8), "{:?}", &steps[0][..5]);
        let on = &steps[1];
        assert!(on.windows(2).all(|w| w[1] == w[0] + 1), "{on:?}");
        assert!(on.len() >= 395, "{}", on.len());
        assert!(steps[2].windows(2).all(|w| w[1] - w[0] >= 8));
        assert!(!sw.stats().on);
    }

    #[test]
    fn threaded_playout_at_60_hz() {
        let (dev, log) = DryRunDevice::new();
        let (mut p, c) = ffb_ring(1024);
        let sw = PlayoutSwitch::new(true);
        let h = Engine::new(dev, c, EngineConfig::in_process(1.0)).with_playout(sw.clone()).spawn().expect("thread");
        let frames = schedule(60.0, 60, |_| 0.0);
        let start = Instant::now();
        for f in &frames {
            let due = start + Duration::from_secs_f64(f.at_s);
            if let Some(wait) = due.checked_duration_since(Instant::now()) {
                std::thread::sleep(wait);
            }
            for st in f.first..f.first + f.n {
                p.push(FfbSample::force(step_force(st), 0.0, 0.0).at_tick(st));
            }
        }
        std::thread::sleep(Duration::from_millis(60));
        let (stats, _) = h.join();
        let st = sw.stats();
        eprintln!("threaded playout at 60 fps: {st:?}, loop {stats:?}");
        assert_eq!(st.played + st.dropped + st.flushed + st.depth, st.pushed, "{st:?}");
        // A loaded test machine sleeps late now and then: loose bounds
        assert!(st.played * 10 >= st.pushed * 9, "{st:?}");
        assert!(st.mean_newest_age_ms <= 24.0, "{st:?}");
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
