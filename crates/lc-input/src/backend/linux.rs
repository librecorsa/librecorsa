//! Linux: one `FF_CONSTANT` effect through evdev, the kernel's own force-feedback interface (hid-pidff for PID bases,
//! hid-lg4ff, hid-tmff2, new-lg4ff and the other wheel drivers behind it). The wheel's `/dev/input/event*` node is
//! opened read-write, `FF_GAIN` set full and `FF_AUTOCENTER` off, and one infinite constant force uploaded and played;
//! each changed level then updates it in place. Rev LEDs go through the LED class files hid-lg4ff creates
//! (`<hid device>::RPM1` … `RPM5`), when they are writable.
//!
//! The numbers and messages are in [`super::evdev_ff`]. The `evdev` crate makes the ioctls, so this file has no
//! `unsafe`. Compile-checked only: not run on a Linux machine with a wheel.

#![forbid(unsafe_code)]

use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

use evdev::{Device, FFEffect, FFEffectCode, FFEffectData, FFEffectKind, FFEnvelope, FFReplay, FFTrigger};

use super::evdev_ff::{self, DIRECTION_X, EBUSY_MESSAGE, REPLAY_INFINITE_MS};
use super::hid_wheels::HidLink;
use super::logitech_kf::{LossTracker, PacketOutcome};
use super::{BackendError, DeviceFilter, DeviceInfo, FfbBackend, FfbDevice, OpenOptions, RangeRequest};
use crate::devices::{FfbProtocolKind, ffb_protocol};
use crate::dualsense::Transport;

const EBUSY: i32 = 16;

fn constant(level: i16) -> FFEffectData {
    FFEffectData {
        direction: DIRECTION_X,
        trigger: FFTrigger::default(),
        replay: FFReplay { length: REPLAY_INFINITE_MS, delay: 0 },
        kind: FFEffectKind::Constant {
            level,
            envelope: FFEnvelope { attack_length: 0, attack_level: 0, fade_length: 0, fade_level: 0 },
        },
    }
}

/// `/dev/input/event*` in number order.
fn event_nodes() -> Vec<PathBuf> {
    let mut v: Vec<(u32, PathBuf)> = fs::read_dir("/dev/input")
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            Some((name.strip_prefix("event")?.parse().ok()?, e.path()))
        })
        .collect();
    v.sort_by_key(|(n, _)| *n);
    v.into_iter().map(|(_, p)| p).collect()
}

/// The node's `class/input/eventN` directory in sysfs.
fn sysfs_of(node: &Path) -> PathBuf {
    Path::new("/sys/class/input").join(node.file_name().unwrap_or_default())
}

fn sysfs_hex(node: &Path, field: &str) -> u16 {
    fs::read_to_string(sysfs_of(node).join("device/id").join(field))
        .ok()
        .and_then(|s| u16::from_str_radix(s.trim(), 16).ok())
        .unwrap_or(0)
}

/// The writable rev LED brightness files (`…::RPM1` … `RPM5`), lowest first; empty for wheels without them.
fn rev_led_files(node: &Path) -> Vec<PathBuf> {
    let dir = sysfs_of(node).join("device/device/leds");
    (1..=5)
        .map_while(|i| {
            fs::read_dir(&dir)
                .ok()?
                .flatten()
                .find(|e| e.file_name().to_string_lossy().ends_with(&format!("::RPM{i}")))
                .map(|e| e.path().join("brightness"))
        })
        .collect()
}

fn info_of(node: &Path, dev: &Device) -> DeviceInfo {
    let id = dev.input_id();
    DeviceInfo {
        name: dev.name().unwrap_or("Force-feedback device").to_owned(),
        vendor_id: id.vendor(),
        product_id: id.product(),
        axes: 1,
        backend: "evdev",
        path: node.display().to_string(),
    }
}

/// A node that could not be opened, with its USB ids from sysfs.
type Denied = (PathBuf, u16, u16);

/// The devices that play a constant force, and the nodes that could not be opened.
fn scan() -> (Vec<(PathBuf, Device)>, Vec<Denied>) {
    let (mut ok, mut denied) = (Vec::new(), Vec::new());
    for node in event_nodes() {
        // Read-write or not at all: evdev's own open falls back to read-only, which lists a wheel it cannot drive
        let opened = fs::OpenOptions::new().read(true).write(true).open(&node).and_then(|f| Device::from_fd(f.into()));
        match opened {
            Ok(dev) => {
                if dev.supported_ff().is_some_and(|ff| ff.contains(FFEffectCode::FF_CONSTANT)) {
                    ok.push((node, dev));
                }
            }
            Err(e) if e.kind() == ErrorKind::PermissionDenied => {
                let (v, p) = (sysfs_hex(&node, "vendor"), sysfs_hex(&node, "product"));
                denied.push((node, v, p));
            }
            Err(_) => {}
        }
    }
    (ok, denied)
}

