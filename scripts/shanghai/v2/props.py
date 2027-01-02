"""Parked cars, vans and coaches, each kind stored once and set out many times.
All shapes are drawn here (kit_cars.py, kit_vehicles.py, own below), no maker's design and no badges; each one takes a paint of its own.
   python3 v2/props.py OUT.glb track_data.json"""

import json, os, struct, sys
from pathlib import Path
import numpy as np
import frame as FR, kit_cars as KC, kit_vehicles as KV

V2 = Path(__file__).resolve().parent
SIZE = {
    "sedan": (4.86, 2.05, 1.45),
    "hatchback": (4.30, 2.00, 1.50),
    "suv": (4.78, 2.12, 1.69),
    "van": (5.20, 2.14, 1.96),
    "bus": (12.0, 2.85, 3.55),
    "truck": (7.3, 2.45, 3.15),
}  # length, width over the mirrors, height
PAINT = [
    ((0.80, 0.80, 0.79), 0.40),
    ((0.50, 0.51, 0.53), 0.16),
    ((0.020, 0.021, 0.024), 0.26),
    ((0.13, 0.135, 0.145), 0.10),
    ((0.03, 0.07, 0.20), 0.05),
    ((0.36, 0.02, 0.02), 0.03),
]
LEVELS = [(0, 0.0), (1, 95.0), (2, 260.0)]
REACH = 1100.0

OWN = ("rig", "crane", "crate", "uld", "unit", "trailer", "reefer")


