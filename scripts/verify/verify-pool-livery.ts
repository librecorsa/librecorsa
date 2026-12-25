/**
 * The instanced pool reads each car's livery from its own tile of the sheet (render/livery-sheet.ts), in both
 * renderers: every point of a car's atlas must come from where the sheet painted that atlas, for an atlas whose v runs
 * down it (flipY false, every painter's) and one whose v runs up, with and without a wing panel, and after the sheet
 * grows. Needs no car files and no GPU: the sheet draws on a stand-in canvas, and the shader's own expression is
 * worked out here.
 *
 *   npx tsx scripts/verify/verify-pool-livery.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { LiverySheet } from "../../src/lib/render/livery-sheet";
import { OpponentCarPool } from "../../src/lib/render/opponent-instanced-pool";
import { poolLiveryFragment, registerPoolLivery } from "../../src/lib/render/pool-livery";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failed++;
};

// A canvas that notes where each image was drawn on it
type Drawn = { x: number; y: number; w: number; h: number };
const drawn = new Map<object, Drawn>();
class Canvas {
  width = 1;
  height = 1;
  getContext() {
    return {
      clearRect() {},
      drawImage: (image: object, x: number, y: number, w: number, h: number) => void drawn.set(image, { x, y, w, h }),
    };
  }
}
Object.assign(globalThis, { HTMLCanvasElement: Canvas, document: { createElement: () => new Canvas() } });

// ---- the two renderers' sampling expressions, one component at a time
const glsl = poolLiveryFragment("uniform sampler2D uA;", { atlas: "uA", enabled: "uE", carbon: "uC", clamp: "cl" });
const glslAt = /return texture2D\( uA, (.*) \);/.exec(glsl)?.[1] ?? "";
const wgslAt = /const uv = tile \? \(tile\.xy\.add\(at\.mul\((.*)\)\) as unknown as V2\) : at;/.exec(
  readFileSync(join(__dirname, "..", "..", "src/lib/render/webgpu/car-paint.ts"), "utf8"),
)?.[1] ?? "";

/** An expression of the tile and the atlas uv, for component `i`, as plain arithmetic */
function compile(expression: string): (tile: number[], uv: number[], i: number) => number {
  const code = expression
    .replace(/vLcLivTile/g, "tile")
    .replace(/vec2\(\s*(.+?),\s*([^,()]+(?:\([^()]*\))?)\s*\)/g, "[$1, $2][i]")
    .replace(/\babs\(/g, "Math.abs(")
    .replace(/tile\.xy/g, "tile[i]")
    .replace(/tile\.zw/g, "tile[2 + i]")
    .replace(/tile\.z\b/g, "tile[2]")
    .replace(/tile\.w\b/g, "tile[3]")
    .replace(/\buv\b(?!\[)/g, "uv[i]");
  return new Function("tile", "uv", "i", `return ${code};`) as (tile: number[], uv: number[], i: number) => number;
}
const sample = {
  WebGL: (tile: number[], uv: number[]) => {
    const at = compile(glslAt);
    return [at(tile, uv, 0), at(tile, uv, 1)];
  },
  WebGPU: (tile: number[], uv: number[]) => {
    const size = compile(wgslAt);
    return [0, 1].map((i) => tile[i] + uv[i] * size(tile, uv, i));
  },
};
check("both renderers' expressions are read", glslAt.length > 0 && wgslAt.length > 0, `${glslAt} | ${wgslAt}`);

// ---- cars on the sheet, more than it starts with room for
const pool = new OpponentCarPool();
const sheet = new LiverySheet(64);
Object.assign(pool, { sheet });
const write = (pool as unknown as { writeLivery(own: THREE.Material, out: Float32Array, at: number): void }).writeLivery.bind(pool);
const cars = Array.from({ length: 15 }, (_, n) => {
  const image = Object.assign(new Canvas(), { width: 64, height: 64 });
  const atlas = new THREE.Texture(image as unknown as HTMLCanvasElement);
  atlas.flipY = n % 3 === 2;
  const material = new THREE.MeshPhysicalMaterial();
  const wing = n % 2 === 1;
  registerPoolLivery(material, {
    atlas: { value: atlas },
    enabled: { value: 1 },
    carbon: { value: 0 },
    wingPanel: { value: wing ? 1 : 0 },
    frame: { value: new THREE.Matrix4() },
    family: "check",
    make: () => new THREE.MeshBasicMaterial(),
  });
  return { image, atlas, material, wing };
});
for (const car of cars) sheet.tileOf(car.atlas);

const [width, height] = (() => {
  const canvas = (sheet as unknown as { canvas: Canvas }).canvas;
  return [canvas.width, canvas.height];
})();
check("the sheet grew past its first rows", height > 64 * 3, `${width}x${height}`);

const UVS = [0.02, 0.5, 0.98];
for (const [renderer, read] of Object.entries(sample)) {
  for (const flipY of [false, true]) {
    for (const wing of [false, true]) {
      const off: string[] = [];
      for (const [n, car] of cars.entries()) {
        if (car.atlas.flipY !== flipY || car.wing !== wing) continue;
        const out = new Float32Array(8);
        write(car.material, out, 0);
        const tile = [...out.slice(0, 4)];
        if (wing !== tile[2] < 0) off.push(`car ${n}: the width's sign does not say the wing panel`);
        const at = drawn.get(car.image)!;
        for (const u of UVS) {
          for (const v of UVS) {
            // Where the canvas holds this point of the atlas, in the sheet's own uvs (the sheet is uploaded flipped)
            const want = [(at.x + u * at.w) / width, 1 - (at.y + (flipY ? 1 - v : v) * at.h) / height];
            const got = read(tile, [u, v]);
            if (Math.abs(got[0] - want[0]) > 1e-6 || Math.abs(got[1] - want[1]) > 1e-6) off.push(`car ${n} at ${u},${v}: read ${got.map((x) => x.toFixed(3))}, painted ${want.map((x) => x.toFixed(3))}`);
          }
        }
      }
      check(`${renderer}, atlas v ${flipY ? "up" : "down"}, ${wing ? "with" : "no"} wing panel: each car reads its own livery`, off.length === 0, off[0] ?? "");
    }
  }
}

console.log(failed ? `\n${failed} pool livery check(s) FAILED` : "\nall pool livery checks passed");
process.exit(failed ? 1 : 0);
