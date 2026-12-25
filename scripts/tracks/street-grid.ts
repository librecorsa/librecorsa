/**
 * Where the cars start on a free-roam map: one behind another in the right-hand lane of the street the loop starts on,
 * the first of them shortly before the junction ahead. A circuit's grid would stand half of them in the lane of the
 * oncoming traffic, and the others against the parked cars.
 *
 *   npx tsx scripts/tracks/street-grid.ts public/tracks/<id>
 *
 * After streets_from_xodr.py. Writes `spawnGrid` into the map's track_data.json.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lanePose, nearestStreet, parseStreets, streetPlaceAt } from "../../src/lib/streets";

/** From one car to the next (m), and from the first and the last to the ends of the street */
const SPACING_M = 9;
const FROM_END_M = 14;
const MOST = 20;

const file = join(process.argv[2], "track_data.json");
const track = JSON.parse(readFileSync(file, "utf8"));
const net = parseStreets(track.streets);
const samples: { s: number; p: number[]; r: number[]; t: number[] }[] = track.samples;

const [line] = samples;
const near = nearestStreet(net, line.p[0], line.p[2])!;
const street = net.streets[near.street];
const ahead = near.dirX * line.t[0] + near.dirZ * line.t[2] >= 0 ? 1 : -1;
const room = Math.floor((street.lengthM - 2 * FROM_END_M) / SPACING_M) + 1;
const front = ahead > 0 ? street.lengthM - FROM_END_M : FROM_END_M;
const round = (v: number, digits: number) => Number(v.toFixed(digits));

const lap = samples[samples.length - 1].s + (samples[1].s - samples[0].s);
track.spawnGrid = Array.from({ length: Math.min(room, MOST) }, (_, i) => {
  const place = streetPlaceAt(street, front - ahead * i * SPACING_M);
  const pose = lanePose(net, place, ahead * place.dirX, ahead * place.dirZ);
  // The same place as the loop has it: how far along, and how far to its right
  const at = samples.reduce((a, b) => (Math.hypot(b.p[0] - pose.x, b.p[2] - pose.z) < Math.hypot(a.p[0] - pose.x, a.p[2] - pose.z) ? b : a));
  const [dx, dz] = [pose.x - at.p[0], pose.z - at.p[2]];
  const flat = Math.hypot(at.t[0], at.t[2]);
  const along = (dx * at.t[0] + dz * at.t[2]) / flat;
  return {
    slot: i + 1,
    s: round((at.s + along + lap) % lap, 2),
    lateral: round((dx * -at.t[2] + dz * at.t[0]) / flat, 2),
    position: [round(pose.x, 3), round(pose.y, 3), round(pose.z, 3)],
    yawRad: round(Math.atan2(pose.dirX, pose.dirZ), 4),
    forward: [round(pose.dirX, 5), round(at.t[1], 5), round(pose.dirZ, 5)],
  };
});
writeFileSync(file, JSON.stringify(track));
console.log(`${file}: ${track.spawnGrid.length} places on street ${street.id} (${street.lengthM.toFixed(0)} m), the first at ${track.spawnGrid[0].position}`);
