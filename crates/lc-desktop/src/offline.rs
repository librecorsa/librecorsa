//! "Download all": every hosted car, circuit and the music fetched into the mirror's folder ahead of time, for playing
//! without a network (`/__launcher/offline`, [`crate::api`]).
//!
//! The page names the files (it has the game's catalogues, `src/lib/desktop/offline-files.ts`); the launcher only takes
//! hosted paths ([`crate::mirror::HOSTED_FOLDERS`]) and only asks its own `--site` for them. A run has two parts:
//!
//! - **check**: each file is asked about (HEAD, with the kept copy's validators), which says what has to be downloaded
//!   and how big it is, before anything is;
//! - **download**: those files, [`PARALLEL`] at a time, each written to `tmp/` and renamed into place once whole
//!   ([`Mirror::keep_file`]), with [`KEEP_FREE_BYTES`] of the disk left free.
//!
//! Cancelling drops the run, which removes its unfinished files. A run cut short (cancelled, the window closed, the
//! network lost) starts again from what is already kept: a current file is checked, not fetched. A site out of reach
//! is waited out ([`crate::mirror::UPSTREAM_DOWN_FOR`]) a few times, then the run stops as "offline".

use std::collections::HashSet;
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures_util::StreamExt;
use serde::Serialize;

use crate::datafolder::free_space;
use crate::mirror::{self, KeepError, Kept, Mirror, Probe};
use crate::server;

/// Downloads at once.
pub const PARALLEL: usize = 4;
/// What a download leaves free on the disk.
pub const KEEP_FREE_BYTES: u64 = 2 << 30;
/// The most files one run takes.
pub const MAX_FILES: usize = 20_000;
/// The longest path taken.
const MAX_PATH_BYTES: usize = 512;
/// How many times a file is asked again after the site couldn't be reached, or answered with a server error.
const RETRIES: u32 = 3;
/// The pause before a server error is asked again, times the attempt.
const RETRY_PAUSE: Duration = Duration::from_secs(2);
/// How often a run looks whether the back-off is over.
const BACK_OFF_POLL: Duration = Duration::from_millis(250);
/// The file types the site hosts.
const EXTENSIONS: [&str; 18] =
    ["bin", "glb", "gltf", "jpg", "jpeg", "json", "ktx2", "md", "mp3", "mp4", "ogg", "png", "wav", "webm", "webp", "woff", "woff2", "txt"];

/// What a run is doing.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    /// Nothing runs and nothing is planned
    #[default]
    Idle,
    /// Asking what has to be downloaded
    Checking,
    /// Planned: waiting for the player to start it
    Ready,
    Downloading,
    /// Everything named is kept
    Done,
    Cancelled,
    /// Stopped: [`Status::reason`] says why
    Failed,
}

/// Why a run stopped, or couldn't be started.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reason {
    /// The site can't be reached
    Offline,
    /// Less than [`KEEP_FREE_BYTES`] would be left free
    Space,
    /// Some files couldn't be downloaded
    Files,
    /// The disk won't take them
    Disk,
}

/// Why a call is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// A check or a download runs
    Busy,
    /// A path that isn't one of the site's hosted files, or too many
    Files,
    /// The launcher never contacts the site (`--offline`)
    Offline,
    /// Not enough room on the disk
    Space,
    /// Nothing planned to start
    Plan,
}

/// The files kept in the mirror's hosted folders.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Usage {
    pub files: u64,
    pub bytes: u64,
}

/// What `GET /__launcher/offline` answers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: Phase,
    /// Files checked or downloaded so far, of `files`
    pub done: u64,
    /// Checking: the files named. Downloading and Ready: the files to download
    pub files: u64,
    /// The bytes to download
    pub bytes: u64,
    /// Downloaded so far (a file cut half way counts again)
    pub bytes_done: u64,
    /// Files whose size the site didn't state
    pub unsized_files: u64,
    /// Named files the site doesn't have
    pub missing: u64,
    /// Files that couldn't be downloaded
    pub failed: u64,
    pub reason: Option<Reason>,
    /// A cancelled or stopped download can go on where it was, without checking again
    pub resumable: bool,
    /// The disk's free room
    pub free: Option<u64>,
    /// What a download leaves of it
    pub keep_free: u64,
    /// What is kept now
    pub kept: Usage,
    /// Whether the site is asked at all (not with `--offline`)
    pub can_download: bool,
}

#[derive(Debug, Default)]
struct State {
    /// Which run this is: a cancelled one no longer writes here
    run: u64,
    phase: Phase,
    done: u64,
    files: u64,
    bytes: u64,
    bytes_done: u64,
    unsized_files: u64,
    missing: u64,
    failed: u64,
    reason: Option<Reason>,
    /// The files to download, with their sizes
    plan: Vec<(String, u64)>,
    task: Option<tokio::task::AbortHandle>,
    /// The kept files are being removed
    removing: bool,
}

