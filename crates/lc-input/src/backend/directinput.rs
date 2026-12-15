//! The DirectInput rules of the Windows helper (`scripts/ffb-bridge/FfbHelper.cs`, after Microsoft's FFConst sample and
//! SDL's DirectInput haptics), as pure functions for `backend::windows` and its tests on any machine.
//!
//! One constant force on the steering axis (X when it is a force-feedback actuator), Cartesian with object offsets,
//! infinite, full gain, no trigger button, direction `+X` (1) by default: MOZA's driver puts no force on the wheel
//! for the sample's direction 0. A DirectInput direction is where a force comes from, so + magnitude along +X pushes
//! the rim left: the game's force (+ = right) goes out negated.

#![forbid(unsafe_code)]

use crate::protocol::{BridgeCode, WHEEL_BUSY_HRESULT};

pub const DISCL_EXCLUSIVE: u32 = 0x1;
pub const DISCL_BACKGROUND: u32 = 0x8;
pub const DIEFF_OBJECTOFFSETS: u32 = 0x2;
pub const DIEFF_CARTESIAN: u32 = 0x10;
pub const DIEP_TYPESPECIFICPARAMS: u32 = 0x100;
pub const DIEB_NOTRIGGER: u32 = 0xffff_ffff;
pub const INFINITE: u32 = 0xffff_ffff;
pub const DISFFC_RESET: u32 = 0x1;
pub const DISFFC_SETACTUATORSON: u32 = 0x10;
pub const DIPROP_FFGAIN: usize = 7;
pub const DIPROP_AUTOCENTER: usize = 9;
pub const DIPROPAUTOCENTER_OFF: u32 = 0;
pub const DI_FFNOMINALMAX: i32 = 10_000;
pub const DI8DEVTYPE_DRIVING: u32 = 0x16;
pub const DIDFT_AXIS: u32 = 0x3;
pub const DIDOI_FFACTUATOR: u32 = 0x1;
/// `DIJOFS_X`: the X axis's offset in `c_dfDIJoystick`
pub const DIJOFS_X: u32 = 0;
pub const DIERR_OTHERAPPHASPRIO: u32 = 0x8007_0005;
/// `GUID_ConstantForce` {13541C20-8E33-11D0-9AD0-00A0C9A06E35}
pub const GUID_CONSTANT_FORCE: (u32, u16, u16, [u8; 8]) = (0x1354_1c20, 0x8e33, 0x11d0, [0x9a, 0xd0, 0x00, 0xa0, 0xc9, 0xa0, 0x6e, 0x35]);
/// Re-acquire attempts after a lost wheel, this far apart (ms)
pub const RETRY_MS: u64 = 500;

/// The `DICONSTANTFORCE` magnitude for the game's shaped force (+ = right): `Math.Round(−force · 10000)`, halves to even as C# rounds.
#[must_use]
pub fn magnitude(force: f64) -> i32 {
    let f = if force.is_finite() { force.clamp(-1.0, 1.0) } else { 0.0 };
    #[allow(clippy::cast_possible_truncation)]
    let m = (-f * f64::from(DI_FFNOMINALMAX)).round_ties_even() as i32;
    m
}

/// `--direction 0|1`: anything but 0 is 1, as the helper reads it.
#[must_use]
pub const fn direction_arg(v: i64) -> i32 {
    if v == 0 { 0 } else { 1 }
}

/// The steering axis among the force-feedback actuator offsets: X when it is one, else the first.
#[must_use]
pub fn pick_steering_axis(ff_axes: &[u32]) -> Option<u32> {
    if ff_axes.contains(&DIJOFS_X) { Some(DIJOFS_X) } else { ff_axes.first().copied() }
}

/// A force-feedback device as enumeration finds it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candidate {
    pub name: String,
    pub product: String,
    pub dev_type: u32,
}

