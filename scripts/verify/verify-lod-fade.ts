/**
 * Scenery whose levels of detail blend tree by tree (src/lib/render/lod-fade.ts, scenery-instances.ts: tiles whose
 * extras say `fade`), on a small wood made here: every part of a tree blends, bark and leaves alike; at any distance one
 * level is whole, so nothing shows through a tree on its way from one level to the next; the tile draws every level some
 * tree of it needs; and the trees' shadows come from one caster that stays the same whatever level is drawn, from beside
 * the camera to past the end of the sun's shadows.
 *
 *   npx tsx scripts/verify/verify-lod-fade.ts
 */
import * as THREE from 'three';
import { DETAIL_LAYER, SHADOW_PROXY_LAYER } from '../../src/lib/render/layers';
import { lodFadeM } from '../../src/lib/render/lod-fade';
import { attachSceneryInstances, resetSceneryInstances, sceneryBlends, setSceneryShadowReach } from '../../src/lib/render/scenery-instances';
import { SHADOW_END_FADE, SoftEndSunShadow } from '../../src/lib/render/sun-shadow-end';

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
}

/** Levels as the Nordschleife's trees have them: metres from / until, whether they cast */
const LEVELS = [
  { from: 0, until: 40, shadow: true },
  { from: 40, until: 80, shadow: true },
  { from: 80, until: 180, shadow: true },
  { from: 180, until: 1500, shadow: false },
];
const TREES = [0, 60, 120];

const bark = Object.assign(new THREE.MeshStandardMaterial(), { name: 'Bark' });
const leaves = Object.assign(new THREE.MeshStandardMaterial({ map: new THREE.Texture(), alphaTest: 0.5 }), { name: 'Leaves' });
const geometry = LEVELS.map(() => ({ bark: new THREE.CylinderGeometry(0.3, 0.3, 6, 5), leaves: new THREE.PlaneGeometry(4, 4) }));

/** The tile's node, a species node under it, and bark and leaves under that: the tile's extras two above the meshes */
function wood(): THREE.Object3D {
  const scenery = new THREE.Group();
  LEVELS.forEach((level, i) => {
    const tile = Object.assign(new THREE.Group(), { name: `T_L${i}` });
    tile.userData = { tile: 'T', level: i, ...level, fade: true };
    const species = new THREE.Group();
    for (const part of ['bark', 'leaves'] as const) {
      const mesh = new THREE.InstancedMesh(geometry[i][part], part === 'bark' ? bark : leaves, TREES.length);
      mesh.name = `${part}_L${i}`;
      TREES.forEach((x, k) => mesh.setMatrixAt(k, new THREE.Matrix4().makeTranslation(x, 0, 0)));
      species.add(mesh);
    }
    tile.add(species);
    scenery.add(tile);
  });
  return scenery;
}

type Shader = { vertexShader: string; fragmentShader: string; uniforms: Record<string, { value: unknown }> };
/** A material's uniform of that name, from its patched shader (null: it has none) */
function uniformOf(mat: THREE.Material, name: string): THREE.Vector4 | null {
  const shader: Shader = { ...THREE.ShaderLib.physical, uniforms: {} };
  (mat.onBeforeCompile as unknown as (s: Shader, r: null) => void)(shader, null);
  return (shader.uniforms[name]?.value as THREE.Vector4) ?? null;
}
/** The range a material's level is drawn over (null: it doesn't blend) */
const rangeOf = (mat: THREE.Material) => uniformOf(mat, 'uLcLodRange');
/** Where its distances are measured from, and their scale */
const viewOf = (mat: THREE.Material) => uniformOf(mat, 'uLcLodView')!;
const share = (r: THREE.Vector4, d: number) => Math.min(THREE.MathUtils.smoothstep(d, r.x, r.y), 1 - THREE.MathUtils.smoothstep(d, r.z, r.w));

const root = new THREE.Group();
const scenery = wood();
const drawn: THREE.InstancedMesh[] = [];
scenery.traverse((o) => (o as THREE.InstancedMesh).isInstancedMesh && drawn.push(o as THREE.InstancedMesh));
setSceneryShadowReach(250);
attachSceneryInstances(root, scenery);
root.updateMatrixWorld(true);

