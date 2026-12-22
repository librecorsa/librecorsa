"""
Builds the LC-GT3, version 3 (docs/cars/lc-gt3.md): run inside Blender.

  Blender -b --factory-startup --threads 2 --python scripts/cars/build_lc_gt3_v3.py -- --out car.glb
      [--blend car.blend] [--only nose,front] [--front low]

--only builds just these panels and modules, while working on them; --front picks one of the front ends (car.FRONTS).

The modules are in scripts/cars/lc_gt3_v3/: form.py is the body's shape, skin.py cuts panels and makes parts from it,
panels.py has the shut lines, and the aero, openings and glass have a module each. The cabin is in cabin_shell, cabin_cage,
cabin_dash, cabin_seat and cabin_kit, the steering wheel in steering.py. studio.py renders the result, from the driver's eye
too; check.py measures the body against its rules, cabin_check.py what the driver can see.
"""
import argparse
import json
import os
import sys
import time

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "lc_gt3_v3"))

import car  # noqa: E402


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(prog="build_lc_gt3_v3.py")
    ap.add_argument("--out", required=True)
    ap.add_argument("--blend")
    ap.add_argument("--no-wheels", action="store_true")
    ap.add_argument("--only", type=lambda v: v.split(","))
    ap.add_argument("--front", default="round2", help="which proposal for the front end: round2, low, framed, ring")
    a = ap.parse_args(argv)
    t = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    report = car.build(with_wheels=not a.no_wheels, only=a.only, front=a.front)
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(a.out), export_format="GLB", export_yup=True, export_apply=False,
                              export_animations=False, export_extras=True)
    if a.blend:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(a.blend))
    report["seconds"] = round(time.time() - t, 1)
    print("[lc-gt3 v3]", json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
