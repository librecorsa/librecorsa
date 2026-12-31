"""Barrier-kit modules for the game, from the same Blender builders as the look-dev (kit_blender.py), in their lean
game form (no bevel modifiers, 6-sided bolts and tori), exported as arrays for kit_place.py:

    blender -b --factory-startup --python scripts/shanghai/v2/kit_modules.py -- OUT_DIR

Each module: OUT_DIR/<name>.npz with, per material k: k_V (n,3), k_N (n,3), k_UV (n,2), k_F (m,3), k_mat (name);
local frame: x along the barrier, y away from the track (into the barrier), z up, origin on the wall's road face at
ground level (as kit_blender.py builds them).
"""

import sys, math
from pathlib import Path
import numpy as np
import bpy, bmesh

out_dir = Path(sys.argv[sys.argv.index("--") + 1])
out_dir.mkdir(parents=True, exist_ok=True)
V2 = Path(__file__).resolve().parent
sys.argv = [sys.argv[0], "--", "none", str(out_dir / "_scratch")]
src = (V2 / "kit_blender.py").read_text()
exec(compile(src[: src.index("# ---- scene ----")], "kit_blender.py", "exec"))


def clear():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)


def export(name):
    """every mesh object in the scene (modifiers applied, triangulated) -> per-material arrays"""
    dg = bpy.context.evaluated_depsgraph_get()
    per = {}
    for o in [o for o in bpy.context.scene.objects if o.type in ("MESH", "CURVE")]:
        ev = o.evaluated_get(dg)
        me = ev.to_mesh()
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bm.to_mesh(me)
        bm.free()
        me.calc_loop_triangles() if hasattr(me, "calc_loop_triangles") else None
        M = o.matrix_world
        R = M.to_3x3().inverted().transposed()
        uvl = me.uv_layers.active
        for tri in me.loop_triangles:
            mi = me.materials[tri.material_index].name if me.materials and me.materials[tri.material_index] else "Default"
            d = per.setdefault(mi, ([], [], []))
            for li in tri.loops:
                lp = me.loops[li]
                v = M @ me.vertices[lp.vertex_index].co
                n = (R @ lp.normal).normalized()
                d[0].append(tuple(v))
                d[1].append(tuple(n))
                d[2].append(tuple(uvl.data[li].uv) if uvl else (0.0, 0.0))
        ev.to_mesh_clear()
    arrs = {}
    for k, (mat_name, (V, N, U)) in enumerate(per.items()):
        V = np.array(V, np.float32)
        arrs[f"{k}_V"] = V
        arrs[f"{k}_N"] = np.array(N, np.float32)
        arrs[f"{k}_UV"] = np.array(U, np.float32)
        arrs[f"{k}_F"] = np.arange(len(V), dtype=np.uint32).reshape(-1, 3)
        arrs[f"{k}_mat"] = np.array(mat_name)
    np.savez_compressed(out_dir / f"{name}.npz", **arrs)
    print(f"module {name}: " + ", ".join(f"{arrs[f'{k}_mat']} {len(arrs[f'{k}_F'])} tris" for k in range(len(per))))


M = {
    "post": mat("Post_Coated", (0.035, 0.038, 0.042), rough=0.55, metal=0.3),
    "galv": mat("Galvanised", (0.55, 0.56, 0.57), rough=0.42, metal=0.9),
}

# ---- fence post: the bent rectangular post, base plate, 4 bolts, 2 wall brackets, a U-bolt clamp per cable ---------
clear()
th = math.radians(EXT_ANG)
y = POST_Y
pts = [(0, y, 0.0), (0, y, FENCE_VERT - 0.10)]
for k in range(1, 5):
    a = th * k / 4
    r = 0.25
    pts.append((0, y - r * (1 - math.cos(a)), FENCE_VERT - 0.10 + r * math.sin(a)))
last = pts[-1]
pts.append((0, last[1] - math.sin(th) * (EXT_LEN - 0.2), last[2] + math.cos(th) * (EXT_LEN - 0.2)))
tube_along("Post", pts, POST_W, POST_D, M["post"])
box("BasePlate", (-0.13, y - 0.13, 0.0), (0.13, y + 0.13, 0.016), M["galv"])
for dx in (-0.09, 0.09):
    for dy in (-0.09, 0.09):
        bpy.ops.mesh.primitive_cylinder_add(radius=0.014, depth=0.03, vertices=6, location=(dx, y + dy, 0.028))
        bpy.context.object.data.materials.append(M["galv"])
for z in (0.40, 1.00):
    box("Bracket", (-0.05, WALL_T, z - 0.03), (0.05, y - POST_D / 2, z + 0.03), M["galv"])
for zc in CABLES_Z:
    bpy.ops.mesh.primitive_torus_add(
        major_radius=0.03,
        minor_radius=0.006,
        major_segments=6,
        minor_segments=4,
        location=(0, y - POST_D / 2 - 0.012, zc),
        rotation=(0, math.pi / 2, 0),
    )
    bpy.context.object.data.materials.append(M["galv"])
export("fence_post")

# ---- tyre (top layer of a tyre wall): a low ring, 12 x 5 -------------------------------------------------------------
clear()
T = V2 / "parts/kit_tex"
rub = mat("Rubber", (1, 1, 1), rough=0.86, tex=T / "tyre.png", normal=T / "tyre_normal.png")
me = tyre_mesh("Tyre", rub, segs=12)
me.materials.append(rub)
bm = bmesh.new()
bm.from_mesh(me)  # keep only the upper half of the profile (seen from above)
bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.calc_center_median().z < TY_W * 0.45], context="FACES")
bm.to_mesh(me)
bm.free()
obj("Tyre", me, None)
export("tyre_top")

# ---- belt rod: washer + nut ---------------------------------------------------------------------------------------
clear()
bpy.ops.mesh.primitive_cylinder_add(radius=0.045, depth=0.006, vertices=8, location=(0, -0.004, 0), rotation=(math.pi / 2, 0, 0))
bpy.context.object.data.materials.append(M["galv"])
bpy.ops.mesh.primitive_cylinder_add(radius=0.015, depth=0.03, vertices=6, location=(0, -0.018, 0), rotation=(math.pi / 2, 0, 0))
bpy.context.object.data.materials.append(M["galv"])
export("belt_rod")
# ---- TecPro block (impact attenuator at exposed wall ends): one block, its track face on y = 0, body towards +y, the
# convex nose towards +x (blocks nest at TP_PITCH); the orange shell texture as in the look-dev ---------------------
clear()
orange = mat("TecPro_Orange", (1, 1, 1), rough=0.55, tex=T / "tecpro_orange.png")
tecpro_block("TecPro", orange, (0.0, TP_T / 2), 0.0)
for o in bpy.context.scene.objects:  # game form: no weighted-normal modifier
    for md in list(o.modifiers):
        o.modifiers.remove(md)
export("tecpro_block")
print("kit_modules done", out_dir)
