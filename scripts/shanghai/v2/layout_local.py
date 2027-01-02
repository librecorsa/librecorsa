"""Ground that differs between the layouts (v2/layout_local.json; the T3 exit: on GP weekend the intermediate
link's mouth is closed, gravelled over and the kerb runs across it; the layouts that use the link keep it paved).

build3d.py cuts every region out of each shared ground surface (the same cut in every layout's build, so the shared
meshes stay identical for the venue split) and fills it per layout: the GP with the region's 'gp' design, every other
layout with what was there. Working frame in, working frame out (build3d converts to metres)."""

import json
from pathlib import Path
import numpy as np
from shapely import wkt
from shapely.geometry import Polygon
from shapely.ops import unary_union
import ground as GND

V2 = Path(__file__).resolve().parent
SPEC = json.loads((V2 / "layout_local.json").read_text()) if (V2 / "layout_local.json").exists() else {"regions": []}


def _band(N, road, side, s0, s1, d0, d1, step=0.5):
    """ground.py's edge band with square ends (no rounding: the regions and the paint steps have sharp corners)"""
    C, S, L = GND._frame(N, road)
    W = np.array(N["roads"][road]["width"], float)
    sg = 1.0 if side == "left" else -1.0
    ss = np.arange(s0, s1 + 1e-9, step)
    ss[-1] = s1
    c = np.stack([np.interp(ss, S, C[:, j]) for j in (0, 1)], 1)
    n = np.stack([np.interp(ss, S, L[:, j]) for j in (0, 1)], 1)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    hw = np.interp(ss, S, W) / 2
    a = c + sg * n * (hw + GND._knots(d0, ss))[:, None]
    b = c + sg * n * (hw + GND._knots(d1, ss))[:, None]
    return Polygon(np.r_[a, b[::-1]]).buffer(0)


def regions(N):
    """[(id, region polygon, spec)] in the working frame"""
    return [(r["id"], _band(N, r.get("road", "GP"), r["side"], r["s0"], r["s1"], r["d0"], r["d1"]), r) for r in SPEC["regions"]]


def gp_design(N, r):
    """the GP's design of region r: {'fill': material key, 'paint': {material: polygon}, 'thin': (name, rgb, polygon) or None}
    (working frame; build3d clips it to the region less the GP road and this build's kerbs)"""
    g = r["gp"]
    side = r["side"]
    road = r.get("road", "GP")
    paint = {}
    for p in g.get("paint", []):
        paint.setdefault(p["material"], []).append(_band(N, road, side, p["s0"], p["s1"], p["d0"], p["d1"]))
    paint = {k: unary_union(v).buffer(0) for k, v in paint.items()}
    thin = None
    if g.get("thin"):
        t = g["thin"]
        thin = (t["name"], tuple(t["rgb"]), wkt.loads(N["roads"][t["road"]]["poly"]).buffer(0))
    return {"fill": g["fill"], "paint": paint, "thin": thin, "keep": set(g.get("keep", []))}
