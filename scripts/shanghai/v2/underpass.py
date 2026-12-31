"""The road under the main straight beside the control tower: a ramp down from the paddock, 90 m of tunnel below the pit exit, the track and the stand's
plaza, a ramp up to the road behind the stand. Wall lines read off the site plan and the satellite picture (they agree to a metre).
build3d.py: hole (the ground's opening), road (the asphalt you drive on, with its physics). buildings.py: build (walls, portals, tunnel, rails, lamps).
True metres. u = across, positive to the east; s = along, from the paddock's end to the south."""

import numpy as np
from scipy.interpolate import CubicSpline
from scipy.ndimage import gaussian_filter1d
import frame as FR

# y of a station, x of the west wall's and the east wall's inner face; the two portals' y
ROADS = {
    "Underpass": (
        np.array(
            [
                (-99.0, -142.4, -135.7),
                (-114.0, -142.1, -135.1),
                (-129.0, -141.8, -134.2),
                (-144.0, -142.1, -133.8),
                (-159.0, -142.7, -133.6),
                (-174.0, -142.6, -133.1),
                (-189.0, -141.3, -131.6),
                (-199.0, -139.6, -130.0),
                (-293.0, -114.7, -105.1),
                (-305.0, -112.2, -103.2),
                (-320.0, -110.3, -102.8),
                (-340.0, -109.1, -102.7),
                (-361.0, -108.4, -102.5),
            ]
        ),
        -199.0,
        -293.0,
    ),
    # the paddock's second road: down from the lane behind T7, 120 m under T8 and up along the freight yard (satellite picture; the ramp and its white rail in the 2024 race film, 53-58 s)
    "Underpass_T8": (
        np.array(
            [
                (380.0, 90.0, 97.4),
                (368.0, 92.2, 99.9),
                (356.0, 94.4, 102.6),
                (344.0, 96.3, 104.9),
                (332.5, 97.6, 107.2),
                (213.5, 120.6, 131.4),
                (205.0, 122.8, 132.5),
                (195.0, 125.3, 135.4),
                (185.0, 128.0, 139.0),
                (175.0, 131.4, 142.7),
                (165.0, 135.2, 146.4),
                (155.0, 139.0, 150.0),
                (145.0, 143.0, 153.4),
                (134.0, 147.7, 157.0),
            ]
        ),
        332.5,
        213.5,
    ),
}
T, CLEAR, SLAB, KERB, UP = 0.35, 4.30, 0.45, 0.20, 0.30  # wall thickness, headroom, roof slab, footway height, upstand over the ground
_h = lambda P: np.asarray(FR.height(np.asarray(P, float)))
_ss = lambda t: np.clip(t, 0, 1) ** 2 * (3 - 2 * np.clip(t, 0, 1))


class _Line:
    pass


_L = {}


