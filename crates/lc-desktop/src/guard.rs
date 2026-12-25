//! A fault of the launcher's own (a panic, in it or in a library reading a damaged file) caught as that job's or that
//! file's problem, never the launcher's end (`guarded` in `launcher/jobs.go`).

use std::backtrace::Backtrace;
use std::cell::{Cell, RefCell};
use std::fmt;
use std::panic::{self, AssertUnwindSafe};
use std::sync::Once;

/// A caught panic. Read as the player sees it; [`Fault::lines`] is what goes in the job's log.
#[derive(Debug)]
pub struct Fault {
    what: String,
    place: String,
    trace: Option<Backtrace>,
}

impl Fault {
    /// What the panic said, where it was, and the calls that led to it, a line each.
    #[must_use]
    pub fn lines(&self) -> Vec<String> {
        let mut out = vec![format!("panic: {}", self.what)];
        if !self.place.is_empty() {
            out.push(format!("at {}", self.place));
        }
        if let Some(t) = &self.trace {
            out.extend(t.to_string().lines().map(str::to_owned));
        }
        out
    }
}

impl fmt::Display for Fault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the launcher ran into a fault of its own ({}): the file may be damaged. Details has the trace", self.what)
    }
}

impl std::error::Error for Fault {}

thread_local! {
    /// How many [`guarded`] calls this thread is in.
    static CATCHING: Cell<u32> = const { Cell::new(0) };
    /// The last panic seen in one of them.
    static SEEN: RefCell<Option<Fault>> = const { RefCell::new(None) };
}

fn said(payload: &(dyn std::any::Any + Send)) -> String {
    payload.downcast_ref::<&str>().map(|s| (*s).to_owned()).or_else(|| payload.downcast_ref::<String>().cloned()).unwrap_or_else(|| "a fault with no message".to_owned())
}

/// Keeps what a panic inside [`guarded`] says, and where: only the panic hook sees the place. Panics anywhere else go to
/// the hook that was there.
fn install_hook() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let before = panic::take_hook();
        panic::set_hook(Box::new(move |info| {
            if CATCHING.try_with(Cell::get).unwrap_or(0) == 0 {
                before(info);
                return;
            }
            let fault = Fault { what: said(info.payload()), place: info.location().map(ToString::to_string).unwrap_or_default(), trace: Some(Backtrace::force_capture()) };
            let _ = SEEN.try_with(|s| {
                if let Ok(mut s) = s.try_borrow_mut() {
                    *s = Some(fault);
                }
            });
        }));
    });
}

/// Runs `f`, and gives a panic in it as an error. What `f` was changing is left as the panic left it: call it only
/// around work whose half-made state nothing reads afterwards.
///
/// # Errors
/// The panic, with its trace.
pub fn guarded<T>(f: impl FnOnce() -> T) -> Result<T, Fault> {
    struct Leave;
    impl Drop for Leave {
        fn drop(&mut self) {
            CATCHING.with(|c| c.set(c.get() - 1));
        }
    }
    install_hook();
    CATCHING.with(|c| c.set(c.get() + 1));
    let leave = Leave;
    let result = panic::catch_unwind(AssertUnwindSafe(f));
    drop(leave);
    result.map_err(|payload| SEEN.with(|s| s.borrow_mut().take()).unwrap_or_else(|| Fault { what: said(&*payload), place: String::new(), trace: None }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panic_is_an_error_with_its_trace() {
        assert_eq!(guarded(|| 7).unwrap(), 7);
        let f = guarded(|| -> u8 { panic!("boom") }).unwrap_err();
        assert_eq!(f.to_string(), "the launcher ran into a fault of its own (boom): the file may be damaged. Details has the trace");
        let lines = f.lines();
        assert_eq!(lines[0], "panic: boom");
        assert!(lines[1].starts_with("at ") && lines[1].contains("guard.rs"), "{lines:?}");
        // A formatted message, a fault inside a guarded call that itself goes on, and nothing left over from it
        let f = guarded(|| {
            assert!(guarded(|| panic!("inner {}", 1)).is_err());
            "went on"
        });
        assert_eq!(f.unwrap(), "went on");
        let zero = std::hint::black_box(0u32);
        assert!(guarded(|| 1 / zero).unwrap_err().to_string().contains("divide by zero"));
    }
}
