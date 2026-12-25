//! The converter's jobs end to end (`launcher/jobs_test.go`, and the job cases of `launcher/api_test.go`): a
//! conversion's steps, progress and result, one job at a time, a cancel that stops the whole process tree, each start
//! refusal's code, a package test, and the toolchain's download job against a local server.
//!
//! A small `/bin/sh` script file stands in for the toolchain's Node and uv (pinned by its SHA-256, as the real ones
//! are): run as Node with the mod tool's path it acts as the mod tool, run as uv it fetches a stand-in Python. The
//! launcher runs it as it runs the real programs, argv-only; no shell is asked to read a command line.

#![cfg(unix)]

mod common;

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::TempDir;
use lc_desktop::archives::ConfinedDir;
use lc_desktop::imports::{ConverterInfo, KIND_AC_CAR, KIND_BLENDER_TRACK, list_imports, load_converter};
use lc_desktop::jobs::options::{ImportOptions, JobOffer};
use lc_desktop::jobs::{JOB_CONVERT, JOB_INSPECT, JOB_TEST, JOB_TOOLCHAIN, JobError, JobState, JobStatus, Jobs, JobsConfig};
use lc_desktop::net;
use lc_desktop::toolchain::{ArchiveFormat, FetchConfig, PinnedFile, PlatformPins, Toolchain, ToolchainConfig};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// The stand-in for Node (as the mod tool) and uv. The mod tool imports by the source folder's name: "slow" runs until
/// stopped (with a grandchild), "stubborn" too but ignores being asked to end, "fail" fails with a traceback and a
/// `failed:` line, "crash" with a traceback only, "mute" with nothing said, anything else writes a package with a
/// personal-use licence, saying its steps as the converter does (and the files it was given, for a folder; for a car
/// also what was brought along beside it, where its temporary files go, a fix and an offer). A car needs the cars its
/// `needs.txt` names.
const SCRIPT: &str = r##"#!/bin/sh
say() { printf '%s\n' "$*"; }
tb() {
  say "Traceback (most recent call last):" >&2
  say '  File "convert.py", line 10, in <module>' >&2
  say "ValueError: the mesh has no faces" >&2
}
modtool() {
  if [ "$#" -eq 2 ] && [ "$1" = check ]; then
    if [ ! -f "$2/mod.json" ] || grep -q '"country":""' "$2/mod.json"; then
      say "FAIL  $2"
      say "      tracks[0].country: must be a non-empty string"
      exit 1
    fi
    say "OK    ${2##*/} (1 files) in $2"
    exit 0
  fi
  if [ "$#" -eq 2 ] && [ "$1" = test ]; then
    name=${2##*/}
    say "==> Checking the package as the game loads it"
    say "==> Driving GT X (mod:$name/gt-x)"
    say "result: GT X drives sanely: 0-100 km/h in 3.8 s, 282 km/h flat out"
    say "warning: GT X: its engine plays 16 dB louder than the game's cars"
    case "$name" in *failing*)
      say "problem: Ring: no AI car laps it cleanly, on its plan or its own driver"
      say "failed: $name: 1 problem, the first: Ring: no AI car laps it cleanly, on its plan or its own driver" >&2
      exit 1;;
    esac
    say "done: $name passes: 1 car tested, as the game's own ports are"
    exit 0
  fi
  if [ "$#" -ge 2 ] && [ "$1" = inspect ]; then
    name=${2##*/}; shift 2
    say "inspecting $name with $*"
    liveries='"red","blue"'
    case "$name" in *liveries*)
      liveries='"first"'; i=1
      while [ "$i" -lt 128 ]; do liveries="$liveries,\"a livery with a name as long as they come, number $i\""; i=$((i+1)); done;;
    esac
    say "car: {\"name\":\"Car\",\"base\":{\"id\":\"amg-gt3\",\"title\":\"AMG GT3\"},\"class\":{\"id\":\"gt3\",\"title\":\"GT\"},\"physics\":\"base\",\"keepable\":true,\"ownSound\":true,\"sound\":\"lc26\",\"liveries\":[$liveries],\"argv\":[\"x\"]}"
    say "done: it converts"
    exit 0
  fi
  if [ "$#" -eq 3 ] && [ "$1" = needs ]; then
    if [ -f "$3/needs.txt" ]; then tr ' ' '\n' < "$3/needs.txt" | sed 's/^/needs: /'; fi
    exit 0
  fi
  if [ "$#" -lt 5 ] || [ "$1" != import ] || [ "$4" != --out ]; then
    say "usage: import <kind> <source> --out <mods>, got $*"
    exit 2
  fi
  kind=$2; source=$3; mods=$5
  cwd=$(pwd)
  say "importing $kind from ${source##*/} in ${cwd##*/}"
  say "source path $source"
  if [ "$#" -gt 5 ]; then shift 5; say "options $*"; fi
  if [ -n "${NODE_OPTIONS:-}" ]; then say "NODE_OPTIONS set"; else say "NODE_OPTIONS unset"; fi
  say "PATH starts with ${PATH%%:*}"
  say "site ${LIBRECORSA_SITE:-none}"
  say "cargo variables $(env | grep -c '^CARGO')"
  case "$source" in
  *.glb) dir=${source%/*}; name=${dir##*/};;
  *) name=${source##*/}; (cd "$source" && find . -type f | sed 's|^\./|staged |' | LC_ALL=C sort);;
  esac
  if [ "$kind" = ac-car ]; then
    (cd "${source%/content/cars/*}" && find content extension -type f 2>/dev/null | grep -v "^content/cars/$name/" | sed 's|^|beside |' | LC_ALL=C sort)
    say scratch > "$TMPDIR/left-behind.txt"
    say "temporary files in ${TMPDIR##*/}"
    say 'fix: {"kind":"idle","from":"0 rpm","to":"1000 rpm","why":"Its engine would stall."}'
    say "offer: keep-physics"
  fi
  say "==> Reading the source"
  case "$name" in
  *slow*) sleep 60 & say "$!" > "$mods/child.pid"; say working; wait; exit 0;;
  *stubborn*) trap '' TERM; sleep 60 & say "$!" > "$mods/child.pid"; say working; wait; exit 0;;
  *fail*)
    say "FAIL  tests.fail: track_data.json names ring.glb, which isn't there"
    tb
    say "failed: track_data.json names ring.glb, which isn't there" >&2
    exit 1;;
  *crash*) tb; exit 1;;
  *mute*) exit 1;;
  esac
  say "progress: 40% textures"
  say "progress: 140% beyond"
  say "warning: the source has no preview image, so the menu shows none"
  say "==> Writing the package"
  id="tests.$(printf '%s' "$name" | tr 'A-Z_' 'a-z-')"
  mkdir -p "$mods/$id"
  country=Testland
  case "$name" in *broken*) country=;; esac
  # A car's package holds one too, for a car is told by it (`imported-from.txt`)
  cars=; if [ "$kind" = ac-car ]; then cars=",\"cars\":[{\"id\":\"c\",\"title\":\"Converted $name\"}]"; fi
  tracks="[{\"id\":\"ring\",\"name\":\"Ring\",\"country\":\"$country\",\"credit\":{\"author\":\"Original Studio\",\"license\":\"All rights reserved\"}}]"
  case "$name" in *layouts*)
    tracks='[{"id":"gp","name":"Ring","layout":"Grand Prix","country":"Testland"},{"id":"club","name":"Ring","layout":"Club","country":"Testland"},{"id":"odd","name":"Ring","layout":7,"country":"Testland"}]';;
  esac
  printf '%s' "{\"format\":1,\"id\":\"$id\",\"name\":\"Converted $name\",\"version\":\"1.0.0\",\"credit\":{\"author\":\"Someone\",\"license\":\"Personal use only\",\"note\":\"From the source: for personal use only\"},\"tracks\":$tracks$cars}" > "$mods/$id/mod.json"
  printf '\033[32mOK\033[0m    %s\n' "$id"
  say "      Licence: for personal use only, do not redistribute"
  say "done: Converted $name (1 circuit)"
  exit 0
}
case "$1" in
*/scripts/mods/mod-tool.mjs) shift; modtool "$@";;
python|run)
  say "uv: $*"
  if [ "$1" = python ]; then
    mkdir -p "$UV_PYTHON_INSTALL_DIR/cpython-3.14-test/bin" && printf py > "$UV_PYTHON_INSTALL_DIR/cpython-3.14-test/bin/python3"
  else
    mkdir -p "$UV_CACHE_DIR/wheels" && printf ok > "$UV_CACHE_DIR/wheels/cached"
  fi
  exit 0;;
