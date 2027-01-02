"""How uneven real ground is: the slow changes of tone over every surface, as large as fifteen 2024 helicopter and practice shots show them (grass, gravel and concrete raised after measuring patch by patch on twenty more, tools/hue.py).
Grass: fresh green and brown patches of 6-40 m, soil showing through along paths, gravel and walls. Asphalt and gravel: wear along the driving direction, a darker
rim of dirt where they meet the grass. Concrete: patches of 5-25 m, dirty rims. All of it soft: nothing here ever has an outline.
Everything is written as what the eye sees (1.06 = 6 % paler on the screen); colour turns it into the linear factor a vertex colour needs."""

import numpy as np

GAMMA = 2.4


def wnoise(seed, cell_m, P):
    """smooth value noise at world points P (n, 2), features ~cell_m; tileless (hash of the lattice); mean 0, spread 1"""
    q = P / cell_m
    i = np.floor(q).astype(np.int64)
    f = q - i
    f = f * f * f * (f * (f * 6 - 15) + 10)

    def h(ix, iy):
        x = (ix * 374761393 + iy * 668265263 + seed * 2147483647) & 0xFFFFFFFF
        x = ((x ^ (x >> 13)) * 1274126177) & 0xFFFFFFFF
        return ((x ^ (x >> 16)) & 0xFFFF) / 65535.0

    a, b, c, d = h(i[:, 0], i[:, 1]), h(i[:, 0] + 1, i[:, 1]), h(i[:, 0], i[:, 1] + 1), h(i[:, 0] + 1, i[:, 1] + 1)
    return ((a * (1 - f[:, 0]) + b * f[:, 0]) * (1 - f[:, 1]) + (c * (1 - f[:, 0]) + d * f[:, 0]) * f[:, 1] - 0.5) / 0.205


def soft(seed, cell_m, P):
    """the same with the lattice hidden: three layers, each turned by its own angle, their sizes a little apart"""
    o = 0.0
    for k, f in enumerate((1.0, 0.83, 1.19)):
        a = seed * 0.7548 + 0.37 + k * 1.9
        c, s = np.cos(a), np.sin(a)
        o = o + wnoise(seed + 50 * k, cell_m * f, np.c_[P[:, 0] * c - P[:, 1] * s, P[:, 0] * s + P[:, 1] * c])
    return o / 1.732


