# Porting wheels

Steering, pedals, and buttons reach LibreCorsa through the browser's Gamepad API, so almost any wheel recognised by your OS can drive. Force feedback is different: the browser must speak the wheel base's HID protocol over WebHID (Chrome and Edge on HTTPS or `localhost`).

This guide explains how LibreCorsa's WebHID force-feedback stack works, how to diagnose a wheel that pairs without moving, and how to implement and test a new protocol driver.

## Code architecture

All wheel input and force-feedback code lives under `src/lib/input/`:

- **`webhid-ffb.ts`:** Core WebHID driver. When a player grants a device, `pickFfbDevice` selects a backend in strict priority order:
  1. **HID PID:** Any interface whose report descriptor exposes `Set Constant Force` and `Effect Operation`. Report IDs, bit offsets, and ranges are parsed from the descriptor (`parsePidLayout`) rather than hardcoded. Hardware damper, friction, and inertia run on-device whenever `Set Effect` advertises them. Handles MOZA, Simucube, VRS, Simagic, Asetek, Cammus, OpenFFBoard, and PXN bases.
  2. **Classic Logitech (`setupLogitechClassicDevice`):** Drives the G25, G27, G29, Driving Force GT, and G923 for PlayStation in PC mode (which the out-of-tree `new-lg4ff` drives as a G29) using the protocol documented by Linux `hid-lg4ff`, including rev LEDs on the G27, G29, and G923 for PlayStation.
  3. **Logitech HID++ (`webhid-logitech-hidpp.ts`):** Drives the G920 and G923 (Xbox edition) once Logitech G HUB has switched them into PC mode, following Linux `hid-logitech-hidpp`.
  4. **Thrustmaster (`webhid-thrustmaster.ts`):** Drives the T300RS, T-GT II, T248, TX, TS-XW, and TS-PC following the out-of-tree `hid-tmff2` driver.
- **`wheel-support.ts`:** Hardware tables (`LOGITECH_CLASSIC_WHEELS`, `LOGITECH_HIDPP_WHEELS`, `THRUSTMASTER_WHEELS`) containing USB VID/PIDs, names, and rotation ranges, plus `WHEEL_SUPPORT` which powers the in-game support table and mirrors the README table.
- **`wheel-devices.ts`:** `KNOWN_DEVICES` maps wheel hardware by USB vendor and product ID across brands, recording device kind (base, pedals, handbrake, shifter, standalone USB rim, accessory, flight gear), operating mode (PC, compatibility, console, start-up), drive type for bases, and (where documented by the manufacturer or two independent sources) the buttons and pedal axes auto-setup binds. Auto-setup assigns steering only to a base, so pedals, shifters, a MOZA mBooster or hub, or standalone Asetek/Cammus USB rims never claim the steering slot. Bases reporting a console-mode ID, and IDs absent from the table, fall back to name matching. See the [wheel hardware reference](WHEEL-HARDWARE.md) for every ID, button, axis, and source.
- **`wheel-ffb.ts`:** Converts steering rack torque from the physics engine into a normalised rim force in `[-1, 1]` (applying gain, response curve, minimum force, soft lock, damping, and vibration effects) and dispatches updates every `2 ms`. Nothing in this layer is vendor-specific.

## Testing on physical hardware

Wheel bases are often plugged into a Windows PC while the dev server runs on another machine on your LAN. Because WebHID requires a secure context and plain `http://<LAN IP>:3000` is not treated as secure:

1. On the Windows PC, open `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, add `http://<LAN IP>:3000`, set the flag to **Enabled**, and relaunch Chrome.
2. Disable the desktop centring spring in your wheel base's vendor software (MOZA Pit House, Fanatec Control Panel, etc.).
3. In LibreCorsa, open **Settings > Force feedback**, enable **Force feedback**, click **Connect wheel**, select your wheel, hold the rim firmly, and click **Test** in the **Test direction** row. The wheel should pull right, then left.
4. Switch Settings to **Advanced**, set **Damping** to `100%`, and turn the wheel by hand. If resistance increases noticeably while **Test direction** does nothing, the base is running condition effects properly and the bug is isolated to constant force.
5. Click **Copy diagnostics** and save the output: it is your baseline for debugging.

