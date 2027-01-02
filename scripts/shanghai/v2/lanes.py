"""How worn the road is, across it and along the lap (read off the 2024 track walk): where the cars run the asphalt is paler, the stones
are bare; the strips beside the white lines, where nobody drives, are darker and smooth; a dark band on the line itself where cars brake and turn (the
game lays its own rubber line over it); soft streaks along the road, metres wide and a hundred metres long. All of it follows the lap: no noise, no patches.
The drawn road's triangles are cut along the steps of this pattern (split), so its vertex colours can show it. Physics keeps the plain road."""

import numpy as np
from scipy.ndimage import gaussian_filter, gaussian_filter1d, map_coordinates

STEPS = (-4.2, -2.6, -1.5, -0.7, 0.7, 1.5, 2.6, 4.2)  # metres beside the cars' line where the pattern bends: the road is cut there
WORN = ((0.0, 0.7, 1.5, 2.6, 4.2, 5.8, 7.0), (0.97, 0.97, 1.02, 1.05, 1.01, 0.90, 0.84))  # tone against the distance from the cars' line
EVEN = 1.0  # keeps the road's mean tone as measured in the film
EDGE_W, EDGE_DARK = 1.5, 0.86  # the strip beside the white line
# the asphalt of the start straight, T5 and T7 is darker, that from T11 to T16 is bleached paler: read off some seventy helicopter shots of 2024, ours beside them; metres along the lap -> what the eye sees
LAP = (
    (0, 0.92),
    (300, 0.92),
    (430, 1.04),
    (540, 1.04),
    (640, 0.97),
    (760, 1.0),
    (900, 1.08),
    (1040, 1.07),
    (1200, 0.92),
    (1320, 0.88),
    (1430, 0.88),
    (1520, 0.95),
    (1620, 1.01),
    (1740, 0.95),
    (1900, 0.95),
    (2200, 1.0),
    (2350, 1.02),
    (2460, 0.98),
    (2720, 0.97),
    (2850, 1.0),
    (2960, 1.05),
    (3050, 1.10),
    (3130, 1.16),
    (3230, 1.18),
    (3330, 1.23),
    (3450, 1.23),
    (3700, 1.21),
    (4000, 1.18),
    (4500, 1.16),
    (4700, 1.14),
    (4900, 1.15),
    (5080, 1.16),
    (5180, 1.09),
    (5300, 0.96),
    (5400, 0.92),
)


def lap_tone(s, L=5449.0):
    from scipy.interpolate import PchipInterpolator

    k = np.array(LAP, float)
    x = np.r_[k[-4:, 0] - L, k[:, 0], k[:4, 0] + L]
    return PchipInterpolator(x, np.r_[k[-4:, 1], k[:, 1], k[:4, 1]])(np.asarray(s, float) % L)


