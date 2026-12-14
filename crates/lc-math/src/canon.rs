//! Canonical NaN and signed-zero handling.
//!
//! NaN payloads and the sign of zero are not specified by every operation on every
//! target, so values that feed a hash, a checksum or a branch go through these first.

/// Bits of the canonical quiet `f64` NaN.
pub const CANONICAL_NAN_F64_BITS: u64 = 0x7FF8_0000_0000_0000;
/// Bits of the canonical quiet `f32` NaN.
pub const CANONICAL_NAN_F32_BITS: u32 = 0x7FC0_0000;

/// Every NaN becomes the canonical quiet NaN and `-0.0` becomes `+0.0`; every other
/// value is returned unchanged.
#[inline]
#[must_use]
pub fn canonicalize_f64(x: f64) -> f64 {
    if x.is_nan() {
        f64::from_bits(CANONICAL_NAN_F64_BITS)
    } else if x == 0.0 {
        0.0
    } else {
        x
    }
}

/// `f32` counterpart of [`canonicalize_f64`].
#[inline]
#[must_use]
pub fn canonicalize_f32(x: f32) -> f32 {
    if x.is_nan() {
        f32::from_bits(CANONICAL_NAN_F32_BITS)
    } else if x == 0.0 {
        0.0
    } else {
        x
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nan_and_zero_are_canonical() {
        let odd_nan = f64::from_bits(0xFFF0_0000_0000_0001);
        assert_eq!(canonicalize_f64(odd_nan).to_bits(), CANONICAL_NAN_F64_BITS);
        assert_eq!(canonicalize_f64(-0.0).to_bits(), 0);
        assert_eq!(canonicalize_f64(-1.5).to_bits(), (-1.5f64).to_bits());
        let odd_nan32 = f32::from_bits(0xFF80_0001);
        assert_eq!(canonicalize_f32(odd_nan32).to_bits(), CANONICAL_NAN_F32_BITS);
        assert_eq!(canonicalize_f32(-0.0).to_bits(), 0);
    }
}