impl Candidate {
    /// A driving device (`DI8DEVTYPE_DRIVING` in the low byte).
    #[must_use]
    pub const fn is_wheel(&self) -> bool {
        self.dev_type & 0xff == DI8DEVTYPE_DRIVING
    }
}

/// The devices to try, in order: those matching `filter` (a case-insensitive part of the instance or product name),
/// wheels first, then enumeration order. Returns indices into `all`.
#[must_use]
pub fn candidates(all: &[Candidate], filter: Option<&str>) -> Vec<usize> {
    let f = filter.map(str::to_lowercase);
    let mut v: Vec<usize> = (0..all.len())
        .filter(|&i| f.as_deref().is_none_or(|f| all[i].name.to_lowercase().contains(f) || all[i].product.to_lowercase().contains(f)))
        .collect();
    v.sort_by_key(|&i| (!all[i].is_wheel(), i));
    v
}

/// What an `HRESULT` from opening or driving means for the page.
#[must_use]
pub const fn bridge_code_for_hresult(hr: u32) -> Option<BridgeCode> {
    match hr {
        WHEEL_BUSY_HRESULT | DIERR_OTHERAPPHASPRIO => Some(BridgeCode::Busy),
        _ => None,
    }
}

/// Which property a refused `SetProperty` was.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Property {
    Autocentre,
    Gain,
}

/// The note the helper logs when a wheel refuses an optional property (never fatal: a Simagic Alpha EVO refuses the
/// autocentre with `ERROR_BUSY` and still takes force).
#[must_use]
pub fn property_note(p: Property, hr: u32) -> String {
    match p {
        Property::Autocentre => format!(
            "The wheel refused SetProperty(autocentre) (0x{hr:08X}); carrying on. If the rim pulls to the centre by itself, turn the centring spring off in the wheel's own software"
        ),
        Property::Gain => format!("The wheel refused SetProperty(gain) (0x{hr:08X}); carrying on"),
    }
}

/// "{what} failed (0x{hr:X8})", the helper's DirectInput error.
#[must_use]
pub fn di_error(what: &str, hr: u32) -> String {
    format!("{what} failed (0x{hr:08X})")
}

pub const OTHER_APP_MESSAGE: &str = "another program has the wheel's force feedback (close the other sim, then restart the bridge)";
pub const LOST_RETRYING_MESSAGE: &str = "Lost the wheel (unplugged, or another program took its force feedback); retrying";

/// "No device took a force-feedback effect (…)" with the refusals.
#[must_use]
pub fn no_effect_message(refusals: &[String]) -> String {
    format!(
        "No device took a force-feedback effect ({}). Check the wheel is in PC mode with its own driver installed (Fanatec: PC mode, Fanatec driver and firmware), and close any other program using it (FanaLab, Steam Input, another sim).",
        refusals.join("; ")
    )
}

/// No candidate at all, with or without a `--device` filter.
#[must_use]
pub fn no_device_message(filter: Option<&str>) -> String {
    filter.map_or_else(
        || "No force-feedback wheel found (is it switched on and plugged in?)".to_owned(),
        |f| format!("No force-feedback device matches \"{f}\" (run with --list)"),
    )
}

/// A candidate refused and another follows.
#[must_use]
pub fn trying_next_message(label: &str, reason: &str) -> String {
    format!("{label} refused force feedback ({reason}); trying the next one")
}

/// A candidate's label in messages: its name, numbered when there are several.
#[must_use]
pub fn candidate_label(name: &str, index: usize, count: usize) -> String {
    if count > 1 { format!("{name} (#{})", index + 1) } else { name.to_owned() }
}

/// The start log line.
#[must_use]
pub fn driving_log(name: &str, rate_hz: u32, max: f64) -> String {
    format!("Driving {name} at {rate_hz} Hz, output cap {:.0}%. Ctrl+C to stop.", max * 100.0)
}