## Reading diagnostics

**Copy diagnostics** (`WebHidFfb.diagnose`) captures a complete snapshot of the WebHID session:

- **Report descriptor:** Every granted HID interface and item exactly as the browser reports it.
- **HID PID reports:** Parsed report map (`Set Effect`, `Set Constant Force`, `Effect Operation`, `Device Control`, `Block Load`, `PID Pool`, etc.) with bit offsets, value ranges, and advertised effect types. Any entry marked `MISSING` was not recognised by the parser and will never be transmitted.
- **Selector order:** Indicates whether array usages were read verbatim or re-sorted to the USB HID PID specification order (see the Windows Chromium bug below).
- **Setup and teardown traffic:** Ordered hex dump of every output and feature report sent or read during initialisation and shutdown.
- **Stream writes:** Counts of force, condition, and LED reports sent after setup, failure counts and error messages, and the last 24 changed values.
- **PID State input report:** Live device status flags (effect playing, actuators enabled, safety switch, actuator power) if the base sends them. Many wheels (including the MOZA R9) never transmit PID State reports, so silence here is normal.

## MOZA ids and buttons

Derived from MOZA's integration notes (all numbered in DirectInput terms):

- **Product IDs:** Each base has default, compatibility-mode, and Xbox-mode IDs (`MOZA_DEVICES` in `wheel-devices.ts`). Only default IDs are tested: a compatibility-mode ID gets steering with no pre-bound buttons, and an Xbox-mode ID falls back to name matching like an unlisted ID.
- **Shift paddles:** Buttons 13 (left) and 14 (right) on the CS, GS, RS, FSR, ES, and KS rims, exposed by the Gamepad API as buttons 12 and 13 (`MOZA_PADDLE_BUTTONS`).
- **Left D-pad:** Buttons 5 (up), 6 (right), 7 (down), and 8 (left) on those six rims, exposed as Gamepad API buttons 4 to 7 (`MOZA_DPAD_BUTTONS`). Button 1 is the D-pad press on five of them and the A button on the ES. Auto-setup binds these to the MFD: up/down select the dial, left/right change its value, and button 1 changes pages. Beyond the paddles and this D-pad, rim layouts diverge, so nothing else is pre-bound, and bindings apply only on default IDs.
- **Axes:** A base with pedals plugged in reports steering on X, throttle on Z, brake on Rz, clutch pedal on Slider, handbrake on Dial, composite clutch on Y, and two independent rim clutch paddles on Rx and Ry. Standalone USB SR-P and CRP pedals report throttle, brake, and clutch on Rx, Ry, and Rz. Every pedal rests at the axis minimum.
- **Pedals without calibration:** Chrome and Edge on Windows and macOS map each HID axis to index `usage − 0x30`: X=0, Y=1, Z=2, Rx=3, Ry=4, Rz=5, Slider=6 (Chromium's `raw_input_gamepad_device_win.cc` and `gamepad_device_mac.mm`). Base-connected pedals therefore sit on axes 2, 5, and 6, and standalone pedal sets on 3, 4, and 5 (`MOZA_BASE_PEDAL_AXES`, `MOZA_PEDAL_SET_AXES`). `DocumentedPedalBinder` binds each unbound pedal once it is seen at rest and then pressed past half travel, so an empty pedal port never binds and the **Calibrate pedals** prompt remains visible. Whichever end is seen first decides: a pedal first seen at its pressed end (inverted in Pit House, or held down) is skipped so it is never bound backwards. Linux and ChromeOS compact axis indices to only those present on the device, and Firefox and Safari use their own ordering, so those platforms still use **Calibrate pedals**, as do the mBooster (axes undocumented) and all compatibility-mode IDs.

## Other brands' buttons and pedals

The same table pre-binds other brands from open-source drivers and hardware captures (sources in the [wheel hardware reference](WHEEL-HARDWARE.md)), applying only on each base's native PC-mode ID:

- **Logitech G29 and G923 for PlayStation:** Cross `b0` boost, Square `b1` aero, Circle `b2` MFD page, Triangle `b3` camera, right paddle `b4` shift up, left paddle `b5` shift down, Share `b8` restart, Options `b9` pause. Pedals: throttle Z, brake Rz, clutch Y (released at `+1`).
- **Logitech G920 and G923 for Xbox:** A `b0`, B `b1`, X `b2`, Y `b3`, paddles `b4`/`b5`, Menu `b6` pause, View `b7` restart. Pedals: throttle Y, brake Z, clutch Rz (released at `+1`).
- **Logitech G PRO and RS50:** Same button slots as the G29 (A, X, B, Y, View `b8`, Menu `b9`). Pedals: throttle Rx, brake Ry, clutch Rz (released at `−1`).
- **Logitech G25, G27, and Driving Force GT:** Paddles `b4`/`b5` only.
- **Thrustmaster bases (native ID):** Left paddle `b0` shift down, right paddle `b1` shift up. Base-connected pedals: brake Y, throttle Rz, clutch Slider (released at `+1`), except the TS-XW where sources disagree. Start-up IDs (`b65d` and others) use a different layout and are not pre-bound.
- **Fanatec bases (PC mode):** R1 (right paddle) `b4` shift up, L1 (left paddle) `b5` shift down. Base-connected pedal axis mapping is not consistent across sources, so Fanatec pedals still use **Calibrate pedals**.

Each D-pad above reports as a POV hat and controls the MFD. Chrome on Windows and macOS exposes a hat as a single axis resting above `1` (`hatAxesOf`). Chrome and Firefox on Linux and ChromeOS expose it as the last two axes, each reading `−1`, `0`, or `+1` and resting at `0` (`splitHatAxisOf`, bound with `hat.split`); these are recognised as a hat once both have been seen at rest and only while neither reports another value. Pedal axes above are raw HID (what the browser reads): Logitech's Windows driver remaps DirectInput games to a different layout (throttle Y, brake Rz, clutch Slider), so DirectInput game presets do not apply.

## Debugging HID PID wheels

Most modern direct-drive bases speak USB HID PID. `webhid-ffb.ts` already handles three firmware and OS quirks; check diagnostics for similar issues:

- **Chrome on Windows shuffles HID array usages:** Chrome cannot read raw HID descriptors on Windows. Chromium reconstructs reports from Windows preparsed data (one item per usage) and sorts them by bit offset with an unstable sort (`CreateReportDescriptions` in `services/device/hid/hid_service_win.cc`). Usages in a single array share one bit position, so their order comes out scrambled. On the MOZA R9, effect types arrived reversed: Constant Force sent Friction and Damper sent Square, both silently accepted with zero motor output. On Windows, LibreCorsa restores `Effect Type`, `Effect Operation`, `Block Load`, and `Device Control` to canonical USB PID spec order (`UsageOrder`, `SPEC_SELECTOR_ORDER`), matching the reference descriptor most firmware uses. If a base defines a non-standard order in firmware, inspect its raw descriptor on Linux, macOS, or via `hidapi` on Windows.
- **1-bit flags declared as `0..0`:** The MOZA R9 declares its 1-bit `X`, `Y`, `Direction Enable`, and `Device Control` flags with a logical range of `0..0`. The parser treats `0..0` as full bit-width so `1` can still be encoded.
- **Device Control exposed as bit flags:** Some wheel descriptors declare `Reset`, `Stop All`, `Enable Actuators`, etc. as individual 1-bit flags rather than a selector array. The parser supports both layouts.

By default, the generic PID profile mirrors Linux `hid-pidff`: Trigger Button `0`, Direction Enable set without axis flags, `Reset` → `Stop All` → `Enable Actuators`, and a `PID Pool` feature read before creating effects. Bases requiring different fields get an entry in `PID_QUIRKS` (`PidProfile`: trigger button, direction enable, axis flags, loop count, and inter-command delays; see the PXN V10 / V99 entry for an example).

### When diagnostics look clean but the wheel still doesn't move

Work through these three steps in order, from fastest to most conclusive:

1. **Cross-check Linux kernel drivers:** Check `drivers/hid/usbhid/hid-pidff.c` and `drivers/hid/hid-universal-pidff.c` in mainline Linux for vendor quirks, comparing every `Set Effect` byte and init step against `pidff_set_effect_report`, `pidff_set_effect_direction`, and `pidff_reset`.
2. **Replay the exact bytes outside the browser:** On the Windows PC, copy the initialisation bytes from diagnostics into a short Python script using `pip install hidapi` and send them via `write()`. Because `hidapi`'s `write()` uses Windows `WriteFile` (the same OS path Chrome's `sendReport` calls), this isolates firmware behaviour from the browser and lets you tweak one byte at a time. (On the MOZA R9, changing the effect type byte to `0x01` moved the rim immediately.)
3. **Capture a working game over USB:** Run Wireshark with USBPcap filtered to the wheel's USB address (keeping keyboards out of the capture) while running a game with working FFB. Compare the initialisation sequence, created effect types, and whether reports use interrupt OUT or control `SET_REPORT`. If Wireshark lists only network interfaces, USBPcap is not registered: reboot after installing, copy `USBPcapCMD.exe` from `C:\Program Files\USBPcap\` into `C:\Program Files\Wireshark\extcap\`, or run Wireshark as administrator.

