"""The banks beside both covered stands at Turns 11 to 13 (sprint 2024 from the air, laps 1 and 11; satellite picture): carpet over a raised lawn that ends in a curved concrete retaining wall with a
level top, a pale wall that closes the low yard behind it against the grass hill, a see-through green cloth on thin posts along the top and round the corner, and the same cloth low along the feet of
both stands. True metres; heights over the straight."""

import numpy as np
from PIL import Image

WALL = np.array(
    [(-61.0, 533.5), (-49.0, 532.0), (-40.0, 531.3), (-32.0, 531.3), (-25.0, 531.8), (-17.0, 533.0), (-10.0, 533.8), (-7.0, 534.2)]
)
TOP = np.array([4.45, 4.5, 4.6, 4.6, 4.55, 4.55, 4.5, 4.35])
WALLN = np.array(
    [(-122.0, 736.4), (-117.0, 742.6), (-111.6, 748.6), (-105.4, 756.0), (-100.4, 762.4), (-96.4, 768.4)]
)  # the same at the other stand's far end, its top a hand over the lawn behind it
BACK, TH = 2.4, 0.34  # from the wall to the bank's crest (mounds.json), the wall's thickness
CLOSE = np.array([(-6.75, 534.35), (-7.6, 527.5), (-8.4, 521.0), (-9.7, 513.0), (-11.3, 504.4)])
CLOSEN = np.array([(-96.3, 768.6), (-102.6, 776.2), (-111.6, 787.4)])
MID = (-40.0, 650.0)
RUN2 = [
    (-6.0, 536.2),
    (-4.4, 536.0),
    (-2.4, 532.5),
    (-1.2, 527.0),
    (-0.6, 520.0),
    (0.4, 513.0),
    (2.0, 506.5),
    (1.6, 500.5),
    (-0.2, 494.5),
    (-3.5, 490.2),
    (-9.0, 488.0),
    (-15.0, 487.4),
]  # the cloth on the hill's side


def _fine(P, st):
    P = np.asarray(P, float)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P[:, :2], axis=0), axis=1))]
    n = max(2, int(round(u[-1] / st)) + 1)
    t = np.linspace(0, u[-1], n)
    return np.stack([np.interp(t, u, P[:, k]) for k in range(P.shape[1])], 1)


def _round(P, st, k=2.0):
    from scipy.ndimage import gaussian_filter1d

    Q = _fine(P, st)
    return np.r_[Q[:1], gaussian_filter1d(Q, k, axis=0, mode="nearest")[1:-1], Q[-1:]]


