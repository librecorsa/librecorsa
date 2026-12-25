//! The one owner of the wheel. The native sidecar (`/sim`) and the legacy relay (port 18500) both drive force through
//! here: the force ring is single-producer and the device single-writer, so neither opens a device of its own.
//!
//! The wheel opens with the first force (or direction test) and is let go of when the force stops: after
//! [`lc_input::protocol::HELPER_IDLE_MS`] without force while only the relay feeds it, at once when a sidecar session
//! ends or asks to stop. Every way out ([`Wheel::release`], [`Wheel::shutdown`], `Drop`) leaves it at zero force:
//! the force loop's writer zeroes and stops the device when it ends.
//!
//! The 500 Hz playout ([`Wheel::set_playout`], off by default) changes what reaches the loop: with it off, the sidecar
//! hands over the newest of each advance's samples and the relay each packet's force, as before; with it on, every
//! step's sample in order (the sidecar's with their simulation steps, the relay's packet subframes), and the loop plays
//! one a tick ([`lc_input::playout`]). The loop reads the switch every tick, so it changes mid-drive.
//!
//! A car's rotation ([`Wheel::set_range`]) is set when the wheel opens, on wheels whose protocol has a documented
//! command for it ([`lc_input::backend::RangeRequest`]), and the player's own is put back whenever the wheel is let go
//! of. A new rotation while the wheel is open lets go of it, so the next force opens it with the new one.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use lc_input::backend::dry_run::DryRunBackend;
use lc_input::backend::{BackendError, DeviceFilter, DeviceInfo, FfbBackend, FfbDevice, OpenOptions, RangeRequest};
use lc_input::engine::{Engine, EngineConfig, EngineEvent, EngineHandle};
use lc_input::playout::{PlayoutStats, PlayoutSwitch};
use lc_input::protocol::{self, HelperStatus, OTHER_APP_HAS_WHEEL, WHEEL_BUSY_HR, WHEEL_BUSY_HRESULT};
use lc_input::ring::{FfbProducer, FfbSample, ffb_ring};
use tokio::sync::watch;

/// Samples the ring holds (the loop keeps the newest each 2 ms tick, or plays them one a tick).
const RING_CAPACITY: usize = 1024;
/// How often the poller reads the force loop's events, and while a wheel opens
const POLL_MS: u64 = 50;
const POLL_OPENING_MS: u64 = 10;
/// The most samples of one advance handed to the playout: more than its queue keeps (a long `step` request).
const MAX_STEPS_PER_PUSH: usize = 64;
/// The status while the wheel opens (the relay's wording, `ffbcore.go`).
pub const OPENING: &str = "Opening the wheel";

/// Where the wheel comes from.
#[derive(Clone, Debug)]
pub enum WheelSource {
    /// This platform's backend (DirectInput, evdev, IOKit)
    Native,
    /// A recorder: no device is touched (`--dry-run-ffb`, tests)
    DryRun(Arc<DryRunBackend>),
}

/// Who feeds force: sets the loop's timing when it opens the wheel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Feeder {
    /// The sidecar's simulation, in process: 50 ms idle zero
    Sidecar,
    /// A page through the relay: 150 ms watchdog
    Relay,
}

impl Feeder {
    fn config(self) -> EngineConfig {
        match self {
            Self::Sidecar => EngineConfig::in_process(1.0),
            Self::Relay => EngineConfig::bridge(1.0),
        }
    }
}

/// What the wheel is doing, for the pages.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WheelState {
    /// The relay's status (driving, waiting, or why not)
    pub status: HelperStatus,
    /// The force loop runs on an open device
    pub active: bool,
    /// The last open failed with Windows' `ERROR_BUSY` (0x800700AA)
    pub error_busy: bool,
    /// The rotation set on the open wheel for the car (deg, lock to lock): the page steers with it while it is set
    pub range_deg: Option<u16>,
}

impl WheelState {
    /// The sidecar's `ffbStatus` message.
    #[must_use]
    pub fn ffb_status_json(&self) -> serde_json::Value {
        let mut m = serde_json::json!({
            "type": "ffbStatus",
            "nativeFfbActive": self.active,
            // Native force owns the wheel, or Windows says another program does: the page must not drive it too
            "suppressWebHid": self.active || self.error_busy,
        });
        let code = protocol::code_of_status(&self.status);
        let failed = !self.status.ok && self.status.error.is_some();
        if self.error_busy {
            m["errorCode"] = serde_json::Value::from(WHEEL_BUSY_HR);
        } else if failed {
            m["errorCode"] = serde_json::to_value(code).unwrap_or_default();
        }
        if let Some(deg) = self.range_deg {
            m["rangeDeg"] = serde_json::Value::from(deg);
        }
        m
    }

