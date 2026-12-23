/**
 * Ultra's headlight keeps its low beam's shape when the automatic quality takes its shadow away (the `beams` rung).
 *
 * The beam's shape is read from the spot light's projection (webgpu/headlight-beam.ts), which three works out as it
 * draws the light's shadow map. With the rung taken the map isn't drawn: the projection stayed where the car was then,
 * and everything lit further on lay outside it, where three's spot light node leaves the light raw. A few hundred
 * metres on, the road, the boards and the cars ahead burnt white.
 *
 * Checked here on the real light and three's own node, a frame at a time as three runs them (world matrices, then the
 * shadow's draw if it draws, then the uniforms), with the car driving round a bend: shadow on, off, on again, off from
 * the first frame, and a lamp lit after the rung. Every point the cone lights has to lie in the projection, at the
 * angles off the beam it really has.
 *
 * And the width the shape takes the projection for is the lamp's own: the session makes its lamp at a stand-in angle and
 * sets the car's later, and the beam came out up to a sixth too wide and too high.
 *
 *   node scripts/verify/run-verify.mjs headlight-shadow-off
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three/webgpu";
import { lightShadowMatrix } from "three/tsl";
import { drawSpotShadow, HEADLIGHT_BEAM_DECAY } from "../../src/lib/render/car-headlights";
import { makeShapedHeadlight, projectionTan } from "../../src/lib/render/webgpu/headlight-beam";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

const DEG = 180 / Math.PI;
/** Metres a frame: 300 km/h at 60 frames a second */
const STEP_M = 300 / 3.6 / 60;

/** The session's lamp on a car that drives round a bend, and three's frame for it */
function drive() {
  const scene = new THREE.Scene();
  const car = new THREE.Group();
  scene.add(car);
  const spot = makeShapedHeadlight({ color: 0xf4f9ff, intensity: 1635, distance: 280, angle: 0.72, penumbra: 0.7, decay: HEADLIGHT_BEAM_DECAY });
  spot.position.set(0, 0.95, 2.25);
  spot.target.position.set(0, 0.35, 50);
  car.add(spot, spot.target);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000);
  camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
  // As three's shadow node sets it up when the first lit material is built (ShadowNode.setupShadow)
  spot.shadow.camera.coordinateSystem = camera.coordinateSystem;
  spot.shadow.camera.updateProjectionMatrix();
  const matrix = lightShadowMatrix(spot);
  const renderer = { shadowMap: { enabled: true } };
  let frameId = 0;
  let drawn = 0;
  let heading = 0;

  /** One frame of driving; false for what came out wrong: points outside the projection, or at the wrong angles */
  const frame = (shadow: boolean): { outside: number; worstDeg: number } => {
    heading += 0.004;
    car.rotation.y = heading;
    car.position.x += Math.sin(heading) * STEP_M;
    car.position.z += Math.cos(heading) * STEP_M;
    car.position.y = 3 * Math.sin(frameId / 40);
    drawSpotShadow(spot, shadow);
    scene.updateMatrixWorld();
    if (spot.shadow.autoUpdate || spot.shadow.needsUpdate) {
      spot.shadow.updateMatrices(spot);
      spot.shadow.needsUpdate = false;
      drawn++;
    }
    frameId++;
    matrix.update({ frameId, renderer, camera, scene } as unknown as THREE.NodeFrame);

    const from = new THREE.Vector3().setFromMatrixPosition(spot.matrixWorld);
    const fwd = new THREE.Vector3().setFromMatrixPosition(spot.target.matrixWorld).sub(from).normalize();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd);
    const tanHalf = Math.tan(spot.angle);
    let outside = 0;
    let worstDeg = 0;
    for (const dist of [3, 10, 40, 100, 250]) {
      for (const h of [-0.8, -0.3, 0, 0.3, 0.8]) {
        for (const v of [-0.5, -0.1, 0, 0.4]) {
          const p = from
            .clone()
            .addScaledVector(fwd, dist)
            .addScaledVector(right, h * tanHalf * dist)
            .addScaledVector(up, v * tanHalf * dist);
          const c = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(matrix.value as THREE.Matrix4);
          const at = [c.x / c.w, c.y / c.w, c.z / c.w].map((n) => n * 2 - 1);
          // three's own test (SpotLightNode inSpotLightMap): outside, the light is left without its shape
          if (!at.every((n) => Math.abs(n) < 1) || !(c.w > 0)) outside++;
          // The shape's angles, in tangents as degrees (headlight-beam.ts)
          worstDeg = Math.max(worstDeg, Math.abs(at[0] - h) * tanHalf * DEG, Math.abs(at[1] - v) * tanHalf * DEG);
        }
      }
    }
    return { outside, worstDeg };
  };

  /** `frames` of driving, the worst of them */
  const run = (frames: number, shadow: boolean) => {
    const before = drawn;
    let outside = 0;
    let worstDeg = 0;
    for (let i = 0; i < frames; i++) {
      const r = frame(shadow);
      outside = Math.max(outside, r.outside);
      worstDeg = Math.max(worstDeg, r.worstDeg);
    }
    return { outside, worstDeg, drawn: drawn - before };
  };
  return { spot, run };
}

