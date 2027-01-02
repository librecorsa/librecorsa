"""The paddock's garden houses and footbridges, whole from every side: a glass house on a concrete deck that stands on round columns over the pond, sunshade bars round the glass, a thin wide roof with a rolled edge,
a soffit that rises outwards, a dark gutter line and skylights on top; railings where a deck or bridge is over water. Shapes from the architect's own photographs and the 2004 building article, places from the map (lake.json,
true metres). Called by buildings.py."""

import json
from pathlib import Path
import numpy as np, shapely
from raceweek import Obj

J = json.loads((Path(__file__).resolve().parent / "lake.json").read_text())
WATER = shapely.union_all([shapely.Polygon(w[0], w[1:]).buffer(0) for w in J["water"]])
shapely.prepare(WATER)
DECK = 0.14  # a deck's top over the ground beside it
_ax = lambda h: (lambda t: (t, np.array([-t[1], t[0]])))(np.array([np.cos(np.radians(h)), np.sin(np.radians(h))]))
BR = shapely.union_all([shapely.LineString(p).buffer(w / 2 + 0.1, cap_style="flat", join_style="mitre") for w, p in J["bridges"]])
shapely.prepare(BR)


def column(B, m, p, top, r=0.21, n=8):
    """a round column with a wider head, from under the water up to `top` (local height)"""
    c = B.local(np.array([p], float))[0]
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    R = lambda q: np.c_[c[0] + q * np.cos(a), c[1] + q * np.sin(a)]
    lo = J["level"] - B.BASE - 0.5
    m.prism("bconc", R(r), lo, top - 0.22, tile=4.0, top=False)
    m.prism("bconc", R(r * 1.42), top - 0.22, top, tile=4.0, top=False, bottom=True)


def railing(o, a, b, z, out, post=2.0, wood=True):
    """a railing in the object's own axes from a to b (x, y): flat posts leaning out, four thin bars, a timber handrail"""
    a, b, out = np.array(a, float), np.array(b, float), np.array(out, float)
    l = np.linalg.norm(b - a)
    n = max(1, round(l / post))
    q = lambda p, k, h: (*(p + out * k), z + h)
    for i in range(n + 1):
        p = a + (b - a) * i / n
        o.beam("dark", q(p, 0, -0.12), q(p, 0.16, 1.0), 0.05)
    for h, k in ((0.24, 0.06), (0.44, 0.09), (0.64, 0.12), (0.84, 0.14)):
        o.beam("steel", q(a, k, h), q(b, k, h), 0.025)
    o.beam("wood" if wood else "steel", q(a, 0.13, 1.04), q(b, 0.13, 1.04), 0.09, 0.06)


def runs(P, ok):
    """the stretches of a finely stepped line where `ok` holds, as (first, last) points"""
    i = np.flatnonzero(np.diff(np.r_[0, ok.astype(int), 0]))
    return [(P[a], P[b - 1]) for a, b in zip(i[::2], i[1::2]) if b - a > 2]