def own(k):
    """the recovery trucks and mobile cranes of the race weekend, made here: (nothing to paint, all parts)"""
    q = []

    def hexa(b, c):
        V = np.array(b, float)
        F = np.array(
            [
                (0, 2, 1),
                (0, 3, 2),
                (4, 5, 6),
                (4, 6, 7),
                (0, 1, 5),
                (0, 5, 4),
                (1, 2, 6),
                (1, 6, 5),
                (2, 3, 7),
                (2, 7, 6),
                (3, 0, 4),
                (3, 4, 7),
            ]
        )
        F = F[:, ::-1]
        W = V - V.mean(0)
        vol = (np.cross(W[F[:, 1]], W[F[:, 2]]) * W[F[:, 0]]).sum()
        q.append((V, F if vol > 0 else F[:, ::-1], c))

    def box(x0, x1, y0, y1, z0, z1, c, top=0.0, nose=0.0):
        hexa(
            [
                (x0, y0, z0),
                (x1, y0, z0),
                (x1, y0, z1),
                (x0, y0, z1),
                (x0 + top, y1, z0 + top * 0.3),
                (x1 - top, y1, z0 + top * 0.3),
                (x1 - top, y1, z1 - nose),
                (x0 + top, y1, z1 - nose),
            ],
            c,
        )

    def rod(a, b, r, c, n=10):
        a, b = np.array(a, float), np.array(b, float)
        d = (b - a) / np.linalg.norm(b - a)
        u = np.cross(d, (0, 1, 0) if abs(d[1]) < 0.9 else (1, 0, 0))
        u /= np.linalg.norm(u)
        w = np.cross(d, u)
        an = np.linspace(0, 2 * np.pi, n, endpoint=False)
        R = np.cos(an)[:, None] * u + np.sin(an)[:, None] * w
        V = np.vstack([a + R * r, b + R * r, a, b])
        F = []
        for i in range(n):
            j = (i + 1) % n
            F += [(i, j, n + j), (i, n + j, n + i), (2 * n, j, i), (2 * n + 1, n + i, n + j)]
        q.append((V, np.array(F), c))

    def wheels(zs, r=0.50, half=1.22, w=0.34):
        for z in zs:
            for s in (-1, 1):
                rod((s * half, r, z), (s * (half - w), r, z), r, BLK, 14)
                rod((s * (half + 0.02), r, z), (s * (half - 0.05), r, z), r * 0.52, (0.42, 0.43, 0.45), 10)

    RED, BLK, SIL, GLS, YEL, GRY = (
        (0.33, 0.018, 0.022),
        (0.018, 0.018, 0.020),
        (0.60, 0.63, 0.66),
        (0.012, 0.016, 0.022),
        (0.72, 0.38, 0.02),
        (0.16, 0.165, 0.17),
    )
    PNT, DRK, STL, LBL = "paint", (0.022, 0.022, 0.025), (0.30, 0.31, 0.33), (0.62, 0.62, 0.60)
    if k == "crate":  # an air freight case, 2.4 x 3.2 m and 1.6 m high: runners, a body with a lid that stands out, catches, a label
        [box(x - 0.09, x + 0.09, 0.0, 0.14, -1.55, 1.55, DRK) for x in (-0.95, 0.0, 0.95)]
        box(-1.17, 1.17, 0.14, 1.16, -1.57, 1.57, PNT)
        hexa(
            [
                (-1.2, 1.16, -1.6),
                (1.2, 1.16, -1.6),
                (1.2, 1.16, 1.6),
                (-1.2, 1.16, 1.6),
                (-1.2, 1.54, -1.6),
                (1.2, 1.54, -1.6),
                (1.2, 1.54, 1.6),
                (-1.2, 1.54, 1.6),
            ],
            PNT,
        )
        box(-1.14, 1.14, 1.54, 1.60, -1.54, 1.54, PNT)
        [box(s * 1.21 - 0.02, s * 1.21 + 0.02, 1.02, 1.28, z - 0.07, z + 0.07, STL) for s in (-1, 1) for z in (-1.0, 0.0, 1.0)]
        [box(-0.42, 0.12, 0.55, 0.88, s * 1.58 - 0.006, s * 1.58 + 0.006, LBL) for s in (-1, 1)]
        [box(s * 1.18 - 0.006, s * 1.18 + 0.006, 0.55, 0.85, 0.5, 1.1, LBL) for s in (-1, 1)]
    elif k == "uld":  # an aluminium air container, one lower corner cut back for the aircraft's belly; edges and ribs
        q.append(
            (
                np.array(
                    [(-1.0, 0.45, z) for z in (-0.75, 0.75)]
                    + [(-0.55, 0.05, z) for z in (-0.75, 0.75)]
                    + [(1.0, 0.05, z) for z in (-0.75, 0.75)]
                    + [(1.0, 1.95, z) for z in (-0.75, 0.75)]
                    + [(-1.0, 1.95, z) for z in (-0.75, 0.75)],
                    float,
                ),
                np.array(
                    [
                        (0, 2, 4),
                        (0, 4, 6),
                        (0, 6, 8),
                        (1, 5, 3),
                        (1, 7, 5),
                        (1, 9, 7),
                        (0, 1, 3),
                        (0, 3, 2),
                        (2, 3, 5),
                        (2, 5, 4),
                        (4, 5, 7),
                        (4, 7, 6),
                        (6, 7, 9),
                        (6, 9, 8),
                        (8, 9, 1),
                        (8, 1, 0),
                    ]
                )[:, ::-1],
                PNT,
            )
        )
        V, F, c = q[-1]
        W = V - V.mean(0)
        q[-1] = (V, F if (np.cross(W[F[:, 1]], W[F[:, 2]]) * W[F[:, 0]]).sum() > 0 else F[:, ::-1], c)
        [box(s * 1.0 - 0.03, s * 1.0 + 0.03, 1.90, 1.97, -0.78, 0.78, STL) for s in (-1, 1)]
        [box(-1.03, 1.03, 1.90, 1.97, s * 0.75 - 0.03, s * 0.75 + 0.03, STL) for s in (-1, 1)]
        [box(x - 0.025, x + 0.025, 0.10, 1.92, s * 0.76 - 0.012, s * 0.76 + 0.012, STL) for x in (-0.33, 0.33, 0.97) for s in (-1, 1)]
        box(-0.56, 1.02, 0.0, 0.06, -0.78, 0.78, STL)
    elif k == "unit":  # a portable cabin 2.9 x 6 m: frame, door and window at the front, an air conditioner beside them
        box(-1.40, 1.40, 0.12, 2.62, -2.95, 2.95, PNT)
        box(-1.45, 1.45, 2.58, 2.76, -3.0, 3.0, PNT)
        [box(s * 1.41 - 0.05, s * 1.41 + 0.05, 0.05, 2.60, z - 0.06, z + 0.06, LBL) for s in (-1, 1) for z in (-2.94, 2.94)]
        box(-1.42, 1.42, 0.0, 0.14, -2.95, 2.95, DRK)
        box(-1.05, -0.25, 0.16, 2.16, 2.95, 2.975, LBL)
        box(-1.0, -0.30, 1.15, 2.0, 2.97, 2.985, GLS)
        box(0.05, 1.05, 1.0, 2.0, 2.95, 2.975, LBL)
        box(0.10, 1.00, 1.05, 1.95, 2.97, 2.985, GLS)
        box(0.55, 1.25, 0.18, 0.74, 2.98, 3.28, (0.55, 0.55, 0.53))
        rod((0.9, 0.46, 3.27), (0.9, 0.46, 3.29), 0.21, DRK, 10)
        box(-0.95, 0.95, 1.05, 1.95, -2.975, -2.95, GLS)
    elif (
        k == "reefer"
    ):  # a 20 ft cold container: smooth sides with ribs, steel corners, the cooling machine with its round fan at the front, doors at the back
        WHT = (0.70, 0.70, 0.67)
        box(-1.20, 1.20, 0.16, 2.55, -3.00, 2.86, PNT)
        [box(s * 1.17 - 0.05, s * 1.17 + 0.05, 0.0, 2.59, z - 0.06, z + 0.06, PNT) for s in (-1, 1) for z in (-2.97, 2.97)]
        box(-1.22, 1.22, 0.0, 0.17, -3.03, 3.03, PNT)
        [box(-1.22, 1.22, 2.45, 2.59, z - 0.05, z + 0.05, PNT) for z in (-2.98, 2.98)]
        [
            box(s * 1.205 - 0.012, s * 1.205 + 0.012, 0.22, 2.44, z - 0.05, z + 0.05, PNT)
            for s in (-1, 1)
            for z in np.arange(-2.6, 2.7, 0.52)
        ]
        [box(-1.1, 1.1, 2.55, 2.572, z - 0.06, z + 0.06, PNT) for z in np.arange(-2.5, 2.6, 0.62)]
        box(-1.10, 1.10, 1.52, 2.42, 2.86, 2.93, PNT)
        [box(x - 0.30, x + 0.30, 1.74, 2.20, 2.93, 2.945, WHT) for x in (-0.55, 0.55)]
        box(-1.10, 1.10, 0.20, 1.50, 2.86, 2.872, DRK)
        box(-0.34, 0.46, 0.62, 1.44, 2.87, 2.95, STL)
        rod((0.06, 1.03, 2.94), (0.06, 1.03, 2.965), 0.36, BLK, 18)
        rod((0.06, 1.03, 2.96), (0.06, 1.03, 2.98), 0.10, STL, 10)
        [box(0.06 - 0.36, 0.06 + 0.36, 1.03 + y - 0.008, 1.03 + y + 0.008, 2.966, 2.974, STL) for y in (-0.18, 0.0, 0.18)]
        box(-1.05, -0.42, 0.86, 1.46, 2.87, 2.99, WHT)
        box(-0.98, -0.60, 1.10, 1.36, 2.99, 3.0, GLS)
        box(0.55, 1.05, 0.26, 0.80, 2.87, 2.99, (0.35, 0.36, 0.37))
        rod((-0.95, 0.44, 2.92), (-0.30, 0.44, 2.92), 0.13, (0.10, 0.10, 0.11), 10)
        box(-1.08, 1.08, 0.18, 0.24, 2.86, 3.02, STL)
        box(-0.012, 0.012, 0.2, 2.45, -3.02, -2.99, DRK)
        [rod((x, 0.2, -3.04), (x, 2.45, -3.04), 0.02, STL, 6) for x in (-0.75, -0.28, 0.28, 0.75)]
    elif k == "trailer":  # a box trailer parked without its truck
        box(-1.24, 1.24, 1.15, 3.92, -6.2, 6.2, PNT)
        [box(s * 1.24 - 0.03, s * 1.24 + 0.03, y, y + 0.10, -6.2, 6.2, STL) for s in (-1, 1) for y in (1.12, 3.86)]
        box(-0.50, 0.50, 0.85, 1.15, -6.0, 5.8, DRK)
        box(-1.2, 1.2, 0.48, 0.62, -6.1, -6.0, DRK)
        [box(s * 0.85 - 0.06, s * 0.85 + 0.06, 0.0, 1.0, 3.2, 3.32, STL) for s in (-1, 1)]
        box(-0.01, 0.01, 1.2, 3.85, -6.215, -6.2, DRK)
        [box(s * 1.05 - 0.10, s * 1.05 + 0.10, 0.98, 1.10, -6.24, -6.18, (0.45, 0.02, 0.02)) for s in (-1, 1)]
        wheels((-2.6, -3.75, -4.9))
        [box(s * 1.20 - 0.02, s * 1.20 + 0.02, 0.50, 0.95, -1.6, 2.8, STL) for s in (-1, 1)]
    elif k == "rig":  # red cab, a long bed with silver sides, the ramp folded up behind
        box(-1.22, 1.22, 0.55, 1.75, 3.35, 5.45, RED)
        box(-1.22, 1.22, 1.75, 2.75, 3.40, 5.45, RED, 0.10, 0.42)
        box(-1.06, 1.06, 1.80, 2.58, 5.20, 5.30, GLS, 0.10, 0.22)
        [box(s * 1.235 - 0.01, s * 1.235 + 0.01, 1.78, 2.42, 4.15, 5.0, GLS) for s in (-1, 1)]
        box(-1.0, 1.0, 1.78, 2.45, 5.02, 5.44, GLS, 0.03, 0.24)
        box(-1.24, 1.24, 0.42, 0.85, 5.35, 5.60, GRY)
        box(-0.85, 0.85, 0.95, 1.40, 5.44, 5.48, BLK)
        box(-1.0, 1.0, 2.75, 2.92, 4.0, 4.35, (0.55, 0.20, 0.02))
        [box(s * 1.42 - 0.10, s * 1.42 + 0.10, 1.75, 2.30, 5.30, 5.38, BLK) for s in (-1, 1)]
        [box(s * 0.98 - 0.16, s * 0.98 + 0.16, 0.92, 1.12, 5.46, 5.50, (0.80, 0.80, 0.76)) for s in (-1, 1)]
        box(-0.45, 0.45, 0.62, 0.95, -5.0, 3.4, BLK)
        box(-1.25, 1.25, 0.98, 1.20, -4.55, 3.15, GRY)
        [box(s * 1.25 - 0.04, s * 1.25 + 0.04, 0.92, 1.95, -4.4, 3.10, SIL) for s in (-1, 1)]
        box(-1.25, 1.25, 1.2, 2.25, 3.10, 3.20, SIL)
        [
            box(s * 1.295 - 0.006, s * 1.295 + 0.006, 0.92, 1.95, z, z + 0.05, (0.36, 0.38, 0.40))
            for s in (-1, 1)
            for z in np.arange(-4.0, 3.0, 1.18)
        ]
        hexa(
            [
                (-1.2, 1.0, -4.55),
                (1.2, 1.0, -4.55),
                (1.2, 1.12, -4.35),
                (-1.2, 1.12, -4.35),
                (-1.2, 2.55, -5.55),
                (1.2, 2.55, -5.55),
                (1.2, 2.62, -5.40),
                (-1.2, 2.62, -5.40),
            ],
            GRY,
        )
        [
            hexa(
                [
                    (s * 1.28 - 0.02, 1.0, -4.45 - 0.0),
                    (s * 1.28 + 0.02, 1.0, -4.45),
                    (s * 1.28 + 0.02, 1.95, -4.42),
                    (s * 1.28 - 0.02, 1.95, -4.42),
                    (s * 1.28 - 0.02, 1.0, -4.95),
                    (s * 1.28 + 0.02, 1.0, -4.95),
                    (s * 1.28 + 0.02, 1.75, -4.95),
                    (s * 1.28 - 0.02, 1.75, -4.95),
                ],
                BLK,
            )
            for s in (-1, 1)
        ]
        box(-1.2, 1.2, 0.55, 0.75, -4.75, -4.65, (0.34, 0.012, 0.012))
        wheels((4.35, -1.9, -3.2))
        [box(s * 1.05 - 0.18, s * 1.05 + 0.18, 0.45, 0.90, 0.2, 2.6, GRY) for s in (-1, 1)]
    else:  # a yellow mobile crane: low cab in front, the boom lying over it, the operator's cabin and the counterweight
        box(-1.24, 1.24, 0.75, 1.35, -5.4, 4.2, YEL)
        box(-1.24, 1.24, 0.55, 1.55, 4.2, 5.9, YEL)
        box(-1.24, 0.35, 1.55, 2.45, 4.3, 5.9, YEL, 0.08, 0.32)
        box(-1.10, 0.22, 1.60, 2.30, 5.62, 5.92, GLS, 0.06, 0.24)
        box(-1.262, -1.24, 1.62, 2.25, 4.75, 5.45, GLS)
        box(-1.24, 1.24, 0.40, 0.80, 5.85, 6.05, GRY)
        box(-1.05, 1.05, 1.35, 1.70, -2.6, -0.2, GRY)
        box(-1.15, 1.15, 1.70, 2.75, -3.9, -2.4, (0.10, 0.10, 0.105))
        box(-1.18, -0.42, 1.70, 3.05, -1.9, -0.2, YEL, 0.06, 0.25)
        box(-1.20, -1.17, 2.15, 2.95, -1.6, -0.5, GLS)
        box(-1.05, -0.55, 2.10, 2.90, -0.42, -0.24, GLS)
        hexa(
            [
                (-0.30, 2.05, -3.3),
                (0.52, 2.05, -3.3),
                (0.52, 2.50, 6.6),
                (-0.30, 2.50, 6.6),
                (-0.30, 2.85, -3.3),
                (0.52, 2.85, -3.3),
                (0.52, 3.15, 6.6),
                (-0.30, 3.15, 6.6),
            ],
            YEL,
        )
        hexa(
            [
                (-0.18, 2.55, 6.6),
                (0.40, 2.55, 6.6),
                (0.40, 2.56, 7.3),
                (-0.18, 2.56, 7.3),
                (-0.18, 3.08, 6.6),
                (0.40, 3.08, 6.6),
                (0.40, 3.06, 7.3),
                (-0.18, 3.06, 7.3),
            ],
            GRY,
        )
        rod((0.11, 1.75, 0.6), (0.11, 2.35, 3.4), 0.13, (0.55, 0.56, 0.58))
        [box(s * 1.22 - 0.12, s * 1.22 + 0.12, 0.55, 1.35, z, z + 0.35, GRY) for s in (-1, 1) for z in (-5.3, 1.1)]
        rod((0.11, 2.52, 7.2), (0.11, 1.75, 6.5), 0.02, BLK, 5)
        box(-0.02, 0.24, 1.45, 1.80, 6.35, 6.6, YEL)
        wheels((4.6, 2.9, -2.6, -4.0), 0.55)
    return [[(V, F, (1, 1, 1)) for V, F, c in q if c == "paint"], [(V, F, c) for V, F, c in q if c != "paint"]]


