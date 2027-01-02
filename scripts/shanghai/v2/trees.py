"""Trees round the circuit as instanced scenery (scenery/foliage.glb) for the game's loader (scenery-instances.ts):
tiles of 200 m, three levels of detail each. Leaf clusters: tex_src/tree_atlas.png, rendered from Poly Haven's
tree_small_02 (CC0); trunks and crowns are our own geometry. Where trees stand: OpenStreetMap tree rows, parks and beds
(ODbL), ESA WorldCover 2021 tree cover (CC BY 4.0), the paddock garden read by eye.   python trees.py OUT.glb TRACK_DATA.json"""

import io, json, struct, sys
from PIL import Image
from pathlib import Path
import numpy as np, shapely
from shapely.geometry import Polygon, LineString, Point
from shapely.ops import unary_union
from shapely import wkt
import frame as FR

V2 = Path(__file__).resolve().parent
DATA = V2.parent / "data"
TILE = 200.0
LODS = ((0, 0.0), (1, 95.0), (2, 210.0))  # level, from (m)


def _leaf_tone(im):
    """the leaves as grey and dark as the trees round the circuit look from the air in April 2024 (sprint lap 1: 82, 88, 63 in the picture); bark stays"""
    a = np.asarray(im.convert("RGBA")).astype(np.float32)
    c = (a[..., :3] / 255) ** 2.2
    g = np.clip((c[..., 1] - np.maximum(c[..., 0], c[..., 2])) / (c[..., 1] + 1e-4) * 6.0, 0, 1)[..., None]
    k = np.where(
        (np.arange(len(c)) < 0.8 * len(c))[:, None, None],
        np.array([0.88, 0.70, 1.30], np.float32),
        np.array([0.92, 0.84, 1.15], np.float32),
    )
    c = c * (1 - g + g * k)
    a[..., :3] = np.clip(c, 0, 1) ** (1 / 2.2) * 255
    return Image.fromarray(a.round().astype(np.uint8), "RGBA")


def bare_tree(level, r):
    """a leafless poplar, 1 m tall: a trunk and long steep whips (crossed strips, bark of the atlas)"""
    P, N, U, I = [], [], [], []
    n, wd = {0: (13, 0.0030), 1: (10, 0.0036), 2: (6, 0.0055)}[level]

    def strip(a, e, w0, w1):
        d = (e - a) / np.linalg.norm(e - a)
        s1 = np.cross(d, [0.31, 0.95, 0.05])
        s1 /= np.linalg.norm(s1)
        s2 = np.cross(d, s1)
        for q in (s1, s2):
            b = len(P)
            nn = np.cross(d, q) * 0.55 + np.array([0, 0, 0.6])
            nn /= np.linalg.norm(nn)
            for c, w, v in ((a, w0, 0.82), (e, w1, 0.98)):
                for sg in (-1, 1):
                    P.append(c + q * w * sg)
                    N.append(nn)
                    U.append((0.25 + 0.2 * sg, v))
            I.extend([b, b + 1, b + 3, b, b + 3, b + 2])

    top = np.array([0.012, -0.008, 1.0])
    at = lambda h: np.array([0.012 * h, -0.008 * h, h])
    strip(at(0.0), at(0.5), 0.0095, 0.0062)
    strip(at(0.5), top, 0.0062, 0.0022)
    for k in range(n):  # long steep whips from the lower half up, no fine twigs: those only shimmer
        h = 0.10 + 0.62 * (k + r.uniform(0.2, 0.8)) / n
        a = 2.4 * k + r.uniform(-0.4, 0.4)
        l = min(r.uniform(0.34, 0.50), 0.97 - h)
        out = np.array([np.cos(a), np.sin(a), 0.0]) * r.uniform(0.045, 0.085)
        m = at(h + 0.35 * l) + out * 0.72
        e = at(h + l) + out * r.uniform(1.0, 1.3)
        strip(at(h), m, wd, wd * 0.8)
        strip(m, e, wd * 0.8, wd * 0.4)
    g = lambda A: np.asarray(A, np.float32)
    sw = lambda A: np.c_[g(A)[:, 0], g(A)[:, 2], -g(A)[:, 1]]
    return sw(P), sw(N), g(U), np.array(I, np.uint16)


