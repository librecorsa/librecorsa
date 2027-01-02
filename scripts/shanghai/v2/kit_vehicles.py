"""Working vehicles and yard things drawn here (after the 2024 helicopter shots of the T8 yard and the car parks): forklift, sea container, coach, box lorry.
make(kind, level) -> (painted parts, the rest): lists of (vertices in metres: x right, y up, z forward; triangles; colour)."""

import numpy as np

BLK, DRK, STL, GLS, LBL, SIL = (
    (0.018, 0.018, 0.020),
    (0.030, 0.031, 0.034),
    (0.30, 0.31, 0.33),
    (0.010, 0.014, 0.019),
    (0.62, 0.62, 0.60),
    (0.46, 0.47, 0.48),
)


class Kit:
    def __init__(s):
        s.paint, s.rest = [], []

    def put(s, V, F, c):
        """c: a colour, or a number = that much of the vehicle's own paint; a row of numbers = one for every point"""
        if isinstance(c, np.ndarray):
            s.paint.append((np.asarray(V, float), np.asarray(F, int), np.repeat(c.reshape(-1, 1), 3, 1)))
            return
        (s.paint if np.isscalar(c) else s.rest).append((np.asarray(V, float), np.asarray(F, int), (c, c, c) if np.isscalar(c) else c))

    def solid(s, V, F, c):
        V, F = np.asarray(V, float), np.asarray(F, int)
        W = V - V.mean(0)
        s.put(V, F if (np.cross(W[F[:, 1]], W[F[:, 2]]) * W[F[:, 0]]).sum() > 0 else F[:, ::-1], c)

    def hexa(s, b, c):
        s.solid(
            b,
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
            ],
            c,
        )

    def box(s, x0, x1, y0, y1, z0, z1, c, tx=0.0, tz0=0.0, tz1=0.0):
        s.hexa(
            [
                (x0, y0, z0),
                (x1, y0, z0),
                (x1, y0, z1),
                (x0, y0, z1),
                (x0 + tx, y1, z0 + tz0),
                (x1 - tx, y1, z0 + tz0),
                (x1 - tx, y1, z1 - tz1),
                (x0 + tx, y1, z1 - tz1),
            ],
            c,
        )

    def both(s, x0, x1, *a, **k):
        s.box(x0, x1, *a, **k)
        s.box(-x1, -x0, *a, **k)

    def rod(s, a, b, r, c, n=8):
        a, b = np.array(a, float), np.array(b, float)
        d = (b - a) / np.linalg.norm(b - a)
        u = np.cross(d, (0, 1, 0) if abs(d[1]) < 0.9 else (1, 0, 0))
        u /= np.linalg.norm(u)
        w = np.cross(d, u)
        an = np.linspace(0, 2 * np.pi, n, endpoint=False)
        R = np.cos(an)[:, None] * u + np.sin(an)[:, None] * w
        F = (
            [t for i in range(n) for j in ((i + 1) % n,) for t in ((i, j, n + j), (i, n + j, n + i))]
            + [(0, i + 1, i) for i in range(1, n - 1)]
            + [(n, n + i, n + i + 1) for i in range(1, n - 1)]
        )
        s.solid(np.vstack([a + R * r, b + R * r]), F, c)

    def wheel(s, x, z, r, w, rim=SIL, n=16, hub=0.58):
        """a pair, their outer faces at x"""
        for g in (-1, 1):
            s.rod((g * (x - w), r, z), (g * x, r, z), r, BLK, n)
            s.rod((g * (x - 0.02), r, z), (g * (x + 0.006), r, z), r * hub, rim, max(8, n * 2 // 3))
            n > 10 and s.rod((g * (x - 0.02), r, z), (g * (x + 0.03), r, z), r * hub * 0.38, DRK, 8)

    def prism(s, P, x0, x1, c):
        """a convex side view (z, y) pushed across from x0 to x1"""
        n = len(P)
        V = [(x, y, z) for x in (x0, x1) for z, y in P]
        s.solid(
            V,
            [(0, i, i + 1) for i in range(1, n - 1)]
            + [(n, n + i + 1, n + i) for i in range(1, n - 1)]
            + [t for i in range(n) for j in ((i + 1) % n,) for t in ((i, n + i, n + j), (i, n + j, j))],
            c,
        )

    def sheet(s, G, c, up):
        """a grid of points as one sheet that looks towards `up`"""
        G = np.asarray(G, float)
        n, m = G.shape[:2]
        I = np.arange(n * m).reshape(n, m)
        a, b, d, e = I[:-1, :-1], I[1:, :-1], I[1:, 1:], I[:-1, 1:]
        F = np.stack([np.stack([a, b, d], -1), np.stack([a, d, e], -1)], 2).reshape(-1, 3)
        V = G.reshape(-1, 3)
        N = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]).sum(0)
        s.put(V, F if N @ np.asarray(up, float) > 0 else F[:, ::-1], c)

    def blot(s, at, u, v, r, c, seed, n=15, specks=5):
        """an uneven spot (rust, dust) on a face: its middle, the two directions along the face, its half sizes; ragged, with specks round it"""
        g = np.random.default_rng(seed)
        u, v, at = np.asarray(u, float), np.asarray(v, float), np.array(at, float)
        N = np.cross(u, v)

        def one(m, a, b, n):
            an = np.linspace(0, 2 * np.pi, n, endpoint=False) + g.uniform(-0.25, 0.25, n) * 2 * np.pi / n
            f = g.uniform(0, 6.3, 3)
            k = np.clip(
                0.68 + 0.16 * np.cos(2 * an + f[0]) + 0.13 * np.cos(3 * an + f[1]) + 0.10 * np.cos(5 * an + f[2]) + g.normal(0, 0.09, n),
                0.22,
                1.05,
            )
            V = np.vstack([m, m + (np.cos(an) * k * a)[:, None] * u + (np.sin(an) * k * b)[:, None] * v])
            F = np.array([(0, i + 1, (i + 1) % n + 1) for i in range(n)])
            s.put(V, F if np.cross(V[1] - V[0], V[2] - V[0]) @ N > 0 else F[:, ::-1], c)

        one(at, r[0], r[1], n)
        for _ in range(specks):
            t = g.uniform(0, 6.3)
            q = g.uniform(0.95, 1.5)
            e = g.uniform(0.08, 0.26)
            one(at + u * np.cos(t) * r[0] * q + v * np.sin(t) * r[1] * q, r[0] * e + 0.006, r[1] * e + 0.006, 6)


