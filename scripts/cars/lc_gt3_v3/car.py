"""Puts the LC-GT3 v3 together: body panels, openings, aero, glass and wheels, as Blender objects."""
import os
import sys
import time

import bpy

import floor
import front
import palette
import panels
import rear
import sides
import top

HERE = os.path.dirname(os.path.abspath(__file__))
MODULES = (front, top, sides, rear, floor)
SIDED = ("wing", "cove", "door", "cheek", "quarter", "side_glass", "side_post", "side_rear")     # drawn on the left only


def build(wheels=True, only=None):
    """`only`: names of panels to cut and modules to run (front, top, sides, rear, wing, floor), while working on them"""
    mats = palette.materials()
    t = time.time()
    L = panels.shut_lines()
    modules = {m.__name__: m for m in MODULES if only is None or m.__name__ in only}
    H = {}
    for m in modules.values():
        for name, (loops, edges) in (m.holes(L) if hasattr(m, "holes") else {}).items():
            H.setdefault(name, []).extend(loops)
            H.setdefault(name + "_edges", []).extend(edges)
    print("lines and openings", round(time.time() - t, 1), "s", flush=True)
    P = panels.build_panels(L, H, only)
    for name in SIDED:
        if name in P:
            P[name].both()
    print("panels", round(time.time() - t, 1), "s", flush=True)
    for name, m in modules.items():
        m.build(P, L)
        print(name, round(time.time() - t, 1), "s", flush=True)
    tris = {}
    for name, p in P.items():
        if p.n:
            tris[name] = len(p.emit(mats).data.polygons)
    if wheels:
        tris["wheels"] = old_wheels()
    return {"triangles": tris, "total": sum(tris.values())}


def old_wheels():
    """The version 2 wheels, until stage 2 makes new ones: taken from the built car"""
    src = os.path.join(HERE, "..", "..", "..", "public", "cars", "lc-gt3", "model", "lc-gt3.glb")
    if not os.path.exists(src):
        return 0
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=src)
    n = 0
    new = [o for o in bpy.data.objects if o not in before]
    bpy.context.view_layer.update()
    keep = [o for o in new if o.type == "MESH" and (o.name.startswith("WHEEL_") or o.name.startswith("HUB_"))]
    for o in keep:
        m = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = m
        n += sum(len(p.vertices) - 2 for p in o.data.polygons)
    for o in new:
        if o not in keep:
            bpy.data.objects.remove(o, do_unlink=True)
    return n
