//! The converter's toolchain end to end against a local server: an install only from an archive with the pinned
//! SHA-256, and a program run only while it is the one installed (`launcher/toolchain_test.go`).

mod common;

use std::collections::BTreeMap;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::TempDir;
use lc_desktop::net;
use lc_desktop::toolchain::{ArchiveFormat, Cancel, ConverterNeeds, FetchConfig, PinnedFile, PlatformPins, Tool, Toolchain, ToolchainConfig, ToolchainError, fetch_verified};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// What the server answers for a path.
#[derive(Clone)]
enum Reply {
    /// 200 with the body and its length
    Body(Vec<u8>),
    /// 200 with the body and another length in Content-Length
    WrongLength(Vec<u8>, usize),
    /// 200 with the body and no length (the end of the connection ends it)
    NoLength(Vec<u8>),
    /// 302 to this address
    Redirect(String),
    /// 200 and some of the body, then nothing for a long time
    Stall(Vec<u8>),
}

struct Server {
    base: String,
}

async fn serve(routes: BTreeMap<String, Reply>) -> Server {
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
                let ok = |len: Option<usize>| match len {
                    Some(n) => format!("HTTP/1.1 200 OK\r\nContent-Length: {n}\r\nConnection: close\r\n\r\n"),
                    None => "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_owned(),
                };
                match routes.get(&path).cloned() {
                    None => {
                        let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                    }
                    Some(Reply::Body(body)) => {
                        let _ = s.write_all(ok(Some(body.len())).as_bytes()).await;
                        let _ = s.write_all(&body).await;
                    }
                    Some(Reply::WrongLength(body, n)) => {
                        let _ = s.write_all(ok(Some(n)).as_bytes()).await;
                        let _ = s.write_all(&body).await;
                    }
                    Some(Reply::NoLength(body)) => {
                        let _ = s.write_all(ok(None).as_bytes()).await;
                        let _ = s.write_all(&body).await;
                    }
                    Some(Reply::Redirect(to)) => {
                        let _ = s.write_all(format!("HTTP/1.1 302 Found\r\nLocation: {to}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
                    }
                    Some(Reply::Stall(part)) => {
                        let _ = s.write_all(ok(Some(part.len() * 10)).as_bytes()).await;
                        let _ = s.write_all(&part).await;
                        let _ = s.flush().await;
                        tokio::time::sleep(Duration::from_secs(60)).await;
                    }
                }
                let _ = s.shutdown().await;
            });
        }
    });
    Server { base }
}

fn sha(b: &[u8]) -> String {
    Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
}

/// A tar.gz of regular files.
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

fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, body) in entries {
        w.start_file(*name, opts).unwrap();
        w.write_all(body).unwrap();
    }
    w.finish().unwrap().into_inner()
}

/// The pin for an archive served at `url` holding `program` as `member`.
fn pin(name: &str, url: String, archive: &[u8], format: ArchiveFormat, member: &str, program_path: &str, program: &[u8]) -> PinnedFile {
    PinnedFile {
        name: name.into(),
        version: "9.9.9".into(),
        url,
        sha256: sha(archive),
        size: archive.len() as u64,
        format,
        member: member.into(),
        program: program_path.into(),
        program_sha256: sha(program),
        program_size: program.len() as u64,
    }
}

fn fetch_config() -> FetchConfig {
    let mut f = FetchConfig::new(net::client().unwrap());
    f.loopback_http_for_tests = true;
    f
}

fn toolchain(dir: &Path, pins: PlatformPins) -> Toolchain {
    Toolchain::with_config(ToolchainConfig { dir: dir.to_path_buf(), pins: Some(pins), fetch: fetch_config(), max_program_bytes: 1 << 20 })
}

fn no_progress(_: u64) {}