def _normals(P):
    t = np.gradient(P[:, :2], axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    return np.c_[-t[:, 1], t[:, 0]]


def cloth(m, P, z0, h, every=3.0, key="b12net"):
    """see-through cloth on thin steel posts: P (n,2) in the building's axes every 1.5 m, its foot z0 (n,); the top edge sags a hand's width between two posts"""
    P = np.asarray(P, float)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    top = z0 + h - 0.09 * np.abs(np.sin(np.pi * u / every))
    n = _normals(P)
    for i in range(len(P) - 1):
        a, b = u[i] / every, u[i + 1] / every
        m._quad(
            key,
            (*P[i], z0[i] + 0.02),
            (*P[i + 1], z0[i + 1] + 0.02),
            (*P[i + 1], top[i + 1]),
            (*P[i], top[i]),
            [(a, 1), (b, 1), (b, 0), (a, 0)],
        )
    for q in np.arange(0, u[-1] + 0.01, every):
        i = int(np.argmin(np.abs(u - q)))
        c = P[i] + n[i] * 0.05
        m.prism(
            "bsteel",
            [c + (x, y) for x, y in ((-0.03, -0.03), (0.03, -0.03), (0.03, 0.03), (-0.03, 0.03))],
            z0[i] - 0.4,
            z0[i] + h + 0.06,
            bottom=False,
        )


def _wall(m, A, B, z0, z1, key, tile=6.0, cope=0.10, over=0.06):
    """a wall between two lines A and B (building axes), foot z0, top z1, closed all round, with a pale coping that stands out a little on both sides"""

    def face(k_, a, b, c, d, o, t=tile):
        f = np.cross(np.subtract(b, a), np.subtract(d, a)) @ np.asarray(o, float) >= 0
        m._quad(k_, *((a, b, c, d) if f else (b, a, d, c)), tile=t)

    w = np.linalg.norm(B - A, axis=1, keepdims=True)
    n = (B - A) / w
    A2, B2 = A - n * over, B + n * over
    for i in range(len(A) - 1):
        j = i + 1
        o = (*n[i], 0.0)
        r = tuple(-v for v in o)
        face(key, (*A[i], z0[i]), (*A[j], z0[j]), (*A[j], z1[j]), (*A[i], z1[i]), r)
        face(key, (*B[i], z0[i]), (*B[j], z0[j]), (*B[j], z1[j]), (*B[i], z1[i]), o)
        t = z1 + cope
        face("bhcop", (*A2[i], t[i]), (*A2[j], t[j]), (*B2[j], t[j]), (*B2[i], t[i]), (0, 0, 1))
        face("bhcop", (*A2[i], z1[i] - 0.05), (*A2[j], z1[j] - 0.05), (*A2[j], t[j]), (*A2[i], t[i]), r)
        face("bhcop", (*B2[i], z1[i] - 0.05), (*B2[j], z1[j] - 0.05), (*B2[j], t[j]), (*B2[i], t[i]), o)
        for P, Q in ((A2, A), (B2, B)):
            face("bhcop", (*P[i], z1[i] - 0.05), (*P[j], z1[j] - 0.05), (*Q[j], z1[j] - 0.05), (*Q[i], z1[i] - 0.05), (0, 0, -1))
    for e, k in ((0, 1), (-1, -2)):
        o = (*(A[e] - A[k]), 0.0)
        face(key, (*A[e], z0[e]), (*B[e], z0[e]), (*B[e], z1[e]), (*A[e], z1[e]), o)
        face("bhcop", (*A2[e], z1[e] - 0.05), (*B2[e], z1[e] - 0.05), (*B2[e], z1[e] + cope), (*A2[e], z1[e] + cope), o)


def _bank(m, g, local, W, zt, n):
    """the retaining wall W (n,2) with its top zt, and the carpet behind it up to where the ground itself carries on; n: unit vectors towards the high side"""
    A, B = local(W), local(W + n * TH)
    z0 = np.minimum(np.minimum(g(local(W - n * 0.8)), g(local(W - n * 2.0))), g(A)) - 0.7
    _wall(m, A, B, z0, zt - 0.10, "bconc")
    r = [TH, 0.9, 1.6, BACK, BACK + 0.7]
    hi = np.maximum(g(local(W + n * (BACK + 0.2))), g(local(W + n * (BACK + 0.7)))) + 0.03
    R = [local(W + n * q) for q in r]
    k0 = zt - 0.06
    Z = [k0 + (hi - k0) * (q - TH) / (BACK - TH) for q in r[:-1]] + [g(local(W + n * r[-1])) - 0.12]
    for a, b, za, zb in zip(R[:-1], R[1:], Z[:-1], Z[1:]):
        for i in range(len(W) - 1):
            q = ((*a[i], za[i]), (*a[i + 1], za[i + 1]), (*b[i + 1], zb[i + 1]), (*b[i], zb[i]))
            m._quad(
                "bturf12", *(q if np.cross(np.subtract(q[1], q[0]), np.subtract(q[3], q[0]))[2] > 0 else (q[1], q[0], q[3], q[2])), tile=4.0
            )
    for e, k in ((0, 1), (-1, -2)):  # both ends of the raised carpet, closed down to the ground
        for a, b, za, zb in zip(R[:-1], R[1:], Z[:-1], Z[1:]):
            lo = lambda p, z: min(float(g(p[None])[0]), z) - 0.3
            q = ((*a[e], lo(a[e], za[e])), (*b[e], lo(b[e], zb[e])), (*b[e], zb[e]), (*a[e], za[e]))
            o = (*(a[e] - a[k]), 0.0)
            m._quad(
                "bturf12",
                *(q if np.cross(np.subtract(q[1], q[0]), np.subtract(q[3], q[0])) @ np.asarray(o) > 0 else (q[1], q[0], q[3], q[2])),
                tile=4.0,
            )
    return hi


def build(m, ground, local, base, fronts):
    g = lambda P: np.array([float(ground(*p)) for p in np.atleast_2d(P)])
    up = lambda P: (lambda n: n * np.sign((n * (np.array(MID) - P[:, :2])).sum(1).mean()))(
        _normals(P)
    )  # towards the corner = the high side
    W = _fine(np.c_[WALL, TOP], 1.5)
    n = up(W)
    hi = _bank(m, g, local, W[:, :2], W[:, 2] - base, n)
    N = _round(WALLN, 1.5)
    nn = up(N)
    zn = g(local(N + nn * (BACK + 0.6))) + 0.30
    zn = np.convolve(np.r_[[zn[0]] * 3, zn, [zn[-1]] * 3], np.ones(7) / 7, "valid")
    hn = _bank(m, g, local, N, zn, nn)
    for C, zc in (
        (_round(CLOSE, 1.5), 4.75 - base),
        (_round(CLOSEN, 1.5), float(zn[-1]) + 0.12),
    ):  # the pale wall that closes the low yard: level top, its foot goes down with the ground on either side
        k = up(C)
        A, B = local(C), local(C + k * 0.35)
        z0 = np.minimum(np.minimum(g(local(C - k * 0.8)), g(A)), np.minimum(g(B), g(local(C + k * 1.2)))) - 0.6
        _wall(m, A, B, z0, np.full(len(C), zc - 0.10), "b12pale", 5.0)
    # the cloths: along both walls' tops, down round the hill beside the first yard, and before the feet of both stands
    F = W[:, :2] + n * 2.1
    e = len(F) - 3
    R = _round(np.r_[F[:e], RUN2], 1.5, 1.2)
    L = local(R)
    cloth(m, L, g(L) + np.interp(np.arange(len(R)), [0, e - 1, e + 2], [0.05, 0.05, 0.0]), 2.05)
    R = local(_round(np.r_[N + nn * 2.1, [(-100.6, 776.6), (-109.6, 788.2)]], 1.5, 1.2))
    cloth(m, R, g(R) + 0.03, 2.05)
    for b, side in fronts:  # b: the covered stand's axis; the cloth stands 1.9 m before its front wall
        L = np.arange(1.0, b.L[-1] - 1.0, 1.5)
        P = np.array([b.xy(float(x), -1.9)[0] for x in L])
        cloth(m, P, g(P), 1.9)


def tex_veil(n=64):
    """green shade cloth, 3 m between two posts and 2 m high: you see the ground through it; folds hang from the top wire, a hem along both edges, a seam at each post"""
    r = np.random.default_rng(12)
    x = np.arange(n * 2) / (n * 2.0)
    f = 0.5 + 0.5 * np.sin(2 * np.pi * (4 * x + 0.3 * np.sin(2 * np.pi * x)))
    a = np.zeros((n, n * 2, 4), np.uint8)
    a[..., :3] = np.clip(np.array((74, 150, 101))[None, None] * (0.88 + 0.20 * f)[None, :, None], 0, 255)
    a[..., 3] = np.clip(140 + 30 * f[None] + r.normal(0, 6, (n, 1)), 0, 255)
    a[:3, :, 3] = 228
    a[-3:, :, 3] = 214
    a[:, :2, 3] = 214
    return Image.fromarray(a, "RGBA")


def materials(w, tx, png):
    return {
        "b12net": w.material("Bld_Green_Cloth", (1, 1, 1), 0.92, tex=tx(png(tex_veil())), alpha="BLEND", double=True),
        "bturf12": w.material("Bld_Green_Mat", (0.086, 0.232, 0.058), 0.95, double=True),
        "b12pale": w.material("Bld_Pale_Wall", (0.62, 0.61, 0.585), 0.85),
    }
