/**
 * The car's steering rotation on the wheel in the desktop app (desktop/wheel-range.ts), headless:
 *
 *   npx tsx src/lib/desktop/wheel-range-test.ts
 *
 *  1. What the page asks for: the car's lock only where it is narrower than the player's rotation, rounded into the
 *     app's range; nothing for a wider car or a value that isn't a rotation
 *  2. The steering ratio never changes: over a grid of player rotations, car locks and rim angles, the steering read
 *     over the rotation the app set equals the steering read today over the player's own, up to the wheel's stop;
 *     with a dead zone, it stays as wide in degrees and full lock comes at the stop
 *  3. What the app says it set is what the axis is read over (an older app, none set, a bad value: the player's own)
 *  4. A classic Logitech wheel the page held over WebHID: when the desktop app takes it with the car's rotation set
 *     (its ffbStatus says rangeDeg), letting go leaves the range alone; taken without one (no rotation to set, Windows,
 *     another program holding it), and on a plain release, 900° goes back as before
 */
import { wheelSteerValue } from "@/lib/input/device-input";
import { linkNativeFfbSuppression, WebHidFfb, type FfbDeps, type HidApiLike, type HidCollectionLike, type HidDeviceLike, type NativeFfbStatusSource } from "@/lib/input/webhid-ffb";
import { appliedWheelRangeDeg, noteWheelRange, steeringAxis, wheelRangeRequest, WHEEL_RANGE_MAX_DEG, WHEEL_RANGE_MIN_DEG } from "./wheel-range";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) return;
  failures++;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

const centre = { center: 0, invert: false };
/** The axis value of a rim `rimDeg` from centre on a wheel turning `rangeDeg` lock to lock (−1..1, at its stops) */
const axisAt = (rimDeg: number, rangeDeg: number): number => Math.max(-1, Math.min(1, (2 * rimDeg) / rangeDeg));

// 1. What is asked for
{
  check("a narrower car: its lock", JSON.stringify(wheelRangeRequest(540, 900)) === JSON.stringify({ carDeg: 540, playerDeg: 900 }));
  check("as wide as the player's: nothing", wheelRangeRequest(900, 900) === null);
  check("wider: nothing", wheelRangeRequest(1080, 900) === null);
  check("rounded", JSON.stringify(wheelRangeRequest(359.6, 899.7)) === JSON.stringify({ carDeg: 360, playerDeg: 900 }));
  check("a lock under the app's least: its least", wheelRangeRequest(20, 900)?.carDeg === WHEEL_RANGE_MIN_DEG);
  check("a rotation over its most: its most", wheelRangeRequest(1080, 5000)?.playerDeg === WHEEL_RANGE_MAX_DEG);
  for (const [l, p] of [
    [Number.NaN, 900],
    [540, Number.POSITIVE_INFINITY],
    [0, 900],
    [540, -1],
  ] as const) {
    check(`not a rotation (${l}, ${p}): nothing`, wheelRangeRequest(l, p) === null);
  }
}

// 2. The steering ratio
{
  /** A classic Logitech wheel takes 40..900° (lg4ff_set_range_g25) */
  const wheelTakes = (deg: number) => Math.min(900, Math.max(40, deg));
  let worst = 0;
  let compared = 0;
  for (const player of [360, 540, 720, 900]) {
    for (const lock of [180, 270, 360, 450, 540, 720, 900, 1080]) {
      const req = wheelRangeRequest(lock, player);
      // Nothing asked: nothing set, the axis read as today
      const set = req ? wheelTakes(req.carDeg) : null;
      const axis = steeringAxis(player, 0, set);
      const span = set ?? player;
      if (!req) check(`${lock}° on ${player}°: read as today`, axis.rotationDeg === player && axis.deadzone === 0);
      for (let rim = -span / 2; rim <= span / 2 + 1e-9; rim += span / 64) {
        const today = wheelSteerValue(axisAt(rim, player), centre, player, 0, lock);
        const now = wheelSteerValue(axisAt(rim, span), centre, axis.rotationDeg, axis.deadzone, lock);
        worst = Math.max(worst, Math.abs(today - now));
        compared++;
      }
    }
  }
  check("the same steering at every rim angle the wheel reaches", worst < 1e-9, `worst ${worst} over ${compared}`);

  // A belt wheel's 1% dead zone: as wide in degrees, and full lock at the stop
  const [player, lock, dz] = [900, 540, 0.01];
  const axis = steeringAxis(player, dz, lock);
  const deadDeg = (dz * player) / 2;
  const at = (rim: number) => wheelSteerValue(axisAt(rim, lock), centre, axis.rotationDeg, axis.deadzone, lock);
  const today = (rim: number) => wheelSteerValue(axisAt(rim, player), centre, player, dz, lock);
  check("dead zone: as wide in degrees", at(deadDeg * 0.99) === 0 && today(deadDeg * 0.99) === 0 && at(deadDeg * 1.05) > 0 && today(deadDeg * 1.05) > 0);
  check("dead zone: full lock at the wheel's stop", Math.abs(at(lock / 2) - 1) < 1e-9);
  let apart = 0;
  for (let rim = deadDeg; rim <= lock / 2; rim += 1) apart = Math.max(apart, Math.abs(at(rim) - today(rim)));
  check("dead zone: past it, within 1% of today", apart < 0.01, String(apart));
}