Reference Python replay script using the MOZA R9's report IDs (swap in report IDs from your wheel's diagnostics):

```python
import time, hid

info = next(d for d in hid.enumerate(0x346E, 0x0002) if d["usage_page"] == 0x01 and d["usage"] == 0x04)
dev = hid.device()
dev.open_path(info["path"])

def out(*b):  # output report: report id first; hidapi pads to full report length
    dev.write(bytes(b))

out(0x0C, 0x08); out(0x0C, 0x04); out(0x0C, 0x01)        # Device Control: Reset, Stop All, Enable Actuators
dev.get_feature_report(19, 18)                            # PID Pool
out(0x0D, 0xFF)                                           # Device Gain
dev.send_feature_report(bytes([0x11, 0x01]))              # Create New Effect: Constant Force
print(dev.get_feature_report(18, 18))                     # Block Load: [0x12, block, 1 = success, ...]
out(0x01, 0x01, 0x01, 0xFF, 0xFF, 0, 0, 0, 0, 0, 0, 0xFF, 0x00, 0x04, 0x28, 0x23)  # Set Effect, block 1
out(0x05, 0x01, 0x00, 0x00)                               # Set Constant Force: 0
out(0x0A, 0x01, 0x01, 0xFF)                               # Effect Operation: Start
for level in (0x1000, -0x1000, 0):                        # hold the rim
    out(0x05, 0x01, *(level & 0xFFFF).to_bytes(2, "little"))
    time.sleep(2)
out(0x0A, 0x01, 0x03, 0x00); out(0x0B, 0x01)              # Stop, free the block
out(0x0C, 0x04); out(0x0C, 0x02)                          # Stop All, Disable Actuators
```

