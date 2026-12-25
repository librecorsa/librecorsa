# LibreCorsa for iPhone, iPad and Mac (App Store)

One Xcode target, `LibreCorsa`, builds the iOS/iPadOS app and the Mac App Store app. Both run the game's **App Store
build** (`npm run apple:web`) in a web view. That build is bundled in the app, so it works offline from the first
launch. The desktop launcher (`launcher/`) stays the download for the website: it updates itself, downloads the
converter's toolchain and opens Chrome, and none of those are allowed in the Mac App Store.

```
apple/
  LibreCorsa.xcodeproj      the project (one multiplatform target: iphoneos, iphonesimulator, macosx)
  LibreCorsa/               Swift sources and assets (a synchronised folder: new files join the target)
    LibreCorsaApp.swift     the app: one window, idle timer off while in front, audio session
    GameWebView.swift       the web view: links out, dialogs, file pickers, downloads, motion permission
    GameServer.swift        librecorsa://app: the bundled game, the hosted-file mirror, /api to the site
    DebugBridge.swift       debug builds only: page console in the system log, timed snapshots
  Config/                   Info.plist keys, the Mac sandbox entitlements, the xcconfig, ExportOptions.plist
  build-web.mjs             npm run apple:web: the App Store build into apple/build/web (gitignored)
  store-content.json        the site, the socket address, hosted content cleared for the stores, paths never fetched
  scripts/                  bundle-web.sh (Xcode's "Bundle the game" phase), make-icons.swift and the icon SVGs
```

## How the app serves the game

`GameServer` answers every request from the web view at `librecorsa://app/`. WebKit treats a scheme the app handles as
a secure context, so WebGL, the Gamepad API, storage and WebSockets all work there. GameServer serves three things:

- **The bundled build** (`web/` in the app), as Cloudflare serves the export: the file itself, else `<path>.html`, else
  `<path>/index.html`. It supports byte ranges.
- **Hosted files the bundle lacks**, fetched from the site and kept in Caches. It asks the site once per path per run
  (ETag / Last-Modified), serves the kept copy when offline, and drops the copy when the site answers 404. It never
  fetches a page, a script or a mod. It never fetches a car or circuit outside the store build's own list, nor a path
  in `deny`.
- **`/api`**, passed on to the site's `/api` with the site's Origin, as the launcher does (`launcher/apiproxy.go`). A
  scheme handler can't carry a WebSocket, so the store build opens its sockets on the site itself
  (`NEXT_PUBLIC_ONLINE_SOCKET_BASE`, `src/lib/net/online-config.ts`). The API accepts the app's origin
  (`APP_ORIGINS` in `cloudflare/api/index.ts`). **Rooms and online races need that API change deployed.** Boards, the
  live count and laps work without it.

Links leave the app: an `http(s)` link opens in the browser. A page of the game's own that opens in a new tab (the
privacy policy) opens on librecorsa.org.

## What the App Store build changes in the game

`NEXT_PUBLIC_STORE_BUILD=apple` sets `APPLE_APP` (`src/lib/store-mode.ts`). That makes `isStoreBuild()` true from the
first byte, so every gate the Android app already has applies: no donation or modder payment links, and no GT tyre
brand logos. On top of those, `APPLE_APP` itself:

- turns accounts off: Discord and Google sign-in would need Sign in with Apple beside them (guideline 4.8), and OAuth
  doesn't run inside a web view;
- counts the app as installed, so there is no "Add to Home Screen" prompt;
- hides the Download tab, the `/download` list and the press links (guideline 2.3.10);
- registers no service worker (the app keeps the files itself);
- names the app in reports as "App Store app <version>".

Mods stay off because the origin isn't localhost (`modsAvailable()`). The credits list only the cars the build lists,
and payment links come out of them in every store build.

## Content: what the app may carry

The app lists the repository's own content, the LC25 prototype, and the project's own hosted content named in
`store-content.json`: the LC26 prototype and both RISE Motordrome layouts, fetched from the site like any listed hosted
content (the LC26's files sit in `cars/f12026/`, which `build-web.mjs` lets through with it). Everything else on
librecorsa.org is used with its authors' permission for the website, or carries non-commercial terms, or has
third-party trademarks and liveries, or has no redistribution licence at all (see `CREDITS.md`). Naming hosted content
lists only those cars and circuits: the hosted sounds and tyre art beyond their own files (another modder's engine
sound, the Pirelli sidewalls) stay off (`HOSTED_CONTENT` in `src/lib/hosted-content.ts`). A hosted car or circuit goes in `store-content.json` ("hosted": `["lc-lmdh", "okayama"]`) only when
both of these hold:

1. its authors have agreed, in writing, to it being in the App Store apps (the stores are a distribution of their own);
2. it shows no third-party trademark, livery or logo (guideline 5.2.1).

Listed hosted content isn't bundled: the app fetches it from the site and keeps it (the mirror refuses everything
else). `deny` lists paths the app never fetches, even when a page asks for one.

## Building on this Mac

The sim is Rust, built to WASM once before the export (`public/wasm/` isn't in git; `scripts/build-wasm.sh` names what
it needs). `apple:web` stops without it.

