"""Ordinary road cars, drawn here: a smooth body from cross sections, the glass house on it, wheels with rims, lamps, door gaps, mirrors, plates. No maker's shape and no badges.
model(kind, level) -> (painted body, everything else): lists of (vertices in metres: x right, y up, z forward; triangles; colour)."""

import numpy as np
from scipy.interpolate import PchipInterpolator as PC

BLK, GLS, DRK, RIM, LAMP, RED, PLT, CHR = (
    (0.018, 0.018, 0.020),
    (0.010, 0.014, 0.019),
    (0.030, 0.031, 0.034),
    (0.40, 0.41, 0.43),
    (0.74, 0.77, 0.80),
    (0.30, 0.010, 0.012),
    (0.03, 0.10, 0.42),
    (0.52, 0.53, 0.55),
)
# L, W (body), H; hood line, shoulder line, half width along the car as (z / half length, value); the glass house: foot of the windscreen, roof's front, roof's rear, foot of the rear window (z / half length), roof half width / body half width; wheel radius, axles; the side windows' ends and the pillars between them
KIND = {
    "sedan": dict(
        L=4.86,
        W=1.85,
        H=1.45,
        hood=(
            (-1, 0.90),
            (-0.955, 1.02),
            (-0.80, 1.045),
            (-0.55, 1.02),
            (0.30, 0.955),
            (0.42, 0.965),
            (0.62, 0.93),
            (0.84, 0.85),
            (0.955, 0.775),
            (1, 0.70),
        ),
        sh=((-1, 0.84), (-0.92, 0.945), (-0.6, 0.965), (0, 0.915), (0.4, 0.905), (0.7, 0.835), (0.92, 0.735), (1, 0.655)),
        house=(0.44, 0.07, -0.36, -0.76),
        roof=0.655,
        r=0.340,
        ax=(0.60, -0.585),
        win=((0.060, 0.395), (0.42, 0.685), (0.705, 0.90)),
    ),
    "hatchback": dict(
        L=4.30,
        W=1.80,
        H=1.50,
        hood=((-1, 0.84), (-0.96, 1.00), (-0.70, 1.04), (0.30, 0.985), (0.46, 0.99), (0.66, 0.945), (0.86, 0.86), (0.955, 0.78), (1, 0.70)),
        sh=((-1, 0.80), (-0.92, 0.955), (-0.5, 0.97), (0.4, 0.925), (0.7, 0.845), (0.92, 0.745), (1, 0.665)),
        house=(0.50, 0.12, -0.70, -0.945),
        roof=0.675,
        r=0.325,
        ax=(0.615, -0.60),
        win=((0.06, 0.40), (0.425, 0.74), (0.77, 0.90)),
    ),
    "suv": dict(
        L=4.78,
        W=1.92,
        H=1.69,
        hood=((-1, 0.96), (-0.96, 1.12), (-0.70, 1.16), (0.30, 1.11), (0.44, 1.12), (0.66, 1.09), (0.86, 1.02), (0.955, 0.945), (1, 0.84)),
        sh=((-1, 0.93), (-0.92, 1.075), (-0.5, 1.09), (0.4, 1.055), (0.7, 0.995), (0.92, 0.90), (1, 0.80)),
        house=(0.47, 0.15, -0.74, -0.945),
        roof=0.70,
        r=0.375,
        ax=(0.61, -0.60),
        win=((0.055, 0.375), (0.40, 0.69), (0.715, 0.925)),
    ),
    "van": dict(
        L=5.20,
        W=1.94,
        H=1.96,
        hood=((-1, 0.95), (-0.975, 1.12), (-0.70, 1.14), (0.50, 1.11), (0.66, 1.12), (0.80, 1.06), (0.91, 0.97), (0.97, 0.88), (1, 0.78)),
        sh=((-1, 0.92), (-0.95, 1.08), (-0.5, 1.10), (0.5, 1.07), (0.8, 0.955), (0.94, 0.845), (1, 0.74)),
        house=(0.72, 0.40, -0.91, -0.98),
        roof=0.81,
        r=0.345,
        ax=(0.665, -0.565),
        win=((0.060, 0.30), (0.325, 0.62), (0.645, 0.94)),
    ),
}


