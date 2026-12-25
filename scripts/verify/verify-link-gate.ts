/**
 * The garage's picture waits for its programs instead of the page (render/link-gate.ts). The checks:
 *   - a frame with everything ready is drawn at once, and one whose key has not changed is not looked at again
 *   - a frame with programs still linking waits until they are done, their first uses taken before it is drawn
 *   - a link that never finishes: the wait ends after its time, and the same program is never waited for again
 *   - a lost context (or the session's end) ends the wait at once, and gives nothing up
 *   - without parallel compile (Firefox) nothing waits for a link that can't be asked about
 *   - the textures go up a few MB a frame, and stop when the wait is over
 *   - shadow casters with a depth material of their own (the tyres) have that one compiled, not what they show
 * Not covered: a browser's own links; three.js's WebGL renderer is not run here.
 *
 *   npx tsx scripts/verify/verify-link-gate.ts
 */
import * as THREE from "three";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

type Program = { ready: boolean; uses: number; isReady?: () => boolean; getUniforms(): unknown };
const program = (ready: boolean): Program => {
  const p: Program = {
    ready,
    uses: 0,
    isReady: () => p.ready,
    getUniforms: () => void p.uses++,
  };
  return p;
};

async function main() {
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (fn: () => void) => setTimeout(fn, 2);
  const { LinkGate, LINK_GATE_MAX_MS, stillLinking, uploadAhead } = await import("../../src/lib/render/link-gate");
  const { compileShadowCasters } = await import("../../src/lib/render/compile-slices");
  const shown = (programs: Program[]) => ({ programs: new Set(programs), materials: new Set<THREE.Material>(), units: programs.length });
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Until `there` holds, 2 s at most: a fixed wait is too short on a loaded machine */
  const until = async (there: () => boolean) => {
    const end = performance.now() + 2000;
    while (!there() && performance.now() < end) await pause(5);
  };

  {
    const list: Program[] = [program(true)];
    const gate = new LinkGate({ programs: () => list, stop: () => false });
    let looked = 0;
    const frame = () => (looked++, shown(list));
    check("everything linked: the frame is drawn at once", gate.holds(1, frame) === false && !gate.holding);
    check("the same key again: not looked at", gate.holds(1, frame) === false && looked === 1);
    check("another key: looked at again", gate.holds(2, frame) === false && looked === 2);
  }

  {
    const list: Program[] = [program(true)];
    const reports: { made: number; waitedFor: number; gaveUp: boolean }[] = [];
    const gate = new LinkGate({ programs: () => list, stop: () => false, done: (r) => reports.push(r) });
    const made = program(false);
    const elsewhere = program(false);
    list.push(elsewhere);
    const held = gate.holds(1, () => (list.push(made), shown([made, elsewhere])));
    check("programs still linking: the frame waits", held && gate.holding);
    made.ready = true;
    await until(() => made.uses === 1);
    check("... for each of them, those made elsewhere too", gate.holding && made.uses === 1 && gate.holds(1, () => shown([])) === true);
    elsewhere.ready = true;
    await gate.settled();
    check("... and goes on once they are, their first uses taken", !gate.holding && elsewhere.uses === 1 && gate.holds(1, () => shown([])) === false);
    check("... and says so", reports.length === 1 && reports[0].made === 1 && reports[0].waitedFor === 2 && !reports[0].gaveUp, JSON.stringify(reports[0]));
  }

  {
    const stuck = program(false);
    const list: Program[] = [stuck];
    let gaveUp = false;
    const t0 = performance.now();
    const gate = new LinkGate({ programs: () => list, stop: () => false, maxMs: 200, done: (r) => (gaveUp = r.gaveUp) });
    check("a link that never finishes: the frame waits", gate.holds(1, () => shown(list)));
    await gate.settled();
    const ms = performance.now() - t0;
    check("... for its time and no longer, and says it gave up", ms >= 200 && ms < 1000 && gaveUp && !gate.holding, `${ms.toFixed(0)} ms`);
    check("... its first use is left to the draw", stuck.uses === 0);
    check("... and it is waited for never again, at another key", gate.holds(2, () => shown(list)) === false);
    check("... nor by anything else that asks", stillLinking(list).length === 0);
    check("the time allowed is a limit a player sits through once", LINK_GATE_MAX_MS <= 20_000);
  }

  {
    const p = program(false);
    let lost = false;
    let gaveUp = false;
    const gate = new LinkGate({ programs: () => [p], stop: () => lost, done: (r) => (gaveUp = r.gaveUp) });
    gate.holds(1, () => shown([p]));
    await pause(20);
    lost = true;
    const t0 = performance.now();
    await gate.settled();
    check("the context lost: the wait ends at once", performance.now() - t0 < 400 && !gate.holding && !gaveUp);
    check("... and the program is not given up on", stillLinking([p]).length === 1);
  }

  {
    const gate = new LinkGate({ programs: () => [], stop: () => false });
    let threw = false;
    try {
      gate.holds(1, () => {
        throw new Error("a shader that does not compile");
      });
    } catch {
      threw = true;
    }
    check("a compile that throws leaves nothing held", !gate.holding && (threw || gate.holds(1, () => shown([])) === false));
  }

  {
    const p = program(false);
    delete p.isReady;
    check("no parallel compile (Firefox): nothing to ask, nothing waited for", stillLinking([p]).length === 0);
  }

  {
    const up: number[] = [];
    let frame = 0;
    const tick = setInterval(() => frame++, 1);
    const renderer = { initTexture: () => void up.push(frame) } as unknown as THREE.WebGLRenderer;
    const tex = () => new THREE.DataTexture(new Uint8Array(1024 * 1024 * 4), 1024, 1024);
    const all = [tex(), tex(), tex(), tex()];
    await uploadAhead(renderer, all, () => false, 8 * 1024 * 1024);
    check("the textures go up a few at a time", up.length === 4 && up[0] === up[1] && up[2] > up[1], up.join(" "));
    up.length = 0;
    await uploadAhead(renderer, all, () => up.length >= 1, 8 * 1024 * 1024);
    check("... and stop when the wait is over", up.length === 1);
    clearInterval(tick);
  }

  {
    const compiled: THREE.Material[] = [];
    const renderer = {
      shadowMap: { enabled: true, type: THREE.PCFShadowMap },
      localClippingEnabled: false,
      extensions: { has: () => true, get: () => ({}) },
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      properties: { get: () => ({ currentProgram: { isReady: () => true, getUniforms: () => undefined } }) },
      compile: (some: { traverse(fn: (o: THREE.Mesh) => void): void }) => some.traverse((o) => compiled.push(o.material as THREE.Material)),
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();
    const map = new THREE.Texture();
    const tyre = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map }));
    const depth = new THREE.MeshDepthMaterial();
    tyre.castShadow = true;
    tyre.customDepthMaterial = depth;
    scene.add(tyre);
    await compileShadowCasters(renderer, scene, new THREE.PerspectiveCamera(), { target: null }, new Map());
    check("a caster's own depth material is what is compiled", compiled.includes(depth) && !compiled.includes(tyre.material), compiled.map((m) => m.type).join(" "));
    check("... dressed as the shadow pass dresses it", depth.map === map && depth.side === THREE.BackSide);
    check("... and the object keeps what it wears", (tyre.material as THREE.Material).type === "MeshStandardMaterial");
  }

  console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
