# Performance and troubleshooting

LibreCorsa runs directly in your browser, so frame pacing and visual quality depend on your hardware, browser, and graphics settings.

## System requirements

- **WebGL2 with hardware acceleration:** Required in every browser. If it is off, LibreCorsa shows `"3D graphics are off in your browser"`.
- **WebAssembly:** Required to unpack compressed car and circuit assets. Microsoft Edge's Enhanced Security mode can disable WebAssembly on unfamiliar sites; add `librecorsa.org` to its exceptions. If either WebGL2 or WebAssembly is missing, LibreCorsa displays a screen naming what is unavailable instead of failing to load.
- **Recommended browser:** **Chrome, Edge, or Brave** (Chromium) on desktop for parallel shader compilation (faster first loads), **WebHID** (direct browser wheel force feedback, DualSense adaptive triggers, haptics, lightbar, and gyro steering; see [Controls, controllers, and wheels](CONTROLS.md)), and **WebGPU** for the **Ultra** preset.
- **No installation required:** Play at `librecorsa.org`, or use the optional desktop and Android apps (see [Desktop and Android apps](DOWNLOADS.md)). The desktop app runs LibreCorsa inside Chrome, Edge, Brave, or Chromium, so that browser's GPU and background settings apply.
- **Mobile devices and standalone VR headsets:** Touch-primary phones, tablets, and standalone WebXR headsets default to **Medium** graphics with **Automatic quality** and **Sharpen** on, disable MSAA, cap car textures at `96 MB` per body, and load GPU-compressed KTX2 circuit textures to stay within mobile memory budgets.
- **Installing on mobile:** Adding the site to your home screen unlocks full-screen play. On iPhone and iPad, tap **Share > Add to Home Screen** (iOS isolates Home Screen storage from Safari, so saves are separate). The Android app requires Android 7 or later and Chrome.

### Desktop (browser and desktop app)

| Spec | Minimum (Low, 30 to 60 fps) | Recommended (High, 60+ fps at 1080p to 1440p) | Ultra, triple screens, or PCVR |
| :-- | :-- | :-- | :-- |
| **OS** | Windows 10/11 (64-bit), macOS 13+ (14.0+ for App Store build), Linux (64-bit) | Windows 10/11 (64-bit), macOS 14+, Linux (64-bit) | Windows 10/11 (64-bit) or macOS 14+ (Linux needs `--webgpu` opt-in in the desktop app for Ultra) |
| **Browser** | Any current browser with WebGL2 (hardware acceleration on) and WebAssembly | Chrome, Edge, or Brave | Chrome or Edge with core-profile WebGPU (Ultra runs on WebGL in Firefox; PCVR uses Chromium with OpenXR) |
| **CPU** | 4 logical cores (e.g. Intel Core i5 8th gen, AMD Ryzen 3 3000, Intel Mac); best with 3 to 5 AI cars | 6+ cores / 8+ threads (e.g. Core i5-12400, Ryzen 5 5600, Apple M1+); handles 11 AI, 24-car online grids, and 500 Hz FFB | 6 to 8+ modern cores (e.g. Core i5-13600K, Ryzen 5 7600, Apple M2 Pro+) |
| **GPU** | Hardware-accelerated WebGL2 GPU: Intel UHD 620 / Iris 5xx to 6xx, AMD Vega iGPU, or Qualcomm Adreno X1/8cx *(auto-starts on Low with gentle start)* | Dedicated GPU with BC1/BC3/BC7 (S3TC + BPTC) support: NVIDIA GTX 1650 / RTX 2060+, AMD RX 5500 XT / RX 6600+, Intel Arc A380+, or Apple M1 Pro / M2+ | Core-profile WebGPU GPU with `texture-compression-bc`: NVIDIA RTX 3060 / 4060+, AMD RX 6700 XT / 7600+, or Apple M2 Pro / M3 Pro / M4 |
| **VRAM** | 2 GB (shared or dedicated; 2K KTX2 textures, shadows off on Low) | 4 to 6 GB (4K KTX2 textures, 4× MSAA, 4096×2048 shadow atlas, live reflection probe) | 8 GB+ (4K KTX2, 4-cascade shadows, SSR, SSGI, OIT, TRAA/TAAU, GPU particles and rain glass, or three viewports) |
| **System RAM** | 8 GB | 16 GB | 16 GB+ |
| **Storage** | Browser: 500 MB to 1 GB cache<br>Desktop app: 500 MB free (~65 MB download + cached circuits) | 2 to 4 GB free (all cached circuits and cars total ~2 to 3 GB; add ~800 MB if using the built-in mod converter toolchain) | 4 GB+ free |
| **Suggested preset** | **Low** (or **Sharp Low**), Automatic quality **On**, optional `30 fps` cap | **High** at `100%` scale, Automatic quality **On** | **Ultra** (WebGPU) with TRAA/TAAU, or **High** for PCVR / triple screens (side screens at `75%` or `50%` if needed) |

