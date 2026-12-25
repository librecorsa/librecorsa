//! HTTP and HTTPS out of the launcher: the site it mirrors, `/api`, the converter's tools and the updates.
//!
//! TLS is rustls with Mozilla's roots on pure-Rust crypto, so every target builds without a C compiler. The provider
//! is graviola, else RustCrypto on a CPU graviola can't use (x86-64 without AVX2, ADX, BMI or AES-NI, from before
//! about 2013; an ARM without the crypto extensions): graviola checks its CPU features with an assertion, so it is
//! never handed a CPU it would refuse.

use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes};
use http_body_util::BodyExt;
use hyper_rustls::HttpsConnector;
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;

/// The crypto under TLS.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TlsProvider {
    /// graviola: fast, and needs the CPU features [`graviola_supported`] checks
    Graviola,
    /// RustCrypto: portable
    RustCrypto,
}

/// The environment variable that picks the provider (`graviola` or `rustcrypto`), for testing the fallback.
pub const TLS_PROVIDER_ENV: &str = "LIBRECORSA_TLS";

/// Whether this CPU has what graviola needs.
#[must_use]
pub fn graviola_supported() -> bool {
    graviola::util::is_cpu_supported()
}

/// The provider for this computer: `requested` (the value of [`TLS_PROVIDER_ENV`]) when it can run here, else
/// graviola when the CPU has what it needs, else RustCrypto.
#[must_use]
pub fn pick_provider(requested: &str, graviola_ok: bool) -> TlsProvider {
    match requested.trim().to_ascii_lowercase().as_str() {
        "rustcrypto" => TlsProvider::RustCrypto,
        _ if graviola_ok => TlsProvider::Graviola,
        _ => TlsProvider::RustCrypto,
    }
}

/// The provider this run uses.
#[must_use]
pub fn tls_provider() -> TlsProvider {
    pick_provider(&std::env::var(TLS_PROVIDER_ENV).unwrap_or_default(), graviola_supported())
}

/// The rustls provider for `p`.
#[must_use]
pub fn crypto_provider(p: TlsProvider) -> rustls::crypto::CryptoProvider {
    match p {
        TlsProvider::Graviola => rustls_graviola::default_provider(),
        TlsProvider::RustCrypto => rustls_rustcrypto::provider(),
    }
}

/// A client for `http://` and `https://` addresses, HTTP/1.1 and HTTP/2. Request bodies are axum's, so a request
/// the browser sent can be passed on as it streams.
pub type HttpClient = Client<HttpsConnector<HttpConnector>, Body>;

/// How long a connection, and the TLS handshake on it, may take.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// A client on `provider`.
///
/// # Errors
/// When rustls refuses the provider's protocol versions (it doesn't for the two here).
pub fn client_with(provider: TlsProvider) -> Result<HttpClient, rustls::Error> {
    let mut http = HttpConnector::new();
    http.enforce_http(false);
    http.set_connect_timeout(Some(CONNECT_TIMEOUT));
    http.set_keepalive(Some(Duration::from_secs(30)));
    http.set_nodelay(true);
    let https = hyper_rustls::HttpsConnectorBuilder::new()
        .with_provider_and_webpki_roots(Arc::new(crypto_provider(provider)))?
        .https_or_http()
        .enable_all_versions()
        .wrap_connector(http);
    Ok(Client::builder(TokioExecutor::new()).pool_idle_timeout(Duration::from_secs(90)).pool_max_idle_per_host(8).build(https))
}

/// A client on this run's provider ([`tls_provider`]).
///
/// # Errors
/// As [`client_with`].
pub fn client() -> Result<HttpClient, rustls::Error> {
    client_with(tls_provider())
}

/// What went wrong asking for something.
#[derive(Debug)]
pub enum FetchError {
    /// No answer, or a broken one
    Network(String),
    /// No answer's head within the time given
    Timeout,
    /// An answer other than 200
    Status(u16),
    /// A body larger than allowed
    TooLarge(u64),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Network(e) => write!(f, "{e}"),
            Self::Timeout => write!(f, "no answer in time"),
            Self::Status(s) => write!(f, "the server answered {s}"),
            Self::TooLarge(max) => write!(f, "larger than {max} bytes"),
        }
    }
}

impl std::error::Error for FetchError {}

/// Asks for `url` with a GET (headers given as name and value), waiting at most `head_timeout` for the answer's
/// head.
///
/// # Errors
/// [`FetchError::Network`] or [`FetchError::Timeout`]; any status is an answer.
pub async fn get(client: &HttpClient, url: &str, headers: &[(&str, &str)], head_timeout: Duration) -> Result<hyper::Response<hyper::body::Incoming>, FetchError> {
    let mut req = hyper::Request::get(url);
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("user-agent")) {
        req = req.header("user-agent", concat!("librecorsa-launcher/", env!("CARGO_PKG_VERSION")));
    }
    let req = req.body(Body::empty()).map_err(|e| FetchError::Network(e.to_string()))?;
    match tokio::time::timeout(head_timeout, client.request(req)).await {
        Err(_) => Err(FetchError::Timeout),
        Ok(Err(e)) => Err(FetchError::Network(error_chain(&e))),
        Ok(Ok(res)) => Ok(res),
    }
}

/// Reads a whole body, refusing one longer than `max` bytes.
///
/// # Errors
/// [`FetchError::TooLarge`], or [`FetchError::Network`] when the body is cut.
pub async fn read_body(mut body: hyper::body::Incoming, max: u64) -> Result<Vec<u8>, FetchError> {
    let mut out = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|e| FetchError::Network(error_chain(&e)))?;
        if let Ok(data) = frame.into_data() {
            if out.len() as u64 + data.len() as u64 > max {
                return Err(FetchError::TooLarge(max));
            }
            out.extend_from_slice(&data);
        }
    }
    Ok(out)
}

/// GETs `url` and reads its body (200 only, at most `max` bytes).
///
/// # Errors
/// As [`get`] and [`read_body`]; [`FetchError::Status`] for any other status.
pub async fn get_bytes(client: &HttpClient, url: &str, head_timeout: Duration, max: u64) -> Result<Bytes, FetchError> {
    let res = get(client, url, &[("accept-encoding", "identity")], head_timeout).await?;
    if res.status() != hyper::StatusCode::OK {
        return Err(FetchError::Status(res.status().as_u16()));
    }
    read_body(res.into_body(), max).await.map(Bytes::from)
}

/// An error with its causes, as one line.
#[must_use]
pub fn error_chain(e: &(dyn std::error::Error + 'static)) -> String {
    let mut s = e.to_string();
    let mut cur = e.source();
    while let Some(c) = cur {
        let t = c.to_string();
        if !s.contains(&t) {
            s.push_str(": ");
            s.push_str(&t);
        }
        cur = c.source();
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_pick() {
        assert_eq!(pick_provider("", true), TlsProvider::Graviola);
        assert_eq!(pick_provider("", false), TlsProvider::RustCrypto);
        assert_eq!(pick_provider("RustCrypto", true), TlsProvider::RustCrypto);
        // graviola is never picked on a CPU it would refuse, even when asked for
        assert_eq!(pick_provider("graviola", false), TlsProvider::RustCrypto);
    }

    #[test]
    fn both_providers_build_a_client() {
        for p in [TlsProvider::Graviola, TlsProvider::RustCrypto] {
            if p == TlsProvider::Graviola && !graviola_supported() {
                continue;
            }
            assert!(client_with(p).is_ok(), "{p:?}");
        }
    }
}
