//! The converter's jobs: setting up the toolchain, converting what is in the import folder into mod packages, and
//! testing an installed package (`launcher/jobs.go`).
//!
//! One job runs at a time; the Mods panel starts it and polls its status ([`Jobs::status`], cheap: it copies what the
//! job last wrote). A job runs on a thread of its own, never on the async runtime's. Its programs are the toolchain's
//! uv and Node, made ready only by [`Toolchain::command`] (which checks both against their pins first), run with a
//! fixed argv (never through a shell), in the converter's folder, with an environment of their own; their output goes
//! only to the job's log, which the converter's own lines (`==> <step>`, `progress: <n>% <what>`, `warning:`,
//! `done:`, `failed:`) turn into the status's steps, progress, warnings and last word. Cancelling a job, or its time
//! limit, stops its programs and every program they started ([`run_program`]).
//!
//! A conversion copies or unpacks the item into a private folder in the toolchain's folder first (what is in the import
//! folder can change while the converter runs, minutes later, without reaching it), converts the copy into the mods
//! folder (`mod-tool import <kind> <copy> --out <mods>`), then checks each package it wrote (`mod-tool check`).

mod lines;
mod log;
mod packages;
mod proc;
mod stage;

use std::ffi::OsString;
use std::fmt;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Once, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Serialize, Serializer};
use tokio::runtime::{Handle, RuntimeFlavor};

use crate::archives::{ConfinedDir, Limits, is_link, sniff_archive};
use crate::imports::{ArchiveScanner, ConverterInfo, ImportError, ImportItem, KIND_AC_TRACK, KIND_BLENDER_TRACK, KIND_SD_TRACK, check_import_tree, detect_import, join_item_path, valid_import_name};
use crate::mods::is_package_id;
use crate::toolchain::{Cancel, ConverterNeeds, Tool, Toolchain, ToolchainInfo};

pub use lines::{ConverterLine, cap_lines, check_problems, last_error_line, licence_lines, parse_converter_line};
pub use log::{LineHook, MAX_LOG_LINE, RingLog};
pub use packages::{ConvertedContent, ConvertedCredit, ConvertedPackage, changed_packages, read_converted_package, snapshot_packages};
pub use proc::{KILL_GRACE, RunError, StopSignal, display_argv, run_program};
pub use stage::copy_tree_into;

/// How many of the log's last lines a status carries.
pub const LOG_TAIL: usize = 200;
/// How many lines a job's log keeps.
pub const LOG_LINES: usize = 2000;
/// How many lines a package check's log keeps.
const CHECK_LOG_LINES: usize = 500;
/// The most steps a status lists (the earliest go first).
pub const MAX_STEPS: usize = 60;
/// The most warnings, results and test problems a status lists.
pub const MAX_WARNINGS: usize = 40;
/// The longest a job may run: a large circuit's conversion, racing lines included, takes minutes, not hours.
pub const MAX_JOB_TIME: Duration = Duration::from_secs(3 * 60 * 60);
/// How long a conversion's start waits for an archive to be read.
pub const CONVERT_WAIT: Duration = Duration::from_secs(15);

/// The job that downloads the toolchain.
pub const JOB_TOOLCHAIN: &str = "toolchain";
/// The job that converts an entry of the import folder.
pub const JOB_CONVERT: &str = "convert";
/// The job that tests an installed package.
pub const JOB_TEST: &str = "test";

/// The racing lines a circuit's conversion works out for the AI (`{ "lines" }`): how long it searches for them. A
/// circuit always gets a line the AI drives; the search makes it a fast one. `quick`: no search, the
/// minimum-curvature line (about a minute a circuit; the AI clearly slower).
pub const LINES_QUICK: &str = "quick";
/// The light search, one sweep a line (a few minutes a layout). A page that names no mode gets it, as every launcher
/// before the modes did.
pub const LINES_GOOD: &str = "good";
/// The full search, as the game's own circuits get (a few times longer).
pub const LINES_BEST: &str = "best";

/// The text files carried into an item's folder from the folders around it (readmes and licences): at most this many,
/// each at most [`MAX_TEXT_BYTES`].
pub const MAX_TEXTS: usize = 8;
/// The largest text file carried into an item's folder.
pub const MAX_TEXT_BYTES: u64 = 256 << 10;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

// ---------------------------------------------------------------------------------------------------------------------
// The status

/// Where a job, or a step of one, is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    /// Under way
    #[default]
    Running,
    /// Ended well
    Done,
    /// Ended with an error
    Failed,
    /// Stopped by the player (or the launcher closing)
    Cancelled,
}

/// One thing a job did or does: the launcher's own (by [`JobStep::id`]: `"unpack"`, `"copy"`, `"convert"`, `"check"`)
/// or the converter's (its `==> <step>` lines, by [`JobStep::title`]).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct JobStep {
    /// The launcher's step.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub id: String,
    /// The converter's step.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub title: String,
    /// What the launcher's step works on: the item's folder name.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
    /// Where it is.
    pub state: JobState,
}

/// The converter's last `progress: <n>% <what>` line in the running step.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct JobProgress {
    /// 0 to 100 (a whole number is written as one, as Go writes it).
    #[serde(serialize_with = "go_float")]
    pub percent: f64,
    /// What it is doing.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub what: String,
}

fn go_float<S: Serializer>(x: &f64, s: S) -> Result<S::Ok, S::Error> {
    if x.fract() == 0.0 && x.abs() < 1e15 {
        return s.serialize_i64(*x as i64);
    }
    s.serialize_f64(*x)
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

fn is_zero_i64(n: &i64) -> bool {
    *n == 0
}

/// What the Mods panel polls (`GET /__launcher/convert`'s `job`): the running or last job, with Go's field names, and
/// the empty ones left out as Go's `omitempty` leaves them (`log` is always a list).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct JobStatus {
    /// Counts the launcher's jobs from 1.
    pub id: u64,
    /// [`JOB_TOOLCHAIN`], [`JOB_CONVERT`] or [`JOB_TEST`].
    #[serde(rename = "type")]
    pub job_type: String,
    /// Where it is.
    pub state: JobState,
    /// The import folder's entry it converts.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub folder: String,
    /// What that entry's (first) item is (`KIND_*`).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub kind: String,
    /// What it is doing: `"uv"`, `"node"` (downloading), `"python"` (uv fetching Python and the packages),
    /// `"unpack"`, `"copy"`, `"convert"`, `"check"`, `"test"`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub step: String,
    /// Bytes downloaded, copied or unpacked in the step.
    #[serde(skip_serializing_if = "is_zero")]
    pub done: u64,
    /// Of how many.
    #[serde(skip_serializing_if = "is_zero")]
    pub total: u64,
    /// When it started, in milliseconds since 1970.
    #[serde(rename = "startedAt")]
    pub started_at: i64,
    /// When it ended.
    #[serde(rename = "endedAt", skip_serializing_if = "is_zero_i64")]
    pub ended_at: i64,
    /// Why it failed.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub error: String,
    /// The tail of the programs' output ([`LOG_TAIL`] lines).
    pub log: Vec<String>,
    /// How many lines there have been.
    #[serde(rename = "logLines")]
    pub log_lines: usize,
    /// The mod packages the conversion wrote or changed, with their credits and licences.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub packages: Vec<ConvertedPackage>,
    /// The package check's failures (and a test's `problem:` lines).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub problems: Vec<String>,
    /// The lines of the log about the source's licence.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
    /// The converted item's path in the folder (empty for the folder itself, or when it converts all it holds).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub item: String,
    /// The racing-line mode a conversion with a circuit in it runs.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub lines: String,
    /// What the job did and does, in order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<JobStep>,
    /// The converter's progress in the running step.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<JobProgress>,
    /// The converter's `warning:` lines.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    /// The converter's `done:` line.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub summary: String,
    /// Its `failed:` line on a failure, which [`JobStatus::error`] then carries too.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub reason: String,
    /// The installed package a test drives.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub package: String,
    /// What the test found, a sentence each (its `result:` lines).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub results: Vec<String>,
}

