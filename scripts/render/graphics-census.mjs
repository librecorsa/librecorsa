#!/usr/bin/env node
/**
 * What a frame draws, part by part, in a race against 19 AI cars: draw calls and triangles per pass and per part of the
 * scene, and the texture memory the scene holds. Counts only, so a busy machine does not change them.
 *
 *   node scripts/render/graphics-census.mjs http://localhost:3000 out.json
 *
 * Env: PRESETS (low,verylow), PHONE (1: a touch screen, 844x390 at 3x), SETTINGS (JSON merged over the saved settings,
 * e.g. '{"graphics":{"custom":{}}}'), QUERY (added to the address), SHOTS (a folder: pictures of the grid and the race),
 * and very-low-harness.mjs's CHROME, HEADLESS, CAR, TRACK.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { loadavg } from "node:os";
import { launch, openGame, drive, button, sleep } from "./very-low-harness.mjs";

const [base, out] = process.argv.slice(2);
if (!base) {
  console.error("usage: node scripts/render/graphics-census.mjs <base url> [out.json]");
  process.exit(2);
}
const PRESETS = (process.env.PRESETS ?? "low,verylow").split(",");
const PHONE = process.env.PHONE === "1";
const context = PHONE
  ? { viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }
  : { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 };

/** `frames` frames of draws, by pass and by where the object sits in the scene */
function census(page, frames) {
  return page.evaluate(
    (frames) =>
      new Promise((resolve) => {
        const renderer = window.__lcRenderer;
        const info = renderer.info.render;
        const rows = new Map();
        const inner = renderer.renderBufferDirect;
        const chain = (o) => {
          const names = [];
          for (let p = o; p && !p.isScene; p = p.parent) names.unshift(p.name || p.type);
          return names;
        };
        const passOf = (camera, material) => {
          const t = renderer.getRenderTarget();
          if (material?.isMeshDepthMaterial || material?.isMeshDistanceMaterial) return "shadow";
          if (t?.isWebGLCubeRenderTarget) return "probe";
          if (!camera.isPerspectiveCamera) return "screen";
          const w = t ? t.width : renderer.domElement.width;
          const h = t ? t.height : renderer.domElement.height;
          return w >= renderer.domElement.width * 0.6 && h >= renderer.domElement.height * 0.6 ? "view" : `target ${w}x${h}`;
        };
        renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
          const [c0, t0] = [info.calls, info.triangles];
          inner.call(this, camera, scene, geometry, material, object, group);
          const calls = info.calls - c0;
          if (!calls) return;
          const names = chain(object);
          const key = `${passOf(camera, material)}\t${names.slice(0, 4).join(" > ")}\t${object.isInstancedMesh ? "instanced" : object.isBatchedMesh ? "batched" : ""}\t${material?.name ?? ""}`;
          const row = rows.get(key) ?? { calls: 0, triangles: 0 };
          row.calls += calls;
          row.triangles += info.triangles - t0;
          rows.set(key, row);
        };
        let n = 0;
        const tick = () => {
          if (++n <= frames) return requestAnimationFrame(tick);
          renderer.renderBufferDirect = inner;
          resolve(
            [...rows].map(([key, r]) => {
              const [pass, path, kind, material] = key.split("\t");
              return { pass, path, kind, material, calls: r.calls / frames, triangles: r.triangles / frames };
            }),
          );
        };
        requestAnimationFrame(tick);
      }),
    frames,
  );
}

/** The textures the scene's materials hold, each once, under the first part of the scene that uses it */
function textures(page) {
  return page.evaluate(() => {
    const renderer = window.__lcRenderer;
    const scene = window.__lcScene;
    const seen = new Set();
    const rows = [];
    const bytesOf = (t) => {
      if (t.isCompressedTexture) return (t.mipmaps ?? []).reduce((s, m) => s + (m.data?.byteLength ?? 0), 0);
      const image = t.image;
      const w = image?.width ?? 0;
      const h = image?.height ?? 0;
      const d = image?.depth ?? (t.isCubeTexture ? 6 : 1);
      const texel = t.type === 1016 /* half float */ ? 8 : t.type === 1015 /* float */ ? 16 : 4;
      return w * h * d * texel * (t.generateMipmaps === false ? 1 : 4 / 3);
    };
    scene?.traverse((o) => {
      const materials = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      for (const m of materials) {
        const values = [...Object.values(m), ...Object.values(m.uniforms ?? {}).map((u) => u?.value)];
        for (const v of values) {
          if (!v?.isTexture || seen.has(v.source ?? v)) continue;
          seen.add(v.source ?? v);
          const names = [];
          for (let p = o; p && !p.isScene; p = p.parent) names.unshift(p.name || p.type);
          rows.push({ path: names.slice(0, 4).join(" > "), name: v.name || m.name || "", bytes: bytesOf(v), size: `${v.image?.width ?? "?"}x${v.image?.height ?? "?"}`, compressed: Boolean(v.isCompressedTexture), onGpu: Boolean(renderer.properties.get(v).__webglTexture) });
        }
      }
    });
    return { rows, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries, hasScene: Boolean(scene), canvas: `${renderer.domElement.width}x${renderer.domElement.height}` };
  });
}

