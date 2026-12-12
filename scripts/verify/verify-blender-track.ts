/**
 * The Blender track importer and GLB reader (scripts/mods/importers/blender-track.ts,
 * scripts/tracks/build_blender_track.py, scripts/tracks/glbio.py):
 *
 * - case-insensitive .json settings lookup on Linux (e.g. Track.JSON beside Track.glb);
 * - glbio.load header magic, version, and chunk bounds validation;
 * - glbio.prims negative-scale determinant check and triangle winding flip;
 * - build_blender_track.line_chain starting closed loops at the first non-isolated vertex (deg > 0);
 * - end-to-end Blender track import with uppercase .JSON, an isolated vertex at index 0, and a negatively scaled Road mesh;
 * - cleanup of public/tracks/<builtId> on build failure while preserving tracks listed in public/tracks/index.json.
 *
 *   npx tsx scripts/verify/verify-blender-track.ts
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import blenderTrack, { findBlenderSettings } from "../mods/importers/blender-track";
import { removeWorkingTrackBuild } from "../mods/lib/circuit-package";
import { BUILT_TRACKS_DIR, REPO_ROOT } from "../mods/lib/toolchain";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failed++;
}

function sameFile(a: string, b: string): boolean {
  return existsSync(a) && existsSync(b) && realpathSync.native(a) === realpathSync.native(b);
}

const tmp = mkdtempSync(join(tmpdir(), "verify-blender-track-"));

async function main(): Promise<void> {
  // --- Case-insensitive settings lookup ---
  {
    const dir = join(tmp, "settings-case");
    mkdirSync(dir, { recursive: true });
    const glb = join(dir, "MyTrack.glb");
    const upperJson = join(dir, "MyTrack.JSON");
    writeFileSync(glb, "glTF");
    writeFileSync(upperJson, "{}");
    const found = findBlenderSettings(glb);
    check("findBlenderSettings resolves uppercase .JSON beside .glb", sameFile(found, upperJson), found);

    const mixedDir = join(tmp, "settings-mixed");
    mkdirSync(mixedDir, { recursive: true });
    const upperGlb = join(mixedDir, "Circuit_A.GLB");
    const mixedJson = join(mixedDir, "circuit_a.Json");
    writeFileSync(upperGlb, "glTF");
    writeFileSync(mixedJson, "{}");
    const foundMixed = findBlenderSettings(upperGlb);
    check("findBlenderSettings matches stem and extension case-insensitively", sameFile(foundMixed, mixedJson), foundMixed);
  }

  // --- removeWorkingTrackBuild guardrail ---
  {
    const indexPath = join(BUILT_TRACKS_DIR, "index.json");
    if (existsSync(indexPath)) {
      const listed = JSON.parse(readFileSync(indexPath, "utf8")) as { id: string }[];
      if (listed.length > 0) {
        const listedId = listed[0].id;
        const listedDir = join(BUILT_TRACKS_DIR, listedId);
        const existedBefore = existsSync(listedDir);
        if (!existedBefore) mkdirSync(listedDir, { recursive: true });
        try {
          removeWorkingTrackBuild(listedId);
          check("removeWorkingTrackBuild never deletes a track listed in public/tracks/index.json", existsSync(listedDir), listedId);
        } finally {
          if (!existedBefore) rmSync(listedDir, { recursive: true, force: true });
        }
      }
    }
  }

  // --- Python glbio + build_blender_track + end-to-end importer checks ---
  const hasUv = spawnSync("uv", ["--version"], { stdio: "ignore" }).status === 0;
  if (!hasUv) {
    console.log("SKIP  uv not installed; skipping Python glbio and Blender track build checks");
    return;
  }

  // 1. glbio.load bounds validation, glbio.prims negative-scale winding flip, and synthetic GLB generation
  const synthDir = join(tmp, "synth-track");
  mkdirSync(synthDir, { recursive: true });
  const synthGlb = join(synthDir, "neg_scale_oval.glb");
  const synthJson = join(synthDir, "neg_scale_oval.JSON");
  writeFileSync(
    synthJson,
    JSON.stringify({
      name: "Negative Scale Oval",
      layout: "Full",
      country: "Testland",
      city: "Testville",
      credit: { author: "Test Author", license: "CC0 1.0" },
    }),
  );

  const pyTest = `
import json, math, os, struct, sys
sys.path.insert(0, os.path.join(${JSON.stringify(REPO_ROOT)}, "scripts", "tracks"))
import numpy as np
import glbio
import build_blender_track as bbt

tmp_dir = ${JSON.stringify(tmp)}

def write_glb(path, j, b):
    jb = json.dumps(j, separators=(',', ':')).encode('utf-8')
    jb += b' ' * ((4 - len(jb) % 4) % 4)
    bb = b + b'\\x00' * ((4 - len(b) % 4) % 4)
    total = 12 + 8 + len(jb) + (8 + len(bb) if len(bb) else 0)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, total))
        f.write(struct.pack('<II', len(jb), 0x4E4F534A))
        f.write(jb)
        if len(bb):
            f.write(struct.pack('<II', len(bb), 0x004E4942))
            f.write(bb)

# 1. glbio.load rejects invalid GLBs
bad_cases = {
    "truncated_header": b"glTF\\x02",
    "bad_magic": struct.pack('<4sII', b'NOPE', 2, 12),
    "bad_version": struct.pack('<4sII', b'glTF', 1, 12),
    "overflow_total": struct.pack('<4sII', b'glTF', 2, 999),
    "overflow_chunk": struct.pack('<4sII', b'glTF', 2, 24) + struct.pack('<II', 100, 0x4E4F534A) + b'{}  ',
    "missing_json": struct.pack('<4sII', b'glTF', 2, 24) + struct.pack('<II', 4, 0x004E4942) + b'\\x00\\x00\\x00\\x00',
}
bad_ok = {}
for name, raw in bad_cases.items():
    p = os.path.join(tmp_dir, f"bad_{name}.glb")
    with open(p, 'wb') as f:
        f.write(raw)
    try:
        glbio.load(p)
        bad_ok[name] = False
    except ValueError:
        bad_ok[name] = True

# 2. Build a synthetic oval track GLB with:
#    - negatively scaled Road mesh (scale [-1, 1, 1], det < 0)
#    - Track_Centreline with an isolated vertex at index 0
#    - Track_Start arrow pointing along +Z (local +Y rotated +90 deg around X)
N = 120
R = 100.0
hw = 6.0
angles = np.linspace(0, 2 * math.pi, N, endpoint=False)
# Centreline points in world XZ (Y=0)
cx = R * np.cos(angles)
cz = R * np.sin(angles)

# Road mesh built with negated X so applying node scale [-1, 1, 1] maps it back to world XZ
# Local triangles have outward normal +Y before negative scale; after scale [-1, 1, 1], det < 0 flips them unless glbio swaps indices
road_v = []
for i in range(N):
    ux, uz = math.cos(angles[i]), math.sin(angles[i])
    # inner and outer points (negated X in local space so scale [-1, 1, 1] restores world X)
    road_v.append([-(R - hw) * ux, 0.0, (R - hw) * uz])
    road_v.append([-(R + hw) * ux, 0.0, (R + hw) * uz])
road_v = np.array(road_v, dtype=np.float32)
road_f = []
for i in range(N):
    j = (i + 1) % N
    a, b, c, d = 2 * i, 2 * i + 1, 2 * j, 2 * j + 1
    # In local space with negated X, choose winding so local normal is +Y;
    # under scale [-1, 1, 1], world normal stays +Y ONLY if glbio flips winding!
    road_f.append([a, b, c])
    road_f.append([b, d, c])
road_f = np.array(road_f, dtype=np.uint32)

# Verify local normal is +Y before transform
e1 = road_v[road_f[:, 1]] - road_v[road_f[:, 0]]
e2 = road_v[road_f[:, 2]] - road_v[road_f[:, 0]]
local_ny = np.cross(e1, e2)[:, 1]
if (local_ny < 0).all():
    road_f = road_f[:, [0, 2, 1]]

# Centreline: put an isolated vertex at index 0, loop on indices 1..N
cl_v = np.zeros((N + 1, 3), dtype=np.float32)
cl_v[0] = [999.0, 50.0, 999.0]  # isolated vertex at index 0
cl_v[1:, 0] = cx
cl_v[1:, 2] = cz
cl_e = np.array([[i + 1, ((i + 1) % N) + 1] for i in range(N)], dtype=np.uint32)

buf = bytearray()
bvs = []
accs = []
def add_buf(arr, comp, typ):
    while len(buf) % 4:
        buf.append(0)
    off = len(buf)
    raw = arr.tobytes()
    buf.extend(raw)
    bvi = len(bvs)
    bvs.append({"buffer": 0, "byteOffset": off, "byteLength": len(raw)})
    acc = {"bufferView": bvi, "componentType": comp, "count": len(arr), "type": typ}
    if typ == "VEC3":
        acc["min"] = arr.min(axis=0).tolist()
        acc["max"] = arr.max(axis=0).tolist()
    ai = len(accs)
    accs.append(acc)
    return ai

rv_i = add_buf(road_v, 5126, "VEC3")
rf_i = add_buf(road_f.reshape(-1), 5125, "SCALAR")
cv_i = add_buf(cl_v, 5126, "VEC3")
ce_i = add_buf(cl_e.reshape(-1), 5125, "SCALAR")

# Track_Start at (R, 0, 0) pointing +Z (local +Y rotated +90 deg around X -> quat [sin(45), 0, 0, cos(45)])
s45 = math.sqrt(0.5)
gltf = {
    "asset": {"version": "2.0"},
    "scene": 0,
    "scenes": [{"nodes": [0, 1, 2]}],
    "nodes": [
        {"name": "Road", "mesh": 0, "scale": [-1.0, 1.0, 1.0]},
        {"name": "Track_Centreline", "mesh": 1},
        {"name": "Track_Start", "translation": [R, 0.0, 0.0], "rotation": [s45, 0.0, 0.0, s45]},
    ],
    "meshes": [
        {"name": "Road", "primitives": [{"attributes": {"POSITION": rv_i}, "indices": rf_i, "mode": 4}]},
        {"name": "Track_Centreline", "primitives": [{"attributes": {"POSITION": cv_i}, "indices": ce_i, "mode": 1}]},
    ],
    "buffers": [{"byteLength": len(buf)}],
    "bufferViews": bvs,
    "accessors": accs,
}
write_glb(${JSON.stringify(synthGlb)}, gltf, bytes(buf))

# Verify glbio.prims flipped winding so world-space face normals point +Y
j, b = glbio.load(${JSON.stringify(synthGlb)})
pr = [p for p in glbio.prims(j, b) if p.name == "Road"][0]
we1 = pr.v[pr.f[:, 1]] - pr.v[pr.f[:, 0]]
we2 = pr.v[pr.f[:, 2]] - pr.v[pr.f[:, 0]]
world_ny = np.cross(we1, we2)[:, 1]
winding_ok = bool((world_ny > 0).all())

# Verify line_chain handles isolated vertex at index 0
W = glbio.world_mats(j)
pts, closed = bbt.line_chain(j, b, W, 1)
chain_ok = bool(closed and len(pts) == N)

print(json.dumps({"bad_ok": bad_ok, "winding_ok": winding_ok, "chain_ok": chain_ok}))
`;

  const pyRes = spawnSync("uv", ["run", "--python", "3.14", "--no-project", "--with-requirements", "scripts/tracks/requirements.txt", "python", "-P", "-c", pyTest], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (pyRes.status !== 0) {
    check("Python glbio & line_chain checks ran", false, pyRes.stderr.slice(-400));
    return;
  }
  const pyOut = JSON.parse(pyRes.stdout.trim()) as { bad_ok: Record<string, boolean>; winding_ok: boolean; chain_ok: boolean };
  for (const [k, v] of Object.entries(pyOut.bad_ok)) {
    check(`glbio.load rejects ${k}`, v);
  }
  check("glbio.prims flips triangle winding for negative-scale meshes (outward +Y normal)", pyOut.winding_ok);
  check("line_chain starts closed loop at first non-isolated vertex (isolated vertex at index 0)", pyOut.chain_ok);

  // 2. End-to-end blender-track importer run (uppercase .JSON, isolated vertex, negative scale)
  const modsOut = join(tmp, "mods-out");
  mkdirSync(modsOut, { recursive: true });
  const beforeTracks = new Set(existsSync(BUILT_TRACKS_DIR) ? readdirSync(BUILT_TRACKS_DIR) : []);
  let importOk = false;
  let importDetail = "";
  try {
    const pkgDir = await blenderTrack.run([synthGlb, "--out", modsOut, "--no-ai-check", "--no-line-opt"]);
    importOk = existsSync(join(pkgDir, "mod.json")) && existsSync(join(pkgDir, "neg_scale_oval", "track_data.json"));
    importDetail = pkgDir;
  } catch (err) {
    importDetail = (err as Error).message;
  }
  check("blender-track imports GLB with uppercase .JSON, isolated vertex 0, and negative scale", importOk, importDetail);

  // 3. Forced failure in build_blender_track.py leaves no temporary folder in public/tracks/
  const badDir = join(tmp, "broken-track");
  mkdirSync(badDir, { recursive: true });
  const badGlb = join(badDir, "broken_circuit.glb");
  const badJson = join(badDir, "broken_circuit.JSON");
  writeFileSync(badGlb, "not a valid glb");
  writeFileSync(
    badJson,
    JSON.stringify({
      name: "Broken Circuit",
      layout: "Full",
      credit: { author: "Test Author", license: "CC0 1.0" },
    }),
  );
  let failedAsExpected = false;
  try {
    await blenderTrack.run([badGlb, "--out", modsOut, "--no-ai-check"]);
  } catch {
    failedAsExpected = true;
  }
  const afterTracks = new Set(existsSync(BUILT_TRACKS_DIR) ? readdirSync(BUILT_TRACKS_DIR) : []);
  const leaked = [...afterTracks].filter((d) => !beforeTracks.has(d));
  check("forced failure in build_blender_track.py throws and leaks no folder in public/tracks/", failedAsExpected && leaked.length === 0, leaked.join(", "));

  // 4. --keep-build preserves the working build in public/tracks/ even when packaging fails
  const blockedOut = join(tmp, "not-a-directory");
  writeFileSync(blockedOut, "file");
  let keepBuildFailed = false;
  let keptDirs: string[] = [];
  try {
    try {
      await blenderTrack.run([synthGlb, "--out", blockedOut, "--id", "keep_build_fail", "--keep-build", "--no-ai-check", "--no-line-opt"]);
    } catch {
      keepBuildFailed = true;
    }
    const afterKeep = new Set(existsSync(BUILT_TRACKS_DIR) ? readdirSync(BUILT_TRACKS_DIR) : []);
    keptDirs = [...afterKeep].filter((d) => !beforeTracks.has(d));
    check("--keep-build preserves public/tracks/<builtId> on failure", keepBuildFailed && keptDirs.length === 1, keptDirs.join(", "));
  } finally {
    for (const d of keptDirs) removeWorkingTrackBuild(d);
  }
}

main()
  .catch((err) => {
    console.error(err);
    failed++;
  })
  .finally(() => {
    rmSync(tmp, { recursive: true, force: true });
    if (failed > 0) {
      console.error(`\n${failed} check(s) failed`);
      process.exit(1);
    }
    console.log("\nAll Blender track checks passed.");
  });
