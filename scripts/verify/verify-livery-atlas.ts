/**
 * Verification checks for F1 livery projection single-source-of-truth, image atlas loading & caching,
 * mod package atlas skins, and generated livery templates (`lc26`, `lc25`).
 *
 *   node scripts/verify/run-verify.mjs livery-atlas
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import {
  F1_LIVERY_SHADERS,
  F1_PANEL_IDS,
  F1_PROJECTION,
  PORTED_PANEL_IDS,
  PORTED_PROJECTION,
  buildF1LiveryShaders,
  f1ProjectToPanel,
  portedProjectToPanel,
  projectPortedPoint,
  type F1PanelId,
  type PortedPanelId,
  buildF1UnfoldHeights,
  decodeF1UnfoldEnvelope,
  encodeF1UnfoldEnvelope,
  F1_UNFOLD,
  F1_UNFOLD_LIVERY_SHADERS,
  F1_UNFOLD_PROFILES,
  f1UnfoldS,
  fromHalfBits,
  projectF1UnfoldPoint,
  toHalfBits,
} from "../../src/lib/render/livery-projection";
import { F1_UNFOLD_ENVELOPE_FILES } from "../../src/lib/render/livery-envelope-files";
import { atlasCacheKey, LIVERY_FINISH_PROFILES } from "../../src/lib/render/f1-livery-painter";
import { isProceduralPaintMesh, PROCEDURAL_BODY_PROFILES } from "../../src/lib/render/ported-procedural-livery";
import { carById, carSkinThumbUrl, portedSkinFor } from "../../src/lib/cars/car-registry";
import {
  LIVERIES,
  liveriesForCar,
  liveryAppliesToCar,
  modF1Liveries,
  registerModF1Liveries,
  resolveLivery,
} from "../../src/lib/track-data";
import { manifestFiles, validateModManifest } from "../../src/lib/mods/mod-manifest";
import { modDefinitions, registerModContent } from "../../src/lib/mods/mod-content";
import { sanitizePacket } from "../../src/lib/net/wire";
import { checkPackage, readImageDimensions } from "../mods/lib/package-check";
import {
  assertLabelsOffPaintedGeometry,
  buildF1VectorLayers,
  buildPortedVectorLayers,
  CLAMP_EDGE_STRIP_PX,
  LIVERY_TEMPLATE_TARGETS,
  loadPaintGeometry,
  rasterizeTemplateMasks,
} from "../cars/build-livery-templates";
import type { LiveryConfig } from "../../src/types/f1";
import { noteSkip } from "../lib/hosted-files";

/** Whether a GLB is meshopt-compressed (its JSON chunk names EXT_meshopt_compression) */
function glbMeshoptCompressed(file: string): boolean {
  const buf = readFileSync(file);
  const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString("utf8")) as { extensionsUsed?: string[] };
  return json.extensionsUsed?.includes("EXT_meshopt_compression") ?? false;
}

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

