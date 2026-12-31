"""What lies on the trodden dirt at the tip of the T8 yard (2024 race from the air, laps 1-2): crates, pallets and flight cases under a torn green sheet, steel sheets, a drilled board, two rails, canvas bundles, the mesh fence round it and the lamp post.
Every piece is whole from all sides; places in true metres."""

import numpy as np
import raceweek as RW


def pallets(o, x, y, n, a=1.2, b=1.0, z=0.0, seed=0, col="wood"):
    """n pallets on each other, none quite square to the next"""
    r = np.random.default_rng(seed)
    for i in range(n):
        u, v = r.uniform(-0.05, 0.05, 2)
        q = z + i * 0.15
        for k in (-1, 0, 1):
            o.box(
                col, x + u - a / 2, x + u + a / 2, y + v + k * (b / 2 - 0.06) - 0.05, y + v + k * (b / 2 - 0.06) + 0.05, q + 0.02, q + 0.12
            )
        o.box(col, x + u - a / 2, x + u + a / 2, y + v - b / 2, y + v + b / 2, q + 0.12, q + 0.145, bottom=True)
    return z + n * 0.15


def case(o, x, y, l, w, h, z=0.0, col="black"):
    """a flight case: dark boards, metal edges, two handles"""
    o.box(col, x - l / 2, x + l / 2, y - w / 2, y + w / 2, z + 0.10, z + h, bottom=True)
    e = 0.02
    for s in (-1, 1):
        for t in (-1, 1):
            X, Y = x + s * l / 2, y + t * w / 2
            o.box("steel", X - e, X + e, Y - e, Y + e, z + 0.09, z + h + 0.01)
        o.box("steel", x - l / 2, x + l / 2, y + s * w / 2 - e, y + s * w / 2 + e, z + h - 0.02, z + h + 0.015)
        o.box("steel", x + s * l / 2 - e, x + s * l / 2 + e, y - w / 2, y + w / 2, z + h - 0.02, z + h + 0.015)
        [
            o.box(
                "dark",
                x + s * (l / 2 - 0.12) - 0.05,
                x + s * (l / 2 - 0.12) + 0.05,
                y + t * (w / 2 - 0.12) - 0.05,
                y + t * (w / 2 - 0.12) + 0.05,
                z,
                z + 0.10,
            )
            for t in (-1, 1)
        ]


