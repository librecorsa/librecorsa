//! The launcher's API under `/__launcher/`, for the game's Mods panel and settings (`launcher/api.go`,
//! `launcher/appapi.go`, `launcher/dataapi.go`): the import folder's list, the converter's jobs, an archive put in the
//! import folder, the folders, the pages' alive beats, the update, Steam, the data folder, the game's window
//! ([`crate::window`]: its preferences, opening it again, and quitting from the game); and the desktop app's own:
//! a file saved in the player's folders, Discord presence, the wheel's state, its force-feedback choices and the
//! car's rotation ([`crate::ffbprefs`]), the telemetry export ([`crate::telemetry`]), and the links a second start
//! hands over ([`crate::instance`], [`crate::links`]).
//!
//! Only the game's own page, in the window the launcher opened, may call it:
//!
//! - the Host check every request passes (DNS rebinding, [`crate::server`]);
//! - every call carries this run's session cookie ([`crate::session`]), which only the window the launcher opened
//!   holds: another user of the computer can reach 127.0.0.1 too (the alive call alone doesn't need it);
//! - every call carries the header [`API_HEADER`] with the value `1`, which a page of another site can only send after
//!   a CORS preflight that is never answered, and a form or a link can't send at all;
//! - a call that changes something (POST) must also come from the launcher's own origin (`Origin`), and a fetch the
//!   browser marks as from another site (`Sec-Fetch-Site`) is refused.
//!
//! One path is not the page's: [`crate::instance::HANDOVER_PATH`], where LibreCorsa started a second time hands
//! over. It has no cookie, so it carries this run's hand-over secret instead (read from a file only this user can
//! read), keeps the Host check and the header, and refuses anything a browser sends ([`crate::instance::check_handover`]).
//!
//! Answers are JSON as Go's encoder writes it (`<`, `>` and `&` escaped, a newline at the end); a refusal is
//! `{"code","error"}` with a code the game says in its own words.

use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use http_body_util::BodyExt;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::archives::{ConfinedDir, sniff_archive};
use crate::datafolder::{DataFolders, PickAnswer};
use crate::ffbprefs::{CarRange, FfbChange, FfbControl};
use crate::imports;
use crate::instance::{self, HandoverAnswer, HandoverBody};
use crate::jobs::options::{ImportOptions, MAX_OPTIONS_BODY, options_of_a_call};
use crate::jobs::{JobError, Jobs};
use crate::links::{self, LinkInbox};
use crate::offline::{OfflineContent, Refusal};
use crate::lifetime::{Lifetime, valid_page_id};
use crate::session::Session;
use crate::presence::{Activity, Presence, valid_room_code};
use crate::steam::Steam;
use crate::telemetry::{DriveInfo, TelemetryChange, TelemetryLog};
use crate::update::Updater;
use crate::userfolders::{PlayerFolder, SaveError, UserFolders};
use crate::wheelwatch::WheelWatch;
use crate::window::{WindowAction, WindowChange, WindowControl};

/// The header every call carries, with the value `1`.
pub const API_HEADER: &str = "x-librecorsa-launcher";
/// The header carrying an uploaded archive's file name, URI-encoded (a header holds ASCII only).
pub const UPLOAD_NAME_HEADER: &str = "x-librecorsa-file";
/// The header naming the player's folder a saved file goes in ([`PlayerFolder::key`]).
pub const FOLDER_HEADER: &str = "x-librecorsa-folder";
/// The largest archive put in the import folder.
pub const MAX_UPLOAD_BYTES: u64 = 32 << 30;
/// The largest JSON body a call takes.
pub const MAX_BODY_BYTES: usize = 4096;
/// How long the list waits for the archives in the import folder to be read: those that take longer are listed as
/// still being read, and the panel asks again.
pub const LIST_WAIT: Duration = Duration::from_secs(2);

/// What this API does beyond what the first launchers did, as the imports list and the identity say (`apiFeatures`):
/// "options" a player's choices for an import (`{ "options" }`, [`crate::jobs::options`]), "inspect" an item read as its
/// import would and nothing converted ([`INSPECT_PATH`]), "update" the mods an older importer made listed (`older`) and
/// converted again ([`UPDATE_MODS_PATH`]), "window" is the game's window's preferences and "Restart window"
/// ([`WINDOW_PATH`]), "quit" is Quit to desktop ([`QUIT_PATH`]).
pub const FEATURES: [&str; 9] = ["items", "upload", "lines", "test", "options", "inspect", "update", "window", "quit"];
/// The desktop app's own features, each listed ([`LauncherApi::features`]) only when this launcher has it: a file
/// saved in the player's folders, those folders opened (a file shown in its folder), the wheel's state, an archive
/// dropped on the window, and Discord presence (only in a build with a Discord application id).
pub const FEATURE_SAVE_FILE: &str = "save-file";
pub const FEATURE_USER_FOLDERS: &str = "user-folders";
pub const FEATURE_WHEEL: &str = "wheel";
pub const FEATURE_DROP_INSTALL: &str = "drop-install";
pub const FEATURE_PRESENCE: &str = "presence";
/// The Join button on the player's Discord profile ([`PRESENCE_PATH`]'s `joinRoom`), in a build with presence and the
/// site's origin (`LIBRECORSA_SITE_ORIGIN`)
pub const FEATURE_PRESENCE_JOIN: &str = "presence-join";
/// The force-feedback choices ([`FFB_PATH`]): the 500 Hz playout and matching the car's rotation
pub const FEATURE_FFB_PLAYOUT: &str = "ffb-playout";
/// The car's rotation set on the wheel ([`WHEEL_RANGE_PATH`]), where this launcher can set one (macOS, Linux)
pub const FEATURE_WHEEL_RANGE: &str = "wheel-range";
/// The telemetry export ([`TELEMETRY_PATH`]): every stint saved as a MoTeC log in the player's Telemetry folder
pub const FEATURE_TELEMETRY: &str = "telemetry";
/// `librecorsa://join/<code>` links handed to the running app ([`LINKS_PATH`]): the page joins the room as an invite
pub const FEATURE_LINKS: &str = "links";
/// The launcher keeps the site's hosted files on disk itself ([`OFFLINE_PATH`]: what is kept, "Download all"), so the
/// game's service worker keeps no second copy (`public/sw.js`)
pub const FEATURE_KEEPS_FILES: &str = "keeps-files";
/// The largest body [`OFFLINE_PATH`] takes: the list of the site's files to keep.
pub const MAX_OFFLINE_BODY_BYTES: usize = 2 << 20;
/// The name `open-folder` takes for the folder the player's folders are in (`Documents/LibreCorsa`).
pub const USER_ROOT_FOLDER: &str = "documents";
/// What the player may be doing, as the page says it to Discord ("off" clears it).
pub const PRESENCE_ACTIVITIES: [&str; 11] = ["off", "menu", "garage", "practice", "hotlap", "qualifying", "race", "online", "career", "replay", "spectating"];

