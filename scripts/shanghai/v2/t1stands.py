"""The three stands round Turn 1, whole from every side: the straight two-tier stand with its cabins, leaning legs and the big
banner on its end wall; the curved stand under a thin dark roof on columns; the far stand, its seats covered by one long banner;
the green site cabins on the service road in front of the first.

Shapes and colours: the 2024 track walk (24-90 s), heights checked on its frames; positions as before (sight lines and the plan).
Each stand is drawn straight (u along its front, v towards its back, z up) and then set along its own front line, bay by bay.
"""

import numpy as np
from PIL import Image, ImageDraw
import mainstraight as MS, standback as SB

SEAT = {
    "y": (230, 160, 46),
    "o": (214, 112, 48),
    "p": (104, 74, 158),
    "q": (132, 96, 176),
    "k": (228, 74, 92),
    "r": (204, 54, 60),
    "m": (226, 138, 150),
    "w": (222, 214, 206),
    "e": (232, 92, 56),
    "d": (238, 62, 60),
}
MIX = {
    "ty": "yyyyypypyoq",
    "tq": "ppqppyppqyp",
    "tp": "pppqpppqppk",
    "tr": "kkrkkkrkmkk",
    "to": "yyoyywoyyoy",
    "tm": "kmkmwkmkkmw",
    "ta": "ddkdderddkdr",
    "tb": "pdqpkpdpqkp",
    "tc": "kpmdkqkepmkd",
    "tn": "yypyqoypyqk",
    "tg": "ykpyqkmpkyq",
}


class Bend:
    """a mesh that takes faces drawn along a straight line and sets them along a bent front line; straight between two of its points"""

    def __init__(s, m, front, back):
        s.m = m
        s.A = np.asarray(front, float)
        B = np.asarray(back, float)
        s.depth = float(np.linalg.norm(B - s.A, axis=1).mean())
        s.D = (B - s.A) / s.depth
        s.L = np.r_[0, np.cumsum(np.linalg.norm(np.diff(s.A, axis=0), axis=1))]
        t = np.diff(s.A, axis=0)
        s.T = t / np.linalg.norm(t, axis=1, keepdims=True)

    def at(s, u):
        i = np.clip(np.searchsorted(s.L, u, side="right") - 1, 0, len(s.T) - 1)
        return i, (u - s.L[i]) / (s.L[i + 1] - s.L[i])

    def xy(s, u, v):
        u, v = np.atleast_1d(np.asarray(u, float)), np.atleast_1d(np.asarray(v, float))
        i, f = s.at(u)
        f = f[:, None]
        return s.A[i] * (1 - f) + s.A[i + 1] * f + (s.D[i] * (1 - f) + s.D[i + 1] * f) * v[:, None]

    def add(s, key, V, N, UV, F):
        V, N = np.asarray(V, float), np.asarray(N, float)
        i, _ = s.at(np.full(len(V), V[:, 0].mean()))
        t = s.T[i]
        n = np.c_[-t[:, 1], t[:, 0]]
        s.m.add(key, np.c_[s.xy(V[:, 0], V[:, 1]), V[:, 2]], np.c_[N[:, :1] * t + N[:, 1:2] * n, N[:, 2]], UV, F)


def rows(g, nodes, v0, z0, n, dv, dz, mix, first=None, aisle=1, foot=True, vom=None, gap=(), at=None):
    """n rows between every two nodes: step, tread, seats; a stair at every node; first = the first row kept in each bay; vom = (row, row, half width) left out at every node for the ways out"""
    N_ = len(nodes) - 1
    at = set(range(1, N_)) if at is None else set(at)  # at = the nodes that have a way out
    for i, (a, b) in enumerate(zip(nodes[:-1], nodes[1:])):
        for k in range(first[i] if first else 0, n):
            v, z = v0 + k * dv, z0 + k * dz
            o_ = vom is not None and vom[0] <= k < vom[1]
            a, b = nodes[i] + (vom[2] if o_ and i in at else 0.0), nodes[i + 1] - (vom[2] if o_ and i + 1 in at else 0.0)
            if foot or k:
                g.quad("bconc", [(a, v, z - dz), (b, v, z - dz), (b, v, z), (a, v, z)], (0, -1, 0))
            g.quad("bconc", [(a, v, z), (b, v, z), (b, v + dv, z), (a, v + dv, z)], (0, 0, 1))
            s = v + 0.46 * dv
            p, q = (
                a + (0.05 if o_ and i in at else 0.62 if i % aisle == 0 else 0.0),
                b - (0.05 if o_ and i + 1 in at else 0.62 if (i + 1) % aisle == 0 else 0.0),
            )
            cuts = [(x0 - 0.15, x1 + 0.15) for x0, x1, v1 in gap if v + dv > v1 and x0 < q and x1 > p]
            E_ = [p] + [t for x0, x1 in cuts for t in (x0, x1)] + [q]
            for p, q in zip(E_[::2], E_[1::2]):
                if q - p < 1.1:
                    continue
                key = mix((p + q) / 2, k)
                o = ((k * 7 + i * 5) % 32) / 32
                w = (q - p) / 16.0
                g.quad(
                    f"seat_{key}",
                    [(p, s, z + 0.12), (q, s, z + 0.12), (q, s + 0.12, z + 0.80), (p, s + 0.12, z + 0.80)],
                    (0, -1, 0),
                    uv=[(o, 1), (o + w, 1), (o + w, 0), (o, 0)],
                )
                g.quad(
                    f"pan_{key}",
                    [(p, s - 0.34, z + 0.42), (q, s - 0.34, z + 0.42), (q, s, z + 0.44), (p, s, z + 0.44)],
                    (0, 0, 1),
                    uv=[(o, 0.60), (o + w, 0.60), (o + w, 0.10), (o, 0.10)],
                )
        a = nodes[i]
        if i and i % aisle == 0:
            for k in range(max(first[i - 1], first[i]) if first else 0, n):
                if vom is not None and vom[0] <= k < vom[1] and i in at:
                    continue
                v, z = v0 + k * dv, z0 + k * dz
                g.quad(
                    "bstair",
                    [
                        (a - 0.55, v - 0.02, z - dz * 0.5),
                        (a + 0.55, v - 0.02, z - dz * 0.5),
                        (a + 0.55, v - 0.02, z + 0.02),
                        (a - 0.55, v - 0.02, z + 0.02),
                    ],
                    (0, -1, 0),
                )
                g.quad(
                    "bstair",
                    [
                        (a - 0.55, v, z + 0.02),
                        (a + 0.55, v, z + 0.02),
                        (a + 0.55, v + dv * 0.5, z + 0.02),
                        (a - 0.55, v + dv * 0.5, z + 0.02),
                    ],
                    (0, 0, 1),
                )


def ways_out(g, nodes, v0, z0, dv, dz, vom, t=0.20, up=0.95, at=None):
    """the way out at every node between the ends: a landing level with the row in front, a wall each side that climbs with the rows, a dark doorway under the rows behind"""
    k0, k1, hw = vom
    vf, vb, zl = v0 + k0 * dv, v0 + k1 * dv, z0 + (k0 - 1) * dz
    zf, zb = z0 + k0 * dz + up, z0 + k1 * dz + up
    hi = hw - t
    for u in nodes[1:-1] if at is None else [nodes[i] for i in at]:
        g.quad("bconc", [(u - hw, vf, zl), (u + hw, vf, zl), (u + hw, vb, zl), (u - hw, vb, zl)], (0, 0, 1))
        for s in (-1, 1):
            a, b = u + s * hi, u + s * hw
            g.quad("bconc", [(a, vf, zl), (a, vb, zl), (a, vb, zb), (a, vf, zf)], (-s, 0, 0))
            g.quad("bconc", [(b, vf, zl), (b, vb, zl), (b, vb, zb), (b, vf, zf)], (s, 0, 0))
            g.quad("blip2", [(a, vf, zf), (b, vf, zf), (b, vb, zb), (a, vb, zb)], (0, 0, 1))
            g.quad("bconc", [(a, vf, zl), (b, vf, zl), (b, vf, zf), (a, vf, zf)], (0, -1, 0))
        g.quad("bconc", [(u - hi, vb, zl), (u + hi, vb, zl), (u + hi, vb, zb), (u - hi, vb, zb)], (0, -1, 0))
        g.quad("bconc", [(u - hw, vb + t, zb - up), (u + hw, vb + t, zb - up), (u + hw, vb + t, zb), (u - hw, vb + t, zb)], (0, 1, 0))
        g.quad("blip2", [(u - hw, vb, zb), (u + hw, vb, zb), (u + hw, vb + t, zb), (u - hw, vb + t, zb)], (0, 0, 1))
        [
            g.quad(
                "bconc",
                [(u + s * hw, vb, zb - up), (u + s * hw, vb + t, zb - up), (u + s * hw, vb + t, zb), (u + s * hw, vb, zb)],
                (s, 0, 0),
            )
            for s in (-1, 1)
        ]
        g.box("bdark", u - 0.95, u + 0.95, vb - 0.13, vb, zl, zl + 2.15, 2.0, bottom=False, skip=("y1",))


def fence(g, key, a, b, v, z, h=1.05, step=2.3, bars=(0.35, 0.70, 1.05)):
    """a railing between two nodes, seen from both sides"""
    for q in bars:
        g.bar(key, (a, v, z + q), (b, v, z + q), 0.045)
    for u in np.arange(a, b - 0.3, step):
        g.bar(key, (u, v, z), (u, v, z + h), 0.05)


def side(g, key, u, su, ring, tile=6.0, uv=None):
    g.endcap(key, u, su, ring, tile, uv)


def leg(g, u, v0, z0, v1, z1, w=0.95, d=0.75, key="bcol"):
    """a square leg that leans outwards"""
    g.bar(key, (u, v0, z0), (u, v1, z1), w, d)