impl JobStatus {
    /// Ends the running step (done) and starts another. The converter's first step takes the place of the launcher's
    /// own `"convert"`, which stands for the converter only while it says nothing of its own steps.
    fn start_step(&mut self, mut step: JobStep) {
        self.end_step(JobState::Done);
        if step.id.is_empty() && self.steps.last().is_some_and(|last| last.id == "convert") {
            self.steps.pop();
        }
        step.state = JobState::Running;
        self.steps.push(step);
        if self.steps.len() > MAX_STEPS {
            let over = self.steps.len() - MAX_STEPS;
            self.steps.drain(..over);
        }
        self.progress = None;
    }

    /// Ends the running step, if there is one.
    fn end_step(&mut self, state: JobState) {
        if let Some(last) = self.steps.last_mut().filter(|s| s.state == JobState::Running) {
            last.state = state;
        }
    }

    /// Takes in one line the converter said.
    fn apply(&mut self, line: ConverterLine) {
        match line {
            ConverterLine::Step(title) => self.start_step(JobStep { title, ..JobStep::default() }),
            ConverterLine::Progress(percent, what) => self.progress = Some(JobProgress { percent, what }),
            ConverterLine::Warning(w) => {
                if !self.warnings.contains(&w) && self.warnings.len() < MAX_WARNINGS {
                    self.warnings.push(w);
                }
            }
            ConverterLine::Done(summary) => self.summary = summary,
            ConverterLine::Failed(reason) => self.reason = reason,
            ConverterLine::Result(r) => {
                if self.results.len() < MAX_WARNINGS {
                    self.results.push(r);
                }
            }
            ConverterLine::Problem(p) => {
                if !self.problems.contains(&p) && self.problems.len() < MAX_WARNINGS {
                    self.problems.push(p);
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Errors

/// Why a job didn't start, each with the HTTP answer `launcher/api.go`'s `answerStart` gives it
/// ([`JobError::http_status`]). The text is Go's.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum JobError {
    /// A job is asked for while one runs.
    Busy,
    /// The converter's tools aren't downloaded yet.
    NotReady,
    /// Not a folder in the import folder.
    BadImportArg,
    /// That circuit or car isn't in it any more.
    NoItem,
    /// Not a package in the mods folder.
    BadPackage,
    /// The racing lines aren't `quick`, `good` or `best`.
    BadLines,
    /// The launcher is still reading an archive.
    Scanning,
    /// The converter knows no importer for it.
    NoImporter,
    /// A folder to convert holds a link (the whole message).
    Link(String),
    /// The release has no converter.
    NoConverter,
    /// Nothing is pinned for this system.
    Unsupported,
    /// Anything else (the whole message).
    Refused(String),
}

impl JobError {
    /// The HTTP status and the API's error code for it, as `answerStart` answers.
    #[must_use]
    pub fn http_status(&self) -> (u16, &'static str) {
        match self {
            Self::Busy => (409, "busy"),
            Self::NotReady => (409, "not-ready"),
            Self::BadImportArg => (400, "bad-folder"),
            Self::NoItem => (400, "no-item"),
            Self::BadPackage => (400, "bad-package"),
            Self::BadLines => (400, "bad-lines"),
            Self::Scanning => (409, "scanning"),
            Self::NoImporter => (422, "no-importer"),
            Self::Link(_) => (422, "link"),
            Self::NoConverter => (404, "no-converter"),
            Self::Unsupported => (501, "unsupported"),
            Self::Refused(_) => (422, "refused"),
        }
    }
}

impl fmt::Display for JobError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Busy => f.write_str("a conversion or download is already running"),
            Self::NotReady => f.write_str("the converter's tools aren't downloaded yet"),
            Self::BadImportArg => ImportError::BadImportArg.fmt(f),
            Self::NoItem => ImportError::NoItem.fmt(f),
            Self::BadPackage => f.write_str("not a package in the mods folder"),
            Self::BadLines => f.write_str(r#"the racing lines are "quick", "good" or "best""#),
            Self::Scanning => ImportError::Scanning.fmt(f),
            Self::NoImporter => ImportError::NoImporter.fmt(f),
            Self::NoConverter => f.write_str("this launcher has no converter (converter/ beside it)"),
            Self::Unsupported => f.write_str("the converter's downloads aren't available for this computer's system"),
            Self::Link(msg) | Self::Refused(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for JobError {}

// ---------------------------------------------------------------------------------------------------------------------
// One job

/// How a job's work was ended from outside.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ended {
    /// Cancelled (the player, or the launcher closing)
    Cancelled,
    /// Past [`JobsConfig::max_job_time`]
    TimedOut,
}

/// The switch that stops a job's work: its programs, its copying and unpacking, its downloads. The first reason it is
/// set for is the one that counts.
struct Ctl {
    stop: AtomicBool,
    why: AtomicU8,
    downloads: Cancel,
}

impl Ctl {
    fn new() -> Self {
        Self { stop: AtomicBool::new(false), why: AtomicU8::new(0), downloads: Cancel::new() }
    }

    fn end(&self, why: Ended) {
        let code = match why {
            Ended::Cancelled => 1,
            Ended::TimedOut => 2,
        };
        let _ = self.why.compare_exchange(0, code, Ordering::SeqCst, Ordering::SeqCst);
        self.stop.store(true, Ordering::SeqCst);
        self.downloads.cancel();
    }

    fn ended(&self) -> Option<Ended> {
        match self.why.load(Ordering::SeqCst) {
            1 => Some(Ended::Cancelled),
            2 => Some(Ended::TimedOut),
            _ => None,
        }
    }
}

/// What a job's work returns when it was stopped (the job's state says how it ended, not this).
const STOPPED: &str = "context canceled";

/// A job: its status, its log and its switch.
struct Job {
    status: Mutex<JobStatus>,
    log: Arc<RingLog>,
    ctl: Ctl,
    done: Mutex<bool>,
    done_cv: Condvar,
}

impl Job {
    fn update(&self, f: impl FnOnce(&mut JobStatus)) {
        f(&mut lock(&self.status));
    }

    fn running(&self) -> bool {
        lock(&self.status).state == JobState::Running
    }

    /// Its status, with the log's tail.
    fn snapshot(&self) -> JobStatus {
        let mut s = lock(&self.status).clone();
        let (log, lines) = self.log.tail(LOG_TAIL);
        s.log = log;
        s.log_lines = lines;
        s
    }

    /// Whether its work has been stopped.
    fn stopped(&self) -> bool {
        self.ctl.ended().is_some()
    }

    /// Ends it: done when the work did all it had to, cancelled when it was cancelled, else failed with why.
    fn finish(&self, result: Result<(), String>, max_job_time: Duration) {
        {
            let mut s = lock(&self.status);
            s.ended_at = now_ms();
            s.progress = None;
            match (result, self.ctl.ended()) {
                (Ok(()), _) => {
                    s.state = JobState::Done;
                    s.end_step(JobState::Done);
                }
                (Err(_), Some(Ended::Cancelled)) => {
                    s.state = JobState::Cancelled;
                    s.end_step(JobState::Cancelled);
                }
                (Err(e), why) => {
                    s.state = JobState::Failed;
                    s.end_step(JobState::Failed);
                    s.error = if why == Some(Ended::TimedOut) {
                        format!("it ran for {}, the longest a conversion may take, and was stopped: nothing was made. Details shows the step it was on", go_duration_trimmed(max_job_time))
                    } else {
                        e
                    };
                }
            }
        }
        *lock(&self.done) = true;
        self.done_cv.notify_all();
    }

    /// Waits up to `timeout` for its work to end; whether it has.
    fn wait_done(&self, timeout: Duration) -> bool {
        let done = lock(&self.done);
        let (done, _) = self.done_cv.wait_timeout_while(done, timeout, |d| !*d).unwrap_or_else(PoisonError::into_inner);
        *done
    }

    /// Hears the converter's output as it comes, into the job's steps, progress, warnings and last word.
    fn converter_hook(self: &Arc<Self>) -> LineHook {
        let job = Arc::downgrade(self);
        Arc::new(move |line: &str| {
            if let (Some(job), Some(l)) = (job.upgrade(), parse_converter_line(line)) {
                job.update(|s| s.apply(l));
            }
        })
    }

    /// Why a conversion or a test failed, in the player's words: the converter's own `failed:` line, else the last
    /// line of the log that reads as an error's message, never a traceback's frames.
    fn failure(&self, lines: &[String], err: &RunError) -> String {
        let mut reason = lock(&self.status).reason.clone();
        if reason.is_empty() {
            reason = last_error_line(lines);
        }
        if reason.is_empty() {
            return format!("the converter stopped with an error ({err}): the details say where");
        }
        self.update(|s| s.reason.clone_from(&reason));
        reason
    }
}

/// A duration as Go writes it (`3h0m0s`, `1m30s`, `5s`, `300ms`), less its zero seconds and then zero minutes
/// (`3h`), as `launcher/jobs.go` says the time limit.
fn go_duration_trimmed(d: Duration) -> String {
    let s = if d < Duration::from_secs(1) {
        format!("{}ms", d.as_millis())
    } else {
        let secs = d.as_secs();
        let (h, m, s) = (secs / 3600, secs / 60 % 60, secs % 60);
        let ms = d.subsec_millis();
        let sec = if ms == 0 { format!("{s}s") } else { format!("{s}.{}s", format!("{ms:03}").trim_end_matches('0')) };
        if h > 0 {
            format!("{h}h{m}m{sec}")
        } else if m > 0 {
            format!("{m}m{sec}")
        } else {
            sec
        }
    };
    // Go trims the text ("0s", then "0m"); only a zero unit is taken off here, so "1m30s" stays whole
    let s = if s.ends_with("m0s") { &s[..s.len() - 2] } else { &s };
    if s.ends_with("h0m") { &s[..s.len() - 2] } else { s }.to_owned()
}

// ---------------------------------------------------------------------------------------------------------------------
// The jobs

/// Everything [`Jobs`] is made from.
#[derive(Clone)]
pub struct JobsConfig {
    /// The import folder.
    pub import_dir: PathBuf,
    /// The mods folder, where conversions write their packages.
    pub mods_dir: PathBuf,
    /// The release's converter (`None`: the release has none).
    pub converter: Option<ConverterInfo>,
    /// The converter's toolchain.
    pub toolchain: Arc<Toolchain>,
    /// The launcher's own address (`http://127.0.0.1:<port>`), which serves the site's mirror: the converter reads
    /// hosted files it needs from it (RISE Motordrome's track data for a car's wheel-force fit), never from a copy of
    /// its own (`LIBRECORSA_SITE`). `None`: none passed on.
    pub site: Option<String>,
    /// The bounds on what an item unpacks, the archives the scanner reads, and the files a copy walks.
    pub limits: Limits,
    /// How long a stopped program has to finish before it is killed.
    pub kill_grace: Duration,
    /// The longest a job may run.
    pub max_job_time: Duration,
    /// How long a conversion's start waits for an archive to be read before it answers [`JobError::Scanning`].
    pub convert_wait: Duration,
}

impl JobsConfig {
    /// The launcher's settings.
    #[must_use]
    pub fn new(import_dir: PathBuf, mods_dir: PathBuf, converter: Option<ConverterInfo>, toolchain: Arc<Toolchain>) -> Self {
        Self { import_dir, mods_dir, converter, toolchain, site: None, limits: Limits::default(), kill_grace: KILL_GRACE, max_job_time: MAX_JOB_TIME, convert_wait: CONVERT_WAIT }
    }
}

struct State {
    next: u64,
    last: Option<Arc<Job>>,
}

struct Shared {
    import_dir: PathBuf,
    mods_dir: PathBuf,
    conv: Option<ConverterInfo>,
    tc: Arc<Toolchain>,
    scanner: ArchiveScanner,
    site: Option<String>,
    limits: Limits,
    kill_grace: Duration,
    max_job_time: Duration,
    convert_wait: Duration,
    /// The runtime the launcher runs on, when it was made on one: the toolchain's downloads run on it
    rt: Option<Handle>,
    state: Mutex<State>,
}

/// The converter's jobs for one launcher: one runs at a time. Clones share them.
#[derive(Clone)]
pub struct Jobs {
    sh: Arc<Shared>,
}

impl fmt::Debug for Jobs {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Jobs").field("import_dir", &self.sh.import_dir).field("mods_dir", &self.sh.mods_dir).finish_non_exhaustive()
    }
}

impl Jobs {
    /// The jobs of a launcher with the default limits. Make it on the async runtime, so the toolchain's downloads
    /// run there (otherwise each download job makes a runtime of its own).
    #[must_use]
    pub fn new(import_dir: PathBuf, mods_dir: PathBuf, converter: Option<ConverterInfo>, toolchain: Arc<Toolchain>) -> Self {
        Self::with_config(JobsConfig::new(import_dir, mods_dir, converter, toolchain))
    }

    /// The jobs `config` describes.
    #[must_use]
    pub fn with_config(config: JobsConfig) -> Self {
        let tc = Arc::clone(&config.toolchain);
        let cleared = Arc::new(Once::new());
        // A private folder in the toolchain's folder (this user's alone, on a disk with room) to unpack an archive
        // found inside an archive into, to be read. What an earlier launcher left there goes the first time.
        let peek = move || -> std::io::Result<PathBuf> {
            tc.make_dir()?;
            let base = tc.dir().join("peek");
            cleared.call_once(|| {
                let _ = remove_any(&base);
            });
            private_dir_builder(true).create(&base)?;
            make_temp_dir(&base, "scan-")
        };
        let scanner = ArchiveScanner::with_limits(config.import_dir.clone(), Some(Box::new(peek)), config.limits.clone());
        Self {
            sh: Arc::new(Shared {
                import_dir: config.import_dir,
                mods_dir: config.mods_dir,
                conv: config.converter,
                tc: config.toolchain,
                scanner,
                site: config.site.filter(|s| !s.is_empty()),
                limits: config.limits,
                kill_grace: config.kill_grace,
                max_job_time: config.max_job_time,
                convert_wait: config.convert_wait,
                rt: Handle::try_current().ok(),
                state: Mutex::new(State { next: 0, last: None }),
            }),
        }
    }

    /// The import folder.
    #[must_use]
    pub fn import_dir(&self) -> &Path {
        &self.sh.import_dir
    }

    /// The mods folder.
    #[must_use]
    pub fn mods_dir(&self) -> &Path {
        &self.sh.mods_dir
    }

    /// The release's converter.
    #[must_use]
    pub fn converter(&self) -> Option<&ConverterInfo> {
        self.sh.conv.as_ref()
    }

    /// The toolchain.
    #[must_use]
    pub fn toolchain(&self) -> &Arc<Toolchain> {
        &self.sh.tc
    }

    /// What the toolchain needs to be for this converter.
    #[must_use]
    pub fn needs(&self) -> Option<ConverterNeeds<'_>> {
        self.sh.needs()
    }

    /// What the Mods panel shows of the toolchain (`tc.info(conv)`: the imports list's and the convert status's
    /// `toolchain`). It may read the programs once: call it off the async runtime's threads.
    #[must_use]
    pub fn toolchain_info(&self) -> ToolchainInfo {
        self.sh.tc.info(self.needs().as_ref())
    }

    /// What reads the archives in the import folder (for the imports list).
    #[must_use]
    pub fn scanner(&self) -> &ArchiveScanner {
        &self.sh.scanner
    }

    /// The folder conversions copy and unpack into (`<toolchain>/staging`).
    #[must_use]
    pub fn staging_dir(&self) -> PathBuf {
        self.sh.staging_dir()
    }

    /// The running or last job's status (`None` before the first). Cheap: no file is read.
    #[must_use]
    pub fn status(&self) -> Option<JobStatus> {
        let last = lock(&self.sh.state).last.clone();
        last.map(|j| j.snapshot())
    }

    /// Whether a job runs.
    #[must_use]
    pub fn running(&self) -> bool {
        lock(&self.sh.state).last.as_ref().is_some_and(|j| j.running())
    }

    /// Stops the running job (its programs and theirs); false when none runs.
    pub fn cancel_running(&self) -> bool {
        let job = lock(&self.sh.state).last.clone();
        match job {
            Some(j) if j.running() => {
                j.ctl.end(Ended::Cancelled);
                true
            }
            _ => false,
        }
    }

    /// Stops a running job and the archives being read, and waits a little for the job's programs to go.
    pub fn close(&self) {
        self.sh.scanner.close();
        let job = lock(&self.sh.state).last.clone();
        if let Some(j) = job {
            j.ctl.end(Ended::Cancelled);
            j.wait_done(self.sh.kill_grace + Duration::from_secs(2));
        }
    }

    /// Begins a job unless one runs: `work` runs on a thread of its own. The status answered is the job's as it
    /// started, so it says "running" whatever happens next: the panel watches the job by it.
    fn start<F>(&self, job_type: &str, folder: &str, kind: &str, work: F) -> Result<JobStatus, JobError>
    where
        F: FnOnce(&Shared, &Arc<Job>) -> Result<(), String> + Send + 'static,
    {
        let job = {
            let mut st = lock(&self.sh.state);
            if st.last.as_ref().is_some_and(|j| j.running()) {
                return Err(JobError::Busy);
            }
            st.next += 1;
            let status = JobStatus { id: st.next, job_type: job_type.to_owned(), state: JobState::Running, folder: folder.to_owned(), kind: kind.to_owned(), started_at: now_ms(), ..JobStatus::default() };
            let job = Arc::new(Job { status: Mutex::new(status), log: Arc::new(RingLog::new(LOG_LINES)), ctl: Ctl::new(), done: Mutex::new(false), done_cv: Condvar::new() });
            st.last = Some(Arc::clone(&job));
            job
        };
        let started = job.snapshot();

        // The time limit: a watcher that stops the job once it is over, and goes when the job ends first
        let (ended_tx, ended_rx) = mpsc::channel::<()>();
        let (watched, max) = (Arc::clone(&job), self.sh.max_job_time);
        let _ = std::thread::Builder::new().name("lc-job-limit".into()).spawn(move || {
            if let Err(RecvTimeoutError::Timeout) = ended_rx.recv_timeout(max) {
                watched.ctl.end(Ended::TimedOut);
            }
        });

        let (sh, worker) = (Arc::clone(&self.sh), Arc::clone(&job));
        let spawned = std::thread::Builder::new().name("lc-job".into()).spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&sh, &worker))).unwrap_or_else(|_| Err("the job stopped unexpectedly".into()));
            drop(ended_tx);
            worker.finish(result, sh.max_job_time);
        });
        if let Err(e) = spawned {
            job.finish(Err(e.to_string()), self.sh.max_job_time);
        }
        Ok(started)
    }

    /// Downloads uv and Node, and has uv fetch Python and the converter's packages. With `repair`, `toolchain.json`,
    /// `python/` and `uv-cache/` are cleared first, for a clean reinstall.
    ///
    /// # Errors
    /// [`JobError::NoConverter`], [`JobError::Unsupported`] or [`JobError::Busy`].
    pub fn start_toolchain(&self, repair: bool) -> Result<JobStatus, JobError> {
        if self.sh.conv.is_none() {
            return Err(JobError::NoConverter);
        }
        if !self.sh.tc.is_supported() {
            return Err(JobError::Unsupported);
        }
        let rt = Handle::try_current().ok().or_else(|| self.sh.rt.clone());
        self.start(JOB_TOOLCHAIN, "", "", move |sh, job| sh.toolchain_work(job, repair, rt))
    }

    /// Drives the installed package `id` with the mod tool's checks (`mod-tool test <mods>/<id>`: its cars on a pad,
    /// their sound's level, an AI lap of each circuit), the result in plain words. It reads the package and writes
    /// nothing. It reads the toolchain's programs once: call it off the async runtime's threads.
    ///
    /// # Errors
    /// [`JobError::NoConverter`], [`JobError::Busy`], [`JobError::BadPackage`] (not a package folder with a
    /// `mod.json`, or a link), [`JobError::NotReady`].
    pub fn start_test(&self, id: &str) -> Result<JobStatus, JobError> {
        let Some(needs) = self.needs() else {
            return Err(JobError::NoConverter);
        };
        if self.running() {
            return Err(JobError::Busy);
        }
        if !is_package_id(id) {
            return Err(JobError::BadPackage);
        }
        let root = ConfinedDir::open(&self.sh.mods_dir).map_err(|_| JobError::BadPackage)?;
        let folder = root.lstat(id);
        let manifest = root.lstat(&format!("{id}/mod.json"));
        match (folder, manifest) {
            (Ok(f), Ok(m)) if f.is_dir() && !is_link(&f) && m.is_file() && !is_link(&m) => {}
            _ => return Err(JobError::BadPackage),
        }
        if !self.sh.tc.ready(Some(&needs)) {
            return Err(JobError::NotReady);
        }
        let id = id.to_owned();
        self.start(JOB_TEST, "", "", move |sh, job| sh.test_work(job, &id))
    }

    /// Converts what an entry of the import folder (`name`, as listed) holds into packages in the mods folder: the
    /// item at `item` when given, else every item in it, one after another. `lines` is the racing-line mode for its
    /// circuits (empty: [`LINES_GOOD`]). The entry is checked here; each item is then copied (its plain files and
    /// folders only) or unpacked into a folder of the launcher's own that no one else can write to, and the copy is
    /// converted. It may wait up to [`JobsConfig::convert_wait`] for an archive to be read, and walks the folder: call it off the
    /// async runtime's threads.
    ///
    /// # Errors
    /// [`JobError::NoConverter`], [`JobError::BadLines`], [`JobError::Busy`], [`JobError::BadImportArg`],
    /// [`JobError::Scanning`], [`JobError::NoItem`], [`JobError::NoImporter`], [`JobError::Link`] (a link in a folder),
    /// [`JobError::NotReady`], or [`JobError::Refused`] for anything else (an archive's problem, a folder that can't
    /// be read).
    pub fn start_convert(&self, name: &str, item: Option<&str>, lines: &str) -> Result<JobStatus, JobError> {
        let Some(conv) = &self.sh.conv else {
            return Err(JobError::NoConverter);
        };
        let lines = if lines.is_empty() { LINES_GOOD } else { lines };
        if ![LINES_QUICK, LINES_GOOD, LINES_BEST].contains(&lines) {
            return Err(JobError::BadLines);
        }
        // A second press while one runs is told so, before anything else about it (the toolchain may be downloading)
        if self.running() {
            return Err(JobError::Busy);
        }
        if !valid_import_name(name) {
            return Err(JobError::BadImportArg);
        }
        let root = ConfinedDir::open(&self.sh.import_dir).map_err(|e| JobError::Refused(e.to_string()))?;
        let info = match root.lstat(name) {
            Ok(m) if !is_link(&m) && (m.is_dir() || m.is_file()) => m,
            _ => return Err(JobError::BadImportArg),
        };
        if info.is_file() && root.read_head(name, 8).and_then(|h| sniff_archive(&h)).is_none() {
            return Err(JobError::BadImportArg);
        }
        let entry = detect_import(&root, name, &conv.importers, &self.sh.scanner, Instant::now() + self.sh.convert_wait);
        if entry.scanning {
            return Err(JobError::Scanning);
        }
        let mut items = entry.items;
        if let Some(path) = item {
            let Some(i) = items.iter().position(|it| it.path == path) else {
                return Err(JobError::NoItem);
            };
            items = vec![items.swap_remove(i)];
        }
        if items.is_empty() {
            if !entry.problem.is_empty() {
                return Err(JobError::Refused(format!("{name}: {}", entry.problem)));
            }
            return Err(JobError::NoImporter);
        }
        for it in &items {
            if !it.available {
                return Err(JobError::NoImporter);
            }
            // A folder on disk is converted from a copy, which a link inside it could fill from anywhere
            if !it.in_archive && info.is_dir() {
                let path = join_item_path(name, &it.path);
                check_import_tree(&root, &path).map_err(|e| match e {
                    ImportError::Link { .. } => JobError::Link(e.to_string()),
                    ImportError::Io(io) => JobError::Refused(format!("{path} {io}")),
                    other => JobError::Refused(other.to_string()),
                })?;
            }
        }
        let needs = ConverterNeeds { python: &conv.python.version, packages: &conv.requirements_hash };
        if !self.sh.tc.ready(Some(&needs)) {
            return Err(JobError::NotReady);
        }
        let kind = items[0].kind.clone();
        let (folder, item, lines) = (name.to_owned(), item.map(str::to_owned), lines.to_owned());
        self.start(JOB_CONVERT, name, &kind, move |sh, job| sh.convert_work(job, &folder, item.as_deref(), &items, &lines))
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The work

/// The mod tool's options for a racing-line mode, for the importers that make circuits (none for a car).
#[must_use]
pub fn line_flags(kind: &str, lines: &str) -> &'static [&'static str] {
    if !is_circuit_kind(kind) {
        return &[];
    }
    match lines {
        LINES_QUICK => &["--no-line-opt"],
        LINES_BEST => &["--best-lines"],
        _ => &[],
    }
}

