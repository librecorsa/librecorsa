#!/usr/bin/env node
// Loads both sim WASM bundles (public/wasm/st and public/wasm/mt, built by
// scripts/build-wasm.sh) in Node and checks that each reports the same determinism
// golden digest, ABI layout fingerprint and SAB size as the native build pins.
// It then replays the two world scenarios through WasmSimWorld.step_500hz on each
// bundle: the V3 one (crates/lc-wasm/tests/fixtures/world_scenario.json) on
// WasmSimWorld.new_v3() and the V4 one (world_scenario_v4.json) on the default
// new(). For each it checks the world state digest, the final shared-buffer image
// digest and the digest over every call's image against the ones the native test
// locks there.
// Exit 0 only if every check passes. Run: node scripts/verify-wasm-determinism.mjs
// (under an arm64 and an x86_64 Node to cover both hosts).
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const EXPECTED_GOLDEN = 'a1eacc89afb1ace92239996331d64b56c71f5c954a6c18f3e0afea1f20c26082';
const EXPECTED_ABI = 'f6df5fee83278bb11e1a504c25e0e03da282d1937086839768b914d92fd5f5ac';
const EXPECTED_SAB_BYTES = 23808;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const fixture = (name) => JSON.parse(readFileSync(join(ROOT, 'crates/lc-wasm/tests/fixtures', name), 'utf8'));
const SCENARIOS = [
  { label: 'V3', scenario: fixture('world_scenario.json'), make: (mod) => mod.WasmSimWorld.new_v3() },
  { label: 'V4', scenario: fixture('world_scenario_v4.json'), make: (mod) => new mod.WasmSimWorld() },
];

// InputCommand slot 0 (crates/lc-sim/src/abi.rs) and the header's ffb_write_idx.
const SAB_CMD_OFFSET = 64;
const SAB_FFB_WRITE_IDX = 40;
const FIXED_DT_S = 0.002;

function unhex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// The scenario on one bundle, written into the image as the page writes a command.
// A scenario on one bundle, on the world `make` builds.
function runScenario(mod, SCENARIO, make) {
  const world = make(mod);
  for (const op of SCENARIO.ops) {
    if (op.op === 'setup') world.load_setup_lcs4(op.car, unhex(op.lcs4));
    else if (op.op === 'spawn') world.spawn_car(op.car, op.vehicle, op.x, op.y, op.z, op.yaw, op.speed);
    else if (op.op === 'water') world.set_water_mm(op.mm);
    else if (op.op === 'evolution') world.init_track_evolution(op.length_m, op.base_c);
    else throw new Error(`unknown op ${op.op}`);
  }
  const steps = SCENARIO.steps_per_call;
  const image = new Uint8Array(EXPECTED_SAB_BYTES);
  const view = new DataView(image.buffer);
  const chain = createHash('sha256');
  const ticks = [];
  SCENARIO.commands.forEach((c, k) => {
    image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + 128);
    view.setUint32(SAB_CMD_OFFSET, k + 1, true);
    view.setUint32(SAB_CMD_OFFSET + 4, c.flags, true);
    view.setFloat64(SAB_CMD_OFFSET + 16, steps * FIXED_DT_S, true);
    view.setFloat32(SAB_CMD_OFFSET + 24, c.throttle, true);
    view.setFloat32(SAB_CMD_OFFSET + 28, c.brake, true);
    view.setFloat32(SAB_CMD_OFFSET + 32, c.steer, true);
    view.setUint32(SAB_CMD_OFFSET + 68, 1, true);
    view.setUint32(SAB_FFB_WRITE_IDX, 0, true);
    ticks.push(world.step_500hz(image, steps));
    chain.update(image);
  });
  const state = world.state_sha256_hex();
  world.free();
  return {
    state,
    sab: createHash('sha256').update(image).digest('hex'),
    chain: chain.digest('hex'),
    ticks,
  };
}

const BUNDLES = [
  { name: 'lc-sim-st', dir: 'public/wasm/st', threads: false },
  { name: 'lc-sim-mt', dir: 'public/wasm/mt', threads: true },
];

// --- wasm import-section reader: the memory import's limits and shared flag ---
function readLeb(bytes, pos) {
  let result = 0n;
  let shift = 0n;
  for (;;) {
    const b = bytes[pos++];
    result |= BigInt(b & 0x7f) << shift;
    shift += 7n;
    if ((b & 0x80) === 0) return [Number(result), pos];
  }
}

