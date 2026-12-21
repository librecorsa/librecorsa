//! The command line: every option of the Go launcher (`launcher/main.go`, `launcher/browser.go`), read the way Go's
//! `flag` package reads them, plus the sidecar's own `--ffb-port` and `--dry-run-ffb`.
//!
//! An option takes one dash or two (`-port`, `--port`). A value follows `=` or comes as the next argument
//! (`--port=47826`, `--port 47826`); a switch takes `=true` / `=false` only after `=`. `--` ends the options. Words
//! after the options are kept as they are ([`Options::words`]): a `librecorsa://` link the system opens the app with
//! comes there, after `--` so nothing in it can be read as an option ([`crate::links`]).

use std::collections::BTreeSet;
use std::fmt;

/// The port the game is served on. Fixed: the browser keeps a site's saves per origin, and the origin has the port.
pub const DEFAULT_PORT: u16 = 47_826;
/// The force feedback relay's port (`src/lib/input/wheel-ffb.ts` `FFB_BRIDGE_PORT`).
pub const DEFAULT_FFB_PORT: u16 = lc_input::protocol::BRIDGE_PORT;
/// The site mirrored when `--site` isn't given.
pub const DEFAULT_SITE: &str = "https://librecorsa.org";

/// What the command line asked for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Options {
    /// Folder of the game's static export
    pub game: String,
    /// Folder of mod packages
    pub mods: String,
    /// Folder of circuits and cars to convert
    pub import: String,
    /// The converter bundle
    pub converter: String,
    /// The launcher art
    pub art: String,
    /// Where the converter's downloaded tools go
    pub toolchain: String,
    /// The live site to mirror ("" for none)
    pub site: String,
    /// Where LibreCorsa keeps its data
    pub data: String,
    /// Where the site's files are kept
    pub cache: String,
    pub offline: bool,
    pub port: u16,
    pub no_browser: bool,
    pub fullscreen: bool,
    pub no_update: bool,
    /// Linux: Chrome with WebGPU on (Vulkan)
    pub webgpu: bool,
    /// Frames as fast as the GPU draws them (no vsync)
    pub uncapped_fps: bool,
    pub version: bool,
    /// The force feedback relay's port; 0 turns the relay off
    pub ffb_port: u16,
    /// Drive no wheel: record the force instead (tests, and checking a setup without one)
    pub dry_run_ffb: bool,
    /// Play every physics step's force at the wheel's own 2 ms tick; only counts when given (see [`Options::given`])
    pub ffb_playout: bool,
    /// The options given on the command line, by name (Go's `flag.Visit`)
    pub given: BTreeSet<&'static str>,
    /// The words after the options (a link the app was opened with), never read as options
    pub words: Vec<String>,
    /// How many of the arguments were options: after them come `--`, if given, and [`Options::words`]
    pub options_end: usize,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            game: String::new(),
            mods: String::new(),
            import: String::new(),
            converter: String::new(),
            art: String::new(),
            toolchain: String::new(),
            site: DEFAULT_SITE.to_owned(),
            data: String::new(),
            cache: String::new(),
            offline: false,
            port: DEFAULT_PORT,
            no_browser: false,
            fullscreen: false,
            no_update: false,
            webgpu: false,
            uncapped_fps: false,
            version: false,
            ffb_port: DEFAULT_FFB_PORT,
            dry_run_ffb: false,
            ffb_playout: false,
            given: BTreeSet::new(),
            words: Vec::new(),
            options_end: 0,
        }
    }
}

impl Options {
    /// Whether `name` was on the command line.
    #[must_use]
    pub fn given(&self, name: &str) -> bool {
        self.given.contains(name)
    }
}

/// `args` without the words after the options: what a launcher started again (an update, a data folder's move) is
/// given, so a link it was opened with isn't opened a second time.
#[must_use]
pub fn options_only<S: Clone>(args: &[S], opts: &Options) -> Vec<S> {
    args[..opts.options_end.min(args.len())].to_vec()
}

