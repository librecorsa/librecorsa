# Sealed hosted models

Hosted cars and circuits (those served only on librecorsa.org; see `src/lib/hosted-content.ts`) are uploaded to the `librecorsa-assets` R2 bucket **sealed**: each GLB is gzip-compressed and encrypted with a key kept outside the repository. A file copied from the site, the browser cache, or the desktop app's cache will not open in Blender or other glTF tools. The game decrypts it in memory and loads it normally.

Sealing deters casual copying, though it cannot stop a determined person (see [What it doesn't stop](#what-it-doesnt-stop)).

**Sealed:** car, cockpit, and circuit GLBs, venue files (`<venue>.shared.<build>.glb`, `<layout>.layout.<build>.glb`), prepared roads (`<id>.road.<build>.glb`), scenery GLBs, and phone models (`.ktx2.<build>.glb`, which bundle KTX2 textures inside the GLB).

**Not sealed:** track data (`track_data.json`), sounds (the next candidate), livery and thumbnail images, and music.

Models derived from Creative Commons sources also stay unsealed: the LC26, LC25, and LC-LMDH bodies (CC BY 4.0), the Mercedes-AMG GT3 Evo and BMW M4 GT3 Evo (CC BY-NC-SA 4.0), the KA100 Kart body (CC BY-NC-ND 4.0), RISE Motordrome's trees (`scenery/`, CC BY 4.0), Town13 Downtown, the free-roam city, with its cars and people (CC BY 4.0), and the circuits Shanghai (CC BY-NC-SA 4.0), Madring (CC BY-NC-SA 4.0), Yas Marina (CC BY-SA 4.0) and Mugello (CC BY 4.0). Creative Commons 4.0 licences forbid technological measures that restrict licensed rights (section 2(a)(5)(C)), so `PLAIN_MODELS` in `scripts/lib/content-seal.mjs` keeps them plain: `upload-hosted` uploads them unsealed, `seal-hosted` skips them, and the desktop app's seed script (`fetch-launcher-seed.mjs`) expects them plain. `verify-sealed-content` checks this list against each car's licence, so any new CC-derived car fails verification until its folder is added.

**Plain passthrough:** the unsealed models above, local files placed in `public/`, and player mod packages all load normally. Any file without the seal magic bytes is passed through unchanged. The repository itself contains no car or circuit models.

## How it works

| Where | What |
| :-- | :-- |
| `scripts/lib/content-seal.mjs` | Node-side container helpers: seal, open, and read the key |
| `scripts/site/upload-hosted.mjs` | Seals every GLB before uploading to R2 (after car meshopt compression) |
| `scripts/site/content-seal.mjs` | `npm run content-seal`: generate a key, seal or open a file, or check a file or URL |
| `src/lib/sealed-content.ts` | Client-side decoder using WebCrypto AES-GCM and `DecompressionStream`, with clear errors |
| `src/lib/render/gltf-loader.ts` | `createGltfLoader()`, used for every loaded model, opens sealed files during parsing |
| `next.config.ts`, `src/lib/content-key-mask.ts` | Pass the masked key into the bundle |
| `scripts/verify/verify-sealed-content.ts` | Tests round-trip sealing, plain passthrough, wrong or missing keys, damaged files, and the loader |

Container format:

| Offset | Bytes | |
| --: | --: | :-- |
| 0 | 4 | `LCE1` |
| 4 | 1 | Format version (`1`) |
| 5 | 1 | Key ID: first byte of the key's SHA-256 hash |
| 6 | 12 | Random IV |
| 18 | n | AES-256-GCM ciphertext of the gzip-compressed GLB (bytes 0 to 17 are additional authenticated data) |
| 18 + n | 16 | GCM tag |

GLBs are compressed before encryption because encrypted bytes do not compress: without pre-compression, Cloudflare's Brotli encoding would save nothing and transfer sizes would grow. Downloads work unchanged through Three.js's `FileLoader` (preserving the `X-File-Size` progress header read by the loading screen), and decryption happens when the loader parses the buffer. File paths stay identical, so the Worker, service worker (`public/sw.js`), and desktop app mirror (`launcher/mirror.go`) cache and serve the sealed bytes as-is.

**Overhead** (measured on an M-series Mac on 1 Dec 2026 using the largest circuit, Las Vegas Strip Circuit, 85 MB): decrypting and decompressing takes about 0.2 s. The sealed file is 34 MB compared to ~31 MB for plain Brotli over Cloudflare, increasing downloads by 8 to 11% on the largest circuits (3% on RISE Motordrome). Briefly, both the decrypted and decompressed buffers coexist in memory, peaking at roughly 2.5× the GLB size.

## The key

Sealing uses a single AES-256 key (32 random bytes, base64-encoded). It lives in the **`LIBRECORSA_CONTENT_KEY`** repository secret and locally in the maintainer's environment or key file, never in git.

- **CI builds:** Passed to every build that serves hosted models: `deploy-pages.yml` (web), the export jobs of `release-launcher.yml` and `release-desktop-v4.yml` (desktop app), and `release-apple.yml` (App Store app). The Android app loads the live site.
- **Bundle masking:** `next.config.ts` reads `LIBRECORSA_CONTENT_KEY` and embeds it masked as `LC_CONTENT_SEAL`. It intentionally omits the `NEXT_PUBLIC_` prefix because Next.js inlines `NEXT_PUBLIC_` values verbatim wherever code references them.
- **Builds without the key:** Clones, forks, and pull-request checks cannot open sealed files. The loading screen displays `"This copy of LibreCorsa can't open the cars and circuits hosted on librecorsa.org"`, the console logs the reason, and stand-in geometry renders instead. Repository-local content still works normally. This prevents builds from the public repository from reusing hosted assets.
- **Key rotation:** Set the secret to `new,old` (comma-separated; the first key seals new uploads, and every listed key opens existing files). Deploy and release the update, re-upload the GLBs with the new key, then drop the old key once cached copies have cycled out.

## Uploading

```bash
npm run upload-hosted -- public/cars/<id> public/tracks/<id>     # GLBs go up sealed
npm run upload-hosted -- --dry-run public/tracks/<id>            # what would be sealed, and the sealed sizes (no key needed)
npm run upload-hosted -- --plain public/cars/<id>                # unsealed, as before sealing
npm run seal-hosted -- --dry-run public/cars public/tracks      # which models on the site are still plain
npm run seal-hosted -- public/cars public/tracks                # seal the site's own copies in place
npm run content-seal -- check https://librecorsa.org/tracks/<id>/<id>.glb   # is the live file sealed, and does it open
```

`upload-hosted` uploads files from your local `public/` directory as-is, including track data and sounds, so stale local files will overwrite newer ones in R2. To seal files already on R2, use `seal-hosted`: it fetches each live model from the site, seals it, and writes it back to the same path without touching non-GLB files. The directory arguments only select which models to process (hosted models with no local file are skipped, as are models committed to git).

The key is resolved from `LIBRECORSA_CONTENT_KEY`, then the file path in `LIBRECORSA_CONTENT_KEY_FILE`, and finally `.content-key` at the repository root (gitignored). Without a key, uploads abort before sending anything. Local files in `public/` stay plain on disk. Cloudflare continues serving cached edge copies until the next deploy.

## Working with a key (contributors)

The maintainer shares the key with trusted contributors privately: never post it in an issue, pull request, commit, log, or public chat. Add it to `.env.local` (gitignored) so `npm run dev` can open sealed files fetched from librecorsa.org:

```bash
LIBRECORSA_CONTENT_KEY=<the key>
```

Without the key, plain files in `public/` work as usual.

- WebCrypto requires a secure context (`localhost`, `127.0.0.1`, or HTTPS). Opening the dev server over plain HTTP on a LAN address from another device cannot decrypt sealed files; use HTTPS instead.
- Scripts that read GLBs from disk (verification suites, headless races) require plain files. Decrypt them with `npm run content-seal -- open <sealed> <plain>`, or fetch and open them in the same step.

## Rollout

Older desktop apps and cached web pages cannot read sealed files, so client support must ship before any files are sealed on R2. Every step is manual.

1. **Generate the key:** Run `npm run content-seal -- keygen` (or `openssl rand -base64 32`) and save a copy in a password manager. Losing the key means re-uploading every GLB under a new one.
2. **Add the repository secret:** Store the key as `LIBRECORSA_CONTENT_KEY` (Settings > Secrets and variables > Actions) and save the same value locally (`LIBRECORSA_CONTENT_KEY` or `.content-key`).
3. **Deploy client support:** Push to `main` so the site opens sealed files while still loading plain ones. Nothing in R2 changes yet. Inspect a couple of built page sources to confirm the raw key never appears.
4. **Wait a day or two:** Web players pick up the updated client on their next page load, followed by the service worker cache. Desktop app 0.3.0 serves the live site when online (`launcher/mirror.go`), so it adopts the new client without an app update. Tabs left open since before step 3 keep running the old build until reloaded.
5. **Seal hosted GLBs in place:** Run `npm run seal-hosted -- --dry-run public/cars public/tracks`, then `npm run seal-hosted -- public/cars public/tracks`. Because this seals the live copies, older local files will not overwrite R2. Re-run the site deploy so Cloudflare's edge serves the new files, then check sample URLs with `npm run content-seal -- check <url>`.
6. **Release desktop 0.4.0** (tag `launcher-v0.4.0`): Its export job checks that every bundled model is sealed and opens with the build's key, so this follows step 5 once RISE Motordrome and the LC26 are hosted-only (`scripts/site/dev-content.json`). Installed 0.3.0 apps self-update via the signed `launcher-latest.json`.
7. **Release the App Store app:** Builds with the key from its initial release (`release-apple.yml`).

Moving RISE Motordrome and the LC26 to R2 follows the same order: R2 serves them only once the deploy removing them from git is live, and RISE is the starting circuit for new players. Upload them sealed only if that deploy ships with or after step 3 (after the wait); otherwise upload them with `--plain` and seal them in step 5.

The LC25 moved the same way: upload `public/cars/lc25/` to R2 from a checkout that still contains it (`npm run upload-hosted -- public/cars/lc25`) before deploying the commit that removes it from git. Because its body is CC BY 4.0, it always uploads plain and needs no key.

**Desktop app 0.3.0 behaviour during rollout:** Online, it serves the live site's pages and scripts, so after step 3 it opens sealed files just like the website. Offline, it serves its last mirrored online snapshot, where pages and models come from the same release and match. With no cached snapshot, it falls back to its bundled export, where RISE Motordrome and the LC26 are plain. Within six hours of starting online after 0.4.0 ships, it prompts to update and installs on the next launch.

## What it doesn't stop

The key ships inside every build that can open sealed files, masked rather than hidden. A determined person can still:

- extract the key from the JavaScript bundle (the unmasking code ships alongside it) and open every file;
- set a breakpoint after `openSealed` in browser developer tools and save the decrypted GLB;
- capture meshes and textures from the GPU (via a WebGL frame capture) or export the loaded scene from the console;
- run their own copy of the game with the key to extract assets.

Sealing keeps casual copies out of 3D tools and file-based asset rippers: cache folders and site URLs no longer yield usable models. It is a deterrent, and the licences governing the hosted content still apply.

## Copies that load the files from librecorsa.org

A copy of the site elsewhere can skip hosting anything by sending `/cars/*` and `/tracks/*` back to librecorsa.org: a two-line `vercel.json` rewrite does it, and so does a Next.js or nginx rewrite or another Cloudflare Worker. The hosted files (`/cars/`, `/tracks/`, `/lc26/`, `/gt3/`, `/music/`) are therefore refused with a 403 when a request:

- carries a header its host adds when it proxies: `x-vercel-id`, an `x-forwarded-host` that isn't librecorsa.org, localhost or a LAN address, or Cloudflare's `cf-worker` for another zone;
- or comes from a page on another site, judged by its `Referer` or `Origin` (a browser opening a file from a link elsewhere is a visit, not a copy, and passes).

Requests with no `Referer` and no `Origin` are served: the desktop app and the App Store app fetch these files from their own code without either, and some browsers strip the `Referer`. `npm run dev` keeps working, because its rewrite says localhost or a LAN address.

The rule lives in `cloudflare/proxy-guard.js` and runs in two places:

| Where | What it covers |
| :-- | :-- |
| WAF custom rule on the zone (`npm run proxy-guard-waf -- --apply`, or paste what `npm run proxy-guard-waf` prints under Security > WAF > Custom rules, action Block) | Every request, before the Worker and its cache |
| `cloudflare/worker.js` | The requests that reach the Worker. Workers caching answers a cached file without running it, so the bucket's responses carry `Vary: X-Forwarded-Host, X-Vercel-Id, CF-Worker`: a player's request has none of those headers and shares one cached copy, while a proxied one never matches it and always reaches the check |

`--apply` and `--check` need `CLOUDFLARE_API_TOKEN` with Zone WAF Edit (or Read) on librecorsa.org; wrangler's login has no WAF scope. Rerun `--apply` after changing `proxy-guard.js`. `scripts/verify/verify-proxy-guard.ts` runs both versions of the rule against the same requests, the headers a Vercel rewrite sent among them.

Like sealing, this stops casual copies only: a proxy of someone's own that drops those headers looks like a player.