fn busy_or(e: &io::Error, what: &str, name: &str) -> BackendError {
    if e.raw_os_error() == Some(EBUSY) {
        #[allow(clippy::cast_sign_loss)]
        BackendError::Busy { code: EBUSY as u32, message: EBUSY_MESSAGE.to_owned() }
    } else {
        BackendError::Refused(format!("No device took a force-feedback effect: the {name} refused {what} ({e})"))
    }
}

/// The rotation file hid-lg4ff gives a classic Logitech wheel (`Documentation/ABI/testing/sysfs-driver-hid-logitech-lg4ff`:
/// reads the current rotation, takes a new one within the wheel's range); `None` for any other wheel, whose driver's
/// files this backend doesn't speak for.
fn lg4ff_range_file(node: &Path, info: &DeviceInfo) -> Option<PathBuf> {
    matches!(ffb_protocol(info.vendor_id, info.product_id), FfbProtocolKind::LogitechClassic { .. })
        .then(|| sysfs_of(node).join("device/device/range"))
}

/// Sets `want` through `file`; the rotation set, as the driver reads it back, and the one to put back (the file's own
/// before, else the player's). `None` when the driver didn't take it: the driver ignores a rotation it can't apply.
fn set_range_file(file: &Path, want: RangeRequest, name: &str, notes: &mut Vec<String>) -> Option<(u16, u16)> {
    let read = || fs::read_to_string(file).ok().and_then(|s| s.trim().parse::<u16>().ok());
    let before = read();
    let deg = super::lg4ff::range_deg(want.deg);
    match fs::write(file, format!("{deg}\n")) {
        Ok(()) => {
            let restore = before.unwrap_or_else(|| super::lg4ff::range_deg(want.restore_deg));
            match read() {
                Some(now) if now == deg || before.is_some_and(|b| b != now) => {
                    notes.push(format!("Set the {name} to {now}° of rotation for this car"));
                    Some((now, restore))
                }
                now => {
                    notes.push(format!("The {name}'s driver didn't take {deg}° of rotation (it reads {now:?}); it keeps its own"));
                    // Whatever it did, put the rotation back as it was
                    if now.is_some_and(|n| n != restore) {
                        let _ = fs::write(file, format!("{restore}\n"));
                    }
                    None
                }
            }
        }
        Err(e) => {
            notes.push(format!(
                "Couldn't set the {name}'s rotation ({}: {e}); it keeps its own. A udev rule that lets your user write that file allows it",
                file.display()
            ));
            None
        }
    }
}

/// A wheel driven through evdev.
pub struct EvdevWheel {
    effect: FFEffect,
    _dev: Device,
    leds: Vec<PathBuf>,
    level: Option<i16>,
    lit: Option<u16>,
    loss: LossTracker,
    t0: Instant,
    info: DeviceInfo,
    notes: Vec<String>,
    released: bool,
    /// hid-lg4ff's rotation file, the rotation set and the one to put back
    range: Option<(PathBuf, u16, u16)>,
}

impl EvdevWheel {
    fn open(node: &Path, mut dev: Device, opts: &OpenOptions) -> Result<Self, BackendError> {
        let info = info_of(node, &dev);
        let mut notes = Vec::new();
        if let Err(e) = dev.set_ff_gain(evdev_ff::gain(opts.gain)) {
            notes.push(format!("The wheel refused FF_GAIN ({e}); carrying on"));
        }
        if opts.disable_autocenter {
            if let Err(e) = dev.set_ff_autocenter(0) {
                notes.push(format!(
                    "The wheel refused FF_AUTOCENTER ({e}); carrying on. If the rim pulls to the centre by itself, turn the centring spring off in the wheel's own software"
                ));
            }
        }
        let mut effect = dev.upload_ff_effect(constant(0)).map_err(|e| busy_or(&e, "the constant force", &info.name))?;
        effect.play(1).map_err(|e| busy_or(&e, "playing the constant force", &info.name))?;
        notes.push(format!("Driving {} ({}) through evdev FF_CONSTANT", info.name, info.path));
        let range = opts.range.and_then(|want| {
            let file = lg4ff_range_file(node, &info)?;
            let (deg, restore) = set_range_file(&file, want, &info.name, &mut notes)?;
            Some((file, deg, restore))
        });
        Ok(Self {
            effect,
            _dev: dev,
            leds: rev_led_files(node),
            level: Some(0),
            lit: None,
            loss: LossTracker::default(),
            t0: Instant::now(),
            info,
            notes,
            released: false,
            range,
        })
    }
}