pub const IMPORTS_PATH: &str = "/__launcher/imports";
pub const CONVERT_PATH: &str = "/__launcher/convert";
pub const CANCEL_PATH: &str = "/__launcher/convert/cancel";
pub const TOOLCHAIN_PATH: &str = "/__launcher/toolchain";
pub const UPLOAD_PATH: &str = "/__launcher/import-file";
pub const TEST_PATH: &str = "/__launcher/test";
pub const INSPECT_PATH: &str = "/__launcher/inspect";
pub const UPDATE_MODS_PATH: &str = "/__launcher/convert/update";
pub const OPEN_FOLDER_PATH: &str = "/__launcher/open-folder";
pub const ALIVE_PATH: &str = "/__launcher/alive";
pub const UPDATE_PATH: &str = "/__launcher/update";
pub const RESTART_PATH: &str = "/__launcher/update/restart";
pub const STEAM_PATH: &str = "/__launcher/steam";
pub const DATA_FOLDER_PATH: &str = "/__launcher/data-folder";
pub const DATA_PICK_PATH: &str = "/__launcher/data-folder/pick";
pub const DATA_CHECK_PATH: &str = "/__launcher/data-folder/check";
pub const SAVE_FILE_PATH: &str = "/__launcher/save-file";
pub const PRESENCE_PATH: &str = "/__launcher/presence";
pub const WHEEL_PATH: &str = "/__launcher/wheel";
pub const WHEEL_RANGE_PATH: &str = "/__launcher/wheel-range";
pub const FFB_PATH: &str = "/__launcher/ffb";
pub const TELEMETRY_PATH: &str = "/__launcher/telemetry";
pub const TELEMETRY_DRIVE_PATH: &str = "/__launcher/telemetry/drive";
pub const WINDOW_PATH: &str = "/__launcher/window";
pub const QUIT_PATH: &str = "/__launcher/quit";
pub const LINKS_PATH: &str = "/__launcher/links";
pub const OFFLINE_PATH: &str = "/__launcher/offline";
pub const HANDOVER_PATH: &str = instance::HANDOVER_PATH;

/// The methods each path takes: the import folder's, then the app's.
#[must_use]
pub fn methods(p: &str) -> Option<&'static str> {
    Some(match p {
        IMPORTS_PATH => "GET",
        CONVERT_PATH => "GET, POST",
        CANCEL_PATH | TOOLCHAIN_PATH | UPLOAD_PATH | TEST_PATH | INSPECT_PATH | UPDATE_MODS_PATH => "POST",
        _ => return app_methods(p),
    })
}

/// The methods each of the app's paths takes (`appMethods`).
#[must_use]
pub fn app_methods(p: &str) -> Option<&'static str> {
    Some(match p {
        OPEN_FOLDER_PATH | ALIVE_PATH | RESTART_PATH | DATA_PICK_PATH | DATA_CHECK_PATH | SAVE_FILE_PATH | PRESENCE_PATH
        | QUIT_PATH | WHEEL_RANGE_PATH | TELEMETRY_DRIVE_PATH | LINKS_PATH | HANDOVER_PATH => "POST",
        UPDATE_PATH | WHEEL_PATH => "GET",
        STEAM_PATH | DATA_FOLDER_PATH | WINDOW_PATH | FFB_PATH | TELEMETRY_PATH | OFFLINE_PATH => "GET, POST",
        _ => return None,
    })
}

/// Whether `p` is one of the API's paths.
#[must_use]
pub fn is_api_path(p: &str) -> bool {
    methods(p).is_some()
}

/// Says a conversion, download or update's install runs.
pub type BusyFn = Arc<dyn Fn() -> bool + Send + Sync>;
/// Opens a folder in the system's file manager.
pub type OpenFn = Arc<dyn Fn(&Path) -> std::io::Result<()> + Send + Sync>;
/// Shows a file selected in the system's file manager.
pub type RevealFn = Arc<dyn Fn(&Path) -> std::io::Result<()> + Send + Sync>;

/// What a second start hands over to: this run's secret, where the links go for the page, and the way to bring the
/// game's window forward ([`instance::focus_process`], a field so the tests can see it).
pub struct HandoverTarget {
    pub secret: String,
    pub links: Arc<LinkInbox>,
    pub focus: Arc<dyn Fn(u32) -> bool + Send + Sync>,
}

impl std::fmt::Debug for HandoverTarget {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HandoverTarget").finish_non_exhaustive()
    }
}

/// The API for the app around the game (`appAPI`). Each part is optional, as a server in a test has none.
pub struct AppApi {
    /// The folders the game may have opened, by name (`mods`, `import`)
    pub folders: BTreeMap<String, PathBuf>,
    /// The pages' alive beats
    pub life: Option<Arc<Lifetime>>,
    /// The update
    pub updates: Option<Arc<Updater>>,
    /// Says a conversion or download runs (an update waits for it)
    pub busy: Option<BusyFn>,
    /// Opens a folder (a field so the tests can see what is opened)
    pub open: OpenFn,
    /// Adds the launcher to Steam
    pub steam: Option<Arc<Steam>>,
    /// The data folder
    pub data: Option<Arc<DataFolders>>,
    /// The player's own folders (screenshots, replays, setups, results, telemetry)
    pub user: Option<Arc<UserFolders>>,
    /// Shows a saved file in its folder (a field so the tests can see what is shown)
    pub reveal: RevealFn,
    /// Discord presence, in a build with a Discord application id
    pub presence: Option<Arc<Presence>>,
    /// The wheel, as the page's notices need it
    pub wheel: Option<Arc<WheelWatch>>,
    /// The game's window: its preferences, opening it again, quitting
    pub window: Option<Arc<WindowControl>>,
    /// The force-feedback choices and the car's rotation
    pub ffb: Option<Arc<FfbControl>>,
    /// The telemetry export
    pub telemetry: Option<Arc<TelemetryLog>>,
    /// A second start's hand-over, and the links it brings
    pub handover: Option<Arc<HandoverTarget>>,
    /// The site's hosted files kept on disk, and "Download all"
    pub offline: Option<Arc<OfflineContent>>,
    adding_to_steam: tokio::sync::Mutex<()>,
}

impl std::fmt::Debug for AppApi {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AppApi").field("folders", &self.folders).finish_non_exhaustive()
    }
}

impl AppApi {
    /// The app's API with `folders`, opening them in the system's file manager, and nothing else yet.
    #[must_use]
    pub fn new(folders: BTreeMap<String, PathBuf>) -> Self {
        Self {
            folders,
            life: None,
            updates: None,
            busy: None,
            open: Arc::new(|d: &Path| crate::folderpicker::open_folder(&d.to_string_lossy())),
            steam: None,
            data: None,
            user: None,
            reveal: Arc::new(crate::userfolders::reveal_file),
            presence: None,
            wheel: None,
            window: None,
            ffb: None,
            telemetry: None,
            handover: None,
            offline: None,
            adding_to_steam: tokio::sync::Mutex::new(()),
        }
    }
}

/// The API for one launcher (`importsAPI`).
pub struct LauncherApi {
    /// This run's session
    pub session: Arc<Session>,
    /// The import folder
    pub import_dir: PathBuf,
    /// The mods folder
    pub mods_dir: PathBuf,
    /// The converter's jobs
    pub jobs: Arc<Jobs>,
    /// The app's paths
    pub app: Option<AppApi>,
    uploading: tokio::sync::Mutex<()>,
}

impl std::fmt::Debug for LauncherApi {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LauncherApi").field("import_dir", &self.import_dir).field("mods_dir", &self.mods_dir).finish_non_exhaustive()
    }
}

