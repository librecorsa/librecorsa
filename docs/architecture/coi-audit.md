# Cross-origin isolation audit (COOP / COEP / SharedArrayBuffer)

Audited on `feat/v4-web` at `f3e9c6037` (main `0bdfa5755`), 14 Dec 2026. Every claim cites the file and line it was
read from. Line numbers in `cloudflare/worker.js` are after the `COEP_REPORT_ONLY` change that ships with this audit.

**The goal (Phase 1).** Every HTML document, JS module and WASM file the game loads carries
`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp` and
`Cross-Origin-Resource-Policy: same-origin`, so `crossOriginIsolated` is true on every page in Chrome, Edge, Firefox
and Safari, and the multithreaded WASM sim can run anywhere in the site. `credentialless` and Document-Isolation-Policy
are not options because WebKit lacks them.

**Today.** `/play` alone is isolated. Every other page is not, by design (`public/_headers:38-44`).

Risk ratings:

- **High:** blocks or breaks something players use once COEP is enforced site-wide.
- **Medium:** silently loses isolation, so the sim falls back to single-threaded, or a stale cache serves the wrong
  headers.
- **Low:** cosmetic, or already handled.

---

## 1. Static asset headers (`public/_headers`)

| Path | Headers today | Source | Finding | Risk |
|---|---|---|---|---|
| `/_next/static/*` | `Cache-Control: immutable`, COEP `require-corp`, CORP `same-origin` | `public/_headers:4-7` | Every Next chunk, including the worker chunks from `new Worker(new URL(...))` (`src/lib/sim/runtime/worker-sim-host.ts:27`, `src/lib/render/car-lod.ts:70`, `src/lib/render/probe-grid-host.ts:246`), already carries COEP. A dedicated worker needs that to be isolated under an isolated page. | Low |
| `/*` | `Content-Security-Policy: frame-ancestors 'self'`, `X-Frame-Options: SAMEORIGIN` | `public/_headers:27-29` | No COOP, COEP or CORP on any page except `/play`. | High (Phase 1 gap) |
| `/` | detaches Content-Security-Policy and X-Frame-Options | `public/_headers:34-36` | The root page forwards a framed visit to `OfficialSiteGate` (`src/components/OfficialSiteGate.tsx:26`, `src/lib/embed.ts:9-11`). It is not isolated. | Medium |
| `/play` | detaches Content-Security-Policy and X-Frame-Options, adds COOP `same-origin` and COEP `require-corp` | `public/_headers:40-44` | The only isolated page. CORP is left off on purpose, so a foreign frame still renders the gate card (`public/_headers:38-39`). COOP does not apply inside an iframe, and a framed `/play` is never `crossOriginIsolated` unless its parent is. | Low |
| `/play/`, `/play.html` | none of their own | `wrangler.jsonc:12-17` (no `html_handling`, so the default `auto-trailing-slash` applies) | The asset store answers both with a redirect to `/play`. `_headers` rules match the requested path, so the redirect carries no COOP or COEP, but the page it lands on does. The offline shell stores the page as `/play` (`scripts/site/build-offline-manifest.mjs:20,32`). **Needs a live `curl -I` check before cutover.** | Low |
| `/wasm/*` | no rule | `public/` has no `wasm/` folder today | `basis/basis_transcoder.wasm` is the only WASM under `public/` (`public/sw.js:42`), and it gets the `/*` headers only. Same-origin subresources need no CORP under `require-corp`, so it loads. The future `lc-sim-mt.wasm` / `lc-sim-st.wasm` will be fetched by a worker and should carry CORP explicitly. | Medium (future) |
| `/account`, `/support`, `/download`, `/press`, … | `/*` only | `src/app/{account,support,...}` | Not isolated. `/support` hosts the third-party Buy Me a Coffee script (see §5). | High under Phase 1 |

The dev server mirrors only `/play` and `/_next/static/*` (`next.config.ts:31-47`), so Phase 1 must change it there too.

## 2. Worker and static assets (`cloudflare/worker.js`, `wrangler.jsonc`)

- **Routing.** `assets.run_worker_first` lists only `/__migrate` and `/api/*` (`wrangler.jsonc:16`), with
  `not_found_handling: "none"` (`wrangler.jsonc:15`). Every file in `./out` is answered by the asset store with its
  `_headers` rules, and the Worker never sees those requests. The Worker runs for `/__migrate`, `/api/*`, and any
  path with no static file behind it (`cloudflare/worker.js:45-51`).
