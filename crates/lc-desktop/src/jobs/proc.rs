//! A program started with what it starts in turn (uv, Python, the Node scripts Python runs), its output into the
//! job's log, stopped as a whole (`runProgram` in `launcher/jobs.go`, `launcher/proc_unix.go`,
//! `launcher/proc_windows.go`).
//!
//! On unix the program leads a process group of its own (`process_group(0)`): stopping it sends SIGTERM to the group,
//! then SIGKILL to what is left after the grace, unless the program has ended by then (waited for, and its output
//! closed: a group with nothing left in it frees its id for another process, whose group the kill would reach).
//!
//! On Windows the program starts in a process group of its own with no console window, and is put in a Job Object with
//! all it starts (`KillJob` in `win32.rs`). Stopping it ends the job, and with it a Python converter whose parent (uv)
//! ended first. The job is closed once the program has been waited for, which ends what it left running; Windows closes
//! it too if LibreCorsa crashes. When the job can't be made, stopping runs the system's own `taskkill /T /F /PID <pid>`
//! (a fixed argv, no window, a time limit), which follows the links from parent to child that such an orphan has lost,
//! and `Child::kill` when that fails.

use std::ffi::OsString;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use super::log::RingLog;

/// How long a stopped program has to finish before it is killed.
pub const KILL_GRACE: Duration = Duration::from_secs(5);

/// How long the wait for a stopped program goes on past the grace before the job gives up on it.
const GIVE_UP_AFTER_GRACE: Duration = Duration::from_secs(2);

/// How often a running program is looked at.
const TICK: Duration = Duration::from_millis(10);

/// Why a program didn't end well.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RunError {
    /// The job was stopped (and the program with it)
    Stopped,
    /// It couldn't start, or ended with a failure (`exit status <n>`)
    Failed(String),
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Stopped => f.write_str("context canceled"),
            Self::Failed(e) => f.write_str(e),
        }
    }
}

impl std::error::Error for RunError {}

/// What was sent to a program's tree to stop it, in order (for the tests).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StopSignal {
    /// Asked to end: SIGTERM to the group (unix); the job ended, else `taskkill /T /F` (Windows)
    Term,
    /// Killed: SIGKILL to the group (unix), `Child::kill` (Windows)
    Kill,
}

/// A command as the log shows it: its program's name rather than its full path, then its arguments.
#[must_use]
pub fn display_argv(cmd: &Command) -> String {
    let program = Path::new(cmd.get_program()).file_name().map_or_else(|| cmd.get_program().to_owned(), ToOwned::to_owned);
    let mut parts: Vec<OsString> = vec![program];
    parts.extend(cmd.get_args().map(ToOwned::to_owned));
    parts.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>().join(" ")
}

/// Runs `cmd` (made ready by the caller: program, arguments, folder, environment), its output (both streams) into
/// `log`, nothing on its input. Its whole process tree is stopped once `stop` is set: asked to end, then killed after
/// `grace`. Every signal sent is pushed to `sent`.
///
/// # Errors
/// [`RunError::Stopped`] when `stop` was set, else [`RunError::Failed`] when it couldn't start or ended with a
/// failure.
pub fn run_program(mut cmd: Command, log: &Arc<RingLog>, stop: &AtomicBool, grace: Duration, sent: &mut Vec<StopSignal>) -> Result<(), RunError> {
    log.add(format!("$ {}", display_argv(&cmd)));
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    tree::prepare(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| RunError::Failed(e.to_string()))?;
    // Kept until this returns: on Windows, dropping it ends what the program left running
    let held = tree::hold(&child);
    // The command holds nothing of the child's: its pipes' other ends are the child's alone
    drop(cmd);

    let (tx, rx) = mpsc::channel::<()>();
    let streams: [Option<Box<dyn Read + Send>>; 2] = [child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>)];
    for (i, stream) in streams.into_iter().enumerate() {
        let Some(mut stream) = stream else { continue };
        let (log, tx) = (Arc::clone(log), tx.clone());
        let reader = std::thread::Builder::new().name("lc-job-output".into()).spawn(move || {
            let _tx = tx;
            let mut buf = vec![0u8; 16 << 10];
            loop {
                match stream.read(&mut buf) {
                    Ok(0) => return,
                    Ok(n) => log.write(i, &buf[..n]),
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(_) => return,
                }
            }
        });
        if let Err(e) = reader {
            let mut ignored = Vec::new();
            tree::terminate(&mut child, &held, grace, &mut ignored);
            tree::kill(&mut child, &mut ignored);
            reap_later(child);
            return Err(RunError::Failed(e.to_string()));
        }
    }
    drop(tx);

    let mut watch = Watch { rx, readers_done: false, status: None };
    loop {
        watch.look(&mut child);
        if let (Some(status), true) = (watch.status, watch.readers_done) {
            log.flush();
            return exit_result(status);
        }
        if stop.load(Ordering::SeqCst) {
            break;
        }
        watch.tick();
    }

    tree::terminate(&mut child, &held, grace, sent);
    let asked = Instant::now();
    let mut killed = false;
    loop {
        watch.look(&mut child);
        if watch.status.is_some() && watch.readers_done {
            break;
        }
        let waited = asked.elapsed();
        if !killed && waited >= grace {
            tree::kill(&mut child, sent);
            killed = true;
        }
        if waited >= grace + GIVE_UP_AFTER_GRACE {
            break;
        }
        watch.tick();
    }
    log.flush();
    if watch.status.is_none() {
        reap_later(child);
    }
    Err(RunError::Stopped)
}

