"""The pit building, whole: one roof edge and one gallery edge run round all four sides (thick silver rolls with proper
corners), a glazed floor set back between them with a balcony and curved pillars, garages in front, doors and stores behind,
the podium cut into the upper floor, links to both round towers, a tiled terrace with six long glass boxes and a small one.

Read from: the 2024 track walk (front, T16 end, T1 end), two films from the air of 2016-2019 (roof, both ends, back), one from
the paddock (back and T1 corner). Tiles, boxes and the podium's cut were measured on the flattened aerial frames.
Local axes as in mainstraight.py: x along the straight, y to the left of travel (the track is on the building's +y side), z up.
"""

import numpy as np
from PIL import Image, ImageDraw

# ---- sizes: the lines of the set-back glass; the rolls stand out from them ---------------------------------------------------
X0, X1, YB0, YF0 = 15.6, 330.8, -57.8, -29.0  # glass: T16 end, T1 end, back, front
N0, N1, NY = 21.9, 40.1, -36.6  # the podium's cut: glass on its T16 side, on its T1 side, its back
DU, ZL1, ZR, HU = 2.6, 12.0, 12.15, 2.5  # upper roll: reach, height of its lip, the terrace, its depth
DL, Z1, HL = 2.2, 6.10, 1.45  # lower roll: reach, the first floor, its depth
YL0 = YF0 - 0.6  # the lower roll starts a little further back in front, so its lip lies on the bands' plane
YB, YG, DP = -27.4, -32.6, 6.0  # the yellow bands' plane, the garages' front, their depth
GX0, NG = 23.4, 38
GW = (X1 - 0.2 - GX0) / NG  # garage bays between pillars
PLUM = 47.7  # the plum film runs from the T16 end to here
S0, S1 = 54.4, 309.6  # the glazed hospitality front between the first and the last screen
SCREENS = (51.2, 98.0, 151.0, 207.5, 261.0, 313.5)
LINK = (-47.2, -38.4)  # the bridges to the towers
BOXES = [(44.0 + 51.4 * k, 54.2 + 51.4 * k, -55.3, -34.5) for k in range(6)] + [(322.6, 330.4, -53.4, -46.6)]
BH = 4.05


def sweep(g, keys, path, prof, out, closed=True, tile=(4.0, 4.0), vfit=False):
    """a profile [(d, z), ...] drawn round a path [(x, y), ...] that runs anticlockwise; d = how far outside the path. Corners are mitred.
    keys: one material, or one for each side (None = leave this side out)"""
    P = np.asarray(path, float)
    n = len(P)
    m = n if closed else n - 1
    Q = np.asarray(prof, float)
    d = np.roll(P, -1, 0) - P
    L = np.hypot(*d.T)
    d = d / (L[:, None] + 1e-12)
    nor = np.c_[d[:, 1], -d[:, 0]]
    mit = []
    for i in range(n):
        a, b = nor[i - 1], nor[i]
        if not closed and i == 0:
            a = b
        if not closed and i == n - 1:
            b = a
        mit.append((a + b) / (1 + a @ b))
    t = np.diff(Q, axis=0)
    s = np.r_[0, np.cumsum(np.hypot(*t.T))]
    nn = np.c_[t[:, 1], -t[:, 0]]
    nn /= np.linalg.norm(nn, axis=1, keepdims=True) + 1e-12
    if (nn * np.asarray(out, float)).sum(1).mean() < 0:
        nn = -nn
    N = np.vstack([nn[:1], (nn[:-1] + nn[1:]) / 2, nn[-1:]])
    N /= np.linalg.norm(N, axis=1, keepdims=True) + 1e-12
    v = s / s[-1] if vfit else s / tile[1]
    for i in range(m):
        k = keys if isinstance(keys, str) else keys[i]
        if not k:
            continue
        A = P[i] + np.outer(Q[:, 0], mit[i])
        B = P[(i + 1) % n] + np.outer(Q[:, 0], mit[(i + 1) % n])
        q = len(Q)
        V = np.r_[np.c_[A, Q[:, 1]], np.c_[B, Q[:, 1]]]
        NN = np.c_[N[:, :1] * nor[i], N[:, 1]]
        NN = np.r_[NN, NN]
        ua, ub = (A - P[i]) @ d[i], (B - P[i]) @ d[i]
        UV = np.r_[np.c_[ua / tile[0], v], np.c_[ub / tile[0], v]]
        F = np.array([f for j in range(q - 1) for f in ((j, q + j, q + j + 1), (j, q + j + 1, j + 1))])
        f = np.cross(V[F[0, 1]] - V[F[0, 0]], V[F[0, 2]] - V[F[0, 0]])
        if f @ NN[F[0, 0]] < 0:
            F = F[:, ::-1]
        g.m.add(k, V, NN, UV, F)