impl FfbDevice for EvdevWheel {
    fn write_force(&mut self, force: f32) -> Result<(), BackendError> {
        let level = evdev_ff::level(f64::from(force));
        if self.released || self.level == Some(level) {
            return Ok(());
        }
        let r = self.effect.update(constant(level));
        let t = self.t0.elapsed().as_secs_f64();
        match (self.loss.record(t, r.is_ok()), r) {
            (_, Ok(())) => self.level = Some(level),
            (PacketOutcome::FirstFailure, Err(e)) => {
                self.level = None;
                self.notes.push(format!("A force update failed ({e})"));
            }
            (PacketOutcome::Lost, Err(e)) => return Err(BackendError::Lost(format!("Lost the wheel (unplugged, switched off or taken; {e})"))),
            (_, Err(_)) => self.level = None,
        }
        Ok(())
    }

    fn set_rev_leds(&mut self, leds: u16) -> Result<(), BackendError> {
        if self.leds.is_empty() || self.released || self.lit == Some(leds) {
            return Ok(());
        }
        self.lit = Some(leds);
        for (i, f) in self.leds.iter().enumerate() {
            if fs::write(f, if leds & (1 << i) != 0 { "1" } else { "0" }).is_err() {
                self.notes.push(format!("The rev LEDs are not writable ({}): add a udev rule for them to light", f.display()));
                self.leds.clear();
                break;
            }
        }
        Ok(())
    }

    fn stop_and_zero(&mut self) -> Result<(), BackendError> {
        if std::mem::replace(&mut self.released, true) {
            return Ok(());
        }
        let _ = self.effect.update(constant(0));
        let _ = self.effect.stop();
        for f in &self.leds {
            let _ = fs::write(f, "0");
        }
        if let Some((file, _, restore)) = &self.range {
            let _ = fs::write(file, format!("{restore}\n"));
        }
        Ok(())
    }

    fn info(&self) -> &DeviceInfo {
        &self.info
    }

    fn range_deg(&self) -> Option<u16> {
        self.range.as_ref().map(|(_, deg, _)| *deg)
    }

    fn take_notes(&mut self) -> Vec<String> {
        std::mem::take(&mut self.notes)
    }
}

impl Drop for EvdevWheel {
    fn drop(&mut self) {
        // The effect is erased when `effect` drops, after this
        let _ = self.stop_and_zero();
    }
}

/// The Linux backend.
#[derive(Clone, Copy, Debug, Default)]
pub struct EvdevBackend;

impl FfbBackend for EvdevBackend {
    fn enumerate(&self) -> Vec<DeviceInfo> {
        scan().0.iter().map(|(n, d)| info_of(n, d)).collect()
    }

    fn open(&self, filter: &DeviceFilter, opts: &OpenOptions) -> Result<Box<dyn FfbDevice>, BackendError> {
        let (found, denied) = scan();
        let mut last = None;
        for (node, dev) in found.into_iter().filter(|(n, d)| filter.matches(&info_of(n, d))) {
            match EvdevWheel::open(&node, dev, opts) {
                Ok(w) => return Ok(Box::new(w)),
                Err(e) => last = Some(e),
            }
        }
        if let Some(e) = last {
            return Err(e);
        }
        // A known wheel the user may not open: say how to allow it
        let known = denied.iter().find(|(_, v, p)| crate::devices::known_device(*v, *p).is_some());
        Err(match known {
            Some((node, v, p)) => BackendError::NotPermitted(evdev_ff::permission_hint(&node.display().to_string(), *v, *p)),
            None => BackendError::NotFound("No force-feedback wheel found (is it switched on and plugged in?)".to_owned()),
        })
    }
}

// ---- Pads over hidraw ----

const EOPNOTSUPP: u32 = 95;

/// A `/dev/hidraw*` node as a [`HidLink`] for output reports (written with the report id first, as hidraw takes them).
/// Feature reports need ioctls this file does not make: they answer `EOPNOTSUPP`.
pub struct HidrawLink {
    file: fs::File,
}

impl HidLink for HidrawLink {
    fn send_output(&mut self, report_id: u8, data: &[u8]) -> Result<(), u32> {
        let mut buf = Vec::with_capacity(data.len() + 1);
        buf.push(report_id);
        buf.extend_from_slice(data);
        #[allow(clippy::cast_sign_loss)]
        self.file.write_all(&buf).map_err(|e| e.raw_os_error().unwrap_or(0) as u32)
    }

    fn send_feature(&mut self, _report_id: u8, _data: &[u8]) -> Result<(), u32> {
        Err(EOPNOTSUPP)
    }

    fn get_feature(&mut self, _report_id: u8, _len: usize) -> Result<Vec<u8>, u32> {
        Err(EOPNOTSUPP)
    }
}