impl State {
    /// A check or a download, which can be cancelled
    fn fetching(&self) -> bool {
        matches!(self.phase, Phase::Checking | Phase::Downloading)
    }

    /// Anything going on: nothing else starts then, and the data folder stays where it is
    fn running(&self) -> bool {
        self.fetching() || self.removing
    }
}

/// How much room a folder's disk has ([`free_space`], a stand-in in the tests).
type FreeSpace = Arc<dyn Fn(&Path) -> io::Result<u64> + Send + Sync>;

/// The launcher's "Download all", over one mirror.
pub struct OfflineContent {
    mirror: Arc<Mirror>,
    free_space: FreeSpace,
    state: Arc<Mutex<State>>,
}

impl std::fmt::Debug for OfflineContent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OfflineContent").field("mirror", &self.mirror).finish_non_exhaustive()
    }
}

fn lock(state: &Mutex<State>) -> std::sync::MutexGuard<'_, State> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Changes the state of run `run`, unless it was cancelled or replaced.
fn update(state: &Mutex<State>, run: u64, change: impl FnOnce(&mut State)) {
    let mut s = lock(state);
    if s.run == run {
        change(&mut s);
    }
}

/// Whether `url_path` (percent-encoded, as a page writes it) names one of the site's hosted files.
#[must_use]
pub fn valid_path(url_path: &str) -> bool {
    if url_path.len() > MAX_PATH_BYTES || !url_path.starts_with('/') || url_path.contains(['?', '#']) {
        return false;
    }
    let Some(decoded) = server::percent_decode(url_path) else { return false };
    let Some((segs, trailing)) = server::split_path(&decoded) else { return false };
    let name = segs.last().copied().unwrap_or_default();
    let known = name.rsplit_once('.').is_some_and(|(_, e)| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()));
    !trailing && known && mirror::is_hosted_path(&decoded)
}

impl OfflineContent {
    /// "Download all" into `mirror`'s folder; `None` when it keeps nothing.
    #[must_use]
    pub fn new(mirror: Arc<Mirror>) -> Option<Arc<Self>> {
        Self::with_free_space(mirror, Arc::new(free_space))
    }

    /// As [`Self::new`], with the disk's room told by `free_space` (the tests).
    #[must_use]
    pub fn with_free_space(mirror: Arc<Mirror>, free_space: FreeSpace) -> Option<Arc<Self>> {
        mirror.cache()?;
        Some(Arc::new(Self { mirror, free_space, state: Arc::default() }))
    }

    /// Whether a check, a download or a removal runs (the data folder stays where it is then).
    #[must_use]
    pub fn running(&self) -> bool {
        lock(&self.state).running()
    }

    fn free(&self) -> Option<u64> {
        self.mirror.cache().and_then(|c| (self.free_space)(c.dir()).ok())
    }

    /// The run, the disk and what is kept. Reads the folder: off the async threads.
    pub async fn status(&self) -> Status {
        // The run first, the folder after: a status that says a run ended counts every file it kept
        let run = {
            let s = lock(&self.state);
            Status {
                phase: s.phase,
                done: s.done,
                files: s.files,
                bytes: s.bytes,
                bytes_done: s.bytes_done,
                unsized_files: s.unsized_files,
                missing: s.missing,
                failed: s.failed,
                reason: s.reason,
                resumable: !s.plan.is_empty() && matches!(s.phase, Phase::Cancelled | Phase::Failed),
                free: None,
                keep_free: KEEP_FREE_BYTES,
                kept: Usage::default(),
                can_download: !self.mirror.offline(),
            }
        };
        let mirror = Arc::clone(&self.mirror);
        let (files, bytes) = tokio::task::spawn_blocking(move || mirror.cache().map_or((0, 0), mirror::SiteCache::hosted_usage)).await.unwrap_or_default();
        Status { free: self.free(), kept: Usage { files, bytes }, ..run }
    }

    /// Checks what of `paths` has to be downloaded (in the background; [`Status::phase`] says when it is).
    ///
    /// # Errors
    /// While a run goes, with `--offline`, or for a path that isn't a hosted file's.
    pub fn plan(&self, paths: Vec<String>) -> Result<(), Refusal> {
        if self.mirror.offline() {
            return Err(Refusal::Offline);
        }
        if paths.is_empty() || paths.len() > MAX_FILES || !paths.iter().all(|p| valid_path(p)) {
            return Err(Refusal::Files);
        }
        let mut seen = HashSet::new();
        let paths: Vec<String> = paths.into_iter().filter(|p| seen.insert(p.clone())).collect();
        let mut s = lock(&self.state);
        if s.running() {
            return Err(Refusal::Busy);
        }
        let run = s.run + 1;
        *s = State { run, phase: Phase::Checking, files: paths.len() as u64, ..State::default() };
        let (mirror, state) = (Arc::clone(&self.mirror), Arc::clone(&self.state));
        s.task = Some(tokio::spawn(check(mirror, state, run, paths)).abort_handle());
        Ok(())
    }

