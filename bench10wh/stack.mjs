// stack.mjs <wasm folder> <fixtures folder>: how deep into its stack the sim's WASM goes, call by call. The stack lies at the start of the memory (--stack-first) and is empty between calls, so it is painted before a call and read after it
import { readFileSync } from 'node:fs'; import { join, resolve } from 'node:path'; import { pathToFileURL } from 'node:url';
globalThis.self ??= globalThis;
const [dir, fix] = process.argv.slice(2).map((p) => resolve(p));
const leb = (b, p) => { let r = 0n, s = 0n, x; do { x = b[p++]; r |= BigInt(x & 127) << s; s += 7n; } while (x & 128); return [Number(r), p]; };
const sleb = (b, p) => { let r = 0n, s = 0n, x; do { x = b[p++]; r |= BigInt(x & 127) << s; s += 7n; } while (x & 128); if (x & 64) r -= 1n << s; return [Number(r), p]; };
function look(b) { let p = 8, top = null, data = Infinity, mem = null; while (p < b.length) { const id = b[p++]; let n; [n, p] = leb(b, p); const end = p + n; let q = p, k;
  if (id === 2) { [k, q] = leb(b, q); for (let i = 0; i < k; i++) { for (let j = 0; j < 2; j++) { let l; [l, q] = leb(b, q); q += l; } const kind = b[q++]; if (kind === 0) [, q] = leb(b, q); else if (kind === 2) { const f = b[q++]; let a, m; [a, q] = leb(b, q); if (f & 1) [m, q] = leb(b, q); mem = { initial: a, maximum: m, shared: !!(f & 2) }; } else if (kind === 3) q += 2; else if (kind === 1) { q++; const f = b[q++]; [, q] = leb(b, q); if (f & 1) [, q] = leb(b, q); } } }
  if (id === 6) { [k, q] = leb(b, q); const g = []; for (let i = 0; i < k; i++) { const t = b[q++], mut = b[q++]; const op = b[q++]; let v = null; if (op === 0x41) [v, q] = sleb(b, q); else break; q++; g.push([t, mut, v]); } top = g.find(([t, m, v]) => t === 0x7f && m && v > 65536)?.[2] ?? null; look.globals = g; }
  if (id === 11) { [k, q] = leb(b, q); for (let i = 0; i < k; i++) { let f; [f, q] = leb(b, q); if (f === 0) { q++; let v; [v, q] = sleb(b, q); q++; data = Math.min(data, v); let l; [l, q] = leb(b, q); q += l; } else break; } }
  p = end; } return { top, data, mem }; }
for (const [name, threads] of [['st', false], ['mt', true]]) {
  const bytes = readFileSync(join(dir, name, `lc-sim-${name}_bg.wasm`)); const { top, data, mem } = look(bytes);
  const js = readFileSync(join(dir, name, `lc-sim-${name}.js`), 'utf8'); console.log(`== ${dir.split('/').pop()} ${name}: stack top ${top}, first data at ${data}, globals ${JSON.stringify(look.globals?.slice(0, 4))}, thread stack in the glue: ${(js.match(/thread_stack_size[^\n]{0,80}/g) ?? []).slice(0, 3).join(' | ')}`);
  if (!top) continue; const mod = await import(pathToFileURL(join(dir, name, `lc-sim-${name}.js`)).href);
  const memory = mem ? new WebAssembly.Memory({ initial: mem.initial, maximum: mem.maximum, shared: true }) : null;
  const ex = mod.initSync(memory ? { module: bytes, memory } : { module: bytes }); const buf = () => new Uint8Array((memory ?? ex.memory).buffer, 0, top);
  const most = {}; const call = (what, f) => { buf().fill(0xaa); let r, err; try { r = f(); } catch (e) { err = e; } const m = buf(); let i = 0; while (i < top && m[i] === 0xaa) i++; most[what] = Math.max(most[what] ?? 0, top - i); if (err) { console.log('   ', what, 'threw', String(err).slice(0, 160)); throw err; } return r; };
  for (const v of ['world_scenario.json', 'world_scenario_v4.json']) { const s = JSON.parse(readFileSync(join(fix, v))); const v3 = v === 'world_scenario.json', t = v3 ? 'V3 ' : 'V4 ';
    const w = call(t + 'new world', () => (v3 ? mod.WasmSimWorld.new_v3() : new mod.WasmSimWorld())); const unhex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
    const spawn = (o) => call(t + 'spawn_car', () => w.spawn_car(o.car, o.vehicle, o.x, o.y, o.z, o.yaw, o.speed));
    for (const o of s.ops) { if (o.op === 'setup') call(t + 'setup', () => w.load_setup_lcs4(o.car, unhex(o.lcs4))); else if (o.op === 'spawn') spawn(o); else if (o.op === 'water') call(t + 'water', () => w.set_water_mm(o.mm)); else if (o.op === 'evolution') call(t + 'evolution', () => w.init_track_evolution(o.length_m, o.base_c)); }
    if (!v3) for (let k = 0; k < 20; k++) spawn({ car: k, vehicle: k % 2, x: (k % 2) * 6, y: 0, z: -k * 9, yaw: 0, speed: 0 });
    const image = new Uint8Array(27648), view = new DataView(image.buffer); s.commands.slice(0, 12).forEach((c, k) => { image.fill(0, 64, 192); view.setUint32(64, k + 1, true); view.setUint32(68, c.flags, true); view.setFloat64(80, s.steps_per_call * 0.002, true); view.setFloat32(88, c.throttle, true); view.setFloat32(92, c.brake, true); view.setFloat32(96, c.steer, true); view.setUint32(132, 1, true); call(t + 'step', () => w.step_500hz(image, s.steps_per_call)); });
    if (!v3) for (let k = 0; k < 20; k++) spawn({ car: k, vehicle: k % 2, x: (k % 2) * 6, y: 0, z: -k * 9, yaw: 0, speed: 0 });
    if (!v3 && w.withdraw_car) call(t + 'withdraw_car', () => w.withdraw_car(5)); if (!v3 && w.settle_ahead) for (const n of [0, 1]) call(t + 'settle_ahead', () => w.settle_ahead(new Float64Array([1, 1, 3, 4, 0, 0])));
    call(t + 'state hash', () => w.state_sha256_hex()); w.free(); }
  console.log(Object.entries(most).map(([k, v]) => `   ${k.padEnd(18)} ${(v / 1024).toFixed(0).padStart(5)} KB of ${(top / 1024).toFixed(0)}`).join('\n'));
}
