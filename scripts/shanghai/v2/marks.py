"""Soft marks on the ground (from the 2024 helicopter shots): old rubber and sealant streaks, tyre scuffs, moss at the foot of walls, gravel dust where the marshals' tracks reach the
asphalt, water that stands on the old runway. See-through ribbons a few millimetres over the ground, one small picture for all of them. Only drawn: the wheels feel the ground below.
Every mark: (kind, points in true metres, width m, colour, strength 0..1, options)."""

import io
import numpy as np
from scipy.ndimage import gaussian_filter1d as g1

ROWS = ("skid", "streak", "scuff", "cloud", "moss", "rain", "joint", "dust", "panel", "puddle")
W, H = 1024, 128
INK = {
    "rubber": (0.016, 0.016, 0.019),
    "seal": (0.022, 0.022, 0.027),
    "pale": (0.36, 0.35, 0.36),
    "dust": (0.62, 0.47, 0.35),
    "moss": (0.020, 0.021, 0.014),
    "damp": (0.055, 0.050, 0.046),
    "mud": (0.10, 0.075, 0.050),
    "water": (0.030, 0.034, 0.042),
    "grey": (0.15, 0.15, 0.165),
}


def _n(seed, sx, sy):
    """noise of streaks sx long and sy thick (pixels), 0 +- 1, without a seam along the picture"""
    a = np.random.default_rng(seed).normal(size=(H, W))
    a = g1(g1(a, sx, axis=1, mode="wrap"), sy, axis=0, mode="nearest") if sy else g1(a, sx, axis=1, mode="wrap")
    return (a - a.mean()) / a.std()


_s = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))


def atlas():
    v = (np.arange(H) + 0.5) / H
    V = v[:, None]
    win = _s(V, 0.02, 0.30) * _s(1 - V, 0.02, 0.30)
    out = []
    line = lambda c, w: np.exp(-(np.abs((V - c) / w) ** 4))
    skid = (line(0.17, 0.085) + line(0.83, 0.085)) * np.clip(0.55 + 0.30 * _n(1, 60, 1.0) + 0.22 * _n(2, 9, 1.2), 0, 1)
    out.append(skid)
    st = _s(0.8 * _n(3, 95, 2.2) + 0.55 * _n(4, 170, 9.0) + 0.25 * _n(5, 24, 1.2), -0.2, 1.7) * win
    out.append(st)
    sc = np.zeros((H, W))
    r = np.random.default_rng(6)
    for k in range(22):
        c, w = r.uniform(0.08, 0.92), r.uniform(0.006, 0.020)
        y = c + 0.035 * g1(r.normal(size=W), 130, mode="wrap") * 16
        p = _s(g1(r.normal(size=W), r.uniform(26, 90), mode="wrap") * 9, 0.1, 1.6)
        sc = np.maximum(sc, np.exp(-(((V - y) / w) ** 2)) * p * r.uniform(0.4, 1))
    out.append(sc * np.clip(0.75 + 0.3 * _n(7, 7, 0.6), 0, 1))
    out.append(_s(0.7 * _n(8, 34, 13) + 0.45 * _n(9, 12, 4.5) + 0.25 * _n(10, 4, 1.6), -0.7, 1.5) * win)
    tong = (
        0.42
        + 0.20 * g1(np.random.default_rng(11).normal(size=W), 16, mode="wrap") * 7.5
        + 0.13 * g1(np.random.default_rng(12).normal(size=W), 4, mode="wrap") * 3.8
    )
    out.append(_s(np.clip(tong, 0.10, 0.94)[None] - V + 0.055 * _n(13, 3.5, 2.5), -0.05, 0.10) * np.clip(0.86 + 0.16 * _n(14, 5, 3), 0, 1))
    leng = np.clip(0.34 + 0.26 * g1(np.random.default_rng(15).normal(size=W), 7, mode="wrap") * 5.0, 0.05, 0.95)[None]
    out.append(np.clip(1 - V / leng, 0, 1) ** 0.8 * np.clip(0.62 + 0.42 * _n(16, 1.6, 26), 0, 1))
    y = 0.5 + 0.030 * g1(np.random.default_rng(17).normal(size=W), 22, mode="wrap") * 9
    w = 0.055 + 0.018 * g1(np.random.default_rng(18).normal(size=W), 6, mode="wrap") * 4.5
    out.append(np.exp(-(np.abs((V - y) / np.maximum(w, 0.02)) ** 3)) * np.clip(0.82 + 0.25 * _n(19, 10, 1.5), 0, 1))
    out.append(
        _s(1.15 * (1 - np.abs(2 * V - 1) ** 1.6) + 0.20 * _n(20, 18, 7) + 0.14 * _n(21, 3.0, 1.8), 0.28, 1.05)
        * np.clip(0.84 + 0.18 * _n(22, 1.4, 1.1), 0, 1)
    )
    u = ((np.arange(W) + 0.5) / W)[None]
    edge = lambda q, amp, soft: _s(q + amp, 0, soft)  # the next two are drawn once over the whole mark, not repeated along it
    e1, e2 = (0.012 * g1(np.random.default_rng(23 + i).normal(size=W), 9, mode="wrap") * 5.5 for i in (0, 1))
    e3, e4 = (0.012 * g1(np.random.default_rng(25 + i).normal(size=(H, 1)), 2.6, axis=0) * 3.2 for i in (0, 1))
    pan = edge(V - 0.035, e1[None], 0.035) * edge(0.965 - V, e2[None], 0.035) * edge(u - 0.02, e3, 0.03) * edge(0.98 - u, e4, 0.03)
    out.append(pan * np.clip(0.78 + 0.13 * _n(27, 90, 1.8) + 0.10 * _n(28, 16, 6) + 0.05 * _n(29, 1.2, 1.0), 0, 1))
    half = (
        0.36
        + 0.085 * g1(np.random.default_rng(30).normal(size=W), 60, mode="wrap") * 14
        + 0.03 * g1(np.random.default_rng(31).normal(size=W), 14, mode="wrap") * 7
    )
    mid = 0.5 + 0.05 * g1(np.random.default_rng(32).normal(size=W), 80, mode="wrap") * 16
    half = np.clip(half, 0.12, 0.46) * np.sqrt(np.clip(1 - np.abs(2 * u - 1) ** 3.2, 0, 1)) * _s(1 - np.abs(2 * u - 1), 0.0, 0.05)
    out.append(_s(half - np.abs(V - np.clip(mid, 0.42, 0.58)[None]) + 0.012 * _n(33, 5, 3), 0.0, 0.05) * _s(np.minimum(V, 1 - V), 0, 0.04))
    return np.clip(np.concatenate(out), 0, 1)