def forklift(lv):
    """a 3 t counterbalance truck: painted body with a rounded weight behind, black frame and guard with a pale roof, the mast in front with its forks on the ground"""
    k = Kit()
    n = (16, 10, 6)[lv]
    k.prism([(-1.36, 0.52), (-1.40, 0.80), (-1.34, 1.02), (-1.16, 1.12), (-0.62, 1.12), (-0.62, 0.30), (-1.20, 0.30)], -0.55, 0.55, 1.0)
    k.prism([(-1.33, 0.24), (-1.38, 0.52), (-0.60, 0.52), (-0.60, 0.24)], -0.50, 0.50, DRK)
    k.prism([(-0.62, 0.62), (-0.62, 1.06), (0.02, 1.06), (0.10, 0.62)], -0.52, 0.52, 1.0)
    k.box(-0.55, 0.55, 0.28, 0.62, -0.62, 0.98, 0.82)
    k.box(-0.40, 0.40, 0.62, 0.66, 0.10, 0.92, DRK)
    k.prism([(0.60, 0.62), (0.98, 0.62), (0.98, 1.10), (0.80, 1.18)], -0.50, 0.50, 1.0)
    k.box(-0.25, 0.25, 1.06, 1.20, -0.52, -0.04, BLK)
    k.box(-0.24, 0.24, 1.18, 1.66, -0.62, -0.50, BLK, 0.03, 0.02, 0.02)
    if lv < 2:
        k.rod((0, 0.85, 0.72), (0, 1.26, 0.42), 0.03, BLK, 6)
        k.rod((0, 1.25, 0.44), (0, 1.28, 0.41), 0.17, BLK, 10)
        k.both(0.27, 0.29, 0.62, 0.80, -0.10, 0.30, BLK)
    for g in (-1, 1):  # guard
        k.rod((g * 0.47, 1.08, -1.02), (g * 0.45, 2.10, -0.74), 0.034, DRK, 5)
        k.rod((g * 0.48, 1.12, 0.86), (g * 0.45, 2.10, 0.40), 0.034, DRK, 5)
    k.box(-0.50, 0.50, 2.09, 2.13, -0.86, 0.50, DRK)
    k.box(-0.46, 0.46, 2.13, 2.150, -0.80, 0.42, LBL)
    z = 1.04  # mast
    k.both(0.30, 0.41, 0.06, 2.16, z, z + 0.15, BLK)
    k.both(0.235, 0.30, 0.10, 2.20, z + 0.05, z + 0.17, DRK)
    for y in (0.30, 1.20, 2.06):
        k.box(-0.40, 0.40, y, y + 0.10, z - 0.02, z + 0.04, BLK)
    if lv < 2:
        k.rod((-0.12, 0.25, z + 0.05), (-0.12, 1.95, z + 0.05), 0.045, STL, 6)
        k.rod((0.12, 0.25, z + 0.05), (0.12, 1.95, z + 0.05), 0.045, STL, 6)
    for y in (0.16, 0.52):
        k.box(-0.52, 0.52, y, y + 0.09, z + 0.17, z + 0.21, BLK)  # carriage and load rest
    if lv < 2:
        k.box(-0.52, 0.52, 1.16, 1.20, z + 0.17, z + 0.20, BLK)
        [k.box(x - 0.014, x + 0.014, 0.60, 1.18, z + 0.175, z + 0.20, BLK) for x in np.linspace(-0.50, 0.50, 8)]
    for g in (-1, 1):
        k.prism(
            [(z + 0.21, 0.03), (z + 0.21, 0.62), (z + 0.26, 0.62), (z + 0.27, 0.08), (z + 1.36, 0.045), (z + 1.36, 0.03)],
            g * 0.27 - 0.055,
            g * 0.27 + 0.055,
            STL,
        )
    k.wheel(0.60, 0.66, 0.34, 0.24, LBL, n)
    k.wheel(0.57, -0.98, 0.27, 0.18, LBL, n)
    if lv == 0:
        k.both(0.38, 0.46, 1.16, 1.24, 0.84, 0.88, LBL)
        k.both(0.36, 0.46, 0.86, 0.94, -1.405, -1.37, (0.35, 0.02, 0.02))
        k.box(-0.20, 0.20, 0.62, 0.84, -1.41, -1.385, LBL)
        k.rod((0.30, 2.15, -0.70), (0.30, 2.27, -0.70), 0.05, (0.75, 0.30, 0.02), 8)
        k.box(-0.30, 0.30, 1.12, 1.14, -1.10, -0.70, DRK)
    return k


