//! The force-feedback bridge's rules, free of sockets and processes: which pages may connect, what a line from a wheel
//! helper means, the status a page is sent, and what the page's messages ask for.
//!
//! The same rules run in `scripts/ffb-bridge/bridge-core.ts` (`npm run ffb`) and in the desktop relay
//! (`launcher/ffbcore.go`); `scripts/ffb-bridge/bridge-cases.json` holds the cases all three must answer alike, and
//! `tests/bridge_cases.rs` checks this module on every one.

#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_json::value::RawValue;

/// The port the game looks for the bridge on (`src/lib/input/wheel-ffb.ts` `FFB_BRIDGE_PORT`).
pub const BRIDGE_PORT: u16 = 18500;

/// `HRESULT_FROM_WIN32(ERROR_BUSY)`: DirectInput's answer when another program holds the wheel.
pub const WHEEL_BUSY_HR: &str = "0x800700AA";
/// The same, as a number.
pub const WHEEL_BUSY_HRESULT: u32 = 0x8007_00AA;
/// `DIERR_OTHERAPPHASPRIO`, as the helper words it: another program has the wheel's force feedback.
pub const OTHER_APP_HAS_WHEEL: &str = "another program has the wheel's force feedback";

/// The English line for the busy wheel, which older pages show as it is (newer ones show their own words for
/// [`BridgeCode::Busy`]).
pub const WHEEL_BUSY_MESSAGE: &str = "The wheel is busy: another program holds its force feedback (another sim, the wheel's own software, or a browser \
     tab driving it under Force feedback → Connection → Browser connection). Close it; the bridge tries again by itself";
/// The status error while the bridge passes telemetry only.
pub const TELEMETRY_ONLY_MESSAGE: &str = "Telemetry only: no force feedback through the bridge";

/// After the helper failed, the next force from the page opens the wheel again once this long has passed (ms).
pub const HELPER_RETRY_MS: u64 = 10_000;
/// No force from the page for this long (ms) and the helper lets go of the wheel.
pub const HELPER_IDLE_MS: u64 = 3000;
/// A direction test keeps the wheel open this long (ms) after the press.
pub const TEST_HOLD_MS: u64 = 8000;

/// Largest telemetry datagram the relay forwards (bytes).
pub const TEL_MAX_BYTES: usize = 8 * 1024;
/// Telemetry datagrams per second the relay forwards at most (its token bucket's rate and depth).
pub const TEL_RATE_PER_S: f64 = 120.0;

/// Subframes a force message carries at most (the helpers read 16).
pub const MAX_SUBFRAMES: usize = 16;

/// What the bridge says about the wheel, as a code the game words in the player's language.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BridgeCode {
    /// The wheel takes force.
    Driving,
    /// No force from the game yet, or the wheel was let go after it stopped.
    Waiting,
    /// The helper is opening the wheel.
    Opening,
    /// No force feedback through the bridge, telemetry only.
    TelemetryOnly,
    /// Another program holds the wheel's force feedback.
    Busy,
    /// No force-feedback wheel, or none matching the filter.
    NoWheel,
    /// The wheel took no constant-force effect.
    Refused,
    /// The wheel stopped taking force while driving; the helper retries.
    Lost,
    /// The helper quit for another reason.
    Stopped,
}

impl BridgeCode {
    /// The code as the page reads it (`"driving"`, `"noWheel"`, …).
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Driving => "driving",
            Self::Waiting => "waiting",
            Self::Opening => "opening",
            Self::TelemetryOnly => "telemetryOnly",
            Self::Busy => "busy",
            Self::NoWheel => "noWheel",
            Self::Refused => "refused",
            Self::Lost => "lost",
            Self::Stopped => "stopped",
        }
    }
}

/// A helper's `STATUS {json}` line.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HelperStatus {
    pub ok: bool,
    pub device: Option<String>,
    pub axes: u32,
    /// Left out of the line when ok.
    #[serde(default)]
    pub error: Option<String>,
}

impl HelperStatus {
    /// A failed status with `error`.
    #[must_use]
    pub fn failed(device: Option<&str>, error: &str) -> Self {
        Self { ok: false, device: device.map(str::to_owned), axes: 0, error: Some(error.to_owned()) }
    }

    /// A driving status on `device` with `axes` force axes.
    #[must_use]
    pub fn driving(device: &str, axes: u32) -> Self {
        Self { ok: true, device: Some(device.to_owned()), axes, error: None }
    }