/// What parsing found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Parsed {
    /// Run with these options
    Run(Box<Options>),
    /// `-h` / `--help`: print this and exit 0
    Help(String),
}

/// A command line that can't be read (exit 2, as Go's `flag` does).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliError(pub String);

impl fmt::Display for CliError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for CliError {}

#[derive(Clone, Copy)]
enum Kind {
    Text,
    Switch,
    Port { zero_ok: bool },
}

/// Each option: its name, what it takes, and its help line.
const SPEC: &[(&str, Kind, &str)] = &[
    ("game", Kind::Text, "folder of the game's static export (default: game/ beside the launcher, else ../out)"),
    ("mods", Kind::Text, "folder of mod packages (default: Documents/LibreCorsa/mods; in a clone ../public/mods)"),
    ("import", Kind::Text, "folder of circuits and cars to convert (default: Documents/LibreCorsa/import; in a clone import/)"),
    ("converter", Kind::Text, "the converter bundle (default: converter/ beside the launcher, else dist/converter)"),
    ("art", Kind::Text, "the launcher art: cover, background, logo, icons (default: art/ beside the launcher, else ../public/press/launcher)"),
    ("toolchain", Kind::Text, "where the converter's downloaded tools go (default: toolchain/ in the data folder)"),
    ("site", Kind::Text, "the live site to mirror (default: https://librecorsa.org; none in a clone); \"\" for none"),
    (
        "data",
        Kind::Text,
        "where LibreCorsa keeps its data: the browser profile with the saves, the site's files, the converter's tools (default: the folder picked in the game's settings, else the per-user config folder)",
    ),
    ("cache", Kind::Text, "where the site's files are kept (default: site/ in the data folder)"),
    ("offline", Kind::Switch, "never contact the site: what is kept, else the export"),
    ("port", Kind::Port { zero_ok: false }, "port on 127.0.0.1 (keep it fixed: the browser keeps saves per port)"),
    ("no-browser", Kind::Switch, "only serve; don't open a browser"),
    ("fullscreen", Kind::Switch, "open the game's window full screen (Playnite's full-screen mode, Steam Big Picture)"),
    ("no-update", Kind::Switch, "don't check for updates, nor install one"),
    ("webgpu", Kind::Switch, "Linux: start Chrome with WebGPU switched on (Vulkan) for the Ultra graphics preset; some drivers misbehave"),
    ("uncapped-fps", Kind::Switch, "draw frames as fast as the GPU can, not once per screen refresh (no vsync): may tear, and heats the GPU"),
    ("version", Kind::Switch, "print the version and exit"),
    ("ffb-port", Kind::Port { zero_ok: true }, "port of the force feedback relay on 127.0.0.1 (default 18500); 0 turns it off"),
    ("dry-run-ffb", Kind::Switch, "drive no wheel: record the force instead"),
    (
        "ffb-playout",
        Kind::Switch,
        "play every physics step's force to the wheel at its own 2 ms tick (500 Hz), not the newest of each frame; =false for the old way. Overrides the game's setting for this run",
    ),
];

/// The help text.
#[must_use]
pub fn usage() -> String {
    let mut out = String::from("Usage of librecorsa:\n");
    for (name, kind, help) in SPEC {
        let arg = match kind {
            Kind::Text => " string",
            Kind::Port { .. } => " int",
            Kind::Switch => "",
        };
        out.push_str(&format!("  -{name}{arg}\n    \t{help}\n"));
    }
    out
}