def cage(o, x, y, l, w, h, fill="dark", z=0.0):
    """a steel frame on short legs with boards leaning in it"""
    C = [(x + s * l / 2, y + t * w / 2) for s, t in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    for (a, b), (c, d) in zip(C, C[1:] + C[:1]):
        o.beam("steel", (a, b, z), (a, b, z + h), 0.05)
        [o.beam("steel", (a, b, z + q), (c, d, z + q), 0.045) for q in (0.14, h - 0.02)]
    for t in np.linspace(-w / 2 + 0.12, w / 2 - 0.12, 4):
        o.box(fill, x - l / 2 + 0.08, x + l / 2 - 0.08, y + t - 0.03, y + t + 0.03, z + 0.17, z + h - 0.10)


def blob(o, x, y, a, b, h, col, seed, z=0.0, n=14, m=6):
    """a soft lump: something under canvas, tied"""
    r = np.random.default_rng(seed)
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    ph = np.linspace(0, np.pi / 2, m)
    w = 1 + 0.10 * np.sin(3 * th + seed) + 0.07 * np.sin(5 * th + 2 * seed)
    G = []
    for p in ph:
        k = np.cos(p) ** 0.55
        q = 1 + r.normal(0, 0.035, n)
        G.append(
            np.c_[
                x + a / 2 * k * w * q * np.cos(th),
                y + b / 2 * k * w * q * np.sin(th),
                np.full(n, z) + h * np.sin(p) ** 0.8 * (1 + r.normal(0, 0.03, n)),
            ]
        )
    P = np.array(G)
    cloth(o, np.concatenate([P, P[:, :1]], 1), col, (x, y, z))


def cloth(o, P, col, mid):
    """a grid of points as one soft surface that looks away from `mid`; its underside is the same cloth"""
    nx, ny = P.shape[:2]
    N = np.cross(np.gradient(P, axis=0), np.gradient(P, axis=1))
    N /= np.linalg.norm(N, axis=-1, keepdims=True) + 1e-9
    g = (N * (P - np.array(mid, float) + (0, 0, 0.5))).sum(-1).mean()
    N = N if g > 0 else -N
    Q = o.P(P.reshape(-1, 3))
    q0 = o.P([(0, 0, 0)])[0]
    n = o.P(N.reshape(-1, 3)) - q0
    I = np.arange(nx * ny).reshape(nx, ny)
    a, b, c, d = I[:-1, :-1].ravel(), I[1:, :-1].ravel(), I[1:, 1:].ravel(), I[:-1, 1:].ravel()
    T = np.r_[np.c_[a, b, c], np.c_[a, c, d]]
    k = np.cross(Q[T[:, 1]] - Q[T[:, 0]], Q[T[:, 2]] - Q[T[:, 0]])
    T = T if (k * n[T[:, 0]]).sum() > 0 else T[:, ::-1]
    o.m.add("brw", Q, n, [RW.cell(col)] * len(Q), T.tolist())
    o.m.add("brw", Q - (0, 0, 0.02), -n, [RW.cell(col)] * len(Q), T[:, ::-1].tolist())


STACK = [
    (-4.6, -3.2, -2.9, -1.6, 1.25),
    (-3.0, -1.2, -3.0, -1.0, 1.75),
    (-1.0, 0.9, -2.9, -1.3, 1.95),
    (1.1, 2.6, -2.7, -1.0, 1.55),
    (2.8, 4.2, -2.4, -0.9, 1.35),
    (-4.5, -3.0, -1.4, 0.2, 1.45),
    (-2.8, -1.1, -0.8, 1.1, 2.05),
    (-0.9, 1.0, -1.1, 0.9, 2.15),
    (1.2, 2.7, -0.8, 1.0, 1.75),
    (2.9, 4.4, -0.7, 1.1, 1.50),
    (-2.6, -1.0, 1.3, 2.5, 1.35),
    (-0.8, 0.9, 1.1, 2.3, 1.55),
    (1.2, 2.8, 1.2, 2.3, 1.30),
]  # what the sheet lies on (x0, x1, y0, y1, height)
RIMS = [
    (5.2, 0.3),
    (4.9, 1.6),
    (3.9, 2.3),
    (3.3, 3.9),
    (2.3, 4.1),
    (1.5, 2.7),
    (0.2, 2.9),
    (-1.0, 2.2),
    (-2.6, 2.6),
    (-3.6, 1.5),
    (-5.2, 1.7),
    (-4.9, 0.1),
    (-5.4, -1.4),
    (-4.4, -3.0),
    (-2.4, -2.8),
    (-1.6, -3.7),
    (0.3, -3.3),
    (2.2, -3.6),
    (3.4, -2.3),
    (4.9, -2.2),
]


def heap(o):
    from scipy.ndimage import gaussian_filter, map_coordinates, maximum_filter

    r = np.random.default_rng(12)
    k = 20
    X, Y = np.meshgrid(np.arange(-7, 7, 1 / k), np.arange(-6, 6, 1 / k), indexing="ij")
    H = np.zeros(X.shape)
    for i, (x0, x1, y0, y1, h) in enumerate(STACK):
        o.box(("wood", "cream", "wood", "black")[i % 4], x0, x1, y0, y1, 0, h - 0.06)
        H = np.maximum(H, np.where((X > x0) & (X < x1) & (Y > y0) & (Y < y1), h, 0))
    # the sheet hangs between the corners: a soft skin over the stack, never below it, falling to the ground outside
    D = H.copy()
    for s in (12, 8, 5, 3):
        D = np.maximum(gaussian_filter(D, s), H + 0.02 * (H > 0))
    D = gaussian_filter(np.maximum(D, gaussian_filter(np.maximum(H, D * (H > 0)), 1.0)), 1.2)
    D = np.maximum(D, maximum_filter(H, 5) + 0.035)
    F = np.zeros(X.shape)
    for _ in range(38):  # creases, drawn from corner to corner
        c, a, l = r.uniform((-5, -3.4), (5, 3.4)), r.uniform(0, np.pi), r.uniform(1.0, 3.4)
        u, v = (X - c[0]) * np.cos(a) + (Y - c[1]) * np.sin(a), -(X - c[0]) * np.sin(a) + (Y - c[1]) * np.cos(a)
        F += r.uniform(0.06, 0.17) * np.clip(1 - np.abs(v) / r.uniform(0.12, 0.34), 0, 1) * np.exp(-((u / l) ** 4))
    R = np.array(RIMS, float)
    c = R.mean(0)
    R = R - c
    A = np.arctan2(R[:, 1], R[:, 0])
    R = R[np.argsort(A)]
    q = np.vstack([R, R[:1]])
    t = np.concatenate([np.linspace(i, i + 1, 4)[:-1] for i in range(len(R))] + [[len(R)]])
    i = np.minimum(t.astype(int), len(R) - 1)
    E = q[i] * (1 - (t - i))[:, None] + q[i + 1] * (t - i)[:, None]
    E *= (1 - 0.05 * np.sin((t - i) * np.pi))[:, None]
    f = np.linspace(0, 1, 30)[:, None, None]
    G = c + f * E[None]
    at = [(G[..., 0] + 7) * k, (G[..., 1] + 6) * k]
    z = map_coordinates(D, at, order=1) + map_coordinates(F, at, order=1) * np.clip(1.15 - f[..., 0] * 0.5, 0, 1)
    z = np.maximum(z, 0.04 + 0.05 * r.random(z.shape))
    cloth(o, np.dstack([G, z]), "tarp", (c[0], c[1], 0.4))


def tip(B, m):
    O = lambda c, d: RW.Obj(B, m, c, d)
    o = O((98.9, 218.6), 97.0)
    heap(o)
    # the front towards the lap, from the containers to the tip; then what stands beside the sheet
    cage(o, -4.7, 3.05, 1.7, 1.0, 1.05, "maroon")
    [
        pallets(o, x, 3.0 + dy, n, seed=i, col=c)
        for i, (x, dy, n, c) in enumerate(
            ((-3.2, 0.05, 5, "wood"), (-1.9, -0.10, 6, "wood"), (-0.6, 0.10, 4, "canvas"), (-3.0, -1.1, 8, "wood"))
        )
    ]
    cage(o, 0.95, 3.15, 1.8, 1.05, 1.0, "black")
    for x, y, l, w, h, z in (
        (5.6, 0.9, 1.7, 1.1, 0.85, 0),
        (5.5, 0.95, 1.6, 1.0, 1.55, 0.86),
        (5.4, -0.6, 1.5, 1.1, 1.05, 0),
        (7.1, -0.9, 1.5, 1.0, 0.75, 0),
        (7.2, -1.0, 1.3, 0.9, 1.25, 0.76),
        (5.5, -1.9, 1.4, 1.0, 0.95, 0),
    ):
        case(o, x, y, l, w, h - z if z else h, z)
    pallets(o, 8.0, 1.1, 1, 1.9, 1.3, seed=7, col="dark")
    o.box("canvas", 7.1, 8.9, 0.5, 1.7, 0.16, 0.98)
    [o.box("wood", x - 0.04, x + 0.04, 0.47, 1.73, 0.16, 1.0) for x in (7.12, 8.0, 8.88)]
    blob(o, 9.4, 0.2, 1.1, 0.8, 0.45, "blue", 3)
    [
        o.beam("steel", (4.4, y, z), (7.4, y + 0.1, z), 0.07)
        for y, z in ((2.35, 0.06), (2.5, 0.06), (2.65, 0.06), (2.42, 0.13), (2.58, 0.13))
    ]
    o.box("grey", 4.2, 6.3, 2.75, 3.6, 0.02, 0.10)
    pallets(o, 6.9, 2.6, 2, 1.4, 1.0, seed=9, col="dark")
    for i, (x, y, a, b, h) in enumerate(
        ((-5.4, 0.4, 1.9, 1.5, 1.7), (-5.2, -1.2, 1.7, 1.6, 1.45), (-4.6, 1.5, 1.5, 1.3, 1.25), (-5.9, -0.4, 1.2, 1.4, 0.9))
    ):
        blob(o, x, y, a, b, h, "canvas", 20 + i)
    q = O((114.4, 223.2), -52.0)
    [
        q.box(c, x - a / 2, x + a / 2, y - b / 2, y + b / 2, z, z + 0.05)
        for x, y, a, b, z, c in (
            (0, 0, 2.6, 1.4, 0.02, "rust"),
            (0.5, 0.25, 2.4, 1.3, 0.08, "dark"),
            (1.9, -0.2, 2.4, 1.3, 0.13, "rust"),
            (2.6, 0.15, 1.9, 1.2, 0.19, "dark"),
        )
    ]
    O((112.0, 226.2), -40.0).box("maroon", -1.0, 1.0, -0.6, 0.6, 0.02, 0.07)
    b = O((117.0, 217.8), 95.0)
    b.side("canvas", [(-2.3, 0.10), (2.3, 0.10), (2.3, 0.22), (1.2, 0.30), (-1.2, 0.30), (-2.3, 0.22)], -0.65, 0.65)
    [b.box("dark", x - 0.16, x + 0.16, y - 0.11, y + 0.11, 0.30, 0.312) for x, y in ((-0.9, -0.3), (-0.2, 0.28), (0.5, -0.25), (1.0, 0.3))]
    [b.box("wood", x - 0.06, x + 0.06, -0.7, 0.7, 0.0, 0.10) for x in (-1.6, 1.6)]
    for y in (0, 0.55):
        O((113.2, 215.2 + y), 22.0).beam("steel", (-2.6, 0, 0.07), (2.6, 0.15, 0.07), 0.09, 0.12)
    s = O((107.0, 207.8), 107.5)
    s.side("grey", [(-2.1, 2.62), (2.1, 2.66), (2.1, 2.80), (-2.1, 2.76)], -1.9, 1.7)  # a loose lid across the last containers' far ends
    # before the red container: a crate of white sacks, a wrapped stack
    p = O((95.2, 200.9), 107.0)
    p.box("canvas", -0.95, 0.95, -0.6, 0.6, 0.0, 0.85)
    p.box("dark", -0.88, 0.88, -0.53, 0.53, 0.852, 0.86)
    [blob(p, x, y, 0.7, 0.6, 0.32, "white", 40 + i, 0.84) for i, (x, y) in enumerate(((-0.45, 0.1), (0.2, -0.12), (0.5, 0.2)))]
    p = O((97.4, 198.0), 107.0)
    pallets(p, -0.2, 0.9, 8, 1.3, 1.0, seed=30, col="cream")
    pallets(p, -0.1, -0.35, 9, 1.3, 1.0, seed=31, col="cream")
    blob(p, -0.1, -1.35, 2.0, 1.5, 1.62, "offwhite", 33)
    blob(p, -0.35, 0.15, 1.9, 1.7, 1.50, "offwhite", 34)
    blob(p, -1.35, -0.4, 1.3, 1.9, 0.42, "offwhite", 35)
    # the lamp post at the first container's corner: four floodlights on a cross arm
    p = O((93.9, 211.9), 190.0)
    p.box("grey", -0.25, 0.25, -0.25, 0.25, 0, 0.12)
    p.beam("white", (0, 0, 0), (0, 0, 8.0), 0.15)
    p.beam("white", (0, -0.95, 7.9), (0, 0.95, 7.9), 0.08)
    [
        (p.box("dark", 0.02, 0.20, y - 0.20, y + 0.20, 7.94, 8.24, bottom=True), p.box("lamp", 0.20, 0.21, y - 0.17, y + 0.17, 7.97, 8.21))
        for y in (-0.8, -0.28, 0.28, 0.8)
    ]


def mesh_fence(B, m, P, h=1.95, every=2.8):
    """posts, a top bar and chain-link along the line P (the materials of the foot fence, bankside.py)"""
    import shapely

    L = shapely.LineString(P)
    n = max(2, round(L.length / every))
    s = np.linspace(0, L.length, 2 * n + 1)
    Q = B.local(np.array([L.interpolate(v).coords[0] for v in s]))
    z = np.array([B.ground(*q) for q in Q])
    for p, g in list(zip(Q, z))[::2]:
        m.prism("bfpost", [p + np.array(c) * 0.026 for c in ((-1, -1), (1, -1), (1, 1), (-1, 1))], g - 0.25, g + h + 0.04)
    for k, lo, hi in (("bfmesh", 0.04, h), ("bfpost", h - 0.02, h + 0.02), ("bfpost", 0.03, 0.06)):
        uv = np.zeros((len(Q), 2, 2))
        uv[..., 0] = s[:, None]
        uv[:, 1, 1] = hi - lo
        (k != "bfmesh" or getattr(m, "nets", False)) and m.grid(
            k, np.stack([np.c_[Q, z + lo], np.c_[Q, z + hi]], 1), uv if k == "bfmesh" else uv * 0
        )  # the netting: kit_place.site_nets


RIM = [
    (131.6, 213.7),
    (127.8, 217.5),
    (123.7, 220.9),
    (119.4, 224.0),
    (114.7, 226.7),
    (110.0, 228.9),
    (105.2, 230.6),
    (100.7, 231.5),
    (97.4, 230.3),
    (94.9, 227.8),
    (93.5, 224.6),
    (92.9, 220.8),
    (92.8, 216.8),
    (92.9, 213.0),
]
T1GATE = [
    (-77.7, -241.1),
    (-89.0, -244.3),
    (-99.3, -247.5),
    (-109.4, -250.5),
    (-121.7, -253.8),
]  # chain-link between the main stand's end and the tent before T1 (opening lap 2024 from the air)
PATH11 = [
    (186.8, 340.5),
    (184.2, 344.6),
    (180.6, 351.4),
    (176.6, 358.4),
    (172.2, 365.4),
    (167.3, 373.2),
    (163.3, 380.1),
    (159.0, 387.4),
    (154.4, 395.2),
    (148.9, 404.9),
    (144.4, 413.2),
    (140.0, 421.3),
    (135.3, 429.4),
    (130.9, 437.3),
    (126.9, 444.9),
    (124.1, 450.8),
]  # between the tyre wall and the path on the way to T11 (sprint 2024 from the air)
PATH10L = [
    (255.3, 216.9),
    (252.8, 224.5),
    (249.6, 233.1),
    (246.0, 241.5),
    (242.4, 249.9),
    (238.7, 258.2),
    (234.6, 266.2),
    (230.3, 274.2),
    (225.9, 282.0),
    (221.5, 289.9),
    (217.1, 297.8),
    (212.4, 305.5),
    (207.7, 313.1),
    (203.2, 321.0),
    (198.5, 328.6),
    (193.8, 336.4),
    (193.4, 337.3),
]  # behind the tyres before the opening after T10
PATH10R = [
    (308.4, 259.7),
    (306.3, 264.2),
    (304.7, 269.3),
    (302.5, 275.3),
    (300.5, 280.3),
    (297.8, 286.2),
    (295.5, 291.3),
    (290.3, 304.3),
    (286.5, 311.3),
    (280.0, 322.2),
    (273.4, 332.5),
    (268.4, 340.7),
    (265.3, 345.2),
    (260.4, 352.4),
    (257.7, 356.2),
    (255.3, 359.3),
    (252.8, 362.7),
    (247.9, 368.8),
    (245.1, 372.3),
    (240.8, 378.0),
]  # and outside T10
LAWN11 = [
    (2.4, 535.0),
    (16.0, 533.9),
    (32.0, 532.3),
    (46.5, 530.8),
    (61.0, 529.2),
]  # chain-link between the lawn before T12 and the brown mound (sprint lap 1 of 2024 from the air)
FENCES = [(LAWN11, 2.0, 3.2), (RIM, 1.95), (T1GATE, 2.6), (PATH11, 2.0, 4.0), (PATH10L, 2.05, 3.6), (PATH10R, 2.05, 3.6)]


def build(B, m):
    tip(B, m)
    [mesh_fence(B, m, *f) for f in FENCES]
