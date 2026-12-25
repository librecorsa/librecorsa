//! Wheels driven by raw HID reports, over any [`HidLink`]: the RS50 / G PRO force interface ([`KfWheel`]), the classic
//! Logitech wheels ([`Lg4ffWheel`]) and USB HID PID wheels ([`PidWheel`]). The OS backends only move bytes (IOKit on
//! macOS); everything sent is decided here, and tested with a fake link on any machine.

#![forbid(unsafe_code)]

use std::time::{Duration, Instant};

use super::hid_pid::{self, PidLayout, PidSession, PidTransport};
use crate::dualsense::{
    self, CommonBlockOptions, DS_FIRMWARE_FEATURE_REPORT_ID, DualSenseOutput, OutputReport, TriggerEffect, Transport,
};
use super::logitech_kf::{self, KfEncoder, LossTracker, PacketOutcome};
use super::{BackendError, DeviceInfo, FfbDevice, RangeRequest, lg4ff};

/// One HID connection. Report ids are passed apart from the data, which never carries the id byte; an OS error is
/// its code (an `IOReturn` on macOS).
pub trait HidLink: Send {
    fn send_output(&mut self, report_id: u8, data: &[u8]) -> Result<(), u32>;
    fn send_feature(&mut self, report_id: u8, data: &[u8]) -> Result<(), u32>;
    /// A feature report's data, without the id byte.
    fn get_feature(&mut self, report_id: u8, len: usize) -> Result<Vec<u8>, u32>;
    fn sleep_ms(&mut self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms));
    }
}

/// Failing writes for [`logitech_kf::LOST_AFTER_S`] lose a wheel (the macOS helper's rule, used for every HID wheel).
fn track(loss: &mut LossTracker, t0: Instant, r: Result<(), u32>, notes: &mut Vec<String>) -> Result<(), BackendError> {
    let t = t0.elapsed().as_secs_f64();
    match (loss.record(t, r.is_ok()), r) {
        (PacketOutcome::FirstFailure, Err(code)) => {
            notes.push(format!("A force packet failed (IOReturn 0x{code:08x})"));
            Ok(())
        }
        (PacketOutcome::Lost, Err(code)) => Err(BackendError::Lost(logitech_kf::lost_message(code))),
        _ => Ok(()),
    }
}

// ---- RS50 / G PRO ----

/// The RS50 / G PRO on its force interface, as `FfbHelperMac.c` drives it: a neutral first packet (refused → no
/// wheel), then one stream packet per write, and the release sequence on stop.
pub struct KfWheel<L: HidLink> {
    link: L,
    enc: KfEncoder,
    loss: LossTracker,
    t0: Instant,
    info: DeviceInfo,
    notes: Vec<String>,
    released: bool,
}

impl<L: HidLink> KfWheel<L> {
    /// Sends the first (neutral) packet; `exclusive` says whether the interface was seized, for the log line.
    ///
    /// # Errors
    /// [`BackendError::Refused`] when the base refuses it.
    pub fn open(mut link: L, info: DeviceInfo, exclusive: bool, rate_hz: u32, max: f64) -> Result<Self, BackendError> {
        let mut enc = KfEncoder::default();
        let first = enc.packet(logitech_kf::CMD_STREAM, logitech_kf::FORCE_NEUTRAL);
        link.send_output(logitech_kf::REPORT_ID, &first[1..])
            .map_err(|code| BackendError::Refused(logitech_kf::refused_message(&info.name, code)))?;
        let notes = vec![format!(
            "Driving the {} on its force interface (usage page 0xFFFD, {}), {rate_hz} Hz, max {:.0}% of the strength set on the base",
            info.name,
            if exclusive { "exclusive" } else { "shared" },
            max * 100.0
        )];
        Ok(Self { link, enc, loss: LossTracker::default(), t0: Instant::now(), info, notes, released: false })
    }

    fn send(&mut self, packet: &[u8; logitech_kf::REPORT_LEN]) -> Result<(), u32> {
        self.link.send_output(logitech_kf::REPORT_ID, &packet[1..])
    }
}