def line(k="Underpass"):
    """stations every 2 m: middle, direction across, half width, road level, ground beside each wall, daylight"""
    if k in _L:
        return _L[k]
    WALLS, Y_N, Y_S = ROADS[k]
    y = -WALLS[:, 0]
    fw, fe = CubicSpline(y, WALLS[:, 1], bc_type="natural"), CubicSpline(y, WALLS[:, 2], bc_type="natural")
    yy = np.linspace(y[0], y[-1], 800)
    m = np.c_[(fw(yy) + fe(yy)) / 2, -yy]
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(m, axis=0), axis=1))]
    sN, sS = np.interp([-Y_N, -Y_S], yy, l)
    st = lambda a, b: np.linspace(a, b, int(round((b - a) / 2.0)) + 1)
    s = np.r_[st(0, sN)[:-1], st(sN, sS)[:-1], st(sS, l[-1])]
    q = np.interp(s, l, yy)
    o = _Line()
    o.s = s
    o.sN, o.sS, o.iN, o.iS = sN, sS, int(np.argmin(abs(s - sN))), int(np.argmin(abs(s - sS)))
    o.M = np.c_[(fw(q) + fe(q)) / 2, -q]
    t = np.gradient(o.M, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    o.t = t
    o.e = np.c_[-t[:, 1], t[:, 0]]  # heading south, east is on the left
    o.hw = (fe(q) - fw(q)) / 2 * np.abs(o.e[:, 0])
    sm = lambda v: gaussian_filter1d(v, 2.5, mode="nearest")
    at = lambda u: o.M + o.e * np.broadcast_to(u, s.shape)[:, None]
    o.at = at
    o.gW, o.gE = sm(_h(at(-o.hw - T - 0.1))), sm(_h(at(o.hw + T + 0.1)))
    mid = (s >= sN) & (s <= sS)
    g3 = np.min([sm(_h(at(u))) for u in (-o.hw, 0 * s, o.hw)], 0) - 0.30 - SLAB - CLEAR
    lN = g3[mid & (s < sN + 55)].min()
    lS = g3[mid & (s > sS - 30)].min()  # 0.30 m of ground on the slab
    ends = _h(o.M[[0, -1]])
    u_ = np.arange(-20, s[-1] + 20.01, 0.25)
    f_ = np.interp(
        u_, [0, 3, sN + 1, sS - 34, sS - 3, s[-1] - 2, s[-1]], [ends[0], ends[0] - 0.02, lN, lN, lS, ends[1] - 0.02, ends[1]]
    )  # even grades, their ends rounded
    o.f = np.interp(s, u_, gaussian_filter1d(f_, 14, mode="nearest"))
    o.foot = np.clip(2 * o.hw - 6.65, 0.45, 2.45)
    o.uk = -o.hw + o.foot  # the footway takes what the two lanes leave
    d = np.where(mid, np.minimum(s - sN, sS - s), 0.0)
    o.day = 0.24 + 0.76 * np.exp(-np.maximum(d, 0) / 6.0)
    o.kz = KERB * _ss((np.minimum(s, s[-1] - s) - 0.5) / 2.5)
    o.name = k
    _L[k] = o
    return o


def hole():
    """what the ground leaves open: both ramps of every road up to the outside of their walls (the tunnel lies below the ground)"""
    from shapely.ops import unary_union

    return unary_union([_hole(line(k)) for k in ROADS])


def roof(d=0.4):
    """the ground lying over the two tunnels, d metres wider"""
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    return unary_union(
        [
            Polygon(np.r_[o.at(-o.hw - T - d)[o.iN : o.iS + 1], o.at(o.hw + T + d)[o.iN : o.iS + 1][::-1]]).buffer(0)
            for o in map(line, ROADS)
        ]
    )


def _hole(o):
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    r = lambda a, b, x0=0, x1=0: (lambda w, e: Polygon(np.r_[w, e[::-1]]))((o.at(-o.hw - T) + o.t * 0)[a:b], o.at(o.hw + T)[a:b])
    return unary_union([r(0, o.iN + 1), r(o.iS, len(o.s))]).buffer(0)


def _tris(n, k):
    i = np.arange(n - 1)[:, None] * k + np.arange(k - 1)[None]
    i = i.ravel()
    return np.r_[np.c_[i, i + 1, i + k + 1], np.c_[i, i + k + 1, i + k]]


def _floor(o, us, zs, a, b):
    """a strip of the road's surface between stations a and b; the first and last 7 m melt into the ground they meet"""
    P = np.stack([o.at(u)[a:b] for u in us], 1)
    z = np.stack([(o.f + dz)[a:b] for dz in zs], 1)
    s = o.s[a:b]
    w = _ss(np.minimum(s, o.s[-1] - s) / 7.0)[:, None]
    g = _h(P.reshape(-1, 2)).reshape(z.shape) + 0.004
    return P, np.where(w >= 1, z, g * (1 - w) + z * w)


def _up(P, z):
    p = P.reshape(-1, 2)
    return np.c_[p[:, 0], z.ravel(), -p[:, 1]]


def road(w, mats, tile=5.0):
    """asphalt and footway (visible, the same materials as the ground's), and what the wheels and the car's body meet"""
    for k in ROADS:
        _road(line(k), w, mats, tile)


def _road(o, w, mats, tile):
    n = len(o.s)
    i0 = list(ROADS).index(o.name) or ""
    lanes = lambda k: [o.uk + (o.hw - o.uk) * q for q in np.linspace(0, 1, k)]
    ic = int(np.searchsorted(o.s, 15.0))
    col = lambda V, a, b, k, g=1.0: np.repeat(np.repeat(o.day[a:b], k)[:, None] * g, 3, 1)
    for nm, a, b in (("concrete", 0, ic + 1), ("asphalt", ic, n)):
        P, z = _floor(o, lanes(5), [0 * o.s] * 5, a, b)
        V = _up(P, z)
        F = _tris(b - a, 5)
        w.tri_mesh(f"Runoff_{o.name}_{nm.title()}", V, _turn(V, F), np.c_[V[:, 0], V[:, 2]] / tile, mats[nm], COL=col(V, a, b, 5, 0.95))
    us = [-o.hw, o.uk - 0.02]
    P, z = _floor(o, us, [o.kz, o.kz], 0, n)
    V = _up(P, z)
    w.tri_mesh(
        f"Runoff_{o.name}_Footway", V, _turn(V, _tris(n, 2)), np.c_[V[:, 0], V[:, 2]] / tile, mats["concrete"], COL=col(V, 0, n, 2, 0.92)
    )
    # physics: one skin, the kerb a short slope; walls as tall as they are drawn, but only 1.6 m under the roof (the game's simpler car physics counts every wall within 2 m of its height: cars on the lap hit the tunnel's)
    us = [-o.hw, o.uk - 0.05, o.uk + 0.10, o.uk + 0.3 * (o.hw - o.uk), o.uk + 0.65 * (o.hw - o.uk), o.hw]
    P, z = _floor(o, us, [o.kz, o.kz, *[0 * o.s] * 4], 0, n)
    V = _up(P, z)
    w.tri_mesh(
        f"Phys_{o.name}",
        V,
        _turn(V, _tris(n, 6)),
        np.zeros((len(V), 2)),
        None,
        N=np.tile([0.0, 1.0, 0.0], (len(V), 1)),
        extras={"surface": "runoff", "hidden": True},
    )
    for k, u, g in ((0, -o.hw, o.gW), (1, o.hw, o.gE)):
        for j, (a, b) in enumerate(((0, o.iN + 1), (o.iN, o.iS + 1), (o.iS, n))):
            q = o.at(u)[a:b]
            top = (o.f + 1.6)[a:b] if j == 1 else np.maximum(g, o.f)[a:b] + 1.0
            m = b - a
            V = np.r_[np.c_[q[:, 0], o.f[a:b] - 0.1, -q[:, 1]], np.c_[q[:, 0], top, -q[:, 1]]]
            i = np.arange(m - 1)
            w.tri_mesh(
                f"Barrier_Collider_U{i0}{k}{j}",
                V,
                np.r_[np.c_[i, m + i, m + i + 1], np.c_[i, m + i + 1, i + 1]],
                np.zeros((2 * m, 2)),
                None,
                extras={"collider": "wall", "hidden": True},
            )
            if j != 1:  # the parapet from the ground's side
                q = o.at(u + np.sign(u) * T)[a:b]
                gg = _h(q)
                V = np.r_[np.c_[q[:, 0], gg - 0.1, -q[:, 1]], np.c_[q[:, 0], gg + 1.2, -q[:, 1]]]
                w.tri_mesh(
                    f"Barrier_Collider_V{i0}{k}{j}",
                    V,
                    np.r_[np.c_[i, m + i, m + i + 1], np.c_[i, m + i + 1, i + 1]],
                    np.zeros((2 * m, 2)),
                    None,
                    extras={"collider": "wall", "hidden": True},
                )
    print(
        f"  {o.name}: {o.s[-1]:.0f} m, tunnel {o.sS - o.sN:.0f} m, road {o.f.min():.2f} m at its lowest, steepest {np.abs(np.gradient(o.f, o.s)).max() * 100:.1f} %"
    )


def _turn(V, F):
    """every triangle looks up"""
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    ny = np.cross(b - a, c - a)[:, 1]
    F = F.copy()
    F[ny < 0] = F[ny < 0][:, ::-1]
    return F


# ---- the building of it (buildings.py's axes): walls, coping, rails, portals, tunnel
def build(B, m):
    for k in ROADS:
        _build(B, m, line(k))


def _build(B, m, o):
    n = len(o.s)
    base = B.BASE
    D = m.shade = getattr(m, "shade", {})

    def add(key, A, C, look, tile=4.0, day=None, uv=None):
        """a band between two lines (n, 3 in true metres), seen from the side `look` points to; day = its light"""
        A, C = np.asarray(A, float), np.asarray(C, float)
        k = len(A)
        V = np.stack([A, C], 1).reshape(-1, 3)
        Q = np.c_[B.local(V[:, :2]), V[:, 2] - base]
        look = np.broadcast_to(np.asarray(look, float), (k, 3))
        lk = np.c_[B.local(A[:, :2] + look[:, :2]) - B.local(A[:, :2]), look[:, 2]]
        l = np.r_[0, np.cumsum(np.linalg.norm(np.diff((A + C) / 2, axis=0), axis=1))]
        h = np.linalg.norm(C - A, axis=1)
        U = np.stack([np.c_[l / tile, 0 * l], np.c_[l / tile, h / tile]], 1).reshape(-1, 2) if uv is None else uv
        F = _tris(k, 2)
        a, b, c = Q[F[:, 0]], Q[F[:, 1]], Q[F[:, 2]]
        nn = np.cross(b - a, c - a)
        bad = np.einsum("ij,ij->i", nn, lk[F[:, 0] // 2]) < 0
        F[bad] = F[bad][:, ::-1]
        d = np.gradient((Q[::2] + Q[1::2]) / 2, axis=0) if k > 2 else np.repeat((Q[2:3] - Q[0:1]), 2, 0)
        N = np.cross(d, Q[1::2] - Q[::2])
        N /= np.linalg.norm(N, axis=1, keepdims=True) + 1e-12
        N *= np.sign(np.einsum("ij,ij->i", N, lk))[:, None]
        m.add(key, Q, np.repeat(N, 2, 0), U, F)
        D.setdefault(key, {})[len(m.d[key][0]) - 1] = np.repeat(np.ones(k) if day is None else day, 2)

    p3 = lambda P, z: np.c_[P, np.broadcast_to(z, len(P))]
    E3 = np.c_[o.e, 0 * o.s]
    UPV = (0, 0, 1.0)
    R0, R1, TN = slice(0, o.iN + 1), slice(o.iS, n), slice(o.iN, o.iS + 1)
    topW, topE = np.maximum(o.gW, o.f) + UP, np.maximum(o.gE, o.f) + UP
    # retaining walls: board-marked concrete, a stone coping, both faces drawn
    for u, sg, top in ((-o.hw, -1, topW), (o.hw, 1, topE)):
        for R in (R0, R1):
            i, x = o.at(u)[R], o.at(u + sg * T)[R]
            tp = top[R]
            wk = "ubconcp" if o.name == "Underpass_T8" else "ubconc"
            uv_ = _wall_uv(i, o.f[R] - 0.15, tp) if wk == "ubconcp" else None
            add(wk, p3(i, o.f[R] - 0.15), p3(i, tp), -sg * E3[R], uv=uv_)
            add(wk, p3(x, _h(x) - 0.25), p3(x, tp), sg * E3[R], uv=_wall_uv(x, _h(x) - 0.25, tp) if wk == "ubconcp" else None)
            ci, cx = o.at(u - sg * 0.05)[R], o.at(u + sg * (T + 0.05))[R]
            add("ustone", p3(ci, tp + 0.10), p3(cx, tp + 0.10), UPV, 1.6)
            add("ustone", p3(ci, tp), p3(ci, tp + 0.10), -sg * E3[R], 1.6)
            add("ustone", p3(cx, tp), p3(cx, tp + 0.10), sg * E3[R], 1.6)
            add("ustone", p3(ci, tp), p3(cx, tp), (0, 0, -1.0), 1.6)
            for k, tt in ((R.start, -1), (R.stop - 1, 1)):  # the ends that stand in the open
                if k in (o.iN, o.iS):
                    continue
                q0, q1 = o.at(u - sg * 0.05)[k], o.at(u + sg * (T + 0.05))[k]
                c = np.array([q0, q1]) + o.t[k] * tt * 0.03
                add("ubconc", p3(c, o.f[k] - 0.3), p3(c, top[k] + 0.10), np.r_[o.t[k] * tt, 0])
            if o.name == "Underpass_T8" and sg == 1 and R is R1:
                _rail(
                    B,
                    m,
                    o.at(u + sg * (T + 0.45))[R],
                    _h(o.at(u + sg * (T + 0.45))[R]),
                    base,
                    1.12,
                    2.0,
                    "ucream",
                    0.055,
                    ((1.08, 0.045), (0.72, 0.042), (0.36, 0.042)),
                )  # on the grass behind the yard's far wall: a cream fence of stout rails (race 2024 from the air)
            else:
                _rail(B, m, o.at(u + sg * T / 2)[R], tp + 0.10, base)
    # the kerb of the footway, painted black and white a metre at a time
    fine = np.arange(0, o.s[-1], 1.0)
    it = lambda v: np.interp(fine, o.s, v)
    K = np.c_[it(o.M[:, 0] + o.e[:, 0] * o.uk), it(o.M[:, 1] + o.e[:, 1] * o.uk)]
    e_ = np.c_[it(o.e[:, 0]), it(o.e[:, 1])]
    fz, kz, dy = it(o.f), it(o.kz), it(o.day)
    g_ = _h(K)
    w_ = _ss(np.minimum(fine, o.s[-1] - fine) / 7.0)
    fz = g_ * (1 - w_) + fz * w_
    for j in range(2, len(fine) - 3):
        a = slice(j, j + 2)
        c = "ukerbw" if j % 2 else "ukerbk"
        hi = fz[a] + kz[a]
        add(c, p3(K[a] + e_[a] * 0.01, fz[a] - 0.02), p3(K[a], hi + 0.012), np.c_[e_[a], [0, 0]], day=dy[a])
        add(c, p3(K[a], hi + 0.012), p3(K[a] - e_[a] * 0.15, hi + 0.012), UPV, day=dy[a])
    # lane lines: a solid one in the middle, one at each edge
    g0 = slice(2, n - 2)
    for q, w0 in ((0.5, 0.15), (0.045, 0.12), (0.955, 0.12)):
        c = o.at(o.uk + (o.hw - o.uk) * q)
        add(
            "uline",
            p3((c - o.e * w0 / 2)[g0], _lvl(o, c)[g0] + 0.012),
            p3((c + o.e * w0 / 2)[g0], _lvl(o, c)[g0] + 0.012),
            UPV,
            day=o.day[g0],
        )
    # the tunnel: pale panels over a dark plinth, a grey roof, a line of lamps on each side
    day = o.day[TN]
    for u, sg in ((-o.hw, -1), (o.hw, 1)):
        q = o.at(u)[TN]
        f = o.f[TN]
        add("ubconc", p3(q, f - 0.15), p3(q, f + 1.0), -sg * E3[TN], day=day * 0.55)
        add("upanel", p3(q, f + 1.0), p3(q, f + 3.2), -sg * E3[TN], 3.0, day=day)
        add("ubconc", p3(q, f + 3.2), p3(q, f + CLEAR), -sg * E3[TN], day=day * 0.7)
        for sl in np.arange(o.sN + 5, o.sS - 4, 7.0):
            b = np.array([sl - 0.7, sl + 0.7])
            ii = lambda v: np.interp(b, o.s, v)
            cu = u - sg * 1.1
            c = np.c_[ii(o.M[:, 0] + o.e[:, 0] * cu), ii(o.M[:, 1] + o.e[:, 1] * cu)]
            ee = np.c_[ii(o.e[:, 0]), ii(o.e[:, 1])]
            z = ii(o.f) + CLEAR
            add("ulamp", p3(c - ee * 0.11, z - 0.12), p3(c + ee * 0.11, z - 0.12), (0, 0, -1.0))
            [
                add("ustone", p3(c + ee * 0.11 * k, z - 0.12), p3(c + ee * 0.11 * k, z), np.c_[ee * k, [0, 0]], day=[0.4, 0.4])
                for k in (-1, 1)
            ]
    a, b = o.at(-o.hw)[TN], o.at(o.hw)[TN]
    c_ = o.f[TN] + CLEAR
    add("ubconc", p3(a, c_), p3(b, c_), (0, 0, -1.0), day=day * 0.6)
    a, b = o.at(-o.hw - T)[TN], o.at(o.hw + T)[TN]
    add("ubconc", p3(a, c_ + SLAB - 0.1), p3(b, c_ + SLAB - 0.1), UPV, day=day * 0.3)
    # the portals: a head wall over the opening with its coping and rail, a striped beam and the height sign
    for k, tt in ((o.iN, -1), (o.iS, 1)):
        t = o.t[k] * tt
        L_, R_ = o.at(-o.hw)[k], o.at(o.hw)[k]
        W2, E2 = o.at(-o.hw - T - 0.05)[k], o.at(o.hw + T + 0.05)[k]
        pr = lambda a, b, z0, z1, d, key="ubconc", lk=None, tile=4.0: add(
            key, p3(np.array([a, b]) + t * d, z0), p3(np.array([a, b]) + t * d, z1), np.r_[t if lk is None else lk, 0], tile
        )
        z0, z1 = o.f[k] + CLEAR, max(topW[k], topE[k])
        pr(L_, R_, z0, z1, 0.0)
        gg = float(_h(o.M[k] - t * 0.6)[0] if np.ndim(_h(o.M[k] - t * 0.6)) else _h(o.M[k] - t * 0.6))
        pr(W2, E2, gg - 0.3, z1, -T, lk=-t)
        add("ubconc", p3(np.array([L_, R_]), z0), p3(np.array([L_, R_]) - t * T, z0), (0, 0, -1.0))
        C0, C1 = np.array([W2, E2]) + t * 0.05, np.array([W2, E2]) - t * (T + 0.05)
        add("ustone", p3(C0, z1 + 0.10), p3(C1, z1 + 0.10), UPV, 1.6)
        add("ustone", p3(C0, z1), p3(C0, z1 + 0.10), np.r_[t, 0], 1.6)
        add("ustone", p3(C1, z1), p3(C1, z1 + 0.10), np.r_[-t, 0], 1.6)
        add("ustone", p3(C0, z1), p3(np.array([L_, R_]), z1), (0, 0, -1.0), 1.6)
        if (
            o.name == "Underpass" and k == o.iN
        ):  # by the control tower a solid parapet of pale concrete, breast high (sprint 2024 from the air)
            zt = z1 + 1.12
            A0, A1 = np.array([W2, E2]) + t * 0.02, np.array([W2, E2]) - t * (T + 0.02)
            add("ubconcp", p3(A0, z1 + 0.09), p3(A0, zt), np.r_[t, 0])
            add("ubconcp", p3(A1, z1 + 0.09), p3(A1, zt), np.r_[-t, 0])
            add("ubconcp", p3(A0, zt), p3(A1, zt), UPV)
            for c, e_s in ((np.array([A0[0], A1[0]]), -1), (np.array([A0[1], A1[1]]), 1)):
                add("ubconcp", p3(c, z1 + 0.09), p3(c, zt), np.r_[o.e[k] * e_s, 0])
        else:
            _rail(B, m, np.linspace(W2, E2, 7) - t * T / 2, np.full(7, z1 + 0.10), base)
        # beam: 0.35 m high, yellow and black at 45 degrees; the sign in its middle
        wd = np.linalg.norm(R_ - L_)
        q0, q1 = z0 + 0.02, z0 + 0.37
        add(
            "ustripe",
            p3(np.array([L_, R_]) + t * 0.06, q0),
            p3(np.array([L_, R_]) + t * 0.06, q1),
            np.r_[t, 0],
            uv=np.array([(0, 0), (0, 1), (wd / 1.4, 0), (wd / 1.4, 1)]),
        )
        add("ustone", p3(np.array([L_, R_]) + t * 0.06, q0), p3(np.array([L_, R_]), q0), (0, 0, -1.0))
        add("ustone", p3(np.array([L_, R_]) + t * 0.06, q1), p3(np.array([L_, R_]), q1), UPV)
        hc = o.at((o.uk + o.hw) / 2)[k] + t * 0.10
        r_ = np.array([-t[1], t[0]])
        zc = min(z1 - 0.45, z0 + 0.85)
        a_ = np.linspace(0, 2 * np.pi, 25)[:-1]
        P = np.c_[hc + np.outer(np.cos(a_), r_) * 0.4, zc + np.sin(a_) * 0.4]
        Q = np.c_[B.local(P[:, :2]), P[:, 2] - base]
        nl = np.r_[(B.local((hc + t)[None]) - B.local(hc[None]))[0], 0]
        F = np.array([[0, i, i + 1] for i in range(1, 23)])
        F = F if np.cross(Q[1] - Q[0], Q[2] - Q[0]) @ nl > 0 else F[:, ::-1]
        mir = 1 if np.cross(np.r_[t, 0], (0, 0, 1.0))[:2] @ r_ < 0 else -1
        m.add("usign", Q, np.repeat(nl[None], 24, 0), np.c_[0.5 + mir * 0.5 * np.cos(a_), 0.5 - 0.5 * np.sin(a_)], F)
        D.setdefault("usign", {})[len(m.d["usign"][0]) - 1] = np.ones(24)
    # the paved strip behind the east wall: pale stone slabs with a kerb of their own
    for R in (slice(2, o.iN + 1), slice(o.iS, n - 2)) if o.name == "Underpass" else ():
        a, b = o.at(o.hw + T)[R], o.at(o.hw + T + 1.9)[R]
        za, zb = _h(a) + 0.07, _h(b) + 0.07
        add("upave", p3(a, za), p3(b, zb), UPV, 1.9)
        add("ustone", p3(b, zb - 0.25), p3(b, zb), E3[R], 1.6)
        for k, tt in ((R.start, -1), (R.stop - 1, 1)):
            q = np.array([o.at(o.hw + T)[k], o.at(o.hw + T + 1.9)[k]])
            add("ustone", p3(q, _h(q) - 0.2), p3(q, _h(q) + 0.07), np.r_[o.t[k] * tt, 0], 1.6)


def _lvl(o, c):
    w = _ss(np.minimum(o.s, o.s[-1] - o.s) / 7.0)
    return _h(c) * (1 - w) + o.f * w


def _rail(B, m, P, z, base, h=0.85, step=2.0, key="uwhite", w=0.03, bars=((0.85, 0.032), (0.527, 0.018), (0.238, 0.018))):
    """white steel railing: square posts every 2 m, a round top rail and two thinner ones"""
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    k = max(2, int(round(l[-1] / step)) + 1)
    u = np.linspace(0.1, l[-1] - 0.1, k)
    X = np.c_[np.interp(u, l, P[:, 0]), np.interp(u, l, P[:, 1])]
    Z = np.interp(u, l, z) - base
    Q = B.local(X)
    for j in range(k):
        d = Q[min(j + 1, k - 1)] - Q[max(j - 1, 0)]
        d = d / np.linalg.norm(d)
        c = np.array([-d[1], d[0]])
        b = [Q[j] + d * a * w + c * e * w for a, e in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        m.prism(key, b, Z[j] - 0.02, Z[j] + h, tile=2.0)
    for hz, r in bars:
        S = np.arange(6) * np.pi / 3
        d = np.gradient(Q, axis=0)
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        c = np.c_[-d[:, 1], d[:, 0]]
        G = np.stack([np.c_[Q + c * r * np.cos(a), Z + hz + r * np.sin(a)] for a in S], 1)
        N = np.stack([np.c_[c * np.cos(a), np.full(k, np.sin(a))] for a in S], 1)
        i = (np.arange(k - 1)[:, None] * 6 + np.arange(6)[None]).ravel()
        j = (np.arange(k - 1)[:, None] * 6 + (np.arange(6)[None] + 1) % 6).ravel()
        F = np.r_[np.c_[i, j, j + 6], np.c_[i, j + 6, i + 6]]
        V = G.reshape(-1, 3)
        nn = N.reshape(-1, 3)
        F = F if np.einsum("ij,ij->i", np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]), nn[F[:, 0]]).mean() > 0 else F[:, ::-1]
        m.add(key, V, nn, np.zeros((len(V), 2)), F)


def _wall_uv(P, z0, z1):
    """the stained wall's picture: 24 m of it along, its top edge at the wall's coping whatever the height"""
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(np.asarray(P, float), axis=0), axis=1))]
    h = np.broadcast_to(np.asarray(z1, float) - np.asarray(z0, float), l.shape)
    return np.stack([np.c_[l / 24.0, 1 - np.clip(h / 4.4, 0, 0.99)], np.c_[l / 24.0, 0 * l + 0.995]], 1).reshape(-1, 2)