- **R2 files (`LARGE_ASSETS`).** GLBs over 25 MiB are served by `fromBucket` with `CORP: same-origin`
  (`cloudflare/worker.js:212`). `_headers` does **not** apply to Worker responses, so these files carry no COEP, which
  is correct for a subresource. They are same-origin, so they are safe under `require-corp` either way. Workers
  caching keeps them per Worker version (`wrangler.jsonc:122`), so a header change reaches players at the next deploy.
- **404 page.** `notFound` copies the headers of `ASSETS.fetch("/404.html")` (`cloudflare/worker.js:171-178`), which
  include the `/*` rule's Content-Security-Policy. That copy is how `_headers` reaches a Worker response, so any Phase 1 COOP/COEP rule
  for `/*` will carry over to the 404 automatically.
- **`/__migrate`.** This is a top-level POST from `https://khazp.github.io` that answers with an inline HTML page
  (`cloudflare/worker.js:284-344`). The page has no subresources, so COEP cannot break it. It writes to
  `localStorage` and IndexedDB and then calls `location.replace`. Safe to isolate.
- **Hosted-file proxy guard.** `refusedResponse` (`cloudflare/proxy-guard.js:103-111`) is a 403 text answer and is
  unaffected.
- **New: `COEP_REPORT_ONLY`.** See §7.

## 3. Sign-in: OAuth and Steam OpenID (redirects vs popups)

**Verdict: every sign-in is a full-page top-level redirect, and no popup exists in the auth path.** Neither COOP
`same-origin` nor COEP can break it.

- The client starts a sign-in with `env.navigate(env.api.signInUrl(...))` (`src/lib/account/account-store.ts:506-508`).
  `navigate` is `window.location.assign(url)` (`src/lib/account/account-store.ts:702`), and the return path is
  same-site only (`src/lib/account/account-store.ts:205`, `:716`). The URL is `/api/auth/start/<provider>`
  (`src/lib/account/account-api.ts:145-147`).
- The server routes `/api/auth/(start|callback)/(discord|google|steam)` (`cloudflare/api/accounts/index.ts:48`,
  `:66-69`). The start route answers with a 302 to Steam (`cloudflare/api/accounts/oauth.ts:96`), Discord (`:98`) or
  Google (`:99`). The callback answers with a 302 back to the page (`:120`, `:125`). `redirect()` is a plain 302 with
  `Referrer-Policy: no-referrer` (`cloudflare/api/accounts/http.ts:95-101`).
- Cookies are set as `HttpOnly; SameSite=Lax; Path=/`, plus `Secure` over HTTPS (`cloudflare/api/accounts/http.ts:53-58`).
  Lax cookies ride a top-level GET return from the provider, as needed.
- The providers use redirect-only flows: Discord OAuth2 (`cloudflare/api/accounts/providers.ts:15,35`), Google OIDC
  with PKCE (`:18,48`), and Steam OpenID 2.0 `checkid_setup` (`:21,66-73`).
- Passkeys are WebAuthn `fetch` calls (`src/lib/account/account-api.ts:55-56`) and are unaffected by COOP or COEP.
- A search of `src/` for `window.open(` and `.opener` finds no auth caller. The three `window.open` calls are outbound
  links:
  - `src/components/menu/RequestPanel.tsx:597` and `:614` use `noopener,noreferrer`.
  - `src/lib/bmc.ts:63-64` opens the tip page and sets `tab.opener = null`. Under COOP the new tab lands in another
    browsing-context group, and the `catch` handles that (`src/lib/bmc.ts:65-66`).

  None of these read `window.opener`.

**Risk: Low.** No `/account/auth/*` bounce page is needed.

## 4. Service worker (`public/sw.js`, `src/lib/service-worker.ts`)

Registered in production only, at scope `/` (`src/lib/service-worker.ts:10-21`). The relevant paths:

