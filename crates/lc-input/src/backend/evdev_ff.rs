//! The Linux evdev force-feedback numbers, pure, for `backend::linux`: one `FF_CONSTANT` effect, infinite, updated in
//! place, with `FF_GAIN` full and `FF_AUTOCENTER` off.
//!
//! evdev's constant force has a level −0x7fff..0x7fff along the effect's direction, where direction 0x4000 (90°) is
//! +X and the kernel's ff-memless and hid-pidff play + level along it as a force from that side, like DirectInput:
//! + level pushes the rim left. The game's force (+ = right) goes out negated, as on Windows and in the browser.

#![forbid(unsafe_code)]

/// Direction of the effect: 0x4000 = 90°, along +X.
pub const DIRECTION_X: u16 = 0x4000;
/// `FF_GAIN` full scale.
pub const GAIN_MAX: u16 = 0xffff;
/// Replay length 0: infinite.
pub const REPLAY_INFINITE_MS: u16 = 0;

/// The constant-force level for the game's force (+ = right): `round(−force · 0x7fff)`; non-finite → 0.
#[must_use]
pub fn level(force: f64) -> i16 {
    let f = if force.is_finite() { force.clamp(-1.0, 1.0) } else { 0.0 };
    #[allow(clippy::cast_possible_truncation)]
    let l = (-f * f64::from(i16::MAX)).round() as i16;
    l
}

/// `FF_GAIN` for a 0..=10000 gain (DirectInput's scale).
#[must_use]
pub fn gain(gain_10k: u32) -> u16 {
    let g = u64::from(gain_10k.min(10_000));
    u16::try_from(g * u64::from(GAIN_MAX) / 10_000).unwrap_or(GAIN_MAX)
}

/// The guidance for a permission refusal on `/dev/input/event*`.
#[must_use]
pub fn permission_hint(path: &str, vendor_id: u16, product_id: u16) -> String {
    format!(
        "Opening {path} for force feedback was refused: add a udev rule such as SUBSYSTEM==\"input\", ATTRS{{idVendor}}==\"{vendor_id:04x}\", ATTRS{{idProduct}}==\"{product_id:04x}\", MODE=\"0660\", TAG+=\"uaccess\" to /etc/udev/rules.d/70-librecorsa-wheel.rules, then run sudo udevadm control --reload-rules && sudo udevadm trigger and plug the wheel in again"
    )
}

/// `EBUSY` from uploading the effect: another program holds the device exclusively.
pub const EBUSY_MESSAGE: &str = "another program has the wheel's force feedback (close the other sim, then restart the bridge)";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_and_gain() {
        assert_eq!(level(0.0), 0);
        assert_eq!(level(1.0), -0x7fff);
        assert_eq!(level(-1.0), 0x7fff);
        assert_eq!(level(-0.5), 16_384);
        assert_eq!(level(f64::INFINITY), 0);
        assert_eq!(gain(10_000), 0xffff);
        assert_eq!(gain(5000), 0x7fff);
        assert_eq!(gain(99_999), 0xffff);
        assert!(permission_hint("/dev/input/event7", 0x346e, 0x0006).contains("ATTRS{idVendor}==\"346e\""));
    }
}