/** A twentieth of a degree: the cut-off's own softness is 0.3 */
const NEAR_DEG = 0.05;
const said = (r: { outside: number; worstDeg: number; drawn: number }) =>
  `${r.outside} of 100 points outside, worst ${r.worstDeg < 1e3 ? r.worstDeg.toFixed(3) : r.worstDeg.toExponential(1)} deg, ${r.drawn} shadow draws`;
const shaped = (r: { outside: number; worstDeg: number }) => r.outside === 0 && r.worstDeg < NEAR_DEG;

{
  const { run } = drive();
  const on = run(120, true);
  check("shadow on: the beam keeps its shape over 2 s of driving", shaped(on) && on.drawn === 120, said(on));
  const off = run(600, false);
  check("the rung taken: no shadow map is drawn", off.drawn === 0, `${off.drawn} draws in 600 frames`);
  check("...and the beam keeps its shape over the next 10 s", shaped(off), said(off));
  const again = run(120, true);
  check("the rung given back: the shadow draws again, the shape holds", shaped(again) && again.drawn === 120, said(again));
}
{
  const { run } = drive();
  const r = run(120, false);
  check("no shadow from the first frame (it never drew): the beam has its shape", shaped(r) && r.drawn === 0, said(r));
}
{
  const { spot, run } = drive();
  const lit = spot.intensity;
  spot.intensity = 0;
  const dark = run(120, false);
  spot.intensity = lit;
  const r = run(1, false);
  check("the lamp switched on after the rung: shaped in its first frame", shaped(r) && dark.drawn + r.drawn === 0, said(r));
}
{
  // A dark lamp draws no shadow either; lit, its first frame draws one
  const { spot, run } = drive();
  const lit = spot.intensity;
  spot.intensity = 0;
  const dark = run(120, true);
  spot.intensity = lit;
  const r = run(1, true);
  check("the lamp switched on with its shadow: no map while dark, shaped in its first frame", dark.drawn === 0 && r.drawn === 1 && shaped(r), said(r));
}

{
  // The lamp as the session makes it (drive-session.ts ensureHeadlightSlot), then as a car sets it
  const spot = makeShapedHeadlight({ color: 0xffffff, intensity: 0, distance: 100, angle: 0.6, penumbra: 0.7, decay: HEADLIGHT_BEAM_DECAY });
  const width = projectionTan(spot);
  const read = () => {
    width.update({} as unknown as THREE.NodeFrame);
    return width.value as number;
  };
  const made = read();
  spot.angle = 0.673;
  spot.shadow.updateMatrices(spot);
  const camera = spot.shadow.camera as THREE.PerspectiveCamera;
  const drawnTan = Math.tan((camera.fov / 2) * (Math.PI / 180));
  const now = read();
  check("the shape's width follows the lamp's angle, as the projection's does", Math.abs(now - drawnTan) < 1e-6 && now > made * 1.1, `tan ${made.toFixed(3)} as made, ${now.toFixed(3)} for the car, ${drawnTan.toFixed(3)} in the projection`);
  const beam = readFileSync(join(repo, "src/lib/render/webgpu/headlight-beam.ts"), "utf8");
  check("...and is what the shape reads", beam.includes("const tanHalf = projectionTan(light);") && beam.includes("const toDeg = tanHalf.mul("));
}

// What the checks above take from three: read again when three is upgraded
const threeSrc = (path: string) => {
  const file = join(repo, "node_modules/three/src", path);
  return existsSync(file) ? readFileSync(file, "utf8").replace(/\s+/g, " ") : "";
};
check(
  "three's spot light still leaves the light raw outside its projection",
  threeSrc("nodes/lighting/SpotLightNode.js").includes("inSpotLightMap.select( lightColor.mul( projected ), lightColor )")
);
check(
  "...reads it through the uniform the lamp keeps up to date",
  threeSrc("nodes/accessors/Lights.js").includes("lightShadowMatrix( light ).mul( position )") && threeSrc("nodes/lighting/ShadowNode.js").includes("const shadowMatrix = lightShadowMatrix( light );")
);
check(
  "...and moves a casting light's projection only as it draws the shadow map",
  threeSrc("nodes/accessors/Lights.js").includes("if ( light.castShadow !== true || frame.renderer.shadowMap.enabled === false )") &&
    threeSrc("nodes/lighting/ShadowNode.js").includes("let needsUpdate = shadow.needsUpdate || shadow.autoUpdate;")
);

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nThe headlight keeps its shape with its shadow off.");
