//! The one owner of the wheel. The native sidecar (`/sim`) and the legacy relay (port 18500) both drive force through
//! here: the force ring is single-producer and the device single-writer, so neither opens a device of its own.
//!
//! The wheel opens with the first force (or direction test) and is let go of when the force stops: after
//! [`lc_input::protocol::HELPER_IDLE_MS`] without force while only the relay feeds it, at once when a sidecar session
//! ends or asks to stop. Every way out ([`Wheel::release`], [`Wheel::shutdown`], `Drop`) leaves it at zero force:
//! the force loop's writer zeroes and stops the device when it ends.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use lc_input::backend::dry_run::DryRunBackend;
use lc_input::backend::{BackendError, DeviceFilter, DeviceInfo, FfbBackend, FfbDevice, OpenOptions};
use lc_input::engine::{Engine, EngineConfig, EngineEvent, EngineHandle};
use lc_input::protocol::{self, HelperStatus, OTHER_APP_HAS_WHEEL, WHEEL_BUSY_HR, WHEEL_BUSY_HRESULT};
use lc_input::ring::{FfbProducer, FfbSample, ffb_ring};
use tokio::sync::watch;

/// Samples the ring holds (the loop keeps the newest each 2 ms tick).
const RING_CAPACITY: usize = 1024;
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

struct Running {
    handle: EngineHandle,
    producer: FfbProducer,
    opened: Arc<Mutex<Option<DeviceInfo>>>,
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
}

/// The wheel's owner.
pub struct Wheel {
    source: WheelSource,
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
            epoch: Instant::now(),
            inner: Mutex::new(Inner { running: None, failed_at_ms: None, last_force_ms: 0, test_until_ms: 0, holders: 0, closed: false, state: state.clone() }),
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
        let test = sample.flags & FfbSample::FLAG_TEST != 0;
        let now = self.now_ms();
        let mut inner = lock(&self.inner);
        if inner.closed {
            return;
        }
        if test {
            inner.test_until_ms = now + protocol::TEST_HOLD_MS;
        } else if sample.flags & FfbSample::FLAG_ZERO == 0 {
            inner.last_force_ms = now;
        }
        if inner.running.is_none() {
            if !protocol::may_start_helper(now, inner.failed_at_ms, test) {
                return;
            }
            self.start(&mut inner, feeder);
        }
        if let Some(r) = inner.running.as_mut() {
            r.producer.push(sample);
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
        // The backend is made on the loop's own thread: DirectInput's device belongs to the thread that opened it
        let open = move || -> Result<Box<dyn FfbDevice>, BackendError> {
            let device = match &source {
                WheelSource::DryRun(b) => b.open(&DeviceFilter::default(), &OpenOptions::default())?,
                WheelSource::Native => match lc_input::backend::native() {
                    Some(b) => b.open(&DeviceFilter::default(), &OpenOptions::default())?,
                    None => return Err(BackendError::Unsupported("No force feedback on this platform".to_owned())),
                },
            };
            *lock(&slot) = Some(device.info().clone());
            Ok(device)
        };
        match Engine::spawn_opening(open, consumer, feeder.config()) {
            Ok(handle) => {
                inner.running = Some(Running { handle, producer, opened, active: false });
                let state = WheelState { status: HelperStatus::failed(None, OPENING), active: false, error_busy: false };
                self.set_state(inner, state);
            }
            Err(e) => {
                inner.failed_at_ms = Some(self.now_ms());
                (self.log)(&format!("ffb: the force loop can't start: {e}"));
                let state = WheelState { status: HelperStatus::failed(None, &format!("The force loop can't start: {e}")), active: false, error_busy: false };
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
            self.set_state(&mut inner, WheelState { status: HelperStatus::failed(None, &error), active: false, error_busy: busy });
            return;
        }
        if opened_now {
            let info = lock(&r.opened).clone();
            let (name, axes) = info.map_or_else(|| ("wheel".to_owned(), 1), |i| (i.name, i.axes));
            (self.log)(&format!("ffb: wheel: {name}"));
            self.set_state(&mut inner, WheelState { status: HelperStatus::driving(&name, axes), active: true, error_busy: false });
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
        self.set_state(&mut inner, WheelState::default());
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

    /// Runs [`Wheel::poll`] every 50 ms on the current tokio runtime until the wheel is dropped.
    pub fn spawn_poller(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(std::time::Duration::from_millis(50));
            loop {
                tick.tick().await;
                let Some(w) = weak.upgrade() else { return };
                if lock(&w.inner).closed {
                    return;
                }
                w.poll();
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
    use lc_input::backend::dry_run::DryEvent;
    use lc_input::protocol::BridgeCode;

    #[test]
    fn busy_is_worded_busy() {
        let (t, busy) = error_text(&BackendError::Busy { code: WHEEL_BUSY_HRESULT, message: "SetCooperativeLevel failed".to_owned() });
        assert!(busy);
        assert_eq!(protocol::code_of_status(&HelperStatus::failed(None, &t)), BridgeCode::Busy);
        let (t, busy) = error_text(&BackendError::Busy { code: 16, message: "EBUSY".to_owned() });
        assert!(!busy);
        assert_eq!(protocol::code_of_status(&HelperStatus::failed(None, &t)), BridgeCode::Busy);
        let s = WheelState { status: HelperStatus::failed(None, &format!("x ({WHEEL_BUSY_HR})")), active: false, error_busy: true };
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
}