def model(k, lv):
    """(body, the rest): vertices in metres (x left, y up, z forward), triangles, colours"""
    return KV.make(k, lv) if k in KV.MAKE else KC.model(k, lv) if k in KC.KIND else own(k)


def flat(parts, cell=None):
    """one mesh with flat-looking faces; `cell` > 0: the light version for far away (points gathered on a grid)"""
    P, N, C, I, b = [], [], [], [], 0
    for V, F, c in parts:
        if cell and isinstance(c, np.ndarray):
            c = c.mean(0)
        if cell:
            key = np.round(V / cell).astype(int)
            _, inv = np.unique(key, axis=0, return_inverse=True)
            inv = inv.ravel()
            n = inv.max() + 1
            U = np.stack([np.bincount(inv, V[:, j], n) / np.bincount(inv, minlength=n) for j in range(3)], 1)
            F = inv[F]
            F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 0] != F[:, 2])]
            F = np.unique(F, axis=0)
            V = U
        if not len(F):
            continue
        fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
        ok = np.linalg.norm(fn, axis=1) > 1e-9
        F, fn = F[ok], fn[ok]
        un = fn / np.linalg.norm(fn, axis=1, keepdims=True)
        # corners share a normal where the faces meet at less than 35 degrees
        q = np.round(V * 200).astype(int)
        _, inv = np.unique(q, axis=0, return_inverse=True)
        inv = inv.ravel()
        adj = [[] for _ in range(inv.max() + 1)]
        for f, t in enumerate(F):
            for v in t:
                adj[inv[v]].append(f)
        seen = {}
        tri = []
        for f, t in enumerate(F):
            for v in t:
                a = np.array(adj[inv[v]])
                a = a[un[a] @ un[f] > 0.82]
                n_ = fn[a].sum(0)
                n_ /= np.linalg.norm(n_) + 1e-12
                k = (inv[v], *np.round(n_ * 20).astype(int))
                if k not in seen:
                    seen[k] = b + len(seen)
                    P.append(V[v])
                    N.append(n_)
                    C.append(c[v] if isinstance(c, np.ndarray) and c.ndim == 2 else c)
                tri.append(seen[k])
        I += tri
        b += len(seen)
    return np.array(P, np.float32), np.array(N, np.float32), np.array(C, np.float32), np.array(I, np.uint16)


