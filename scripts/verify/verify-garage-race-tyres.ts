/**
 * In a race the tyres change in the pits only (owner, 26 Dec 2026): pause > Garage used to fit another compound at
 * once, with no stop, online too, and in V4 a pressure or camber change fitted a new set the same way. From the first
 * start light to the flag the Garage's tyre settings are now held, and so is every other way to the same new set: a
 * loaded setup or share code, other conditions picked mid-race, the pit crew apart, and the physics switch of an online
 * race (it put the car back on the start as new).
 *
 * The starting fuel is held with them: in a race that burns none the slider filled or drained the tank at once, and in
 * one that does the new load went in at the next tow. So is the rest of the setup (owner, the same day): springs, bars,
 * dampers, differential, gearing, ride height, toe, caster, ducts, aero package and wings. The electronics' dials, the
 * ones the driver turns from the seat, stay theirs.
 *
 * The rule and the Garage's rows are run; the session and the page need a browser to draw, so their guards are read
 * from the sources.
 *
 *   npx tsx scripts/verify/verify-garage-race-tyres.ts
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl/react";

(process.env as Record<string, string | undefined>).NODE_ENV = "development";
process.env.NEXT_PUBLIC_HOSTED_CONTENT = "1";

// The Garage reaches a CSS module that only a bundler loads; under tsx it only has to resolve to something
const req = createRequire(join(__dirname, "verify-garage-race-tyres.ts"));
(req as unknown as { extensions: Record<string, (m: { exports: unknown }) => void> }).extensions[".css"] = (m) => {
  m.exports = { default: {} };
};

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

const root = join(__dirname, "..", "..");
const source = (path: string) => readFileSync(join(root, path), "utf8");
const AREAS = ["board", "common", "game", "home", "hud", "hudStyles", "menu", "settings", "setup"];
const messagesOf = (locale: string) => Object.fromEntries(AREAS.map((a) => [a, JSON.parse(source(`src/i18n/messages/${locale}/${a}.json`))]));

/** The text from `from` up to the next `to` (empty when either is missing) */
function between(text: string, from: string, to: string): string {
  const at = text.indexOf(from);
  if (at < 0) return "";
  const end = text.indexOf(to, at + from.length);
  return end < 0 ? "" : text.slice(at, end);
}