/// Go's `json.Encoder`: `<`, `>`, `&`, U+2028 and U+2029 escaped, a newline at the end.
#[must_use]
pub fn go_json(v: &impl serde::Serialize) -> Vec<u8> {
    let s = serde_json::to_string(v).unwrap_or_else(|_| "null".to_owned());
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c => out.push(c),
        }
    }
    out.push('\n');
    out.into_bytes()
}

/// A JSON answer.
#[must_use]
pub fn write_api(status: StatusCode, v: &impl serde::Serialize) -> Response {
    (status, [(header::CONTENT_TYPE, "application/json")], go_json(v)).into_response()
}

/// A refusal: `{"code","error"}`.
#[must_use]
pub fn write_api_error(status: StatusCode, code: &str, message: &str) -> Response {
    write_api(status, &json!({"code": code, "error": message}))
}

fn status(code: u16) -> StatusCode {
    StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
}

/// Why a call is refused, and its code (`checkAPICall`); `None` when it isn't. The Host is already checked.
#[must_use]
pub fn check_call(session: &Session, method: &Method, headers: &HeaderMap) -> Option<(&'static str, &'static str)> {
    let get = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).unwrap_or_default();
    if get(API_HEADER) != "1" {
        return Some(("forbidden", "missing the X-LibreCorsa-Launcher header"));
    }
    let site = get("sec-fetch-site");
    if !site.is_empty() && site != "same-origin" {
        return Some(("forbidden", "not from the game's own page"));
    }
    if *method == Method::POST {
        let origin = get("origin");
        if origin.is_empty() || origin != format!("http://{}", get("host").to_ascii_lowercase()) {
            return Some(("forbidden", "not from the game's own page (Origin)"));
        }
    }
    if !session.valid(headers) {
        return Some(("session", "not from the window the launcher opened (no session)"));
    }
    None
}

/// A POST's body read as JSON (`decodeJSONBody`): `application/json` (as a form can't send), at most
/// [`MAX_BODY_BYTES`], no unknown fields. `allow_empty` takes an empty body as `None`.
async fn read_json<T: DeserializeOwned>(req: Request<Body>, allow_empty: bool) -> Result<Option<T>, Response> {
    read_json_up_to(req, allow_empty, MAX_BODY_BYTES).await
}

