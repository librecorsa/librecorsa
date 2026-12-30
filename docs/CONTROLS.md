# Controls, controllers, and wheels

LibreCorsa supports keyboards, gamepads, touch screens, and racing wheels with pedals in the browser. Control settings are saved locally in your browser.

## Navigating Settings

Open **Settings** from the title menu or the pause menu (`Esc`, or `Menu` / `Options` on a controller).

- **Where input settings are:** **Controls** has the tabs **Device**, **Keyboard**, **Controller**, and **Touch**, plus **Phone Link** on Windows. **Wheel & FFB** has wheel calibration, pedals, and force feedback. Driving assists live under **Driving**.
- **Active device:** Choose your driving device under **Controls > Device**. Viewing another input tab does not switch your active device.
- **Connected devices:** Lists every controller and wheel visible to the browser. If yours is missing, press any button on it to wake it.
- **Run setup:** Under **Controls > Device**, replays the first-launch wizard (device selection, calibration, assists, HUD layout, and driver profile).
- **Search:** Press `Y` (keyboard), `Y` / `△` (controller), or the magnifier at the top of Settings, and type part of a setting's name to jump to it.
- **Resetting values:** Every settings card has a **Reset** button (with confirmation). To reset a single highlighted row, press `Delete` on keyboard or `X` / `□` on a controller.

![Settings > Controls > Device, with the Active device cards for Keyboard, Controller and Wheel, the Connected devices list and the Run setup button](media/controls/device.png)

## Keyboard