def box40(lv, seed=0, L=12.19, H=2.59, W=2.44):
    """a sea container that has been left outside for years: folded sides, ribbed roof, doors with their bars, rust spots and washed-out patches"""
    k = Kit()
    g = np.random.default_rng(40 + seed)
    w, l = W / 2, L / 2
    RUST = [(0.115, 0.050, 0.028), (0.16, 0.075, 0.04), (0.075, 0.036, 0.024)]
    if lv < 2:
        p, d = (0.279, 0.036) if lv == 0 else (0.558, 0.036)
        n = int((L - 0.30) / p)
        z = [-l + 0.13]
        prof = [(-l + 0.13, 0)]
        for i in range(n):
            a = -l + 0.15 + i * p
            prof += [(a + p * 0.26, 0), (a + p * 0.50, d), (a + p * 0.76, d), (a + p * 1.0, 0)]
        prof += [(l - 0.13, 0)]
        prof = np.array(prof)
        for s in (-1, 1):
            k.sheet(
                np.stack(
                    [
                        np.c_[np.full(len(prof), s * (w - 0.045)) + s * (prof[:, 1] - 0.0), np.full(len(prof), y), prof[:, 0]]
                        for y in (0.17, H - 0.13)
                    ],
                    1,
                ),
                1.0,
                (s, 0, 0),
            )
        n = 34 if lv == 0 else 11
        zz = np.linspace(-l + 0.12, l - 0.12, 2 * n + 1)
        yy = H - 0.028 + 0.014 * (np.arange(2 * n + 1) % 2)
        xx = np.linspace(-w + 0.06, w - 0.06, 7 if lv == 0 else 3)
        q_ = np.random.default_rng(140 + seed)
        rib = np.repeat(q_.normal(0, 1, n + 1), 2)[: len(zz)]
        X_, Z_ = np.meshgrid(xx, zz)
        f_ = q_.uniform(0, 6.3, 6)
        dust = (
            np.cos(X_ * 1.9 + Z_ * 0.55 + f_[0])
            + np.cos(Z_ * 1.25 - X_ * 1.1 + f_[1])
            + 0.8 * np.cos(Z_ * 2.6 + X_ * 2.7 + f_[2])
            + 0.6 * np.cos(X_ * 5.1 - Z_ * 0.8 + f_[3])
        )
        k.sheet(
            np.stack([np.c_[np.full(len(zz), x), yy, zz] for x in xx], 1),
            np.clip(1.42 * (1 + 0.045 * rib[:, None] + 0.085 * dust + 0.05 * (np.abs(X_) / w) ** 3), 1.02, 1.95),
            (0, 1, 0),
        )
        k.box(-w + 0.05, w - 0.05, 0.15, 0.19, -l + 0.1, l - 0.1, DRK)
        q = np.linspace(-w + 0.16, w - 0.16, 17 if lv == 0 else 5)
        dd = 0.03 * (np.arange(len(q)) % 2)
        k.sheet(np.stack([np.c_[q, np.full(len(q), y), -l + 0.05 - dd] for y in (0.17, H - 0.13)], 1), 0.92, (0, 0, -1))
        for s in (-1, 1):
            k.box(s * (w - 0.06) - 0.06, s * (w - 0.06) + 0.06, 0.12, H - 0.02, -l, -l + 0.15, 0.85)
            k.box(s * (w - 0.06) - 0.06, s * (w - 0.06) + 0.06, 0.12, H - 0.02, l - 0.13, l, 0.85)
            k.box(s * (w - 0.035) - 0.035, s * (w - 0.035) + 0.035, 0.02, 0.18, -l, l, 0.72)
            k.box(s * (w - 0.03) - 0.03, s * (w - 0.03) + 0.03, H - 0.13, H - 0.008, -l, l, 0.95)
        for z in (-l + 0.04, l - 0.04):
            k.box(-w, w, 0.02, 0.17, z - 0.04, z + 0.04, 0.75)
            k.box(-w, w, H - 0.14, H - 0.004, z - 0.04, z + 0.04, 0.95)
        for s in (-1, 1):
            k.box(min(s * 0.015, s * (w - 0.13)), max(s * 0.015, s * (w - 0.13)), 0.17, H - 0.14, l - 0.07, l - 0.035, 1.0)
            lv == 0 and [
                k.box(min(s * 0.10, s * (w - 0.22)), max(s * 0.10, s * (w - 0.22)), y, y + 0.035, l - 0.036, l - 0.022, 0.9)
                for y in (0.55, 1.05, 1.55, 2.05)
            ]
        for x in (-0.92, -0.36, 0.36, 0.92):
            k.rod((x, 0.10, l + 0.005), (x, H - 0.10, l + 0.005), 0.019, STL, 5)
            lv == 0 and [k.box(x - 0.05, x + 0.05, y, y + 0.07, l - 0.03, l + 0.02, STL) for y in (0.20, 1.15, H - 0.30)]
        lv == 0 and [k.box(x, x + 0.34, 1.08, 1.115, l + 0.012, l + 0.03, STL) for x in (-0.92, 0.36)]
        for x in (-w + 0.09, w - 0.09):  # corner castings
            for z in (-l + 0.085, l - 0.085):
                for y in (0.0, H - 0.115):
                    k.box(x - 0.093, x + 0.093, y, y + 0.118, z - 0.093, z + 0.093, 0.6)
    else:
        k.box(-w, w, 0.10, H - 0.02, -l, l, 1.0)
        k.box(-w + 0.05, w - 0.05, H - 0.02, H, -l + 0.05, l - 0.05, 1.45)
    if lv < 2:  # weather: rust where water stands and at the edges, runs down the sides, dust on the roof
        for i in range(26 if lv == 0 else 8):
            e = g.random() < 0.55
            k.blot(
                (
                    g.choice((-1, 1)) * (w - 0.14) if e else g.uniform(-w * 0.75, w * 0.75),
                    H + 0.004 + i * 0.0004,
                    g.uniform(-l + 0.4, l - 0.4),
                ),
                (1, 0, 0),
                (0, 0, -1),
                (g.uniform(0.05, 0.13) if e else g.uniform(0.05, 0.30), g.uniform(0.10, 0.60) if e else g.uniform(0.04, 0.20)),
                RUST[i % 3],
                100 * seed + i,
                15 if lv == 0 else 8,
                5 if lv == 0 else 0,
            )
        if lv == 0:
            for i in range(14):
                s = (-1, 1)[i % 2]
                h = g.uniform(0.06, 0.32)
                k.blot(
                    (s * (w + 0.004), H - 0.13 - h * 0.6, g.uniform(-l + 0.4, l - 0.4)),
                    (0, 0, -s),
                    (0, 1, 0),
                    (g.uniform(0.03, 0.16), h),
                    RUST[i % 3],
                    300 * seed + i,
                    10,
                    2,
                )
            for i in range(10):
                s = (-1, 1)[i % 2]
                k.blot(
                    (s * (w + 0.004), 0.20 + g.uniform(0, 0.10), g.uniform(-l + 0.4, l - 0.4)),
                    (0, 0, -s),
                    (0, 1, 0),
                    (g.uniform(0.08, 0.40), g.uniform(0.04, 0.14)),
                    RUST[(i + 1) % 3],
                    400 * seed + i,
                    11,
                    2,
                )
            for i in range(5):
                k.blot(
                    (g.uniform(-1, 1), g.choice((0.26, H - 0.22)), l - 0.030),
                    (1, 0, 0),
                    (0, 1, 0),
                    (g.uniform(0.06, 0.22), g.uniform(0.04, 0.10)),
                    RUST[i % 3],
                    500 * seed + i,
                    10,
                    2,
                )
        k.box(0.42, 0.98, 1.86, 2.06, l - 0.034, l - 0.031, LBL)
        lv == 0 and [k.box(0.52, 0.90, y, y + 0.035, l - 0.034, l - 0.031, LBL) for y in (1.60, 1.68, 1.76)]
    return k


