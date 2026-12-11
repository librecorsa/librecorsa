# Desktop and Android apps

LibreCorsa runs in your browser with nothing to install, with optional desktop and Android apps:

- **Desktop app (Windows, macOS, Linux):** runs a local server on `127.0.0.1` that mirrors `librecorsa.org` and caches every page, car, and circuit you load, giving you the live game online and your cached copy offline. It launches in a dedicated Chromium app window (so WebHID wheels, pedals, and DualSense controllers work out of the box), loads mods from `Documents/LibreCorsa/mods/`, converts circuits and cars from other games in the **Mods** panel, and updates itself from signed releases.
- **Android app:** opens the live site full screen as a Trusted Web Activity (TWA) without a browser bar (requires Android 7 or later and Chrome).

See [System requirements](PERFORMANCE.md#system-requirements) for minimum and recommended desktop, mobile, and VR hardware specs (64-bit OS, WebGL2 with hardware acceleration, 8 GB RAM minimum / 16 GB recommended on desktop, 4 GB minimum / 6 to 8 GB recommended on mobile, plus disk space for cached circuits and the optional ~770 MB mod converter toolchain).

## Installing and running

- **Windows:** download `LibreCorsa-<version>-win-x64.zip`, extract the `LibreCorsa/` folder to a writable location (such as your user folder), and run `LibreCorsa.exe`. Each launch creates or updates a `LibreCorsa.lnk` Start menu shortcut so Windows Search finds it.
- **macOS:** download `LibreCorsa-<version>-mac-arm64.dmg` (Apple Silicon) or `mac-x64.dmg` (Intel) and drag `LibreCorsa.app` into **Applications** (or another writable folder) before launching.
- **Linux:** download `LibreCorsa-<version>-linux-x64.tar.gz`, extract it, and run `./LibreCorsa/librecorsa`. First launch registers an application menu entry (`org.librecorsa.LibreCorsa.desktop`).
- **Android:** download and install `LibreCorsa-<version>-android.apk` (see [Verifying the Android signing certificate](#verifying-the-android-signing-certificate)).
- **Game launchers:** artwork for launchers (cover, wide cover, background, logo, and icon) ships in `art/` (`LibreCorsa/art/` on Windows and Linux; `LibreCorsa.app/Contents/Resources/art/` on macOS) and on the [press page](https://librecorsa.org/press#launcher-art).
  - **Steam:** in the game, open **Settings > Profile and data > Data** and click **Add to Steam**. This adds LibreCorsa as a non-Steam game with artwork for every Steam account on the machine. Quit Steam first (Steam overwrites its library on exit); on a Steam Deck, run this in Desktop Mode. Clicking it again restores missing artwork or updates the shortcut if you moved LibreCorsa.
  - **Playnite:** on Windows, **Add Game > Scan Automatically** (installed programs) detects LibreCorsa from its Start menu shortcut. Pick the cover and background from `art/`.
  - **Heroic and Lutris:** add `LibreCorsa.exe` (or `librecorsa` on Linux) as a game and set the cover from `art/`.
  - **Full screen:** pass `--fullscreen` (in Steam: **Properties > Launch options**) for Playnite full-screen mode or Steam Big Picture.

On launch, the desktop app looks for **Chrome**, **Edge**, **Brave**, or **Chromium** and opens the game in a dedicated `--app` window (no tabs or address bar) using an isolated browser profile. Closing the game window shuts down the launcher once any active mod conversion, download, or update finishes. Starting the app while it is already running reopens the game in that instance.

## Where the desktop app stores its files

### Your mods and import folders (`Documents/LibreCorsa`)

On first launch, the desktop app creates two folders inside your **Documents** folder (following Windows Known Folder / OneDrive, Linux `XDG_DOCUMENTS_DIR`, or `~/Documents`), both accessible via **Open folder** in the **Mods** panel:

- **`Documents/LibreCorsa/mods/`**: unpacked mod packages, one `<author>.<name>` folder per mod containing its `mod.json` (reload after adding or editing). See [Making mods](modding.md).
- **`Documents/LibreCorsa/mods/_catalogue/`**: optional local catalogue holding `catalogue.json`, `.zip` mod packages, and `.webp` / `.png` / `.jpg` previews for one-click installs in the Mods panel.
- **`Documents/LibreCorsa/import/`**: unzipped circuit or car folders from other games ready to convert from the Mods panel.

### App data, cache, and logs

Everything else lives in your per-user application data folder:

| Platform | App data folder |
| :-- | :-- |
| **macOS** | `~/Library/Application Support/LibreCorsa/` |
| **Windows** | `%LocalAppData%\LibreCorsa\` |
| **Linux** | `~/.config/LibreCorsa/` |

Inside that folder:

- **`browser/`**: isolated Chromium profile storing local saves (personal bests, settings, setups, career saves, and driver identity key). With Snap or Flatpak Chromium on Linux, the profile lives inside the browser's sandbox directory instead (`~/snap/<name>/common/LibreCorsa` or `~/.var/app/<id>/config/LibreCorsa`).
- **`site/`**: cached mirror of pages, cars, and circuits fetched from `librecorsa.org`. Deleting it frees disk space without affecting saves; assets re-download on next load.
- **`toolchain/`**: isolated `uv`, Node.js, and Python 3.14 tools downloaded on first use of the mod converter (about `770 MB` unpacked on macOS). Deleting it removes the converter toolchain cleanly.
- **`update/`**: staged self-updates waiting to apply on restart.
- **`launcher.log`**: diagnostic log written by the desktop app (rotates to `launcher.log.1` at `1 MB`).
- **`data-folder.json`**: records the custom location of `browser/`, `site/`, and `toolchain/` when moved to another folder.

### Keeping the data on another drive

`browser/`, `site/`, and `toolchain/` grow as you play because every circuit and car you load is cached. To move them to another drive, open **Settings > Profile and data > Data** in the desktop app, click **Change** under **Data folder**, and pick a target directory (a `LibreCorsa` subfolder is created inside it). Choose **Move my data** (requires an empty or new folder; copies everything before removing the original) or **Start fresh there**. The game closes, moves the files, and reopens. The converter toolchain is re-downloaded on next use rather than moved. Updates, `launcher.log`, and `data-folder.json` stay in the default app data folder above.

The `--data <folder>` flag overrides the Settings location for a single launch. If the configured drive is disconnected, the launcher reports an error and refuses to start rather than opening an empty profile.

## Playing offline

- **Online mirroring with offline fallback:** every page, car, and circuit fetched from `librecorsa.org` is streamed to the browser and cached atomically in `site/`. When offline, or if `librecorsa.org` fails to respond within 6 seconds, the app serves cached copies (falling back to the bundled static export for files never fetched).
- **Load hosted content once online:** most cars and circuits are hosted on `librecorsa.org` rather than bundled in the installer, so load any circuit or car you want offline at least once while connected.
- **Force offline mode:** launch from a terminal with `--offline` to skip network checks immediately.
- **Accounts in the desktop app:** because third-party sign-in redirects and passkeys are bound to `librecorsa.org`, desktop sign-in uses a one-time link code. In a browser signed in to `librecorsa.org`, open **Settings > Profile and data > Account > Show a code for another device**, then enter it under **Use a code from another device** in the desktop app (codes work once and expire after 10 minutes).

## Built-in mod importer and converter

Convert circuits and cars from other games inside the desktop app's **Mods** panel without installing Python or Node:

1. Unzip the source circuit or car into a folder inside `Documents/LibreCorsa/import/`.
2. Open the in-game **Mods** panel; each folder's format is detected automatically:

| Format | Recognised by |
| :-- | :-- |
| **Assetto Corsa car (`ac-car`)** | A `.kn5` model plus `data.acd` or `data/car.ini` |
| **Assetto Corsa track (`ac-track`)** | A `.kn5` or `models*.ini` plus `ui/ui_track.json` (or `ui/<layout>/ui_track.json`) |
| **Speed Dreams track (`sd-track`)** | An `.xml` file with `type="trackdef"` |
| **Speed Dreams car (`sd-car`)** | An `.xml` file with `<section name="Car">` plus an `.acc` or `.ac` model |
| **Blender track (`blender-track`)** | A `.glb` model beside a `.json` settings file of the same name |

3. Click **Convert**. On first use, the panel lists the exact downloads and sizes (`uv`, Node.js, and Python 3.14 plus converter packages) and waits for confirmation. `uv` and Node.js are fetched over HTTPS, verified against pinned SHA-256 hashes (re-verified before every run), and installed strictly inside `toolchain/` without modifying your system `PATH` or registry.
4. Converted packages are validated automatically and written to `Documents/LibreCorsa/mods/`. Restart when prompted to load them. See [Importing mods from other games](importing-mods.md) for format details and licensing rules.

## Troubleshooting the desktop app

- **Port `47826` already in use:** the desktop app always serves on `http://127.0.0.1:47826` because browser saves are bound to the exact origin and port. If another process holds port `47826`, the app reports an error instead of silently opening an empty save origin. Pass `--port <number>` to use another port (each port has a separate save origin).
- **No Chromium browser found:** if Chrome, Edge, Brave, or Chromium is not installed, the launcher falls back to your default browser. The game runs normally, though WebHID wheel force feedback and DualSense adaptive triggers require a Chromium browser.
- **Self-update shows a download link instead of updating:** in-place updates require a writable install folder (such as `/Applications` with administrator permissions on macOS, or an extracted user folder on Windows/Linux). Running `LibreCorsa.app` straight from a mounted `.dmg` or quarantine path disables self-updates and links to the release instead.
- **Windows force-feedback bridge:** wheels requiring the local Windows FFB bridge (`scripts/ffb-bridge`) still run the bridge separately alongside the desktop app (see [Controls, controllers, and wheels](CONTROLS.md)).
- **Inspecting logs and CLI flags:** check `launcher.log` in your app data folder if startup fails. Useful flags: `--offline`, `--no-browser` (serve only and print a one-time session URL), `--no-update`, `--port <n>`, `--data <folder>` (override where saves, cached assets, and converter tools live), and `--version`.

## Official sources

Official builds are published in only two places:

- [librecorsa.org/download](https://librecorsa.org/download)
- [GitHub Releases](https://github.com/librecorsa/librecorsa/releases) (where the download page links point)

Each app uses its own release tags: `launcher-v<version>` for the desktop app (marked as the repository's latest release) and `android-v<version>` for the Android app. The desktop app updates itself from those same GitHub Releases. Builds hosted anywhere else are unofficial, even if they carry the LibreCorsa name and logo.

## App IDs

| Platform | Identifier |
| :-- | :-- |
| macOS | `org.librecorsa.launcher` (`LibreCorsa.app`) |
| Windows | `LibreCorsa.exe`, product name LibreCorsa in its version information |
| Linux | `org.librecorsa.LibreCorsa.desktop` (application menu entry added on first launch) |
| Android | `org.librecorsa.app` |
| Browser install (PWA) | `https://librecorsa.org/play` (web app manifest `id`) |

An earlier Electron-based desktop app (`org.librecorsa.desktop`) opened `librecorsa.org` on Windows, macOS, and Linux. Existing installations keep working without further updates; its final version links to the current desktop app.

## Verifying file checksums

Every GitHub Release asset lists its SHA-256 checksum alongside the download. Verify your local file against it:

```sh
# macOS and Linux
shasum -a 256 LibreCorsa-<version>-mac-arm64.dmg
shasum -a 256 LibreCorsa-<version>-linux-x64.tar.gz
shasum -a 256 LibreCorsa-<version>-android.apk
```

```powershell
# Windows (PowerShell)
Get-FileHash .\LibreCorsa-<version>-win-x64.zip
```

Every release asset also includes a signed build provenance attestation recording the workflow and tag that produced it. Verify one with the [GitHub CLI](https://cli.github.com/):

```sh
gh attestation verify LibreCorsa-<version>-win-x64.zip -R librecorsa/librecorsa
```

## How the desktop app updates itself

Each desktop release includes `launcher-latest.json` (the release version plus each platform archive's filename, size, and SHA-256: `LibreCorsa-<version>-win-x64.zip`, `-mac-arm64.zip`, `-mac-x64.zip`, `-linux-x64.tar.gz`) and its Ed25519 signature, `launcher-latest.json.sig`. The app checks the latest release on startup and every few hours, installing an update only when:

- the signature matches the public key embedded in the app;
- the version is newer than the installed one (never a downgrade);
- the archive downloads over HTTPS from this repository's releases and matches the listed size and SHA-256.

Updates unpack into a staging folder, verify that the new binary runs, and apply on the next start (or when you click **Restart to update** on the title screen). If any check fails, the installed version stays untouched.

## Verifying the Android signing certificate

Every official Android APK is signed with the same release key. Its certificate's SHA-256 fingerprint is:

```
E0:C1:29:35:79:69:C0:83:B6:C6:19:EF:28:F7:11:1B:B6:3E:6B:91:05:FA:91:31:89:57:37:57:58:6C:FE:29
```

The same fingerprint is published at [librecorsa.org/.well-known/assetlinks.json](https://librecorsa.org/.well-known/assetlinks.json), which Chrome validates before granting full-screen Trusted Web Activity (TWA) mode. Verify any downloaded APK with `apksigner` from the Android SDK Build-Tools:

```sh
apksigner verify --print-certs LibreCorsa-<version>-android.apk
```

The output should match the same digest in lowercase without colons:

```
Signer #1 certificate SHA-256 digest: e0c129357969c083b6c619ef28f7111bb63e6b9105fa913189573757586cfe29
```

> `keytool -printcert -jarfile` does not work on this APK because it uses modern APK Signature Schemes rather than legacy JAR signing.

Android also enforces signature consistency on upgrades and refuses to install an APK signed with a different key over an existing installation.

## Windows and macOS security warnings

From 0.4.0, the macOS app is notarised by Apple; Windows code signing is still pending:

- **Windows:** code signing for `LibreCorsa.exe` and its force-feedback helper via the [SignPath Foundation](https://signpath.org) awaits SignPath's release certificate. Until then, SmartScreen shows an unrecognized-app warning on first launch: click **More info**, then **Run anyway**.
- **macOS:** the app and `.dmg` are signed with a Developer ID and notarised by Apple, so Gatekeeper opens them without warning. For 0.3.0 and older, open **System Settings > Privacy & Security**, scroll down, and click **Open Anyway** next to LibreCorsa.
