# LibreCorsa apps

LibreCorsa ships two companion apps alongside the website: a desktop app for Windows, macOS, and Linux, and an Android app. The Android app wraps the live site (`https://librecorsa.org/play`) without bundling game assets, keeping site updates instant while allowing store installation. The desktop app serves the live site locally, caches fetched assets for offline play, and supports mods.

## Android (Trusted Web Activity)

The Android wrapper lives in `android/` (package ID `org.librecorsa.app`, `minSdkVersion` 24) and opens `https://librecorsa.org/play` inside Chrome as a Trusted Web Activity.

### Signing key

I generated the upload keystore outside the repository at `~/Documents/GitHub/_android-signing/librecorsa-upload.jks` (alias `upload`), with its passwords stored beside it in `keystore-passwords.txt`. I never commit either file. Losing this keystore blocks app updates on Google Play unless I reset the key through Play App Signing support.

### Digital Asset Links

Chrome hides the URL bar only once `https://librecorsa.org/.well-known/assetlinks.json` is live with `Content-Type: application/json` (configured in `public/_headers`).

- For **direct APK installs** (from GitHub Releases or `librecorsa.org/download`), `public/.well-known/assetlinks.json` already carries the upload keystore's SHA-256, so signed APKs verify and open full screen without a URL bar.
- When uploading `android/app/build/outputs/bundle/release/app-release.aab` to **Google Play** with Play App Signing enabled, copy Google's App Signing certificate SHA-256 from Play Console (**Setup > App signing**), add it to `sha256_cert_fingerprints` in `public/.well-known/assetlinks.json` alongside the upload key fingerprint, and redeploy the site. Otherwise, Play Store installs fall back to showing the URL bar.

### Build

`android/app/build.gradle` reads release signing credentials and optional version overrides from environment variables so no secrets live in the repository. Avoid running `npx @bubblewrap/cli update`, which overwrites manual changes in `AndroidManifest.xml`, `LauncherActivity.java`, and `build.gradle`.

```bash
cd android
export JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home
export ANDROID_HOME="$HOME/.bubblewrap/android-sdk"
export LIBRECORSA_ANDROID_KEYSTORE="$HOME/Documents/GitHub/_android-signing/librecorsa-upload.jks"
export LIBRECORSA_ANDROID_KEY_ALIAS="upload"
export LIBRECORSA_ANDROID_KEYSTORE_PASSWORD=...
export LIBRECORSA_ANDROID_KEY_PASSWORD=...
# Optional tag/release version overrides (defaults: 0.2.0 / versionCode 2):
# export LIBRECORSA_ANDROID_VERSION_NAME=0.2.4
# export LIBRECORSA_ANDROID_VERSION_CODE=204

./gradlew assembleRelease --no-daemon   # signed APK -> android/app/build/outputs/apk/release/app-release.apk
./gradlew bundleRelease --no-daemon     # signed AAB -> android/app/build/outputs/bundle/release/app-release.aab
```

With any of the four signing variables unset, Gradle still builds an unsigned release artifact (useful for CI compilation checks, though Android refuses to install unsigned APKs). Verify a signed APK locally with:

```bash
"$(ls -1 "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -n 1)" \
  verify --verbose --print-certs android/app/build/outputs/apk/release/app-release.apk
```

### Tag-based CI release

`.github/workflows/release-android.yml` builds the signed APK and publishes it on its own GitHub Release when I push an `android-v*` tag:

```bash
git tag android-v0.2.4
git push origin android-v0.2.4
```

- Derives `versionName` and a monotonic `versionCode` (`MAJOR*10000 + MINOR*100 + PATCH`) from the tag. Each tag must exceed the previous released APK version or Android refuses the update (this includes older APKs shipped with desktop releases, up to `desktop-v0.2.3`, `versionCode` 203).
- Signs `LibreCorsa-<version>-android.apk` when all four Android signing secrets are set (`LIBRECORSA_ANDROID_KEYSTORE_BASE64`, `LIBRECORSA_ANDROID_KEYSTORE_PASSWORD`, `LIBRECORSA_ANDROID_KEY_ALIAS`, `LIBRECORSA_ANDROID_KEY_PASSWORD`) and verifies the signature with `apksigner`. Without them, the workflow verifies compilation and warns; tag runs fail rather than publishing a release without an APK.
- Creates the release with `--latest=false` so the repository's latest release always points to the desktop app, which installed launchers update from (`launcher/update.go`).
- Manual runs (Actions tab, or `gh workflow run release-android.yml --ref <branch> -f version=0.2.4`) build and sign without publishing, uploading the APK as the `android-apk` artifact.
- After publishing, update `ANDROID_RELEASE` and the Android entry of `PLATFORM_DOWNLOADS` in `src/lib/downloads.ts` (tag, version, date, APK filename, and size) so `librecorsa.org/download` and the home hub's Download tab point to the new release.

