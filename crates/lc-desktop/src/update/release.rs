//! What a launcher release publishes for the launchers already installed to update themselves
//! (`launcher/internal/release/release.go`): the update manifest (`launcher-latest.json`), its Ed25519 signature, the
//! archives it names, and how versions compare. Platform names are Go's (`darwin/arm64`, `windows/amd64`,
//! `linux/amd64`), since the manifest and the staged record use them.

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::fmt;

use base64::Engine as _;
use ed25519_dalek::{Signature, Signer as _, SigningKey, Verifier as _, VerifyingKey};
use serde::{Deserialize, Serialize};

/// The manifest's `app`: a manifest for anything else is refused, whatever signed it.
pub const APP: &str = "librecorsa-launcher";
/// The manifest format this module reads and writes.
pub const FORMAT: i64 = 1;
/// The manifest a release publishes beside its archives.
pub const MANIFEST_NAME: &str = "launcher-latest.json";
/// The manifest's signature.
pub const SIGNATURE_NAME: &str = "launcher-latest.json.sig";
/// The largest manifest read.
pub const MAX_MANIFEST_BYTES: usize = 64 << 10;
/// The largest signature read.
pub const MAX_SIGNATURE_BYTES: usize = 1 << 10;
/// The largest archive a manifest may name: it holds the game's export.
pub const MAX_ARCHIVE_BYTES: i64 = 8 << 30;
/// The longest archive address a manifest may name.
pub const MAX_URL_BYTES: usize = 2048;

/// Go's base64 standard encoding: padded, and lenient about the unused bits of the last character as Go is.
const B64: base64::engine::GeneralPurpose = base64::engine::GeneralPurpose::new(
    &base64::alphabet::STANDARD,
    base64::engine::GeneralPurposeConfig::new().with_decode_allow_trailing_bits(true),
);

/// Decodes base64 as Go's `StdEncoding` does, which passes over line breaks inside the text.
fn decode_b64(text: &str) -> Option<Vec<u8>> {
    let joined: String = text.chars().filter(|c| *c != '\r' && *c != '\n').collect();
    B64.decode(joined.as_bytes()).ok()
}

/// One platform a release is built for, with how its archive is named and packed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Target {
    /// The system, as Go names it (`darwin`, `windows`, `linux`)
    pub goos: &'static str,
    /// The processor, as Go names it (`arm64`, `amd64`)
    pub goarch: &'static str,
    /// The platform in the archive's file name, as people know it
    pub label: &'static str,
    /// The archive's format: `zip` or `tar.gz`
    pub format: &'static str,
}

/// The platforms a release is built for.
pub const TARGETS: [Target; 4] = [
    Target { goos: "darwin", goarch: "arm64", label: "mac-arm64", format: "zip" },
    Target { goos: "darwin", goarch: "amd64", label: "mac-x64", format: "zip" },
    Target { goos: "windows", goarch: "amd64", label: "win-x64", format: "zip" },
    Target { goos: "linux", goarch: "amd64", label: "linux-x64", format: "tar.gz" },
];

/// The target for `goos`/`goarch`, if a release is built for it.
#[must_use]
pub fn find_target(goos: &str, goarch: &str) -> Option<Target> {
    TARGETS.iter().copied().find(|t| t.goos == goos && t.goarch == goarch)
}

impl Target {
    /// The target's key in the manifest's `platforms`.
    #[must_use]
    pub fn platform(&self) -> String {
        format!("{}/{}", self.goos, self.goarch)
    }

    /// The file a release publishes for the target.
    #[must_use]
    pub fn archive_name(&self, version: &str) -> String {
        format!("LibreCorsa-{version}-{}.{}", self.label, self.format)
    }
}

/// Go's name for a Rust `std::env::consts::OS` value (`macos` is `darwin`); others are the same.
#[must_use]
pub fn go_os(os: &str) -> &str {
    match os {
        "macos" => "darwin",
        other => other,
    }
}

/// Go's name for a Rust `std::env::consts::ARCH` value (`x86_64` is `amd64`, `aarch64` is `arm64`, `x86` is `386`).
#[must_use]
pub fn go_arch(arch: &str) -> &str {
    match arch {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        "x86" => "386",
        other => other,
    }
}

