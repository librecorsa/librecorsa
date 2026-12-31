/**
 * The simulation worker as the site ships it (#357). Next's compiler folds `typeof window` to "object" in every browser
 * bundle, the worker's included, so a module the worker loads that reads the address behind that test throws as the
 * worker starts (`window is not defined`), and every AI race waited on the grid for a car that never came.
 *
 * - The worker's entry (src/lib/sim/runtime/sim-worker.ts) bundled for the browser with that fold, started in a thread
 *   with a worker's globals only (`self`, `location`, `postMessage`: no `window`, `document` or `localStorage`). It must
 *   load, make the car, and drive it for the page's end (`sim-host.ts`).
 * - A worker that fails as it loads (`worker-sim-host.ts` with a stand-in `Worker`), silent as the site's was in Chrome
 *   (no `error` event, no answer) or with an `error` event: it is given up on, and the car made before the failure and
 *   the one made after are both the page's, with no race in the worker to wait on.
 *
 *   npx tsx scripts/verify/verify-sim-worker-bundle.ts
 */
import { build, type Plugin } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { createSimHost, type SimTransport } from '../../src/lib/sim/runtime/sim-host';
import { commandTransfer, type SimEvent } from '../../src/lib/sim/runtime/sim-protocol';
import { startSimWorker } from '../../src/lib/sim/runtime/worker-sim-host';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { getActiveTrackData } from '../../src/lib/track-data';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const repo = resolve(__dirname, '../..');
const dir = mkdtempSync(join(tmpdir(), 'lc-sim-worker-'));

function setUp(car: SimulatorCar): void {
  car.aiAutopilot = false;
  car.assistPreset = 'semi_pro';
  car.autoGearbox = true;
  car.aeroPreset = 'balanced';
  car.tireCompound = 'medium';
  car.resetToStartGrid(false);
}

/**
 * Next's client compile (next/dist/build/swc/options.js, `optimizer.globals.typeofs.window: 'object'`) for the
 * project's own files: `typeof window` alone, not `typeof window.x`, becomes the string "object"
 */
const foldedFiles: string[] = [];
const foldTypeofWindow: Plugin = {
  name: 'fold-typeof-window',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/].*\.tsx?$/ }, (args) => {
      const source = readFileSync(args.path, 'utf8');
      const folded = source.replace(/typeof\s+window(?![\w$.?[])/g, '"object"');
      if (folded === source) return undefined;
      foldedFiles.push(args.path.slice(repo.length + 1));
      return { contents: folded, loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts' };
    });
  },
};