/// What is known of a running program: whether it has been waited for, and whether its output has closed.
struct Watch {
    rx: mpsc::Receiver<()>,
    readers_done: bool,
    status: Option<ExitStatus>,
}

impl Watch {
    fn look(&mut self, child: &mut Child) {
        if self.status.is_none() {
            // A failure to wait is taken as still running: the stop ends it, or the job's time limit does
            self.status = child.try_wait().ok().flatten();
        }
    }

    /// Waits a moment, or until the readers end.
    fn tick(&mut self) {
        if self.readers_done {
            std::thread::sleep(TICK);
            return;
        }
        if let Err(RecvTimeoutError::Disconnected) = self.rx.recv_timeout(TICK) {
            self.readers_done = true;
        }
    }
}

/// Waits for a program given up on, on a thread of its own, so it doesn't linger unreaped.
fn reap_later(mut child: Child) {
    let _ = std::thread::Builder::new().name("lc-job-reap".into()).spawn(move || {
        let _ = child.wait();
    });
}

/// `exit status <n>` for a failure, as Go says it (-1 for a program ended by a signal).
fn exit_result(status: ExitStatus) -> Result<(), RunError> {
    if status.success() {
        return Ok(());
    }
    Err(RunError::Failed(format!("exit status {}", status.code().unwrap_or(-1))))
}

#[cfg(unix)]
mod tree {
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command};
    use std::time::Duration;

    use rustix::process::{Pid, Signal, kill_process_group};

    use super::StopSignal;

    /// Starts the program as the leader of a new process group.
    pub fn prepare(cmd: &mut Command) {
        cmd.process_group(0);
    }

    /// Nothing more to hold it by: the group has the program's id.
    pub struct Held;

    pub fn hold(_child: &Child) -> Held {
        Held
    }

    fn signal(child: &Child, sig: Signal) {
        let _ = kill_process_group(Pid::from_child(child), sig);
    }

    /// Asks the group to end.
    pub fn terminate(child: &mut Child, _held: &Held, _grace: Duration, sent: &mut Vec<StopSignal>) {
        signal(child, Signal::TERM);
        sent.push(StopSignal::Term);
    }

    /// Kills what is left of the group.
    pub fn kill(child: &mut Child, sent: &mut Vec<StopSignal>) {
        signal(child, Signal::KILL);
        sent.push(StopSignal::Kill);
    }
}

#[cfg(windows)]
mod tree {
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    use super::{StopSignal, TICK};
    use crate::win32::KillJob;

    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    /// Starts the program with no console window of its own, in a process group of its own.
    pub fn prepare(cmd: &mut Command) {
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }

    /// The job the program and what it starts are in; `None` when Windows wouldn't make it.
    pub struct Held(Option<KillJob>);

    /// Puts the program in a job. It runs already: what it starts in these first microseconds would be outside, which
    /// the converter's programs never do.
    pub fn hold(child: &Child) -> Held {
        Held(KillJob::holding(child).ok())
    }