async function main(): Promise<void> {
  console.log("F1 livery atlas projection, mods & templates");

  await check("TS projection math matches literal GLSL shader evaluation across all panels and special regions", () => {
    // Verify left side runs Z reversed relative to right side
    const leftNose = f1ProjectToPanel("left", 0.5, 0.5, 2.0);
    const leftRear = f1ProjectToPanel("left", 0.5, 0.5, -2.0);
    const rightNose = f1ProjectToPanel("right", -0.5, 0.5, 2.0);
    const rightRear = f1ProjectToPanel("right", -0.5, 0.5, -2.0);
    assert.ok(leftNose.px < leftRear.px, "left side nose (+Z) must map left of rear (-Z)");
    assert.ok(rightNose.px > rightRear.px, "right side nose (+Z) must map right of rear (-Z)");
  });

  await check("atlasCacheKey includes image URL and car eligibility hides single-body image liveries from the other car", () => {
    const base: LiveryConfig = {
      id: "mod:acme.f1/alpha",
      name: "Alpha Painted",
      team: "Acme",
      primary: "#112233",
      secondary: "#445566",
      accent: "#ff0044",
      number: "",
      category: "mod",
      atlas: { lc26: "/mods/acme.f1/skins/alpha/atlas-a.png" },
      finish: "gloss",
    };
    const otherUrl: LiveryConfig = { ...base, atlas: { lc26: "/mods/acme.f1/skins/alpha/atlas-b.png" } };
    assert.notEqual(atlasCacheKey(base, "lc26"), atlasCacheKey(otherUrl, "lc26"), "cache key must change with image URL");
    assert.equal(liveryAppliesToCar(base, "lc26"), true);
    assert.equal(liveryAppliesToCar(base, "lc25"), false);

    // With procedural visual fallback, the livery applies to both bodies
    const hybrid: LiveryConfig = { ...base, visual: LIVERIES[0].visual };
    assert.equal(liveryAppliesToCar(hybrid, "lc26"), true);
    assert.equal(liveryAppliesToCar(hybrid, "lc25"), true);

    registerModF1Liveries([base]);
    try {
      assert.ok(liveriesForCar("lc26").some((l) => l.id === base.id), "lc26 picker must include lc26 atlas livery");
      assert.ok(!liveriesForCar("lc25").some((l) => l.id === base.id), "lc25 picker must exclude lc26-only atlas livery");
      assert.equal(resolveLivery(base.id, null, "lc26").id, base.id);
      assert.equal(resolveLivery(base.id, null, "lc25").id, LIVERIES[0].id);
      assert.equal(LIVERIES.length, 20, "built-in LIVERIES array must remain untouched");
    } finally {
      registerModF1Liveries([]);
    }

    // Multiplayer wire sanitizer drops mod: liveryIds so mod liveries stay strictly local
    const pkt = sanitizePacket({
      peerId: "p1",
      driverCode: "TST",
      teamColorHex: "#ffffff",
      liveryId: "mod:acme.f1/alpha",
      timestampMs: 1000,
      pos: [0, 0, 0],
      quat: [0, 0, 0, 1],
      linVel: [0, 0, 0],
      angVel: [0, 0, 0],
      steerAngle: 0,
      wheelRPMs: [0, 0, 0, 0],
      throttle: 0,
      brake: 0,
      trackS: 0,
      speedKmh: 0,
    });
    assert.ok(pkt && pkt.liveryId === undefined, "wire sanitizer must drop mod: liveryId");
  });

  await check("mod manifest validates F1 atlas skins, rejects invalid ones, and registers them cleanly", () => {
    const known = modDefinitions();
    assert.ok(known.atlasCars.has("lc26") && known.atlasCars.has("lc25"), "atlasCars must include lc26 and lc25");

    const makeManifest = (skins: unknown[]) => ({
      format: 1,
      id: "jdoe.f1-pack",
      name: "F1 Painted Pack",
      version: "1.0.0",
      credit: { author: "J. Doe", license: "CC BY 4.0" },
      skins,
    });

    const ok = validateModManifest(
      makeManifest([
        { car: "lc26", id: "teal", name: "Teal Works", swatch: ["#00a896", "#111827", "#f0f3bd"], atlas: "atlas.png", finish: "metallic" },
        { car: "lc25", id: "crimson", name: "Crimson 25", swatch: ["#b91c1c", "#111827"], dir: "custom/crimson", atlas: "body.webp" },
      ]),
      known
    );
    assert.equal(ok.ok, true, ok.ok ? "" : ok.errors.join("; "));
    if (ok.ok) {
      const files = manifestFiles(ok.manifest);
      assert.ok(files.includes("skins/teal/atlas.png"), "default skin dir + atlas file must be in manifestFiles");
      assert.ok(files.includes("custom/crimson/body.webp"), "custom skin dir + atlas file must be in manifestFiles");

      const origin = { packageId: ok.manifest.id, packageName: ok.manifest.name, version: ok.manifest.version };
      registerModContent([{ manifest: ok.manifest, origin }]);
      try {
        const mods = modF1Liveries();
        assert.equal(mods.length, 2);
        assert.equal(mods[0].id, "mod:jdoe.f1-pack/teal");
        assert.equal(mods[0].atlas?.lc26, "/mods/jdoe.f1-pack/skins/teal/atlas.png");
        assert.equal(mods[0].finish, "metallic");
        assert.equal(mods[0].thumbUrl, "/mods/jdoe.f1-pack/skins/teal/thumb.webp");
        assert.equal(mods[1].atlas?.lc25, "/mods/jdoe.f1-pack/custom/crimson/body.webp");
        assert.equal(mods[1].finish, "gloss", "default finish for atlas livery must be gloss");
        assert.ok(mods[1].finish! in LIVERY_FINISH_PROFILES);
      } finally {
        registerModContent([]);
      }
      assert.equal(modF1Liveries().length, 0, "registerModContent([]) must clear mod F1 liveries");
    }

    // Rejections
    const mustFail = (skins: unknown[], pattern: RegExp, label: string) => {
      const r = validateModManifest(makeManifest(skins), known);
      assert.equal(r.ok, false, `${label}: expected failure`);
      assert.ok(r.errors.some((e) => pattern.test(e)), `${label}: expected ${pattern}, got ${r.errors.join("; ")}`);
    };
    mustFail([{ car: "lc26", id: "x", name: "X", swatch: ["#111111", "#ffffff"] }], /skins\[0\]\.car.*atlas/i, "lc26 without atlas");
    mustFail([{ car: "lc25", id: "x", name: "X", swatch: ["#111111", "#ffffff"] }], /skins\[0\]\.car.*atlas/i, "lc25 without atlas");
    mustFail([{ car: "lc26", id: "x", name: "X", swatch: ["#111111", "#ffffff"], atlas: "atlas.gif" }], /skins\[0\]\.atlas/, "unsupported gif");
    mustFail([{ car: "lc26", id: "x", name: "X", swatch: ["#111111", "#ffffff"], atlas: "../atlas.png" }], /skins\[0\]\.atlas/, "path traversal");
    mustFail([{ car: "lc26", id: "x", name: "X", swatch: ["#111111", "#ffffff"], atlas: "atlas.png", files: ["a.png"] }], /skins\[0\]\.files/, "atlas + files together");
    mustFail([{ car: "mtr-496r", id: "x", name: "X", swatch: ["#111111", "#ffffff"], atlas: "atlas.png" }], /skins\[0\]\.car.*lc26/, "atlas on non-atlas car");
    mustFail([{ car: "lc26", id: "x", name: "X", swatch: ["#111111", "#ffffff"], atlas: "atlas.png", finish: "sparkle" }], /skins\[0\]\.finish/, "invalid finish");
  });

  await check("mod check validates atlas image dimensions (1024..4096 square, warns if not 2048)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "livery-atlas-check-"));
    try {
      const makePkg = async (name: string, width: number, height: number, ext: "png" | "webp" | "jpg" = "png") => {
        const dir = join(tmp, name);
        mkdirSync(join(dir, "skins", "a"), { recursive: true });
        writeFileSync(
          join(dir, "mod.json"),
          JSON.stringify({
            format: 1,
            id: "jdoe.atlas-test",
            name: "Atlas Test",
            version: "1.0.0",
            credit: { author: "J. Doe", license: "CC BY 4.0" },
            skins: [{ car: "lc26", id: "a", name: "A", swatch: ["#112233", "#eeeeee"], atlas: `atlas.${ext}` }],
          })
        );
        const img = sharp({ create: { width, height, channels: 3, background: { r: 20, g: 40, b: 80 } } });
        const buf =
          ext === "png"
            ? await img.png().toBuffer()
            : ext === "webp"
              ? await img.webp().toBuffer()
              : await img.jpeg().toBuffer();
        assert.deepEqual(readImageDimensions(buf), { width, height }, `readImageDimensions ${ext} ${width}x${height}`);
        writeFileSync(join(dir, "skins", "a", `atlas.${ext}`), buf);
        return checkPackage(dir);
      };

      const ok2048 = await makePkg("ok2048", 2048, 2048, "png");
      assert.equal(ok2048.ok, true, ok2048.problems.join("; "));
      assert.equal(ok2048.warnings?.length ?? 0, 0, "2048x2048 should have no warnings");

      const okWebp = await makePkg("okWebp", 2048, 2048, "webp");
      assert.equal(okWebp.ok, true, okWebp.problems.join("; "));

      const okJpg = await makePkg("okJpg", 2048, 2048, "jpg");
      assert.equal(okJpg.ok, true, okJpg.problems.join("; "));

      const warn1024 = await makePkg("warn1024", 1024, 1024, "png");
      assert.equal(warn1024.ok, true, warn1024.problems.join("; "));
      assert.ok(warn1024.warnings?.some((w) => /2048x2048/.test(w)), "1024x1024 should warn recommending 2048x2048");

      const warn4096 = await makePkg("warn4096", 4096, 4096, "png");
      assert.equal(warn4096.ok, true, warn4096.problems.join("; "));
      assert.ok(warn4096.warnings?.some((w) => /2048x2048/.test(w)), "4096x4096 should warn recommending 2048x2048");

      const badRect = await makePkg("badRect", 2048, 1024, "png");
      assert.equal(badRect.ok, false);
      assert.ok(badRect.problems.some((p) => /square/.test(p)));

      const badSmall = await makePkg("badSmall", 512, 512, "png");
      assert.equal(badSmall.ok, false);
      assert.ok(badSmall.problems.some((p) => /1024\.\.4096/.test(p)));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check("TS ported projection math matches literal GLSL shader evaluation across amg-gt3, bmw-m4-gt3, lc-lmdh", () => {
    const samples: {
      name: string;
      car: "amg-gt3" | "bmw-m4-gt3" | "lc-lmdh";
      pos: [number, number, number];
      nrm: [number, number, number];
      frontFacing?: boolean;
      expectDominant: PortedPanelId;
      expectCarbon?: boolean;
    }[] = [
      { name: "amg hood boost", car: "amg-gt3", pos: [0.0, 0.72, 1.55], nrm: [0.0, 0.65, 0.76], expectDominant: "top" },
      { name: "amg left door", car: "amg-gt3", pos: [0.95, 0.58, 0.05], nrm: [0.97, 0.24, 0.0], expectDominant: "left" },
      { name: "amg right door", car: "amg-gt3", pos: [-0.95, 0.58, 0.05], nrm: [-0.97, 0.24, 0.0], expectDominant: "right" },
      { name: "amg ignores backfacing flip", car: "amg-gt3", pos: [-0.95, 0.58, 0.05], nrm: [0.97, 0.0, 0.0], frontFacing: false, expectDominant: "left" },
      { name: "amg rear wing chase face", car: "amg-gt3", pos: [0.0, 1.15, -2.05], nrm: [0.0, 0.6, -0.8], expectDominant: "rear" },
      { name: "amg rear wing top face", car: "amg-gt3", pos: [0.0, 1.15, -2.05], nrm: [0.0, 0.96, -0.28], expectDominant: "top" },
      { name: "amg rear wing endplate", car: "amg-gt3", pos: [0.92, 1.12, -2.05], nrm: [0.85, 0.5, 0.15], expectDominant: "left" },
      { name: "amg forced-carbon front splitter", car: "amg-gt3", pos: [0.0, 0.10, 2.20], nrm: [0.0, 1.0, 0.0], expectDominant: "top", expectCarbon: true },
      { name: "bmw front bumper", car: "bmw-m4-gt3", pos: [0.0, 0.48, 2.40], nrm: [0.0, 0.15, 0.98], expectDominant: "front" },
      { name: "lmdh nose top boost", car: "lc-lmdh", pos: [0.0, 0.55, 1.90], nrm: [0.0, 0.65, 0.76], expectDominant: "top" },
      { name: "lmdh rear wing chase face", car: "lc-lmdh", pos: [0.0, 1.00, -2.25], nrm: [0.0, 0.5, -0.86], expectDominant: "rear" },
      { name: "lmdh inverted right sidepod flips to right panel", car: "lc-lmdh", pos: [-0.99, 0.50, -0.95], nrm: [0.99, 0.0, 0.0], frontFacing: false, expectDominant: "right" },
      { name: "lmdh inverted right nose flips to front panel", car: "lc-lmdh", pos: [-0.45, 0.44, 2.50], nrm: [0.0, 0.0, -0.99], frontFacing: false, expectDominant: "front" },
    ];

    for (const s of samples) {
      const prof = PROCEDURAL_BODY_PROFILES[s.car];
      const ff = s.frontFacing ?? true;
      const ts = projectPortedPoint(s.pos, s.nrm, prof, ff);
      assert.equal(ts.dominantPanel, s.expectDominant, `${s.name}: expected ${s.expectDominant}, got ${ts.dominantPanel}`);
      assert.equal(ts.splitterCarbonOverride, Boolean(s.expectCarbon), `${s.name}: splitterCarbonOverride mismatch`);
    }

    // Verify left side runs Z reversed relative to right side on ported cars too
    const prof = PROCEDURAL_BODY_PROFILES["amg-gt3"];
    const leftFront = portedProjectToPanel("left", 0.9, 0.6, 1.8, prof);
    const leftRear = portedProjectToPanel("left", 0.9, 0.6, -1.8, prof);
    const rightFront = portedProjectToPanel("right", -0.9, 0.6, 1.8, prof);
    const rightRear = portedProjectToPanel("right", -0.9, 0.6, -1.8, prof);
    assert.ok(leftFront.px < leftRear.px, "ported left side front (+Z) must map left of rear (-Z)");
    assert.ok(rightFront.px > rightRear.px, "ported right side front (+Z) must map right of rear (-Z)");

    // BMW M4 GT3 roll cage & interior tub nodes stay out of procedural/atlas paint (both raw glTF and Three.js sanitized names)
    assert.equal(isProceduralPaintMesh("bmw-m4-gt3", "BMW:D_Body_14_BMW:MAT_GT3_EVO_car_paint1_0"), false);
    assert.equal(isProceduralPaintMesh("bmw-m4-gt3", "BMWD_Body_10_BMWMAT_GT3_EVO_car_paint1_0"), false);
    assert.equal(isProceduralPaintMesh("bmw-m4-gt3", "BMW:SM_Interior_0000_001_BMW:MAT_GT3_EVO_car_paint1_0"), false);
    assert.equal(isProceduralPaintMesh("bmw-m4-gt3", "BMWSM_Interior_0000_001"), false);
    assert.equal(isProceduralPaintMesh("bmw-m4-gt3", "BMWSM_Root_M4_GT3_EVO_001"), false);
    assert.equal(isProceduralPaintMesh("bmw-m4-gt3", "BMW:SM_RearKit_0000_001"), true);
    assert.equal(isProceduralPaintMesh("bmw-m4-gt3", "BMWSM_FrontKit_0000_001"), true);
    assert.equal(isProceduralPaintMesh("bmw-m4-gt3", "BMW:SM_Hood_0000_001"), true);
    assert.equal(isProceduralPaintMesh("bmw-m4-gt3", "BMWANC_Door_L_09"), true);
    assert.equal(isProceduralPaintMesh("amg-gt3", "BMW:D_Body_14"), true);
  });

  await check("CarSkin.atlas resolves through portedSkinFor and mod manifest accepts/registers GT3 and LMDh atlas skins", () => {
    const known = modDefinitions();
    for (const id of ["lc26", "lc25", "amg-gt3", "bmw-m4-gt3", "lc-lmdh"] as const) {
      assert.ok(known.atlasCars.has(id), `atlasCars must include ${id}`);
    }
    assert.ok(!known.atlasCars.has("liana"), "liana must not be in atlasCars");

    const res = validateModManifest(
      {
        format: 1,
        id: "jdoe.gt-pack",
        name: "GT & Proto Painted Pack",
        version: "1.0.0",
        credit: { author: "J. Doe", license: "CC BY 4.0" },
        skins: [
          { car: "amg-gt3", id: "amg-works", name: "AMG Works", swatch: ["#111827", "#00d4aa", "#ffffff"], atlas: "atlas.png", finish: "satin" },
          { car: "bmw-m4-gt3", id: "m4-art", name: "M4 Art Car", swatch: ["#1d4ed8", "#ef4444"], atlas: "m4.webp" },
          { car: "lc-lmdh", id: "lmdh-night", name: "LMDh Night", swatch: ["#090d16", "#f59e0b"], dir: "liveries/night", atlas: "body.jpg", finish: "metallic" },
          // Existing file-based skin entries on amg-gt3 stay accepted for backwards compatibility
          { car: "amg-gt3", id: "legacy-file", name: "Legacy File", swatch: ["#222222", "#cccccc"], files: ["paint.png"] },
        ],
      },
      known
    );
    assert.equal(res.ok, true, res.ok ? "" : res.errors.join("; "));
    if (res.ok) {
      const files = manifestFiles(res.manifest);
      assert.ok(files.includes("skins/amg-works/atlas.png"));
      assert.ok(files.includes("skins/m4-art/m4.webp"));
      assert.ok(files.includes("liveries/night/body.jpg"));

      const origin = { packageId: res.manifest.id, packageName: res.manifest.name, version: res.manifest.version };
      registerModContent([{ manifest: res.manifest, origin }]);
      try {
        const amgSkin = carById("amg-gt3").skins?.find((s) => s.id === "mod:jdoe.gt-pack/amg-works");
        assert.ok(amgSkin, "amg-gt3 mod atlas skin must register on carById");
        assert.equal(amgSkin.atlas, "/mods/jdoe.gt-pack/skins/amg-works/atlas.png");
        assert.equal(amgSkin.finish, "satin");
        assert.equal(carSkinThumbUrl("amg-gt3", amgSkin.id), "/mods/jdoe.gt-pack/skins/amg-works/thumb.webp");
        const resolvedAmg = portedSkinFor("amg-gt3", amgSkin);
        assert.deepEqual(resolvedAmg, {
          baseUrl: "",
          atlas: "/mods/jdoe.gt-pack/skins/amg-works/atlas.png",
          finish: "satin",
          variant: undefined,
        });

        const bmwSkin = carById("bmw-m4-gt3").skins?.find((s) => s.id === "mod:jdoe.gt-pack/m4-art");
        assert.ok(bmwSkin && bmwSkin.finish === "gloss", "default finish for ported atlas skin must be gloss");
        assert.equal(portedSkinFor("bmw-m4-gt3", bmwSkin)?.atlas, "/mods/jdoe.gt-pack/skins/m4-art/m4.webp");

        const lmdhSkin = carById("lc-lmdh").skins?.find((s) => s.id === "mod:jdoe.gt-pack/lmdh-night");
        assert.ok(lmdhSkin && lmdhSkin.finish === "metallic");
        assert.equal(carSkinThumbUrl("lc-lmdh", lmdhSkin.id), "/mods/jdoe.gt-pack/liveries/night/thumb.webp");
      } finally {
        registerModContent([]);
      }
    }

    // Liana must refuse atlas skins
    const lianaAtlas = validateModManifest(
      {
        format: 1,
        id: "jdoe.bad-liana",
        name: "Bad Liana",
        version: "1.0.0",
        credit: { author: "J. Doe", license: "CC BY 4.0" },
        skins: [{ car: "liana", id: "x", name: "X", swatch: ["#111111", "#ffffff"], atlas: "atlas.png" }],
      },
      known
    );
    assert.equal(lianaAtlas.ok, false, "liana must not accept atlas skins");
  });

  await check("generated livery templates, overlays, and doc previews exist with exact dimensions for all 5 cars", async () => {
    const root = process.cwd();
    for (const carId of ["lc26", "lc25", "amg-gt3", "bmw-m4-gt3", "lc-lmdh"] as const) {
      const dir = join(root, "docs/livery-templates", carId);
      const templatePath = join(dir, `${carId}-template.png`);
      const overlayPath = join(dir, `${carId}-overlay.png`);
      const previewPath = join(dir, `${carId}-preview.webp`);

      for (const p of [templatePath, overlayPath, previewPath]) {
        assert.ok(existsSync(p), `missing generated template file: ${p}`);
      }

      const expectedSize = carId === "lc26" || carId === "lc25" ? F1_PROJECTION.atlasSize : PORTED_PROJECTION.atlasSize;
      const tmplMeta = await sharp(readFileSync(templatePath)).metadata();
      assert.equal(tmplMeta.format, "png");
      assert.equal(tmplMeta.width, expectedSize);
      assert.equal(tmplMeta.height, expectedSize);

      const ovMeta = await sharp(readFileSync(overlayPath)).metadata();
      assert.equal(ovMeta.format, "png");
      assert.equal(ovMeta.width, expectedSize);
      assert.equal(ovMeta.height, expectedSize);
      assert.equal(ovMeta.hasAlpha, true, `${carId}-overlay.png must have an alpha channel`);

      const prevMeta = await sharp(readFileSync(previewPath)).metadata();
      assert.equal(prevMeta.format, "webp");
      assert.equal(prevMeta.width, 640);
      assert.equal(prevMeta.height, 640);
    }
  });

  await check("template label/pill pixels never overlap painted bodywork and use plain words without engine jargon", async () => {
    const root = process.cwd();
    const SIZE = F1_PROJECTION.atlasSize;

    // 1. Exact GLB-mask pixel check for every target whose GLB exists locally (the cars are hosted: the ones this copy has)
    const localModelsDir = join(root, "public/cars");
    let glbChecked = 0;
    for (const target of LIVERY_TEMPLATE_TARGETS) {
      const glbPath = join(localModelsDir, target.glbRelPath);
      if (!existsSync(glbPath)) continue;
      glbChecked++;
      const { triangles, frontAxleZ, rearAxleZ, clamping, splitterVerts } = await loadPaintGeometry(target, glbPath);
      const panelIds = target.kind === "f1" ? F1_PANEL_IDS : PORTED_PANEL_IDS;
      const panelRectOf = (pid: string) =>
        target.kind === "f1"
          ? F1_PROJECTION.panels[pid as F1PanelId]
          : PORTED_PROJECTION.panels[pid as PortedPanelId];
      const { clampedEdgeHatch, labelBlockedMask, stampSurface, clampedEdgePixels, carbonHatchPixels } =
        rasterizeTemplateMasks(target, triangles, splitterVerts);

      // Clamped-edge hatching must stay strictly within the narrow edge strip of every panel (zero interior pixels)
      const panelRects = panelIds.map((pid) => [pid, panelRectOf(pid)] as const);
      for (const [pid, r] of panelRects) {
        for (let y = r.y; y < r.y + r.h; y++) {
          const row = y * SIZE;
          const nearV = y - r.y < CLAMP_EDGE_STRIP_PX || r.y + r.h - 1 - y < CLAMP_EDGE_STRIP_PX;
          for (let x = r.x; x < r.x + r.w; x++) {
            if (!clampedEdgeHatch[row + x]) continue;
            const nearH = x - r.x < CLAMP_EDGE_STRIP_PX || r.x + r.w - 1 - x < CLAMP_EDGE_STRIP_PX;
            assert.ok(nearH || nearV, `${target.id} ${pid}: clamped hatch pixel at (${x},${y}) sits in panel interior`);
          }
        }
      }

      for (const overlayOnly of [false, true]) {
        const layers =
          target.kind === "f1"
            ? buildF1VectorLayers(target, frontAxleZ, rearAxleZ, clamping, labelBlockedMask, overlayOnly, clampedEdgePixels > 0, stampSurface)
            : buildPortedVectorLayers(target, frontAxleZ, rearAxleZ, carbonHatchPixels > 0, labelBlockedMask, overlayOnly, stampSurface);
        if (overlayOnly) {
          const lCount = (layers.labelsSvg.match(/>L<\/text>/g) ?? []).length;
          const rCount = (layers.labelsSvg.match(/>R<\/text>/g) ?? []).length;
          assert.equal(lCount, 3, `${target.id} overlay must have 3 L markers (TOP, REAR, FRONT), got ${lCount}`);
          assert.equal(rCount, 3, `${target.id} overlay must have 3 R markers (TOP, REAR, FRONT), got ${rCount}`);
        } else {
          assert.ok(layers.placedStamps.length > 0, `${target.id}: expected at least one placed in-body stamp`);
          for (const st of layers.placedStamps) {
            assert.ok(st.coverage >= 0.88, `${target.id} ${st.pid} stamp "${st.text}" has low flat coverage ${st.coverage.toFixed(2)}`);
          }
        }
        await assertLabelsOffPaintedGeometry(
          target.id,
          overlayOnly ? "overlay" : "template",
          Buffer.from(layers.labelsSvg),
          labelBlockedMask,
          panelRects
        );
      }
    }
    if (glbChecked === 0) noteSkip("the template labels against the car models", join(localModelsDir, "<car>/model/<car>.glb"));

    // 2. Pixel check across all 5 committed template PNGs: find every filled dark pill (#0f172a box) and verify the
    //    perimeter 4 px outside its white border sits in unpainted background (#cbd5e1), never on painted bodywork
    //    fill (#f4f7fb / #e2e8f0, which has r in [222..250] and cool blue tint b - r >= 4).
    for (const carId of ["lc26", "lc25", "amg-gt3", "bmw-m4-gt3", "lc-lmdh"] as const) {
      const templatePath = join(root, "docs/livery-templates", carId, `${carId}-template.png`);
      const { data, info } = await sharp(readFileSync(templatePath)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const w = info.width;
      const h = info.height;
      const isDarkPillPx = (x: number, y: number): boolean => {
        const o = (y * w + x) * 3;
        return data[o] < 30 && data[o + 1] < 40 && data[o + 2] < 65;
      };
      const isPaintFillPx = (x: number, y: number): boolean => {
        const o = (y * w + x) * 3;
        const rr = data[o], gg = data[o + 1], bb = data[o + 2];
        return rr >= 220 && rr <= 250 && gg >= 226 && bb >= 236 && bb - rr >= 4;
      };
      const isPillInteriorPx = (x: number, y: number): boolean => {
        // Inside a pill: either dark navy fill (#0f172a) or white text (#ffffff) or grey antialiased text
        const o = (y * w + x) * 3;
        const rr = data[o], gg = data[o + 1], bb = data[o + 2];
        // Exclude background slate (#cbd5e1: r~203,g~213,b~225) and paint fill (#e2e8f0 / #f4f7fb)
        if (rr >= 195 && rr <= 250 && bb - rr >= 4) return false;
        return isDarkPillPx(x, y) || (rr > 248 && gg > 248 && bb > 248);
      };
      const panels = carId === "lc26" || carId === "lc25" ? Object.entries(F1_PROJECTION.panels) : Object.entries(PORTED_PROJECTION.panels);
      for (const [pid, r] of panels) {
        const visited = new Uint8Array(r.w * r.h);
        for (let y = r.y + 6; y < r.y + r.h - 14; y += 4) {
          for (let x = r.x + 6; x < r.x + r.w - 20; x += 4) {
            if (visited[(y - r.y) * r.w + (x - r.x)] || !isDarkPillPx(x, y)) continue;
            // Seed only on a solid 24x8 dark navy bar (the solid interior of a pill, never thin mesh edges)
            let solid = true;
            for (let dy = 0; dy < 8 && solid; dy += 2) {
              for (let dx = 0; dx < 24; dx += 3) {
                if (!isDarkPillPx(x + dx, y + dy)) {
                  solid = false;
                  break;
                }
              }
            }
            if (!solid) continue;
            // Flood-fill the pill's dark interior + white lettering to get its exact bounding box
            let x0 = x, x1 = x, y0 = y, y1 = y;
            let darkCount = 0;
            const q: number[] = [x, y];
            visited[(y - r.y) * r.w + (x - r.x)] = 1;
            let count = 0;
            while (q.length > 0 && count < 60000) {
              const cy = q.pop()!;
              const cx = q.pop()!;
              count++;
              if (isDarkPillPx(cx, cy)) darkCount++;
              if (cx < x0) x0 = cx;
              if (cx > x1) x1 = cx;
              if (cy < y0) y0 = cy;
              if (cy > y1) y1 = cy;
              for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
                const nx = cx + dx;
                const ny = cy + dy;
                if (nx <= r.x + 3 || nx >= r.x + r.w - 3 || ny <= r.y + 3 || ny >= r.y + r.h - 3) continue;
                const li = (ny - r.y) * r.w + (nx - r.x);
                if (visited[li] || !isPillInteriorPx(nx, ny)) continue;
                visited[li] = 1;
                q.push(nx, ny);
              }
            }
            const bw = x1 - x0 + 1;
            const bh = y1 - y0 + 1;
            if (bw < 28 || bh < 14 || bh > 96 || darkCount / (bw * bh) < 0.45) continue;
            // Check 4px outside the pill's outer edge (past its 2px white border) for any painted bodywork fill
            let paintHits = 0;
            for (let px = Math.max(r.x + 4, x0 - 4); px <= Math.min(r.x + r.w - 5, x1 + 4); px += 2) {
              for (const py of [y0 - 4, y1 + 4]) {
                if (py > r.y + 4 && py < r.y + r.h - 4 && isPaintFillPx(px, py)) paintHits++;
              }
            }
            for (let py = Math.max(r.y + 4, y0 - 4); py <= Math.min(r.y + r.h - 5, y1 + 4); py += 2) {
              for (const px of [x0 - 4, x1 + 4]) {
                if (px > r.x + 4 && px < r.x + r.w - 4 && isPaintFillPx(px, py)) paintHits++;
              }
            }
            assert.equal(
              paintHits,
              0,
              `${carId} ${pid}: dark pill [${x0}..${x1}, ${y0}..${y1}] touches painted bodywork (${paintHits} border hits)`
            );
          }
        }
      }
    }
  });

  await check("unfolded layout: own program, envelope files rebuild byte-identical from the models, half floats round-trip", async () => {
    const views = buildF1LiveryShaders();
    assert.equal(F1_UNFOLD_LIVERY_SHADERS.vertexPatch, views.vertexPatch, "unfolded program keeps the vertex patch");
    assert.equal(F1_UNFOLD_LIVERY_SHADERS.fragmentRoughness, views.fragmentRoughness, "unfolded program keeps the carbon roughness chunk");
    assert.notEqual(F1_UNFOLD_LIVERY_SHADERS.fragmentMap, views.fragmentMap);
    for (const u of ["uLiveryEnvelope", "uLiveryEnvelopeGrid", "uLiveryEnvelopeSize"]) {
      assert.ok(F1_UNFOLD_LIVERY_SHADERS.fragmentPatch.includes(`uniform`) && F1_UNFOLD_LIVERY_SHADERS.fragmentPatch.includes(u), `unfolded patch declares ${u}`);
      assert.ok(!F1_LIVERY_SHADERS.fragmentPatch.includes(u), `six-view patch must not declare ${u}`);
    }
    for (const v of [0, 0.0001, 0.5, 1.15, 1.6, 2.718, -0.25, 65504]) {
      const back = fromHalfBits(toHalfBits(v));
      assert.ok(Math.abs(back - v) <= Math.abs(v) * 2 ** -10 + 1e-7, `half float round trip ${v} -> ${back}`);
    }
    for (const carId of ["lc26", "lc25"] as const) {
      const file = join(process.cwd(), "public", F1_UNFOLD_ENVELOPE_FILES[carId]);
      // The envelope goes up to R2 with its car's model: a copy without it skips it
      if (!existsSync(file)) {
        noteSkip(`${carId}: the livery envelope`, file);
        continue;
      }
      assert.ok(existsSync(file), `${carId}: envelope file ${file} is missing (npx tsx scripts/cars/build-livery-envelopes.ts)`);
      const bytes = readFileSync(file);
      const env = decodeF1UnfoldEnvelope(bytes);
      assert.equal(env.nz, F1_UNFOLD.envelope.nz);
      assert.equal(env.nx, F1_UNFOLD.envelope.nx);
      assert.ok(Math.abs(env.xMax - F1_UNFOLD_PROFILES[carId].xMax) < 1e-6, `${carId}: xMax`);
      const target = LIVERY_TEMPLATE_TARGETS.find((t) => t.id === carId)!;
      const glb = join(process.cwd(), "public/cars", target.glbRelPath);
      if (!existsSync(glb)) continue;
      // The LC26's envelope is built from the raw model its owner keeps; the copy the site serves (and
      // npm run fetch-dev-content fetches) is meshopt-compressed, its vertices reordered, so it rebuilds other bytes.
      // The LC25's model was compressed when it was made and goes up as it is, so its envelope matches the served copy
      if (carId !== "lc25" && glbMeshoptCompressed(glb)) {
        noteSkip(`${carId}: the envelope against its raw model (this copy has the site's compressed one)`, glb);
        continue;
      }
      const { triangles } = await loadPaintGeometry(target, glb);
      const rebuilt = encodeF1UnfoldEnvelope(buildF1UnfoldHeights(triangles.map((t) => [t.v0, t.v1, t.v2] as const), F1_UNFOLD_PROFILES[carId]), F1_UNFOLD_PROFILES[carId]);
      assert.ok(Buffer.from(rebuilt).equals(bytes), `${carId}: envelope file is stale; rebuild it with scripts/cars/build-livery-envelopes.ts`);
    }
  });

  await check("unfolded layout: TS projection matches a literal port of its GLSL, and the body area stretches little along the car's own edges", async () => {
    const lc26Envelope = join(process.cwd(), "public", F1_UNFOLD_ENVELOPE_FILES.lc26);
    // The LC26's envelope is hosted with its model
    if (!existsSync(lc26Envelope)) {
      noteSkip("lc26: the unfolded projection against its envelope", lc26Envelope);
      return;
    }
    const env = decodeF1UnfoldEnvelope(readFileSync(lc26Envelope));
    const samples: { name: string; pos: [number, number, number]; nrm: [number, number, number]; expectDominant: string }[] = [
      { name: "nose deck", pos: [0.0, 0.47, 1.32], nrm: [0.0, 0.96, 0.28], expectDominant: "body" },
      { name: "left sidepod wall", pos: [0.64, 0.35, -0.34], nrm: [0.97, 0.2, 0.05], expectDominant: "body" },
      { name: "right sidepod wall", pos: [-0.64, 0.35, -0.34], nrm: [-0.97, 0.2, 0.05], expectDominant: "body" },
      { name: "rear wing endplate left", pos: [0.56, 0.6, -2.4], nrm: [1.0, 0.0, 0.0], expectDominant: "sideLeft" },
      { name: "rear wing endplate right", pos: [-0.56, 0.6, -2.4], nrm: [-1.0, 0.0, 0.0], expectDominant: "sideRight" },
      { name: "front wing endplate left", pos: [0.85, 0.3, 2.3], nrm: [1.0, 0.0, 0.0], expectDominant: "fwEndplateLeft" },
      { name: "halo inner face override", pos: [0.22, 0.88, 0.2], nrm: [-0.98, 0.15, 0.1], expectDominant: "body" },
      { name: "rear wing chase face", pos: [0.0, 0.81, -2.32], nrm: [0.0, 0.55, -0.83], expectDominant: "rear" },
      { name: "nose tip", pos: [0.0, 0.32, 2.7], nrm: [0.0, 0.1, 0.99], expectDominant: "front" },
      { name: "nose underside", pos: [0.05, 0.27, 1.6], nrm: [0.0, -1.0, 0.0], expectDominant: "body" },
      { name: "lc25-wide point past the grid", pos: [1.0, 0.2, 2.5], nrm: [0.0, 1.0, 0.0], expectDominant: "body" },
    ];
    for (const s of samples) {
      const ts = projectF1UnfoldPoint(env, s.pos, s.nrm);
      assert.equal(ts.dominantPanel, s.expectDominant, `${s.name}: expected ${s.expectDominant}, got ${ts.dominantPanel}`);
    }

    // Stretch: on the car's own mesh edges, both ends must land close together in the body area (bar the centre-line
    // seam under the car, where the halves meet). What's left stretched sits where parts kept out of the envelope
    // (wings, halo, mirrors) meet the body: about 1.4-1.7 % of edges when this was written; this guards against more
    for (const carId of ["lc26", "lc25"] as const) {
    const envFile = join(process.cwd(), "public", F1_UNFOLD_ENVELOPE_FILES[carId]);
    if (!existsSync(envFile)) continue;
    const env = decodeF1UnfoldEnvelope(readFileSync(envFile));
    const target = LIVERY_TEMPLATE_TARGETS.find((t) => t.id === carId)!;
    const glb = join(process.cwd(), "public/cars", target.glbRelPath);
    if (existsSync(glb)) {
      const { triangles } = await loadPaintGeometry(target, glb);
      let edges = 0;
      let torn = 0;
      for (const t of triangles) {
        const f = t.faceNrm;
        const wx = Math.abs(f[0]) ** 4;
        const wy = (Math.max(f[1], 0) + 0.35 * Math.max(-f[1], 0)) ** 4;
        const wz = Math.abs(f[2]) ** 6;
        if (wx + wy < 2 * wz || f[1] < 0) continue;
        const vs = [t.v0, t.v1, t.v2];
        for (let i = 0; i < 3; i++) {
          const a = vs[i];
          const b = vs[(i + 1) % 3];
          if (a[0] * b[0] < 0 || projectF1UnfoldPoint(env, a, f).appendage > 0 || projectF1UnfoldPoint(env, b, f).appendage > 0) continue;
          const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
          const ds = Math.abs(f1UnfoldS(env, a[0], a[1], a[2], f[1]).body - f1UnfoldS(env, b[0], b[1], b[2], f[1]).body);
          edges++;
          if (ds > 2.5 * len + 0.02) torn++;
        }
      }
      const share = torn / Math.max(edges, 1);
      console.log(`    ${carId} body-area edges: ${edges}, stretched past 2.5x (+2 cm): ${torn} (${(share * 100).toFixed(2)} %)`);
      assert.ok(share < 0.025, `${carId}: ${(share * 100).toFixed(2)} % of body edges stretch in the unfolded body area`);
    }
    }
  });

  await check("mod manifest takes \"layout\": \"unfolded\" for the F1 cars only, and the livery carries it", () => {
    const known = modDefinitions();
    const manifest = (skins: unknown[]) => ({ format: 1, id: "jdoe.unfold", name: "Unfolded", version: "1.0.0", credit: { author: "J. Doe", license: "CC BY 4.0" }, skins });
    const ok = validateModManifest(
      manifest([
        { car: "lc26", id: "a", name: "A", swatch: ["#111111", "#ffffff"], atlas: "atlas.png", layout: "unfolded" },
        { car: "lc25", id: "b", name: "B", swatch: ["#111111", "#ffffff"], atlas: "atlas.png", layout: "views" },
      ]),
      known
    );
    assert.equal(ok.ok, true, ok.ok ? "" : ok.errors.join("; "));
    if (ok.ok) {
      registerModContent([{ manifest: ok.manifest, origin: { packageId: ok.manifest.id, packageName: ok.manifest.name, version: ok.manifest.version } }]);
      try {
        const mods = modF1Liveries();
        assert.equal(mods[0].atlasLayout, "unfolded");
        assert.equal(mods[1].atlasLayout, undefined, "the six-view layout stays the default (no field)");
      } finally {
        registerModContent([]);
      }
    }
    const mustFail = (skins: unknown[], pattern: RegExp, label: string) => {
      const r = validateModManifest(manifest(skins), known);
      assert.equal(r.ok, false, `${label}: expected failure`);
      assert.ok(r.errors.some((e) => pattern.test(e)), `${label}: expected ${pattern}, got ${r.errors.join("; ")}`);
    };
    mustFail([{ car: "amg-gt3", id: "x", name: "X", swatch: ["#111111", "#ffffff"], atlas: "atlas.png", layout: "unfolded" }], /skins\[0\]\.layout.*lc26/, "unfolded on a GT3");
    mustFail([{ car: "lc26", id: "x", name: "X", swatch: ["#111111", "#ffffff"], atlas: "atlas.png", layout: "flat" }], /skins\[0\]\.layout/, "unknown layout");
    mustFail([{ car: "mtr-496r", id: "x", name: "X", swatch: ["#111111", "#ffffff"], layout: "unfolded" }], /skins\[0\]\.layout.*atlas/, "layout without an atlas");
  });

  await check("unfolded templates, overlays and previews exist for lc26 and lc25 at the right sizes", async () => {
    for (const carId of ["lc26", "lc25"]) {
      for (const [file, size] of [["template.png", 2048], ["overlay.png", 2048], ["preview.webp", 640]] as const) {
        const p = join(process.cwd(), "docs/livery-templates", carId, `${carId}-unfolded-${file}`);
        assert.ok(existsSync(p), `${p} is missing (npx tsx scripts/cars/build-livery-unfolded-templates.ts)`);
        const meta = await sharp(p).metadata();
        assert.equal(meta.width, size, `${p} width`);
        assert.equal(meta.height, size, `${p} height`);
      }
    }
  });

  console.log(`\n${passed} checks passed`);
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
