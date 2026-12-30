/**
 * A made-up hill climb for checks that need corners, a climb and no hosted circuit: about 1.9 km with a flat-out start,
 * a fast double right, a slow left at half distance and a climb of up to 8 %. The road behind the start line runs on
 * straight for 60 m; between its end and there is no road at all, as on the real ones.
 */
import type { AiTrack } from "../../src/lib/sim/ai/ai-track";
import type { HillCourse } from "../../src/lib/hillclimb/hill-solver";

/** [from, to, curvature] (m, 1/m, + right) */
const BENDS: readonly (readonly [number, number, number])[] = [
  [330, 430, 1 / 95],
  [450, 560, 1 / 130],
  [760, 860, -1 / 220],
  [980, 1045, -1 / 38],
  [1120, 1200, 1 / 160],
  [1390, 1480, 1 / 120],
  [1500, 1580, -1 / 150],
];

export const TEST_HILL = { finishS: 1888, endS: 2138, lengthM: 2600, runUpM: 8, sectors: [610, 1090] as const };

export function makeTestHill(): HillCourse {
  const ds = 2;
  const n = TEST_HILL.lengthM / ds;
  const f = () => new Float64Array(n);
  const track = { lengthM: TEST_HILL.lengthM, ds, n, x: f(), y: f(), z: f(), tx: f(), tz: f(), rx: f(), rz: f(), kappa: f(), width: f(), bank: f(), slope: f(), vcurv: f(), kerbL: new Uint8Array(n), kerbR: new Uint8Array(n) } satisfies AiTrack;
  let x = 0;
  let z = 0;
  let heading = 0;
  const put = (i: number, px: number, pz: number, h: number) => {
    track.x[i] = px;
    track.z[i] = pz;
    track.tx[i] = Math.sin(h);
    track.tz[i] = Math.cos(h);
    // Right of a car heading +z is -x
    track.rx[i] = -Math.cos(h);
    track.rz[i] = Math.sin(h);
    track.width[i] = 7;
  };
  const back = 30;
  for (let i = 0; i < n - back; i++) {
    const s = i * ds;
    put(i, x, z, heading);
    // Eased in and out over 30 m, as a road is
    const k = BENDS.reduce((sum, [a, b, bend]) => sum + bend * Math.max(0, Math.min(1, (s - a) / 30, (b - s) / 30)), 0);
    track.kappa[i] = k;
    track.slope[i] = Math.atan(0.045 + 0.035 * Math.sin((s / TEST_HILL.finishS) * 2 * Math.PI - 1));
    heading -= k * ds;
    x += Math.sin(heading) * ds;
    z += Math.cos(heading) * ds;
  }
  for (let i = n - back; i < n; i++) put(i, 0, (i - n) * ds, 0);
  return { track, offsets: new Float64Array(n), finishS: TEST_HILL.finishS, runUpM: TEST_HILL.runUpM, sectors: TEST_HILL.sectors };
}