esac
say "unknown: $*"
exit 2
"##;

fn sha(b: &[u8]) -> String {
    Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
}

fn write(p: &Path, body: impl AsRef<[u8]>) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, body).unwrap();
}

fn write_program(p: &Path, body: &[u8]) {
    use std::os::unix::fs::PermissionsExt;
    write(p, body);
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, body) in entries {
        w.start_file(*name, opts).unwrap();
        w.write_all(body).unwrap();
    }
    w.finish().unwrap().into_inner()
}

fn tar_gz(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    let mut b = tar::Builder::new(gz);
    for (name, body) in entries {
        let mut h = tar::Header::new_gnu();
        h.set_path(name).unwrap();
        h.set_mode(0o755);
        h.set_size(body.len() as u64);
        h.set_entry_type(tar::EntryType::Regular);
        h.set_cksum();
        b.append(&h, *body).unwrap();
    }
    b.into_inner().unwrap().finish().unwrap()
}

/// A pin for a program whose archive is never fetched (it is written in place by the test).
fn local_pin(name: &str, program: &str, body: &[u8]) -> PinnedFile {
    PinnedFile {
        name: name.into(),
        version: "1".into(),
        url: "https://downloads.invalid/never".into(),
        sha256: "0".repeat(64),
        size: 1,
        format: ArchiveFormat::TarGz,
        member: "x".into(),
        program: program.into(),
        program_sha256: sha(body),
        program_size: body.len() as u64,
    }
}

fn toolchain(dir: &Path, pins: PlatformPins) -> Arc<Toolchain> {
    let mut fetch = FetchConfig::new(net::client().unwrap());
    fetch.loopback_http_for_tests = true;
    Arc::new(Toolchain::with_config(ToolchainConfig { dir: dir.to_path_buf(), pins: Some(pins), fetch, max_program_bytes: 1 << 20 }))
}

/// A launcher's folders: an import folder, a converter, a mods folder, and a toolchain set up whose Node and uv are
/// [`SCRIPT`].
struct Fixture {
    tmp: TempDir,
    import: PathBuf,
    mods: PathBuf,
    conv: ConverterInfo,
    tc: Arc<Toolchain>,
    jobs: Jobs,
}

fn converter(base: &Path) -> ConverterInfo {
    let dir = base.join("converter");
    write(
        &dir.join("converter.json"),
        r#"{"format":1,"version":"0.2.0","modTool":"scripts/mods/mod-tool.mjs","importers":["blender-track","ac-track","ac-car"],"python":{"version":"3.14","requirements":["scripts/tracks/requirements.txt"]}}"#,
    );
    write(&dir.join("scripts/mods/mod-tool.mjs"), "// stands in for the bundle");
    write(&dir.join("scripts/tracks/requirements.txt"), "numpy==2.4.3\n");
    load_converter(&dir).unwrap()
}

fn import_folder(import: &Path) {
    for (p, body) in [
        ("my_circuit/my_circuit.glb", "glTF"),
        ("my_circuit/my_circuit.json", "{}"),
        ("slow_circuit/slow.glb", "glTF"),
        ("slow_circuit/slow.json", "{}"),
        ("stubborn_circuit/stubborn.glb", "glTF"),
        ("stubborn_circuit/stubborn.json", "{}"),
        ("fail_circuit/fail.glb", "glTF"),
        ("fail_circuit/fail.json", "{}"),
        ("broken_circuit/broken.glb", "glTF"),
        ("broken_circuit/broken.json", "{}"),
        ("layouts_circuit/layouts.glb", "glTF"),
        ("layouts_circuit/layouts.json", "{}"),
        ("crash_circuit/crash.glb", "glTF"),
        ("crash_circuit/crash.json", "{}"),
        ("mute_circuit/mute.glb", "glTF"),
        ("mute_circuit/mute.json", "{}"),
        ("two_cars/Read me.txt", "personal use only"),
        ("two_cars/content/cars/car_a/data.acd", "acd"),
        ("two_cars/content/cars/car_a/car_a.kn5", "kn5"),
        ("two_cars/content/cars/car_b/data/car.ini", "[HEADER]"),
        ("two_cars/content/cars/car_b/car_b.kn5", "kn5"),
        ("random/notes.md", ""),
        ("secret.txt", "TOP SECRET"),
    ] {
        write(&import.join(p), body);
    }
    // An archive as downloaded: terms and a template beside the archive of the car, which is in content/cars/
    let inner = zip_of(&[
        ("content/cars/zipped_car/data.acd", b"acd"),
        ("content/cars/zipped_car/zipped_car.kn5", b"kn5 model"),
        ("content/cars/zipped_car/ui/ui_car.json", b"{}"),
        ("content/texture/x.dds", b"dds"),
    ]);
    write(&import.join("MTRacing.zip"), zip_of(&[("Read me.txt", b"personal use only"), ("Template/x.png", b"png"), ("zipped_car.zip", &inner)]));
    // An archive that can't be read
    write(&import.join("damaged.zip"), b"PK\x03\x04 this is not the rest of a zip file at all");
    std::os::unix::fs::symlink(import.join("my_circuit"), import.join("linked_circuit")).unwrap();
}

/// A toolchain in `dir` whose Node and uv are [`SCRIPT`], with Python and the packages fetched.
fn script_toolchain(dir: &Path) -> Arc<Toolchain> {
    let pins = PlatformPins { uv: local_pin("uv", "uv", SCRIPT.as_bytes()), node: local_pin("node", "bin/node", SCRIPT.as_bytes()), python_approx: 1 };
    let tc = toolchain(dir, pins);
    write_program(&tc.uv_path(), SCRIPT.as_bytes());
    write_program(&tc.node_path(), SCRIPT.as_bytes());
    write(&tc.python_dir().join("cpython-3.14-test/bin/python3"), "py");
    write(&tc.uv_cache_dir().join("wheels/cached"), "ok");
    tc
}