### Play Store release notes (optional / later)

- Google Play registration is a one-time $25 fee.
- New personal developer accounts must complete a closed test with opted-in testers (12 testers for 14 days) before Google enables production release access.

## Desktop

The desktop app is the Go launcher in `launcher/`. It bundles the game's static export, serves the live site on `127.0.0.1`, caches fetched assets for offline play, opens the game as an app window in Chrome, Edge, Brave, or Chromium, loads mods, converts circuits and cars from other games, and updates itself from Ed25519-signed releases.

See [launcher/README.md](../launcher/README.md) for local usage, directory layout, packaging (`npm run launcher:build -- --bundle`), and `.github/workflows/release-launcher.yml`. The release workflow builds from `launcher-v*` tags and signs `LibreCorsa.exe` and `ffb/FfbHelper.exe` via SignPath Foundation (artifact configuration `launcher`, enabled by `SIGNPATH_SIGN_RELEASES`).

After publishing a launcher release, update `DESKTOP_RELEASE` in `src/lib/downloads.ts` (`published`, `date`, each file's `sizeBytes`, and the tag and version for new releases) so the download page links to them.

### Windows signing through SignPath

SignPath Foundation signs `LibreCorsa.exe` and its force-feedback helper `ffb/FfbHelper.exe` for free (organisation LibreCorsa [OSS], project `librecorsa`). The Windows job builds the launcher unpacked, uploads both binaries as `signpath-unsigned-launcher` (a zip with `LibreCorsa.exe` at its root), swaps the signed binaries back in, and then packs the final zip so the update manifest's SHA-256 matches the signed archive.

- **Setup:** The `SIGNPATH_API_TOKEN` repository secret holds the API token for SignPath's "CI builds" user, and Actions settings allow `signpath/github-action-submit-signing-request`. SignPath's `launcher` artifact configuration is a `<zip-file>` containing two `<pe-file>` entries (`path="LibreCorsa.exe"` and `path="ffb/FfbHelper.exe"`), each with `product-name="LibreCorsa" product-version="${version}"` and `<authenticode-sign/>`. SignPath Foundation requires those product name and version constraints: the workflow passes `version` matching the launcher's version resource (`MAJOR.MINOR.PATCH.0`), and `launcher/build.mjs` embeds the same name and version in the helper.
- **Test signing:** Run "Release Launcher" manually (Actions tab, or `gh workflow run release-launcher.yml --ref <branch> -f signing_policy=test-signing`). Manual runs build and sign with SignPath's self-signed test certificate without publishing and upload the result as the `launcher-win` artifact.
- **Release signing:** Once SignPath has imported the production certificate, set the `SIGNPATH_SIGN_RELEASES` repository variable to `true`. Every `launcher-v*` tag then waits up to an hour for me to approve the signing request in SignPath before publishing. When unset, tag builds ship unsigned.

### The Rust launcher (`crates/lc-desktop`)

`crates/lc-desktop` is the launcher rewritten in Rust (the `librecorsa` program), with the Go launcher's paths and options so players keep their saves, mods and folders. It serves the static export on `http://127.0.0.1:47826` with cross-origin isolation, opens it in a Chromium browser's app window (Chrome, Edge, Brave or Chromium), and runs each page's simulation natively as the Physics V4 sidecar on `ws://127.0.0.1:47826/sim` (every car at 2 kHz, at most four pages at once). The page sends it the circuit's colliders as LCTG/LCTW in base64, or only the circuit id when they are over the socket's 32 MiB message limit. `crates/lc-input` drives the wheel natively (HID PID, DirectInput, Logitech, evdev): one force writer per device, which zeroes the force on stop and after 50 ms without a sample. The sidecar tells the page through `ffbStatus` when it drives the wheel natively, so the page's WebHID force feedback lets go and only one writer drives the wheel.

- **Build:** `LIBRECORSA_VERSION=<version> cargo build -p lc-desktop --release` stamps the version that `librecorsa --version` prints and the updater compares against; without it the build says `dev` and never updates itself.
- **CI:** `.github/workflows/release-desktop-v4.yml` runs on `desktop-v4-*` tags and by hand. It builds for macOS (arm64 and x64), Windows x64 and Linux x64, runs `cargo test -p lc-desktop` on the native legs, and uploads each binary as an artifact. It neither signs nor publishes yet.
- **Desktop integrations:** things the website can't do, each listed in the identity's `features` (`GET /__launcher`) only when this launcher has it, so the page shows nothing for them on the web or in the Go launcher:
  - **Player folders:** the game saves report screenshots, replay clips, ghost laps, setups and race results straight into `Documents/LibreCorsa/{Screenshots,Replays,Setups,Results}`. They go in the data folder when Documents can't be written. A notice shows where each file went, with "Show in folder". `POST /__launcher/save-file` never writes over a file, and only takes each folder's own file types. `Telemetry/` is there for the telemetry export.
  - **Discord Rich Presence:** shows the session, circuit, car, lap and place on the player's Discord profile, through Discord's local IPC with no SDK. It is on only in builds made with `LIBRECORSA_DISCORD_CLIENT_ID=<application id>`: `release-desktop-v4.yml` sets LibreCorsa's own application id for builds of librecorsa/librecorsa only, so a fork's build has presence off until it sets the id of a Discord application of its own. The application needs a `logo` art asset. The player can turn it off in Settings > Profile and data > Data. It never sends a name or an account. The player can also turn on a **Join race** button on their profile (off by default, in the same Settings card): while they host or drive in an online room with no password, not in streamer mode and not as a spectator or a broadcast feed, people who see their profile can open the room's invite link, `<site>/play?room=<code>`. The page sends lc-desktop the room's code only; lc-desktop checks it (three to six capital letters and digits) and builds the link itself from `LIBRECORSA_SITE_ORIGIN`, which `release-desktop-v4.yml` sets to `https://librecorsa.org` in builds of librecorsa/librecorsa only. A build without it, a fork's, shows no button. Discord shows profile buttons to other people only, so checking it needs a second Discord account.
  - **Archive drop:** a `.zip`, `.7z` or `.rar` dropped on the title menu opens Mods on it.
  - **Wheel notices:** a force feedback wheel plugged in or out, or held by another app, shows a notice, in the menus too. `GET /__launcher/wheel` takes `?after=<version>&wait=<s>` as a long poll.
  - **500 Hz force feedback** (`ffb-playout`, off by default): while the launcher drives the wheel natively, every 2 ms physics step's force reaches the wheel at its own 2 ms tick (`crates/lc-input/src/playout.rs`), rather than the newest sample of each page frame. The sidecar hands it every step of an advance, and the force relay a bridge packet's subframes. The newest sample arrives about one page frame later than before (16 ms at 60 fps). Off until a real-wheel A/B: Settings > Display > Desktop app > Force feedback, or `--ffb-playout` (`=false` too) for one run. `GET`/`POST /__launcher/ffb`; the choices are kept in `ffb.json` beside `window.json`.
  - **Match the car's steering rotation** (`wheel-range`, macOS and Linux, on by default): while a car is driven, a classic Logitech wheel (G25, G27, G29, G923 for PlayStation, Driving Force GT) the launcher drives natively is set to the car's steering lock where that is narrower than the player's rotation, and the player's rotation is put back whenever the launcher lets go of the wheel. The page reads the steering axis over the rotation set, so the steering ratio doesn't change (`src/lib/desktop/wheel-range.ts`). The page sends `POST /__launcher/wheel-range` as a drive loads and ends. On Linux it writes hid-lg4ff's `range` file in sysfs, which needs a udev rule that lets the player write it. Windows' DirectInput has no documented command for it, and Fanatec, Moza and Thrustmaster bases have none documented natively, so they are left as they are.
  - **Telemetry logs** (`telemetry`, on by default): every stint driven on the native sidecar is saved as a MoTeC i2 log, an `.ld` and `.ldx` pair named `YYYY-MM-DD HH-MM-SS Circuit - Car`, in `Documents/LibreCorsa/Telemetry`. A stint starts when the car moves off. It ends when the car has stood in the pit lane for 3 s, when the car or circuit changes, when the page leaves the drive or closes, or when the launcher quits (it writes the stint before it exits). A flashback cuts the log back to that moment, and a stint shorter than 10 s, or never above 10 km/h, isn't kept. After each advance the sidecar hands the HUD, the player car's pose and status and its force samples to a writer thread over a channel (`crates/lc-desktop/src/telemetry.rs`), so the simulation never waits for the disk. The driving channels are at 100 Hz: the mean of the frames in each 10 ms, a straight line across 10 ms with none, and the last value for gears and flags. Temperatures, pressures, wear and fuel are at 10 Hz, and the steering force at 500 Hz, every step. The channels have LibreCorsa's own names and units. Laps come from the sim's lap clock, and the `.ldx` marks the out lap and the in lap. The head has the car's, circuit's and session's names, and the player's display name only when they chose it; never an account id. The page says when a drive runs through `POST /__launcher/telemetry/drive` (`src/lib/desktop/telemetry-drive.ts`). The choice is made in Settings > Display > Desktop app > Telemetry logs, through `GET`/`POST /__launcher/telemetry`, and kept in `telemetry.json`. The file layout is in `crates/lc-desktop/src/motec.rs`. Opening the files in MoTeC i2 itself is still to be checked.
  - **One copy of the site's files, and Download all** (`keeps-files`): the launcher's mirror is the only copy kept. It answers the site's hosted files (cars, circuits, music) with `Cache-Control: no-store`, so the browser's own cache keeps none, and `public/sw.js`, told by `GET /__launcher`, leaves them alone and drops what it had kept before (the pages' shell, mods and saves stay). Settings > Display > Desktop app > Offline play downloads every car, circuit and the music at once. The page lists the files from the game's catalogues and the hosted manifests they point to (`src/lib/desktop/offline-files.ts`; nothing on the site lists them all, so a new kind of hosted file has to be added there). `POST /__launcher/offline` (`crates/lc-desktop/src/offline.rs`) checks what is missing and how big it is, downloads it four files at a time into `tmp/`, renames each into place once whole, and leaves 2 GB of the disk free. Cancel and a closed app lose only the unfinished files, and the next run skips what is current. The files are kept as served (sealed models stay sealed), in the player's data folder only. Circuits are the ones a computer loads (the KTX2 builds, with the 4K set where there is one), so the WebP fallbacks aren't fetched. "Remove downloaded content" keeps the pages, the export the app came with, mods and saves. All of this reaches players once the live site has these pages and this service worker, since the launcher shows the live site.
- **One LibreCorsa at a time:** starting `librecorsa` while it runs on the same port never starts a second server or window. The second start hands what it was opened with to the one running, which brings the game's window to the front, and then it ends with exit code 0. Each run writes a secret to `instance-<port>.json` in its config folder (`~/Library/Application Support/LibreCorsa`, `%LOCALAPPDATA%\LibreCorsa`, `~/.config/LibreCorsa`; readable by this user only), and `POST /__launcher/handover` takes only that secret, from outside a browser (no `Origin`, no `Sec-Fetch-*`), so only the same user's launcher on the same machine can hand over (`crates/lc-desktop/src/instance.rs`). A launcher still starting, or moving the data folder, holds the port before it answers: the second start waits up to two minutes for it, and starts itself if the port comes free. A file left by a run that crashed is ignored. With an older launcher running, which has no hand-over, the second start opens the game in the browser as before. On macOS the running launcher brings Chrome forward with `NSRunningApplication`; on Windows the second start does it (`SetForegroundWindow`; Windows lets only the program the player just started take the foreground). Bringing the window forward is still to be checked on a real desktop on both.
- **`librecorsa://` links** (`links`): `librecorsa://join/<code>` opens the launcher, or brings it forward, and joins that room as a `?room=` invite does. The code passes the same check as the Discord Join button's (three to six capital letters and digits). Any other link is ignored and logged (`crates/lc-desktop/src/links.rs`). A link that opens the launcher goes into the first window's address. A link handed to the one running reaches the page through `POST /__launcher/links`, a long poll, and the page decides what to do with it (`src/lib/desktop/join-link.ts`): on the title menu, out of any room, it joins at once where an invite would, else it opens the Multiplayer panel on the code. Driving, in a room or on the career screen it waits, and once the player is back on the title it only opens the panel. What registers the scheme:
  - **Windows:** the launcher itself, on every start, for this user only: `HKCU\Software\Classes\librecorsa` (`URL Protocol`, and `shell\open\command` = `"<librecorsa.exe>" -- "%1"`, so a link is never read as an option). It writes only what changed, and points at wherever the player last started it from. An installer can write the same keys; nothing needs admin rights.
  - **Linux:** the launcher itself, on every start: `org.librecorsa.LibreCorsa.desktop` in `$XDG_DATA_HOME/applications` (`Exec="<librecorsa>" -- %u`, `MimeType=x-scheme-handler/librecorsa;`), and `x-scheme-handler/librecorsa` set to it in `$XDG_CONFIG_HOME/mimeapps.list`, keeping every other line. The icon is `librecorsa.png` beside the program, when there is one. A Flatpak or a distribution package would ship the same entry instead.
  - **macOS:** nothing yet. macOS gives a link to an app as an Apple Event, not on the command line, so the launcher would need an AppKit event loop to receive it, and an app bundle whose `Info.plist` has `CFBundleURLTypes` (`CFBundleURLName` `org.librecorsa.desktop`, `CFBundleURLSchemes` `[librecorsa]`). The Rust launcher ships as a bare binary today (`release-desktop-v4.yml`), so both come with its bundle. The App Store app's `librecorsa://app` is its web view's own origin, not a system link, and the launcher ignores it.
  - Only a release registers: a `dev` build (no `LIBRECORSA_VERSION`), or one run from a clone, registers nothing.
  - **Open in the desktop app, later:** the site could offer `librecorsa://join/<code>` beside the `https://` invite where the desktop app is installed. The Discord Join button stays `https://`, because Discord buttons must be. A page can't tell whether a scheme is registered, so the link would sit beside the invite, never replace it.
- **File types:** none is registered. LibreCorsa has no file type of its own yet: setups, ghosts and results are `.json`, `.csv` or `.txt`, telemetry is MoTeC's `.ld`/`.ldx`, clips and screenshots are common video and image types, and mods are `.zip`, `.7z` or `.rar`, all of which belong to other programs.
- **Converting on Windows:** where a conversion meets Windows differently from macOS and Linux (`crates/lc-desktop/src/jobs/`, `toolchain.rs`, `archives.rs`). None of it has run on a Windows PC yet: `tests/jobs.rs`, which runs whole conversions, uses a shell script as the converter and is unix-only, so Windows CI covers the parts, not a conversion.
  - **A file another program has open** (a virus scanner on each new file, the game reading a model): Windows can refuse to rename or remove it, or any folder it is in. The launcher tries again for up to 3 seconds (`while_held`) when it writes `imports.json` or puts an installed car back after a stopped conversion. A copy it can't remove yet is left in `staging/` for the next conversion to clear, and doesn't stop that one.
  - **Read-only files:** the launcher writes its copies as new files, so a mod's read-only flags don't carry over. Rust removes read-only files on Windows 10 1607 and later on NTFS. On an older system, or FAT32, they stay behind.
  - **Paths over 260 characters:** the launcher's own reading and writing has no such limit. Python has it unless the player's Windows has long paths switched on, so a car whose folders are deep can unpack and then fail in the converter. The private folder's name is kept short for that.
  - **Stopping a conversion:** `taskkill /T /F` ends the converter and what it started. A program whose parent has already ended is missed; the Go launcher catches it with a Job Object.
  - **A file swapped while it is copied:** noticed by its kind, size and time, where macOS and Linux compare the file's own number.
  - **Names:** `CON`, `NUL.zip` and names that end in a dot or a space can't be files on Windows, so an item called that is refused or gets another folder name. A car is found in either case on every system.
  - **A full disk:** Windows has two codes for it (39 and 112), and both give the message about freeing space.
  - **Line ends:** `.gitattributes` keeps `crates/` and `launcher/` at LF in every checkout. The app takes some of its sentences from `launcher/imports.go` when it is built, and reads them with either line end.
- **SignPath migration:** the `launcher` artifact configuration signs a zip with two PE files (`LibreCorsa.exe` and `ffb/FfbHelper.exe`). The Rust launcher is a single PE, `librecorsa.exe`, with force feedback built in, so SignPath needs a configuration for that single file, with the same product name and version constraints, before the Windows build can be signed. Until it exists, `release-launcher.yml` stays as it is and `launcher-v*` releases keep shipping the Go launcher.

### The retired Electron app

Until November 2026, the desktop app was an Electron wrapper in `desktop/` (app ID `org.librecorsa.desktop`) that opened `https://librecorsa.org/play` and updated via `electron-updater` from `desktop-v*` releases. Its final version, `desktop-v0.2.3`, stops checking for updates and directs players to the new launcher; `desktop/` and `release-desktop.yml` were removed afterwards. LibreCorsa still recognises Electron in the user agent so existing installs keep opening the site and can sign in to accounts with a code.
