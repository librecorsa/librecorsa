import * as THREE from "three";
import { getActiveTrackSource } from "@/lib/track-data";

/** A barrier's length, and the room left between two (m) */
const LENGTH_M = 2;
const PITCH_M = 2.06;
/** Half a barrier's depth at its foot (m): its face stands on the map's edge, where the wall is */
const HALF_DEPTH_M = 0.3;
/** How far each row runs on past the kerbs (m) */
const PAST_KERB_M = 2.5;
const RED = new THREE.Color(0xa81f16);
const WHITE = new THREE.Color(0xd9d9d4);

/** A water-filled road barrier's section, from its foot (y 0) up, and extruded along its length */
function barrierGeometry(): THREE.BufferGeometry {
  const half: [number, number][] = [
    [HALF_DEPTH_M, 0],
    [HALF_DEPTH_M, 0.16],
    [0.15, 0.36],
    [0.1, 0.86],
    [0.075, 0.9],
  ];
  const section = new THREE.Shape([...half, ...half.map(([x, y]): [number, number] => [-x, y]).reverse()].map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(section, { depth: LENGTH_M, bevelEnabled: false });
  g.translate(0, 0, -LENGTH_M / 2);
  return g;
}

/**
 * Where a free-roam map ends across a street: a row of red and white road barriers, kerb to kerb and a little past, on
 * the line of the map's invisible edge (`streets.closed`, scripts/tracks/city_walls.py). Null on a map with none.
 */
export function buildRoadClosures(): THREE.InstancedMesh | null {
  const closed = getActiveTrackSource().raw.streets?.closed;
  if (!closed?.length) return null;
  const rows = closed.map((c) => ({ c, n: Math.max(1, Math.round((c[5] + PAST_KERB_M * 2) / PITCH_M)) }));
  const mesh = new THREE.InstancedMesh(
    barrierGeometry(),
    new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0 }),
    rows.reduce((sum, r) => sum + r.n, 0)
  );
  const m = new THREE.Matrix4();
  let at = 0;
  for (const { c, n } of rows) {
    const [x, y, z, outX, outZ] = c;
    m.makeRotationY(Math.atan2(-outZ, outX));
    for (let i = 0; i < n; i++) {
      const along = (i - (n - 1) / 2) * PITCH_M;
      m.setPosition(x + outX * HALF_DEPTH_M - outZ * along, y - 0.04, z + outZ * HALF_DEPTH_M + outX * along);
      mesh.setMatrixAt(at, m);
      mesh.setColorAt(at++, i % 2 ? WHITE : RED);
    }
  }
  mesh.name = "Road_Closures";
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}