/// Reads `args` (without the program name).
///
/// # Errors
/// An unknown option, a missing or bad value, or a port out of range.
pub fn parse<S: AsRef<str>>(args: &[S]) -> Result<Parsed, CliError> {
    let mut o = Options::default();
    let mut i = 0;
    let mut words_from = args.len();
    while i < args.len() {
        let arg = args[i].as_ref();
        i += 1;
        if arg == "--" {
            words_from = i;
            break;
        }
        let Some(body) = arg.strip_prefix("--").or_else(|| arg.strip_prefix('-')) else {
            // The first word that isn't an option ends them
            words_from = i - 1;
            break;
        };
        if body.is_empty() || body.starts_with('-') || body.starts_with('=') {
            return Err(CliError(format!("bad flag syntax: {arg}")));
        }
        let (name, inline) = match body.split_once('=') {
            Some((n, v)) => (n, Some(v)),
            None => (body, None),
        };
        if name == "h" || name == "help" {
            return Ok(Parsed::Help(usage()));
        }
        let Some(&(key, kind, _)) = SPEC.iter().find(|(n, _, _)| *n == name) else {
            return Err(CliError(format!("flag provided but not defined: -{name}")));
        };
        let value = match (kind, inline) {
            (Kind::Switch, None) => "true".to_owned(),
            (_, Some(v)) => v.to_owned(),
            (_, None) => {
                let Some(next) = args.get(i) else {
                    return Err(CliError(format!("flag needs an argument: -{name}")));
                };
                i += 1;
                next.as_ref().to_owned()
            }
        };
        set(&mut o, key, kind, &value)?;
        o.given.insert(key);
    }
    // Neither `--` nor the word that ended the options is one
    o.options_end = if words_from > 0 && args.get(words_from - 1).is_some_and(|a| a.as_ref() == "--") { words_from - 1 } else { words_from };
    o.words = args.get(words_from..).unwrap_or_default().iter().map(|a| a.as_ref().to_owned()).collect();
    Ok(Parsed::Run(Box::new(o)))
}

fn set(o: &mut Options, key: &'static str, kind: Kind, value: &str) -> Result<(), CliError> {
    match kind {
        Kind::Text => {
            let slot = match key {
                "game" => &mut o.game,
                "mods" => &mut o.mods,
                "import" => &mut o.import,
                "converter" => &mut o.converter,
                "art" => &mut o.art,
                "toolchain" => &mut o.toolchain,
                "site" => &mut o.site,
                "data" => &mut o.data,
                _ => &mut o.cache,
            };
            value.clone_into(slot);
        }
        Kind::Switch => {
            let on = parse_bool(value).ok_or_else(|| CliError(format!("invalid boolean value {value:?} for -{key}")))?;
            let slot = match key {
                "offline" => &mut o.offline,
                "no-browser" => &mut o.no_browser,
                "fullscreen" => &mut o.fullscreen,
                "no-update" => &mut o.no_update,
                "webgpu" => &mut o.webgpu,
                "uncapped-fps" => &mut o.uncapped_fps,
                "version" => &mut o.version,
                "ffb-playout" => &mut o.ffb_playout,
                _ => &mut o.dry_run_ffb,
            };
            *slot = on;
        }
        Kind::Port { zero_ok } => {
            let n: i64 = value.trim().parse().map_err(|_| CliError(format!("invalid value {value:?} for flag -{key}: parse error")))?;
            let low = i64::from(!zero_ok);
            let port = u16::try_from(n).ok().filter(|p| i64::from(*p) >= low).ok_or_else(|| CliError(format!("--{key} {n} is not a port")))?;
            if key == "port" {
                o.port = port;
            } else {
                o.ffb_port = port;
            }
        }
    }
    Ok(())
}