    /// The relay's `status` message (`{type:"status",host:"launcher",ok,device,axes,error,code}`).
    #[must_use]
    pub fn relay_status_json(&self) -> serde_json::Value {
        let b = protocol::bridge_status(&self.status);
        serde_json::json!({
            "type": "status",
            "host": "launcher",
            "ok": b.ok,
            "device": b.device,
            "axes": b.axes,
            "error": b.error,
            "code": b.code,
        })
    }
}

/// What the loop opened: the device, and the rotation it set.
type Opened = Option<(DeviceInfo, Option<u16>)>;

struct Running {
    handle: EngineHandle,
    producer: FfbProducer,
    opened: Arc<Mutex<Opened>>,
    active: bool,
}

struct Inner {
    running: Option<Running>,
    failed_at_ms: Option<u64>,
    last_force_ms: u64,
    test_until_ms: u64,
    /// Sidecar sessions keeping the wheel open while they run
    holders: usize,
    closed: bool,
    state: WheelState,
    /// The rotation to set when the wheel opens
    range: Option<RangeRequest>,
}

/// The wheel's owner.
pub struct Wheel {
    source: WheelSource,
    playout: PlayoutSwitch,
    epoch: Instant,
    inner: Mutex<Inner>,
    tx: watch::Sender<WheelState>,
    log: Box<dyn Fn(&str) + Send + Sync>,
}