On dual-GPU Windows laptops, Windows often assigns browsers to the integrated GPU by default. If frame rate stays low, assign Chrome or Edge to your dedicated GPU under **Windows Settings > System > Display > Graphics**. Software renderers (SwiftShader, Microsoft Basic Render Driver, llvmpipe) are not supported for normal play.

### Mobile and tablet

| Spec | Minimum (Low / Medium, 30 to 60 fps) | Recommended (Medium, sustained 60 fps) |
| :-- | :-- | :-- |
| **OS** | iOS / iPadOS 17.0+ (App Store app; Safari web works earlier with WebGL2 + WebAssembly)<br>Android 7.0+ (API 24) with current Chrome | iOS / iPadOS 17+ (Home Screen install or App Store app)<br>Android 12+ with current Chrome |
| **SoC / GPU** | WebGL2 with **ETC2 or ASTC** compressed textures: Apple A13 (iPhone 11 / iPad 9th gen) or Snapdragon 7xx / 855 class | Apple A15+ / M-series iPad (iPhone 13+, iPad Air/Pro M1+) or Snapdragon 8 Gen 1 / 8 Gen 2+ / Dimensity 9000+ |
| **Device RAM** | 4 GB *(iOS closes browser tabs past ~1 to 1.5 GB; close background apps on larger circuits)* | 6 to 8 GB+ |
| **Storage** | 500 MB to 1 GB free | 1 to 2 GB free |
| **Suggested settings** | **Low** or **Medium**, Automatic quality **On**, `30 fps` cap for longer races to limit heat | **Medium** (default), Automatic quality **On**, `60 fps` (or `30 fps` for endurance races) |

### VR headsets and console browsers

| Platform | Minimum | Recommended | Notes |
| :-- | :-- | :-- | :-- |
| **Standalone VR (WebXR)** | Meta Quest 2 (Meta Quest Browser) or Pico 4 (Pico Browser) | Meta Quest 3 / Quest 3S | Uses mobile-class defaults automatically: 72 Hz, 0.5 fixed foveation, 4× hardware MSAA on eye buffers, 128×128 reflection probe, and KTX2 textures (WebGL2 only). See [VR headsets](VR.md). |
| **PCVR (WebXR)** | OpenXR runtime + Chromium + GTX 1660 / RTX 2060 class (Low/Medium, reduced render resolution) | RTX 3070 / RX 6800 class or higher | Runs through OpenXR (`XRWebGLLayer`, no OpenVR path). |
| **Xbox console (Edge)** | Not currently supported | — | Xbox Edge currently exposes WebGL2 only through Microsoft's CPU software renderer (`Microsoft Basic Render Driver` / WARP) rather than the console's GPU, which is too slow for real-time 3D play. |

### Network and storage