def flat(g, key, poly, z, up=1, tile=4.0, off=(0, 0), holes=()):
    """a level surface of any outline"""
    from shapely.geometry import Polygon
    from shapely import constrained_delaunay_triangles as cdt

    S = Polygon(poly) if not hasattr(poly, "geoms") and not hasattr(poly, "exterior") else poly
    for h in holes:
        S = S.difference(Polygon(h))
    for p in S.geoms if hasattr(S, "geoms") else [S]:
        for t in cdt(p.buffer(0)).geoms:
            q = np.array(t.exterior.coords)[:3]
            g.tri(key, np.c_[q, np.full(3, z)], (0, 0, up), (q - off) / tile)


def rail(g, key, path, z, h=1.1, step=2.0, bars=(0.28, 0.55, 0.82, 1.1), lean=0.0, w=0.05, closed=True, thin=0.03):
    """a railing round a path: posts and level bars, seen from both sides"""
    P = np.asarray(path, float)
    n = len(P)
    m = n if closed else n - 1
    for i in range(m):
        a, b = P[i], P[(i + 1) % n]
        L = np.hypot(*(b - a))
        d = (b - a) / L
        o = np.array([d[1], -d[0]])
        k = max(1, int(round(L / step)))
        for t in np.linspace(0, 1, k + 1)[: None if (not closed and i == m - 1) else -1]:
            p = a + (b - a) * t
            g.bar(key, (*p, z), (*(p + o * lean), z + h), w)
        for q in bars:
            r = thin if q < h else w
            g.bar(key, (*(a + o * lean * q / h), z + q), (*(b + o * lean * q / h), z + q), r)