// 3. What the app says it set
{
  noteWheelRange(undefined);
  check("an older app: none", appliedWheelRangeDeg() === null && steeringAxis(900, 0.01).rotationDeg === 900);
  noteWheelRange(540);
  check("540° set: read over it", appliedWheelRangeDeg() === 540 && steeringAxis(900).rotationDeg === 540);
  check("540° set: the dead zone kept in degrees", Math.abs(steeringAxis(900, 0.01).deadzone - (0.01 * 900) / 540) < 1e-12);
  for (const bad of [null, 0, -5, Number.NaN]) {
    noteWheelRange(bad);
    check(`${bad}: none`, appliedWheelRangeDeg() === null && steeringAxis(720).rotationDeg === 720);
  }
}

// 4. WebHID letting go of a classic Logitech wheel for the desktop app
async function handover(): Promise<void> {
  /** lg4ff_set_range_g25: f8 81, then the range, low byte first */
  const isRange = (d: number[]) => d[0] === 0xf8 && d[1] === 0x81;
  const range900 = [0xf8, 0x81, 0x84, 0x03, 0, 0, 0];
  const g29 = (): HidDeviceLike & { writes: number[][] } => {
    const collections: HidCollectionLike[] = [
      {
        usagePage: 0x01,
        usage: 0x04,
        inputReports: [{ reportId: 0, items: [{ usages: [(0x01 << 16) | 0x30], reportSize: 16, reportCount: 1, logicalMinimum: 0, logicalMaximum: 65535, isArray: false, isConstant: false }] }],
        outputReports: [{ reportId: 0, items: [{ usages: [(0xff00 << 16) | 1], reportSize: 8, reportCount: 7, logicalMinimum: 0, logicalMaximum: 255, isArray: false, isConstant: false }] }],
      },
    ];
    const dev = {
      opened: false,
      vendorId: 0x046d,
      productId: 0xc24f,
      productName: "Logitech G29 Driving Force Racing Wheel",
      collections,
      writes: [] as number[][],
      async open() {
        dev.opened = true;
      },
      async close() {
        dev.opened = false;
      },
      async sendReport(_id: number, data: Uint8Array) {
        dev.writes.push([...data]);
      },
      async sendFeatureReport() {},
      async receiveFeatureReport(): Promise<DataView> {
        throw new Error("no feature reports");
      },
    };
    return dev;
  };
  const api = (dev: HidDeviceLike): HidApiLike => ({
    requestDevice: async () => [dev],
    getDevices: async () => [dev],
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  const deps: FfbDeps = {
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    sleep: async () => undefined,
  };
  const settle = () => new Promise((r) => setTimeout(r, 30));

  /** The sidecar's ffbStatus, by hand */
  const sidecar = () => {
    let status: { nativeFfbActive: boolean; suppressWebHid: boolean; rangeDeg?: number } = { nativeFfbActive: false, suppressWebHid: false };
    const listeners: ((s: typeof status) => void)[] = [];
    const source: NativeFfbStatusSource = {
      isWebHidSuppressed: () => status.suppressWebHid,
      onFfbStatus: (l) => {
        listeners.push(l);
        return () => listeners.splice(listeners.indexOf(l), 1);
      },
    };
    const say = (s: typeof status) => {
      status = s;
      for (const l of listeners) l(s);
    };
    return { source, say };
  };

  // The page set the player's rotation as it took the wheel; the desktop app takes it with the car's: left as it is
  const a = g29();
  const hid = new WebHidFfb(api(a), deps);
  const side = sidecar();
  const unlink = linkNativeFfbSuppression(side.source, hid);
  hid.setRotationDeg(540);
  await hid.connect();
  check("WebHID set the player's rotation", a.writes.some((w) => isRange(w) && w[2] === 0x1c && w[3] === 0x02), JSON.stringify(a.writes));
  a.writes.length = 0;
  side.say({ nativeFfbActive: true, suppressWebHid: true, rangeDeg: 360 });
  await settle();
  check("the app takes it: let go", !a.opened && a.writes.length > 0, JSON.stringify(a.writes));
  check("the app takes it: the range left alone", !a.writes.some(isRange), JSON.stringify(a.writes));
  // The app lets go: the page takes the wheel back and sets the player's rotation again
  a.writes.length = 0;
  side.say({ nativeFfbActive: false, suppressWebHid: false });
  await settle();
  check("the app lets go: WebHID sets the player's rotation again", a.opened && a.writes.some((w) => isRange(w) && w[2] === 0x1c && w[3] === 0x02), JSON.stringify(a.writes));
  // Taken again without a rotation set (match off, nothing narrower): 900° back, as before
  a.writes.length = 0;
  side.say({ nativeFfbActive: true, suppressWebHid: true });
  await settle();
  check("taken without a rotation: 900° back", !a.opened && a.writes.some((w) => JSON.stringify(w) === JSON.stringify(range900)), JSON.stringify(a.writes));
  unlink();
  await hid.dispose();

  // Another program holds it (Windows' ERROR_BUSY): 900° back, as before
  const c = g29();
  const busy = new WebHidFfb(api(c), deps);
  busy.setRotationDeg(540);
  await busy.connect();
  c.writes.length = 0;
  busy.setNativeFfbSuppressed(true);
  await settle();
  check("another program: 900° back", !c.opened && c.writes.some((w) => JSON.stringify(w) === JSON.stringify(range900)), JSON.stringify(c.writes));
  await busy.dispose();

  // A plain release still puts 900° back
  const b = g29();
  const plain = new WebHidFfb(api(b), deps);
  plain.setRotationDeg(540);
  await plain.connect();
  b.writes.length = 0;
  await plain.dispose();
  check("a plain release: 900° back", b.writes.some((w) => JSON.stringify(w) === JSON.stringify(range900)), JSON.stringify(b.writes));
}

void handover().then(() => {
  console.log(`${checks - failures}/${checks} checks passed`);
  if (failures > 0) process.exit(1);
});
