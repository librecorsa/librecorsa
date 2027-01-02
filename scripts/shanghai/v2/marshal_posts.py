"""Marshal posts: the FIA's 56 posts of the 2026 Chinese GP (data/fia_posts.json, read off the Red Zone map:
27 manned sector posts, 29 post positions), each standing just behind the barrier on its side of the track.

The game puts its marshals (two per post) and its trackside flag panels at a circuit's own posts, found by material name
(src/lib/render/marshal-stations.ts POST_RE: "Marshal_Post"); without posts it guesses spots from the samples' barrier
distances and they ended up between barrier rows and in the grass (in game, T2).

Placement: the map position (s, lat along our GP), moved back behind the nearest barrier on that side when the map puts
it in front of it (map / fit error), then checked clear of every barrier line (1.6 m) and of all paving; a post that
finds no clear spot within 6 m behind and +-8 m along, or has no barrier on its side (open run-off), is left out
(printed): nothing ever stands in the run-off.
"""

import json
from pathlib import Path
import numpy as np
from scipy.spatial import cKDTree
import shapely
from shapely import wkt

V2 = Path(__file__).resolve().parent
DATA = V2.parent / "data"
UP = np.array([0.0, 1.0, 0.0])
BEHIND = 5.2  # pole behind the barrier face (m), on the grass past the paved strip: the marshals stand 2 m in front of it, on the paving, clear of tyres and fence
AT = {"MP1": (-256.9, -273.9)}  # true metres: right behind T1's fence, not out on the carpet before the stand (race week 2024 from the air)
CLEAR = 1.6  # from any barrier line (m)

FIXED = [("MP1.3", (-536.1, -88.9), (-520.0, -100.5))]  # post, where it stands, what it faces (working frame): inside T1, s 566


def place():
    """[(id, kind, centre xyz glTF metres, facing unit vector towards the track (glTF))]"""
    import ground as GND, frame as FR

    N = json.loads((V2 / "out/roads2d.json").read_text())
    C, S, L = GND._frame(N, "GP")
    W = np.array(N["roads"]["GP"]["width"], float)
    Cm = FR.to_m(C)
    Lm = FR.to_m(C + L) - Cm
    Lm /= np.linalg.norm(Lm, axis=1, keepdims=True)
    paved = shapely.union_all([FR.mgeom(wkt.loads(N["network"])), FR.mgeom(GND.build(N).get("runoff_worn")).buffer(0)])
    shapely.prepare(paved)  # nor on a marshals' track
    lines = json.loads((V2 / "out/barrier_lines.json").read_text())
    BP = np.vstack([np.c_[np.array(r["pts"])[:, 0], -np.array(r["pts"])[:, 2]] for r in lines])
    TB = cKDTree(BP)
    posts = json.loads((DATA / "fia_posts.json").read_text())["posts"]
    out, miss = [], []
    MOVED = {"MP11": (3119.0, 14.6)}  # read off the footage instead (pf_066-pg_004): just behind the orange wall
    walls_ = shapely.union_all(
        [shapely.LineString(np.c_[np.array(r["pts"])[:, 0], -np.array(r["pts"])[:, 2]]) for r in lines if len(r["pts"]) > 1]
    )
    D_ = GND.build(N)
    hard = shapely.union_all(
        [paved]
        + [FR.mgeom(D_[k]).buffer(0) for k in ("concrete", "runoff_asphalt", "runoff_dark", "gravel", "paving") if k in D_]
        + [FR.mgeom(shapely.Polygon(l["pts"])).buffer(0) for l in json.loads((V2 / "ground.json").read_text()).get("lanes", [])]
    )
    shapely.prepare(hard)
    import buildings as BLD

    hard2 = shapely.union_all([paved, BLD.footprints().buffer(1.0)])
    shapely.prepare(hard2)
    hard3 = shapely.union_all(
        [FR.mgeom(wkt.loads(N["roads"][k]["poly"])).buffer(0) for k in N["roads"] if not k.startswith("SR_")] + [BLD.footprints()]
    )
    shapely.prepare(hard3)

    def clear(p, strict=True):
        q = shapely.Point(p)
        return (
            walls_.distance(q) >= CLEAR
            and not (hard if strict else paved).intersects(q.buffer(0.5 if strict else 1.9))
            and not hard2.intersects(q.buffer(0.5))
        )

    for fp in posts:
        s, lat = float(fp["s"]) % S[-1], float(fp["lat"])  # lat: + right of the centreline
        if fp["id"] in MOVED:
            s, lat = MOVED[fp["id"]]
        sg = -1.0 if lat >= 0 else 1.0  # along L (+ = left)
        found = soft = last = None
        for ds in (0, 2, -2, 4, -4, 6, -6, 8, -8):
            sv = (s + ds) % S[-1]
            i = int(np.clip(np.searchsorted(S, sv), 0, len(S) - 1))
            n = Lm[i] * sg
            c = Cm[i]
            hw = W[i] / 2
            want = abs(lat)
            # the first barrier on that side along the normal (lines within 0.8 m of the normal ray)
            ray = c + n[None] * np.arange(hw, hw + 60, 0.5)[:, None]
            dd, _ = TB.query(ray)
            hit = np.flatnonzero(dd < 0.8)
            wall = float(np.arange(hw, hw + 60, 0.5)[hit[0]]) if len(hit) else None
            if wall is None:
                continue  # open run-off: never a post out in it (hazard)
            base = wall + BEHIND  # right behind the first wall, never out in the infield
            for back in np.arange(0.0, 6.01, 0.5):
                p = c + n * (base + back)
                if clear(p):
                    found = (p, n, i)
                    break
                if soft is None and clear(p, False):
                    soft = (p, n, i)  # beside the road on a paved yard: only when there is no grass near
                if last is None and walls_.distance(shapely.Point(p)) >= CLEAR * 0.8 and not hard3.intersects(shapely.Point(p).buffer(1.0)):
                    last = (p, n, i)  # right behind the wall on the paved strip, as most real ones stand
            if found:
                break
        found = found or soft or last
        if not found:
            miss.append(fp["id"])
            continue
        p, n, i = found
        h = float(FR.height(p[None])[0])
        if any(np.hypot(p[0] - o[2][0], p[1] + o[2][2]) < 6.0 for o in out):
            continue  # two numbers of the map at one place: one post
        n = n * np.cos(np.radians(50)) + (Cm[min(i + 1, len(Cm) - 1)] - Cm[max(i - 1, 0)]) / np.linalg.norm(
            Cm[min(i + 1, len(Cm) - 1)] - Cm[max(i - 1, 0)]
        ) * np.sin(np.radians(50))  # turned towards the cars that come
        if fp["id"] in AT:
            p = np.array(AT[fp["id"]])
            h = float(FR.height(p[None])[0])
        out.append((fp["id"], fp["kind"], np.array([p[0], h, -p[1]]), np.array([-n[0], 0.0, n[1]])))
    for pid, xy, to in FIXED:  # read off the pole lap: stands behind the wall and its fence, beside the way in
        p, q = FR.to_m(np.array([xy, to], float))
        f = (q - p) / np.linalg.norm(q - p)
        out.append((pid, "post", np.array([p[0], float(FR.height(p[None])[0]), -p[1]]), np.array([f[0], 0.0, -f[1]])))
        miss = [m for m in miss if m != pid]
    print(f"  marshal posts: {len(out)} placed, {len(miss)} without a clear spot {miss}")
    return out