    /// The `STATUS {json}` line the helpers write, fields in their order (no `error` when ok).
    #[must_use]
    pub fn to_line(&self) -> String {
        let text = |v: &Option<String>| serde_json::to_string(v).unwrap_or_else(|_| "null".to_owned());
        let mut line = format!("STATUS {{\"ok\":{},\"device\":{},\"axes\":{}", self.ok, text(&self.device), self.axes);
        if !self.ok {
            line.push_str(",\"error\":");
            line.push_str(&text(&self.error));
        }
        line.push('}');
        line
    }
}

/// The status a page is sent: the helper's (busy reworded for older pages) and its code.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeStatus {
    pub ok: bool,
    pub device: Option<String>,
    pub axes: u32,
    pub error: Option<String>,
    pub code: BridgeCode,
}

/// Which relay answers: the Node bridge or the desktop app.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BridgeHost {
    Node,
    Launcher,
}

/// The JSON body of `GET /`, the same shape from every relay.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeHttpStatus {
    pub bridge: String,
    pub host: BridgeHost,
    pub port: u16,
    pub ok: bool,
    pub device: Option<String>,
    pub axes: u32,
    pub error: Option<String>,
    pub code: BridgeCode,
}

/// The code for a helper's status.
#[must_use]
pub fn code_of_status(s: &HelperStatus) -> BridgeCode {
    if s.ok {
        return BridgeCode::Driving;
    }
    let e = s.error.as_deref().unwrap_or("");
    if e.is_empty() {
        BridgeCode::Waiting
    } else if e.contains(WHEEL_BUSY_HR) || e.contains(OTHER_APP_HAS_WHEEL) {
        BridgeCode::Busy
    } else if e == "Opening the wheel" {
        BridgeCode::Opening
    } else if e.starts_with("No force-feedback wheel found") || e.starts_with("No force-feedback device matches") {
        BridgeCode::NoWheel
    } else if e.starts_with("No device took a force-feedback effect") {
        BridgeCode::Refused
    } else if e.starts_with("Lost the wheel") {
        BridgeCode::Lost
    } else if e.starts_with("Telemetry only") {
        BridgeCode::TelemetryOnly
    } else {
        BridgeCode::Stopped
    }
}

/// The status a page is sent for a helper's: busy worded for older pages too.
#[must_use]
pub fn bridge_status(s: &HelperStatus) -> BridgeStatus {
    let code = code_of_status(s);
    let error = if code == BridgeCode::Busy { Some(WHEEL_BUSY_MESSAGE.to_owned()) } else { s.error.clone() };
    BridgeStatus { ok: s.ok, device: s.device.clone(), axes: s.axes, error, code }
}

/// The body of `GET /` for either relay.
#[must_use]
pub fn http_status_of(host: BridgeHost, port: u16, s: &HelperStatus) -> BridgeHttpStatus {
    let b = bridge_status(s);
    BridgeHttpStatus { bridge: "librecorsa-ffb".to_owned(), host, port, ok: b.ok, device: b.device, axes: b.axes, error: b.error, code: b.code }
}

/// A `LOG` line a helper writes when the wheel refuses an optional property (the centring spring, the device gain) and
/// it carries on. Some drivers answer that with `ERROR_BUSY` although the wheel then takes force (a Simagic Alpha EVO's
/// autocentre): a note in the log, never a busy wheel in the game.
#[must_use]
pub fn is_optional_property_note(line: &str) -> bool {
    line.starts_with("The wheel refused SetProperty(")
}

/// One line a helper writes on stdout.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HelperOutput {
    Status(HelperStatus),
    Log(String),
    /// Anything else (kept for the bridge's log).
    Other(String),
}

/// Reads one stdout line of a helper.
#[must_use]
pub fn parse_helper_output(line: &str) -> HelperOutput {
    let line = line.trim_end_matches(['\r', '\n']);
    if let Some(json) = line.strip_prefix("STATUS ")
        && let Ok(s) = serde_json::from_str::<HelperStatus>(json)
    {
        return HelperOutput::Status(s);
    }
    if let Some(text) = line.strip_prefix("LOG ") {
        return HelperOutput::Log(text.to_owned());
    }
    HelperOutput::Other(line.to_owned())
}

// ---- Origins

