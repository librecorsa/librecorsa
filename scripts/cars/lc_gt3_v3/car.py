"""Puts the LC-GT3 v3 together: body panels, openings, aero, glass and wheels, as Blender objects."""
import time

import bpy

import bay_air
import bay_engine
import bay_frame
import bay_tub
import blocks
import cabin_cage
import cabin_dash
import cabin_doors
import cabin_kit
import cabin_nets
import cabin_pedals
import cabin_rear
import cabin_roof
import cabin_seat
import cabin_shell
import cabin_switches
import cockpit
import diffuser
import floor
import front
import hardware
import paint_map
import palette
import panels
import rear_lamp
import sides
import sight
import skin
import steering
import tail
import top
import underbody
import wheels
import wing
import wiper

CABIN = (cabin_shell, cabin_doors, cabin_roof, cabin_cage, cabin_dash, cabin_switches, cabin_pedals, cabin_seat, cabin_nets, cabin_kit, cabin_rear)
BAY = (bay_tub, bay_air, bay_engine, bay_frame)
MODULES = (front, top, sides, tail, rear_lamp, diffuser, wing, hardware, floor, underbody) + BAY + CABIN
SIDED = ("wing", "cove", "door", "cheek", "quarter", "side_glass", "side_post", "side_rear")     # drawn on the left only


def build(with_wheels=True, only=None):
    """`only`: names of panels to cut and modules to run (front, top, sides, tail, hardware, wiper, floor, ...), while working on them"""
    mats = palette.materials()
    t = time.time()
    L = panels.shut_lines(front)
    modules = {m.__name__: m for m in MODULES if only is None or m.__name__ in only}
    H = {}
    for m in modules.values():
        for name, (loops, edges) in (m.holes(L) if hasattr(m, "holes") else {}).items():
            H.setdefault(name, []).extend(loops)
            H.setdefault(name + "_edges", []).extend(edges)
    print("lines and openings", round(time.time() - t, 1), "s", flush=True)
    P = panels.build_panels(L, H, front, only)
    for name in SIDED:
        if name in P:
            P[name].both()
    print("panels", round(time.time() - t, 1), "s", flush=True)
    for name, m in modules.items():
        m.build(P, L)
        print(name, round(time.time() - t, 1), "s", flush=True)
    if paint_map.LAYOUT or only is None:
        for name, row in paint_map.lay(P).items():
            print("paint", name, *row, flush=True)
    if any(name.startswith("bay_") for name in P):
        sight.light(P, [name for name in P if name.startswith("bay_")])
        print("the bay's light", round(time.time() - t, 1), "s", flush=True)
    if only is None:
        belts = {name: P.pop(name) for name in ("cabin_belts", "cabin_belts_worn") if name in P}          # (one of them hides the other)
        gone = sight.drop_hidden(P, keep=(panels.PAINT,), whole=("cabin_dash", "cabin_doors", "cabin_shell", "cabin_switches"))      # (these are right before the driver)
        P.update(belts)
        print("out of sight", sum(gone.values()), gone, round(time.time() - t, 1), "s", flush=True)
    tris = {}
    for name, p in P.items():
        if p.n:
            o = blocks.weave(p, None if name.startswith("cabin_") else skin.WOVEN).emit(mats)
            tris[name] = len(o.data.polygons)
            if name.startswith("MIRROR_"):
                o["mirror"] = {"node": name, "kn5": []}          # the game draws a live picture on these
    if with_wheels:
        tris.update(wheels.place(mats))
    if only is None or "wiper" in only:
        tris["wiper"] = wiper.place(mats)
    if only is None or "steering" in only:
        made, lights = steering.place(mats)
        tris.update(made)
        root = bpy.data.objects.new("CAR", None)
        bpy.context.scene.collection.objects.link(root)
        cowl = sorted(k for k in P if k.startswith("REVLED_COWL"))
        for k, v in cockpit.extras([cockpit.rev_light(n, i, len(cowl)) for i, n in enumerate(cowl)] + lights).items():
            root[k] = v
    return {"triangles": tris, "total": sum(tris.values())}