## Adding a custom wheel protocol

Every protocol byte must be backed by a verifiable source: a mainline or out-of-tree Linux driver, or USB captures from vendor software. Cite the reference function in comments (as the `lg4ff*` helpers cite `hid-lg4ff.c` and the Thrustmaster driver cites `hid-tmff2`). Do **not** copy GPL source code; implement packet encoding cleanly from the documented protocol behaviour.

Place the protocol implementation in a dedicated module beside `webhid-ffb.ts` (following `webhid-logitech-hidpp.ts` and `webhid-thrustmaster.ts`), then wire it into `webhid-ffb.ts`:

- Add a session variant to the `FfbSession` union and a matching case in `FfbPick`.
- Add device matching in `pickFfbDevice` **after** the HID PID check so newer firmware that adds standard PID takes the generic path automatically.
- Wire initialisation in `setUp`, clean shutdown in `teardownSession`, and synchronous halt in `emergencyStopSession`.
- Implement `setRotationDeg` if the protocol supports setting steering lock.
- Add clear messaging in `unsupportedMessage` for non-FFB interfaces, and diagnostic output in `describeSession` / `describeNonPid`.

### Safety contract

Force-feedback motors can deliver dangerous torque if left holding a force after a tab closes or stalls. Every driver must satisfy four invariants:

- **Single serialised writer:** All output reports flow through a `ForceWriter` (at most one write in flight, `2 ms` pacing, latest-value coalescing). Secondary channels such as rotation range or rev LEDs must register via `addChannel` on the same writer rather than issuing independent writes.
- **Zero on stop and idle:** `stop()` zeroes motor torque immediately, and the driver zeroes output if no update arrives within `IDLE_ZERO_MS`.
- **Restore power-on state on exit:** Both normal teardown and `pagehide` emergency stop must zero torque and restore the base's power-on defaults (centring spring and default range). The emergency stop path must fire every command synchronously without `await`, as the browser may terminate the page immediately.
- **Clean rollback on failure:** If initialisation fails mid-sequence, undo any partial state already sent before surfacing the error. Three consecutive write failures trigger a fatal disconnect and hand off to the local bridge.

## Writing tests

`scripts/verify/verify-webhid-ffb.ts` exercises every protocol driver against `FakeHidDevice`, which records every output report and feature read. Derive expected reference bytes independently from the protocol documentation (never by copying the driver's own output) and verify:

- Exact setup report sequence and payload bytes.
- Force report encoding and sign convention (`+1` must push in the PID-defined direction; see the header comment in `webhid-ffb.ts`).
- Rotation-range commands, if supported.
- Normal teardown and synchronous emergency stop sequences.
- Strict rejection of unrecognised product IDs from the same vendor (device never opened, zero bytes written).

For HID PID additions, build test fixtures from real hardware diagnostics including any quirks (for example, the R9 tests reproduce its `0..0` flags, bit-flag Device Control, and Chrome-on-Windows shuffled usage arrays). Run `npx tsc --noEmit` and `npm run verify` before committing.

## Updating the support table

Add new hardware to `WHEEL_SUPPORT` in `src/lib/input/wheel-support.ts` and the README support table marked as untested, noting the protocol reference used. A wheel moves to **Tested** only after someone drives it on real hardware and confirms force feedback works end-to-end.

## WebHID platform limitations

- **No USB control transfers:** WebHID exposes only HID reports, and on Windows Chrome sends output reports exclusively via `WriteFile` rather than `HidD_SetOutputReport`. Wheels requiring vendor USB control transfers (such as Thrustmaster's start-up mode switch) cannot be initialised from the browser alone. The Logitech Driving Force Pro is also excluded because changing its range requires the OS driver to rescale the steering axis, which the Gamepad API cannot do.
- **Undeclared report IDs:** Windows' HID stack can reject reports whose IDs do not appear in the hardware's descriptor. Protocols whose Linux driver patches the HID descriptor in-kernel (such as `hid-tmff2` for the T300RS) may be blocked by Windows over WebHID.
- **Devices without HID output reports:** Wheels that appear in the Gamepad API but expose no usable HID output report cannot receive WebHID force feedback. The local Windows bridge (`npm run ffb`, backed by DirectInput) remains the fallback for unsupported bases.