impl std::fmt::Debug for Wheel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Wheel").field("source", &self.source).finish_non_exhaustive()
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Wheel {
    /// A wheel from `source`, closed until force comes; `log` takes its log lines.
    #[must_use]
    pub fn new(source: WheelSource, log: impl Fn(&str) + Send + Sync + 'static) -> Arc<Self> {
        let state = WheelState::default();
        Arc::new(Self {
            source,
            playout: PlayoutSwitch::default(),
            epoch: Instant::now(),
            inner: Mutex::new(Inner {
                running: None,
                failed_at_ms: None,
                last_force_ms: 0,
                test_until_ms: 0,
                holders: 0,
                closed: false,
                state: state.clone(),
                range: None,
            }),
            tx: watch::channel(state).0,
            log: Box::new(log),
        })
    }

    fn now_ms(&self) -> u64 {
        u64::try_from(self.epoch.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// What the wheel is doing now.
    #[must_use]
    pub fn state(&self) -> WheelState {
        lock(&self.inner).state.clone()
    }

    /// Every change of [`Wheel::state`].
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<WheelState> {
        self.tx.subscribe()
    }

    fn set_state(&self, inner: &mut Inner, state: WheelState) {
        if inner.state != state {
            inner.state = state.clone();
            self.tx.send_replace(state);
        }
    }

    /// Turns the 500 Hz playout on or off; the force loop follows on its next tick.
    pub fn set_playout(&self, on: bool) {
        if self.playout.is_on() != on {
            (self.log)(&format!("ffb: 500 Hz playout {}", if on { "on" } else { "off" }));
        }
        self.playout.set(on);
    }

    /// Whether the 500 Hz playout is on.
    #[must_use]
    pub fn playout(&self) -> bool {
        self.playout.is_on()
    }

    /// What the playout did since the wheel last opened.
    #[must_use]
    pub fn playout_stats(&self) -> PlayoutStats {
        self.playout.stats()
    }

    /// The rotation to set while the wheel is open (`None`: leave the wheel's own). Changing it while the wheel is open
    /// lets go of it (zero, the player's rotation back), and the next force opens it with the new one.
    pub fn set_range(&self, range: Option<RangeRequest>) {
        let running = {
            let mut inner = lock(&self.inner);
            if inner.range == range {
                return;
            }
            inner.range = range;
            inner.running.is_some()
        };
        if running {
            (self.log)("ffb: the car's rotation changed: letting go of the wheel; it opens again with the next force");
            self.release();
        }
    }

    /// The rotation set when the wheel opens.
    #[must_use]
    pub fn range(&self) -> Option<RangeRequest> {
        lock(&self.inner).range
    }

    /// Keeps the wheel open while a sidecar session runs (no idle release).
    pub fn hold(&self) {
        lock(&self.inner).holders += 1;
    }

    /// Ends a [`Wheel::hold`]; the last one lets go of the wheel.
    pub fn unhold(&self) {
        let last = {
            let mut inner = lock(&self.inner);
            inner.holders = inner.holders.saturating_sub(1);
            inner.holders == 0
        };
        if last {
            self.release();
        }
    }

    /// One force sample from `feeder`: opens the wheel first when it is closed (a force waits
    /// [`protocol::HELPER_RETRY_MS`] after a failed open; a direction test tries at once).
    pub fn push(&self, feeder: Feeder, sample: FfbSample) {
        self.push_all(feeder, std::iter::once(sample));
    }

    /// The force of one sidecar advance, its samples oldest first, the last from simulation step `last_step`: with the
    /// playout on, every sample with its step; with it off, the newest only.
    pub fn push_steps(&self, feeder: Feeder, samples: &[f32], last_step: u32) {
        let Some(&newest) = samples.last() else { return };
        if !self.playout.is_on() {
            self.push(feeder, FfbSample::force(newest, 0.0, 0.0));
            return;
        }
        let from = samples.len().saturating_sub(MAX_STEPS_PER_PUSH);
        #[allow(clippy::cast_possible_truncation)]
        let first = last_step.wrapping_sub((samples.len() - 1 - from) as u32);
        self.push_all(feeder, samples[from..].iter().zip(0u32..).map(|(&f, k)| FfbSample::force(f, 0.0, 0.0).at_tick(first.wrapping_add(k))));
    }

    /// One bridge packet's force (−1..1), kerb and ABS levels and its subframes (the physics steps since the last
    /// packet, oldest first): with the playout on and subframes sent, each subframe; otherwise the force.
    pub fn push_packet(&self, feeder: Feeder, force: f32, kerb: f32, abs: f32, subframes: &[f64]) {
        if !self.playout.is_on() || subframes.is_empty() {
            self.push(feeder, FfbSample::force(force, kerb, abs));
            return;
        }
        #[allow(clippy::cast_possible_truncation)]
        self.push_all(feeder, subframes.iter().map(|&f| FfbSample::force(f as f32, kerb, abs)));
    }

    fn push_all(&self, feeder: Feeder, samples: impl Iterator<Item = FfbSample>) {
        let mut samples = samples.peekable();
        let Some(first) = samples.peek().copied() else { return };
        let test = first.flags & FfbSample::FLAG_TEST != 0;
        let now = self.now_ms();
        let mut inner = lock(&self.inner);
        if inner.closed {
            return;
        }
        if test {
            inner.test_until_ms = now + protocol::TEST_HOLD_MS;
        } else if first.flags & FfbSample::FLAG_ZERO == 0 {
            inner.last_force_ms = now;
        }
        if inner.running.is_none() {
            if !protocol::may_start_helper(now, inner.failed_at_ms, test) {
                return;
            }
            self.start(&mut inner, feeder);
        }
        if let Some(r) = inner.running.as_mut() {
            for s in samples {
                r.producer.push(s);
            }
        }
    }

    /// Forget the force now (the loop goes to zero; the wheel stays open).
    pub fn zero(&self) {
        let mut inner = lock(&self.inner);
        if let Some(r) = inner.running.as_mut() {
            r.producer.push(FfbSample { flags: FfbSample::FLAG_ZERO, ..FfbSample::default() });
        }
    }

    fn start(&self, inner: &mut Inner, feeder: Feeder) {
        let (producer, consumer) = ffb_ring(RING_CAPACITY);
        let opened = Arc::new(Mutex::new(None));
        let slot = Arc::clone(&opened);
        let source = self.source.clone();
        let options = OpenOptions { range: inner.range, ..OpenOptions::default() };
        // The backend is made on the loop's own thread: DirectInput's device belongs to the thread that opened it
        let open = move || -> Result<Box<dyn FfbDevice>, BackendError> {
            let device = match &source {
                WheelSource::DryRun(b) => b.open(&DeviceFilter::default(), &options)?,
                WheelSource::Native => match lc_input::backend::native() {
                    Some(b) => b.open(&DeviceFilter::default(), &options)?,
                    None => return Err(BackendError::Unsupported("No force feedback on this platform".to_owned())),
                },
            };
            *lock(&slot) = Some((device.info().clone(), device.range_deg()));
            Ok(device)
        };
        self.playout.reset_stats();
        match Engine::spawn_opening_with(open, consumer, feeder.config(), self.playout.clone()) {
            Ok(handle) => {
                inner.running = Some(Running { handle, producer, opened, active: false });
                let state = WheelState { status: HelperStatus::failed(None, OPENING), ..WheelState::default() };
                self.set_state(inner, state);
            }
            Err(e) => {
                inner.failed_at_ms = Some(self.now_ms());
                (self.log)(&format!("ffb: the force loop can't start: {e}"));
                let state = WheelState { status: HelperStatus::failed(None, &format!("The force loop can't start: {e}")), ..WheelState::default() };
                self.set_state(inner, state);
            }
        }
    }

    /// Reads what the force loop reported and lets go of the wheel once force has stopped. Called every 50 ms or so.
    pub fn poll(&self) {
        let now = self.now_ms();
        let mut inner = lock(&self.inner);
        let Some(r) = inner.running.as_mut() else {
            return;
        };
        let mut ended: Option<(String, bool)> = None;
        let mut opened_now = false;
        for event in r.handle.events() {
            match event {
                EngineEvent::Priority(_) => {
                    r.active = true;
                    opened_now = true;
                }
                EngineEvent::Note(n) => (self.log)(&format!("ffb: {n}")),
                EngineEvent::Shaper(_) => {}
                EngineEvent::OpenFailed(e) | EngineEvent::Lost(e) => ended = Some(error_text(&e)),
                EngineEvent::Panicked => ended = Some(("The force loop stopped".to_owned(), false)),
            }
        }
        if let Some((error, busy)) = ended {
            if let Some(r) = inner.running.take() {
                let _ = r.handle.join();
            }
            inner.failed_at_ms = Some(now);
            (self.log)(&format!("ffb: {error}"));
            self.set_state(&mut inner, WheelState { status: HelperStatus::failed(None, &error), error_busy: busy, ..WheelState::default() });
            return;
        }
        if opened_now {
            let opened = lock(&r.opened).clone();
            let range_deg = opened.as_ref().and_then(|(_, r)| *r);
            let (name, axes) = opened.map_or_else(|| ("wheel".to_owned(), 1), |(i, _)| (i.name, i.axes));
            (self.log)(&format!("ffb: wheel: {name}"));
            self.set_state(&mut inner, WheelState { status: HelperStatus::driving(&name, axes), active: true, error_busy: false, range_deg });
        }
        if inner.holders == 0 && protocol::should_release(now, inner.last_force_ms, inner.test_until_ms) {
            drop(inner);
            (self.log)("ffb: let go of the wheel: no force. It opens again with the next one.");
            self.release();
        }
    }

    /// Zero force, then lets go of the wheel (the loop's writer zeroes and stops the device as it ends).
    pub fn release(&self) {
        let mut inner = lock(&self.inner);
        let Some(mut r) = inner.running.take() else {
            return;
        };
        r.producer.push(FfbSample { flags: FfbSample::FLAG_ZERO, ..FfbSample::default() });
        let _ = r.handle.join();
        self.log_playout();
        self.set_state(&mut inner, WheelState::default());
    }

    /// The playout's counters for the drive just ended, for the owner's A/B (one line, when it played anything).
    fn log_playout(&self) {
        let s = self.playout.stats();
        if s.played > 0 {
            (self.log)(&format!(
                "ffb: 500 Hz playout: {} samples played, {} held ticks, {} dropped; a frame's newest sample {:.1} ms late on average ({:.1} ms at most)",
                s.played, s.held, s.dropped, s.mean_newest_age_ms, s.max_newest_age_ms
            ));
        }
    }

    /// Stops for good: an emergency zero, then the loop ends. Force pushed later is ignored.
    pub fn shutdown(&self) {
        let mut inner = lock(&self.inner);
        inner.closed = true;
        if let Some(r) = inner.running.take() {
            r.handle.stop_handle().emergency_stop();
            let _ = r.handle.join();
        }
        self.set_state(&mut inner, WheelState::default());
    }

    /// Runs [`Wheel::poll`] every 50 ms on the current tokio runtime until the wheel is dropped; every 10 ms while the
    /// wheel opens, so the page learns the rotation set as it opens ([`WheelState::range_deg`]) within a frame or so.
    pub fn spawn_poller(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut wait = POLL_MS;
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
                let Some(w) = weak.upgrade() else { return };
                if lock(&w.inner).closed {
                    return;
                }
                w.poll();
                let opening = lock(&w.inner).running.as_ref().is_some_and(|r| !r.active);
                wait = if opening { POLL_OPENING_MS } else { POLL_MS };
            }
        });
    }
}

