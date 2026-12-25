//! macOS: wheels and pads over IOKit's `IOHIDDevice`, the calls `scripts/ffb-bridge/FfbHelperMac.c` makes. Devices are
//! found with `IOServiceGetMatchingServices`, opened (the RS50's force interface seized when macOS allows, as the helper
//! does; everything else shared), and driven with
//! `IOHIDDeviceSetReport` / `IOHIDDeviceGetReport` on the calling thread (no run loop).
//!
//! This file only moves bytes. What is sent comes from [`super::hid_wheels`] (RS50 / G PRO, classic Logitech, HID PID)
//! and [`crate::dualsense`]; the open rules and messages from [`super::logitech_kf`].
//!
//! The FFI is declared here (a dozen CoreFoundation and IOKit functions, as their headers have them) rather than
//! taken from a bindings crate. Every `unsafe` block is a call into those frameworks on a pointer this file created
//! and still owns.

#![allow(unsafe_code)]

use std::ffi::{CStr, CString, c_char, c_void};
use std::ptr;

use super::hid_pid::PidLayout;
use super::hid_wheels::{HidLink, KfWheel, Lg4ffWheel, PidWheel, lg4ff_output_report};
use super::logitech_kf::{self, K_IO_RETURN_EXCLUSIVE_ACCESS, K_IO_RETURN_NOT_PERMITTED, K_IO_RETURN_NOT_PRIVILEGED};
use super::{BackendError, DeviceFilter, DeviceInfo, FfbBackend, FfbDevice, OpenOptions};
use crate::devices::{FfbProtocolKind, ffb_protocol};
use crate::dualsense::Transport;

// ---- FFI ----

type CFTypeRef = *const c_void;
type CFIndex = isize;
type CFTypeID = usize;
type IOReturn = i32;
type IOOptionBits = u32;
type MachPort = u32;

const K_CF_NUMBER_SINT64_TYPE: CFIndex = 4;
const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_IO_HID_OPTIONS_TYPE_NONE: IOOptionBits = 0;
const K_IO_HID_OPTIONS_TYPE_SEIZE_DEVICE: IOOptionBits = 1;
const K_IO_HID_REPORT_TYPE_OUTPUT: u32 = 1;
const K_IO_HID_REPORT_TYPE_FEATURE: u32 = 2;
const K_IO_RETURN_SUCCESS: IOReturn = 0;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(cf: CFTypeRef);
    fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
    fn CFNumberGetTypeID() -> CFTypeID;
    fn CFStringGetTypeID() -> CFTypeID;
    fn CFDataGetTypeID() -> CFTypeID;
    fn CFArrayGetTypeID() -> CFTypeID;
    fn CFDictionaryGetTypeID() -> CFTypeID;
    fn CFNumberGetValue(number: CFTypeRef, the_type: CFIndex, value_ptr: *mut c_void) -> u8;
    fn CFStringCreateWithCString(alloc: CFTypeRef, c_str: *const c_char, encoding: u32) -> CFTypeRef;
    fn CFStringGetCString(s: CFTypeRef, buffer: *mut c_char, buffer_size: CFIndex, encoding: u32) -> u8;
    fn CFDataGetLength(data: CFTypeRef) -> CFIndex;
    fn CFDataGetBytePtr(data: CFTypeRef) -> *const u8;
    fn CFArrayGetCount(array: CFTypeRef) -> CFIndex;
    fn CFArrayGetValueAtIndex(array: CFTypeRef, idx: CFIndex) -> CFTypeRef;
    fn CFDictionaryGetValue(dict: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
}

#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IOServiceMatching(name: *const c_char) -> CFTypeRef;
    fn IOServiceGetMatchingServices(main_port: MachPort, matching: CFTypeRef, existing: *mut MachPort) -> i32;
    fn IOIteratorNext(iterator: MachPort) -> MachPort;
    fn IOObjectRelease(object: MachPort) -> i32;
    fn IOHIDDeviceCreate(allocator: CFTypeRef, service: MachPort) -> CFTypeRef;
    fn IOHIDDeviceGetProperty(device: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    fn IOHIDDeviceOpen(device: CFTypeRef, options: IOOptionBits) -> IOReturn;
    fn IOHIDDeviceClose(device: CFTypeRef, options: IOOptionBits) -> IOReturn;
    fn IOHIDDeviceSetReport(device: CFTypeRef, report_type: u32, report_id: CFIndex, report: *const u8, length: CFIndex) -> IOReturn;
    fn IOHIDDeviceGetReport(device: CFTypeRef, report_type: u32, report_id: CFIndex, report: *mut u8, length: *mut CFIndex) -> IOReturn;
}