async function bundledWorker(): Promise<string> {
  const out = join(dir, 'sim-worker.mjs');
  await build({
    entryPoints: [join(repo, 'src/lib/sim/runtime/sim-worker.ts')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    outfile: out,
    tsconfig: join(repo, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
    plugins: [foldTypeofWindow],
  });
  // A dedicated worker's globals, and none of a window's: the address is the worker script's own, with no query
  const boot = join(dir, 'boot.mjs');
  writeFileSync(
    boot,
    `import { parentPort, workerData } from 'node:worker_threads';
for (const name of ['window', 'document', 'localStorage', 'sessionStorage']) {
  if (name in globalThis) Object.defineProperty(globalThis, name, { configurable: true, get() { throw new ReferenceError(name + ' is not defined'); } });
}
globalThis.self = globalThis;
globalThis.location = new URL(workerData.address);
globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
Object.defineProperty(globalThis, 'onmessage', {
  configurable: true,
  set(handler) {
    parentPort.removeAllListeners('message');
    if (handler) parentPort.on('message', (data) => handler({ data }));
  },
});
await import(workerData.bundle);
`
  );
  return boot;
}

/** The bundled worker behind the transport the page has (`worker-sim-host.ts`), on the real clock */
function threadTransport(boot: string, bundle: string): SimTransport & { errors: string[]; terminate(): Promise<number> } {
  const worker = new Worker(boot, {
    workerData: { bundle: pathToFileURL(bundle).href, address: 'https://librecorsa.org/_next/static/chunks/sim-worker.js#params=x' },
    stdout: true,
    stderr: true,
  });
  worker.stdout.on('data', () => {});
  worker.stderr.on('data', () => {});
  const listeners = new Set<(event: SimEvent) => void>();
  const errors: string[] = [];
  let failed: string | null = null;
  worker.on('message', (event: SimEvent) => {
    if (event.type === 'error') errors.push(event.message);
    for (const listener of listeners) listener(event);
  });
  worker.on('error', (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    failed = message;
    errors.push(`uncaught: ${message}`);
    for (const listener of listeners) listener({ type: 'error', message });
  });
  return {
    post: (command) => {
      if (failed !== null) return;
      const transfer = commandTransfer(command);
      worker.postMessage(command, transfer ?? []);
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: () => listeners.clear(),
    get failed() {
      return failed;
    },
    errors,
    terminate: () => worker.terminate(),
  };
}

async function shippedWorkerDrivesTheCar(): Promise<void> {
  const boot = await bundledWorker();
  const bundle = join(dir, 'sim-worker.mjs');
  check(
    'the worker bundle is compiled with `typeof window` folded, as the site builds it',
    foldedFiles.length > 0,
    `${foldedFiles.length} of its own files folded: ${foldedFiles.map((f) => f.replace(/^.*[\\/]/, '')).join(', ')}`
  );

  const transport = threadTransport(boot, bundle);
  const track = getActiveTrackData(1200);
  const host = createSimHost(transport);
  const car = host.adopt(vehicleModelSpec('lc26').createSim(track, null), 'lc26');
  setUp(car);
  car.aiAutopilot = true;

  // The car waits on its grid spot, unstepped as in the menus, until the worker has it; then frames at 60 a second on
  // the real clock, as the game makes them, for a few seconds
  const started = performance.now();
  while (!host.remote && (performance.now() - started) / 1000 < 40 && transport.failed === null) {
    await sleep(16);
    host.endFrame(true);
  }
  const tookAt = car.worldPosition.clone();
  let last = performance.now();
  const driveFrom = last;
  while (host.remote && (last - driveFrom) / 1000 < 5 && transport.failed === null) {
    await sleep(16);
    const now = performance.now();
    car.step(Math.min(0.05, (now - last) / 1000), {});
    last = now;
    host.endFrame(true);
  }
  const uncaught = transport.errors.find((e) => e.startsWith('uncaught'));
  check('the worker loads with no `window` and nothing thrown', transport.failed === null && transport.errors.length === 0, uncaught ?? transport.errors[0] ?? '');
  const movedM = car.worldPosition.distanceTo(tookAt);
  check('the worker makes the car and drives it', host.remote && movedM > 10, `${movedM.toFixed(0)} m in the worker, ${(car.vxMs * 3.6).toFixed(0)} km/h`);
  host.dispose();
  await transport.terminate();
}

/**
 * `worker-sim-host.ts` over a stand-in `Worker` that fails as it loads: `silent` as the site's did in Chrome (no
 * `error` event on the page, no answer ever), else with an `error` event
 */
async function failedWorkerLeavesThePageTheCar(silent: boolean): Promise<void> {
  const how = silent ? 'a silent' : 'an erroring';
  const g = globalThis as { Worker?: unknown };
  const realWorker = g.Worker;
  let terminated = false;
  class FailingWorker {
    onmessage: ((e: MessageEvent) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor() {
      if (!silent) setTimeout(() => this.onerror?.({ message: 'window is not defined' }), 5);
    }
    postMessage(): void {}
    terminate(): void {
      terminated = true;
    }
  }
  g.Worker = FailingWorker;
  try {
    const transport = startSimWorker({ startTimeoutMs: 150 });
    const track = getActiveTrackData(1200);
    const host = createSimHost(transport);
    // The session's first car is made before the failure is known, the race's after it
    const before = host.adopt(vehicleModelSpec('lc26').createSim(track, null), 'lc26');
    setUp(before);
    const ping = transport.ping().then(
      () => 'answered',
      () => 'rejected'
    );
    await sleep(silent ? 300 : 40);
    check(`${how} worker: the transport gives it up and ends it`, transport.failed !== null && transport.failed !== undefined && terminated, String(transport.failed));
    check(`${how} worker: a ping to it is rejected`, (await ping) === 'rejected');
    host.endFrame(true);
    check(`${how} worker: the car made before is the page's`, !host.remote && host.raceLink() === null);
    const after = host.adopt(vehicleModelSpec('lc26').createSim(track, null), 'lc26');
    setUp(after);
    host.endFrame(true);
    check(`${how} worker: a car made after is the page's, with no race in the worker to wait on`, !host.remote && host.raceLink() === null);
    const from = after.worldPosition.clone();
    for (let i = 0; i < 120; i++) {
      after.step(1 / 60, { throttle: 1 });
      host.endFrame(true);
    }
    const movedM = after.worldPosition.distanceTo(from);
    check(`${how} worker: the page drives it`, movedM > 5 && !host.remote, `${movedM.toFixed(1)} m and ${(after.vxMs * 3.6).toFixed(0)} km/h after 2 s`);
    host.dispose();
  } finally {
    g.Worker = realWorker;
  }
}

async function main(): Promise<void> {
  try {
    await shippedWorkerDrivesTheCar();
    await failedWorkerLeavesThePageTheCar(true);
    await failedWorkerLeavesThePageTheCar(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nThe shipped simulation worker drives the car, and a failed one leaves the page the car');
  process.exit(0);
}
void main();