def race(line, step=2.0):
    """line: the cars' line, closed (n, 2), true metres -> per metre along it: how hard the tyres work there, 0..1 (braking and turning)"""
    P = np.asarray(line, float)
    P = P[np.r_[True, np.linalg.norm(np.diff(P, axis=0), axis=1) > 0.05]]
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.r_[P, P[:1]], axis=0), axis=1))]
    n = int(s[-1] // step)
    q = np.arange(n) * s[-1] / n
    h = s[-1] / n
    C = np.stack([np.interp(q, s, np.r_[P[:, i], P[0, i]]) for i in (0, 1)], 1)
    C = gaussian_filter1d(C, 6 / h, axis=0, mode="wrap")
    t = np.gradient(np.r_[C[-2:], C, C[:2]], axis=0)[2:-2]
    a = np.unwrap(np.arctan2(t[:, 1], t[:, 0]))
    k = np.abs(gaussian_filter1d(np.gradient(a) / h, 8 / h))
    v = np.minimum(np.sqrt(28.0 / np.maximum(k, 1e-4)), 88.0)
    for _ in range(2):
        for i in range(2 * n - 1, -1, -1):
            v[i % n] = min(v[i % n], np.sqrt(v[(i + 1) % n] ** 2 + 2 * 38.0 * h))
        for i in range(2 * n):
            v[i % n] = min(v[i % n], np.sqrt(v[(i - 1) % n] ** 2 + 2 * 11.0 * h))
    dv = np.gradient(np.r_[v[-1:], v, v[:1]])[1:-1] / h * v
    w = np.maximum(np.clip(-dv / 26, 0, 1), np.clip(v * v * k / 26, 0, 1) ** 2)
    return C, np.clip(gaussian_filter1d(w, 22 / h, mode="wrap") * 1.15, 0, 1)


class Lanes:
    def __init__(s, line, sl, L, seed=61):
        """line: the cars' line; sl(P) -> s along the lap, metres to the side of the centre line; L = the lap's length"""
        s.sl, s.L = sl, L
        C, w = race(line)
        q, lat = sl(C)
        o = np.argsort(q)
        q, lat, w = q[o], lat[o], w[o]
        s.q = np.r_[q - L, q, q + L]
        s.lat = np.tile(lat, 3)
        s.w = np.tile(w, 3)
        r = np.random.default_rng(seed)
        n = int(L // 8)
        a = gaussian_filter(r.standard_normal((96, n)), (1.7, 7.0), mode=("nearest", "wrap"))
        a -= gaussian_filter1d(a, 14, axis=0)
        s.n = a / a.std()  # rows 0.35 m apart, columns 8 m

    def at(s, P):
        """-> metres beside the cars' line, tone"""
        q, lat = s.sl(P)
        x = lat - np.interp(q, s.q, s.lat)
        w = np.interp(q, s.q, s.w)
        a = np.abs(x)
        m = np.interp(a, *WORN)
        m *= 1 - w * np.interp(a, (0.0, 0.7, 1.5, 2.6), (0.17, 0.17, 0.07, 0.0))
        m *= 1 + 0.040 * np.clip(
            map_coordinates(s.n, [np.clip(lat / 0.35 + 48, 0, 95), (q % s.L) / s.L * s.n.shape[1]], order=1, mode="grid-wrap"), -1.8, 1.8
        )
        return x, m, lat


def split(V, F, x, steps, eps=0.10):
    """cut the triangles where the vertex field x passes each step; new points on the edges only, so the surface stays as it is -> V, F"""
    V = np.asarray(V, float)
    F = np.asarray(F).copy()
    x = np.asarray(x, float).copy()
    e = np.sort(np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]), 1)
    u, n = np.unique(e, axis=0, return_counts=True)
    B0 = u[n == 1]
    for c in steps:
        d = x - c
        d[np.abs(d) < eps] = 0.0
        for _ in range(
            8
        ):  # an edge on the road's rim keeps its two points (the ground beside it has the same two): its nearer end counts as on the step
            bad = B0[(d[B0[:, 0]] * d[B0[:, 1]] < 0) & (np.abs(x[B0[:, 0]] - x[B0[:, 1]]) < 30)]
            if not len(bad):
                break
            d[np.where(np.abs(d[bad[:, 0]]) < np.abs(d[bad[:, 1]]), bad[:, 0], bad[:, 1])] = 0.0
        sg = np.sign(d).astype(int)
        S = sg[F]
        mix = (S.min(1) < 0) & (S.max(1) > 0) & (np.ptp(x[F], axis=1) < 30)
        if not mix.any():
            continue
        T = F[mix]
        S = S[mix]
        E = np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), 1)
        cr = sg[E[:, 0]] * sg[E[:, 1]] < 0
        key = E[:, 0].astype(np.int64) * len(V) + E[:, 1]
        U, i = np.unique(key[cr], return_inverse=True)
        a, b = U // len(V), U % len(V)
        f = (d[a] / (d[a] - d[b]))[:, None]
        new = np.full(len(key), -1)
        new[cr] = len(V) + i.reshape(-1)
        V = np.r_[V, V[a] * (1 - f) + V[b] * f]
        x = np.r_[x, np.full(len(U), c)]
        m = len(T)
        N = np.stack([new[:m], new[m : 2 * m], new[2 * m :]], 1)
        out = []  # N[:, k] = the new point on edge k -> k+1
        two = (N >= 0).sum(1) == 2
        for k in range(3):  # corner k alone on its side: a triangle and a quad
            j = two & (N[:, k] >= 0) & (N[:, (k + 2) % 3] >= 0)
            A, B, C_ = T[j, k], T[j, (k + 1) % 3], T[j, (k + 2) % 3]
            p, q = N[j, k], N[j, (k + 2) % 3]
            out += [np.c_[A, p, q], np.c_[p, B, C_], np.c_[p, C_, q]]
            j = ~two & (N[:, k] >= 0)
            A, B, C_ = T[j, k], T[j, (k + 1) % 3], T[j, (k + 2) % 3]
            p = N[j, k]
            out += [np.c_[A, p, C_], np.c_[p, B, C_]]  # one corner on the step itself
        F = np.r_[F[~mix], np.concatenate(out).astype(F.dtype)]
    return V, F, x