impl<L: HidLink> FfbDevice for KfWheel<L> {
    fn write_force(&mut self, force: f32) -> Result<(), BackendError> {
        if self.released {
            return Ok(());
        }
        let p = self.enc.stream(f64::from(force));
        let r = self.send(&p);
        track(&mut self.loss, self.t0, r, &mut self.notes)
    }

    fn set_rev_leds(&mut self, _leds: u16) -> Result<(), BackendError> {
        Ok(())
    }

    fn stop_and_zero(&mut self) -> Result<(), BackendError> {
        if std::mem::replace(&mut self.released, true) {
            return Ok(());
        }
        let packets = self.enc.release();
        let n = packets.len();
        for (i, p) in packets.iter().enumerate() {
            let _ = self.send(p);
            if i < logitech_kf::RELEASE_NEUTRAL_PACKETS && i + 1 < n {
                self.link.sleep_ms(1);
            }
        }
        Ok(())
    }

    fn info(&self) -> &DeviceInfo {
        &self.info
    }

    fn take_notes(&mut self) -> Vec<String> {
        std::mem::take(&mut self.notes)
    }
}

impl<L: HidLink> Drop for KfWheel<L> {
    fn drop(&mut self) {
        let _ = self.stop_and_zero();
    }
}

// ---- Classic Logitech ----

/// The output report lg4ff writes: the first one of at least 7 bytes in the interface's descriptor, `(id, bytes)`.
#[must_use]
pub fn lg4ff_output_report(descriptor: &[u8]) -> Option<(u8, usize)> {
    hid_pid::parse_descriptor(descriptor).output.iter().find_map(|r| {
        let bits: u32 = r.items.iter().map(|i| i.report_size * i.report_count).sum();
        (bits >= 7 * 8).then(|| (r.report_id, bits.div_ceil(8) as usize))
    })
}

/// A classic Logitech wheel (G25, G27, DFGT, G29, G923 for PlayStation): centring spring off at open, a constant
/// force level per change, rev LEDs, the rotation when asked ([`Lg4ffWheel::with_range`]), and on stop force off,
/// LEDs off, the spring back on and the player's rotation back.
pub struct Lg4ffWheel<L: HidLink> {
    link: L,
    report_id: u8,
    bytes: usize,
    rev_leds: bool,
    level: Option<u8>,
    leds: Option<u16>,
    loss: LossTracker,
    t0: Instant,
    info: DeviceInfo,
    notes: Vec<String>,
    released: bool,
    /// The rotation set (deg) and the one to put back
    range: Option<(u16, u16)>,
}

impl<L: HidLink> Lg4ffWheel<L> {
    /// Turns the centring spring off.
    ///
    /// # Errors
    /// [`BackendError::Refused`] when the wheel refuses it.
    pub fn open(link: L, info: DeviceInfo, (report_id, bytes): (u8, usize), rev_leds: bool) -> Result<Self, BackendError> {
        let mut w = Self {
            link,
            report_id,
            bytes,
            rev_leds,
            level: None,
            leds: None,
            loss: LossTracker::default(),
            t0: Instant::now(),
            info,
            notes: Vec::new(),
            released: false,
            range: None,
        };
        for c in lg4ff::autocenter(0) {
            w.send(&c).map_err(|code| {
                BackendError::Refused(format!("No device took a force-feedback effect: the {} refused the centring spring command (0x{code:08x})", w.info.name))
            })?;
        }
        Ok(w)
    }

    /// Sets the rotation `range` asks for (`lg4ff_set_range_g25`, clamped to 40..900°) until the wheel is let go of;
    /// a refused command is a note, and the wheel keeps its own.
    #[must_use]
    pub fn with_range(mut self, range: Option<RangeRequest>) -> Self {
        if let Some(r) = range {
            let deg = lg4ff::range_deg(r.deg);
            match self.send(&lg4ff::range(deg)) {
                Ok(()) => {
                    self.range = Some((deg, lg4ff::range_deg(r.restore_deg)));
                    self.notes.push(format!("Set the {} to {deg}° of rotation for this car", self.info.name));
                }
                Err(code) => self.notes.push(format!("The {} refused the rotation command (0x{code:08x}); it keeps its own", self.info.name)),
            }
        }
        self
    }

