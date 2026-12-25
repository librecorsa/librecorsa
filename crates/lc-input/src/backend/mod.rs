//! Force-feedback backends behind one safe interface: [`FfbBackend`] finds and opens devices, [`FfbDevice`] drives one.
//!
//! - [`dry_run`]: a recorder, on every platform, for tests and `--dry-run`.

pub mod directinput;
pub mod dry_run;
pub mod evdev_ff;
pub mod hid_pid;
pub mod hid_wheels;
pub mod lg4ff;
#[cfg(target_os = "linux")]
pub mod linux;
pub mod logitech_kf;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "windows")]
pub mod windows;

use std::fmt;

use serde::Serialize;

use crate::protocol::BridgeCode;

/// A device a backend can drive.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    /// The product name as the OS gives it
    pub name: String,
    pub vendor_id: u16,
    pub product_id: u16,
    /// Force-feedback axes (1 for a wheel)
    pub axes: u32,
    /// Which backend found it (`"directinput"`, `"evdev"`, `"logitech-kf"`, `"hid-pid"`, `"dry-run"`)
    pub backend: &'static str,
    /// The OS path or instance id, for logs
    pub path: String,
}

/// Which device to open.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DeviceFilter {
    /// A case-insensitive part of the name (the helpers' `--device`)
    pub name_part: Option<String>,
    /// An exact id pair
    pub ids: Option<(u16, u16)>,
}

impl DeviceFilter {
    /// True when `info` passes the filter.
    #[must_use]
    pub fn matches(&self, info: &DeviceInfo) -> bool {
        self.ids.is_none_or(|(v, p)| info.vendor_id == v && info.product_id == p)
            && self.name_part.as_deref().is_none_or(|part| info.name.to_lowercase().contains(&part.to_lowercase()))
    }
}

/// How to open it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OpenOptions {
    /// DirectInput's Cartesian direction on the steering axis: 1, the explicit +X vector (default), or 0
    pub direction: i32,
    /// Turn the wheel's own centring spring off (DirectInput / evdev `FF_AUTOCENTER`); a refusal is a note
    pub disable_autocenter: bool,
    /// Device gain, 0..=10000 (DirectInput `FFGAIN`, evdev `FF_GAIN` scaled)
    pub gain: u32,
    /// A rotation to set while the device is open, where its protocol has a documented command for it
    pub range: Option<RangeRequest>,
}

impl Default for OpenOptions {
    fn default() -> Self {
        Self { direction: 1, disable_autocenter: true, gain: 10_000, range: None }
    }
}

/// The wheel's rotation, lock to lock, while it is open: set at open, and put back on every exit (after the zero).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RangeRequest {
    /// The rotation to set (deg): the car's steering lock
    pub deg: u16,
    /// The rotation to put back (deg): the player's own, unless the wheel says what it was
    pub restore_deg: u16,
}

/// Why a backend could not open or keep driving a device.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BackendError {
    /// No device, or none matching the filter
    NotFound(String),
    /// Another program holds the device (`ERROR_BUSY`, `DIERR_OTHERAPPHASPRIO`, `kIOReturnExclusiveAccess`, `EBUSY`)
    Busy { code: u32, message: String },
    /// The OS refused access (macOS Input Monitoring, Linux udev rule)
    NotPermitted(String),
    /// The device took no constant-force effect
    Refused(String),
    /// The device stopped answering while driven
    Lost(String),
    /// Not on this platform or build
    Unsupported(String),
    /// Anything else
    Other(String),
}

impl BackendError {
    /// The bridge status code the page shows for it.
    #[must_use]
    pub const fn bridge_code(&self) -> BridgeCode {
        match self {
            Self::NotFound(_) => BridgeCode::NoWheel,
            Self::Busy { .. } => BridgeCode::Busy,
            Self::NotPermitted(_) | Self::Unsupported(_) | Self::Other(_) => BridgeCode::Stopped,
            Self::Refused(_) => BridgeCode::Refused,
            Self::Lost(_) => BridgeCode::Lost,
        }
    }
}

impl fmt::Display for BackendError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(m)
            | Self::NotPermitted(m)
            | Self::Refused(m)
            | Self::Lost(m)
            | Self::Unsupported(m)
            | Self::Other(m)
            | Self::Busy { message: m, .. } => f.write_str(m),
        }
    }
}

impl std::error::Error for BackendError {}

/// One open force-feedback device. A single owner writes to it (the force loop's [`crate::force_writer::ForceWriter`]).
pub trait FfbDevice: Send {
    /// Sends a constant force, −1..1 (+ = turn the rim right), already clamped, capped and slew-limited.
    fn write_force(&mut self, force: f32) -> Result<(), BackendError>;
    /// Sets the rev LEDs (bits, lowest LED first); a device without them ignores it.
    fn set_rev_leds(&mut self, leds: u16) -> Result<(), BackendError>;
    /// Neutral force and the effect stopped: called on every exit path.
    fn stop_and_zero(&mut self) -> Result<(), BackendError>;
    /// What it is.
    fn info(&self) -> &DeviceInfo;
    /// The rotation (lock to lock, deg) it set at open from [`OpenOptions::range`], as the wheel took it (clamped to
    /// its range); `None` when it set none: none asked for, or no documented command for this wheel.
    fn range_deg(&self) -> Option<u16> {
        None
    }
    /// Log lines since the last call: how it was opened, a refused optional property, a failed packet (the force loop
    /// forwards them as [`crate::engine::EngineEvent::Note`]).
    fn take_notes(&mut self) -> Vec<String> {
        Vec::new()
    }
}

impl<D: FfbDevice + ?Sized> FfbDevice for Box<D> {
    fn write_force(&mut self, force: f32) -> Result<(), BackendError> {
        (**self).write_force(force)
    }
    fn set_rev_leds(&mut self, leds: u16) -> Result<(), BackendError> {
        (**self).set_rev_leds(leds)
    }
    fn stop_and_zero(&mut self) -> Result<(), BackendError> {
        (**self).stop_and_zero()
    }
    fn info(&self) -> &DeviceInfo {
        (**self).info()
    }
    fn range_deg(&self) -> Option<u16> {
        (**self).range_deg()
    }
    fn take_notes(&mut self) -> Vec<String> {
        (**self).take_notes()
    }
}

/// A way to find and open force-feedback devices.
pub trait FfbBackend {
    /// The devices it can drive now.
    fn enumerate(&self) -> Vec<DeviceInfo>;
    /// Opens the first device passing `filter`.
    fn open(&self, filter: &DeviceFilter, opts: &OpenOptions) -> Result<Box<dyn FfbDevice>, BackendError>;
}

/// This platform's backend: IOKit on macOS, DirectInput on Windows, evdev on Linux; `None` elsewhere.
#[must_use]
pub fn native() -> Option<Box<dyn FfbBackend>> {
    #[cfg(target_os = "macos")]
    return Some(Box::new(macos::MacBackend::default()));
    #[cfg(target_os = "windows")]
    return Some(Box::new(windows::DirectInputBackend::default()));
    #[cfg(target_os = "linux")]
    return Some(Box::new(linux::EvdevBackend));
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    None
}
