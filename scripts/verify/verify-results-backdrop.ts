/**
 * Behind the race results (playtest: the results opened over the live cockpit, with the full driving HUD, the engine at
 * full volume and the view moving). The checks:
 *   - the rules (show/results-backdrop.ts): when the backdrop is on, the fade (silent after 1.5 s, back in well under a
 *     second, never out of 0..1), no orbit in a headset, the driving HUD off in results mode
 *   - the orbit (render/results-orbit.ts): it stays outside the car and above the road all the way round, looks at
 *     the car, turns slowly, holds still with reduced motion, and follows the car's place and heading
 *   - the wiring, read from the sources (the HUD and the session need a browser to run): the HUD hides its driving
 *     parts in results mode and tells the page, the page tells the session, and the session fades the mix on the
 *     player's volume, films the orbit from outside the car, and hands the player's camera back afterwards
 * Not covered: how it looks and sounds. Nothing here was seen or heard in a browser.
 *
 *   npx tsx scripts/verify/verify-results-backdrop.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

async function main() {
  const rules = (await import("../../src/lib/show/results-backdrop").catch(() => null)) as typeof import("../../src/lib/show/results-backdrop") | null;
  check("the rules are there (src/lib/show/results-backdrop.ts)", rules !== null);
  if (rules) {
    const { resultsBackdropOn, resultsOrbitOn, stepResultsMix, resultsMixGain, drivingHudOff, RESULTS_FADE_OUT_S, RESULTS_FADE_IN_S } = rules;
    const up = { shown: true, driving: true, replaying: false, watching: false };
    check("results up over the drive: the backdrop is on", resultsBackdropOn(up));
    check("results closed (driving on): off", !resultsBackdropOn({ ...up, shown: false }));
    check("the race replay opened from the results: off", !resultsBackdropOn({ ...up, replaying: true }));
    check("back in the menus: off", !resultsBackdropOn({ ...up, driving: false }));
    check("watching another car: off", !resultsBackdropOn({ ...up, watching: true }));
    check("no orbit in a headset, the fade still runs", !resultsOrbitOn(true, true) && resultsOrbitOn(true, false) && !resultsOrbitOn(false, false));

    let mix = 1;
    let t = 0;
    const dt = 1 / 60;
    while (mix > 0 && t < 10) {
      mix = stepResultsMix(mix, true, dt);
      t += dt;
    }
    check("the fade reaches silence in about 1.5 s", Math.abs(t - 1.5) < 0.05 && RESULTS_FADE_OUT_S === 1.5, `${t.toFixed(2)} s`);
    check("half way through it is already well down", resultsMixGain(stepResultsMix(1, true, 0.75)) <= 0.3 && resultsMixGain(stepResultsMix(1, true, 0.75)) > 0);
    t = 0;
    while (mix < 1 && t < 10) {
      mix = stepResultsMix(mix, false, dt);
      t += dt;
    }
    check("it comes back in under half a second", t < 0.5 && RESULTS_FADE_IN_S < 0.5 && mix === 1, `${t.toFixed(2)} s`);
    check("a long frame, a zero one and a broken one keep it in 0..1", stepResultsMix(0.2, true, 5) === 0 && stepResultsMix(0.8, false, 5) === 1 && stepResultsMix(0.5, true, 0) === 0.5 && stepResultsMix(0.5, true, NaN) === 0.5 && stepResultsMix(0.5, true, -1) === 0.5);
    check("the gain is 1 at full and 0 at silence", resultsMixGain(1) === 1 && resultsMixGain(0) === 0 && resultsMixGain(2) === 1 && resultsMixGain(-1) === 0);
    check("the driving HUD is off in results mode, and where the player hid it", drivingHudOff(false, "results") && drivingHudOff(true, "live") && !drivingHudOff(false, "live"));
  }

  const orbit = (await import("../../src/lib/render/results-orbit").catch(() => null)) as typeof import("../../src/lib/render/results-orbit") | null;
  check("the orbit is there (src/lib/render/results-orbit.ts)", orbit !== null);
  if (orbit && rules) {
    const { resultsOrbitPose, placeResultsOrbit } = orbit;
    const pos = new THREE.Vector3();
    const look = new THREE.Vector3();
    let minR = Infinity;
    let minH = Infinity;
    let maxR = 0;
    let maxStepDeg = 0;
    let last: THREE.Vector3 | null = null;
    for (let s = 0; s <= rules.RESULTS_ORBIT_TURN_S; s += 1 / 60) {
      resultsOrbitPose(s, false, pos, look);
      const r = Math.hypot(pos.x, pos.z);
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
      minH = Math.min(minH, pos.y);
      if (last) {
        const turned = Math.atan2(pos.x, pos.z) - Math.atan2(last.x, last.z);
        maxStepDeg = Math.max(maxStepDeg, THREE.MathUtils.radToDeg(Math.abs(Math.atan2(Math.sin(turned), Math.cos(turned)))));
      }
      last = pos.clone();
    }
    check("all the way round it stays outside the car (5 m and more) and close (under 8 m)", minR >= 5 && maxR <= 8, `${minR.toFixed(1)}..${maxR.toFixed(1)} m`);
    check("... and above the road (1 m and more)", minH >= 1, `${minH.toFixed(2)} m`);
    check("... turning slowly: under 12 degrees a second", maxStepDeg * 60 < 12, `${(maxStepDeg * 60).toFixed(1)} deg/s`);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    resultsOrbitPose(0, true, a, look);
    resultsOrbitPose(20, true, b, look);
    check("with reduced motion it holds one view", a.distanceTo(b) === 0);
    resultsOrbitPose(0, false, b, look);
    check("... the one the orbit opens on, ahead of the car to its right", a.distanceTo(b) === 0 && a.z > 0 && a.x < 0);

    const cam = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    const car = { position: new THREE.Vector3(120, 4, -60), quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 1.1) };
    check("off: the camera is left alone", !placeResultsOrbit(cam, false, 3, car, false) && cam.fov === 70 && cam.position.lengthSq() === 0);
    check("on: it films", placeResultsOrbit(cam, true, 3, car, false));
    const d = cam.position.distanceTo(car.position);
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);
    const toCar = car.position.clone().add(new THREE.Vector3(0, 0.5, 0)).sub(cam.position).normalize();
    check("... from beside the car, wherever the car is", d > 5 && d < 8.5, `${d.toFixed(1)} m`);
    check("... looking at it", fwd.dot(toCar) > 0.999, fwd.dot(toCar).toFixed(4));
  }

  const root = join(__dirname, "..", "..");
  const hud = readFileSync(join(root, "src/components/F1TelemetryHud.tsx"), "utf8");
  check("the HUD: its driving parts are off in results mode", /const hudHidden = drivingHudOff\(hudOff, hudMode\);/.test(hud));
  check("... the results card's own condition is as it was", /\{showResults && race && !hidden(?: && !editMode)? \? \(/.test(hud));
  check("... the \"HUD hidden\" note is for the player's own switch only", /setHiddenNote\(hudOff\);/.test(hud) && /\}, \[hudOff\]\);/.test(hud));
  check("... and it tells the page while the results are up", /const resultsShown = showResults && Boolean\(race\) && !props\.watch && !props\.replay;/.test(hud) && /onResultsShown\?\.\(resultsShown\);\s*return \(\) => onResultsShown\?\.\(false\);/.test(hud));
  const sim = readFileSync(join(root, "src/components/LibreCorsaSimulator.tsx"), "utf8");
  check("the page tells the session", /onResultsShown=\{handleResultsShown\}/.test(sim) && /sessionRef\.current\?\.setResultsShown\(on\)/.test(sim));
  const session = readFileSync(join(root, "src/lib/drive-session.ts"), "utf8");
  check("the session: the backdrop follows the rule", /const resultsBackdrop = resultsBackdropOn\(\{ shown: resultsShown, driving: !inMenu, replaying, watching \}\);/.test(session));
  check("... the mix is faded on the player's volume (engine, opponents: all of the drive's sound)", /resultsMix = stepResultsMix\(resultsMix, resultsBackdrop, [^)]+\);/.test(session) && /audio\?\.setVolume\(settingsNow\.audio\.volume \* resultsMixGain\(resultsMix\)\);/.test(session));
  check("... the car is filmed from outside (the chase view's car), not from the seat", /\|\| resultsOrbit \? "chase"/.test(session));
  check("... by the orbit, before the showroom's camera", /placeResultsOrbit\(camera, resultsOrbit, resultsOrbitS, carRig\.root, reducedMotion\?\.matches \?\? false\)\) \|\|\s*placeShowroom\(\)/.test(session));
  check("... and the player's camera starts over when it is handed back", /if \(resultsOrbitWas && !resultsFilmed\) cameraRig\.reset\(\);/.test(session));

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall results backdrop checks passed");
}
void main();