| Function | Lines | Today | Gap under universal COI | Risk |
|---|---|---|---|---|
| `fetch` handler | `public/sw.js:95-126` | Skips non-GET and cross-origin requests (`:97-99`), so opaque `no-cors` responses never enter. Sends navigations to `servePage` (`:108-110`) and Next chunks to `serveStatic` (`:113-115`). Range, `no-store` and `reload` requests go to the network (`:117`). | Handled. | Low |
| `servePage` | `:457-488` | The network response is returned as is, with the server's headers. The shell copy is used only when the server is offline, slow (8 s, `:59`) or returns a 5xx. | Online is fine. The offline branch depends on `shellPage`. | Medium |
| `shellPage` | `:435-451` | Returns `anonymous(hit)` from the newest complete shell cache. `/play`, `/play/` and `/play.html` collapse to one entry (`:442`). | The headers are whatever was stored. A shell filled **before** a page gained COOP/COEP serves it offline without them, so `crossOriginIsolated` is false offline until the next full shell sync. Nothing stamps the policy on a synthetic navigation response. | **Medium-High** |
| `anonymous` | `:495-501` | Builds a new Response from the copied headers, minus `content-encoding` and `content-length`. | Preserves COOP/COEP/CORP **only if the stored response had them**. Phase 1 must add them explicitly for pages and worker scripts. | Medium |
| `serveStatic` | `:503-530` | Shell copy first. A worker chunk kept **without** COEP is refetched with `cache: "reload"`, with the kept copy as the offline fallback (`:514-516`, `:524-528`). | The check covers `destination === "worker"/"sharedworker"` only (`:504`). The future WASM module fetched by a worker is `destination: ""`, which falls through to the asset path. Offline, a stale headerless worker chunk is still served (`:527`) and the browser blocks it. | Medium |
| `fillShell` | `:571-614` | `isolatedShell` turns on once a page in the manifest carries COEP (`:582`, `:598`). Pages are listed first (`scripts/site/build-offline-manifest.mjs:20,44`), so the order holds. A reused chunk without COEP is refetched (`:586-596`). Redirected responses are stored through `anonymous` (`:600`). Only `type === "basic"` responses are kept (`:597`). | Correct for `/_next/static/*`. Pages are not re-checked: a page fetched with `no-cache` stores whatever headers the server sends. | Low |
| `serve` / `keep` / `keepable` | `:138-182`, `:202-243` | Asset cache (`librecorsa-files-v1`, `:29`). Only stores `status 200 && type === "basic"` (`keepable`, `:240-243`). A non-basic revalidation answer is never stored (`:175-179`). | Opaque responses are never cached, as required. | Low |
| `serveMod` | `:128-136` | Mod cache on localhost / launcher only (`:51`). | Not on the web. | Low |
| Cache names | `:29`, `:31`, `:46`, `:53` | `librecorsa-files-v1`, `librecorsa-files-v1-used`, `librecorsa-mods-v1`, `librecorsa-shell-<build>` | No COI generation marker. The shell is per build, so a deploy refreshes it, but the `files` cache keeps old headers until each file's ETag changes. That is harmless for same-origin subresources. | Low |

**`/wasm/*`.** Not matched by `ASSET_PATH` (`:35`) or `TRANSCODER_PATH` (`:42`), so it goes straight to the network
with the server's headers. Phase 1 must decide whether to cache it, and if so, add it to the worker-chunk COEP check.

### Phase 1 migration checklist for `public/sw.js`

1. Rename the shell prefix to `librecorsa-shell-coi-` (`:53`) so that any shell filled before COI is ignored by
   `findCompleteShell` (`:418-429`) and deleted after the first complete COI sync (`:611-612`).
2. In `shellPage`, before returning, set `Cross-Origin-Opener-Policy: same-origin`,
   `Cross-Origin-Embedder-Policy: require-corp` and `Cross-Origin-Resource-Policy: same-origin` on the anonymous copy
   of every page. Do the same in `serveStatic` (`:517`, `:525`, `:527`) for worker scripts.
3. In `servePage`, leave the online response untouched (the server is the source of truth). Never synthesise a
   navigation response without the three headers.
4. Extend the `worker` check in `serveStatic` (`:504`) to `req.destination === ""` for `*.wasm` and `*.js` under
   `/wasm/`, or keep `/wasm/*` uncached and network-only. Document the choice.
5. Keep `type === "basic"` as the only cacheable type (`:240-243`, `:597`). Never add `mode: "no-cors"` to the shell's
   or the assets' `fetch` calls (`:194`, `:593-596`).
6. Add a case to `scripts/verify/verify-asset-cache.ts`, a separate task since that file is read-only here: an
   offline `/play` from a COI shell must carry all three headers.

## 5. External subresources, frames, fonts, networking