```sh
bash scripts/build-wasm.sh                      # the sim's WASM, into public/wasm/
npm run apple:web                               # the App Store build into apple/build/web (a full next build)
echo 'DEVELOPMENT_TEAM = ABCDE12345' > apple/Config/Local.xcconfig   # your team ID, for signing (gitignored)
open apple/LibreCorsa.xcodeproj                 # Run on an iPad or iPhone simulator, or on "My Mac"
```

From the command line, without signing:

```sh
xcodebuild -project apple/LibreCorsa.xcodeproj -scheme LibreCorsa -destination 'generic/platform=iOS Simulator' build
xcodebuild -project apple/LibreCorsa.xcodeproj -scheme LibreCorsa -destination 'platform=macOS' \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO build
```

Debug builds write the page's console errors and warnings to the system log (`[LibreCorsa page] …`; Xcode's console,
or `log stream --predicate 'process == "LibreCorsa"'`). `LIBRECORSA_SNAPSHOT=<file.png>` writes a snapshot of the web
view after `LIBRECORSA_SNAPSHOT_AFTER` seconds (default 20). The Mac app is sandboxed, so the file must be in its
container (`~/Library/Containers/org.librecorsa.app/Data/tmp/`). `LIBRECORSA_START_PATH=/` opens another page.

`swift scripts/make-icons.swift` (from `apple/`) renders the icons from `scripts/icon-ios.svg` and
`scripts/icon-macos.svg`.

## Releasing (App Store Connect)

### Once

1. **Apple Developer Program**: the paid membership ($99 a year). The Account Holder accepts the latest agreements in
   App Store Connect > Business. A free app needs no paid-apps agreement or banking.
2. **The App ID**: developer.apple.com > Certificates, Identifiers & Profiles > Identifiers > +, App IDs, App, Bundle ID
   **`org.librecorsa.app`** (explicit), description "LibreCorsa". It needs no capabilities.
3. **The app record**: App Store Connect > Apps > + > New App. Select **iOS and macOS** (one record, Universal Purchase),
   name LibreCorsa, primary language, bundle ID `org.librecorsa.app`, SKU `librecorsa`.
4. **The API key**: CI uses the App Store Connect team key the notarisation already uses (`APPLE_TEAM_ID`,
   `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`; `launcher/README.md`). Give it the **App Manager**
   role (Users and Access > Integrations > Team Keys; or make a new key with it and replace the three key secrets).
   Xcode's cloud-managed distribution signing needs App Manager or Admin; Developer is enough for notarising only.
5. **A manual run**: Actions > Release Apple > Run workflow, without "upload". Both archive jobs should sign and export.
   Then run it again with "upload" ticked, or push a tag:

```sh
git tag apple-v1.0.0 && git push origin apple-v1.0.0
```

A tag archives both platforms, signs them and uploads them. They show up in TestFlight after Apple's processing (10–30
minutes). The build number is the workflow's run number, so every upload has a new one.

### Each release, in App Store Connect

- **TestFlight**: install the build on a real iPhone, iPad and Mac before submitting. Test a pad, touch and tilt, and
  sound with the silent switch on.
- **The version page** (iOS and macOS each): screenshots (6.9" iPhone, 13" iPad, Mac 2880×1800 or 1440×900), a
  description, keywords, a support URL (https://librecorsa.org/docs) and a privacy policy URL
  (https://librecorsa.org/privacy). Category: Games > Racing (secondary: Simulation).
- **App Privacy**: no tracking. Data not linked to the player: the driver name and lap times posted to the public boards
  ("Gameplay Content"), the anonymous usage counter ("Product Interaction"), crash and report details sent with a
  driver report ("Other Diagnostic Data"). Check these against what the API actually stores before answering.
- **Age rating**: no violence, no gambling. Unrestricted web access "No" (links open in Safari). User-generated content
  "Yes": driver names are seen by other players.
- **Review notes**: say it's a free, open-source driving simulator (AGPL-3.0, the source on GitHub), built in web
  technologies and bundled in the app so it plays offline. Online boards and rooms use librecorsa.org. Controllers,
  touch and tilt are supported, and no account is needed.
- **Export compliance**: answered in the build (`ITSAppUsesNonExemptEncryption` = NO: HTTPS and WebRTC through the
  system only).

## What App Review may still ask about

- **4.2 minimum functionality**: a game in a web view passes when it is a whole game that runs offline, as this one is.
  Game Center (leaderboards for the time trials) and haptics through `GCController` would strengthen it.
- **1.2 user-generated content**: driver names are the only content players see from each other. The server filters
  them (`src/lib/net/name-filter.ts`), and drivers can be reported. Peer names in private rooms aren't filtered, and
  there is no way to block a player. Either may be asked for.
- **5.2.1 intellectual property**: real circuit names (RISE Motordrome is the project's own), and the LC25's lineage
  in the credits. Keep the hosted list as strict as above.
- **Licence**: the code is AGPL-3.0-or-later. The App Store's usage rules add restrictions the AGPL forbids
  licensees to add, which only a copyright holder can waive. Code from other contributors under the AGPL needs
  their permission for the stores (code contributed under MIT before 15 November 2026 is fine). `git shortlog -sne`
  lists them.
- **Wheels**: the Gamepad API reads a wheel as a pad on iPad and Mac. WebKit has no WebHID, so there is no force
  feedback in the app.