impl Drop for Wheel {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// The status text for a failed open or a lost wheel, and whether it is Windows' `ERROR_BUSY`. A busy wheel is
/// worded so the pages read it as busy (`protocol::code_of_status`).
fn error_text(e: &BackendError) -> (String, bool) {
    let mut text = e.to_string();
    let mut busy = false;
    if let BackendError::Busy { code, .. } = e {
        busy = *code == WHEEL_BUSY_HRESULT;
        if !text.contains(WHEEL_BUSY_HR) && !text.contains(OTHER_APP_HAS_WHEEL) {
            text = if busy { format!("{text} ({WHEEL_BUSY_HR})") } else { format!("{text}: {OTHER_APP_HAS_WHEEL}") };
        }
    }
    (text, busy)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lc_input::backend::dry_run::{DryEvent, DryLog};
    use lc_input::protocol::BridgeCode;

    #[test]
    fn busy_is_worded_busy() {
        let (t, busy) = error_text(&BackendError::Busy { code: WHEEL_BUSY_HRESULT, message: "SetCooperativeLevel failed".to_owned() });
        assert!(busy);
        assert_eq!(protocol::code_of_status(&HelperStatus::failed(None, &t)), BridgeCode::Busy);
        let (t, busy) = error_text(&BackendError::Busy { code: 16, message: "EBUSY".to_owned() });
        assert!(!busy);
        assert_eq!(protocol::code_of_status(&HelperStatus::failed(None, &t)), BridgeCode::Busy);
        let s = WheelState { status: HelperStatus::failed(None, &format!("x ({WHEEL_BUSY_HR})")), error_busy: true, ..WheelState::default() };
        let j = s.ffb_status_json();
        assert_eq!((j["suppressWebHid"].as_bool(), j["errorCode"].as_str()), (Some(true), Some(WHEEL_BUSY_HR)));
    }

    #[test]
    fn opens_with_force_and_zeroes_on_release() {
        let backend = Arc::new(DryRunBackend::default());
        let wheel = Wheel::new(WheelSource::DryRun(Arc::clone(&backend)), |_| {});
        // The loop opens the device on its own thread: give a loaded machine time
        let until = Instant::now() + std::time::Duration::from_secs(5);
        while !(wheel.state().active && backend.log().is_some_and(|l| l.forces().iter().any(|f| *f > 0.0))) {
            assert!(Instant::now() < until, "the wheel never drove: {:?}", wheel.state());
            wheel.push(Feeder::Sidecar, FfbSample::force(0.5, 0.0, 0.0));
            std::thread::sleep(std::time::Duration::from_millis(2));
            wheel.poll();
        }
        assert!(wheel.state().active, "{:?}", wheel.state());
        assert_eq!(wheel.state().ffb_status_json()["nativeFfbActive"], true);
        let log = backend.log().unwrap();
        assert!(log.forces().iter().any(|f| *f > 0.0));
        wheel.release();
        assert_eq!(log.events().last(), Some(&DryEvent::StopAndZero));
        assert!(!wheel.state().active);
    }

    /// Pushes `f` until the wheel is open and the device saw a force.
    fn drive(wheel: &Wheel, backend: &DryRunBackend, mut f: impl FnMut()) -> DryLog {
        let until = Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if wheel.state().active {
                if let Some(l) = backend.log().filter(|l| l.forces().iter().any(|f| *f > 0.0)) {
                    return l;
                }
            }
            assert!(Instant::now() < until, "the wheel never drove: {:?}", wheel.state());
            f();
            std::thread::sleep(std::time::Duration::from_millis(2));
            wheel.poll();
        }
    }

