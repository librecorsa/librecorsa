/**
 * Free roam's quick menu (src/lib/quick-menu/, hud/FreeRoamQuickMenu.tsx): which button opens it, what it holds in which
 * state, moving, repeating and closing, the car's axes and buttons while it is up, that circuits have none, and saved
 * controls from before it. No browser and no map files:
 *   npx tsx scripts/verify/verify-free-roam-pad-menu.ts
 */
import { readFileSync } from "node:fs";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(88)} ${detail}`);
  if (!ok) failed++;
}

type Pad = { id: string; index: number; mapping: string; connected: boolean; axes: number[]; buttons: { pressed: boolean; value: number }[] };
const pad = (down: number[] = [], extra: { axes?: number[]; values?: Record<number, number> } = {}): Pad => ({
  id: "Xbox 360 Controller (XInput STANDARD GAMEPAD)",
  index: 0,
  mapping: "standard",
  connected: true,
  axes: extra.axes ?? [0, 0, 0, 0],
  buttons: Array.from({ length: 17 }, (_, i) => {
    const value = extra.values?.[i] ?? (down.includes(i) ? 1 : 0);
    return { pressed: value > 0.5, value };
  }),
});

async function main(): Promise<void> {
  const bindings = await import("../../src/lib/input/bindings");
  const { DeviceInputReader, DEFAULT_WHEEL_SETTINGS } = await import("../../src/lib/input/device-input");
  const { quickMenuButton, QUICK_MENU_REPEAT_DELAY_MS, QUICK_MENU_REPEAT_MS } = await import("../../src/lib/quick-menu/pad");
  const { QuickMenuInput } = await import("../../src/lib/quick-menu/input");
  const { quickMenu } = await import("../../src/lib/quick-menu/store");
  const model = await import("../../src/lib/quick-menu/model");
  const { parsePlayerSettings } = await import("../../src/lib/settings/player-settings");
  const { DEFAULT_PAD_BUTTONS, DEFAULT_PAD_PEDAL_SOURCES, PAD_LAYOUTS, PAD_LAYOUT_IDS, PAD_ACTIONS } = bindings;

  console.log("The button");
  // Y on every layout but the bumper one, which shifts with Y: X there
  for (const id of PAD_LAYOUT_IDS) {
    const { buttons, pedals } = PAD_LAYOUTS[id];
    const opener = quickMenuButton(buttons, { ...bindings.PAD_PEDAL_SETS[pedals], clutch: null });
    check(`${id}: a face button with nothing to do in a city opens it`, opener === (id === "bumper" ? 2 : 3), `button ${opener}`);
    check(`${id}: the layout itself binds nothing new`, buttons.quickMenu === null);
  }
  check("a button of the player's own wins", quickMenuButton({ ...DEFAULT_PAD_BUTTONS, quickMenu: 12 }, DEFAULT_PAD_PEDAL_SOURCES) === 12);
  check("never A or B, which choose inside", [0, 1].every((b) => quickMenuButton({ ...DEFAULT_PAD_BUTTONS, aero: b }, DEFAULT_PAD_PEDAL_SOURCES) !== b));
  check("never a button that is a pedal", quickMenuButton(DEFAULT_PAD_BUTTONS, { ...DEFAULT_PAD_PEDAL_SOURCES, clutch: { kind: "button", button: 3 } }) !== 3);

  console.log("Saved controls from before");
  const without = <T extends object>(o: T, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
  for (const id of ["gt", "bumper", "f1"] as const) {
    const saved = parsePlayerSettings({ padButtons: without(PAD_LAYOUTS[id].buttons, "quickMenu") });
    check(`a saved ${id} layout keeps every button and gets the menu`, PAD_ACTIONS.every(({ id: a }) => saved.padButtons[a] === PAD_LAYOUTS[id].buttons[a]) && quickMenuButton(saved.padButtons, saved.padTuning.pedalSources) === (id === "bumper" ? 2 : 3));
  }
  const custom = { ...without(DEFAULT_PAD_BUTTONS, "quickMenu"), camera: 3, aero: 5 };
  const own = parsePlayerSettings({ padButtons: custom });
  check("... and a rebound one keeps the player's buttons", own.padButtons.camera === 3 && own.padButtons.aero === 5 && own.padButtons.quickMenu === null);
  const keys = parsePlayerSettings({ keys: without(bindings.DEFAULT_KEY_BINDINGS, "quickMenu") });
  check("saved keys from before get the menu's key", keys.keys.quickMenu.join() === "Digit5", keys.keys.quickMenu.join());
  const taken = parsePlayerSettings({ keys: { ...without(bindings.DEFAULT_KEY_BINDINGS, "quickMenu"), camera: ["Digit5"] } });
  check("... unless the player has that key for something else", taken.keys.camera.join() === "Digit5" && taken.keys.quickMenu.length === 0);

  console.log("On the pad, with the car driving");
  const settings = { wheel: DEFAULT_WHEEL_SETTINGS, padButtons: DEFAULT_PAD_BUTTONS };
  const input = new QuickMenuInput();
  const reader = new DeviceInputReader();
  let now = 1000;
  const sent: string[] = [];
  const unhost = quickMenu.host();
  const unlisten = quickMenu.listen((key) => sent.push(key));
  /** One frame as the drive session runs it */
  const frame = (p: Pad | null, allowed = true, ms = 16) => {
    now += ms;
    sent.length = 0;
    const pads = input.before(p ? [p] : [], settings, now, allowed);
    const out = reader.read(pads, settings, ms / 1000);
    input.after(out, now, allowed);
    return { throttle: out.throttle, brake: out.brake, steer: out.padSteer, pressed: [...out.pressed], held: [...(out.held ?? [])] };
  };
  const driving = { axes: [0.4, 0, 0, 0], values: { 7: 0.8, 6: 0.25 } };
  const plain = frame(pad([], driving));
  let f = frame(pad([3], driving));
  check("Y opens it", quickMenu.isOpen());
  check("... and does not do what it did before", f.pressed.length === 0 && !f.held.includes("aero"), f.pressed.join());
  f = frame(pad([3], driving));
  check("held, it stays open", quickMenu.isOpen() && !f.held.includes("aero"));
  frame(pad([], driving));
  f = frame(pad([13], driving));
  check("D-pad down moves once", sent.join() === "down", sent.join());
  check("... and reaches nothing in the car", f.pressed.length === 0 && f.held.length === 0, f.held.join());
  check("throttle, brake and steering are as without the menu", f.throttle === plain.throttle && f.brake === plain.brake && f.steer === plain.steer, `${f.throttle} ${f.brake} ${f.steer}`);
  const repeats: number[] = [];
  const heldFrom = now;
  for (let i = 0; i < 60; i++) {
    frame(pad([13], driving));
    if (sent.length) repeats.push(now - heldFrom);
  }
  check("held, it repeats after a pause", repeats[0] >= QUICK_MENU_REPEAT_DELAY_MS && repeats[0] < QUICK_MENU_REPEAT_DELAY_MS + 20, `${repeats[0]} ms`);
  check("... and then steadily", repeats.length > 3 && repeats[1] - repeats[0] >= QUICK_MENU_REPEAT_MS && repeats[1] - repeats[0] < QUICK_MENU_REPEAT_MS + 20, `${repeats[1] - repeats[0]} ms`);
  frame(pad());
  f = frame(pad([0]));
  check("A confirms, and is no gear up", sent.join() === "confirm" && f.pressed.length === 0);
  frame(pad());
  f = frame(pad([4]));
  check("LB stays the car's outside the map", sent.length === 0 && f.held.includes("mfdPage"));
  frame(pad());
  quickMenu.setZooming(true);
  f = frame(pad([4]));
  check("... and zooms on the map", sent.join() === "zoomOut" && f.held.length === 0);
  quickMenu.setZooming(false);
  frame(pad());
  // B closes (the menu's own panel does that for "back" at the first level)
  quickMenu.listen((key) => key === "back" && quickMenu.close());
  f = frame(pad([1]));
  check("B closes it", !quickMenu.isOpen());
  check("... and that press never reaches the car: no handbrake", f.pressed.length === 0 && !f.held.includes("handbrake"), f.pressed.join());
  f = frame(pad([1]));
  check("... nor while it is still held", f.pressed.length === 0 && !f.held.includes("handbrake"));
  frame(pad());
  f = frame(pad([1]));
  check("pressed again, it is the handbrake once more", f.held.includes("handbrake"));
  frame(pad());
  frame(pad([3]));
  frame(pad());
  f = frame(pad([3]));
  check("the same button closes it", !quickMenu.isOpen() && f.held.length === 0);
  frame(pad());

  console.log("Closing by itself");
  quickMenu.send("toggle");
  frame(pad([0]));
  f = frame(pad([0]), false);
  check("the pause menu (and a replay, the seat panel) closes it", !quickMenu.isOpen());
  f = frame(pad([0]));
  check("... and a button held through it stays off the car", f.pressed.length === 0 && !f.held.includes("shiftUp"));
  frame(pad([3]), false);
  check("no button opens it while paused", !quickMenu.isOpen());
  frame(pad());
  quickMenu.send("toggle");
  frame(pad());
  frame(null);
  check("a lost pad closes it", !quickMenu.isOpen());
  quickMenu.send("toggle");
  const end = quickMenu.setDrive({ backOnRoad: () => true, startSprint: () => true, giveUpSprint: () => {} });
  end();
  check("the session's end closes it", !quickMenu.isOpen());
  unlisten();
  unhost();
  quickMenu.send("toggle");
  check("with no menu on the HUD (a circuit) nothing opens", !quickMenu.isOpen());

  console.log("A wheel");
  const wheelPad: Pad = { ...pad(), id: "Test Wheel", mapping: "", buttons: pad().buttons };
  const press = (b: number[]): Pad => ({ ...wheelPad, buttons: pad(b).buttons });
  const bound = (button: number) => ({ padId: "Test Wheel", button });
  const wheel = {
    ...DEFAULT_WHEEL_SETTINGS,
    steer: { padId: "Test Wheel", axis: 0, center: 0, invert: false },
    buttons: { ...DEFAULT_WHEEL_SETTINGS.buttons, quickMenu: bound(5), mfdUp: bound(6), mfdDown: bound(7), mfdPage: bound(8), shiftUp: bound(2) },
  };
  const wheelInput = new QuickMenuInput();
  const wheelReader = new DeviceInputReader();
  const wheelSettings = { wheel, padButtons: DEFAULT_PAD_BUTTONS };
  const host = quickMenu.host();
  const got: string[] = [];
  const stop = quickMenu.listen((key) => got.push(key));
  const turn = (p: Pad) => {
    now += 16;
    got.length = 0;
    const out = wheelReader.read(wheelInput.before([p], wheelSettings, now, true), wheelSettings, 0.016);
    wheelInput.after(out, now, true);
    return { pressed: [...out.pressed], held: [...(out.held ?? [])] };
  };
  turn(press([]));
  let w = turn(press([5]));
  check("its bound button opens it", quickMenu.isOpen() && w.pressed.length === 0);
  turn(press([]));
  w = turn(press([7, 2]));
  check("its dials move it, and its paddles still shift", got.join() === "down" && w.pressed.includes("shiftUp") && !w.pressed.includes("mfdDown"), `${got.join()} / ${w.pressed.join()}`);
  turn(press([]));
  w = turn(press([5]));
  turn(press([]));
  w = turn(press([7]));
  check("closed, the dial is the MFD's again", !quickMenu.isOpen() && w.pressed.includes("mfdDown"));
  stop();
  host();

  console.log("What is in it");
  type Ctx = import("../../src/lib/quick-menu/model").QuickMenuContext;
  const ctx: Ctx = {
    sprint: { running: null, nearest: { id: "west", name: "West", distanceM: 120 } },
    traffic: "normal",
    damage: "reduced",
    camera: "tv_pod",
    conditions: { timeOfDay: "midday", weather: "clear" },
    music: { on: false, volume: 0.2 },
    car: { current: "lc26", classes: [{ id: "f1", cars: ["lc26", "lc25"] }, { id: "gt3", cars: ["amg-gt3"] }] },
    settings: true,
    map: { bounds: { minX: -800, minZ: -900, maxX: 1200, maxZ: 1000 }, marks: [{ id: "sprint:west", kind: "sprint", x: 100, z: 100 }], at: { x: 0, z: 0 } },
  };
  const root = model.quickMenuEntries("root", ctx);
  check("the first level, the most used first", root.join() === "map,sprint,road,traffic,damage,camera,conditions,music,car,settings", root.join());
  const guest = model.quickMenuEntries("root", { ...ctx, traffic: null, conditions: null });
  check("a room's guest gets no traffic and no weather", guest.join() === "map,sprint,road,damage,camera,music,car,settings", guest.join());
  check("6 to 10 entries in each case", [root, guest].every((e) => e.length >= 6 && e.length <= 10));
  check("the second levels", model.quickMenuEntries("conditions", ctx).length === 2 && model.quickMenuEntries("music", ctx).length === 3 && model.quickMenuEntries("car", ctx).length === 3);

  console.log("What a press does");
  type State = import("../../src/lib/quick-menu/model").QuickMenuState;
  const run = (state: State, keys: import("../../src/lib/quick-menu/pad").QuickMenuKey[], c: Ctx = ctx) => {
    const effects: import("../../src/lib/quick-menu/model").QuickMenuEffect[] = [];
    for (const key of keys) {
      const r = model.quickMenuStep(state, key, c);
      state = r.state;
      effects.push(...r.effects);
    }
    return { state, effects, at: model.focusedEntry(state, c), json: JSON.stringify(effects) };
  };
  const start = model.quickMenuStart();
  check("it opens on the map", run(start, []).at === "map");
  check("up from the first goes round to the last", run(start, ["up"]).at === "settings");
  check("sprint: starts the nearest and closes", run(start, ["down", "confirm"]).json === '[{"kind":"sprintStart","id":"west"},{"kind":"close"}]');
  check("... or gives up the running one", run(start, ["down", "confirm"], { ...ctx, sprint: { ...ctx.sprint, running: "West" } }).json === '[{"kind":"sprintGiveUp"},{"kind":"close"}]');
  check("back on the road", run(start, ["down", "down", "confirm"]).json === '[{"kind":"backOnRoad"},{"kind":"close"}]');
  const traffic = run(start, ["down", "down", "down"]).state;
  check("traffic steps on with A and right, back with left", run(traffic, ["confirm"]).json.includes('"heavy"') && run(traffic, ["right"]).json.includes('"heavy"') && run(traffic, ["left"]).json.includes('"light"'));
  check("... and the menu stays", !run(traffic, ["confirm"]).json.includes("close"));
  const damage = run(traffic, ["down"]).state;
  check("car damage steps the same way", run(damage, ["right"]).json === '[{"kind":"damage","level":"full"}]' && run(damage, ["left"]).json === '[{"kind":"damage","level":"off"}]');
  const music = run(start, ["up", "up", "up", "confirm"]);
  check("music is a second level; off, the cursor starts on turning it on", music.state.view === "music" && music.at === "musicOn");
  check("... on, on the next piece", run(start, ["up", "up", "up", "confirm"], { ...ctx, music: { on: true, volume: 0.2 } }).at === "musicNext");
  check("... where no next piece is offered while it is off", run(music.state, ["up", "confirm"]).effects.length === 0);
  check("... on turns it up to something", run(music.state, ["confirm"]).json === '[{"kind":"music","on":true,"volume":0.2}]');
  const volume = run(music.state, ["down"]).state;
  check("... volume stops at the ends with the D-pad", run(volume, ["right"], { ...ctx, music: { on: true, volume: 1 } }).json.includes('"volume":1'));
  check("B goes back a level, to the same entry", run(music.state, ["back"]).at === "music" && run(music.state, ["back"]).effects.length === 0);
  check("... and closes at the first", run(start, ["back"]).json === '[{"kind":"close"}]');
  const car = run(start, ["up", "up", "confirm"]);
  check("change car: class, car, drive", car.state.view === "car" && run(car.state, ["down", "right", "down", "confirm"]).json === '[{"kind":"car","id":"lc25"},{"kind":"close"}]');
  const settingsRow = run(start, ["up", "confirm"]);
  check("Settings, last, closes the menu and opens", settingsRow.json === '[{"kind":"close"},{"kind":"settings"}]');

  console.log("The map");
  const map = run(start, ["confirm"]).state;
  check("opens on the car", map.view === "map" && map.map.x === 0 && map.map.z === 0);
  check("the D-pad moves the cursor", run(map, ["right"]).state.map.x > 0 && run(map, ["up"]).state.map.z < 0);
  check("... never off the city", run({ ...map, map: { ...map.map, x: 1190 } }, ["right", "right"]).state.map.x === 1200);
  check("LB and RB zoom, within their ends", run(map, ["zoomOut", "zoomOut", "zoomOut"]).state.map.zoom === 0 && run(map, ["zoomIn", "zoomIn", "zoomIn"]).state.map.zoom === model.MAP_ZOOMS - 1);
  const over = { ...map, map: { ...map.map, x: 110, z: 90 } };
  check("on a sprint's start, A sets off from there", model.markUnder(over, ctx)?.id === "sprint:west" && run(over, ["confirm"]).json.includes('"sprintStart"'));
  check("... elsewhere it looks closer", run(map, ["confirm"]).state.map.zoom === 2 && run(map, ["confirm"]).effects.length === 0);
  check("B leaves the map for the first level", run(map, ["back"]).state.view === "root");

  console.log("Circuits");
  const session = readFileSync("src/lib/drive-session.ts", "utf8");
  const hud = readFileSync("src/components/F1TelemetryHud.tsx", "utf8");
  check("the session reads the menu's pad only on a free-roam map", session.includes("freeRoam ? new QuickMenuInput() : null"));
  // Night picked in the menu pauses the drive for a few seconds: that pause is not the player's
  check("the menu waits out the cover while new lights compile",
    session.includes("this.snapshot.preparingLights && quickMenu.isOpen()") && hud.includes('live={hudMode === "live" || Boolean(props.preparingLights)}'));
  check("the HUD has the menu only on a free-roam map", /freeRoam && [^\n]*props\.displayPanel \? \(\s*<FreeRoamQuickMenu/.test(hud));

  console.log(failed ? `\n${failed} failed` : "\nAll passed");
  if (failed) process.exit(1);
}

void main();
