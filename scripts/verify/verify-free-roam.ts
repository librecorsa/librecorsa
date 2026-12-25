/**
 * Free roam (src/lib/free-roam.ts): a map with `type: "freeroam"` is offered by the title menu's Free roam entry and in
 * a private room's circuit list, not among the circuits to race; nothing on it is timed, no racing line is drawn, and a
 * room on it shows no race settings, no Ready and no Start.
 *
 * Runs on the local-only Town13 slice's registry entry (a development build's), so no circuit files are needed:
 *   npx tsx scripts/verify/verify-free-roam.ts
 */
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl/react";

// The map is one of the hosted ones (hosted-content.ts)
(process.env as Record<string, string | undefined>).NODE_ENV = "development";
process.env.NEXT_PUBLIC_HOSTED_CONTENT = "1";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(88)} ${detail}`);
  if (!ok) failed++;
}

const MAP = "carla_town13_slice";

async function main(): Promise<void> {
  const reg = await import("../../src/lib/track-registry");
  const { racingLineShown } = await import("../../src/lib/render/racing-line-shown");
  const { V4LapClock } = await import("../../src/lib/sim/v4-lap-clock");

  console.log("The lists");
  const has = (venues: readonly { layouts: readonly { id: string }[] }[], id: string) => venues.some((v) => v.layouts.some((l) => l.id === id));
  check("the map is a free-roam one, by its id", reg.isFreeRoamMap(MAP) && reg.circuitType(reg.getTrackInfo(MAP)) === "freeroam");
  check("the title menu's Free roam entry has it", has(reg.FREE_ROAM_VENUES, MAP));
  check("a private room can be on it", has(reg.ROOM_VENUES, MAP));
  check("the circuits to race don't have it", !has(reg.CIRCUIT_VENUES, MAP));
  const circuits = reg.LISTED_TRACKS.filter((t) => !reg.isFreeRoam(t));
  check("every other listed circuit is still among them, and in a room's list", circuits.every((t) => has(reg.CIRCUIT_VENUES, t.id) && has(reg.ROOM_VENUES, t.id)), `${circuits.length} circuits`);
  check("no other circuit is a free-roam map", circuits.every((t) => !reg.isFreeRoamMap(t.id)));

  console.log("The racing line");
  const view = { on: true, broadcastFeed: false, phase: "driving", replaying: false };
  check("switched on, it shows while driving a circuit", racingLineShown(view));
  check("... and never on a free-roam map, while driving or behind the loading screen", !racingLineShown({ ...view, freeRoam: true }) && !racingLineShown({ ...view, phase: "loading", freeRoam: true }));

  console.log("Lap times");
  const L = 3000;
  const drive = (timed: boolean) => {
    const clock = new V4LapClock({ lapLengthM: L, sectorStartsM: [1000, 2000], timed });
    let sawTime = false;
    // Three and a half laps at 60 m/s, from a place short of the line
    for (let t = 0; t < 180; t += 0.02) {
      clock.update(t, (2800 + 60 * t) % L, 60);
      if (clock.currentLapTimeMs > 0) sawTime = true;
    }
    return { clock, sawTime };
  };
  const race = drive(true);
  check("a circuit's laps are timed (the same drive, for comparison)", race.clock.bestLapTimeMs !== null && !race.clock.outLap, `best ${race.clock.bestLapTimeMs?.toFixed(0)} ms`);
  const roam = drive(false);
  check(
    "a free-roam map times none: no lap, best or sector, and the clock stays at 0",
    roam.clock.outLap && !roam.sawTime && roam.clock.lapCount === 1 && roam.clock.lastLapTimeMs === null && roam.clock.bestLapTimeMs === null && roam.clock.bestSectorTimesMs.every((s) => s === null)
  );
  roam.clock.rewind(5, false);
  roam.clock.update(200, 100, 60);
  check("... after a flashback too", roam.clock.outLap && roam.clock.currentLapTimeMs === 0);
  const session = readFileSync("src/lib/drive-session.ts", "utf8");
  check("the drive records no laps and judges no track limits there", /const lapsRun = driving && !freeRoam &&/.test(session) && /active: !freeRoam && limitsJudged\(/.test(session));

  check("... and hands the HUD no track limits count", /t\.trackLimits = freeRoam \? undefined : /.test(session));

  console.log("The HUD");
  // Every layout with a lap box of its own asks whether the map is a free-roam one
  const LAYOUTS = ["BladeHud", "TracksideHud", "PitWallHud", "EnduranceHud", "RacingLineHud", "MinimalHud", "GtLikeHud", "F1LikeHud", "GtSimHud", "SimTelemetryHud", "TinyPedalHud", "IrDashiesHud", "RaceVisionHud", "HeadToHeadHud", "RetroHud", "BlocksHud", "GrandPrixHud", "PhoneHud"];
  const unaware = LAYOUTS.filter((name) => !/onFreeRoamMap\(\)/.test(readFileSync(`src/components/hud/styles/${name}.tsx`, "utf8")));
  check("every layout hides its lap box on a free-roam map", unaware.length === 0, unaware.join(", "));
  check("no online lap board over the HUD there", /props\.onChangeBoardWidget && [^?]*!freeRoam \?/.test(readFileSync("src/components/F1TelemetryHud.tsx", "utf8")));

  console.log("The streets");
  const { lanePose, nearestStreet, parseStreets, streetPlaceAt } = await import("../../src/lib/streets");
  // An L: 100 m east (+x), then 50 m toward the viewer (+z); and a one-way street that ends at the first one's start
  const net = parseStreets({
    version: 1,
    bounds: [-100, -100, 200, 200],
    junctions: [[0, 5, 0], [100, 6, 50]],
    streets: [
      { a: 0, b: 1, widthM: 12, lanes: [1, 1], points: [0, 5, 0, 100, 6, 0, 100, 6, 50] },
      { a: -1, b: 0, widthM: 6, lanes: [0, 2], points: [-60, 5, 0, 0, 5, 0] },
    ],
  });
  const near = nearestStreet(net, 40, 3)!;
  check("the nearest street, how far along, and which side of it", near.street === 0 && Math.abs(near.s - 40) < 1e-3 && Math.abs(near.distanceM - 3) < 1e-3 && Math.abs(near.rightM - 3) < 1e-3, JSON.stringify(near));
  const corner = streetPlaceAt(net.streets[0], 120);
  check("a place past a bend runs the way the street does there", Math.abs(corner.x - 100) < 1e-3 && Math.abs(corner.z - 20) < 1e-3 && Math.abs(corner.dirZ - 1) < 1e-3 && net.streets[0].lengthM === 150);
  const east = lanePose(net, near, 1, 0.4);
  const west = lanePose(net, near, -1, 0.4);
  check("a car is put in the lane on the right of the way it looks, not on the parking beside it", east.z === 1.5 && east.dirX === 1 && west.z === -1.5 && west.dirX === -1, `${east.z} ${west.z}`);
  const oneWay = lanePose(net, nearestStreet(net, -30, 1)!, 1, 0);
  check("... and a one-way street has only its own way, down its middle", oneWay.dirX === -1 && oneWay.z === 0);
  const measured = parseStreets({ version: 1, bounds: [], junctions: [], streets: [{ a: -1, b: -1, widthM: 6.5, lanes: [0, 1], laneM: [0, -1.25], points: [0, 5, 0, 60, 5, 0] }] });
  const beside = lanePose(measured, nearestStreet(measured, 30, 1)!, 1, 0);
  check("... where the map says the lanes are, there: left of the parking on a one-way street", beside.dirX === -1 && beside.z === 1.25, `${beside.z}`);
  check("a junction knows its streets; an open end is none", net.junctions[0].streets.join() === "0,1" && net.junctions[1].streets.join() === "0");

  console.log("A room");
  const messages = Object.fromEntries(
    ["board", "common", "game", "home", "hud", "hudStyles", "menu", "settings", "setup"].map((area) => [area, JSON.parse(readFileSync(`src/i18n/messages/en/${area}.json`, "utf8"))])
  );
  const { MultiplayerPanel } = await import("../../src/components/hud/MultiplayerPanel");
  const player = (peerId: string, name: string) => ({ peerId, name, code: name.slice(0, 3).toUpperCase(), color: "#ffffff", ready: false, vehicle: "lc26" });
  const room = (trackId: string, me: string, extra: Record<string, unknown> = {}) => {
    const props = {
      lobby: { hostId: "h", settings: { trackId, laps: 5, collisions: "ghost_lap1", carClass: "any", qualifyingMinutes: 5 }, players: [player("h", "Hosty"), player("g", "Guesty")], race: null },
      localPeerId: me,
      currentTrackId: trackId,
      currentVehicle: "lc26",
      onSetLobbySettings: () => {},
      onPickCircuit: () => {},
      onStartRace: () => {},
      onSetReady: () => {},
      onSetWatching: () => {},
      onSetDirector: () => {},
      onSetEntry: () => null,
      onDrive: () => {},
      ...extra,
    } as unknown as React.ComponentProps<typeof MultiplayerPanel>;
    return renderToStaticMarkup(
      React.createElement(IntlProvider, { locale: "en", messages, timeZone: "UTC", children: React.createElement(MultiplayerPanel, props) })
    );
  };
  // Each as the panel writes it between two tags, so "Race" the card is not found in "Race length"
  const shows = (html: string, text: string) => html.replace(/&#x27;/g, "'").includes(`>${text}<`);
  const RACE_ONLY = ["Race", "Rules", "Race length", "Laps", "Qualifying", "Grid order", "AI drivers", "Track limits", "Penalties", "Damage", "Race control", "Racing line", "Mandatory pit stops", "Spectator delay", "Collisions", "Not ready", "Ready up", "Start 5 min qualifying", "Make race director", "Number and team", "Run the race from outside, don't drive", "Watch, don't drive", "Waiting for host to start."];
  const circuitId = reg.CIRCUIT_VENUES[0].layouts[0].id;
  const raceHost = room(circuitId, "h");
  const raceGuest = room(circuitId, "g");
  const absent = RACE_ONLY.filter((text) => !shows(raceHost, text) && !shows(raceGuest, text));
  check("a room on a circuit shows its race's settings and buttons, to its host or a guest", absent.length === 0, absent.join(", "));
  for (const [who, me] of [["host", "h"], ["guest", "g"]] as const) {
    const html = room(MAP, me);
    const left = RACE_ONLY.filter((text) => shows(html, text));
    check(`on a free-roam map the ${who} sees none of them`, left.length === 0, left.join(", "));
    check(`... but the map, the cars, the conditions and ghost mode`, ["Free roam", "Circuit", "Cars", "Weather", "Time of day", "Time speed", "Ghost mode"].every((text) => shows(html, text)));
    check(`... and a Drive button`, shows(html, "Drive"));
  }
  check("the pause menu's panel has no Drive button (Resume is there)", !shows(room(MAP, "h", { onDrive: undefined }), "Drive"));
  check("a race still under way when the room moves there can still be ended", shows(room(MAP, "h", { raceRunning: true, onAbortRace: () => {} }), "End race for everyone"));

  console.log("The road's textures");
  {
    const THREE = await import("three");
    const { layRoadTextures } = await import("../../src/lib/render/city-road-texture");
    // Two pieces of one road far out in the city, their texture coordinates rounded to whole tiles
    const piece = (name: string, x: number) => {
      const g = new THREE.PlaneGeometry(4, 40, 1, 8).rotateX(-Math.PI / 2);
      g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(g.getAttribute("position").count * 2).fill(2250), 2));
      const mesh = new THREE.Mesh(g, Object.assign(new THREE.MeshStandardMaterial(), { name }));
      mesh.position.set(x, 3, 1200.3);
      return mesh;
    };
    const [a, b, kerb] = [piece("Asphalt1_Road", 2248.4), piece("LaneMarking1_Marking", 2252.4), piece("Concrete1_Sidewalk", 2256.4)];
    const laid = layRoadTextures(new THREE.Group().add(a, b, kerb));
    const at = (mesh: typeof a, i: number) => {
      const [p, uv] = [mesh.geometry.getAttribute("position"), mesh.geometry.getAttribute("uv")];
      return { x: p.getX(i) + mesh.position.x, z: p.getZ(i) + mesh.position.z, u: uv.getX(i), v: uv.getY(i) };
    };
    const whole = (n: number) => Math.abs(n - Math.round(n)) < 1e-3;
    const flat = [a, b].every((mesh) => Array.from({ length: mesh.geometry.getAttribute("position").count }, (_, i) => at(mesh, i)).every((p) => whole(p.x - p.u) && whole(p.z - p.v) && Math.abs(p.u) < 100 && Math.abs(p.v) < 100));
    check("asphalt and markings: a tile a metre, one piece meeting the next", laid === 2 && flat);
    check("... and the pavement keeps its own", kerb.geometry.getAttribute("uv").getX(0) === 2250);
  }

  console.log("A city's download");
  {
    const { assetProgress } = await import("../../src/lib/loading/asset-progress");
    const quiet = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const track = () => assetProgress.get().tasks.find((t) => t.id === "track")!.status;
    const load = async (loaded: number, quietMs: number) => {
      assetProgress.reset(["track"]);
      assetProgress.begin("track");
      assetProgress.progress("track", { loaded, total: 170e6 });
      await quiet(quietMs);
      assetProgress.failStalled(50);
      return track();
    };
    check("a download that stopped halfway is given up on", (await load(90e6, 80)) === "failed");
    check("... one that is all in and being unpacked is waited for, longer", (await load(170e6, 80)) === "loading");
    check("... and not for ever", (await load(170e6, 260)) === "failed");
    // The scenery is most of a city's bytes: its file moves the loading bar and the stall clock as the circuit's own does
    const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
    check("the scenery's bytes count", /loadSceneryInstances\(file, bytesOf\(i \+ 1\)\)/.test(read("../../src/lib/scene-builder.ts")) && !/loadAsync\(withBasePath\(url\)\)/.test(read("../../src/lib/render/scenery-instances.ts")));
  }

  console.log(failed ? `\n${failed} free roam check(s) failed` : "\nall free roam checks passed");
  if (failed) process.exit(1);
}

void main();
