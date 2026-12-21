//! What the page needs to say about the wheel, in menus as well as on track: which force-feedback wheel is plugged
//! in, whether native force feedback drives it, and whether another program has it (`GET /__launcher/wheel`,
//! [`crate::api`]).
//!
//! [`Wheel`] only knows a device while it has it open, from the first force of a drive until force stops. So while it
//! is closed, the platform's backend lists the force-feedback devices every [`ENUMERATE_EVERY`], on a blocking thread
//! and never while the force loop runs: a wheel plugged in or out in the menus is seen too. A wheel lost while
//! driving comes from the force loop itself.
//!
//! Each change gets a new `version`, so the page can wait for the next one (a long poll).

use std::sync::Arc;
use std::time::Duration;

use lc_input::protocol::{BridgeCode, code_of_status};
use serde::Serialize;
use tokio::sync::watch;

use crate::wheel::{Wheel, WheelState};

/// How often the devices are listed while the wheel is closed.
pub const ENUMERATE_EVERY: Duration = Duration::from_secs(3);
/// The longest a page's call waits for a change.
pub const MAX_WAIT: Duration = Duration::from_secs(20);

/// Lists the force-feedback devices' names now (blocking).
pub type Enumerate = Arc<dyn Fn() -> Vec<String> + Send + Sync>;

/// What the page reads.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WheelView {
    /// Bumped at each change
    pub version: u64,
    /// The force-feedback wheel plugged in, by name, as far as the launcher knows
    pub device: Option<String>,
    /// Native force feedback drives it now
    pub active: bool,
    /// Another program has its force feedback (the last open said so)
    pub busy: bool,
    /// The force loop's word for what the wheel does (`driving`, `waiting`, `lost`, `busy` …)
    pub code: BridgeCode,
    /// The launcher is quitting
    pub closing: bool,
    /// The rotation set on the wheel for the car (deg, lock to lock), while native force feedback drives it
    pub range_deg: Option<u16>,
}

impl WheelView {
    /// The same view without its version, to tell a change.
    fn same(&self, other: &Self) -> bool {
        Self { version: 0, ..self.clone() } == Self { version: 0, ..other.clone() }
    }
}

impl Default for WheelView {
    fn default() -> Self {
        Self { version: 0, device: None, active: false, busy: false, code: BridgeCode::Waiting, closing: false, range_deg: None }
    }
}

/// The view after the force loop's state changed: a drive names the device, a lost wheel is no longer there, and a
/// wheel let go of (no force) stays known until the next listing says otherwise. A wheel being opened again keeps
/// what the last try found (another program has it), so a drive retrying a busy wheel says so once.
#[must_use]
pub fn apply_state(prev: &WheelView, st: &WheelState) -> WheelView {
    let code = code_of_status(&st.status);
    let busy = if code == BridgeCode::Opening { prev.busy } else { st.error_busy || code == BridgeCode::Busy };
    let mut next = WheelView { active: st.active, busy, code, range_deg: st.range_deg.filter(|_| st.active), ..prev.clone() };
    if st.active {
        next.device = st.status.device.clone().filter(|d| !d.is_empty()).or_else(|| prev.device.clone());
    } else if code == BridgeCode::Lost {
        next.device = None;
    }
    next
}

/// The view after a listing found `names` (only made while the force loop is closed).
#[must_use]
pub fn apply_listing(prev: &WheelView, names: &[String]) -> WheelView {
    let device = match &prev.device {
        // The same wheel still there keeps its name, whichever order the list is in
        Some(d) if names.contains(d) => Some(d.clone()),
        _ => names.first().cloned(),
    };
    WheelView { device, ..prev.clone() }
}

/// Whether the backend may be asked for its devices now: not while the force loop runs on one.
fn may_list(st: &WheelState) -> bool {
    !st.active && code_of_status(&st.status) != BridgeCode::Opening && !(st.status.ok)
}

/// The view's keeper.
#[derive(Debug)]
pub struct WheelWatch {
    tx: watch::Sender<WheelView>,
}

