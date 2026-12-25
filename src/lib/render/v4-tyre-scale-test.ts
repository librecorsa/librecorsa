/**
 * The drawn wheel at V4's tyre size (`TyreVisualState.r0M`, `tyre_radii_m`): a model whose tyre differs from the one V4
 * runs by more than 5 mm is drawn scaled to it, per axle and uniformly, and lifted so that the scaled tyre stands on
 * the road under V4's hub, squashed by the physics' deflection. Without `r0M` (the TS cars) nothing changes.
 *
 * Run: npx tsx src/lib/render/v4-tyre-scale-test.ts
 */
import type { TyreVisualState } from "@/lib/sim/simulator-car";
import { drawnTyreScale, physicsHubHeight, roadSeatedHubHeight, TYRE_SCALE_TOLERANCE_M } from "./corner-rig";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  ${detail}` : ""}`);
}

check("5 mm is the tolerance", TYRE_SCALE_TOLERANCE_M === 0.005);
check("no V4 radius: drawn as the model is", drawnTyreScale(0.2538, undefined) === 1);
check("within 5 mm: drawn as the model is (the AMG's front, 0.4 mm)", drawnTyreScale(0.3404, 0.34) === 1);
check("the Scirocco (model 253.8 mm, V4 288.8 mm): scaled ×1.138", Math.abs(drawnTyreScale(0.2538, 0.2888) - 0.2888 / 0.2538) < 1e-12);
check("the M6's front (model 352.3, V4 337.5): scaled down", Math.abs(drawnTyreScale(0.3523, 0.3375) - 0.3375 / 0.3523) < 1e-12);
check("a nonsense radius: none", drawnTyreScale(0.2538, 0) === 1 && drawnTyreScale(0, 0.3) === 1 && drawnTyreScale(0.25, Number.NaN) === 1);

/** A level car's four tyres: hubs at `hubY` over each corner, the given radius and deflection, contacts under them */
function tyres(hubY: number, loaded: number, deflection: number, r0M?: number): TyreVisualState[] {
  const at = [
    [-0.8, 1.3],
    [0.8, 1.3],
    [-0.8, -1.2],
    [0.8, -1.2],
  ];
  return at.map(([x, z]) => ({
    loadedRadiusM: loaded,
    verticalDeflectionM: deflection,
    lateralForceN: 0,
    camberRad: 0,
    r0M,
    hubInCar: { x, y: hubY, z },
    contactInCar: { x, y: hubY - loaded, z },
    onRoad: true,
  })) as unknown as TyreVisualState[];
}
const corner = { isLeft: true, isFront: true, steer: { position: { x: 0.8, z: 1.3 } } } as unknown as Parameters<typeof physicsHubHeight>[0];

// The Scirocco under V4: hub 0.30 m over the mounting point, V4's 0.2888 m tyre squashed 10 mm
{
  const r0 = 0.2888, defl = 0.01, model = 0.2538;
  const t = tyres(0.3, r0 - defl, defl, r0);
  const k = drawnTyreScale(model, r0);
  const hub = physicsHubHeight(corner, t, t[1], model * k, 0);
  check("scaled: the drawn hub is V4's (no lift)", Math.abs(hub - 0.3) < 1e-12, `${hub}`);
  check("scaled: the drawn tyre reaches the road by the physics' deflection", Math.abs(hub - model * k - (t[1].contactInCar!.y - defl)) < 1e-12);
  // Not scaled: the model's small wheel only reaches the road with its hub 35 mm under V4's, sunk in its arch
  const unscaled = physicsHubHeight(corner, t, t[1], model, 0);
  check("not scaled, the drawn hub would sit 35 mm under V4's", Math.abs(0.3 - unscaled - 0.035) < 1e-9, `${0.3 - unscaled}`);
  // On the TS car's radius (before r0M): the hub at V4's, the tyre hanging (0.2888 - 0.2475) over the road
  const ts = tyres(0.3, 0.2475 - defl, defl);
  const before = physicsHubHeight(corner, ts, ts[1], model, 0);
  check("before, on the TS car's 0.2475 m: the tyre floated 41 mm over the road", Math.abs(before - model - (t[1].contactInCar!.y - defl) - 0.0413) < 1e-9, `${before - model - (t[1].contactInCar!.y - defl)}`);
}
// Within the tolerance: not scaled, lifted by the difference, so it still touches the road
{
  const r0 = 0.34, defl = 0.008, model = 0.3404;
  const t = tyres(0.34, r0 - defl, defl, r0);
  const k = drawnTyreScale(model, r0);
  const hub = physicsHubHeight(corner, t, t[1], model * k, 0);
  check("within 5 mm: lifted by the 0.4 mm, the tyre's bottom where V4's is", k === 1 && Math.abs(hub - model - (0.34 - r0)) < 1e-12);
}
// A TS car (no r0M): as before, the drawn tyre against the physics' loaded radius + deflection
{
  const t = tyres(0.34, 0.332, 0.008);
  const hub = physicsHubHeight(corner, t, t[1], 0.3404 * drawnTyreScale(0.3404, t[1].r0M), 0);
  check("a TS car: unchanged", Math.abs(hub - (0.34 + 0.3404 - 0.34)) < 1e-12, `${hub}`);
}

// The AI field's wheels are seated on the road (no physics hub): a scaled tyre stands on it at its drawn size
{
  const model = 0.2538, r0 = 0.2888, defl = 0.01;
  const k = drawnTyreScale(model, r0);
  const hub = roadSeatedHubHeight(0, model * k, defl, 1, true);
  check("road-seated, scaled: the hub at the drawn radius less the deflection over the road", Math.abs(hub - (r0 - defl)) < 1e-12, `${hub}`);
  check("road-seated, before: the model's radius sank the scaled tyre 35 mm into the road", Math.abs(r0 - defl - roadSeatedHubHeight(0, model, defl, 1, true) - 0.035) < 1e-12);
  check("road-seated, off the road: the drawn radius over it", Math.abs(roadSeatedHubHeight(0.1, model * k, defl, 1, false) - (0.1 + r0)) < 1e-12);
  check("road-seated, unscaled: unchanged", Math.abs(roadSeatedHubHeight(0, 0.3404, 0.008, 0.98, true) - (0.3404 - 0.008) / 0.98) < 1e-12);
}

console.log(`\n${failures === 0 ? `All ${checks} tyre scale checks passed.` : `${failures} of ${checks} checks failed.`}`);
process.exit(failures === 0 ? 0 : 1);