def tex_stained(Image, W=1024, H=192, seed=5):
    """old cast concrete beside a road (T8's yard, sprint 2024 from the air): brownish grey, joints every 4 m, dark water runs from the coping down, some long, pale washed streaks between them, mud at the foot"""
    from scipy.ndimage import gaussian_filter as G, gaussian_filter1d as g1

    r = np.random.default_rng(seed)
    d = np.linspace(1, 0, H)[:, None]  # 0 at the coping (the picture's last row), 1 at 4.4 m below it
    n = lambda sx, sy, k: (lambda q: q / q.std())(
        G(np.random.default_rng(seed + k).normal(size=(H, W)), (sy, sx), mode=("nearest", "wrap"))
    )
    one = lambda s, k: (lambda q: q / q.std())(g1(np.random.default_rng(seed + k).normal(size=W), s, mode="wrap"))[None]
    run = np.clip(0.9 * one(3.2, 1) + 0.8 * one(11, 2) - 0.15, 0, 2.2)
    reach = np.clip(0.34 + 0.20 * one(9, 3), 0.06, 1.0)
    dark = run * np.clip(1.15 - d / reach, 0, 1) ** 0.7
    pale = np.clip(one(4.0, 4) - 0.9, 0, 1.5) * np.clip(1.1 - d / 0.8, 0, 1)
    a = (
        1
        + 0.050 * n(26, 10, 5)
        + 0.035 * n(5, 9, 6)
        + 0.020 * n(1.2, 1.2, 7)
        - 0.20 * dark
        + 0.09 * pale
        - 0.10 * np.clip((d - 0.62) / 0.3, 0, 1) * (0.7 + 0.3 * n(20, 3, 8))
    )
    u = (np.arange(W) + 0.5) / W * 24 % 4.0
    a = a * (1 - 0.30 * (np.abs(u - 2.0) < 0.022))[None]
    c = (
        np.array([222.0, 207.0, 191.0])
        * np.clip(a, 0.35, 1.3)[..., None]
        * (1 + 0.007 * n(40, 14, 9)[..., None] * np.array([1.0, 0.1, -1.0]))
    )
    return Image.fromarray(np.clip(c, 0, 255).astype(np.uint8))


