/**
 * The list of hosted files "Download all" keeps (desktop/offline-files.ts), headless, against the game's own
 * catalogues with every hosted car and circuit listed:
 *
 *   npx tsx src/lib/desktop/offline-files-test.ts
 *
 *  1. Every listed car's model, sound bank and liveries, every circuit's data and model, and the music are in it, and
 *     only hosted paths of a type the launcher takes (crates/lc-desktop/src/offline.rs)
 *  2. A livery that neither lists its files nor is named in SKIN_FILES fails here: its pictures would be left out. One
 *     on the car's own paint map names its pictures itself, and they are in it
 *  3. What the hosted JSON files name is added, and one that can't be read is reported
 */
import assert from "node:assert/strict";

process.env.NEXT_PUBLIC_HOSTED_CONTENT = "1";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) return;
  failures++;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

/** The launcher's rule for a path (offline.rs `valid_path`) */
const TAKEN = /^\/(cars|tracks|lc26|gt3|music)\/(?!.*(?:^|\/)\.\.?(?:\/|$))[^?#]+\.(bin|glb|gltf|jpg|jpeg|json|ktx2|md|mp3|mp4|ogg|png|wav|webm|webp|woff|woff2|txt)$/i;

async function main(): Promise<void> {
  const { offlineFiles, SKIN_FILES } = await import("./offline-files");
  const { CARS } = await import("@/lib/cars/car-registry");
  const { TRACKS } = await import("@/lib/track-registry");
  const { MUSIC_TRACKS } = await import("@/lib/audio/music-catalog");
  const { trackDataUrl } = await import("@/lib/model-builds");

  // Stand-ins for the hosted JSON files
  const asked: string[] = [];
  const read = async (p: string): Promise<unknown> => {
    asked.push(p);
    if (p === "/cars/bmw-m4-gt3/audio/manifest.json") return null;
    if (p.endsWith("/manifest.json")) return { engine: { ext: [{ file: "ext_1.ogg" }] }, note: "not a file" };
    if (p.endsWith("/dash.json")) return { fonts: [{ file: "/cars/shared/dash-fonts/a.woff2" }], images: { logo: { file: "images/logo.png" } } };
    if (p === trackDataUrl("/tracks/rwanda_official/track_data.json")) return { metadata: { mesh: { url: "/tracks/rwanda_official/rwanda_official.glb", scenery: ["/tracks/rwanda_official/scenery/foliage.glb"] } } };
    if (p === "/tracks/vir/track_data.json") return { metadata: { mesh: { url: "/tracks/vir/vir.glb" } } };
    return { metadata: {} };
  };
  const { files, unreadable } = await offlineFiles(read);
  const has = (p: string) => files.includes(p);

  check("there are cars and circuits to list", CARS.length > 20 && TRACKS.length > 30, `${CARS.length} cars, ${TRACKS.length} circuits`);
  check("each path once", new Set(files).size === files.length);
  const odd = files.filter((f) => !TAKEN.test(f));
  check("only paths the launcher takes", odd.length === 0, odd.slice(0, 5).join(" "));
  check("no mods", !files.some((f) => f.startsWith("/mods/")));

  for (const car of CARS) {
    if (car.modelUrl) check(`${car.id}: its model`, has(car.modelUrl), car.modelUrl);
    check(`${car.id}: its sound bank`, asked.includes(`${car.sound.assetDir}manifest.json`), car.sound.assetDir);
    for (const skin of car.skins ?? []) {
      if (skin.paint) {
        // (plain paint has no pictures)
        const pictures = "picture" in skin.paint ? [skin.paint.picture, skin.paint.finishPicture] : [];
        for (const picture of pictures) if (picture !== undefined) check(`${car.id}/${skin.id}: ${picture}`, has(picture));
        continue;
      }
      if (skin.atlas || skin.procedural || skin.useModelPaint) continue;
      check(`${car.id}/${skin.id}: its livery files are known (skin.files, or SKIN_FILES)`, skin.files !== undefined || SKIN_FILES[car.id] !== undefined);
      for (const file of skin.files ?? []) check(`${car.id}/${skin.id}: ${file}`, has(`/cars/${car.id}/skins/${skin.id}/${file}`) || skin.baseUrl !== undefined);
    }
  }
  check("the Prototypes' models", has("/cars/f12026/model/f12026.glb") && has("/cars/lc25-r2/model/lc25.glb"));
  check("the Prototypes' livery envelopes", has("/cars/f12026/model/f12026-livery-envelope.bin") && has("/cars/lc25-r2/model/lc25-livery-envelope.bin"));
  check("an LC-GT3 livery, its colours and its finish", has("/cars/lc-gt3-r3/liveries/crest.webp") && has("/cars/lc-gt3-r3/liveries/crest_finish.webp"));
  check("an mtr-496r livery", has("/cars/mtr-496r/skins/01_carbon/paint.jpg"));
  for (const track of TRACKS) if (track.dataUrl) check(`${track.id}: its data`, has(trackDataUrl(track.dataUrl)));
  for (const track of MUSIC_TRACKS) check(`music ${track.id}`, has(`/music/${track.id}.mp3`));

  // What the JSON files name
  check("a sound beside its manifest", has("/cars/porsche-911-rsr/audio/ext_1.ogg"));
  check("a dash's font and its image", has("/cars/shared/dash-fonts/a.woff2") && has("/cars/shared/dashes/formula-blue/images/logo.png"));
  check("a circuit's scenery", has("/tracks/rwanda_official/scenery/foliage.glb"));
  check("a circuit's KTX2 model, not its WebP one", files.some((f) => /^\/tracks\/rwanda_official\/rwanda_official\.ktx2\.[0-9a-f]{8}\.glb$/.test(f)) && !has("/tracks/rwanda_official/rwanda_official.glb"));
  check("a venue's shared pair, not the layout's own model", files.some((f) => /^\/tracks\/vir\/vir\.shared\.[0-9a-f]{8}\.glb$/.test(f)) && !files.some((f) => /^\/tracks\/vir\/vir\.(?:ktx2\.)?(?:[0-9a-f]{8}\.)?glb$/.test(f)));
  check("a file that can't be read is reported", unreadable.includes("/cars/bmw-m4-gt3/audio/manifest.json") && unreadable.length === 1, unreadable.join(" "));
  check("and is in the list all the same", has("/cars/bmw-m4-gt3/audio/manifest.json"));

  assert.ok(checks > 500);
  if (failures > 0) {
    console.error(`${failures} of ${checks} checks failed`);
    process.exit(1);
  }
  console.log(`offline files: ${checks} checks passed (${files.length} files)`);
}

void main();
