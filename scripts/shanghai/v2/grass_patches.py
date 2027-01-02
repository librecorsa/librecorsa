"""Patches in the banks' grass (from the 2024 sprint and race helicopter shots): rank dark clumps, dry straw, the pale lines a mower leaves, fresh shoots. Each is one see-through picture
laid on the drawn ground's own triangles, so it can neither float nor dip. Only drawn. Every patch: (kind, middle in true metres, length, width, direction in degrees, colour, strength)."""

import io
import numpy as np, shapely
from scipy.ndimage import gaussian_filter as gf, gaussian_filter1d as g1

W, H = 256, 192
CELLS = {"rank0": (0, 0), "rank1": (1, 0), "dry0": (2, 0), "dry1": (0, 1), "rank2": (1, 1), "mow": (2, 1)}
INK = {
    "rank": (0.050, 0.068, 0.0135),
    "straw": (0.170, 0.128, 0.056),
    "fresh": (0.100, 0.150, 0.026),
    "pale": (0.125, 0.120, 0.046),
    "earth": (0.085, 0.060, 0.032),
}
_s = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))


def _noise(seed, *sizes):
    r = np.random.default_rng(seed)
    o = 0
    for sx, sy, k in sizes:
        a = gf(r.normal(size=(H + 80, W + 80)), (sy, sx))[40:-40, 40:-40]
        o = o + k * (a - a.mean()) / a.std()
    return o


def picture(raw=False):
    from PIL import Image

    v, u = np.mgrid[0:H, 0:W]
    u, v = (u + 0.5) / W * 2 - 1, (v + 0.5) / H * 2 - 1
    rim = _s(1 - np.abs(u), 0.03, 0.16) * _s(1 - np.abs(v), 0.03, 0.18)
    A = np.zeros((H * 2, W * 3))
    for k, (cx, cy) in CELLS.items():
        i = list(CELLS).index(k)
        if k == "mow":
            m = 0.10 * g1(np.random.default_rng(90).normal(size=W), 40) * 11
            a = np.exp(-(((v - m[None]) / 0.34) ** 4)) * _s(_noise(91, (46, 12, 0.7), (7, 4, 0.55), (1.6, 1.2, 0.45)), -1.0, 1.4)
        else:
            r = np.hypot(u, v * 1.02)
            q = (
                1.05
                - 1.35 * r**1.7
                + (0.30 * _noise(60 + i, (24, 18, 1.0)) + 0.20 * _noise(70 + i, (8, 6.5, 1.0)) + 0.13 * _noise(80 + i, (2.6, 2.2, 1.0)))
            )
            a = (
                _s(q, -0.06, 0.86) * np.clip(0.80 + 0.20 * _noise(100 + i, (1.1, 1.0, 1.0)), 0, 1)
                if k.startswith("rank")
                else _s(q + 0.22 * _noise(110 + i, (9, 2.4, 1.0)) - 0.16, 0.0, 0.95)
                * np.clip(0.74 + 0.26 * _noise(120 + i, (1.6, 0.9, 1.0)), 0, 1)
            )
        A[cy * H : cy * H + H, cx * W : cx * W + W] = np.clip(a, 0, 1) * rim
    if raw:
        return A
    a = (np.round(A * 15) * 17).astype(np.uint8)
    b = io.BytesIO()
    Image.fromarray(np.dstack([np.full(a.shape, 255, np.uint8)] * 3 + [a]), "RGBA").save(b, "PNG")
    return b.getvalue()


def drape(patches, G, lift=0.008):
    """V (true x, y, height), UV, RGBA (linear), F: every patch cut out of the ground's own triangles G (fringe.Ground)"""
    V, T, C, F, n = [], [], [], [], 0
    R = np.random.default_rng(7)
    for i, (kind, c, l, w, deg, ink, k) in enumerate(patches):
        h = np.radians(deg)
        e, f = np.array([np.cos(h), np.sin(h)]), np.array([-np.sin(h), np.cos(h)])
        c = np.asarray(c, float)
        box = shapely.Polygon([c + a * l / 2 * e + b * w / 2 * f for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
        ids = G.tree.query(box, predicate="intersects")
        cx, cy = CELLS[kind]
        su, sv = R.choice([-1, 1], 2)
        if not len(ids):
            continue
        cut = shapely.intersection(G.tree.geometries[ids], box)
        for t, q in zip(ids, cut):
            if q.geom_type != "Polygon" or q.area < 0.02:
                continue
            P = shapely.get_coordinates(q.exterior)[:-1]
            P = P if q.exterior.is_ccw else P[::-1]
            A, B, D = G.P[t]
            z = G.T[t][:, 1]
            m = np.array([B - A, D - A]).T
            if abs(np.linalg.det(m)) < 1e-6:
                continue
            g = np.linalg.solve(m, (P - A).T)
            y = z[0] + g[0] * (z[1] - z[0]) + g[1] * (z[2] - z[0]) + lift + 0.0015 * (i % 5)
            a, b = (P - c) @ e / (l / 2) * su, (P - c) @ f / (w / 2) * sv
            V.append(np.c_[P, y])
            T.append(np.c_[(cx + 0.5 + a * 0.492) / 3, (cy + 0.5 + b * 0.49) / 2])
            C.append(np.tile((*INK[ink], k), (len(P), 1)))
            F.append(np.c_[np.zeros(len(P) - 2, int), np.arange(1, len(P) - 1), np.arange(2, len(P))] + n)
            n += len(P)
    V, T, C, F = (np.concatenate(q) for q in (V, T, C, F))
    _, i, j = np.unique(np.round(np.c_[V, T], 4), axis=0, return_index=True, return_inverse=True)
    F = j.ravel()[F]
    a, b, c = (V[i][F[:, k], :2] for k in range(3))
    ok = np.abs((b - a)[:, 0] * (c - a)[:, 1] - (b - a)[:, 1] * (c - a)[:, 0]) > 2e-4
    return V[i], T[i], C[i], F[ok]  # corners two pieces share are one


def along(P, rnd, lo, hi, every, kinds, long, wide, ink, k, keep=1.0, span=(0.0, 1e9), tilt=14.0):
    """patches strewn along a line P: lo .. hi metres to its left, one about every so many metres; long, wide = (from, to)"""
    P = np.asarray(P, float)
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(P, axis=0).T))]
    x = max(0.0, span[0]) + rnd.uniform(0, every)
    o = []
    while x < min(s[-1], span[1]):
        if rnd.random() < keep:
            q, d = (
                np.array([np.interp(x, s, P[:, j]) for j in (0, 1)]),
                np.array([np.interp(min(x + 3, s[-1]), s, P[:, j]) - np.interp(max(x - 3, 0), s, P[:, j]) for j in (0, 1)]),
            )
            d /= np.linalg.norm(d)
            n = np.array([-d[1], d[0]])
            o.append(
                (
                    str(rnd.choice(kinds)),
                    q + n * rnd.uniform(lo, hi),
                    rnd.uniform(*long),
                    rnd.uniform(*wide),
                    np.degrees(np.arctan2(d[1], d[0])) + rnd.uniform(-tilt, tilt),
                    ink,
                    k * rnd.uniform(0.7, 1.1),
                )
            )
        x += every * rnd.uniform(0.55, 1.45)
    return o