    fn send(&mut self, cmd: &lg4ff::Command) -> Result<(), u32> {
        let mut data = vec![0u8; self.bytes];
        let n = cmd.len().min(data.len());
        data[..n].copy_from_slice(&cmd[..n]);
        self.link.send_output(self.report_id, &data)
    }
}

impl<L: HidLink> FfbDevice for Lg4ffWheel<L> {
    fn write_force(&mut self, force: f32) -> Result<(), BackendError> {
        let level = lg4ff::level_for_force(f64::from(force));
        if self.released || self.level == Some(level) {
            return Ok(());
        }
        let r = self.send(&lg4ff::constant_force(level));
        if r.is_ok() {
            self.level = Some(level);
        }
        track(&mut self.loss, self.t0, r, &mut self.notes)
    }

    fn set_rev_leds(&mut self, leds: u16) -> Result<(), BackendError> {
        let leds = leds & 0x1f;
        if !self.rev_leds || self.released || self.leds == Some(leds) {
            return Ok(());
        }
        if self.send(&lg4ff::leds(leds)).is_ok() {
            self.leds = Some(leds);
        }
        Ok(())
    }

    fn stop_and_zero(&mut self) -> Result<(), BackendError> {
        if std::mem::replace(&mut self.released, true) {
            return Ok(());
        }
        let _ = self.send(&lg4ff::constant_force(0x80));
        if self.rev_leds {
            let _ = self.send(&lg4ff::leds(0));
        }
        for c in lg4ff::autocenter(0xffff) {
            let _ = self.send(&c);
        }
        if let Some((_, restore)) = self.range {
            let _ = self.send(&lg4ff::range(restore));
        }
        Ok(())
    }

    fn info(&self) -> &DeviceInfo {
        &self.info
    }

    fn range_deg(&self) -> Option<u16> {
        self.range.map(|(deg, _)| deg)
    }

    fn take_notes(&mut self) -> Vec<String> {
        std::mem::take(&mut self.notes)
    }
}

impl<L: HidLink> Drop for Lg4ffWheel<L> {
    fn drop(&mut self) {
        let _ = self.stop_and_zero();
    }
}

// ---- HID PID ----

struct PidLink<'a, L: HidLink>(&'a mut L);

impl<L: HidLink> PidTransport for PidLink<'_, L> {
    fn send_output(&mut self, report_id: u8, data: &[u8]) -> Result<(), String> {
        self.0.send_output(report_id, data).map_err(|c| format!("Output report {report_id} failed (0x{c:08x})"))
    }
    fn send_feature(&mut self, report_id: u8, data: &[u8]) -> Result<(), String> {
        self.0.send_feature(report_id, data).map_err(|c| format!("Feature report {report_id} failed (0x{c:08x})"))
    }
    fn get_feature(&mut self, report_id: u8, len: usize) -> Result<Vec<u8>, String> {
        self.0.get_feature(report_id, len).map_err(|c| format!("Reading feature report {report_id} failed (0x{c:08x})"))
    }
    fn sleep_ms(&mut self, ms: u64) {
        self.0.sleep_ms(ms);
    }
}

/// A USB HID PID wheel with the generic profile: one constant force, its magnitude sent on change.
pub struct PidWheel<L: HidLink> {
    link: L,
    session: PidSession,
    last: Option<Vec<u8>>,
    loss: LossTracker,
    t0: Instant,
    info: DeviceInfo,
    notes: Vec<String>,
    released: bool,
}

impl<L: HidLink> PidWheel<L> {
    /// Runs the PID connect sequence.
    ///
    /// # Errors
    /// [`BackendError::Refused`] with the step that failed.
    pub fn open(mut link: L, info: DeviceInfo, layout: PidLayout) -> Result<Self, BackendError> {
        let session = hid_pid::setup(&mut PidLink(&mut link), layout)
            .map_err(|e| BackendError::Refused(format!("No device took a force-feedback effect: the {} ({e})", info.name)))?;
        Ok(Self { link, session, last: None, loss: LossTracker::default(), t0: Instant::now(), info, notes: Vec::new(), released: false })
    }
}

