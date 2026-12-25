//! The Win32 calls the launcher needs that no safe binding has: the only unsafe code in this crate, each call with why
//! it is sound. What `winsafe` offers safely is called through it, where it is used.

#![allow(unsafe_code)]

use std::io;
use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
use std::process::Child;

use windows::Win32::Foundation::HANDLE;
use windows::Win32::Storage::FileSystem::{FILE_TYPE_DISK, FILE_TYPE_PIPE, GetFileType};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_BASIC_LIMIT_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
};
use windows::core::PCWSTR;

/// Whether what this program prints goes to a file or a pipe, so something takes it. Windows can give a window app the
/// number of a console it isn't attached to, or of a handle it never got: neither counts.
pub fn output_is_taken() -> bool {
    let output = HANDLE(io::stdout().as_raw_handle());
    // SAFETY: the call only asks what kind of handle it is, and answers `FILE_TYPE_UNKNOWN` for one that isn't this
    // process's.
    let kind = unsafe { GetFileType(output) };
    kind == FILE_TYPE_DISK || kind == FILE_TYPE_PIPE
}

/// A program and everything it starts, held in a Job Object: also what a program that has ended left running, which no
/// longer has a parent to be found by. Windows ends all that is left in it when this is dropped, or when LibreCorsa
/// itself ends, however it does.
pub struct KillJob(OwnedHandle);

impl KillJob {
    /// Puts a program just started in a job of its own; what it starts from then on joins by itself.
    ///
    /// # Errors
    /// When Windows won't make the job or put the program in it.
    pub fn holding(child: &Child) -> windows::core::Result<Self> {
        // SAFETY: no attributes and no name are passed. The handle it answers with is a new one that nothing else has,
        // so it is this value's to close.
        let job = Self(unsafe { OwnedHandle::from_raw_handle(CreateJobObjectW(None, PCWSTR::null())?.0) });
        let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
            BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION { LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, ..Default::default() },
            ..Default::default()
        };
        // SAFETY: the job's handle is open. The pointer and the size are those of `limits`, the structure this kind of
        // information is given in, which outlives the call; Windows only reads it.
        unsafe { SetInformationJobObject(job.handle(), JobObjectExtendedLimitInformation, (&raw const limits).cast(), size_of_val(&limits) as u32)? };
        // SAFETY: both handles are open: the job's, and the program's, which `child` holds with every right to it.
        unsafe { AssignProcessToJobObject(job.handle(), HANDLE(child.as_raw_handle()))? };
        Ok(job)
    }

    /// Ends everything in the job, at once.
    ///
    /// # Errors
    /// When Windows refuses.
    pub fn end(&self) -> windows::core::Result<()> {
        // SAFETY: the job's handle is open.
        unsafe { TerminateJobObject(self.handle(), 1) }
    }

    fn handle(&self) -> HANDLE {
        HANDLE(self.0.as_raw_handle())
    }
}
