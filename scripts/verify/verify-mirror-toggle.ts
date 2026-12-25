/**
 * Toggling a mirror setting changes the mirrors and nothing else (playtest: Settings > Display > Graphics hung when
 * Mirrors was switched). The checks:
 *   - the rule (render/graphics-change.ts): a mirror switch, or any setting that isn't the player's graphics choice,
 *     does not restart the automatic quality's ladder; the graphics choices still do
 *   - the ladder itself (adaptive-quality.ts) with the mirrors rung latched: the plan at the governor's level is the
 *     same before and after a mirror switch, so there is nothing to apply again
 *   - `serialized`: a call made from inside a running one never nests, the latest waiting call runs after it, and a
 *     chain that keeps feeding itself stops
 *   - the session, read from its source (it needs a renderer to run): applySettings asks the rule, the mirror
 *     settings are no longer part of its graphics test, the mirrors rung's place on the ladder is latched there, and
 *     applySettings is serialized
 * Not covered: the freeze itself. It was not reproduced in a browser here; its cause is read from the code.
 *
 *   npx tsx scripts/verify/verify-mirror-toggle.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ladderFor, planAt, type PlanOptions } from "../../src/lib/render/adaptive-quality";
import { DEFAULT_PLAYER_SETTINGS, withCarMirrors } from "../../src/lib/settings/player-settings";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

async function main() {
  const mod = (await import("../../src/lib/render/graphics-change").catch(() => null)) as typeof import("../../src/lib/render/graphics-change") | null;
  check("the rule is there (src/lib/render/graphics-change.ts)", mod !== null);
  const g = { ...DEFAULT_PLAYER_SETTINGS.graphics, quality: "high" as const };
  if (mod) {
    const { graphicsLadderRestarts, serialized } = mod;
    check("Car mirrors switched off: the ladder is left alone", !graphicsLadderRestarts(g, withCarMirrors(g, false)));
    check("Car mirrors switched on (Low): the ladder is left alone", !graphicsLadderRestarts({ ...g, quality: "low" }, withCarMirrors({ ...g, quality: "low" }, true)));
    check("the same graphics: nothing restarts", !graphicsLadderRestarts(g, { ...g }));
    check("another preset restarts it", graphicsLadderRestarts(g, { ...g, quality: "medium" }));
    check("another render scale restarts it", graphicsLadderRestarts(g, { ...g, renderScale: g.renderScale * 0.8 }));
    check("automatic quality on or off restarts it", graphicsLadderRestarts(g, { ...g, autoQuality: !g.autoQuality }));
    check("its lowest resolution restarts it", graphicsLadderRestarts(g, { ...g, autoQualityMinScale: g.autoQualityMinScale * 0.9 }));
    check("Sharp Low restarts it", graphicsLadderRestarts(g, { ...g, sharpLow: !g.sharpLow }));
    const other = { ...g, driverBody: !g.driverBody, sharpen: !g.sharpen, roadDetailBlur: !g.roadDetailBlur };
    check("the driver's body, sharpening and the road's blur do not", !graphicsLadderRestarts(g, other));

    // serialized
    const seen: string[] = [];
    let depth = 0;
    let maxDepth = 0;
    const apply: (v: string) => void = serialized((v: string) => {
      depth++;
      maxDepth = Math.max(maxDepth, depth);
      seen.push(v);
      if (v === "a") {
        apply("b");
        apply("c");
      }
      depth--;
    });
    apply("a");
    check("a call from inside a running one never nests", maxDepth === 1, `depth ${maxDepth}`);
    check("... the latest waiting call runs once the first has returned", seen.join(",") === "a,c", seen.join(","));
    apply("d");
    check("... and later calls run as usual", seen.join(",") === "a,c,d", seen.join(","));
    let runs = 0;
    let runaway = 0;
    const loop: () => void = serialized(
      () => {
        runs++;
        loop();
      },
      8,
      () => void runaway++,
    );
    loop();
    check("a call that always calls itself again stops", runs <= 9 && runaway === 1, `${runs} runs, told ${runaway}`);
    runs = 0;
    loop();
    check("... and the next call still works", runs > 0);
    let threw = false;
    const boom: (fail: boolean) => void = serialized((fail: boolean) => {
      if (fail) throw new Error("x");
      threw = false;
    });
    try {
      boom(true);
    } catch {
      threw = true;
    }
    boom(false);
    check("a call that throws leaves it usable", !threw);
  }

  // Why the mirrors rung's place on the ladder is latched rather than followed: taking it off mid-session renumbers
  // the rungs, so the governor's level would name another plan (the old code reset the governor to cope, which is
  // what applied a different plan, shadows and post chain included, on a mirror switch)
  for (const quality of ["medium", "high"] as const) {
    const opts: PlanOptions = {};
    const ladder = ladderFor(quality, 1, opts).map((r) => r.id);
    const without = ladderFor(quality, 1, { skip: ["mirrors"] }).map((r) => r.id);
    const i = ladder.indexOf("mirrors");
    check(`${quality}: the mirrors rung is on the ladder`, i >= 0, ladder.join(" "));
    if (i < 0 || i + 1 >= ladder.length) continue;
    const level = i + 1;
    check(`${quality}: with the rung taken off, level ${level} is a different plan`, JSON.stringify(planAt(quality, 1, level, opts)) !== JSON.stringify(planAt(quality, 1, level, { skip: ["mirrors"] })) && without.length === ladder.length - 1);
    check(`${quality}: at the player's own level (what the governor was reset to) the plan differs from the stepped-down one`, JSON.stringify(planAt(quality, 1, 0, opts)) !== JSON.stringify(planAt(quality, 1, ladder.length, opts)));
  }

  const session = readFileSync(join(__dirname, "..", "..", "src/lib/drive-session.ts"), "utf8");
  const at = session.indexOf("const applySettingsNow = (");
  const body = at < 0 ? "" : session.slice(at, session.indexOf("this.applySettings = serialized(", at));
  check("applySettings asks the rule whether the ladder restarts", /if \(graphicsLadderRestarts\(pg, g\)\) \{/.test(body));
  check("... and the mirror settings are no longer part of that test", !/liveMirrorsPossible\(g, next\.hud\) !== liveMirrorsPossible\(pg, prev\.hud\)/.test(session));
  const restart = body.slice(body.indexOf("if (graphicsLadderRestarts(pg, g)) {"), body.indexOf("} else if (g.sharpen !== pg.sharpen)"));
  check("the governor is reset and the plan applied only inside it", /governor\.reset\(/.test(restart) && /this\.applyGraphics\(\);/.test(restart) && (body.match(/governor\.reset\(/g) ?? []).length === 1);
  check("the mirrors rung's place on the ladder is latched when the ladder restarts", /mirrorsRungOff = !liveMirrorsPossible\(g, next\.hud\);/.test(restart));
  check("... and the plan's options read the latch, not the live settings", /const mirrorsOff = mirrorsRungOff;/.test(session) && !/const mirrorsOff = !liveMirrorsPossible\(g, settings\.hud\);/.test(session));
  check("applySettings is serialized (a listener's call back into it waits)", /this\.applySettings = serialized\(applySettingsNow,/.test(session));

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall mirror toggle checks passed");
}
void main();
