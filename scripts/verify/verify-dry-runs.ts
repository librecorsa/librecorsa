/**
 * Dry runs of a frame (src/lib/render/compile-slices.ts: compileDrawn for the loading, compileShown for the garage):
 * every draw in them only makes programs. What draws itself once and then counts as drawn must not take one for its
 * draw. The clouds' noise did in the garage's: it stayed empty, and every race after a few seconds in the menus had a
 * sky without clouds.
 *
 *   npx tsx scripts/verify/verify-dry-runs.ts
 */
import * as THREE from 'three';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CloudShape, CloudShapeDetail, LocalWeather, Turbulence, type CloudsEffect } from '@takram/three-clouds';
import { compileDrawn, compileShown, compilingDrawn, inDryRun } from '../../src/lib/render/compile-slices';
import { drawAfterDryRun, restAtNight } from '../../src/lib/render/physical-sky';

let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '  ok ' : 'FAIL '} ${name}${detail ? ` (${detail})` : ''}`);
};

/** A renderer that counts what it is asked to draw and to compile */
function counting() {
  const n = { draws: 0, compiles: 0 };
  const renderer = {
    render: () => void n.draws++,
    compile: () => void n.compiles++,
    setRenderTarget: () => {},
    properties: { get: () => ({}) },
  } as unknown as THREE.WebGLRenderer;
  return { n, renderer };
}

const KINDS: Array<[string, (renderer: THREE.WebGLRenderer, draw: () => void) => void]> = [
  ["the loading's", compileDrawn],
  ["the garage's", (r, draw) => void compileShown(r, draw)],
];

// --- The mark itself -------------------------------------------------------------------------------------------------
check('no dry run, no mark', !inDryRun() && !compilingDrawn());
for (const [kind, dry] of KINDS) {
  const { n, renderer } = counting();
  const own = renderer.render;
  let marked = false;
  dry(renderer, () => {
    marked = inDryRun();
    renderer.render(new THREE.Scene(), new THREE.Camera());
  });
  check(`${kind} dry run is marked as one, and draws nothing`, marked && n.draws === 0);
  check('...and is over after it, the renderer its own again', !inDryRun() && renderer.render === own);
  try {
    dry(renderer, () => {
      throw new Error('a draw that fails');
    });
  } catch {
    /* expected */
  }
  check('...after one that failed too', !inDryRun() && !compilingDrawn() && renderer.render === own);
}
{
  // The depth pre-pass asks for the loading's only (depth-prepass.ts): the garage's makes the pre-pass's own programs
  const seen: boolean[] = [];
  for (const [, dry] of KINDS) dry(counting().renderer, () => void seen.push(compilingDrawn()));
  check("the depth pre-pass stays out of the loading's dry run only", seen[0] === true && seen[1] === false, seen.join(', '));
}

// --- The clouds' noise -----------------------------------------------------------------------------------------------
const NOISE: Array<[string, () => unknown, number]> = [
  ['weather', () => new LocalWeather(), 1],
  ['shape', () => new CloudShape(), 128],
  ['shape detail', () => new CloudShapeDetail(), 32],
  ['turbulence', () => new Turbulence(), 1],
];
for (const [kind, dry] of KINDS) {
  for (const [name, make, layers] of NOISE) {
    const { n, renderer } = counting();
    const noise = make() as { needsRender: boolean; render(r: THREE.WebGLRenderer): void };
    drawAfterDryRun(noise);
    // (the garage's frame is looked at again whenever its car, its sky or its passes change)
    dry(renderer, () => noise.render(renderer));
    dry(renderer, () => noise.render(renderer));
    const compiled = n.draws === 0 && n.compiles > 0;
    noise.render(renderer);
    noise.render(renderer);
    check(`the clouds' ${name} noise: compiled in ${kind} dry runs, drawn once in the frame after`, compiled && n.draws === layers, `${n.draws} draws for ${layers} layers`);
    dry(renderer, () => noise.render(renderer));
    noise.render(renderer);
    check('...and not again after a later dry run', n.draws === layers, `${n.draws} draws`);
  }
}

// --- The clouds' shadow at night ------------------------------------------------------------------------------------
// It draws its first frames whatever the hour, so a night that turns to day builds nothing then; dry runs don't use
// them up
{
  const { renderer } = counting();
  let updates = 0;
  const clouds = { shadowPass: { update: () => void updates++ } };
  restAtNight(clouds as unknown as CloudsEffect, () => true);
  for (const [, dry] of KINDS) for (let i = 0; i < 10; i++) dry(renderer, () => clouds.shadowPass.update());
  updates = 0;
  for (let i = 0; i < 20; i++) clouds.shadowPass.update();
  check("the clouds' shadow still draws its first frames at night after many dry runs", updates === 8, `${updates} of 20`);
}

// --- A third kind ---------------------------------------------------------------------------------------------------
// Every dry run goes through the one function that sets the mark
{
  const dir = join(process.cwd(), 'src/lib');
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
  const unmarked: string[] = [];
  let marked = 0;
  for (const f of files) {
    const text = readFileSync(join(dir, f), 'utf8');
    // The renderer's own draw replaced, in a file that has it compile
    if (!/\brenderer\.compile\(/.test(text)) continue;
    const at = text.indexOf('function dryRun(');
    const end = at < 0 ? -1 : text.indexOf('\n}\n', at);
    for (const m of text.matchAll(/\brenderer\.render = /g)) {
      if (at >= 0 && m.index! > at && m.index! < end) marked++;
      else unmarked.push(f);
    }
  }
  check('no draw is turned into a compile without the mark', marked === 2 && unmarked.length === 0, unmarked.join(', '));
}

console.log(`\nverify-dry-runs: ${passed} checks passed${failed ? `, ${failed} failed` : ''}`);
if (failed) process.exit(1);
