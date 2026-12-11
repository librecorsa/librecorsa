// A strip of pit pavement next to a road, with a bridge above it. Verify the multiplayer
// pit-surface precheck against the original height-sensitive query, also after worker transfer.
import * as THREE from 'three';
import { createGroundHit, TrackColliderQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import assert from 'node:assert/strict';

function strip(width: number, length: number, x: number, y: number, surface: 'road' | 'pitlane') {
  const geometry = new THREE.PlaneGeometry(width, length, Math.ceil(width), Math.ceil(length));
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(x, y, 0);
  const mesh = new THREE.Mesh(geometry);
  mesh.userData.surface = surface;
  return mesh;
}
const road = strip(16, 100, 0, 0, 'road');
const pit = strip(6, 60, 11, 0, 'pitlane');
const bridge = strip(20, 10, 8, 5, 'road');
const sources = [{ object: road, isRoadCollider: true }, { object: pit }, { object: bridge }];
const hit = createGroundHit();
const pitless = new TrackColliderQuery([{ object: road, isRoadCollider: true }]);
assert.equal(pitless.mayHavePitlaneAt(0, 0), false);
let probes = 0;
for (const splitDenseCells of [false, true]) {
  const original = new TrackColliderQuery(sources, undefined, { splitDenseCells });
  if (splitDenseCells) assert.ok(original.toBuffers().cellSplit.some((cell) => cell >= 0));
  for (const ground of [original, TrackColliderQuery.fromBuffers(structuredClone(original.toBuffers()))]) {
    const onPit = (x: number, z: number, y: number) => ground.query(x, z, y, hit) && hit.surface === 'pitlane';
    assert.equal(onPit(11, 0, 1), true);
    assert.equal(onPit(11, 0, 6), false);
    assert.equal(ground.mayHavePitlaneAt(11, 0), true);
    assert.equal(ground.mayHavePitlaneAt(-4, 0), false);
    for (let x = -10; x <= 20; x += 0.5) {
      for (let z = -52; z <= 52; z += 0.5) {
        for (const y of [-1, 1, 6]) {
          const ref = onPit(x, z, y);
          assert.equal(ground.mayHavePitlaneAt(x, z) && onPit(x, z, y), ref);
          probes++;
        }
      }
    }
  }
}
console.log(probes, 'pit-surface classifications match the full ground query');

if (process.argv.includes('--bench')) {
  // A 24-car field spread down the road, one at the pit box. Move the probes every tick.
  const ground = new TrackColliderQuery(sources);
  const time = (indexed: boolean) => {
    let inPit = 0;
    const before = performance.now();
    for (let tick = 0; tick < 10000; tick++) {
      for (let car = 0; car < 24; car++) {
        const x = car === 0 ? 11 : (car % 9) - 4;
        const z = ((tick * 0.3 + car * 4) % 100) - 50;
        if ((!indexed || ground.mayHavePitlaneAt(x, z)) && ground.query(x, z, 1, hit) && hit.surface === 'pitlane') inPit++;
      }
    }
    return { ms: performance.now() - before, inPit };
  };
  const full: number[] = [];
  const indexed: number[] = [];
  for (let n = 0; n < 8; n++) {
    const first = time(n % 2 === 0);
    const second = time(n % 2 !== 0);
    assert.equal(first.inPit, second.inPit);
    if (n < 2) continue;
    indexed.push(n % 2 === 0 ? first.ms : second.ms);
    full.push(n % 2 === 0 ? second.ms : first.ms);
  }
  const median = (a: number[]) => {
    a.sort((x, y) => x - y);
    return (a[2] + a[3]) / 2;
  };
  console.log('240000 probes on the fixture, median ms:', { full: median(full), indexed: median(indexed) });
}