# ---- the straight stand --------------------------------------------------------------------------------------------------
# where it stands: the satellite picture and the map agree (front corners at x 455 and 617, eleven bays, ten of the lines between them 15.82 m apart); heights from the walk
# (ratios to the vanishing point, so the lens does not matter): front edge 3.5, the upper deck's front 9.4-10.6 at y 35, its top 18.7; the end wall 8.9 high, three steps down to the track
def straight(m, ground):
    n = 11
    A, Z = np.array((455.0, 22.4)), np.array((616.2, 23.4))
    d = (Z - A) / np.linalg.norm(Z - A)
    f = np.r_[[A], A + d * (np.arange(10)[:, None] * 15.82 + 11.2), [Z]]
    b = Bend(m, f, f + np.array([-d[1], d[0]]) * 32.0)
    g = MS.G(b)
    L = b.L
    U = L[-1]
    gz = lambda u, v: float(ground(*b.xy(u, v)[0]))
    N1, DV, DZ, Z0 = 13, 0.85, 0.30, 4.80
    VT, ZT = (
        N1 * DV,
        Z0 + (N1 - 1) * DZ,
    )  # lower tier; the concourse behind it (the whole stand 1.85 m higher, from the walk's vanishing lines and the race film's opening shot)
    first = [
        next(
            (j for j in range(N1 - 2) if Z0 + j * DZ >= max(gz(u, v) for u in np.linspace(a, c, 4) for v in (j * DV, j * DV + 1.0)) + 0.9),
            N1 - 3,
        )
        for a, c in zip(L[:-1], L[1:])
    ]
    first = [min(first[i:]) for i in range(n)]

    def mix_low(u, k):
        s = u + 3.0 * np.sin(k * 1.3 + u / 9.0)
        return (
            "ty" if s < 10 else "tq" if s < 17 else "tp" if s < 45 else "tb" if s < 60 else "ta" if s < 98 else "tc"
        )  # yellow and violet by the main stand, violet, clear red, then all of it mixed (helicopter 2024)

    def mix_up(u, k):
        s = u + 4.0 * np.sin(k * 0.9 + u / 11.0) - 0.5 * k
        return "ty" if s < 8 else "tq" if s < 14 else "tp" if s < 38 else "tb" if s < 52 else "ta" if s < 90 else "tc"

    PLAT = [(L[1] + 0.9, L[1] + 14.6), (L[3] + 0.9, L[3] + 14.6), (L[5] + 0.9, L[7] - 0.9), (L[9] + 0.9, L[9] + 14.6)]
    VF, VK, ZP = VT - 2.65, VT + 0.45, ZT + 0.48  # the open platforms over the last rows
    rows(g, L, 0.0, Z0, N1, DV, DZ, mix_low, first, foot=False, gap=[(a, c, VF) for a, c in PLAT])
    fl = lambda key, v0, v1, z0, z1, out, **q: [
        g.quad(key, [(a, v0, z0), (c, v0, z0), (c, v1, z1), (a, v1, z1)], out, **q) for a, c in zip(L[:-1], L[1:])
    ]
    for i, (a, c) in enumerate(zip(L[:-1], L[1:])):
        v0, z0 = first[i] * DV, Z0 + first[i] * DZ
        gr = min(gz(u, v0 + 1) for u in (a, (a + c) / 2, c)) - 0.6
        # the pale front beam with a rail, the wall set back below it in the shade, its piers and grey panels
        g.quad(
            "blip2",
            [(a, v0 - 0.25, z0 - 0.85), (c, v0 - 0.25, z0 - 0.85), (c, v0 - 0.25, z0 + 0.45), (a, v0 - 0.25, z0 + 0.45)],
            (0, -1, 0),
            6.0,
        )
        g.quad("blip2", [(a, v0 - 0.25, z0 + 0.45), (c, v0 - 0.25, z0 + 0.45), (c, v0, z0 + 0.45), (a, v0, z0 + 0.45)], (0, 0, 1), 6.0)
        g.quad("blip2", [(a, v0, z0), (c, v0, z0), (c, v0, z0 + 0.45), (a, v0, z0 + 0.45)], (0, 1, 0), 6.0)
        g.quad(
            "bunder", [(a, v0 - 0.25, z0 - 0.85), (c, v0 - 0.25, z0 - 0.85), (c, v0 + 1.7, z0 - 0.85), (a, v0 + 1.7, z0 - 0.85)], (0, 0, -1)
        )
        fence(g, "brailk", a, c, v0 - 0.12, z0 + 0.45, 0.60, 2.3, (0.30, 0.60))
        h = z0 - 0.85 - gr
        g.quad(
            "bwallb",
            [(a, v0 + 1.6, gr), (c, v0 + 1.6, gr), (c, v0 + 1.6, z0 - 0.85), (a, v0 + 1.6, z0 - 0.85)],
            (0, -1, 0),
            uv=[(a / 5.75, h / 4.2), (c / 5.75, h / 4.2), (c / 5.75, 0), (a / 5.75, 0)],
        )
        if i and first[i] != first[i - 1]:
            j0 = first[i - 1]
            g.quad(
                "bconc",
                [
                    (a, j0 * DV - 0.25, Z0 + j0 * DZ - 0.85),
                    (a, v0 + 1.6, Z0 + j0 * DZ - 0.85),
                    (a, v0 + 1.6, z0 + 0.45),
                    (a, j0 * DV - 0.25, Z0 + j0 * DZ + 0.45),
                ],
                (-1, 0, 0),
            )
            g.slope_rail("brailk", a - 0.06, ((j0 * DV, Z0 + j0 * DZ), (v0, z0)), 1.05, 1.0)
    # the upper deck: its front beam, 20 rows, the raked underside, a low wall and a railing along its top
    V2, Z2, N2, DU, DW = 13.2, 12.2, 20, 0.88, 0.40
    VB, ZB = V2 + N2 * DU, Z2 + (N2 - 1) * DW
    ZF = Z2 - 0.6
    FL = 3.4
    WAY = (1, 7, 1.55)
    rows(g, L, V2, Z2, N2, DU, DW, mix_up, foot=False, vom=WAY)
    ways_out(g, L, V2, Z2, DU, DW, WAY)
    fl("blip2", V2 - 0.25, V2 - 0.25, ZF, Z2 + 0.55, (0, -1, 0), tile=6.0)
    fl("blip2", V2 - 0.25, V2, Z2 + 0.55, Z2 + 0.55, (0, 0, 1), tile=6.0)
    fl("blip2", V2, V2, Z2, Z2 + 0.55, (0, 1, 0), tile=6.0)
    und = lambda v: ZF + max(0.0, v - V2 - FL) * (ZB - 0.70 - ZF) / (VB + 0.45 - V2 - FL)
    fl("bunder", V2 - 0.25, V2 + FL, ZF, ZF, (0, 0, -1))
    fl("bunder", V2 + FL, VB + 0.45, ZF, und(VB + 0.45), (0, 0.4, -1))
    fl("bconc", VB + 0.45, VB + 0.45, und(VB + 0.45), ZB + 0.75, (0, 1, 0), tile=6.0)
    fl("bconc", VB, VB + 0.45, ZB + 0.75, ZB + 0.75, (0, 0, 1))
    fl("bconc", VB, VB, ZB, ZB + 0.75, (0, -1, 0))
    for a, c in zip(L[:-1], L[1:]):
        fence(g, "brailw", a, c, VB + 0.2, ZB + 0.75, 0.95, 2.3, (0.45, 0.95))
        fence(g, "brailk", a, c, V2 - 0.12, Z2 + 0.55, 0.55, 2.3, (0.28, 0.55))
    # the concourse under it: green carpet, a very dark green wall at the back, square posts under the deck's front; behind, a gallery with a solid parapet
    VC, VP = VT + 6.6, 22.6
    fl("bcarpet", VT, VC, ZT, ZT, (0, 0, 1))
    fl("bcwall", VC, VC, ZT, ZF + 0.9, (0, -1, 0))
    fl("bshade", VC + 0.25, VC + 0.25, ZT, und(VC + 0.25), (0, 1, 0))
    fl("bconc", VC, VP, ZT, ZT, (0, 0, 1))
    fl("bunder", VC, VP, ZT - 0.45, ZT - 0.45, (0, 0, -1))
    for a, c in zip(L[:-1], L[1:]):
        [
            g.box("bcol", u - 0.13, u + 0.13, V2 + 0.02, V2 + 0.28, ZT, ZF + 0.02, 4.0, top=False, bottom=False)
            for u in ((a, (a + c) / 2) if a > 0.1 else ((a + c) / 2,))
        ]
    fl("bconc", VP, VP, ZT - 0.45, ZT + 1.05, (0, 1, 0), tile=6.0)
    fl("bconc", VP - 0.22, VP - 0.22, ZT, ZT + 1.05, (0, -1, 0), tile=6.0)
    fl("bconc", VP - 0.22, VP, ZT + 1.05, ZT + 1.05, (0, 0, 1))
    # open platforms over the last rows, level with the concourse but for two steps: pale walls with a white railing on top, green carpet, a railing behind (helicopter 2024, walk 39-44 s)
    for a, c in PLAT:
        zt, zb = ZP + 0.52, Z0 + (int(VF / DV) - 1) * DZ
        T_ = 0.18
        g.box("blip2", a, c, VF, VF + T_, zb, zt, 6.0, bottom=False)
        [g.box("blip2", x0, x1, VF + T_, VK, zb, zt, 6.0, bottom=False) for x0, x1 in ((a, a + T_), (c - T_, c))]
        g.quad("bcarpet", [(a + T_, VF + T_, ZP), (c - T_, VF + T_, ZP), (c - T_, VK, ZP), (a + T_, VK, ZP)], (0, 0, 1))
        g.quad("blip2", [(a, VK, ZT), (c, VK, ZT), (c, VK, ZP), (a, VK, ZP)], (0, 1, 0), 6.0)
        us = (a + 1.4, a + 3.0)
        g.box("blip2", *us, VK, VK + 0.32, ZT, ZT + 0.24, 4.0, bottom=False)
        w_ = lambda p, q, z, h, n, bars: (
            [g.bar("brailp", (*p, z + h * b_), (*q, z + h * b_), 0.045) for b_ in bars],
            [
                g.bar("brailp", (*(np.array(p) + (np.array(q) - p) * t_), z), (*(np.array(p) + (np.array(q) - p) * t_), z + h), 0.045)
                for t_ in np.linspace(0, 1, n)
            ],
        )
        o = T_ / 2
        w_((a + o, VF + o), (c - o, VF + o), zt, 0.58, int((c - a) / 0.95) + 1, (0.5, 1.0))
        [w_((x, VF + o), (x, VK - 0.05), zt, 0.58, 4, (0.34, 0.67, 1.0)) for x in (a + o, c - o)]
        for x0, x1 in ((a + o, us[0]), (us[1], c - o)):
            w_((x0, VK - 0.06), (x1, VK - 0.06), ZP, 1.05, max(2, int((x1 - x0) / 1.6) + 1), (0.36, 0.68, 1.0))
    a0 = PLAT[0][0]
    [
        fence(g, "brailp", x0, x1, VT + 0.08, ZT, 1.05, 1.9, (0.36, 0.70, 1.05)) for x0, x1 in ((0.35, L[1] - 0.75),)
    ]  # and one along the walkway's edge from the end wall to the first of them
    g.box("bwroom", PLAT[0][0] + 0.3, PLAT[0][0] + 1.2, VK + 0.1, VK + 0.75, ZT, ZT + 1.15)
    # what carries it: at every bay two legs, the outer one leaning out to the back, a column under the concourse, a raking beam
    for i, u in enumerate(L):
        w = min(max(u, 0.55), U - 0.55)
        gr = gz(w, 25.0) - 0.8
        leg(g, w, 24.3, gr, 28.6, und(28.6) + 0.1)
        g.box("bcol", w - 0.42, w + 0.42, 20.9, 21.8, gr, und(21.3) + 0.2, 4.0, top=False, bottom=False)
        leg(g, w, 21.6, ZT + 0.3, 23.4, und(23.4) + 0.1, 0.7, 0.6)
        g.box("bcol", w - 0.4, w + 0.4, VC + 0.26, VC + 1.0, gr, und(VC + 0.6) + 0.1, 4.0, top=False, bottom=False)
        r = [(V2 + FL, ZF - 0.55), (VB + 0.3, und(VB + 0.3) - 0.55), (VB + 0.3, und(VB + 0.3) + 0.1), (V2 + FL, ZF + 0.1)]
        [side(g, "bconc", w + s * 0.3, s, r) for s in (-1, 1)]
        g.quad("bconc", [(w - 0.3, *r[0]), (w + 0.3, *r[0]), (w + 0.3, *r[1]), (w - 0.3, *r[1])], (0, 0.4, -1))
        g.quad("bconc", [(w - 0.3, *r[1]), (w + 0.3, *r[1]), (w + 0.3, *r[2]), (w - 0.3, *r[2])], (0, 1, 0))
    for i, (a, c) in enumerate(zip(L[:-1], L[1:])):
        gr = min(gz(u, VC) for u in (a, c)) - 0.8
        h = ZT - 0.45 - gr
        g.quad(
            "bbackb",
            [(a, VC + 0.25, gr), (c, VC + 0.25, gr), (c, VC + 0.25, ZT - 0.45), (a, VC + 0.25, ZT - 0.45)],
            (0, 1, 0),
            uv=[(a / 11.5, h / 12.0), (c / 11.5, h / 12.0), (c / 11.5, 0), (a / 11.5, 0)],
        )
    for u in (L[1], (L[5] + L[6]) / 2, L[10] - 1.0):
        gr = gz(u, VP + 3)
        SB.stairs(g, u, VP, VP + 4.0, None, w=7.0, top=ZT + 3.2, bal=1.6, floors=[gr + (ZT - gr) * q / 2 for q in (1, 2)])
    # the end that faces the straight: a solid block that steps down towards the track, covered by the banner. At the other end the lower tier runs on into the curved stand
    u, t = 0.0, 2.45
    gr = min(gz(0, v) for v in (0, 8, VC, 32)) - 0.8
    VE, top = 32.4, 9.3
    st = [(-0.3, 3.5, 4.6), (3.5, 7.2, 6.45), (7.2, 9.6, 8.0), (9.6, VE, top)]
    ring = [(-0.3, gr)] + [p for a, c, h in st for p in ((a, h), (c, h))] + [(VE, gr)]
    side(g, "bbig", -t, -1, ring, uv=lambda q: np.c_[(VE - q[:, 0]) / (VE + 0.3), (top - q[:, 1]) / (top + 0.6)])
    side(g, "bconc", 0.0, 1, ring)
    for a, c, h in st:
        g.quad("bconc", [(0, a, h), (-t, a, h), (-t, c, h), (0, c, h)], (0, 0, 1))
        g.bar("brailk", (0.1 - t, a, h + 1.0), (0.1 - t, min(c, 24.0), h + 1.0), 0.05)
        [g.bar("brailk", (0.1 - t, v, h), (0.1 - t, v, h + 1.0), 0.05) for v in np.arange(a + 0.1, min(c, 24.0), 2.4)]
    for (a, _, h), h0 in zip(st, [gr] + [q[2] for q in st]):
        g.quad("bconc", [(0, a, h0), (-t, a, h0), (-t, a, h), (0, a, h)], (0, -1, 0))
    g.quad("bconc", [(0, VE, gr), (-t, VE, gr), (-t, VE, top), (0, VE, top)], (0, 1, 0))
    # above the steps the lower tier's own raked end shows: a pale wall that climbs with the rows
    r_ = [(-0.25, Z0 - 0.85), (-0.25, Z0 + 0.45), (0.0, Z0 + 0.45), (VT, ZT + 0.45), (VT, Z0 - 0.85)]
    side(g, "blip2", -0.30, -1, r_)
    side(g, "blip2", 0.02, 1, r_)
    for (va, za), (vb, zb) in zip(r_[:3], r_[1:4]):
        g.quad(
            "blip2",
            [(-0.30, va, za), (0.02, va, za), (0.02, vb, zb), (-0.30, vb, zb)],
            (0, -(zb - za) if vb == va else -0.3, 1 if vb > va else 0),
        )
    # the far end: under the concourse a wall closes it, above it the walkway goes on into the open entrance between the stands
    side(g, "bconc", U, 1, [(1.6, gz(U, 1.6) - 0.8), (VP, gz(U, VP) - 0.8), (VP, ZT - 0.02), (VT, ZT - 0.02), (1.6, Z0 - 0.85)])
    # the upper deck's two thick raked ends, with a railing
    for u, su in ((0.0, -1), (U, 1)):
        r = [
            (V2 - 0.25, ZF),
            (V2 + FL, ZF),
            (VB + 0.45, und(VB + 0.45)),
            (VB + 0.45, ZB + 0.85),
            (V2 + 0.3, Z2 + 0.75),
            (V2 - 0.25, Z2 + 0.60),
        ]
        [side(g, "blip2", u + s, o, r) for s, o in ((su * 0.35, su), (0, -su))]
        for (va, za), (vb, zb) in zip(r, r[1:] + r[:1]):
            g.quad("blip2", [(u, va, za), (u + su * 0.35, va, za), (u + su * 0.35, vb, zb), (u, vb, zb)], (0, zb - za, -(vb - va)))
        zz = lambda v: Z2 + 0.75 + (v - V2 - 0.3) * (ZB + 0.10 - Z2) / (VB + 0.15 - V2)
        for v in np.arange(V2 + 0.4, VB + 0.3, 1.9):
            g.bar("brailp", (u + su * 0.15, v, zz(v)), (u + su * 0.15, v, zz(v) + 1.1), 0.055)
        for h in (0.25, 0.53, 0.81, 1.1):
            g.bar("brailp", (u + su * 0.15, V2 + 0.3, zz(V2 + 0.3) + h), (u + su * 0.15, VB + 0.4, zz(VB + 0.4) + h), 0.05)
    print("  T1 straight stand: first row per bay", first)
    return b