/// [`read_json`] for a body of at most `max` bytes.
async fn read_json_up_to<T: DeserializeOwned>(req: Request<Body>, allow_empty: bool, max: usize) -> Result<Option<T>, Response> {
    let headers = req.headers();
    let ct = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok());
    let length = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok());
    if length != Some(0) || ct.is_some() {
        let media = ct.unwrap_or_default().split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
        if media != "application/json" {
            return Err(write_api_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "content-type", "the body must be application/json"));
        }
    }
    let bad = || write_api_error(StatusCode::BAD_REQUEST, "body", "the body isn't the JSON expected");
    let limited = http_body_util::Limited::new(req.into_body(), max);
    let bytes = limited.collect().await.map_err(|_| bad())?.to_bytes();
    match serde_json::Deserializer::from_slice(&bytes).into_iter::<T>().next() {
        None if allow_empty => Ok(None),
        Some(Ok(v)) => Ok(Some(v)),
        _ => Err(bad()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum OfflineAction {
    /// Check what of `files` has to be downloaded
    Plan,
    /// Download what the check found
    Start,
    Cancel,
    /// Remove the kept hosted files
    Remove,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OfflineBody {
    action: OfflineAction,
    #[serde(default)]
    files: Vec<String>,
}

/// An empty object, or nothing.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConvertBody {
    #[serde(default)]
    folder: String,
    #[serde(default)]
    item: Option<String>,
    #[serde(default)]
    lines: String,
    /// The player's choices for a car
    #[serde(default, deserialize_with = "options_of_a_call")]
    options: ImportOptions,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InspectBody {
    #[serde(default)]
    folder: String,
    #[serde(default)]
    item: String,
    #[serde(default, deserialize_with = "options_of_a_call")]
    options: ImportOptions,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateModsBody {
    /// The ids of the packages to convert again; without any, all that can be
    #[serde(default)]
    packages: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TestBody {
    #[serde(default)]
    package: String,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct ToolchainBody {
    #[serde(default)]
    repair: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FolderBody {
    #[serde(default)]
    folder: String,
    /// A file in one of the player's folders, shown selected (the folders of a launcher with "user-folders")
    #[serde(default)]
    file: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PresenceBody {
    #[serde(default)]
    activity: String,
    #[serde(default)]
    details: String,
    #[serde(default)]
    state: String,
    /// When the session started, Unix ms
    #[serde(default)]
    started_at: Option<i64>,
    /// The online room a friend who sees the profile may join: its code only (the link is built here), sent only when
    /// the player asked for the Join button and the room is open to anyone with its code
    #[serde(default)]
    join_room: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct LinksBody {
    /// How long to wait for a link, in seconds ([`links::MAX_WAIT`] at most)
    #[serde(default)]
    wait: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AliveBody {
    #[serde(default)]
    page: String,
    #[serde(default)]
    closing: bool,
    #[serde(default)]
    hidden: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DirBody {
    #[serde(default)]
    dir: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangeBody {
    #[serde(default)]
    dir: String,
    #[serde(default)]
    mode: String,
}

/// The hidden file an upload is written to, removed unless the upload puts it in place. A browser going away mid-way
/// ends the body with an error, which the handler sees; but a handler dropped at an await (the server stopping with an
/// upload under way, or the connection ending before the handler runs again) runs nothing past it, so the file goes
/// when this is dropped, not on a path through the handler.
struct PartFile {
    state: Arc<PartState>,
    placed: bool,
}

/// Who still holds an upload's hidden file: the file goes once both the handler and the thread writing it are done
/// with it, whichever is last (Windows can't remove a file still open).
struct PartState {
    root: Arc<ConfinedDir>,
    name: String,
    /// The writer closed it; the handler let it go
    done: std::sync::Mutex<(bool, bool)>,
}

impl PartState {
    fn done(&self, writer: bool) {
        let mut d = self.done.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if writer {
            d.0 = true;
        } else {
            d.1 = true;
        }
        if d.0 && d.1 {
            let _ = self.root.remove_all(&self.name);
        }
    }
}

impl Drop for PartFile {
    fn drop(&mut self) {
        if !self.placed {
            self.state.done(false);
        }
    }
}

/// Runs blocking work off the async threads.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, Response> {
    tokio::task::spawn_blocking(f).await.map_err(|e| write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "internal", &e.to_string()))
}

macro_rules! body {
    ($req:expr, $t:ty) => {
        body!($req, $t, up to MAX_BODY_BYTES)
    };
    ($req:expr, $t:ty, up to $max:expr) => {
        match read_json_up_to::<$t>($req, false, $max).await {
            Ok(Some(v)) => v,
            Ok(None) => unreachable!("an empty body is refused"),
            Err(r) => return r,
        }
    };
    ($req:expr, $t:ty, optional) => {
        match read_json::<$t>($req, true).await {
            Ok(v) => v.unwrap_or_default(),
            Err(r) => return r,
        }
    };
    ($req:expr) => {
        if let Err(r) = read_json::<Empty>($req, true).await {
            return r;
        }
    };
}

macro_rules! tryr {
    ($e:expr) => {
        match $e {
            Ok(v) => v,
            Err(r) => return r,
        }
    };
}

impl LauncherApi {
    /// The API for the import folder `import_dir`, converting with `jobs`.
    #[must_use]
    pub fn new(session: Arc<Session>, import_dir: PathBuf, jobs: Arc<Jobs>, app: Option<AppApi>) -> Self {
        let mods_dir = jobs.mods_dir().to_path_buf();
        Self { session, import_dir, mods_dir, jobs, app, uploading: tokio::sync::Mutex::new(()) }
    }

    /// What this launcher's API does beyond the first launchers': [`FEATURES`] (without the window's two where this
    /// launcher has no window control, a test's server), and the desktop app's features it has.
    #[must_use]
    pub fn features(&self) -> Vec<&'static str> {
        let window = self.app.as_ref().is_some_and(|a| a.window.is_some());
        let mut f: Vec<&'static str> = FEATURES.iter().copied().filter(|f| window || !matches!(*f, "window" | "quit")).collect();
        if let Some(app) = &self.app {
            f.push(FEATURE_DROP_INSTALL);
            if app.user.is_some() {
                f.extend([FEATURE_SAVE_FILE, FEATURE_USER_FOLDERS]);
            }
            if app.wheel.is_some() {
                f.push(FEATURE_WHEEL);
            }
            if let Some(p) = &app.presence {
                f.push(FEATURE_PRESENCE);
                if p.join_origin().is_some() {
                    f.push(FEATURE_PRESENCE_JOIN);
                }
            }
            if let Some(ffb) = &app.ffb {
                f.push(FEATURE_FFB_PLAYOUT);
                if ffb.range_supported() {
                    f.push(FEATURE_WHEEL_RANGE);
                }
            }
            if app.telemetry.is_some() {
                f.push(FEATURE_TELEMETRY);
            }
            if app.handover.is_some() {
                f.push(FEATURE_LINKS);
            }
            if app.offline.is_some() {
                f.push(FEATURE_KEEPS_FILES);
            }
        }
        f
    }

    /// Answers a call to `p`, one of [`is_api_path`]'s.
    pub async fn serve(self: Arc<Self>, req: Request<Body>, p: &str) -> Response {
        let mut res = self.answer(req, p).await;
        let h = res.headers_mut();
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("sandbox; default-src 'none'"));
        h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
        res
    }

    async fn answer(self: Arc<Self>, req: Request<Body>, p: &str) -> Response {
        let allow = match methods(p) {
            Some(a) if app_methods(p).is_none() || self.app.is_some() => a,
            _ => return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here"),
        };
        if !allow.split(", ").any(|m| m == req.method().as_str()) {
            let mut r = write_api_error(StatusCode::METHOD_NOT_ALLOWED, "method", "method not allowed");
            r.headers_mut().insert(header::ALLOW, HeaderValue::from_static(allow));
            return r;
        }
        // LibreCorsa started again: no page, no cookie, its own check
        if p == HANDOVER_PATH {
            return self.serve_handover(req).await;
        }
        // A page's call that it is open needs no session
        if let Some((code, why)) = check_call(&self.session, req.method(), req.headers()) {
            if !(code == "session" && p == ALIVE_PATH) {
                return write_api_error(StatusCode::FORBIDDEN, code, why);
            }
        }
        if app_methods(p).is_some() {
            return self.serve_app(req, p).await;
        }
        let jobs = Arc::clone(&self.jobs);
        match p {
            IMPORTS_PATH => self.serve_imports().await,
            CONVERT_PATH if req.method() == Method::GET => {
                let (job, tc) = tryr!(blocking(move || (jobs.status(), jobs.toolchain_info())).await);
                write_api(StatusCode::OK, &json!({"job": job, "toolchain": tc}))
            }
            CONVERT_PATH => {
                let b = body!(req, ConvertBody, up to MAX_OPTIONS_BODY);
                let r = tryr!(blocking(move || jobs.start_convert(&b.folder, b.item.as_deref(), &b.lines, &b.options)).await);
                answer_start(r)
            }
            INSPECT_PATH => {
                let b = body!(req, InspectBody, up to MAX_OPTIONS_BODY);
                let r = tryr!(blocking(move || jobs.start_inspect(&b.folder, &b.item, &b.options)).await);
                answer_start(r)
            }
            UPDATE_MODS_PATH => {
                let b = body!(req, UpdateModsBody, up to MAX_OPTIONS_BODY);
                let r = tryr!(blocking(move || jobs.start_update(&b.packages.unwrap_or_default())).await);
                answer_start(r)
            }
            UPLOAD_PATH => self.serve_upload(req).await,
            TEST_PATH => {
                let b = body!(req, TestBody);
                let r = tryr!(blocking(move || jobs.start_test(&b.package)).await);
                answer_start(r)
            }
            TOOLCHAIN_PATH => {
                let b = body!(req, ToolchainBody, optional);
                answer_start(jobs.start_toolchain(b.repair))
            }
            CANCEL_PATH => {
                body!(req);
                if !jobs.cancel_running() {
                    return write_api_error(StatusCode::CONFLICT, "idle", "nothing is running");
                }
                write_api(StatusCode::OK, &json!({"job": jobs.status()}))
            }
            _ => write_api_error(StatusCode::NOT_FOUND, "not-found", "not here"),
        }
    }

    /// The import folder's list, with the converter's and the toolchain's state and the running or last job.
    async fn serve_imports(&self) -> Response {
        let (jobs, dir) = (Arc::clone(&self.jobs), self.import_dir.clone());
        let mods_dir = self.mods_dir.clone();
        let features = self.features();
        tryr!(
            blocking(move || {
                let (importers, mut converter) = match jobs.converter() {
                    Some(c) => (c.importers.clone(), json!({"available": true, "version": c.version, "importers": c.importers})),
                    None => (Vec::new(), json!({"available": false})),
                };
                if let Some(o) = jobs.converter().and_then(|c| c.options.as_ref()) {
                    converter["options"] = json!(o);
                }
                let folders = ConfinedDir::open(&dir)
                    .and_then(|root| imports::list_imports(&root, &importers, jobs.scanner(), Instant::now() + LIST_WAIT))
                    .unwrap_or_default();
                write_api(
                    StatusCode::OK,
                    &json!({
                        "features": features,
                        "importDir": dir,
                        "modsDir": mods_dir,
                        "converter": converter,
                        "toolchain": jobs.toolchain_info(),
                        "folders": folders,
                        "job": jobs.status(),
                        "older": jobs.older(&folders),
                    }),
                )
            })
            .await
        )
    }

    /// Puts an archive the panel was given in the import folder, under its own name or, when that is taken,
    /// `<name> (2)`. Only an archive the launcher reads is taken (by its first bytes); it is written under a hidden
    /// name first, so the list never shows half of it.
    async fn serve_upload(&self, req: Request<Body>) -> Response {
        let media = req.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or_default();
        if !media.split(';').next().unwrap_or_default().trim().eq_ignore_ascii_case("application/octet-stream") {
            return write_api_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "content-type", "the body must be application/octet-stream");
        }
        let raw = req.headers().get(UPLOAD_NAME_HEADER).and_then(|v| v.to_str().ok()).unwrap_or_default();
        let name = crate::server::percent_decode(raw).unwrap_or_default();
        if !imports::valid_import_name(&name) || name.eq_ignore_ascii_case("README.txt") {
            return write_api_error(StatusCode::BAD_REQUEST, "bad-name", "not a file name the import folder takes");
        }
        let Ok(_uploading) = self.uploading.try_lock() else {
            return write_api_error(StatusCode::CONFLICT, "busy", "another archive is being put in the import folder");
        };
        let dir = self.import_dir.clone();
        let opened = blocking(move || imports::make_import_dir(&dir).and_then(|()| ConfinedDir::open(&dir))).await;
        let root = match tryr!(opened) {
            Ok(r) => Arc::new(r),
            Err(e) => return write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "write", &e.to_string()),
        };
        let tmp = format!(".upload-{}.part", crate::random_hex(8));
        let mut body = req.into_body().into_data_stream();
        let mut head = Vec::with_capacity(8);
        let mut rest: Vec<axum::body::Bytes> = Vec::new();
        while head.len() < 8 {
            match futures_util::StreamExt::next(&mut body).await {
                Some(Ok(chunk)) => {
                    let take = (8 - head.len()).min(chunk.len());
                    head.extend_from_slice(&chunk[..take]);
                    if take < chunk.len() {
                        rest.push(chunk.slice(take..));
                    }
                }
                _ => break,
            }
        }
        if sniff_archive(&head).is_none() {
            return write_api_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "not-archive", "not a .zip, .7z or .rar archive");
        }
        let file = {
            let (root, tmp) = (Arc::clone(&root), tmp.clone());
            match tryr!(blocking(move || root.create_new(&tmp)).await) {
                Ok(f) => f,
                Err(e) => return write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "write", &e.to_string()),
            }
        };
        // Whatever happens next, the hidden file goes unless it was put in place
        let mut part = PartFile { state: Arc::new(PartState { root: Arc::clone(&root), name: tmp.clone(), done: std::sync::Mutex::new((false, false)) }), placed: false };
        let (tx, rx) = std::sync::mpsc::sync_channel::<axum::body::Bytes>(16);
        let state = Arc::clone(&part.state);
        let writer = std::thread::spawn(move || -> std::io::Result<()> {
            let written = (move || -> std::io::Result<()> {
                let mut f = std::io::BufWriter::with_capacity(1 << 20, file);
                for chunk in rx {
                    f.write_all(&chunk)?;
                }
                f.into_inner().map_err(std::io::IntoInnerError::into_error)?.sync_all()
            })();
            state.done(true);
            written
        });
        let mut total = 0u64;
        let mut failure: Option<Response> = None;
        let send = |chunk: axum::body::Bytes, total: &mut u64| -> Option<Response> {
            *total += chunk.len() as u64;
            if *total > MAX_UPLOAD_BYTES {
                return Some(write_api_error(StatusCode::PAYLOAD_TOO_LARGE, "too-big", "the archive is larger than the launcher takes"));
            }
            tx.send(chunk).err().map(|_| write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "write", "the archive couldn't be written"))
        };
        for chunk in std::iter::once(axum::body::Bytes::from(head)).chain(rest) {
            if let Some(r) = send(chunk, &mut total) {
                failure = Some(r);
                break;
            }
        }
        while failure.is_none() {
            match futures_util::StreamExt::next(&mut body).await {
                None => break,
                Some(Ok(chunk)) => failure = send(chunk, &mut total),
                Some(Err(e)) => failure = Some(write_api_error(StatusCode::BAD_REQUEST, "write", &format!("the archive didn't arrive whole: {e}"))),
            }
        }
        // The writer finishes once every chunk is handed over
        drop(tx);
        let written = tryr!(blocking(move || writer.join().unwrap_or_else(|_| Err(std::io::Error::other("the writer stopped")))).await);
        if let Some(r) = failure {
            return r;
        }
        if let Err(e) = written {
            return write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "write", &e.to_string());
        }
        let placed = {
            let (root, dir) = (Arc::clone(&root), self.import_dir.clone());
            tryr!(
                blocking(move || {
                    let Some(final_name) = imports::free_import_name(&root, &name) else {
                        return Err((StatusCode::CONFLICT, "exists", "the import folder already has files of that name".to_owned()));
                    };
                    // Both names are plain file names in the import folder (no separators: valid_import_name)
                    std::fs::rename(dir.join(&tmp), dir.join(&final_name)).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, "write", e.to_string()))?;
                    Ok(final_name)
                })
                .await
            )
        };
        match placed {
            Ok(final_name) => {
                part.placed = true;
                write_api(StatusCode::CREATED, &json!({"name": final_name}))
            }
            Err((s, code, msg)) => write_api_error(s, code, &msg),
        }
    }

    async fn serve_app(&self, req: Request<Body>, p: &str) -> Response {
        let Some(app) = self.app.as_ref() else {
            return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
        };
        match p {
            OPEN_FOLDER_PATH => {
                let b = body!(req, FolderBody);
                let Some(dir) = app.folders.get(&b.folder).cloned() else {
                    return self.open_user_folder(app, b).await;
                };
                let open = Arc::clone(&app.open);
                let d = dir.clone();
                match tryr!(blocking(move || std::fs::create_dir_all(&d).and_then(|()| open(&d))).await) {
                    Ok(()) => write_api(StatusCode::OK, &json!({"opened": dir})),
                    Err(e) => write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "open-failed", &e.to_string()),
                }
            }
            ALIVE_PATH => {
                let b = body!(req, AliveBody);
                if !valid_page_id(&b.page) {
                    return write_api_error(StatusCode::BAD_REQUEST, "body", "page is not a page's id");
                }
                if let Some(life) = &app.life {
                    life.beat_seen(&b.page, b.closing, b.hidden);
                }
                StatusCode::NO_CONTENT.into_response()
            }
            UPDATE_PATH => match &app.updates {
                Some(u) => write_api(StatusCode::OK, &u.info()),
                None => write_api_error(StatusCode::NOT_FOUND, "not-found", "not here"),
            },
            RESTART_PATH => {
                body!(req);
                if app.busy.as_ref().is_some_and(|b| b()) {
                    return write_api_error(StatusCode::CONFLICT, "busy", &JobError::Busy.to_string());
                }
                let Some(u) = app.updates.as_ref().filter(|u| u.pending().is_some()) else {
                    return write_api_error(StatusCode::CONFLICT, "not-ready", "no update is ready to install");
                };
                u.request_restart();
                write_api(StatusCode::ACCEPTED, &json!({"restarting": true}))
            }
            STEAM_PATH => self.serve_steam(app, req).await,
            SAVE_FILE_PATH => serve_save_file(app, req).await,
            PRESENCE_PATH => {
                let Some(presence) = app.presence.as_ref() else {
                    return write_api_error(StatusCode::NOT_FOUND, "not-found", "Discord presence is off in this build");
                };
                let b = body!(req, PresenceBody);
                if !PRESENCE_ACTIVITIES.contains(&b.activity.as_str()) {
                    return write_api_error(StatusCode::BAD_REQUEST, "body", "activity is not one the launcher knows");
                }
                // A room's code and nothing else: a link, or anything a link could be made of, is refused
                if b.join_room.as_deref().is_some_and(|r| !valid_room_code(r)) {
                    return write_api_error(StatusCode::BAD_REQUEST, "body", "joinRoom is not a room code");
                }
                if b.activity == "off" {
                    presence.set(None);
                } else {
                    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
                    let mut activity = Activity::new(&b.details, &b.state, b.started_at, now);
                    if let Some(room) = &b.join_room {
                        // No button in a build without the site's origin
                        activity = activity.with_join(presence.join_origin(), room);
                    }
                    presence.set(Some(activity));
                }
                StatusCode::NO_CONTENT.into_response()
            }
            WHEEL_PATH => {
                let Some(wheel) = app.wheel.as_ref() else {
                    return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
                };
                // `?after=<version>&wait=<s>`: waits up to that long for another version (a long poll)
                let (mut after, mut wait) = (None, 0u64);
                for (k, v) in req.uri().query().unwrap_or_default().split('&').filter_map(|kv| kv.split_once('=')) {
                    match k {
                        "after" => after = v.parse::<u64>().ok(),
                        "wait" => wait = v.parse::<u64>().unwrap_or(0),
                        _ => {}
                    }
                }
                let view = match after {
                    Some(a) if wait > 0 => wheel.view_after(a, Duration::from_secs(wait)).await,
                    _ => wheel.view(),
                };
                write_api(StatusCode::OK, &view)
            }
            WINDOW_PATH | QUIT_PATH => Self::serve_window(app, req, p).await,
            FFB_PATH | WHEEL_RANGE_PATH => Self::serve_ffb(app, req, p).await,
            TELEMETRY_PATH | TELEMETRY_DRIVE_PATH => Self::serve_telemetry(app, req, p).await,
            LINKS_PATH => {
                let Some(h) = app.handover.clone() else {
                    return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
                };
                let b = body!(req, LinksBody, optional);
                write_api(StatusCode::OK, &h.links.take(Duration::from_secs(b.wait)).await)
            }
            OFFLINE_PATH => Self::serve_offline(app, req).await,
            _ => self.serve_data(app, req, p).await,
        }
    }

    /// The site's hosted files on disk: what is kept and how a run goes (GET), and checking, starting, cancelling and
    /// removing (POST).
    async fn serve_offline(app: &AppApi, req: Request<Body>) -> Response {
        let Some(offline) = app.offline.clone() else {
            return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
        };
        if req.method() == Method::GET {
            return write_api(StatusCode::OK, &offline.status().await);
        }
        let b = match read_json_up_to::<OfflineBody>(req, false, MAX_OFFLINE_BODY_BYTES).await {
            Ok(Some(b)) => b,
            Ok(None) => unreachable!("an empty body is refused"),
            Err(r) => return r,
        };
        let done = match b.action {
            OfflineAction::Plan => offline.plan(b.files),
            OfflineAction::Start => offline.start(),
            OfflineAction::Cancel => {
                offline.cancel();
                Ok(())
            }
            OfflineAction::Remove => match offline.remove().await {
                Ok(Ok(())) => Ok(()),
                Ok(Err(e)) => return write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "remove-failed", &e.to_string()),
                Err(refused) => Err(refused),
            },
        };
        let (code, which, message) = match done {
            Ok(()) => return write_api(StatusCode::OK, &offline.status().await),
            Err(Refusal::Busy) => (409, "busy", "a check or a download is running"),
            Err(Refusal::Files) => (400, "files", "not a list of the site's files"),
            Err(Refusal::Offline) => (409, "offline", "LibreCorsa was started with --offline"),
            Err(Refusal::Space) => (507, "space", "not enough room on the disk"),
            Err(Refusal::Plan) => (409, "state", "nothing is checked and waiting to be downloaded"),
        };
        write_api_error(status(code), which, message)
    }

    /// LibreCorsa started a second time: its links go to the page (when the game's window is the launcher's own) and the
    /// window comes forward. The answer says whether there is a window, so the second start opens one only where there
    /// was none before (`--no-browser`, or the default browser).
    async fn serve_handover(&self, req: Request<Body>) -> Response {
        let Some((app, h)) = self.app.as_ref().and_then(|a| Some((a, a.handover.clone()?))) else {
            return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
        };
        if let Some((code, why)) = instance::check_handover(&h.secret, req.headers()) {
            return write_api_error(StatusCode::FORBIDDEN, code, why);
        }
        let b = body!(req, HandoverBody);
        if !b.within_limits() {
            return write_api_error(StatusCode::BAD_REQUEST, "body", "too many words, or one too long");
        }
        let browser = app.life.as_ref().and_then(|l| l.watched()).filter(|b| !b.has_exited());
        let managed = app.window.as_ref().is_some_and(|w| w.managed());
        let found = links::links_in(&b.words, &|l| eprintln!("{l}"));
        let mut taken = 0;
        if let Some(room) = links::room_to_join(&found).filter(|_| browser.is_some() || managed) {
            h.links.push_join(room);
            taken = 1;
            println!("LibreCorsa was opened again with a link: the game is given its room to join");
        }
        let browser_pid = browser.as_ref().map(crate::lifetime::Browser::pid);
        if let (Some(pid), true) = (browser_pid, b.open) {
            let focus = Arc::clone(&h.focus);
            let _ = tryr!(blocking(move || focus(pid)).await);
        }
        write_api(StatusCode::OK, &HandoverAnswer { window: browser.is_some(), managed, browser_pid, links: taken })
    }

    /// Opens one of the player's folders (`documents` for the one they are in), or shows a file in it selected.
    async fn open_user_folder(&self, app: &AppApi, b: FolderBody) -> Response {
        let Some(user) = app.user.clone() else {
            return write_api_error(StatusCode::BAD_REQUEST, "bad-folder", "no such folder");
        };
        let kind = PlayerFolder::from_key(&b.folder);
        if kind.is_none() && b.folder != USER_ROOT_FOLDER {
            return write_api_error(StatusCode::BAD_REQUEST, "bad-folder", "no such folder");
        }
        let (open, reveal) = (Arc::clone(&app.open), Arc::clone(&app.reveal));
        let done = tryr!(
            blocking(move || -> std::io::Result<Value> {
                let Some(kind) = kind else {
                    let dir = user.ensure_root()?;
                    open(&dir)?;
                    return Ok(json!({"opened": dir}));
                };
                if let Some(file) = (!b.file.is_empty()).then(|| user.file_in(kind, &b.file)).flatten() {
                    reveal(&file)?;
                    return Ok(json!({"opened": file.parent(), "revealed": file}));
                }
                let dir = user.ensure(kind)?;
                open(&dir)?;
                Ok(json!({"opened": dir}))
            })
            .await
        );
        match done {
            Ok(v) => write_api(StatusCode::OK, &v),
            Err(e) => write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "open-failed", &e.to_string()),
        }
    }

    /// The game's window: its preferences (GET), a change and "Restart window" (POST), and Quit to desktop.
    async fn serve_window(app: &AppApi, req: Request<Body>, p: &str) -> Response {
        let Some(window) = app.window.clone() else {
            return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
        };
        if p == QUIT_PATH {
            body!(req);
            // The same wait as the window closing: a conversion, a download or an update's install isn't cut off
            if app.busy.as_ref().is_some_and(|b| b()) || app.updates.as_ref().is_some_and(|u| u.is_installing()) {
                return write_api_error(StatusCode::CONFLICT, "busy", &JobError::Busy.to_string());
            }
            if !window.request(WindowAction::Quit) {
                return write_api_error(StatusCode::CONFLICT, "stopping", "LibreCorsa is already stopping");
            }
            return write_api(StatusCode::ACCEPTED, &json!({"quitting": true}));
        }
        if req.method() == Method::GET {
            return tryr!(blocking(move || write_api(StatusCode::OK, &window.info())).await);
        }
        let change = body!(req, WindowChange);
        if change.restart && !window.managed() {
            return write_api_error(StatusCode::CONFLICT, "no-window", "LibreCorsa has no window of its own to open again (it opened your default browser)");
        }
        let restart = change.restart;
        let w = Arc::clone(&window);
        if let Err((code, which, message)) = tryr!(blocking(move || w.update(&change)).await) {
            return write_api_error(status(code), which, &message);
        }
        if restart && !window.request(WindowAction::Restart) {
            return write_api_error(StatusCode::CONFLICT, "stopping", "LibreCorsa is stopping");
        }
        let status = if restart { StatusCode::ACCEPTED } else { StatusCode::OK };
        tryr!(blocking(move || {
            let mut v = window.info();
            v["restarting"] = Value::Bool(restart);
            write_api(status, &v)
        })
        .await)
    }

    /// The force-feedback choices (GET, POST [`FFB_PATH`]) and the car's rotation ([`WHEEL_RANGE_PATH`]).
    async fn serve_ffb(app: &AppApi, req: Request<Body>, p: &str) -> Response {
        let Some(ffb) = app.ffb.clone() else {
            return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
        };
        if p == WHEEL_RANGE_PATH {
            let b = body!(req, CarRange);
            let want = match b.request() {
                Ok(w) => w,
                Err(m) => return write_api_error(StatusCode::BAD_REQUEST, "body", &m),
            };
            // A new rotation lets go of an open wheel (its loop thread is joined): off the async threads
            return tryr!(blocking(move || {
                ffb.set_car(want);
                write_api(StatusCode::OK, &ffb.info())
            })
            .await);
        }
        if req.method() == Method::GET {
            return tryr!(blocking(move || write_api(StatusCode::OK, &ffb.info())).await);
        }
        let change = body!(req, FfbChange);
        tryr!(blocking(move || match ffb.update(change) {
            Ok(()) => write_api(StatusCode::OK, &ffb.info()),
            Err((code, which, message)) => write_api_error(status(code), which, &message),
        })
        .await)
    }

    /// The telemetry export: its choice (GET, POST [`TELEMETRY_PATH`]) and the drive the page says runs
    /// ([`TELEMETRY_DRIVE_PATH`]).
    async fn serve_telemetry(app: &AppApi, req: Request<Body>, p: &str) -> Response {
        let Some(t) = app.telemetry.clone() else {
            return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
        };
        if p == TELEMETRY_DRIVE_PATH {
            let drive = match body!(req, DriveInfo).checked() {
                Ok(d) => d,
                Err(m) => return write_api_error(StatusCode::BAD_REQUEST, "body", &m),
            };
            t.set_drive(drive);
            return StatusCode::NO_CONTENT.into_response();
        }
        if req.method() == Method::GET {
            return write_api(StatusCode::OK, &t.info());
        }
        let change = body!(req, TelemetryChange);
        tryr!(blocking(move || match t.update(change) {
            Ok(()) => write_api(StatusCode::OK, &t.info()),
            Err((code, which, message)) => write_api_error(status(code), which, &message),
        })
        .await)
    }

    /// Whether LibreCorsa is in Steam (GET), and adding it (POST).
    async fn serve_steam(&self, app: &AppApi, req: Request<Body>) -> Response {
        let Some(steam) = app.steam.clone() else {
            return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
        };
        if req.method() == Method::GET {
            return tryr!(blocking(move || write_api(StatusCode::OK, &steam.status())).await);
        }
        body!(req);
        let Ok(_adding) = app.adding_to_steam.try_lock() else {
            return write_api_error(StatusCode::CONFLICT, "busy", "LibreCorsa is already being added to Steam");
        };
        match tryr!(blocking(move || steam.add()).await) {
            Ok(res) => write_api(StatusCode::OK, &res),
            Err(e) => {
                if e.code() == "steam-failed" {
                    eprintln!("Couldn't add LibreCorsa to Steam: {e}");
                }
                write_api_error(status(e.http_status()), e.code(), &e.to_string())
            }
        }
    }

    /// The data folder: where it is (GET), the folder dialog, a typed folder's check, and a change.
    async fn serve_data(&self, app: &AppApi, req: Request<Body>, p: &str) -> Response {
        let Some(data) = app.data.clone() else {
            return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
        };
        match p {
            DATA_FOLDER_PATH if req.method() == Method::GET => tryr!(blocking(move || write_api(StatusCode::OK, &data.info())).await),
            DATA_PICK_PATH => {
                body!(req);
                match tryr!(blocking(move || data.pick()).await) {
                    PickAnswer::Busy(m) => write_api_error(StatusCode::CONFLICT, "busy", m),
                    PickAnswer::NoDialog(m) => write_api_error(StatusCode::NOT_FOUND, "no-dialog", &m),
                    PickAnswer::Failed(m) => {
                        eprintln!("The folder dialog failed: {m}");
                        write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "dialog-failed", &m)
                    }
                    PickAnswer::Cancelled => write_api(StatusCode::OK, &json!({"cancelled": true})),
                    PickAnswer::Checked(c) => write_api(StatusCode::OK, &json!({"check": c})),
                }
            }
            DATA_CHECK_PATH => {
                let b = body!(req, DirBody);
                tryr!(blocking(move || write_api(StatusCode::OK, &json!({"check": data.check(&b.dir)}))).await)
            }
            _ => {
                let b = body!(req, ChangeBody);
                if b.mode != "move" && b.mode != "switch" {
                    return write_api_error(StatusCode::BAD_REQUEST, "body", r#"mode is "move" or "switch""#);
                }
                match tryr!(blocking(move || data.change_mode(&b.dir, &b.mode)).await) {
                    Ok(a) => write_api(StatusCode::ACCEPTED, &json!({"restarting": true, "dir": a.dir})),
                    Err(r) => write_api_error(status(r.status), &r.code, &r.message),
                }
            }
        }
    }
}

