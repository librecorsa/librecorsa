//! Checks `tests/oracle-fixtures/manifest.sha256.json`: every scenario's byte
//! length and SHA-256, then that the file parses as a valid `.lcv3` trace whose
//! frame, car and channel counts match the manifest entry.

use std::fmt;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::lcv3::Lcv3Trace;

/// Why the manifest itself could not be read (per-scenario faults are in
/// [`ScenarioCheck::problems`] instead).
#[derive(Debug)]
pub enum ManifestError {
    Io { path: PathBuf, err: std::io::Error },
    Json(serde_json::Error),
    /// A required field is missing or has the wrong type.
    Field(String),
}

impl fmt::Display for ManifestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io { path, err } => write!(f, "manifest: {}: {err}", path.display()),
            Self::Json(e) => write!(f, "manifest: {e}"),
            Self::Field(s) => write!(f, "manifest: {s}"),
        }
    }
}

impl std::error::Error for ManifestError {}

/// One scenario's result.
#[derive(Debug)]
pub struct ScenarioCheck {
    pub file: String,
    pub expected_sha256: String,
    /// Empty when the file could not be read.
    pub actual_sha256: String,
    pub expected_bytes: u64,
    pub actual_bytes: u64,
    /// (frames, cars, channels) of the parsed trace, if it parsed.
    pub shape: Option<(usize, usize, usize)>,
    /// Everything that failed; empty means the scenario passed.
    pub problems: Vec<String>,
}

impl ScenarioCheck {
    #[must_use]
    pub fn ok(&self) -> bool {
        self.problems.is_empty()
    }
}

/// Every scenario's result, in manifest order.
#[derive(Debug)]
pub struct ManifestReport {
    pub manifest: PathBuf,
    pub scenarios: Vec<ScenarioCheck>,
}

impl ManifestReport {
    /// At least one scenario, and every one passed.
    #[must_use]
    pub fn all_ok(&self) -> bool {
        !self.scenarios.is_empty() && self.scenarios.iter().all(ScenarioCheck::ok)
    }
}

/// Lowercase hex of a byte string.
#[must_use]
pub fn hex(bytes: &[u8]) -> String {
    use fmt::Write as _;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// SHA-256 of `bytes` as lowercase hex.
#[must_use]
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn field<'a>(v: &'a serde_json::Value, key: &str, at: &str) -> Result<&'a serde_json::Value, ManifestError> {
    v.get(key).ok_or_else(|| ManifestError::Field(format!("{at}: no `{key}`")))
}

fn str_field<'a>(v: &'a serde_json::Value, key: &str, at: &str) -> Result<&'a str, ManifestError> {
    field(v, key, at)?.as_str().ok_or_else(|| ManifestError::Field(format!("{at}: `{key}` is not a string")))
}

fn u64_field(v: &serde_json::Value, key: &str, at: &str) -> Result<u64, ManifestError> {
    field(v, key, at)?.as_u64().ok_or_else(|| ManifestError::Field(format!("{at}: `{key}` is not an unsigned integer")))
}

