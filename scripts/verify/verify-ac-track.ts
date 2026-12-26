/**
 * The Assetto Corsa circuit importer (scripts/mods/importers/ac-track.ts) and the entry it reads from a mod with no
 * hand-written one (scripts/tracks/ac_mod_entry.py, through `port_ac_track.py --entry-only`): made-up mods for
 * ui_track.json, layouts, models, surfaces, licences and overrides; then, for the mods this machine has
 * (scripts/tracks/sources.local.json), the entry read from each against its hand-written AC_TRACKS entry. The parts
 * that run Python are skipped without uv, the real mods' part without sources.local.json. Nothing is built here: an
 * import of a real mod takes minutes (docs/importing-mods.md).
 *
 *   npx tsx scripts/verify/verify-ac-track.ts
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kunosLicence, licenceNotice, trackLicence, type AutoEntry } from "../mods/importers/ac-track";
import { PERSONAL_USE_NOTE } from "../mods/lib/licences";
import { REPO_ROOT } from "../mods/lib/toolchain";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failed++;
}
const skip = (name: string, why: string) => console.log(`SKIP  ${name.padEnd(84)} ${why}`);

/** The entry as port_ac_track.py writes it, with the porter's keys the checks read */
type Entry = AutoEntry & {
  country: string;
  city: string;
  pitboxes: number;
  baseAltitudeM: number;
  type?: string;
  pointToPoint?: boolean;
  markersKn5?: string;
  laneMinWidthM?: number;
  kn5_files: string[] | null;
  models_ini?: string | null;
  physicsNodeOverrides?: [string, string][];
  physicsOverridesFirst?: boolean;
  kn5Placements?: { file: string; position: number[]; rotation: number[] }[];
  modelledKerbs?: boolean;
  _auto: AutoEntry["_auto"] & { facts: { key: string; value: unknown; from: string }[]; models: string[]; placed?: string[] };
};

const tmp = mkdtempSync(join(tmpdir(), "ac-track-"));
const write = (path: string, data: string | Uint8Array) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, data);
};

// --- The entry read from made-up mods (Python) ---
const uv = spawnSync("uv", ["--version"], { encoding: "utf8" });
const hasUv = !uv.error && uv.status === 0;

