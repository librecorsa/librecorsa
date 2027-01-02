"""The clipped beds, hedges, railings and gate roofs beside the four lakes behind the back straight, and the buildings in the yard between the two driving schools behind them. Plan: gardens.json; looks: the sprint 2024 from the air. Own work."""

import json
from pathlib import Path
import numpy as np
import frame as FR

V2 = Path(__file__).resolve().parent
COL = {
    "green": (0.150, 0.225, 0.075),
    "burgundy": (0.150, 0.062, 0.070),
    "lime": (0.530, 0.730, 0.115),
}  # times the leaf picture (mean about .6)
KEY = {"green": "ghedge", "burgundy": "ghedger", "lime": "ghedgel"}
TILE = 1.5


def tex_leaves(png, Image, n=256, seed=17):
    """a clipped hedge seen close: small leaves lying over each other, dark gaps between them; joins up with itself on all sides"""
    r = np.random.default_rng(seed)
    A = np.full((n, n), 0.20)
    H = np.zeros((n, n))
    Y, X = np.mgrid[-9:10, -9:10]
    for k in range(2600):
        c = r.integers(0, n, 2)
        a = r.uniform(0, np.pi)
        l, w = r.uniform(5.0, 8.5), r.uniform(2.2, 3.6)
        u, v = X * np.cos(a) + Y * np.sin(a), -X * np.sin(a) + Y * np.cos(a)
        m = (u / l) ** 2 + (v / w) ** 2 < 1
        b = min(1.0, 0.30 + 0.62 * k / 2600 + r.normal(0, 0.09))
        i, j = (c[0] + Y[m]) % n, (c[1] + X[m]) % n
        A[i, j] = np.clip(b * (0.90 + 0.16 * (v[m] / w)) - 0.10 * (np.abs(v[m]) < 0.45), 0.08, 1.0)
        H[i, j] = k
    return png(Image.fromarray(np.clip(np.stack([A * 255, A * 255, A * 250], -1), 0, 255).astype(np.uint8)))


def materials(w, tx, png, Image):
    t = tx(tex_leaves(png, Image))
    return {KEY[k]: w.material(f"Bld_Hedge_{k.capitalize()}", c, 0.92, tex=t) for k, c in COL.items()} | {
        "grail": w.material("Bld_Lake_Rail", (0.20, 0.205, 0.21), 0.55),
        "gwhite": w.material("Bld_Gate_Roof", (0.90, 0.90, 0.89), 0.6),
    }


BASE = [0.0]


def _z(P):
    return np.asarray(FR.height(np.asarray(P, float).reshape(-1, 2)), float) - BASE[0]


def _dense(P, st, closed=False):
    P = np.asarray(P, float)
    P = np.r_[P, P[:1]] if closed and not np.allclose(P[0], P[-1]) else P
    out = []
    for a, b in zip(P[:-1], P[1:]):
        n = max(1, int(np.ceil(np.linalg.norm(b - a) / st)))
        out.append(a + (b - a) * np.linspace(0, 1, n, endpoint=False)[:, None])
    return np.vstack(out + [P[-1:]])


def _nrm(P, closed=False):
    t = (np.roll(P[:-1], -1, 0) - np.roll(P[:-1], 1, 0)) if closed else np.gradient(P, axis=0)
    t = np.r_[t, t[:1]] if closed else t
    t = t / (np.linalg.norm(t, axis=1, keepdims=True) + 1e-9)
    return np.c_[-t[:, 1], t[:, 0]]