impl WheelWatch {
    /// Watches `wheel`, listing devices with `enumerate` (none: only the force loop's word) every `every`; runs on the
    /// current tokio runtime until the wheel is dropped or [`WheelWatch::close`].
    #[must_use]
    pub fn start(wheel: &Arc<Wheel>, enumerate: Option<Enumerate>, every: Duration) -> Arc<Self> {
        let first = apply_state(&WheelView::default(), &wheel.state());
        let (tx, _) = watch::channel(WheelView { version: 1, ..first });
        let me = Arc::new(Self { tx });
        let weak = Arc::downgrade(&me);
        let mut states = wheel.subscribe();
        let wheel = Arc::downgrade(wheel);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(every);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tokio::select! {
                    changed = states.changed() => {
                        if changed.is_err() {
                            return;
                        }
                        let st = states.borrow_and_update().clone();
                        let Some(me) = weak.upgrade() else { return };
                        me.update(|v| apply_state(v, &st));
                    }
                    _ = tick.tick() => {
                        let (Some(list), Some(w), Some(me)) = (enumerate.clone(), wheel.upgrade(), weak.upgrade()) else {
                            if weak.strong_count() == 0 { return } else { continue }
                        };
                        if me.tx.borrow().closing || !may_list(&w.state()) {
                            continue;
                        }
                        drop(w);
                        let Ok(names) = tokio::task::spawn_blocking(move || list()).await else { continue };
                        me.update(|v| apply_listing(v, &names));
                    }
                }
            }
        });
        me
    }

    fn update(&self, f: impl FnOnce(&WheelView) -> WheelView) {
        self.tx.send_if_modified(|cur| {
            let next = f(cur);
            if cur.closing || cur.same(&next) {
                return false;
            }
            *cur = WheelView { version: cur.version + 1, ..next };
            true
        });
    }

    /// The view now.
    #[must_use]
    pub fn view(&self) -> WheelView {
        self.tx.borrow().clone()
    }

    /// The view once its version isn't `after` (at once when it already isn't), or as it is after `wait` (at most
    /// [`MAX_WAIT`]).
    pub async fn view_after(&self, after: u64, wait: Duration) -> WheelView {
        let mut rx = self.tx.subscribe();
        let _ = tokio::time::timeout(wait.min(MAX_WAIT), rx.wait_for(|v| v.version != after)).await;
        self.view()
    }

    /// The launcher quits: every page's wait ends now, and nothing changes after.
    pub fn close(&self) {
        self.tx.send_modify(|v| {
            v.version += 1;
            v.closing = true;
        });
    }
}

/// The backend's listing for this platform (the dry run's own device for `--dry-run-ffb`).
#[must_use]
pub fn enumerator(source: &crate::wheel::WheelSource) -> Enumerate {
    use lc_input::backend::FfbBackend as _;
    match source {
        crate::wheel::WheelSource::DryRun(b) => {
            let b = Arc::clone(b);
            Arc::new(move || wheels_first(b.enumerate()))
        }
        // The backend is made on the listing's own thread each time (DirectInput's objects belong to their thread)
        crate::wheel::WheelSource::Native => Arc::new(|| lc_input::backend::native().map(|b| wheels_first(b.enumerate())).unwrap_or_default()),
    }
}

