import * as THREE from "three";

/**
 * Ground whose colour was lost in conversion, put back when the circuit is loaded.
 *
 * Both circuits' grass is a pale or grey base picture that the original shader multiplies by green grass detail pictures, a
 * step the converter left out. Spielberg's base has alpha 0, which the converter's resize read as black, so it took it
 * for no pale carrier at all: its verges and hills drew near-white. The Sachsenring's infields and hills are grey
 * aerial photographs, too dark for the converter to take for a carrier: they drew grey. A material is coloured only
 * while it still has the colour of that file, so a circuit file rebuilt with its own colour is left as it is.
 */
interface GroundTint {
  /** The base colour (linear) the faulty file carries */
  was: readonly [number, number, number];
  /** The base colour to draw it with (linear, multiplies the base picture) */
  now: readonly [number, number, number];
}

// Mown grass, about the middle of the other circuits' grass; the dry grass and banks a little yellower
const LAWN: GroundTint = { was: [1, 1, 1], now: [0.139, 0.198, 0.059] };
const DRY: GroundTint = { was: [0.3234, 0.3268, 0.2284], now: [0.185, 0.21, 0.084] };

const SPIELBERG: Readonly<Record<string, GroundTint>> = {
  grass_01: LAWN,
  grass_05: LAWN,
  grass_06: LAWN,
  earth_01: LAWN,
  "Material #18105": LAWN,
  "Material #16275": LAWN,
  deadgrass: DRY,
  earth_02: DRY,
  earthbank_01: DRY,
  edgestrip_02: DRY,
  landscapenear2: DRY,
  tar_edge_02: DRY,
};

// Each brought to the same mown grass, from what its own picture averages (grey photographs need more than white ones).
// "Grass" is the straw-pale verge; grassmap05 was tinted already, to a paler olive than the rest.
const SACHSENRING: Readonly<Record<string, GroundTint>> = {
  grassmap01: { was: [1, 1, 1], now: [0.343, 0.487, 0.144] },
  grassmap02: { was: [1, 1, 1], now: [0.312, 0.442, 0.13] },
  grassmap03: { was: [1, 1, 1], now: [0.323, 0.458, 0.135] },
  grassmap04: { was: [1, 1, 1], now: [0.316, 0.439, 0.131] },
  grassmap05: { was: [0.355, 0.384, 0.228], now: [0.226, 0.32, 0.094] },
  grassmap06: { was: [1, 1, 1], now: [0.42, 0.623, 0.216] },
  Grass: { was: [0.471, 0.479, 0.307], now: [0.14, 0.207, 0.066] },
};

/** By circuit id: a venue's layouts share its materials */
const BY_CIRCUIT: Readonly<Record<string, Readonly<Record<string, GroundTint>>>> = {
  spielberg: SPIELBERG,
  spielberg_south: SPIELBERG,
  spielberg_inner: SPIELBERG,
  sachsenring: SACHSENRING,
  sachsenring_short: SACHSENRING,
};

/** Colours a loaded circuit's ground materials; returns how many it changed */
export function tintGround(root: THREE.Object3D, circuitId: string): number {
  const tints = BY_CIRCUIT[circuitId];
  if (!tints) return 0;
  let changed = 0;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const tint = tints[mat.name];
      const color = (mat as THREE.MeshStandardMaterial).color;
      if (!tint || !color) continue;
      const [r, g, b] = tint.was;
      if (Math.abs(color.r - r) > 0.005 || Math.abs(color.g - g) > 0.005 || Math.abs(color.b - b) > 0.005) continue;
      color.setRGB(...tint.now);
      changed++;
    }
  });
  return changed;
}