fn left_in(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir).map(|it| it.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

/// The "program": a script printing each argument on a line of its own in brackets, its folder, then its
/// environment. A shell would split, expand or run the arguments; run argv-only they come back as they went in.
#[cfg(unix)]
const SCRIPT: &[u8] = b"#!/bin/sh\nfor a in \"$@\"; do printf '[%s]\\n' \"$a\"; done\nprintf 'cwd=%s\\n' \"$(pwd -P)\"\nenv\n";
#[cfg(not(unix))]
const SCRIPT: &[u8] = b"not run on this system";

/// A toolchain whose uv and Node archives (tar.gz) are served by a local server, each holding [`SCRIPT`].
struct Fixture {
    _tmp: TempDir,
    tc: Toolchain,
    _server: Server,
}

async fn fixture(tag: &str) -> Fixture {
    let tmp = TempDir::new(tag);
    let uv_archive = tar_gz(&[("uv-test/uv", SCRIPT), ("uv-test/uvx", b"x")]);
    let node_archive = tar_gz(&[("node-test/bin/node", SCRIPT), ("node-test/README.md", b"readme")]);
    let mut routes = BTreeMap::new();
    routes.insert("/uv.tar.gz".to_owned(), Reply::Body(uv_archive.clone()));
    routes.insert("/node.tar.gz".to_owned(), Reply::Body(node_archive.clone()));
    let server = serve(routes).await;
    let pins = PlatformPins {
        uv: pin("uv", format!("{}/uv.tar.gz", server.base), &uv_archive, ArchiveFormat::TarGz, "uv-test/uv", "uv", SCRIPT),
        node: pin("node", format!("{}/node.tar.gz", server.base), &node_archive, ArchiveFormat::TarGz, "node-test/bin/node", "bin/node", SCRIPT),
        python_approx: 1,
    };
    let tc = toolchain(&tmp.0.join("toolchain"), pins);
    Fixture { _tmp: tmp, tc, _server: server }
}

async fn install_both(tc: &Toolchain) {
    for p in [tc.pins().uv.clone(), tc.pins().node.clone()] {
        tc.install(&p, &no_progress, &Cancel::new()).await.unwrap();
    }
}

fn changed(r: Result<(), ToolchainError>) -> bool {
    matches!(r, Err(ToolchainError::ProgramChanged(_)))
}

#[tokio::test]
async fn install_from_an_archive_whose_hash_matches() {
    let f = fixture("install-ok").await;
    let tc = &f.tc;
    let uv = tc.pins().uv.clone();
    let seen = Arc::new(AtomicU64::new(0));
    let s = Arc::clone(&seen);
    tc.install(&uv, &move |n| s.store(n, Ordering::SeqCst), &Cancel::new()).await.unwrap();
    assert_eq!(seen.load(Ordering::SeqCst), uv.size, "progress didn't reach the archive's size");
    assert_eq!(std::fs::read(tc.uv_path()).unwrap(), SCRIPT);
    // Only the program comes out, and the archive and the staging folder are gone
    assert_eq!(left_in(&tc.component_dir(&uv)), ["uv"]);
    assert!(left_in(&tc.downloads_dir()).is_empty(), "the archive is left");
    let mut names = left_in(tc.dir());
    names.sort();
    assert_eq!(names, ["downloads", "uv-9.9.9"]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&tc.uv_path()), 0o700);
        assert_eq!(mode(tc.dir()), 0o700, "the toolchain folder isn't this user's alone");
        assert_eq!(mode(&tc.component_dir(&uv)), 0o700);
    }
    tc.check_program(&uv, false).unwrap();

    // Installing again with the program in place downloads nothing
    let s = Arc::clone(&seen);
    seen.store(0, Ordering::SeqCst);
    tc.install(&uv, &move |n| s.store(n, Ordering::SeqCst), &Cancel::new()).await.unwrap();
    assert_eq!(seen.load(Ordering::SeqCst), 0);

    // Both installed, Python set up: the panel says ready
    let node = tc.pins().node.clone();
    tc.install(&node, &no_progress, &Cancel::new()).await.unwrap();
    assert_eq!(left_in(&tc.component_dir(&node)), ["bin"]);
    let conv = ConverterNeeds { python: "3.14", packages: "abc" };
    std::fs::create_dir_all(tc.python_dir().join("cpython-3.14-test").join("bin")).unwrap();
    std::fs::write(tc.python_dir().join("cpython-3.14-test").join("bin").join("python3"), "py").unwrap();
    std::fs::create_dir_all(tc.uv_cache_dir().join("wheels")).unwrap();
    std::fs::write(tc.uv_cache_dir().join("wheels").join("w"), "ok").unwrap();
    tc.mark_ready(&conv).unwrap();
    let info = tc.info(Some(&conv));
    assert_eq!(info.state, "ready");
    assert!(info.downloads.is_empty());
}

