/**
 * Upscaling (src/lib/render/adaptive-quality.ts): Ultra's upscaling modes and their place on the automatic quality's
 * ladder (Native to Quality to Balanced, ahead of the extras; the anti-aliasing rung keeps an upscaling resolve), and
 * where each plan draws (renderSizes): the canvas at the preset's cap with the scene at its share while an upscaler
 * fills the rest (WebGPU's TAAU, WebGL's EASU), the pixels drawn per CSS pixel the same as before upscaling, and never
 * more pixels drawn one step further down the ladder.
 *
 *   npx tsx scripts/verify/verify-upscaling.ts
 */
import {
  carriedLevel,
  ladderFor,
  orderForBound,
  pixelRatioCap,
  planAt,
  presetPlan,
  rememberLevel,
  renderSizes,
  ULTRA_EXTRAS,
  UPSCALE_MODES,
  ULTRA_LADDER,
  UPSCALE_RUNGS,
  upscaling,
  type GraphicsQuality,
  type PlanOptions,
  type RenderPlan,
  type Upscaler,
  type UpscaleMode,
} from "../../src/lib/render/adaptive-quality";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) console.log(`ok    ${name}`);
  else {
    failed++;
    console.error(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const ids = (q: GraphicsQuality, scale: number, opts?: PlanOptions) => ladderFor(q, scale, opts).map((r) => r.id);
/** Device pixels drawn per CSS pixel squared (the scene's pixel count per CSS pixel) */
const drawn = (plan: RenderPlan, dpr: number, upscaler: Upscaler, touch = false) => {
  const s = renderSizes(plan, dpr, 8, upscaler, { touch });
  return (s.canvasRatio * s.internalScale) ** 2;
};

// The plan
check("Ultra without an upscaler has no upscaling (and no upscale rungs)", presetPlan("ultra", 1).upscale === undefined && !ids("ultra", 1).some((id) => id.startsWith("up")));
check("Ultra with one takes the player's mode", UPSCALE_MODES.every((m) => presetPlan("ultra", 1, { upscale: m }).upscale === m));
check("High ignores the upscaling", presetPlan("high", 1, { upscale: "balanced" }).upscale === undefined);
check("Native doesn't upscale, the others do", !upscaling(presetPlan("ultra", 1, { upscale: "native" })) && upscaling(presetPlan("ultra", 1, { upscale: "quality" })));

// The ladder
{
  // On frames the GPU holds the ladder steps to Quality first (orderForBound); with no reading, or on the CPU's,
  // Ultra's extras come first and the upscaling after them (drawing fewer pixels would only soften the image)
  const gpuOpts = (upscale: UpscaleMode): PlanOptions => ({ upscale, order: orderForBound("ultra", 1, 0, "gpu", { upscale }) });
  const native = ids("ultra", 1, gpuOpts("native"));
  check(
    "From Native, GPU-bound: Quality, the lens, then Balanced, then the other extras",
    native.slice(0, 2 + ULTRA_EXTRAS.length).join(",") === ["upQuality", "lens", "upBalanced", ...ULTRA_EXTRAS.filter((id) => id !== "lens")].join(","),
    native.slice(0, 4).join(",")
  );
  const plain = ids("ultra", 1, { upscale: "native" });
  check(
    "From Native with no GPU reading: the extras, then Quality and Balanced, then High's rungs",
    plain.slice(0, ULTRA_EXTRAS.length + 2).join(",") === [...ULTRA_EXTRAS, ...UPSCALE_RUNGS].join(","),
    plain.slice(ULTRA_EXTRAS.length - 1, ULTRA_EXTRAS.length + 3).join(",")
  );
  check("Both upscaling steps are on Ultra's ladder", UPSCALE_RUNGS.every((id) => native.includes(id) && plain.includes(id)));
  check("From Quality, GPU-bound: the lens, then Balanced, then the extras", ids("ultra", 1, gpuOpts("quality")).slice(0, 3).join(",") === `lens,upBalanced,${ULTRA_EXTRAS[1]}`);
  check("From Balanced or Performance: the extras first", (["balanced", "performance"] as UpscaleMode[]).every((m) => ids("ultra", 1, { upscale: m })[0] === ULTRA_EXTRAS[0]));
  check(
    "The steps change the mode",
    planAt("ultra", 1, 1, gpuOpts("native")).upscale === "quality" &&
      planAt("ultra", 1, 3, gpuOpts("native")).upscale === "balanced" &&
      planAt("ultra", 1, ULTRA_EXTRAS.length, { upscale: "native" }).upscale === "native" &&
      planAt("ultra", 1, ULTRA_EXTRAS.length + 1, { upscale: "native" }).upscale === "quality"
  );
  check("Performance stays Performance", ladderFor("ultra", 1, { upscale: "performance" }).every((_, i) => planAt("ultra", 1, i + 1, { upscale: "performance" }).upscale === "performance"));
  const opts: PlanOptions = { upscale: "quality" };
  const msaaAt = ladderFor("ultra", 1, opts).findIndex((r) => r.id === "msaa");
  const after = planAt("ultra", 1, msaaAt + 1, opts);
  check("The anti-aliasing rung keeps an upscaling resolve, takes bloom", after.traa === true && after.bloom === false && after.upscale === "balanced", JSON.stringify(after));
  check("Without upscaling it still takes the TRAA", planAt("ultra", 1, ladderFor("ultra", 1).findIndex((r) => r.id === "msaa") + 1).traa === false);
  {
    const order = orderForBound("ultra", 1, 0, "gpu", { upscale: "native" });
    check("A gpu-bound order keeps Ultra's own order first (upscaling steps among the extras)", order.slice(0, 3).join(",") === ULTRA_LADDER.slice(0, 3).join(","), order.slice(0, 3).join(","));
    const later = orderForBound("ultra", 1, 1, "gpu", { upscale: "native", order });
    check("... and after one taken, the rest in that order", later.slice(0, 3).join(",") === "upQuality,lens,upBalanced", later.slice(0, 3).join(","));
  }
  for (const bound of ["cpu", null] as const) {
    const order = orderForBound("ultra", 1, 0, bound, { upscale: "native" });
    const first = order.indexOf("upQuality");
    check(
      `A ${bound ?? "unclear"} order takes every Ultra extra before the upscaling`,
      ULTRA_EXTRAS.every((id) => order.indexOf(id) < first) && order.indexOf("upBalanced") === first + 1,
      order.slice(Math.max(0, first - 2), first + 2).join(",")
    );
    check(`... and the upscaling before the anti-aliasing rung (which takes the TRAA)`, first < order.indexOf("msaa"));
  }
  check(
    "A level carried on Quality is not carried onto Native",
    (rememberLevel("ultra", 1, 3, 10_000, { upscale: "quality" }), carriedLevel("ultra", 1, 11_000, { upscale: "native" }) === 0 && carriedLevel("ultra", 1, 11_000, { upscale: "quality" }) === 2)
  );
  rememberLevel("ultra", 1, 0, 12_000);
}

// Where each plan draws
{
  const old = (plan: RenderPlan, dpr: number) => Math.min(Math.max(0.35, Math.min(Math.max(1, dpr), pixelRatioCap(plan)) * plan.renderScale), 8);
  let same = true;
  let detail = "";
  for (const q of ["low", "medium", "high"] as const)
    for (const scale of [0.5, 0.6, 0.7, 0.85, 1, 1.25, 1.5])
      for (const dpr of [1, 1.5, 2, 3])
        for (const up of [null, "spatial"] as const) {
          const plan = presetPlan(q, scale);
          const s = renderSizes(plan, dpr, 8, up, { touch: false });
          if (!near(s.canvasRatio * s.internalScale, old(plan, dpr)) && !(s.internalScale === 0.25)) {
            same = false;
            detail = `${q} ${scale} @${dpr}x ${up}: ${s.canvasRatio * s.internalScale} vs ${old(plan, dpr)}`;
          }
        }
  check("WebGL draws as many pixels as before the upscale (setting x cap)", same, detail);
  const s70 = renderSizes(presetPlan("high", 0.7), 2, 8, "spatial");
  check("WebGL at 70 % on a 2x screen: canvas at the 1.5x cap, scene at 70 %", near(s70.canvasRatio, 1.5) && near(s70.internalScale, 0.7));
  const none = renderSizes(presetPlan("high", 0.7), 2, 8, null);
  check("No upscaler: the canvas itself shrinks", near(none.canvasRatio, 1.05) && none.internalScale === 1);
  check("At 100 % nothing upscales", renderSizes(presetPlan("medium", 1), 2, 8, "spatial").internalScale === 1);
  check("Low keeps the browser's stretch", renderSizes(presetPlan("low", 0.7), 2, 8, "spatial").internalScale === 1);
  check("Phones keep the browser's stretch", renderSizes(presetPlan("high", 0.7, { touch: true }), 3, 8, "spatial", { touch: true }).internalScale === 1);
  check("Medium off touch screens upscales", near(renderSizes(presetPlan("medium", 0.7), 2, 8, "spatial").internalScale, 0.7));
  check("A weak GPU keeps the browser's stretch", renderSizes(presetPlan("medium", 0.7, { weakGpu: true }), 1, 8, "spatial").internalScale === 1);
  const over = renderSizes(presetPlan("high", 1.25), 2, 8, "spatial");
  check("Over 100 % the canvas grows (supersampling), no upscale", near(over.canvasRatio, 1.875) && over.internalScale === 1);
  const uq = renderSizes(presetPlan("ultra", 1, { upscale: "quality" }), 2, 8, "temporal");
  check("Ultra Quality: canvas at the cap, scene at 77 %", near(uq.canvasRatio, 1.5) && near(uq.internalScale, 0.77));
  const un = renderSizes(presetPlan("ultra", 1, { upscale: "native" }), 2, 8, "temporal");
  check("Ultra Native: no upscale", near(un.canvasRatio, 1.5) && un.internalScale === 1);
  const u80 = renderSizes(presetPlan("ultra", 0.8, { upscale: "balanced" }), 2, 8, "temporal");
  check("Ultra Balanced at 80 %: the scales multiply", near(u80.canvasRatio, 1.5) && near(u80.internalScale, 0.8 * 0.67));
  const u125 = renderSizes(presetPlan("ultra", 1.25, { upscale: "quality" }), 2, 8, "temporal");
  check("Ultra over 100 %: a bigger canvas, the mode's share of it", near(u125.canvasRatio, 1.875) && near(u125.internalScale, 0.77));
  const triple = renderSizes(presetPlan("ultra", 0.7, { upscale: "quality" }), 2, 8, null);
  check("Ultra on three screens (no TAAU there): the canvas shrinks by the render scale alone", near(triple.canvasRatio, 1.05) && triple.internalScale === 1);
  const noTraa = renderSizes(presetPlan("high", 0.7), 2, 8, "temporal");
  check("WebGPU without the TRAA (High): the canvas shrinks", near(noTraa.canvasRatio, 1.05) && noTraa.internalScale === 1);
  const capped = renderSizes(presetPlan("ultra", 1, { upscale: "quality" }), 2, 1.2, "temporal");
  check("A canvas held under the cap keeps the mode's share", near(capped.canvasRatio, 1.2) && near(capped.internalScale, 0.77));
}

// Never more pixels one step down
{
  let ok = true;
  let detail = "";
  const cases: Array<[GraphicsQuality, Upscaler, PlanOptions]> = [];
  for (const m of UPSCALE_MODES) cases.push(["ultra", "temporal", { upscale: m }]);
  cases.push(["ultra", "temporal", {}]);
  for (const q of ["low", "medium", "high"] as const) {
    cases.push([q, "spatial", {}], [q, "spatial", { touch: true }], [q, "spatial", { touch: true, sharpLow: true }], [q, null, {}]);
  }
  for (const [q, up, opts] of cases)
    for (const scale of [0.6, 0.8, 1, 1.25])
      for (const dpr of [1, 2, 3]) {
        const n = ladderFor(q, scale, opts).length;
        let last = drawn(presetPlan(q, scale, opts), dpr, up, opts.touch);
        for (let l = 1; l <= n; l++) {
          const now = drawn(planAt(q, scale, l, opts), dpr, up, opts.touch);
          if (now > last + 1e-9) {
            ok = false;
            detail = `${q} ${JSON.stringify(opts)} ${scale} @${dpr}x level ${l} (${ladderFor(q, scale, opts)[l - 1].id}): ${now.toFixed(3)} > ${last.toFixed(3)}`;
          }
          last = now;
        }
      }
  check("The scene's pixels never rise one step down the ladder", ok, detail);
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nAll upscaling checks passed.");
