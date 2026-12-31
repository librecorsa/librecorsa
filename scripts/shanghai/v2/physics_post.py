"""After upstream's builder (run with --no-compress), before compressing: drop the builder's lap-swept off-road bands.

    python scripts/shanghai/v2/physics_post.py public/tracks/<id>/<id>.glb

The builder sweeps run-off / grass / road bands round the GP lap (up to 45 m out) and names each face by the material
under it. Our own surfaces are tagged physics meshes already (build3d.py, Phys_*: every road, the pit lane, the
layouts, the verge, side paving, grass and the layouts' kerbs, the very triangles drawn), so the bands only
contradict them: band faces lying over the GP's edge cut the track short (track-limit strikes on the track), and the
top-most tagged surface names the contact, so the two disagreeing layers made the labels patchy. Kept: the road
collider (Track_Collider_Road, which the game requires) and the walls, and the kerb physics (Track_Surface_Kerb).
The dropped nodes lose their mesh and are renamed; the compressor's prune removes the orphaned data.
"""

import json
import struct
import sys

DROP = ("Track_Surface_Runoff", "Track_Surface_Gravel", "Track_Surface_Grass", "Track_Surface_Road", "Track_Surface_Apron")

path = sys.argv[1]
b = open(path, "rb").read()
magic, ver, _ = struct.unpack_from("<III", b, 0)
assert magic == 0x46546C67, "not a GLB"
n = struct.unpack_from("<I", b, 12)[0]
j = json.loads(b[20 : 20 + n])
if "EXT_meshopt_compression" in j.get("extensionsUsed", []):
    sys.exit(f"{path} is compressed already: run the builder with --no-compress")
rest = b[20 + n :]
dropped, phys, bodies = [], [], 0
for nd in j["nodes"]:
    name = nd.get("name", "")
    if (
        name.split(".t")[0] in ("Kerb", "Kerb_Apex", "Kerb_L", "Kerb_Apex_L") and "mesh" in nd
    ):  # the kerbs' plain bodies: the builder has made the kerb physics from them; drawn, they lie 2-3 mm under the painted kerbs and flicker through
        nd.pop("mesh", None)
        nd.pop("extras", None)
        nd["name"] = f"Dropped_{name}"
        bodies += 1
        continue
    if name in DROP:
        nd.pop("mesh", None)
        nd.pop("extras", None)
        nd["name"] = f"Dropped_{name}"
        dropped.append(name)
    elif name.startswith("Phys_") or name == "Track_Surface_Kerb":
        phys.append(name)
# our lap road (Road_Track) IS the lap's road surface: it takes upstream's name (the verifier requires a Track_Surface_Road node)
for nd in j["nodes"]:
    if nd.get("name") == "Road_Track":  # build3d's lap road (the builder's road input)
        nd["name"] = "Track_Surface_Road"
        phys.append("Track_Surface_Road")
missing = [p for p in ("Track_Surface_Road", "Phys_PitLane", "Phys_Layouts", "Phys_Grass") if p not in phys]
if missing:
    sys.exit(f"physics_post: no {', '.join(missing)} in {path}: our physics surfaces are missing, the bands stay")
js = json.dumps(j, separators=(",", ":")).encode()
js += b" " * ((4 - len(js) % 4) % 4)
with open(path, "wb") as f:
    f.write(struct.pack("<III", magic, ver, 12 + 8 + len(js) + len(rest)))
    f.write(struct.pack("<II", len(js), 0x4E4F534A))
    f.write(js)
    f.write(rest)
print(f"physics_post: dropped {', '.join(dropped) or 'nothing'}, {bodies} kerb body pieces; physics surfaces: {', '.join(phys)}")
