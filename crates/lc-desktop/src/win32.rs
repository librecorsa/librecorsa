//! The Win32 calls the launcher needs that no safe binding has: the only unsafe code in this crate, each call with why
//! it is sound. What `winsafe` offers safely is called through it, where it is used.

#![allow(unsafe_code)]

use std::io;
use std::os::windows::io::AsRawHandle as _;

use windows::Win32::Foundation::HANDLE;
use windows::Win32::Storage::FileSystem::{FILE_TYPE_DISK, FILE_TYPE_PIPE, GetFileType};

/// Whether what this program prints goes to a file or a pipe, so something takes it. Windows can give a window app the
/// number of a console it isn't attached to, or of a handle it never got: neither counts.
pub fn output_is_taken() -> bool {
    let output = HANDLE(io::stdout().as_raw_handle());
    // SAFETY: the call only asks what kind of handle it is, and answers `FILE_TYPE_UNKNOWN` for one that isn't this
    // process's.
    let kind = unsafe { GetFileType(output) };
    kind == FILE_TYPE_DISK || kind == FILE_TYPE_PIPE
}