/// `^[a-z][a-z0-9+.-]*://`, case ignored.
fn has_scheme(s: &str) -> bool {
    let Some(i) = s.find("://") else { return false };
    let scheme = &s.as_bytes()[..i];
    !scheme.is_empty() && scheme[0].is_ascii_alphabetic() && scheme.iter().all(|&c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'.' | b'-'))
}

/// A byte that may stand in a URL's host as Go's `url.Parse` takes it (unreserved, sub-delims, `%`).
fn host_byte(c: u8) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_' | b'~' | b'!' | b'$' | b'&' | b'\'' | b'(' | b')' | b'*' | b'+' | b',' | b';' | b'=' | b'%')
}

/// An origin as a browser sends it in its `Origin` header (`scheme://host[:port]`, lower case, default port left out, no
/// path), from what a player may type: a trailing slash, a path, quotes, upper case, no scheme (https then). `None`
/// when it can't be one.
#[must_use]
pub fn normalise_origin(raw: &str) -> Option<String> {
    let s = raw.trim().trim_matches(['"', '\'']).trim();
    if s.is_empty() {
        return None;
    }
    let owned;
    let s = if has_scheme(s) {
        s
    } else {
        owned = format!("https://{s}");
        owned.as_str()
    };
    let (scheme, rest) = s.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let authority = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let (host, port) = if let Some(inner) = authority.strip_prefix('[') {
        let (h, after) = inner.split_once(']')?;
        if !h.bytes().all(|c| c.is_ascii_hexdigit() || c == b':' || c == b'.') {
            return None;
        }
        let port = match after {
            "" => "",
            p => p.strip_prefix(':')?,
        };
        (h.to_ascii_lowercase(), port)
    } else {
        let (h, p) = authority.rsplit_once(':').unwrap_or((authority, ""));
        if h.contains(':') || !h.bytes().all(host_byte) {
            return None;
        }
        (h.to_ascii_lowercase(), p)
    };
    if host.is_empty() || !port.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let port = if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") { "" } else { port };
    let host = if host.contains(':') { format!("[{host}]") } else { host };
    Some(if port.is_empty() { format!("{scheme}://{host}") } else { format!("{scheme}://{host}:{port}") })
}

/// `FFB_ALLOW_ORIGIN` (commas, semicolons or white space between origins): the origins, and what could not be read
/// as one.
#[must_use]
pub fn parse_allowed_origins(raw: &str) -> (Vec<String>, Vec<String>) {
    let mut origins = Vec::new();
    let mut rejected = Vec::new();
    for part in raw.split(|c: char| c == ',' || c == ';' || c.is_whitespace()) {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        match normalise_origin(part) {
            None => rejected.push(part.to_owned()),
            Some(o) if !origins.contains(&o) => origins.push(o),
            Some(_) => {}
        }
    }
    (origins, rejected)
}

/// Whether a page of `origin` may connect: one served from this PC, or one of `allowed`.
#[must_use]
pub fn origin_allowed(origin: &str, allowed: &[String]) -> bool {
    if origin.is_empty() {
        return false;
    }
    let Some(o) = normalise_origin(origin) else { return false };
    if allowed.contains(&o) {
        return true;
    }
    let host = o.split_once("://").map_or("", |(_, rest)| rest);
    let host = if host.starts_with('[') { host.split_once(']').map_or(host, |(h, _)| h).trim_start_matches('[') } else { host.split(':').next().unwrap_or("") };
    matches!(host, "localhost" | "127.0.0.1" | "::1")
}

/// The pages the bridge takes, for its log.
#[must_use]
pub fn describe_allowed(allowed: &[String]) -> String {
    let mut parts = vec!["pages on this PC (localhost, 127.0.0.1)".to_owned()];
    parts.extend(allowed.iter().cloned());
    parts.join(", ")
}

// ---- The page's messages

/// `v` with `n` decimals as the page's numbers are formatted for a helper (`-0` written as `0`).
fn fixed(v: f64, n: usize) -> String {
    let v = if v == 0.0 { 0.0 } else { v };
    format!("{v:.n$}")
}

/// A JSON number read loosely, as the relays do: anything else (or a non-finite value) is 0.
fn num(v: Option<&Value>) -> f64 {
    v.and_then(Value::as_f64).filter(|x| x.is_finite()).unwrap_or(0.0)
}