def rect(x0, x1, y0, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def grown(path, d):
    P = np.asarray(path, float)
    e = np.roll(P, -1, 0) - P
    e /= np.linalg.norm(e, axis=1, keepdims=True)
    n = np.c_[e[:, 1], -e[:, 0]]
    a = np.roll(n, 1, 0)
    return P + (a + n) / (1 + (a * n).sum(1, keepdims=True)) * d


UP = [
    (X0, YB0),
    (X1, YB0),
    (X1, YF0),
    (N1, YF0),
    (N1, NY),
    (N0, NY),
    (N0, YF0),
    (X0, YF0),
]  # sides: back, T1 end, front, podium x3, front of the T16 block, T16 end
LO = rect(X0, X1, YB0, YL0)
A_ = np.radians(np.linspace(0, 84, 9))
PU = [(DU - 0.32, ZR), (DU - 0.30, ZL1 + 0.27), (DU, ZL1 + 0.24), *[(DU * np.cos(t), ZL1 - HU * np.sin(t)) for t in A_]]
PL = [(DL - 0.22, Z1), (DL - 0.20, Z1 + 0.10), (DL, Z1 + 0.08), *[(DL * np.cos(t), Z1 - 0.1 - HL * np.sin(t)) for t in A_]]


def shell(g):
    """the two rolls, the glass between, floors, the podium"""
    q = lambda *a, **k: g.quad(*a, **k)
    front = (0, 1, 0)
    # upper roll: silver, plum round the podium and on the T16 block's front
    p = UP
    sweep(g, ["broll2", "broll2", None, "bplumd", "bplumd", "bplumd", None, "broll2"], p, PU, (1, -0.3), tile=(6.0, 6.0))
    g.sheet("broll2", [PLUM, X1 + DU], [(YF0 + d, z) for d, z in PU], (1, -0.3), 6.0)

    def film(
        x0, x1, y, prof, key, w
    ):  # a printed film on a roll's front: the words run once every w metres, the picture's full height over the curve
        Q = np.array(prof)
        s = np.r_[0, np.cumsum(np.hypot(*np.diff(Q, axis=0).T))]
        s /= s[-1]
        for i in range(len(Q) - 1):
            t = Q[i + 1] - Q[i]
            n = np.array([t[1], -t[0]])
            n = n if n @ (1, -0.3) > 0 else -n
            u0, u1 = (x1 - x0) / w, 0.0
            q(
                key,
                [
                    (x0, y + Q[i, 0], Q[i, 1]),
                    (x1, y + Q[i, 0], Q[i, 1]),
                    (x1, y + Q[i + 1, 0], Q[i + 1, 1]),
                    (x0, y + Q[i + 1, 0], Q[i + 1, 1]),
                ],
                (0, *n),
                uv=[(u0, s[i]), (u1, s[i]), (u1, s[i + 1]), (u0, s[i + 1])],
            )

    film(N1 - DU, PLUM, YF0, PU, "bplumt", 13.0)
    film(X0 - DU, N0 + DU, YF0, PU, "bplumt", N0 - X0 + 2 * DU)
    # lower roll: silver behind and at the ends, the film in front as far as the first screen, then the yellow band wrapped round it
    sweep(g, ["broll2", "broll2", None, "broll2"], LO, PL, (1, -0.3), tile=(6.0, 6.0))
    film(X0 - DL, PLUM, YL0, PL, "bplumt2", 16.0)
    g.sheet("broll2", [S1 + 8.2, X1 + DL], [(YL0 + d, z) for d, z in PL], (1, -0.3), 6.0)
    g.sheet("broll2", [PLUM, S1 + 8.2], [(YL0 + d, z) for d, z in PL[6:]], (1, -0.6), 6.0)
    band = lambda key, x0, x1, z0, z1, y: q(
        key, [(x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1)], front, uv=[(-x0 / 32, 1), (-x1 / 32, 1), (-x1 / 32, 0), (-x0 / 32, 0)]
    )
    a, b = PLUM, S1 + 8.2
    band("bband", a, b, 4.98, Z1 + 0.14, YB + 0.05)
    g.box("bbandedge", a, b, YB - 0.05, YB + 0.045, 4.96, Z1 + 0.16)
    # the first floor: its glass all round, rows of pale fins on it, the balcony's floor, the railing
    sweep(g, "bfglass", UP, [(0, Z1), (0, 9.75)], (1, 0), tile=(8.0, 3.65))
    for z in (7.02, 7.94, 8.86):
        sweep(g, "bfin2", UP, [(0.0, z - 0.035), (0.13, z - 0.035), (0.13, z + 0.035), (0.0, z + 0.035)], (1, 0))
    flat(g, "bbalc", rect(X0 - DL + 0.2, X1 + DL - 0.2, YB0 - DL + 0.2, YL0 + DL - 0.2), Z1, 1, 4.0)
    lip = grown(LO, DL - 0.32)
    rail(g, "bsteel", lip, Z1, 1.12, 2.02)
    # the glazed front between the first and the last screen: flush with the bands, closed at its ends
    y = YB - 0.45
    band("bgallery", S0, S1, Z1, 9.62, y)
    band("bband2", S0, S1, 9.10, 9.99, YB + 0.02)
    q("bdarkm", [(S0, YB + 0.02, 9.10), (S1, YB + 0.02, 9.10), (S1, y, 9.10), (S0, y, 9.10)], (0, 0, -1))
    g.box("bbandedge", S0, S1, y, YB + 0.015, 9.12, 9.98)
    for x, o in ((S0, -1), (S1, 1)):
        q("bgarwall", [(x, YF0, Z1), (x, YB, Z1), (x, YB, 9.95), (x, YF0, 9.95)], (o, 0, 0))
    # the podium: a red-plum wall at the back, a dark screen in it, three white steps
    q(
        "bpodium",
        [(N0 + 0.05, NY + 0.16, Z1), (N1 - 0.05, NY + 0.16, Z1), (N1 - 0.05, NY + 0.16, 9.72), (N0 + 0.05, NY + 0.16, 9.72)],
        front,
        uv=[(1, 1), (0, 1), (0, 0), (1, 0)],
    )
    c = (N0 + N1) / 2
    for dx, h in ((0, 0.62), (1.5, 0.42), (-1.5, 0.30)):
        g.box("bstepw", c + dx - 0.75, c + dx + 0.75, NY + 3.3, NY + 4.7, Z1, Z1 + h)
    for x, o in ((N0 + 0.12, 1), (N1 - 0.12, -1)):
        q("bredp", [(x, NY + 0.2, Z1), (x, NY + 3.4, Z1), (x, NY + 3.4, 9.7), (x, NY + 0.2, 9.7)], (o, 0, 0))
    # curved pillars that carry the roof's edge: on the balcony behind, at the podium's corner and past the last screen
    a = [(0.30, Z1), (0.33, 7.4), (0.48, 8.3), (0.82, 9.1), (1.55, 9.93)]
    xs = GX0 + GW * np.arange(NG + 1)
    for x in xs[1:-1:2]:
        fin(g, "bpillar", x, YB0, -1, a, 0.30, 0.24)
    for x in [v for v in xs if v < PLUM + 1 and not N0 - 1 < v < N1 + 1 or v > S1 + 9]:
        fin(g, "bpillar", x, YF0, 1, a, 0.30, 0.24)


def fin(g, key, x, y, s, prof, h, back):
    """a flaring pillar: prof [(d, z), ...] is its outer edge, d outward (s = +1 towards the track), h half its width"""
    E = [(y + s * d, z) for d, z in prof]
    g.sheet(key, [x - h, x + h], E, (s, -0.2), 4.0)
    for o in (-1, 1):
        g.endcap(key, x + o * h, o, [(y - s * back, prof[0][1]), *E, (y - s * back, prof[-1][1])])


def ground_floor(g):
    """garages in front, stores and doors behind, closed walls at both ends"""
    q = lambda *a, **k: g.quad(*a, **k)
    front = (0, 1, 0)
    n, w = NG, GW
    a, b = GX0, GX0 + NG * GW
    c = a + 3 * w
    q(
        "bgarhead",
        [(c, YG, 3.05), (b, YG, 3.05), (b, YG, 4.0), (c, YG, 4.0)],
        front,
        uv=[((n - 3) / 4, 1), (0, 1), (0, 0), ((n - 3) / 4, 0)],
    )
    q(
        "bgarage",
        [(c, YG - DP, 0.02), (b, YG - DP, 0.02), (b, YG - DP, 3.6), (c, YG - DP, 3.6)],
        front,
        uv=[((n - 3) / 4, 1), (0, 1), (0, 0), ((n - 3) / 4, 0)],
    )
    q("bgarfloor", [(c, YG - DP, 0.025), (b, YG - DP, 0.025), (b, YG + 0.05, 0.025), (c, YG + 0.05, 0.025)], (0, 0, 1))
    q("bdark", [(c, YG - DP, 3.6), (b, YG - DP, 3.6), (b, YG, 3.6), (c, YG, 3.6)], (0, 0, -1))
    q(
        "bgshut",
        [(a, YG + 0.02, 0.0), (c, YG + 0.02, 0.0), (c, YG + 0.02, 4.0), (a, YG + 0.02, 4.0)],
        front,
        uv=[(1, 1), (0, 1), (0, 0), (1, 0)],
    )  # the first three bays are closed: roller doors and vents
    arch = [(YG + 0.75, -0.02), (YG + 0.78, 1.6), (YG + 0.95, 2.7), (YG + 1.35, 3.6), (YG + 2.0, 4.15), (YG + 3.0, 4.52), (YB - 0.75, 4.86)]
    for k in range(n + 1):
        x = a + k * w
        h = 0.34 if 0 < k < n else 0.45
        g.sheet("bpillar", [x - h, x + h], arch, (1, -0.2), 4.0)
        for sx in (-1, 1):
            g.endcap("bpillar", x + sx * h, sx, [(YG - 0.3, -0.02), *arch, (YG - 0.3, 4.86)])
            if k > 3 or (k == 3 and sx > 0):
                q(
                    "bgarwall",
                    [(x + sx * 0.12, YG - DP, 0), (x + sx * 0.12, YG, 0), (x + sx * 0.12, YG, 3.6), (x + sx * 0.12, YG - DP, 3.6)],
                    (sx, 0, 0),
                )
    g.sheet("bsoffit2", [X0, X1], [(YG, 4.0), (YG + 1.2, 4.28), (YG + 2.4, 4.50), (YL0 + 0.25, 4.57)], (0.2, -1), 4.0)
    # the T16 block's plain ground floor, and the end walls
    e0, e1, yb = X0 + 0.7, X1 - 0.3, YB0 + 3.6
    q("bpalew", [(e0, YG + 0.9, -0.3), (a - 0.45, YG + 0.9, -0.3), (a - 0.45, YG + 0.9, 4.56), (e0, YG + 0.9, 4.56)], front, 3.0)
    for x, o in ((e0, -1), (e1, 1)):
        y1 = YG + 0.9 if o < 0 else YG
        ys = [YB0 + 0.4, YB0 + 5.4, y1]
        q(
            "bgpanel",
            [(x, ys[0], -0.3), (x, ys[2], -0.3), (x, ys[2], 4.62), (x, ys[0], 4.62)],
            (o, 0, 0),
            uv=[(0, 1), ((ys[2] - ys[0]) / 9.6, 1), ((ys[2] - ys[0]) / 9.6, 0), (0, 0)],
        )
        for y in (YB0 + 9.0, YB0 + 17.5):
            g.box("bdoor", x - 0.06, x + 0.06, y - 1.0, y + 1.0, 0.0, 2.5)
            g.box("bbandedge", x - (0.9 if o < 0 else 0), x + (0.9 if o > 0 else 0), y - 1.3, y + 1.3, 2.75, 2.85)
    # behind: a wall set back under the roll, glazed and closed bays by turns, a pillar at every bay, two solid corners
    q(
        "bgback",
        [(e0, yb, -0.3), (e1, yb, -0.3), (e1, yb, 4.62), (e0, yb, 4.62)],
        (0, -1, 0),
        uv=[(e0 / 32.4, 1), (e1 / 32.4, 1), (e1 / 32.4, 0), (e0 / 32.4, 0)],
    )
    flat(g, "bsoffit2", rect(e0, e1, YB0 - 0.3, yb), 4.56, -1, 4.0)
    for x0, x1 in ((e0, e0 + 5.0), (e1 - 5.0, e1)):
        g.box("bgpanel1", x0, x1, YB0 + 0.4, yb, -0.3, 4.62, 2.4, top=False, bottom=False, skip=("y1", "x0") if x0 == e0 else ("y1", "x1"))
    arch2 = [(-3.0, -0.02), (-2.97, 1.6), (-2.80, 2.7), (-2.4, 3.55), (-1.7, 4.15), (-0.6, 4.5), (1.1, 4.86)]
    for k in range(1, n):
        x = a + k * w
        fin(g, "bpillar", x, YB0, -1, arch2, 0.3, 3.75)
    for x0, x1 in ((e0, e1),):
        flat(g, "bbalc", rect(x0 - 2.4, x1 + 2.4, YB0 - 1.9, yb), 0.06, 1, 4.0)
        g.quad(
            "bconc",
            [(x0 - 2.4, YB0 - 1.9, -0.2), (x1 + 2.4, YB0 - 1.9, -0.2), (x1 + 2.4, YB0 - 1.9, 0.06), (x0 - 2.4, YB0 - 1.9, 0.06)],
            (0, -1, 0),
        )


def terrace(g, m):
    """the roof: square tiles between concrete strips, the railing, the long glass boxes with their green decks, lamps, a whip aerial"""
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    edge = grown(UP, DU - 0.32)
    whole = Polygon(edge)
    boxes = unary_union([Polygon(rect(*b)) for b in BOXES])
    T = 6.13
    y1 = -30.45
    y0 = y1 - 4 * T
    x0 = X0 - 1.0
    x1 = x0 + T * int((X1 + 1.2 - x0) / T)
    field = Polygon(rect(x0, x1, y0, y1)).intersection(Polygon(grown(UP, 1.2)))
    flat(g, "bterr", field.difference(boxes), ZR, 1, T * 4, (x0, y0))
    flat(g, "bterrm", whole.difference(field).difference(boxes), ZR, 1, 6.0)
    rail(g, "bsteel", grown(UP, DU - 0.12), ZR + 0.05, 1.18, 3.0, bars=(0.32, 0.6, 0.88, 1.18), lean=0.20, w=0.06)
    for a, b, c, d in BOXES:
        roofbox(g, a, b, c, d)
    e = YF0 + DU - 0.1
    for x in np.arange(26.0 + 18, X1, 23.0):
        g.bar("bsteel", (x, e, ZR + 1.2), (x, e, ZR + 1.75), 0.05)
        g.box("bblk", x - 0.24, x + 0.24, e - 0.05, e + 0.28, ZR + 1.7, ZR + 2.05)
    for x in np.arange(30.0, X1, 31.0):
        e2 = YB0 - DU + 0.1
        g.bar("bsteel", (x, e2, ZR + 1.2), (x, e2, ZR + 1.8), 0.05)
        g.box("bacw", x - 0.3, x + 0.3, e2 - 0.35, e2 + 0.05, ZR + 1.75, ZR + 2.1)
    g.tube("bsteel", (18.6, YF0 + 0.6, ZR), (18.6, YF0 + 0.6, ZR + 7.0), 0.04, 6)


def roofbox(g, x0, x1, y0, y1):
    z0, z1 = ZR, ZR + BH
    R = rect(x0, x1, y0, y1)
    sweep(g, "bfglass", R, [(0, z0), (0, z1 - 0.3)], (1, 0), tile=(8.0, 3.75))
    for z in np.arange(z0 + 0.12, z1 - 0.4, 0.74):
        sweep(g, "bfin2", R, [(0, z - 0.035), (0.12, z - 0.035), (0.12, z + 0.035), (0, z + 0.035)], (1, 0))
    sweep(g, "bfin2", R, [(0.0, z1 - 0.32), (0.10, z1 - 0.32), (0.10, z1), (-0.30, z1), (-0.30, z1 - 0.5)], (0.3, 1))
    flat(g, "bdeckg", rect(x0 + 0.3, x1 - 0.3, y0 + 0.3, y1 - 0.3), z1 - 0.5, 1, 4.0)
    c = (x0 + x1) / 2
    L = y1 - y0
    if L > 12:
        for k in range(4):
            g.box("bacw", c - 3.2 + k * 1.55, c - 2.0 + k * 1.55, y0 + L * 0.42, y0 + L * 0.42 + 0.9, z1 - 0.5, z1 + 0.75)
        g.box("bacw", c + 0.6, x1 - 0.5, y0 + L * 0.60, y0 + L * 0.60 + 0.7, z1 - 0.5, z1 + 0.1)
    else:
        g.box("bacw", c - 1.8, c + 1.4, (y0 + y1) / 2 - 0.3, (y0 + y1) / 2 + 0.3, z1 - 0.5, z1 + 0.05)
    for y in (y1 - 3.4, y1 - 1.6) if L > 12 else (y0 + 2.2, y0 + 3.6):  # white double doors onto the terrace
        for x, o in ((x1, 1), (x0, -1)):
            a, b = (x, x + o * 0.09)
            g.box("bframe", min(a, b), max(a, b), y - 0.75, y + 0.75, z0, z0 + 2.45)
            g.quad(
                "bdoor",
                [
                    (b + o * 0.01, y - 0.62, z0 + 0.1),
                    (b + o * 0.01, y + 0.62, z0 + 0.1),
                    (b + o * 0.01, y + 0.62, z0 + 2.3),
                    (b + o * 0.01, y - 0.62, z0 + 2.3),
                ],
                (o, 0, 0),
            )


def links(g, towers, R):
    """from each end a covered bridge at the first floor and the terrace above it, into the round tower"""
    y0, y1 = LINK
    for (cx, cy, _), xe, o in zip(towers, (X0, X1), (-1, 1)):
        xt = lambda y: cx - o * np.sqrt(max(0.0, (R - 0.35) ** 2 - (y - cy) ** 2))
        a = (xe + o * (DU - 0.5), xe + o * (DL - 0.4))
        for z, rim, d, key in ((ZR, a[0], 0.75, "bterrm"), (Z1, a[1], 0.7, "bbalc")):
            ys = np.linspace(y0, y1, 9)
            ring = [(rim, y0), *[(xt(y), y) for y in ys], (rim, y1)]
            ring = ring if o > 0 else ring[::-1]
            flat(g, key, ring, z, 1, 6.0)
            flat(g, "bsoffit2", ring, z - d, -1, 4.0)
            for y, s in ((y0, -1), (y1, 1)):
                x2 = xt(y)
                t = np.radians(np.linspace(80, -80, 8))
                g.sheet(
                    "broll2",
                    sorted((rim, x2)),
                    [(y + s * (0.42 * np.cos(v)), z + 0.12 - (d + 0.12) / 2 + (d + 0.12) / 2 * np.sin(v)) for v in t],
                    (s, 0),
                    6.0,
                )
                rail(g, "bsteel", [(rim, y), (x2, y)], z, 1.1, 1.6, closed=False)
        for y, s in ((y0 + 0.5, -1), (y1 - 0.5, 1)):
            x2 = xt(y)
            g.quad(
                "bfglass",
                [(xe + o * 0.1, y, Z1), (x2, y, Z1), (x2, y, ZR - 0.75), (xe + o * 0.1, y, ZR - 0.75)],
                (0, s, 0),
                uv=[(0, 1), (0.8, 1), (0.8, 0), (0, 0)],
            )
        for y in (y0 + 1.2, y1 - 1.2):
            x = xe + o * 3.6
            g.tube("bcol", (x, y, -0.3), (x, y, Z1 - 0.7), 0.42, 12)


def screens(g):
    front = (0, 1, 0)
    for x in SCREENS:
        g.box("bscreen", x - 3.2, x + 3.2, YB - 0.9, YB + 0.40, 5.45, 10.25)
        g.quad(
            "btvpit",
            [(x - 2.95, YB + 0.42, 5.75), (x + 2.95, YB + 0.42, 5.75), (x + 2.95, YB + 0.42, 9.95), (x - 2.95, YB + 0.42, 9.95)],
            front,
            uv=[(1, 1), (0, 1), (0, 0), (1, 0)],
        )


def people(g):
    """on the terrace behind the railing: the game's own crowd stands on every surface called seats"""
    r = np.random.default_rng(60)
    y = YF0 + DU - 1.5
    for x0, x1, dn in ((62, 128, 0.9), (150, 322, 0.45)):
        for x in np.sort(r.uniform(x0, x1, int((x1 - x0) * dn))):
            yy = y - r.uniform(0, 0.9)
            g.m.add(
                "seat_bank",
                [(x, yy, ZR + 0.02), (x + 0.5, yy, ZR + 0.02), (x + 0.25, yy + 0.5, ZR + 0.02)],
                [[0, 0, 1]] * 3,
                np.zeros((3, 2)),
                [[0, 1, 2]],
            )


def build(g, B, towers, R):
    shell(g)
    ground_floor(g)
    terrace(g, g.m)
    links(g, towers, R)
    screens(g)
    people(g)


# ---- textures ------------------------------------------------------------------------------------------------------------
def tex_fglass(seed=71, W=1024, H=448):
    """a storey of the set-back glazing, 8 x 3.65 m: blue-green panes 2 m wide, a slow change from pane to pane, a pale sky at the top of each"""
    r = np.random.default_rng(seed)
    im = np.zeros((H, W, 3))
    y = np.linspace(0, 1, H)[:, None]
    for i in range(4):
        for j in range(4):
            g_ = r.uniform(0.75, 1.25)
            c = np.array([44, 86, 92.0]) * g_
            a, b, c0, d = i * W // 4, (i + 1) * W // 4, j * H // 4, (j + 1) * H // 4
            im[c0:d, a:b] = c
    im *= (1.18 - 0.42 * y)[..., None]
    x = np.arange(W)
    for k in range(5):
        s = np.abs(x - k * W / 4) < 4
        im[:, s] = (150, 160, 158)
    return Image.fromarray(np.clip(im + r.normal(0, 1.2, (H, W, 1)), 0, 255).astype(np.uint8))


def tex_terrace(noise, seed=72, n=1024):
    """the terrace, four tiles of 6.13 m each way: pale pink-beige fields cast in slabs, darker bands between them"""
    r = np.random.default_rng(seed)
    v = np.zeros((n, n, 3))
    t = n // 4
    base = np.array([186, 174, 163.0])
    for i in range(4):
        for j in range(4):
            v[i * t : (i + 1) * t, j * t : (j + 1) * t] = base * r.uniform(0.95, 1.05)
    a = np.arange(n)
    band = ((a + 10) % t) < 20
    fine = (a % (t // 4)) < 2
    v[fine] *= 0.95
    v[:, fine] *= 0.95
    v[band] = (132, 120, 110)
    v[:, band] = (132, 120, 110)
    v *= (1 + 0.035 * noise(r, n, 1.5))[..., None]
    return Image.fromarray(np.clip(v, 0, 255).astype(np.uint8))


def tex_back(seed=73, W=2048, H=310):
    """the paddock side's ground floor, 32.4 x 4.9 m, four bays: glazed, closed with a door, roller door, glazed"""
    r = np.random.default_rng(seed)
    im = Image.new("RGB", (W, H), (118, 124, 130))
    d = ImageDraw.Draw(im)
    b = W // 4
    u = b / 8.1
    for k in range(4):
        x = k * b
        for i in range(1, 6):
            d.line((x + i * b // 6, 0, x + i * b // 6, H), fill=(96, 102, 108), width=2)
        for j in range(1, 4):
            d.line((x, j * H // 4, x + b, j * H // 4), fill=(96, 102, 108), width=2)
        if k in (0, 3):
            for i in range(5):
                for j in range(3):
                    g = r.uniform(0.7, 1.2)
                    d.rectangle(
                        (x + 40 + i * 86, 20 + j * 92, x + 40 + i * 86 + 82, 20 + j * 92 + 88), fill=tuple(int(v * g) for v in (36, 70, 74))
                    )
            for j in range(4):
                d.rectangle((x + 36, 16 + j * 92, x + 472, 20 + j * 92), fill=(168, 174, 176))
        elif k == 1:
            d.rectangle((x + 60, H - int(2.3 * u) - 19, x + 60 + int(1.9 * u), H - 19), fill=(58, 66, 72))
            d.line((x + 60 + int(0.95 * u), H - int(2.3 * u) - 19, x + 60 + int(0.95 * u), H - 19), fill=(140, 146, 150), width=3)
            d.rectangle((x + 300, 60, x + 440, 120), fill=(70, 76, 80))
            [d.line((x + 300, 66 + 9 * j, x + 440, 66 + 9 * j), fill=(130, 136, 140), width=3) for j in range(6)]
        else:
            d.rectangle((x + 70, 50, x + 440, H - 19), fill=(142, 146, 148))
            for j in range(18):
                d.line((x + 70, 56 + j * 13, x + 440, 56 + j * 13), fill=(112, 116, 120), width=2)
    return im


def tex_shut(seed=74, W=1536, H=253):
    """the three closed bays under the podium, 24.3 x 4 m: pale warm walls, a vent grid, two roller doors, blue plates above them"""
    im = Image.new("RGB", (W, H), (196, 178, 162))
    d = ImageDraw.Draw(im)
    u = W / 24.3
    X = lambda m: int(m * u)
    Y = lambda z: int((4.0 - z) * u)
    for k in range(1, 3):
        d.line((X(8.1 * k), 0, X(8.1 * k), H), fill=(170, 152, 138), width=3)
    for i in range(6):
        for j in range(3):
            d.rectangle((X(1.6 + i * 0.85), Y(2.2 - j * 0.62), X(1.6 + i * 0.85 + 0.6), Y(2.2 - j * 0.62 - 0.38)), fill=(66, 62, 60))
    for k, a in ((1, 9.3), (2, 17.4)):
        d.rectangle((X(a), Y(2.9), X(a + 5.6), H), fill=(92, 88, 88))
        [d.line((X(a), Y(2.9) + 8 * j, X(a + 5.6), Y(2.9) + 8 * j), fill=(120, 114, 112), width=2) for j in range(24)]
        d.rectangle((X(a - 0.2), Y(3.55), X(a + 5.8), Y(3.0)), fill=(34, 62, 128))
        d.ellipse((X(a + 2.6), Y(3.5), X(a + 3.05), Y(3.05)), fill=(232, 234, 236))
    return im


def tex_panel(seed=75, W=960, H=490):
    """the end walls, 9.6 x 4.9 m: blue-grey metal panels 1.2 x 1.23 m"""
    r = np.random.default_rng(seed)
    im = np.zeros((H, W, 3))
    for i in range(8):
        for j in range(4):
            im[j * H // 4 : (j + 1) * H // 4, i * 120 : (i + 1) * 120] = np.array([124, 130, 137.0]) * r.uniform(0.95, 1.05)
    for i in range(8):
        im[:, i * 120 : i * 120 + 3] *= 0.72
    for j in range(4):
        im[j * H // 4 : j * H // 4 + 3] *= 0.72
    return Image.fromarray(im.astype(np.uint8))


def film_art(BT, W, H, reps):
    """the plum film on a roll: the badge in a small red field and the circuit's name in one line along its upper third, paler and warmer towards the bottom as in the sun"""
    g = (
        '<defs><linearGradient id="pf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2C1638"/><stop offset="0.45" stop-color="#4A2347"/><stop offset="1" stop-color="#7A3F4C"/></linearGradient></defs>'
        + f'<rect width="{W}" height="{H}" fill="url(#pf)"/>'
    )
    for k in range(reps):
        w = W / reps
        x = w * k
        g += (
            BT.rect(x + w * 0.05, H * 0.17, w * 0.19, H * 0.17, "#E0382F")
            + BT.word("sans", x + w * 0.145, H * 0.255, 0, "#F8F6F4", w=w * 0.15)[0]
            + BT.word("stretch_name", x + w * 0.62, H * 0.255, 0, "#F3EEF2", w=w * 0.66)[0]
        )
    return g


def tex_edge(noise, seed=76, n=512):
    """the rolls' skin, a 6 m tile: smooth painted metal, one joint a tile, the faintest unevenness"""
    r = np.random.default_rng(seed)
    v = 222 + 2.5 * noise(r, n, 1.7)
    v[:, :3] -= 58
    v[:, 3:5] += 12
    return Image.fromarray(np.clip(np.stack([v * 0.985, v * 0.995, v * 1.01], -1), 0, 255).astype(np.uint8))


def podium_art(BT, W, H):
    a = W * 0.24
    g = (
        BT.rect(0, 0, W, H, "#4B1F45")
        + BT.rect(0, 0, W * 0.10, H, "#C8242B")
        + BT.rect(W * 0.90, 0, W * 0.10, H, "#C8242B")
        + BT.rect(a, H * 0.10, W * 0.52, H * 0.74, "#15121A")
        + BT.rect(a + 14, H * 0.10 + 14, W * 0.52 - 28, H * 0.74 - 28, "#2A1430")
    )
    return (
        g
        + BT.BADGE(W * 0.5 - H * 0.17, H * 0.18, H * 0.34)
        + BT.word("sans", W * 0.5, H * 0.68, 0, "#F6F2F4", w=W * 0.34)[0]
        + BT.BADGE(W * 0.13, H * 0.33, H * 0.30)
        + BT.BADGE(W * 0.80, H * 0.33, H * 0.30)
    )


def materials(w, tx, conc, brand, png, noise, art):
    P = lambda f, *a: tx(png(f(*a)))
    return {
        "broll2": w.material("Bld_Pit_Edge", (0.66, 0.665, 0.675), 0.36, tex=P(tex_edge, noise), metal=0.4),
        "bplumd": w.material("Bld_Pit_Edge_Plum", (0.13, 0.05, 0.17), 0.45, metal=0.1),
        "bplumt": w.material(
            "Bld_Pit_Film",
            (1, 1, 1),
            0.42,
            tex=w.texture(art(brand, "lc_pit_film", 2048, 640, (1024, 320), lambda BT, W, H: film_art(BT, W, H, 1))),
        ),
        "bplumt2": w.material(
            "Bld_Pit_Film_Low",
            (1, 1, 1),
            0.42,
            tex=w.texture(art(brand, "lc_pit_film_low", 2560, 480, (1280, 240), lambda BT, W, H: film_art(BT, W, H, 1))),
        ),
        "bbandedge": w.material("Bld_Band_Edge", (0.20, 0.19, 0.17), 0.7),
        "bfglass": w.material("Bld_Pit_Glass", (1, 1, 1), 0.09, tex=P(tex_fglass), metal=0.35),
        "bfin2": w.material("Bld_Pit_Fin", (0.66, 0.69, 0.70), 0.45, metal=0.3),
        "bbalc": w.material("Bld_Balcony", (0.52, 0.51, 0.49), 0.9, tex=conc),
        "bpodium": w.material(
            "Bld_Podium", (1, 1, 1), 0.55, tex=w.texture(art(brand, "lc_podium_wall", 2048, 408, (1024, 204), podium_art))
        ),
        "bstepw": w.material("Bld_Podium_Step", (0.86, 0.86, 0.87), 0.5),
        "bpalew": w.material("Bld_Pit_Pale_Wall", (0.72, 0.65, 0.59), 0.85, tex=conc),
        "bgshut": w.material("Bld_Pit_Closed_Bays", (1, 1, 1), 0.7, tex=P(tex_shut)),
        "bgpanel": w.material("Bld_Pit_End_Wall", (1, 1, 1), 0.5, tex=P(tex_panel), metal=0.2),
        "bgback": w.material("Bld_Pit_Back", (1, 1, 1), 0.4, tex=P(tex_back), metal=0.2),
        "bdoor": w.material("Bld_Pit_Door", (0.10, 0.13, 0.145), 0.2, metal=0.3),
        "bgpanel1": w.material("Bld_Pit_Corner", (0.215, 0.235, 0.265), 0.5, tex=conc, metal=0.2),
        "bterr": w.material("Bld_Terrace_Tile", (1, 1, 1), 0.85, tex=P(tex_terrace, noise)),
        "bterrm": w.material("Bld_Terrace_Edge", (0.56, 0.54, 0.51), 0.88, tex=conc),
        "bdeckg": w.material("Bld_Box_Deck", (0.022, 0.19, 0.105), 0.8, tex=conc),
        "bacw": w.material("Bld_Roof_Unit", (0.66, 0.66, 0.63), 0.6),
    }