def row(a, b, n, turn, kinds, fill=1.0, jit=0.12, seed=0):
    """n places between a and b (true metres); the cars stand `turn` degrees off the row's line"""
    r = np.random.default_rng(seed)
    a, b = np.array(a, float), np.array(b, float)
    d = b - a
    h = np.degrees(np.arctan2(d[1], d[0])) + turn
    o = []
    for i in range(n):
        if r.random() > fill:
            continue
        o.append(
            (
                *(a + d * (i + 0.5) / n + r.normal(0, jit, 2)),
                h + r.normal(0, 1.0) + (180 if r.random() < 0.25 and "bus" not in kinds else 0),
                kinds[int(r.integers(len(kinds)))],
            )
        )
    return o


def spots():
    """{group: [(x, y, heading, kind)]}: a lot is a list of rows (tuples), single cars or lists of cars"""
    car = ("sedan", "suv", "hatchback", "suv", "van", "sedan")
    from raceweek_lots import LOTS

    S = {
        g: [
            q
            for i, k in enumerate(rows)
            for q in (
                row(*k[:4], k[4] or car, *k[5:], seed=hash_(g, i)) if isinstance(k[0], tuple) else k if isinstance(k[0], list) else [k]
            )
        ]
        for g, rows in LOTS.items()
    }
    # no two in one place: a car of a drawn row that touches one already there is left out
    import shapely
    from shapely.affinity import rotate, translate

    def foot(q):
        l, w = SIZE[q[3]][:2] if q[3] in SIZE else (3.0, 2.0)
        return translate(rotate(shapely.box(-l / 2, -w / 2, l / 2, w / 2), q[2], origin=(0, 0)), q[0], q[1])

    own = None
    if os.environ.get("LAYOUT"):  # another layout: nothing is parked on or beside its own road (East 2 crosses the old runway)
        import layout

        N = json.loads((Path(__file__).resolve().parent / "out/roads2d.json").read_text())
        from shapely import wkt

        own = (
            FR.mgeom(layout.load(os.environ["LAYOUT"], N).region)
            .buffer(0)
            .difference(FR.mgeom(wkt.loads(N["roads"]["GP"]["poly"])).buffer(0.3))
            .buffer(-0.2)
            .buffer(6.2)
        )
        shapely.prepare(own)
    for g, rows in S.items():
        keep, F = [], []
        for q in rows:
            f = foot(q)
            if own is not None and own.intersects(f):
                print("  not parked on this layout:", g, q[3], [round(float(v)) for v in q[:2]])
                continue
            if q[3] in SIZE and any(abs(f.centroid.x - o.centroid.x) < 9 and f.intersection(o).area > 0.05 for o in F):
                continue
            keep.append(q)
            q[3] in SIZE and F.append(f)
        S[g] = keep
    return S