/// This program's system, as Go names it.
#[must_use]
pub fn host_goos() -> &'static str {
    go_os(std::env::consts::OS)
}

/// This program's processor, as Go names it.
#[must_use]
pub fn host_goarch() -> &'static str {
    go_arch(std::env::consts::ARCH)
}

/// The one folder an archive holds: the app bundle on macOS, a folder elsewhere.
#[must_use]
pub fn archive_root(goos: &str) -> &'static str {
    if goos == "darwin" { "LibreCorsa.app" } else { "LibreCorsa" }
}

/// Where the launcher is inside the archive's root (forward slashes).
#[must_use]
pub fn program(goos: &str) -> &'static str {
    match goos {
        "darwin" => "Contents/MacOS/librecorsa",
        "windows" => "LibreCorsa.exe",
        _ => "librecorsa",
    }
}

/// The folder inside the archive's root that holds the game and the converter (forward slashes).
#[must_use]
pub fn resources(goos: &str) -> &'static str {
    if goos == "darwin" { "Contents/Resources" } else { "." }
}

/// One platform's archive.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Asset {
    /// Where it is
    pub url: String,
    /// Its length in bytes
    pub size: i64,
    /// Its SHA-256, lowercase hex
    pub sha256: String,
}

/// `launcher-latest.json`: the newest release and each platform's archive.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Manifest {
    /// Always [`APP`]
    pub app: String,
    /// Always [`FORMAT`]
    pub format: i64,
    /// The release's version
    pub version: String,
    /// When it was released (informative)
    #[serde(skip_serializing_if = "String::is_empty")]
    pub released: String,
    /// Each platform's archive, by [`Target::platform`]
    pub platforms: BTreeMap<String, Asset>,
}

/// A manifest, key or signature that isn't one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReleaseError(pub String);

impl fmt::Display for ReleaseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ReleaseError {}

/// Decodes a manifest and checks its fields (not its signature: see [`verify`]). Fields it doesn't know are passed
/// over, so a later format can add some.
///
/// # Errors
/// When it is too large, isn't JSON, or a field is out of bounds (another app or format, a bad version, an archive
/// that isn't https, of no size or a bad SHA-256).
pub fn parse_manifest(data: &[u8]) -> Result<Manifest, ReleaseError> {
    parse_manifest_with(data, false)
}

/// [`parse_manifest`], also taking `http://` archive addresses on loopback when `allow_loopback_http` (tests only).
///
/// # Errors
/// As [`parse_manifest`].
pub fn parse_manifest_with(data: &[u8], allow_loopback_http: bool) -> Result<Manifest, ReleaseError> {
    if data.len() > MAX_MANIFEST_BYTES {
        return Err(ReleaseError("the manifest is too large".to_owned()));
    }
    let m: Manifest = serde_json::from_slice(data).map_err(|e| ReleaseError(format!("the manifest isn't JSON: {e}")))?;
    if m.app != APP {
        return Err(ReleaseError(format!("the manifest is for {:?}, not {APP:?}", m.app)));
    }
    if m.format != FORMAT {
        return Err(ReleaseError(format!("the manifest's format is {}, this reads {FORMAT}", m.format)));
    }
    parse_version(&m.version)?;
    for (platform, a) in &m.platforms {
        check_asset(a, allow_loopback_http).map_err(|e| ReleaseError(format!("{platform}: {e}")))?;
    }
    Ok(m)
}

fn check_asset(a: &Asset, allow_loopback_http: bool) -> Result<(), ReleaseError> {
    if !super::url_allowed(&a.url, allow_loopback_http) || a.url.len() > MAX_URL_BYTES {
        return Err(ReleaseError(format!("the archive's address {:?} isn't https", a.url)));
    }
    if a.size <= 0 || a.size > MAX_ARCHIVE_BYTES {
        return Err(ReleaseError(format!("the archive's size {} is out of bounds", a.size)));
    }
    if !is_sha256_hex(&a.sha256) {
        return Err(ReleaseError(format!("the archive's SHA-256 {:?} isn't one", a.sha256)));
    }
    Ok(())
}

