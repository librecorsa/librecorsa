/**
 * The showroom keeps the car on screen until the car switched to is in (playtest: an empty wall for seconds at a car
 * switch, then a frozen picture). The checks:
 *   - the rules (render/car-swap-hold.ts): when the old car is kept (title screen, room for two models, WebGL, a car
 *     that is really on screen), when it goes (the new model in, the title left, the wait given up), that a third
 *     pick never keeps a third car, and the "Preparing car" cover over the showroom where models are kept light
 * Not covered: the switch itself. It was not watched in a browser here.
 *
 *   npx tsx scripts/verify/verify-car-swap-hold.ts
 */
export {}; // a module, so its names stay its own under tsc
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

async function main() {
  const mod = (await import("../../src/lib/render/car-swap-hold").catch(() => null)) as typeof import("../../src/lib/render/car-swap-hold") | null;
  check("the rules are there (src/lib/render/car-swap-hold.ts)", mod !== null);
  if (mod) {
    const { keepsOutgoingCar, outgoingCarReleased, showroomCarCoverOn, showroomCarCoverEnds, showroomCarCoverShows, switchDisposes, SHOWROOM_COVER_DELAY_MS } = mod;
    const title = { phase: "title", lightMemory: false, webgpu: false, modelShown: true };
    check("title screen, a desktop, WebGL: the car on screen stays", keepsOutgoingCar(title));
    check("a phone (light car memory): it goes first, as before", !keepsOutgoingCar({ ...title, lightMemory: true }));
    check("in the car (a switch from the pause menu): as before", !keepsOutgoingCar({ ...title, phase: "driving" }));
    check("the wizard's car step shows the car too: it stays there as well", keepsOutgoingCar({ ...title, phase: "wizard" }));
    check("a car whose own model never came in: nothing to keep", !keepsOutgoingCar({ ...title, modelShown: false }));
    check("WebGPU: as before (the car carries its lights there)", !keepsOutgoingCar({ ...title, webgpu: true }));

    const wait = { modelIn: false, phase: "title", nowMs: 1000, untilMs: 61_000 };
    check("while the new model loads the old car stays", !outgoingCarReleased(wait));
    check("the model in: they change places", outgoingCarReleased({ ...wait, modelIn: true }));
    check("Drive pressed meanwhile: the old car goes at once", outgoingCarReleased({ ...wait, phase: "loading" }) && outgoingCarReleased({ ...wait, phase: "driving" }));
    check("a model that never comes: given up after the wait", outgoingCarReleased({ ...wait, nowMs: 61_000 }));

    check("A shown, B picked: nothing is disposed yet", switchDisposes(false, true) === "none");
    check("A shown, B loading, C picked: B goes at once (never three cars)", switchDisposes(true, true) === "current");
    check("where the old car is not kept it goes at once", switchDisposes(false, false) === "current");

    check("the cover is wanted over the showroom on a phone, and on WebGPU", showroomCarCoverOn({ phase: "title", lightMemory: true, webgpu: false }) && showroomCarCoverOn({ phase: "title", lightMemory: false, webgpu: true }) && showroomCarCoverOn({ phase: "wizard", lightMemory: true, webgpu: false }));
    check("... not on a WebGL desktop (the old car is the cover), not in the car (the drive has its own)", !showroomCarCoverOn({ phase: "title", lightMemory: false, webgpu: false }) && !showroomCarCoverOn({ phase: "driving", lightMemory: true, webgpu: true }));
    check("... it shows only once the switch has taken a moment (a cached car never flashes it)", !showroomCarCoverShows(1000, 1000) && !showroomCarCoverShows(1000 + SHOWROOM_COVER_DELAY_MS - 1, 1000) && showroomCarCoverShows(1000 + SHOWROOM_COVER_DELAY_MS, 1000) && SHOWROOM_COVER_DELAY_MS <= 250);
    check("... it stays while the model loads, and while its compile holds the picture", !showroomCarCoverEnds({ ...wait, drew: true }) && !showroomCarCoverEnds({ ...wait, modelIn: true, drew: false }));
    check("... and comes down with the first frame that draws the new car", showroomCarCoverEnds({ ...wait, modelIn: true, drew: true }));
    check("... or when the title is left, or the model never comes", showroomCarCoverEnds({ ...wait, phase: "driving", drew: false }) && showroomCarCoverEnds({ ...wait, nowMs: 61_000, drew: false }));
  }

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall car swap hold checks passed");
}
void main();