const results = [];
for (const preset of PRESETS) {
  const browser = await launch(base);
  try {
    const { page, errors } = await openGame(browser, base, preset, {
      settings: process.env.SETTINGS ? JSON.parse(process.env.SETTINGS) : {},
      query: process.env.QUERY ?? "",
      context,
      // The lean circuit says when its thinned meshes are in
      init: () => {
        const info = console.info.bind(console);
        console.info = (...args) => {
          if (String(args[0]).includes("lean circuit")) window.__lcLeanLine = String(args[0]);
          info(...args);
        };
      },
    });
    const shot = async (name) => {
      if (!process.env.SHOTS) return;
      mkdirSync(process.env.SHOTS, { recursive: true });
      await page.screenshot({ path: `${process.env.SHOTS}/${preset}-${name}.png` });
    };
    await drive(page);
    if (preset === "verylow" || process.env.SETTINGS) {
      const line = await page.waitForFunction(() => window.__lcLeanLine, null, { timeout: 180000, polling: 1000 }).then((h) => h.jsonValue()).catch(() => "no lean circuit line");
      console.log(`${preset.padEnd(8)} ${line}`);
    }
    await page.evaluate(() => window.__lcSim.patchSettings((p) => ({ ...p, race: { ...p.race, opponents: 19 } })));
    await page.keyboard.press("Escape");
    await sleep(1500);
    await button(page, /race the ai/i).click({ timeout: 15000 });
    await sleep(1000);
    await button(page, /^start race$/i).click({ timeout: 15000 });
    await page.waitForFunction(() => window.__lcSim.session.getSnapshot().telemetry?.race?.phase === "lights", null, { timeout: 600000, polling: 500 });
    const resume = page.getByRole("button", { name: /^resume/i });
    await sleep(300);
    if (await resume.count()) await resume.first().click({ timeout: 15000 });
    await sleep(1500);
    const cars = await page.evaluate(() => window.__lcSim.session.getSnapshot().telemetry.race.fieldSize);
    const grid = await census(page, 30);
    await shot("grid");
    const held = await textures(page);
    await page.waitForFunction(() => window.__lcSim.session.getSnapshot().telemetry?.race?.phase !== "lights", null, { timeout: 600000, polling: 500 });
    await page.evaluate(() => window.__lcSim.session.toggleAutopilot());
    await sleep(10000);
    const racing = await census(page, 120);
    await shot("racing");
    results.push({ preset, phone: PHONE, track: process.env.TRACK ?? "", cars, grid, racing, held, errors: errors.slice(0, 5), load: loadavg()[0] });
    for (const [name, rows] of [["grid", grid], ["racing", racing]]) {
      const sum = (pass, f) => rows.filter((r) => !pass || r.pass === pass).reduce((s, r) => s + r[f], 0);
      console.log(`${preset.padEnd(8)} ${name.padEnd(7)} ${cars} cars: ${sum(null, "calls").toFixed(0)} draws, ${(sum(null, "triangles") / 1e6).toFixed(2)} M tris (view ${sum("view", "calls").toFixed(0)} draws, ${(sum("view", "triangles") / 1e6).toFixed(2)} M)`);
    }
    const mb = held.rows.filter((r) => r.onGpu).reduce((s, r) => s + r.bytes, 0) / 2 ** 20;
    console.log(`${preset.padEnd(8)} textures on the GPU from the scene: ${mb.toFixed(0)} MB (${held.textures} textures, ${held.geometries} geometries, canvas ${held.canvas})${held.hasScene ? "" : " NO SCENE"}`);
    if (errors.length) console.log(`  console errors: ${errors.length}, first: ${errors[0]}`);
  } finally {
    await browser.close();
  }
}
if (out) writeFileSync(out, JSON.stringify(results));