async function main(): Promise<void> {
  console.log("The rule");
  const { raceHoldsSetup } = await import("../../src/lib/sim/race-setup-lock");
  check("no race (practice, qualifying, free roam): free", !raceHoldsSetup(undefined) && !raceHoldsSetup(null));
  check("the grid before the first light, its countdown too: free", !raceHoldsSetup({ phase: "lights", lightsOn: 0 }));
  check("from the first start light: held", raceHoldsSetup({ phase: "lights", lightsOn: 1 }) && raceHoldsSetup({ phase: "lights", lightsOn: 5 }));
  check("racing, a rolling start's formation too: held", raceHoldsSetup({ phase: "racing", lightsOn: 0 }));
  check("after the flag: free", !raceHoldsSetup({ phase: "finished", lightsOn: 0 }));

  console.log("The Garage");
  const messages = messagesOf("en");
  const { EngineersGarage } = await import("../../src/components/menu/EngineersGarage");
  const { CarPhysicsSwitch } = await import("../../src/components/menu/CarPicker");
  const four = (v: number) => [v, v, v, v];
  const tyreSetup = { coldPressurePsi: { fl: 27, fr: 27, rl: 27, rr: 27 }, camberDeg: { front: -3, rear: -2 } };
  const render = (element: React.ReactElement) =>
    renderToStaticMarkup(React.createElement(IntlProvider, { locale: "en", messages, timeZone: "UTC", children: element })).replace(/&#x27;/g, "'");
  const { DEFAULT_CHASSIS_SETUP } = await import("../../src/lib/sim/car-setup");
  const { setupSheet, SETUP_CLASS } = await import("../../src/lib/sim/setup-sheet");
  const { liveriesForCar } = await import("../../src/lib/track-data");
  const { CARS } = await import("../../src/lib/cars/car-registry");
  /** A car of the garage's that drives this physics (the class's own id where none is listed) */
  const carOf = (vehicle: string) => (CARS.find((c) => c.physics === vehicle)?.id ?? vehicle) as Parameters<typeof liveriesForCar>[0];
  const { FACTORY_PRESETS } = await import("../../src/lib/sim/car-setup");
  const { TYRE_SETUP_LIMITS } = await import("../../src/lib/sim/tyre-setup");
  const firstPage = setupSheet("amg-gt3", TYRE_SETUP_LIMITS["amg-gt3"], tyreSetup, "pro")[0].id;
  /** The Garage opened on another of its pages (a server render draws the one it starts on): its page state starts there */
  const onPage = (page: string, draw: () => string, startsOn = firstPage): string => {
    const react = React as unknown as { useState: (initial: unknown) => unknown };
    const real = react.useState;
    react.useState = (initial) => real(initial === startsOn ? page : initial);
    try {
      return draw();
    } finally {
      react.useState = real;
    }
  };
  const garage = (race: { phase: string; lightsOn: number } | undefined, pitLane = true, fuelDeltaKg = 0, vehicle = "amg-gt3") =>
    render(
      React.createElement(EngineersGarage, {
        telemetry: {
          race,
          pit: pitLane ? {} : undefined,
          tireTempsC: four(80),
          tireWearPct: four(1),
          tirePressuresPsi: four(27),
          brakeTempsC: four(200),
          brakeCoreTempsC: four(200),
          brakePadMuFactor: four(1),
          tireBandTempsC: four(0).map(() => [80, 80, 80]),
          tireOptimalTempC: [75, 95],
          tireOptimalPsi: [26, 28],
        },
        vehicleModel: vehicle,
        carId: carOf(vehicle),
        selectedLivery: liveriesForCar(carOf(vehicle))[0] ?? { id: "factory" },
        tireCompound: "medium",
        tyreSetup,
        defaultTyreSetup: tyreSetup,
        chassisSetup: { ...DEFAULT_CHASSIS_SETUP, fuelDeltaKg },
        aeroPreset: "balanced",
        assistPreset: "pro",
        onChangeTireCompound: () => {},
        onChangeTyreSetup: () => {},
        onChangeAeroPreset: () => {},
        onChangeChassisSetup: () => {},
        onChangeLiveTuner: () => {},
      } as unknown as React.ComponentProps<typeof EngineersGarage>),
    );
  /** Whether the control the label names is off; null with no such row */
  const off = (html: string, label: string): boolean | null => {
    const id = html.match(new RegExp(`id="([^"]+)-label"[^>]*>${label}<`))?.[1];
    if (!id) return null;
    const tag = html.match(new RegExp(`<(?:input|div)[^>]*aria-labelledby="${id}-label"[^>]*>`))?.[0];
    return tag ? tag.includes('aria-disabled="true"') : null;
  };
  const HELD = ["Tyre compound", "Front-left pressure", "Front-right pressure", "Rear-left pressure", "Rear-right pressure", "Front camber", "Rear camber"];
  const states = (html: string, labels: string[]) => labels.map((l) => `${l}: ${off(html, l)}`).join(", ");
  const PITS = "Tyres change in the pits: plan your stop on the Pit page.";

  const racing = garage({ phase: "racing", lightsOn: 0 });
  check("racing: compound, pressures and camber are all held", HELD.every((l) => off(racing, l) === true), HELD.every((l) => off(racing, l) === true) ? "" : states(racing, HELD));
  check("... and the compound row says the tyres change in the pits, on the Pit page", racing.includes(PITS));
  check("the start lights coming on: held", off(garage({ phase: "lights", lightsOn: 3 }), "Tyre compound") === true);
  for (const [what, race] of [
    ["the grid before the lights", { phase: "lights", lightsOn: 0 }],
    ["after the flag", { phase: "finished", lightsOn: 0 }],
    ["practice and qualifying", undefined],
  ] as const) {
    const html = garage(race);
    check(`${what}: the tyres are free`, HELD.every((l) => off(html, l) === false) && !html.includes(PITS), HELD.every((l) => off(html, l) === false) ? "" : states(html, HELD));
  }
  const noPits = garage({ phase: "racing", lightsOn: 0 }, false);
  check("a circuit with no pit lane: held, and says these tyres stay on to the flag", off(noPits, "Tyre compound") === true && noPits.includes("No pit lane here: these tyres stay on to the flag.") && !noPits.includes(PITS));

  console.log("The rest of the setup, every car's every page");
  const LOCKED = "Locked during a race.";
  const FUEL = "No fuel goes in or out during a race.";
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  /** Every setting row drawn: its label, whether its control is off, and the line under the label */
  const rowsOf = (html: string) =>
    [...html.matchAll(/<label id="([^"]+)-label"[^>]*>([^<]*)<\/label>/g)].map(([, id, label]) => ({
      label,
      off: (html.match(new RegExp(`<(?:input|div)[^>]*aria-labelledby="${id}-label"[^>]*>`))?.[0] ?? "").includes('aria-disabled="true"'),
      line: html.match(new RegExp(`id="${id}-hint"[^>]*>([^<]*)<`))?.[1] ?? "",
    }));
  const RACING = { phase: "racing", lightsOn: 0 };
  const GRID = { phase: "lights", lightsOn: 0 };
  const wrong: string[] = [];
  const seen = { cars: 0, setup: 0, dials: 0, aero: 0 };
  // (a car this copy does not list is drawn as the first one, its sheet still its own: not worth a warning a page)
  const warn = console.warn;
  console.warn = (...said: unknown[]) => void (String(said[0]).startsWith("Unknown car") || warn(...said));
  for (const vehicle of Object.keys(SETUP_CLASS) as (keyof typeof SETUP_CLASS)[]) {
    const sheet = setupSheet(vehicle, TYRE_SETUP_LIMITS[vehicle], tyreSetup, "pro");
    seen.cars++;
    for (const group of sheet) {
      const draw = (race: typeof RACING) => rowsOf(onPage(group.id, () => garage(race, true, 0, vehicle), sheet[0].id));
      const racingRows = draw(RACING);
      const gridRows = draw(GRID);
      // The page's own settings are its last rows, in the sheet's order (the car's card and the extras come first)
      const own = <T,>(rows: T[]) => rows.slice(rows.length - group.params.length);
      group.params.forEach((q, i) => {
        const where = `${vehicle} ${group.id}.${q.id}`;
        const held = own(racingRows)[i];
        const free = own(gridRows)[i];
        if (!held || !free) return void wrong.push(`${where}: no row`);
        if (free.off) wrong.push(`${where}: off on the grid`);
        if (q.writes === "tuner") {
          seen.dials++;
          if (held.off || held.line === LOCKED) wrong.push(`${where}: the driver's dial is held`);
        } else {
          seen.setup++;
          const reason = q.id === "fuelDeltaKg" ? FUEL : LOCKED;
          if (!held.off) wrong.push(`${where}: free in a race`);
          else if (held.line !== reason) wrong.push(`${where}: says ${JSON.stringify(held.line)}`);
          if (q.label && held.label !== escape(q.label)) wrong.push(`${where}: row is ${held.label}`);
        }
      });
      const aeroHeld = racingRows.find((r) => r.label === "Aero package");
      if (aeroHeld) {
        seen.aero++;
        const aeroFree = gridRows.find((r) => r.label === "Aero package");
        if (!aeroHeld.off || aeroHeld.line !== LOCKED) wrong.push(`${vehicle} aero package: ${aeroHeld.off} ${aeroHeld.line}`);
        if (aeroFree?.off !== false) wrong.push(`${vehicle} aero package: off on the grid`);
      }
    }
  }
  console.warn = warn;
  check(
    "racing: every workshop setting is held with its reason, the dials stay on, all free on the grid",
    wrong.length === 0 && seen.setup > 500 && seen.dials > 100 && seen.aero > 5,
    wrong.length ? `${wrong.length}: ${wrong.slice(0, 6).join("; ")}` : `${seen.cars} cars, ${seen.setup} settings, ${seen.dials} dials, ${seen.aero} aero rows`,
  );
  for (const [what, race] of [
    ["the start lights coming on", { phase: "lights", lightsOn: 1 }],
    ["a circuit with no pit lane", RACING],
  ] as const) {
    const html = onPage("fuel", () => garage(race, what !== "a circuit with no pit lane"));
    check(`${what}: the fuel is held too`, off(html, "Starting fuel") === true && html.includes(FUEL), `${off(html, "Starting fuel")}`);
  }
  for (const [what, race] of [
    ["after the flag", { phase: "finished", lightsOn: 0 }],
    ["practice and qualifying", undefined],
  ] as const) {
    const html = onPage("fuel", () => garage(race));
    check(`${what}: the fuel is free`, off(html, "Starting fuel") === false && !html.includes(FUEL), `${off(html, "Starting fuel")}`);
  }
  /** Whether the button with this label or aria-label is off */
  const buttonOff = (html: string, name: string) => {
    const tag = [...html.matchAll(/<button[^>]*>(?:(?!<\/button>).)*<\/button>/g)].map((m) => m[0]).find((b) => b.includes(`aria-label="${name}"`) || b.includes(`>${name}<`));
    return tag ? tag.slice(0, tag.indexOf(">")).includes('aria-disabled="true"') : null;
  };
  const factoryName = (messages.menu.garage as unknown as Record<string, string>).loadFactoryAria.replace("{name}", FACTORY_PRESETS["amg-gt3"]![0].name);
  check("Reset all and a factory setup (nothing but the setup) are off in a race, and free on the grid", buttonOff(racing, "Reset all") === true && buttonOff(racing, factoryName) === true && buttonOff(garage(GRID), "Reset all") === false && buttonOff(garage(GRID), factoryName) === false, `${buttonOff(racing, "Reset all")} ${buttonOff(racing, factoryName)}`);
  check("... saving the setup stays", buttonOff(racing, "Save") === false, `${buttonOff(racing, "Save")}`);
  check("a changed load has no page reset in a race (it could put nothing back)", !onPage("fuel", () => garage(RACING, true, 10)).includes("Reset page"));
  check("... and has one on the grid", onPage("fuel", () => garage(GRID, true, 10)).includes("Reset page"));

  const fixed = render(React.createElement(CarPhysicsSwitch, { lockedReason: "Car is fixed for this race" }));
  const free = render(React.createElement(CarPhysicsSwitch, {}));
  check("the physics switch of a fixed car is off and says why", off(fixed, "Physics") === true && fixed.includes("Car is fixed for this race"), `${off(fixed, "Physics")}`);
  check("... and is the driver's otherwise", off(free, "Physics") === false, `${off(free, "Physics")}`);
  const sheet = source("src/components/menu/EngineersGarage.tsx");
  check("the Garage hands the switch the car's lock (a career's car, an online race's)", sheet.includes('<CarPhysicsSwitch lockedReason={careerCar ? tx("carSeasonReason") : carLocked ? tx("carFixedReason") : undefined} />'));

  check("Undo pressed in a race says what stayed", /note\.undo\?\.\(\);\s*(?:\/\/[^\n]*\n\s*)?if \(raceHeld\) setNote\(tx\("raceKept"\)\);/.test(sheet));

  console.log("The game refuses it too");
  const session = source("src/lib/drive-session.ts");
  check("a race holds them from the frame after it took the car, never in practice", session.includes('this.setupHeldByRace = () => raceHasCar && raceNow().kind !== "practice";'));
  const frame = between(session, "if (trackEnv.weatherRestarts !== glassRestarts) {", "// The sky updates at 10 Hz");
  check("... the hold is set after the frame's own call for the road's tyre, so a race just begun gets it", frame.indexOf("raceHasCar = raceHoldsSetup(physics.telemetry.race);") > frame.indexOf("this.fitRecommendedTyre(false)"));
  check("... and a new run lets go of it, before the run's own tyres go back on", /raceHasCar = false;[\s\S]*this\.setTireCompound\(own\)/.test(between(session, "this.resetRun = (reason) => {", "exitReplay();")));
  check("a compound set on the session is refused", /this\.setTireCompound = \(compound\) => \{\s*if \(!this\.setupHeldByRace\(\)\) fitCompound\(compound\);/.test(session));
  check("... a pick of the player's own too", /this\.pickTireCompound = \(compound\) => \{\s*if \(this\.setupHeldByRace\(\)\) return;/.test(session));
  check("... a new set for other conditions too", between(session, "this.fitRecommendedTyre = (newConditions) => {", "this.setPitStrategy").includes("if (tyrePicked || this.setupHeldByRace()) return;"));
  check("... and a pressure or camber change", /this\.setTyreSetup = \(setup\) => \{[^}]*?if \(disposed \|\| this\.setupHeldByRace\(\)\) return;/.test(session));
  const stop = between(session, "const servicePitStop = ", "const repairCar = ");
  check("the pit crew still changes them", stop.includes("else fitCompound(compound);") && !stop.includes("this.setTireCompound"));
  check("an online race takes no physics switch on the car (it would start it over as new)", session.includes('if (disposed || (raceNow().kind === "mp" && car === carIdNow)) return;'));
  const page = source("src/components/LibreCorsaSimulator.tsx");
  check("the page saves no pressures or camber a race refused", between(page, "const handleChangeTyreSetup", "}, [session]);").includes("session?.setupHeldByRace()) return;"));
  check("... takes no physics switch in an online race", between(page, "subscribeF1ModPhysics(() => {", "[session]").includes('if (session?.race.kind === "mp") return;'));
  check("... says what stayed when a setup is loaded in a race", page.includes('text: sessionRef.current?.setupHeldByRace() ? `${applied} · ${tr("menu.garage.raceKept")}` : applied,'));
  const chassisCall = between(session, "this.setChassisSetup = (setup) => {", "this.setTimeTrial = ");
  check("a setup set in a race reaches neither the car nor the player's own", /this\.setChassisSetup = \(setup\) => \{\s*(?:\/\/[^\n]*\n\s*)?if \(disposed \|\| this\.setupHeldByRace\(\)\) return;/.test(session));
  check("... nor another aero package", /this\.setAeroPreset = \(preset\) => \{\s*if \(disposed \|\| this\.setupHeldByRace\(\)\) return;\s*physics\.aeroPreset = preset;/.test(session));
  check("... the page saves none of it", between(page, "const handleChangeChassisSetup", "}, [session]);").includes("if (setupLockRef.current?.setup || session?.setupHeldByRace()) return;"));
  check("... shows the package the race started on", between(page, "const handleAeroPresetChange", "}, [session]);").includes("if (setupLockRef.current?.aero || session?.setupHeldByRace()) return;"));
  check("... and puts a package on the car through the session only", page.includes("session?.setAeroPreset(preset);") && !page.includes("session.car.aeroPreset ="));
  check("a career round puts its road and tyre on before the race starts, not after it", /getTrackEnv\(\)\.setConditions\([\s\S]*session\?\.fitRecommendedTyre\(true\);/.test(between(page, "applyConditions: (c) => {", "  });")));

  console.log("Every language");
  const locales = ["ar", "de", "en", "es", "fr", "id", "it", "ja", "ko", "pt-BR", "tr", "vi", "zh-Hans", "zh-Hant"];
  const english = messagesOf("en").menu.garage as Record<string, string>;
  const missing = locales.flatMap((locale) => {
    const garageOf = messagesOf(locale).menu.garage as Record<string, string>;
    return ["tyresInPits", "tyresNoPitLane", "raceKept", "fuelInRace", "lockedInRace", "raceFixedSetup"].filter((k) => !garageOf[k] || (locale !== "en" && garageOf[k] === english[k])).map((k) => `${locale}.${k}`);
  });
  check("the lines are written in all 14", missing.length === 0, missing.join(", "));
  check("a fixed-setup race's note no longer says the tyre stays free", english.raceFixedSetup.includes("before the start lights"), english.raceFixedSetup);

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall race setup checks passed");
}

void main();