def materials(w, tx, conc, png, Image, ImageDraw):
    from PIL import ImageFont

    im = Image.new("RGB", (128, 32), (236, 184, 20))
    d = ImageDraw.Draw(im)
    [d.polygon([(x, 32), (x + 32, 32), (x + 64, 0), (x + 32, 0)], fill=(22, 22, 22)) for x in range(-128, 192, 64)]
    sg = Image.new("RGB", (256, 256), (236, 236, 232))
    d = ImageDraw.Draw(sg)
    d.ellipse((0, 0, 255, 255), fill=(190, 24, 26))
    d.ellipse((30, 30, 225, 225), fill=(240, 240, 236))
    d.polygon([(104, 48), (152, 48), (128, 74)], fill=(18, 18, 18))
    d.polygon([(104, 208), (152, 208), (128, 182)], fill=(18, 18, 18))
    import glob

    ft = next(iter(sorted(glob.glob("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"))), None)
    f = ImageFont.truetype(ft, 62) if ft else ImageFont.load_default()
    d.text((128, 128), "4.0m", fill=(18, 18, 18), font=f, anchor="mm")
    n = 256
    r = np.random.default_rng(12)
    pv = np.zeros((n, n, 3)) + (206, 190, 182)
    for y in range(2):
        for x in range(4):
            x0 = (x * 64 + (32 if y else 0)) % n
            c = r.uniform(-9, 9)
            xs = np.arange(x0, x0 + 64) % n
            pv[y * 128 : (y + 1) * 128, xs] += c
            pv[y * 128 : (y + 1) * 128, xs[:2]] -= 34
        pv[y * 128 : y * 128 + 2] -= 34
    pv += r.normal(0, 2.5, (n, n, 1))
    pn = np.zeros((n, n, 3)) + (214, 214, 206)
    pn[:, ::128] -= 40
    pn[:, 1::128] -= 20
    pn[::128] -= 40
    pn += r.normal(0, 1.5, (n, n, 1))
    A = lambda a: png(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)))
    M = {
        "ubconc": w.material("Bld_Underpass_Concrete", (0.80, 0.755, 0.68), 0.88, tex=conc),
        "ustone": w.material("Bld_Underpass_Coping", (0.52, 0.49, 0.46), 0.8),
        "upave": w.material("Bld_Underpass_Slabs", (0.86, 0.84, 0.82), 0.85, tex=tx(A(pv))),
        "upanel": w.material("Bld_Underpass_Panel", (0.9, 0.9, 0.88), 0.4, tex=tx(A(pn))),
        "ukerbw": w.material("Bld_Underpass_Kerb_White", (0.72, 0.72, 0.70), 0.75),
        "ukerbk": w.material("Bld_Underpass_Kerb_Black", (0.03, 0.03, 0.032), 0.75),
        "uline": w.material("Bld_Underpass_Line", (0.66, 0.66, 0.64), 0.8),
        "ubconcp": w.material("Bld_Underpass_Concrete_Stained", (1, 1, 1), 0.92, tex=tx(png(tex_stained(Image)))),
        "ucream": w.material("Bld_Underpass_Fence_Cream", (0.80, 0.80, 0.64), 0.6),
        "uwhite": w.material("Bld_Underpass_Rail", (0.78, 0.79, 0.79), 0.45),
        "ustripe": w.material("Bld_Underpass_Stripe", (1, 1, 1), 0.6, tex=tx(png(im))),
        "usign": w.material("Bld_Underpass_Sign", (1, 1, 1), 0.55, tex=w.texture(png(sg))),
        "ulamp": w.material("Bld_Underpass_Lamp", (0.95, 0.92, 0.84), 0.5),
    }
    w.mats[M["ulamp"]]["emissiveFactor"] = [1.0, 0.95, 0.82]
    return M


def colours(m, key):
    """the light of every point of a material that goes into the tunnel (None = all in daylight)"""
    D = getattr(m, "shade", {}).get(key)
    if not D:
        return None
    c = np.concatenate([D.get(i, np.ones(len(v))) for i, v in enumerate(m.d[key][0])])
    return np.repeat(c[:, None], 3, 1) if c.min() < 0.999 else None