/// The devices' names, the wheel bases the game knows first (as the force loop opens a wheel before another
/// force-feedback device), the rest in the order listed.
#[must_use]
pub fn wheels_first(devices: Vec<lc_input::backend::DeviceInfo>) -> Vec<String> {
    let base = |d: &lc_input::backend::DeviceInfo| lc_input::devices::known_device(d.vendor_id, d.product_id).is_some_and(|k| k.kind == lc_input::devices::DeviceKind::Base);
    let (mut wheels, others): (Vec<_>, Vec<_>) = devices.into_iter().partition(base);
    wheels.extend(others);
    wheels.into_iter().map(|d| d.name).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use lc_input::protocol::HelperStatus;

    fn st(status: HelperStatus, active: bool, busy: bool) -> WheelState {
        WheelState { status, active, error_busy: busy, range_deg: None }
    }

    #[test]
    fn the_rotation_set_is_a_change_while_driving_only() {
        let driving = |range_deg| WheelState { range_deg, ..st(HelperStatus::driving("Logitech G29", 1), true, false) };
        let plain = apply_state(&WheelView::default(), &driving(None));
        let set = apply_state(&plain, &driving(Some(540)));
        assert_eq!(set.range_deg, Some(540));
        assert!(!set.same(&plain), "a new rotation is a new version");
        assert!(!apply_state(&set, &driving(Some(360))).same(&set));
        // Not driving: none, whatever the state says
        let released = apply_state(&set, &WheelState { range_deg: Some(540), ..WheelState::default() });
        assert_eq!(released.range_deg, None);
    }

    #[test]
    fn drives_name_the_wheel_and_a_release_keeps_it() {
        let v0 = WheelView::default();
        let driving = apply_state(&v0, &st(HelperStatus::driving("Fanatec CSL DD", 1), true, false));
        assert_eq!((driving.device.as_deref(), driving.active, driving.code), (Some("Fanatec CSL DD"), true, BridgeCode::Driving));
        // Let go of after the drive: still plugged in
        let released = apply_state(&driving, &WheelState::default());
        assert_eq!((released.device.as_deref(), released.active, released.busy), (Some("Fanatec CSL DD"), false, false));
        // Lost while driving: gone
        let lost = apply_state(&driving, &st(HelperStatus::failed(None, "Lost the wheel (unplugged)"), false, false));
        assert_eq!((lost.device, lost.code), (None, BridgeCode::Lost));
        // Another program has it, and a drive retrying it keeps saying so (no flip at each try)
        let busy = apply_state(&released, &st(HelperStatus::failed(None, "x (0x800700AA)"), false, true));
        assert!(busy.busy && !busy.active);
        let retrying = apply_state(&busy, &st(HelperStatus::failed(None, crate::wheel::OPENING), false, false));
        assert!(retrying.busy && retrying.same(&WheelView { code: BridgeCode::Opening, ..busy.clone() }));
        let again = apply_state(&retrying, &st(HelperStatus::failed(None, "x (0x800700AA)"), false, true));
        assert!(again.busy && again.same(&busy));
        // Let go of: no longer busy
        assert!(!apply_state(&again, &WheelState::default()).busy);
    }

    #[test]
    fn known_wheel_bases_come_first() {
        let d = |name: &str, vendor_id: u16, product_id: u16| lc_input::backend::DeviceInfo {
            name: name.to_owned(),
            vendor_id,
            product_id,
            axes: 1,
            backend: "dry-run",
            path: String::new(),
        };
        let base = lc_input::devices::KNOWN_DEVICES.iter().find(|k| k.kind == lc_input::devices::DeviceKind::Base).expect("a known base");
        let names = wheels_first(vec![d("Some joystick", 1, 2), d("The base", base.vendor_id, base.product_id), d("Another", 3, 4)]);
        assert_eq!(names, ["The base", "Some joystick", "Another"]);
    }

    #[test]
    fn listings_see_plugs() {
        let v = WheelView { device: Some("A".to_owned()), ..WheelView::default() };
        assert_eq!(apply_listing(&v, &["B".to_owned(), "A".to_owned()]).device.as_deref(), Some("A"));
        assert_eq!(apply_listing(&v, &["B".to_owned()]).device.as_deref(), Some("B"));
        assert_eq!(apply_listing(&v, &[]).device, None);
        assert!(may_list(&WheelState::default()));
        assert!(!may_list(&st(HelperStatus::driving("A", 1), true, false)));
        assert!(!may_list(&st(HelperStatus::failed(None, crate::wheel::OPENING), false, false)));
        assert!(may_list(&st(HelperStatus::failed(None, "No force-feedback wheel found"), false, false)));
    }

    #[tokio::test]
    async fn plugs_bump_the_version_and_waits_end() {
        let wheel = Wheel::new(crate::wheel::WheelSource::DryRun(Arc::default()), |_| {});
        let names = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let n = Arc::clone(&names);
        let watch = WheelWatch::start(&wheel, Some(Arc::new(move || n.lock().unwrap().clone())), Duration::from_millis(20));
        let v1 = watch.view();
        assert_eq!((v1.version, v1.device.clone()), (1, None));
        // Nothing changes: the wait runs out
        let same = watch.view_after(v1.version, Duration::from_millis(80)).await;
        assert_eq!(same.version, v1.version);
        names.lock().unwrap().push("Moza R9".to_owned());
        let plugged = watch.view_after(v1.version, Duration::from_secs(5)).await;
        assert_eq!((plugged.version, plugged.device.as_deref()), (2, Some("Moza R9")));
        names.lock().unwrap().clear();
        let unplugged = watch.view_after(plugged.version, Duration::from_secs(5)).await;
        assert_eq!((unplugged.version, unplugged.device), (3, None));
        // Quitting ends a wait at once
        let w = Arc::clone(&watch);
        let waiting = tokio::spawn(async move { w.view_after(3, Duration::from_secs(10)).await });
        tokio::time::sleep(Duration::from_millis(30)).await;
        watch.close();
        let last = tokio::time::timeout(Duration::from_secs(2), waiting).await.unwrap().unwrap();
        assert!(last.closing && last.version == 4);
    }
}