def coach(lv, L=12.0, W=2.55, H=3.55):
    """a twelve metre coach: rounded roof and corners, a band of dark glass all round, the big windscreen, doors on the right, lids of the hold, two air boxes on the roof"""
    k = Kit()
    w, l = W / 2, L / 2
    n = (18, 10, 6)[lv]
    m = (5, 3, 1)[lv]
    a = np.linspace(0, np.pi / 2, m + 1)
    sec = (
        [(w * 0.97, 0.30), (w, 0.45), (w, 1.55), (w * 0.985, 2.95)]
        + [(w * 0.985 - 0.30 * (1 - np.cos(t)), 2.95 + 0.52 * np.sin(t)) for t in a[1:]]
        + [(w * 0.35, H - 0.03), (0, H)]
    )
    zs = [(-l, 0.955, 0.975), (-l + 0.10, 0.985, 0.995), (-l + 0.35, 1, 1), (l - 0.55, 1, 1), (l - 0.22, 0.985, 0.99), (l, 0.90, 0.955)]
    lean = lambda y, z: z - (max(0, y - 1.1) * 0.11 if z > l - 0.3 else 0)
    G = np.array([[(x * f, 0.30 + (y - 0.30) * e, lean(y, z)) for x, y in sec] for z, f, e in zs])
    k.sheet(G, 1.0, (1, 0.2, 0))
    k.sheet(G * (-1, 1, 1), 1.0, (-1, 0.2, 0))
    for r, up in ((G[0], (0, 0, -1)), (G[-1], (0, 0, 1))):
        k.sheet(np.stack([r, r * (-1, 1, 1)], 1), 1.0, up)
    k.box(-w * 0.95, w * 0.95, 0.26, 0.32, -l + 0.1, l - 0.1, DRK)
    for s in (-1, 1):
        X = lambda y, o: s * (w * (1 - 0.015 * (y - 1.55) / 1.4) + o)
        k.sheet([[(X(y, 0.012), y, z) for y in (1.62, 2.86)] for z in (-l + 0.45, l - 0.62)], GLS, (s, 0, 0))
        lv < 2 and [
            k.sheet([[(X(y, 0.017), y, z + d) for y in (1.62, 2.86)] for d in (-0.035, 0.035)], BLK, (s, 0, 0))
            for z in np.linspace(-l + 2.0, l - 2.4, 6)
        ]
        lv == 0 and [
            k.sheet([[(s * (w + 0.006), y, z + d) for y in (0.42, 1.42)] for d in (-0.012, 0.012)], DRK, (s, 0, 0))
            for z in (-3.0, -1.7, -0.4, 0.9, 2.2)
        ]
    f = lambda x, y: (x, y, lean(y, l) + 0.02 - (0.02 if abs(x) > w * 0.8 else 0))
    k.sheet([[f(x, y) for y in (1.25, 1.9, 2.6, 3.12)] for x in np.linspace(-w * 0.875, w * 0.875, 5)], GLS, (0, 0, 1))
    k.sheet([[(x, y, -l - 0.015) for y in (1.95, 2.95)] for x in (-w * 0.82, w * 0.82)], GLS, (0, 0, -1))
    k.box(-0.75, 0.75, 0.42, 0.62, l - 0.005, l + 0.02, BLK)
    k.both(0.72, 1.08, 0.66, 0.88, l - 0.06, l + 0.012, (0.55, 0.57, 0.60))
    k.both(0.98, 1.18, 0.85, 1.35, -l - 0.02, -l + 0.02, (0.30, 0.01, 0.012))
    k.box(-0.22, 0.22, 0.40, 0.54, l + 0.01, l + 0.03, (0.03, 0.10, 0.42))
    k.box(-0.8, 0.8, 0.60, 1.35, -l - 0.012, -l + 0.01, DRK)
    for z in (l - 1.35, 0.55):
        k.box(-w - 0.016, -w + 0.004, 0.42, 2.75, z - 0.42, z + 0.42, GLS)
        lv == 0 and k.box(-w - 0.02, -w - 0.012, 0.42, 2.75, z - 0.02, z + 0.02, SIL)
    k.box(-0.85, 0.85, H - 0.02, H + 0.20, -2.6, -0.4, 1.0, 0.10, 0.15, 0.15)
    k.box(-0.80, 0.80, H - 0.02, H + 0.14, 1.6, 3.0, 1.0, 0.10, 0.15, 0.15)
    for z in (l - 2.65, -l + 3.2):
        k.wheel(w + 0.005, z, 0.50, 0.30, SIL, n)
        lv < 2 and [k.rod((s * (w - 0.30), 0.52, z), (s * (w + 0.004), 0.52, z), 0.60, BLK, n) for s in (-1, 1)]
    for s in (-1, 1):
        k.rod((s * w * 0.86, 3.05, l - 0.25), (s * (w + 0.16), 2.92, l + 0.22), 0.025, BLK, 5)
        k.box(s * (w + 0.16) - 0.09, s * (w + 0.16) + 0.09, 2.30, 2.90, l + 0.15, l + 0.25, BLK)
    return k


