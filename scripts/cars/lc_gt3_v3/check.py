"""
Measures a built LC-GT3 against the rules it is drawn to (docs/cars/lc-gt3.md) and prints what it finds.

  Blender -b --python scripts/cars/lc_gt3_v3/check.py -- car.glb
"""
import sys

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

WHEEL = {"F": (-1.35, 0.340, 0.85, 0.315), "R": (1.35, 0.3525, 0.845, 0.325)}     # axle y, radius, half track, width


def points(o):
    n = len(o.data.vertices)
    co = np.empty(3 * n, np.float32)
    o.data.vertices.foreach_get("co", co)
    M = np.array(o.matrix_world)
    return co.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=sys.argv[sys.argv.index("--") + 1])
    bpy.context.view_layer.update()
    parts = {o.name: o for o in bpy.data.objects if o.type == "MESH"}
    body = {k: o for k, o in parts.items() if not k.startswith(("WHEEL", "HUB"))}
    P = {k: points(o) for k, o in body.items()}
    allp = np.concatenate([v for k, v in P.items() if not k.lower().startswith("mirror")])
    print("width without mirrors %.4f m (limit 2.05)" % np.ptp(allp[:, 0]))
    print("length %.3f m, y %.3f to %.3f" % (np.ptp(allp[:, 1]), allp[:, 1].min(), allp[:, 1].max()))
    print("lowest point %.4f m (limit 0.050):" % allp[:, 2].min(), min(P, key=lambda k: P[k][:, 2].min()))
    print("roof %.4f m, wing %.4f m" % (P["roof"][:, 2].max(), P["rear_wing"][:, 2].max()))
    V, T, k = [], [], 0
    for name, o in body.items():
        V.append(P[name])
        T += [tuple(i + k for i in f.vertices) for f in o.data.polygons]
        k += len(P[name])
    tree = BVHTree.FromPolygons([tuple(v) for v in np.concatenate(V)], T)
    for end, (y0, r, x0, w) in WHEEL.items():
        a = np.radians(np.linspace(3, 177, 88))
        seen_top = seen_front = 0
        for x in np.linspace(x0 - w / 2 + 0.002, x0 + w / 2 - 0.002, 13):
            for t in a:
                p = Vector((x, y0 + r * np.cos(t), r + r * np.sin(t)))
                seen_top += tree.ray_cast(p + Vector((0, 0, 0.001)), Vector((0, 0, 1)))[0] is None
                seen_front += tree.ray_cast(p + Vector((0, -0.001, 0.0)), Vector((0, -1, 0)))[0] is None
        print(f"{end} wheel above its hub: {seen_top} of {13 * 88} points seen from above, {seen_front} from the front (limit 0)")
    # the dive planes stay inside the splitter's outline
    edge = P["splitter"]
    out = 0
    for q in P["front_openings"][(np.abs(P["front_openings"][:, 0]) > 0.93)]:
        near = edge[np.abs(edge[:, 1] - q[1]) < 0.012]
        out = max(out, abs(q[0]) - np.abs(near[:, 0]).max()) if len(near) else out
    print("dive planes past the splitter's outline by %.4f m (limit 0)" % max(out, 0))
    n = {k: sum(len(p.vertices) - 2 for p in o.data.polygons) for k, o in parts.items()}
    print("triangles", sum(n.values()), "of which wheels", sum(v for k, v in n.items() if k.startswith(("WHEEL", "HUB"))))


if __name__ == "__main__":
    main()