# ---- the curved stand ------------------------------------------------------------------------------------------------------
# its plan is measured on the satellite picture (front line, the nine ways out, the covered front boxes, the roof, the terrace), its heights on the walk (54-74 s): two tiers like the
# straight stand's; the lower one starts where that one ends and changes along the curve between rows of seats and open pale floor; the first rows lie under dark green netting.
# Nodes along the front line and the direction to the back at each, metres along the straight and across it
RING = (
    (616.20, 23.40),
    (622.78, 23.65),
    (629.26, 24.16),
    (634.93, 24.71),
    (640.71, 25.23),
    (647.70, 25.61),
    (654.69, 25.56),
    (661.17, 25.04),
    (667.78, 23.97),
    (673.40, 22.52),
    (678.83, 20.50),
    (683.89, 17.87),
    (688.36, 14.69),
    (692.29, 10.85),
    (695.63, 6.48),
    (698.52, 1.57),
    (700.92, -3.71),
    (703.07, -9.84),
    (704.72, -16.12),
    (705.96, -22.50),
    (706.84, -28.94),
    (707.33, -34.42),
    (707.62, -39.91),
    (707.76, -46.91),
)
RDIR = (
    (-0.006, 1.000),
    (-0.061, 0.998),
    (-0.093, 0.996),
    (-0.097, 0.995),
    (-0.078, 0.997),
    (-0.026, 1.000),
    (0.043, 0.999),
    (0.117, 0.993),
    (0.206, 0.979),
    (0.297, 0.955),
    (0.402, 0.915),
    (0.520, 0.854),
    (0.640, 0.768),
    (0.751, 0.661),
    (0.831, 0.556),
    (0.889, 0.458),
    (0.928, 0.372),
    (0.957, 0.290),
    (0.975, 0.221),
    (0.987, 0.161),
    (0.994, 0.109),
    (0.998, 0.070),
    (0.999, 0.037),
    (1.000, 0.006),
)