def poplar(level, r, seed):
    """a poplar in young leaf, 1 m tall (2024 walk, 322 s and 418 s): one pale trunk, steep limbs that bend up, long feathery sprays along them with the sky showing through (tex_src/poplar_spray.py)"""
    P, N, U, I = [], [], [], []
    q = np.random.default_rng(seed)
    up = np.array([0, 0, 1.0])
    unit = lambda v: v / np.linalg.norm(v)
    lean = q.uniform(-0.02, 0.02, 2)
    axis = lambda h: np.array([lean[0] * h, lean[1] * h, h])

    def tube(pts, w, m):
        b0 = len(P)
        d = unit(pts[-1] - pts[0])
        s1 = unit(np.cross(d, [0.31, 0.95, 0.05]))
        s2 = np.cross(d, s1)
        for i, (c, w_) in enumerate(zip(pts, w)):
            for j in range(m + 1):
                t = 2 * np.pi * j / m
                o = s1 * np.cos(t) + s2 * np.sin(t)
                P.append(c + o * w_)
                N.append(o)
                U.append((0.51 + 0.47 * i / (len(pts) - 1), 0.956 + 0.040 * j / m))
        for i in range(len(pts) - 1):
            for j in range(m):
                a, b = b0 + i * (m + 1) + j, b0 + (i + 1) * (m + 1) + j
                I.extend([a, a + 1, b + 1, a, b + 1, b])

    def spray(foot, d, l):
        w = l * 0.375 * r.uniform(0.92, 1.25)
        s = unit(np.cross(d, unit(r.normal(0, 1, 3) + [0, 0, 0.2])))
        ctr = foot + d * l / 2
        if np.cross(d, s) @ (ctr - axis(ctr[2]) - [0, 0, 0.05]) < 0:
            s = -s
        b = len(P)
        fl = r.integers(2)
        for a, c in ((0, -1), (1, -1), (1, 1), (0, 1)):
            p = foot + d * l * a + s * w / 2 * c
            m = (p - axis(0.50)) / [0.17, 0.17, 0.46]
            m = m / (np.linalg.norm(m) + 1e-6) * 0.8 + [0, 0, 0.45]
            P.append(p)
            N.append(unit(m))
            U.append((0.502 + 0.496 * a, 0.801 + 0.148 * ((c * (1 if fl else -1) + 1) / 2)))
        I.extend([b, b + 1, b + 2, b, b + 2, b + 3])

    limbs = []
    for k in range(11):
        h = 0.13 + 0.50 * (k + q.uniform(0.1, 0.9)) / 11
        a = 2.39996 * k + q.uniform(-0.3, 0.3)
        o = np.array([np.cos(a), np.sin(a), 0.0])
        top = min(h + q.uniform(0.30, 0.46), 0.95 - 0.05 * q.random())
        R = q.uniform(0.11, 0.165) * (1.0 if h < 0.45 else 0.75)
        limbs.append([axis(h), axis(h + 0.40 * (top - h)) + o * R * 0.68, axis(top) + o * R])
    limbs.append([axis(0.45), axis(0.72), axis(0.93)])
    if level < 2:
        tube([axis(0.0), axis(0.04), axis(0.35), axis(0.92)], (0.0155, 0.0105, 0.0085, 0.0022), 6 if level == 0 else 3)
        if level == 0:
            [tube(L, (0.0046, 0.0034, 0.0012), 3) for L in limbs[:-1]]
    n, l0 = {0: (13, 0.140), 1: (5, 0.235), 2: (2, 0.400)}[level]
    for L in limbs:
        for i in range(n):
            u = 0.16 + 0.80 * (i + r.uniform(0.1, 0.9)) / n if level < 2 else 0.10 + 0.42 * i
            c, d = (L[0] + (L[1] - L[0]) * u * 2, unit(L[1] - L[0])) if u < 0.5 else (L[1] + (L[2] - L[1]) * (u * 2 - 1), unit(L[2] - L[1]))
            a = r.uniform(0, 2 * np.pi)
            side = np.array([np.cos(a), np.sin(a), 0.0])
            g = r.uniform(0.30, 0.85) * (1 - 0.55 * u) * (1.0 if level < 2 else 0.35)
            spray(c, unit(d + side * g + up * 0.10), min(l0 * r.uniform(0.80, 1.15), (1.0 - c[2]) * 1.05 + 0.02))
    g = lambda A: np.asarray(A, np.float32)
    sw = lambda A: np.c_[g(A)[:, 0], g(A)[:, 2], -g(A)[:, 1]]
    return sw(P), sw(N), g(U), np.array(I, np.uint16)