def house(B, m, h, k):
    x_, y_, a, b, deg, way = h
    o = Obj(B, m, (x_, y_), deg)
    t, n = _ax(deg)
    W = lambda q: np.array([x_, y_]) + np.asarray(q, float)[..., :1] * t + np.asarray(q, float)[..., 1:2] * n
    da, db = a - 0.55, b - 0.55
    ga, gb = a - 2.75, b - 2.75
    g = o.g
    R = lambda u, v: B.local(W(np.array([(-u, -v), (u, -v), (u, v), (-u, v)])))
    # the deck: slab with a cornice, a beam under it, columns where water runs under it
    m.prism("bconc", R(da, db), g + DECK - 0.20, g + DECK, tile=5.0, bottom=True)
    m.prism("bconc", R(da - 0.12, db - 0.12), g + DECK - 0.52, g + DECK - 0.20, tile=5.0, top=False, bottom=True)
    nx, ny = max(2, round(2 * da / 3.4)), max(2, round(2 * db / 3.4))
    X, Y = np.linspace(-da + 0.45, da - 0.45, nx + 1), np.linspace(-db + 0.45, db - 0.45, ny + 1)
    for i, x in enumerate(X):
        for j, y in enumerate(Y):
            p = W((x, y))
            if (i in (0, nx) or j in (0, ny)) and shapely.contains_xy(WATER, *p):
                column(B, m, p, g + DECK - 0.52)
    # the railing, only over water and not across a bridge or path that comes in
    for p, q, u in (
        ((-da, -db), (da, -db), (0, -1)),
        ((da, -db), (da, db), (1, 0)),
        ((da, db), (-da, db), (0, 1)),
        ((-da, db), (-da, -db), (-1, 0)),
    ):
        S = np.linspace(p, q, 81) * (1 - 0.1 / da)
        w = W(S)
        near = shapely.dwithin(WATER, shapely.points(w), 1.0)
        near &= ~shapely.contains_xy(BR, w[:, 0], w[:, 1])
        for r in runs(S, near):
            railing(o, *r, DECK, u)
    # the glass house, its bars and the door on the side people come in
    zt = 3.62
    m.prism("blakeglass", R(ga, gb), g + DECK, g + zt, tile=5.4, top=False)
    [o.box("steel", sx * ga - 0.07, sx * ga + 0.07, sy * gb - 0.07, sy * gb + 0.07, DECK, zt) for sx in (-1, 1) for sy in (-1, 1)]
    o.box("dark", -ga - 0.03, ga + 0.03, -gb - 0.03, gb + 0.03, DECK, DECK + 0.16)
    for z in (1.15, 1.78, 2.41, 3.04):
        e = 0.34
        [o.box("silver", -ga - e, ga + e, s * (gb + e) - 0.035, s * (gb + e) + 0.035, z - 0.035, z + 0.035, bottom=True) for s in (-1, 1)]
        [o.box("silver", s * (ga + e) - 0.035, s * (ga + e) + 0.035, -gb - e, gb + e, z - 0.035, z + 0.035, bottom=True) for s in (-1, 1)]
    d = {0: (1, 0), 1: (-1, 0), 2: (0, 1), 3: (0, -1)}[way]
    f = ga if d[0] else gb
    w = 1.25
    q = lambda k, v, z: (d[0] * (f + k), v, z) if d[0] else (v, d[1] * (f + k), z)
    for v0, v1, z0, z1, k, c in (
        (-w - 0.1, w + 0.1, DECK, 2.72, 0.05, "steel"),
        (-w, -0.03, DECK + 0.06, 2.62, 0.07, "glass"),
        (0.03, w, DECK + 0.06, 2.62, 0.07, "glass"),
    ):
        o.face(c, [q(k, v0, z0), q(k, v1, z0), q(k, v1, z1), q(k, v0, z1)], (0, 0, 1))
    o.box(
        "offwhite",
        *sorted((q(0.05, 0, 0)[0] if d[0] else -w - 0.5, q(1.5, 0, 0)[0] if d[0] else w + 0.5)),
        *sorted((-w - 0.5 if d[0] else q(0.05, 0, 0)[1], w + 0.5 if d[0] else q(1.5, 0, 0)[1])),
        2.78,
        2.88,
        bottom=True,
    )
    # the roof: soffit up from the glass, rolled edge, gutter line, low hip with a short ridge
    ring = lambda i, z: [(-a + i, -b + i, z), (a - i, -b + i, z), (a - i, b - i, z), (-a + i, b - i, z)]
    prof = [
        (2.75, zt, "grey"),
        (0.42, 4.00, "silver"),
        (0.10, 4.06, "silver"),
        (0, 4.17, "silver"),
        (0.08, 4.28, "offwhite"),
        (0.34, 4.34, "offwhite"),
        (1.35, 4.40, "dark"),
        (1.62, 4.40, "offwhite"),
    ]
    A = [ring(i, z) for i, z, _ in prof]
    for P, Q, (_, _, c) in zip(A, A[1:], prof):
        for i in range(4):
            j = (i + 1) % 4
            o.face(c, [P[i], P[j], Q[j], Q[i]], (0, 0, 4.17))
    e, z0, z1 = b - 1.62, 4.40, 4.40 + (b - 1.62) * 0.13
    c = A[-1]
    r = [(-(a - 1.62) + e, 0, z1), ((a - 1.62) - e, 0, z1)]
    for q_ in ([c[0], c[1], r[1], r[0]], [c[2], c[3], r[0], r[1]], [c[1], c[2], r[1]], [c[3], c[0], r[0]]):
        o.face("offwhite", q_, (0, 0, 0))
    if k % 3 != 1:  # skylights on two roofs of three
        sl = 0.13
        s = 1 if k % 2 else -1
        for i in range(3):
            for v in (0, 1):
                x0, y0 = -2.6 + i * 2.0, 1.7 + v * 1.5
                zz = lambda y: z1 - y * sl + 0.05
                o.face(
                    "glass",
                    [
                        (x0, s * y0, zz(y0)),
                        (x0 + 1.5, s * y0, zz(y0)),
                        (x0 + 1.5, s * (y0 + 1.1), zz(y0 + 1.1)),
                        (x0, s * (y0 + 1.1), zz(y0 + 1.1)),
                    ],
                    (0, 0, 0),
                )