def picture():
    from PIL import Image

    a = (np.round(atlas() * 15) * 17).astype(np.uint8)
    im = Image.fromarray(np.dstack([np.full(a.shape, 255, np.uint8)] * 3 + [a]), "RGBA")
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


def smooth(P, step):
    """a curve through the points, one point every `step` metres"""
    P = np.asarray(P, float)
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    n = max(2, int(np.ceil(l[-1] / step)) + 1)
    u = np.linspace(0, l[-1], n)
    if len(P) < 3:
        return np.stack([np.interp(u, l, P[:, k]) for k in (0, 1)], 1)
    from scipy.interpolate import PchipInterpolator

    X = np.stack([PchipInterpolator(l, P[:, k])(u) for k in (0, 1)], 1)
    g = min(1.4 / step, len(X) / 6)  # no kinks at the points
    return (
        X
        if len(X) < 6
        else X[:1]
        + (X[-1:] - X[:1]) * (u / l[-1])[:, None]
        + g1(X - (X[:1] + (X[-1:] - X[:1]) * (u / l[-1])[:, None]), g, axis=0, mode="mirror")
        * np.minimum(1, np.minimum(u, l[-1] - u) / 1.5)[:, None]
    )


def ribbon(kind, P, width, ink, k, fade=None, side=0.0, at=0.0, long=1.0, step=1.6, taper=0.0, flip=False):
    """points (true metres) and corners of one mark: P (n, 2), UV, RGBA (linear), triangles. side: how far its middle lies to the left of the points; for moss and rain the points are the wall's foot
    and the ribbon grows to the left of them (flip: to the right); at: where in the picture it starts; long: how much it is drawn out"""
    C = smooth(P, step)
    t = np.gradient(C, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    n = np.c_[-t[:, 1], t[:, 0]] * (-1 if flip else 1)
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(C, axis=0), axis=1))]
    L = l[-1]
    r = ROWS.index(kind)
    m = max(2, int(np.ceil(width / 1.6)) + 1)
    e = np.linspace(0, 1, m)
    foot = kind in ("moss", "rain")
    w = width * np.clip(1 - taper * np.abs(2 * l / L - 1) ** 2, 0.1, 1)
    f = min(fade if fade is not None else 0.22 * L, L / 2)
    a = k * _s(np.minimum(l, L - l), -0.01, max(f, 0.02))
    X = C[:, None] + n[:, None] * ((e[None] - (0 if foot else 0.5)) * w[:, None] + side)[..., None]
    whole = kind in ("panel", "puddle")
    a = np.full(len(l), float(k)) if whole else a
    U = (0.002 + 0.996 * l / L if whole else at + l / (8 * width * long))[:, None] * np.ones(m)
    v0, v1 = (r * H + 3) / (H * len(ROWS)), ((r + 1) * H - 3) / (H * len(ROWS))
    Vv = (v0 + (v1 - v0) * e)[None] * np.ones((len(C), 1))
    i = np.arange((len(C) - 1) * m).reshape(-1, m)[:, :-1].ravel()
    F = np.concatenate([np.c_[i, i + m, i + 1], np.c_[i + 1, i + m, i + m + 1]])
    F = F[:, ::-1] if flip else F
    return X.reshape(-1, 2), np.c_[U.ravel(), Vv.ravel()], np.c_[np.tile(INK[ink], (X.shape[0] * m, 1)), np.repeat(a, m)], F