def curved(m, ground):
    F = np.array(RING)
    b = Bend(m, F, F + np.array(RDIR) * 30.0)
    g = MS.G(b)
    L = [float(q) for q in b.L]
    gz = lambda u, v: float(ground(*b.xy(u, v)[0]))
    PR = list(zip(L[:-1], L[1:]))
    N1, DV, DZ, Z0 = 13, 0.85, 0.30, 4.80
    VT, ZT = N1 * DV, Z0 + (N1 - 1) * DZ
    I0, IC, IU = 2, 18, 22
    UU, UC, UE = L[I0], L[IC], L[IU]
    low = lambda v: min(gz(u, v) for u in L) - 0.7  # the upper tier's first node, the last covered box, the upper tier's end

    def band(key, v0, v1, z0, z1, out, i0=0, i1=len(PR), **q):
        [g.quad(key, [(a, v0, z0), (c, v0, z0), (c, v1, z1), (a, v1, z1)], out, **q) for a, c in PR[i0:i1]]

    # the lower tier: front beam, a wall set back below it, piers; netting over the first rows, box by box between pale strips
    band("blip2", -0.25, -0.25, Z0 - 0.85, Z0 + 0.45, (0, -1, 0), 0, IC, tile=6.0)
    band("blip2", -0.25, 0, Z0 + 0.45, Z0 + 0.45, (0, 0, 1), 0, IC, tile=6.0)
    band("bunder", -0.25, 1.7, Z0 - 0.85, Z0 - 0.85, (0, 0, -1), 0, IC)
    K = lambda i: 5 if i < 7 else 7
    CV = lambda i: K(i) * DV
    CZ = lambda i: Z0 + (K(i) - 1) * DZ + 0.62
    ZFL, ZBT = Z0 + 0.42, Z0 + 1.45
    for i, (a, c) in enumerate(PR[:IC]):
        gr = min(gz(a, 1), gz(c, 1)) - 0.6
        h = Z0 - 0.85 - gr
        g.quad(
            "bwallb",
            [(a, 1.6, gr), (c, 1.6, gr), (c, 1.6, Z0 - 0.85), (a, 1.6, Z0 - 0.85)],
            (0, -1, 0),
            uv=[(a / 5.75, h / 4.2), (c / 5.75, h / 4.2), (c / 5.75, 0), (a / 5.75, 0)],
        )
        v1, zr = CV(i), Z0 + K(i) * DZ
        g.quad("bcarpet", [(a, 0, ZFL), (c, 0, ZFL), (c, v1, ZFL), (a, v1, ZFL)], (0, 0, 1))
        g.quad(
            "bboxg", [(a, v1 - 0.01, ZFL), (c, v1 - 0.01, ZFL), (c, v1 - 0.01, zr), (a, v1 - 0.01, zr)], (0, -1, 0)
        )  # (race week from the air) no seats here: a floor of green carpet, dark green cloth round it
        g.quad("blip2", [(a, -0.25, Z0 + 0.45), (c, -0.25, Z0 + 0.45), (c, -0.25, ZBT), (a, -0.25, ZBT)], (0, -1, 0), 6.0)
        g.quad("blip2", [(a, -0.25, ZBT), (c, -0.25, ZBT), (c, 0, ZBT), (a, 0, ZBT)], (0, 0, 1), 6.0)
        g.quad("bboxg", [(a, 0, ZFL), (c, 0, ZFL), (c, 0, ZBT), (a, 0, ZBT)], (0, 1, 0))
        g.bar("brailp", (a, -0.12, ZBT + 0.10), (c, -0.12, ZBT + 0.10), 0.05)
    for i in (0, 2, 3, 4, 6, 8, 10, 12, 14, 16, 18):
        u = L[i] + (0.17 if i == 0 else -0.17 if i == IC else 0.0)
        v1 = CV(min(i, IC - 1))
        [
            g.quad(
                "bboxg",
                [(u + s * 0.16, -0.02, ZFL), (u + s * 0.16, v1, ZFL), (u + s * 0.16, v1, ZBT), (u + s * 0.16, -0.02, ZBT)],
                (s, 0, 0),
            )
            for s in (-1, 1)
        ]
        g.quad("blip2", [(u - 0.16, -0.02, ZBT), (u + 0.16, -0.02, ZBT), (u + 0.16, v1, ZBT), (u - 0.16, v1, ZBT)], (0, 0, 1))
    side(g, "blip2", 0.0, -1, [(-0.25, Z0 - 0.85), (CV(0), Z0 - 0.85), (CV(0), ZBT), (-0.25, ZBT)])
    g.quad(
        "bboxg",
        [(L[7] + 0.01, CV(0), ZFL), (L[7] + 0.01, CV(7), ZFL), (L[7] + 0.01, CV(7), Z0 + 7 * DZ), (L[7] + 0.01, CV(0), Z0 + 5 * DZ)],
        (1, 0, 0),
    )
    # rows of seats behind the netting: a mix as at the straight stand's end, then orange; between and after them pale floor at the walkway's level with a parapet and a white railing
    for i0, i1, mx in ((0, 6, "tm"), (6, 8, "to"), (10, 12, "to")):
        rows(
            g,
            L[i0 : i1 + 1],
            0.0,
            Z0,
            N1,
            DV,
            DZ,
            lambda u, k, mx=mx: mx,
            [K(i) for i in range(i0, i1)],
            aisle=2 if i0 else 3,
            foot=False,
            gap=[(L[0] + 2.6, L[4] - 7.4, 7.4)] if i0 == 0 else (),
        )

    def edge(i0, i1, v, zb, z=ZT):  # a parapet with a railing along the front of an open floor, down to zb
        band("blip2", v, v, zb, z + 0.52, (0, -1, 0), i0, i1, tile=6.0)
        band("blip2", v + 0.2, v + 0.2, z, z + 0.52, (0, 1, 0), i0, i1, tile=6.0)
        band("blip2", v, v + 0.2, z + 0.52, z + 0.52, (0, 0, 1), i0, i1, tile=6.0)
        [fence(g, "brailp", a, c, v + 0.1, z + 0.52, 0.58, 1.6, (0.29, 0.58)) for a, c in PR[i0:i1]]

    for i0, i1, v in ((8, 10, 7.6), (12, IC, 7 * DV + 0.02), (IC, len(PR), -0.25)):
        edge(i0, i1, v, Z0 + 3 * DZ if i0 < IC else ZT - 1.1)
        band("bpale", v + 0.2, VT, ZT, ZT, (0, 0, 1), i0, i1, tile=8.0)
    rows(g, L[8:11], 0.0, Z0, 9, DV, DZ, lambda u, k: "tm", [7, 7], aisle=2, foot=False)
    for i, s in ((8, -1), (10, 1), (12, -1)):
        v = 7.6 if i < 12 else 7 * DV
        side(g, "blip2", L[i] + s * 0.02, s, [(v, Z0 + 6 * DZ), (VT, ZT - 0.02), (VT, ZT + 0.5), (v, ZT + 0.5)])
        g.box("blip2", L[i] - 0.1, L[i] + 0.1, v, VT, ZT, ZT + 0.5, 6.0, bottom=False)
    for i in range(IC, len(PR)):  # past the last netted box the floor comes out to the front line: a shaded wall with piers under its beam
        a, c = PR[i]
        gr = low(0)
        h = ZT - 1.1 - gr
        g.quad(
            "bwallb",
            [(a, 0.35, gr), (c, 0.35, gr), (c, 0.35, ZT - 1.1), (a, 0.35, ZT - 1.1)],
            (0, -1, 0),
            uv=[(a / 5.75, 1.0), (c / 5.75, 1.0), (c / 5.75, 0), (a / 5.75, 0)],
        )
        g.quad("bunder", [(a, -0.25, ZT - 1.1), (c, -0.25, ZT - 1.1), (c, 0.36, ZT - 1.1), (a, 0.36, ZT - 1.1)], (0, 0, -1))
        [
            g.box("bcol", u - 0.32, u + 0.32, -0.12, 0.36, gr, ZT - 1.08, 4.0, top=False, bottom=False, skip=("y1",))
            for u in ((a, (a + c) / 2) if i > IC else ((a + c) / 2,))
        ]
    side(g, "blip2", UC, -1, [(-0.25, low(0)), (7 * DV, low(0)), (7 * DV, ZT + 0.52), (-0.25, ZT + 0.52)])
    g.box("blip2", UC + 0.01, UC + 0.2, -0.05, 7 * DV, ZT, ZT + 0.52, 6.0, bottom=False)
    a, c, vf = L[0] + 2.4, L[4] - 7.2, 7.4
    g.box("blip2", a, c, vf, vf + 0.18, Z0 + 7 * DZ, ZT + 0.52, 6.0, bottom=False)
    [g.box("blip2", x, x + 0.18, vf + 0.18, VT, Z0 + 7 * DZ, ZT + 0.52, 6.0, bottom=False) for x in (a, c - 0.18)]
    g.quad("bpale", [(a, vf + 0.18, ZT + 0.03), (c, vf + 0.18, ZT + 0.03), (c, VT, ZT + 0.03), (a, VT, ZT + 0.03)], (0, 0, 1), 8.0)
    fence(g, "brailp", a, c, vf + 0.09, ZT + 0.52, 0.58, 1.3, (0.29, 0.58))  # the entrance floor reaches out over the last rows
    # the walkway level behind: open to the sky at both ends, under the upper tier between them
    VC, VX, VB = 19.0, 27.0, 35.0
    band("bpale", VT, VC, ZT, ZT, (0, 0, 1), tile=8.0)
    [band("bpale", VC, VX, ZT, ZT, (0, 0, 1), i, j, tile=8.0) for i, j in ((0, I0), (IU, len(PR)))]
    # the upper tier: 12 rows, a way out at every second node, a high pale wall behind the last row
    V2, Z2, N2, DU, DW = 12.2, 11.55, 12, 0.88, 0.44
    VQ, ZQ = V2 + N2 * DU, Z2 + (N2 - 1) * DW
    ZF = Z2 - 1.15
    FL = 3.2
    WAY = (1, 6, 1.5)
    LU = L[I0 : IU + 1]
    AT = [q for q in range(2, len(LU) - 1, 2)]
    BAY = ("tm", "tm", "to", "to", "ty", "ty", "tn", "tg", "tc", "tr")
    rows(
        g,
        LU,
        V2,
        Z2,
        N2,
        DU,
        DW,
        lambda u, k: BAY[min(int(np.searchsorted([LU[q] for q in AT], u)), 9)],
        aisle=2,
        foot=False,
        vom=WAY,
        at=AT,
    )
    ways_out(g, LU, V2, Z2, DU, DW, WAY, at=AT)
    up = lambda *q, **w: band(*q, i0=I0, i1=IU, **w)
    up("blip2", V2 - 0.25, V2 - 0.25, ZF, Z2 + 0.50, (0, -1, 0), tile=6.0)
    up("blip2", V2 - 0.25, V2, Z2 + 0.50, Z2 + 0.50, (0, 0, 1), tile=6.0)
    up("blip2", V2, V2, Z2, Z2 + 0.50, (0, 1, 0), tile=6.0)
    [fence(g, "brailk", a, c, V2 - 0.12, Z2 + 0.50, 0.55, 2.3, (0.28, 0.55)) for a, c in PR[I0:IU]]
    ZW = ZQ + 1.45
    und = lambda v: ZF + max(0.0, v - V2 - FL) * (ZQ - 0.6 - ZF) / (VQ + 0.3 - V2 - FL)
    up("bunder", V2 - 0.25, V2 + FL, ZF, ZF, (0, 0, -1))
    up("bunder", V2 + FL, VC + 0.2, ZF, und(VC + 0.2), (0, 0.4, -1))
    up("blip2", VQ, VQ, ZQ, ZW, (0, -1, 0), tile=6.0)
    up("blip2", VQ, VQ + 0.25, ZW, ZW, (0, 0, 1), tile=6.0)
    up("bconc", VQ + 0.25, VQ + 0.25, ZQ, ZW, (0, 1, 0), tile=6.0)
    up("bcwall", VC, VC, ZT, und(VC), (0, -1, 0))
    for i in range(I0, IU):
        for u in (L[i], (L[i] + L[i + 1]) / 2) if i > I0 else ((L[i] + L[i + 1]) / 2,):
            g.box("bcol", u - 0.16, u + 0.16, V2 + 0.1, V2 + 0.42, ZT, ZF + 0.02, 4.0, top=False, bottom=False)
    for i in range(I0 + 1, IU, 2):
        w = L[i]
        r = [
            (V2 + 0.1, ZF - 0.45),
            (V2 + FL, ZF - 0.45),
            (VC, und(VC) - 0.45),
            (VC, und(VC) + 0.1),
            (V2 + FL, ZF + 0.1),
            (V2 + 0.1, ZF + 0.1),
        ]
        [side(g, "bconc", w + s * 0.25, s, r) for s in (-1, 1)]
        [g.quad("bconc", [(w - 0.25, *p), (w + 0.25, *p), (w + 0.25, *q), (w - 0.25, *q)], (0, -0.2, -1)) for p, q in (r[:2], r[1:3])]
    for u, su in ((UU, -1), (UE, 1)):  # its two raked ends with a white railing
        r = [
            (V2 - 0.25, ZF),
            (V2 + FL, ZF),
            (VC, und(VC)),
            (VC, ZT),
            (VB, ZT),
            (VB, ZQ + 0.9),
            (VQ + 0.25, ZQ + 0.9),
            (VQ + 0.25, ZW),
            (VQ, ZW),
            (VQ - 0.4, ZQ + 0.7),
            (V2 + 0.3, Z2 + 0.75),
            (V2 - 0.25, Z2 + 0.55),
        ]
        side(g, "blip2", u + su * 0.3, su, r)
        side(g, "blip2", u, -su, [q for q in r if q[0] < VQ + 0.3 and q != (VC, ZT)][:3] + [(VQ, und(VC) + 0.5), (VQ, ZW)] + r[9:])
        for (va, za), (vb, zb) in zip(r, r[1:] + r[:1]):
            g.quad("blip2", [(u, va, za), (u + su * 0.3, va, za), (u + su * 0.3, vb, zb), (u, vb, zb)], (0, zb - za, -(vb - va)))
        zz = lambda v: Z2 + 0.75 + (v - V2 - 0.3) * (ZQ - Z2) / (VQ - V2 - 0.7)
        [g.bar("brailp", (u + su * 0.15, v, zz(v)), (u + su * 0.15, v, zz(v) + 1.1), 0.055) for v in np.arange(V2 + 0.4, VQ - 0.3, 1.7)]
        [
            g.bar("brailp", (u + su * 0.15, V2 + 0.3, zz(V2 + 0.3) + h), (u + su * 0.15, VQ - 0.4, zz(VQ - 0.4) + h), 0.05)
            for h in (0.37, 0.74, 1.1)
        ]
        g.box("bdark", u + su * 0.30, u + su * 0.33, VC + 1.6, VC + 3.6, ZT, ZT + 2.4)
        g.box("bdark", u + su * 0.30, u + su * 0.33, VC + 9.5, VC + 11.5, ZT, ZT + 2.4) if VC + 11.5 < VX else None
    # behind the wall a terrace on top of the rooms at the back: plant, skylights and dark panels, a parapet; the rooms' own wall below, down to the ground
    up("bflat2", VQ + 0.25, VB, ZQ, ZQ, (0, 0, 1), tile=8.0)
    up("bconc", VB - 0.22, VB - 0.22, ZQ, ZQ + 0.9, (0, -1, 0), tile=6.0)
    up("bconc", VB - 0.22, VB, ZQ + 0.9, ZQ + 0.9, (0, 0, 1))
    up("bconc", VB, VB, ZQ - 0.4, ZQ + 0.9, (0, 1, 0), tile=6.0)
    for i, (a, c) in enumerate(PR):
        in_ = I0 <= i < IU
        v = VB if in_ else VX
        zt = ZQ - 0.4 if in_ else ZT - 0.4
        gr = min(gz(a, v), gz(c, v)) - 0.3
        g.quad(
            "bbackb",
            [(a, v, gr), (c, v, gr), (c, v, zt), (a, v, zt)],
            (0, 1, 0),
            uv=[(a / 11.5, 1), (c / 11.5, 1), (c / 11.5, 0 if in_ else 0.42), (a / 11.5, 0 if in_ else 0.42)],
        )
        if not in_:
            g.quad("bconc", [(a, v, zt), (c, v, zt), (c, v, ZT + 1.05), (a, v, ZT + 1.05)], (0, 1, 0), 6.0)
            g.quad("bconc", [(a, v - 0.2, ZT), (c, v - 0.2, ZT), (c, v - 0.2, ZT + 1.05), (a, v - 0.2, ZT + 1.05)], (0, -1, 0), 6.0)
            g.quad("bconc", [(a, v - 0.2, ZT + 1.05), (c, v - 0.2, ZT + 1.05), (c, v, ZT + 1.05), (a, v, ZT + 1.05)], (0, 0, 1))
    for u, su in ((UU, -1), (UE, 1)):
        side(g, "bconc", u + su * 0.3, su, [(VX - 0.2, low(VX)), (VB, low(VB)), (VB, ZT + 0.05), (VX - 0.2, ZT + 0.05)])
        [
            g.quad("bconc", [(u, v, low(v)), (u + su * 0.3, v, low(v)), (u + su * 0.3, v, ZQ + 0.9), (u, v, ZQ + 0.9)], (0, 1, 0))
            for v in (VB,)
        ]
    UN = L[-1]
    side(g, "bconc", UN, 1, [(-0.25, low(0)), (VX, low(VX)), (VX, ZT + 0.02), (-0.25, ZT + 0.02)])
    [g.bar("brailp", (UN - 0.1, 0.0, ZT + h), (UN - 0.1, VX - 0.2, ZT + h), 0.05) for h in (0.36, 0.72, 1.08)]
    [g.bar("brailp", (UN - 0.1, v, ZT), (UN - 0.1, v, ZT + 1.08), 0.05) for v in np.arange(0.4, VX, 2.2)]
    rnd = np.random.default_rng(61)
    mid = lambda i: (L[i] + L[i + 1]) / 2
    for i in range(I0, IU):
        u = mid(i)
        if 8 <= i <= 15:
            for v in (29.6, 32.2):
                g.quad(
                    "bpanel",
                    [
                        (L[i] + 0.7, v, ZQ + 0.25),
                        (L[i + 1] - 0.7, v, ZQ + 0.25),
                        (L[i + 1] - 0.7, v + 1.9, ZQ + 0.85),
                        (L[i] + 0.7, v + 1.9, ZQ + 0.85),
                    ],
                    (0, -0.3, 1),
                )
                g.quad(
                    "bcold",
                    [
                        (L[i] + 0.7, v + 1.9, ZQ),
                        (L[i + 1] - 0.7, v + 1.9, ZQ),
                        (L[i + 1] - 0.7, v + 1.9, ZQ + 0.85),
                        (L[i] + 0.7, v + 1.9, ZQ + 0.85),
                    ],
                    (0, 1, 0),
                )
                [
                    g.tri(
                        "bcold", [(x, v, ZQ + 0.02), (x, v + 1.9, ZQ + 0.02), (x, v + 1.9, ZQ + 0.85)], (o, 0, 0), [(0, 0), (1, 0), (1, 1)]
                    )
                    for x, o in ((L[i] + 0.7, -1), (L[i + 1] - 0.7, 1))
                ]
        else:
            for v in (30.0, 32.6):
                w_ = float(rnd.uniform(1.0, 1.9))
                h = float(rnd.uniform(0.9, 1.7))
                x = u + float(rnd.uniform(-1.2, 1.2))
                g.box("bunit", x - w_, x + w_, v, v + 1.5, ZQ + 0.15, ZQ + 0.15 + h, 2.0)
                g.box("bcold", x - w_ + 0.1, x + w_ - 0.1, v + 0.1, v + 1.4, ZQ, ZQ + 0.15, 2.0, top=False, bottom=False)
            if i % 2:
                g.tube("bunit", (L[i] + 0.9, 28.9, ZQ + 0.35), (L[i + 1] - 0.9, 28.9, ZQ + 0.35), 0.22, 8)
    # the roof: a thin slab over the walkway behind the last row, on columns in pairs; a dark band with our name along both edges
    R0, R1, Z1, Z3 = VQ - 0.5, 28.4, 22.0, 24.2
    RL = [L[I0] - 0.8] + L[I0 + 1 : IU] + [L[IU] - 2.8]
    RF = list(zip(RL[:-1], RL[1:]))
    fu = lambda u, k_=max(1, round((RL[-1] - RL[0]) / 24)) / (RL[-1] - RL[0]): (
        (u - RL[0]) * k_
    )  # a whole number of repeats: no word is cut at the corners
    for a, c in RF:
        g.quad(
            "bfascia", [(a, R0, Z1), (c, R0, Z1), (c, R0, Z3), (a, R0, Z3)], (0, -1, 0), uv=[(fu(a), 1), (fu(c), 1), (fu(c), 0), (fu(a), 0)]
        )
        g.quad(
            "bfascia",
            [(a, R1, Z1), (c, R1, Z1), (c, R1, Z3), (a, R1, Z3)],
            (0, 1, 0),
            uv=[(-fu(a), 1), (-fu(c), 1), (-fu(c), 0), (-fu(a), 0)],
        )
        g.quad("bflat", [(a, R0, Z3), (c, R0, Z3), (c, R1, Z3), (a, R1, Z3)], (0, 0, 1), 8.0)
        g.quad("bsofd", [(a, R0, Z1), (c, R0, Z1), (c, R1, Z1), (a, R1, Z1)], (0, 0, -1), 8.0)
    for u, su in ((RL[0], -1), (RL[-1], 1)):
        g.quad(
            "bfascia",
            [(u, R1, Z1), (u, R0, Z1), (u, R0, Z3), (u, R1, Z3)],
            (su, 0, 0),
            uv=[(0, 1), (0.235, 1), (0.235, 0), (0, 0)] if su < 0 else [(0.235, 1), (0, 1), (0, 0), (0.235, 0)],
        )
    for i in range(I0, IU):
        u = L[i] + 2.2 if i == I0 else L[i]
        if (i - I0) % 2 and i != IU - 1:
            continue
        for v in (VQ + 0.45, 27.0):
            g.box("bcold", u - 0.42, u + 0.42, v, v + 0.84, ZQ, Z1 + 0.02, 4.0, top=False, bottom=False)
        g.box(
            "blip2", u - 1.5, u + 1.5, VQ - 0.02, VQ + 0.27, ZW - 0.3, ZW + 0.35, 6.0
        )  # the stair heads that stand up out of the wall at each pair
    g.box("bcpier", UU + 0.2, UU + 5.6, VQ + 1.6, 27.0, ZQ, ZQ + 2.7, 6.0, bottom=False)
    g.box("bdark", UU + 5.58, UU + 5.63, VQ + 2.1, VQ + 3.1, ZQ, ZQ + 2.1)
    # between this stand and the next a hoarding in green cloth closes the floor to the track; stairs at the back of both open entrances
    p, q = L[IU] + 0.4, UN - 0.3
    g.box("bsheet", p, q, 1.2, 1.3, ZT, ZT + 2.3, 2.0)
    [g.bar("brailp", (x, 1.36, ZT), (x, 1.36, ZT + 2.35), 0.07) for x in np.linspace(p + 0.1, q - 0.1, 5)]
    g.box("bcpier", UN - 1.5, UN - 0.25, 1.5, 4.2, ZT, ZT + 3.6, 6.0, bottom=False)
    for u, w in ((L[1], 7.0), ((UE + UN) / 2, 5.6)):
        e = gz(u, VX + 4)
        SB.stairs(g, u, VX, VX + 4.0, None, w=w, top=ZT + 1.2, bal=1.6, floors=[e + (ZT - e) * h / 2 for h in (1, 2)])
    return b