    fn last_two(log: &DryLog) -> [DryEvent; 2] {
        let e = log.events();
        assert!(e.len() >= 2, "{e:?}");
        [e[e.len() - 2], e[e.len() - 1]]
    }

    #[test]
    fn sets_the_cars_rotation_while_open_and_puts_the_players_back() {
        let backend = Arc::new(DryRunBackend::default());
        let wheel = Wheel::new(WheelSource::DryRun(Arc::clone(&backend)), |_| {});
        wheel.set_range(Some(RangeRequest { deg: 540, restore_deg: 900 }));
        let log = drive(&wheel, &backend, || wheel.push(Feeder::Sidecar, FfbSample::force(0.5, 0.0, 0.0)));
        assert_eq!(log.events().first(), Some(&DryEvent::Range(540)), "set as it opens: {:?}", log.events());
        assert_eq!(wheel.state().range_deg, Some(540));
        assert_eq!(wheel.state().ffb_status_json()["rangeDeg"], 540);
        // The same rotation again keeps the wheel
        wheel.set_range(Some(RangeRequest { deg: 540, restore_deg: 900 }));
        assert!(wheel.state().active);
        // Another car: let go (zero, the player's back), then open with the new one
        wheel.set_range(Some(RangeRequest { deg: 360, restore_deg: 900 }));
        assert!(!wheel.state().active);
        assert_eq!(last_two(&log), [DryEvent::StopAndZero, DryEvent::Range(900)]);
        let log = drive(&wheel, &backend, || wheel.push(Feeder::Sidecar, FfbSample::force(0.5, 0.0, 0.0)));
        assert_eq!(log.events().first(), Some(&DryEvent::Range(360)));
        // The drive ends: the wheel's own rotation from now on, and the player's back as it lets go
        wheel.set_range(None);
        assert_eq!(last_two(&log), [DryEvent::StopAndZero, DryEvent::Range(900)]);
        let log = drive(&wheel, &backend, || wheel.push(Feeder::Sidecar, FfbSample::force(0.5, 0.0, 0.0)));
        assert!(!log.events().iter().any(|e| matches!(e, DryEvent::Range(_))), "{:?}", log.events());
        assert_eq!(wheel.state().range_deg, None);
        assert!(wheel.state().ffb_status_json().get("rangeDeg").is_none());
        wheel.release();
        assert_eq!(log.events().last(), Some(&DryEvent::StopAndZero));
    }

