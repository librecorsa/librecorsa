// Times the calls the page makes for an AI race's cars, in a worker as the game has them
onmessage = async ({ data: { dir, mode, threads, cars, batch } }) => {
  try {
    const mod = await import(`/${dir}/${mode}/lc-sim-${mode}.js`);
    if (mode === 'mt') { await mod.default({ memory: new WebAssembly.Memory({ initial: 320, maximum: 16384, shared: true }) }); if (threads > 1) await mod.initThreadPool(threads); } else await mod.default();
    const get = async (f) => new Uint8Array(await (await fetch(f)).arrayBuffer());
    const [lctg, lctw, lap] = [await get('/lctg.bin'), await get('/lctw.bin'), await (await fetch('/lap.json')).json()];
    const w = new mod.WasmSimWorld(); const ms = {}; const time = (k, f) => { const t = performance.now(); const r = f(); ms[k] = (ms[k] ?? 0) + performance.now() - t; return r; };
    time('track', () => { w.load_track_lctg(lctg); w.load_walls_lctw(lctw); });
    const code = (i) => (i % 3 === 1 ? 1 : 0), hashes = [];
    w.spawn_car(0, 0, ...lap.grid[0], 0);
    time('ai track', () => { w.load_ai_track_json(lap.ai); w.load_ai_line(1, Float64Array.from(lap.line)); });
    const image = new Uint8Array(mod.abi_total_bytes());
    for (const race of ['race 1', 'again', 'third']) {
      w.start_race(7, 1);
      if (batch && w.settle_ahead) { const at = Float64Array.from(lap.grid.slice(1, cars + 1).flatMap(([x, , z, yaw], i) => [i + 1, code(i + 1), x, z, yaw, 0])); let longest = 0, asks = 0; for (;;) { const t = performance.now(); const left = time(`${race}: settle ahead`, () => w.settle_ahead(at)); longest = Math.max(longest, performance.now() - t); asks++; if (!left) break; } ms[`${race}: (longest of ${asks})`] = longest; }
      for (let i = 1; i <= cars; i++) { time(`${race}: spawn`, () => w.spawn_car(i, code(i), ...lap.grid[i], 0)); time(`${race}: driver`, () => w.enable_ai_driver(i, 1, '{"skill":0.95,"aggression":0.5}')); w.set_car_hold(i, 1, 0); }
      hashes.push(w.state_sha256_hex().slice(0, 10));
      time(`${race}: 500 steps`, () => { for (let k = 0; k < 100; k++) w.step_500hz(image, 5); });
      hashes.push(w.state_sha256_hex().slice(0, 10));
    }
    const out = batch && w.withdraw_car ? 'withdraw_car' : 'retire_car';
    for (let i = 1; i <= cars; i++) time('leave', () => w[out](i));
    postMessage({ ms, hashes, wasm: mode });
  } catch (e) { postMessage({ error: String(e?.stack ?? e) }); }
};