_AL, _AC, _O = np.array([-0.5759, 0.8175]), np.array([0.8175, 0.5759]), np.array([424.0, 141.2])
RW = lambda *q: np.array(
    [_O + _AL * u + _AC * m for u, m in q]
)  # the old runway: u along it from the middle of the infield (towards T11 +, T14 -), m across

SLAB = [
    (("cloud", P, w, "mud", k), dict(fade=1.6, long=0.6, step=0.8))
    for P, w, k in (
        ([(-143.0, -211.6), (-150.0, -214.1), (-157.0, -216.4)], 1.5, 0.60),
        ([(-163.0, -218.0), (-169.0, -219.8)], 1.1, 0.45),
        ([(-178.0, -222.0), (-186.0, -223.9)], 1.3, 0.50),
    )
]  # mud on the slab's edge behind the fence before T1 (race 2024 from the air)


def path_edges(paths, grass, near, seed=71):
    """the dirt the grass leaves on the service roads: a brown rim along their edges, now half a metre, now more than a metre wide, here and there none (sprint 2024 from the air, frames 43, 58 and 72);
    round the island inside T9 and T10 it is thick"""
    import shapely

    r = np.random.default_rng(seed)
    o = []
    paths = paths.intersection(near)
    shapely.prepare(paths)
    e = shapely.line_merge(
        shapely.union_all([p.boundary for p in shapely.get_parts(paths)]).intersection(grass.buffer(0.07)).simplify(0.03)
    )
    for g in shapely.get_parts(e):
        if g.geom_type != "LineString" or g.length < 7:
            continue
        x = r.uniform(0, 3)
        while x < g.length - 4:
            L = r.uniform(12, 34)
            y = min(g.length, x + L)
            t = np.linspace(x, y, max(3, int((y - x) / 2.2) + 1))
            P = shapely.get_coordinates(shapely.line_interpolate_point(g, t))
            m = len(P) // 2
            d = P[m] - P[m - 1]
            d /= np.linalg.norm(d) + 1e-9
            n = np.array([-d[1], d[0]])
            rich = np.hypot(*(P[m] - np.array([245.0, 197.0]))) < 38
            left = paths.contains(shapely.Point(P[m] + n * 0.5))
            q = P[m] + n * (0.5 if left else -0.5)
            if (rich or r.random() < 0.78) and paths.contains(shapely.Point(q)):
                o.append(
                    (
                        (
                            "moss",
                            P,
                            r.uniform(0.8, 1.35) if rich else r.uniform(0.55, 1.25),
                            "mud",
                            0.80 if rich else r.uniform(0.42, 0.62),
                        ),
                        dict(fade=3.0, side=-0.03, at=r.random(), long=r.uniform(0.9, 1.5), flip=not left, step=2.0),
                    )
                )
            x = y - (2.0 if r.random() < 0.7 else -r.uniform(1, 7))
    return o