    #[test]
    fn the_playout_takes_every_step_and_the_plain_loop_the_newest() {
        let backend = Arc::new(DryRunBackend::default());
        let wheel = Wheel::new(WheelSource::DryRun(Arc::clone(&backend)), |_| {});
        // Off: one sample a push, the newest; the playout sees nothing
        let mut step = 0u32;
        let steps: Vec<f32> = (0..8u8).map(|k| 0.1 + 0.05 * f32::from(k)).collect();
        drive(&wheel, &backend, || {
            step += 8;
            wheel.push_steps(Feeder::Sidecar, &steps, step);
        });
        assert_eq!(wheel.playout_stats().pushed, 0);
        wheel.release();
        // On: every step, tagged in order
        wheel.set_playout(true);
        assert!(wheel.playout());
        let mut pushes = 0u64;
        drive(&wheel, &backend, || {
            step += 8;
            pushes += 1;
            wheel.push_steps(Feeder::Sidecar, &steps, step);
        });
        let until = Instant::now() + std::time::Duration::from_secs(5);
        while wheel.playout_stats().pushed < pushes * 8 {
            assert!(Instant::now() < until, "{:?}", wheel.playout_stats());
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        let st = wheel.playout_stats();
        assert!(st.on && st.played > 0 && st.flushed == 0, "{st:?}");
        // More than one advance's worth at once: the newest 64 steps only
        wheel.push_steps(Feeder::Sidecar, &vec![0.2; 300], step + 300);
        let until = Instant::now() + std::time::Duration::from_secs(5);
        while wheel.playout_stats().pushed < pushes * 8 + MAX_STEPS_PER_PUSH as u64 {
            assert!(Instant::now() < until, "{:?}", wheel.playout_stats());
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
        assert_eq!(wheel.playout_stats().pushed, pushes * 8 + MAX_STEPS_PER_PUSH as u64);
        // A bridge packet's subframes, and one without
        let before = wheel.playout_stats().pushed;
        wheel.push_packet(Feeder::Relay, 0.3, 0.0, 0.0, &[0.1, 0.2, 0.3]);
        wheel.push_packet(Feeder::Relay, 0.3, 0.0, 0.0, &[]);
        let until = Instant::now() + std::time::Duration::from_secs(5);
        while wheel.playout_stats().pushed < before + 4 {
            assert!(Instant::now() < until, "{:?}", wheel.playout_stats());
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        wheel.release();
    }
}