hash_ = lambda g, i: sum(map(ord, g)) * 31 + i


def main(out, td):
    off = np.array(json.loads(Path(td).read_text())["metadata"]["modelOffset"], np.float32)
    r = np.random.default_rng(9)
    blob = bytearray()
    views, accs, meshes, nodes, roots = [], [], [], [], []

    def acc(a, typ, comp, target=None, mm=False, norm=False):
        a = np.ascontiguousarray(a)
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": a.nbytes, **({"target": target} if target else {})})
        blob.extend(a.tobytes())
        accs.append(
            {
                "bufferView": len(views) - 1,
                "componentType": comp,
                "count": len(a),
                "type": typ,
                **({"normalized": True} if norm else {}),
                **({"min": a.min(0).tolist(), "max": a.max(0).tolist()} if mm else {}),
            }
        )
        return len(accs) - 1

    S = spots()
    idx, tri = {}, {}
    for k in sorted({q[3] for v in S.values() for q in v}):
        for lv, _ in LEVELS:
            for part, prs in enumerate(model(k, lv)):
                P, N, C, I = flat(prs, (None, 0.30, 0.62)[lv] if k in OWN else None)
                if len(I):
                    idx[k, lv, part] = len(meshes)
                    tri[k, lv] = tri.get((k, lv), 0) + len(I) // 3
                    meshes.append(
                        {
                            "name": f"{k}_{lv}_{'body' if part == 0 else 'trim'}",
                            "primitives": [
                                {
                                    "attributes": {
                                        "POSITION": acc(P, "VEC3", 5126, 34962, True),
                                        "NORMAL": acc(N, "VEC3", 5126, 34962),
                                        "COLOR_0": acc(
                                            np.c_[np.round(C * 65535), np.full(len(C), 65535)].astype(np.uint16),
                                            "VEC4",
                                            5123,
                                            34962,
                                            norm=True,
                                        ),
                                    },
                                    "indices": acc(I, "SCALAR", 5123, 34963),
                                    "material": part,
                                }
                            ],
                        }
                    )
    total = 0
    for g, q in S.items():
        lv_kids = {lv: [] for lv, _ in LEVELS}
        for k in sorted({t[3] for t in q}):
            T = [t for t in q if t[3] == k]
            X_ = [t[4] if len(t) > 4 else {} for t in T]
            xy = np.array([t[:2] for t in T])
            z = FR.height(xy) + np.array([e.get("z", 0.0) for e in X_])
            h = np.radians([t[2] for t in T])
            yaw = h + np.pi / 2
            total += len(T)  # the model looks along +z; true x / y -> x / -z
            tr = (np.c_[xy[:, 0], z, -xy[:, 1]] + off).astype(np.float32)
            rot = np.c_[0 * yaw, np.sin(yaw / 2), 0 * yaw, np.cos(yaw / 2)].astype(np.float32)
            sc = np.repeat(r.uniform(0.98, 1.02, (len(T), 1)), 3, 1).astype(np.float32)
            sc = np.array([e.get("s", v) for e, v in zip(X_, sc)], np.float32)
            w = np.array([p[1] for p in PAINT])
            col = (
                np.array([PAINT[i][0] for i in r.choice(len(PAINT), len(T), p=w / w.sum())])
                if k not in ("bus", "van", "truck")
                else np.tile((0.80, 0.80, 0.79), (len(T), 1))
            )
            col = np.array([e.get("c", v) for e, v in zip(X_, col)], float)
            at = {"TRANSLATION": acc(tr, "VEC3", 5126), "ROTATION": acc(rot, "VEC4", 5126), "SCALE": acc(sc, "VEC3", 5126)}
            col = col * KV.SHADE.get(k, 1.0)
            ca = acc((col * r.uniform(0.94, 1.0, (len(T), 1))).astype(np.float32), "VEC3", 5126)
            for lv, _ in LEVELS:
                for part in (0, 1):
                    if (k, lv, part) in idx:
                        nodes.append(
                            {
                                "name": f"Prop_{k}_{g}_L{lv}_{part}",
                                "mesh": idx[k, lv, part],
                                "extensions": {
                                    "EXT_mesh_gpu_instancing": {"attributes": {**at, **({"_COLOR_0": ca} if part == 0 else {})}}
                                },
                            }
                        )
                        lv_kids[lv].append(len(nodes) - 1)
        for lv, frm in LEVELS:
            nodes.append(
                {
                    "name": f"Cars_{g}_L{lv}",
                    "children": lv_kids[lv],
                    "extras": {"tile": f"cars_{g}", "level": lv, "from": frm, "shadow": True},
                }
            )
            roots.append(len(nodes) - 1)
    nodes.append({"name": "Parked_Cars", "children": roots, "extras": {"replaces": []}})
    gl = {
        "asset": {"version": "2.0", "generator": "librecorsa shanghai v2 props.py"},
        "extensionsUsed": ["EXT_mesh_gpu_instancing"],
        "scene": 0,
        "scenes": [{"nodes": [len(nodes) - 1]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": [
            {"name": "Car_Paint", "pbrMetallicRoughness": {"metallicFactor": 0.0, "roughnessFactor": 0.32}},
            {"name": "Car_Trim", "pbrMetallicRoughness": {"metallicFactor": 0.0, "roughnessFactor": 0.38}},
        ],
        "accessors": accs,
        "bufferViews": views,
        "buffers": [{"byteLength": len(blob)}],
    }
    js = json.dumps(gl, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    while len(blob) % 4:
        blob.append(0)
    Path(out).write_bytes(
        b"glTF"
        + struct.pack("<II", 2, 28 + len(js) + len(blob))
        + struct.pack("<I", len(js))
        + b"JSON"
        + js
        + struct.pack("<I", len(blob))
        + b"BIN\0"
        + bytes(blob)
    )
    print(
        f"parked cars: {total}, triangles near / far {[(k, tri[k, 0], tri[k, 1]) for k, l in tri if l == 0]}, {Path(out).stat().st_size / 1e6:.2f} MB -> {out}"
    )


if __name__ == "__main__":
    main(*sys.argv[1:3])