impl<L: HidLink> FfbDevice for PidWheel<L> {
    fn write_force(&mut self, force: f32) -> Result<(), BackendError> {
        if self.released {
            return Ok(());
        }
        let (id, data) = self.session.force_report(f64::from(force));
        if self.last.as_deref() == Some(&data[..]) {
            return Ok(());
        }
        let r = self.link.send_output(id, &data);
        if r.is_ok() {
            self.last = Some(data);
        }
        track(&mut self.loss, self.t0, r, &mut self.notes)
    }

    fn set_rev_leds(&mut self, _leds: u16) -> Result<(), BackendError> {
        Ok(())
    }

    fn stop_and_zero(&mut self) -> Result<(), BackendError> {
        if std::mem::replace(&mut self.released, true) {
            return Ok(());
        }
        hid_pid::teardown(&mut PidLink(&mut self.link), &self.session);
        Ok(())
    }

    fn info(&self) -> &DeviceInfo {
        &self.info
    }

    fn take_notes(&mut self) -> Vec<String> {
        std::mem::take(&mut self.notes)
    }
}

impl<L: HidLink> Drop for PidWheel<L> {
    fn drop(&mut self) {
        let _ = self.stop_and_zero();
    }
}

// ---- DualSense ----

/// Feature report 0x20's data length (without the id byte)
const DS_FIRMWARE_FEATURE_BYTES: usize = 63;

/// A DualSense's output reports (adaptive triggers, rumble, lights) over a [`HidLink`]: the common block of
/// [`crate::dualsense`], in the USB report 0x02 or the sealed Bluetooth report 0x31 with its running sequence.
pub struct DualSensePad<L: HidLink> {
    link: L,
    transport: Transport,
    seq: u8,
    options: CommonBlockOptions,
    info: DeviceInfo,
    released: bool,
}

impl<L: HidLink> DualSensePad<L> {
    /// Reads the firmware feature report (when the link can) to pick the rumble emulation, as the browser does.
    pub fn open(mut link: L, transport: Transport, info: DeviceInfo) -> Self {
        let version = link.get_feature(DS_FIRMWARE_FEATURE_REPORT_ID, DS_FIRMWARE_FEATURE_BYTES).ok().and_then(|r| dualsense::parse_feature_version(&r));
        let options = CommonBlockOptions {
            vibration_v2: dualsense::uses_vibration_v2(info.product_id, version),
            lightbar_setup: true,
            bt_haptics_init: false,
        };
        Self { link, transport, seq: 0, options, info, released: false }
    }

    /// The report for `out`, advancing the Bluetooth sequence.
    pub fn report(&mut self, out: &DualSenseOutput) -> OutputReport {
        let common = dualsense::build_common_block(out, &self.options);
        self.options.lightbar_setup = false;
        let r = dualsense::build_output_report(&common, self.transport, self.seq, None);
        self.seq = (self.seq + 1) & 0x0f;
        r
    }

    /// Sends `out`.
    ///
    /// # Errors
    /// [`BackendError::Lost`] when the pad refuses the report.
    pub fn send(&mut self, out: &DualSenseOutput) -> Result<(), BackendError> {
        let r = self.report(out);
        self.link
            .send_output(r.report_id, &r.data)
            .map_err(|code| BackendError::Lost(format!("Lost the {} (0x{code:08x})", self.info.name)))
    }

    /// Triggers free and rumble off, once (also on drop).
    pub fn release(&mut self) {
        if !std::mem::replace(&mut self.released, true) {
            let off = DualSenseOutput {
                rumble: Some((0.0, 0.0)),
                right_trigger: Some(TriggerEffect::Off),
                left_trigger: Some(TriggerEffect::Off),
                ..DualSenseOutput::default()
            };
            let _ = self.send(&off);
        }
    }

    #[must_use]
    pub const fn info(&self) -> &DeviceInfo {
        &self.info
    }
}