def tree(kind, level, seed):
    """trunk (P, N, UV, I) and leaves (P, N, UV, I) of a unit tree: 1 m tall, crown shaped by kind"""
    r = np.random.default_rng(seed)
    if kind == "bare":
        return bare_tree(level, r)
    if kind == "poplar":
        return poplar(level, r, seed)
    crown = {
        "round": (0.60, 0.40, 0.36, 0.40),
        "tall": (0.60, 0.21, 0.21, 0.42),
        "bush": (0.50, 0.62, 0.62, 0.50),
        "young": (0.67, 0.135, 0.135, 0.33),
        "olive": (0.50, 0.45, 0.45, 0.50),
        "camphor": (0.52, 0.52, 0.52, 0.49),
        "poplar": (0.57, 0.165, 0.165, 0.43),
        "redwood": (0.54, 0.19, 0.19, 0.45),
    }[kind]  # centre z, radii x y z
    cz, rx, ry, rz = crown
    n = {0: 120, 1: 34, 2: 10}[level]
    size = {0: 0.27, 1: 0.45, 2: 0.80}[level] * (
        1.35
        if kind in ("bush", "olive")
        else 0.85
        if kind == "tall"
        else 0.62
        if kind == "young"
        else 0.45
        if kind == "poplar"
        else 0.62
        if kind == "redwood"
        else 1.0
    )
    n = (
        n // 2
        if kind == "young"
        else {0: 132, 1: 44, 2: 14}[level]
        if kind == "redwood"
        else {0: 99, 1: 36, 2: 12}[level]
        if kind == "poplar"
        else n
    )
    # lobes: the crown is a few overlapping masses, not one ball (the same ones at every level)
    q = np.random.default_rng(seed)
    lob = [(q.normal(0, 1, 3)) for _ in range(6)]
    lob = np.array([l / np.linalg.norm(l) for l in lob]) * 0.42
    P, N, U, I = [], [], [], []
    for k in range(n):
        d = r.normal(0, 1, 3)
        d /= np.linalg.norm(d)
        c = lob[k % 6] + d * (0.56 * r.uniform(0.55, 1.0) ** 0.5)
        c[2] = max(c[2], -0.85)
        ctr = np.array([0, 0, cz]) + c * [rx, ry, rz]
        out = c / (np.linalg.norm(c) + 1e-6)
        s = size * r.uniform(0.8, 1.2) * 0.5
        if kind == "redwood":  # a slim cone in tiers, branches to the foot, a sharp tip (walk 540 s)
            h = 1 - ((k + 0.5) / n) ** 0.62
            ang = k * 2.39996 + r.uniform(-0.4, 0.4)
            R = rx * (1 - h) ** 0.8 * (0.86 + 0.14 * np.sin(h * 44))
            q_ = R * r.uniform(0.35, 0.95) ** 0.5
            ctr = np.array([np.cos(ang) * q_, np.sin(ang) * q_, 0.10 + 0.87 * h])
            s = size * (1.12 - 0.80 * h) * 0.5
        elif kind == "poplar":  # many upright shoots of unequal height side by side (walk 316 s)
            j = k % 9
            ang = j * 2.39996
            q_ = rx * 0.95 * ((j + 0.4) / 9) ** 0.5
            top = 1.0 - 0.20 * ((j * 0.618) % 1.0)
            h = (k // 9 + r.uniform(0.2, 0.8)) / (n / 9)
            z_ = 0.17 + (top - 0.17) * h
            q2 = q_ * (0.42 + 0.78 * h - 0.18 * h * h)
            ctr = np.array([np.cos(ang) * q2, np.sin(ang) * q2, z_]) + r.normal(0, 0.012, 3)
            s = size * (1.05 - 0.66 * h) * 0.5
        a = r.uniform(0, 2 * np.pi) if level < 2 else np.pi * k / n
        tilt = r.uniform(-0.6, 0.6) if level < 2 else r.uniform(-0.15, 0.15)
        u = np.array([np.cos(a), np.sin(a), 0])
        v = np.array([-np.sin(a) * np.sin(tilt), np.cos(a) * np.sin(tilt), np.cos(tilt)])
        rl = r.uniform(-0.5, 0.5)
        u, v = u * np.cos(rl) + v * np.sin(rl), v * np.cos(rl) - u * np.sin(rl)
        if np.cross(u, v) @ (ctr - [0, 0, cz - 0.1]) < 0:
            u = -u  # fronts outward: a back face is lit from below and reads black
        cell = r.integers(4)
        ux, uy = (cell % 2) * 0.5, (cell // 2) * 0.5
        fl = r.integers(2)
        b = len(P)
        fine = (
            level < 2 and kind in ("poplar", "tall") or level == 0 and kind in ("round", "camphor", "rust", "redwood")
        )  # all four sprays on one leaf: half the leaf size, no blotches from 30 m on
        if fine:
            ux = uy = 0.0
            ud = r.integers(2) if kind != "poplar" else 0
        for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            p = ctr + (u * sx + v * sy) * s
            m = (p - [0, 0, cz - 0.12]) / [rx, ry, rz]
            m = m / (np.linalg.norm(m) + 1e-6) * 0.8 + np.array([0, 0, 0.45])
            P.append(p)
            N.append(m / np.linalg.norm(m))
            tx = (sx * (-1 if fl else 1) + 1) / 2
            ty = (1 - sy) / 2
            U.append(
                (0.004 + tx * 0.992, (0.004 + (1 - ty if ud else ty) * 0.992) * 0.8)
                if fine
                else (ux + 0.004 + tx * 0.492, (uy + 0.004 + ty * 0.492) * 0.8)
            )
        I += [b, b + 1, b + 2, b, b + 2, b + 3]
    tp, tn, tu, ti = [], [], [], []
    if kind not in ("bush", "olive"):
        m = {0: 6, 1: 3, 2: 3}[level]
        H = [(0.0, 0.026), (0.05, 0.018), (0.30, 0.014), (0.62, 0.007)] if level < 2 else [(0.0, 0.02), (0.55, 0.008)]
        lean = r.uniform(-0.03, 0.03, 2)
        for h, w in H:
            for j in range(m + 1):
                t = 2 * np.pi * j / m
                tp.append((np.cos(t) * w + lean[0] * h, np.sin(t) * w + lean[1] * h, h))
                tn.append((np.cos(t), np.sin(t), 0))
                tu.append((0.02 + 0.45 * j / m, 0.81 + 0.18 * h / H[-1][0]))
        for i in range(len(H) - 1):
            for j in range(m):
                a, b = i * (m + 1) + j, (i + 1) * (m + 1) + j
                ti += [a, a + 1, b + 1, a, b + 1, b]
        if level == 0:  # main limbs into the lobes
            shoots = [
                (
                    np.array([0, 0, 0.14 + 0.03 * j]),
                    np.array(
                        [
                            np.cos(j * 2.39996) * rx * 0.98 * ((j + 0.4) / 9) ** 0.5,
                            np.sin(j * 2.39996) * rx * 0.98 * ((j + 0.4) / 9) ** 0.5,
                            0.96 - 0.20 * ((j * 0.618) % 1.0),
                        ]
                    ),
                )
                for j in (1, 3, 4, 6, 7, 8)
            ]  # a poplar's limbs run up its shoots
            for l in shoots if kind == "poplar" else lob[:4]:
                a = np.array([lean[0] * 0.3, lean[1] * 0.3, 0.30])
                e = np.array([0, 0, cz]) + l * [rx, ry, rz] * 1.1 if kind != "poplar" else l[1]
                a = a if kind != "poplar" else l[0]
                d = e - a
                s1 = np.cross(d, [0, 0, 1.0])
                s1 /= np.linalg.norm(s1)
                s2 = np.cross(d, s1)
                s2 /= np.linalg.norm(s2)
                b = len(tp)
                for c, w in ((a, 0.011), (e, 0.004)):
                    for j in range(5):
                        t = 2 * np.pi * j / 4
                        o = s1 * np.cos(t) + s2 * np.sin(t)
                        tp.append(c + o * w)
                        tn.append(o)
                        tu.append((0.55 + 0.1 * j, 0.82 if w > 0.01 else 0.98))
                for j in range(4):
                    x, y = b + j, b + 5 + j
                    ti += [x, y + 1, x + 1, x, y, y + 1]
    g = lambda A: np.asarray(A, np.float32)
    sw = lambda A: np.c_[g(A)[:, 0], g(A)[:, 2], -g(A)[:, 1]] if len(A) else np.zeros((0, 3), np.float32)  # z up -> y up
    if level == 2:
        tp, tn, tu, ti = [], [], [], []
    k = len(tp)
    return (
        sw(tp + P),
        sw(tn + N),
        g(tu + U),
        np.array(ti + [i + k for i in I], np.uint16),
    )  # one mesh, one material: trunk and leaves share the atlas


def spots(seed=21):
    """(x, y working frame, height m, kind) of every tree"""
    r = np.random.default_rng(seed)
    S = json.loads((DATA / "site_osm.json").read_text())
    N = json.loads((V2 / "out/roads2d.json").read_text())
    L = np.load(DATA / "landcover.npz")
    OSM = json.loads((DATA / "buildings_osm.json").read_text())["ways"]
    inv = np.linalg.inv(FR.MM.T)
    work = lambda P: (np.asarray(P, float) - FR.MC) @ inv
    G = json.loads((V2 / "ground.json").read_text())
    site = [Polygon(a["pts"]).buffer(0) for a in G["areas"] if a["material"] in ("water", "concrete")]
    paved = wkt.loads(N["network"]).buffer(0)
    C = np.array(N["roads"]["GP"]["centre"], float)
    W = LineString(np.r_[C, C[:1]])
    bld = [Polygon(work(w["pts"])).buffer(2.0) for w in OSM.values()]
    import buildings as BLD

    bld.append(shapely.transform(BLD.footprints(), work).buffer(2.0))  # what is really built
    walls = json.loads((V2 / "out/barriers_working.json").read_text()) if (V2 / "out/barriers_working.json").exists() else []
    # never inside the walls: nothing nearer than 24 m to the lap's centre line, nothing on paving, water, buildings
    no = unary_union([paved.buffer(2.2), W.buffer(24.0)] + bld)
    hard = unary_union(site)
    full = unary_union([no, hard])
    shapely.prepare(full)
    shapely.prepare(no)
    # where the race onboards show open sky or bare banks: no trees (T8-T9 left pf_009-021, T13 outside pg_029-041, T14 outside ph_013-029)
    bare = [
        Polygon(q)
        for q in (
            [(-330, 395), (-20, 395), (-20, 300), (30, 300), (60, 470), (-60, 560), (-330, 480)],
            [
                (-470, 760),
                (-420, 900),
                (-330, 1010),
                (-150, 1010),
                (-40, 920),
                (40, 760),
                (-40, 760),
                (-160, 900),
                (-330, 900),
                (-395, 760),
            ],
            [(520, -170), (600, -90), (760, -140), (760, -420), (440, -420), (440, -290), (590, -330)],
            [(-440, 880), (-380, 1060), (-120, 1070), (40, 960), (120, 760), (60, 690), (0, 690), (-60, 800), (-160, 940), (-330, 950)],
            [(-780, 640), (-700, 625), (-640, 560), (-590, 500), (-540, 470), (-470, 560), (-560, 760), (-780, 800)],
            [
                (-1000, 900),
                (-1000, 1900),
                (1000, 1900),
                (1000, 640),
                (130, 700),
                (40, 960),
                (-120, 1070),
                (-380, 1060),
                (-440, 880),
            ],  # nothing on the horizon beyond T13 (pg_029-049)
            [(-20, 700), (420, -40), (760, -140), (1050, 200), (1000, 700), (40, 960)],
            [(-372, 130), (-478, 126), (-478, 172), (-440, 186), (-385, 186)],
            [(-400, 0), (-398, 126), (-334, 126), (-343, 62), (-362, 45), (-362, 8)],
        )
    ]  # the white tents stand open to the track there (pe_072-082)
    bare = unary_union(bare)
    shapely.prepare(bare)
    out = []

    def add(P, h, kind, mask=full, gap=0.0):
        P = np.asarray(P, float).reshape(-1, 2)
        if not len(P):
            return
        ok = ~shapely.contains_xy(mask, P[:, 0], P[:, 1]) & ~shapely.contains_xy(bare, P[:, 0], P[:, 1])
        P = P[ok]
        hh = r.uniform(*h, len(P))
        out.extend((p[0], p[1], q, kind) for p, q in zip(P, hh))

    def fill(g, step):
        x0, y0, x1, y1 = g.bounds
        X, Y = np.meshgrid(np.arange(x0, x1, step), np.arange(y0, y1, step))
        P = np.c_[X.ravel(), Y.ravel()] + r.uniform(-0.38, 0.38, (X.size, 2)) * step
        return P[shapely.contains_xy(g, P[:, 0], P[:, 1])]

    def along(P, step):
        l = LineString(P)
        return np.array([l.interpolate(t).coords[0] for t in np.arange(step / 2, l.length, step)])

    pav = [
        Polygon(work(w["pts"])).buffer(0) for w in OSM.values() if w["tags"].get("height") == "5.5" and w["tags"].get("building") == "yes"
    ]
    garden = unary_union(pav).buffer(26).buffer(-14).buffer(0)
    water = unary_union([Polygon(a["pts"]).buffer(0) for a in G["areas"] if a["material"] == "water"])
    ring = garden.difference(water.buffer(0.8)).difference(unary_union(pav).buffer(1.5))
    add(fill(ring, 5.0), (6.5, 10.5), "round", no)
    add(fill(ring, 4.0), (1.4, 2.6), "bush", no)
    for f in S["features"]:
        if f["kind"] == "tree_row":
            add(along(f["pts"], 7.0), (7.0, 10.0), "round", no)
        elif f["kind"] == "green" and f["closed"] and f["d"] < 700 and len(f["pts"]) > 3 and "Section" not in f["tags"].get("name:en", ""):
            g = Polygon(f["pts"]).buffer(0)
            add(fill(g, 9.0), (6, 12), "round")
            add(fill(g, 11.0), (1.5, 3), "bush")
        elif f["kind"] == "water" and f["closed"] and f["d"] < 420 and len(f["pts"]) > 3:  # planted banks
            b = Polygon(f["pts"]).buffer(5.0).exterior
            add(along(np.array(b.coords), 9.0), (6, 10), "round")
    # the paddock's end of it as seen from T3 (pd_049-056): a hedge of 3-4 m with two tall pines in it, a rounded clump 5-6 m high beyond the second one
    west = Polygon([(-360, 27), (-360, 90), (-300, 90), (-300, 55), (-325, 40), (-335, 27)])
    south = Polygon([(-360, 27), (-335, 27), (-290, 34), (-235, 40), (-235, 5), (-360, 5)])
    nw = [
        (-351, 41, 13.4),
        (-344.5, 46.5, 12.3),
        (-349, 12.5, 12.9),
    ]  # places and heights off pe_004-010 with the cameras set on the wall ends and the tower
    out[:] = [
        (x, y, 2.9 + 0.33 * (h - 6.5) if west.contains(Point(x, y)) else 4.6 + 0.42 * (h - 6.5), k)
        if k == "round" and (west.contains(Point(x, y)) or south.contains(Point(x, y)))
        else (x, y, h, k)
        for x, y, h, k in out
        if min(np.hypot(x - q[0], y - q[1]) for q in nw) > 3.0
    ]
    out.extend((x, y, h, "round") for x, y, h in nw)
    add(
        fill(west.union(Polygon([(-360, 6), (-360, 27), (-343, 27), (-343, 6)])).intersection(ring), 3.0), (4.3, 5.9), "olive", no
    )  # the olive-yellow hedge round its west end, 5.5-6 m
    import banks  # the hedge row along the top of the T3-T5 bank (pe_021, pe_027)

    P = banks.crest()
    d = shapely.distance(shapely.points(P), W)
    k = (d < 52) & (r.random(len(P)) < 0.30)
    add(P[k], (2.2, 3.4), "bush", no)
    lc, x0, y0, c = L["cls"], float(L["x0"]), float(L["y0"]), float(L["cell"])
    yy, xx = np.nonzero(lc == 10)
    P = np.c_[x0 + (xx + 0.5) * c, y0 + (yy + 0.5) * c]
    d = shapely.distance(shapely.points(P), W)
    near = (d < 420) & (r.random(len(P)) < np.where(d < 130, 1.0, 0.30))
    far = (d >= 420) & (d < 1500) & (r.random(len(P)) < 0.09)  # the race-week horizon is low and sparse (pg_048-054, pf_050)
    j = lambda Q: Q + r.uniform(-4.6, 4.6, Q.shape)
    add(j(P[near]), (7, 12), "round")
    k = near & (r.random(len(P)) < 0.6)
    add(j(P[k]), (9, 14), "tall")
    add(j(P[near]), (2, 4), "bush")
    add(j(P[far]), (6, 10), "round")
    k = far & (r.random(len(P)) < 0.4)
    add(j(P[k]), (8, 12), "tall")
    # far beyond the back straight: the low tree line at the towers' feet, seen from T8-T10 (pe_097-pf_037); hidden from the straight by its bank
    q = np.concatenate(
        [along([(180, 1060), (330, 900), (560, 520), (740, 160), (880, -110)], 7.0) + r.uniform(-9, 9, (1, 2)) for _ in range(2)]
    )
    q = q + r.uniform(-6, 6, q.shape)
    q = q[r.random(len(q)) < 0.55]
    q = np.concatenate([q, np.array([-660, 885]) + r.normal(0, 1, (12, 2)) * (26, 9)])
    q = q[~shapely.contains_xy(no, q[:, 0], q[:, 1])]
    out.extend((p[0], p[1], h, "round") for p, h in zip(q, r.uniform(5, 7.5, len(q))))
    # the canal's banks left of the T10-T11 straight: trees hide the sheds behind (pf_041-050, satellite)
    cl = lambda P, h, kind="round": out.extend(
        (p[0], p[1], q, kind) for p, q in zip(P, r.uniform(*h, len(P))) if not shapely.contains_xy(no0, p[0], p[1])
    )
    no0 = paved.buffer(2.2)
    shapely.prepare(no0)
    # what stands along the canal left of the T10-T11 straight, plan read off the 2025 aerial, heights off pf_044-057: two thick groves, a hedge
    # and low bushes between them, a row of bare poplars on the far bank
    from edge_line import off as _off

    lft = lambda q: np.array(_off("L", q))
    gap = Polygon(
        np.r_[lft([[2745, 12], [2800, 12], [2900, 9], [3050, 9]]), lft([[2745, 62], [2800, 62], [2900, 62], [3050, 62]])[::-1]]
    ).buffer(0)
    out[:] = [t for t in out if not gap.contains(Point(t[0], t[1]))]
    wet = water.buffer(0.3)
    wood = lambda q: Polygon(q).buffer(0).difference(wet)
    ga = wood(
        [
            (-101, 490),
            (-92.5, 491),
            (-88, 485),
            (-84, 478),
            (-81, 470),
            (-82, 464),
            (-87, 460),
            (-95, 460),
            (-104, 466),
            (-105.5, 470),
            (-97, 473),
            (-96, 478),
            (-100, 485),
        ]
    )
    gc = wood(
        [
            (-198, 656),
            (-193, 657),
            (-180, 652),
            (-179, 642),
            (-171, 635),
            (-166, 631),
            (-162, 622),
            (-158, 617),
            (-156, 607),
            (-160, 602.5),
            (-165, 603),
            (-170, 608),
            (-174, 616),
            (-180, 619),
            (-186, 617),
            (-190, 624),
            (-189, 634),
            (-190, 648),
        ]
    )
    for g, e, h in ((ga, (-96, 491), (5.8, 7.0)), (gc, (-178, 652), (5.9, 7.0))):
        p = fill(g, 2.9)
        hh = r.uniform(*h, len(p)) * np.clip(0.70 + np.linalg.norm(p - e, axis=1) / 45.0, 0.70, 1.0)
        out.extend((u[0], u[1], k_, "round") for u, k_ in zip(p, hh))
        cl(fill(g, 4.0), (1.8, 2.8), "bush")
    out.extend(
        [(-133, 487, 6.2, "round"), (-138, 495, 5.0, "round"), (-147, 491, 6.8, "round"), (-151, 497, 6.0, "round")]
    )  # the few round trees beyond the canal's end
    cl(fill(wood([(-119, 527), (-113.5, 529), (-98, 500), (-101, 497)]), 2.2), (1.6, 2.4), "bush")
    cl(fill(wood([(-147, 571), (-142, 573), (-131, 559), (-135, 556)]), 2.6), (2.0, 2.9), "bush")
    cl(fill(wood([(-156, 601), (-152, 602), (-143.5, 584), (-147, 583)]), 2.6), (1.8, 2.6), "bush")
    far = [(-199, 624), (-192, 607), (-184, 593), (-179, 584), (-174, 573), (-171, 562), (-162, 548), (-158, 536), (-152, 522), (-146, 508)]
    for o in (-2.6, 2.6):
        q = along(np.array(far, float) + o, 4.6)
        q = q + r.uniform(-1.1, 1.1, q.shape)
        out.extend((u[0], u[1], h, "bare") for u, h in zip(q, r.uniform(7.5, 10.0, len(q))) if not wet.contains(Point(u)))
    cl(along(np.array(far, float) + 1.5, 3.4) + r.uniform(-1.4, 1.4, (1, 2)), (1.6, 2.6), "bush")
    # the wood outside T8 beyond its spectator path, by the fifth entrance: leafless in March but for one clump of evergreens and a low copse (pf_002-010, satellite)
    for q, st, h, k_ in (
        ([(-221, 492), (-208, 493), (-206, 504), (-213, 506), (-221, 502)], 3.4, (7.6, 9.0), "round"),
        ([(-185, 499), (-163, 500), (-161, 507), (-172, 510), (-185, 508)], 3.2, (3.9, 4.8), "round"),
        ([(-279, 458), (-264, 461), (-246, 480), (-223, 487), (-223, 501), (-248, 497), (-268, 480), (-279, 468)], 4.0, (5.5, 8.0), "bare"),
        ([(-204, 493), (-186, 494), (-187, 508), (-203, 506)], 3.4, (5.0, 6.5), "bare"),
    ):
        p = fill(wood(q), st)
        out.extend((u[0], u[1], hh, k_) for u, hh in zip(p, r.uniform(*h, len(p))) if not no0.contains(Point(u)))
    # the avenue behind the back straight's spectator paths: the row of big round trees over T10's exit wall (pf_034-038, satellite)
    for o in (-5.0, 5.0):
        q = along(np.array([(92, 705), (118, 648), (134, 608), (152, 572), (172, 535), (196, 490)]) + o, 7.0)
        cl(q + r.uniform(-1.2, 1.2, q.shape), (8.0, 10.5))
    # the young trees on the T4-T5 bank, 4 m tall: along its top at first, from s 1250 down the slope to the wall's back at s 1390
    # (trunks and tops crossed with the bank in pe_024-032; where the crowd stood is empty grass)
    q = np.r_[
        _off(
            "L",
            [[1186, 46], [1220, 45.5], [1245, 43.5], [1262, 39.5], [1284, 32.5], [1310, 26.8], [1330, 24.0], [1352, 22.8], [1364, 21.5]],
        )[::2],
        [(-676, 288)],
    ]
    end = q[-1]
    for o in (-2.4, 0.0, 2.4):
        l = LineString(q + np.array([o * 0.85, o * 0.5]))
        p = np.array([l.interpolate(t).coords[0] for t in np.arange(0.4 + 0.6 * (o == 0), l.length, 1.7)])
        p = p + r.uniform(-0.6, 0.6, p.shape)
        hh = r.uniform(3.7, 4.6, len(p)) * np.interp(np.linalg.norm(p - end, axis=1), [0, 25, 75], [0.62, 0.74, 1.0])
        out.extend((u[0], u[1], h, "young") for k, (u, h) in enumerate(zip(p, hh)) if not shapely.contains_xy(no0, u[0], u[1]))
    # the few low bushes along the top of the T13 exit bank (satellite; dark specks on the skyline in pg_044-058)
    out.extend(
        (x, y, h, "bush")
        for x, y, h in (
            (-40, 814, 1.5),
            (-9, 802, 1.7),
            (3, 778, 1.4),
            (-6, 748, 1.5),
            (21, 742, 1.4),
            (22, 696, 1.5),
            (33, 716, 1.4),
            (51, 680, 1.5),
            (51, 631, 1.5),
            (60, 656, 1.7),
            (67, 624, 1.4),
        )
    )
    # the trees along the road behind the T6-T7 bank, seen over it (pe_042-056; places from satellite, heights): two pines, a grove
    # by the small lake, a low row rising to one round crown, one round crown further on; the ones by the far pond are lower than they were
    out = [
        (x, y, h * (0.75 if -645 < x < -535 and 762 < y < 860 else 1.0), "bare" if -645 < x < -535 and 762 < y < 860 and k != "bush" else k)
        for x, y, h, k in out
        if not (-336 < x < -308 and 84 < y < 103)
    ]  # (no trees on the lot north of the garden, satellite)
    out.extend(
        (
            (-680, 698, 9.1, "tall"),
            (-676, 695, 9.0, "tall"),
            (-673, 689, 7.4, "round"),
            (-667, 684, 7.6, "round"),
            (-660, 681, 7.8, "round"),
            (-655, 687, 8.8, "round"),
            (-649, 690, 8.6, "round"),
            (-652, 681, 8.0, "round"),
            (-664, 690, 7.7, "round"),
            (-657, 693, 8.4, "round"),
            (-670, 694, 7.6, "round"),
            (-608, 645, 5.4, "round"),
            (-603, 637, 5.2, "round"),
            (-598, 630, 5.4, "round"),
            (-592, 625, 5.8, "round"),
            (-586, 623, 6.6, "round"),
            (-579, 619, 8.0, "round"),
            (-572, 613, 5.6, "round"),
            (-564, 607, 5.0, "round"),
            (-549, 583, 5.2, "round"),
            (-543, 575, 5.0, "round"),
            (-525, 546, 6.0, "round"),
            (-518, 538, 9.2, "round"),
            (-515, 527, 6.4, "round"),
        )
    )
    # the wood beyond the T7 lake stands 8-10 m tall at its west end and 6-8 m further east, not 12-14 (pe_011-017)
    out = [(x, y, h * (0.78 if x < -440 else 0.62) if -505 < x < -305 and 225 < y < 350 and h > 4 else h, k) for x, y, h, k in out]
    # the two round trees in front of the pit entry's tower (pole lap s 5270-5330)
    B_ = lambda x, y: tuple(work((BLD.O + BLD.E * x + BLD.L * y)[:2]))
    out += [(*B_(-21.0, -31.3), 7.2, "round"), (*B_(-24.0, -37.0), 5.0, "round")]
    # whatever its source: no trunk on a road, in the water or in a building
    never = unary_union([paved.buffer(0.8), water, bld[-1].buffer(-0.8)])
    shapely.prepare(never)
    q = np.array([(o[0], o[1]) for o in out])
    k = ~shapely.contains_xy(never, q[:, 0], q[:, 1])
    print(f"  trees taken out of roads, water and buildings: {int((~k).sum())}")
    out = [o for o, v in zip(out, k) if v]
    f = V2 / "planting.json"  # the zones drawn fresh bring their own planting
    if f.exists():
        J = json.loads(f.read_text())
        g = lambda K: unary_union([Polygon(q[0], q[1:]).buffer(0) for q in J[K]])
        gone = unary_union([g("clear"), g("hard")])
        shapely.prepare(gone)
        q = FR.to_m(np.array([(o[0], o[1]) for o in out]))
        k = ~shapely.contains_xy(gone, q[:, 0], q[:, 1])
        P = work(np.array([t[:2] for t in J["trees"]]))
        print(f"  designed zones: {int((~k).sum())} old trees out, {len(P)} planted")
        out = [o for o, v in zip(out, k) if v] + [(float(x), float(y), t[2], t[3]) for (x, y), t in zip(P, J["trees"])]
    return out


def on_bank(P):
    import banks

    h = np.zeros(len(P))
    for _, xs, ys, z, _i in banks.fields():
        i = np.round((P[:, 0] - xs[0]) / banks.STEP).astype(int)
        j = np.round((P[:, 1] - ys[0]) / banks.STEP).astype(int)
        ok = (i >= 0) & (j >= 0) & (i < len(xs)) & (j < len(ys))
        h[ok] = np.maximum(h[ok], z[j[ok], i[ok]])
    return h


TINT = {
    "round": ((0.93, 0.93, 0.57), 0.16),
    "tall": ((0.80, 0.84, 0.52), 0.14),
    "bush": ((0.85, 0.90, 0.41), 0.14),
    "bare": ((1.0, 0.97, 0.92), 0.05),
    "young": ((0.95, 0.92, 0.62), 0.12),
    "olive": ((1.0, 0.70, 0.20), 0.12),
    "camphor": ((0.57, 0.61, 0.34), 0.10),
    "rust": ((1.0, 0.66, 0.36), 0.12),
    "poplar": ((0.77, 0.78, 0.74), 0.10),
    "redwood": ((0.68, 0.86, 0.52), 0.10),
    "fresh": ((1.0, 1.0, 0.44), 0.10),
    "deep": ((0.56, 0.655, 0.43), 0.10),
    "bamboo": ((0.70, 0.73, 0.38), 0.12),
}
DIM = 0.86
SAME = {"rust": "camphor", "fresh": "round", "deep": "round", "bamboo": "camphor"}  # March: olive, not summer green
KINDS = [
    ("round", 1),
    ("round", 2),
    ("tall", 4),
    ("bush", 6),
    ("bare", 8),
    ("young", 9),
    ("olive", 10),
    ("camphor", 11),
    ("poplar", 12),
    ("poplar", 15),
    ("redwood", 13),
]


def main(out_path, td):
    off = np.array(json.loads(Path(td).read_text())["metadata"]["modelOffset"], np.float32)
    T = spots()
    r = np.random.default_rng(5)
    n = len(T)
    q = FR.to_m(np.array([t[:2] for t in T]))
    h = np.array([t[2] for t in T])
    kd = [t[3] for t in T]
    z = FR.height(q) + on_bank(np.array([t[:2] for t in T]))
    pos = np.c_[q[:, 0], z - 0.12, -q[:, 1]].astype(np.float32) + off
    var = np.array([r.choice([i for i, (k, _) in enumerate(KINDS) if k == SAME.get(x, x)]) for x in kd])
    wide = r.uniform(0.85, 1.15, n)
    scl = np.c_[h * wide, h, h * wide].astype(np.float32)
    yaw = r.uniform(0, np.pi, n)
    rot = np.c_[0 * yaw, np.sin(yaw), 0 * yaw, np.cos(yaw)]
    _c = r.uniform([-720, -660], [1100, 960], (9000, 2))
    _t = np.array([(1, 1, 1), (0.92, 0.95, 0.95), (0.60, 0.68, 0.76), (0.78, 0.86, 0.90), (1.24, 1.20, 0.80), (1.14, 1.12, 0.78)])[
        r.integers(0, 6, len(_c))
    ]
    from scipy.spatial import cKDTree as _KD

    tone = _t[_KD(_c).query(q)[1]]
    tone[[k in ("olive", "bare", "camphor", "rust", "poplar", "redwood", "fresh", "deep", "bamboo") for k in kd]] = (
        1  # kinds stand in groups: dark camphor, plain, fresh yellow-green (2024 helicopter shots)
    )
    col = DIM * tone * np.array([np.array(TINT[k][0]) for k in kd]) * (1 + r.normal(0, 1, (n, 1)) * 0.10) * (1 + r.normal(0, 0.035, (n, 3)))
    col = np.clip(col, 0.1, 1).astype(np.float32)
    bin_ = bytearray()
    views, accs = [], []

    def view(data, target=None):
        while len(bin_) % 4:
            bin_.append(0)
        views.append({"buffer": 0, "byteOffset": len(bin_), "byteLength": len(data), **({"target": target} if target else {})})
        bin_.extend(data)
        return len(views) - 1

    pools = {}  # the instances' numbers in one block a kind: a view per tile and kind was 1.4 MB of file header

    def inst(a, typ, comp, what, norm=False):
        a = np.ascontiguousarray(a)
        q = pools.setdefault(what, bytearray())
        accs.append(
            {
                "bufferView": what,
                "byteOffset": len(q),
                "componentType": comp,
                "count": len(a),
                "type": typ,
                **({"normalized": True} if norm else {}),
            }
        )
        q.extend(a.tobytes())
        return len(accs) - 1

    def acc(a, typ, comp, target=None, mm=False, norm=False):
        a = np.ascontiguousarray(a)
        o = {"bufferView": view(a.tobytes(), target), "componentType": comp, "count": len(a), "type": typ}
        if norm:
            o["normalized"] = True
        if mm:
            o["min"] = a.min(0).tolist()
            o["max"] = a.max(0).tolist()
        accs.append(o)
        return len(accs) - 1

    _io = io.BytesIO()
    _leaf_tone(Image.open(V2 / "tex_src/tree_atlas.png")).save(_io, "WEBP", quality=82, method=6)
    im = [view(_io.getvalue())]
    meshes, idx, tri = [], {}, {}
    for v, (k, seed) in enumerate(KINDS):
        for lv, _ in LODS:
            P, Nn, U, I = tree(k, lv, seed)
            if len(I):
                meshes.append(
                    {
                        "name": f"{k}{seed}_{lv}",
                        "primitives": [
                            {
                                "attributes": {
                                    "POSITION": acc(P, "VEC3", 5126, 34962, True),
                                    "NORMAL": acc(Nn, "VEC3", 5126, 34962),
                                    "TEXCOORD_0": acc(U, "VEC2", 5126, 34962),
                                },
                                "indices": acc(I, "SCALAR", 5123, 34963),
                                "material": 0,
                            }
                        ],
                    }
                )
                idx[v, lv] = len(meshes) - 1
                tri[v, lv] = len(I) // 3
    LAP3 = (
        FR.to_m(np.array(json.loads((V2 / "out/roads2d.json").read_text())["roads"]["GP"]["centre"], float)[::20]) * [1, -1] + off[[0, 2]]
    )
    near_lap = lambda kx, kz: np.min(np.linalg.norm(LAP3 - (np.array([kx, kz]) + 0.5) * TILE, axis=1)) < 330
    key = np.floor(pos[:, [0, 2]] / TILE).astype(int)
    nodes, roots = [], []
    for kx, kz in sorted(set(map(tuple, key))):
        m = (key[:, 0] == kx) & (key[:, 1] == kz)
        tk = f"t{kx}_{kz}"
        A = {}
        for v in range(len(KINDS)):
            s = np.where(m & (var == v))[0]
            if len(s):
                s = r.permutation(s)
                A[v] = (
                    {
                        "TRANSLATION": inst((np.round(pos[s] * 64) / 64).astype(np.float32), "VEC3", 5126, "T"),
                        "ROTATION": inst(np.round(rot[s] * 32767).astype(np.int16), "VEC4", 5122, "R", norm=True),
                        "SCALE": inst(scl[s], "VEC3", 5126, "S"),
                    },
                    inst(col[s], "VEC3", 5126, "C"),
                )
        for lv, frm in LODS:
            kids = []
            for v, (at, c) in A.items():
                nodes.append(
                    {
                        "name": f"Tree_{tk}_L{lv}_{v}",
                        "mesh": idx[v, lv],
                        "extensions": {"EXT_mesh_gpu_instancing": {"attributes": {**at, "_COLOR_0": c}}},
                    }
                )
                kids.append(len(nodes) - 1)
            nodes.append(
                {
                    "name": f"Tree_{tk}_L{lv}",
                    "children": kids,
                    "extras": {"tile": tk, "level": lv, "from": frm, "shadow": lv == 0 or bool(lv == 1 and near_lap(kx, kz))},
                }
            )
            roots.append(len(nodes) - 1)
    nodes.append({"name": "Tree_Scenery", "children": roots, "extras": {"replaces": []}})
    for what, q in pools.items():
        i = view(bytes(q))
        for o in accs:
            if o["bufferView"] == what:
                o["bufferView"] = i
    gl = {
        "asset": {"version": "2.0", "generator": "librecorsa shanghai v2 trees.py"},
        "extensionsUsed": ["EXT_mesh_gpu_instancing", "KHR_mesh_quantization", "EXT_texture_webp"],
        "extensionsRequired": ["EXT_texture_webp"],
        "scene": 0,
        "scenes": [{"nodes": [len(nodes) - 1]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": [
            {
                "name": "Tree_Leaves",
                "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0.0, "roughnessFactor": 0.9},
                "alphaMode": "MASK",
                "alphaCutoff": 0.42,
                "doubleSided": True,
            }
        ],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "textures": [{"sampler": 0, "extensions": {"EXT_texture_webp": {"source": 0}}}],
        "images": [{"bufferView": im[0], "mimeType": "image/webp"}],
        "accessors": accs,
        "bufferViews": views,
        "buffers": [{"byteLength": len(bin_)}],
    }
    js = json.dumps(gl, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    while len(bin_) % 4:
        bin_.append(0)
    Path(out_path).write_bytes(
        b"glTF"
        + struct.pack("<II", 2, 28 + len(js) + len(bin_))
        + struct.pack("<I", len(js))
        + b"JSON"
        + js
        + struct.pack("<I", len(bin_))
        + b"BIN\0"
        + bytes(bin_)
    )
    import collections

    print(
        f"trees: {n} {dict(collections.Counter(kd))}, {len(set(map(tuple, key)))} tiles, triangles per tree "
        + ", ".join(f"L{lv} {tri[0, lv]}" for lv, _ in LODS)
        + f", {Path(out_path).stat().st_size / 1e6:.1f} MB -> {out_path}"
    )


if __name__ == "__main__":
    main(*sys.argv[1:3])