def line(B, m, P, w, h, key, seed):
    """a clipped hedge: straight sides that lean in a little, a soft top edge, closed ends; its top follows the ground, uneven by a few centimetres"""
    r = np.random.default_rng(seed)
    P = _dense(P, 2.4)
    n = _nrm(P)
    z = _z(P)
    k = len(P)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    hh = h * (1 + r.normal(0, 0.022, k))
    ww = w * (1 + r.normal(0, 0.03, k))
    S = [(-0.50, 0, -0.12), (-0.485, 0.86, 0), (-0.40, 1.0, 0), (0.40, 1.0, 0), (0.485, 0.86, 0), (0.50, 0, -0.12)]
    R = np.stack([np.c_[B.local(P + n * (a * ww)[:, None]), z + b * hh + c] for a, b, c in S], 1)
    v = np.r_[0, np.cumsum([h * 0.9, 0.15, w * 0.8, 0.15, h * 0.9])] / TILE
    _skin(m, key, R, np.stack([np.repeat((u / TILE)[:, None], 6, 1), np.repeat(v[None], k, 0)], 2))
    for i, s in ((0, -1), (k - 1, 1)):
        c = R[i]
        d = B.local(P[[i]] + 0)[0] - B.local(P[[i - s]])[0]
        d = np.r_[d / np.linalg.norm(d), 0]
        f = [[0, 1, 2], [0, 2, 3], [0, 3, 5], [3, 4, 5]]
        a = np.cross(c[1] - c[0], c[2] - c[0])
        f = f if a @ d > 0 else [q[::-1] for q in f]
        m.add(key, c, np.repeat(d[None], 6, 0), np.c_[(np.array([q[0] for q in S]) * w) / TILE, (c[:, 2] - c[:, 2].min()) / TILE], f)


def _skin(m, key, R, UV):
    """a grid whose faces look away from the hedge's middle"""
    c = R.mean(1, keepdims=True)
    nn = np.cross(np.gradient(R, axis=0), np.gradient(R, axis=1))
    m.grid(key, R, UV, flip=bool((nn * (R - c)).sum() < 0))


def bed(B, m, ring, h, key, seed):
    """a planted bed clipped flat: its rim like a hedge's, its top one cloth over the whole outline"""
    from shapely.geometry import Polygon
    from shapely import constrained_delaunay_triangles as cdt

    r = np.random.default_rng(seed)
    g = Polygon(ring).buffer(0)
    P = _dense(np.array(g.exterior.coords), 2.2, True)
    P = P if g.exterior.is_ccw else P[::-1]
    n = -_nrm(P, True)
    z = _z(P)
    k = len(P)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    hh = h * (1 + r.normal(0, 0.02, k))
    hh[-1] = hh[0]
    R = np.stack([np.c_[B.local(P + n * a), z + b * hh + c] for a, b, c in ((0, 0, -0.12), (-0.03, 0.84, 0), (-0.13, 1.0, 0))], 1)
    cc = np.c_[R[:, 0, :2] - B.local(n * 0 + P - n)[:, :2], np.zeros(k)]
    nn = np.cross(np.gradient(R, axis=0), np.gradient(R, axis=1))
    flip = bool((nn[:, 0] * cc).sum() < 0)
    m.grid(key, R, np.stack([np.repeat((u / TILE)[:, None], 3, 1), np.repeat(np.array([[0, h * 0.85, h]]) / TILE, k, 0)], 2), flip=flip)
    T = Polygon(R[:-1, 2, :2])
    T = T if T.is_valid else T.buffer(0)
    L = {tuple(np.round(q, 3)): q3 for q, q3 in zip(R[:-1, 2, :2], R[:-1, 2, 2])}
    V = []
    for t in cdt(T).geoms:
        p = np.array(t.exterior.coords)[:3]
        p = p if (p[1] - p[0])[0] * (p[2] - p[0])[1] - (p[1] - p[0])[1] * (p[2] - p[0])[0] > 0 else p[::-1]
        V += [(*q, L.get(tuple(np.round(q, 3)), z.mean() + h)) for q in p]
    if V:
        V = np.array(V)
        m.add(key, V, np.repeat([[0, 0, 1.0]], len(V), 0), V[:, :2] / TILE, np.arange(len(V)).reshape(-1, 3))