def step(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# how far each size of patch spreads the tone (per cent on the screen): patch size m -> spread; the smallest only where the ground has points close enough (near)
TONE = {
    "grass": ((46, 3.3), (15, 4.4), (6.5, 4.0)),
    "lawn": ((30, 3.0), (11, 3.8), (6, 3.0)),
    "runoff": ((46, 3.2), (14, 4.4), (6, 3.8)),
    "gravel": ((42, 2.2), (14, 1.4), (5, 1.4)),
    "concrete": ((30, 3.3), (11, 4.6), (5, 3.8)),
    "yard": ((30, 2.4), (11, 2.6), (6, 2.0)),
    "runway": ((36, 3.0), (13, 3.4), (6, 2.6)),
    "dusty": ((22, 2.0), (12, 2.8), (5, 4.2)),
    "slab": ((26, 1.8), (9, 1.6), (5, 1.0)),
    "paving": ((26, 1.8), (9, 1.6), (5, 1.2)),
    "paint": ((24, 1.0), (9, 1.0), (5, 0.8)),
    "pit": ((30, 1.4), (10, 1.6), (5, 1.0)),
    "mint": ((13, 3.4), (6, 3.6), (3, 2.6)),
}
STREAK = {
    "runoff": 8.0,
    "gravel": 3.4,
    "runway": 4.6,
    "dusty": 10.5,
    "concrete": 4.6,
    "paint": 1.1,
}  # wear along the driving direction, per cent
RIM = {
    "runoff": 0.085,
    "gravel": 0.055,
    "concrete": 0.075,
    "dusty": 0.10,
    "runway": 0.11,
    "yard": 0.05,
    "slab": 0.03,
    "paving": 0.03,
    "paint": 0.05,
}  # the dirt along the edge, darker by at most this
WARM = {
    "runoff": 0.45,
    "gravel": 0.35,
    "concrete": 0.7,
    "dusty": 0.5,
    "yard": 0.35,
    "runway": 0.5,
    "slab": 0.3,
    "paving": 0.3,
    "paint": 0.0,
}  # dusty here, washed clean there: red up and blue down, per cent


def seen(P, kind, rim, wall=None, along=None, near=None, mid=None):
    """what the eye sees at P against the plain surface, (n, 3). rim: metres to the edge between paved and soft ground; wall: metres to the next barrier; along: (metres along the
    lap, metres to its side) for wear in the driving direction; near, mid: 0..1, whether the
    ground's points are close enough here for the patches of 5-7 m and of 9-17 m"""
    n = len(P)
    near = np.ones(n) if near is None else near
    mid = np.maximum(near, 0 if mid is None else mid)
    mid = 0.25 + 0.75 * mid
    z = np.zeros(n)
    for j, (cell, a) in enumerate(TONE.get(kind, ())):
        z += a * soft(100 + 7 * j, cell, P) * (1.0 if j == 0 else mid if j == 1 else near)
    if along is not None and kind in STREAK:
        s, d, w = along
        z += w * near * STREAK[kind] * (soft(301, 1.0, np.c_[s / 74.0, d / 3.6]) + 0.7 * soft(302, 1.0, np.c_[s / 40.0, d / 2.2])) / 1.2
    c = np.repeat((1 + z / 100.0)[:, None], 3, 1)
    if kind in ("grass", "lawn"):
        k = 1.0 if kind == "grass" else 0.80
        f = 0.52 * soft(401, 30.0, P) + 0.44 * soft(402, 11.0, P) * mid + 0.42 * soft(403, 5.5, P) * near
        fresh, brown = (0.95 if kind == "grass" else 0.80) * step(f, -0.1, 2.7), (1.75 if kind == "grass" else 0.92) * step(-f, 0.1, 2.7)
        c *= 1 + fresh[:, None] * np.array([-0.135, 0.005, -0.31]) + brown[:, None] * np.array([0.020, -0.050, 0.062])
        q = k * step(soft(404, 17.0, P) * mid + 0.5 * soft(405, 6.0, P) * near, 0.7, 3.0)
        c *= 1 + q[:, None] * np.array([0.13, 0.08, 0.10])  # a few dry, straw-coloured spots
        m = 0.55 + 0.45 * np.clip(soft(406, 9.0, P), -1, 1)
        e = np.clip(1 - rim / 3.0, 0, 1) ** 1.4 * m
        c *= 1 - k * e[:, None] * np.array(
            [0.095, 0.075, 0.130]
        )  # ranker and darker beside paths and gravel (green, not brown: sprint 2024 from the air, T6 and T8)
        if wall is not None:
            c *= 1 - k * (np.clip(1 - wall / 3.4, 0, 1) * 0.75 * m * (1 - 0.6 * e))[:, None] * np.array(
                [0.085, 0.165, 0.10]
            )  # soil showing through along the walls
    elif (
        kind == "mint"
    ):  # the painted blocks: washed almost white here, their green still full there (sprint 2024 from the air, T8 and T11)
        g = step(soft(411, 9.0, P) + 0.6 * soft(412, 3.6, P), -0.6, 1.5)
        c *= 1 + g[:, None] * np.array([-0.17, -0.07, -0.10])
    else:
        h = WARM.get(kind, 0) * (soft(501, 24.0, P) + 0.6 * soft(502, 8.0, P) * near) / 100.0
        c *= 1 + h[:, None] * np.array([1.0, 0.15, -1.5])
        m = 0.62 + 0.38 * np.clip(soft(503, 8.0, P), -1.2, 1)
        e = np.clip(1 - rim / 2.2, 0, 1) ** 1.3 * m * RIM.get(kind, 0)
        c *= 1 - e[:, None] * np.array([1.0, 1.0, 1.06])
    return c


def colour(P, kind, **k):
    """the linear factor for a vertex colour"""
    return np.clip(seen(P, kind, **k), 0.5, 1.4) ** GAMMA


LOW_U, LOW_M = (
    [
        -420.0,
        -380.0,
        -350.0,
        -300.0,
        -240.0,
        -200.0,
        -165.0,
        -130.0,
        -60.0,
        62.0,
        150.0,
        250.0,
        300.0,
        350.0,
        440.0,
        500.0,
        550.0,
        601.0,
        740.0,
    ],
    [7.11, 7.52, 7.83, 8.25, 8.62, 8.85, 9.12, 9.38, 9.50, 9.50, 9.52, 9.42, 9.20, 9.00, 8.98, 9.30, 9.95, 10.35, 10.40],
)  # the runway's low wall on the lap's side: metres from its middle line, by metres along it


def runway(P):
    """rain that stands on the old runway beside T10-T11 (three helicopter shots of 2024): one dark band of changing width along its wall, and one winding stain where the link road crosses to T11; what the eye sees, (n,)"""
    q = P - np.array([424.0, 141.2])
    u, m = q @ np.array([-0.5759, 0.8175]), q @ np.array([0.8175, 0.5759]) + 10.5
    edge = 10.5 - np.interp(u, LOW_U, LOW_M)
    far = 21.0 - m
    m = m - edge
    on = step(u, 120, 175) * step(-u, -640, -600) * (np.abs(far - 10.5) < 11.5)
    w = 0.7 + 2.6 * np.clip(0.45 + 0.5 * soft(617, 19.0, P) + 0.12 * soft(618, 6.0, P), 0, 1.5)
    band = 0.15 * np.clip(1.25 - np.maximum(m, 0) / w, 0, 1) ** 0.8
    trail = (
        0.22
        * step(-np.abs(m - 7.5 - 4.0 * np.sin(u / 11.0) - 1.2 * soft(620, 9.0, P)), -1.3, -0.3)
        * step(u, 372, 392)
        * step(-u, -452, -430)
    )
    moss = (
        0.11
        * step(-u, 30, 80)
        * step(u, -556, -546)
        * step(-np.abs(far - 10.5), -11.5, -10.6)
        * np.clip(
            1.25
            - np.minimum(np.abs(m), np.abs(far))
            / (0.45 + 1.5 * np.clip(0.4 + 0.55 * soft(622, 7.0, P) + 0.25 * soft(623, 2.4, P), 0, 1.4)),
            0,
            1,
        )
    )  # (sprint from the air) black moss and dirt along the feet of both walls on the way to T14
    return (1 - on * np.maximum(band, trail)) * (1 - moss)


APRON = (804.0, -376.0, 52.0)  # T14's run-off: middle and reach, true metres


def apron(P):
    """T14's old run-off (two race shots of 2024, one from above): paint of earlier years blacked over in broad dark fields along the bend, and the pale rings cars left turning round; what the eye sees, (n,)"""
    x, y, r = APRON
    on = step(-np.hypot(P[:, 0] - x, P[:, 1] - y), -r, -r + 9.0)
    q = P - np.array([783.0, -336.0])
    d, w = np.hypot(q[:, 0], q[:, 1]), np.arctan2(q[:, 1], q[:, 0]) * 42.0
    on = on * step(d, 26.0, 32.0)
    f = soft(631, 1.0, np.c_[w / 13.0, d / 6.0]) + 0.45 * soft(632, 4.6, P)
    z = -0.062 * np.clip(f, -1.3, 2.0)
    for cx, cy, a, b, tone in ((806.0, -386.0, 9.0, 0.6, 0.10), (809.0, -384.0, 17.0, 1.4, 0.09), (779.0, -369.0, 14.0, 0.9, 0.08)):
        e = np.hypot(P[:, 0] - cx, P[:, 1] - cy) - a - b * soft(int(640 + a), 12.0, P)
        z = z + tone * np.clip(1 - np.abs(e) / 3.0, 0, 1) ** 1.6 * np.clip(0.7 + 0.35 * soft(int(660 + a), 16.0, P), 0, 1.2)
    return 1 + on * z


def tile(img, name, tile_m, seed=7):
    """a ground picture (n, n, 3; 0..1 as seen) with the smallest changes put back, 0.6-4 m wide, soft and without anything one would find again in the next tile"""
    from scipy.ndimage import gaussian_filter as G

    r = np.random.default_rng(seed + len(name))
    n = len(img)

    def cl(m):
        q = G(r.standard_normal((n, n)), m / tile_m * n / 2.6, mode="wrap")
        q = (q - q.mean()) / q.std()
        return np.tanh(q * 0.8) / 0.62

    sizes = {
        "grass": ((0.7, 1.4),),
        "lawn": ((0.7, 1.4), (1.8, 1.8)),
        "runoff": ((0.5, 1.3), (1.5, 2.0), (3.4, 1.8)),
        "concrete": ((0.4, 0.9), (0.9, 1.1), (2.0, 0.6)),
    }[name]
    f = 1 + sum(a * cl(m) for m, a in sizes) / 100.0
    out = img * f[..., None]
    if name in ("grass", "lawn"):
        h = (cl(0.8) if name == "grass" else 0.7 * cl(1.3) + 0.7 * cl(3.4))[..., None] / 100.0 * (0.8 if name == "grass" else 0.6)
        out = out * (1 + h * np.array([1.6, -0.9, 2.2]))
    else:
        h = cl(2.4)[..., None] / 100.0
        out = out * (1 + h * np.array([0.5, 0.1, -0.8]))
    return np.clip(out * (img.reshape(-1, 3).mean(0) / out.reshape(-1, 3).mean(0)), 0, 1)