#[allow(clippy::cast_sign_loss)]
const fn code(r: IOReturn) -> u32 {
    r as u32
}

/// A CoreFoundation object this file created (a `Create` or `Copy` result), released on drop.
struct Owned(CFTypeRef);

impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: a +1 reference from a Create call, released once
            unsafe { CFRelease(self.0) };
        }
    }
}

fn cf_string(s: &str) -> Owned {
    let c = CString::new(s).unwrap_or_default();
    // SAFETY: `c` is a valid NUL-terminated string for the call's duration
    Owned(unsafe { CFStringCreateWithCString(ptr::null(), c.as_ptr(), K_CF_STRING_ENCODING_UTF8) })
}

/// A borrowed (Get-rule) CoreFoundation value's number, if it is one.
fn number_of(v: CFTypeRef) -> Option<i64> {
    let mut out = 0i64;
    // SAFETY: `v` is null or a live CF object owned by a device this file holds; the type is checked first
    let ok = !v.is_null()
        && unsafe { CFGetTypeID(v) == CFNumberGetTypeID() }
        && unsafe { CFNumberGetValue(v, K_CF_NUMBER_SINT64_TYPE, (&raw mut out).cast()) } != 0;
    ok.then_some(out)
}

/// An IOHIDDevice this file created, closed (if opened) and released on drop.
struct Device {
    dev: CFTypeRef,
    open_options: Option<IOOptionBits>,
}

// SAFETY: the device is owned by one value at a time and IOHIDDevice's synchronous report calls need no run loop;
// it is moved to the force thread, never shared
unsafe impl Send for Device {}

impl Drop for Device {
    fn drop(&mut self) {
        // SAFETY: `dev` came from IOHIDDeviceCreate and is released once, after closing with the options it was opened with
        unsafe {
            if let Some(opts) = self.open_options {
                IOHIDDeviceClose(self.dev, opts);
            }
            CFRelease(self.dev);
        }
    }
}

impl Device {
    fn property(&self, key: &str) -> CFTypeRef {
        let k = cf_string(key);
        // SAFETY: both are live; the result follows the Get rule (not retained, valid while the device lives)
        unsafe { IOHIDDeviceGetProperty(self.dev, k.0) }
    }

    fn int(&self, key: &str) -> i64 {
        number_of(self.property(key)).unwrap_or(0)
    }

    fn string(&self, key: &str) -> Option<String> {
        let v = self.property(key);
        // SAFETY: type checked before reading; the buffer outlives the call
        if v.is_null() || unsafe { CFGetTypeID(v) != CFStringGetTypeID() } {
            return None;
        }
        let mut buf = [0 as c_char; 256];
        #[allow(clippy::cast_possible_wrap)]
        let ok = unsafe { CFStringGetCString(v, buf.as_mut_ptr(), buf.len() as CFIndex, K_CF_STRING_ENCODING_UTF8) } != 0;
        // SAFETY: CFStringGetCString wrote a NUL-terminated string on success
        ok.then(|| unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned())
    }

    fn data(&self, key: &str) -> Vec<u8> {
        let v = self.property(key);
        // SAFETY: type checked; the bytes are copied while the device (and so the property) is alive
        if v.is_null() || unsafe { CFGetTypeID(v) != CFDataGetTypeID() } {
            return Vec::new();
        }
        let (p, n) = unsafe { (CFDataGetBytePtr(v), CFDataGetLength(v)) };
        if p.is_null() || n <= 0 {
            return Vec::new();
        }
        #[allow(clippy::cast_sign_loss)]
        unsafe { std::slice::from_raw_parts(p, n as usize) }.to_vec()
    }

