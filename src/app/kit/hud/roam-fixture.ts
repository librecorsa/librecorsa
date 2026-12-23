import { feedStreetMap, streetMapNet } from "@/lib/street-map";
import { setStreetMarkers, type StreetMarker } from "@/lib/street-markers";
import { lanePose, nearestStreet, type StreetNetwork } from "@/lib/streets";
import { getActiveTrackData } from "@/lib/track-data";

/**
 * The HUD test page's drive on a free-roam map, for the street map alone (the other instruments keep the still moment
 * of hud-fixture.ts): a car in its lane, five others (one of them far off), and a mark of each kind. Development only.
 *
 * `at=street` (default, on a diagonal street), `at=junction`, or `at=x,z,degrees` (clockwise from north) stands there;
 * `drive=50` goes round the autopilot's loop at that many km/h, from `at` metres along it. `marks=0`: no marks.
 */
const PLACES: Record<string, [number, number, number]> = { street: [267, 380, 42], junction: [193, 459, 40] };

/** The others and the marks, by where they are from the car: metres right of it and ahead, on the nearest street */
const CARS: [number, number, string][] = [[4, 26, "#FF8A1F"], [-70, 60, "#4DA6FF"], [85, -35, "#00E676"], [30, 150, "#FF2A3C"], [900, 300, "#B845FF"]];
const MARKS: [number, number, StreetMarker["kind"]][] = [[-25, 105, "trap"], [70, 75, "sprint"], [-420, 700, "finish"]];

export function runRoamFixture(q: URLSearchParams): (() => void) | undefined {
  const net = streetMapNet();
  if (!net) return;
  const track = getActiveTrackData();
  const kmh = Number(q.get("drive") ?? 0);
  const named = q.get("at") ?? "street";
  const place = PLACES[named] ?? named.split(",").map(Number);
  const pose = (dtS: number): [number, number, number] => {
    if (!kmh) return named === "street" ? inLane(net, place) : (place as [number, number, number]);
    const s = track.getSampleAtDistance((Number(q.get("at") ?? 0) + (kmh / 3.6) * dtS) % track.totalLengthM);
    return [s.position.x, s.position.z, (Math.atan2(s.tangent.x, -s.tangent.z) * 180) / Math.PI];
  };
  const [x0, z0, deg0] = pose(0);
  const from = ([right, ahead]: [number, number, ...unknown[]]) => {
    const a = (deg0 * Math.PI) / 180;
    const near = nearestStreet(net, x0 + right * Math.cos(a) + ahead * Math.sin(a), z0 + right * Math.sin(a) - ahead * Math.cos(a))!;
    return { x: near.x, z: near.z };
  };
  const cars = CARS.map((c, i) => ({ peerId: `roam${i}`, position: from(c), teamColorHex: c[2] }));
  if (q.get("marks") !== "0") setStreetMarkers("kit", MARKS.map((m) => ({ id: m[2], kind: m[2], ...from(m) })));
  const began = performance.now();
  let raf = 0;
  const step = () => {
    const [x, z, deg] = pose((performance.now() - began) / 1000);
    // The car's nose is its +z axis: north is half a turn from it
    const half = (Math.PI - (deg * Math.PI) / 180) / 2;
    feedStreetMap({ x, z }, { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }, kmh, cars, null, null);
    raf = requestAnimationFrame(step);
  };
  step();
  return () => {
    cancelAnimationFrame(raf);
    setStreetMarkers("kit", []);
  };
}

function inLane(net: StreetNetwork, [x, z, deg]: number[]): [number, number, number] {
  const a = (deg * Math.PI) / 180;
  const lane = lanePose(net, nearestStreet(net, x, z)!, Math.sin(a), -Math.cos(a));
  // A little across the lane, as a car on its way to the other one: nothing on the map is square to it then
  return [lane.x, lane.z, (Math.atan2(lane.dirX, -lane.dirZ) * 180) / Math.PI + 6];
}