impl<L: HidLink> Drop for DualSensePad<L> {
    fn drop(&mut self) {
        self.release();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Debug, PartialEq, Eq)]
    enum Sent {
        Out(u8, Vec<u8>),
        Feature(u8, Vec<u8>),
        Sleep(u64),
    }

    #[derive(Clone, Default)]
    struct Fake {
        log: Arc<Mutex<Vec<Sent>>>,
        fail: Arc<Mutex<Option<u32>>>,
    }

    impl Fake {
        fn sent(&self) -> Vec<Sent> {
            std::mem::take(&mut *self.log.lock().unwrap())
        }
        fn fail(&self, code: Option<u32>) {
            *self.fail.lock().unwrap() = code;
        }
        fn result(&self) -> Result<(), u32> {
            self.fail.lock().unwrap().map_or(Ok(()), Err)
        }
    }

    impl HidLink for Fake {
        fn send_output(&mut self, id: u8, data: &[u8]) -> Result<(), u32> {
            self.result()?;
            self.log.lock().unwrap().push(Sent::Out(id, data.to_vec()));
            Ok(())
        }
        fn send_feature(&mut self, id: u8, data: &[u8]) -> Result<(), u32> {
            self.result()?;
            self.log.lock().unwrap().push(Sent::Feature(id, data.to_vec()));
            Ok(())
        }
        fn get_feature(&mut self, _id: u8, len: usize) -> Result<Vec<u8>, u32> {
            self.result()?;
            Ok(vec![0; len])
        }
        fn sleep_ms(&mut self, ms: u64) {
            self.log.lock().unwrap().push(Sent::Sleep(ms));
        }
    }

    fn info(name: &str) -> DeviceInfo {
        DeviceInfo { name: name.into(), vendor_id: 0x046d, product_id: 0xc276, axes: 1, backend: "logitech-kf", path: String::new() }
    }

    fn out(s: &Sent) -> Option<&[u8]> {
        if let Sent::Out(_, d) = s { Some(d) } else { None }
    }

    #[test]
    fn kf_wheel_runs_the_helpers_session() {
        let link = Fake::default();
        let mut w = KfWheel::open(link.clone(), info("Logitech RS50"), true, 500, 0.25).unwrap();
        assert_eq!(
            w.take_notes(),
            ["Driving the Logitech RS50 on its force interface (usage page 0xFFFD, exclusive), 500 Hz, max 25% of the strength set on the base"]
        );
        let first = link.sent();
        assert_eq!(first.len(), 1);
        let Sent::Out(1, d) = &first[0] else { panic!("{first:?}") };
        assert_eq!(d.len(), 63, "64-byte report, id byte apart");
        assert_eq!(d[3..9], [0x01, 0x01, 0x00, 0x80, 0x00, 0x80]);
        w.write_force(0.25).unwrap();
        let s = link.sent();
        assert_eq!(out(&s[0]).unwrap()[3..9], [0x01, 0x02, 0x00, 0xa0, 0x00, 0xa0]);
        // Failures: first logged, then lost after 0.25 s
        link.fail(Some(0xe000_02d8));
        w.write_force(0.1).unwrap();
        assert_eq!(w.take_notes(), ["A force packet failed (IOReturn 0xe00002d8)"]);
        w.t0 -= Duration::from_millis(300);
        assert!(matches!(w.write_force(0.1), Err(BackendError::Lost(m)) if m.contains("0xe00002d8")));
        link.fail(None);
        w.stop_and_zero().unwrap();
        let rel = link.sent();
        let outs: Vec<&[u8]> = rel.iter().filter_map(out).collect();
        assert_eq!(outs.len(), 22);
        assert!(outs[..20].iter().all(|d| d[3] == 0x01 && d[5..9] == [0x00, 0x80, 0x00, 0x80]));
        assert_eq!((outs[20][3], outs[21][3]), (logitech_kf::CMD_STOP, logitech_kf::CMD_START));
        assert_eq!(rel.iter().filter(|s| **s == Sent::Sleep(1)).count(), 20);
        drop(w);
        assert!(link.sent().is_empty(), "released once");
    }

    #[test]
    fn kf_refused_first_packet() {
        let link = Fake::default();
        link.fail(Some(0xe000_02c5));
        let e = KfWheel::open(link, info("Logitech RS50"), false, 1000, 0.25).err().unwrap();
        assert_eq!(
            e.to_string(),
            "No device took a force-feedback effect: the Logitech RS50 refused the first force packet (IOReturn 0xe00002c5)"
        );
    }

    #[test]
    fn lg4ff_wheel_sends_changes_and_restores() {
        let link = Fake::default();
        let mut w = Lg4ffWheel::open(link.clone(), info("G29"), (0, 7), true).unwrap();
        assert_eq!(link.sent(), [Sent::Out(0, lg4ff::autocenter(0)[0].to_vec())]);
        w.write_force(0.0).unwrap();
        w.write_force(0.0).unwrap();
        w.write_force(-1.0).unwrap();
        w.set_rev_leds(0b11).unwrap();
        w.set_rev_leds(0b11).unwrap();
        assert_eq!(
            link.sent(),
            [
                Sent::Out(0, lg4ff::constant_force(0x80).to_vec()),
                Sent::Out(0, lg4ff::constant_force(0xff).to_vec()),
                Sent::Out(0, lg4ff::leds(0b11).to_vec()),
            ]
        );
        drop(w);
        let mut want = vec![Sent::Out(0, lg4ff::constant_force(0x80).to_vec()), Sent::Out(0, lg4ff::leds(0).to_vec())];
        want.extend(lg4ff::autocenter(0xffff).iter().map(|c| Sent::Out(0, c.to_vec())));
        assert_eq!(link.sent(), want);
    }

    #[test]
    fn lg4ff_wheel_sets_the_cars_rotation_and_puts_the_players_back() {
        let link = Fake::default();
        let range = Some(RangeRequest { deg: 1080, restore_deg: 540 });
        let mut w = Lg4ffWheel::open(link.clone(), info("G29"), (0, 7), false).unwrap().with_range(range);
        assert_eq!(w.range_deg(), Some(900), "clamped to what the wheel takes");
        assert_eq!(link.sent(), [Sent::Out(0, lg4ff::autocenter(0)[0].to_vec()), Sent::Out(0, lg4ff::range(900).to_vec())]);
        w.write_force(0.5).unwrap();
        link.sent();
        drop(w);
        // The zero first, then the spring, then the player's rotation
        let mut want = vec![Sent::Out(0, lg4ff::constant_force(0x80).to_vec())];
        want.extend(lg4ff::autocenter(0xffff).iter().map(|c| Sent::Out(0, c.to_vec())));
        want.push(Sent::Out(0, lg4ff::range(540).to_vec()));
        assert_eq!(link.sent(), want);
        // No rotation asked: none sent, none put back
        let link = Fake::default();
        let w = Lg4ffWheel::open(link.clone(), info("G29"), (0, 7), false).unwrap().with_range(None);
        assert_eq!(w.range_deg(), None);
        drop(w);
        assert!(!link.sent().iter().any(|s| matches!(s, Sent::Out(_, d) if d[..2] == [0xf8, 0x81])));
        // A refused command leaves the wheel's own
        let link = Fake::default();
        let w = Lg4ffWheel::open(link.clone(), info("G29"), (0, 7), false).unwrap();
        link.fail(Some(0xe000_02c0));
        let mut w = w.with_range(range);
        assert_eq!(w.range_deg(), None);
        assert!(w.take_notes()[0].contains("refused the rotation command"));
    }

    #[test]
    fn lg4ff_report_from_descriptor() {
        // Generic Desktop, report 0: 8 × 7 output bits; then report 1 of 63 bytes later
        let desc = [0x05, 0x01, 0x09, 0x04, 0xa1, 0x01, 0x75, 0x08, 0x95, 0x07, 0x91, 0x02, 0xc0];
        assert_eq!(lg4ff_output_report(&desc), Some((0, 7)));
        assert_eq!(lg4ff_output_report(&desc[..6]), None);
    }

    #[test]
    fn pid_wheel_sets_up_sends_changes_and_tears_down() {
        // A minimal PID wheel: Set Constant Force (id 5: block index, magnitude ±10000) and Effect Operation (id 10:
        // block index, operation selector start/solo/stop, loop count)
        #[rustfmt::skip]
        let desc = [
            0x05, 0x0f, 0x09, 0x92, 0xa1, 0x02,
              0x85, 0x05, 0x09, 0x22, 0x15, 0x01, 0x25, 0x28, 0x75, 0x08, 0x95, 0x01, 0x91, 0x02,
              0x09, 0x70, 0x16, 0xf0, 0xd8, 0x26, 0x10, 0x27, 0x75, 0x10, 0x95, 0x01, 0x91, 0x02,
            0xc0,
            0x09, 0x77, 0xa1, 0x02,
              0x85, 0x0a, 0x09, 0x22, 0x15, 0x01, 0x25, 0x28, 0x75, 0x08, 0x95, 0x01, 0x91, 0x02,
              0x09, 0x78, 0xa1, 0x02, 0x09, 0x79, 0x09, 0x7a, 0x09, 0x7b, 0x15, 0x01, 0x25, 0x03, 0x75, 0x08, 0x95, 0x01, 0x91, 0x00, 0xc0,
              0x09, 0x7c, 0x15, 0x00, 0x26, 0xff, 0x00, 0x75, 0x08, 0x95, 0x01, 0x91, 0x02,
            0xc0,
        ];
        let layout = PidLayout::from_descriptor(&desc).expect("layout");
        let link = Fake::default();
        let mut w = PidWheel::open(link.clone(), info("PID base"), layout).unwrap();
        let setup = link.sent();
        // zero force (block 1), then start
        assert_eq!(setup, [Sent::Out(5, vec![1, 0, 0]), Sent::Out(10, vec![1, 1, 255])]);
        w.write_force(1.0).unwrap();
        w.write_force(1.0).unwrap();
        assert_eq!(link.sent(), [Sent::Out(5, vec![1, 0xf0, 0xd8])], "+ = right goes out as −10000, once");
        drop(w);
        assert_eq!(link.sent(), [Sent::Out(5, vec![1, 0, 0]), Sent::Out(10, vec![1, 3, 0])]);
    }

    #[test]
    fn dualsense_pad_sends_sealed_reports_and_frees_the_triggers() {
        let link = Fake::default();
        let pad_info = DeviceInfo { name: "DualSense".into(), vendor_id: 0x054c, product_id: 0x0ce6, axes: 0, backend: "dualsense", path: String::new() };
        let mut pad = DualSensePad::open(link.clone(), Transport::Bluetooth, pad_info.clone());
        let out = DualSenseOutput { right_trigger: Some(TriggerEffect::Feedback { position: 0.3, strength: 6.0 }), ..DualSenseOutput::default() };
        pad.send(&out).unwrap();
        pad.send(&out).unwrap();
        let sent = link.sent();
        let mut opts = CommonBlockOptions { vibration_v2: true, lightbar_setup: true, bt_haptics_init: false };
        let first = dualsense::build_output_report(&dualsense::build_common_block(&out, &opts), Transport::Bluetooth, 0, None);
        opts.lightbar_setup = false;
        let second = dualsense::build_output_report(&dualsense::build_common_block(&out, &opts), Transport::Bluetooth, 1, None);
        assert_eq!(sent, [Sent::Out(0x31, first.data), Sent::Out(0x31, second.data)]);
        drop(pad);
        let off = link.sent();
        assert_eq!(off.len(), 1, "triggers freed once on drop");
        // USB: report 0x02, no sequence
        let mut usb = DualSensePad::open(link.clone(), Transport::Usb, pad_info);
        usb.send(&DualSenseOutput::default()).unwrap();
        assert!(matches!(link.sent().first(), Some(Sent::Out(0x02, d)) if d.len() == dualsense::DS_USB_OUTPUT_BYTES));
    }
}
