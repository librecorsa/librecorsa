/**
 * Checks the dual-mode sim WASM loader (wasm-loader.ts) and the cross-origin isolation it depends on:
 *
 *   npx tsx src/lib/sim/transport/wasm-loader-test.ts
 *
 *  1. The SIMD128 and threads probes validate in this engine, and detection needs every one of its five checks
 *  2. Worker thread and grid cap rules
 *  3. mt → st fallback (no isolation, a pool that fails to start), and an ABI mismatch refused
 *  4. wasm-loader.ts touches no DOM or three.js
 *  5. public/_headers isolates every page once (one COEP value), keeps CORP off / and /play, and gives /wasm/* and
 *     /basis/* CORP
 *  6. public/sw.js, run against a stand-in server and cache: an isolated shell's offline page keeps COOP and COEP, a
 *     plain shell's page stays plain, pages are checked before chunks are reused whatever the manifest's order, and a
 *     /wasm/* file comes from the server whenever it answers (never a kept copy missing COEP or CORP, nor an older
 *     build's), the kept copy only offline
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { EXPECTED_ABI_SHA256, SAB_TOTAL_BYTES } from './abi';
import {
  AbiMismatchError,
  SHARED_MAXIMUM_PAGES,
  createSharedMemory,
  MT_GLUE,
  SIMD128_PROBE,
  ST_GLUE,
  THREADS_PROBE,
  detectWasmCapabilities,
  loadSimWasm,
  recommendedGridCap,
  recommendedWorkerThreads,
  type CapabilityEnv,
  type SimWasmModule,
  type WasmCapabilities,
} from './wasm-loader';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '../../../..');

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ''}`);
  }
}
async function run(section: string, fn: () => void | Promise<void>): Promise<void> {
  const before = failures;
  try {
    await fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${section}: threw ${err instanceof Error ? err.stack : String(err)}`);
  }
  console.log(`${failures === before ? 'PASS' : 'FAIL'}  ${section}`);
}
async function rejects(p: Promise<unknown>, kind?: new (...args: never[]) => Error): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (err) {
    return !kind || err instanceof kind;
  }
}

const isolatedEnv: CapabilityEnv = {
  crossOriginIsolated: true,
  SharedArrayBuffer,
  Atomics,
  validate: (b) => WebAssembly.validate(b),
  hardwareConcurrency: 8,
};

// ---- 1. capability probes
async function probes(): Promise<void> {
  await run('SIMD128 and threads probes validate with the real WebAssembly.validate', () => {
    check('SIMD128 probe valid', WebAssembly.validate(SIMD128_PROBE));
    check('threads probe valid', WebAssembly.validate(THREADS_PROBE));
    // One byte off (the opcode prefix) is not a valid module: the probes are what pass, not any bytes
    const broken = SIMD128_PROBE.slice();
    broken[broken.length - 4] = 0xff;
    check('a corrupted probe is invalid', !WebAssembly.validate(broken));
    const unbounded = THREADS_PROBE.slice();
    unbounded[21] = 2; // memory limits flag 3 (shared, with max) -> 2 (shared, no max): a shared memory needs a maximum
    check('a shared memory without a maximum is invalid', !WebAssembly.validate(unbounded));
  });

  await run('detection needs isolation, SharedArrayBuffer, Atomics, SIMD128 and threads', () => {
    const all = detectWasmCapabilities(isolatedEnv);
    check('all present -> mtCapable', all.mtCapable && all.simd128 && all.threads && all.hardwareConcurrency === 8, JSON.stringify(all));
    const without = (patch: Partial<CapabilityEnv>) => detectWasmCapabilities({ ...isolatedEnv, ...patch });
    check('not isolated -> st', !without({ crossOriginIsolated: false }).mtCapable);
    check('crossOriginIsolated must be exactly true', !without({ crossOriginIsolated: 'true' }).mtCapable);
    check('no SharedArrayBuffer -> st', !without({ SharedArrayBuffer: undefined }).mtCapable);
    check('no Atomics -> st', !without({ Atomics: undefined }).mtCapable);
    check('a validate that rejects -> st', !without({ validate: () => false }).mtCapable);
    check('a validate that throws -> st', !without({ validate: () => { throw new Error('x'); } }).mtCapable);
    const simdOnly = without({ validate: (b) => b === SIMD128_PROBE });
    check('SIMD without threads -> st', simdOnly.simd128 && !simdOnly.threads && !simdOnly.mtCapable);
    check('bad hardwareConcurrency is undefined', without({ hardwareConcurrency: 0 }).hardwareConcurrency === undefined);
    // This process: Node is not cross-origin isolated
    const node = detectWasmCapabilities();
    check('Node: SIMD128 and threads detected, not isolated', node.simd128 && node.threads && !node.crossOriginIsolated && !node.mtCapable, JSON.stringify(node));
  });
}

// ---- 2. thread and grid rules
async function rules(): Promise<void> {
  await run('worker threads clamp to 2..6', () => {
    const want: [number | undefined, number][] = [[1, 2], [2, 2], [4, 2], [6, 4], [8, 6], [16, 6], [undefined, 2]];
    for (const [hc, n] of want) check(`hc ${hc} -> ${n}`, recommendedWorkerThreads(hc) === n, String(recommendedWorkerThreads(hc)));
  });
  await run('grid cap: 20 with threads or 6+ cores, 12 single-threaded on low-core devices', () => {
    check('mt, 4 cores -> 20', recommendedGridCap('mt', 4) === 20);
    check('mt, unknown -> 20', recommendedGridCap('mt') === 20);
    check('st, 8 cores -> 20', recommendedGridCap('st', 8) === 20);
    check('st, 6 cores -> 20', recommendedGridCap('st', 6) === 20);
    check('st, 4 cores -> 12', recommendedGridCap('st', 4) === 12);
    check('st, 2 cores -> 12', recommendedGridCap('st', 2) === 12);
    check('st, unknown -> 12', recommendedGridCap('st') === 12);
  });
}

// ---- 3. loading
interface MockBuild {
  module: SimWasmModule;
  calls: string[];
}
function mockBuild(opts: { pool?: 'ok' | 'fail' | 'missing'; total?: number; fingerprint?: string } = {}): MockBuild {
  const calls: string[] = [];
  const module: SimWasmModule = {
    async default(init) {
      calls.push(`init${init?.memory ? `:shared=${init.memory.buffer instanceof SharedArrayBuffer}` : ''}`);
    },
    abi_total_bytes: () => opts.total ?? SAB_TOTAL_BYTES,
    abi_layout_fingerprint_hex: () => opts.fingerprint ?? EXPECTED_ABI_SHA256,
  };
  if (opts.pool !== 'missing') {
    module.initThreadPool = async (n) => {
      calls.push(`pool:${n}`);
      if (opts.pool === 'fail') throw new Error('Worker construction blocked');
    };
  }
  return { module, calls };
}
function importer(builds: Record<string, MockBuild>) {
  const asked: string[] = [];
  return {
    asked,
    importModule: async (url: string) => {
      asked.push(url);
      const hit = Object.entries(builds).find(([file]) => url.endsWith(file));
      if (!hit) throw new Error(`no build at ${url}`);
      return hit[1].module;
    },
  };
}
const caps = (env: CapabilityEnv): WasmCapabilities => detectWasmCapabilities({ ...isolatedEnv, ...env });
const small = { initial: 1, maximum: 16 };

async function loading(): Promise<void> {
  await run('isolated: the mt build on shared memory with a pool sized from the cores', async () => {
    const mt = mockBuild();
    const st = mockBuild();
    const imp = importer({ [MT_GLUE]: mt, [ST_GLUE]: st });
    const got = await loadSimWasm({ capabilities: caps({}), importModule: imp.importModule, memoryPages: small, origin: 'https://librecorsa.org/play' });
    check('mode mt', got.mode === 'mt' && got.gridCap === 20 && !got.fallbackReason, JSON.stringify({ mode: got.mode, reason: got.fallbackReason }));
    check('glue from /wasm/mt/lc-sim-mt.js', imp.asked.length === 1 && imp.asked[0] === 'https://librecorsa.org/wasm/mt/lc-sim-mt.js', imp.asked.join(','));
    check('shared memory passed to init, pool of 6 for 8 cores', mt.calls.join(',') === 'init:shared=true,pool:6', mt.calls.join(','));
    check('memory is a SharedArrayBuffer', got.memory?.buffer instanceof SharedArrayBuffer);
    const one = mockBuild();
    const solo = await loadSimWasm({ capabilities: caps({}), threads: 1, importModule: importer({ [MT_GLUE]: one }).importModule, memoryPages: small });
    check('threads 1: no pool started', solo.mode === 'mt' && solo.threads === 1 && one.calls.join(',') === 'init:shared=true', one.calls.join(','));
  });

  await run('not isolated: straight to the st build, never the mt glue', async () => {
    const mt = mockBuild();
    const st = mockBuild();
    const imp = importer({ [MT_GLUE]: mt, [ST_GLUE]: st });
    const got = await loadSimWasm({ capabilities: caps({ crossOriginIsolated: false, hardwareConcurrency: 4 }), importModule: imp.importModule });
    check('mode st, grid 12 on 4 cores', got.mode === 'st' && got.threads === 1 && got.gridCap === 12, JSON.stringify({ mode: got.mode, cap: got.gridCap }));
    check('only the st glue loaded', imp.asked.length === 1 && imp.asked[0].endsWith('/wasm/st/lc-sim-st.js') && mt.calls.length === 0, imp.asked.join(','));
    check('reason names the missing isolation', /not cross-origin isolated/.test(got.fallbackReason ?? ''), got.fallbackReason);
    const forced = await loadSimWasm({ capabilities: caps({}), forceMode: 'st', importModule: importer({ [ST_GLUE]: mockBuild() }).importModule });
    check('forceMode st skips mt', forced.mode === 'st' && !forced.fallbackReason);
  });

  await run('a thread pool that fails to start falls back to st', async () => {
    for (const pool of ['fail', 'missing'] as const) {
      const mt = mockBuild({ pool });
      const st = mockBuild();
      const imp = importer({ [MT_GLUE]: mt, [ST_GLUE]: st });
      const got = await loadSimWasm({ capabilities: caps({}), importModule: imp.importModule, memoryPages: small });
      check(`pool ${pool}: st`, got.mode === 'st' && imp.asked.length === 2 && st.calls.join(',') === 'init', JSON.stringify({ mode: got.mode, asked: imp.asked }));
      check(`pool ${pool}: reason kept`, /mt failed to start/.test(got.fallbackReason ?? ''), got.fallbackReason);
    }
    const imp = importer({ [ST_GLUE]: mockBuild() });
    const got = await loadSimWasm({ capabilities: caps({}), importModule: imp.importModule });
    check('mt glue missing: st', got.mode === 'st' && /mt failed to start/.test(got.fallbackReason ?? ''));
  });

  await run('a thread pool that never answers is given up for st', async () => {
    const mt = mockBuild();
    mt.module.initThreadPool = () => new Promise<never>(() => undefined);
    const st = mockBuild();
    const imp = importer({ [MT_GLUE]: mt, [ST_GLUE]: st });
    const got = await loadSimWasm({ capabilities: caps({}), importModule: imp.importModule, memoryPages: small, poolTimeoutMs: 20 });
    check('st after the wait', got.mode === 'st' && /took over 20 ms/.test(got.fallbackReason ?? ''), got.fallbackReason);
  });

  await run('a shared memory the device refuses is asked for smaller', () => {
    const asked: number[] = [];
    const refuseOver = (limit: number) => (d: WebAssembly.MemoryDescriptor) => {
      asked.push(d.maximum!);
      if (d.maximum! > limit) throw new RangeError('Out of memory');
      return new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    };
    createSharedMemory(1, SHARED_MAXIMUM_PAGES, refuseOver(4096));
    check('1 GiB, 512 MiB, then 256 MiB', asked.join(',') === '16384,8192,4096', asked.join(','));
    let thrown = '';
    try {
      createSharedMemory(1, SHARED_MAXIMUM_PAGES, refuseOver(0));
    } catch (err) {
      thrown = (err as Error).message;
    }
    check('none taken: the refusal is thrown', thrown === 'Out of memory', thrown);
  });

  await run('a build reporting another ABI is refused, never fallen back from', async () => {
    const wrongPrint = mockBuild({ fingerprint: '0'.repeat(64) });
    const st = mockBuild();
    const imp = importer({ [MT_GLUE]: wrongPrint, [ST_GLUE]: st });
    check('mt fingerprint mismatch rejects', await rejects(loadSimWasm({ capabilities: caps({}), importModule: imp.importModule, memoryPages: small }), AbiMismatchError));
    check('and st is not tried', imp.asked.length === 1, imp.asked.join(','));
    check('and no thread pool started for it', !wrongPrint.calls.some((c) => c.startsWith('pool')), wrongPrint.calls.join(','));
    const wrongSize = importer({ [ST_GLUE]: mockBuild({ total: SAB_TOTAL_BYTES + 8 }) });
    check('st total bytes mismatch rejects', await rejects(loadSimWasm({ capabilities: caps({ crossOriginIsolated: false }), importModule: wrongSize.importModule }), AbiMismatchError));
    const stPrint = importer({ [ST_GLUE]: mockBuild({ fingerprint: EXPECTED_ABI_SHA256.toUpperCase() }) });
    check('fingerprint compared exactly', await rejects(loadSimWasm({ capabilities: caps({ crossOriginIsolated: false }), importModule: stPrint.importModule }), AbiMismatchError));
  });
}

// ---- 4. worker safety
async function workerSafety(): Promise<void> {
  await run('wasm-loader.ts loads only abi.ts and touches no DOM or three.js', () => {
    const src = readFileSync(path.join(here, 'wasm-loader.ts'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const imports = [...code.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    // `import type` is erased from the build: only the session inputs' types (a module with no imports of its own)
    const typeOnly = [...code.matchAll(/^\s*import\s+type\b[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const loaded = imports.filter((m) => !typeOnly.includes(m));
    check('loads only ./abi', loaded.length === 1 && loaded[0] === './abi', loaded.join(','));
    check('types only from ./session-inputs', typeOnly.every((m) => m === './session-inputs'), typeOnly.join(','));
    const inputs = readFileSync(path.join(here, 'session-inputs.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    check('./session-inputs imports nothing', !/^\s*import\b/m.test(inputs));
    check('no require()', !/\brequire\(/.test(code));
    check('no three.js', !/three/i.test(code));
    check('no DOM globals', !/\b(window|document|HTMLElement|HTMLCanvasElement|requestAnimationFrame|localStorage|sessionStorage)\b/.test(code));
  });
}

// ---- 5. public/_headers
interface Rule {
  pattern: string;
  set: [string, string][];
  detach: string[];
}
function parseHeaders(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), set: [], detach: [] });
      continue;
    }
    const rule = rules[rules.length - 1];
    const t = line.trim();
    if (t.startsWith('!')) rule.detach.push(t.slice(1).trim().toLowerCase());
    else {
      const i = t.indexOf(':');
      rule.set.push([t.slice(0, i).trim().toLowerCase(), t.slice(i + 1).trim()]);
    }
  }
  return rules;
}
/** The headers a path gets: every matching rule in order, a repeated header joined with ", " as Cloudflare does */
function headersFor(rules: Rule[], p: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rules) {
    const re = new RegExp(`^${r.pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    if (!re.test(p)) continue;
    for (const d of r.detach) out.delete(d);
    for (const [k, v] of r.set) out.set(k, out.has(k) ? `${out.get(k)}, ${v}` : v);
  }
  return out;
}
async function headerRules(): Promise<void> {
  await run('public/_headers: every page isolated once; CORP on /wasm/* and /basis/*, off / and /play', () => {
    const text = readFileSync(path.join(root, 'public/_headers'), 'utf8');
    const rules = parseHeaders(text);
    for (const p of ['/', '/play', '/account', '/support', '/download', '/press']) {
      const h = headersFor(rules, p);
      check(`${p}: COOP same-origin`, h.get('cross-origin-opener-policy') === 'same-origin', h.get('cross-origin-opener-policy'));
      check(`${p}: COEP require-corp (one value)`, h.get('cross-origin-embedder-policy') === 'require-corp', h.get('cross-origin-embedder-policy'));
    }
    for (const p of ['/', '/play']) {
      const h = headersFor(rules, p);
      check(`${p}: no CORP, frame headers detached`, !h.has('cross-origin-resource-policy') && !h.has('x-frame-options') && !h.has('content-security-policy'), JSON.stringify([...h]));
    }
    check('/account keeps frame-ancestors', headersFor(rules, '/account').get('content-security-policy') === "frame-ancestors 'self'");
    for (const p of ['/wasm/mt/lc-sim-mt.js', '/wasm/mt/lc-sim-mt_bg.wasm', '/wasm/st/lc-sim-st.js', '/basis/basis_transcoder.wasm', '/basis/basis_transcoder.js', '/_next/static/chunks/a.js']) {
      const h = headersFor(rules, p);
      check(`${p}: COEP require-corp (one value) + CORP same-origin`, h.get('cross-origin-embedder-policy') === 'require-corp' && h.get('cross-origin-resource-policy') === 'same-origin', JSON.stringify([...h]));
    }
    check('/wasm/* revalidates (unhashed)', headersFor(rules, '/wasm/st/lc-sim-st.js').get('cache-control') === 'public, max-age=0, must-revalidate');
    check('/_next/static/* stays immutable', /immutable/.test(headersFor(rules, '/_next/static/chunks/a.js').get('cache-control') ?? ''));
    const csp = text.match(/Content-Security-Policy:\s*(.*)/)?.[1] ?? '';
    check('the Content-Security-Policy sets only frame-ancestors (no worker-src to block blob: workers)', csp === "frame-ancestors 'self'", csp);
  });
}

// ---- 6. public/sw.js against a stand-in server and cache
const ORIGIN = 'https://librecorsa.org';
const basic = (res: Response, url = '') => {
  Object.defineProperty(res, 'type', { value: 'basic' });
  if (url) Object.defineProperty(res, 'url', { value: url });
  return res;
};
class StandInCache {
  entries = new Map<string, { body: ArrayBuffer; status: number; headers: [string, string][] }>();
  async match(r: Request | string, o?: { ignoreSearch?: boolean }) {
    let key = typeof r === 'string' ? r : r.url;
    if (o?.ignoreSearch) key = key.replace(/\?.*$/, '');
    const e = this.entries.get(key);
    return e ? new Response(e.body.slice(0), { status: e.status, headers: e.headers }) : undefined;
  }
  async put(r: Request | string, res: Response) {
    this.entries.set(typeof r === 'string' ? r : r.url, { body: await res.arrayBuffer(), status: res.status, headers: [...res.headers] });
  }
  async delete(r: Request | string) {
    return this.entries.delete(typeof r === 'string' ? r : r.url);
  }
  async keys() {
    return [...this.entries.keys()].map((u) => new Request(u));
  }
}
class StandInStorage {
  caches = new Map<string, StandInCache>();
  async open(n: string) {
    if (!this.caches.has(n)) this.caches.set(n, new StandInCache());
    return this.caches.get(n)!;
  }
  async keys() {
    return [...this.caches.keys()];
  }
  async delete(n: string) {
    return this.caches.delete(n);
  }
}
class StandInSite {
  files = new Map<string, { body: string; headers: Record<string, string> }>();
  log: { path: string; cache?: string }[] = [];
  offline = false;
  fetch = async (input: Request | string, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const p = new URL(req.url).pathname;
    if (this.offline) throw new TypeError('Failed to fetch');
    this.log.push({ path: p, cache: init?.cache });
    const f = this.files.get(p);
    if (!f) return basic(new Response('not here', { status: 404 }), req.url);
    return basic(new Response(f.body, { status: 200, headers: { ETag: `"${f.body.length}"`, ...f.headers } }), req.url);
  };
}
const COI_PAGE = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const COI_CODE = { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' };

function startSw(site: StandInSite, storage: StandInStorage) {
  const listeners = new Map<string, ((e: object) => void)[]>();
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (t: string, fn: (e: object) => void) => listeners.set(t, [...(listeners.get(t) ?? []), fn]),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const navigator = { storage: { estimate: async () => ({ quota: 1e12, usage: 0 }) } };
  new Function('self', 'caches', 'fetch', 'navigator', readFileSync(path.join(root, 'public/sw.js'), 'utf8'))(self, storage, site.fetch, navigator);
  const fire = (t: string, e: object) => (listeners.get(t) ?? []).forEach((fn) => fn(e));
  return {
    async sync() {
      const work: Promise<unknown>[] = [];
      fire('message', { data: { type: 'librecorsa:sync-shell' }, waitUntil: (w: Promise<unknown>) => work.push(w) });
      await Promise.all(work);
    },
    async get(p: string, o: { navigate?: boolean; destination?: string } = {}) {
      let answer: Promise<Response> | null = null;
      const request = new Request(ORIGIN + p);
      if (o.navigate) Object.defineProperty(request, 'mode', { value: 'navigate' });
      if (o.destination) Object.defineProperty(request, 'destination', { value: o.destination });
      fire('fetch', { request, clientId: 'page', respondWith: (r: Promise<Response>) => (answer = Promise.resolve(r)), waitUntil: () => {} });
      return answer ? ((await answer) as Response) : null;
    },
  };
}
const manifest = (site: StandInSite, build: string, files: string[]) =>
  site.files.set('/offline-manifest.json', { body: JSON.stringify({ build, files }), headers: { 'Content-Type': 'application/json' } });

async function serviceWorker(): Promise<void> {
  await run('sw.js: a plain shell (no COEP anywhere) serves its pages offline as kept', async () => {
    const site = new StandInSite();
    const box = new StandInStorage();
    const sw = startSw(site, box);
    site.files.set('/', { body: '<html>home</html>', headers: {} });
    site.files.set('/play', { body: '<html>play</html>', headers: {} });
    manifest(site, 'p1', ['/', '/play']);
    await sw.sync();
    site.offline = true;
    const res = await sw.get('/', { navigate: true });
    check('offline page served', (await res?.text()) === '<html>home</html>');
    check('no COOP/COEP added', !res?.headers.has('cross-origin-opener-policy') && !res?.headers.has('cross-origin-embedder-policy'), JSON.stringify([...(res?.headers ?? [])]));
  });

  await run('sw.js: pages checked before chunks, and an isolated shell keeps COOP/COEP on every offline page', async () => {
    const site = new StandInSite();
    const box = new StandInStorage();
    const sw = startSw(site, box);
    // A pre-isolation shell: no COEP on its pages, a headerless worker chunk and WASM glue
    site.files.set('/', { body: '<html>home</html>', headers: {} });
    site.files.set('/play', { body: '<html>play v1</html>', headers: {} });
    site.files.set('/_next/static/chunks/sim-worker.js', { body: 'worker()', headers: {} });
    site.files.set('/wasm/st/lc-sim-st.js', { body: 'glue v1', headers: {} });
    manifest(site, 'old', ['/', '/play', '/_next/static/chunks/sim-worker.js', '/wasm/st/lc-sim-st.js']);
    await sw.sync();
    check('pre-isolation shell whole', !!(await (await box.open('librecorsa-shell-old')).match(`${ORIGIN}/__librecorsa-shell-complete`)));

    // Online, /wasm/* (unhashed) always comes from the server: never a kept copy without COEP/CORP, nor the last build's
    site.files.set('/wasm/st/lc-sim-st.js', { body: 'glue v2', headers: COI_CODE });
    let mark = site.log.length;
    const wasm = await sw.get('/wasm/st/lc-sim-st.js');
    check('/wasm/* is answered by the worker', wasm !== null);
    check('stale headerless /wasm/* not served: the server asked', site.log.slice(mark).some((e) => e.path === '/wasm/st/lc-sim-st.js'), JSON.stringify(site.log.slice(mark)));
    check('and its copy (with COEP + CORP) served', (await wasm?.text()) === 'glue v2' && wasm?.headers.get('cross-origin-resource-policy') === 'same-origin');
    site.offline = true;
    const offlineWasm = await sw.get('/wasm/st/lc-sim-st.js');
    check('offline, the kept /wasm/* copy still serves', (await offlineWasm?.text()) === 'glue v1');
    site.offline = false;

    // The isolated deploy: every page has COEP (only /play here, to show one page is enough), the chunk now has both
    // headers. The manifest lists the chunk BEFORE the pages: the pages must still be checked first
    site.files.set('/play', { body: '<html>play v2</html>', headers: COI_PAGE });
    site.files.set('/_next/static/chunks/sim-worker.js', { body: 'worker()', headers: COI_CODE });
    manifest(site, 'coi', ['/_next/static/chunks/sim-worker.js', '/wasm/st/lc-sim-st.js', '/', '/play']);
    mark = site.log.length;
    await sw.sync();
    const fetched = site.log.slice(mark);
    check('headerless chunk not reused into the isolated shell: refetched with reload', fetched.some((e) => e.path === '/_next/static/chunks/sim-worker.js' && e.cache === 'reload'), JSON.stringify(fetched));
    const kept = await (await box.open('librecorsa-shell-coi')).match(`${ORIGIN}/_next/static/chunks/sim-worker.js`);
    check('the kept chunk carries COEP', kept?.headers.get('cross-origin-embedder-policy') === 'require-corp');
    const mark2 = await (await box.open('librecorsa-shell-coi')).match(`${ORIGIN}/__librecorsa-shell-complete`);
    check('completeness record says isolated', (await mark2?.json())?.isolated === true);
    check('old shell gone', !box.caches.has('librecorsa-shell-old'));

    // A kept copy with every header is still not served over a newer server copy of the same name
    site.files.set('/wasm/st/lc-sim-st.js', { body: 'glue v3', headers: COI_CODE });
    const keptGlue = await (await box.open('librecorsa-shell-coi')).match(`${ORIGIN}/wasm/st/lc-sim-st.js`);
    check('kept glue is header-complete v2', (await keptGlue?.text()) === 'glue v2' && keptGlue?.headers.get('cross-origin-resource-policy') === 'same-origin');
    check('online /wasm/* serves the server\'s v3', (await (await sw.get('/wasm/st/lc-sim-st.js'))?.text()) === 'glue v3');
    site.files.delete('/wasm/st/lc-sim-st.js');
    check('a server 404 falls back to the kept copy', (await (await sw.get('/wasm/st/lc-sim-st.js'))?.text()) === 'glue v2');
    site.files.set('/wasm/st/lc-sim-st.js', { body: 'glue v3', headers: COI_CODE });

    site.offline = true;
    for (const p of ['/', '/play', '/index.html', '/play?room=x']) {
      const res = await sw.get(p, { navigate: true });
      const coop = res?.headers.get('cross-origin-opener-policy');
      const coep = res?.headers.get('cross-origin-embedder-policy');
      check(`offline ${p}: COOP same-origin + COEP require-corp`, coop === 'same-origin' && coep === 'require-corp', JSON.stringify({ coop, coep }));
      check(`offline ${p}: no CORP added`, !res?.headers.has('cross-origin-resource-policy'));
    }
  });

  await run('sw.js: an opaque response is never kept anywhere', () => {
    const src = readFileSync(path.join(root, 'public/sw.js'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    check('no no-cors fetch', !/no-cors/.test(code));
    check('keepable requires type basic', /res\.type !== "basic"/.test(code));
    check('the shell refuses a non-basic download', /got\.type !== "basic"/.test(code));
  });
}

// A CommonJS run under tsx has no top-level await
void (async () => {
  await probes();
  await rules();
  await loading();
  await workerSafety();
  await headerRules();
  await serviceWorker();
  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} WASM loader checks passed.`);
  process.exit(failures ? 1 : 0);
})();