/** Runs port_ac_track.py <id> --entry-only on a mod folder: the entry, or the porter's message when it refuses */
function entryOf(id: string, args: string[]): { entry?: Entry; error: string } {
  const out = join(tmp, `${id}-${Math.random().toString(36).slice(2)}.json`);
  const r = spawnSync(
    "uv",
    ["run", "--python", "3.14", "--no-project", "--with-requirements", "scripts/tracks/requirements.txt", "python", "-P", "scripts/tracks/port_ac_track.py", id, ...args, "--entry-only", out],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  if (r.status !== 0 || !existsSync(out)) return { error: `${r.stderr ?? ""}${r.stdout ?? ""}`.trim() };
  return { entry: JSON.parse(readFileSync(out, "utf8")) as Entry, error: "" };
}
const guessed = (e: Entry, key: string) => e._auto.facts.some((f) => f.key === key && f.from.startsWith("guessed"));
const override = (e: Entry, key: string) => e.physicsNodeOverrides?.find(([rx]) => rx.includes(key))?.[1];

if (!hasUv) {
  skip("the entry read from a mod", "no uv on this machine (docs/PORTING-TRACKS.md)");
} else {
  // A street circuit with one layout, a ui_track.json as mods write them, its own surface keys and a readme's terms
  const ring = join(tmp, "testring");
  write(join(ring, "testring.kn5"), "sc6969");
  write(join(ring, "other.kn5"), "sc6969");
  write(join(ring, "ai", "fast_lane.ai"), "lane");
  write(
    join(ring, "data", "surfaces.ini"),
    `2.0
[SURFACE_0]
KEY=ROAD
FRICTION=0.99
IS_VALID_TRACK=1
[SURFACE_1]
KEY=SHLDR
FRICTION=0.94 ; paved shoulder
IS_VALID_TRACK=1
[SURFACE_2]
KEY=OFFTRACK
FRICTION=0.97
IS_VALID_TRACK=0
[SURFACE_3]
KEY=CARPET
FRICTION=0.72
IS_VALID_TRACK=1
WAV=extraturf.wav
[SURFACE_4]
KEY=PEN-GRS
FRICTION=0.6
IS_VALID_TRACK=0
WAV=grass.wav
[SURFACE_5]
KEY=BOX
FRICTION=0.95
IS_PITLANE=1
[SURFACE_6]
KEY=CORDOLO
FRICTION=0.95
IS_VALID_TRACK=1
`,
  );
  write(
    join(ring, "ui", "ui_track.json"),
    `﻿{
	"name": "Test Ring",
	"description": "Test Ring",
	"tags" : ["circuit", "Street", "USA"],
	"country": "U.S.A.",
	"city": "Springfield",
	"length": "3.210 m",
	"pitboxes": "18",
	"run": "clockwise",
	"author": "J. Doe",
	"version": "v2.1",
	"url": "https://example.org/ring",
}`,
  );
  write(join(ring, "readme.txt"), "Test Ring v2.1\r\n\r\nPlease do not upload this track anywhere without my permission.\r\n");

  const { entry: r, error: rErr } = entryOf("autotest_ring", ["--src", ring]);
  check("a mod with one layout: its entry is read", !!r, rErr.slice(-300));
  if (r) {
    check("ui_track.json (a byte-order mark, a trailing comma): name, city, pitboxes", r.name === "Test Ring" && r.city === "Springfield" && r.pitboxes === 18);
    check("its country as the game's region filter knows it", r.country === "United States", r.country);
    check("its length, in metres, from \"3.210 m\"", r._auto.uiLengthM === 3210, String(r._auto.uiLengthM));
    check("tagged street: a street circuit", r.type === "street");
    check("no models INI: the folder's own model, as Assetto Corsa loads it", JSON.stringify(r.kn5_files) === '["testring.kn5"]', JSON.stringify(r.kn5_files));
    check("the layout name and the altitude are guessed, and say so", r.layout === "Full circuit" && guessed(r, "layout") && r.baseAltitudeM === 0 && guessed(r, "baseAltitudeM"));
    check("its own surface keys: a paved shoulder is road, OFFTRACK run-off", override(r, "SHLDR") === "road" && override(r, "OFFTRACK") === "runoff");
    check("... grass by its sound, a pit box by its flag", override(r, "PEN") === "grass" && override(r, "BOX") === "pit");
    check("... CARPET, a kerb by the shared names, is run-off by its own values, read first", override(r, "CARPET") === "runoff" && r.physicsOverridesFirst === true);
    check("... CORDOLO in surfaces.ini is read as kerb", override(r, "CORDOLO") === "kerb");
    check("ROAD, which the shared names know, gets no override", override(r, "ROAD") === undefined);
    check("modded tracks keep the mod's own kerb shapes by default", r.modelledKerbs === true && guessed(r, "modelledKerbs"), String(r.modelledKerbs));
    check("the credit: its author, version and link", r.credit.author === "J. Doe" && r._auto.version === "v2.1" && r.credit.url === "https://example.org/ring");
    check("the entry's credit: unknown, personal use only, until the mod tool reads its licence", r.credit.license === "unknown" && r.credit.note === PERSONAL_USE_NOTE);
    const lic = trackLicence(ring, "", undefined);
    check("…which reads its readme's terms: personal use only", lic.personal && lic.reading.problems.some((p) => /do not upload/i.test(p)), lic.reading.problems.join("; "));
  }

  // Overrides merged over it: a licence the modder names is their record of the author's permission
  const overrides = join(tmp, "ring-overrides.json");
  write(overrides, JSON.stringify({ baseAltitudeM: 120, layout: "Grand Prix", modelledKerbs: false, credit: { license: "Used with permission" } }));
  const { entry: ro } = entryOf("autotest_ring", ["--src", ring, "--settings", overrides]);
  check("--settings: merged over the entry, the credit key by key", ro?.baseAltitudeM === 120 && ro.layout === "Grand Prix" && ro.modelledKerbs === false && ro.credit.author === "J. Doe" && ro.credit.license === "Used with permission");
  check("... a licence in the settings lifts the personal-use note", !!ro && !trackLicence(ring, "", ro.credit).personal && trackLicence(ring, "", ro.credit).fromSettings);

  // Several layouts, models INI files, an open licence
  const park = join(tmp, "testpark");
  for (const f of ["testpark.kn5", "park_gp.kn5", "heli.kn5", "balloon.kn5"]) write(join(park, f), "sc6969");
  write(join(park, "gp", "ai", "fast_lane.ai"), "lane");
  write(join(park, "short", "ai", "fast_lane.ai"), "lane");
  write(join(park, "nolane", "data", "surfaces.ini"), "");
  write(
    join(park, "models_gp.ini"),
    "[MODEL_0]\nFILE=testpark.kn5\nPOSITION=0,0,0\nROTATION=0,0,0\n\n[MODEL_1]\nFILE=park_gp.kn5\n\n[MODEL_2]\nFILE=heli.kn5\nPOSITION=10,50,0\nROTATION=0,0,0\n\n" +
      "[MODEL_3]\nFILE=missing.kn5\n\n[DYNAMIC_OBJECT_0]\nFILE=balloon.kn5\nPOS_MODE=RANDOM\n",
  );
  write(join(park, "models_short.ini"), "[MODEL_0]\nFILE=testpark.kn5\n");
  write(join(park, "ui", "gp", "ui_track.json"), JSON.stringify({ name: "Test Park Grand Prix", country: "UK", city: "Somewhere", pitboxes: "30", length: "4.2km", tags: ["circuit"] }));
  write(join(park, "ui", "short", "ui_track.json"), JSON.stringify({ name: "Test Park Short Course", country: "UK", city: "Somewhere", pitboxes: "20", length: "1850" }));
  write(join(park, "LICENSE.txt"), "Test Park, made by A. Modder.\nThis track is licensed under CC BY-SA 4.0.\n");

  const several = entryOf("autotest_park", ["--src", park]);
  check("several layouts and none chosen: refused, with the layouts listed", !several.entry && /gp/.test(several.error) && /short/.test(several.error) && /Test Park Short Course/.test(several.error) && !/nolane/.test(several.error), several.error.split("\n").slice(-4).join(" | "));
  const { entry: gp, error: gpErr } = entryOf("autotest_park", ["--src", park, "--layout", "gp"]);
  check("--layout by folder: the words every layout's name starts with are the circuit's name", gp?.name === "Test Park" && gp.layout === "Grand Prix" && gp.layout_dir === "gp", gpErr.slice(-200));
  check("its models: the INI's, without a model it places elsewhere, a moving object or a missing file", JSON.stringify(gp?.kn5_files) === '["testpark.kn5","park_gp.kn5"]', JSON.stringify(gp?.kn5_files));
  check("... and says which it left out, and the one it places", !!gp && ["balloon.kn5", "missing.kn5"].every((f) => gp._auto.models.some((n) => n.startsWith(f))) && JSON.stringify(gp.kn5Placements) === '[{"file":"heli.kn5","position":[10,50,0],"rotation":[0,0,0]}]' && gp._auto.placed?.[0] === "heli.kn5: placed by models_gp.ini", JSON.stringify([gp?._auto.models, gp?._auto.placed]));
  check("its length from \"4.2km\", its country from \"UK\"", gp?._auto.uiLengthM === 4200 && gp.country === "United Kingdom");
  const gpLic = trackLicence(park, "gp", undefined);
  check("an open licence in the mod: shared under it, no personal-use note", !!gp && gpLic.license === "CC BY-SA 4.0" && !gpLic.personal && !gpLic.note, gpLic.license);
  check("... and an author from the licence file, guessed", gp?.credit.author === "A. Modder" && guessed(gp, "credit.author"), gp?.credit.author ?? "");
  const { entry: short } = entryOf("autotest_park", ["--src", park, "--layout", "Test Park Short Course"]);
  check("--layout by its name in the game", short?.layout_dir === "short" && short.layout === "Short Course" && short.pitboxes === 20);
  const missing = entryOf("autotest_park", ["--src", park, "--layout", "reverse"]);
  check("a layout the mod hasn't got: refused, with the layouts listed", !missing.entry && /no layout "reverse"/.test(missing.error));

  // A models INI naming files outside the mod (an absolute path, '..', a link out of it): never read
  const outside = join(tmp, "outside.kn5");
  write(outside, "sc6969");
  const trav = join(tmp, "testtrav");
  for (const f of ["testtrav.kn5", join("sub", "ok.kn5"), join("extension", "heli.kn5")]) write(join(trav, f), "sc6969");
  write(join(trav, "ai", "fast_lane.ai"), "lane");
  symlinkSync(outside, join(trav, "linked.kn5"));
  const named = ["../outside.kn5", outside, "sub/../../outside.kn5", "linked.kn5", "testtrav.kn5", "./extension/heli.kn5", ".\\sub\\ok.kn5"];
  write(join(trav, "models.ini"), named.map((f, i) => `[MODEL_${i}]\nFILE=${f}\n`).join("\n"));
  const { entry: tr, error: trErr } = entryOf("autotest_trav", ["--src", trav]);
  check("a models INI's files outside the track folder are left out, and said", JSON.stringify(tr?.kn5_files) === '["testtrav.kn5","sub/ok.kn5"]' && named.slice(0, 4).every((f) => tr?._auto.models.includes(`${f}: outside the track folder, left out`)), JSON.stringify(tr?.kn5_files) + trErr.slice(-200));
  check("... and ./extension/ is animated extension content, however it is written", !!tr?._auto.models.some((n) => /^extension\/heli\.kn5: animated/.test(n)));
  const porter = spawnSync(
    "uv",
    ["run", "--python", "3.14", "--no-project", "--with-requirements", "scripts/tracks/requirements.txt", "python", "-P", "-c",
      "import json, sys; sys.path.insert(0, 'scripts/tracks'); import port_ac_track as p; print(json.dumps(p.get_kn5_list({'base_dir': sys.argv[1], 'models_ini': 'models.ini'})))", trav],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  check("a hand-written entry's models INI: the folder's own models alone", porter.stdout.trim().split("\n").at(-1) === '["testtrav.kn5", "extension/heli.kn5", "sub/ok.kn5"]', porter.stdout.trim().split("\n").at(-1) ?? porter.stderr.slice(-200));

  // --settings overrides and port_ac_track.py sinks: reject '..', absolute and symlinked paths outside the track folder
  const outsideIni = join(tmp, "outside.ini");
  const outsideTex = join(tmp, "outside.png");
  const outsideDir = join(tmp, "outside_skin");
  write(outsideIni, "[DYNAMIC_OBJECT_0]\nFILE=testtrav.kn5\n");
  write(outsideTex, "png");
  write(join(outsideDir, "a.dds"), "dds");
  symlinkSync(outsideIni, join(trav, "linked.ini"));
  symlinkSync(outsideTex, join(trav, "linked.png"));
  symlinkSync(outsideDir, join(trav, "linked_skin"));
  write(
    join(trav, "drift_trav.ini"),
    [
      "[DYNAMIC_OBJECT_0]\nFILE=../outside.kn5\n",
      `[DYNAMIC_OBJECT_1]\nFILE=${outside}\n`,
      "[DYNAMIC_OBJECT_2]\nFILE=linked.kn5\n",
      "[DYNAMIC_OBJECT_3]\nFILE=sub/ok.kn5\n",
    ].join("\n"),
  );

  // Batch --settings containment checks in one Python process for speed
  const settingsCheckScript = `
import json, os, sys, tempfile
sys.path.insert(0, 'scripts/tracks')
import ac_mod_entry as e
import port_ac_track as p

trav, outside_kn5, outside_ini, outside_tex, outside_dir = sys.argv[1:6]
failures = []

def run_settings(label, payload, expect_ok):
    fd, sp = tempfile.mkstemp(suffix='.json')
    os.close(fd)
    try:
        with open(sp, 'w', encoding='utf-8') as f:
            json.dump(payload, f)
        try:
            e.auto_entry('autotest_trav', trav, None, sp, p.classify_physics_node)
            if not expect_ok:
                failures.append(f'settings {label}: expected rejection, got ok')
        except e.EntryError:
            if expect_ok:
                failures.append(f'settings {label}: expected ok, got EntryError')
    finally:
        os.remove(sp)

bad_kn5 = ['../outside.kn5', outside_kn5, 'linked.kn5']
bad_ini = ['../outside.ini', outside_ini, 'linked.ini']
bad_tex = ['../outside.png', outside_tex, 'linked.png']
bad_dir = ['../outside_skin', outside_dir, 'linked_skin']

for v in bad_ini:
    run_settings(f'models_ini={v}', {'models_ini': v}, False)
    run_settings(f'driftingObjects={v}', {'driftingObjects': v}, False)
for v in bad_kn5:
    run_settings(f'extraModels={v}', {'extraModels': [{'kn5': v, 'nodes': '.*'}]}, False)
    run_settings(f'markersKn5={v}', {'markersKn5': v}, False)
    run_settings(f'kn5_files={v}', {'kn5_files': [v]}, False)
    run_settings(f'kn5Placements={v}', {'kn5Placements': [{'file': v, 'position': [0, 0, 0], 'rotation': [0, 0, 0]}]}, False)
for v in bad_tex:
    run_settings(f'emissiveMap={v}', {'nightEmissiveMaterials': [{'match': '.*', 'emissiveMap': v}]}, False)
for v in bad_dir:
    run_settings(f'skinDir={v}', {'skinDir': v}, False)
    run_settings(f'layout_dir={v}', {'layout_dir': v}, False)

# Valid relative paths, empty layout_dir, and emissiveMap keywords remain accepted
run_settings('valid_overrides', {
    'layout_dir': '',
    'models_ini': 'models.ini',
    'kn5_files': ['testtrav.kn5', 'sub/ok.kn5'],
    'extraModels': [{'kn5': 'sub/ok.kn5', 'nodes': '.*'}],
    'driftingObjects': 'drift_trav.ini',
    'markersKn5': 'testtrav.kn5',
    'nightEmissiveMaterials': [
        {'match': 'a', 'emissiveMap': None},
        {'match': 'b', 'emissiveMap': False},
        {'match': 'c', 'emissiveMap': ''},
        {'match': 'd', 'emissiveMap': 'diffuse'},
        {'match': 'e', 'emissiveMap': 'txEmissive'},
        {'match': 'f', 'emissiveMap': 'sub/em.dds'},
    ],
}, True)

# Direct port_ac_track.py sink checks
def expect_reject(label, fn):
    try:
        fn()
        failures.append(f'sink {label}: expected EntryError')
    except e.EntryError:
        pass

for v in bad_ini:
    expect_reject(f'get_kn5_list(models_ini={v})', lambda v=v: p.get_kn5_list({'base_dir': trav, 'models_ini': v}))
    expect_reject(f'get_kn5_transforms(models_ini={v})', lambda v=v: p.get_kn5_transforms({'base_dir': trav, 'models_ini': v}))
    expect_reject(f'drifting_object_items(ini={v})', lambda v=v: p.drifting_object_items({'base_dir': trav, 'driftingObjects': v}, {}, [], {}))
for v in bad_kn5:
    expect_reject(f'get_kn5_list(kn5_files={v})', lambda v=v: p.get_kn5_list({'base_dir': trav, 'kn5_files': [v]}))
    expect_reject(f'extra_model_items({v})', lambda v=v: p.extra_model_items({'base_dir': trav, 'extraModels': [{'kn5': v, 'nodes': '.*'}]}, {}, [], {}))
    expect_reject(f'p2p_loop(markersKn5={v})', lambda v=v: p.p2p_loop({'markersKn5': v}, trav, None, None, None, None, None, None))

# drifting_object_items skips '../', absolute, and symlinked DYNAMIC_OBJECT_n FILE= entries
seen_drift = []
orig_read = p.read_kn5_full
def fake_read(path):
    seen_drift.append(os.path.relpath(path, trav).replace('\\\\', '/'))
    return {}, [], []
p.read_kn5_full = fake_read
try:
    p.drifting_object_items({'base_dir': trav, 'driftingObjects': 'drift_trav.ini'}, {}, [], {})
finally:
    p.read_kn5_full = orig_read
if seen_drift != ['sub/ok.kn5']:
    failures.append(f'drifting_object_items read {seen_drift}, expected [sub/ok.kn5]')

# write_ac_glb rejects escaping emissiveMap but preserves keywords and existing tex_pool keys
import numpy as np
tri_item = {
    'name': 'm', 'pos': np.zeros((3, 3), np.float32), 'nrm': np.tile([0, 1, 0], (3, 1)).astype(np.float32),
    'uv': np.zeros((3, 2), np.float32), 'idx': np.array([0, 1, 2], np.uint32),
    'mat': 0, 'transparent': False, 'physics': None, 'matName': 'sign',
}
mat = {'name': 'sign', 'shader': 'ksPerPixel', 'blend': 0, 'alpha_tested': False, 'maps': {'txDiffuse': 'diff.png'}, 'props': {}}
for v in bad_tex:
    expect_reject(f'write_ac_glb(emissiveMap={v})', lambda v=v: p.write_ac_glb(
        [tri_item], {}, [mat], {}, 1.0, np.zeros(3), [], os.path.join(trav, 'out.glb'),
        cfg={'base_dir': trav, 'nightEmissiveMaterials': [{'match': 'sign', 'emissiveMap': v}]},
    ))

# tex_pool key matching emissiveMap is preserved without filesystem lookup
from PIL import Image
import io
buf = io.BytesIO()
Image.new('RGBA', (4, 4), (255, 255, 255, 255)).save(buf, 'PNG')
png_bytes = buf.getvalue()
glb_out = os.path.join(trav, 'ok_emissive.glb')
for emap in (None, False, '', 'diffuse', 'txEmissive', 'in_pool.png'):
    p.write_ac_glb(
        [tri_item], {'diff.png': png_bytes, 'in_pool.png': png_bytes}, [mat], {}, 1.0, np.zeros(3), [], glb_out,
        cfg={'base_dir': trav, 'nightEmissiveMaterials': [{'match': 'sign', 'emissiveMap': emap}]},
    )

print(json.dumps(failures))
`;
  const travSinks = spawnSync(
    "uv",
    ["run", "--python", "3.14", "--no-project", "--with-requirements", "scripts/tracks/requirements.txt", "python", "-P", "-c",
      settingsCheckScript, trav, outside, outsideIni, outsideTex, outsideDir],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  const sinkFailures: string[] = travSinks.status === 0 ? (JSON.parse(travSinks.stdout.trim().split("\n").at(-1) || "[]") as string[]) : [travSinks.stderr.slice(-400)];
  check(
    "--settings overrides and port_ac_track.py sinks reject escaping paths and driftingObjects FILE=",
    travSinks.status === 0 && sinkFailures.length === 0,
    sinkFailures.join("; "),
  );

  // build_modelled_kerb_mesh: keeps true 3D kerb shape (visible 1KERB and kerb-named visual mesh over flat hidden 1KERB)
  const kerbCheckScript = `
import json, sys
import numpy as np
sys.path.insert(0, 'scripts/tracks')
import port_ac_track as p

# Straight 40 m road at y = 0 in mod coords; converted road shifted up by +0.12 m
shift = 0.12
n = 9
xz = np.column_stack([np.zeros(n), np.linspace(0.0, 40.0, n)])
tan2 = np.tile([0.0, 1.0], (n, 1))
rgt2 = np.tile([1.0, 0.0], (n, 1))
width = np.full(n, 10.0)
ds = 5.0
off = np.zeros(3)

def quad_tris(x0, x1, z0, z1, y0, y1):
    a = [x0, y0, z0]; b = [x1, y1, z0]; c = [x1, y1, z1]; d = [x0, y0, z1]
    return np.array([[a, c, b], [a, d, c]], dtype=np.float64)

phys_road = [quad_tris(-6.0, 6.0, 0.0, 40.0, 0.0, 0.0)]
conv_road_tris = quad_tris(-6.0, 6.0, 0.0, 40.0, shift, shift)
conv_pos = conv_road_tris.reshape(-1, 3).astype(np.float32)
conv_idx = np.arange(len(conv_pos), dtype=np.uint32)
extra = [('Track_Surface_Road', conv_pos, conv_idx, {'surface': 'road'})]

# 1KERB physics mesh: flat inner strip [5.0..6.0] at y=0.015 and bevelled peak [6.0..6.5] at y=0.045
k_phys_inner = quad_tris(5.0, 6.0, 5.0, 25.0, 0.015, 0.045)
k_phys_flat = quad_tris(5.0, 6.0, 26.0, 35.0, 0.0, 0.0)
phys_kerb = [np.concatenate([k_phys_inner, k_phys_flat], axis=0)]

# Visual item 1: visible 1KERB mesh with exact 3D ridge profile (0.015 -> 0.045 m)
v1_pos = k_phys_inner.reshape(-1, 3).astype(np.float32)
v1_idx = np.arange(len(v1_pos), dtype=np.uint32)
it_vis_kerb = {'name': '1KERB_R', 'matName': 'kerb_main', 'physics': 'kerb', 'pos': v1_pos.copy(), 'idx': v1_idx}

# Visual item 2: kerb-named 3D visual mesh rising 0.09 m above flat hidden 1KERB at z=[26..35]
v2_tris = quad_tris(5.0, 6.0, 26.0, 35.0, 0.03, 0.09)
v2_pos = v2_tris.reshape(-1, 3).astype(np.float32)
v2_idx = np.arange(len(v2_pos), dtype=np.uint32)
it_sep_kerb = {'name': 'kerb_visual_01', 'matName': 'kerb_green', 'physics': None, 'pos': v2_pos.copy(), 'idx': v2_idx}

# Visual item 3: unrelated asphalt mesh (must not get keepShape)
v3_pos = phys_road[0].reshape(-1, 3).astype(np.float32)
v3_idx = np.arange(len(v3_pos), dtype=np.uint32)
it_road = {'name': '1ROAD_0', 'matName': 'asphalt', 'physics': 'road', 'pos': v3_pos.copy(), 'idx': v3_idx}

ok = p.build_modelled_kerb_mesh(phys_kerb, phys_road, xz, tan2, rgt2, width, ds, off, extra, [it_vis_kerb, it_sep_kerb, it_road])
errs = []
if not ok:
    errs.append('build_modelled_kerb_mesh returned False')
if not it_vis_kerb.get('keepShape'):
    errs.append('1KERB_R missing keepShape')
if not it_sep_kerb.get('keepShape'):
    errs.append('kerb_visual_01 missing keepShape (9 cm above flat hidden 1KERB)')
if it_road.get('keepShape'):
    errs.append('1ROAD_0 unexpectedly got keepShape')
err_v1 = float(np.max(np.abs((it_vis_kerb['pos'][:, 1] - shift) - v1_pos[:, 1])))
err_v2 = float(np.max(np.abs((it_sep_kerb['pos'][:, 1] - shift) - v2_pos[:, 1])))
if err_v1 > 1e-4:
    errs.append(f'1KERB_R shape drifted by {err_v1:.5f} m')
if err_v2 > 1e-4:
    errs.append(f'kerb_visual_01 shape drifted by {err_v2:.5f} m')
print(json.dumps(errs))
`;
  const kerbCheck = spawnSync(
    "uv",
    ["run", "--python", "3.14", "--no-project", "--with-requirements", "scripts/tracks/requirements.txt", "python", "-P", "-c", kerbCheckScript],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  const kerbErrs: string[] = kerbCheck.status === 0 ? (JSON.parse(kerbCheck.stdout.trim().split("\n").at(-1) || "[]") as string[]) : [kerbCheck.stderr.slice(-400)];
  check(
    "build_modelled_kerb_mesh preserves true 3D kerb shapes and tags keepShape (including raised visual kerbs)",
    kerbCheck.status === 0 && kerbErrs.length === 0,
    kerbErrs.join("; "),
  );

  // NoDerivatives: a conversion is an adaptation, so it can't be shared
  write(join(park, "LICENSE.txt"), "Licensed CC BY-NC-ND 4.0.\n");
  const { entry: nd } = entryOf("autotest_park", ["--src", park, "--layout", "gp"]);
  check("a NoDerivatives licence: personal use only", !!nd && trackLicence(park, "gp", undefined).personal && nd.credit.license === "unknown");

  // A hill climb: its start and finish gates
  const hill = join(tmp, "testhill");
  write(join(hill, "testhill.kn5"), "sc6969");
  write(join(hill, "AC.kn5"), "sc6969 ... AC_AB_START_L ... AC_AB_FINISH_L ...");
  write(join(hill, "ai", "fast_lane.ai"), "lane");
  write(join(hill, "ui", "ui_track.json"), JSON.stringify({ name: "Test Hill", tags: ["A2B", "Hillclimb"], run: "Hill Climb" }));
  const { entry: hc } = entryOf("autotest_hill", ["--src", hill]);
  check("tagged a hill climb: one run between the gates of the model that has them", hc?.type === "hillclimb" && hc.pointToPoint === true && hc.markersKn5 === "AC.kn5" && hc.laneMinWidthM === 3);

  // Not a track folder
  const empty = join(tmp, "notatrack");
  write(join(empty, "readme.txt"), "nothing here");
  check("a folder without an AI lane: refused, saying what it needs", /fast_lane\.ai/.test(entryOf("autotest_none", ["--src", empty]).error));
  check("an id the game uses: refused", /taken|game/.test(entryOf("rwanda_official", ["--src", ring]).error));

  // Kunos's own circuits, and mods made of them: converted from the player's own copy, for their own use only. An
  // encrypted model is refused before anything is built
  const kunosMod = (folder: string, files: Record<string, string>, ui: Record<string, string> = {}) => {
    const dir = join(tmp, "kunos", folder);
    write(join(dir, "ai", "fast_lane.ai"), "lane");
    write(join(dir, "ui", "ui_track.json"), JSON.stringify({ name: "A Circuit", ...ui }));
    for (const [f, data] of Object.entries(files)) write(join(dir, f), data);
    return { dir, ...entryOf("autotest_kunos", ["--src", dir]) };
  };
  const refusedAs = (r: { entry?: Entry; error: string }, why: RegExp) => !r.entry && /refused: /.test(r.error) && why.test(r.error);
  const kunosAs = (r: { entry?: Entry; error: string }, why: RegExp) => !!r.entry && why.test(r.entry._auto.kunos ?? "");
  const ksFolder = kunosMod("ks_test_circuit", { "ks_test_circuit.kn5": "sc6969" });
  check('a "ks_" circuit converts, as Kunos\'s', kunosAs(ksFolder, /"ks_test_circuit" is one of Kunos's own circuits/), ksFolder.error.split("\n").at(-1));
  check("... credited to Kunos Simulazioni when ui_track.json names no author", ksFolder.entry?.credit.author === "Kunos Simulazioni", String(ksFolder.entry?.credit.author));
  const ksLic = kunosLicence(trackLicence(ksFolder.dir, "", { license: "CC-BY-4.0" }), ksFolder.entry?._auto.kunos);
  check("... for personal use only, whatever licence the settings name", ksLic.personal && ksLic.license === "unknown" && !!ksLic.kunos && /Kunos Simulazioni's own circuit/.test(licenceNotice(ksFolder.entry as AutoEntry, ksLic).join("\n")), `${ksLic.license} ${ksLic.personal}`);
  const baseGame = kunosMod("imola", { "imola.kn5": "sc6969" });
  check("one of the base game's circuits converts, as Kunos's", kunosAs(baseGame, /base game's own circuits/), baseGame.error.split("\n").at(-1));
  const ksModel = kunosMod("my_circuit", { "my_circuit.kn5": "sc6969", "ks_props.kn5": "sc6969" });
  check('a renamed mod holding a "ks_" model converts, as Kunos\'s', kunosAs(ksModel, /"ks_props\.kn5" is one of Kunos's own/), ksModel.error.split("\n").at(-1));
  const byKunos = kunosMod("my_circuit2", { "my_circuit2.kn5": "sc6969" }, { author: "Kunos Simulazioni", url: "https://www.assettocorsa.net" });
  check("a ui_track.json naming Kunos converts, as Kunos's", kunosAs(byKunos, /names Kunos/), byKunos.error.split("\n").at(-1));
  const encrypted = kunosMod("my_circuit3", { "my_circuit3.kn5": "ENCRYPTEDxxxx" });
  const nothing = kunosMod("my_circuit_cut", { "my_circuit_cut.kn5": "" });
  check("an empty model is a download cut short, not an encrypted one", !nothing.entry && /"my_circuit_cut\.kn5" is an empty file/.test(nothing.error), nothing.error.split("\n").at(-1));
  check("an encrypted model is refused", refusedAs(encrypted, /"my_circuit3\.kn5" is encrypted/), encrypted.error.split("\n").at(-1));
  const modders = kunosMod("my_circuit4", { "my_circuit4.kn5": "sc6969" }, { author: "J. Doe" });
  check("a modder's circuit is not Kunos's", !!modders.entry && !modders.entry._auto.kunos, modders.error.slice(-200));
  check("... and its licence is the mod's to decide", !kunosLicence(trackLicence(modders.dir, "", { license: "CC-BY-4.0" }), modders.entry?._auto.kunos).kunos);
  check("no country or city in ui_track.json: \"Unknown\", guessed, and left out of the description", modders.entry?.country === "Unknown" && modders.entry.city === "Unknown" && guessed(modders.entry, "country") && guessed(modders.entry, "city") && !/Unknown/.test(modders.entry.description ?? ""), `${modders.entry?.country}/${modders.entry?.city}: ${modders.entry?.description}`);

  // --- The mods on this machine, against their hand-written entries ---
  const sourcesPath = join(REPO_ROOT, "scripts", "tracks", "sources.local.json");
  const sources = existsSync(sourcesPath) ? (JSON.parse(readFileSync(sourcesPath, "utf8")) as Record<string, string>) : {};
  // Hand-written ids by their folder in sources.local.json: the first two whose folders are here
  const candidates = ["oschersleben", "grobnik", "barbagallo", "chang", "norisring", "vir", "istanbul_park"];
  let compared = 0;
  for (const id of candidates) {
    if (compared >= 2) break;
    const hand = entryOf(id, []).entry;
    const folder = hand && (sources[id] ?? sources[hand.folder]);
    if (!hand || !folder || !existsSync(folder)) continue;
    compared++;
    const { entry: auto, error } = entryOf(`autotest_${id}`, ["--src", folder, ...(hand.layout_dir ? ["--layout", hand.layout_dir] : [])]);
    check(`${id}: the entry read from the mod`, !!auto, error.slice(-200));
    if (!auto) continue;
    const handModels = hand.kn5_files ?? [];
    check(`${id}: the hand-written models are among the ones read from the mod`, handModels.every((f) => auto.kn5_files?.includes(f)), `${handModels.join(",")} | ${auto.kn5_files?.join(",")}`);
    check(`${id}: the same country and pitboxes`, auto.country === hand.country && auto.pitboxes === hand.pitboxes, `${auto.country}/${auto.pitboxes} vs ${hand.country}/${hand.pitboxes}`);
    // Not checked, said: each of the mod's own surface keys as read, against the hand-written override for a mesh
    // named after it (none: the shared names read it), and the names, which a modder may want to override
    const keyOf = (rx: string) => rx.replace(/^\^\\d\+_\?/, "").replace(/\\(.)/g, "$1");
    const handSays = (node: string) => hand.physicsNodeOverrides?.find(([rx]) => new RegExp(rx, "i").test(node))?.[1];
    const surfaces = (auto.physicsNodeOverrides ?? [])
      .slice(0, -1)
      .map(([rx, c]) => {
        const h = handSays(`1${keyOf(rx)}`);
        return `${keyOf(rx)} ${c}${h === c ? "" : ` (hand-written: ${h ?? "the shared names"})`}`;
      });
    console.log(`      ${id}: surfaces ${surfaces.join(", ") || "(none of its own)"}`);
    console.log(`      ${id}: "${auto.name}, ${auto.layout}" (hand-written "${hand.name}, ${hand.layout}"), ${auto.city} (hand-written ${hand.city})`);
  }
  if (!compared) skip("the entry read from a real mod, against its hand-written one", "no mod of a hand-written circuit in scripts/tracks/sources.local.json");
}

rmSync(tmp, { recursive: true, force: true });
if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nAll Assetto Corsa circuit import checks passed.");