- **Circuit and car downloads:** Most circuits are `18` to `55 MB` (up to `34 MB` sealed / `89 MB` raw for Las Vegas Strip Circuit). A `10+ Mbps` connection is recommended so first loads finish well inside the 25-second transfer stall timeout; assets cache locally after first load.
- **Online multiplayer:** Binary state packets are roughly `90 bytes` each at `60 Hz` peer-to-peer (up to 8 cars) or `20 Hz` server-relayed (9 to 24 cars), using well under `1 Mbps`. Stable latency and low packet loss matter more than peak bandwidth.
- **Local cache:** The browser service worker caps cached assets at `1 GB` or half of your site storage quota (whichever is smaller) and prunes assets unused for 45 days. The desktop app keeps cached files in its data folder (movable to another drive in Settings).

## Graphics settings

Configure visual quality under **Settings > Display > Graphics**.

| Quality preset | Features enabled |
| :-- | :-- |
| **Very Low** | Everything **Low** leaves out, and no screen effects either: the frame is drawn straight to the screen, anti-aliased by the canvas. No sharpening, radial blur or weather colour grade. With three screens it draws as **Low** |
| **Low** | No sun shadows, bloom, MSAA, or live car reflections; FXAA, simplified sky, reduced foliage density, lighter surface detail, 2K textures, lower internal resolution |
| **Medium** | Sun shadows, live car reflections, full atmospheric sky with clouds, FXAA, slightly reduced foliage, 2K textures, no bloom |
| **High** | All WebGL effects enabled, including bloom, 4× MSAA (desktop), soft sun shadows, ambient occlusion, and 4K desktop textures |
| **Ultra (desktop WebGPU)** | WebGPU renderer with TRAA/TAAU upscaling, 4-cascade shadows, clustered night lights, screen-space wet reflections, volumetric fog, GPU particles, GPU windscreen rain, and order-independent transparency |

On desktop browsers, **High** enables hardware MSAA anti-aliasing (and **Ultra** uses TRAA); on **Low**, **Medium**, phones, and tablets, FXAA runs instead.