def lorry(lv, L=7.3, W=2.35, H=3.15):
    """a light box lorry: cab over the front axle, a white box behind with its rear doors and side rails"""
    k = Kit()
    w, l = W / 2, L / 2
    n = (16, 10, 6)[lv]
    c = l - 1.62
    k.prism(
        [(l - 0.05, 0.48), (l, 0.62), (l - 0.02, 1.28), (l - 0.34, 2.22), (l - 0.55, 2.32), (c + 0.10, 2.32), (c, 2.24), (c, 0.48)],
        -w * 0.90,
        w * 0.90,
        1.0,
    )
    k.box(-w * 0.90, w * 0.90, 0.36, 0.62, l - 0.22, l + 0.05, 0.80)
    k.box(-w * 0.84, w * 0.84, 2.30, 2.40, c + 0.1, l - 0.6, 1.0, 0.1, 0.05, 0.1)
    z = lambda y: l - 0.02 - (y - 1.28) * 0.34
    k.sheet([[(x, y, z(y) + 0.012) for y in (1.36, 2.14)] for x in (-w * 0.80, w * 0.80)], GLS, (0, 0, 1))
    for s in (-1, 1):
        k.put(
            [(s * (w * 0.90 + 0.008), y, q) for q, y in ((c + 0.22, 1.36), (l - 0.32, 1.36), (l - 0.58, 2.08), (c + 0.22, 2.08))],
            [(0, 1, 2), (0, 2, 3)] if s < 0 else [(0, 2, 1), (0, 3, 2)],
            GLS,
        )
        k.rod((s * w * 0.88, 1.9, l - 0.35), (s * (w + 0.14), 1.95, l - 0.10), 0.02, BLK, 5)
        k.box(s * (w + 0.15) - 0.08, s * (w + 0.15) + 0.08, 1.45, 1.90, l - 0.16, l - 0.08, BLK)
        k.box(s * 0.78 - 0.16, s * 0.78 + 0.16, 0.74, 0.92, l - 0.04, l + 0.015, (0.55, 0.57, 0.60))
        lv == 0 and k.box(s * (w * 0.90 + 0.002) - 0.004, s * (w * 0.90 + 0.002) + 0.004, 0.62, 2.1, c + 0.16, c + 0.175, DRK)
    k.box(-0.62, 0.62, 0.98, 1.16, l - 0.06, l + 0.008, BLK)
    k.box(-0.22, 0.22, 0.42, 0.56, l + 0.03, l + 0.06, (0.03, 0.10, 0.42))
    k.box(-w, w, 0.92, H, -l, c - 0.10, 1.06)
    k.both(w - 0.02, w + 0.015, 0.90, 0.99, -l, c - 0.10, STL)
    k.both(w - 0.02, w + 0.015, H - 0.07, H + 0.01, -l, c - 0.10, STL)
    k.box(-w * 0.45, w * 0.45, 0.55, 0.92, -l + 0.1, c, DRK)
    k.box(-w * 0.95, w * 0.95, 0.42, 0.54, -l - 0.02, -l + 0.08, DRK)
    k.box(-0.01, 0.01, 0.96, H - 0.06, -l - 0.012, -l, DRK)
    if lv < 2:
        [k.rod((x, 0.95, -l - 0.02), (x, H - 0.08, -l - 0.02), 0.016, STL, 5) for x in (-0.75, -0.25, 0.25, 0.75)]
        k.both(w - 0.06, w - 0.02, 0.50, 0.80, -0.9, 1.1, STL)
    k.both(w * 0.70, w * 0.92, 0.60, 0.74, -l - 0.03, -l, (0.30, 0.01, 0.012))
    k.wheel(w * 0.93, l - 0.82, 0.40, 0.24, SIL, n)
    k.wheel(w * 0.96, -l + 1.55, 0.40, 0.42, SIL, n)
    return k


MAKE = {"forklift": forklift, "box40": box40, "bus": coach, "truck": lorry}
SHADE = {
    "box40": 2.0
}  # its washed-out patches are paler than its paint: the shades are stored against this and the paint of each one is raised by it (props.py)


def make(kind, lv):
    k = MAKE[kind](lv)
    q = SHADE.get(kind, 1.0)
    return [
        (V, F, np.minimum(1.0, c / q) if isinstance(c, np.ndarray) else tuple(min(1.0, v / q) for v in c)) for V, F, c in k.paint
    ], k.rest