#[tokio::test]
async fn install_refuses_an_archive_whose_hash_differs() {
    let f = fixture("install-bad").await;
    let tc = &f.tc;
    let mut bad = tc.pins().uv.clone();
    bad.sha256 = sha(b"something else");
    let r = tc.install(&bad, &no_progress, &Cancel::new()).await;
    assert!(matches!(r, Err(ToolchainError::HashMismatch { .. })), "{r:?}");
    assert!(!tc.component_dir(&bad).exists(), "something was unpacked from a download that didn't verify");
    assert!(left_in(&tc.downloads_dir()).is_empty(), "the refused download is left");
    assert_eq!(left_in(tc.dir()), ["downloads"]);
    assert!(changed(tc.check_program(&bad, false)));

    // The program inside isn't the pinned one: unpacked, refused, and not put in place
    let mut wrong_program = tc.pins().uv.clone();
    wrong_program.program_sha256 = sha(b"another program");
    let r = tc.install(&wrong_program, &no_progress, &Cancel::new()).await;
    assert!(matches!(r, Err(ToolchainError::ProgramChanged(_))), "{r:?}");
    assert!(!tc.component_dir(&wrong_program).exists());
    assert_eq!(left_in(tc.dir()), ["downloads"], "a staging folder is left");
}

#[tokio::test]
async fn install_refuses_a_program_over_the_size_cap() {
    let f = fixture("install-cap").await;
    let mut tc = Toolchain::with_config(ToolchainConfig { dir: f.tc.dir().to_path_buf(), pins: Some(f.tc.pins().clone()), fetch: fetch_config(), max_program_bytes: 10 });
    let uv = tc.pins().uv.clone();
    let r = tc.install(&uv, &no_progress, &Cancel::new()).await;
    assert!(matches!(r, Err(ToolchainError::Refused(ref m)) if m.contains("larger than 10 bytes")), "{r:?}");
    assert!(!tc.component_dir(&uv).exists());
    tc = toolchain(f.tc.dir(), f.tc.pins().clone());
    tc.install(&uv, &no_progress, &Cancel::new()).await.unwrap();
}

#[tokio::test]
async fn install_from_a_zip() {
    let tmp = TempDir::new("install-zip");
    let program: &[u8] = b"MZ pretend program";
    let archive = zip_of(&[("uv.exe", program), ("uvx.exe", b"x")]);
    let mut routes = BTreeMap::new();
    routes.insert("/uv.zip".to_owned(), Reply::Body(archive.clone()));
    let server = serve(routes).await;
    let uv = pin("uv", format!("{}/uv.zip", server.base), &archive, ArchiveFormat::Zip, "uv.exe", "uv.exe", program);
    let tc = toolchain(&tmp.0, PlatformPins { uv: uv.clone(), node: PinnedFile::default(), python_approx: 1 });
    tc.install(&uv, &no_progress, &Cancel::new()).await.unwrap();
    assert_eq!(std::fs::read(tmp.0.join("uv-9.9.9").join("uv.exe")).unwrap(), program);
    assert_eq!(left_in(&tc.component_dir(&uv)), ["uv.exe"]);
}

#[tokio::test]
async fn check_passes_on_an_untouched_program() {
    let f = fixture("check-ok").await;
    let tc = &f.tc;
    install_both(tc).await;
    tc.check_program(&tc.pins().uv, false).unwrap();
    tc.check_program(&tc.pins().node, false).unwrap();
    tc.check_program(&tc.pins().node, true).unwrap();
    tc.verify_programs().unwrap();
    assert!(tc.command(Tool::Node, ["--version"], tc.dir(), None).is_ok());
}