/// Go's `strconv.ParseBool`.
fn parse_bool(s: &str) -> Option<bool> {
    match s {
        "1" | "t" | "T" | "true" | "TRUE" | "True" => Some(true),
        "0" | "f" | "F" | "false" | "FALSE" | "False" => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(args: &[&str]) -> Options {
        match parse(args).unwrap() {
            Parsed::Run(o) => *o,
            Parsed::Help(_) => panic!("help"),
        }
    }

    #[test]
    fn defaults() {
        let o = run(&[]);
        assert_eq!((o.port, o.ffb_port, o.site.as_str()), (47_826, 18_500, DEFAULT_SITE));
        assert!(!o.no_browser && !o.dry_run_ffb && o.given.is_empty());
    }

    #[test]
    fn one_or_two_dashes_and_both_value_forms() {
        let o = run(&["-port", "50000", "--game=/g", "--no-browser", "-mods", "/m", "--webgpu=false", "-uncapped-fps", "--ffb-port", "0"]);
        assert_eq!((o.port, o.game.as_str(), o.mods.as_str(), o.ffb_port), (50_000, "/g", "/m", 0));
        assert!(o.no_browser && !o.webgpu && o.uncapped_fps);
        assert!(o.given("port") && o.given("webgpu") && !o.given("data"));
    }

    #[test]
    fn every_go_option_is_known() {
        for name in ["game", "mods", "import", "converter", "art", "toolchain", "site", "data", "cache"] {
            assert!(run(&[&format!("--{name}=x")]).given(name), "{name}");
        }
        for name in ["offline", "no-browser", "fullscreen", "no-update", "webgpu", "uncapped-fps", "version", "dry-run-ffb", "ffb-playout"] {
            assert!(run(&[&format!("-{name}")]).given(name), "{name}");
        }
        assert_eq!(run(&["--site="]).site, "");
    }

    #[test]
    fn the_playout_switch_counts_only_when_given() {
        let o = run(&[]);
        assert!(!o.ffb_playout && !o.given("ffb-playout"));
        let o = run(&["--ffb-playout"]);
        assert!(o.ffb_playout && o.given("ffb-playout"));
        let o = run(&["--ffb-playout=false"]);
        assert!(!o.ffb_playout && o.given("ffb-playout"));
    }

    #[test]
    fn bad_lines() {
        assert!(parse(&["--nope"]).is_err());
        assert!(parse(&["--port"]).is_err());
        assert!(parse(&["--port", "0"]).is_err());
        assert!(parse(&["--port=65536"]).is_err());
        assert!(parse(&["--port=x"]).is_err());
        assert!(parse(&["--ffb-port=70000"]).is_err());
        assert!(parse(&["--offline=maybe"]).is_err());
        assert!(parse(&["---port=1"]).is_err());
        assert_eq!(run(&["--port", "65535"]).port, 65_535);
        assert!(matches!(parse(&["-h"]), Ok(Parsed::Help(_))));
    }

    #[test]
    fn options_end_at_the_first_word_or_double_dash() {
        let o = run(&["--offline", "word", "--port=1"]);
        assert!(o.offline && o.port == DEFAULT_PORT);
        let o = run(&["--", "--port=1"]);
        assert_eq!(o.port, DEFAULT_PORT);
    }

    #[test]
    fn the_words_after_the_options_are_kept_and_never_read_as_options() {
        let args = ["--port=50000", "--", "librecorsa://join/K7Q2XD", "--data=/evil"];
        let o = run(&args);
        assert_eq!((o.port, o.data.as_str()), (50_000, ""));
        assert_eq!(o.words, ["librecorsa://join/K7Q2XD", "--data=/evil"]);
        assert_eq!(options_only(&args, &o), ["--port=50000"]);
        let args = ["--offline", "librecorsa://join/ABC", "x"];
        let o = run(&args);
        assert_eq!((o.words.len(), options_only(&args, &o)), (2, vec!["--offline"]));
        let o = run(&["--no-browser"]);
        assert!(o.words.is_empty());
        assert_eq!(options_only(&["--no-browser"], &o), ["--no-browser"]);
        let o = run(&[]);
        assert!(o.words.is_empty() && o.options_end == 0);
        let o = run(&["--"]);
        assert!(o.words.is_empty());
        assert!(options_only(&["--"], &o).is_empty());
        // A value that looks like a word is the option's
        let args = ["--data", "librecorsa://join/ABC"];
        let o = run(&args);
        assert!(o.words.is_empty() && o.data == "librecorsa://join/ABC");
        assert_eq!(options_only(&args, &o), args);
    }
}