# ---- the far stand under the banner ------------------------------------------------------------------------------------------
def far(m, ground, front, back):
    """drawn from its far left end: front and back lines already turned so that its back is on the left"""
    b = Bend(m, front, back)
    g = MS.G(b)
    L = b.L
    U = L[-1]
    gz = lambda u, v: float(ground(*b.xy(u, v)[0]))
    N, DV, Z0, DZ = 28, 0.88, 11.6, 0.47
    VT, ZT = N * DV, Z0 + (N - 1) * DZ
    pairs = list(zip(L[:-1], L[1:]))
    NC = 1
    rows(g, L, 0.0, Z0, NC, DV, DZ, lambda u, k: "tw_", aisle=2, foot=False)
    g_ = lambda key, v0, v1, z0, z1, out, **q: [
        g.quad(key, [(a, v0, z0), (c, v0, z0), (c, v1, z1), (a, v1, z1)], out, **q) for a, c in pairs
    ]
    g_("blip2", -0.25, -0.25, Z0 - 0.95, Z0 + 0.42, (0, -1, 0), tile=6.0)
    g_("blip2", -0.25, 0, Z0 + 0.42, Z0 + 0.42, (0, 0, 1))
    g_("blip2", 0, 0, Z0, Z0 + 0.42, (0, 1, 0))
    # the banner lies on the seats, tied down along its edges; its lower edge ends on a step
    v0, z0, v1, z1 = NC * DV + 0.1, Z0 + NC * DZ + 0.55, VT + 0.3, ZT + 1.0
    # it stops short of the right end: the last seats there lie open (walk 74-86 s)
    UB = U - 5.6
    rows(g, [UB - 0.3, U], NC * DV, Z0 + NC * DZ, N - NC, DV, DZ, lambda u, k: "tv_", foot=False)
    for a, c in pairs:
        if a < UB:
            e = min(c, UB)
            g.quad(
                "blong",
                [(a, v0, z0), (e, v0, z0), (e, v1, z1), (a, v1, z1)],
                (0, -0.5, 1),
                uv=[(a / UB, 1), (e / UB, 1), (e / UB, 0), (a / UB, 0)],
            )
            g.quad("bconc", [(a, v0, z0 - 1.0), (e, v0, z0 - 1.0), (e, v0, z0), (a, v0, z0)], (0, -1, 0))
    g.quad(
        "blong",
        [(UB, v0, z0 - 1.0), (UB, v1, z1 - 1.0), (UB, v1, z1), (UB, v0, z0)],
        (1, 0, 0),
        uv=[(0.997, 0.99), (0.997, 0.01), (0.996, 0.01), (0.996, 0.99)],
    )
    for a, c in pairs:
        fence(g, "brailk", a, c, -0.12, Z0 + 0.42, 0.62, 2.0, (0.30, 0.62))
    und = lambda v: Z0 - 0.95 + max(0.0, v - 1.5) * (ZT - 0.6 - (Z0 - 0.95)) / (VT + 0.45 - 1.5)
    g_("bunder", -0.25, 1.5, Z0 - 0.95, Z0 - 0.95, (0, 0, -1))
    g_("bunder", 1.5, VT + 0.45, Z0 - 0.95, und(VT + 0.45), (0, 0.4, -1))
    g_("bconc", VT + 0.45, VT + 0.45, und(VT + 0.45), ZT + 1.0, (0, 1, 0), tile=6.0)
    g_("bconc", VT + 0.3, VT + 0.45, ZT + 1.0, ZT + 1.0, (0, 0, 1))
    for i, (a, c) in enumerate(pairs):
        gr = min(gz(a, 2), gz(c, 2)) - 0.7
        g.quad(
            "bwallb",
            [(a, 2.4, gr), (c, 2.4, gr), (c, 2.4, und(2.4)), (a, 2.4, und(2.4))],
            (0, -1, 0),
            uv=[(a / 5.75, (und(2.4) - gr) / 4.2), (c / 5.75, (und(2.4) - gr) / 4.2), (c / 5.75, 0), (a / 5.75, 0)],
        )
        gb = min(gz(a, 14), gz(c, 14)) - 0.7
        g.quad(
            "bbackb",
            [(a, 13.0, gb), (c, 13.0, gb), (c, 13.0, und(13.0)), (a, 13.0, und(13.0))],
            (0, 1, 0),
            uv=[(a / 11.5, (und(13) - gb) / 12.0), (c / 11.5, (und(13) - gb) / 12.0), (c / 11.5, 0), (a / 11.5, 0)],
        )
        fence(g, "brailw", a, c, VT + 0.38, ZT + 1.0, 0.9, 2.3, (0.45, 0.9))
    for i, u in enumerate(L):
        if i % 2 and i != len(L) - 1:
            continue
        w = min(max(u, 0.55), U - 0.55)
        gr = gz(w, 18) - 0.8
        leg(g, w, 14.6, gr, VT - 1.6, und(VT - 1.6) + 0.1)
        g.box("bcol", w - 0.35, w + 0.35, 12.2, 13.02, gr, und(12.4), 4.0, top=False, bottom=False, skip=("y1",))
        r = [(1.6, und(1.6) - 0.7), (VT + 0.3, und(VT + 0.3) - 0.7), (VT + 0.3, und(VT + 0.3) + 0.1), (1.6, und(1.6) + 0.1)]
        [side(g, "bconc", w + s * 0.3, s, r) for s in (-1, 1)]
        g.quad("bconc", [(w - 0.3, *r[0]), (w + 0.3, *r[0]), (w + 0.3, *r[1]), (w - 0.3, *r[1])], (0, 0.4, -1))
        g.quad("bconc", [(w - 0.3, *r[1]), (w + 0.3, *r[1]), (w + 0.3, *r[2]), (w - 0.3, *r[2])], (0, 1, 0))
    for u, su in ((0.0, -1), (U, 1)):
        r = [
            (-0.25, Z0 - 0.95),
            (1.5, Z0 - 0.95),
            (VT + 0.45, und(VT + 0.45)),
            (VT + 0.45, ZT + 1.15),
            (VT, ZT + 1.15),
            (NC * DV, Z0 + NC * DZ + 0.75),
            (-0.25, Z0 + 0.95),
        ]
        [side(g, "blip2", u + s, o, r) for s, o in ((su * 0.4, su), (0, -su))]
        for (va, za), (vb, zb) in zip(r, r[1:] + r[:1]):
            g.quad("blip2", [(u, va, za), (u + su * 0.4, va, za), (u + su * 0.4, vb, zb), (u, vb, zb)], (0, zb - za, -(vb - va)))
        gr = gz(np.clip(u, 0, U), 7) - 0.8
        side(g, "bconc", u, su, [(2.4, gr), (13.0, gr), (13.0, und(13.0) + 0.05), (2.4, und(2.4) + 0.05)])
        for h in (0.5, 1.0):
            g.bar("brailw", (u + su * 0.2, 0, Z0 + 0.95 + h), (u + su * 0.2, VT, ZT + 1.15 + h), 0.05)
        for v in np.arange(0.2, VT, 2.4):
            g.bar(
                "brailw",
                (u + su * 0.2, v, Z0 + 0.95 + v / VT * (ZT + 0.2 - Z0)),
                (u + su * 0.2, v, Z0 + 1.95 + v / VT * (ZT + 0.2 - Z0)),
                0.05,
            )
    for q in (0.3, 0.7):
        u = U * q
        e = gz(u, VT + 4)
        SB.stairs(
            g, u, VT + 0.5, VT + 4.6, None, w=5.4, top=ZT + 1.15, lid=False, bal=1.6, floors=[e + (ZT - e) * h / 5 for h in (1, 2, 3, 4, 5)]
        )
    return b