#[tokio::test]
async fn refuses_a_program_whose_bytes_changed() {
    let f = fixture("check-changed").await;
    let tc = &f.tc;
    install_both(tc).await;
    // Found to be the pinned one, so the cached check remembers it
    tc.check_program(&tc.pins().node, true).unwrap();
    let prog = tc.node_path();
    let modified = std::fs::metadata(&prog).unwrap().modified().unwrap();
    // The same size, other bytes, its time put back
    let mut evil = SCRIPT.to_vec();
    let last = evil.len() - 2;
    evil[last] = b'#';
    std::fs::write(&prog, &evil).unwrap();
    std::fs::File::options().write(true).open(&prog).unwrap().set_modified(modified).unwrap();
    assert!(changed(tc.check_program(&tc.pins().node, false)));
    assert!(changed(tc.verify_programs()));
    assert!(changed(tc.command(Tool::Uv, ["--version"], tc.dir(), None).map(|_| ())), "ran uv with a changed Node beside it");
    assert!(changed(tc.command(Tool::Node, ["--version"], tc.dir(), None).map(|_| ())));
    assert!(tc.info(None).downloads.iter().any(|p| p.name == "node"));

    // Appended to (Go's TestRunRefusesAChangedProgram)
    std::fs::OpenOptions::new().append(true).open(&prog).unwrap().write_all(b"tampered").unwrap();
    assert!(changed(tc.check_program(&tc.pins().node, true)));

    // Installing again puts the pinned one back
    tc.install(&tc.pins().node.clone(), &no_progress, &Cancel::new()).await.unwrap();
    assert_eq!(std::fs::read(&prog).unwrap(), SCRIPT);
    tc.verify_programs().unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn refuses_a_program_replaced_by_a_symlink() {
    let f = fixture("check-link").await;
    let tc = &f.tc;
    install_both(tc).await;
    // A link to a copy of the very same program is refused too: what it leads to can change under it
    let elsewhere = TempDir::new("check-link-target");
    let copy = elsewhere.0.join("uv");
    std::fs::write(&copy, SCRIPT).unwrap();
    std::fs::remove_file(tc.uv_path()).unwrap();
    std::os::unix::fs::symlink(&copy, tc.uv_path()).unwrap();
    assert!(changed(tc.check_program(&tc.pins().uv, false)));
    assert!(changed(tc.check_program(&tc.pins().uv, true)));
    assert!(changed(tc.command(Tool::Uv, ["--version"], tc.dir(), None).map(|_| ())));
    // Installing again takes the link away (never what it leads to) and puts the program back
    tc.install(&tc.pins().uv.clone(), &no_progress, &Cancel::new()).await.unwrap();
    assert!(std::fs::symlink_metadata(tc.uv_path()).unwrap().file_type().is_file());
    assert_eq!(std::fs::read(&copy).unwrap(), SCRIPT);

    // And a linked folder on the way to it (Node's bin/)
    let real_bin = elsewhere.0.join("bin");
    std::fs::create_dir_all(&real_bin).unwrap();
    std::fs::write(real_bin.join("node"), SCRIPT).unwrap();
    let bin = tc.node_path().parent().unwrap().to_path_buf();
    std::fs::remove_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink(&real_bin, &bin).unwrap();
    assert!(changed(tc.check_program(&tc.pins().node, false)));
    // And the component folder itself
    let node_dir = tc.component_dir(&tc.pins().node);
    std::fs::remove_file(&bin).unwrap();
    std::fs::remove_dir(&node_dir).unwrap();
    std::os::unix::fs::symlink(&elsewhere.0, &node_dir).unwrap();
    assert!(changed(tc.check_program(&tc.pins().node, false)));
    assert!(changed(tc.verify_programs()));
}

#[tokio::test]
async fn refuses_a_missing_program() {
    let f = fixture("check-missing").await;
    let tc = &f.tc;
    assert!(changed(tc.check_program(&tc.pins().uv, false)), "nothing installed yet");
    assert!(changed(tc.command(Tool::Uv, ["--version"], tc.dir(), None).map(|_| ())));
    install_both(tc).await;
    std::fs::remove_file(tc.uv_path()).unwrap();
    assert!(changed(tc.check_program(&tc.pins().uv, false)));
    assert!(changed(tc.command(Tool::Node, ["--version"], tc.dir(), None).map(|_| ())), "ran Node with uv gone");
    // A folder in the program's place
    std::fs::create_dir(tc.uv_path()).unwrap();
    assert!(changed(tc.check_program(&tc.pins().uv, false)));
}

/// On every system: the command is the verified program itself, its arguments as given, in the folder given, with
/// the converter's environment only and nothing on its input
#[tokio::test]
async fn command_is_the_program_with_its_arguments() {
    let f = fixture("command-shape").await;
    let tc = &f.tc;
    install_both(tc).await;
    let work = TempDir::new("command-shape-work");
    let args = ["a b", "$(echo pwned)", "; rm -rf /", "*"];
    let cmd = tc.command(Tool::Uv, args, &work.0, None).unwrap();
    assert_eq!(cmd.get_program(), tc.uv_path().as_os_str());
    let got: Vec<&std::ffi::OsStr> = cmd.get_args().collect();
    assert_eq!(got, args.map(std::ffi::OsStr::new));
    assert_eq!(cmd.get_current_dir(), Some(work.0.as_path()));
    let envs: Vec<String> = cmd.get_envs().map(|(k, _)| k.to_string_lossy().into_owned()).collect();
    assert!(envs.iter().any(|k| k == "UV_NO_CONFIG") && envs.iter().any(|k| k == "PATH"));
    assert!(envs.iter().all(|k| !k.starts_with("CARGO")));
}

#[cfg(unix)]
#[tokio::test]
async fn command_runs_the_verified_program_argv_only() {
    let f = fixture("command").await;
    let tc = &f.tc;
    install_both(tc).await;
    let work = TempDir::new("command-work");
    let args = ["a b", "$(echo pwned)", "; touch injected", "*", "'quoted'", ""];
    let mut cmd = tc.command(Tool::Node, args, &work.0, Some("http://127.0.0.1:9")).unwrap();
    assert_eq!(cmd.get_program(), tc.node_path().as_os_str());
    let out = tokio::task::spawn_blocking(move || cmd.output()).await.unwrap().unwrap();
    assert!(out.status.success(), "{out:?}");
    let text = String::from_utf8(out.stdout).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines[..args.len()], ["[a b]", "[$(echo pwned)]", "[; touch injected]", "[*]", "['quoted']", "[]"]);
    let cwd = std::fs::canonicalize(&work.0).unwrap();
    assert_eq!(lines[args.len()], format!("cwd={}", cwd.display()));
    assert!(!work.0.join("injected").exists());
    // The environment is the converter's, not the launcher's
    let env: Vec<&str> = lines[args.len() + 1..].to_vec();
    assert!(env.iter().all(|l| !l.starts_with("CARGO")), "the launcher's environment leaked: {env:?}");
    assert!(env.contains(&"UV_NO_CONFIG=1"));
    assert!(env.contains(&"LIBRECORSA_SITE=http://127.0.0.1:9"));
    let path = env.iter().find_map(|l| l.strip_prefix("PATH=")).unwrap();
    assert!(path.starts_with(&format!("{}:{}", tc.path_dirs()[0].display(), tc.path_dirs()[1].display())), "{path}");

    // uv too
    let mut cmd = tc.command(Tool::Uv, ["python", "install"], &work.0, None).unwrap();
    let out = tokio::task::spawn_blocking(move || cmd.output()).await.unwrap().unwrap();
    assert!(String::from_utf8(out.stdout).unwrap().starts_with("[python]\n[install]\n"));
}