fn is_circuit_kind(kind: &str) -> bool {
    [KIND_AC_TRACK, KIND_SD_TRACK, KIND_BLENDER_TRACK].contains(&kind)
}

/// Clears the converter's working folders when dropped (what a stopped conversion left).
struct ClearWork<'a>(&'a ConverterInfo);

impl Drop for ClearWork<'_> {
    fn drop(&mut self) {
        self.0.clear_work();
    }
}

impl Shared {
    fn needs(&self) -> Option<ConverterNeeds<'_>> {
        self.conv.as_ref().map(|c| ConverterNeeds { python: &c.python.version, packages: &c.requirements_hash })
    }

    fn staging_dir(&self) -> PathBuf {
        self.tc.dir().join("staging")
    }

    /// Runs one of the toolchain's programs, in the converter's folder, its output into `log`.
    fn run_tool(&self, job: &Job, log: &Arc<RingLog>, tool: Tool, args: &[OsString]) -> Result<(), RunError> {
        let Some(conv) = &self.conv else {
            return Err(RunError::Failed(JobError::NoConverter.to_string()));
        };
        let cmd = self.tc.command(tool, args, &conv.dir, self.site.as_deref()).map_err(|e| RunError::Failed(e.to_string()))?;
        run_program(cmd, log, &job.ctl.stop, self.kill_grace, &mut Vec::new())
    }

    /// The mod tool's script.
    fn mod_tool(conv: &ConverterInfo) -> PathBuf {
        let mut p = conv.dir.clone();
        p.extend(conv.mod_tool.split('/'));
        p
    }

    /// Runs a future (a download) from the job's thread.
    fn block_on<F: Future>(rt: Option<&Handle>, f: F) -> Result<F::Output, String> {
        // A current-thread runtime runs its drivers only on its own thread: a download needs one that runs them
        if let Some(h) = rt.filter(|h| h.runtime_flavor() == RuntimeFlavor::MultiThread) {
            return Ok(h.block_on(f));
        }
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|e| e.to_string())?;
        Ok(rt.block_on(f))
    }

    fn toolchain_work(&self, job: &Arc<Job>, repair: bool, rt: Option<Handle>) -> Result<(), String> {
        let Some(conv) = &self.conv else {
            return Err(JobError::NoConverter.to_string());
        };
        if repair {
            job.log.add("Clearing existing Python installation and uv cache before reinstalling.");
            self.tc.clear_python_state().map_err(|e| e.to_string())?;
        }
        for p in self.tc.downloads().map(Clone::clone) {
            job.update(|s| {
                s.step.clone_from(&p.name);
                s.done = 0;
                s.total = p.size;
            });
            job.log.add(format!("{} {}: {} (SHA-256 {})", p.name, p.version, p.url, p.sha256));
            let progress_job = Arc::clone(job);
            let progress = move |done: u64| progress_job.update(|s| s.done = done);
            Self::block_on(rt.as_ref(), self.tc.install(&p, &progress, &job.ctl.downloads))?.map_err(|e| e.to_string())?;
            job.log.add(format!("{} {}: verified and installed in {}", p.name, p.version, self.tc.component_dir(&p).display()));
        }
        job.update(|s| {
            s.step = "python".into();
            s.done = 0;
            s.total = 0;
        });
        let python = &conv.python.version;
        // Only into the toolchain folder: no `python3.x` on the player's PATH, nothing in the Windows registry
        let args: Vec<OsString> = ["python", "install", "--no-bin", "--no-registry", python].iter().map(OsString::from).collect();
        self.run_tool(job, &job.log, Tool::Uv, &args).map_err(|e| format!("uv python install {python}: {e}"))?;
        // The converter's packages, fetched into uv's cache the way runPython (scripts/mods/lib/toolchain.ts) asks for
        // them, so the first conversion finds them there
        for req in &conv.python.requirements {
            let args: Vec<OsString> = ["run", "--python", python, "--no-project", "--with-requirements", req, "python", "-c", "pass"].iter().map(OsString::from).collect();
            self.run_tool(job, &job.log, Tool::Uv, &args).map_err(|e| format!("the packages in {req}: {e}"))?;
        }
        let needs = ConverterNeeds { python, packages: &conv.requirements_hash };
        self.tc.mark_ready(&needs).map_err(|e| e.to_string())?;
        job.log.add("The converter is ready.");
        Ok(())
    }

    fn test_work(&self, job: &Arc<Job>, id: &str) -> Result<(), String> {
        let Some(conv) = &self.conv else {
            return Err(JobError::NoConverter.to_string());
        };
        job.update(|s| {
            s.package = id.to_owned();
            s.step = "test".into();
        });
        let args = [Self::mod_tool(conv).into_os_string(), "test".into(), self.mods_dir.join(id).into_os_string()];
        job.log.set_hook(Some(job.converter_hook()));
        let run = self.run_tool(job, &job.log, Tool::Node, &args);
        job.log.set_hook(None);
        if job.stopped() {
            return Err(STOPPED.into());
        }
        if let Err(e) = run {
            let (lines, _) = job.log.tail(job.log.max());
            return Err(job.failure(&lines, &e));
        }
        Ok(())
    }

    fn convert_work(&self, job: &Arc<Job>, name: &str, item: Option<&str>, items: &[ImportItem], lines: &str) -> Result<(), String> {
        let circuits = items.iter().any(|it| is_circuit_kind(&it.kind));
        job.update(|s| {
            if let Some(item) = item {
                s.item = item.to_owned();
            }
            if circuits {
                s.lines = lines.to_owned();
            }
        });
        for it in items {
            self.convert_item(job, name, it, lines)?;
        }
        Ok(())
    }

    /// Stages one item, converts it with the mod tool and checks what it wrote.
    fn convert_item(&self, job: &Arc<Job>, name: &str, it: &ImportItem, line_mode: &str) -> Result<(), String> {
        let Some(conv) = &self.conv else {
            return Err(JobError::NoConverter.to_string());
        };
        let step_id = if it.in_archive { "unpack" } else { "copy" };
        job.update(|s| {
            s.step = step_id.into();
            s.done = 0;
            s.total = 0;
            s.start_step(JobStep { id: step_id.into(), name: it.name.clone(), ..JobStep::default() });
        });
        let staged = stage::stage_item(self, job, name, it)?;
        let mut source = staged.path.clone();
        if !it.file.is_empty() {
            source.extend(it.file.split('/'));
        }

        job.update(|s| {
            s.step = "convert".into();
            s.done = 0;
            s.total = 0;
            s.start_step(JobStep { id: "convert".into(), name: it.name.clone(), ..JobStep::default() });
        });
        // What a stopped conversion left, before and after
        conv.clear_work();
        let _clear = ClearWork(conv);
        let before = snapshot_packages(&self.mods_dir);
        let mod_tool = Self::mod_tool(conv).into_os_string();
        let mut args: Vec<OsString> = vec![mod_tool.clone(), "import".into(), it.kind.clone().into(), source.into_os_string(), "--out".into(), self.mods_dir.clone().into_os_string()];
        args.extend(line_flags(&it.kind, line_mode).iter().map(OsString::from));
        job.log.set_hook(Some(job.converter_hook()));
        let run = self.run_tool(job, &job.log, Tool::Node, &args);
        job.log.set_hook(None);
        let pkgs = changed_packages(&self.mods_dir, &before);
        let (lines, _) = job.log.tail(job.log.max());
        let notes = licence_lines(&lines);
        // Each package written is checked as the game will take it (`mod-tool check`), whatever the importer said
        let mut problems = Vec::new();
        if !job.stopped() && !pkgs.is_empty() {
            job.update(|s| {
                s.step = "check".into();
                if run.is_ok() {
                    s.start_step(JobStep { id: "check".into(), name: it.name.clone(), ..JobStep::default() });
                }
            });
            for p in &pkgs {
                let check = Arc::new(RingLog::new(CHECK_LOG_LINES));
                let args = [mod_tool.clone(), "check".into(), self.mods_dir.join(&p.id).into_os_string()];
                let result = self.run_tool(job, &check, Tool::Node, &args);
                let (out, _) = check.tail(check.max());
                for l in &out {
                    job.log.add(l.clone());
                }
                let found = check_problems(&out);
                if !found.is_empty() {
                    problems.extend(found);
                } else if let Err(e) = result {
                    problems.push(format!("{}: the check failed ({e})", p.id));
                }
            }
        }
        job.update(|s| {
            for p in &pkgs {
                match s.packages.iter_mut().find(|q| q.id == p.id) {
                    Some(q) => *q = p.clone(),
                    None => s.packages.push(p.clone()),
                }
            }
            let mut all = std::mem::take(&mut s.problems);
            all.extend(problems.iter().cloned());
            s.problems = cap_lines(all, 40);
            for n in &notes {
                if !s.notes.contains(n) {
                    s.notes.push(n.clone());
                }
            }
            s.notes.truncate(20);
        });
        if job.stopped() {
            return Err(STOPPED.into());
        }
        if let Err(e) = run {
            return Err(job.failure(&lines, &e));
        }
        if pkgs.is_empty() {
            return Err("the converter finished without writing a package".into());
        }
        if !problems.is_empty() {
            return Err("the package has problems: the game won't load what they touch".into());
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Folders

/// Removes a file, a link (never what it leads to) or a folder with everything in it; one not there is fine.
fn remove_any(path: &Path) -> std::io::Result<()> {
    let m = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let result = if m.is_dir() && !is_link(&m) {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path).or_else(|_| std::fs::remove_dir(path))
    };
    match result {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Makes folders for this user alone (`0700` on unix).
fn private_dir_builder(recursive: bool) -> std::fs::DirBuilder {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(recursive);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        b.mode(0o700);
    }
    b
}

/// Makes a new private folder in `base` named `<prefix><random>` (Go's `os.MkdirTemp`).
fn make_temp_dir(base: &Path, prefix: &str) -> std::io::Result<PathBuf> {
    let mut last = None;
    for _ in 0..100 {
        let dir = base.join(format!("{prefix}{}", crate::random_hex(6)));
        match private_dir_builder(false).create(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::other("no free name")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("lc-desktop-jobs-{tag}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn jobs(tag: &str) -> (Jobs, PathBuf) {
        let base = temp(tag);
        let tc = Arc::new(Toolchain::new(base.join("toolchain"), "darwin", "arm64").unwrap());
        (Jobs::new(base.join("import"), base.join("mods"), None, tc), base)
    }

    // Go's TestStartAnswersRunningEvenWhenTheJobEndsAtOnce: the panel watches the job by that answer
    #[test]
    fn start_answers_running_even_when_the_job_ends_at_once() {
        let (js, base) = jobs("start");
        for i in 0..200u64 {
            let failed = i % 2 == 1;
            let st = js.start(JOB_CONVERT, "x", KIND_BLENDER_TRACK, move |_, _| if failed { Err("at once".into()) } else { Ok(()) }).unwrap();
            assert_eq!((st.state, st.id), (JobState::Running, i + 1), "start {i}");
            let last = lock(&js.sh.state).last.clone().unwrap();
            assert!(last.wait_done(Duration::from_secs(10)));
            let end = js.status().unwrap();
            assert_eq!(end.id, st.id);
            assert_eq!(end.state, if failed { JobState::Failed } else { JobState::Done });
            if failed {
                assert_eq!(end.error, "at once");
            }
            assert!(end.ended_at >= end.started_at);
        }
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn one_job_at_a_time_and_cancel() {
        let (js, base) = jobs("busy");
        assert!(js.status().is_none());
        assert!(!js.cancel_running());
        let st = js
            .start(JOB_CONVERT, "x", "", |_, job| {
                while !job.stopped() {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(STOPPED.into())
            })
            .unwrap();
        assert_eq!(js.start(JOB_TEST, "", "", |_, _| Ok(())).unwrap_err(), JobError::Busy);
        assert!(js.running());
        assert!(js.cancel_running());
        let last = lock(&js.sh.state).last.clone().unwrap();
        assert!(last.wait_done(Duration::from_secs(10)));
        let end = js.status().unwrap();
        assert_eq!((end.id, end.state, end.error.as_str()), (st.id, JobState::Cancelled, ""));
        assert!(!js.cancel_running());
        // A panic in the work is a failure, not a job that runs forever
        js.start(JOB_TEST, "", "", |_, _| panic!("boom")).unwrap();
        let last = lock(&js.sh.state).last.clone().unwrap();
        assert!(last.wait_done(Duration::from_secs(10)));
        assert_eq!(js.status().unwrap().state, JobState::Failed);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn the_time_limit_fails_the_job_with_go_s_words() {
        let base = temp("limit");
        let tc = Arc::new(Toolchain::new(base.join("toolchain"), "darwin", "arm64").unwrap());
        let mut cfg = JobsConfig::new(base.join("import"), base.join("mods"), None, tc);
        cfg.max_job_time = Duration::from_millis(100);
        let js = Jobs::with_config(cfg);
        js.start(JOB_CONVERT, "x", "", |_, job| {
            job.update(|s| s.start_step(JobStep { id: "convert".into(), ..JobStep::default() }));
            while !job.stopped() {
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(STOPPED.into())
        })
        .unwrap();
        let last = lock(&js.sh.state).last.clone().unwrap();
        assert!(last.wait_done(Duration::from_secs(10)));
        let end = js.status().unwrap();
        assert_eq!(end.state, JobState::Failed);
        assert_eq!(end.steps[0].state, JobState::Failed);
        assert_eq!(end.error, "it ran for 100ms, the longest a conversion may take, and was stopped: nothing was made. Details shows the step it was on");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn go_durations() {
        assert_eq!(go_duration_trimmed(MAX_JOB_TIME), "3h");
        assert_eq!(go_duration_trimmed(Duration::from_secs(90)), "1m30s");
        assert_eq!(go_duration_trimmed(Duration::from_secs(3 * 3600 + 30 * 60)), "3h30m");
        assert_eq!(go_duration_trimmed(Duration::from_secs(120)), "2m");
        assert_eq!(go_duration_trimmed(Duration::from_secs(3600 + 60)), "1h1m");
        assert_eq!(go_duration_trimmed(Duration::from_millis(1500)), "1.5s");
        assert_eq!(go_duration_trimmed(Duration::from_millis(300)), "300ms");
    }

    // TestConvertSaysItsSteps' second half: a progress past 100% is 100%, and a new step has none yet
    #[test]
    fn steps_and_progress() {
        let mut s = JobStatus::default();
        s.start_step(JobStep { id: "copy".into(), name: "x".into(), ..JobStep::default() });
        s.start_step(JobStep { id: "convert".into(), name: "x".into(), ..JobStep::default() });
        s.apply(parse_converter_line("progress: 140% beyond").unwrap());
        assert_eq!(s.progress, Some(JobProgress { percent: 100.0, what: "beyond".into() }));
        s.apply(parse_converter_line("==> Next").unwrap());
        assert_eq!(s.progress, None);
        // The converter's first step took the place of the launcher's "convert"
        let steps: Vec<(String, String, JobState)> = s.steps.iter().map(|st| (st.id.clone(), st.title.clone(), st.state)).collect();
        assert_eq!(steps, [("copy".into(), String::new(), JobState::Done), (String::new(), "Next".into(), JobState::Running)]);
        for i in 0..100 {
            s.apply(ConverterLine::Step(format!("s{i}")));
            s.apply(ConverterLine::Warning(format!("w{}", i % 50)));
            s.apply(ConverterLine::Result(format!("r{i}")));
            s.apply(ConverterLine::Problem("p".into()));
        }
        assert_eq!((s.steps.len(), s.warnings.len(), s.results.len(), s.problems.len()), (MAX_STEPS, MAX_WARNINGS, MAX_WARNINGS, 1));
        assert_eq!(s.steps[0].title, "s40");
        s.apply(ConverterLine::Done("ok".into()));
        s.apply(ConverterLine::Failed("why".into()));
        assert_eq!((s.summary.as_str(), s.reason.as_str()), ("ok", "why"));
    }

    #[test]
    fn status_json_is_go_s() {
        let s = JobStatus { id: 3, job_type: JOB_CONVERT.into(), folder: "my_circuit".into(), kind: KIND_BLENDER_TRACK.into(), started_at: 17, ..JobStatus::default() };
        assert_eq!(serde_json::to_string(&s).unwrap(), r#"{"id":3,"type":"convert","state":"running","folder":"my_circuit","kind":"blender-track","startedAt":17,"log":[],"logLines":0}"#);
        let s = JobStatus {
            id: 1,
            job_type: JOB_TOOLCHAIN.into(),
            state: JobState::Cancelled,
            step: "uv".into(),
            done: 5,
            total: 9,
            started_at: 1,
            ended_at: 2,
            error: "e".into(),
            log: vec!["a".into()],
            log_lines: 4,
            steps: vec![JobStep { id: "copy".into(), state: JobState::Done, ..JobStep::default() }, JobStep { title: "T".into(), state: JobState::Failed, ..JobStep::default() }],
            progress: Some(JobProgress { percent: 40.0, what: "textures".into() }),
            warnings: vec!["w".into()],
            summary: "s".into(),
            reason: "r".into(),
            package: "a.b".into(),
            results: vec!["x".into()],
            problems: vec!["p".into()],
            notes: vec!["n".into()],
            item: "i".into(),
            lines: "good".into(),
            ..JobStatus::default()
        };
        assert_eq!(
            serde_json::to_string(&s).unwrap(),
            concat!(
                r#"{"id":1,"type":"toolchain","state":"cancelled","step":"uv","done":5,"total":9,"startedAt":1,"endedAt":2,"error":"e","log":["a"],"logLines":4,"#,
                r#""problems":["p"],"notes":["n"],"item":"i","lines":"good","steps":[{"id":"copy","state":"done"},{"title":"T","state":"failed"}],"#,
                r#""progress":{"percent":40,"what":"textures"},"warnings":["w"],"summary":"s","reason":"r","package":"a.b","results":["x"]}"#
            )
        );
        assert_eq!(serde_json::to_string(&JobProgress { percent: 12.5, what: String::new() }).unwrap(), r#"{"percent":12.5}"#);
    }

    // answerStart's table
    #[test]
    fn error_codes_are_answer_start_s() {
        let cases = [
            (JobError::Busy, 409, "busy", "a conversion or download is already running"),
            (JobError::NotReady, 409, "not-ready", "the converter's tools aren't downloaded yet"),
            (JobError::BadImportArg, 400, "bad-folder", "not a folder in the import folder"),
            (JobError::NoItem, 400, "no-item", "that circuit or car isn't in it any more"),
            (JobError::BadPackage, 400, "bad-package", "not a package in the mods folder"),
            (JobError::BadLines, 400, "bad-lines", r#"the racing lines are "quick", "good" or "best""#),
            (JobError::Scanning, 409, "scanning", "the launcher is still looking inside it: try again in a moment"),
            (JobError::NoImporter, 422, "no-importer", "this folder isn't one the converter knows"),
            (JobError::Link("x holds a link".into()), 422, "link", "x holds a link"),
            (JobError::NoConverter, 404, "no-converter", "this launcher has no converter (converter/ beside it)"),
            (JobError::Unsupported, 501, "unsupported", "the converter's downloads aren't available for this computer's system"),
            (JobError::Refused("x: damaged".into()), 422, "refused", "x: damaged"),
        ];
        for (e, status, code, text) in cases {
            assert_eq!(e.http_status(), (status, code), "{e:?}");
            assert_eq!(e.to_string(), text);
        }
    }

    #[test]
    fn starts_without_a_converter_or_pins() {
        let (js, base) = jobs("noconv");
        assert_eq!(js.start_toolchain(false).unwrap_err(), JobError::NoConverter);
        assert_eq!(js.start_test("a.b").unwrap_err(), JobError::NoConverter);
        assert_eq!(js.start_convert("x", None, "").unwrap_err(), JobError::NoConverter);
        let conv = ConverterInfo::default();
        let tc = Arc::new(Toolchain::new(base.join("tc2"), "plan9", "mips").unwrap());
        let js = Jobs::new(base.join("import"), base.join("mods"), Some(conv), tc);
        assert_eq!(js.start_toolchain(false).unwrap_err(), JobError::Unsupported);
        assert_eq!(js.start_convert("x", None, "fast").unwrap_err(), JobError::BadLines);
        assert_eq!(js.start_convert("../x", None, "quick").unwrap_err(), JobError::BadImportArg);
        assert_eq!(js.start_test("../x").unwrap_err(), JobError::BadPackage);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn line_flags_are_for_circuits() {
        assert_eq!(line_flags(KIND_AC_TRACK, LINES_QUICK), ["--no-line-opt"]);
        assert_eq!(line_flags(KIND_BLENDER_TRACK, LINES_BEST), ["--best-lines"]);
        assert!(line_flags(KIND_SD_TRACK, LINES_GOOD).is_empty());
        assert!(line_flags(crate::imports::KIND_AC_CAR, LINES_QUICK).is_empty());
    }
}
