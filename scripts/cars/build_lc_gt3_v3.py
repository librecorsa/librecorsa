"""
Builds the LC-GT3, version 3 (docs/cars/lc-gt3.md): run inside Blender.

  Blender -b --factory-startup --threads 2 --python scripts/cars/build_lc_gt3_v3.py -- --out car.glb
      [--blend car.blend] [--only nose,front]

--only builds just these panels and modules, while working on them.

The modules are in scripts/cars/lc_gt3_v3/: form.py is the body's shape, skin.py cuts panels and makes parts from it,
panels.py has the shut lines, and the aero, openings and glass have a module each. The cabin is in cabin_shell, cabin_cage,
cabin_dash, cabin_seat and cabin_kit, the steering wheel in steering.py. studio.py renders the result, from the driver's eye
too; check.py measures the body against its rules, cabin_check.py what the driver can see.
"""
import argparse
import json
import os
import struct
import sys
import time

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "lc_gt3_v3"))

import car  # noqa: E402
import paint_look  # noqa: E402
import palette  # noqa: E402


PACK = {"normal": 12, "uv": 16, "step": 2.0 ** -17}         # how finely compress-car-glb.mjs may pack it for the site


def finish(path):
    """Three things Blender's exporter can't do, done in the finished file. The rear lamps carry a picture of their glow but give no light until the
    game switches them on; the exporter would leave the picture out if they were off, so their factor is set to nothing here. And meshes
    whose material has no picture lose their texture coordinates, which nothing reads (a megabyte). The third is how finely the file wants to be packed"""
    with open(path, "rb") as f:
        head, size = f.read(12), struct.unpack("<II", f.read(8))[0]
        g, data = json.loads(f.read(size)), f.read()[8:]
    for m in g["materials"]:
        if m["name"] in [k for k, d in palette.TABLE.items() if "glow" in d]:
            assert "emissiveTexture" in m, m["name"]
            m["emissiveFactor"] = [0, 0, 0]
            m.get("extensions", {}).pop("KHR_materials_emissive_strength", None)
    g["asset"]["extras"] = {"pack": PACK}
    bare = [i for i, m in enumerate(g["materials"]) if 'exture"' not in json.dumps(m)]
    keep = set()
    for p in (p for m in g["meshes"] for p in m["primitives"]):
        for k in [k for k in p["attributes"] if k.startswith("TEXCOORD") and p["material"] in bare]:
            del p["attributes"][k]
        keep |= {p["indices"], *p["attributes"].values(), *(i for t in p.get("targets", ()) for i in t.values())}
    keep = sorted(keep)
    for p in (p for m in g["meshes"] for p in m["primitives"]):
        p["indices"] = keep.index(p["indices"])
        p["attributes"] = {k: keep.index(v) for k, v in p["attributes"].items()}
        if "targets" in p:                             # (the wiper's blade follows the glass)
            p["targets"] = [{k: keep.index(v) for k, v in t.items()} for t in p["targets"]]
    g["accessors"] = [g["accessors"][i] for i in keep]
    users = g["accessors"] + [i for i in g["images"] if "bufferView" in i]
    views, out = [], bytearray()
    for u in users:                                    # (every accessor and picture has a stretch of the file of its own)
        v = g["bufferViews"][u["bufferView"]]
        views.append({**v, "byteOffset": len(out)})
        out += data[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]]
        out += bytes(-len(out) % 4)
        u["bufferView"] = len(views) - 1
    g["bufferViews"], g["buffers"] = views, [{"byteLength": len(out)}]
    text = json.dumps(g, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as f:
        f.write(head[:8] + struct.pack("<III", 28 + len(text) + len(out), len(text), 0x4E4F534A) + text + struct.pack("<II", len(out), 0x004E4942) + out)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(prog="build_lc_gt3_v3.py")
    ap.add_argument("--out", default="car.glb")
    ap.add_argument("--blend")
    ap.add_argument("--no-wheels", action="store_true")
    ap.add_argument("--only", type=lambda v: v.split(","))
    ap.add_argument("--no-shade", action="store_true", help="leave out the shade in the paint's shut lines, which takes a minute or two")
    a = ap.parse_args(argv)
    t = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    report = car.build(with_wheels=not a.no_wheels, only=a.only)
    if not (a.only or a.no_shade):
        paint_look.bake()
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(a.out), export_format="GLB", export_yup=True, export_apply=False,
                              export_animations=False, export_extras=True, export_vertex_color="ACTIVE")
    finish(a.out)
    if a.blend:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(a.blend))
    report["seconds"] = round(time.time() - t, 1)
    print("[lc-gt3 v3]", json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
