//! The game's server over real HTTP: the Host allowlist, the isolation headers on every answer, the export and the
//! mods served read only and safe against traversal, and the launcher's identity.

mod common;

use common::{game, get, get_as, raw, start};

fn assert_isolated(a: &common::Answer, what: &str) {
    assert_eq!(a.header("cross-origin-opener-policy"), Some("same-origin"), "{what}: {a:?}");
    assert_eq!(a.header("cross-origin-embedder-policy"), Some("require-corp"), "{what}");
    assert_eq!(a.header("cross-origin-resource-policy"), Some("same-origin"), "{what}");
}

#[tokio::test]
async fn coi_headers_on_every_answer() {
    let g = game();
    let s = start(&g, true).await;
    let p = s.port;
    let ok = get(p, "/").await;
    assert_eq!((ok.status, ok.text().as_str()), (200, "<!doctype html>home"));
    assert_isolated(&ok, "200");
    assert_eq!(ok.header("x-content-type-options"), Some("nosniff"));
    assert_isolated(&get(p, "/nowhere").await, "404");
    assert_isolated(&get_as(p, "/", "evil.example").await, "403");
    let post = raw(p, &format!("POST / HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")).await;
    assert_eq!((post.status, post.header("allow")), (405, Some("GET, HEAD")));
    assert_isolated(&post, "405");
    assert_isolated(&get(p, "/__launcher").await, "identity");
}

#[tokio::test]
async fn foreign_hosts_get_403() {
    let g = game();
    let s = start(&g, true).await;
    let p = s.port;
    for host in ["evil.example", &format!("evil.example:{p}"), &format!("127.0.0.1:{}", p.wrapping_add(1)), "127.0.0.1", "", "192.168.1.2:47826"] {
        let a = get_as(p, "/", host).await;
        assert_eq!(a.status, 403, "{host:?}");
        assert!(!a.text().contains("home"), "{host:?}");
    }
    assert_eq!(get_as(p, "/", &format!("LOCALHOST:{p}")).await.status, 200);
    assert_eq!(get_as(p, "/", &format!("localhost:{p}")).await.status, 200);
}

#[tokio::test]
async fn traversal_is_rejected() {
    let g = game();
    let s = start(&g, true).await;
    let p = s.port;
    for path in ["/../secret.txt", "/%2e%2e/secret.txt", "/garage/..%2f..%2fsecret.txt", "/..%5csecret.txt", "/%2e%2e%5csecret.txt", "/C:/secret.txt", "//secret.txt", "/./index.html", "/mods/../secret.txt", "/mods/%2e%2e/secret.txt", "/a%00b"] {
        let a = get(p, path).await;
        assert_ne!(a.status, 200, "{path}");
        assert!(!a.text().contains("TOP SECRET"), "{path}");
        assert_isolated(&a, path);
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(g.root.0.join("secret.txt"), g.game.join("leak.txt")).unwrap();
        let a = get(p, "/leak.txt").await;
        assert_eq!(a.status, 404);
        assert!(!a.text().contains("TOP SECRET"));
    }
}

#[tokio::test]
async fn pages_files_and_caching() {
    let g = game();
    let s = start(&g, true).await;
    let p = s.port;
    assert_eq!(get(p, "/play").await.text(), "<!doctype html>play");
    assert_eq!(get(p, "/garage/").await.text(), "<!doctype html>garage");
    assert_eq!(get(p, "/garage").await.text(), "<!doctype html>garage");
    let missing = get(p, "/nope").await;
    assert_eq!((missing.status, missing.text().as_str()), (404, "<!doctype html>not here"));

    let js = get(p, "/_next/static/chunks/app.js").await;
    assert_eq!(js.status, 200);
    assert_eq!(js.header("content-type"), Some("text/javascript; charset=utf-8"));
    assert_eq!(js.header("cache-control"), Some("public, max-age=31536000, immutable"));
    assert_eq!(get(p, "/").await.header("cache-control"), Some("no-cache"));

    let etag = js.header("etag").unwrap().to_owned();
    assert!(etag.starts_with('"') && etag.contains('-'));
    let again = raw(p, &format!("GET /_next/static/chunks/app.js HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nIf-None-Match: {etag}\r\nConnection: close\r\n\r\n")).await;
    assert_eq!((again.status, again.body.len()), (304, 0));

    let part = raw(p, &format!("GET /data/big.bin HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nRange: bytes=10-19\r\nConnection: close\r\n\r\n")).await;
    assert_eq!((part.status, part.text().as_str(), part.header("content-range")), (206, "0123456789", Some("bytes 10-19/100")));

    let head = raw(p, &format!("HEAD /data/big.bin HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nConnection: close\r\n\r\n")).await;
    assert_eq!((head.status, head.header("content-length"), head.body.len()), (200, Some("100"), 0));

    // A package's files (`<author>.<name>/…`, as the Go launcher serves them), sandboxed; nothing else in the folder
    let m = get(p, "/mods/me.pack/mod.json").await;
    assert_eq!((m.status, m.text().as_str(), m.header("content-type")), (200, "{\"id\":\"me.pack\"}", Some("application/json")));
    assert_eq!(m.header("content-security-policy"), Some("sandbox; default-src 'none'"));
    for path in ["/mods/", "/mods/loose.json", "/mods/pack/mod.json"] {
        assert_eq!(get(p, path).await.status, 404, "{path}");
    }
    let index = get(p, "/mods/_index.json").await;
    assert_eq!((index.status, index.header("content-type")), (200, Some("application/json")));
    assert!(index.text().contains("\"id\":\"me.pack\""), "{}", index.text());
}

#[tokio::test]
async fn launcher_identity_and_single_instance_probe() {
    let g = game();
    let s = start(&g, false).await;
    let p = s.port;
    let a = get(p, "/__launcher").await;
    assert_eq!((a.status, a.header("content-type"), a.header("cache-control")), (200, Some("application/json"), Some("no-store")));
    let id: serde_json::Value = serde_json::from_slice(&a.body).unwrap();
    assert_eq!(id["app"], "librecorsa-launcher");
    assert_eq!(id["version"], lc_desktop::VERSION);
    assert_eq!(id["port"], p);
    assert_eq!(id["sidecar"], true);
    assert_eq!(id["abiSha256"], "34ca9719a6198fe7dde2fd7bdbbafc40e6a5a0d76599fb842ecd7722be070966");
    assert_eq!(id["abiVersion"], 2);
    assert_eq!(id["ffb"], false);
    assert!(lc_desktop::server::is_launcher(p).await);

    // A port held by something else is not a launcher
    let other = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let other_port = other.local_addr().unwrap().port();
    tokio::spawn(async move {
        use tokio::io::AsyncWriteExt;
        while let Ok((mut c, _)) = other.accept().await {
            let _ = c.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{\"app\":\"no\"}\n").await;
        }
    });
    assert!(!lc_desktop::server::is_launcher(other_port).await);
}
