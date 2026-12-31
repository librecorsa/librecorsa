# Telemetry, UDP bridge, and lap files

LibreCorsa exposes telemetry in two ways: live 60 Hz UDP JSON packets via the local bridge (for dashboards, SimHub plugins, bass shakers, and motion rigs), and exported `.json` lap/ghost files (for offline analysis and external tools).

## UDP telemetry and the local bridge

Because browsers cannot open raw UDP sockets, live telemetry goes through the Node.js bridge (`scripts/ffb-bridge/ffb-bridge.ts`), the same bridge that drives DirectInput force-feedback wheels on Windows.

UDP telemetry relay works on **Windows, macOS, and Linux**, with or without a racing wheel connected.

The Windows **desktop app** runs this bridge automatically on the same port with the same packet format. If you use the desktop app, skip straight to step 3. Do not run both at once, as only one can bind the port.

## Quick start

1. **Install dependencies once** (requires [Node.js](https://nodejs.org/en/download) and a copy of the repository via `git clone` or the GitHub ZIP):

   ```bash
   npm install
   ```

2. **Start the bridge:**
   - For **local development** (`http://localhost:3000`):

     ```bash
     npm run ffb -- --telemetry-only
     ```

   - For **`https://librecorsa.org`** (set `FFB_ALLOW_ORIGIN` to the site origin; trailing slashes, paths, and uppercase letters are normalised automatically):

     ```bash
     # macOS / Linux
     FFB_ALLOW_ORIGIN=https://librecorsa.org npm run ffb -- --telemetry-only
     ```

     ```powershell
     # Windows (PowerShell)
     $env:FFB_ALLOW_ORIGIN="https://librecorsa.org"; npm run ffb -- --telemetry-only
     ```

     ```cmd
     :: Windows (cmd)
     set "FFB_ALLOW_ORIGIN=https://librecorsa.org"
     npm run ffb -- --telemetry-only
     ```

   Omit `--telemetry-only` on Windows if you also want the bridge to drive a DirectInput force-feedback wheel (see [Controls, controllers, and wheels](CONTROLS.md#force-feedback)). On startup, the bridge logs its allowed origins and refuses any other origin with a log message.

3. **Enable UDP telemetry in-game:**
   Open **Settings > Profile and data > Data > Telemetry**, enable **UDP telemetry**, and confirm the **UDP port** (default `20790`).

[SteerLink](CONTROLS.md#phone-as-a-steering-wheel-steerlink), which turns a phone into a steering wheel, listens to these packets on the default port. On Windows, **Controls > Phone Link** has the same switch.

Once you go on track, the bridge logs `Telemetry → udp://127.0.0.1:20790` and emits one UTF-8 JSON packet per frame at 60 Hz.

Packets flow only while you drive. When you pause, open a menu, watch a replay, spectate, lose the wheel, or the car is held on the grid before the start, the game sends one rest packet and then nothing until you drive again. The rest packet is the last live packet with its motion and haptic channels settled (`speedKmh`, `rpm`, `gLat`, `gLon`, `yawRate`, `pitch`, `roll`, `wheelSlip`, `ffb`, `oversteerPct` and `understeerPct` at `0`, `gVert` at `1`, `kerb`, `abs` and `tc` false), so motion rigs and bass shakers come to rest, while every other field (gear, fuel, lap, lap times, position, temperatures and so on) keeps its last value for dashboards.

> **Why port `20790` instead of `20777`?** Port `20777` is used by the commercial F1 games' binary UDP protocol, and sending JSON there confuses SimHub and dashboards expecting binary F1 structs. LibreCorsa defaults to `20790` and warns in Settings if you enter `20777`.

## CLI flags and environment variables

### Command-line flags (`npm run ffb -- <flags>`)

| Flag | Platform | Description |
| :-- | :-- | :-- |
| `--telemetry-only` | All | Relays UDP telemetry only without opening a DirectInput wheel (always on under macOS and Linux) |
| `--list` | Windows | Lists connected DirectInput controllers and whether each supports force feedback |
| `--info` | Windows | Prints force-feedback axes and constant-force capability per device |
| `--device "<name>"` | Windows | Selects a specific wheel by substring match on its device name |
| `--max <0..1>` | Windows | Caps DirectInput output torque (e.g., `--max 0.6` limits force to 60% of the driver's strength) |
| `--direction 0` | Windows | Switches DirectInput force sign convention if **Test direction** produces no force |
| `--dry-run` | Windows | Runs without hardware and logs the forces that would be sent to the helper |

### Environment variables

| Variable | Default | Description |
| :-- | :-- | :-- |
| `FFB_PORT` | `18500` | Localhost WebSocket port between the browser and the bridge (`ws://127.0.0.1:<port>`) |
| `FFB_ALLOW_ORIGIN` | Localhost only | Allowed web origins, separated by commas, semicolons, or spaces (e.g., `https://librecorsa.org`). Quotes, trailing slashes, paths, uppercase letters, and default ports are stripped; entries without a scheme default to `https://`. Local pages (`localhost`, `127.0.0.1`) are always allowed |
| `FFB_TELEMETRY_HOST` | `127.0.0.1` | Target IPv4 address for UDP datagrams. Accepts private LAN addresses (`10.x`, `172.16–31.x`, `192.168.x`) so you can stream to a tablet dashboard or second PC on your local network; public IPs are ignored |

### Bridge behaviour and safety

- **Coexisting with WebHID wheels:** On Windows, the bridge opens DirectInput only when the browser sends force commands (or runs **Test direction**, which holds the wheel for 8 seconds) and releases it after 3 seconds of inactivity. You can leave the bridge running for UDP telemetry while driving over WebHID without conflict.
- **Busy wheel:** If DirectInput reports `0x800700AA` (`ERROR_BUSY`), another program holds the wheel's force feedback: another sim, the wheel's vendor software, or a browser tab using **Force feedback > Connection > Browser connection**. Close that program; the bridge retries automatically after 10 seconds, or immediately if you click **Test direction**. Some drivers return the same code when refusing optional properties (centring spring or device gain) while still accepting force commands; the bridge logs a note and continues.
- **Single active tab:** Only one browser tab controls the bridge at a time. Opening a second tab takes over and sends `replaced` to the first so it stops reconnecting.
- **Rate and size caps:** The bridge accepts UDP ports `1024`–`65535`, drops packets over `8 KB`, and caps outgoing datagrams at `120` per second via a token bucket.
- **Status endpoint:** An HTTP `GET` to `http://127.0.0.1:18500/` (or the `FFB_PORT` you set) returns the bridge's current status as one flat JSON object, the same shape from the Node bridge and the desktop app:

  ```json
  { "bridge": "librecorsa-ffb", "host": "launcher", "port": 18500, "ok": false, "device": null, "axes": 0, "error": null, "code": "waiting" }
  ```

  `host` is `"node"` for `npm run ffb` and `"launcher"` for the desktop app; `port` is the port the bridge listens on; `ok`, `device` (wheel name or `null`) and `axes` describe the force-feedback wheel; `error` is an English message or `null`; `code` is one of `driving`, `waiting`, `opening`, `telemetryOnly`, `busy`, `noWheel`, `refused`, `lost` or `stopped`. Older desktop app versions nested the wheel fields under a `status` key (`{ "bridge": …, "host": "launcher", "status": { "ok": …, "code": … } }`) and sent no `port`, and older Node bridges sent no `host`: read the fields from the top level.

## Packet format (`TelemetryOutPacket`, `v: 1`)

Every UDP datagram is a single flat JSON object defined in `src/lib/input/telemetry-out.ts`. Four-element wheel arrays are always ordered **`[FL, FR, RL, RR]`** (front-left, front-right, rear-left, rear-right).

| Field | Type | Unit / convention |
| :-- | :-- | :-- |
| `v` | `1` | Packet schema version |
| `car` | `string` | Vehicle model ID (e.g., `"f12026-car"`, `"amg-gt3"`) |
| `track` | `string` | Circuit ID |
| `t` | `number` | Milliseconds since page load |
| `speedKmh` | `number` | Ground speed (`km/h`) |
| `rpm` | `number` | Current engine speed (`rpm`) |
| `maxRpm` | `number` | Top of the rev dial (`rpm`): the full scale for a dashboard's rpm bar, above the rev limiter on most cars. Use `limiterRpm` for the limiter |
| `limiterRpm` | `number` | Rev limiter (`rpm`): from a mod car's own physics file where it has one, else its vehicle model's. The in-game shift beep sounds `150 rpm` below it |
| `shiftRpm` | `number` | Shift point (`rpm`): where the car's in-game rev lights are all lit and the wheel's shift cue fires, never above `limiterRpm`. Use it for shift lights and upshift cues |
| `gearCount` | `number` | Number of forward gears (`1` on a kart) |
| `gear` | `number` | `-1` = Reverse, `0` = Neutral, `1..gearCount` = forward gears |
| `throttle`, `brake`, `clutch` | `number` | Pedal positions (`0..1`; `clutch = 1` means engaged) |
| `steer` | `number` | Steering input (`-1..1`, `+` = right) |
| `gLat`, `gLon` | `number` | Lateral (`+` = right) and longitudinal (`+` = forward) acceleration (`g`) |
| `gVert` | `number` | Measured chassis vertical acceleration (`g`, `+` = up): `1` at rest on flat ground, `> 1` over bumps/compressions, `< 1` over crests, `0` airborne. Unaffected by aero downforce; low-passed at `20 Hz` (~`8 ms` lag) for motion rigs and shakers |
| `yawRate` | `number` | Yaw angular velocity (`rad/s`, `+` = turning right) |
| `pitch`, `roll` | `number` | The car's pitch (`+` = nose up) and roll (`+` = right side down) from level (`rad`), the road's slope and bank included |
| `ersPct` | `number` | Hybrid battery state of charge (`0..100 %`) |
| `boost` | `boolean` | `true` when 2026 Overtake Mode / manual override (`350 kW`) is active |
| `drs` | `boolean` | `true` when rear flap / DRS is open |
| `aeroMode` | `string` | `"Z_MODE"` (high downforce), `"X_MODE"` (low drag), or `""` |
| `fuelKg` | `number` | Fuel on board (`kg`) |
| `tyreTempC` | `number[4]` | Tyre carcass temperatures (`°C`, `[FL, FR, RL, RR]`) |
| `tyrePsi` | `number[4]` | Hot tyre gauge pressures (`psi`, `0` when unavailable) |
| `tyreWearPct` | `number[4]` | Tyre wear (`0..100 %`) |
| `brakeTempC` | `number[4]` | Brake disc temperatures (`°C`) |
| `wheelSlip` | `number[4]` | Longitudinal slip ratio (dimensionless, `+` = traction, `-` = braking) |
| `suspTravelMm` | `number[4]` | Suspension compression (`mm`) |
| `surface` | `string[4]` | Surface under each tyre (`"asphalt"`, `"kerb"`, `"runoff"`, `"grass"`, etc.) |
| `lap` | `number` | Current lap count |
| `lapTimeMs`, `lastLapMs`, `bestLapMs` | `number` | Current, previous, and best lap times (`ms`, `0` when none) |
| `position` | `number` | Race position (`1` = leader, `0` outside a race) |
| `trackPos` | `number` | Normalised progress around the lap (`0..1`) |
| `kerb`, `offTrack` | `boolean` | Whether a tyre is on a kerb or the car is off track |
| `abs`, `tc` | `boolean` | Whether ABS or traction control intervened on the current step |
| `ffb` | `number` | Normalised steering torque from the front tyres (`-1..1`, `+` = turning rim right) |
| `oversteerPct`, `understeerPct` | `number` | Slip-balance cues (`0..100 %`) for haptic shakers or dash indicators |

## Testing the UDP stream

Run a quick Python listener to confirm packets arrive on port `20790`:

```python
import json, socket

sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.bind(("127.0.0.1", 20790))
print("Listening on udp://127.0.0.1:20790 ...")

while True:
    data, _ = sock.recvfrom(8192)
    pkt = json.loads(data)
    print(f"{pkt['car']} | {pkt['speedKmh']:5.1f} km/h | G{pkt['gear']} | {pkt['rpm']:5.0f} rpm | gLat={pkt['gLat']:+.2f}")
```

## Exported lap files

You can export any recorded lap as a `.json` file using **Save ghost file** on the lap summary card or **Export my best** in the pause menu's **Lap times** tab. Files are named `ghost-<trackId>-<vehicle>-<m.ss.mmm>.json` and use the `LapRecording` schema (`version: 1`) defined in `src/lib/sim/lap-types.ts` and validated by `validateLapRecording` in `src/lib/sim/lap-recorder.ts`.

### Top-level fields (`LapRecording`, `version: 1`)

| Field | Type | Meaning |
| :-- | :-- | :-- |
| `version` | `1` | Lap file schema version |
| `trackId` | `string` | Circuit ID (e.g., `"monza"`, or `"mod:<package>/<circuit>"` for a mod circuit) |
| `vehicle` | `string` | Vehicle model ID (e.g., `"lc26"`, `"amg-gt3"`) |
| `driverName`, `driverCode` | `string` | Driver display name and three-letter code (`A–Z`) |
| `lapTimeMs` | `number` | Total lap time (`ms`) |
| `sectorTimesMs` | `number[3]` | Sector 1, 2, and 3 split times (`ms`) |
| `recordedAt` | `number` | Unix timestamp when the lap finished (epoch `ms`) |
| `sampleHz` | `number` | Sample rate (`Hz`, default `20`) |
| `data` | `number[]` | Flattened sample array — **14 numbers per sample** (see below) |
| `conditions` | `object` *(optional)* | Driving rules and environment: `assists` (`"pro"`, `"semi_pro"`, `"assisted"`), `compound` (`"supersoft"`, `"soft"`, `"medium"`, `"hard"`, `"intermediate"`, `"wet"`), `surface` (`"dry"` or `"wet"`), `realism` (`"casual"`, `"standard"`, `"full"`), `physicsVersion` (integer revision), plus optional `input` (`"keyboard"`, `"controller"`, `"wheel"`, `"touch"`), `fixedSetup` (`true`), and `damage` (`boolean`) |
| `trackGeometry`, `trackLengthM` | `string`, `number` *(optional)* | 8-character hex geometry fingerprint and lap length (`m`), used internally to align ghosts if a circuit is updated |
| `setup` | `object` *(optional)* | Car setup snapshot (`SharedCarSetup`, `v: 1`) with `vehicle` and optional `name`, `chassis` (non-default offsets), `tyre`, `compound`, `aero`, `tuner`, `tcScale`, and `absScale` |
| `mod`, `modCar`, `wallHit` | *(optional)* | Local flags: `mod: true` when driven with mod content, `modCar` (`"mod:<package>/<car>"`) for a mod car's ID, and `wallHit: true` when the lap had hard barrier contact |

### Sample layout (`data`, 14 numbers per sample)

To keep files small, samples are stored in a single flat array (`LAP_SAMPLE_STRIDE = 14` values per sample, `len(data) / 14` samples total). Sample `i` starts at offset `o = i * 14`:

| Offset | Field | Unit / convention |
| :-- | :-- | :-- |
| `o + 0` | `t` | Time since lap start (`s`) |
| `o + 1` | `s` | Distance along the track (`m`) |
| `o + 2` | `x` | World X position (`m`) |
| `o + 3` | `y` | World Y position (`m`, up) |
| `o + 4` | `z` | World Z position (`m`) |
| `o + 5` | `qx` | World orientation quaternion X |
| `o + 6` | `qy` | World orientation quaternion Y |
| `o + 7` | `qz` | World orientation quaternion Z |
| `o + 8` | `qw` | World orientation quaternion W |
| `o + 9` | `speedKmh` | Ground speed (`km/h`) |
| `o + 10` | `throttle` | Throttle position (`0..1`) |
| `o + 11` | `brake` | Brake position (`0..1`) |
| `o + 12` | `steer` | Steering input (`-1..1`, `+` = right) |
| `o + 13` | `gear` | `-1` = Reverse, `0` = Neutral, `1..8` = forward gears |

### Reading an exported lap in Python

```python
import json

FIELDS = (
    "t", "s", "x", "y", "z",
    "qx", "qy", "qz", "qw",
    "speedKmh", "throttle", "brake", "steer", "gear",
)
STRIDE = len(FIELDS)

with open("ghost-monza-lc26-1.23.456.json", encoding="utf-8") as f:
    lap = json.load(f)

data = lap["data"]
samples = [
    dict(zip(FIELDS, data[i : i + STRIDE]))
    for i in range(0, len(data), STRIDE)
]

print(f"{lap['driverName']} | {lap['trackId']} | {lap['vehicle']} | {lap['lapTimeMs'] / 1000:.3f}s ({len(samples)} samples)")
for s in samples[:5]:
    print(f"t={s['t']:6.2f}s  s={s['s']:6.1f}m  {s['speedKmh']:5.1f} km/h  G{int(s['gear'])}  thr={s['throttle']:.2f}  brk={s['brake']:.2f}")
```