# ---- the green platform ------------------------------------------------------------------------------------------------------
def platform(m, ground, x0=409.6, x1=429.0, y0=27.0, y1=33.9, h=3.35, ridge=4.5):
    """before the stand's end wall (its corners cut from two frames of the walk, 30 and 34 s; race day from the air): a long tent on a steel frame, walls and roof of green sheeting down to the ground, a rolled-up door and a step at the end towards the start"""
    g = MS.G(m)
    gz = lambda x, y: float(ground(x, y))
    Z = np.mean([gz(x, y) for x in (x0, x1) for y in (y0, y1)])
    lo = min(gz(x, y) for x in np.linspace(x0, x1, 5) for y in (y0, y1)) - 0.15
    z1, zr, ym = Z + h, Z + ridge, (y0 + y1) / 2
    X = np.linspace(x0, x1, 6)
    for y, o in ((y0, -1), (y1, 1)):
        for a, b in zip(X[:-1], X[1:]):
            g.quad("bsheet", [(a, y, lo), (b, y, lo), (b, y, z1), (a, y, z1)], (0, o, 0), 3.0)
        for x in X:
            g.box(
                "bsheet", x - 0.045, x + 0.045, *sorted((y - o * 0.02, y + o * 0.035)), lo, z1, 3.0, top=False, bottom=False
            )  # the frame's posts press through the sheet
        g.box("bbase", x0 - 0.06, x1 + 0.06, *sorted((y, y + o * 0.06)), lo, Z + 0.10, 2.0, bottom=False)
        for a, b in zip(X[:-1], X[1:]):
            c = (a + b) / 2
            [
                g.quad(
                    "broofg",
                    [
                        (p, y + o * 0.12, z1 - 0.02),
                        (q, y + o * 0.12, z1 - 0.02),
                        (q, ym, zr - (d if q == c else 0)),
                        (p, ym, zr - (d if p == c else 0)),
                    ],
                    (0, o * 0.4, 1),
                    3.0,
                )
                for p, q, d in ((a, c, 0.05), (c, b, 0.05))
            ]
        g.quad(
            "bsheet",
            [
                (x0 - 0.1, y + o * 0.12, z1 - 0.24),
                (x1 + 0.1, y + o * 0.12, z1 - 0.24),
                (x1 + 0.1, y + o * 0.12, z1 - 0.02),
                (x0 - 0.1, y + o * 0.12, z1 - 0.02),
            ],
            (0, o, 0),
            3.0,
        )
        g.quad(
            "bsheet",
            [(x0 - 0.1, y, z1 - 0.24), (x1 + 0.1, y, z1 - 0.24), (x1 + 0.1, y + o * 0.12, z1 - 0.24), (x0 - 0.1, y + o * 0.12, z1 - 0.24)],
            (0, 0, -1),
            3.0,
        )
    for x, o in ((x0, -1), (x1, 1)):
        g.quad("bsheet", [(x, y0, lo), (x, y1, lo), (x, y1, z1), (x, y0, z1)], (o, 0, 0), 3.0)
        g.tri("bsheet", [(x, y0 - 0.12, z1 - 0.02), (x, y1 + 0.12, z1 - 0.02), (x, ym, zr)], (o, 0, 0), np.zeros((3, 2)))
        g.box("bbase", *sorted((x, x + o * 0.06)), y0, y1, lo, Z + 0.10, 2.0, bottom=False)
    g.box("bdark", x0 - 0.03, x0 + 0.01, ym - 1.1, ym + 1.1, Z, Z + 2.3, bottom=False)
    g.box("bsheet", x0 - 0.22, x0 - 0.01, ym - 1.2, ym + 1.2, Z + 2.28, Z + 2.52, 3.0)
    g.box("bconcd", x0 - 0.75, x0 - 0.03, ym - 1.2, ym + 1.2, lo, Z + 0.16)


def build(m, ground, ring):
    straight(m, ground)
    (_, _, _), (f, b, _) = ring
    curved(m, ground)
    far(m, ground, f[::-1], b[::-1])
    platform(m, ground)
    screen_net(m, ground)
    cones(m, ground)