/// One message from the page as a line for a helper (`F …`, `T ±1`); `None` when it isn't one for the helper.
#[must_use]
pub fn helper_line_of(msg: &Value) -> Option<String> {
    let m = msg.as_object()?;
    match m.get("t").and_then(Value::as_str) {
        Some("f") => {
            let mut line = format!("F {} {} {}", fixed(num(m.get("f")), 4), fixed(num(m.get("k")), 3), fixed(num(m.get("a")), 3));
            if let Some(s) = m.get("s").and_then(Value::as_array) {
                for v in s.iter().take(MAX_SUBFRAMES) {
                    line.push(' ');
                    line.push_str(&fixed(num(Some(v)), 4));
                }
            }
            Some(line)
        }
        Some("test") => Some(if m.get("inv") == Some(&Value::Bool(true)) { "T -1".to_owned() } else { "T 1".to_owned() }),
        _ => None,
    }
}

/// A force message from the page, read loosely (wrong types are 0).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ForceMessage {
    /// Steering force, −1..1 (+ = turn the rim right).
    pub force: f64,
    /// Kerb vibration level, 0..1.
    pub kerb: f64,
    /// ABS vibration level, 0..1.
    pub abs: f64,
    /// Physics subframes since the last message, oldest first (at most [`MAX_SUBFRAMES`]).
    pub subframes: Vec<f64>,
}

/// One message a page sends the bridge.
#[derive(Clone, Debug, PartialEq)]
pub enum PageMessage {
    Force(ForceMessage),
    /// A direction test; `inverted` follows the game's Invert setting.
    Test { inverted: bool },
    /// Telemetry for a local UDP port: the destination and the JSON object as sent (unparsed, forwarded byte for byte).
    Telemetry { port: Value, body: String },
}

/// A page message's fields, each read loosely; `d` kept as the page wrote it.
#[derive(Deserialize)]
struct WireMessage<'a> {
    #[serde(default)]
    t: Option<Value>,
    #[serde(default)]
    f: Option<Value>,
    #[serde(default)]
    k: Option<Value>,
    #[serde(default)]
    a: Option<Value>,
    #[serde(default)]
    s: Option<Value>,
    #[serde(default)]
    inv: Option<Value>,
    #[serde(default)]
    port: Option<Value>,
    #[serde(borrow, default)]
    d: Option<&'a RawValue>,
}

/// Reads one text frame from the page; `None` for anything that isn't a message of the bridge.
#[must_use]
pub fn parse_page_message(text: &str) -> Option<PageMessage> {
    let w: WireMessage<'_> = serde_json::from_str(text).ok()?;
    match w.t.as_ref().and_then(Value::as_str)? {
        "f" => {
            let subframes = w.s.as_ref().and_then(Value::as_array).map(|s| s.iter().take(MAX_SUBFRAMES).map(|v| num(Some(v))).collect()).unwrap_or_default();
            Some(PageMessage::Force(ForceMessage { force: num(w.f.as_ref()), kerb: num(w.k.as_ref()), abs: num(w.a.as_ref()), subframes }))
        }
        "test" => Some(PageMessage::Test { inverted: w.inv == Some(Value::Bool(true)) }),
        "tel" => Some(PageMessage::Telemetry { port: w.port.unwrap_or(Value::Null), body: w.d.map(|d| d.get().to_owned()).unwrap_or_default() }),
        _ => None,
    }
}

/// Whether the helper may start now: a force waits [`HELPER_RETRY_MS`] after a failure, so a busy wheel isn't
/// hammered, but a direction test tries at once. `failed_at_ms` is `None` before any failure.
#[must_use]
pub fn may_start_helper(now_ms: u64, failed_at_ms: Option<u64>, test: bool) -> bool {
    test || failed_at_ms.is_none_or(|f| now_ms.saturating_sub(f) >= HELPER_RETRY_MS)
}

/// Whether a running helper should let go of the wheel: no force for [`HELPER_IDLE_MS`] and no direction test held.
#[must_use]
pub fn should_release(now_ms: u64, last_force_ms: u64, test_hold_until_ms: u64) -> bool {
    now_ms.saturating_sub(last_force_ms) >= HELPER_IDLE_MS && now_ms >= test_hold_until_ms
}

// ---- Shared relay contracts

/// `FFB_PORT`: a strict decimal integer in 1..=65535, else [`BRIDGE_PORT`].
#[must_use]
pub fn parse_bridge_port(raw: &str) -> u16 {
    let s = raw.trim();
    if s.is_empty() || !s.bytes().all(|c| c.is_ascii_digit()) {
        return BRIDGE_PORT;
    }
    match s.parse::<u32>() {
        Ok(p) if (1..=65535).contains(&p) => u16::try_from(p).unwrap_or(BRIDGE_PORT),
        _ => BRIDGE_PORT,
    }
}

