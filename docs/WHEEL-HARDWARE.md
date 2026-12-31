# Wheel hardware reference

This page lists the USB ids, button numbers, and pedal axes of racing wheel bases, rims, pedals, and shifters as exposed by the browser's Gamepad API. It serves developers writing wheel-input code (in a browser or natively) and players setting up hardware. Entries are compiled from open-source drivers, manufacturer documentation, and hardware captures, with each fact labelled by confidence.

How to read the tables:

- **Buttons:** `b4` is Gamepad API `buttons[4]` (0-based). DirectInput, HID, and most manuals count from 1, so DirectInput button *n* (HID Button usage *n*) is `b(n−1)`: DirectInput button 5 is `b4`. Every button index here is converted unless a column explicitly notes 1-based numbering.
- **Axes:** `a2` is `axes[2]`. Each axis lists its HID usage (X, Y, Z, Rx, Ry, Rz, Slider, Dial) alongside the index Chrome and Edge assign on Windows and macOS. See [How browsers number wheel inputs](#how-browsers-number-wheel-inputs) for the rule and other browsers' behaviour.
- **Ids:** USB vendor and product ids in lower-case hex (`vendor:product`), matching `Gamepad.id`.
- **Rest:** a pedal resting at **+1** reads +1 released and −1 fully pressed (the device reports its logical maximum at rest). A pedal resting at **−1** does the reverse.
- **Game presets:** entries backed only by a game's controller presets (rather than a driver, manufacturer document, or hardware capture) are marked accordingly.

Confidence labels:

- **confirmed:** backed by a driver's device table, manufacturer documentation, or two independent reports.
- **single:** one report.
- **derived:** deduced from confirmed facts and browser source code, not yet observed on hardware.

Where sources disagree the label is **conflict**, unidentified devices are **unclear**, and gaps searched without result are **not found**. See [open questions](#open-questions) for what still needs verification.

## In LibreCorsa

LibreCorsa uses only **confirmed** entries from this page, and only for a device's native (PC-mode) id, stored in `src/lib/input/wheel-devices.ts`. See [Porting wheels](PORTING-WHEELS.md) for the code and [Controls](CONTROLS.md) for setup instructions.

- **Steering:** auto-setup assigns steering to any listed base regardless of its product name. Standalone pedals, shifters, handbrakes, hubs, flight gear, and USB rims never claim steering. Unlisted ids and console-mode ids fall back to matching by device name.
- **Buttons:** on first setup with no buttons bound, LibreCorsa auto-binds shift paddles and maps the D-pad to step the MFD:
  - MOZA bases: paddles b12 / b13 and the left D-pad.
  - Logitech G29, G923, G920, G PRO, and RS50: paddles, face buttons, and menu buttons.
  - Logitech G25, G27, and Driving Force GT: paddles.
  - Thrustmaster bases on their native id: paddles b0 / b1.
  - Fanatec bases in PC mode: paddles b4 / b5.

  On Linux, the D-pad is read from its two axes (see [Chrome on Linux](#chrome-on-linux)), and those axes are excluded from pedal calibration.
- **Pedals:** in Chrome and Edge on Windows and macOS, pedals auto-bind on first press without **Calibrate pedals** on MOZA bases, CRP / SR-P pedals, Logitech G29, G923, G920, G PRO, and RS50, and all Thrustmaster bases except the TS-XW. Any pedal first seen at its pressed end (inverted in vendor software or held down) and all other wheels still go through **Calibrate pedals**.

## How browsers number wheel inputs

A racing wheel is not a standard gamepad, so browsers pass its HID inputs through in raw order, which varies by browser and operating system. None of the direct-drive brands below appear in Chromium's known-gamepad list, so they report an empty `mapping` and keep raw ordering.

### Chrome and Edge on Windows and macOS

Chrome reads Raw Input on Windows and IOKit HID on macOS, numbering both identically (Chromium's `device/gamepad/raw_input_gamepad_device_win.cc` and `gamepad_device_mac.mm`; confirmed). Edge and other Chromium browsers share this code.

| HID usage | X | Y | Z | Rx | Ry | Rz | Slider | Dial | Wheel | Hat switch |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| Axis | a0 | a1 | a2 | a3 | a4 | a5 | a6 | a7 | a8 | a9 |

- **Axes:** index equals Generic Desktop usage − 0x30, up to 16 axes. Usages outside 0x30–0x39 (such as Simulation page Accelerator or Brake) take the first free index. Handling of duplicate usages (for example, two Sliders) is **unclear**: two readings of Chromium's source disagree on whether the second axis is dropped or placed in the next free slot. On macOS, input elements with usages below 0x30 (such as vendor-page fields) are skipped.
- **Hat:** the D-pad hat is a single axis (`a9`) resting above 1 (about +1.29). For a hat declared 0–7, the eight directions step clockwise from up in increments of 2/7: up −1, right −0.43, down +0.14, left +0.71, up-left +1 (derived).
- **Buttons:** index equals HID Button usage − 1, capped at 32 buttons. Buttons 33 and above never reach the page, hiding most of Simucube's and Asetek's 128 buttons, Fanatec's encoders, and rotary knobs on some rims.
- **Id:** `Gamepad.id` formats as `Name (Vendor: 046d Product: c24f)`.

All axis indices on this page follow this convention. Firefox on Windows produces the same indices.

### Chrome on Linux

Chrome on Linux reads the kernel's `joydev` interface rather than the HID descriptor (`gamepad_device_linux.cc`; confirmed), so indices depend on which kernel driver owns the device:

- **Axes** are packed in order of their ABS codes on the device. The kernel maps Slider to `ABS_THROTTLE` (6) and Dial to `ABS_RUDDER` (7).
- **Hat** is exposed as two axes (`ABS_HAT0X` and `ABS_HAT0Y`), each reporting −1, 0, or +1 and resting at 0. Because they sort after other ABS codes, they are usually the last two axes, so naive "wait for any moving axis" calibration can mistake them for pedals.
- **Buttons** are packed in key-code order.

Examples (derived):

| Setup | a0 | a1 | a2 | a3 | Hat |
| :-- | :-- | :-- | :-- | :-- | :-- |
| Logitech G29 with hid-lg4ff | steering | clutch | throttle | brake | a4, a5 |
| Thrustmaster base on hid-generic | steering | brake | throttle | clutch | a4, a5 |
| Thrustmaster base with hid-tmff2 | steering | clutch | throttle | brake | a4, a5 |

`hid-tmff2` replaces the report descriptor of the T300 (normal mode), TX, TS-PC, and TS-XW, which explains why the last two rows differ.

### Firefox

| OS | Axes | Hat | Buttons | Firefox source |
| :-- | :-- | :-- | :-- | :-- |
| Windows | Usage − 0x30, as Chrome | a9 | Usage − 1 | `WindowsGamepad.cpp`, `GamepadRemapping.cpp` |
| macOS | Descriptor element order, not usage; the Simulation page's Accelerator and Brake count as axes | Appended as an axis; rest value not checked | Element order | `CocoaGamepad.cpp` |
| Linux (evdev) | A device with BTN_GAMEPAD is remapped as a standard gamepad; any other in ABS-code order, packed | Two axes, as Chrome on Linux | Key-code order | `LinuxGamepad.cpp` |

All entries above are confirmed from Firefox's `dom/gamepad/` source. On macOS, Firefox's indices cannot be predicted from HID usages and must be learned by pressing. Firefox formats `Gamepad.id` as `046d-c24f-Name`.

### Safari

Not researched.

## Shared ids and split devices

Two quirks apply across brands.

**Shared vendor ids.** Several makers share a chip vendor's or registry's vendor id, so always match the full `vendor:product` pair, never the vendor id alone.

| Vendor id | Whose | Wheel devices on it |
| :-- | :-- | :-- |
| `0483` | STMicroelectronics | Simagic bases, rims and P1000 pedals; VRS |
| `16d0` | MCS, which resells product ids | Simucube; also unrelated gamepad adapters at `0d04`–`0d07` and `0a60` |
| `045b` | Hitachi | FFBeast |
| `1209` | pid.codes | OpenFFBoard, and Conspit's stock firmware |
| `1fc9` | NXP | SimXperience AccuForce Pro |
| `11ff` | Lite Star, an OEM | PXN, Ardor, Lite Star GT987 |
| `10c4` | Silicon Labs | Heusinkveld legacy pedals |
| `16c0` | V-USB | Leo Bodnar BU0836-LC |
| `cafe` | TinyUSB's example id | Simnet pedals |
| `1234:bead` | vJoy's default ids | Any Simagic base in compatibility mode |

**Vendor fallback.** A vendor id that only one sim-racing maker uses (`346e` MOZA, `0eb7` Fanatec, `3670` Simagic, `2433` Asetek, `3416` Cammus, `3514` Conspit) marks an unlisted product id as that maker's wheel gear (`WHEEL_MAKER_VENDORS` in `wheel-devices.ts`). It only says the device is wheel gear: its name still decides whether it steers, and a listed id, in any mode, always wins. Logitech and Thrustmaster are left out because they make gamepads too, and no shared id above ever counts.

**Split devices.** On several brands the rim enumerates as its own USB device, so paddles and buttons arrive on a separate `Gamepad` from steering:

- Asetek: rim `2433:f203` (single).
- Cammus in separate mode: rims `3416:1021` (confirmed) and `3416:1023` (single).
- Conspit: rim `3514:0007` (single).
- Simagic: the GT Neo rim `3670:0805` and the FX / FX Pro rim `0483:0529`, only in their USB modes.
- Simucube: a wireless rim's buttons come from the Link Hub, `16d0:0d66`, when connected (confirmed).

Standalone USB pedals, shifters, and handbrakes are always separate devices; plugged into a base, they appear on the base's axes and buttons. Input code should scan every connected device when looking for paddles or pedals.

## MOZA

MOZA Racing's vendor id is `346e`. Everything in this section comes from MOZA's integration notes (converted from DirectInput numbering) and is **confirmed**. The notes do not cover every MOZA product and list no rim ids: rim buttons arrive on the attached base.

### Ids

| Device | Kind | Default | Compatibility mode | Xbox mode |
| :-- | :-- | :-- | :-- | :-- |
| R16 | base | `346e:0000` | `346e:0010` | `346e:0018` |
| R21, R21 Ultra, R25 Ultra | base | `346e:0000` | `346e:0010` | `346e:0019` |
| R12 | base | `346e:0006` | `346e:0016` | `346e:001c` |
| R9 | base | `346e:0002` | `346e:0012` | `346e:001a` |
| R5 | base | `346e:0004` | `346e:0014` | `346e:001b` |
| R3 | base | `346e:0005` | `346e:0015` | `346e:0017` |
| CRP Pedals | pedals | `346e:0001` | `346e:0011` | — |
| SR-P Pedals | pedals | `346e:0003` | `346e:0011` | — |
| mBooster | pedals | `346e:0008` | `346e:0013` | — |
| Handbrake | handbrake | `346e:001f` | — | — |
| H Shifter | shifter | `346e:001e` | — | — |
| S Shifter | shifter | `346e:0023` | — | — |
| Universal Hub | accessory | `346e:0020` | — | — |
| E-Stop | accessory | `346e:0021` | — | — |
| Switches | accessory | `346e:0024` | — | — |
| CM2 Digital Dash | accessory | `346e:0025` | — | — |
| AB9 | flight base | `346e:1000` | — | `346e:1080` |
| AB6 | flight base | `346e:1002` | — | `346e:1082` |

- The R16, R21, R21 Ultra, and R25 Ultra share `0000` and `0010` (the R21 and both Ultras also share `0019`), and both pedal sets share `0011` in compatibility mode, so USB id alone cannot distinguish them.
- The AB9 and AB6 are force-feedback flight joysticks, not wheels, and the hub, E-Stop, switches, and dash are accessories rather than bases.

### Buttons

On the CS, GS, RS, FSR, ES and KS rims:

| Control | DirectInput (1-based) | Gamepad API |
| :-- | :-- | :-- |
| Left paddle (shift down) | 13 | b12 |
| Right paddle (shift up) | 14 | b13 |
| Left D-pad up | 5 | b4 |
| Left D-pad right | 6 | b5 |
| Left D-pad down | 7 | b6 |
| Left D-pad left | 8 | b7 |
| D-pad push (A on the ES) | 1 | b0 |

- The left D-pad reports as four buttons, not a hat. Button 1 is the D-pad push on the CS, GS, RS, FSR, and KS, and the A button on the ES.
- An R3 owner's readout confirms paddles on b12 and b13.
- Beyond the paddles and left D-pad, layouts vary by rim.
- These numbers apply to default ids; compatibility-mode and Xbox-mode ids have not been verified.

### Pedals and axes

A base with pedals plugged into it:

| Input | Usage | Axis |
| :-- | :-- | :-- |
| Steering | X | a0 |
| Clutch paddles, combined | Y | a1 |
| Throttle | Z | a2 |
| Clutch paddles, one each | Rx, Ry | a3, a4 |
| Brake | Rz | a5 |
| Clutch pedal | Slider | a6 |
| Handbrake | Dial | a7 |

Standalone USB CRP and SR-P pedals map throttle to Rx (a3), brake to Ry (a4), and clutch to Rz (a5). All MOZA pedals rest at the axis minimum (rest −1). MOZA's notes list no axes for the mBooster.

## Logitech

Logitech's vendor id is `046d`.

### Ids

| Id | Device | Kind | Mode | Status | Sources |
| :-- | :-- | :-- | :-- | :-- | :-- |
| `046d:c24f` | G29 | base | Native (PS3 switch position, after the mode switch) | confirmed | kernel, SDL, usb.ids |
| `046d:c260` | G29 | base | PS4 switch position | confirmed | usb.ids, SDL, game presets |
| `046d:c261` | G920 | base | Xbox mode at start-up; not HID | single | SDL |
| `046d:c262` | G920 | base | PC (HID++) | confirmed | kernel, g920-mac |
| `046d:c266` | G923 for PlayStation and PC | base | PC | confirmed | new-lg4ff, logitech-rs50-linux-driver |
| `046d:c267` | G923 for PlayStation and PC | base | PlayStation mode at start-up | confirmed | new-lg4ff, SDL, logitech-rs50-linux-driver |
| `046d:c26d` | G923 for Xbox and PC | base | Xbox mode at start-up | confirmed | logitech-rs50-linux-driver, SDL, linux-steering-wheels |
| `046d:c26e` | G923 for Xbox and PC | base | PC (HID++) | confirmed | kernel |
| `046d:c268` | G PRO for PlayStation and PC | base | PC | confirmed | SDL, oversteer, logitech-rs50-linux-driver |
| `046d:c269` | G PRO for PlayStation and PC | base | PS4 / PS5 mode | single | SDL |
| `046d:c272` | G PRO for Xbox and PC; also the RS50 in G PRO compatibility mode | base | PC | confirmed (G PRO), single (RS50) | logitech-rs50-linux-driver, rp-wheel-bridge, SDL, oversteer |
| `046d:c275` | RS50 (Xbox edition) | base | Start-up | single | logitech-rs50-linux-driver |
| `046d:c276` | RS50 | base | Native | confirmed | logitech-rs50-linux-driver, a driver database, game presets |
| `046d:c274` | RS50 | base | PlayStation mode | single | rs50_th8a |
| `046d:c26a` | G PRO pedals on their own USB | pedals | — | single | game presets |
| `046d:c26b` | RS H-Shifter on its own USB | shifter | — | single | logitech-rs50-linux-driver |
| `046d:c278` | RS Shifter & Handbrake on its own USB | shifter, handbrake | — | single | logitech-rs50-linux-driver |
| `046d:c273` | G Racing Adapter (pedals and a DB9 shifter to USB) | adapter | — | single | logitech-rs50-linux-driver |
| `046d:c294` | Driving Force / DF-EX; also any classic wheel in compatibility mode | base | Compatibility | confirmed | kernel |
| `046d:c298` | Driving Force Pro | base | Native | confirmed | kernel |
| `046d:c299` | G25 | base | Native | confirmed | kernel |
| `046d:c29a` | Driving Force GT | base | Native | confirmed | kernel |
| `046d:c29b` | G27 | base | Native | confirmed | kernel |
| `046d:c29c` | Speed Force Wireless (Wii) | base | — | confirmed | kernel |
| `046d:c295` | MOMO Force | base | — | confirmed | kernel |
| `046d:ca03` | MOMO Racing | base | — | confirmed | kernel |
| `046d:ca04` | Formula Vibration Feedback | base | — | confirmed | kernel |
| `046d:c293` | WingMan Formula Force GP | base | — | confirmed | kernel |

- The Driving Force Shifter has no USB port of its own: it plugs into the G29, G920, or G923 and reports gears as base buttons.
- One compatibility table lists the G25 as `c29b`, but the Linux kernel maps the G25 to `c299` and the G27 to `c29b`.

### Modes

- **Compatibility mode.** The Driving Force Pro, G25, G27, Driving Force GT, and G29 enumerate as `c294` until a driver sends the native-mode switch command (G HUB or Logitech Gaming Software on Windows and macOS; `lg4ff`, `new-lg4ff`, or `usb_modeswitch` on Linux). Until switched, the wheel uses the compatibility layout below.
- **Identifying a `c294` wheel.** `lg4ff` distinguishes models via `bcdDevice` (value / mask): Driving Force Pro `0x1000`/`0xf000`, G25 `0x1200`/`0xff00`, G27 `0x1230`/`0xfff0`, Driving Force GT `0x1300`/`0xff00`, G29 `0x1350`/`0xfff8` or `0x8900`/`0xff00`. Because neither the Gamepad API nor WebHID exposes `bcdDevice`, a browser only sees `c294` as a generic Logitech wheel in compatibility mode.
- **Start-up ids.** G920 `c261` → `c262`; G923 for Xbox `c26d` → `c26e`; G923 for PlayStation `c267` → `c266`; RS50 `c275` → `c276`. Because `c261` and `c26d` are Xbox (GIP) modes, the browser sees no HID device before switching.
- **PlayStation modes.** How `c260`, `c267`, and `c269` appear in a browser without G HUB is not found. In PlayStation mode, the G PRO (`c269`) sends a 64-byte DualShock 4-style report with steering and pedals in bytes 43–50 and pedals resting at `0xffff` when released, the inverse of `c272` (single, rp-wheel-bridge). Whether Chrome exposes those bytes as axes is unknown; they likely fall outside the usages Chrome reads.

### Buttons

**G29 (`c24f`) and G923 for PlayStation and PC (`c266`)** share a layout:

| b | Control | b | Control |
| :-- | :-- | :-- | :-- |
| 0 | Cross | 12–17 | Driving Force Shifter gears 1–6 |
| 1 | Square | 18 | Shifter reverse |
| 2 | Circle | 19 | Plus |
| 3 | Triangle | 20 | Minus |
| 4 | Right paddle | 21 | Red dial clockwise |
| 5 | Left paddle | 22 | Red dial anticlockwise |
| 6 | R2 | 23 | Enter (dial push) |
| 7 | L2 | 24 | PS |
| 8 | Share | a9 | D-pad (hat) |
| 9 | Options | | |
| 10 | R3 | | |
| 11 | L3 | | |

All confirmed: paddles by a G923 capture (logitech-rs50-linux-driver) and three games' presets; b0–11 and b19–24 by that capture, LogiWheelHost's G923 masks, pxn-g29-bridge's G29 list, and game presets; gears by two games' presets. Without a shifter attached, b12–18 exist in the report but never fire.

**G920 (`c262`):**

| b | Control | Status |
| :-- | :-- | :-- |
| 0–3 | A, B, X, Y | confirmed |
| 4 | Right paddle | confirmed |
| 5 | Left paddle | confirmed |
| 6 | Menu | single: a hardware capture (g920-mac); one game's presets have Menu and View the other way round |
| 7 | View | single, as b6 |
| 8 | RSB | confirmed |
| 9 | LSB | confirmed |
| 10 | Xbox | confirmed |
| 11 | Shifter reverse | confirmed |
| 12–17 | Shifter gears 1–6 | confirmed |
| a9 | D-pad (hat) | confirmed |

**G923 for Xbox and PC (`c26e`):** paddles b4 (right) and b5 (left) are confirmed. Reverse (b11), gears (b12–17), extra buttons from b18, and plus, minus, and the dial (b19–23) are single (game presets; the Gamepad API overlay G923-Visualizer shows the same reverse and gear indices). No source lists the face buttons separately; they are presumably identical to the G920.

**RS50 (`c276`) and G PRO (`c268`, `c272`):**

| b | Control | b | Control |
| :-- | :-- | :-- | :-- |
| 0 | A | 12–18 | RS H-Shifter gears 1–7 (on the base) |
| 1 | X | 19 | Unused |
| 2 | B | 20 | Shifter reverse |
| 3 | Y | 21 | Right encoder clockwise |
| 4 | Right paddle | 22 | Right encoder anticlockwise |
| 5 | Left paddle | 23 | Right encoder push |
| 6 | RT | 24 | Left encoder clockwise |
| 7 | LT | 25 | Left encoder anticlockwise |
| 8 | View / Camera | 26 | Left encoder push |
| 9 | Menu | 27 | G1 (Xbox / G button) |
| 10 | RSB | 28 | GL |
| 11 | LSB | 29 | GR |
| | | a9 | D-pad (hat) |

Confirmed by two hardware captures: logitech-rs50-linux-driver on an RS50 and rp-wheel-bridge on a `c272`. Note that X precedes B here, unlike on the G920. An RS Shifter & Handbrake connected to the base in sequential mode triggers paddles b4 and b5. The G PRO declares up to 92 buttons; Chrome exposes the first 32.

**G27 (`c29b`) and G25 (`c299`):**

| b | Control | b | Control |
| :-- | :-- | :-- | :-- |
| 0–3 | Shifter red buttons 1–4 (top row) | 14 | Reverse |
| 4 | Right paddle | 15–18 | Shifter black buttons |
| 5 | Left paddle | 19 | Wheel R2 |
| 6 | Wheel R1 | 20 | Wheel L2 |
| 7 | Wheel L1 | 21 | Wheel R3 |
| 8–13 | Gears 1–6 | 22 | Wheel L3 |
| | | a9 | Shifter D-pad (hat) |

Paddles are confirmed (three games' presets). All other buttons are single (one game's presets), and gears are a **conflict**: two open-source adapter descriptors (lgff_wheel_adapter, wheel-adapter) place gears 1–6 on b12–17, and the first puts reverse on b22. The same game's presets number non-paddle buttons differently on macOS. The G25 matches the G27 on b0–18, with only two wheel buttons (b6 right, b7 left).

**Driving Force GT (`c29a`):**

| b | Control | b | Control |
| :-- | :-- | :-- | :-- |
| 0 | Cross | 11 | L3 |
| 1 | Square | 12 | Sequential stick pulled back (upshift) |
| 2 | Circle | 13 | Sequential stick pushed forward (downshift) |
| 3 | Triangle | 14 | Return |
| 4 | Right paddle | 15 | Plus |
| 5 | Left paddle | 16 | Dial right |
| 6 | R2 | 17 | Dial left |
| 7 | L2 | 18 | Minus |
| 8 | Select | 19 | GT |
| 9 | Start | 20 | PS |
| 10 | R3 | | |

Paddles are confirmed (two games' presets). The remaining buttons come from one game's presets and match lgff_wheel_adapter's native report order for b0–20. Stick direction is single: lgff_wheel_adapter's field names and one game's presets assign b12 to pulling back, while another game's presets swap them, and no hardware capture was found.

**Compatibility mode (`c294`)**, single (one game's presets, for a G29 in its PS3 position):

| b | Control | b | Control |
| :-- | :-- | :-- | :-- |
| 0 | Square | 7 | R2 |
| 1 | Cross | 8 | Share |
| 2 | Circle | 9 | Options |
| 3 | Triangle | 10 | L3 |
| 4 | Left paddle | 11 | R3 |
| 5 | Right paddle | 12 | PS |
| 6 | L2 | | |

Paddles are swapped compared to native mode. Compatibility mode exposes 13 buttons and combines the pedals onto one axis.

**MOMO Force and MOMO Racing (`c295`, `ca03`):** shift down b0, shift up b1 (single, game presets).

**Accessories on their own USB** (single, logitech-rs50-linux-driver):

| Device | Buttons |
| :-- | :-- |
| RS H-Shifter (`c26b`) | Gears 1–7 on b0–6, reverse b7 |
| RS Shifter & Handbrake (`c278`) | Sequential mode: up b0, down b1 |
| G Racing Adapter (`c273`) | DB9 shifter gears from b0, reverse b6 as the driver lists it; the two overlap, so check on a device |

### Pedals and axes

| Device | Steering | Throttle | Brake | Clutch | Handbrake | Rest | Status |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| G29 (`c24f`), G923 for PlayStation (`c266`) | X a0 | Z a2 | Rz a5 | Y a1 | — | +1 | confirmed: logitech-rs50-linux-driver (G923), rustyAC, LogiWheelHost, renzu_steeringwheel (a Gamepad API reader), game presets |
| G920 (`c262`), G923 for Xbox (`c26e`) | X a0 | Y a1 | Z a2 | Rz a5 | — | +1 | confirmed: g920-mac, logitech-rs50-linux-driver, two Gamepad API overlays (G923-Visualizer, stream-racing-wheel), game presets |
| G PRO (`c268`, `c272`), RS50 (`c276`) | X a0 | Rx a3 | Ry a4 | Rz a5 | Z a2 (RS Shifter & Handbrake on the base) | −1 | confirmed: logitech-rs50-linux-driver, rp-wheel-bridge, game presets |
| G25 (`c299`), G27 (`c29b`) | X a0 | Z a2 | Rz a5 | Y a1 | — | +1 | single: lgff_wheel_adapter's descriptors (wheel-adapter agrees, from memory); one game's presets put the clutch on Slider |
| Driving Force GT (`c29a`), native | X a0 (14-bit) | Y a1 | Z a2 | — | — | +1 | single: lgff_wheel_adapter |
| Compatibility mode (`c294`) | X a0 | Combined on Y a1 | Combined on Y a1 | — | — | — | single: game presets |
| G Racing Adapter (`c273`) | — | Y a1 | Z a2 | Rx a3 | — | not found | single: logitech-rs50-linux-driver; 12-bit |
| RS Shifter & Handbrake (`c278`) | — | — | — | — | Z a2, 0–1023 | presumably −1 | single: logitech-rs50-linux-driver |

The G PRO's report also declares Y, Slider, and Dial, which remain idle.

**DirectInput presets do not match browsers.** Under Logitech's Windows driver, DirectInput remaps classic and Xbox wheels via OEM axis mapping to throttle on Y, brake on Rz, and clutch on Slider 0 (Slider 1 on G25/G27) (confirmed: locktolock and game presets). Chrome reads Raw Input and bypasses that remapping, so game presets for the G29, G920, G923, G25, and G27 do not match browser axes. The G PRO and RS50 are not remapped and match raw HID.

## Thrustmaster

Thrustmaster's vendor id is `044f`. Most Thrustmaster bases boot on a start-up id and only expose their native id and layout after a USB control request switches them; see [Start-up ids and mode switching](#start-up-ids-and-mode-switching).

### Ids

| Id | Device | Kind | Mode | Status | Sources |
| :-- | :-- | :-- | :-- | :-- | :-- |
| `044f:b65d` | "Thrustmaster FFB Wheel": the T150, T300, T500, TMX, TX and T128 pass through it; also a T150 or T300 on a Mac in its PS3 switch position | base | Start-up | confirmed | kernel, hid-tminit, tmdrv, oversteer, crossover-wheel |
| `044f:b664` | TX | base | Start-up (first id) | confirmed | tmdrv, hid-tminit |
| `044f:b67e` | TMX | base | Xbox (GIP) mode at plug-in; xpad drives it on Linux | confirmed | tmdrv, tmx-t150-panel, hid-tmx |
| `044f:b688` | TS-PC | base | Before its switch to `b689` | single | Thrustmaster-Wheel-MacOs |
| `044f:b691` | TS-XW | base | Start-up | confirmed | tmdrv |
| `044f:b69c` | Unknown, likely the T128 | base | Start-up | single | hid-tminit |
| `044f:b6a5` | Unknown | base | Start-up | single | SimRig |
| `044f:b669` | TX | base | Native | confirmed | tmdrv, hid-tmff2, oversteer |
| `044f:b677` | T150 | base | Native | confirmed | t150_driver, oversteer, crossover-wheel |
| `044f:b67f` | TMX | base | Native | confirmed | tmdrv, oversteer |
| `044f:b66e` | T300RS in PS3 normal mode (also the T300 Ferrari and Alcantara); the T-GT II per hid-tmff2 | base | Native | confirmed (T300), single (T-GT II) | hid-tmff2, oversteer, T300 macOS driver |
| `044f:b66f` | T300RS in PS3 advanced (F1) mode | base | Native | confirmed | hid-tmff2, oversteer |
| `044f:b66d` | T300RS in PS4 mode; also a T150 or T300 on a Mac in its PS4 switch position, and the T248's PlayStation mode 1 | base | PS4 mode, a report in the style of a DualShock 4 | confirmed (T300RS) | hid-tmff2, crossover-wheel, my-linux-t248r-panel |
| `044f:b69d` | T248 | base | PlayStation mode 2 | single | my-linux-t248r-panel |
| `044f:b65e` | T500RS | base | Native | confirmed | tmdrv, hid-tmff2, oversteer |
| `044f:b662` | T500RS with the F1 wheel | base | — | single | game presets |
| `044f:b684` | T-GT, T-GT II | base | PC | confirmed | actools, game presets |
| `044f:b681` | T-GT | base | A mode the PC does not support | single | game presets |
| `044f:b689` | TS-PC Racer | base | Native | confirmed | hid-tmff2, oversteer |
| `044f:b692` | TS-XW | base | Native | confirmed | tmdrv, hid-tmff2, oversteer |
| `044f:b696` | "Thrustmaster Advanced Mode Racer": the T248 in PC mode, the T128, and any base in Advanced mode with an SF1000 or Hypercar rim | base | Advanced | confirmed | Thrustmaster support pages, SF1000 firmware guide, EA forums, hid-tmff2 |
| `044f:b696` | T818, reportedly | base | — | single | EA forums |
| `044f:b6a1` | T598 | base | — | single | game presets |
| `044f:b660` | TH8A, TH8RS and TH8S shifters (product string "T500 RS Gear Shift") | shifter | — | confirmed (TH8S single) | rs50_th8a, my-linux-t248r-panel, gists, game presets |
| `044f:b698` | "TH8A Shifter" in one driver listing; not the TH8S, per my-linux-t248r-panel | shifter? | — | unclear | a driver database |
| `044f:b695` | TSS Handbrake | handbrake | — | confirmed | two games' presets |
| `044f:b678` | USB pedals of unclear identity: "T.Flight Rudder Pedals" in usb.ids, the T3PA or plain USB pedals in two games' presets | pedals | — | unclear | usb.ids, game presets |
| `044f:b371` | T-LCM pedals | pedals | — | confirmed | driver databases, gists |
| `044f:b370` | T-LCM Pro pedals | pedals | — | single (two driver databases, probably from one driver file) | driver databases |
| `044f:b668`, `044f:b66a` | T80, T80H | base | — | single | oversteer |
| `044f:b667`, `044f:b697` | T80 variants | base | — | single | game presets |

- **Not found:** the T818's dedicated id, any TH8S id other than `b660`, the T3PA's USB id, and whether the TS-PC Ferrari edition has its own id.
- **T248 `bcdDevice`:** `0x0249` T248R; `0x0248` and `0x0251` T248 (single, my-linux-t248r-panel). Neither the Gamepad API nor WebHID exposes `bcdDevice`.
- **T300 in PS4 mode (`b66d`):** exposes a gamepad descriptor rather than a wheel descriptor. Switch the base to its PC / PS3 position.

### Start-up ids and mode switching

A Thrustmaster base switches to its native id and layout only after receiving USB control request 83. On Windows, Thrustmaster's driver sends it. WebHID cannot send it because it is a USB vendor control request rather than a HID report.

The values tmdrv sends (confirmed):

| Base | Values sent | Ids in turn |
| :-- | :-- | :-- |
| TX | `0x0001`, then `0x0004` | `b664` → `b65d` → `b669` |
| TMX | `0x0001`, then `0x0007` | `b67e` → `b65d` → `b67f` |
| TS-XW | `0x000a` | `b691` → `b692` |
| T500RS | `0x0002` | `b65d` → `b65e` |

hid-tminit reads a model code at `b65d`, `b664` or `b69c` and picks the switch value from it (confirmed):

| Model code | Wheel | Switch value |
| :-- | :-- | :-- |
| `0x0002` | T500RS | `0x0002` |
| `0x0200`, `0x0203`, `0x0204`, `0x0206`, `0x0209` | T300RS variants | `0x0005` |
| `0x0306` | T150RS | `0x0006` |
| `0x000b` | T128 | — |

**Thrustmaster on macOS.** Because Thrustmaster has no macOS driver, a T150 or T300 stays on its start-up id (`b65d` in the PS3 switch position, `b66d` in PS4) unless a tool sends the mode switch to reach `b677` or `b66e` (confirmed: crossover-wheel, T300 macOS driver). On `b65d`, pedals are 8-bit vendor-page fields (page `0xff00`, usages `0x20`–`0x2b`), which Chrome on macOS skips, leaving only steering (12-bit X) and buttons visible (derived). The report also includes 8-bit Y, Z, and Rz fields of unknown purpose.

### Buttons

**Every base in native mode** (`b669`, `b677`, `b67f`, `b66e`, `b66f`, `b65e`, `b684`, `b689`, `b692`, `b696`): left paddle b0, right paddle b1, D-pad on the hat (a9). Confirmed across nine bases by game presets, two additional games' presets, and T150 (crossover-wheel) and T300 (T300 macOS driver) captures. Two exceptions place paddles on b4 and b5: the `b65d` start-up layout below and the T598 (`b6a1`: shift down b4, up b5; single, game presets).

**T150, T300 and T500 with a PlayStation-labelled rim, native mode:**

| b | Control | b | Control |
| :-- | :-- | :-- | :-- |
| 0 | Left paddle | 7 | Start / Options |
| 1 | Right paddle | 8 | R2 |
| 2 | Triangle | 9 | L2 |
| 3 | Square | 10 | L3 |
| 4 | Circle | 11 | R3 |
| 5 | Cross | 12 | PS |
| 6 | Select / Share | | |

Single (one game's presets); matches the T150 capture's paddles and PS button and the T248's first ten buttons.

**T248** (single, my-linux-t248r-panel):

| Control | b |
| :-- | :-- |
| Left paddle (−), right paddle (+) | b0, b1 |
| Triangle, Square, Circle, Cross | b2, b3, b4, b5 |
| Create, Options | b6, b7 |
| R2, L2 | b8, b9 |
| PS | b12 |
| L3, R3 | b21, b22 |
| Encoders | b10, b11, b13–20, b23, b24 |

**Start-up layout (`b65d`)**, like a DualShock 3 (single, game presets):

| b | Control | b | Control |
| :-- | :-- | :-- | :-- |
| 0 | Square | 7 | R2 |
| 1 | Cross | 8 | Select |
| 2 | Circle | 9 | Start |
| 3 | Triangle | 10 | L3 |
| 4 | Left paddle | 11 | R3 |
| 5 | Right paddle | 12 | PS |
| 6 | L2 | | |

**Advanced-mode rims (`b696`):** the T248 descriptor declares 26 buttons and the T300 advanced descriptor 25 (hid-tmff2); the SF1000 and Hypercar rims report 25 buttons plus the D-pad. Per-button mappings were not found.

**Accessories:**

| Device | Buttons | Status |
| :-- | :-- | :-- |
| TH8A (`b660`), H-pattern | Gears 1–7 on b0–6, reverse b7 | single (game presets) |
| TH8A / TH8S (`b660`), sequential | b8 down and b9 up (game presets), or b8 up and b9 down (my-linux-t248r-panel) | conflict |
| TSS Handbrake (`b695`), sequential | b0 down, b1 up | single |

### Pedals and axes

| Device | Steering | Throttle | Brake | Clutch | Rest | Status |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| Native bases with pedals on the base: T150, TMX, T300 (normal and advanced), T500, TX, TS-PC, T248, T-GT | X a0 | Rz a5 | Y a1 | Slider a6 | +1 | confirmed: T150 and T300 captures (10-bit, 1023 released), hid-tmff2's descriptors, game presets |
| Any T-series base on a Mac without a switch tool (`b65d`) | X a0 | — | — | — | — | derived: no pedals visible (see above) |
| TS-XW (`b692`) | X a0 | Rz a5 | Slider a6 or Y a1 | Y a1 or Slider a6 | +1 | conflict: two games' presets disagree |
| T598 (`b6a1`) | X a0 | Slider a6 | Y a1 | Rz a5 | not found | single: game presets |
| USB pedals (`b678`) | — | Rz a5 | Z a2 | Slider a6 | not found | single: game presets |
| T-LCM (`b371`), T-LCM Pro (`b370`) | — | not found | not found | not found | not found | — |

## Fanatec

Fanatec's vendor id is `0eb7` (listed as "Endor AG" in usb.ids).

### Ids

| Id | Device | Kind | Mode | Status | Sources |
| :-- | :-- | :-- | :-- | :-- | :-- |
| `0eb7:0020` | CSL DD, GT DD Pro, ClubSport DD | base (direct drive) | PC (red LED) | confirmed | hid-fanatecff, SDL, linux-steering-wheels |
| `0eb7:0020` | ClubSport DD+ | base (direct drive) | PC (red) | single | FanaBridge |
| `0eb7:0020` | GT DD Extreme | base (direct drive) | PC (red) | derived | inferred from the other direct-drive bases; not seen |
| `0eb7:0004` | ClubSport Wheel Base V2.5 | base (belt) | Native | confirmed | hid-fanatecff, SDL, oversteer |
| `0eb7:0004` | Any of the direct-drive bases above, "detected as a ClubSport Wheel Base V2.5" | base (direct drive) | PC compatibility (yellow) | confirmed | Fanatec manuals, hid-fanatecff issue log |
| `0eb7:0e07` | GT DD Pro | base | PlayStation (blue) | single | hid-fanatecff issue log |
| `0eb7:0e04` | GT DD Pro, "CSL E WB PS4 Comp. Mode" | base | PS4 compatibility (purple) | single | hid-fanatecff issue log |
| `0eb7:0005` | CSL Elite Wheel Base+ (PS4) | base (belt) | Native | confirmed | hid-fanatecff, SDL, oversteer |
| `0eb7:0e03` | CSL Elite Wheel Base | base (belt) | Native | confirmed | hid-fanatecff, SDL, oversteer |
| `0eb7:0001` | ClubSport Wheel Base V2 | base (belt) | Native | confirmed | hid-fanatecff, SDL, oversteer |
| `0eb7:038e` | ClubSport Wheel Base V1 | base (belt) | Native | single | SDL |
| `0eb7:0006` | Podium Wheel Base DD1 | base (direct drive) | Native | confirmed | hid-fanatecff, SDL, oversteer |
| `0eb7:0007` | Podium Wheel Base DD2 | base (direct drive) | Native | confirmed | hid-fanatecff, SDL, oversteer |
| `0eb7:0011` | CSR Elite / Forza Motorsport wheel | base (belt) | Native | confirmed | hid-fanatecff, SDL |
| `0eb7:0197` | Porsche 911 Turbo S, GT3 RS V2 and GT2 wheels | complete wheel (belt) | Native | confirmed | hid-fanatecff, SDL |
| `0eb7:183b` | ClubSport Pedals V3 on USB | pedals | — | confirmed | hid-fanatecff |
| `0eb7:6204` | CSL Elite Pedals on USB | pedals | — | confirmed | hid-fanatecff |
| `0eb7:6205` | CSL Pedals Load Cell on USB | pedals | — | confirmed | hid-fanatecff |
| `0eb7:6206` | CSL Pedals LC V2 ("CSL Elite Pedals LC V2") | pedals | — | confirmed | hid-fanatecff and its issue log |

- **Not found:** the newer Podium Wheel Base DD and DD+, the ClubSport USB Adapter (for pedals, shifters, or handbrakes), and Podium Pedals.
- **`0004` is ambiguous:** it is used by both a physical ClubSport V2.5 (belt) and any direct-drive base in compatibility mode, and in the one report seen the product string does not distinguish them. Direct-drive bases report "FANATEC Wheel" in both PC (`0020`) and compatibility (`0004`) modes, so `Gamepad.id` reads `FANATEC Wheel (Vendor: 0eb7 Product: 0020)`.
- **Pedals on USB.** CSL Pedals with the Load Cell Kit, CSL Elite Pedals V2, and ClubSport Pedals V3 / V3 Inverted have native USB ports; standard CSL Pedals require the ClubSport USB Adapter. On consoles, all of them work only through a base (Fanatec pedal FAQ; confirmed). Their product strings contain "Pedals".
- Pedals, shifters, and handbrakes plugged into the base have no USB id of their own and appear on the base's axes and buttons.
- FanaBridge's short PID table lists `0006` as "ClubSport V2 / V2.5", contradicting `hid-fanatecff`, SDL, and oversteer, which all identify `0006` as the Podium DD1. Follow the driver tables.

### Modes

The GT DD Pro, ClubSport DD+, and GT DD Extreme cycle modes with a short press of the power button, indicated by the LED (Fanatec manuals; confirmed): red for PC, yellow for PC compatibility (as a ClubSport Wheel Base V2.5), blue for PlayStation, and purple for PS4 compatibility (as a CSL Elite Wheel Base+ PS4).

### Rims

Rims have no USB id; all rim buttons arrive on the base's HID device. The base includes a rim-type byte (byte 30 of its 34-byte input report, per `hid-fanatecff`) that the Gamepad API cannot read.

Over WebHID, the base and rim can be queried through a vendor collection (FanaBridge's reverse-engineered protocol notes; single, untested in a browser). Its 64-byte reports use report id `0xff`. Sending `ff 08 01 ff` (push on change) or `ff 08 02` (report now) returns a report starting with `ff 08`: byte `0x02` is the base type (valid when byte `0x03` is 0), byte `0x18` is the attached rim or hub (0 none, `0xff` extended), and byte `0x1f` is the button module (0 none, 1 Podium Button Module Endurance, 2 Rally).

| Base type | Base |
| :-- | :-- |
| 1, 2 | ClubSport V2, V2.5 |
| 3, 4 | CSL Elite (rev 1.0, 1.1) |
| 5 | CSL Elite+ (PS4) |
| 6, 7, 8 | Podium DD1, DD1 (PS4), DD2 |
| 9 | GT DD Pro |
| 10 | CSL DD |
| 11 | ClubSport DD |
| 12 | ClubSport DD+ |
| 13, 14 | Podium Wheel Base DD, DD+ |
| 99 | ClubSport V1 |

| Code | Rim or hub | Code | Rim or hub |
| :-- | :-- | :-- | :-- |
| `0x01` | CS BMW M3 GT2 | `0x10` | GT DD Pro wheel |
| `0x02` | CS Formula Carbon | `0x11` | CSL Universal Hub |
| `0x03` | CS Porsche 918 RSR | `0x12` | CSL Elite WRC |
| `0x04` | CS Universal Hub | `0x13` | CS BMW M3 GT2 V2 |
| `0x06` | CS Universal Hub for Xbox One | `0x14` | CS RS |
| `0x07` | CSL Elite P1 for Xbox One | `0x15` | CS Universal Hub V2 |
| `0x08` | CSL Elite P1 for PS4 | `0x16` | CS F1 Esports V2 |
| `0x09` | CSL Elite McLaren GT3 V1.0 | `0x17` | Podium BMW M4 GT3 |
| `0x0a` | CS Formula V2 (and V2.5) | `0x18` | GT Steering Wheel Extreme |
| `0x0b` | CSL Elite McLaren GT3 V2 | `0x1b` | CSL Elite Porsche Vision GT |
| `0x0c` | Podium Hub | `0x1c` | CS Formula V3 |
| `0x0e` | Podium Bentley GT3 | `0x1d` | CSL GT3 |
| `0x0f` | Podium BMW M4 GT3 | `0x1e` | Wheel Hub ("Sideswipe") |

hid-fanatecff names some codes differently (`0x08` "CSL Steering Wheel P1 V2 / BMW", `0x10` and `0x18` "Podium DD GT / DD GT X") and has a second WRC code, `0x0d`.

### Buttons

In PC mode (confirmed by `hid-fanatecff`'s keymap, the ClubSport Formula V3 manual's PC column, and player readouts across four rims on the Fanatec forum, all in agreement):

| Button (1-based) | Control | Gamepad API |
| :-- | :-- | :-- |
| 1 | Square / X | b0 |
| 2 | Cross / A | b1 |
| 3 | Circle / B | b2 |
| 4 | Triangle / Y | b3 |
| 5 | Right paddle (shift up) | b4 |
| 6 | Left paddle (shift down) | b5 |
| 7 | R2 | b6 |
| 8 | L2 | b7 |
| 9 | Share / Create / View | b8 |
| 10 | Options / Menu | b9 |
| 11 | R3 | b10 |
| 12 | L3 | b11 |
| 13–20 | H-shifter on the base: reverse, gears 1–7 | b12–19 |
| 22 | PS / Xbox | b21 |
| 23, 24, 25 | FunkySwitch twist left, twist right, push | b22, b23, b24 |
| 26 | Analog stick push | b25 |
| 29, 30 | Sequential shifter on the base: down, up | b28, b29 |
| 31–34 | Rim toggle switches | b30, b31 (33 and 34 are past Chrome's cap) |
| 37–60 | Encoders and multi-position switches | not visible in Chrome |
| 97–100 | Formula V3 second FunkySwitch: right, left, down, up | not visible in Chrome |

- Paddles are 5 and 6 on the ClubSport BMW M3 GT2, original ClubSport Formula ("Black"), Porsche 918 RSR, McLaren GT3 V2, and Formula V3.
- **The McLaren GT3 V2 omits buttons 7 and 8** (numbering 1–6, 9–12, then higher), so b6 and b7 never fire on that rim.
- **The D-pad is a hat (`a9`), not buttons:** `evtest` on a CSL DD with McLaren GT3 and BMW GT2 rims shows `ABS_HAT0X` and `ABS_HAT0Y`, and the Formula V3 and Button Module Endurance manuals assign the D-pad no button numbers (confirmed).
- **Manual numbering varies; PC numbering is always 1-based.** The Porsche 918 RSR and McLaren GT3 V2 manuals count from 0 (printing paddles as 4 and 5), whereas the BMW M3 GT2 and Formula "Black" manuals count from 1. The Podium Button Module Endurance manual also counts from 0, and even adding 1 does not match the face-button keymap. Verify a manual's base index before relying on its numbers.
- On the GT DD Pro rim, the two coloured 5-way pads were reported non-functional in a game, suggesting high button indices like the Formula V3's second FunkySwitch (single).
- On Linux, `hid-fanatecff`'s `custom_button_mapping` option remaps buttons to gamepad codes; by default they stay in order.

### Pedals and axes

On the base in PC mode (layout confirmed by two evtest reports; which pedal is which is not):

| Usage | Range | Rest | Carries | Axis |
| :-- | :-- | :-- | :-- | :-- |
| X | 0–65535 | Centre | Steering | a0 |
| Y | 0–65535 | Maximum (+1) | A pedal | a1 |
| Z | 0–65535 | Maximum (+1) | A pedal | a2 |
| Rx | −128 to 128 | 0 | Rim analog stick, X | a3 |
| Ry | −128 to 128 | 0 | Rim analog stick, Y | a4 |
| Rz | 0–65535 | Maximum (+1) | A pedal | a5 |
| Slider | 0–255 | 255 | Not known (a handbrake or an analog paddle?) | a6 |
| Dial | −128 to 127 | 0 | Not known | a7 |
| Hat | — | Centred | D-pad | a9 |

Linux also exposes an `ABS_MISC` axis (0–255, seen at 3 or 8) of unknown HID usage and purpose.

**Pedal assignment: conflict.** `oversteer` does not remap Fanatec axes and assumes Y clutch, Z throttle, and Rz brake, yet a Podium DD1 owner testing base-connected pedals saw brake on the clutch bar and throttle on the brake bar.

**Pedals on USB** enumerate as a separate joystick with throttle on X and brake on Y, decreasing as pressed (single: one player's forum post and screenshot). Clutch is presumably Z (not confirmed).

The Fanatec SDK communicates with Fanatec's USB filter driver for LEDs, displays, and FullForce; it does not alter the HID input browsers read.

## Simagic

| Id | Device | Kind | Mode | Status | Sources |
| :-- | :-- | :-- | :-- | :-- | :-- |
| `0483:0522` | Alpha, Alpha Mini, Alpha U, M10 (all share it) | base | Normal | confirmed | SDL, simagic-ff, linux-steering-wheels |
| `3670:0500` | Alpha EVO Sport | base | Normal | confirmed id; name single | simagic-ff, linux-steering-wheels |
| `3670:0501` | Alpha EVO | base | Normal | confirmed id; name single | simagic-ff, linux-steering-wheels |
| `3670:0502` | Alpha EVO Pro | base | Normal | confirmed id; name single | simagic-ff, linux-steering-wheels |
| `1234:bead` | Any Simagic base | base | Compatibility mode | single | simagic-ff |
| `3670:0805` | GT Neo rim on its own USB ("GT Neo") | rim | Only when the base powers up with rim button 3 held | confirmed id; mode single | fx-unleashed, monocoque |
| `0483:0529` | FX / FX Pro rim on its own USB ("FX Pro Wheel"; the product string tells them apart) | rim | Only with the rim's USB cable plugged in; its buttons then reach the PC through this device, not the base | single | fx-unleashed |
| `0483:0525` | P1000 pedals | pedals | USB mode (switched by hand) | confirmed | pedal-curve-lab, iHaptics, monocoque |
| `3670:0902` | P2000 pedals | pedals | USB | single | iHaptics |
| `3670:0903` | P500 pedals | pedals | USB | single | iHaptics |
| `3670:0905` | P700 pedals | pedals | USB | single | iHaptics |

- `0483` is STMicroelectronics' vendor id, shared with VRS and others: always match the `vendor:product` pair.
- **Compatibility mode uses vJoy's default id (`1234:bead`).** Software that ignores virtual joysticks by id or name may skip a Simagic base in this mode. Its `Gamepad.id` string in compatibility mode is unknown.
- Quick-release rims (GT Neo, GT1, FX, and others) report through the base's HID device (`simagic-ff`).
- When attached to the base, the rim connects wirelessly over 2.4 GHz using 8-byte packets with 32 button bits and up to two 7-bit clutch-paddle axes (0–127) (single, simagic-arduino-poc). How the base maps those bits into its own HID report is undocumented.

### Buttons

**Through the base: not found.** Simagic's GT Neo, GT1, and P1000 manuals include no button-number tables, and one player reported mappings shifting between a GT Neo and a GT Hub (anecdotal).

**FX Pro on its own USB** (`0483:0529`; single: one owner's 40-button capture with stock software):

| Control | 1-based | Gamepad API |
| :-- | :-- | :-- |
| Right paddle (shift up) | 13 | b12 |
| Left paddle (shift down) | 14 | b13 |
| Funky switch up, down, left, right, push | 29, 28, 25, 30, 26 | b28, b27, b24, b29, b25 |
| Funky switch turn | 15, 16 | b14, b15 |
| TC +, − | 10, 9 | b9, b8 |
| ABS +, − | 12, 11 | b11, b10 |
| BB +, − | 18, 17 | b17, b16 |
| MAP +, − | 32, 31 | b31, b30 |
| DIFF +, − | 22, 23 | b21, b22 |
| Face buttons | 1–8, 19–21 | b0–7, b18–20 |
| Clutch paddles in button mode: left, right | 24, 27 | b23, b26 |
| Rollers | 33–40 | not visible in Chrome |

By default, the clutch paddles report as two axes. Whether the base uses the same button numbers when the FX Pro runs wirelessly is unknown.

### Pedals and axes

- **P1000 on USB:** report `0x01` exposes three 16-bit axes, Rz, Ry, and Rx (a5, a4, a3), scaled 0–4095 after the pedal's internal curve (single, pedal-curve-lab). Individual pedal assignments are not stated.
- Axis mapping for pedals plugged into the base is unknown.
- Steering is presumably X (a0); SDL lists the bases as wheels, but no descriptor confirms the axis.

## Simucube

| Id | Device | Kind | Status | Sources |
| :-- | :-- | :-- | :-- | :-- |
| `16d0:0d5a` | Simucube 1 ("SimuCUBE") | base | confirmed | Simucube developer docs, Granite Devices wiki, SDL |
| `16d0:0d61` | Simucube 2 Sport | base | confirmed | as above |
| `16d0:0d60` | Simucube 2 Pro | base | confirmed | as above |
| `16d0:0d5f` | Simucube 2 Ultimate | base | confirmed | as above |
| `16d0:0d66` | Simucube Link Hub ("SC-Link") | hub for pedals and wireless rims | confirmed | Simucube developer docs |

- The Simucube 3 base's USB id is undocumented.
- `16d0` belongs to MCS, which resells product ids: SDL's controller database includes unrelated gamepad adapters at `16d0:0d04`–`0d07` and `16d0:0a60`. Match the full pair.

**Axes** (Simucube developer docs; confirmed):

- X (a0) is steering, unsigned 16-bit.
- Y (a1) is unsigned 16-bit and **idles at centre**; players can assign a pedal or handbrake to it, so never infer a pedal from its rest value. Simucube advises against using X and Y for menu navigation.
- Six additional unsigned 16-bit axes carry Simucube-compatible pedals, handbrakes, or wireless-rim clutch paddles, all player-assigned. Their HID usages are undocumented; if two share the Slider usage, Chrome drops one.

**Buttons: no fixed layout** (confirmed). Simucube Tuner maps each physical rim button to one of 128 per-wheel slots under user-defined labels (such as "Gear Shift Up"); those labels travel via the Simucube Link API, not HID. Only slots 1–32 reach a browser, so browsers cannot assume fixed numbers for any Simucube button, including third-party wireless rims (Ascher, Cube Controls, Gomez).

**Wireless rims and the Link Hub.** When a Link Hub (`16d0:0d66`) is connected, wireless rim buttons arrive from the hub rather than the base (Simucube `sc-api` documentation; confirmed). The hub enumerates as a game controller with 128 buttons and 8 axes. ActivePedal reports force for brake and position for throttle or clutch through the hub; axis assignments per role are undocumented.

## Asetek

Asetek SimSports' vendor id is `2433`.

| Id | Device | Kind | Status | Sources |
| :-- | :-- | :-- | :-- | :-- |
| `2433:f300` | Invicta | base | confirmed | kernel, SDL |
| `2433:f301` | Forte | base | confirmed | kernel, SDL |
| `2433:f303` | La Prima | base | confirmed | kernel, SDL |
| `2433:f306` | Tony Kanaan edition | base | confirmed | kernel, SDL |
| `2433:f203` | La Prima steering wheel | rim, its own USB device | single | asetek_wheelbase_cli |

- **The rim is a separate HID device**, so paddles and buttons arrive on a second `Gamepad` rather than the base. Forte and Invicta rims also have distinct ids (not found).
- **Pedals:** ids not found.
- **La Prima base descriptor** (single, asetek_wheelbase_cli): report 4 with X, Y, Z, Rx, Ry, Rz, Slider, and Dial (all 0–65535), 128 buttons, and **no hat**.
- Bases require enabling "high torque mode" after power-up and may boot-loop on Linux (`linux-steering-wheels`).

## Cammus

Cammus's vendor id is `3416`.

| Id | Device | Kind | Status | Sources |
| :-- | :-- | :-- | :-- | :-- |
| `3416:0301` | C5 | base | confirmed | kernel, SDL, oversteer |
| `3416:0302` | C12 | base | confirmed | kernel, SDL |
| `3416:1021` | C5 steering wheel | rim, its own USB device | confirmed | fh6-cammus-c5, cammus-simhub-plugin |
| `3416:1023` | C12 steering wheel | rim, its own USB device | single | cammus-simhub-plugin |
| `3416:1018` | CP5 pedals | pedals | single | fh6-cammus-c5 |

LC100 and other Cammus pedals: not found.

**Separate mode.** In Cammus's separate mode, a C5 rig enumerates as three game controllers (single: one owner, `fh6-cammus-c5`, 0-based as reported by `Windows.Gaming.Input`):

- **Base `0301`:** steering on a0 and force feedback; no buttons.
- **Rim `1021`:** every button and knob.
  - Paddles: left b8 (shift down), right b9 (shift up).
  - Two button-based D-pads (no hat): left D-pad up b10, left b11, down b12, right b13; right D-pad up b18, left b19, down b20, right b21. Their centre pushes duplicate b0 and b18.
  - Other buttons: b0–7 and b14–17.
  - Rotary knobs as button pairs: b24 / b25, b38 / b39, b48 / b49. The last two pairs exceed Chrome's 32-button cap.
- **Pedals `1018`:** throttle a0, brake a1, clutch a2. They enumerate only if connected before the base powers on.

Whether Cammus has a mode that routes the rim through the base (and its button numbers there): not found.

## Conspit

Conspit's vendor id is `3514`. All entries below are single (one owner's rig, documented by `conspit-linux-configurator`).

| Id | Device | Kind | Status |
| :-- | :-- | :-- | :-- |
| `3514:0301` | Ares (a Platinum 20 Nm unit seen) | base | single |
| `3514:0300` | The base's second microcontroller: a vendor HID dash channel, no buttons or axes | not a controller | single |
| `3514:0005` | CPP.LITE pedals | pedals | single |
| `3514:0007` | H.AO steering wheel | rim, its own USB device (plus a serial port) | single |
| `1209:ffb0` | Ares on its stock firmware, before Conspit's own ids | base | confirmed (the id is OpenFFBoard's) |

- The Ares runs essentially stock OpenFFBoard 1.15 firmware under Conspit's ids, so the [OpenFFBoard layout](#other-devices) likely applies.
- **H.AO rim:** exposes buttons plus 7 analog axes, including 6 Hall-sensor paddles reporting as axes rather than buttons.
- **CPP.LITE pedals:** declare Rx, Y, and Z; the pedal settings label x throttle, y brake, and z clutch, so axes are likely throttle Rx (a3), brake Y (a1), and clutch Z (a2) (derived). Range is 0–4095, with throttle resting at 0 (minimum) once calibrated.
- Conspit pedals, handbrakes, and Hall shifters expose no buttons, so Linux does not classify them as joysticks without a udev rule, and Chrome on Linux may omit them.
- Other Conspit ids (Ares Apex, CPP.EVO, shifters, handbrake): not found.

## VRS

VRS uses STMicroelectronics' shared vendor id (`0483`): match the full pair.

| Id | Device | Kind | Status | Sources |
| :-- | :-- | :-- | :-- | :-- |
| `0483:a355` | DirectForce Pro (including the uDFP20, DFP15 and DFP20) | base | confirmed | kernel, SDL, linux-steering-wheels |
| `0483:a44c` | "VRS R295 steering wheel joystick" | unclear | confirmed id | kernel |
| `0483:cb52` | A second VRS base id, seen in SDK strings | base? | single | vrs-config |

- The Linux kernel continuously polls `a44c` to prevent it from rebooting every 8–10 seconds.
- DirectForce Pro pedals (standalone USB control box): id not found.
- Some DirectForce Pro units have a power-saving mode that temporarily disables force feedback without affecting inputs (`linux-steering-wheels`).
- Buttons and axes: not found.

## PXN

| Id | Device | Status | Sources |
| :-- | :-- | :-- | :-- |
| `11ff:3245` | V10 and V99 (product string "PXN-V99") | confirmed | kernel, universal-pidff issue log, game presets |
| `11ff:1212` | V12 | confirmed | kernel |
| `11ff:1112` | V12 Lite | confirmed | kernel |
| `11ff:1211` | V12 Lite 2 | confirmed | kernel |
| `11ff:2141` | Lite Star GT987 | confirmed | kernel |
| `36e6:400f` | VD6 | confirmed | SDL, linux-steering-wheels |
| `36e6:400b` | V10 Pro | confirmed | universal-pidff issue log, pxn-v10-pro-tuner-mac |
| `36e6:400d` | VD4 | single | SimRig |
| `11ff:0511` | V900 (XInput, not HID) | confirmed | kernel (xpad) |
| `0079:1864` | V900 in another mode | single | SDL |
| `11ff:3501` | "IMOLA FFB WHEEL 3401" | single | game presets |
| `11ff:f045` | Ardor Silverstone V2 (not PXN) | single | linux-steering-wheels |

- `11ff` belongs to the OEM Lite Star and is shared by other brands (Ardor, GT987): do not treat it as PXN-specific.
- PXN wheels also expose keyboard and mouse interfaces.
- The Linux kernel drives every Lite Star id above with `hid-universal-pidff` and a quirk that converts periodic force-feedback effects to sine waves.
- **Not found:** the VD10's id, and standalone USB ids for PXN pedals.

**Buttons** (single, game presets):

| Control | V10, V99 | V12, V12 Lite |
| :-- | :-- | :-- |
| Shift down | b4 | b30 |
| Shift up | b5 | b31 |
| Gears 1–6 | b16–21 | b16–21 |
| Reverse | b22 | b22 |
| Confirm | b0 | — |
| Back | b1 | — |
| Menu | b8 | — |
| D-pad | hat (a9) | — |

The V12's paddles sit on the last two slots of Chrome's 32-button limit.

**Axes** (single, game presets): steering X (a0), throttle Z (a2), brake Rz (a5), clutch Slider (a6), resting at −1.

## Turtle Beach

| Id | Device | Status | Sources |
| :-- | :-- | :-- | :-- |
| `10f5:7077` | VelocityOne Race | confirmed | kernel, game presets |
| `10f5:7096` | VelocityOne Multi-Shift (shifter) | single | hid-tbvoms |

`10f5:7084` and `10f5:7085` are VelocityOne Flight devices, not wheels.

**Buttons** (single, game presets): shift down b4, shift up b5, confirm b0, back b1, menu b11, D-pad on the hat (a9).

**Axes** (single, game presets): steering X (a0), throttle Rx (a3), brake Ry (a4), clutch Rz (a5), resting at −1.

## Hori

- **Racing Wheel Overdrive (Xbox Series):** `0f0d:0151` and `0f0d:0152` (confirmed, kernel `xpad` driver). This is an Xbox (GIP) device, not HID. On Windows it appears in browsers, if at all, as a standard XInput gamepad with no vendor or product id in `Gamepad.id`. On Linux, `xpad` exposes `BTN_GAMEPAD`, causing Firefox to remap it as a standard gamepad.
- **Racing Wheel Apex** (SPF-004U wired, SPF-022U wireless): uses XInput in PC mode and also appears as a standard gamepad with no vendor or product id. USB id: not found.

**XInput wheels in general** (PXN V900, Hori wheels, possibly a G920 in Xbox mode) typically follow this layout (derived, unverified on hardware):

| Control | Standard-gamepad input |
| :-- | :-- |
| Steering | Left stick X (a0) |
| Throttle | `buttons[7].value` (RT) |
| Brake | `buttons[6].value` (LT) |
| Paddles | Usually LB and RB (b4, b5) |
| Clutch | None |

## Other devices

| Id | Device | Kind | Status | Sources |
| :-- | :-- | :-- | :-- | :-- |
| `045b:59d7` | FFBeast Wheel | base | confirmed | kernel |
| `045b:58f9` | FFBeast Joystick | joystick, not a wheel | confirmed | kernel |
| `045b:5968` | FFBeast Rudder | rudder pedals, not a wheel | confirmed | kernel |
| `1209:ffb0` | OpenFFBoard (also Conspit's stock firmware) | base (DIY) | confirmed | SDL, oversteer, universal-pidff, conspit-linux-configurator |
| `1fc9:804c` | SimXperience AccuForce Pro | base | single | linux-steering-wheels |
| `1dd2:*` | Leo Bodnar boards (BU0836, SLI) | button and axis boards | vendor id confirmed; product ids not researched | usb.ids |
| `16c0:05b7` | Leo Bodnar BU0836-LC load-cell interface (seen in a handbrake) | handbrake or pedal board | single | OpenPedalControl |
| `10c4:8b02` | Heusinkveld legacy Pro / Ultimate pedals ("HE SIM PEDALS": 7 axes, 12 buttons) | pedals | single | OpenPedalControl |
| `cafe:a301` | Simnet pedals | pedals | single | monocoque |

- Every vendor id above except Leo Bodnar's `1dd2` is shared: `045b` (Hitachi), `1209` (pid.codes), `1fc9` (NXP), `16c0` (V-USB), `10c4` (Silicon Labs), and `cafe` (TinyUSB example id). Match the full pair. Heusinkveld's pedal bootloader shares the pedals' id.
- **OpenFFBoard report layout** (firmware source; confirmed): report 1 contains 64 buttons followed by 8 signed 16-bit axes (−32767 to 32767) declared as X, Y, Z, Rx, Ry, Rz, Dial, and Slider, with no hat. Chrome orders axes by usage, placing Slider on a6 and Dial on a7 regardless of declaration order, and exposes only buttons 1–32. Steering defaults to a0; all other axes and buttons are builder-configured.
- **Leo Bodnar boards** are generic: inputs match whatever the builder wired.
- **Not found:** Heusinkveld Sprint and Ultimate+ pedals, Heusinkveld handbrake, AccuForce buttons and axes, and standalone USB button-box rims from Ascher, Cube Controls, Gomez, and Sim-Lab (on Simucube they connect wirelessly and are mapped in Tuner without fixed numbers).

## Open questions

| Hardware | Open question | What would settle it |
| :-- | :-- | :-- |
| Logitech G27, G25 | Gears on b8–13 or b12–17, reverse on b14 or b22; pedal axes not captured | A Chrome readout of a G27 with its shifter: each gear, reverse, the paddles and each pedal |
| Logitech G PRO (`c269`), RS50 (`c274`) | Whether Chrome shows any wheel or pedal axes in PlayStation mode | A Chrome readout in PlayStation mode |
| Logitech start-up and PlayStation ids | What `c260`, `c267` and `c269` look like without G HUB, and whether a G920 or G923 for Xbox shows up at all before it is switched | `Gamepad.id` and a readout on a computer without G HUB |
| Logitech compatibility mode (`c294`) | The layout rests on one game's presets; whether a G25, G27 or Driving Force GT in this mode matches a G29 | A readout of a classic wheel before G HUB switches it |
| Logitech G923 for Xbox (`c26e`) | Face buttons and extra buttons beyond b4, b5 and b11–23 | A readout pressing every button |
| Logitech and Thrustmaster | What G HUB's and the Thrustmaster control panel's combined-pedal options do to the axes | A readout with the option on and off |
| Thrustmaster on a Mac (`b65d`) | What the 8-bit Y, Z and Rz fields carry | A Chrome readout on a Mac with a T150 or T300, pressing each pedal |
| Thrustmaster TS-XW (`b692`) | Brake and clutch on Y or Slider | A readout pressing the brake, then the clutch |
| Thrustmaster T598 (`b6a1`) | Id, paddles on b4 / b5, and axes all rest on one game's presets | `Gamepad.id` and a readout |
| Thrustmaster T818 | Its own id, and whether it reports `b696` | `Gamepad.id` |
| Thrustmaster `b678` | Which pedals: the T3PA over USB, T-Pedals, or the T.Flight Rudder Pedals | `Gamepad.id` from a Thrustmaster pedal set on its own USB |
| Thrustmaster T-LCM, T-LCM Pro | Axes and rest direction | A readout pressing each pedal |
| Thrustmaster SF1000, Hypercar rims | Button numbers in Advanced mode | A readout pressing each button, or the rim manual's button table |
| Thrustmaster TH8A, TH8S | Sequential mode: is b8 up or down? | A readout pushing the lever forward |
| Thrustmaster T-GT II | `b66e` or `b684`, and in which mode | `Gamepad.id` in each mode |
| Fanatec, pedals on the base | Which of Y, Z and Rz is throttle, brake and clutch; what Slider, Dial and the extra axis carry | One readout from a direct-drive base with three pedals on it |
| Fanatec, pedals on USB | The clutch axis and which way the axes move; the ClubSport USB Adapter's and Podium Pedals' ids | `Gamepad.id` and a readout of a USB pedal set |
| Fanatec compatibility and console modes | Whether `0004` on a direct-drive base can be told from a real ClubSport V2.5 by name; whether the button numbers hold in `0004`, `0e07` and `0e04` | `Gamepad.id` and a readout in each mode |
| Fanatec ids | GT DD Extreme and ClubSport DD+ on `0020`; the Podium Wheel Base DD and DD+ ids; whether the system report answers over WebHID in Chrome | `Gamepad.id`, and a WebHID test on a Fanatec base |
| Simagic | Button numbers through the base; the base's axes; where pedals on the base land; which P1000 axis is which pedal; handbrake, DS-8X and shifter ids; `Gamepad.id` in compatibility mode; the FX Pro paddles rest on one capture | A readout of a base with a rim and pedals on it, and `Gamepad.id` of each accessory |
| Simucube 3 | The base's id, whether steering is on the base, and which HID usages the six pedal axes use | `Gamepad.id` and a readout |
| Asetek | Forte and Invicta rim ids, pedal ids, and the rims' button numbers | `Gamepad.id` of each device and a rim readout |
| Cammus | The C5 rim's numbers rest on one owner; the C12 rim's numbers; whether any mode puts the rim on the base | A rim readout |
| Conspit | CPP.LITE axis roles are inferred; other Conspit ids | `Gamepad.id` and a readout of each device |
| PXN | VD4 and VD10 ids; pedals on their own USB; the V10 / V99 axes rest on one game's presets | `Gamepad.id` and a readout |
| Hori | The Apex's id; how an Xbox (GIP) wheel such as the Overdrive shows in Chrome on Windows | `Gamepad.id` |
| VRS, Heusinkveld, AccuForce, Leo Bodnar | VRS pedals and the R295; newer Heusinkveld pedals; AccuForce buttons and axes; Leo Bodnar's own product ids | `Gamepad.id` and a readout |
| Firefox on macOS | The hat's rest value | A Firefox readout on a Mac |
| Safari | Everything | A Safari readout of any wheel |

## Sending a readout

Owners of any of these wheels can help resolve the open questions. Open a Gamepad API tester in your browser and file a [wheel report](https://github.com/librecorsa/librecorsa/issues/new?template=wheel-report.yml) including:

- your browser and operating system;
- `Gamepad.id` verbatim for every device the wheel exposes (base, rim, pedals, shifter);
- the active mode (PC, compatibility, PlayStation, Xbox, or Advanced) and fitted rim;
- the `buttons[n]` index triggered by each control (paddles, D-pad, face buttons, shifter gears);
- the `axes[n]` index and resting / fully pressed values for steering, throttle, brake, clutch, and handbrake.

## Sources

Only factual data (USB ids, button and axis numbers, and axis names) was drawn from these sources; no code or comments were copied.

### Browsers, kernel and libraries

| Source | URL | Licence |
| :-- | :-- | :-- |
| Chromium `device/gamepad/` | https://source.chromium.org/chromium/chromium/src/+/main:device/gamepad/ | BSD-3-Clause |
| Firefox `dom/gamepad/` | https://searchfox.org/mozilla-central/source/dom/gamepad/ | MPL-2.0 |
| Linux kernel (`drivers/hid/`: `hid-ids.h`, `hid-lg4ff.c`, `hid-logitech-hidpp.c`, `hid-thrustmaster.c`, `hid-universal-pidff.c`, `hid-quirks.c`; `drivers/input/joystick/xpad.c`) | https://github.com/torvalds/linux/tree/master/drivers/hid | GPL-2.0 |
| SDL (`SDL_joystick.c`, `controller_list.h`) | https://github.com/libsdl-org/SDL | Zlib |
| SDL_GameControllerDB | https://github.com/mdqinc/SDL_GameControllerDB | Zlib |
| usb.ids | http://www.linux-usb.org/usb.ids | GPL-2.0-or-later or BSD-3-Clause |

### Drivers, tools and hardware captures

| Source | URL | Licence |
| :-- | :-- | :-- |
| new-lg4ff | https://github.com/berarma/new-lg4ff | GPL-2.0 |
| oversteer | https://github.com/berarma/oversteer | GPL-3.0 |
| logitech-rs50-linux-driver | https://github.com/mescon/logitech-rs50-linux-driver | GPL-2.0 |
| g920-mac | https://github.com/erikg/g920-mac | GPL-2.0 |
| rp-wheel-bridge | https://github.com/ghj1214kr/rp-wheel-bridge | Apache-2.0 or MIT |
| lgff_wheel_adapter | https://github.com/sonik-br/lgff_wheel_adapter | GPL-3.0 |
| wheel-adapter | https://github.com/jfedor2/wheel-adapter | MIT |
| LogiWheelHost | https://github.com/botsofcog/LogiWheelHost | MIT |
| locktolock | https://github.com/lngforgotten/locktolock | MIT |
| pxn-g29-bridge | https://github.com/dougneves/pxn-g29-bridge | MIT |
| G923-Visualizer | https://github.com/Planda64/G923-Visualizer | no licence file |
| stream-racing-wheel | https://github.com/joetex/stream-racing-wheel | no licence file |
| renzu_steeringwheel | https://github.com/renzuzu/renzu_steeringwheel | GPL-3.0 |
| rustyAC | https://github.com/thesupersupersigma/rustyAC | Apache-2.0 |
| rs50_th8a | https://github.com/lukily89757/rs50_th8a | MIT |
| hid-tmff2 | https://github.com/Kimplul/hid-tmff2 | GPL-3.0 |
| hid-tminit | https://github.com/Kimplul/hid-tminit | GPL-2.0 |
| tmdrv | https://github.com/her001/tmdrv | GPL-3.0 |
| t150_driver | https://github.com/scarburato/t150_driver | GPL-2.0 |
| crossover-wheel | https://github.com/renaudallard/crossover-wheel | BSD-2-Clause |
| T300 macOS driver | https://github.com/Akellacom/thrustmaster_t300rs_gt_macos_driver | no licence file |
| my-linux-t248r-panel | https://github.com/Tapuuk/my-linux-t248r-panel | MIT |
| tmx-t150-panel | https://github.com/reiokr/tmx-t150-panel | licence not identified |
| hid-tmx | https://github.com/PhrolovaMoe/hid-tmx | licence not identified |
| Thrustmaster-Wheel-MacOs | https://github.com/Mr-Plus/Thrustmaster-Wheel-MacOs | no licence file |
| actools | https://github.com/gro-ove/actools | MS-PL |
| hid-fanatecff (driver and issue log) | https://github.com/gotzl/hid-fanatecff | GPL-2.0 |
| FanaBridge | https://github.com/kelchm/FanaBridge | MIT |
| simagic-ff | https://github.com/JacKeTUs/simagic-ff | GPL-2.0 |
| fx-unleashed | https://github.com/fxunleashed/fx-unleashed | GPL-3.0 |
| simagic-arduino-poc | https://github.com/Kegetys/simagic-arduino-poc | no licence file |
| pedal-curve-lab | https://github.com/fredmayor88/pedal-curve-lab | AGPL-3.0 |
| iHaptics | https://github.com/hammer-is/iHaptics | no licence file |
| monocoque | https://github.com/Spacefreak18/monocoque | GPL-3.0 |
| sc-api | https://github.com/Simucube/sc-api | MIT |
| asetek_wheelbase_cli | https://github.com/moonrail/asetek_wheelbase_cli | MIT |
| fh6-cammus-c5 | https://github.com/d4g/fh6-cammus-c5 | Unlicense |
| cammus-simhub-plugin | https://github.com/giantorth/cammus-simhub-plugin | no licence file |
| conspit-linux-configurator | https://github.com/juliscreudo/conspit-linux-configurator | GPL-3.0 |
| OpenFFBoard | https://github.com/Ultrawipf/OpenFFBoard | MIT |
| vrs-config | https://github.com/ansega81/vrs-config | MIT |
| OpenPedalControl | https://github.com/IIPoliII/OpenPedalControl | MIT |
| universal-pidff (driver and issue log) | https://github.com/JacKeTUs/universal-pidff | GPL-2.0 |
| linux-steering-wheels | https://github.com/JacKeTUs/linux-steering-wheels | no licence file |
| pxn-v10-pro-tuner-mac | https://github.com/NEXSTEAD-GAMES/pxn-v10-pro-tuner-mac | MIT |
| hid-tbvoms | https://github.com/mtorromeo/hid-tbvoms | no licence file |
| SimRig | https://github.com/Adiakys/SimRig | GPL-3.0 |

### Manufacturer documentation

| Source | URL | Licence |
| :-- | :-- | :-- |
| MOZA's integration notes | — | manufacturer notes |
| Simucube 2 developer docs | https://docs.simucube.com/Simucube%202/Developers.html | © Granite Devices |
| Granite Devices wiki: Simucube product USB interface | https://granitedevices.com/wiki/Simucube_product_USB_interface | © Granite Devices |
| Simucube Tuner button remapping | https://docs.simucube.com/TunerSoftware/steeringwheel/inputbuttonremap.html | © Granite Devices |
| Simucube ActivePedal input mapping | https://docs.simucube.com/ActivePedal/Software/input%20mapping.html | © Granite Devices |
| Fanatec GT DD Pro manual | https://www.fanatec.com/ww/en/explorer/products/racing-wheels-wheel-bases/gran-turismo-dd-pro/ | © Corsair (Fanatec) |
| Fanatec ClubSport DD+ and GT DD Extreme manuals | https://www.fanatec.com/ww/en/explorer/products/racing-wheels-wheel-bases/cs-dd-plus/ , https://www.fanatec.com/ww/en/explorer/products/racing-wheels-wheel-bases/gt-dd-rw-x/ | © Corsair (Fanatec) |
| Fanatec ClubSport Formula V3 manual | https://www.fanatec.com/ww/en/explorer/products/steering-wheel/wheel-cs-f-v3/ | © Corsair (Fanatec) |
| Fanatec Podium Button Module Endurance manual | https://www.fanatec.com/ww/en/explorer/products/steering-wheel/podium-button-module-endurance/ | © Corsair (Fanatec) |
| Fanatec help centre: Pedals, a FAQ | https://help.fanatec.com/hc/en-us/articles/43914212614417-Pedals-A-FAQ | © Fanatec |
| Thrustmaster support: Advanced Mode Racer (KB 1780) | https://support.thrustmaster.com/en/kb/1780-en/ | manufacturer docs |
| Thrustmaster T818 and TH8S product pages | https://support.thrustmaster.com/en/product/t818-en/ , https://support.thrustmaster.com/en/product/TH8S/ | manufacturer docs |
| Thrustmaster SF1000 firmware guide | https://ts.thrustmaster.com/download/accessories/Manuals/SF1000/SF1000-Bootloader.pdf | manufacturer docs |
| Simagic P1000, GT Neo and GT1 manuals | https://image.simagic.com/profile/upload/2024/07/18/SIMAGIC_P1000_UM.pdf , https://image.simagic.com/profile/upload/2024/05/15/SIMAGIC_GTNEO_UM.pdf , https://shop.simagic.com/cdn/shop/files/GT1_User_Manual_EN.pdf | © Simagic |

### Forums and listings

| Source | URL | Licence |
| :-- | :-- | :-- |
| Fanatec forum: McLaren GT3 V2 button mapping | https://forum.fanatec.com/discussion/comment/68509 | forum posts |
| Fanatec forum: Change mapped axis | https://forum.fanatec.com/topic/9166-change-mapped-axis/ | forum posts |
| EA forums: direct-drive wheel support, T-LCM pedals beside a G29, Hori Racing Wheel Apex | https://forums.ea.com/discussions/wrc-technical-issues-en/thrustmaster-direct-drive-wheel-support/8396004 , https://forums.ea.com/idea/f1-25-bug-reports-en/not-recognized-separate-usb-pedals-thrustmaster-t-lcm-alongside-logitech-g29/12518124 , https://forums.ea.com/discussions/f1-games-franchise-discussion-en/hori-racing-wheel-apex/8421380 | forum posts |
| Driver databases (DriverMax, Driver Fusion, DriversCloud) | https://drivermax.com/T-LCM-Pedals-Bluetooth-Device-Thrustmaster-USB-VID-044F-PID-B371-MI-01-1_5_6_0-2020-01-27-4459552-driver.htm , https://drivermax.com/T-LCM-Pro-Pedals-Bluetooth-Device-Thrustmaster-USB-VID-044F-PID-B370-MI-01-1_5_6_0-2020-01-27-4459551-driver.htm , https://treexy.com/products/driver-fusion/database/human-interface-devices/thrustmaster/ , https://driverscloud.com/en/drivers/manufacturercat/622-15-1/thrustmaster-usb-devices | listings |
| Gists listing Thrustmaster USB ids | https://gist.github.com/andsve/1805fdaec8cb45fb7971f81fb8d3a656 , https://gist.github.com/bremme/2485c3346f5abdf645886325842212ab | no licence |
