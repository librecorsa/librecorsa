//! LibreCorsa Physics V4 simulation kernel.
//!
//! P0 holds only the shared binary ABI ([`abi`]) that the sim worker, the HUD and
//! the native sidecar read and write through one `SharedArrayBuffer`.

#![deny(clippy::disallowed_methods)]
#![forbid(unsafe_code)]

pub mod abi;

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        assert_eq!(crate::abi::ABI_MAGIC.to_be_bytes(), *b"LCV4");
    }
}