#[tokio::test]
async fn fetch_follows_https_rules_and_size_caps() {
    let good = b"the pinned bytes".to_vec();
    let evil = b"other bytes here".to_vec(); // the same length
    let mut long = good.clone();
    long.push(b'!');
    let mut routes = BTreeMap::new();
    routes.insert("/good".to_owned(), Reply::Body(good.clone()));
    routes.insert("/evil".to_owned(), Reply::Body(evil));
    routes.insert("/long".to_owned(), Reply::Body(long.clone()));
    routes.insert("/long-unsized".to_owned(), Reply::NoLength(long));
    routes.insert("/lies".to_owned(), Reply::WrongLength(good.clone(), good.len() + 5));
    routes.insert("/to-good".to_owned(), Reply::Redirect("/good".to_owned()));
    routes.insert("/to-http".to_owned(), Reply::Redirect("http://example.invalid/uv.tar.gz".to_owned()));
    routes.insert("/loop".to_owned(), Reply::Redirect("/loop".to_owned()));
    let server = serve(routes).await;
    let tmp = TempDir::new("fetch");
    let dir = tmp.0.join("downloads");
    let fetch = fetch_config();
    let pinned = |path: &str| PinnedFile { name: "uv".into(), url: format!("{}{path}", server.base), sha256: sha(&good), size: good.len() as u64, ..PinnedFile::default() };

    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = Arc::clone(&seen);
    let name = fetch_verified(&fetch, &pinned("/good"), &dir, &move |n| s.lock().unwrap().push(n), &Cancel::new()).await.unwrap();
    assert_eq!(std::fs::read(&name).unwrap(), good);
    assert_eq!(seen.lock().unwrap().last().copied(), Some(good.len() as u64));
    std::fs::remove_file(&name).unwrap();
    // A redirect on the same server is followed
    let name = fetch_verified(&fetch, &pinned("/to-good"), &dir, &no_progress, &Cancel::new()).await.unwrap();
    std::fs::remove_file(&name).unwrap();

    let err = |path: &str, f: FetchConfig, p: Option<PinnedFile>| {
        let p = p.unwrap_or_else(|| pinned(path));
        let dir = dir.clone();
        async move { fetch_verified(&f, &p, &dir, &no_progress, &Cancel::new()).await.unwrap_err() }
    };
    assert!(matches!(err("/evil", fetch.clone(), None).await, ToolchainError::HashMismatch { .. }));
    assert!(matches!(err("/long", fetch.clone(), None).await, ToolchainError::Refused(_)), "a longer file was taken");
    assert!(matches!(err("/lies", fetch.clone(), None).await, ToolchainError::Refused(m) if m.contains("offered")));
    assert!(matches!(err("/missing", fetch.clone(), None).await, ToolchainError::Fetch(m) if m.contains("404")));
    assert!(matches!(err("/to-http", fetch.clone(), None).await, ToolchainError::Refused(m) if m.contains("only https")));
    assert!(matches!(err("/loop", fetch.clone(), None).await, ToolchainError::Refused(m) if m.contains("too many redirects")));
    // Plain http isn't fetched outside tests
    let mut https_only = fetch.clone();
    https_only.loopback_http_for_tests = false;
    assert!(matches!(err("/good", https_only, None).await, ToolchainError::Refused(m) if m.contains("only https")));
    // A pin that isn't a SHA-256
    let mut not_a_pin = pinned("/good");
    not_a_pin.sha256 = "abc".into();
    assert!(matches!(err("", fetch.clone(), Some(not_a_pin)).await, ToolchainError::Refused(_)));
    // Without a pinned size, the cap for unpinned downloads holds
    let mut small = fetch.clone();
    small.max_unpinned_bytes = good.len() as u64;
    let unsized_pin = PinnedFile { size: 0, ..pinned("/long-unsized") };
    assert!(matches!(err("", small.clone(), Some(unsized_pin)).await, ToolchainError::Refused(m) if m.contains("larger than")));
    let unsized_ok = PinnedFile { size: 0, ..pinned("/good") };
    let name = fetch_verified(&small, &unsized_ok, &dir, &no_progress, &Cancel::new()).await.unwrap();
    std::fs::remove_file(&name).unwrap();

    // Nothing that failed is left behind
    assert!(left_in(&dir).is_empty(), "left in the downloads folder: {:?}", left_in(&dir));
}