fn fixture_with(tag: &str, edit: impl FnOnce(&mut JobsConfig)) -> Fixture {
    let tmp = TempDir::new(tag);
    let base = tmp.0.clone();
    let (import, mods) = (base.join("import"), base.join("mods"));
    import_folder(&import);
    std::fs::create_dir_all(&mods).unwrap();
    let conv = converter(&base);
    let tc = script_toolchain(&base.join("toolchain"));
    let mut cfg = JobsConfig::new(import.clone(), mods.clone(), Some(conv.clone()), Arc::clone(&tc));
    cfg.kill_grace = Duration::from_millis(500);
    cfg.site = Some("http://127.0.0.1:9".into());
    edit(&mut cfg);
    let jobs = Jobs::with_config(cfg);
    tc.mark_ready(&jobs.needs().unwrap()).unwrap();
    Fixture { tmp, import, mods, conv, tc, jobs }
}

/// A launcher whose converter takes choices, and whose importer of cars is at its second version (Go's `optionsFixture`).
/// What it converts is remembered in `imports.json`.
fn options_fixture(tag: &str) -> Fixture {
    fixture_with(tag, |c| {
        c.records = Some(c.import_dir.with_file_name("imports.json"));
        let options = r#"{"revisions":{"ac-car":2},"car":{"classes":[{"id":"gt3","title":"GT"}],"bases":[{"id":"amg-gt3","title":"AMG GT3"}],"sounds":[{"id":"lc26","title":"LC26"}],"fixes":["brake-balance","idle"]}}"#;
        c.converter.as_mut().unwrap().options = serde_json::from_str(options).unwrap();
    })
}

fn fixture(tag: &str) -> Fixture {
    fixture_with(tag, |_| {})
}

/// Polls the status until the job is no longer running.
fn wait_job(jobs: &Jobs) -> JobStatus {
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if let Some(st) = jobs.status().filter(|s| s.state != JobState::Running) {
            return st;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("the job didn't finish: {:?}", jobs.status());
}

/// Polls until the running job's log has `line`.
fn wait_log(jobs: &Jobs, line: &str) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !jobs.status().is_some_and(|s| s.log.iter().any(|l| l == line)) {
        assert!(Instant::now() < deadline, "no {line:?} in the log: {:?}", jobs.status());
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Presses Convert, with nothing chosen.
fn start(jobs: &Jobs, folder: &str, item: Option<&str>, lines: &str) -> Result<JobStatus, JobError> {
    jobs.start_convert(folder, item, lines, &ImportOptions::default())
}

/// Writes the files of a car in `dir`.
fn car(dir: &Path, model: &str) {
    write(&dir.join("data.acd"), "acd");
    write(&dir.join(format!("{model}.kn5")), "kn5");
}

fn convert(f: &Fixture, folder: &str, item: Option<&str>) -> JobStatus {
    let st = start(&f.jobs, folder, item, "").unwrap_or_else(|e| panic!("{folder}: {e}"));
    assert_eq!((st.state, st.job_type.as_str(), st.folder.as_str()), (JobState::Running, JOB_CONVERT, folder));
    wait_job(&f.jobs)
}

fn steps(job: &JobStatus) -> Vec<String> {
    job.steps.iter().map(|s| format!("{}{}={}", s.id, s.title, serde_json::to_value(s.state).unwrap().as_str().unwrap())).collect()
}

fn grep<'a>(lines: &'a [String], prefix: &str) -> Vec<&'a str> {
    lines.iter().filter(|l| l.starts_with(prefix)).map(String::as_str).collect()
}

/// Whether a process is still there (a zombie waiting for its parent counts as gone).
fn alive(pid: i32) -> bool {
    let Some(pid) = rustix::process::Pid::from_raw(pid) else { return false };
    if rustix::process::test_kill_process(pid).is_err() {
        return false;
    }
    // `ps` says Z for a zombie
    let out = std::process::Command::new("ps").args(["-o", "stat=", "-p", &pid.as_raw_nonzero().get().to_string()]).output().unwrap();
    let stat = String::from_utf8_lossy(&out.stdout);
    !stat.trim().is_empty() && !stat.trim().starts_with('Z')
}