    /// Downloads what the last check found. After a cancelled or stopped run it goes on with that plan.
    ///
    /// # Errors
    /// While a run goes, with nothing planned, with `--offline`, or when the disk would be left with less than
    /// [`KEEP_FREE_BYTES`].
    pub fn start(&self) -> Result<(), Refusal> {
        if self.mirror.offline() {
            return Err(Refusal::Offline);
        }
        let free = self.free();
        let mut s = lock(&self.state);
        if s.running() {
            return Err(Refusal::Busy);
        }
        if s.plan.is_empty() || !matches!(s.phase, Phase::Ready | Phase::Cancelled | Phase::Failed) {
            return Err(Refusal::Plan);
        }
        let need: u64 = s.plan.iter().map(|(_, size)| size).sum();
        if free.is_some_and(|f| f < need.saturating_add(KEEP_FREE_BYTES)) {
            s.phase = Phase::Failed;
            s.reason = Some(Reason::Space);
            return Err(Refusal::Space);
        }
        s.run += 1;
        let run = s.run;
        (s.phase, s.reason) = (Phase::Downloading, None);
        (s.done, s.files, s.bytes, s.bytes_done, s.failed) = (0, s.plan.len() as u64, need, 0, 0);
        let job = Job { mirror: Arc::clone(&self.mirror), free_space: Arc::clone(&self.free_space), state: Arc::clone(&self.state), run };
        let plan = s.plan.clone();
        s.task = Some(tokio::spawn(job.download(plan)).abort_handle());
        Ok(())
    }

    /// Stops the run going; nothing to stop is fine. Its unfinished files are removed.
    pub fn cancel(&self) {
        let mut s = lock(&self.state);
        if !s.fetching() {
            return;
        }
        if let Some(task) = s.task.take() {
            task.abort();
        }
        s.run += 1;
        s.phase = Phase::Cancelled;
    }

    /// Removes the kept hosted files (the pages and scripts, the export the app came with and every save stay).
    ///
    /// # Errors
    /// While a run or a removal goes, or when a folder can't be removed.
    pub async fn remove(&self) -> Result<io::Result<()>, Refusal> {
        {
            let mut s = lock(&self.state);
            if s.running() {
                return Err(Refusal::Busy);
            }
            let run = s.run + 1;
            *s = State { run, removing: true, ..State::default() };
        }
        let (mirror, state) = (Arc::clone(&self.mirror), Arc::clone(&self.state));
        // The task clears the flag itself: it goes on when the page that asked has gone
        let removed = tokio::task::spawn_blocking(move || {
            let done = mirror.cache().map_or(Ok(()), mirror::SiteCache::remove_hosted);
            mirror.forget_hosted();
            lock(&state).removing = false;
            done
        })
        .await
        .unwrap_or_else(|e| Err(io::Error::other(e)));
        Ok(removed)
    }
}

/// How one file of a run went.
enum Outcome<T> {
    Got(T),
    /// This file only
    Failed,
    /// The whole run stops
    Stop(Reason),
}

/// Asks about one file until the site answers: a site out of reach is waited out, a server error asked again.
async fn retried<T, F>(mirror: &Mirror, mut ask: impl FnMut() -> F) -> Outcome<T>
where
    F: Future<Output = Result<T, KeepError>>,
{
    let mut tries = 0;
    loop {
        while mirror.is_down() {
            tokio::time::sleep(BACK_OFF_POLL).await;
        }
        match ask().await {
            Ok(v) => return Outcome::Got(v),
            Err(KeepError::Unreachable(_)) if tries < RETRIES => tries += 1,
            Err(KeepError::Unreachable(_)) => return Outcome::Stop(Reason::Offline),
            Err(KeepError::Status(code)) if (code == 429 || code >= 500) && tries < RETRIES => {
                tries += 1;
                tokio::time::sleep(RETRY_PAUSE * tries).await;
            }
            Err(KeepError::Io(_) | KeepError::NoCache) => return Outcome::Stop(Reason::Disk),
            Err(KeepError::Offline) => return Outcome::Stop(Reason::Offline),
            Err(_) => return Outcome::Failed,
        }
    }
}