class Skin:
    def __init__(s, k, n):
        q = KIND[k]
        s.q, s.h2, s.w2 = q, q["L"] / 2, q["W"] / 2
        f = lambda t: PC(*np.array(t, float).T)
        s.hood, s.sh = f(q["hood"]), f(q["sh"])
        a = s.h2
        s.wid = PC(
            [-1, -0.985, -0.94, -0.8, -0.5, 0, 0.5, 0.8, 0.93, 0.98, 1], [0.80, 0.885, 0.950, 0.988, 1, 1, 0.997, 0.968, 0.905, 0.82, 0.72]
        )
        s.bot = PC([-1, -0.9, -0.75, 0.75, 0.9, 1], [0.34, 0.23, 0.19, 0.18, 0.19, 0.23])
        s.n = n

    def ring(s, u):
        """one cross section, from the sill up over the shoulder to the middle (n + 1 points)"""
        u = np.atleast_1d(np.asarray(u, float))
        w, b, h = s.wid(u) * s.w2, s.bot(u), s.hood(u)
        t = np.minimum(s.sh(u), h - 0.012)
        d = t - b
        P = [
            (w * 0.84, b),
            (w * 0.962, b + 0.055),
            (w * 0.996, b + 0.30 * d),
            (w * 1.0, b + 0.52 * d),
            (w * 0.990, b + 0.74 * d),
            (w * 0.972, b + 0.90 * d),
            (w * 0.935, t),
            (w * 0.86, t + 0.45 * (h - t)),
            (w * 0.68, t + 0.80 * (h - t)),
            (w * 0.36, h),
            (0 * w, h + 0.010),
        ]
        return np.stack([np.stack([x, y, u * s.h2], -1) for x, y in P], 1)

    def at(s, u, v):
        """the skin at (u along, v = 0 sill .. 10 middle), v may lie between two points"""
        R = s.ring(u)
        v = np.broadcast_to(np.asarray(v, float), (len(R),))
        i = np.clip(np.floor(v).astype(int), 0, 9)
        f = (v - i)[:, None]
        k = np.arange(len(R))
        return R[k, i] * (1 - f) + R[k, i + 1] * f


def grid(G, flip=False):
    n, m = G.shape[:2]
    I = np.arange(n * m).reshape(n, m)
    a, b, c, d = I[:-1, :-1], I[1:, :-1], I[1:, 1:], I[:-1, 1:]
    F = np.stack([np.stack([a, b, c], -1), np.stack([a, c, d], -1)], 2).reshape(-1, 3)
    return G.reshape(-1, 3), F[:, ::-1] if flip else F


def mirror(V, F):
    return V * (-1, 1, 1), F[:, ::-1]


def out(V, F, c):
    """turned to look away from the point c"""
    n = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    m = V[F].mean(1) - np.asarray(c, float)
    return V, F if (n * m).sum() > 0 else F[:, ::-1]


SHADE = 1.0