/// `HID_ID=0003:0000054C:00000CE6` and `HID_NAME=…` from a hidraw node's uevent: (bus, vendor, product, name).
fn parse_hid_uevent(text: &str) -> Option<(u16, u16, u16, String)> {
    let mut id = None;
    let mut name = String::new();
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("HID_ID=") {
            let mut parts = v.split(':').map(|p| u32::from_str_radix(p, 16).ok());
            let (bus, vid, pid) = (parts.next()??, parts.next()??, parts.next()??);
            #[allow(clippy::cast_possible_truncation)]
            let ids = (bus as u16, vid as u16, pid as u16);
            id = Some(ids);
        } else if let Some(v) = line.strip_prefix("HID_NAME=") {
            v.clone_into(&mut name);
        }
    }
    id.map(|(b, v, p)| (b, v, p, name))
}

/// Opens the first Sony pad's hidraw node for its output reports, with how it is connected (bus 0x0005 is Bluetooth).
///
/// # Errors
/// [`BackendError::NotFound`] without one, [`BackendError::NotPermitted`] when its node is not writable.
pub fn open_sony_pad() -> Result<(HidrawLink, Transport, DeviceInfo), BackendError> {
    let mut nodes: Vec<PathBuf> = fs::read_dir("/sys/class/hidraw").into_iter().flatten().flatten().map(|e| e.path()).collect();
    nodes.sort();
    for sys in nodes {
        let Some((bus, v, p, name)) = fs::read_to_string(sys.join("device/uevent")).ok().as_deref().and_then(parse_hid_uevent) else { continue };
        if ffb_protocol(v, p) != FfbProtocolKind::SonyPad {
            continue;
        }
        let node = Path::new("/dev").join(sys.file_name().unwrap_or_default());
        let file = fs::OpenOptions::new().write(true).open(&node).map_err(|e| {
            if e.kind() == ErrorKind::PermissionDenied {
                BackendError::NotPermitted(format!(
                    "Opening {} was refused: add a udev rule such as KERNEL==\"hidraw*\", ATTRS{{idVendor}}==\"{v:04x}\", MODE=\"0660\", TAG+=\"uaccess\" for the DualSense",
                    node.display()
                ))
            } else {
                BackendError::Other(format!("Opening {} failed ({e})", node.display()))
            }
        })?;
        let transport = if bus == 0x0005 { Transport::Bluetooth } else { Transport::Usb };
        let info = DeviceInfo { name, vendor_id: v, product_id: p, axes: 0, backend: "dualsense", path: node.display().to_string() };
        return Ok((HidrawLink { file }, transport, info));
    }
    Err(BackendError::NotFound("No DualSense found".to_owned()))
}

#[cfg(test)]
mod tests {
    #[test]
    fn hid_uevent() {
        let text = "DRIVER=playstation\nHID_ID=0005:0000054C:00000CE6\nHID_NAME=DualSense Wireless Controller\nHID_PHYS=aa\n";
        assert_eq!(parse_hid_uevent(text), Some((5, 0x054c, 0x0ce6, "DualSense Wireless Controller".to_owned())));
        assert_eq!(parse_hid_uevent("HID_ID=zz"), None);
    }

    use super::*;

    #[test]
    fn the_range_file_is_set_read_back_and_kept_to_put_back() {
        let dir = std::env::temp_dir().join(format!("lc-input-range-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("range");
        let mut notes = Vec::new();
        fs::write(&file, "900\n").unwrap();
        assert_eq!(set_range_file(&file, RangeRequest { deg: 540, restore_deg: 720 }, "G29", &mut notes), Some((540, 900)));
        assert_eq!(fs::read_to_string(&file).unwrap().trim(), "540");
        // Clamped as the driver does; no rotation read before: the player's to put back
        fs::write(&file, "x\n").unwrap();
        assert_eq!(set_range_file(&file, RangeRequest { deg: 1080, restore_deg: 720 }, "G29", &mut notes), Some((900, 720)));
        // A file that can't be written: nothing set
        assert_eq!(set_range_file(&dir.join("none/range"), RangeRequest { deg: 540, restore_deg: 900 }, "G29", &mut notes), None);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Drives a connected wheel for two seconds: `cargo test -p lc-input -- --ignored real_wheel`.
    #[test]
    #[ignore = "needs a wheel"]
    fn real_wheel() {
        let mut w = EvdevBackend.open(&DeviceFilter::default(), &OpenOptions::default()).expect("a wheel");
        let notes = w.take_notes();
        eprintln!("{:?} {notes:?}", w.info());
        for i in 0..1000 {
            let f = 0.1 * f32::from(u8::from(i / 250 % 2 == 0)) - 0.05;
            w.write_force(f).expect("write");
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        w.stop_and_zero().expect("stop");
    }

    #[test]
    fn constant_effect_is_along_x_and_infinite() {
        let d = constant(-123);
        assert_eq!((d.direction, d.replay.length), (0x4000, 0));
        assert!(matches!(d.kind, FFEffectKind::Constant { level: -123, .. }));
    }
}