def places(wall, lap, dusty=()):
    """all the marks. wall(id): a wall's front line in true metres; lap(s, D): points along the lap, D from its middle; dusty: (point, way out onto the asphalt, width) of every gravel track's end"""
    o = []
    add = lambda *q, **k: o.append((q, k))
    # T14's run-off (race start, 2024, from above): old painted fields blacked out in pieces, paler ones between them, tar in the seams
    for P, w, ink, k in (
        ([(791.0, -375.4), (799.8, -372.9)], 2.2, "seal", 0.50),
        ([(783.0, -381.4), (792.0, -381.4)], 4.5, "seal", 0.44),
        ([(792.7, -381.7), (800.0, -381.5)], 2.0, "seal", 0.52),
        ([(800.2, -380.0), (807.4, -378.0)], 2.6, "seal", 0.40),
        ([(768.0, -381.5), (771.7, -384.1), (779.8, -386.9)], 3.0, "seal", 0.46),
        ([(771.5, -373.2), (780.2, -374.6)], 2.4, "seal", 0.36),
        ([(758.8, -378.3), (773.3, -385.0), (778.5, -388.0), (787.3, -391.7)], 4.5, "seal", 0.30),
        ([(821.0, -367.2), (827.4, -368.0)], 5.0, "seal", 0.24),
        ([(807.0, -347.4), (811.6, -345.2)], 4.0, "seal", 0.24),
    ):
        add("panel", P, w, ink, k)
    # what lies between them is one worn grey floor under broad dark clouds with no edge, not pale bars (lap 1 of 2024 from the air, frames 26 and 37)
    for i, (P, w, k) in enumerate(
        (
            ([(748.0, -365.0), (760.0, -369.8), (771.0, -374.4), (781.0, -380.0)], 7.5, 0.40),
            ([(772.0, -390.6), (783.0, -388.0), (797.0, -386.4)], 7.0, 0.44),
            ([(774.0, -381.6), (785.0, -380.4), (796.0, -377.6)], 5.6, 0.42),
            ([(786.0, -376.2), (801.0, -373.4)], 4.6, 0.36),
            ([(793.0, -386.0), (809.0, -381.0)], 6.0, 0.30),
            ([(781.0, -395.4), (796.0, -393.0), (811.0, -386.6)], 6.0, 0.26),
        )
    ):
        add("cloud", P, w, "seal", k, fade=5.0, at=0.17 * i, long=1.5)
    for i, (P, w, k) in enumerate(
        (
            ([(761.0, -376.0), (774.0, -382.4)], 4.6, 0.055),
            ([(772.0, -389.4), (781.5, -395.0)], 5.0, 0.060),
            ([(792.0, -383.6), (802.0, -382.2)], 4.2, 0.050),
            ([(788.0, -370.8), (799.0, -368.6)], 3.6, 0.050),
        )
    ):
        add("cloud", P, w, "pale", k, fade=4.0, at=0.23 * i, long=1.8)
    add("joint", [(782.0, -372.4), (792.4, -365.7), (807.3, -355.5)], 1.7, "pale", 0.34, fade=2.5, long=1.6)
    add("joint", [(799.7, -376.9), (807.0, -375.7)], 1.1, "pale", 0.30, fade=1.0, at=0.3)
    add("joint", [(777.8, -387.3), (786.5, -387.9), (794.0, -388.5)], 1.5, "seal", 0.62, fade=1.5, at=0.55)
    add("joint", [(783.6, -365.9), (796.7, -363.5), (808.4, -361.6)], 1.5, "seal", 0.55, fade=2.0, at=0.1)
    for P, w, k in (
        ([(826.6, -380.7), (827.1, -388.4), (825.4, -393.5)], 1.2, 0.30),
        ([(820.9, -377.2), (820.7, -381.9), (813.6, -375.7)], 0.9, 0.22),
        ([(822.5, -387.6), (819.5, -392.2)], 0.9, 0.26),
    ):
        add("scuff", P, w, "pale", k, long=1.6, step=0.6)
    add("cloud", [(824.7, -369.2), (827.1, -378.4), (815.4, -376.9)], 2.6, "seal", 0.42, step=0.8)
    add("streak", [(772.0, -389.0), (790.0, -396.0), (806.0, -393.0), (818.0, -381.0)], 4.0, "seal", 0.34, fade=8)
    add("streak", [(760.0, -371.0), (776.0, -370.5), (790.0, -371.5), (803.0, -368.0)], 3.0, "seal", 0.30, fade=6, at=0.4)
    # T6's exit and T1: rubber smeared over the run-off, long faint streaks along the old asphalt outside the hairpin (race start and lap 1 from above)
    add("streak", [(-394.6, 380.6), (-396.6, 375.6), (-399.0, 370.0)], 2.4, "rubber", 0.34, fade=4.0, step=0.8, at=0.2, long=0.5)
    add("scuff", [(-388.0, 383.0), (-397.0, 372.5), (-402.5, 361.0)], 1.8, "rubber", 0.30, step=0.8, at=0.5)
    for a, b, d0, d1, w, ink, k, x in (
        (548, 612, 19.5, 23.5, 4.5, "seal", 0.30, 0.0),
        (600, 676, 21.0, 17.5, 4.0, "seal", 0.32, 0.4),
        (640, 700, 26.0, 22.0, 3.0, "pale", 0.16, 0.7),
        (505, 570, 15.0, 21.0, 3.4, "seal", 0.26, 0.2),
    ):
        t = np.linspace(0, 1, 9)
        add("streak", lap(a + (b - a) * t, d0 + (d1 - d0) * t), w, ink, k, fade=14.0, at=x)
    # T1: grit carried out of the gravel by the marshals' cars, two fading wheel lines at each of the three ways in (race and sprint 2024 from the air)
    for P, k, x in (
        ([(-381.0, -145.2), (-373.0, -140.0), (-366.0, -136.0), (-358.0, -132.4), (-350.0, -129.8)], 0.52, 0.1),
        ([(-345.5, -76.9), (-336.0, -80.4), (-328.0, -84.0), (-318.0, -90.0), (-309.5, -96.0)], 0.46, 0.5),
        ([(-249.0, -77.2), (-244.8, -84.2), (-240.0, -92.0), (-233.6, -98.6), (-225.5, -104.5)], 0.44, 0.8),
    ):
        add("skid", P, 2.45, "dust", k, fade=9.0, at=x)
    # T6's exit: what the rain washes across the run-off, pale and dark by turns, square to the lap (sprint lap 16 of 2024 from the air, frames 46-62)
    r_ = np.random.default_rng(53)
    x = 1642.0
    while x < 1782.0:
        d0, d1 = 9.8 + r_.uniform(0, 1.2), 9.8 + r_.uniform(4.2, 7.6)
        t = np.linspace(0, 1, 5)
        add(
            "streak",
            lap(x + r_.uniform(-1.4, 1.4) * t, d0 + (d1 - d0) * t),
            r_.uniform(1.4, 3.4),
            "pale" if r_.random() < 0.55 else "seal",
            r_.uniform(0.09, 0.19),
            fade=1.8,
            at=r_.random(),
            long=0.35,
            step=0.9,
        )
        x += r_.uniform(2.2, 6.0)
    # T10's exit: earth and rubber dragged along the dusty asphalt behind the painted fields, drifting outwards with the cars (sprint lap 1 of 2024 from the air, frame 33)
    r_ = np.random.default_rng(57)
    for i in range(30):
        a, L = r_.uniform(2688, 2812), r_.uniform(16, 46)
        d0 = r_.uniform(11.8, 17.5)
        d1 = min(19.8, d0 + L * r_.uniform(0.03, 0.13))
        t = np.linspace(0, 1, 7)
        add(
            "streak",
            lap(a + L * t, -(7.2 + d0 + (d1 - d0) * t)),
            r_.uniform(1.0, 2.8),
            "mud" if r_.random() < 0.72 else "seal",
            r_.uniform(0.26, 0.48),
            fade=0.3 * L,
            at=r_.random(),
            long=r_.uniform(0.5, 1.0),
        )
    for i in range(34):
        a, d = r_.uniform(2690, 2838), r_.uniform(12.2, 18.8)
        add(
            "cloud",
            lap(a + r_.uniform(4, 9) * np.linspace(0, 1, 4), -(7.2 + d) * np.ones(4)),
            r_.uniform(1.4, 3.8),
            "mud" if r_.random() < 0.8 else "seal",
            r_.uniform(0.26, 0.50),
            fade=2.0,
            at=r_.random(),
            long=0.5,
            step=0.9,
        )
    for a, b in ((2700, 2738), (2742, 2790), (2796, 2842)):
        t = np.linspace(0, 1, 9)
        add("streak", lap(a + (b - a) * t, -(7.2 + 19.4) * np.ones(9)), 1.7, "mud", 0.50, fade=6.0, at=r_.random(), long=0.7)
    # the old runway: black moss at the foot of its walls, in tongues up to two metres deep; rain and dirt washed down on the other side
    r = np.random.default_rng(41)
    al = lambda P: (P - _O) @ _AL

    def feet(ids, ink, k, lo, hi, flip, kind="moss", keep=1.0, long=1.0, span=(-1e9, 1e9)):
        for i in ids:
            P = wall(i)
            if P is None:
                continue
            P = P[np.argsort(al(P))]
            u = al(P)
            a, b = max(u[0], span[0]), min(u[-1], span[1])
            x = a
            while x < b - 2:
                L = r.uniform(22, 58)
                y = min(b, x + L) if b - x - L > 10 else b
                if r.random() < keep:
                    t = np.linspace(x, y, max(3, int((y - x) / 6)))
                    w = r.uniform(lo, hi)
                    add(
                        kind,
                        np.c_[np.interp(t, u, P[:, 0]), np.interp(t, u, P[:, 1])],
                        w,
                        ink,
                        k * r.uniform(0.8, 1.05),
                        fade=3.0,
                        side=-0.06,
                        at=r.random(),
                        long=long * r.uniform(0.8, 1.3),
                        flip=flip,
                    )
                if y >= b:
                    break
                x = y - (2.5 if keep > 0.9 else -r.uniform(3, 16))

    feet(("R31_T14_b", "R30_T14_a_4", "R30_T14_a_3", "R30_T14_a_2"), "moss", 0.86, 1.3, 2.9, False)
    feet(("R30_T14_a", "X7_bs_in", "R29_BS_b_2", "R29_BS_b"), "moss", 0.74, 0.8, 1.8, False, keep=0.8)
    feet(("BS_runway_l",), "damp", 0.62, 2.2, 3.4, True, kind="rain", long=1.3)
    feet(("BS_runway_l",), "moss", 0.66, 0.5, 1.1, True, keep=0.7)
    feet(("RW_left", "X4_link11", "RW_left_2"), "moss", 0.82, 0.9, 2.2, True, keep=0.78, span=(120, 598))
    feet(("RW_left", "RW_left_2"), "damp", 0.42, 1.8, 3.0, True, kind="rain", keep=0.6, span=(70, 598))
    # where the marshals' gravel tracks reach the asphalt: dust carried out in a tongue
    for c, d, w in dusty:
        if np.hypot(c[0] - 778.0, c[1] + 397.0) < 16:
            continue  # at T14 the gravel ends clean at the asphalt
        n = np.array([-d[1], d[0]])
        L = 2.2 + 1.1 * w
        add(
            "dust",
            [c - d * 0.5, c + d * L * 0.5 + n * 0.25, c + d * L],
            w * 1.25,
            "dust",
            0.46,
            fade=0.62 * L,
            taper=0.25,
            at=r.random(),
            step=0.8,
            long=0.8,
        )
    return o


def build(places_, at, keep=None):
    """V (true x, y, height), UV, RGBA, F of all marks together. at(P): the drawn ground's height there; keep(P): where a mark may show"""
    V, T, C, F, n = [], [], [], [], 0
    for i, (q, k) in enumerate(places_):
        P, uv, c, f = ribbon(*q, **k)
        z = at(P) + 0.006 + 0.0012 * (i % 4)  # marks that lie over one another: each a hair higher
        if keep is not None:
            c[:, 3] *= keep(P)
        V.append(np.c_[P, z])
        T.append(uv)
        C.append(c)
        F.append(f + n)
        n += len(P)
    return np.concatenate(V), np.concatenate(T), np.concatenate(C), np.concatenate(F)


if __name__ == "__main__":
    import sys
    from PIL import Image

    a = atlas()
    g = np.full((*a.shape, 3), 120.0)
    d = a[..., None]
    Image.fromarray((g * (1 - d) + d * np.array([25, 25, 28])).astype(np.uint8)).save(sys.argv[1])
    print(len(picture()))