    /// Ends the program and what it started: its job at once; without one, the system's `taskkill /T /F` on its tree,
    /// with a fixed argv, no window and a time limit; the program alone when that fails. The child isn't dropped yet,
    /// so its handle keeps its id from going to another process.
    pub fn terminate(child: &mut Child, held: &Held, grace: Duration, sent: &mut Vec<StopSignal>) {
        sent.push(StopSignal::Term);
        if held.0.as_ref().is_some_and(|job| job.end().is_ok()) {
            return;
        }
        let root = std::env::var_os("SystemRoot").filter(|r| !r.is_empty()).map_or_else(|| PathBuf::from(r"C:\Windows"), PathBuf::from);
        let mut cmd = Command::new(root.join("System32").join("taskkill.exe"));
        cmd.args(["/T", "/F", "/PID", &child.id().to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(CREATE_NO_WINDOW);
        let ok = match cmd.spawn() {
            Err(_) => false,
            Ok(mut kill) => {
                let started = Instant::now();
                loop {
                    match kill.try_wait() {
                        Ok(Some(status)) => break status.success(),
                        Ok(None) if started.elapsed() < grace => std::thread::sleep(TICK),
                        _ => {
                            let _ = kill.kill();
                            let _ = kill.wait();
                            break false;
                        }
                    }
                }
            }
        };
        if !ok {
            let _ = child.kill();
        }
    }

    /// Kills the program, if it is still there.
    pub fn kill(child: &mut Child, sent: &mut Vec<StopSignal>) {
        let _ = child.kill();
        sent.push(StopSignal::Kill);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_argv_shows_the_programs_name() {
        let mut cmd = Command::new(Path::new("some").join("folder").join("node"));
        cmd.args(["/x/mod-tool.mjs", "import", "a b"]);
        assert_eq!(display_argv(&cmd), "node /x/mod-tool.mjs import a b");
    }

    /// Runs a program and stops it `rest` after it has said a line that starts with `line`; what it returned, the
    /// signals sent and how long stopping it took.
    fn stop_once_said(cmd: Command, line: &'static str, rest: Duration, grace: Duration) -> (Result<(), RunError>, Vec<StopSignal>, Duration) {
        let log = Arc::new(RingLog::new(100));
        let stop = Arc::new(AtomicBool::new(false));
        let (l, s) = (Arc::clone(&log), Arc::clone(&stop));
        let watcher = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(20);
            while Instant::now() < deadline && !l.tail(10).0.iter().any(|x| x.starts_with(line)) {
                std::thread::sleep(Duration::from_millis(10));
            }
            std::thread::sleep(rest);
            s.store(true, Ordering::SeqCst);
            Instant::now()
        });
        let mut sent = Vec::new();
        let result = run_program(cmd, &log, &stop, grace, &mut sent);
        let stopped_at = watcher.join().unwrap();
        (result, sent, stopped_at.elapsed())
    }

    #[cfg(windows)]
    mod windows {
        use super::*;

        /// What `starts_one_and_ends` does: `holds` or `lets go` of its output in the program it starts.
        const DO: &str = "LC_TEST_START_ONE_AND_END";

        /// This test program again, running `starts_one_and_ends` alone.
        fn starter(what: &str) -> Command {
            let module = module_path!().split_once("::").unwrap().1;
            let mut cmd = Command::new(std::env::current_exe().unwrap());
            cmd.args(["--exact", &format!("{module}::starts_one_and_ends"), "--nocapture"]).env(DO, what);
            cmd
        }

        /// Not a test: the program the tests below run. It starts one that takes a minute, and ends before it.
        #[test]
        #[allow(clippy::zombie_processes, reason = "it is there to be left running")]
        fn starts_one_and_ends() {
            let Some(what) = std::env::var_os(DO) else { return };
            let root = std::env::var_os("SystemRoot").unwrap();
            let mut long = Command::new(Path::new(&root).join("System32").join("ping.exe"));
            long.args(["-n", "60", "127.0.0.1"]).stdin(Stdio::null());
            if what == "lets go" {
                long.stdout(Stdio::null()).stderr(Stdio::null());
            }
            let long = long.spawn().unwrap();
            crate::applog::print(&format!("\npid {}", long.id()));
        }

        /// What outlives its parent has no link left for `taskkill` to follow; the job ends it, before any grace.
        #[test]
        fn stop_ends_what_outlived_its_parent() {
            // The last thing it says, and a moment for it to end in
            let (result, sent, took) = stop_once_said(starter("holds"), "test result: ok", Duration::from_millis(500), KILL_GRACE);
            assert_eq!(result, Err(RunError::Stopped));
            assert_eq!(sent, [StopSignal::Term]);
            assert!(took < KILL_GRACE, "stopping took {took:?}");
        }

        /// Nothing a program started runs on after it.
        #[test]
        fn what_a_program_leaves_running_ends_with_it() {
            let log = Arc::new(RingLog::new(100));
            assert_eq!(run_program(starter("lets go"), &log, &AtomicBool::new(false), KILL_GRACE, &mut Vec::new()), Ok(()));
            let lines = log.tail(100).0;
            let left: i64 = lines.iter().find_map(|l| l.strip_prefix("pid ")).unwrap_or_else(|| panic!("no pid in {lines:?}")).parse().unwrap();
            let deadline = Instant::now() + Duration::from_secs(10);
            while crate::datafolder::process_alive(left) {
                assert!(Instant::now() < deadline, "{left} still runs");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }

    #[cfg(unix)]
    mod unix {
        use std::sync::atomic::AtomicU64;

        use super::*;

        /// A script file of its own (the program run: no shell is asked to read a command line).
        fn script(body: &str) -> (std::path::PathBuf, impl Drop) {
            use std::os::unix::fs::PermissionsExt;
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let dir = std::env::temp_dir().join(format!("lc-desktop-proc-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
            std::fs::create_dir_all(&dir).unwrap();
            let file = dir.join("program");
            std::fs::write(&file, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            struct Remove(std::path::PathBuf);
            impl Drop for Remove {
                fn drop(&mut self) {
                    let _ = std::fs::remove_dir_all(&self.0);
                }
            }
            (file, Remove(dir))
        }

        /// Runs a script and stops it once it is under way ([`stop_once_said`]).
        fn stop_after_start(body: &str, grace: Duration) -> (Result<(), RunError>, Vec<StopSignal>, Duration) {
            let (file, _dir) = script(body);
            stop_once_said(Command::new(&file), "started", Duration::ZERO, grace)
        }

        // Go's TestStopCallsOffTheKillOnceTheProgramEnds: its group's id may be another's by then
        #[test]
        fn stop_calls_off_the_kill_once_the_program_ends() {
            let grace = Duration::from_millis(300);
            let (result, sent, _) = stop_after_start("echo started; exec sleep 30", grace);
            assert_eq!(result, Err(RunError::Stopped));
            std::thread::sleep(grace * 3);
            assert_eq!(sent, [StopSignal::Term]);
        }

        // Go's TestStopKillsWhatWontEnd: one that won't end is killed, with what it started
        #[test]
        fn stop_kills_what_wont_end() {
            let grace = Duration::from_millis(300);
            let (result, sent, took) = stop_after_start("trap '' TERM; echo started; sleep 30 & wait", grace);
            assert_eq!(result, Err(RunError::Stopped));
            assert_eq!(sent, [StopSignal::Term, StopSignal::Kill]);
            assert!(took < grace + Duration::from_secs(3), "stopping took {took:?}");
        }

        #[test]
        fn output_and_exit_status() {
            let (file, _dir) = script("echo out; echo err >&2; printf 'no newline'; exit 3");
            let log = Arc::new(RingLog::new(100));
            let result = run_program(Command::new(&file), &log, &AtomicBool::new(false), KILL_GRACE, &mut Vec::new());
            assert_eq!(result, Err(RunError::Failed("exit status 3".into())));
            let (mut lines, total) = log.tail(10);
            assert_eq!(total, 4);
            assert_eq!(lines.remove(0), "$ program");
            lines.sort();
            assert_eq!(lines, ["err", "no newline", "out"]);
            let (file, _dir2) = script("exit 0");
            assert_eq!(run_program(Command::new(&file), &log, &AtomicBool::new(false), KILL_GRACE, &mut Vec::new()), Ok(()));
            let missing = run_program(Command::new("/nonexistent/program"), &log, &AtomicBool::new(false), KILL_GRACE, &mut Vec::new());
            assert!(matches!(missing, Err(RunError::Failed(_))));
        }

        #[test]
        fn a_program_killed_by_a_signal_says_exit_status_minus_one() {
            let (file, _dir) = script("kill -9 $$");
            let log = Arc::new(RingLog::new(10));
            let result = run_program(Command::new(&file), &log, &AtomicBool::new(false), KILL_GRACE, &mut Vec::new());
            assert_eq!(result, Err(RunError::Failed("exit status -1".into())));
        }
    }
}