def model(k, lv=0):
    q = KIND[k]
    H, L, W = q["H"], q["L"], q["W"]
    nu = (22, 12, 7)[lv]
    S = Skin(k, nu)
    body, rest = [], []
    C0 = (0, H * 0.40, 0)

    def both(V, F, c, to=None):
        V, F = out(V, F, C0) if to is None else out(V, F, to)
        (body if c is None else rest).append((V, F, c or (1, 1, 1)))
        V, F = mirror(V, F)
        (body if c is None else rest).append((V, F, c or (1, 1, 1)))

    def one(V, F, c, to=None):
        V, F = out(V, F, C0 if to is None else to)
        (body if c is None else rest).append((V, F, c or (1, 1, 1)))

    # ---- the lower body; denser stations towards both ends
    u = np.unique(
        np.r_[np.sin(np.linspace(-np.pi / 2, np.pi / 2, nu)), -0.985, 0.985] if lv == 0 else np.sin(np.linspace(-np.pi / 2, np.pi / 2, nu))
    )
    pick = [range(11), (0, 1, 3, 6, 8, 10), (0, 2, 6, 10)][lv]
    R = S.ring(u)[:, list(pick)]
    both(*grid(R), None)
    for e, sg in ((0, -1), (-1, 1)):
        r = R[e]
        V = np.vstack([r, r * (-1, 1, 1)])
        n = len(r)
        F = np.array([t for i in range(n - 1) for t in ((i, i + 1, n + i + 1), (i, n + i + 1, n + i))])
        one(V, F, None)  # the blunt ends
    b0 = S.ring(np.array([-0.99, 0.99]))[:, 0]
    one(np.array([b0[0], b0[1], b0[1] * (-1, 1, 1), b0[0] * (-1, 1, 1)]) - (0, 0.0, 0), np.array([(0, 1, 2), (0, 2, 3)]), DRK)
    # ---- the glass house
    a0, a1, c1, c0 = (v * S.h2 for v in q["house"])
    wr = q["roof"] * W / 2
    ry = lambda f: H - 0.055 - 0.030 * (2 * f - 1) ** 2 - 0.030 * np.clip((0.35 - f) / 0.35, 0, 1) ** 2
    nq, nv = ((12, 5), (6, 2), (3, 1))[lv]
    base = lambda z: S.at(np.clip(np.asarray(z, float) / S.h2, -1, 1), 6.0)

    def side(f, v):
        """the side of the glass house: f 0 = front pillar .. 1 = rear pillar, v 0 = shoulder .. 1 = roof edge"""
        f, v = np.broadcast_arrays(np.asarray(f, float), np.asarray(v, float))
        s_ = f.shape
        f, v = f.ravel(), v.ravel()
        zb, zr = a0 + (c0 - a0) * f, a1 + (c1 - a1) * f
        B = base(zb)
        B[:, 2] = zb
        B[:, 0] = np.minimum(B[:, 0], W / 2 * 0.935)
        T = np.stack([0 * f + wr, ry(1 - f), zr], 1)
        P = B * (1 - v)[:, None] + T * v[:, None]
        P[:, 0] += 0.055 * 4 * v * (1 - v) * W / 2 * 0.5
        return P.reshape(*s_, 3)

    f, v = np.linspace(0, 1, nq + 1), np.linspace(0, 1, nv + 1)
    G = side(*np.meshgrid(f, v, indexing="ij"))
    both(*grid(G), None)
    nx = (8, 4, 2)[lv]
    xs = np.linspace(-1, 1, nx + 1)
    roof = np.stack([np.stack([side(fi, 1.0) * np.array([x, 1, 1]) + (0, 0.055 * (1 - x * x) ** 0.9, 0) for x in xs]) for fi in f])
    one(*grid(roof), None)

    def pane(fi, bow, dip):
        """windscreen or rear window: from the pillar's foot to the roof, bowed outwards"""
        E = side(np.full(nv + 1, fi), v)
        s_ = 1 if fi == 0 else -1
        return np.stack(
            [
                np.stack(
                    [
                        e * (x, 1, 1) + (0, (0.055 * vv - dip * (1 - vv)) * (1 - x * x) ** 0.9, s_ * bow * (1 - x * x) * (1 - 0.55 * vv))
                        for x in xs
                    ]
                )
                for e, vv in zip(E, v)
            ]
        )

    for fi, bow, dip in ((0.0, 0.16, -0.012), (1.0, 0.10, -0.012)):
        G = pane(fi, bow, dip)
        one(*grid(G), None)
        n = np.cross(np.gradient(G, axis=0), np.gradient(G, axis=1))
        n /= np.linalg.norm(n, axis=2, keepdims=True)
        n *= np.sign((n[..., 2] * (1 if fi == 0 else -1)).sum())
        K = G + n * 0.006
        if lv < 2:  # the glass a little inside the frame
            m = np.meshgrid(np.linspace(0.06, 0.93, nv + 1) * nv, np.linspace(0.055, 0.945, nx + 1) * nx, indexing="ij")
            i, j = (np.clip(np.floor(a).astype(int), 0, b - 1) for a, b in zip(m, (nv, nx)))
            p, r = m[0] - i, m[1] - j
            K = (
                K[i, j] * ((1 - p) * (1 - r))[..., None]
                + K[i + 1, j] * (p * (1 - r))[..., None]
                + K[i, j + 1] * ((1 - p) * r)[..., None]
                + K[i + 1, j + 1] * (p * r)[..., None]
            )
        one(*grid(K), GLS)
    for i, (f0, f1) in enumerate(
        q["win"] if lv < 2 else ((q["win"][0][0], q["win"][-1][1]),)
    ):  # side windows; the last one runs out to a point at the rear pillar
        m = (6, 2, 1)[lv]
        F_, V_ = np.meshgrid(np.linspace(0, 1, m + 1), np.linspace(0.07, 0.90, (4, 2, 1)[lv] + 1), indexing="ij")
        a = F_ * (f1 - f0) + f0
        a = np.where(i == 0, a + (1 - F_) * 0.010 * V_, a)
        G = side(a, V_)
        G = G + (0.007, 0.002, 0)
        both(*grid(G), GLS)
    if lv == 0:
        fr = np.linspace(q["win"][0][0] - 0.02, q["win"][-1][1] + 0.02, 13)
        G = np.stack([side(fr, 0.035), side(fr, 0.075)], 1) + (0.010, 0, 0)
        both(*grid(G), CHR if k in ("sedan", "suv", "van") else BLK)  # the strip under the windows
        G = np.stack(
            [side(np.array([f1, f2]), t) + (0.006, 0, 0) for (_, f1), (f2, _) in zip(q["win"], q["win"][1:]) for t in (0.05, 0.92)]
        )
        [both(*grid(G[2 * i : 2 * i + 2].transpose(1, 0, 2)), BLK) for i in range(len(q["win"]) - 1)]  # black pillars between them

    def patch(u0, u1, v0, v1, c, nu_=4, nv_=3, off=0.006):
        U, V = np.meshgrid(np.linspace(u0, u1, nu_ + 1), np.linspace(v0, v1, nv_ + 1), indexing="ij")
        G = S.at(U.ravel(), V.ravel()).reshape(*U.shape, 3)
        n = np.cross(np.gradient(G, axis=0), np.gradient(G, axis=1))
        n /= np.linalg.norm(n, axis=2, keepdims=True) + 1e-9
        n *= np.sign((n * (G - np.array([0, 0.45, np.clip(G[..., 2].mean(), -S.h2 * 0.7, S.h2 * 0.7)]))).sum())
        both(*grid(G + n * off), c)

    zf, zr_ = S.ring(np.array([1.0]))[0], S.ring(np.array([-1.0]))[0]
    if lv < 2:
        patch(0.915, 0.998, 4.25, 5.75, LAMP, 4 if lv == 0 else 1, 2 if lv == 0 else 1, 0.010)
        patch(-0.998, -0.925, 4.2, 5.8, RED, 3 if lv == 0 else 1, 2 if lv == 0 else 1, 0.010)

    def face(z, x0, x1, y0, y1, c, d=0.006):
        s_ = np.sign(z)
        V = np.array([(x0, y0, z + s_ * d), (x1, y0, z + s_ * d), (x1, y1, z + s_ * d), (x0, y1, z + s_ * d)])
        one(V, np.array([(0, 1, 2), (0, 2, 3)]), c)

    h2 = S.h2
    yt, yb = zf[6][1], zf[0][1]
    face(h2, -0.36, 0.36, yb + 0.55 * (yt - yb), yb + 0.92 * (yt - yb), BLK)
    yr, y0r = zr_[6][1], zr_[0][1]
    if lv < 2:
        face(h2, -0.50, 0.50, yb + 0.06, yb + 0.36 * (yt - yb), BLK)
        face(h2, -0.22, 0.22, yb + 0.38 * (yt - yb), yb + 0.38 * (yt - yb) + 0.135, PLT, 0.012)
        face(-h2, -0.22, 0.22, y0r + 0.42 * (yr - y0r), y0r + 0.42 * (yr - y0r) + 0.135, PLT, 0.010)
        face(-h2, -0.56, 0.56, y0r + 0.02, y0r + 0.24 * (yr - y0r), BLK)
        xe = zr_[4][0]
        [face(-h2, *sorted((s_ * xe * 0.97, s_ * xe * 0.60)), y0r + 0.66 * (yr - y0r), y0r + 0.92 * (yr - y0r), RED) for s_ in (-1, 1)]
        xe = zf[4][0]
        [face(h2, *sorted((s_ * xe * 0.98, s_ * xe * 0.66)), yb + 0.70 * (yt - yb), yb + 0.95 * (yt - yb), LAMP) for s_ in (-1, 1)]
    if lv == 0:
        for u_ in np.array([0.36, -0.055, -0.44]) if k != "van" else np.array([0.56, 0.12, -0.34]):
            patch(u_ - 0.0016, u_ + 0.0016, 1.2, 5.9, BLK, 1, 5, 0.003)  # door gaps
        patch(-0.60 if k != "van" else -0.62, 0.60 if k != "van" else 0.63, 0.0, 1.0, DRK, 6, 1, 0.004)  # the dark sill
        for u_ in (0.05, -0.33) if k != "van" else (0.20, -0.02):
            G = S.at(np.array([u_, u_ + 0.062]), 4.9)
            V = np.vstack([G + (0.016, -0.012, 0), G + (0.016, 0.014, 0)])[[0, 1, 3, 2]]
            both(V, np.array([(0, 1, 2), (0, 2, 3)]), CHR)  # handles
    if lv < 2:  # mirrors
        m = side(0.075, 0.06)
        a, b = m + (-0.02, 0.00, 0.00), m + (0.17, 0.125, 0.11)
        V = np.array([(x, y, z) for x in (a[0], b[0]) for y in (a[1], b[1]) for z in (a[2], b[2])])
        V[4:] += (0, 0.01, -0.03)
        F = np.array(
            [
                (0, 1, 3),
                (0, 3, 2),
                (4, 6, 7),
                (4, 7, 5),
                (0, 4, 5),
                (0, 5, 1),
                (2, 3, 7),
                (2, 7, 6),
                (0, 2, 6),
                (0, 6, 4),
                (1, 5, 7),
                (1, 7, 3),
            ]
        )
        both(V, F, None, V.mean(0))
    # ---- wheels: dark arch, tyre, rim with its spokes
    r, n = q["r"], (18, 10, 6)[lv]
    an = np.linspace(0, 2 * np.pi, n, endpoint=False)
    for ax in q["ax"]:
        z = ax * S.h2
        xw = float(S.ring(np.array([ax]))[0, 3, 0])
        D = lambda x, rr, a=an: np.stack([0 * a + x, r + rr * np.cos(a), z + rr * np.sin(a)], 1)
        fan = np.array([(0, i, i + 1) for i in range(1, n - 1)])
        if lv < 2:
            A = D(xw + 0.004, r * 1.13)
            A[:, 1] = np.maximum(A[:, 1], 0.17)
            both(A, fan, BLK, (0, r, z))
        x1, x0 = xw + 0.012, xw - 0.20
        V = np.vstack([D(x0, r), D(x1 - 0.02, r), D(x1, r * 0.93)])
        F = np.array(
            [
                t
                for j in (0, 1)
                for i in range(n)
                for t in (
                    (j * n + i, j * n + (i + 1) % n, (j + 1) * n + (i + 1) % n),
                    (j * n + i, (j + 1) * n + (i + 1) % n, (j + 1) * n + i),
                )
            ]
        )
        both(V, F, BLK, (xw - 0.1, r, z))
        both(D(x1, r * 0.93), fan, BLK, (0, r, z))
        if lv < 2:
            both(D(x1 + 0.003, r * 0.70), fan, RIM if lv else DRK, (0, r, z))
        if lv == 0:
            for i in range(5):
                a = 2 * np.pi * i / 5
                p, t = np.array([np.cos(a), np.sin(a)]), np.array([-np.sin(a), np.cos(a)])
                Q = [p * 0.10 * r - t * 0.10 * r, p * 0.68 * r - t * 0.16 * r, p * 0.68 * r + t * 0.16 * r, p * 0.10 * r + t * 0.10 * r]
                both(np.array([(x1 + 0.007, r + y, z + zz) for y, zz in Q]), np.array([(0, 1, 2), (0, 2, 3)]), RIM, (0, r, z))
            R_ = np.stack([D(x1 + 0.006, r * 0.62), D(x1 + 0.006, r * 0.72)], 1)
            R_ = np.vstack([R_, R_[:1]])
            both(*grid(R_), RIM, (0, r, z))
            both(D(x1 + 0.009, r * 0.13), fan, CHR, (0, r, z))
    return body, rest