/// Whether `s` is a SHA-256 as the manifest writes it: 64 lowercase hex digits.
#[must_use]
pub fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Lowercase hex, as the manifest writes a digest.
#[must_use]
pub fn sha256_hex(sum: &[u8]) -> String {
    use std::fmt::Write as _;
    sum.iter().fold(String::with_capacity(sum.len() * 2), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

impl Manifest {
    /// The manifest as a release publishes it: indented by two spaces, with a line break at the end.
    ///
    /// # Errors
    /// Never in practice (every field serializes).
    pub fn encode(&self) -> Result<Vec<u8>, ReleaseError> {
        let mut b = serde_json::to_vec_pretty(self).map_err(|e| ReleaseError(e.to_string()))?;
        b.push(b'\n');
        Ok(b)
    }
}

/// An Ed25519 public key as `update-key.pub` holds it: 32 bytes, checked as a curve point only when a signature is
/// verified (as Go does).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PublicKey(pub [u8; 32]);

/// Reads the public keys an update may be signed with: `update-key.pub`'s lines (or a comma-separated list), each a
/// base64 Ed25519 public key. Blank lines and lines starting with `#` are passed over. More than one lets a release
/// that ships a new key still be checked against the old one.
///
/// # Errors
/// When a field isn't the base64 of 32 bytes.
pub fn parse_public_keys(text: &str) -> Result<Vec<PublicKey>, ReleaseError> {
    let mut keys = Vec::new();
    for line in text.split(['\n', '\r']) {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        for field in line.split(',') {
            let field = field.trim();
            let key = decode_b64(field).and_then(|b| <[u8; 32]>::try_from(b).ok());
            match key {
                Some(k) => keys.push(PublicKey(k)),
                None => return Err(ReleaseError(format!("{field:?} is not a base64 Ed25519 public key"))),
            }
        }
    }
    Ok(keys)
}

/// A public key as `update-key.pub` holds it.
#[must_use]
pub fn format_public_key(key: &PublicKey) -> String {
    B64.encode(key.0)
}

/// What [`verify`] finds wrong.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VerifyError {
    /// No key to check with
    NoKey,
    /// None of the keys signed the manifest (or the signature isn't one)
    BadSignature,
}

impl fmt::Display for VerifyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NoKey => "no key to check the update manifest with",
            Self::BadSignature => "the update manifest's signature doesn't match the launcher's key",
        })
    }
}

impl std::error::Error for VerifyError {}

/// Checks a manifest's signature (the `.sig` file: the base64 signature of the manifest's exact bytes) against each
/// key. Nothing of the manifest is read before this.
///
/// # Errors
/// [`VerifyError::NoKey`] with no keys, else [`VerifyError::BadSignature`] unless one of them signed these bytes.
pub fn verify(keys: &[PublicKey], manifest: &[u8], sig: &[u8]) -> Result<(), VerifyError> {
    if keys.is_empty() {
        return Err(VerifyError::NoKey);
    }
    if sig.len() > MAX_SIGNATURE_BYTES {
        return Err(VerifyError::BadSignature);
    }
    let text = std::str::from_utf8(sig).map_err(|_| VerifyError::BadSignature)?;
    let raw = decode_b64(text.trim()).and_then(|b| <[u8; 64]>::try_from(b).ok()).ok_or(VerifyError::BadSignature)?;
    let signature = Signature::from_bytes(&raw);
    for k in keys {
        if let Ok(vk) = VerifyingKey::from_bytes(&k.0) {
            if vk.verify(manifest, &signature).is_ok() {
                return Ok(());
            }
        }
    }
    Err(VerifyError::BadSignature)
}

/// Reads a private key as the release secret holds it: the base64 of its 32-byte seed.
///
/// # Errors
/// When it isn't one.
pub fn parse_private_key(text: &str) -> Result<SigningKey, ReleaseError> {
    decode_b64(text.trim())
        .and_then(|b| <[u8; 32]>::try_from(b).ok())
        .map(|seed| SigningKey::from_bytes(&seed))
        .ok_or_else(|| ReleaseError("the private key is not the base64 of a 32-byte Ed25519 seed".to_owned()))
}

/// A private key as the release secret holds it.
#[must_use]
pub fn format_private_key(key: &SigningKey) -> String {
    B64.encode(key.to_bytes())
}

/// The public half of a private key.
#[must_use]
pub fn public_key_of(key: &SigningKey) -> PublicKey {
    PublicKey(key.verifying_key().to_bytes())
}