    /// Whether one of the interface's top-level collections is on `page` (the primary one, or any usage pair).
    fn has_usage_page(&self, page: i64) -> bool {
        if self.int("PrimaryUsagePage") == page {
            return true;
        }
        let pairs = self.property("DeviceUsagePairs");
        // SAFETY: each value is type-checked before use; all are borrowed from the live device
        if pairs.is_null() || unsafe { CFGetTypeID(pairs) != CFArrayGetTypeID() } {
            return false;
        }
        let key = cf_string("DeviceUsagePage");
        (0..unsafe { CFArrayGetCount(pairs) }).any(|i| {
            let pair = unsafe { CFArrayGetValueAtIndex(pairs, i) };
            !pair.is_null()
                && unsafe { CFGetTypeID(pair) == CFDictionaryGetTypeID() }
                && number_of(unsafe { CFDictionaryGetValue(pair, key.0) }) == Some(page)
        })
    }

    /// Opens it, seized first when `seize` (then shared if macOS refuses); the error is the last `IOReturn`. Only the
    /// RS50's force interface is seized, as the helper does: it carries no input, and a second writer would make the
    /// motor alternate between two targets. A wheel's or pad's joystick interface stays shared, so the game keeps
    /// reading its axes and buttons.
    fn open(&mut self, seize: bool) -> Result<bool, u32> {
        let tries: &[IOOptionBits] =
            if seize { &[K_IO_HID_OPTIONS_TYPE_SEIZE_DEVICE, K_IO_HID_OPTIONS_TYPE_NONE] } else { &[K_IO_HID_OPTIONS_TYPE_NONE] };
        let mut last = 0;
        for &opts in tries {
            // SAFETY: a live device, not yet open
            let r = unsafe { IOHIDDeviceOpen(self.dev, opts) };
            if r == K_IO_RETURN_SUCCESS {
                self.open_options = Some(opts);
                return Ok(opts == K_IO_HID_OPTIONS_TYPE_SEIZE_DEVICE);
            }
            last = code(r);
        }
        Err(last)
    }
}

/// Every HID interface macOS lists, in registry order.
fn hid_devices() -> Vec<Device> {
    let name = CString::new("IOHIDDevice").unwrap_or_default();
    let mut out = Vec::new();
    // SAFETY: IOServiceMatching's dictionary is consumed by IOServiceGetMatchingServices; each service is released
    // after IOHIDDeviceCreate retains what it needs, and the iterator is released at the end
    unsafe {
        let matching = IOServiceMatching(name.as_ptr());
        if matching.is_null() {
            return out;
        }
        let mut it: MachPort = 0;
        if IOServiceGetMatchingServices(0, matching, &raw mut it) != 0 {
            return out;
        }
        loop {
            let svc = IOIteratorNext(it);
            if svc == 0 {
                break;
            }
            let dev = IOHIDDeviceCreate(ptr::null(), svc);
            IOObjectRelease(svc);
            if !dev.is_null() {
                out.push(Device { dev, open_options: None });
            }
        }
        IOObjectRelease(it);
    }
    out
}

// ---- The link ----

/// One opened interface as a [`HidLink`]. Reports with an id go out with the id as their first byte, as macOS takes
/// them (and as the RS50 helper sends its report 1).
pub struct MacHidLink {
    dev: Device,
}

impl HidLink for MacHidLink {
    fn send_output(&mut self, report_id: u8, data: &[u8]) -> Result<(), u32> {
        self.set(K_IO_HID_REPORT_TYPE_OUTPUT, report_id, data)
    }

    fn send_feature(&mut self, report_id: u8, data: &[u8]) -> Result<(), u32> {
        self.set(K_IO_HID_REPORT_TYPE_FEATURE, report_id, data)
    }

    fn get_feature(&mut self, report_id: u8, len: usize) -> Result<Vec<u8>, u32> {
        let skip = usize::from(report_id != 0);
        let mut buf = vec![0u8; len + skip];
        if skip == 1 {
            buf[0] = report_id;
        }
        #[allow(clippy::cast_possible_wrap)]
        let mut n = buf.len() as CFIndex;
        // SAFETY: `buf` is writable for `n` bytes; macOS writes at most that and reports the count
        let r = unsafe {
            IOHIDDeviceGetReport(self.dev.dev, K_IO_HID_REPORT_TYPE_FEATURE, CFIndex::from(report_id), buf.as_mut_ptr(), &raw mut n)
        };
        if r != K_IO_RETURN_SUCCESS {
            return Err(code(r));
        }
        #[allow(clippy::cast_sign_loss)]
        buf.truncate((n.max(0) as usize).min(buf.len()));
        let mut data = buf.split_off(skip.min(buf.len()));
        data.resize(len, 0);
        Ok(data)
    }
}

