/**
 * Circuits whose road is prepared ahead of time. A converted circuit's drawn road is laid onto its colliders
 * (render/fit-visual-road.ts) and the gaps along its edges are filled (render/seam-fill.ts) each time it loads, which
 * takes a phone seconds. scripts/tracks/bake-road.ts does both once and writes what they changed to a small file next to
 * the circuit's model: `/tracks/<id>/<id>.road.<build>.glb`, `<build>` being the first 8 hex digits of its sha256. The
 * game (render/road-bake.ts) puts that in place instead.
 *
 * The circuit's own files don't change, and one road file fits all of a layout's models (WebP, KTX2, 4K, a venue's
 * pair), which share their geometry. A road file is only used on the geometry it was made from. Without it, or with
 * another geometry, the game does the work itself, with the same result.
 *
 * Bake a circuit again when its model, its track data, its colliders or the two steps change
 * (scripts/verify/verify-road-bakes.ts compares). Upload a file before deploying code that names it. The Nordschleife's
 * road is built this way in its own model; RISE Motordrome and the free-roam map don't need it.
 *
 * Keyed by circuit id.
 */
export const ROAD_BAKES: Readonly<Record<string, string>> = {
  barbagallo: "5cbddbc2",
  bathurst: "849c966e",
  borgloh: "8fc7f72d",
  bridgehampton: "8ae4bbb7",
  chang: "524b975d",
  daytona: "ae88c100",
  daytona_oval: "4679a6e3",
  dunsfold: "b3ed1f4d",
  goodwood: "3b57c74a",
  grobnik: "2761e358",
  hokkaido: "9495ad23",
  hokkaido_east: "57c06d9b",
  hokkaido_west: "590a1c77",
  istanbul_park: "8c1a9d5c",
  korea: "cf449f00",
  korea_national: "10009852",
  korea_short: "b64efd19",
  las_vegas: "40a68ff4",
  le_mans_82: "9c8d20db",
  lusail: "b2c638c6",
  monaco: "0d21c43b",
  norisring: "8bb3ab6d",
  okayama: "e93f0fcb",
  okayama_drift: "a7bed420",
  okayama_piper: "3f600801",
  oschersleben: "5058e87c",
  qiddiya: "39d39f40",
  riverside: "e581f92e",
  riverside_nascar: "9b2619c1",
  riverside_short: "164496b0",
  road_america: "7afee7cf",
  road_america_moto: "0f517e92",
  sachsenring: "9a4cbb28",
  sachsenring_short: "397234ed",
  sebring: "ee1922da",
  speedvegas: "7d53b904",
  speedvegas_kart: "8c106baf",
  spielberg: "b6c04d1f",
  spielberg_inner: "41d2ad5b",
  spielberg_south: "8b10c070",
  valencia: "0da9f6a0",
  vir: "de182c76",
  vir_grand_east: "097be9ea",
  vir_grand_west: "687456e5",
  vir_north: "06030655",
  vir_patriot: "76042c0c",
  vir_patriot_reverse: "bc166419",
  vir_south: "6c448011",
  watkins_glen: "01a10cc2",
  watkins_glen_short: "4a9a255c",
  willow_springs: "b7dc3062",
};

/** The circuit's prepared road (relative to the base path), if it has one */
export function roadBakeUrl(trackId: string | undefined): string | undefined {
  const build = trackId && Object.hasOwn(ROAD_BAKES, trackId) ? ROAD_BAKES[trackId] : undefined;
  return build ? `/tracks/${trackId}/${trackId}.road.${build}.glb` : undefined;
}