/// The check: what has to be downloaded.
async fn check(mirror: Arc<Mirror>, state: Arc<Mutex<State>>, run: u64, paths: Vec<String>) {
    let mut asked = futures_util::stream::iter(paths)
        .map(|path| {
            let mirror = Arc::clone(&mirror);
            async move {
                let outcome = retried(&mirror, || mirror.probe_file(&path)).await;
                (path, outcome)
            }
        })
        .buffer_unordered(PARALLEL);
    let mut plan = Vec::new();
    while let Some((path, outcome)) = asked.next().await {
        let stop = match outcome {
            Outcome::Got(Probe::Current(_)) => None,
            Outcome::Got(Probe::Fetch(size)) => {
                update(&state, run, |s| {
                    s.bytes += size.unwrap_or(0);
                    s.unsized_files += u64::from(size.is_none());
                });
                plan.push((path, size.unwrap_or(0)));
                None
            }
            Outcome::Got(Probe::Missing) => {
                update(&state, run, |s| s.missing += 1);
                None
            }
            Outcome::Failed => {
                update(&state, run, |s| s.failed += 1);
                None
            }
            Outcome::Stop(reason) => Some(reason),
        };
        if let Some(reason) = stop {
            update(&state, run, |s| (s.phase, s.reason) = (Phase::Failed, Some(reason)));
            return;
        }
        update(&state, run, |s| s.done += 1);
    }
    update(&state, run, |s| {
        s.task = None;
        s.done = 0;
        s.files = plan.len() as u64;
        // Nothing to fetch: done, unless some files couldn't be asked about
        (s.phase, s.reason) = match (plan.is_empty(), s.failed) {
            (false, _) => (Phase::Ready, None),
            (true, 0) => (Phase::Done, None),
            (true, _) => (Phase::Failed, Some(Reason::Files)),
        };
        s.plan = plan;
    });
}

struct Job {
    mirror: Arc<Mirror>,
    free_space: FreeSpace,
    state: Arc<Mutex<State>>,
    run: u64,
}

impl Job {
    /// Whether `size` more bytes leave [`KEEP_FREE_BYTES`] free.
    fn room_for(&self, size: u64) -> bool {
        let free = self.mirror.cache().and_then(|c| (self.free_space)(c.dir()).ok());
        free.is_none_or(|f| f >= size.saturating_add(KEEP_FREE_BYTES))
    }

    async fn one(&self, path: &str, size: u64) -> Outcome<Kept> {
        if !self.room_for(size) {
            return Outcome::Stop(Reason::Space);
        }
        let progress = |n: u64| update(&self.state, self.run, |s| s.bytes_done += n);
        retried(&self.mirror, || self.mirror.keep_file(path, &progress)).await
    }

    async fn download(self, plan: Vec<(String, u64)>) {
        let job = &self;
        let mut got = futures_util::stream::iter(plan)
            .map(|(path, size)| async move {
                let outcome = job.one(&path, size).await;
                (path, size, outcome)
            })
            .buffer_unordered(PARALLEL);
        // What isn't kept yet stays planned: a stopped run goes on from there
        let mut left: Vec<(String, u64)> = Vec::new();
        while let Some((path, size, outcome)) = got.next().await {
            match outcome {
                Outcome::Got(kept) => update(&self.state, self.run, |s| {
                    s.plan.retain(|(p, _)| *p != path);
                    s.done += 1;
                    s.missing += u64::from(kept == Kept::Missing);
                    // A file that turned out current was never downloaded: it counts as done all the same
                    if matches!(kept, Kept::Current(_)) {
                        s.bytes_done += size;
                    }
                }),
                Outcome::Failed => {
                    update(&self.state, self.run, |s| s.failed += 1);
                    left.push((path, size));
                }
                Outcome::Stop(reason) => {
                    update(&self.state, self.run, |s| (s.phase, s.reason, s.task) = (Phase::Failed, Some(reason), None));
                    return;
                }
            }
        }
        update(&self.state, self.run, |s| {
            s.task = None;
            (s.phase, s.reason) = if left.is_empty() { (Phase::Done, None) } else { (Phase::Failed, Some(Reason::Files)) };
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_hosted_files_are_taken() {
        for p in [
            "/cars/lc25/model/lc25.glb",
            "/cars/shared/dash-fonts/arimo-400-normal.woff2",
            "/tracks/vir/track_data.json",
            "/music/air.mp3",
            "/lc26/audio/manifest.json",
            "/cars/a%20b/audio/x.ogg",
        ] {
            assert!(valid_path(p), "{p}");
        }
        for p in [
            "",
            "cars/a.glb",
            "/cars",
            "/play",
            "/_next/static/a.js",
            "/cars/../play.html",
            "/cars/%2e%2e/a.glb",
            "/cars/a%2F..%2F..%2Fa.glb",
            "/cars/a.glb?x=1",
            "/cars/a.glb#x",
            "/cars/a/",
            "/cars/a.exe",
            "/cars/a",
            "https://example.org/cars/a.glb",
            "//example.org/cars/a.glb",
        ] {
            assert!(!valid_path(p), "{p}");
        }
        assert!(!valid_path(&format!("/cars/{}.glb", "a".repeat(600))));
    }
}