fn wait_gone(pid: i32) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while alive(pid) {
        assert!(Instant::now() < deadline, "the program's child {pid} outlived the cancel");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn convert_a_folder() {
    let f = fixture("convert");
    let job = convert(&f, "my_circuit", None);
    let log = job.log.join("\n");
    assert_eq!((job.state, job.kind.as_str()), (JobState::Done, KIND_BLENDER_TRACK), "{job:?}\n{log}");
    for want in ["importing blender-track from my_circuit.glb in converter", "NODE_OPTIONS unset", "OK    tests.my-circuit", "site http://127.0.0.1:9"] {
        assert!(log.contains(want), "the log hasn't {want:?}:\n{log}");
    }
    // The program's environment is its own, not the launcher's (which cargo filled with CARGO_* variables)
    assert!(std::env::vars().any(|(k, _)| k.starts_with("CARGO")));
    assert!(log.contains("cargo variables 0"), "the launcher's environment reached the converter:\n{log}");
    assert!(!log.contains("\x1b["), "colour codes in the log");
    assert!(log.contains(&format!("PATH starts with {}", f.tc.node_path().parent().unwrap().display())), "Node's folder isn't first on PATH:\n{log}");
    assert!(log.contains("$ node ") && log.contains("mod-tool.mjs import blender-track "), "{log}");
    assert_eq!(job.packages.len(), 1);
    let p = &job.packages[0];
    assert_eq!((p.id.as_str(), p.credit.as_ref().unwrap().license.as_str()), ("tests.my-circuit", "Personal use only"));
    assert_eq!(p.content.len(), 1);
    assert_eq!(p.content[0].credit.as_ref().unwrap().license, "All rights reserved");
    assert!(job.notes.first().is_some_and(|n| n.contains("personal use")), "notes {:?}", job.notes);
    assert!(f.mods.join("tests.my-circuit/mod.json").is_file(), "the package isn't in the mods folder");
    assert!(job.lines == "good" && job.item.is_empty() && job.ended_at >= job.started_at);
    // The importer was given a copy, in the toolchain's staging folder, which is gone once the job ends
    let source = job.log.iter().find_map(|l| l.strip_prefix("source path ")).unwrap();
    assert!(source.starts_with(&format!("{}/", f.jobs.staging_dir().display())) && source.ends_with("/my_circuit.glb"), "converted {source}, not a copy");
    assert!(!Path::new(source).exists(), "the copy is left");
    assert_eq!(std::fs::read_dir(f.jobs.staging_dir()).unwrap().count(), 0);
    // The status as the panel reads it
    let v = serde_json::to_value(&job).unwrap();
    assert_eq!(v["type"], "convert");
    assert_eq!(v["state"], "done");
    assert!(v["log"].is_array() && v["logLines"].as_u64().unwrap() >= job.log.len() as u64 && v.get("progress").is_none());
}

// A failure is told by its reason, in the converter's words: its `failed:` line, else an exception's message, else
// that it stopped. The traceback stays in the log.
#[test]
fn convert_failure_shows_problems() {
    let f = fixture("failure");
    for (folder, reason) in [
        ("fail_circuit", "track_data.json names ring.glb, which isn't there"),
        ("crash_circuit", "the mesh has no faces"),
        ("mute_circuit", "the converter stopped with an error (exit status 1): the details say where"),
    ] {
        let job = convert(&f, folder, None);
        assert_eq!((job.state, job.error.as_str(), job.packages.len()), (JobState::Failed, reason, 0), "{folder}: {job:?}");
        if folder != "mute_circuit" {
            assert_eq!(job.reason, reason, "{folder}");
        }
        assert_eq!(steps(&job), ["copy=done", "Reading the source=failed"], "{folder}");
        let log = job.log.join("\n");
        if folder == "fail_circuit" {
            assert!(log.contains("FAIL  tests.fail") && log.contains("Traceback (most recent call last):"), "{log}");
        }
    }
}

// The converter's steps, progress, warnings and last word are the job's
#[test]
fn convert_says_its_steps() {
    let f = fixture("steps");
    let job = convert(&f, "my_circuit", None);
    assert_eq!(steps(&job), ["copy=done", "Reading the source=done", "Writing the package=done", "check=done"]);
    assert_eq!((job.summary.as_str(), job.reason.as_str(), job.progress.is_none()), ("Converted my_circuit (1 circuit)", "", true));
    assert_eq!(job.warnings, ["the source has no preview image, so the menu shows none"]);
}

// A circuit of several layouts is a package of several circuits, each with its layout
#[test]
fn convert_layouts() {
    let f = fixture("layouts");
    let job = convert(&f, "layouts_circuit", None);
    assert_eq!(job.packages.len(), 1, "{job:?}");
    let got: Vec<String> = job.packages[0].content.iter().map(|c| format!("{}:{}/{}", c.content_type, c.name, c.layout)).collect();
    assert_eq!(got, ["circuit:Ring/Grand Prix", "circuit:Ring/Club", "circuit:Ring/"]);
}

// An item of an archive is unpacked (it alone, and the readmes on the way to it) and converted
#[test]
fn convert_from_an_archive() {
    let f = fixture("archive");
    let item = "zipped_car.zip/content/cars/zipped_car";
    let job = convert(&f, "MTRacing.zip", Some(item));
    let log = job.log.join("\n");
    assert_eq!((job.state, job.kind.as_str(), job.item.as_str()), (JobState::Done, KIND_AC_CAR, item), "{job:?}\n{log}");
    assert_eq!(job.packages.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["tests.zipped-car"]);
    assert_eq!((job.steps[0].id.as_str(), job.steps[0].name.as_str()), ("unpack", "zipped_car"));
    assert!(job.lines.is_empty(), "a car has no racing lines");
    let mut staged = grep(&job.log, "staged ");
    staged.sort_unstable();
    assert_eq!(staged, ["staged Read me.txt", "staged data.acd", "staged ui/ui_car.json", "staged zipped_car.kn5"]);
    assert_eq!(std::fs::read_dir(f.jobs.staging_dir()).unwrap().count(), 0, "what was unpacked is left");
}

// A folder of several cars converts them all, or the one asked for
#[test]
fn convert_items() {
    let f = fixture("items");
    let job = convert(&f, "two_cars", None);
    let ids: Vec<&str> = job.packages.iter().map(|p| p.id.as_str()).collect();
    assert_eq!((job.state, job.item.as_str(), ids), (JobState::Done, "", vec!["tests.car-a", "tests.car-b"]), "{job:?}");
    assert_eq!(grep(&job.log, "staged Read me.txt").len(), 2, "the readme was given to each");
    let job = convert(&f, "two_cars", Some("content/cars/car_b"));
    assert_eq!((job.state, job.item.as_str(), job.packages.len(), job.packages[0].id.as_str()), (JobState::Done, "content/cars/car_b", 1, "tests.car-b"));
    for (item, lines, want) in [(Some("content/cars/car_c"), "", JobError::NoItem), (Some("../my_circuit"), "", JobError::NoItem), (None, "fast", JobError::BadLines)] {
        let e = start(&f.jobs, "two_cars", item, lines).unwrap_err();
        assert_eq!(e, want);
        assert_eq!(e.http_status().0, 400);
    }
}

// Go's TestConvertPackCarriesOn: one car of a pack that can't be converted doesn't stop the others, and the job tells
// which wasn't and why
#[test]
fn a_pack_carries_on() {
    let f = fixture("pack");
    for name in ["a_good", "b_fail", "c_good"] {
        car(&f.import.join("pack/content/cars").join(name), name);
    }
    for name in ["fail_1", "fail_2"] {
        car(&f.import.join("hopeless/content/cars").join(name), name);
    }
    let job = convert(&f, "pack", None);
    let ids: Vec<&str> = job.packages.iter().map(|p| p.id.as_str()).collect();
    assert_eq!((job.state, ids, job.error.as_str()), (JobState::Done, vec!["tests.a-good", "tests.c-good"], ""), "{job:?}");
    assert_eq!(job.problems, ["1 of the 3 couldn't be converted; the rest are ready:", "b_fail: Track_data.json names ring.glb, which isn't there."]);
    assert_eq!((job.reason.as_str(), job.summary.as_str()), ("", "converted 2 of the 3"));
    assert_eq!(steps(&job).iter().filter(|s| s.ends_with("=failed")).count(), 1);
    assert_eq!(grep(&job.log, "b_fail wasn't converted: "), ["b_fail wasn't converted: track_data.json names ring.glb, which isn't there"]);
    // Its warnings and fixes say whose they are
    assert_eq!(job.warnings, ["a_good: the source has no preview image, so the menu shows none", "c_good: the source has no preview image, so the menu shows none"]);
    assert_eq!(job.fixes.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["a_good", "b_fail", "c_good"]);

    let job = convert(&f, "hopeless", None);
    assert_eq!((job.state, job.error.as_str(), job.problems.len(), job.packages.len()), (JobState::Failed, "none of the 2 could be converted", 2, 0), "{job:?}");
    // And all of a pack
    let job = convert(&f, "two_cars", None);
    assert_eq!((job.state, job.summary.as_str(), job.problems.len()), (JobState::Done, "converted all 2", 0));
}

// Go's TestConvertPackCancelled: cancelling stops the whole pack, and leaves none of the copies behind
#[test]
fn a_cancelled_pack_stops_whole() {
    let f = fixture("pack-cancel");
    car(&f.import.join("pack/a_slow"), "a");
    car(&f.import.join("pack/b_good"), "b");
    start(&f.jobs, "pack", None, "").unwrap();
    wait_log(&f.jobs, "working");
    assert!(f.jobs.cancel_running());
    let job = wait_job(&f.jobs);
    assert_eq!((job.state, job.packages.len()), (JobState::Cancelled, 0), "{job:?}");
    assert_eq!(std::fs::read_dir(f.jobs.staging_dir()).unwrap().count(), 0);
}

// The time limit is each item's own: one that runs out of it is told so, and the next is converted
#[test]
fn an_item_past_its_time_leaves_the_rest_theirs() {
    let f = fixture_with("pack-time", |c| c.max_job_time = Duration::from_secs(3));
    car(&f.import.join("pack/a_slow"), "a");
    car(&f.import.join("pack/b_good"), "b");
    let job = convert(&f, "pack", None);
    let ids: Vec<&str> = job.packages.iter().map(|p| p.id.as_str()).collect();
    assert_eq!((job.state, ids), (JobState::Done, vec!["tests.b-good"]), "{job:?}");
    assert!(job.problems[1].starts_with("a_slow: It ran for 0 hours, the longest a conversion may take, and was stopped before it was finished."), "{:?}", job.problems);
}

// Go's TestStageAroundCar: a car is converted where the original game would have it, with the cars it uses files of (from
// its pack, or from another download) and the extension's files of its archive; the converter's temporary files are in
// the copy, which goes
#[test]
fn a_car_is_staged_with_what_it_uses() {
    let f = fixture("around");
    let pack = f.import.join("pack");
    car(&pack.join("content/cars/evo"), "evo");
    write(&pack.join("content/cars/evo/needs.txt"), "Stock other_car missing_car ../../escape");
    for (p, body) in [
        ("content/cars/stock/stock.kn5", "kn5"),
        ("content/cars/unrelated/unrelated.kn5", "kn5"),
        ("extension/config/cars/evo.ini", "[X]"),
        ("extension/textures/glass.dds", "dds"),
        ("extension/lua/app.lua", "--"),
    ] {
        write(&pack.join(p), body);
    }
    write(&f.import.join("other.zip"), zip_of(&[("content/cars/other_car/data.acd", b"acd"), ("content/cars/other_car/other_car.kn5", b"kn5"), ("content/cars/other_car/ui/ui_car.json", b"{}")]));
    let job = convert(&f, "pack", Some("content/cars/evo"));
    assert_eq!(job.state, JobState::Done, "{job:?}");
    let want = [
        "beside content/cars/Stock/stock.kn5",
        "beside content/cars/other_car/data.acd",
        "beside content/cars/other_car/other_car.kn5",
        "beside content/cars/other_car/ui/ui_car.json",
        "beside extension/config/cars/evo.ini",
        "beside extension/textures/glass.dds",
    ];
    assert_eq!(grep(&job.log, "beside "), want);
    assert_eq!(grep(&job.log, "brought the car "), ["brought the car Stock along: evo uses its files", "brought the car other_car along: evo uses its files"]);
    assert_eq!(grep(&job.log, "evo uses files of the car "), ["evo uses files of the car missing_car, which couldn't be brought along: it isn't in the import folder"]);
    assert_eq!(grep(&job.log, "temporary files in "), ["temporary files in tmp"]);
    assert_eq!(std::fs::read_dir(f.jobs.staging_dir()).unwrap().count(), 0, "a copy is left");
}

// Go's TestStagingLeftover: a copy an earlier conversion couldn't remove doesn't stop the next one
#[test]
fn a_leftover_copy_is_no_obstacle() {
    use std::os::unix::fs::PermissionsExt;
    let f = fixture("leftover");
    let held = f.jobs.staging_dir().join("i1/held");
    write(&held.join("held.kn5"), "kn5");
    // Nothing in it can be removed, as Windows has it while a program holds a file of it open
    std::fs::set_permissions(&held, std::fs::Permissions::from_mode(0o500)).unwrap();
    let job = convert(&f, "my_circuit", None);
    std::fs::set_permissions(&held, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(job.state, JobState::Done, "{job:?}");
}

// Go's TestConvertWithOptions: only the converter's own choices reach its command line, and what was chosen is
// remembered beside the launcher's own files, never in the package, whose hash online rooms compare
#[test]
fn convert_with_choices() {
    let f = options_fixture("choices");
    let options = |json: &str| serde_json::from_str::<ImportOptions>(json).unwrap();
    let a = Some("content/cars/car_a");
    for (folder, item, json) in [
        ("two_cars", a, r#"{"class":"gt4"}"#),
        ("two_cars", a, r#"{"skins":["a,--out"]}"#),
        // One car's choices for a pack, or for a circuit
        ("two_cars", None, r#"{"class":"gt3"}"#),
        ("my_circuit", None, r#"{"base":"amg-gt3"}"#),
    ] {
        assert_eq!(f.jobs.start_convert(folder, item, "", &options(json)).unwrap_err(), JobError::BadOptions, "{folder} {json}");
    }
    let chosen = options(r#"{"class":"gt3","skipFixes":["all"]}"#);
    f.jobs.start_convert("two_cars", a, "", &chosen).unwrap();
    let job = wait_job(&f.jobs);
    assert_eq!((job.state, grep(&job.log, "options ")), (JobState::Done, vec!["options --class=gt3 --skip-fixes=all"]), "{job:?}");
    assert_eq!(job.options, Some(chosen));
    assert_eq!(job.fixes.len(), 1);
    assert_eq!((job.fixes[0].kind.as_str(), job.fixes[0].to.as_str(), job.fixes[0].name.as_str()), ("idle", "1000 rpm", ""));
    assert_eq!(job.offers, [JobOffer { folder: "two_cars".into(), item: "content/cars/car_a".into(), name: "car_a".into() }]);
    let kept: serde_json::Value = serde_json::from_slice(&std::fs::read(f.tmp.0.join("imports.json")).unwrap()).unwrap();
    let want = serde_json::json!({"kind": "ac-car", "folder": "two_cars", "item": "content/cars/car_a", "options": {"class": "gt3", "skipFixes": ["all"]}, "revision": 2});
    assert_eq!(kept["packages"]["tests.car-a"], want);
    assert_eq!(std::fs::read_dir(f.mods.join("tests.car-a")).unwrap().count(), 1, "the package holds more than the converter wrote");
    // A pack takes the fixes, each said for its car; nothing chosen, nothing said of it
    f.jobs.start_convert("two_cars", None, "", &options(r#"{"skipFixes":["idle"]}"#)).unwrap();
    let job = wait_job(&f.jobs);
    assert_eq!(job.fixes.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["car_a", "car_b"]);
    assert_eq!(grep(&job.log, "options "), ["options --skip-fixes=idle"; 2]);
    let job = convert(&f, "my_circuit", None);
    assert!(job.options.is_none() && job.offers.is_empty());
    let kept: serde_json::Value = serde_json::from_slice(&std::fs::read(f.tmp.0.join("imports.json")).unwrap()).unwrap();
    assert_eq!(kept["packages"]["tests.my-circuit"], serde_json::json!({"kind": "blender-track", "folder": "my_circuit", "lines": "good", "revision": 1}));
}

// Go's TestInspect: a car is read as its import would, with the same choices, and nothing is converted
#[test]
fn inspect_converts_nothing() {
    let f = options_fixture("inspect");
    let options = |json: &str| serde_json::from_str::<ImportOptions>(json).unwrap();
    let none = ImportOptions::default();
    let a = "content/cars/car_a";
    // A circuit modelled in Blender has no check
    assert_eq!(f.jobs.start_inspect("my_circuit", "", &none).unwrap_err().http_status(), (422, "no-importer"));
    assert_eq!(f.jobs.start_inspect("../mods", "", &none).unwrap_err().http_status(), (400, "bad-folder"));
    assert_eq!(f.jobs.start_inspect("two_cars", a, &options(r#"{"base":"x"}"#)).unwrap_err().http_status(), (400, "bad-options"));
    f.jobs.start_inspect("two_cars", a, &options(r#"{"class":"gt3"}"#)).unwrap();
    let job = wait_job(&f.jobs);
    assert_eq!((job.job_type.as_str(), job.state, job.item.as_str(), job.packages.len()), (JOB_INSPECT, JobState::Done, a, 0), "{job:?}");
    let found = job.car.as_ref().unwrap();
    assert_eq!((found.base.title.as_str(), found.keepable, found.liveries.as_slice()), ("AMG GT3", true, &["red".to_owned(), "blue".to_owned()][..]));
    assert_eq!(grep(&job.log, "inspecting "), ["inspecting car_a with --lap --class=gt3"]);
    assert_eq!((steps(&job), job.summary.as_str()), (vec!["copy=done".to_owned(), "inspect=done".into()], "it converts"));
    assert_eq!(std::fs::read_dir(&f.mods).unwrap().count(), 0, "the check wrote a package");
    // What is found out of a car with many liveries is a line longer than the log keeps
    car(&f.import.join("many_liveries"), "a");
    f.jobs.start_inspect("many_liveries", "", &none).unwrap();
    let job = wait_job(&f.jobs);
    assert_eq!(job.car.as_ref().map(|c| c.liveries.len()), Some(128), "{job:?}");
    assert!(job.options.is_none());
}

// Go's TestUpdateOlderMods: the mods an older importer made are listed, and converted again from their downloads, as
// they were chosen
#[test]
fn older_mods_are_converted_again() {
    let f = options_fixture("update");
    let package = |id: &str, body: &str, from: &str| {
        write(&f.mods.join(id).join("mod.json"), format!(r#"{{"format":1,"id":"{id}","version":"1.0.0",{body}}}"#));
        if !from.is_empty() {
            write(&f.mods.join(id).join("imported-from.txt"), from);
        }
    };
    // Converted before the launcher kept records: by the folder it came from
    package("tests.car-a", r#""name":"Car A","cars":[{"id":"c","title":"Car A"}]"#, "Car_A\n");
    // Its download is gone
    package("tests.gone", r#""name":"Gone","cars":[{"id":"c","title":"Gone"}]"#, "gone_car\n");
    // A mod made for the game, and a circuit, whose importer hasn't moved on
    package("tests.own", r#""name":"Own","cars":[{"id":"c","title":"Own"}]"#, "");
    package("tests.ring", r#""name":"Ring","tracks":[{"id":"r","name":"Ring"}]"#, "my_circuit\n");
    let list = |jobs: &Jobs| -> Vec<(String, bool)> {
        let root = ConfinedDir::open(&f.import).unwrap();
        let entries = list_imports(&root, &jobs.converter().unwrap().importers, jobs.scanner(), Instant::now() + Duration::from_secs(10)).unwrap();
        jobs.older(&entries).into_iter().map(|p| (p.package, p.found)).collect()
    };
    assert_eq!(list(&f.jobs), [("tests.car-a".to_owned(), true), ("tests.gone".to_owned(), false)]);
    assert_eq!(f.jobs.start_update(&["tests.gone".to_owned()]).unwrap_err(), JobError::NothingToUpdate);
    f.jobs.start_update(&[]).unwrap();
    let job = wait_job(&f.jobs);
    let ids: Vec<&str> = job.packages.iter().map(|p| p.id.as_str()).collect();
    assert_eq!((job.job_type.as_str(), job.state, job.update, job.folder.as_str(), ids), (JOB_CONVERT, JobState::Done, true, "", vec!["tests.car-a"]), "{job:?}");
    assert_eq!(list(&f.jobs), [("tests.gone".to_owned(), false)]);

    // One made by an older importer with choices is made again with them, less those the converter dropped
    let records = f.tmp.0.join("imports.json");
    for (item, options, want) in [("content/cars/car_b", r#"{"class":"gt3"}"#, vec!["options --class=gt3"]), ("content/cars/car_a", r#"{"base":"a-base-long-gone"}"#, vec![])] {
        write(&records, format!(r#"{{"format":1,"packages":{{"tests.car-a":{{"kind":"ac-car","folder":"two_cars","item":"{item}","options":{options},"revision":1}}}}}}"#));
        // A launcher started since, which reads what the last one kept
        let mut cfg = JobsConfig::new(f.import.clone(), f.mods.clone(), f.jobs.converter().cloned(), Arc::clone(&f.tc));
        cfg.records = Some(records.clone());
        let jobs = Jobs::with_config(cfg);
        jobs.start_update(&["tests.car-a".to_owned()]).unwrap();
        let job = wait_job(&jobs);
        assert_eq!((job.state, grep(&job.log, "options ")), (JobState::Done, want), "{job:?}");
    }
    // A converter that names no versions offers none
    let plain = Jobs::new(f.import.clone(), f.mods.clone(), Some(f.conv.clone()), Arc::clone(&f.tc));
    assert!(list(&plain).is_empty());
}

// An installed car a converter had put aside when it was ended is back before the next conversion
#[test]
fn an_installed_car_outlives_an_ended_conversion() {
    let f = fixture("swap");
    write(&f.mods.join("tests.pack/mod.json"), r#"{"id":"tests.pack","name":"P"}"#);
    write(&f.mods.join(".tests.pack.gt.old/car.glb"), "installed");
    write(&f.mods.join(".tests.pack.gt.new/car.glb"), "half");
    assert_eq!(convert(&f, "my_circuit", None).state, JobState::Done);
    assert_eq!(std::fs::read_to_string(f.mods.join("tests.pack/cars/gt/car.glb")).unwrap(), "installed");
    assert!(!f.mods.join(".tests.pack.gt.old").exists() && !f.mods.join(".tests.pack.gt.new").exists());
}

#[test]
fn convert_checks_the_package() {
    let f = fixture("check");
    let job = convert(&f, "broken_circuit", None);
    assert_eq!((job.state, job.packages.len()), (JobState::Failed, 1), "{job:?}");
    assert_eq!(job.problems, ["tracks[0].country: must be a non-empty string"]);
    assert_eq!(job.error, "the package has problems: the game won't load what they touch");
}

#[test]
fn line_modes_reach_the_mod_tool() {
    let f = fixture("lines");
    for (lines, want) in [("quick", Some("options --no-line-opt")), ("best", Some("options --best-lines")), ("good", None)] {
        start(&f.jobs, "my_circuit", None, lines).unwrap();
        let job = wait_job(&f.jobs);
        assert_eq!((job.state, job.lines.as_str()), (JobState::Done, lines));
        assert_eq!(grep(&job.log, "options ").first().copied(), want);
    }
}

// Each refusal of a start, with the code the API answers it with; nothing is started
#[test]
fn start_refusals() {
    let f = fixture("refusals");
    let base = f.tmp.0.display().to_string();
    for name in ["", ".", "..", "../mods", "../../etc", "my_circuit/../../mods", "/etc", r"..\mods", "C:", ".hidden", "my_circuit/sub", "missing", "secret.txt", "my_circuit\0", &base, "linked_circuit"] {
        let e = start(&f.jobs, name, None, "").unwrap_err();
        assert_eq!(e.http_status(), (400, "bad-folder"), "{name:?}: {e}");
    }
    assert_eq!(start(&f.jobs, "random", None, "").unwrap_err().http_status(), (422, "no-importer"));
    let damaged = start(&f.jobs, "damaged.zip", None, "").unwrap_err();
    assert_eq!(damaged.http_status(), (422, "refused"), "{damaged}");
    assert!(damaged.to_string().starts_with("damaged.zip: "), "{damaged}");
    // An archive not read yet
    let quick = fixture_with("refusals-scanning", |c| c.convert_wait = Duration::ZERO);
    assert_eq!(start(&quick.jobs, "MTRacing.zip", None, "").unwrap_err().http_status(), (409, "scanning"));
    // A link inside a folder
    std::os::unix::fs::symlink(f.tmp.0.join("import/secret.txt"), f.import.join("my_circuit/texture.dds")).unwrap();
    let link = start(&f.jobs, "my_circuit", None, "").unwrap_err();
    assert_eq!(link.http_status(), (422, "link"));
    assert_eq!(link.to_string(), "my_circuit holds a link (texture.dds): copy the files themselves");
    std::fs::remove_file(f.import.join("my_circuit/texture.dds")).unwrap();
    // The tools not set up
    std::fs::remove_file(f.tc.state_file()).unwrap();
    assert_eq!(start(&f.jobs, "my_circuit", None, "").unwrap_err().http_status(), (409, "not-ready"));
    assert!(f.jobs.status().is_none(), "started {:?}", f.jobs.status());
}

// One job at a time; a cancel stops the program and what it started, and the next one runs
#[test]
fn one_job_at_a_time() {
    let f = fixture("busy");
    assert!(!f.jobs.cancel_running());
    start(&f.jobs, "slow_circuit", None, "").unwrap();
    wait_log(&f.jobs, "working");
    for e in [start(&f.jobs, "my_circuit", None, "").unwrap_err(), start(&f.jobs, "slow_circuit", None, "").unwrap_err(), f.jobs.start_toolchain(false).unwrap_err(), f.jobs.start_test("tests.x").unwrap_err()] {
        assert_eq!(e.http_status(), (409, "busy"));
    }
    let child: i32 = std::fs::read_to_string(f.mods.join("child.pid")).unwrap().trim().parse().unwrap();
    assert!(alive(child));
    let started = Instant::now();
    assert!(f.jobs.cancel_running());
    let job = wait_job(&f.jobs);
    assert_eq!((job.state, job.folder.as_str(), job.error.as_str()), (JobState::Cancelled, "slow_circuit", ""), "{job:?}");
    assert_eq!(job.steps.last().unwrap().state, JobState::Cancelled);
    assert!(started.elapsed() < Duration::from_millis(500) + Duration::from_secs(3), "cancelling took {:?}", started.elapsed());
    wait_gone(child);
    assert!(!f.jobs.cancel_running());
    // And the next one runs
    assert_eq!(convert(&f, "my_circuit", None).state, JobState::Done);
}

// A program that won't end when asked is killed after the grace, with what it started
#[test]
fn cancel_kills_what_wont_end() {
    let f = fixture_with("stubborn", |c| c.kill_grace = Duration::from_millis(300));
    start(&f.jobs, "stubborn_circuit", None, "").unwrap();
    wait_log(&f.jobs, "working");
    let child: i32 = std::fs::read_to_string(f.mods.join("child.pid")).unwrap().trim().parse().unwrap();
    let started = Instant::now();
    assert!(f.jobs.cancel_running());
    let job = wait_job(&f.jobs);
    let took = started.elapsed();
    assert_eq!(job.state, JobState::Cancelled);
    assert!(took >= Duration::from_millis(300) && took < Duration::from_millis(300) + Duration::from_secs(3), "stopping took {took:?}");
    wait_gone(child);
}

#[test]
fn close_stops_the_running_job() {
    let f = fixture("close");
    start(&f.jobs, "slow_circuit", None, "").unwrap();
    wait_log(&f.jobs, "working");
    f.jobs.close();
    assert_eq!(f.jobs.status().unwrap().state, JobState::Cancelled);
}

#[test]
fn start_together_runs_one() {
    let f = fixture("together");
    let results: Vec<Result<JobStatus, JobError>> = std::thread::scope(|s| {
        let handles: Vec<_> = (0..8).map(|_| s.spawn(|| start(&f.jobs, "slow_circuit", None, ""))).collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1, "{results:?}");
    assert!(results.iter().all(|r| matches!(r, Ok(_) | Err(JobError::Busy))), "{results:?}");
    f.jobs.cancel_running();
    wait_job(&f.jobs);
}

// The bounds on what an item may copy hold for a folder too
#[test]
fn copy_limits_are_enforced() {
    let f = fixture_with("limits-bytes", |c| c.limits.max_unpack_bytes = 5);
    let job = convert(&f, "my_circuit", None);
    assert_eq!((job.state, job.error.as_str()), (JobState::Failed, "it unpacks to more than the launcher allows for one circuit or car"));
    assert_eq!(steps(&job), ["copy=failed"]);
    assert!(!f.mods.join("tests.my-circuit").exists());
    let f = fixture_with("limits-entries", |c| c.limits.max_entries = 2);
    let job = convert(&f, "my_circuit", None);
    assert_eq!(job.state, JobState::Failed);
    assert!(job.error.starts_with("my_circuit holds more than"), "{}", job.error);
}

#[test]
fn test_a_package() {
    let f = fixture("test");
    write(&f.mods.join("tests.good/mod.json"), r#"{"format":1,"id":"tests.good"}"#);
    write(&f.mods.join("tests.failing/mod.json"), r#"{"format":1,"id":"tests.failing"}"#);
    write(&f.mods.join("tests.empty/readme.txt"), "no mod.json");
    std::os::unix::fs::symlink(f.mods.join("tests.good"), f.mods.join("tests.linked")).unwrap();
    for id in ["../escape", "tests.missing", "tests.empty", "tests.linked", "Tests.Good"] {
        assert_eq!(f.jobs.start_test(id).unwrap_err().http_status(), (400, "bad-package"), "{id}");
    }
    let st = f.jobs.start_test("tests.good").unwrap();
    assert_eq!(st.job_type, JOB_TEST);
    let job = wait_job(&f.jobs);
    assert_eq!((job.package.as_str(), job.state, job.step.as_str()), ("tests.good", JobState::Done, "test"), "{job:?}");
    assert_eq!(job.results, ["GT X drives sanely: 0-100 km/h in 3.8 s, 282 km/h flat out"]);
    assert_eq!(job.warnings.len(), 1);
    assert!(job.summary.contains("tests.good passes") && job.steps.len() >= 2, "{job:?}");
    f.jobs.start_test("tests.failing").unwrap();
    let job = wait_job(&f.jobs);
    assert_eq!((job.state, job.problems.len()), (JobState::Failed, 1), "{job:?}");
    assert!(job.reason.contains("no AI car laps it cleanly") && job.error == job.reason, "{job:?}");
    std::fs::remove_file(f.tc.state_file()).unwrap();
    assert_eq!(f.jobs.start_test("tests.good").unwrap_err().http_status(), (409, "not-ready"));
}

// `{"repair": true}` clears python/, uv-cache/ and toolchain.json before setting up again; a plain setup keeps them
#[test]
fn toolchain_repair() {
    let f = fixture("repair");
    let stale_py = f.tc.python_dir().join("stale.txt");
    let stale_cache = f.tc.uv_cache_dir().join("stale.txt");
    write(&stale_py, "keep-on-normal");
    write(&stale_cache, "keep-on-normal");
    f.jobs.start_toolchain(false).unwrap();
    let job = wait_job(&f.jobs);
    assert_eq!(job.state, JobState::Done, "{job:?}");
    assert!(stale_py.exists(), "a plain setup removed {}", stale_py.display());
    f.jobs.start_toolchain(true).unwrap();
    let job = wait_job(&f.jobs);
    assert_eq!(job.state, JobState::Done, "{job:?}");
    assert!(job.log.iter().any(|l| l == "Clearing existing Python installation and uv cache before reinstalling."));
    assert!(f.tc.ready(f.jobs.needs().as_ref()));
    assert!(!stale_py.exists() && !stale_cache.exists(), "the repair left stale files");
}

// ---------------------------------------------------------------------------------------------------------------------
// The toolchain's downloads, from a local server

#[derive(Clone)]
enum Reply {
    Body(Vec<u8>),
    /// Says `len` bytes, sends some, then nothing for a long time
    Stall(Vec<u8>, usize),
}

async fn serve(routes: BTreeMap<String, Reply>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let routes = Arc::new(routes);
    tokio::spawn(async move {
        loop {
            let Ok((mut s, _)) = listener.accept().await else { return };
            let routes = Arc::clone(&routes);
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut b = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if s.read(&mut b).await.unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(b[0]);
                }
                let head = String::from_utf8_lossy(&head).into_owned();
                let path = head.split(' ').nth(1).unwrap_or("/").to_owned();
                match routes.get(&path).cloned() {
                    None => {
                        let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                    }
                    Some(Reply::Body(body)) => {
                        let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes()).await;
                        let _ = s.write_all(&body).await;
                    }
                    Some(Reply::Stall(part, len)) => {
                        let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n").as_bytes()).await;
                        let _ = s.write_all(&part).await;
                        let _ = s.flush().await;
                        tokio::time::sleep(Duration::from_secs(60)).await;
                    }
                }
                let _ = s.shutdown().await;
            });
        }
    });
    base
}

fn served_pin(name: &str, url: String, archive: &[u8], member: &str, program: &str, body: &[u8]) -> PinnedFile {
    PinnedFile { url, sha256: sha(archive), size: archive.len() as u64, member: member.into(), ..local_pin(name, program, body) }
}

async fn wait_job_async(jobs: &Jobs) -> JobStatus {
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if let Some(st) = jobs.status().filter(|s| s.state != JobState::Running) {
            return st;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the job didn't finish: {:?}", jobs.status());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn toolchain_job() {
    let f = fixture("toolchain");
    let uv_archive = tar_gz(&[("uv-test/uv", SCRIPT.as_bytes())]);
    // Node isn't run while setting up, so a stand-in will do
    let node_archive = tar_gz(&[("node-test/bin/node", b"node")]);
    let mut not_node = node_archive.clone();
    not_node[20] ^= 0xff;
    let mut routes = BTreeMap::new();
    routes.insert("/uv.tar.gz".to_owned(), Reply::Body(uv_archive.clone()));
    routes.insert("/node.tar.gz".to_owned(), Reply::Body(node_archive.clone()));
    routes.insert("/bad.tar.gz".to_owned(), Reply::Body(not_node));
    let base = serve(routes).await;
    let dir = f.tmp.0.join("fresh-toolchain");
    let uv = served_pin("uv", format!("{base}/uv.tar.gz"), &uv_archive, "uv-test/uv", "uv", SCRIPT.as_bytes());
    let bad_node = served_pin("node", format!("{base}/bad.tar.gz"), &node_archive, "node-test/bin/node", "bin/node", b"node");
    let jobs_with = |node: PinnedFile| {
        let tc = toolchain(&dir, PlatformPins { uv: uv.clone(), node, python_approx: 1 });
        (Jobs::new(f.import.clone(), f.mods.clone(), Some(f.conv.clone()), Arc::clone(&tc)), tc)
    };

    // Node's download doesn't match its pin: the setup stops there, and nothing of it is kept
    let (jobs, tc) = jobs_with(bad_node.clone());
    assert_eq!(jobs.toolchain_info().state, "missing");
    let st = jobs.start_toolchain(false).unwrap();
    assert_eq!((st.job_type.as_str(), st.state), (JOB_TOOLCHAIN, JobState::Running));
    let job = wait_job_async(&jobs).await;
    assert_eq!(job.state, JobState::Failed, "{job:?}");
    assert!(job.error.contains("node"), "{}", job.error);
    assert!(tc.check_program(&tc.pins().node, false).is_err() && !tc.ready(jobs.needs().as_ref()), "a download that didn't verify was installed");
    tc.check_program(&tc.pins().uv, false).expect("uv, which verified, wasn't kept");

    let (jobs, tc) = jobs_with(PinnedFile { url: format!("{base}/node.tar.gz"), ..bad_node });
    jobs.start_toolchain(false).unwrap();
    let job = wait_job_async(&jobs).await;
    let log = job.log.join("\n");
    assert_eq!(job.state, JobState::Done, "{job:?}\n{log}");
    assert!(tc.ready(jobs.needs().as_ref()));
    for want in [
        "uv: python install --no-bin --no-registry 3.14",
        "uv: run --python 3.14 --no-project --with-requirements scripts/tracks/requirements.txt python -c pass",
        "The converter is ready.",
        &format!("node 1: {base}/node.tar.gz (SHA-256 {})", sha(&node_archive)),
        &format!("node 1: verified and installed in {}", tc.component_dir(&tc.pins().node).display()),
    ] {
        assert!(log.contains(want), "the log hasn't {want:?}:\n{log}");
    }
    assert_eq!((job.step.as_str(), job.done, job.total), ("python", 0, 0));
    assert_eq!(jobs.toolchain_info().state, "ready");
}

// A download under way shows its progress; a conversion asked for meanwhile is told one runs; a cancel stops it and
// leaves nothing of it
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_stops_the_toolchain_download() {
    let f = fixture("download-cancel");
    let mut routes = BTreeMap::new();
    routes.insert("/uv".to_owned(), Reply::Stall(vec![b'x'; 1000], 1_000_000));
    let base = serve(routes).await;
    let mut uv = local_pin("uv", "uv", b"uv");
    uv.url = format!("{base}/uv");
    uv.size = 1_000_000;
    let tc = toolchain(&f.tmp.0.join("slow-toolchain"), PlatformPins { uv, node: local_pin("node", "bin/node", b"node"), python_approx: 1 });
    let jobs = Jobs::new(f.import.clone(), f.mods.clone(), Some(f.conv.clone()), Arc::clone(&tc));
    jobs.start_toolchain(false).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let st = jobs.status().unwrap();
        if st.done > 0 {
            assert_eq!((st.step.as_str(), st.total, st.state), ("uv", 1_000_000, JobState::Running));
            break;
        }
        assert!(Instant::now() < deadline, "no progress: {st:?}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(start(&jobs, "my_circuit", None, "").unwrap_err(), JobError::Busy);
    assert!(jobs.cancel_running());
    let job = wait_job_async(&jobs).await;
    assert_eq!((job.state, job.step.as_str(), job.total), (JobState::Cancelled, "uv", 1_000_000), "{job:?}");
    let left: Vec<_> = std::fs::read_dir(tc.downloads_dir()).map(|d| d.flatten().map(|e| e.file_name()).collect()).unwrap_or_default();
    assert!(left.is_empty(), "a cancelled download is left: {left:?}");
}