/// A piece of a saved file for its writer: data, or the end of a body that arrived whole.
enum Piece {
    Data(axum::body::Bytes),
    End,
}

/// Saves the body as a new file in one of the player's folders (`x-librecorsa-folder`), under the name
/// `x-librecorsa-file` asks for (URI-encoded), made safe and never over another file ([`UserFolders::create_new`]).
/// The body is written as it arrives, up to the folder's size; a body that doesn't arrive whole leaves nothing.
async fn serve_save_file(app: &AppApi, req: Request<Body>) -> Response {
    let Some(user) = app.user.clone() else {
        return write_api_error(StatusCode::NOT_FOUND, "not-found", "not here");
    };
    // Read out first: the request's body isn't Sync, so nothing may borrow the request across an await
    let [media, folder, raw_name, length] = [header::CONTENT_TYPE.as_str(), FOLDER_HEADER, UPLOAD_NAME_HEADER, header::CONTENT_LENGTH.as_str()]
        .map(|k| req.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or_default().to_owned());
    if !media.split(';').next().unwrap_or_default().trim().eq_ignore_ascii_case("application/octet-stream") {
        return write_api_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "content-type", "the body must be application/octet-stream");
    }
    let Some(kind) = PlayerFolder::from_key(&folder) else {
        return write_api_error(StatusCode::BAD_REQUEST, "bad-folder", "no such folder");
    };
    let name = crate::server::percent_decode(&raw_name).unwrap_or_default();
    let too_big = || write_api_error(StatusCode::PAYLOAD_TOO_LARGE, "too-big", &SaveError::TooBig.to_string());
    if length.trim().parse::<u64>().is_ok_and(|n| n > kind.max_bytes()) {
        return too_big();
    }
    let created = tryr!(blocking(move || user.create_new(kind, &name)).await);
    let new = match created {
        Ok(n) => n,
        Err(e @ SaveError::BadName) => return write_api_error(StatusCode::BAD_REQUEST, e.code(), &e.to_string()),
        Err(e) => return write_api_error(StatusCode::INTERNAL_SERVER_ERROR, e.code(), &e.to_string()),
    };
    let (file, path, saved_name) = (new.file, new.path.clone(), new.name.clone());
    let (tx, rx) = std::sync::mpsc::sync_channel::<Piece>(16);
    // The writer removes the file unless the whole body reached it: also when this handler is dropped mid-way, which
    // drops the sender before its end
    let writer = std::thread::spawn(move || -> std::io::Result<()> {
        let written = (move || -> std::io::Result<()> {
            let mut f = std::io::BufWriter::with_capacity(1 << 20, file);
            for piece in rx {
                match piece {
                    Piece::Data(b) => f.write_all(&b)?,
                    Piece::End => return f.into_inner().map_err(std::io::IntoInnerError::into_error)?.sync_all(),
                }
            }
            Err(std::io::Error::other("the file didn't arrive whole"))
        })();
        if written.is_err() {
            let _ = std::fs::remove_file(&path);
        }
        written
    });
    let mut body = req.into_body().into_data_stream();
    let mut total = 0u64;
    let mut failure: Option<Response> = None;
    loop {
        match futures_util::StreamExt::next(&mut body).await {
            None => {
                let _ = tx.send(Piece::End);
                break;
            }
            Some(Ok(chunk)) => {
                total += chunk.len() as u64;
                if total > kind.max_bytes() {
                    failure = Some(too_big());
                    break;
                }
                if tx.send(Piece::Data(chunk)).is_err() {
                    failure = Some(write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "write", "the file couldn't be written"));
                    break;
                }
            }
            Some(Err(e)) => {
                failure = Some(write_api_error(StatusCode::BAD_REQUEST, "write", &format!("the file didn't arrive whole: {e}")));
                break;
            }
        }
    }
    drop(tx);
    let written = tryr!(blocking(move || writer.join().unwrap_or_else(|_| Err(std::io::Error::other("the writer stopped")))).await);
    if let Some(r) = failure {
        return r;
    }
    match written {
        Ok(()) => write_api(StatusCode::CREATED, &json!({"folder": kind.key(), "name": saved_name, "path": new.path, "dir": new.path.parent()})),
        Err(e) => write_api_error(StatusCode::INTERNAL_SERVER_ERROR, "write", &e.to_string()),
    }
}

