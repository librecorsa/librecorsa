import * as THREE from "three";

/**
 * Ground whose colour was lost in conversion, put back when the circuit is loaded.
 *
 * Spielberg's and the Sachsenring's grass is a pale or grey base picture that the original shader multiplies by green grass detail pictures, a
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

// Korea's grass and earth are pale pictures (straw and sand) that the original shader multiplies by grass detail
// pictures, a step the converter left out because the pictures are coloured: the ground drew cream, near white in the
// sun. Each colour here is the converter's own rule applied to the mod's material: the detail pictures' means weighted
// by the mask, times the shader's strength (1.2 on the grass, 0.9 on the earth), times the base picture's mean. Earth
// stays earth and grass stays grass; the green grass pictures, which did not glare, are left alone.
const KOREA: Readonly<Record<string, GroundTint>> = {
  GRASS_MD_01: { was: [1, 1, 1], now: [0.348, 0.357, 0.144] },
  GRASS_MD_TER_01: { was: [1, 1, 1], now: [0.451, 0.436, 0.192] },
  GRASS_MD_TER_02: { was: [1, 1, 1], now: [0.438, 0.425, 0.184] },
  GRASS_MD_TER_04: { was: [1, 1, 1], now: [0.473, 0.452, 0.202] },
  MD_TERRAIN_TIERRA_2: { was: [1, 1, 1], now: [0.366, 0.292, 0.149] },
  MD_TERRAIN_TIERRA_3: { was: [1, 1, 1], now: [0.321, 0.283, 0.154] },
  MD_TERRAIN_TIERRA_4: { was: [1, 1, 1], now: [0.345, 0.32, 0.18] },
  MD_TERRAIN_TIERRA_5: { was: [1, 1, 1], now: [0.365, 0.325, 0.174] },
  GVRL_TERRAIN_TIERRA_6: { was: [1, 1, 1], now: [0.353, 0.303, 0.169] },
  SAND_CAMINO_TIERRA: { was: [1, 1, 1], now: [0.336, 0.283, 0.132] },
  MD_PISO_ARBOLES_01: { was: [1, 1, 1], now: [0.311, 0.298, 0.143] },
  MD_PISO_ARBOLES_02: { was: [1, 1, 1], now: [0.312, 0.301, 0.145] },
  MD_PISO_ARBOLES_02_A: { was: [1, 1, 1], now: [0.312, 0.301, 0.145] },
  MD_PISO_ARBOLES_02_B: { was: [1, 1, 1], now: [0.365, 0.325, 0.174] },
};

/** By circuit id: a venue's layouts share its materials */
const BY_CIRCUIT: Readonly<Record<string, Readonly<Record<string, GroundTint>>>> = {
  spielberg: SPIELBERG,
  spielberg_south: SPIELBERG,
  spielberg_inner: SPIELBERG,
  sachsenring: SACHSENRING,
  sachsenring_short: SACHSENRING,
  korea: KOREA,
  korea_national: KOREA,
  korea_short: KOREA,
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
