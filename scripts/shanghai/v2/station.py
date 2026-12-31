"""The metro station in the middle of the round car park south of the main stand: two curved glass halls that bridge the tracks, platforms in an open cut under two long roofs, stair vaults, a sunken garden on
either side with stairs under white shells. Outlines after the map ((c) OpenStreetMap contributors), looks after photographs of March 2025 and the drone film of 2018; own work, the operator's marks left out.
Axes: x along the tracks (east), y across them (north), z over the paving round it; the circle's middle is the origin. frame.py: dip. build3d.py: hole. buildings.py: build."""

import numpy as np

C0, LEVEL, ALPHA = np.array([187.0, -556.0]), 0.30, np.radians(-4.93)
T_ = np.array([np.cos(ALPHA), np.sin(ALPHA)])
N_ = np.array([-T_[1], T_[0]])
AXIS, YN, YS = -3.70, 7.40, -14.80  # the tracks' middle, the platforms' outer edges
R_LAWN, R_FOOT, DEPTH = 62.0, 47.0, 3.0  # the garden falls from the ring path to the sunken court
R_IN, R_GL, R_RIB = 57.0, 74.0, 75.4  # hall: inner wall, outer glass, the ribs' feet
FLOOR, Z_IN, Z_OUT = 0.45, 6.80, 4.75  # hall: floor, roof at the inner and at the outer wall
Z_PL, Z_BED, X_END = -3.40, -4.55, 76.0
A0, A1, STEP = -35.0, 71.0, 5.3  # a hall's ends and the ribs' spacing, degrees; the west hall is the east one turned by 180
EXITS = (3, 6, 9, 14)  # the bays with a door
SPOKES = tuple(a + 4.93 for a in (77, 96, 115, 134, 257, 276, 295, 314))  # the stairs under the shells
ss = lambda t: np.clip(t, 0, 1) ** 2 * (3 - 2 * np.clip(t, 0, 1))
true = lambda x, y: C0 + np.multiply.outer(x, T_) + np.multiply.outer(y, N_)


def dip(P, z):
    """the ground here: level round the station, down into the garden court"""
    P = np.asarray(P, float)
    r = np.hypot(P[:, 0] - C0[0], P[:, 1] - C0[1])
    w = ss((135.0 - r) / 40.0)
    return z * (1 - w) + LEVEL * w - DEPTH * ss((R_LAWN - r) / (R_LAWN - R_FOOT))


def hole():
    """the cut the tracks and platforms lie in"""
    from shapely.geometry import Polygon

    return Polygon(
        [true(x, y) for x, y in ((-R_IN - 0.3, YS - 0.2), (R_IN + 0.3, YS - 0.2), (R_IN + 0.3, YN + 0.2), (-R_IN - 0.3, YN + 0.2))]
    )