- **Quality:** `Very Low`, `Low`, `Medium`, `High`, or `Ultra` on WebGPU-capable desktops (defaults to `High` on desktop, `Medium` on mobile and standalone VR, and drops to `Low` once on older Intel HD/UHD/Iris or Windows ARM GPUs). `Very Low` is never picked for you.
- **Sharp Low:** Available when **Quality** is set to `Low`. Renders Low effects at Medium internal resolution (`"Draws Low at Medium resolution"`).
- **Render resolution:** Scales internal rendering from `50%` to `150%` in `5%` increments (`100%` default), multiplied on top of the active preset.
- **Driver body:** Shows drivers' bodies and arms inside cars that have them (`Off` by default; helmets always render).
- **Sharpen:** Post-scaling edge and tarmac sharpening (`"Crisps edges and tarmac after scaling"`). Enabled by default on phones and tablets.
- **Frame rate:** `No limit`, `30 fps`, `60 fps`, `90 fps`, `120 fps`, or `Custom` (any whole number from 20 to 360; a number the screen's rate divides by looks steadiest). Caps rendering only: input polling, 500 Hz vehicle physics, multiplayer networking, and lap timing still run at full rate.
- **Automatic quality:** Trims visual load on sustained slowdowns (`"Steps down on sustained frame drops"`). On by default on both desktop and mobile (on desktop, steps back up once sustained headroom returns).
- **Lowest resolution:** Sets the floor for **Automatic quality** between `60%` and `100%` (`60%` default). Setting it to `100%` limits automatic scaling to visual effects only.

To restore your device's default graphics settings, use **Reset all settings** under **Settings > Profile and data > Data**.

## Automatic quality scaling

Phones and thin laptops often throttle after a few minutes as heat builds up. **Automatic quality** monitors frame times while driving and steps visual features down to keep frame pacing smooth.

- **Trigger behaviour:** Monitors frame times only while on track. Three consecutive slow seconds trigger one step down. It waits 20 seconds after entering the track for shader warm-up, and pauses briefly after menus, replays, pauses, or tab switches.
- **Desktop step-down order:** Render resolution to `85%`, then `70%` of your configured scale → slower mirrors → live car reflections → simpler distant cars → anti-aliasing and bloom → lighter shadows → shorter draw distance → **Sharp Low**. When frames are held by the CPU rather than the graphics card, the mirrors, reflections, distant cars, shadows and draw distance go first and the resolution steps are skipped, since fewer pixels would not help.
- **Mobile step-down order:** Slower mirrors → live car reflections → simpler distant cars → bloom (if on High) → lighter shadows → shorter draw distance → render resolution to `85%`, then `70%` → **Sharp Low** (prioritising image crispness for as long as possible).
- **Low:** Even at its lowest render resolution, Low can still step down the mirrors, distant cars and draw distance. The mirrors step is skipped when both the HUD mirror and **Mirrors** are off.
- **Hard floors:** Sun shadows never turn off completely, and resolution never drops below **Lowest resolution**.
- **HUD feedback:** Each reduction shows a `"Graphics scaled down"` notice (at most once per minute), and the **Automatic quality** row in Settings lists what has been lowered. If frame rate remains low after all steps while **Frame rate** is set to `Full`, the HUD prompts `"Low FPS · 30 fps cap available in Settings"`.
- **Session behaviour:** Automatic quality never steps back up mid-session and never overwrites your saved settings. Reloading the page restores your configured baseline; switching circuits within 10 minutes starts one step higher than where the previous session ended. Manually changing any graphics setting resets the scaler.
- **Zero simulation impact:** Physics accuracy, lap validity, and multiplayer behaviour are unaffected at every quality step.

## Asset caching and updates

- **On-demand downloads:** Circuits and cars download only when selected. The loading screen shows each file name and size, then `"Preparing the graphics for this graphics card"` with a readiness count, before opening the menu automatically.
- **Offline cache:** A service worker caches downloaded assets in your browser so repeat visits load without re-downloading.
- **Background freshness checks:** On a file's first request in a session, LibreCorsa checks the server for a newer copy, reusing the cached file if unchanged or updating it in place. Offline, or if the server does not respond within 6 seconds, it uses the cached copy.
- **Incremental game updates:** New releases keep cached circuits and cars intact and download only changed files.
- **Automatic cleanup:** Assets unused for 45 days or removed from the server are pruned automatically. Total cache size is capped at `1 GB` or half of the browser's storage quota for the site (whichever is smaller), evicting least-recently-used files first.
- **Clearing downloaded assets:** Clear site data for `librecorsa.org` in your browser's privacy settings. The in-game **Clear saved data** button leaves cached circuits and cars intact, whereas clearing browser site data removes everything including your driver key, so export your **Identity key** first.
- **In-session updates:** When a new build becomes available while the game is open, the title and pause menus display `"Update ready"` with a **Reload** button (prompting for confirmation if reloading would end an active race or room).

## Saved data

- **Stored per browser:** Settings, lap history, ghosts, and car setups live in your current browser's storage. Separate browsers (and an iOS Home Screen install) do not share saves.
- **Ghosts:** Export individual laps with **Save ghost file** on the lap summary card, or use **Export my best** and **Import ghost file** in the pause menu's **Lap times** tab (see [Exported lap files](TELEMETRY.md#exported-lap-files) for the `.json` format).
- **Driver identity key:** Signs your online leaderboard laps. Back it up or transfer it via **Settings > Profile and data > Data > Identity key** (**Save** / **Load**).
- **Reset all settings:** `"Restores default controls, assists, display and audio"` while preserving your driver profile, setups, and lap times.
- **Clear saved data:** `"Deletes local settings, driver key, laps, ghosts and setups"` and reloads the page.
- **Blocked storage:** If your browser blocks site storage (common in strict private-browsing modes), the game runs normally but cannot save settings or laps between sessions.

## Common problems

### Black or blank screen

A blank viewport usually means the browser lost its WebGL context (disconnected from the GPU). LibreCorsa reports the cause with one of these messages:

- **`"Your graphics driver stopped responding"`:** Click **Switch to Low and reload** or **Try again**. If you are already on Low, confirm hardware acceleration is enabled.
- **`"The graphics were reset"`:** Often occurs after backgrounding a tab or waking from sleep. Click **Try again**.
- **`"Your browser turned off 3D graphics for this page"`:** Click **Reload page**, or restart your browser if the screen stays blank.
- **`"3D graphics are off in your browser"`:** Enable hardware acceleration in your browser's system settings and reload.

After a visible GPU driver reset, LibreCorsa enters gentle-start mode for two weeks, using a simpler sky and compiling only visible shaders at startup. Software renderers and older Intel HD / UHD GPUs always use this mode. If you closed the tab on the GPU reset dialog, the next launch drops to **Low** once with the notice `"Graphics set to Low after GPU reset."`

On first launch with an older Intel HD / UHD / Iris chip (or with hardware acceleration off), LibreCorsa sets **Quality** to **Low** and enables **Automatic quality** once per device, unless you have already changed the preset. Choosing High or Ultra on those chips shows a note under **Quality** recommending a suitable preset. When hardware acceleration is off (CPU rendering), a notice on the title and loading screens explains how to turn it on; in Firefox and Safari, a one-time notice recommends Chrome or Edge for best performance and load times.

If you see `"The simulator stopped"`, update your browser or GPU driver, check that hardware acceleration is enabled, and click **Restart simulator**.

### Low frame rate or stutter

- Drop **Quality** or lower **Render resolution**.
- Enable the `30 fps` **Frame rate** cap for consistent pacing.
- On desktop, turn on **Automatic quality** (off by default on desktop).
- Brief hitches during the first few seconds on a new circuit come from shader and texture warm-up; lowering resolution will not remove first-load compilation.
- If performance issues persist, capture a [Performance report](#performance-report) and attach it to a bug report.

### Phone overheating

- Keep **Automatic quality** on to manage thermal throttling.
- Switch **Frame rate** to `30 fps` for longer sessions.

### Loading bar stalls

- The status line beneath the progress bar shows the active file name and megabytes downloaded.
- `"Preparing the graphics for this graphics card"` is the browser compiling shaders for your GPU. It takes longest on a first visit (and after a browser or driver update); the browser caches the compiled shaders, so later visits are quicker.
- If a file transfer stalls for 25 seconds, LibreCorsa aborts that asset and displays `"Some assets failed to load. Using fallback geometry."` Reload the page to retry. Shader compilation has a longer timeout than file downloads.
- If switching to another circuit fails from the menu, you stay on your current circuit (`"Track load failed. Staying on ..."`).

### No audio

- Browsers block audio until the first user input. Because the loading screen opens the menu automatically, if you have not clicked, tapped, or pressed a key yet, the menu shows `"Sound starts with your first key press, click, tap or controller button."` and audio starts on that input.
- Check **Mute** (default `M`) and **Master volume** under **Settings > Audio**. Mute persists across visits.
- On-track music and the voice spotter are off by default; enable either under **Settings > Audio**.

### Controller or wheel not detected

See the troubleshooting section in [Controls, controllers, and wheels](CONTROLS.md).

## Performance report

To record detailed frame-timing telemetry for a bug report:

1. Open [librecorsa.org/play?perf=1](https://librecorsa.org/play?perf=1) and drive normally.
2. Open the pause menu's **Quick settings** tab and use **Copy** or **Save file** on the **Performance report** card (works on desktop and mobile).

The report logs an entry every 10 seconds (FPS, frame times, frames over 50 ms, JavaScript/simulation work share, Chrome memory usage, canvas resolution, and active automatic quality step), along with every step-down event and a second-by-second breakdown of the first 30 seconds on track.

## Measuring load time

With `?perf=1` the game also records the way onto the track: how long it takes from opening the page (or picking another circuit) to the first frame on track, each loading stage, and every frame over 50 ms on the way, with the stage it fell in and, in Chrome, Edge and Brave, the scripts that held it. Firefox and Safari have no long-frame API, so there the report lists gaps over 50 ms between frames instead (`"longTaskSource": "frame-gaps"`, no blocking time or scripts).

Measure on [librecorsa.org](https://librecorsa.org/play) or another deployed build, on the machine and browser you want numbers for. The dev server (`npm run dev`) gives misleading numbers: its code is unminified and React's development mode builds the session twice (the report then says `"sessionsBuilt": 2`).

In every scenario, press **Hot lap** as soon as the title menu appears, then drive for at least 30 seconds without pausing before you copy. The report covers the first 30 seconds on track, and a pause menu opened inside them counts as driving time.

**(a) Cold load to driving**

1. Open `https://librecorsa.org/play` and finish the first-run setup if it appears, so this run goes from Drive straight to the track.
2. In that tab, press `F12`. Under **Application > Storage**, untick **Local and session storage** and **IndexedDB** (your settings, laps and ghosts), leave the rest ticked, and click **Clear site data**. In the **Network** panel, tick **Disable cache**. Keep DevTools open for this run.
3. In the same tab, go to `https://librecorsa.org/play?perf=1&scenario=cold`, press **Hot lap**, and drive for 30 seconds.
4. Press `Esc`. On the pause menu's **Quick settings** tab, press **Copy load report** on the **Performance report** card and paste the result as it is.

This run downloads everything again, but the browser may still keep compiled shaders from earlier visits, so it can be quicker than a new player's first visit. Scenario (b) starts with nothing kept.

**(b) First run through the setup wizard**

1. Open a Chrome Guest window (profile menu > **Guest**): its storage and caches start empty, as a new player's do. Clearing all site data works too, but it deletes your settings, laps and driver key, so save your **Identity key** first.
2. Go to `https://librecorsa.org/play?perf=1&scenario=wizard`, press **Hot lap**, go through the setup steps at your usual pace, finish, choose **Skip** where the guided lap is offered, and drive for 30 seconds.
3. Copy the load report as in (a).

**(c) Circuit switch from a running session**

1. In a normal window, open `https://librecorsa.org/play?perf=1&scenario=switch`, press **Hot lap**, and drive for at least 30 seconds.
2. Press `Esc`, choose **Main menu**, open **Circuit** and pick a circuit this browser hasn't loaded before (or one it has, for a warm switch; say which). Press **Hot lap** as soon as the title menu is back and drive for 30 seconds.
3. Copy the load report as in (a). It covers the switch only (`"startedBy": "circuit pick"`).

From the DevTools console, `__lcCopyLoadReport()` copies the same report. Chrome refuses the clipboard from the console when the page isn't focused; `copy(__lcCopyLoadReport())` copies it there. Once the 30 seconds on track are in, `window.__lcStartupReport` holds the whole report too. A Performance panel recording shows each stage and milestone in its **Timings** track, named `lc · ...`.

Where the numbers are in the copied JSON (all times in ms, counted from the page's start or the circuit pick):

| Field | What it holds |
| :-- | :-- |
| `timeToDriveMs` | Drive pressed (or, after the setup wizard, its last step and the guided lap's offer) to the first frame on track drawn. `drivePressToDriveMs` includes the time spent in the wizard; `bootToDriveMs` counts from the page's start or the circuit pick. |
| `milestones` | When each happened: `simulatorMounted`, `loadingScreen1Shown` / `Hidden`, `titleShown`, `wizardShown`, `driveClicked`, `driveWaitsForCircuit` (Drive came before the circuit was ready, so a second loading screen showed), `wizardFinished`, `loadingScreen2Shown` / `Hidden`, `firstDrivingFrame`, `firstDrivingFrameShown`. `loadingScreens` lists each loading screen and how long it stayed up. |
| `stages` | Each loading stage, when it began, how long until the next one began (time idling in the menus included), and the shader programs linked in it. `circuit ...` stages are the circuit's own work once downloaded; `menus: ...` and `title: ...` are the warm-ups behind the menus. `circuit: road fitted to the ground (not baked)` and `circuit: road seams filled (not baked)` appear only when those run at load. |
| `tasksOver50ms` | Count, total, worst and blocking time of the long frames, split into `loading` (before the game shows, or under a loading screen), `menus` (title, showroom, setup wizard) and `driving` (the first 30 seconds on track). |
| `longestTasks` | The 15 longest frames: when, how long, their bucket, the stage they began in (and any they ran into), and the scripts that took most of them. |
| `rows`, `compiled`, `driving` | The second-by-second figures for the first 30 seconds on track, as in the performance report; `driving` sums them: frames over 50 ms, the worst frame, and `lateCompiledPrograms` (shaders the warm-up missed). |
| `complete` | `false` when copied before the 30 seconds on track were in. |

## URL parameters

Append query parameters to `https://librecorsa.org/play` (or `http://localhost:3000/play`) to open a specific car, circuit, or diagnostic mode. Legacy `/` links with game parameters redirect to `/play` with parameters preserved.

| Parameter | Values / example | Effect |
| :-- | :-- | :-- |
| `car` | `?car=amg-gt3` | Loads directly into the specified car ID |
| `track` | `?track=rwanda_official` | Loads directly onto the specified circuit ID (also opens `"unlisted": true` circuits) |
| `room` | `?room=ABCDEF` | Joins a private multiplayer room code automatically once loaded |
| `lang` | `?lang=tr`, `?lang=en-XA` | Overrides UI language (`en-XA` enables bracketed pseudo-localisation for translation checks) |
| `perf` | `?perf=1` | Enables the 10-second session **Performance report** recorder and the load report in Pause > Quick settings (see [Measuring load time](#measuring-load-time)) |
| `scenario` | `?perf=1&scenario=cold` | Labels the load report (letters, digits, spaces, `_`, `.` and `-`, up to 40 characters) |
| `earlycircuit` | `?earlycircuit=0` | The circuit's download waits for the car to be set up, as before; by default (menus first, a browser that takes fetch priority, not a phone or Xbox) it starts at low priority once the car's bytes are in. To compare the two orders in the load report |
| `mods` | `?mods=off` | Safe mode (desktop app and dev server): lists installed mod packages in the Mods panel without loading their content |
| `colliders` | `?colliders=1` | Renders physics collider surfaces overlaid on the 3D circuit |
| `profile` | `?profile` | Enables the on-screen render profiler overlay |
| `sim` | `?sim=wasm-st` / `wasm-mt` / `sidecar` | Picks how the physics runs: its single-thread build, its threaded build, or the desktop app's own process. Without it the page picks |
| `f1physics` | `?f1physics=lc26` / `f12026-car` | Selects which open-wheel physics model drives ported F1 cars |
| `sky` | `?sky=classic` | Disables the volumetric physical sky and uses the classic skybox |
| `depth` | `?depth=standard` | Disables reversed depth buffer rendering (useful for isolating WebGL depth bugs) |
| `ktx2` | `?ktx2=off` / `on` / `etc` / `astc` | Overrides GPU-compressed KTX2 circuit textures (auto-enabled on phones/tablets; `off` forces WebP) |
| `cloudseed` | `?cloudseed=42` | Seeds volumetric cloud generation deterministically and logs cloud recipes |
| `tyres` | `?tyres=<brand>` | Overrides GT sidewall tyre branding for visual testing |

## Reporting a bug

- **In-game feedback:** Open **Feedback** from the title menu or the pause menu's **Feedback** tab, choose **Bug**, and fill in **"What happened?"** and **"How to make it happen"**.
- **Attached diagnostics:** The **Included details** list previews everything appended to the public issue (circuit, car, input device, graphics settings, browser, GPU, build version, recent FPS, and error log). Click any unlocked item to omit it; locked fields are always included.
- **Submitting:** Clicking submit opens a pre-filled GitHub issue in a new tab (requires a free GitHub account; click **Create** on GitHub to post it). If the panel captured a screenshot, copy or save it and drag it into the issue description.
- **Directly on GitHub:** Open a **Bug report** at [github.com/librecorsa/librecorsa/issues/new/choose](https://github.com/librecorsa/librecorsa/issues/new/choose). Include your OS and browser, graphics preset and render resolution, and any red errors from the browser console (`F12`).
- **What helps most:** Concrete reproduction steps (even rough ones), the circuit and car involved, and a performance report if you are reporting stutter or low FPS.