| Item | Where | Under site-wide `require-corp` | Risk |
|---|---|---|---|
| Buy Me a Coffee widget script `https://cdnjs.buymeacoffee.com/1.0.0/widget.prod.min.js` and its iframe popup | `src/lib/bmc.ts:17`, `:95-107`; used on `/support` (`src/components/support/BmcCodePanel.tsx`) and the home hub (`src/components/home/HomeHub.tsx`) | **Blocked**: a cross-origin `<script>` without CORP, and a cross-origin iframe without COEP and CORP. The code already falls back to a new tab when `window.crossOriginIsolated` (`src/lib/bmc.ts:89-91`, `:60-69`). Under universal COI the in-page popup is gone everywhere and the tip page always opens in a tab. Fine by the skill's rule that donation links stay outbound. | High (behaviour change, not a breakage) |
| Mod catalogue previews (third-party `<img>`) | `src/components/menu/ModCatalogue.tsx:252-258` | Already sets `crossOrigin="anonymous"` when isolated. A host without CORS headers will fail to load the image. Previews are decorative. | Medium |
| Sketchfab metadata `fetch` | `src/components/menu/RequestPanel.tsx:368` | A CORS `fetch`, which COEP does not govern. | Low |
| Fonts | `src/app/layout.tsx:2` (`next/font/local`); `src/app/globals.css:6` | Self-hosted and same-origin. | Low |
| PeerJS broker `wss://0.peerjs.com/peerjs` | `src/lib/sim/multiplayer-sync.ts:449` | WebSocket, not subject to COEP. | Low |
| STUN / TURN servers | `src/lib/sim/multiplayer-sync.ts:249-257`; `cloudflare/api/turn.ts` | WebRTC, not subject to COEP. | Low |
| `BroadcastChannel` | `src/lib/sim/ghost-summaries.ts:164,181`; `src/lib/sim/multiplayer-sync.ts:917` | Same-origin, keyed by storage partition. Works across isolated and non-isolated tabs of the site. No `window.opener` use anywhere. | Low |
| Frames of the site by others | `public/_headers:24-36`; `src/lib/embed.ts:9-11` | `frame-ancestors 'self'` everywhere but `/` and `/play`. Adding CORP `same-origin` to `/play` would make a foreign frame show a browser error instead of the gate card. Keep CORP off documents and keep `/play` frameable, or accept that change. | Medium |
| Outbound links (GitHub, Patreon, PayPal, YouTube, …) | throughout `src/` | Top-level navigations and `noopener` tabs. Unaffected. | Low |

## 6. Phase 1 cutover steps

1. Deploy with `COEP_REPORT_ONLY: "on"` (`wrangler.jsonc` vars) for at least a week. The Worker side covers the R2
   files, `/__migrate` and the 404. For pages served from the asset store, also add the same two report-only headers
   to the `/*` rule in `public/_headers`, as a separate change since that file is read-only here.
   `Reporting-Endpoints: coep="https://librecorsa.org/api/coep-report"` and
   `Cross-Origin-Embedder-Policy-Report-Only: require-corp; report-to="coep"` are the exact values.
2. Read the `coep-report` lines in Workers Logs. Expect the BMC script and iframe and the catalogue previews. Anything
   else is a finding to fix before step 4.
3. Land the service worker checklist (§4), with its cache rename, one deploy **before** enforcing, so returning
   players have a COI shell ready.
4. Enforce: move COOP `same-origin` and COEP `require-corp` from `/play` to `/*` in `public/_headers`, and mirror that
   in `next.config.ts:31-47`. Add CORP `same-origin` to `/_next/static/*` (already there), `/basis/*` and `/wasm/*`.
   Keep the `/` and `/play` frame exceptions (§5).
5. Check with `curl -I` on `/`, `/play`, `/play/`, `/play.html`, `/support`, `/account`, `/basis/basis_transcoder.wasm`
   and one R2 GLB. Then open each page in Safari, Firefox and Chrome and confirm that `crossOriginIsolated === true`
   and the sim worker reports shared memory (`src/lib/sim/runtime/sim-shared.ts:856-859`).
6. Sign in with Discord, Google, Steam and a passkey from `/play` and `/account`. These are redirects (§3), so no
   change is expected.
7. Turn `COEP_REPORT_ONLY` back to `"off"`, or keep it on as a canary.

## 7. `COEP_REPORT_ONLY` (this change)

- **Switch.** `wrangler.jsonc` adds `"COEP_REPORT_ONLY": "off"`, following the `ONLINE_*` convention, plus a
  `COEP_REPORT_LIMIT` rate limit of 30 POSTs per address per minute (namespace `1011`).
- **Off (default).** The Worker answers exactly as before. `POST /api/coep-report` returns `404`.
- **On.** `withCoepReportOnly` (`cloudflare/worker.js:83-89`) adds `Reporting-Endpoints` and
  `Cross-Origin-Embedder-Policy-Report-Only` to everything the Worker answers outside `/api`. That covers R2 files
  (with their status, body, range, CORP, ETag and Vary kept), `/__migrate`, the proxy guard's 403 and the 404. `/api`
  responses are not touched.
- **`coepReport`** (`cloudflare/worker.js:136-169`):
  - accepts `POST` only, otherwise `405`;
  - rate-limits, returning `429` past the limit;
  - caps the body at 16 KiB, by `Content-Length` or as it streams in, returning `413`;
  - parses the Reporting API batch, returning `400` if it is malformed;
  - logs one JSON line with up to 20 reports, each giving the type, kind, disposition, destination, and the blocked
    and page URLs reduced to origin and path;
  - returns `204`.

  It never logs the user agent, address, query strings or cookies.