def bridge(B, m, w, P, k):
    """a footbridge: one concrete slab along the line, beams under it, pairs of columns, a railing on both sides"""
    P = np.array(P, float)
    L = shapely.LineString(P)
    mid = P.mean(0)
    g = B.ground(*B.local(mid[None])[0])
    top = g + DECK - 0.03 - 0.004 * (k % 5)
    S = L.buffer(w / 2, cap_style="flat", join_style="mitre")
    loc = lambda Q: B.local(np.asarray(Q, float))
    m.prism("bconc", loc(S.exterior.coords), top - 0.24, top, tile=5.0, bottom=True)
    m.prism(
        "bconc",
        loc(L.buffer(w / 2 - 0.22, cap_style="flat", join_style="mitre").exterior.coords),
        top - 0.46,
        top - 0.24,
        tile=5.0,
        top=False,
        bottom=True,
    )
    n = max(1, round(L.length / 4.6))
    DK = decks_()
    for u in np.linspace(0.8, L.length - 0.8, n + 1) if n > 1 else ():
        p, q = (np.array(L.interpolate(v).coords[0]) for v in (max(0, u - 0.2), min(L.length, u + 0.2)))
        t = (q - p) / np.linalg.norm(q - p)
        d = np.array([-t[1], t[0]]) * (w / 2 - 0.3)
        c = (p + q) / 2
        if shapely.contains_xy(WATER, *c) and not shapely.contains_xy(DK, *c):
            [column(B, m, c + s * d, top - 0.46, 0.16) for s in (-1, 1)]
    for sd in (1, -1):
        Q = np.array(shapely.offset_curve(L, sd * (w / 2 - 0.06), join_style="mitre").coords)
        for a, b in zip(Q, Q[1:]):
            l = np.linalg.norm(b - a)
            if l < 0.5:
                continue
            o = Obj(B, m, a, np.degrees(np.arctan2(*(b - a)[::-1])))
            s = np.linspace(0, l, max(6, int(l / 0.15)))
            w_ = a + (b - a) / l * s[:, None]
            oth = shapely.union_all([OTHER(k), DK])
            ok = shapely.dwithin(WATER, shapely.points(w_), 0.5) & ~shapely.contains_xy(oth, w_[:, 0], w_[:, 1])
            t = (b - a) / l
            c = (a + b) / 2
            far = lambda v: L.distance(shapely.Point(c + v * 0.3 * np.array([-t[1], t[0]])))
            y = np.array([0, 1.0 if far(1) > far(-1) else -1.0])  # which side is outward
            for r0, r1 in runs(np.c_[s, 0 * s], ok):
                railing(o, r0, r1, top - o.g, y)


_DK = None


def decks_():
    global _DK
    if _DK is None:
        _DK = shapely.union_all(
            [
                shapely.Polygon(
                    [
                        np.array(h[:2]) + (h[2] - 0.5) * i * _ax(h[4])[0] + (h[3] - 0.5) * j * _ax(h[4])[1]
                        for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))
                    ]
                )
                for h in J["houses"]
            ]
        )
        shapely.prepare(_DK)
    return _DK


def OTHER(k):
    return shapely.union_all(
        [
            shapely.LineString(p).buffer(w / 2 - 0.02, cap_style="flat", join_style="mitre")
            for j, (w, p) in enumerate(J["bridges"])
            if j != k
        ]
    )


def build(B, m):
    for k, h in enumerate(J["houses"]):
        house(B, m, h, k)
    for k, (w, p) in enumerate(J["bridges"]):
        bridge(B, m, w, p, k)