/// Checks every scenario in the manifest. Scenario files resolve relative to
/// the manifest's directory. A file name with a path separator or `..` is a
/// problem, not a path to follow.
///
/// # Errors
/// When the manifest cannot be read or lacks a required field.
pub fn verify_manifest(manifest_path: impl AsRef<Path>) -> Result<ManifestReport, ManifestError> {
    let manifest_path = manifest_path.as_ref();
    let text = std::fs::read(manifest_path).map_err(|err| ManifestError::Io { path: manifest_path.to_owned(), err })?;
    let root: serde_json::Value = serde_json::from_slice(&text).map_err(ManifestError::Json)?;
    if str_field(&root, "format", "manifest")? != "lcv3" {
        return Err(ManifestError::Field("manifest: `format` is not \"lcv3\"".into()));
    }
    let scenarios = field(&root, "scenarios", "manifest")?
        .as_array()
        .ok_or_else(|| ManifestError::Field("manifest: `scenarios` is not an array".into()))?;
    let dir = manifest_path.parent().unwrap_or_else(|| Path::new("."));
    let mut out = Vec::with_capacity(scenarios.len());
    for (i, s) in scenarios.iter().enumerate() {
        let at = format!("scenarios[{i}]");
        let file = str_field(s, "file", &at)?.to_owned();
        let expected_sha256 = str_field(s, "sha256", &at)?.to_ascii_lowercase();
        let expected_bytes = u64_field(s, "bytes", &at)?;
        let want_shape = (u64_field(s, "frames", &at)?, u64_field(s, "cars", &at)?, u64_field(s, "channels", &at)?);
        let mut check = ScenarioCheck {
            file: file.clone(),
            expected_sha256,
            actual_sha256: String::new(),
            expected_bytes,
            actual_bytes: 0,
            shape: None,
            problems: Vec::new(),
        };
        if file.is_empty() || file.contains(['/', '\\']) || file == ".." || file == "." {
            check.problems.push(format!("file name {file:?} is not a plain name"));
            out.push(check);
            continue;
        }
        let bytes = match std::fs::read(dir.join(&file)) {
            Ok(b) => b,
            Err(e) => {
                check.problems.push(format!("read: {e}"));
                out.push(check);
                continue;
            }
        };
        check.actual_bytes = bytes.len() as u64;
        check.actual_sha256 = sha256_hex(&bytes);
        if check.actual_bytes != check.expected_bytes {
            check.problems.push(format!("{} bytes, manifest says {}", check.actual_bytes, check.expected_bytes));
        }
        if check.actual_sha256 != check.expected_sha256 {
            check.problems.push(format!("sha256 {}, manifest says {}", check.actual_sha256, check.expected_sha256));
        }
        match Lcv3Trace::from_bytes(&bytes) {
            Ok(t) => {
                let h = &t.header;
                let shape = (h.frame_count, h.car_count, h.channel_count);
                check.shape = Some(shape);
                if (shape.0 as u64, shape.1 as u64, shape.2 as u64) != want_shape {
                    check.problems.push(format!(
                        "frames/cars/channels {}/{}/{}, manifest says {}/{}/{}",
                        shape.0, shape.1, shape.2, want_shape.0, want_shape.1, want_shape.2
                    ));
                }
            }
            Err(e) => check.problems.push(e.to_string()),
        }
        out.push(check);
    }
    Ok(ManifestReport { manifest: manifest_path.to_owned(), scenarios: out })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_digest_length_and_shape_faults() {
        let dir = std::env::temp_dir().join(format!("lc-oracle-manifest-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bytes = crate::lcv3::tests::tiny();
        std::fs::write(dir.join("tiny.lcv3"), &bytes).unwrap();
        let sha = sha256_hex(&bytes);
        let n = bytes.len();
        let manifest = format!(
            r#"{{"format":"lcv3","scenarios":[
              {{"file":"tiny.lcv3","sha256":"{sha}","bytes":{n},"frames":2,"cars":1,"channels":2}},
              {{"file":"tiny.lcv3","sha256":"{zero}","bytes":{n},"frames":2,"cars":1,"channels":2}},
              {{"file":"tiny.lcv3","sha256":"{sha}","bytes":{m},"frames":3,"cars":1,"channels":2}},
              {{"file":"../tiny.lcv3","sha256":"{sha}","bytes":{n},"frames":2,"cars":1,"channels":2}},
              {{"file":"missing.lcv3","sha256":"{sha}","bytes":{n},"frames":2,"cars":1,"channels":2}}]}}"#,
            zero = "0".repeat(64),
            m = n + 1
        );
        let path = dir.join("manifest.json");
        std::fs::write(&path, manifest).unwrap();
        let r = verify_manifest(&path).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        let problems: Vec<usize> = r.scenarios.iter().map(|s| s.problems.len()).collect();
        assert_eq!(problems, [0, 1, 2, 1, 1], "{:#?}", r.scenarios);
        assert!(r.scenarios[1].problems[0].starts_with("sha256"));
        assert!(r.scenarios[2].problems[1].starts_with("frames/cars/channels"));
        assert!(!r.all_ok());
        assert!(matches!(verify_manifest(dir.join("nope.json")), Err(ManifestError::Io { .. })));
    }
}