def screen_net(m, ground):
    """the see-through green netting before both stands' feet (race week 2024 from the air): it starts at the first corner, runs two metres out along the straight stand and round the curved one's boxes, on thin posts every 3 m"""
    F = np.array(
        [
            (453.2, 22.3),
            (453.6, 20.75),
            (470.0, 20.6),
            (500.0, 20.75),
            (540.0, 20.6),
            (563.0, 20.4),
            (580.0, 20.5),
            (606.0, 20.95),
            (616.2, 21.2),
            *[(x - 2.1 * dx, y - 2.1 * dy) for (x, y), (dx, dy) in zip(RING[1:14], RDIR[1:14])],
        ]
    )
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(F, axis=0), axis=1))]
    n = int(l[-1] // 3.0)
    u = np.linspace(0, l[-1], n + 1)
    P = np.stack([np.interp(u, l, F[:, k]) for k in (0, 1)], 1)
    g = MS.G(m)
    z = np.array([float(ground(*p)) for p in P])
    h = 2.2
    for i in range(n):
        a, b, c = P[i], P[i + 1], (P[i] + P[i + 1]) / 2
        zc = float(ground(*c))
        t = b - a
        o = (t[1], -t[0], 0)
        for p, q, zp, zq, v0, v1, s0, s1 in ((a, c, z[i], zc, 0, 0.5, 0, 0.07), (c, b, zc, z[i + 1], 0.5, 1, 0.07, 0)):
            m._quad("bgmesh", (*p, zp + 0.02), (*q, zq + 0.02), (*q, zq + h - s1), (*p, zp + h - s0), [(v0, 1), (v1, 1), (v1, 0), (v0, 0)])
    for p, zp in zip(P, z):
        g.box("bframe", p[0] - 0.025, p[0] + 0.025, p[1] - 0.025, p[1] + 0.025, zp - 0.4, zp + h + 0.05, top=True, bottom=False)


def cones(m, ground):
    """thin orange posts with a yellow band along the carpet's edge, one every 2.9 m, some a little askew (sprint 2024 from the air)"""
    F = np.array(
        [
            (428.5, 20.6),
            (440.0, 19.2),
            (452.0, 18.5),
            (468.0, 18.1),
            (500.0, 17.8),
            (536.8, 17.95),
            (537.2, 17.5),
            (548.0, 17.42),
            (556.0, 17.58),
            (577.0, 17.6),
            (604.0, 17.65),
            (622.0, 17.7),
            (640.0, 18.0),
        ]
    )
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(F, axis=0), axis=1))]
    g = MS.G(m)
    a = np.linspace(0, 2 * np.pi, 7)
    for i, u in enumerate(np.arange(1.0, l[-1], 2.9)):
        x, y = np.interp(u, l, F[:, 0]) + 0.15 * np.sin(i * 2.3), np.interp(u, l, F[:, 1]) + 0.10 * np.sin(i * 1.7)
        z = float(ground(x, y))
        tx_, ty_ = 0.05 * np.sin(i * 3.1), 0.05 * np.sin(i * 4.7)
        g.box("bframe", x - 0.13, x + 0.13, y - 0.13, y + 0.13, z - 0.05, z + 0.03, bottom=False)
        for p, q in zip(a[:-1], a[1:]):
            c = (p + q) / 2
            for r0, r1, z0, z1, k in (
                (0.045, 0.045, 0.03, 0.46, "bcone"),
                (0.047, 0.047, 0.46, 0.60, "bband"),
                (0.045, 0.040, 0.60, 0.74, "bcone"),
            ):
                (
                    lambda e0, e1: g.quad(
                        k,
                        [
                            (x + tx_ * e0 + r0 * np.cos(p), y + ty_ * e0 + r0 * np.sin(p), z + z0),
                            (x + tx_ * e0 + r0 * np.cos(q), y + ty_ * e0 + r0 * np.sin(q), z + z0),
                            (x + tx_ * e1 + r1 * np.cos(q), y + ty_ * e1 + r1 * np.sin(q), z + z1),
                            (x + tx_ * e1 + r1 * np.cos(p), y + ty_ * e1 + r1 * np.sin(p), z + z1),
                        ],
                        (np.cos(c), np.sin(c), 0.1),
                    )
                )(z0 / 0.74, z1 / 0.74)