Default bindings follow physical key position, so an AZERTY keyboard automatically displays `Z` where the table below lists `W`. The table is the default **WASD** layout, with the MFD on the arrow keys; the **Arrows** layout swaps the two (see [Key layouts](#key-layouts)).

| Action | Default keys |
| :-- | :-- |
| Throttle, brake | `W`, `S` |
| Steer left, steer right | `A`, `D` |
| Gear up, gear down, neutral | `E`, `Q`, `N` |
| Boost (hold), boost (latch) | `Space` or either `Shift`, `B` |
| Overtake Mode (2026 race toggle) | `Z` |
| Active aero X / Z | `X` |
| Half throttle, half brake (hold) | `F`, `G` |
| Clutch (hold) | Unbound by default |
| Handbrake (hold) | `Tab` |
| Camera (hold: seat & camera), free camera, trackside TV camera | `C`, `F7`, `F8` |
| Racing line, autopilot, mouse steering | `R`, `P`, `V` |
| Restart, restart lap (flying start), instant replay (`F` inside offline replay: Flashback) | `Backspace`, `L`, `T` |
| Back on the road (free roam) | `4` |
| Headlights on / off, flash headlights (hold) | `U`, `Y` |
| Pit speed limiter | `\` |
| Show / hide HUD, open / close lap board | `H`, `J` |
| Open / close MFD, next MFD tab (Car, Pit, Info) | `O`, `Enter` or `I` |
| MFD: pick a row (up, down), change it (left, right); on Info, left and right switch the sheet | `↑` `↓`, `←` `→` |
| Mute, next music track | `M`, `K` |
| Pause menu | `Esc` |

### Key layouts

The **Key layout** row at the top of **Controls > Keyboard** (and in first-run setup) switches every key binding at once, keeping the MFD under the hand that isn't steering:

| Action | WASD (default) | Arrows |
| :-- | :-- | :-- |
| Throttle, brake | `W`, `S` | `↑`, `↓` |
| Steer left, steer right | `A`, `D` | `←`, `→` |
| MFD up, down, left, right | `↑`, `↓`, `←`, `→` | `W`, `S`, `A`, `D` |
| Next MFD tab | `Enter` or `I` | `R` |
| Open / close MFD | `O` | `3` |
| Racing line | `R` | `I` |

Every other key is the same in both layouts: gears on `E` / `Q`, half throttle and half brake on `F` / `G`, boost on `Space` or either `Shift`, active aero on `X`, Overtake Mode on `Z`, and the handbrake on `Tab`. A layout replaces any keys you set yourself, so the game asks first when you have some; the row reads **Custom layout** until you pick a layout again. **Reset** on the card returns to **WASD**.

If you played before the layouts existed, your keys stay as they were (both `W A S D` and the arrows drive, and the MFD sits on `-` `=` `,` `.`) and the row reads **Custom layout** until you pick one. On those keys the MFD reads the characters typed, so they work wherever your keyboard layout prints them, and `.` still tears off a visor strip too. The MFD's key hints on the HUD always show your keys.

### Customizing keyboard driving

- **Rebinding keys:** Open **Controls > Keyboard**, select a slot, and press the key you want. Most actions have two slots; assigning a key already in use swaps the two bindings. Press `Esc` to cancel, or wait 6 seconds for key capture to time out.
- **Reserved keys:** `Esc` always opens the pause menu, and `/` opens the boost chat command. Neither can be rebound.
- **Pedal and steering feel:** Throttle and brake inputs ramp smoothly like pedals, and steering keys turn the front wheels only as far as the front tyres can grip rather than snapping to full lock. Tune **Throttle rise**, **Brake rise**, **Steering smoothing**, **Steering return**, **Half throttle**, and **Half brake** under **Keyboard feel**.
- **Mouse steering:** Press `V` or enable it in the **Mouse** card to steer with horizontal cursor position. **Steering travel** sets how far from the middle full lock is (default 65% of half the screen width). The faster the car goes, the finer the first half of the travel: a cursor a little over halfway out holds the car at its cornering limit at any speed, and the rest is there to catch a slide.
- **Mouse pedals:** With mouse steering on, **Mouse pedals** in the same card chooses how you control throttle and brake: **Off** (keyboard keys), **Mouse height**, or **Buttons**. `V` toggles steering and mouse pedals together. Keyboard throttle and brake remain active alongside them, with whichever input is pressed further taking precedence.
  - **Mouse height:** The horizontal centre of the screen is neutral; move the cursor up for throttle and down for brake, proportional to distance.
  - **Buttons:** Left-click for throttle and right-click for brake, ramping with the same **Throttle rise**, **Brake rise**, and pedal help as the keys. Clicks register only on the track view (not on HUD buttons), and the right-click menu stays suppressed while driving.
  - **Tuning (Mouse height):** **Pedal travel** sets the distance from centre to full pedal (default 70% of half screen height), **Centre dead zone** sets the neutral band around the middle (default 8% of travel), and **Invert pedals** swaps the axes (down for throttle, up for brake).
  - **Releasing:** Pedals release whenever you pause, open the seat panel, switch windows or tabs, resize the window, or move the cursor off the page. After a pause or window switch, mouse height stays disengaged until you return the cursor to the centre line (prompted on the HUD), so clicking **Resume** near the top never floors the throttle. Because mouse steering does not use pointer lock, play in fullscreen if the cursor drifts out of a windowed browser. Held mouse buttons release at the same triggers and re-engage on a fresh press.
- **Mouse buttons shift:** When mouse steering is on and **Mouse pedals** is not set to **Buttons**, enable this to shift down with left-click and up with right-click.
- **MFD keys:** The MFD's four directions, its next-tab key, and open / close are bindings like any other (**MFD up**, **MFD down**, **MFD left**, **MFD right**, **Next MFD page**, **Open / close MFD**).
- **Fixed keys:** Lists reserved built-in shortcuts, such as `Alt` + arrow keys to adjust cockpit seating.

![Controls > Keyboard, with the Key bindings card: two key slots for most actions, such as W and Up for Throttle, and an Add button on each empty slot](media/controls/keyboard.png)

## Controller

Xbox and PlayStation controllers work out of the box through the browser's Gamepad API. The default preset is **GT style**:

| Action | Xbox | PlayStation |
| :-- | :-- | :-- |
| Steer | Left stick | Left stick |
| Look around (cockpit, shoulder and dash views) | Right stick | Right stick |
| Throttle, brake | `RT`, `LT` | `R2`, `L2` |
| Gear up, gear down | `A`, `X` | `✕`, `□` |
| Boost | Right stick click | `R3` |
| Overtake Mode (2026 race) | None (`LB` in Formula style; Automatic Overtake on by default) | None (`L1` in Formula style) |
| Active aero | `Y` | `△` |
| Camera | `RB` | `R1` |
| Headlights (tap: flash, hold: on / off) | Left stick click | `L3` |
| Handbrake (hold) | `B` | `○` |
| MFD (tap: next tab, hold: open / close) | `LB` | `L1` |
| MFD: pick a row, change it (on Info, left / right switch the sheet) | D-pad up / down, left / right | D-pad up / down, left / right |
| Restart, pause menu | `View`, `Menu` | `Create`, `Options` |
| Back on the road (free roam) | Hold `View` | Hold `Create` |

Pressing gear up and gear down simultaneously shifts into neutral. All controller options live under **Controls > Controller**:

- **Feel and vibration:** Choose **Steering feel** (`Smooth`, `Default`, or `Sharp`), toggle **Vibration**, and check rumble with **Test**.
- **Input check:** Shows live steering, throttle, and brake input as read by the game.
- **Button layouts:** Choose **GT style** (after Gran Turismo 7), **GT classic** (Gran Turismo 4), **Formula style** (the F1 games), or **Forza style** (Forza Motorsport). **GT classic** maps throttle and brake to the right stick and gear shifts to `RT` / `LT`. **Bumper shift**, the old default, is listed only while you are on it. A saved layout you never changed moves on when the layout does; one with a button of your own stays as it is.
- **Pedal mapping:** Choose **Triggers** or **Right stick** (push up for throttle, pull down for brake). Or set each pedal yourself: select it, then push a stick one way or press a button. Swirl the stick in a circle instead (or switch on **Any direction** under the pedal) and the whole stick works that pedal, by how far you push it. One stick holds one such pedal and no other, and the stick that steers holds none.
- **Look around:** In in-car views, the right stick pans the driver's head in any direction and centres on release. Enabled by default, except when pedals or clutch are mapped to the right stick. **Look range** sets maximum pan angle; **Invert look up and down** flips the vertical axis.
- **Custom button bindings:** Select any slot and press a controller button to rebind it. Buttons mapped to pedals cannot be bound to other actions.
- **Handbrake:** `B` / `○` in GT style and GT classic, `A` / `✕` in Forza style, as in those games. Formula style has none.
- **Show / hide HUD:** `RS` / `R3` in Formula and Forza style, `LB` / `L1` in GT classic. GT style leaves it unbound: assign **Show / hide HUD** to a button if you want it there.
- **Fine tuning:** Adjust **Steering speed**, **Inner dead zone**, **Outer dead zone**, **Stick linearity**, **Throttle curve**, **Brake curve**, **Pedal stick dead zone**, **Trigger rumble**, and **Trigger slip with ABS/TC on**. Trigger rumble requires pedals on the triggers. **Brake curve** is **Car** (one fitted to the brakes of the car you drive) or **Custom**, which adds a slider.
- **Controller steering assist:** Under **Driving > Assists**. On by default, it caps steering lock to available front-tyre grip and helps catch slides. Fine-tune it under **Driving > Steering help**.

![Controls > Controller, scrolled to Button layout: GT style selected among the layouts, Pedals set to Triggers, and the button of each action below](media/controls/controller-layout.png)

## Phone as a steering wheel (SteerLink)

[SteerLink](https://steerlink.pages.dev/) by Hyeonwoo Im is a free Windows app that turns a phone into a wireless steering wheel. The PC sees it as an Xbox controller. It is a separate project with its own download and licence. On Windows, set it up under **Controls > Phone Link**:

1. **Get SteerLink:** Install it on the PC you play on and follow its steps to pair your phone.
2. **SteerLink controls:** Click **Apply**. The game then drives with a controller in the **Bumper shift** layout: left stick steers, `RT` and `LT` are throttle and brake, `RB` and `LB` change gear. This replaces your controller layout, and **Undo** puts the old one back until you reload the page.
3. **Automatic gearbox:** Turn it off to change gear on your phone.
4. **UDP telemetry:** Turn it on for SteerLink's shift lights and shift sound. SteerLink listens on port `20790`, the game's default. A browser cannot send UDP itself, so a [relay](TELEMETRY.md) has to run on the PC. The LibreCorsa desktop app includes one.

**Input check** at the bottom of the tab shows the steering and pedals as the game reads them.

## DualSense and DualShock 4

In Chrome and Edge, LibreCorsa communicates directly with PlayStation controllers over WebHID for native hardware features. Other browsers support standard rumble.

- **Pairing:** Plug in a DualSense and open **Controls > Controller** to reveal the DualSense card. Click **Connect DualSense** and select it in the browser prompt; future sessions reconnect automatically.
- **Adaptive triggers:** `L2` builds progressive resistance like a hydraulic brake pedal, while ABS pulses, lock-ups, and wheelspin vibrate through `L2` and `R2`. Choose **Soft**, **Medium**, or **Hard** trigger stiffness. Requires pedals on the triggers.
- **HD haptics:** Plays kerbs, tyre slip, and engine harmonics through the controller's audio haptic actuators over USB only. The browser may request permission once to enumerate audio devices. When disabled, standard **Rumble strength** takes over.
- **Lightbar and rev lights:** Set the lightbar to **Revs**, your **Driver colour**, or off. The five indicator LEDs fill across the bar as you approach the shift point.
- **Gyro steering:** Tilt the controller like a steering wheel while keeping the analogue stick active alongside it. Supported on DualSense and DualShock 4 (via **Connect DualShock 4** in the **Gyro steering** card). Configure **Tilt for full lock** (`10°`–`180°`) and **Sensitivity**. While driving, click the touchpad to re-centre gyro steering, or hold it to pause steering input.

## Touch screens

- **First-launch options:** On phones and tablets, initial setup offers **Tilt, auto pedals** (tilt to steer while the car accelerates and brakes for corners automatically), **Touch** (on-screen steering and pedals), and **Tilt** (tilt to steer with on-screen pedals).
- **Configuration:** Under **Controls > Touch**, configure **Touch controls** (`Auto`, `On`, or `Off`), **Control style**, and **Touch style** (`Sliders` or `Buttons`). The four control styles (**Tilt, auto pedals**, **Tilt and pedals**, **Sliders**, and **Buttons**) set all touch options at once; changing any individual setting afterwards clears the preset selection.
- **Driving help:** In the **Driving help** card on the same tab, configure **Auto accelerate** (holds throttle automatically; pressing brake lifts it, and in reverse the throttle pedal still drives) and **Auto brake** (`Off`, `Low`, or `High`). Auto brake follows the racing line's braking guide when you approach a corner too fast: **Low** brakes lightly and late so you still do most of the braking, while **High** slows the car down to corner speed. Manual braking always adds to it. Both options also appear in the pause menu's quick settings.
- **Tilt steering:** In the **Tilt steering** card, configure **Tilt to steer**, **Tilt range** (tilt angle each way for full lock, `10°`–`60°`, default `30°`), **Tilt dead zone** (`0°`–`5°`, default `2°`; lower it if small tilts do not register), and **Invert tilt** (swaps left and right). Tilt maps directly to steering without controller steering assist, and a live bar shows the resulting steering angle. To calibrate, hold the screen as you drive and tap **Recentre** to save that angle as straight ahead (preserved when you flip landscape orientation). Until you recentre, each drive uses your starting hold as straight ahead. Tap **Reset** on the card to clear a saved centre, or use the **Recentre tilt** button on track or in the pause menu.
- **Size and position:** Set **Size** (`70%`–`150%`, default `100%`) for steering, pedals, and driving buttons together, plus **Distance from edge** and **Height** to bring controls inward and up toward your thumbs on tablets. Both position sliders scale across the available screen space: at `100%`, controls move as far as they can without overlapping each other or the HUD. A preview below the sliders shows where they land and warns if the requested size will not fit. Settings stay per device.
- **Move and resize:** **Edit layout** (also under **HUD > Layout**) opens the live editor with frames around the steering, pedals, round driving buttons, and HUD panels. Drag a frame to move it; pinch or drag a corner handle to resize it. **Swap sides** mirrors all touch controls left to right for left-handed play (steering under the right thumb, pedals under the left); tap again to restore. Clusters stay inside the screen, clear of notches and the home indicator. Manually placed controls ignore **Size**, **Distance from edge**, and **Height**, while unmoved ones still follow them. Portrait and landscape orientations keep separate layouts; **Reset layout** in the editor or **Reset** on the card restores defaults.
- **Tilt permission on iOS and iPadOS:** Safari prompts for motion access when you enable tilt steering or tap **Recentre**. Declining falls back to the on-screen slider. Tilt requires HTTPS.
- **Back gesture:** On phones and tablets, the system Back gesture or button closes the active overlay (resuming from the pause menu, closing Settings, or returning to the title screen).
- **On-track layout:** **Pause** and **Camera** sit in the top-left corner, joined by **Recentre tilt** when tilt steering is active. **Shift up** and **Shift down** appear with a manual gearbox; an automatic gearbox shows a **Drive** / **Reverse** toggle when needed. **Boost**, **Overtake** (`OT`, in 2026 races), **Active aero**, and **Headlights** appear only on cars equipped with them.

## Wheels and pedals

Steering axes, pedals, and wheel buttons are read through the browser's Gamepad API, so almost any wheel recognised as a game controller by your OS can drive. When LibreCorsa detects a known wheel base by its USB ID or name, it automatically binds steering, selects the wheel type, and enables force feedback, though you should still calibrate. A device from MOZA, Fanatec, Simagic, Asetek, Cammus, or Conspit that is not listed yet is still recognised by its maker's vendor ID. When several devices could be the wheel, a base listed by its ID wins over one known by name, which wins over one known only by its maker, whatever order the browser lists them in.

All wheel settings live under **Wheel & FFB > Wheel**:

- **Wheel type:** Choose **Direct drive** (raw, unfiltered signal; `1080°` default rotation) or **Belt or gear** (light smoothing filter; `900°` default rotation).
- **Calibrate all:** Walks through steering, throttle, and brake in order. Hold the rim straight (or lift off the pedal) and click **Continue**, then turn roughly `90°` left or press the pedal to the stop and release. Inverted pedal axes are handled automatically, and so are combined pedals (throttle and brake on one axis, such as a Logitech wheel in compatibility mode): calibrate the throttle, then the brake on the same axis. Press `Esc` (or `B` / `○` on a controller) to cancel.
- **Clutch pedal:** Optional, under the **Pedals** card. Because **Calibrate all** skips it, use its own **Calibrate** button (or **Remove** to unbind it).
- **Handbrake:** Calibrate an analogue handbrake (a USB handbrake or any axis lever) from the **Handbrake** row in the **Pedals** card with its **Calibrate** and **Remove** buttons. Bind a button handbrake as **Handbrake (hold)** under **Buttons**. An analogue handbrake works regardless of your active device (including with a controller), and unplugging it never pauses the drive.
- **Rotation:** Set to `360°`, `540°`, `900°`, `1080°`, or **Custom** (`180°`–`2520°`) to match your wheel driver's lock. The in-game steering wheel then tracks your rim 1:1 up to the real car's steering lock (`360°` for Formula cars, `390°` for the LC-LMDH, `540°` for the AMG GT3, `1080°` for the Suzuki Liana). With force feedback enabled, a soft lock pushes back past that limit.
- **Brake curve:** Use `1.0` for load-cell pedals, or `1.3`–`1.6` for potentiometer pedals for finer modulation near the top of travel.
- **Steering filters:** Override steering lock per car class for a quicker rack than the real car, and tune **Centre dead zone** and **Input filter**.
- **Wheel buttons:** Unbound by default (uncalibrated wheels also leave MFD dials unbound so non-standard shift paddles, such as on a MOZA R3, never adjust TC or MFD pages). On first setup with no buttons bound, defaults apply automatically: Logitech G29, G920, G923, G PRO, and RS50 bind paddles, face buttons, and D-pad; Logitech G25, G27, Driving Force GT, Thrustmaster bases, and Fanatec bases in PC mode bind paddles and D-pad; and MOZA bases on their default PC-mode ID bind shift paddles (left down, right up) and the left D-pad for the MFD (up / down pick a dial, left / right adjust it, pressing the D-pad or the ES `A` button cycles pages) across the CS, GS, RS, FSR, ES, and KS rims. See the [wheel hardware reference](WHEEL-HARDWARE.md) for every button. Select a slot and press a button or 8-way POV hat direction (such as a Logitech G920 D-pad) on your rim, or clear individual actions to unbind them. At minimum, bind gear paddles and pause; pulling both paddles together selects neutral.

> If you load onto the track with an uncalibrated throttle or brake axis on a wheel, a **Calibrate pedals** shortcut appears on the HUD outside races and jumps straight to this tab.
>
> In Chrome and Edge on Windows and macOS, several pedal sets bind automatically the first time you press each pedal: pedals plugged into a MOZA base, standalone USB MOZA CRP and SR-P pedals, Logitech G29, G920, G923, G PRO, and RS50 pedals, and pedals plugged into a Thrustmaster base (except the TS-XW).

![Wheel & FFB > Wheel with no wheel connected: Wheel type set to Direct drive, Calibrate all and the per-axis Calibrate buttons greyed out under "Needs a wheel", and Rotation at 1080°](media/controls/wheel.png)

## Clutch, gearbox, and assists

- **Clutch:** Unbound by default on all devices; the car operates its own clutch until you assign **Clutch (hold)** on keyboard, **Clutch** under **Controller > Buttons**, or a wheel clutch pedal.
- **Handbrake:** Brakes the rear wheels on cars fitted with one: the Suzuki Liana, VW Scirocco, Porsche 934, BMW M1 Procar, and Pagani Zonda C12R. Formula cars, GT3s, prototypes, and other race cars have no handbrake, so pulling it does nothing. Keys and buttons pull it to full lock; an analogue handbrake scales with lever travel. Touch controls do not include a handbrake button.
- **Auto clutch:** Under **Driving > Assists**. Can be disabled only when **Automatic gearbox** is off and your active device has a clutch bound. Touch controls do not support a manual clutch.
- **Neutral and reverse:** Gears run `R`, `N`, `1`, `2`… like a sequential race gearbox. Shifting down from first selects neutral, then reverse; shifting up from reverse returns through neutral to first. Dropping into neutral or engaging reverse works only below roughly `7 km/h`, so rapid downshifts into a hairpin leave you in first. To select neutral while moving, press **Neutral** (`N`) or both gear buttons together. The automatic gearbox behaves the same way; on touch, its **Drive** / **Reverse** toggle jumps straight between them.
- **Standing starts (Launch):** **Assisted** holds the car on the grid until lights out. **Manual** requires holding the clutch and balancing revs until lights out; moving early triggers a 5-second or 10-second jump-start penalty.
- **Assist presets:** Choose **Beginner** (full TC and ABS, racing line, steering assist), **Intermediate** (TC, ABS, and racing line), or **Sim** (all aids off), or configure **Traction control & ABS**, **Racing line**, and **Automatic gearbox** individually.
- **Keyboard pedal help:** **Throttle help** and **Brake help** gently modulate keyboard inputs during rear wheelspin and lock-ups when TC or ABS are off.

## Force feedback

Force feedback runs directly in the browser (experimental), in the desktop app, or through a local DirectInput bridge on Windows.

- **Browser (WebHID):** Requires Chrome or Edge over HTTPS (used by `librecorsa.org`). Nothing to install.
- **Desktop app:** Launches the game in Chrome, Edge, Brave, or Chromium using the same WebHID engine and device picker as the browser. On Windows, it also runs the DirectInput bridge automatically so wheels WebHID cannot drive get force feedback with no extra setup. See [Verifying downloads](DOWNLOADS.md).
- **Local Windows bridge:** A lightweight helper that drives DirectInput for any FFB wheel on Windows when playing in a browser. With the LibreCorsa desktop app running, `librecorsa.org` in your browser uses the app's bridge automatically. Otherwise, clone the repository (or download the ZIP from GitHub), install [Node.js](https://nodejs.org/en/download), run `npm install` once in its folder, and keep `npm run ffb` running. When playing on `librecorsa.org`, start it with `FFB_ALLOW_ORIGIN=https://librecorsa.org`. **Settings → Force feedback** displays copyable commands for your shell (see [UDP telemetry and the local bridge](TELEMETRY.md) for all CLI flags):
  - PowerShell: `$env:FFB_ALLOW_ORIGIN="https://librecorsa.org"; npm run ffb`
  - cmd: `set "FFB_ALLOW_ORIGIN=https://librecorsa.org"`, then `npm run ffb`
  - macOS / Linux (telemetry only): `FFB_ALLOW_ORIGIN=https://librecorsa.org npm run ffb`

  The bridge normalises the origin as browsers send it (trailing slashes, paths, and upper case are fine) and logs allowed origins.

If **Test direction** pulls left first over the bridge, enable **Invert**.

### Setting up WebHID force feedback

Open **Settings > Wheel & FFB > Force feedback**:

1. Disable the desktop centring spring in your wheel base's software.
2. Enable **Force feedback**.
3. Click **Connect wheel** and pick your wheel base in the browser prompt. After the first pairing, Chrome and Edge reconnect automatically. If force feedback is on and steering is bound without a paired wheel, the title and pause menus display a **Pair wheel for force feedback** banner with a **Connect** button.
4. Hold the rim firmly and click **Test** next to **Test direction**. The wheel should tug right, then left. If it pulls left first, enable **Invert**.
5. Adjust **Strength** (`0%`–`200%`).

![Settings > Wheel & FFB > Force feedback, with the Forces card: the Force feedback switch, Strength at 100%, Per-car strength, Invert and the Test direction button](media/controls/force-feedback.png)

### Additional force feedback settings

- **Effects:** Configure **Damping**, **Kerb vibration**, **ABS vibration**, **Slip vibration**, and **Shift warning**. Slip vibration and shift warning require the direct browser WebHID connection.
- **Fine tuning:** Adjust **Force curve**, **Minimum force**, **Smoothing**, **Downforce compensation**, and **Collision protection**. Hardware **Friction** and **Inertia** sliders appear automatically if your wheel base supports running them on-device.
- **Per-car strength:** HUD layouts with a force feedback meter show **In range** or **Clipping** as you drive and offer a one-click gain adjustment if a car clips or feels light. Saved per-car multipliers appear in the **Forces** card, where **Clear** removes individual overrides.
- **Connection:** Toggle **Browser connection** and **Compatibility mode** (plays browser force feedback from the main page, as before 8 December 2026, for any wheel), and configure **Rev lights** (supported on Logitech G27, G29, and G923 for PlayStation). If more than one granted device takes force feedback (active pedals, a second base), the one bound to steering is set up. Disabling **Browser connection**, or using a wheel the browser cannot drive, falls back to the local Windows bridge.

## Supported wheels

Two wheels are confirmed so far: the maintainer drives a **MOZA R9 V2 with the KS rim** (browser WebHID force feedback works end-to-end), and a player has confirmed browser force feedback on the **PXN V99** in Chrome on Windows. Every other row reflects what the protocol implementation targets, not a verified guarantee.

| Wheel | Browser (WebHID) | Local bridge (Windows) |
| :-- | :-- | :-- |
| MOZA R9 V2 + KS | Tested | Expected |
| Other MOZA, Simucube 2, VRS, OpenFFBoard, and other HID PID bases | Expected | Expected |
| Simagic, Cammus, Asetek, Fanatec DD (PC mode), Thrustmaster DD | Unknown: without HID PID force feedback, falls back to the bridge | Expected |
| PXN V99 | Tested (player report): works in Chrome on Windows; HID PID with custom Set Effect values | Expected |
| Logitech G25, G27, Driving Force GT, G29, G923 for PlayStation (in PC mode) | Expected: classic Logitech commands, with rev LEDs on G27, G29, and G923 for PlayStation | Expected |
| Logitech G920, G923 for Xbox (in PC mode) | Expected: HID++ force feedback (matching Linux `hid-logitech-hidpp`) once G HUB switches the wheel to PC mode | Expected |
| Logitech G PRO, Driving Force Pro | No: no mainline Linux driver for G PRO; browser cannot rescale Driving Force Pro's steering axis | Expected |
| Thrustmaster T300RS, T-GT II, T248, TX, TS-XW, TS-PC | Unknown: Linux `hid-tmff2` commands once a driver switches the wheel out of start-up mode (Thrustmaster on Windows, `hid-tminit` on Linux); otherwise falls back to the bridge | Expected |
| Thrustmaster T150, TMX | Unknown: uses browser HID PID when Chrome or Edge exposes a PID collection; otherwise falls back to the bridge | Expected |
| Thrustmaster T500RS | No: not covered by `hid-tmff2` | Expected |
| Fanatec CSL Elite | Unknown: without HID PID force feedback, falls back to the bridge | Expected |

- **Tested:** Force feedback confirmed on physical hardware by the maintainer or a player.
- **Expected:** Protocol implemented, not yet confirmed on physical hardware.
- **Unknown:** Depends on firmware or descriptor details; may fall back to the bridge.
- **No:** Browser WebHID cannot drive this wheel; use the Windows bridge.

For protocol details and how to add support for a new base, see [Porting wheels](PORTING-WHEELS.md).

## Troubleshooting

Once **Force feedback** is on, the **Connection** card, bridge status, and **Damping** are under **Wheel & FFB > Force feedback**.

- **Wheel or controller isn't listed:** Press any button on the hardware to wake it, then reopen **Controls > Device**.
- **No steering or wrong/inverted pedal range:** Run **Calibrate all** under **Wheel & FFB > Wheel**, pressing each pedal all the way to its stop.
- **No "Connect wheel" button:** Your browser does not support WebHID. **Browser connection** shows `"WebHID needs Chrome or Edge on https or localhost"`. Switch to Chrome or Edge, or use the Windows bridge.
- **Logitech G920 or G923 (Xbox) missing from the picker:** Switch the wheel to PC mode in Logitech G HUB first; the browser cannot see it in Xbox mode.
- **Thrustmaster wheel rejected:** Thrustmaster bases boot in a start-up mode that needs a system driver (such as Thrustmaster's Windows driver) to switch them over before the browser can access them.
- **Wheel connects with no force:** Check that the centring spring is off in your wheel software, then click **Test**. Next, set **Damping** to `100%` and turn the rim by hand. If the wheel feels heavier, it accepts condition effects and the issue is isolated to constant force; please file a report.
- **Bridge says the wheel is busy:** Another program holds force feedback: another sim, the wheel's software, or a browser tab with **Force feedback → Connection → Browser connection** enabled. Close it and the bridge reconnects automatically.
- **"Taken over" status on the bridge:** Another browser tab claimed the wheel. Close that tab, or toggle **Force feedback** off and back on.
- **Force feedback during a session (WebHID):** While you drive, the game plays a browser-connected wheel's force from a background thread, so a slow frame leaves no gap in it. The Thrustmaster T150 and TMX stay on the main page instead. If your wheel goes limp or acts up while driving, switch on **Compatibility mode** in the **Connection** card to keep it on the main page. To compare, add `?hidffb=page` to the address to keep any wheel on the main page, or `?hidffb=worker` to hand any wheel to the background thread (either one wins over **Compatibility mode**). **Copy diagnostics** shows which one plays the force and what the background thread sent to the wheel.
- **Submitting a wheel report:** Click **Copy diagnostics** in the **Connection** card and paste it into a [wheel report issue](https://github.com/librecorsa/librecorsa/issues/new?template=wheel-report.yml). Confirmed reports help move wheels into the tested table.