function memoryImport(bytes) {
  let pos = 8; // magic + version
  while (pos < bytes.length) {
    const id = bytes[pos++];
    let size;
    [size, pos] = readLeb(bytes, pos);
    const end = pos + size;
    if (id !== 2) {
      pos = end;
      continue;
    }
    let count;
    [count, pos] = readLeb(bytes, pos);
    for (let i = 0; i < count; i++) {
      const names = [];
      for (let k = 0; k < 2; k++) {
        let len;
        [len, pos] = readLeb(bytes, pos);
        names.push(new TextDecoder().decode(bytes.subarray(pos, pos + len)));
        pos += len;
      }
      const kind = bytes[pos++];
      const limits = () => {
        const flags = bytes[pos++];
        let initial;
        let maximum;
        [initial, pos] = readLeb(bytes, pos);
        if (flags & 1) [maximum, pos] = readLeb(bytes, pos);
        return { flags, initial, maximum, shared: (flags & 2) !== 0 };
      };
      if (kind === 0) [, pos] = readLeb(bytes, pos);
      else if (kind === 1) { pos++; limits(); }
      else if (kind === 2) return { module: names[0], field: names[1], ...limits() };
      else if (kind === 3) pos += 2;
      else if (kind === 4) { pos++; [, pos] = readLeb(bytes, pos); }
      else throw new Error(`unknown import kind ${kind}`);
    }
    return null;
  }
  return null;
}

const failures = [];
function check(label, actual, expected) {
  const ok = actual === expected;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}: ${actual}${ok ? '' : ` (expected ${expected})`}`);
  if (!ok) failures.push(`${label}: ${actual} !== ${expected}`);
}

// The rayon worker helper imported by the MT glue registers a message listener
// on `self` when it loads. Node has no `self`; an inert EventTarget stands in.
// The thread pool itself (initThreadPool) needs browser Web Workers and is not
// started here.
if (typeof globalThis.self === 'undefined') globalThis.self = new EventTarget();

console.log(`node ${process.version} ${process.platform}-${process.arch}`);

for (const b of BUNDLES) {
  const jsPath = join(ROOT, b.dir, `${b.name}.js`);
  const wasmPath = join(ROOT, b.dir, `${b.name}_bg.wasm`);
  console.log(`${b.name}  (${relative(ROOT, wasmPath)})`);
  let bytes;
  try {
    bytes = readFileSync(wasmPath);
  } catch {
    failures.push(`${b.name}: missing ${relative(ROOT, wasmPath)}; run scripts/build-wasm.sh`);
    console.log('  FAIL bundle missing; run scripts/build-wasm.sh');
    continue;
  }
  const jsBytes = statSync(jsPath).size;
  console.log(`  wasm ${bytes.length} B, js glue ${jsBytes} B`);

  const mod = await import(pathToFileURL(jsPath).href);
  const mem = memoryImport(bytes);
  const t0 = performance.now();
  if (b.threads) {
    if (!mem) {
      failures.push(`${b.name}: no imported memory`);
      console.log('  FAIL no imported memory (expected --import-memory)');
      continue;
    }
    check('memory import shared', mem.shared, true);
    const memory = new WebAssembly.Memory({
      initial: mem.initial,
      maximum: mem.maximum,
      shared: true,
    });
    mod.initSync({ module: bytes, memory });
    check('memory is SharedArrayBuffer', memory.buffer instanceof SharedArrayBuffer, true);
    console.log(`  memory ${mem.module}.${mem.field} initial=${mem.initial} maximum=${mem.maximum} pages`);
    check('initThreadPool exported', typeof mod.initThreadPool, 'function');
  } else {
    check('no imported memory (single-threaded)', mem === null, true);
    mod.initSync({ module: bytes });
  }
  const tInit = performance.now() - t0;

  const t1 = performance.now();
  const golden = mod.determinism_golden_hex();
  const tGolden = performance.now() - t1;
  // A second run must agree (no hidden state).
  const golden2 = mod.determinism_golden_hex();

  check('determinism_golden_hex', golden, EXPECTED_GOLDEN);
  check('determinism_golden_hex (2nd run)', golden2, EXPECTED_GOLDEN);
  check('abi_layout_fingerprint_hex', mod.abi_layout_fingerprint_hex(), EXPECTED_ABI);
  check('abi_total_bytes', mod.abi_total_bytes(), EXPECTED_SAB_BYTES);
  check('wasm_has_threads', mod.wasm_has_threads(), b.threads);
  console.log(`  init ${tInit.toFixed(1)} ms, 10k-vector golden ${tGolden.toFixed(1)} ms`);

  for (const { label, scenario: SCENARIO, make } of SCENARIOS) {
    const t2 = performance.now();
    const world = runScenario(mod, SCENARIO, make);
    const tWorld = performance.now() - t2;
    const again = runScenario(mod, SCENARIO, make);
    check(`${label} world scenario ticks`, world.ticks.join(','), SCENARIO.commands.map((_, k) => (k + 1) * SCENARIO.steps_per_call).join(','));
    check(`${label} world state_sha256`, world.state, SCENARIO.expect.state_sha256);
    check(`${label} world sab_sha256`, world.sab, SCENARIO.expect.sab_sha256);
    check(`${label} world sab_chain_sha256`, world.chain, SCENARIO.expect.sab_chain_sha256);
    check(`${label} world state_sha256 (2nd run)`, again.state, SCENARIO.expect.state_sha256);
    console.log(`  ${label} world scenario ${SCENARIO.commands.length * SCENARIO.steps_per_call} steps in ${tWorld.toFixed(1)} ms`);
  }
}

if (failures.length) {
  console.error(`\nverify-wasm-determinism: ${failures.length} failure(s)`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`\nverify-wasm-determinism: native, lc-sim-st and lc-sim-mt agree bit for bit (${process.arch})`);
