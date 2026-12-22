"""Puts the LC-GT3 v3 together: body panels, openings, aero, glass and wheels, as Blender objects."""
import time

import floor
import front
import palette
import panels
import rear
import sides
import top
import wheels

MODULES = (front, top, sides, rear, floor)
SIDED = ("wing", "cove", "door", "cheek", "quarter", "side_glass", "side_post", "side_rear")     # drawn on the left only


def build(with_wheels=True, only=None):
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
    if with_wheels:
        tris.update(wheels.place(mats))
    return {"triangles": tris, "total": sum(tris.values())}
