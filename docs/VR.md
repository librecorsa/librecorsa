# VR headsets

LibreCorsa supports virtual reality through **WebXR** (`immersive-vr`) directly in the browser. VR is marked **Experimental** in Settings: you sit in the cockpit with 6-DoF head tracking, in-cockpit HUD plates, and headset hand-controller support, while menus stay on the flat browser page outside the headset.

## Supported headsets and browsers

- **Standalone headsets:** **Meta Quest** (Quest 2, Quest 3, Quest 3S via Meta Quest Browser), **Pico** (Pico Browser), and **Wolvic**. LibreCorsa detects standalone headset browsers automatically (`OculusBrowser`, `Quest`, `PicoBrowser`, `Wolvic`, `Mobile VR`) and applies mobile-class GPU defaults. (Apple Vision Pro Safari reports itself as macOS rather than a standalone mobile-VR user agent.)
- **PCVR headsets:** **Chrome**, **Edge**, **Brave**, or **Chromium** on Windows or Linux connected to an active **OpenXR** runtime (such as **SteamVR**, **Meta Quest Link / Air Link**, **Virtual Desktop**, or **Pico Connect**). Browsers reach PC headsets through OpenXR only (there is no OpenVR path), so start the runtime and connect the headset *before* clicking **Enter VR**. With Virtual Desktop or Pico Connect, setting **SteamVR** as the active OpenXR runtime is the most reliable choice. If you start the runtime after opening LibreCorsa, **Enter VR** appears once the browser reports the headset (reload the page if it does not).
- **Secure context requirement:** Browsers expose WebXR (`navigator.xr`) only on HTTPS or loopback origins: `https://librecorsa.org` or `http://127.0.0.1` / `http://localhost` (including the [LibreCorsa desktop app](DOWNLOADS.md)). If your browser does not report an `immersive-vr` WebXR runtime, Settings displays `Requires WebXR headset`.
- **Hardware specs:** For standalone VR, **Meta Quest 2** or **Pico 4** is the practical minimum and **Meta Quest 3 / Quest 3S** is recommended. For PCVR, a **GTX 1660 / RTX 2060** class GPU is the minimum (Low/Medium with reduced render resolution) and an **RTX 3070 / RX 6800** class GPU or higher is recommended. See [System requirements](PERFORMANCE.md#system-requirements).

## Entering and leaving VR

1. Load your circuit and car on the flat page first (menus and setup screens stay outside the headset).
2. Click **Enter VR** from either **Settings > Display > Graphics > VR** (next to the **Experimental** badge) or the on-track pause menu. Because WebXR requires a user gesture, LibreCorsa only starts a headset session when you click **Enter VR**.
3. On entry, a **Getting the headset ready** panel appears while stereo shaders compile in the background (typically 1–2 seconds; longer on first PC launch). The cockpit appears once shaders are ready, and headset buttons stay inactive until then.

If the headset does not start, the pause menu says so: on a PC, check that SteamVR (or your headset's PC app) is running and the headset is connected, then click **Enter VR** again.

To leave VR at any time:

- Pause and press **B** on a headset hand controller or a connected standard gamepad (`B: leave VR`).
- Use your headset's system menu or home button to exit the browser's immersive session.

Taking the headset off, opening the headset's system overlay, or ending the VR session automatically pauses the car and returns you to the page's pause menu.

## Cockpit view, controls, and HUD

In VR, LibreCorsa locks the camera to the **cockpit** at the driver's eye point, disabling camera shake, G-force head bob, and exterior camera overrides to prevent motion sickness. The driver's helmet layer is hidden from your eye camera while still casting a shadow inside the cockpit.

### Recentering and seat position

- VR uses a seated (`local`) WebXR reference space. When a VR session starts or your headset triggers a system recentre, LibreCorsa places your view at the driver's eye point facing straight down the nose. Recentering aligns heading (yaw) only so the horizon stays level regardless of head tilt.
- While paused inside VR, press **Y** on a headset controller or connected gamepad (`Y: recentre the view`) to recentre at any time.
- Per-car cockpit seat offsets from **Adjust seat** (hold the camera key/button or press `Alt` + arrow keys on the flat page, or reset under **Settings > Display > Camera**) apply underneath the VR rig. Because **Adjust seat** is an HTML overlay on the flat page, opening it while in VR pauses the car and shows the in-headset paused panel until you resume (`A` or right trigger) or leave VR (`B`).

### In-cockpit HUD plates

The standard browser HUD is HTML and cannot render inside a WebXR stereo frame. Instead, LibreCorsa bolts unlit 3D HUD plates into the cockpit facing the driver's eye, updating up to 15 times per second when values change:

| Plate | Position | What it shows |
| :-- | :-- | :-- |
| **Left plate** | Left of the steering wheel | Active gear (highlighted amber when the pit or rolling-start speed limiter is active) and current speed in your chosen units |
| **Right plate** | Right of the steering wheel | Race position (in races), lap or run counter (or `Out lap`), live lap time, last lap, and best lap. Shows `"Hold B to pause"` for the first 10 seconds in VR. |
| **Start lights plate** | Above the nose | Standing-start red lights (`0`–`5`) or rolling-start countdown numbers |
| **Centre status plate** | Straight ahead (only when needed) | Shown when paused (`Paused` with `A or right trigger: drive on`, `Y: recentre the view`, `B: leave VR`) or when menus are open outside a drive (`The menus show outside the headset`, `B: leave VR`) |

### Driving controls and pausing in VR

- **Headset hand controllers:** Meta Quest Touch and other `xr-standard` WebXR hand controllers map automatically as a standard gamepad while driving:
  - **Left thumbstick:** Steer
  - **Right trigger / Left trigger:** Throttle / Brake
  - **Face buttons (`A`, `X`, `B`, `Y`):** Follow your configured gamepad button layout (by default, `A` shifts up and `X` shifts down)
  - **Thumbstick clicks:** `L3` / `R3`
  - **Right thumbstick flicks:** D-pad directions (for MFD navigation)
  - **Grip buttons:** Ignored to avoid accidental inputs while holding the controllers
- **Pausing with headset controllers:** Standalone headsets reserve their Menu button for the OS, so **hold B for 0.6 seconds** while driving to open the in-headset paused panel (a short tap of `B` still triggers your bound action).
- **Paused panel controls:** While paused in VR, headset controllers and connected gamepads (such as Xbox or DualSense pads on PCVR) use **A** or **right trigger** to resume, **Y** to recentre the view, and **B** to leave VR. **Menu / Pause** on a wheel or gamepad also toggles pause inside VR.
- **Steering wheels and pedals (PCVR):** Any wheel and pedal set working in Chrome or Edge works in PCVR with full WebHID force feedback (see [Controls, controllers, and wheels](CONTROLS.md)).

### Mirrors

The HTML top-centre virtual mirror and floating opponent nameplates are hidden in VR. The car's 3D wing mirrors and cockpit rear-view monitors remain active (driven by a single `256 × 128` cabin rear-view pass) as your rear view.

## Performance and graphics on VR headsets

### Standalone headset defaults

Standalone headset browsers report themselves like desktop Linux browsers despite running on mobile-class chips. LibreCorsa detects standalone VR user agents and applies its mobile-class graphics profile by default:

- **Quality:** `Medium`
- **Automatic quality:** `On` (steps down visual features on sustained frame drops; see [Performance and troubleshooting](PERFORMANCE.md#automatic-quality-scaling))
- **Sharpen:** `On` (applies on the flat page; bypassed inside VR stereo rendering)
- **Anti-aliasing:** Composer MSAA is off on the flat page, while the standalone headset's `xrCompatible` WebGL2 context requests hardware **4× MSAA** directly on the headset eye buffers so the tiled mobile GPU resolves it on chip
- **KTX2 circuit textures:** GPU-compressed **KTX2** (ETC2 / ASTC) circuit textures load automatically to stay within standalone headset memory limits
- **Lighter reflections:** Live car reflections render at `128 × 128` with a `300 m` clip distance (instead of `256 × 256` and `350 m` on desktop)

### Refresh rate, foveation, and render resolution

- **Standalone refresh rate and foveation:** On standalone headsets, LibreCorsa requests **72 Hz** when offered (keeping frame budgets steadier than 90 Hz) and sets **medium fixed foveation (`0.5`)**, keeping the centre sharper than WebXR's strongest default foveation while saving peripheral fill rate.
- **Render resolution:** Your **Render resolution** setting (**Settings > Display > Graphics**) sets the WebXR eye-buffer scale factor, clamped between `50%` and `100%`. Lowering **Render resolution** before clicking **Enter VR** is the most effective way to gain GPU headroom on demanding circuits.

### VR rendering pipeline

Because the post-processing composer cannot draw per-eye stereo passes in WebXR, VR frames render directly into the headset eye buffers with reversed depth projection and Three.js's `CustomToneMapping`, configured with the same **GT7 tone mapping** used by the post-processing chain (`src/lib/render/gt7-tone-mapping.ts`). The classic sky dome stands in for the volumetric physical sky in VR so sky brightness and colours match the tone-mapped output without a post-processing pass.

## Known limits and rough edges

- **Menus stay outside VR:** The title screen, circuit and car browsers, garage, settings, multiplayer lobby, and full pause menu are HTML overlays on the flat page and cannot be used inside the headset. Pick your circuit, car, graphics preset, and render resolution before entering VR, or press **B** while paused to leave VR and change settings.
- **No post-processing effects in VR:** Bloom, contrast-adaptive sharpening, and windscreen/visor raindrop overlays are skipped in VR because the post-processing composer is bypassed.
- **Single view only:** Entering VR turns off [Triple screens](SCREENS.md) and hides on-screen touch controls until you leave VR.
- **Frame-rate cap ignored:** The `30 fps` cap in Graphics settings does not apply in VR; the headset always drives its own refresh rate.
- **Cockpit camera only:** Chase, TV, and free cameras are disabled in VR for motion comfort, and the title-screen aerial flyover does not run while wearing a headset.
- **Lost GPU context:** If the browser loses its WebGL context while in VR, LibreCorsa exits the headset session automatically so you can see and act on the recovery prompt on the page.
- **Leave WebXR browser flags at Default:** LibreCorsa needs no `chrome://flags` changes. Experimental WebXR flags (WebXR/WebGPU binding, incubations, plane or mesh detection, forced runtimes) switch on unfinished browser code. On a PC, LibreCorsa draws the headset view through the long-standing `XRWebGLLayer` path rather than the newer WebXR Layers projection layer; standalone headset browsers keep projection layers.