def foot_t6(L, side):
    """the bank outside T6 and on to T7, L = the outer edge of the road at its foot (sprint lap 16 of 2024 from the air, frames 41-62): rank weeds along the fence, three great lush places, straw above them, the mower's lines, a fresh strip on its crest"""
    r = np.random.default_rng(29)
    L = np.asarray(L, float)
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(L, axis=0).T))]
    g = np.gradient(L, axis=0)
    g /= np.linalg.norm(g, axis=1, keepdims=True)
    n = np.c_[-g[:, 1], g[:, 0]] * side
    M = L if side > 0 else L[::-1]
    I = lambda u, A: np.array([np.interp(u, s, A[:, k]) for k in (0, 1)])
    at = lambda u, e: I(u, L) + e * I(u, n)
    deg = lambda u: np.degrees(np.arctan2(*I(u, g)[::-1]))
    o = []
    span = (500.0, 792.0) if side > 0 else (s[-1] - 792.0, s[-1] - 500.0)
    w = dict(span=span)
    o += along(M, r, 4.0, 6.4, 9.0, ("rank0", "rank1", "rank2"), (9, 20), (3.0, 5.2), "rank", 0.62, keep=0.8, tilt=6, **w)
    o += along(M, r, 7.5, 12.0, 12.0, ("dry0", "dry1"), (10, 22), (3.2, 6.0), "straw", 0.50, keep=0.85, tilt=9, **w)
    o += along(M, r, 13.0, 24.0, 15.0, ("rank0", "rank2", "dry1"), (9, 20), (5, 9), "rank", 0.40, keep=0.7, tilt=25, **w)
    o += along(M, r, 14.0, 25.0, 17.0, ("dry0", "dry1"), (10, 20), (4, 8), "straw", 0.34, keep=0.7, tilt=25, **w)
    o += [
        (k, at(u, e), l, b, deg(u) + t, ink, q)
        for k, u, e, l, b, t, ink, q in (
            ("rank1", 609, 10.5, 27, 14, -4, "rank", 0.80),
            ("rank0", 623, 18, 11, 9, 60, "rank", 0.62),
            ("rank2", 656, 16, 17, 15, 40, "rank", 0.66),
            ("rank0", 755, 15.5, 19, 7, 4, "rank", 0.62),
            ("rank2", 666, 6.4, 18, 6, 0, "rank", 0.66),
            ("dry0", 626, 7.6, 16, 5, 3, "straw", 0.60),
            ("dry1", 644, 9.4, 25, 6.4, 2, "straw", 0.62),
            ("dry0", 664, 14.6, 14, 5, 12, "straw", 0.52),
            ("dry1", 690, 8.0, 22, 6, 0, "straw", 0.58),
            ("dry0", 568, 9.0, 16, 6, -4, "straw", 0.55),
            ("rank1", 580, 6.5, 24, 7, 0, "fresh", 0.50),
            ("rank0", 627, 25, 14, 5, 5, "fresh", 0.55),
        )
    ]
    o += [
        ("mow", at(u, e), l, 1.5, deg(u) + t, "pale", 0.42)
        for u, e, l, t in (
            (628, 17, 15, 74),
            (636, 17, 17, 72),
            (647, 18, 14, 76),
            (673, 16, 15, 80),
            (700, 15, 17, 98),
            (722, 16, 16, 96),
            (741, 15, 15, 97),
        )
    ]
    o += [("dry1", at(u, 28.5 + 1.5 * np.sin(u)), 22, 5, deg(u), "straw", 0.34) for u in range(516, 700, 17)] + [
        ("mow", at(u, 26.5), 24, 5.5, deg(u), "fresh", 0.60) for u in range(702, 790, 15)
    ]
    return o


if __name__ == "__main__":
    import sys
    from PIL import Image

    a = picture(True)[..., None]
    g = np.array([108, 110, 66.0])
    Image.fromarray((g * (1 - 0.85 * a) + 0.85 * a * np.array([86, 98, 50.0])).astype(np.uint8)).resize((1536, 768)).save(sys.argv[1])
    print(len(picture()))