def curb(B, m, P, w=0.42, h=0.46, key="bconc"):
    """a low wall along the left of a line, square and closed on all sides, a little darker cope left out: plain cast concrete"""
    P = _dense(P, 6.0)
    n = _nrm(P)
    z = _z(P)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))] / 4.0
    a, b = B.local(P), B.local(P + n * w)
    lo, hi = z - 0.35, z + h
    q = [(np.c_[a, lo], np.c_[a, hi], a - b), (np.c_[a, hi], np.c_[b, hi], None), (np.c_[b, hi], np.c_[b, lo], b - a)]
    for f, g, o in q:
        F = np.stack([f, g], 1)
        nn = np.cross(np.gradient(F, axis=0), np.gradient(F, axis=1))[:, 0]
        ok = (nn[:, 2] if o is None else (nn[:, :2] * o).sum(1)).sum()
        m.grid(key, F, np.stack([np.c_[u, u * 0], np.c_[u, u * 0 + 0.2]], 1), flip=bool(ok < 0))
    for i, j in ((0, 1), (-1, -2)):
        f = np.array([(*a[i], lo[i]), (*b[i], lo[i]), (*b[i], hi[i]), (*a[i], hi[i])])
        o = np.r_[a[i] - a[j], 0]
        o = o / np.linalg.norm(o)
        f = f if np.cross(f[1] - f[0], f[2] - f[0]) @ o > 0 else f[::-1]
        m.add(key, f, np.repeat(o[None], 4, 0), np.array([(0, 0), (0.1, 0), (0.1, 0.2), (0, 0.2)]), [[0, 1, 2], [0, 2, 3]])


def rail(B, m, P):
    """the railing on the stone edge at the water: posts, two bars, a hand rail"""
    P = _dense(P, 2.6)
    z = _z(P)
    n = _nrm(P)
    L = B.local(P)
    q = B.local(P + n) - L
    for a, za, nn in zip(L, z, q):
        t = np.array([-nn[1], nn[0]])
        m.prism(
            "grail",
            [a + t * x + nn * y for x, y in ((-0.028, -0.028), (0.028, -0.028), (0.028, 0.028), (-0.028, 0.028))],
            za - 0.1,
            za + 1.05,
            top=False,
        )
    for hb, th, wd in ((1.05, 0.055, 0.035), (0.60, 0.035, 0.018), (0.20, 0.035, 0.018)):
        R = np.stack([np.c_[L + q * a, z + hb + b] for a, b in ((-wd, 0), (-wd, th), (wd, th), (wd, 0), (-wd, 0))], 1)
        mid = np.c_[L, z + hb + th / 2]
        for i in range(4):
            F = R[:, i : i + 2]
            nn = np.cross(np.gradient(F, axis=0), np.gradient(F, axis=1))
            m.grid("grail", F, np.zeros((*F.shape[:2], 2)), flip=bool(((F.mean(1) - mid) * nn[:, 0]).sum() < 0))