/// An octet of `(0|[1-9]\d{0,2})`.
fn strict_octet(s: &str) -> Option<u32> {
    let b = s.as_bytes();
    if b.is_empty() || b.len() > 3 || !b.iter().all(u8::is_ascii_digit) || (b.len() > 1 && b[0] == b'0') {
        return None;
    }
    s.parse().ok()
}

/// `FFB_TELEMETRY_HOST`: 127.0.0.1 when empty, or a canonical private LAN IPv4 address (10.x, 127.x, 172.16-31.x,
/// 192.168.x) without leading-zero octets; anything else falls back to 127.0.0.1 and is reported rejected.
#[must_use]
pub fn parse_telemetry_host(raw: &str) -> (String, bool) {
    let s = raw.trim();
    if s.is_empty() {
        return ("127.0.0.1".to_owned(), false);
    }
    let octets: Vec<Option<u32>> = s.split('.').map(strict_octet).collect();
    if octets.len() == 4
        && let [Some(a), Some(b), Some(c), Some(d)] = octets[..]
        && a <= 255
        && b <= 255
        && c <= 255
        && d <= 255
        && (a == 10 || a == 127 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168))
    {
        return (s.to_owned(), false);
    }
    ("127.0.0.1".to_owned(), true)
}

/// A telemetry destination port: a JSON number that is an integer in 1024..=65535.
#[must_use]
pub fn valid_telemetry_port(port: &Value) -> Option<u16> {
    let p = port.as_f64()?;
    if !p.is_finite() || p.fract() != 0.0 || !(1024.0..=65535.0).contains(&p) {
        return None;
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    Some(p as u16)
}

/// A telemetry message's port and its JSON object body as sent (trimmed): `None` for a bad port, a body that is not a
/// JSON object, or one over [`TEL_MAX_BYTES`].
#[must_use]
pub fn telemetry_payload_of<'a>(port: &Value, body: &'a str) -> Option<(u16, &'a str)> {
    let p = valid_telemetry_port(port)?;
    let body = body.trim();
    if !body.starts_with('{') || body.len() > TEL_MAX_BYTES || serde_json::from_str::<serde::de::IgnoredAny>(body).is_err() {
        return None;
    }
    Some((p, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_lines_round_trip() {
        let ok = HelperStatus::driving("SIMAGIC Alpha EVO Wheelbase", 1);
        assert_eq!(ok.to_line(), r#"STATUS {"ok":true,"device":"SIMAGIC Alpha EVO Wheelbase","axes":1}"#);
        assert_eq!(parse_helper_output(&ok.to_line()), HelperOutput::Status(ok));
        let bad = HelperStatus::failed(None, "Lost the wheel (unplugged)");
        assert_eq!(parse_helper_output(&bad.to_line()), HelperOutput::Status(bad));
        assert_eq!(parse_helper_output("LOG hello\r"), HelperOutput::Log("hello".to_owned()));
    }

    #[test]
    fn page_messages_parse_loosely() {
        let m = parse_page_message(r#"{"t":"f","f":0.5,"k":"x","s":[0.1,"y"]}"#).unwrap();
        assert_eq!(m, PageMessage::Force(ForceMessage { force: 0.5, kerb: 0.0, abs: 0.0, subframes: vec![0.1, 0.0] }));
        let t = parse_page_message(r#"{"t":"tel","port":20777,"d": {"v":1, "speedKmh":120}}"#).unwrap();
        assert_eq!(t, PageMessage::Telemetry { port: serde_json::json!(20777), body: r#"{"v":1, "speedKmh":120}"#.to_owned() });
        assert_eq!(parse_page_message(r#"{"t":"test","inv":true}"#), Some(PageMessage::Test { inverted: true }));
        assert_eq!(parse_page_message("F 1"), None);
        assert_eq!(parse_page_message(r#"{"t":"q"}"#), None);
    }

    #[test]
    fn helper_timing_rules() {
        assert!(may_start_helper(5, None, false));
        assert!(!may_start_helper(9_999, Some(0), false));
        assert!(may_start_helper(10_000, Some(0), false));
        assert!(may_start_helper(1, Some(0), true));
        assert!(should_release(3000, 0, 0) && !should_release(2999, 0, 0) && !should_release(3000, 0, 3001));
    }
}