/// The `.sig` file for a manifest's bytes.
#[must_use]
pub fn sign(key: &SigningKey, manifest: &[u8]) -> Vec<u8> {
    let mut s = B64.encode(key.sign(manifest).to_bytes());
    s.push('\n');
    s.into_bytes()
}

/// A release's version: MAJOR.MINOR.PATCH with an optional -prerelease, compared as Semantic Versioning compares them
/// (no build metadata).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Version {
    /// MAJOR
    pub major: u32,
    /// MINOR
    pub minor: u32,
    /// PATCH
    pub patch: u32,
    /// The prerelease's dot-separated parts (none for a release)
    pub pre: Vec<String>,
}

/// `0` or up to six digits without a leading zero (Go's `(0|[1-9][0-9]{0,5})`).
fn version_number(s: &str) -> Option<u32> {
    let ok = s == "0" || (!s.is_empty() && s.len() <= 6 && s.bytes().all(|b| b.is_ascii_digit()) && !s.starts_with('0'));
    if ok { s.parse().ok() } else { None }
}

/// Reads a version, strictly: Go's
/// `^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})(?:-([0-9A-Za-z-]{1,20}(?:\.[0-9A-Za-z-]{1,20}){0,4}))?$`,
/// with no leading zero in a numeric prerelease part.
///
/// # Errors
/// When `s` is anything else ("dev", "v1.0.0", "1.0", "1.0.0+build", a trailing space).
pub fn parse_version(s: &str) -> Result<Version, ReleaseError> {
    let bad = || ReleaseError(format!("{s:?} is not a version (MAJOR.MINOR.PATCH)"));
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (s, None),
    };
    let mut nums = core.split('.');
    let (Some(a), Some(b), Some(c), None) = (nums.next(), nums.next(), nums.next(), nums.next()) else {
        return Err(bad());
    };
    let (Some(major), Some(minor), Some(patch)) = (version_number(a), version_number(b), version_number(c)) else {
        return Err(bad());
    };
    let mut v = Version { major, minor, patch, pre: Vec::new() };
    if let Some(pre) = pre {
        let parts: Vec<&str> = pre.split('.').collect();
        let part_ok = |p: &&str| (1..=20).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if parts.len() > 5 || !parts.iter().all(part_ok) {
            return Err(bad());
        }
        for id in &parts {
            if is_numeric(id) && id.len() > 1 && id.starts_with('0') {
                return Err(ReleaseError(format!("{s:?}: a numeric prerelease part has a leading zero")));
            }
        }
        v.pre = parts.into_iter().map(str::to_owned).collect();
    }
    Ok(v)
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)?;
        if !self.pre.is_empty() {
            write!(f, "-{}", self.pre.join("."))?;
        }
        Ok(())
    }
}