def gate(B, m, c, d, long=16.4, deep=5.2, waves=6):
    """the way in at a lake's bridge: a white roof of six shallow waves on slim posts, a row of turnstiles under it, a hut at one end"""
    c, d = np.array(c, float), np.array(d, float)
    d /= np.linalg.norm(d)
    n = np.array([-d[1], d[0]])
    at = lambda x, y: c + d * x + n * y
    g = float(_z([c])[0]) + 0.02
    zt = g + 3.25
    x = np.linspace(-long / 2, long / 2, waves * 8 + 1)
    ph = (x + long / 2) / (long / waves)
    zz = zt + 0.55 * np.abs(np.sin(np.pi * ph)) ** 0.8
    sag = 1 - 0.10 * (np.abs(x) / (long / 2)) ** 2.5
    top = np.stack(
        [
            np.c_[B.local(np.array([at(a, s * deep / 2 * f) for a, f in zip(x, sag)])), zz + (0.10 if abs(s) < 0.5 else 0)]
            for s in (-1, -0.35, 0.35, 1)
        ],
        1,
    )
    uv = np.zeros((*top.shape[:2], 2))
    N = np.cross(np.gradient(top, axis=0), np.gradient(top, axis=1))
    up = N[..., 2].sum() > 0
    m.grid("gwhite", top, uv, flip=not up)
    low = top - [0, 0, 0.07]
    m.grid("gwhite", low, uv, flip=up)
    for j, s in ((0, -1), (3, 1)):
        F = np.stack([low[:, j], top[:, j]], 1)
        nn = np.cross(np.gradient(F, axis=0), np.gradient(F, axis=1))
        out = np.r_[(B.local(at(0, s)[None]) - B.local(c[None]))[0], 0]
        m.grid("gwhite", F, uv[:, :2], flip=bool((nn[:, 0] @ out).sum() < 0))
    for i in range(0, waves + 1, 2):
        for s in (-1, 1):
            p = B.local(at(-long / 2 + 0.15 + i * (long - 0.3) / waves, s * (deep / 2 - 0.75))[None])[0]
            B.lathe(m, "bcolumn", p, [(0.07, g - 0.1), (0.07, zt + 0.02)], 8)
    q = lambda x0, x1, y0, y1: [tuple(B.local(at(a, b)[None])[0]) for a, b in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
    for a in np.arange(-5.0, 5.1, 1.25):
        m.prism("bpanel", q(a - 0.12, a + 0.12, -0.75, 0.75), g, g + 1.02, tile=2.0)
        m.prism("bsteel", q(a + 0.12, a + 0.70, -0.03, 0.03), g + 0.82, g + 0.87, bottom=True)
    m.prism("bwallg", q(6.0, 7.7, -1.1, 1.1), g, g + 2.55, tile=4.0)
    m.prism("bdark", q(5.96, 6.02, -0.7, 0.7), g + 1.0, g + 2.0)
    m.prism("bdark", q(7.68, 7.74, -0.7, 0.7), g + 1.0, g + 2.0)


def arched(m, g, q, h, rise, key="gwhite", posts=True, waves=0):
    """a long light roof: an arch across its short side, on posts, open below"""
    q = np.asarray(q, float)
    a, b, c, d = q
    n = 9
    u = np.linspace(0, 1, n)
    k = max(2, int(round(max(np.linalg.norm(b - a), np.linalg.norm(c - d)) / 3)) + 1)
    s = np.linspace(0, 1, k)
    P = np.array([[(*((a + (b - a) * i) * (1 - j) + (d + (c - d) * i) * j), g + h + rise * 4 * j * (1 - j)) for j in u] for i in s])
    uv = np.zeros((k, n, 2))
    up = np.cross(np.gradient(P, axis=0), np.gradient(P, axis=1))[..., 2].sum() > 0
    m.grid(key, P, uv, flip=not up)
    m.grid(key, P - [0, 0, 0.09], uv, flip=up)
    for F, o in ((P[:, 0], a - d), (P[:, -1], d - a), (P[0], a - b), (P[-1], b - a)):
        G = np.stack([F - [0, 0, 0.09], F], 1)
        nn = np.cross(np.gradient(G, axis=0), np.gradient(G, axis=1))
        m.grid(key, G, np.zeros((len(F), 2, 2)), flip=bool((nn[:, 0, :2] @ o).sum() < 0))
    if posts:
        for i in range(0, k, 2):
            for j in (0, -1):
                p = P[i, j, :2] + (P[i, n // 2, :2] - P[i, j, :2]) * 0.06
                m.prism(
                    "bsteel",
                    [p + e for e in np.array([(-0.06, -0.06), (0.06, -0.06), (0.06, 0.06), (-0.06, 0.06)])],
                    g - 0.2,
                    P[i, j, 2] + 0.12,
                )


def yard(B, m):
    """the yard between the driving schools: the hall with its office wing, a long curved shade over the parked cars, the two dark red roofs, a pale arched hall beside the road"""
    import houses as HS

    L = lambda *p: B.local(np.array(p, float))
    g = float(_z([(575.0, 285.0)])[0])
    HS.gable(m, g, L((543.3, 278.9), (557.2, 288.1), (565.0, 276.1), (550.9, 267.2)), "hgrey", "hshed", 5.2, 0.12, 0.35, doors=3)
    m.prism("bplain", L((530.6, 285.0), (534.1, 286.9), (550.6, 267.0), (543.5, 262.6)), g - 0.3, g + 4.3, tile=4.0)
    m.prism("bpanel", L((530.3, 285.1), (534.1, 287.3), (551.0, 267.0), (543.5, 262.2)), g + 4.3, g + 4.55, tile=4.0, bottom=True)
    arched(m, g, L((543.8, 296.0), (561.0, 304.6), (570.0, 297.6), (544.6, 287.6)), 2.9, 0.5)
    arched(m, g, L((561.0, 304.6), (577.0, 315.2), (582.8, 307.4), (570.0, 297.6)), 2.9, 0.5)
    HS.gable(m, g, L((601.1, 326.1), (612.2, 331.7), (621.1, 316.7), (611.7, 309.0)), "hcormaroon", "hhouse", 6.4, 0.30, 0.5)
    HS.gable(m, g, L((614.6, 328.6), (622.2, 333.6), (628.3, 322.6), (621.6, 318.4)), "hcormaroon", "hhouse", 6.4, 0.30, 0.4)
    m.prism("bplain", L((623.4, 334.6), (626.2, 338.0), (635.6, 325.0), (630.0, 321.6)), g - 0.3, g + 3.6, tile=4.0)
    arched(m, g, L((593.0, 311.4), (600.4, 317.2), (606.8, 312.0), (598.4, 305.4)), 2.8, 0.25)
    q = L((612.8, 304.4), (637.0, 319.6), (642.8, 311.6), (618.9, 296.2))
    m.prism("hshed", q, g - 0.3, g + 4.0, tile=6.0, top=False)
    arched(m, g, L((612.2, 304.4), (637.0, 320.4), (643.6, 311.6), (618.9, 295.4)), 4.0, 1.5, key="bpanel", posts=False)
    for i in (0, 1):  # its two round ends, closed
        a, b = (q[0], q[3]) if i == 0 else (q[2], q[1])
        u = np.linspace(0, 1, 9)
        P = [np.r_[a + (b - a) * j, g + 4.0 + 1.44 * 4 * j * (1 - j)] for j in u]
        c = np.r_[(a + b) / 2, g + 3.98]
        o = q.mean(0) - (a + b) / 2
        for s, t in zip(P[:-1], P[1:]):
            f = np.array([c, s, t])
            nn = np.cross(f[1] - f[0], f[2] - f[0])
            f = f if nn[:2] @ o < 0 else f[::-1]
            m.add(
                "hsheet",
                f,
                np.repeat(np.r_[-o / np.linalg.norm(o), 0][None], 3, 0),
                np.c_[(f[:, :2] - a) @ (b - a) / np.linalg.norm(b - a) / 6, f[:, 2] / 6],
                [[0, 1, 2]],
            )


def build(B, m):
    f = V2 / "gardens.json"
    if not f.exists():
        return
    BASE[0] = B.BASE
    J = json.loads(f.read_text())
    [bed(B, m, q["ring"], q["h"], KEY[q["k"]], 100 + i) for i, q in enumerate(J["beds"])]
    tot = 0
    for i, q in enumerate(J["lines"]):
        line(B, m, q["pts"], q["w"], q["h"], KEY[q["k"]], 200 + i)
        tot += len(q["pts"])
    for i, q in enumerate(J["bits"]):  # the clipped islands beside the pavilions: rounded blocks along the walk
        c = np.array(q["c"])
        d = np.array([0.56, -0.83])
        n = np.array([0.83, 0.56])
        e = np.linspace(0, 2 * np.pi, 21)[:-1]
        ring = (
            c
            + d * (2.7 * np.sign(np.cos(e)) * np.abs(np.cos(e)) ** 0.55)[:, None]
            + n * (1.35 * np.sign(np.sin(e)) * np.abs(np.sin(e)) ** 0.55)[:, None]
        )
        bed(B, m, ring, 0.72, KEY[q["k"]], 300 + i)
    for q in J["rails"]:
        rail(B, m, q)
    for q in J.get("walls", []):
        curb(B, m, q["pts"], q["w"], q["h"], q["key"]) if isinstance(q, dict) else curb(B, m, q)
    import houses as HS

    for q in J.get("sheds", []):
        c = np.array(q["q"], float)
        HS.gable(m, float(_z([c.mean(0)])[0]), B.local(c), q["roof"], q["wall"], q["h"], q["pitch"], q["over"])
    for q in J["gates"]:
        gate(B, m, q["c"], q["d"])
    yard(B, m)
    print("  gardens behind the back straight:", len(J["beds"]), "beds,", len(J["lines"]), "hedges,", len(J["gates"]), "gates")