impl MacHidLink {
    fn set(&mut self, kind: u32, report_id: u8, data: &[u8]) -> Result<(), u32> {
        let mut buf = Vec::with_capacity(data.len() + 1);
        if report_id != 0 {
            buf.push(report_id);
        }
        buf.extend_from_slice(data);
        #[allow(clippy::cast_possible_wrap)]
        // SAFETY: `buf` is readable for its length for the call's duration
        let r = unsafe { IOHIDDeviceSetReport(self.dev.dev, kind, CFIndex::from(report_id), buf.as_ptr(), buf.len() as CFIndex) };
        if r == K_IO_RETURN_SUCCESS { Ok(()) } else { Err(code(r)) }
    }
}

// ---- The backend ----

/// How a found interface would be driven.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    /// RS50 / G PRO force interface; its place in the helper's model order
    Kf(usize),
    Lg4ff { report: (u8, usize), rev_leds: bool },
    Pid,
}

struct Found {
    dev: Device,
    info: DeviceInfo,
    kind: Kind,
    descriptor: Vec<u8>,
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn classify(dev: Device) -> Option<Found> {
    let (vid, pid) = (dev.int("VendorID") as u16, dev.int("ProductID") as u16);
    let descriptor = dev.data("ReportDescriptor");
    let kind = match ffb_protocol(vid, pid) {
        FfbProtocolKind::LogitechKf => {
            let order = logitech_kf::MODELS.iter().position(|m| m.product_id == pid)?;
            let max_out = usize::try_from(dev.int("MaxOutputReportSize")).unwrap_or(0);
            let on_page = dev.has_usage_page(i64::from(logitech_kf::FORCE_USAGE_PAGE));
            (vid == logitech_kf::VENDOR_ID && on_page && max_out >= logitech_kf::REPORT_LEN).then_some(Kind::Kf(order))?
        }
        FfbProtocolKind::LogitechClassic { rev_leds } => {
            (dev.int("PrimaryUsagePage") == 1).then(|| lg4ff_output_report(&descriptor)).flatten().map(|report| Kind::Lg4ff { report, rev_leds })?
        }
        // Bases listed as HID PID and unlisted devices, when their descriptor has a PID constant force
        FfbProtocolKind::HidPid => PidLayout::from_descriptor(&descriptor).map(|_| Kind::Pid)?,
        _ => return None,
    };
    let name = dev.string("Product").unwrap_or_else(|| format!("HID device {vid:04x}:{pid:04x}"));
    let name = match kind {
        Kind::Kf(i) => logitech_kf::MODELS[i].name.to_owned(),
        _ => name,
    };
    let backend = match kind {
        Kind::Kf(_) => "logitech-kf",
        Kind::Lg4ff { .. } => "lg4ff",
        Kind::Pid => "hid-pid",
    };
    let path = format!("IOService location 0x{:08x}", dev.int("LocationID"));
    Some(Found { dev, info: DeviceInfo { name, vendor_id: vid, product_id: pid, axes: 1, backend, path }, kind, descriptor })
}

/// Wheels in the order they are tried: RS50 / G PRO models in the helper's order, then the rest as listed.
fn found_wheels() -> Vec<Found> {
    let mut v: Vec<Found> = hid_devices().into_iter().filter_map(classify).collect();
    v.sort_by_key(|f| match f.kind {
        Kind::Kf(i) => i,
        _ => usize::MAX,
    });
    v
}

/// The macOS backend. `rate_hz` and `max` only feed the RS50 log line (the force loop sets both).
#[derive(Clone, Copy, Debug)]
pub struct MacBackend {
    pub rate_hz: u32,
    pub max: f64,
}

impl Default for MacBackend {
    fn default() -> Self {
        Self { rate_hz: 500, max: 1.0 }
    }
}

impl FfbBackend for MacBackend {
    fn enumerate(&self) -> Vec<DeviceInfo> {
        found_wheels().into_iter().map(|f| f.info).collect()
    }