fn is_numeric(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

/// A numeric prerelease part as Go's `strconv.Atoi` reads it: one too large for 64 bits is the largest.
fn atoi(s: &str) -> i64 {
    s.parse().unwrap_or(i64::MAX)
}

/// How `a` compares to `b`: older, the same or newer. A prerelease is older than its release.
#[must_use]
pub fn compare(a: &Version, b: &Version) -> Ordering {
    let core = (a.major, a.minor, a.patch).cmp(&(b.major, b.minor, b.patch));
    if core != Ordering::Equal {
        return core;
    }
    match (a.pre.is_empty(), b.pre.is_empty()) {
        (true, true) => return Ordering::Equal,
        (true, false) => return Ordering::Greater,
        (false, true) => return Ordering::Less,
        (false, false) => {}
    }
    for (x, y) in a.pre.iter().zip(&b.pre) {
        let c = match (is_numeric(x), is_numeric(y)) {
            (true, true) => atoi(x).cmp(&atoi(y)),
            (true, false) => Ordering::Less,
            (false, true) => Ordering::Greater,
            (false, false) => x.as_str().cmp(y.as_str()),
        };
        if c != Ordering::Equal {
            return c;
        }
    }
    a.pre.len().cmp(&b.pre.len())
}

/// Whether `candidate` is a newer version than `current`. Either one that isn't a version is an error: a build whose
/// version is unknown ("dev") never updates.
///
/// # Errors
/// When either isn't a version.
pub fn newer(candidate: &str, current: &str) -> Result<bool, ReleaseError> {
    let c = parse_version(candidate)?;
    let cur = parse_version(current)?;
    Ok(compare(&c, &cur) == Ordering::Greater)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_key(seed: u8) -> SigningKey {
        SigningKey::from_bytes(&[seed; 32])
    }

    #[test]
    fn compare_versions() {
        let order = [
            "0.1.0", "0.2.0-alpha", "0.2.0-alpha.1", "0.2.0-alpha.beta", "0.2.0-beta", "0.2.0-beta.2", "0.2.0-beta.11", "0.2.0-rc.1",
            "0.2.0", "0.2.1", "0.10.0", "1.0.0",
        ];
        for (i, x) in order.iter().enumerate() {
            for (j, y) in order.iter().enumerate() {
                let (a, b) = (parse_version(x).unwrap(), parse_version(y).unwrap());
                assert_eq!(compare(&a, &b), i.cmp(&j), "compare({x}, {y})");
            }
        }
    }

    #[test]
    fn newer_refuses_downgrades_and_junk() {
        let cases: [(&str, &str, bool, bool); 12] = [
            ("0.3.0", "0.2.0", true, false),
            ("0.2.0", "0.2.0", false, false),
            ("0.1.9", "0.2.0", false, false),
            ("0.2.0-rc.1", "0.2.0", false, false),
            ("0.2.0", "0.2.0-rc.1", true, false),
            ("0.3.0", "dev", false, true),
            ("v0.3.0", "0.2.0", false, true),
            ("0.3", "0.2.0", false, true),
            ("0.3.0+build", "0.2.0", false, true),
            ("01.3.0", "0.2.0", false, true),
            ("0.3.0-01", "0.2.0", false, true),
            ("0.3.0 ", "0.2.0", false, true),
        ];
        for (candidate, current, want, want_err) in cases {
            let got = newer(candidate, current);
            assert_eq!(got.is_err(), want_err, "newer({candidate:?}, {current:?}) = {got:?}");
            assert_eq!(got.unwrap_or(false), want, "newer({candidate:?}, {current:?})");
        }
    }

    #[test]
    fn version_bounds() {
        for ok in ["999999.0.0", "0.0.0-a.b.c.d.e", "1.2.3-aaaaaaaaaaaaaaaaaaaa", "1.2.3-x-y", "1.2.3-0", "1.2.3-0a"] {
            assert!(parse_version(ok).is_ok(), "{ok}");
        }
        for bad in ["1000000.0.0", "0.0.0-a.b.c.d.e.f", "1.2.3-aaaaaaaaaaaaaaaaaaaaa", "1.2.3-", "1.2.3-a..b", "1.2.3-a_b", "", "1.2.3.4", " 1.2.3"] {
            assert!(parse_version(bad).is_err(), "{bad}");
        }
        assert_eq!(parse_version("1.2.3-rc.1").unwrap().to_string(), "1.2.3-rc.1");
        // Numeric parts too long for 64 bits compare as Go's Atoi reads them: the same
        let (a, b) = (parse_version("1.0.0-99999999999999999999").unwrap(), parse_version("1.0.0-99999999999999999998").unwrap());
        assert_eq!(compare(&a, &b), Ordering::Equal);
    }

    #[test]
    fn sign_and_verify() {
        let (priv_key, other) = (test_key(1), test_key(2));
        let key = parse_private_key(&format_private_key(&priv_key)).unwrap();
        assert_eq!(key.to_bytes(), priv_key.to_bytes());
        // As keygen writes it: comments (with commas in them), then the key
        let text = format!(
            "# The launcher's update key (Ed25519, base64), made by keygen\n{}\n\n{}\n",
            format_public_key(&public_key_of(&other)),
            format_public_key(&public_key_of(&priv_key))
        );
        let keys = parse_public_keys(&text).unwrap();
        assert_eq!(keys.len(), 2);
        let manifest = br#"{"app":"librecorsa-launcher","format":1,"version":"1.0.0","platforms":{}}"#;
        let sig = sign(&key, manifest);
        assert_eq!(verify(&keys, manifest, &sig), Ok(()));
        assert_eq!(verify(&keys[..1], manifest, &sig), Err(VerifyError::BadSignature), "another key's");
        let tampered = String::from_utf8_lossy(manifest).replacen("1.0.0", "9.0.0", 1);
        assert_eq!(verify(&keys, tampered.as_bytes(), &sig), Err(VerifyError::BadSignature));
        for bad in [String::new(), "not base64!".to_owned(), "AAAA".to_owned(), "A".repeat(2000)] {
            assert_eq!(verify(&keys, manifest, bad.as_bytes()), Err(VerifyError::BadSignature), "{bad:.20}");
        }
        assert_eq!(verify(&[], manifest, &sig), Err(VerifyError::NoKey));
        assert!(parse_public_keys("AAAA").is_err());
        let list = format!("{},{}", format_public_key(&public_key_of(&priv_key)), format_public_key(&public_key_of(&other)));
        assert_eq!(parse_public_keys(&list).unwrap().len(), 2);
        // Go's decoder passes over line breaks inside the signature
        let s = String::from_utf8(sig).unwrap();
        let broken = format!("{}\r\n{}", &s[..10], &s[10..]);
        assert_eq!(verify(&keys, manifest, broken.as_bytes()), Ok(()));
    }

    #[test]
    fn parse_manifest_checks_fields() {
        let hash = "a".repeat(64);
        let good = format!(
            r#"{{"app":"librecorsa-launcher","format":1,"version":"0.3.0","released":"2026-11-24","future":"ignored",
		"platforms":{{"darwin/arm64":{{"url":"https://example.org/a.zip","size":10,"sha256":"{hash}"}}}}}}"#
        );
        let m = parse_manifest(good.as_bytes()).unwrap();
        assert_eq!(m.version, "0.3.0");
        assert_eq!(m.platforms["darwin/arm64"].size, 10);
        let bad = [
            ("another app", good.replacen(r#""librecorsa-launcher""#, r#""other""#, 1)),
            ("another format", good.replacen(r#""format":1"#, r#""format":2"#, 1)),
            ("a bad version", good.replacen(r#""0.3.0""#, r#""latest""#, 1)),
            ("http", good.replacen("https://", "http://", 1)),
            ("no size", good.replacen(r#""size":10"#, r#""size":0"#, 1)),
            ("too large an archive", good.replacen(r#""size":10"#, &format!(r#""size":{}"#, MAX_ARCHIVE_BYTES + 1), 1)),
            ("a long address", good.replacen("https://example.org/", &format!("https://example.org/{}/", "x".repeat(MAX_URL_BYTES)), 1)),
            ("a short hash", good.replacen(&hash, &"a".repeat(63), 1)),
            ("an upper hash", good.replacen(&hash, &"A".repeat(64), 1)),
            ("not JSON", "{".to_owned()),
            ("a huge manifest", format!("{}{good}", " ".repeat(MAX_MANIFEST_BYTES + 1))),
        ];
        for (name, text) in bad {
            assert!(parse_manifest(text.as_bytes()).is_err(), "{name}: accepted");
        }
        // A loopback http address only when allowed, and never another host's
        let local = good.replacen("https://example.org", "http://127.0.0.1:8080", 1);
        assert!(parse_manifest(local.as_bytes()).is_err());
        assert!(parse_manifest_with(local.as_bytes(), true).is_ok());
        assert!(parse_manifest_with(good.replacen("https://", "http://", 1).as_bytes(), true).is_err());
        let enc = m.encode().unwrap();
        assert_eq!(parse_manifest(&enc).unwrap(), m);
        assert!(enc.ends_with(b"}\n") && enc.starts_with(b"{\n  \"app\": "));
    }

    #[test]
    fn targets() {
        let t = find_target("linux", "amd64").unwrap();
        assert_eq!(t.platform(), "linux/amd64");
        assert_eq!(t.archive_name("0.3.0"), "LibreCorsa-0.3.0-linux-x64.tar.gz");
        assert!(find_target("plan9", "386").is_none());
        assert_eq!(archive_root("darwin"), "LibreCorsa.app");
        assert_eq!(program("windows"), "LibreCorsa.exe");
        assert_eq!(resources("darwin"), "Contents/Resources");
        assert_eq!((go_os("macos"), go_os("windows"), go_os("linux")), ("darwin", "windows", "linux"));
        assert_eq!((go_arch("aarch64"), go_arch("x86_64")), ("arm64", "amd64"));
    }
}
