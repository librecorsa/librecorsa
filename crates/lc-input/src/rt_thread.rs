//! Real-time priority for the force loop's thread, and a precise sleep.
//!
//! - macOS: Mach `THREAD_TIME_CONSTRAINT_POLICY` (period, computation and constraint in absolute-time units), what
//!   Core Audio's threads use; no privilege needed.
//! - Windows: MMCSS, the "Pro Audio" task (`AvSetMmThreadCharacteristicsW`).
//! - Linux: `SCHED_RR` at a middle priority; needs `CAP_SYS_NICE` or an rtprio limit, otherwise the thread stays as
//!   it was.
//!
//! Every path falls back to the normal scheduler and says why ([`RtPriority::Unchanged`]): the loop runs either way.

use std::time::{Duration, Instant};

/// What [`promote_current`] got.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RtPriority {
    /// macOS time-constraint policy
    TimeConstraint,
    /// Windows MMCSS "Pro Audio"
    Mmcss { task_index: u32 },
    /// Linux `SCHED_RR`
    SchedRr { priority: i32 },
    /// Left on the normal scheduler, with the reason
    Unchanged(String),
}

/// How long before a deadline [`sleep_until`] stops sleeping and spins.
pub const SPIN: Duration = Duration::from_micros(100);

/// Sleeps until `deadline`: the OS sleep to within [`SPIN`], then a spin.
pub fn sleep_until(deadline: Instant) {
    let now = Instant::now();
    if deadline <= now {
        return;
    }
    let left = deadline - now;
    if left > SPIN {
        std::thread::sleep(left - SPIN);
    }
    while Instant::now() < deadline {
        std::hint::spin_loop();
    }
}

/// Raises the calling thread to real-time priority for a loop of `period`.
#[must_use]
pub fn promote_current(period: Duration) -> RtPriority {
    imp::promote_current(period)
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod imp {
    use super::{Duration, RtPriority};

    /// Nanoseconds to Mach absolute-time units.
    fn to_abs(ns: u128, numer: u32, denom: u32) -> u32 {
        u32::try_from(ns * u128::from(denom) / u128::from(numer.max(1))).unwrap_or(u32::MAX)
    }

    // libc marks its Mach timebase binding deprecated in favour of the mach2 crate; the call itself is stable, and one
    // call does not warrant another dependency.
    #[allow(deprecated)]
    pub fn promote_current(period: Duration) -> RtPriority {
        let mut tb = libc::mach_timebase_info { numer: 0, denom: 0 };
        // SAFETY: `tb` is a valid, writable mach_timebase_info for the call's duration.
        if unsafe { libc::mach_timebase_info(&raw mut tb) } != 0 || tb.numer == 0 {
            return RtPriority::Unchanged("mach_timebase_info failed".to_owned());
        }
        let ns = period.as_nanos();
        let mut policy = libc::thread_time_constraint_policy {
            period: to_abs(ns, tb.numer, tb.denom),
            // Up to a quarter of the period of work, finished within half of it
            computation: to_abs(ns / 4, tb.numer, tb.denom),
            constraint: to_abs(ns / 2, tb.numer, tb.denom),
            preemptible: 1,
        };
        // SAFETY: pthread_self() is the calling thread; pthread_mach_thread_np only maps it to its Mach port.
        let thread = unsafe { libc::pthread_mach_thread_np(libc::pthread_self()) };
        // SAFETY: `policy` is a live thread_time_constraint_policy and the count is its size in integer_t, as the
        // flavour requires; the kernel only reads it during the call.
        let kr = unsafe {
            libc::thread_policy_set(
                thread,
                libc::THREAD_TIME_CONSTRAINT_POLICY as libc::thread_policy_flavor_t,
                (&raw mut policy).cast::<libc::integer_t>(),
                libc::THREAD_TIME_CONSTRAINT_POLICY_COUNT,
            )
        };
        if kr == 0 { RtPriority::TimeConstraint } else { RtPriority::Unchanged(format!("thread_policy_set returned {kr}")) }
    }
}

#[cfg(target_os = "linux")]
#[allow(unsafe_code)]
mod imp {
    use super::{Duration, RtPriority};

    pub fn promote_current(_period: Duration) -> RtPriority {
        // SAFETY: plain query of the scheduler's limits for a policy constant.
        let (lo, hi) = unsafe { (libc::sched_get_priority_min(libc::SCHED_RR), libc::sched_get_priority_max(libc::SCHED_RR)) };
        if lo < 0 || hi < lo {
            return RtPriority::Unchanged("SCHED_RR is not available".to_owned());
        }
        let priority = lo + (hi - lo) / 2;
        let param = libc::sched_param { sched_priority: priority };
        // SAFETY: pthread_self() is the calling thread and `param` lives for the call.
        let rc = unsafe { libc::pthread_setschedparam(libc::pthread_self(), libc::SCHED_RR, &raw const param) };
        if rc == 0 {
            RtPriority::SchedRr { priority }
        } else {
            RtPriority::Unchanged(format!(
                "SCHED_RR refused (error {rc}); give the launcher CAP_SYS_NICE or an rtprio limit for a steadier loop"
            ))
        }
    }
}

#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
mod imp {
    use super::{Duration, RtPriority};
    use windows::Win32::System::Threading::AvSetMmThreadCharacteristicsW;
    use windows::core::w;

    pub fn promote_current(_period: Duration) -> RtPriority {
        let mut task_index = 0u32;
        // SAFETY: the task name is a static wide string and `task_index` is writable for the call. The handle is not
        // reverted: it lasts as long as the thread, which is the loop's own.
        match unsafe { AvSetMmThreadCharacteristicsW(w!("Pro Audio"), &raw mut task_index) } {
            Ok(_) => RtPriority::Mmcss { task_index },
            Err(e) => RtPriority::Unchanged(format!("MMCSS refused the Pro Audio task ({e})")),
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
mod imp {
    use super::{Duration, RtPriority};

    pub fn promote_current(_period: Duration) -> RtPriority {
        RtPriority::Unchanged("no real-time priority on this platform".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn promotes_or_says_why() {
        let p = std::thread::spawn(|| promote_current(Duration::from_millis(2))).join().expect("thread");
        eprintln!("rt priority: {p:?}");
        #[cfg(target_os = "macos")]
        assert_eq!(p, RtPriority::TimeConstraint);
        if let RtPriority::Unchanged(why) = p {
            assert!(!why.is_empty());
        }
    }

    #[test]
    fn sleeps_to_the_deadline() {
        let d = Instant::now() + Duration::from_millis(3);
        sleep_until(d);
        assert!(Instant::now() >= d);
        sleep_until(Instant::now() - Duration::from_millis(1));
    }
}