/// Sends only changed magnitudes, as the helper does (`DIEP_START` is never repeated).
#[derive(Clone, Copy, Debug, Default)]
pub struct MagnitudeGate {
    last: Option<i32>,
}

impl MagnitudeGate {
    /// The magnitude to send now, or `None` when it has not changed.
    pub fn next(&mut self, magnitude: i32) -> Option<i32> {
        if self.last == Some(magnitude) {
            return None;
        }
        self.last = Some(magnitude);
        Some(magnitude)
    }

    /// After a re-acquire: the next magnitude goes out whatever it is.
    pub fn reset(&mut self) {
        self.last = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn magnitudes_round_like_csharp() {
        assert_eq!(magnitude(1.0), -10_000);
        assert_eq!(magnitude(-0.25), 2500);
        assert_eq!(magnitude(0.000_05), 0, "−0.5 rounds to even 0");
        assert_eq!(magnitude(0.000_35), -4, "−3.5 rounds to even −4");
        assert_eq!(magnitude(0.000_45), -4, "−4.5 rounds to even −4");
        assert_eq!(magnitude(-0.000_25), 2, "2.5 rounds to even 2");
        assert_eq!(magnitude(f64::NAN), 0);
        assert_eq!(magnitude(3.0), -10_000);
    }

    #[test]
    fn wheels_first_then_enumeration_order() {
        let all = vec![
            Candidate { name: "FANATEC Pedals".into(), product: "p".into(), dev_type: 0x14 },
            Candidate { name: "MOZA R9 Base".into(), product: "MOZA R9".into(), dev_type: 0x0116 },
            Candidate { name: "Joystick".into(), product: "j".into(), dev_type: 0x14 },
            Candidate { name: "Simagic Alpha".into(), product: "Alpha".into(), dev_type: 0x16 },
        ];
        assert_eq!(candidates(&all, None), [1, 3, 0, 2]);
        assert_eq!(candidates(&all, Some("alpha")), [3]);
        assert!(candidates(&all, Some("nothing")).is_empty());
    }

    #[test]
    fn busy_codes_and_notes() {
        assert_eq!(bridge_code_for_hresult(0x8007_00aa), Some(BridgeCode::Busy));
        assert_eq!(bridge_code_for_hresult(DIERR_OTHERAPPHASPRIO), Some(BridgeCode::Busy));
        assert_eq!(bridge_code_for_hresult(0x8004_0201), None);
        let note = property_note(Property::Autocentre, 0x8007_00aa);
        assert!(note.starts_with("The wheel refused SetProperty(autocentre) (0x800700AA); carrying on. If the rim"));
        assert!(crate::protocol::is_optional_property_note(&note));
        assert!(crate::protocol::is_optional_property_note(&property_note(Property::Gain, 0x8007_00aa)));
        assert_eq!(di_error("Acquire", 0x8007_0005), "Acquire failed (0x80070005)");
        assert_eq!(pick_steering_axis(&[4, 0]), Some(0));
        assert_eq!(pick_steering_axis(&[4]), Some(4));
        assert_eq!(direction_arg(0), 0);
        assert_eq!(direction_arg(7), 1);
        assert_eq!(no_device_message(Some("CSL")), "No force-feedback device matches \"CSL\" (run with --list)");
        assert_eq!(candidate_label("CSL Elite", 1, 2), "CSL Elite (#2)");
        assert_eq!(candidate_label("CSL Elite", 0, 1), "CSL Elite");
        assert_eq!(driving_log("MOZA R9", 500, 0.25), "Driving MOZA R9 at 500 Hz, output cap 25%. Ctrl+C to stop.");
    }

    #[test]
    fn only_changes_go_out() {
        let mut g = MagnitudeGate::default();
        assert_eq!(g.next(0), Some(0));
        assert_eq!(g.next(0), None);
        assert_eq!(g.next(5), Some(5));
        g.reset();
        assert_eq!(g.next(5), Some(5));
    }
}