    fn open(&self, filter: &DeviceFilter, opts: &OpenOptions) -> Result<Box<dyn FfbDevice>, BackendError> {
        let (mut found, mut busy, mut last_err) = (false, false, 0u32);
        for mut f in found_wheels().into_iter().filter(|f| filter.matches(&f.info)) {
            found = true;
            let exclusive = match f.dev.open(matches!(f.kind, Kind::Kf(_))) {
                Ok(x) => x,
                Err(e) => {
                    busy |= e == K_IO_RETURN_EXCLUSIVE_ACCESS;
                    last_err = e;
                    continue;
                }
            };
            let link = MacHidLink { dev: f.dev };
            return match f.kind {
                Kind::Kf(_) => KfWheel::open(link, f.info, exclusive, self.rate_hz, self.max).map(|w| Box::new(w) as Box<dyn FfbDevice>),
                Kind::Lg4ff { report, rev_leds } => {
                    Lg4ffWheel::open(link, f.info, report, rev_leds).map(|w| Box::new(w.with_range(opts.range)) as Box<dyn FfbDevice>)
                }
                Kind::Pid => match PidLayout::from_descriptor(&f.descriptor) {
                    Some(layout) => PidWheel::open(link, f.info, layout).map(|w| Box::new(w) as Box<dyn FfbDevice>),
                    None => Err(BackendError::Refused(format!("The {} reports no constant force", f.info.name))),
                },
            };
        }
        let message = logitech_kf::open_failure_message(found, busy, last_err);
        Err(if !found {
            BackendError::NotFound(message)
        } else if busy {
            BackendError::Busy { code: last_err, message }
        } else if last_err == K_IO_RETURN_NOT_PERMITTED || last_err == K_IO_RETURN_NOT_PRIVILEGED {
            BackendError::NotPermitted(message)
        } else {
            BackendError::Other(message)
        })
    }
}

/// Opens the first Sony pad (DualSense, DualSense Edge) for its output reports, with how it is connected.
///
/// # Errors
/// [`BackendError::NotFound`] without one; the open errors as for wheels.
pub fn open_sony_pad() -> Result<(MacHidLink, Transport, DeviceInfo), BackendError> {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let pad = hid_devices().into_iter().find(|d| {
        matches!(ffb_protocol(d.int("VendorID") as u16, d.int("ProductID") as u16), FfbProtocolKind::SonyPad)
            && d.int("PrimaryUsagePage") == 1
    });
    let Some(mut dev) = pad else { return Err(BackendError::NotFound("No DualSense found".to_owned())) };
    let transport = if dev.string("Transport").is_some_and(|t| t.eq_ignore_ascii_case("bluetooth")) { Transport::Bluetooth } else { Transport::Usb };
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let info = DeviceInfo {
        name: dev.string("Product").unwrap_or_else(|| "DualSense".to_owned()),
        vendor_id: dev.int("VendorID") as u16,
        product_id: dev.int("ProductID") as u16,
        axes: 0,
        backend: "dualsense",
        path: format!("IOService location 0x{:08x}", dev.int("LocationID")),
    };
    dev.open(false).map_err(|e| {
        if e == K_IO_RETURN_EXCLUSIVE_ACCESS {
            BackendError::Busy { code: e, message: format!("Another program has the DualSense (IOReturn 0x{e:08x})") }
        } else {
            BackendError::Other(format!("Opening the DualSense failed (IOReturn 0x{e:08x})"))
        }
    })?;
    Ok((MacHidLink { dev }, transport, info))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lists HID interfaces without opening any (safe on any Mac, with or without a wheel).
    #[test]
    fn enumerates_without_opening() {
        let all = hid_devices();
        for d in &all {
            eprintln!(
                "{:04x}:{:04x} page {:#x} {:?} descriptor {} bytes",
                d.int("VendorID"),
                d.int("ProductID"),
                d.int("PrimaryUsagePage"),
                d.string("Product"),
                d.data("ReportDescriptor").len()
            );
        }
        let wheels = MacBackend::default().enumerate();
        eprintln!("{} HID interfaces, {} wheels: {wheels:?}", all.len(), wheels.len());
        assert!(wheels.len() <= all.len());
    }

    /// Drives a connected wheel for two seconds: `cargo test -p lc-input -- --ignored real_wheel`.
    #[test]
    #[ignore = "needs a wheel"]
    fn real_wheel() {
        let mut w = MacBackend::default().open(&DeviceFilter::default(), &OpenOptions::default()).expect("a wheel");
        let notes = w.take_notes();
        eprintln!("{:?} {notes:?}", w.info());
        for i in 0..1000 {
            let f = 0.1 * f32::from(u8::from(i / 250 % 2 == 0)) - 0.05;
            w.write_force(f).expect("write");
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        w.stop_and_zero().expect("stop");
    }
}