#[tokio::test]
async fn a_download_can_be_cancelled_or_time_out() {
    let mut routes = BTreeMap::new();
    routes.insert("/slow".to_owned(), Reply::Stall(vec![7u8; 1000]));
    let server = serve(routes).await;
    let tmp = TempDir::new("cancel");
    let dir = tmp.0.join("downloads");
    let p = PinnedFile { name: "uv".into(), url: format!("{}/slow", server.base), sha256: "0".repeat(64), size: 10_000, ..PinnedFile::default() };

    let cancel = Cancel::new();
    let started = Arc::new(tokio::sync::Notify::new());
    let s = Arc::clone(&started);
    let fetch = fetch_config();
    let job = {
        let (cancel, dir, p) = (cancel.clone(), dir.clone(), p.clone());
        tokio::spawn(async move { fetch_verified(&fetch, &p, &dir, &move |_| s.notify_one(), &cancel).await })
    };
    tokio::time::timeout(Duration::from_secs(10), started.notified()).await.expect("no bytes arrived");
    cancel.cancel();
    let r = tokio::time::timeout(Duration::from_secs(10), job).await.expect("cancelling didn't stop it").unwrap();
    assert!(matches!(r, Err(ToolchainError::Cancelled)), "{r:?}");
    assert!(left_in(&dir).is_empty(), "the cancelled download is left: {:?}", left_in(&dir));

    // An install cancelled before it starts downloads nothing
    let tc = toolchain(&tmp.0.join("toolchain"), PlatformPins { uv: PinnedFile { program: "uv".into(), program_sha256: "0".repeat(64), program_size: 1, ..p.clone() }, node: PinnedFile::default(), python_approx: 1 });
    let set = Cancel::new();
    set.cancel();
    let r = tc.install(&tc.pins().uv.clone(), &no_progress, &set).await;
    assert!(matches!(r, Err(ToolchainError::Cancelled)), "{r:?}");

    // A download slower than the time allowed
    let mut fetch = fetch_config();
    fetch.total_timeout = Duration::from_millis(300);
    let r = fetch_verified(&fetch, &p, &dir, &no_progress, &Cancel::new()).await;
    assert!(matches!(r, Err(ToolchainError::Fetch(ref m)) if m.contains("in time")), "{r:?}");
    assert!(left_in(&dir).is_empty());
}