/// Answers a request that started a job (202 with its status) or couldn't (`answerStart`).
fn answer_start(r: Result<crate::jobs::JobStatus, JobError>) -> Response {
    match r {
        Ok(st) => write_api(StatusCode::ACCEPTED, &json!({"job": st})),
        Err(e) => {
            let (s, code) = e.http_status();
            write_api_error(status(s), code, &e.to_string())
        }
    }
}

/// The identity's extra fields for a launcher with the API: the Mods panel offers conversion only from a launcher
/// that has the import folder, and only in the window that holds its session; `features` says what else it does (the
/// window's and Quit to desktop's controls show only where it says so), without the session or the import folder's
/// scan the imports list waits on.
#[must_use]
pub fn identity_fields(api: &LauncherApi, headers: &HeaderMap) -> [(&'static str, Value); 3] {
    // The features here too, so the page knows them from the identity it reads once, without listing the import folder
    [("imports", Value::Bool(true)), ("session", Value::Bool(api.session.valid(headers))), ("features", json!(api.features()))]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn go_json_escapes_as_go() {
        assert_eq!(go_json(&json!({"a": "<b>&\u{2028}"})), b"{\"a\":\"\\u003cb\\u003e\\u0026\\u2028\"}\n");
    }

    #[test]
    fn paths_and_methods() {
        assert_eq!(methods(CONVERT_PATH), Some("GET, POST"));
        assert_eq!(methods(STEAM_PATH), Some("GET, POST"));
        assert_eq!(methods(ALIVE_PATH), Some("POST"));
        assert_eq!((methods(SAVE_FILE_PATH), methods(PRESENCE_PATH), methods(WHEEL_PATH)), (Some("POST"), Some("POST"), Some("GET")));
        assert_eq!(methods(WINDOW_PATH), Some("GET, POST"));
        assert_eq!(methods(QUIT_PATH), Some("POST"));
        assert_eq!(methods("/__launcher/nope"), None);
        assert!(is_api_path(DATA_CHECK_PATH));
        assert!(!is_api_path("/__launcher"));
        assert!(!is_api_path(crate::session::OPEN_PATH));
    }

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(*k, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn calls_are_checked_as_go_checks_them() {
        let s = Session::new(47826);
        let cookie = format!("{}={}", s.cookie_name(), s.current());
        let good = [("host", "127.0.0.1:47826"), (API_HEADER, "1"), ("origin", "http://127.0.0.1:47826"), ("cookie", cookie.as_str())];
        assert_eq!(check_call(&s, &Method::POST, &headers(&good)), None);
        assert_eq!(check_call(&s, &Method::GET, &headers(&good[..2])).map(|c| c.0), Some("session"));
        // No header
        assert_eq!(check_call(&s, &Method::GET, &headers(&good[2..])).map(|c| c.0), Some("forbidden"));
        // Another site
        let mut cross = good.to_vec();
        cross.push(("sec-fetch-site", "cross-site"));
        assert_eq!(check_call(&s, &Method::GET, &headers(&cross)).map(|c| c.0), Some("forbidden"));
        // A POST from another origin, or with none
        let mut other = good.to_vec();
        other[2] = ("origin", "http://localhost:47826");
        assert_eq!(check_call(&s, &Method::POST, &headers(&other)).map(|c| c.0), Some("forbidden"));
        let none = [good[0], good[1], good[3]];
        assert_eq!(check_call(&s, &Method::POST, &headers(&none)).map(|c| c.0), Some("forbidden"));
        // A GET needs no Origin
        assert_eq!(check_call(&s, &Method::GET, &headers(&none)), None);
    }
}