# ---- textures and artwork ------------------------------------------------------------------------------------------------------
def tex_seats(mix, seed):
    """a row of moulded seats seen from the front, 32 of them (16 m), one colour a seat, see-through between"""
    r = np.random.default_rng(seed)
    w, h, n = 48, 64, 32
    im = Image.new("RGBA", (w * n, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for k in range(n):
        c = np.array(SEAT[MIX[mix][r.integers(len(MIX[mix]))]]) * r.uniform(0.90, 1.05)
        x = k * w
        f = lambda q: tuple(int(v) for v in np.clip(c * q, 0, 255)) + (255,)
        d.rounded_rectangle((x + 4, 2, x + w - 5, h - 1), 9, fill=f(0.88))
        d.rounded_rectangle((x + 7, 5, x + w - 8, 40), 7, fill=f(1.0))
        d.rectangle((x + 6, 43, x + w - 7, h - 1), fill=f(0.72))
    return im


def tex_gmesh(n=64):
    """a pale grey mesh cloth, 3 m wide and 2 m high, on the fence before the stands (race 2024 from the air): a veil you see through, folds hanging from the top wire, a hem along both edges, a seam at each post"""
    r = np.random.default_rng(9)
    x = np.arange(n * 2) / (n * 2.0)
    f = 0.5 + 0.5 * np.sin(2 * np.pi * (3 * x + 0.25 * np.sin(2 * np.pi * x)))
    a = np.zeros((n, n * 2, 4), np.uint8)
    a[..., :3] = np.clip(np.array((176, 186, 178))[None, None] * (0.90 + 0.16 * f)[None, :, None], 0, 255)
    a[..., 3] = np.clip(124 + 34 * f[None] + r.normal(0, 6, (n, 1)), 0, 255)
    a[:3, :, 3] = 215
    a[-3:, :, 3] = 200
    a[:, :2, 3] = 205
    return Image.fromarray(a, "RGBA")


def tex_wallb(noise, seed=131, W=512, H=384):
    """the wall under the seats, 5.75 x 4.2 m: one long plain wall of grey blocks, always in the shade of the rows over it (walk 42-58 s): faint courses, a joint every 1.15 m, darker where the rain never comes, dusty at the foot"""
    r = np.random.default_rng(seed)
    v = 112 + 7 * noise(r, W, 1.4)[:H] + r.normal(0, 2.0, (H, W))
    for k in range(0, H, 24):
        v[k : k + 1] -= 7
    for k in range(5):
        x = int(W * k / 5)
        v[:, x : x + 2] -= 12
        v[:, x + 2 : x + 3] += 5
    v *= np.interp(np.arange(H), [0, H * 0.25, H * 0.8, H - 1], [0.74, 0.90, 1.0, 1.10])[:, None]
    return Image.fromarray(np.clip(np.stack([v, v * 0.995, v * 0.97], -1), 0, 255).astype(np.uint8))


def tex_backb(noise, seed=132, W=512, H=512):
    """the stands' back wall, 11.5 x 12 m: cast concrete in boards, three storeys, doors and louvred openings"""
    r = np.random.default_rng(seed)
    v = 158 + 5 * noise(r, W, 1.3)
    s = noise(r, W, 0.6)[0]
    v -= np.clip(s, 0, 3)[None] * 6 * np.linspace(1, 0.3, H)[:, None]
    for k in range(0, H, 64):
        v[k : k + 2] -= 26
    for k in range(0, W, 128):
        v[:, k : k + 2] -= 20
    im = Image.fromarray(np.clip(np.stack([v, v * 0.992, v * 0.972], -1), 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(im)
    u = W / 11.5
    q = H / 12.0
    for x, w, y0, y1, c in (
        (1.0, 2.2, 0.9, 2.5, (50, 56, 58)),
        (5.6, 1.1, 0.9, 3.4, (92, 100, 102)),
        (7.8, 2.6, 0.9, 2.5, (50, 56, 58)),
        (1.4, 1.1, 4.9, 7.4, (92, 100, 102)),
        (4.0, 2.6, 4.9, 6.5, (50, 56, 58)),
        (8.4, 2.0, 4.9, 6.5, (50, 56, 58)),
        (0.9, 3.0, 9.0, 12.0, (62, 66, 68)),
        (5.2, 1.1, 9.5, 12.0, (92, 100, 102)),
        (7.4, 3.0, 9.0, 12.0, (62, 66, 68)),
    ):
        d.rectangle((x * u - 3, y0 * q - 3, (x + w) * u + 3, y1 * q + 3), fill=(112, 112, 108))
        d.rectangle((x * u, y0 * q, (x + w) * u, y1 * q), fill=c)
        [d.line((x * u, y, (x + w) * u, y), fill=tuple(int(t * 0.72) for t in c)) for y in range(int(y0 * q) + 5, int(y1 * q), 7)]
    return im


def tex_cabwin(seed=133, W=1024, H=128):
    """the window band of a cabin, 13.2 x 1.4 m: dark glass, posts, a few screens and people behind it"""
    r = np.random.default_rng(seed)
    im = Image.new("RGB", (W, H), (30, 34, 36))
    d = ImageDraw.Draw(im)
    n = 9
    for k in range(n):
        a, b = int(k * W / n) + 5, int((k + 1) * W / n) - 5
        g = r.uniform(0.75, 1.3)
        d.rectangle((a, 8, b, H - 10), fill=tuple(int(t * g) for t in (44, 58, 64)))
        if r.random() < 0.5:
            x = int(r.uniform(a + 4, b - 40))
            d.rectangle((x, 60, x + 36, 92), fill=(66, 96, 120))
        if r.random() < 0.6:
            x = int(r.uniform(a + 4, b - 26))
            d.rounded_rectangle((x, 56, x + 22, H - 10), 7, fill=(28, 30, 34))
        d.rectangle((b + 1, 0, b + 9, H), fill=(120, 124, 124))
    return im


def _lap(cx, cy, w, col, sw, extra=""):
    """our own circuit's line, drawn from the generator's own road"""
    import json
    from pathlib import Path

    P = np.array(json.loads((Path(__file__).resolve().parent / "out/roads2d.json").read_text())["roads"]["GP"]["centre"], float)[::12]
    P = P * [1, -1]
    lo, hi = P.min(0), P.max(0)
    s = w / (hi - lo)[0]
    Q = (P - (lo + hi) / 2) * s + [cx, cy]
    return f'<path d="M{" L".join(f"{x:.1f} {y:.1f}" for x, y in Q)}Z" fill="none" stroke="{col}" stroke-width="{sw:.1f}" stroke-linejoin="round" {extra}/>'


def big_art(BT, W, H):
    """the banner on the end wall (walk 34-42 s): red only at its left edge, fading into dull plum; the circuit's line large on the left, the names stacked in white, small lines and a red tag below, a red bracket on the right"""
    g = (
        '<defs><linearGradient id="bp" x1="0" x2="1"><stop offset="0" stop-color="#B4283A"/><stop offset="0.10" stop-color="#9A2C3E"/><stop offset="0.24" stop-color="#5E2C3A"/><stop offset="0.5" stop-color="#4E2D38"/><stop offset="1" stop-color="#5A3A44"/></linearGradient>'
        '<radialGradient id="bg"><stop offset="0" stop-color="#C8323E" stop-opacity="0.75"/><stop offset="1" stop-color="#C8323E" stop-opacity="0"/></radialGradient></defs>'
    )
    g += (
        f'<rect width="{W}" height="{H}" fill="url(#bp)"/><ellipse cx="{W * 0.19:.0f}" cy="{H * 0.42:.0f}" rx="{W * 0.19:.0f}" ry="{H * 0.55:.0f}" fill="url(#bg)"/>'
        + _lap(W * 0.205, H * 0.44, W * 0.20, "#2A1219", H * 0.050, 'opacity="0.55"')
        + _lap(W * 0.200, H * 0.425, W * 0.20, "#F8EDE8", H * 0.026)
        + BT.BADGE(W * 0.075, H * 0.70, H * 0.17)
    )
    x0 = W * 0.375
    L = lambda k, y, w, c="#F7F1EE": BT.word(k, x0 + W * w / 2, H * y, 0, c, w=W * w)[0]
    g += (
        L("libre", 0.20, 0.135)
        + L("corsa", 0.325, 0.150)
        + L("block", 0.445, 0.215)
        + L("zh_sh", 0.62, 0.075, "#F0564E")
        + L("sans_sic1", 0.755, 0.12)
        + L("sans_sic2", 0.815, 0.040)
    )
    g += (
        BT.rect(W * 0.535, H * 0.735, W * 0.050, H * 0.085, "#C8323C") + BT.word("sans", W * 0.560, H * 0.777, 0, "#FBF6F4", w=W * 0.040)[0]
    )
    return (
        g
        + f'<path d="M{W * 0.612:.0f} {H * 0.12:.0f}h{W * 0.013:.0f}v{H * 0.50:.0f}q0 {H * 0.07:.0f} -{W * 0.022:.0f} {H * 0.07:.0f}" fill="none" stroke="#CF3540" stroke-width="{H * 0.022:.1f}"/>'
    )


def long_art(BT, W, H):
    """the long banner over the far stand (walk 60-86 s): left a quarter in red that glows up out of plum, with the names stacked in white; a seam; then one dark sheet from plum to navy, a red glow behind the circuit's line, and small white names in three rows on its right"""
    a = W * 0.268
    g = (
        '<defs><linearGradient id="lr" x1="0" y1="1" x2="1" y2="0.2"><stop offset="0" stop-color="#DE3A36"/><stop offset="0.35" stop-color="#A82432"/><stop offset="0.7" stop-color="#6E1C2C"/><stop offset="1" stop-color="#521A2C"/></linearGradient>'
        '<linearGradient id="lp" x1="0" x2="1"><stop offset="0" stop-color="#40192A"/><stop offset="0.3" stop-color="#3C1A2C"/><stop offset="0.62" stop-color="#2E1D33"/><stop offset="1" stop-color="#2B2138"/></linearGradient>'
        '<radialGradient id="lg"><stop offset="0" stop-color="#D8302E" stop-opacity="0.95"/><stop offset="0.55" stop-color="#B02430" stop-opacity="0.5"/><stop offset="1" stop-color="#B02430" stop-opacity="0"/></radialGradient></defs>'
    )
    g += f'<rect width="{W}" height="{H}" fill="url(#lp)"/><rect width="{a:.0f}" height="{H}" fill="url(#lr)"/><ellipse cx="{a * 0.86:.0f}" cy="{H * 0.36:.0f}" rx="{a * 0.16:.0f}" ry="{H * 0.40:.0f}" fill="url(#lg)" opacity="0.7"/><rect x="{a:.0f}" width="{W * 0.0016:.1f}" height="{H}" fill="#120810"/>'
    x0 = a * 0.15
    L = lambda k, y, w: BT.word(k, x0 + a * w / 2, H * y, 0, "#FAF3F0", w=a * w)[0]
    g += (
        L("libre", 0.135, 0.36)
        + L("corsa", 0.275, 0.42)
        + L("block", 0.405, 0.60)
        + L("script", 0.735, 0.42)
        + BT.word("zh_sh", a * 0.80, H * 0.735, H * 0.20, "#FAF3F0")[0]
    )
    g += f'<ellipse cx="{W * 0.45:.0f}" cy="{H * 0.22:.0f}" rx="{W * 0.19:.0f}" ry="{H * 0.62:.0f}" fill="url(#lg)"/>'
    for k in range(5):
        y = H * (0.44 + 0.035 * k)
        g += f'<path d="M{W * (0.300 + 0.008 * k):.0f} {y:.0f}L{W * (0.405 + 0.004 * k):.0f} {y + H * 0.075:.0f}" stroke="#E4655A" stroke-width="{H * 0.006:.1f}" opacity="{0.75 - 0.12 * k:.2f}"/>'  # streaks of light
    g += (
        _lap(W * 0.462, H * 0.53, W * 0.150, "#1A0D16", H * 0.075, 'opacity="0.6"')
        + _lap(W * 0.460, H * 0.515, W * 0.150, "#F4E9E6", H * 0.034)
        + BT.BADGE(W * 0.560, H * 0.64, H * 0.20)
    )
    g += BT.rect(W * 0.690, H * 0.095, W * 0.265, H * 0.006, "#D9CFD6")
    for y, n, x1, dx in ((0.235, 4, 0.712, 0.076), (0.455, 3, 0.752, 0.080), (0.675, 2, 0.800, 0.084)):
        for k in range(n):
            q = ("futura", "medium", "wide", "airy", "caps", "round", "serif", "heavy", "racing")[{0.235: 0, 0.455: 4, 0.675: 7}[y] + k]
            g += BT.word(q, W * (x1 + dx * k), H * y, 0, "#EDE6EA", w=W * (0.056 if k % 2 else 0.050))[0]
    return g


def fascia_art(BT, W, H):
    g = BT.rect(0, 0, W, H, "#24141F") + BT.rect(0, H * 0.90, W, H * 0.10, "#120A10")
    I = [
        (w, H * h, c, BT.word(w, 0, 0, H * h, c)[1])
        for w, h, c in (
            ("sans", 0.42, "#EDE6E8"),
            ("zh_sh", 0.42, "#D6403C"),
            ("stretch_name", 0.20, "#EDE6E8"),
            ("zh_sh", 0.42, "#D6403C"),
        )
    ]
    gap = (W - sum(q[3] for q in I)) / 4
    x = gap / 2
    for w, h, c, b in I:
        g += BT.word(w, x + b / 2, H * 0.48, h, c)[0]
        x += b + gap  # even gaps, no word on another
    return g


def materials(w, tx, conc, brand, png, noise, art):
    M = {}
    for i, k in enumerate(MIX):
        t = tx(png(tex_seats(k, 140 + i)))
        M[f"seat_{k}"] = w.material(f"Bld_Seats_T1{k.upper()}", (1, 1, 1), 0.55, tex=t, alpha=0.4, double=True)
        M[f"pan_{k}"] = w.material(f"Bld_Cushion_T1{k.upper()}", (1, 1, 1), 0.55, tex=t, alpha=0.4, double=True)
    for k, mx, s in (("tw_", "tq", 158), ("tv_", "tr", 159)):
        t = tx(png(tex_seats(mx, s)))
        M[f"seat_{k}"] = w.material(f"Bld_Closed_Row_{k[1].upper()}", (1, 1, 1), 0.55, tex=t, alpha=0.4, double=True)
        M[f"pan_{k}"] = w.material(
            f"Bld_Closed_Row_Top_{k[1].upper()}", (0.94, 0.94, 0.94), 0.55, tex=t, alpha=0.4, double=True
        )  # beside and in front of the banner: closed, nobody sits there
    return M | {
        "blip2": w.material("Bld_Stand_Beam", (0.80, 0.78, 0.74), 0.88, tex=conc),
        "bwallb": w.material("Bld_Stand_Wall_Shade", (0.92, 0.92, 0.92), 0.92, tex=tx(png(tex_wallb(noise)))),
        "bbackb": w.material("Bld_Stand_Back_Wall", (0.92, 0.92, 0.92), 0.92, tex=tx(png(tex_backb(noise)))),
        "bcabx": w.material("Bld_Cabin_Box", (0.20, 0.205, 0.21), 0.8, tex=conc),
        "bcabw": w.material("Bld_Cabin_Window", (1, 1, 1), 0.14, tex=tx(png(tex_cabwin())), metal=0.2),
        "bflat": w.material("Bld_Ring_Roof", (0.56, 0.57, 0.58), 0.7, tex=conc, alpha=0.4),
        "bsofd": w.material("Bld_Ring_Soffit", (0.24, 0.24, 0.245), 0.85, tex=conc),
        "bnet": w.material("Bld_Row_Netting", (0.030, 0.075, 0.055), 0.92),
        "bpale": w.material("Bld_Stand_Floor", (0.90, 0.84, 0.78), 0.9, tex=conc),
        "bflat2": w.material("Bld_Stand_Terrace", (0.72, 0.71, 0.68), 0.92, tex=conc),
        "bpanel": w.material("Bld_Roof_Panels", (0.018, 0.024, 0.042), 0.22, metal=0.3),
        "bunit": w.material("Bld_Roof_Units", (0.62, 0.63, 0.63), 0.6),
        "bsheet": w.material("Bld_Green_Sheeting", (0.03, 0.30, 0.055), 0.75),
        "bcarpet": w.material("Bld_Green_Carpet", (0.072, 0.205, 0.040), 0.95),
        "bgmesh": w.material("Bld_Fence_Cloth", (1, 1, 1), 0.9, tex=tx(png(tex_gmesh())), alpha="BLEND", double=True),
        "bcone": w.material("Bld_Cone", (0.80, 0.16, 0.03), 0.6),
        "bband": w.material("Bld_Post_Band", (0.85, 0.62, 0.05), 0.6),
        "bboxg": w.material("Bld_Box_Green_Wall", (0.022, 0.075, 0.016), 0.95),
        "broofg": w.material("Bld_Green_Roof", (0.050, 0.330, 0.028), 0.8),
        "bcwall": w.material("Bld_Green_Wall_Dark", (0.011, 0.030, 0.014), 0.9),
        "bblue2": w.material("Bld_Crate_Blue", (0.10, 0.25, 0.55), 0.6),
        "brailp": w.material("Bld_Rail_White", (0.78, 0.79, 0.80), 0.5, metal=0.2),
        "bbig": w.material("Bld_End_Banner", (1, 1, 1), 0.7, tex=w.texture(art(brand, "lc_t1_end", 3440, 1000, (1408, 409), big_art))),
        "blong": w.material("Bld_Long_Banner", (1, 1, 1), 0.7, tex=w.texture(art(brand, "lc_t1_long", 4096, 900, (2048, 450), long_art))),
        "bfascia": w.material("Bld_Ring_Fascia", (1, 1, 1), 0.6, tex=tx(art(brand, "lc_t1_fascia", 4096, 307, (1536, 116), fascia_art))),
    }