def _box(acc, key, c, f, r, w, d, h):
    """an axis box on the ground at c (bottom centre): w along r, d along f, h up; every face looks outwards, whichever way r is given"""
    hx, hz = r * (w / 2), f * (d / 2)
    P = [c - hx - hz, c + hx - hz, c + hx + hz, c - hx + hz]
    if np.cross(P[1] - P[0], P[2] - P[0]) @ UP < 0:
        P = P[::-1]  # always the same way round: with r on the other side the box was inside out
    for k in range(4):
        a, b = P[(k + 1) % 4], P[k]
        nn = np.cross(b - a, UP)
        nn /= np.linalg.norm(nn)
        nn = nn if nn @ ((a + b) / 2 - c) > 0 else -nn
        a, b = (a, b) if np.cross(b - a, UP) @ nn > 0 else (b, a)
        L_ = float(np.linalg.norm(b - a))
        acc.add(
            key,
            np.array([a, b, b + UP * h, a + UP * h]),
            np.array([nn] * 4),
            np.array([(0, 0), (L_, 0), (L_, h), (0, h)]) / 3.0,
            np.array([[0, 1, 2], [0, 2, 3]]),
        )
    top = [q + UP * h for q in P]
    acc.add(
        key, np.array(P), np.array([-UP] * 4), np.array([(0, 0), (1, 0), (1, 1), (0, 1)], float), np.array([[0, 2, 1], [0, 3, 2]])
    )  # and its underside
    acc.add(key, np.array(top), np.array([UP] * 4), np.array([(0, 0), (1, 0), (1, 1), (0, 1)], float), np.array([[0, 1, 2], [0, 2, 3]]))


def emit(acc):
    """(no cabins or shelters, nobody asked for them) each post is only a slim pole with the digital flag
    panel on top, behind the wall, facing the track. The pole carries "Marshal_Post" (the game's two marshals stand
    2 m in front of it, i.e. behind the wall), the panel "FIADigiFlag" (the game lights it; no poles of its own)."""
    for pid, kind, c, f in place():
        r = np.cross(UP, f)
        r /= np.linalg.norm(r)
        c = c - UP * 0.1
        _box(acc, "marshal_post", c, f, r, 0.09, 0.09, 2.3)  # the pole
        if pid in [q[0] for q in FIXED]:
            from kit_place import _rail

            acc.add("marshal_post", *_rail(c + UP * 2.2 + f * 0.05, c + f * 1.45 + UP * 0.1, 0.05))  # its slanted stay
        _box(acc, "marshal_light", c + UP * 2.25 + f * 0.06, f, r, 1.0, 0.05, 0.7)  # the panel (centre 2.6 m)