console.log('Every part of a tree blends');
check('the scenery blends', sceneryBlends());
const ranges = drawn.map((m) => ({ name: m.name, range: rangeOf(m.material as THREE.Material) }));
check('bark and leaves of every level', ranges.every((r) => r.range), ranges.filter((r) => !r.range).map((r) => r.name).join(', '));
for (const part of ['bark', 'leaves']) {
  const own = ranges.filter((r) => r.name.startsWith(part)).map((r) => r.range!);
  let least = 1;
  let most = 0;
  for (let d = 0; d < 1500 - lodFadeM(1500); d += 0.25) {
    const shares = own.map((r) => share(r, d));
    least = Math.min(least, Math.max(...shares));
    most = Math.max(most, shares.filter((s) => s > 0).length);
  }
  check(`${part}: one level whole at every distance, two at most`, least === 1 && most === 2, `least ${least}, levels ${most}`);
  check(`${part}: gone at its last distance, not cut there`, own.every((r) => share(r, 1500) === 0) && own.some((r) => share(r, 1450) > 0 && share(r, 1450) < 1));
}

console.log('What the tile draws');
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 5000);
// (the main view's: the levels are its pick, for the mirrors too)
camera.layers.enable(DETAIL_LAYER);
const look = (x: number) => {
  camera.position.set(x, 1.5, 0);
  camera.updateMatrixWorld();
  root.traverse((o) => (o as THREE.LOD).isLOD && (o as THREE.LOD).update(camera));
};
const shown = (o: THREE.Object3D | null): boolean => !o || (o.visible && shown(o.parent));
{
  let missing = '';
  for (let x = -600; x <= 600; x += 7) {
    look(x);
    for (const m of drawn) {
      const range = rangeOf(m.material as THREE.Material)!;
      // (the shader measures from the camera, in metres over the zoom and the quality's reach)
      const scale = viewOf(m.material as THREE.Material).w;
      if (TREES.some((t) => share(range, Math.hypot(t - x, 1.5) * scale) > 0) && !shown(m)) missing = `${m.name} from ${x}`;
    }
  }
  check('every level some tree of it needs', missing === '', missing);
}

console.log('Shadows');
{
  check('no drawn level casts', drawn.every((m) => !m.castShadow));
  const casters: THREE.InstancedMesh[] = [];
  root.traverse((o) => (o as THREE.InstancedMesh).isInstancedMesh && (o as THREE.InstancedMesh).castShadow && casters.push(o as THREE.InstancedMesh));
  check('one caster for the bark and one for the leaves, the lightest level that casts', casters.length === 2 && casters.every((c) => c.geometry === geometry[2].bark || c.geometry === geometry[2].leaves));
  check('only the sun sees them', casters.every((c) => c.layers.mask === 1 << SHADOW_PROXY_LAYER));
  check('their material has no blending in it', casters.every((c) => rangeOf(c.material as THREE.Material) === null));
  const counts = [0, 30, 41, 79, 100, 179, 200, 250, 300].map((d) => {
    look(-d);
    return casters.map((c) => c.count);
  });
  check('every tree casts from beside the camera to past the shadows\' end', counts.every((c) => c.every((n) => n === TREES.length)), JSON.stringify(counts.map((c) => c[0])));
  look(-600);
  check('and none far beyond it', casters.every((c) => c.count === 0));
}
resetSceneryInstances();
check('the next circuit starts without blending', !sceneryBlends());

console.log("The end of the sun's shadows");
{
  const shadow = new SoftEndSunShadow();
  const stock = new SoftEndSunShadow();
  const sun = new THREE.Object3D() as unknown as THREE.Light;
  (sun as unknown as THREE.Object3D).position.set(100, 200, 50);
  (sun as unknown as THREE.Object3D).updateMatrixWorld();
  for (const s of [shadow, stock]) s.camera.far = 250;
  shadow.endFade = 0.45;
  shadow.updateMatrices(sun, camera);
  stock.updateMatrices(sun, camera);
  const data = (s: SoftEndSunShadow) => (s as unknown as { _cascadeData: THREE.Vector4[]; _cascadeSplits: number[] })._cascadeData;
  const [first, last] = [data(shadow)[0], data(shadow)[1]];
  const split = (shadow as unknown as { _cascadeSplits: number[] })._cascadeSplits[1];
  check("three's own end by default", Math.abs(data(stock)[1].z - (250 - SHADOW_END_FADE * (250 - split))) < 1e-6);
  check('a longer one fades over its share of the last cascade', Math.abs(last.z - (250 - 0.45 * (250 - split))) < 1e-6, `from ${last.z.toFixed(0)} m to ${last.y.toFixed(0)} m`);
  check('the first cascade and the maps stay as they were', first.equals(data(stock)[0]) && shadow.getMatrix(1).equals(stock.getMatrix(1)));
}

console.log(failures === 0 ? '\nAll lod-fade checks passed.' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