class _S:
    def __init__(s, B, m):
        s.B, s.m, s.z0 = B, m, LEVEL - getattr(B, "BASE", 0.0)

    def W(s, P):
        P = np.asarray(P, float)
        q = P.reshape(-1, 3)
        return np.c_[s.B.local(C0 + q[:, :1] * T_ + q[:, 1:2] * N_), q[:, 2] + s.z0].reshape(P.shape)

    def grid(s, key, P, UV, look):
        """a smooth surface (m, n, 3) seen from the side `look` points to (one direction or one per point)"""
        P = np.asarray(P, float)
        du, dv = np.gradient(P, axis=0), np.gradient(P, axis=1)
        n = np.cross(du, dv)
        f = np.einsum("ijk,ijk->", n, np.broadcast_to(np.asarray(look, float), P.shape)) < 0
        s.m.grid(key, s.W(P), UV, flip=bool(f))

    def quad(s, key, a, b, c, d, look, tile=4.0, uv=None):
        P = np.array([[a, d], [b, c]], float)
        u, v = np.linalg.norm(P[1, 0] - P[0, 0]) / tile, np.linalg.norm(P[0, 1] - P[0, 0]) / tile
        s.grid(key, P, uv if uv is not None else [[(0, 0), (0, v)], [(u, 0), (u, v)]], look)

    def box(s, key, x0, x1, y0, y1, z0, z1, tile=4.0, bottom=False, topkey=None):
        q = lambda *p: s.quad(key, *p[:4], p[4], tile)
        q((x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1), (0, -1, 0))
        q((x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1), (0, 1, 0))
        q((x0, y0, z0), (x0, y1, z0), (x0, y1, z1), (x0, y0, z1), (-1, 0, 0))
        q((x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1), (1, 0, 0))
        s.quad(topkey or key, (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1), (0, 0, 1), tile)
        if bottom:
            q((x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (0, 0, -1))

    def rod(s, key, C, side, w):
        """a thin rod along the points C: three faces"""
        C = np.asarray(C, float)
        t = np.gradient(C, axis=0)
        t /= np.linalg.norm(t, axis=1, keepdims=True)
        b = np.asarray(side, float) / np.linalg.norm(side)
        n = np.cross(t, b)
        D = [b * np.cos(q) + n * np.sin(q) for q in np.radians((90, 210, 330))]
        uv = np.zeros((len(C), 2, 2))
        for i in range(3):
            s.grid(key, np.stack([C + D[i] * w * 0.6, C + D[(i + 1) % 3] * w * 0.6], 1), uv, np.stack([D[i] + D[(i + 1) % 3]] * 2, 1))

    def sweep(s, key, C, side, w, h):
        """a flat bar along the points C (k, 3): w wide along `side`, h deep away from the line's inside; four faces and two ends"""
        C = np.asarray(C, float)
        t = np.gradient(C, axis=0)
        t /= np.linalg.norm(t, axis=1, keepdims=True)
        b = np.asarray(side, float)
        b = b / np.linalg.norm(b)
        n = np.cross(t, b)
        K = [C + b * w / 2 * i + n * h / 2 * j for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        uv = np.zeros((len(C), 2, 2))
        for i, lk in ((0, -n), (1, np.broadcast_to(b, C.shape)), (2, n), (3, np.broadcast_to(-b, C.shape))):
            s.grid(key, np.stack([K[i], K[(i + 1) % 4]], 1), uv, np.stack([lk, lk], 1))
        for e, d in ((0, -t[0]), (-1, t[-1])):
            s.quad(key, K[0][e], K[1][e], K[2][e], K[3][e], d)


def _pol(r, a, z):
    r, a, z = np.broadcast_arrays(np.asarray(r, float), np.radians(a), np.asarray(z, float))
    return np.stack([r * np.cos(a), r * np.sin(a), z], -1)


def _rad(a, z=0.0):
    a = np.radians(a)
    return np.stack([np.cos(a), np.sin(a), np.full(np.shape(a), z)], -1)


def _hall(S, turn):
    """one curved hall"""
    a = np.linspace(A0, A1, round((A1 - A0) / STEP) + 1)
    n = len(a)
    at = a + turn
    fine = np.linspace(A0, A1, 2 * n - 1) + turn
    l = np.radians(fine - turn)
    band = lambda key, r0, z0, r1, z1, look, tu=4.0, tv=None, A=fine: S.grid(
        key,
        np.stack([_pol(r0, A, z0), _pol(r1, A, z1)], 1),
        np.stack(
            [np.c_[np.radians(A) * R_GL / tu, 0 * A], np.c_[np.radians(A) * R_GL / tu, 0 * A + np.hypot(r1 - r0, z1 - z0) / (tv or tu)]], 1
        ),
        np.stack([look(A)] * 2, 1),
    )
    out, inn, up = (lambda A: _rad(A)), (lambda A: -_rad(A)), (lambda A: _rad(A) * 0 + (0, 0, 1.0))
    # the plinth: dark stone round it, a pale edge over the garden; over the tracks only the slab's edge shows
    band("bbase", R_RIB + 0.7, -0.15, R_RIB + 0.7, FLOOR, out)
    band("bgarfloor", R_GL - 0.1, FLOOR, R_RIB + 0.7, FLOOR, up)
    band("bconc", R_IN, -0.35, R_IN, FLOOR, inn)
    band("bconc", R_IN, FLOOR, R_IN + 0.5, FLOOR, up)
    for a0, a1 in ((A0, -15.6), (7.9, A1)) if turn == 0 else ((A0, -7.6), (15.4, A1)):
        band("bconc", R_IN, -2.4, R_IN, -0.35, inn, A=np.linspace(a0, a1, 9) + turn)
    # glass: upright outside, leaning back over the court; under the roof a pale band
    band("bglass", R_GL, FLOOR, R_GL, Z_OUT - 0.25, out, 7.4, 2 * (Z_OUT - 0.25 - FLOOR) / 4)
    band("bglass", R_IN + 0.15, FLOOR, R_IN + 2.35, Z_IN - 0.3, lambda A: -_rad(A, 0.35), 7.4, 2.6)
    # the roof: a shallow curve from the high inner edge down to the outer one
    r = np.array([R_IN + 1.9, R_IN + 4.5, R_IN + 8, R_IN + 11.5, R_IN + 14.5, R_GL + 0.55])
    u = (r - r[0]) / (r[-1] - r[0])
    z = Z_IN + (Z_OUT - Z_IN) * u + 0.55 * np.sin(np.pi * u)
    P = np.stack([_pol(rr, fine, zz) for rr, zz in zip(r, z)], 1)
    S.grid("broof2", P, np.stack([np.c_[l * R_GL / 9, 0 * l + v] for v in r / 9], 1), (0, 0, 1))
    band("bcolumn", r[0], z[0] - 0.32, r[0], z[0], inn)
    band("bcolumn", r[-1], z[-1] - 0.28, r[-1], z[-1], out)
    band("bsoffit2", R_GL, z[-1] - 0.28, r[-1], z[-1] - 0.28, lambda A: _rad(A) * 0 - (0, 0, 1.0))
    band("bsoffit2", r[0], z[0] - 0.32, R_IN + 2.4, z[0] - 0.32, lambda A: _rad(A) * 0 - (0, 0, 1.0))
    # the ribs: from a stone foot outside in a quarter ellipse over the roof, down along the leaning glass
    t = np.radians(np.linspace(0, 82, 9))
    O = np.c_[R_RIB - 8.2 * (1 - np.cos(t)), 0.42 + 5.25 * np.sin(t)]
    I = np.c_[np.linspace(R_IN + 7.0, R_IN + 2.0, 4), [6.96, 7.2, 7.22, 6.95]]
    D = np.array([(R_IN + 1.35, 5.2), (R_IN + 0.1, 1.6), (R_IN - 0.28, 0.46)])
    prof = np.r_[O, I, D]
    for ak in at:
        tang = np.r_[-np.sin(np.radians(ak)), np.cos(np.radians(ak)), 0]
        S.sweep("bcolumn", _pol(prof[:, 0], np.full(len(prof), ak), prof[:, 1]), tang, 0.42, 0.55)
        c = _pol(R_RIB, ak, 0)
        e = _rad(ak)
        q = [c + e * i * 0.55 + tang * j * 0.42 for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        [
            S.quad(
                "bbase",
                q[i] + (0, 0, -0.2),
                q[(i + 1) % 4] + (0, 0, -0.2),
                q[(i + 1) % 4] + (0, 0, 0.62),
                q[i] + (0, 0, 0.62),
                (q[i] + q[(i + 1) % 4]) / 2 - c,
                1.0,
            )
            for i in range(4)
        ]
        S.quad("bbase", *[p + (0, 0, 0.62) for p in q], (0, 0, 1), 1.0)
    # the ends: a glass wall under the roof's curve
    for ak, sg in ((at[0], -1), (at[-1], 1)):
        lk = np.r_[-np.sin(np.radians(ak)), np.cos(np.radians(ak)), 0] * sg
        rr = np.r_[R_IN + 0.15, r[1:-1], R_GL]
        lo, hi = np.full(6, -0.2), np.r_[2.0, z[1:-1] - 0.12, z[-1] - 0.2]
        S.grid(
            "bglass",
            np.stack([_pol(rr, ak, lo), _pol(rr, ak, hi)], 1),
            np.stack([np.c_[rr / 7.4, lo / 4.2], np.c_[rr / 7.4, hi / 4.2]], 1),
            lk,
        )
        S.quad(
            "bglass",
            _pol(R_IN + 0.15, ak, 2.0),
            _pol(R_IN + 4.5, ak, 2.0),
            _pol(R_IN + 4.5, ak, z[1] - 0.12),
            _pol(R_IN + 1.95, ak, z[0] - 0.1),
            lk,
            5.0,
        )
    # the doors: three stone steps between two ribs, a dark opening under a sign board, a thin roof on four brackets
    for k in EXITS:
        a0, a1 = at[k], at[k + 1]
        mid = (a0 + a1) / 2
        hb = np.degrees(0.45 / R_GL)
        A = np.linspace(a0 + hb, a1 - hb, 3)
        B_ = lambda key, r0, z0, r1, z1, lk, A_=A, tile=2.0: S.grid(
            key,
            np.stack([_pol(r0, A_, z0), _pol(r1, A_, z1)], 1),
            np.stack(
                [
                    np.c_[np.radians(A_) * R_GL / tile, 0 * A_],
                    np.c_[np.radians(A_) * R_GL / tile, 0 * A_ + (abs(r1 - r0) + abs(z1 - z0)) / tile],
                ],
                1,
            ),
            np.stack([lk(A_)] * 2, 1),
        )
        for j in range(3):
            rr = R_RIB + 2.1 - 0.42 * j
            B_("bbase", rr, 0.15 * j - 0.05, rr, 0.15 * (j + 1), out)
            B_("bgarfloor", rr - 0.45 if j < 2 else R_GL, 0.15 * (j + 1) + 0.002, rr, 0.15 * (j + 1) + 0.002, up)
        w = np.degrees(2.75 / R_GL)
        A_ = np.linspace(mid - w, mid + w, 3)
        B_("bdark", R_GL + 0.06, FLOOR, R_GL + 0.06, FLOOR + 2.9, out, A_)
        B_("bsoffit2", R_GL + 0.08, FLOOR + 2.9, R_GL + 0.08, FLOOR + 3.75, out, A_)
        w = np.degrees(1.75 / R_GL)
        A_ = np.linspace(mid - w, mid + w, 2)
        B_("bbase", R_GL + 0.13, FLOOR + 3.1, R_GL + 0.13, FLOOR + 3.52, out, A_)
        B_("bplain", R_GL + 0.14, FLOOR + 3.24, R_GL + 0.14, FLOOR + 3.36, out, np.linspace(mid - w * 0.45, mid + w * 0.45, 2))
        A_ = np.linspace(a0 - hb, a1 + hb, 3)
        B_("bopen_rim", R_GL - 0.2, Z_OUT + 0.15, R_RIB + 1.5, Z_OUT + 0.50, up, A_, 3.0)
        B_("bopen_rim", R_GL - 0.2, Z_OUT + 0.09, R_RIB + 1.5, Z_OUT + 0.44, lambda A: _rad(A) * 0 - (0, 0, 1.0), A_, 3.0)
        B_("bopen_rim", R_RIB + 1.5, Z_OUT + 0.44, R_RIB + 1.5, Z_OUT + 0.50, out, A_)
        for q in np.linspace(a0 + 3 * hb, a1 - 3 * hb, 4):
            S.sweep(
                "bopen_rim",
                _pol(np.array([R_GL, R_RIB + 1.1]), np.full(2, q), np.array([Z_OUT - 0.30, Z_OUT + 0.30])),
                np.r_[-np.sin(np.radians(q)), np.cos(np.radians(q)), 0],
                0.10,
                0.22,
            )


def _vault(S, sx, sy):
    """a stair from a hall down to a platform under a sloping metal vault with a glass end"""
    y0 = YN if sy > 0 else YS
    k = 7
    f = np.linspace(0, 1, k)
    x = 57.8 - 21.5 * f
    w = 12.4 - 9.4 * f
    base = 1.9 - 3.6 * f
    h = 3.1 - 1.7 * f
    t = np.linspace(0, np.pi, 11)
    Y = lambda i: y0 + sy * w[i] * (1 - np.cos(t)) / 2
    P = np.stack([np.c_[np.full(11, sx * x[i]), Y(i), base[i] + h[i] * np.sin(t) ** 0.8] for i in range(k)])
    S.grid("broof2", P, np.stack([np.c_[t * 1.2, np.full(11, i * 0.4)] for i in range(k)]), (0, 0, 1))
    for i in range(0, k):
        S.rod("bcolumn", P[i, ::2] + (0, 0, 0.04), (1, 0, 0), 0.18)
    for yy, lk in ((lambda i: y0, -sy), (lambda i: y0 + sy * w[i], sy)):
        for i in range(k - 1):
            S.quad(
                "bpillar",
                (sx * x[i], yy(i), Z_PL),
                (sx * x[i + 1], yy(i + 1), Z_PL),
                (sx * x[i + 1], yy(i + 1), base[i + 1]),
                (sx * x[i], yy(i), base[i]),
                (0, lk, 0),
            )
    c = P[-1]
    m_ = np.array([sx * x[-1], y0 + sy * w[-1] / 2, base[-1]])
    V = S.W(np.r_[[m_], c])
    d = S.W([m_ + (-sx, 0, 0)])[0] - V[0]
    F = [[0, i, i + 1] for i in range(1, 11)]
    F = F if np.cross(V[1] - V[0], V[2] - V[0]) @ d > 0 else [q[::-1] for q in F]
    S.m.add("bglass", V, np.repeat(d[None], 12, 0), np.c_[np.r_[[m_[1]], c[:, 1]] / 5, np.r_[[m_[2]], c[:, 2]] / 4], F)
    S.quad(
        "bpillar",
        (sx * x[-1], y0, Z_PL),
        (sx * x[-1], y0 + sy * w[-1], Z_PL),
        (sx * x[-1], y0 + sy * w[-1], base[-1]),
        (sx * x[-1], y0, base[-1]),
        (-sx, 0, 0),
    )


def _shell(S, a):
    """a flight of stairs from the ring path down into the court, a white shell on slanting posts over it"""
    e, t = _rad(a), np.r_[-np.sin(np.radians(a)), np.cos(np.radians(a)), 0]
    Zg = lambda r: -DEPTH * float(ss((R_LAWN - r) / (R_LAWN - R_FOOT)))
    n = 20
    r0, r1 = 61.0, 48.0
    R = np.linspace(r0, r1, n + 1)
    H = np.linspace(0.03, -DEPTH + 0.05, n + 1)
    w = 1.5
    for i in range(n):
        p, q = e * R[i], e * R[i + 1]
        S.quad(
            "bbase" if False else "bterrace",
            p - t * w + (0, 0, H[i]),
            p + t * w + (0, 0, H[i]),
            q + t * w + (0, 0, H[i]),
            q - t * w + (0, 0, H[i]),
            (0, 0, 1),
            1.5,
        )
        S.quad(
            "bpillar",
            q - t * w + (0, 0, H[i + 1]),
            q + t * w + (0, 0, H[i + 1]),
            q + t * w + (0, 0, H[i]),
            q - t * w + (0, 0, H[i]),
            -e,
            1.5,
        )
    for sg in (-1, 1):
        L = [(rr, max(np.interp(rr, R[::-1], H[::-1]), Zg(rr))) for rr in np.linspace(r0 + 0.5, r1 - 0.5, 9)]
        o = t * sg * (w + 0.14)
        for (ra, za), (rb, zb) in zip(L, L[1:]):
            for lk, off in ((sg, 0.14), (-sg, -0.14)):
                S.quad(
                    "bconc",
                    e * ra + o + t * sg * off + (0, 0, za - 0.7),
                    e * rb + o + t * sg * off + (0, 0, zb - 0.7),
                    e * rb + o + t * sg * off + (0, 0, zb + 0.22),
                    e * ra + o + t * sg * off + (0, 0, za + 0.22),
                    t * lk,
                )
            S.quad(
                "bconc",
                e * ra + o - t * 0.14 + (0, 0, za + 0.22),
                e * ra + o + t * 0.14 + (0, 0, za + 0.22),
                e * rb + o + t * 0.14 + (0, 0, zb + 0.22),
                e * rb + o - t * 0.14 + (0, 0, zb + 0.22),
                (0, 0, 1),
            )
        for h in (0.65, 1.1):
            S.rod("bsteel", [e * rr + o + (0, 0, z + h) for rr, z in L[::2]], t, 0.05)
        for rr, z in L[::2]:
            S.rod("bsteel", [e * rr + o + (0, 0, z + 0.2), e * rr + o + (0, 0, z + 1.1)], t, 0.05)
    v = np.linspace(-1, 1, 11)
    arch = np.stack([np.stack([e * rr + t * x * 3.9 + (0, 0, 1.75 + 1.75 * (1 - x * x)) for x in v]) for rr in (52.0, 54.6, 57.2)])
    uv = np.zeros((3, 11, 2))
    S.grid("bmembrane_top", arch, uv, (0, 0, 1))
    for rr in (52.0, 57.2):
        S.sweep("bcolumn", [e * rr + t * x * 3.9 + (0, 0, 1.70 + 1.75 * (1 - x * x)) for x in v], e, 0.14, 0.16)
    for rr in (52.8, 56.4):
        for sg in (-1, 1):
            f = e * rr + t * sg * 1.95
            f[2] = Zg(rr)
            [S.rod("bcolumn", [f, e * rr + t * x * 3.9 + (0, 0, 1.72 + 1.75 * (1 - x * x))], e, 0.12) for x in (sg * 0.18, sg * 0.78)]


def build(B, m):
    S = _S(B, m)
    x0, x1 = -X_END, X_END
    e0, e1 = AXIS - 3.95, AXIS + 3.95
    roof = R_IN + 1.2
    # the cut: track bed, four rails, two platforms, the walls behind them; under the halls it runs on into the dark
    S.quad("bpillar", (x0, e0, Z_BED), (x1, e0, Z_BED), (x1, e1, Z_BED), (x0, e1, Z_BED), (0, 0, 1), 5.0)
    for c in (AXIS - 2.35, AXIS + 2.35):
        S.quad(
            "bbase",
            (x0, c - 1.25, Z_BED + 0.06),
            (x1, c - 1.25, Z_BED + 0.06),
            (x1, c + 1.25, Z_BED + 0.06),
            (x0, c + 1.25, Z_BED + 0.06),
            (0, 0, 1),
            1.3,
        )
        for r in (-0.7175, 0.7175):
            S.box("bsteel", x0, x1, c + r - 0.035, c + r + 0.035, Z_BED + 0.05, Z_BED + 0.22)
    for ye, yo, sg in ((e1, YN, 1), (e0, YS, -1)):
        S.quad("bterrace", (x0, ye, Z_PL), (x1, ye, Z_PL), (x1, yo, Z_PL), (x0, yo, Z_PL), (0, 0, 1), 1.6)
        S.quad("bconc", (x0, ye, Z_BED), (x1, ye, Z_BED), (x1, ye, Z_PL), (x0, ye, Z_PL), (0, -sg, 0))
        y = ye + sg * 0.62
        from raceweek import cell

        Q_ = S.W(
            sorted(
                [(x0, y, Z_PL + 0.012), (x1, y, Z_PL + 0.012), (x1, y + sg * 0.12, Z_PL + 0.012), (x0, y + sg * 0.12, Z_PL + 0.012)],
                key=lambda p: np.arctan2(p[1] - y - sg * 0.06, p[0]),
            )
        )
        S.m.add("brw", Q_, [[0, 0, 1.0]] * 4, [cell("yellow")] * 4, [[0, 1, 2], [0, 2, 3]])
        S.quad("bconc", (x0, yo, Z_PL), (x1, yo, Z_PL), (x1, yo, 0.25), (x0, yo, 0.25), (0, -sg, 0))
        S.quad(
            "bconc",
            (-R_IN, yo + sg * 0.3, -DEPTH - 0.5),
            (R_IN, yo + sg * 0.3, -DEPTH - 0.5),
            (R_IN, yo + sg * 0.3, 0.25),
            (-R_IN, yo + sg * 0.3, 0.25),
            (0, sg, 0),
        )
        S.quad(
            "bcolumn",
            (-R_IN, yo - sg * 0.04, 0.25),
            (R_IN, yo - sg * 0.04, 0.25),
            (R_IN, yo + sg * 0.34, 0.25),
            (-R_IN, yo + sg * 0.34, 0.25),
            (0, 0, 1),
        )
        # its roof: light metal with a white edge, on a row of posts with two arms
        ya, yb = ye - sg * 0.55, yo + sg * 1.1
        ym = (ya + yb) / 2
        U = lambda q: [[(0, q0 / 9), (0, q1 / 9)] for q0, q1 in q]
        for p, q, zp, zq in ((ya, ym, 2.2, 2.5), (ym, yb, 2.5, 2.2)):
            S.grid(
                "broof2",
                [[(-roof, p, zp), (-roof, q, zq)], [(roof, p, zp), (roof, q, zq)]],
                [[(0, 0), (0, 0.5)], [(12, 0), (12, 0.5)]],
                (0, 0, 1),
            )
        S.quad("bsoffit2", (-roof, ya, 1.8), (roof, ya, 1.8), (roof, yb, 1.8), (-roof, yb, 1.8), (0, 0, -1))
        [
            S.quad("bcolumn", (-roof, yy, 1.8), (roof, yy, 1.8), (roof, yy, 2.2), (-roof, yy, 2.2), (0, lk, 0))
            for yy, lk in ((ya, -sg), (yb, sg))
        ]
        for xx in np.arange(-52, 52.1, 8.0):
            c = (ye + yo) / 2 + sg * 0.4
            S.sweep("bcolumn", [(xx, c, Z_PL), (xx, c, 0.4)], (1, 0, 0), 0.34, 0.34)
            [S.sweep("bcolumn", [(xx, c, 0.3), (xx, c + k, 1.82)], (1, 0, 0), 0.2, 0.2) for k in (-1.9, 1.9)]
            if int(xx) % 16 == 4:
                S.box("bsteel", xx + 2.6, xx + 4.4, c - 0.25, c + 0.25, Z_PL + 0.38, Z_PL + 0.46, bottom=True)
                S.box("bbase", xx + 2.8, xx + 2.95, c - 0.2, c + 0.2, Z_PL, Z_PL + 0.38)
                S.box("bbase", xx + 4.05, xx + 4.2, c - 0.2, c + 0.2, Z_PL, Z_PL + 0.38)
    for sx in (-1, 1):
        X = np.array([(sx * (R_IN - 0.1), YS), (sx * X_END, YS), (sx * X_END, YN), (sx * (R_IN - 0.1), YN)])
        S.quad("bbase", *[(p[0], p[1], -0.35) for p in X], (0, 0, -1))
        S.quad("bdark", (sx * X_END, YS, Z_BED), (sx * X_END, YN, Z_BED), (sx * X_END, YN, -0.3), (sx * X_END, YS, -0.3), (-sx, 0, 0))
        for sy in (-1, 1):
            _vault(S, sx, sy)
    _hall(S, 0.0)
    _hall(S, 180.0)
    for a in SPOKES:
        _shell(S, a)
    # clipped hedges on the plinth between the doors, a mesh fence round the garden with a way in at every stair
    import gardens as BG

    BG.BASE[0] = B.BASE
    tr = lambda P: C0 + P[:, :1] * T_ + P[:, 1:2] * N_
    i = 0
    for turn in (0.0, 180.0):
        ed = [0] + [q for k in EXITS for q in (k, k + 1)] + [round((A1 - A0) / STEP)]
        for k0, k1 in zip(ed[::2], ed[1::2]):
            if k1 > k0:
                i += 1
                BG.line(
                    B,
                    m,
                    tr(_pol(R_RIB + 1.55, np.linspace(A0 + k0 * STEP + 0.5, A0 + k1 * STEP - 0.5, 3 * (k1 - k0) + 1) + turn, 0)[:, :2]),
                    1.2,
                    1.15,
                    "ghedge",
                    900 + i,
                )
    for P, u in _fences():
        for p in P:
            S.rod("bsteel", [p, p + (0, 0, 2.1)], (p[0], p[1], 0), 0.06)
        for h in (0.12, 1.05, 2.02):
            S.rod("bsteel", P + (0, 0, h), (0, 0, 1), 0.04)


def _fences(step=2.6):
    """the runs of the mesh fence round the garden: points (station axes) and metres along"""
    for a0, a1 in ((A1, A0 + 180), (A1 + 180, A0 + 360)):
        cuts = [a0 + 0.4] + [q for s_ in sorted(SPOKES) if a0 < s_ < a1 for q in (s_ - 1.5, s_ + 1.5)] + [a1 - 0.4]
        for q0, q1 in zip(cuts[::2], cuts[1::2]):
            A = np.linspace(q0, q1, max(2, round(np.radians(q1 - q0) * 71.2 / step) + 1))
            yield _pol(71.2, A, 0.0), np.radians(A) * 71.2


def mesh_fence(B, m):
    """its chain-link, for the track's file (kit_place.site_nets)"""
    S = _S(B, m)
    for P, u in _fences():
        m.grid("bfmesh", S.W(np.stack([P + (0, 0, 0.1), P + (0, 0, 2.05)], 1)), np.stack([np.c_[u, 0 * u], np.c_[u, 0 * u + 1.95]], 1))


def physics(w):
    """what a car meets: a floor in the cut, the halls' walls, the fence with its gates shut"""

    def wall(nm, P, z0, z1):
        q = C0 + np.asarray(P, float)[:, :1] * T_ + np.asarray(P, float)[:, 1:2] * N_
        n = len(q)
        i = np.arange(n - 1)
        V = np.r_[np.c_[q[:, 0], np.full(n, LEVEL + z0), -q[:, 1]], np.c_[q[:, 0], np.full(n, LEVEL + z1), -q[:, 1]]]
        w.tri_mesh(
            f"Barrier_Collider_St{nm}",
            V,
            np.r_[np.c_[i, n + i, n + i + 1], np.c_[i, n + i + 1, i + 1]],
            np.zeros((2 * n, 2)),
            None,
            extras={"collider": "wall", "hidden": True},
        )

    for k, turn in enumerate((0.0, 180.0)):
        a = np.linspace(A0, A1, 22) + turn
        o = _pol(R_RIB + 0.5, a, 0)[:, :2]
        i = _pol(R_IN, a, 0)[:, :2]
        wall(f"h{k}", np.r_[o, i[::-1], o[:1]], -DEPTH - 0.4, 3.0)
        a = np.linspace(A1 + turn, A0 + 180 + turn, 16)
        wall(f"f{k}", _pol(71.2, a, 0)[:, :2], -0.2, 2.0)
    q = true(np.array([-X_END, X_END, X_END, -X_END]), np.array([YS, YS, YN, YN]))
    V = np.c_[q[:, 0], np.full(4, LEVEL + Z_PL), -q[:, 1]]
    w.tri_mesh(
        "Phys_Station",
        V,
        np.array([[0, 1, 2], [0, 2, 3]]),
        np.zeros((4, 2)),
        None,
        N=np.tile([0.0, 1.0, 0.0], (4, 1)),
        extras={"surface": "runoff", "hidden": True},
    )


if __name__ == "__main__":
    import buildings as B

    m = B.Mesh()
    build(B, m)
    print({k: sum(len(f) for f in q[3]) for k, q in m.d.items()}, sum(sum(len(f) for f in q[3]) for q in m.d.values()))
