"""What stands behind the circuit, as its own scenery file: the plain beyond the site, the city's towers on the horizon
(east side, onboard pe_088-pf_036, pg_036-041), the viaducts, the pylons, the site's light masts.
Roads, rail and pylons: data/site_osm.json ((c) OpenStreetMap contributors, ODbL).   python backdrop.py OUT.glb TRACK_DATA.json"""

import json, sys
from pathlib import Path
import numpy as np
import shapely, shapely.wkt
from shapely.geometry import Polygon, box
import frame as FR, buildings as B
from glb_writer import W
from site_edge import OUT as OUT_

V2 = Path(__file__).resolve().parent
S = json.loads((V2.parent / "data/site_osm.json").read_text())


class M3(B.Mesh):
    """metres (east, north, up) straight into the mesh: no local axes"""


# ---- the land as it is: 7 km of real land cover (ESA WorldCover 2021, 10 m cells, data/landcover.npz) laid flat under everything, its woods standing as canopies, its built-up land as blocks
_LC = np.load(V2.parent / "data/landcover.npz")
LC, LX, LY_, LS = _LC["cls"], float(_LC["x0"]), float(_LC["y0"]), float(_LC["cell"])
_INV = np.linalg.inv(FR.MM.T)


def lc_uv(P):
    W_ = (np.asarray(P, float)[..., :2] - FR.MC) @ _INV
    return np.stack([(W_[..., 0] - LX) / (LC.shape[1] * LS), 1 - (W_[..., 1] - LY_) / (LC.shape[0] * LS)], -1)


def cover(P, k):
    """the share of land-cover class k in the 30 m round each point (true metres)"""
    from scipy.ndimage import uniform_filter

    q = _CV.setdefault(k, uniform_filter((LC == k).astype(np.float32), 3))
    W_ = (np.asarray(P, float) - FR.MC) @ _INV
    i, j = ((W_[:, 1] - LY_) / LS).astype(int), ((W_[:, 0] - LX) / LS).astype(int)
    ok = (i >= 0) & (j >= 0) & (i < LC.shape[0]) & (j < LC.shape[1])
    o = np.zeros(len(P))
    o[ok] = q[i[ok], j[ok]]
    return o


_CV = {}


def tris(g):
    """a flat shape as triangles, facing up"""
    import shapely

    T = [np.array(t.exterior.coords)[:3] for t in shapely.constrained_delaunay_triangles(g).geoms if t.area > 1e-4]
    return np.array([t if (t[1] - t[0]) @ np.array([[0, 1], [-1, 0]]) @ (t[2] - t[0]) > 0 else t[::-1] for t in T])


def flat(m, key, g, z, uv):
    T = tris(g)
    if len(T):
        V = T.reshape(-1, 2)
        V, inv = np.unique(V.round(3), axis=0, return_inverse=True)
        m.add(key, np.c_[V, np.full(len(V), z)], np.tile([0, 0, 1.0], (len(V), 1)), uv(V), inv.reshape(-1, 3))


def plain(m, site, near=420.0, zn=-0.5):
    """the flat land from the ground's edge (site_edge.py) out to 7 km, its picture the real land cover"""
    x0, y0, x1, y1 = site
    a = OUT_ - 80.0
    near = max(near, a + 120.0)
    N_ = box(x0 - near, y0 - near, x1 + near, y1 + near)
    hole = box(x0 - a + 5, y0 - a + 5, x1 + a - 5, y1 + a - 5)
    flat(m, "plain", N_.difference(hole), zn, lc_uv)
    c = np.array([(x0 + x1) / 2, (y0 + y1) / 2])
    n = 25
    e = np.concatenate(
        [
            np.linspace(a, b, n)[:-1]
            for a, b in (
                ((x0 - near, y0 - near), (x1 + near, y0 - near)),
                ((x1 + near, y0 - near), (x1 + near, y1 + near)),
                ((x1 + near, y1 + near), (x0 - near, y1 + near)),
                ((x0 - near, y1 + near), (x0 - near, y0 - near)),
            )
        ]
    )
    e = np.r_[e, e[:1]]
    d = (e - c) / np.linalg.norm(e - c, axis=1, keepdims=True)
    P = np.stack([np.c_[e, np.full(len(e), zn)]] + [np.c_[c + d * r, np.full(len(e), zn)] for r in (2600.0, 4400.0, 7000.0)], 1)
    m.grid("plain", P, lc_uv(P), flip=True)


def _spare():
    """where no wood may close: the roads, lots and track beds drawn just past the site's edge, the viaducts' decks"""
    from shapely.ops import unary_union

    if not hasattr(_spare, "g"):
        g = [Polygon(q[0], q[1:]).buffer(9.0) for q in json.loads((V2 / "beyond.json").read_text())["keep"]]
        f_ = V2 / "out/footprints.json"
        g += (
            [shapely.wkt.loads(json.loads(f_.read_text())).buffer(8.0)] if f_.exists() else []
        )  # and every building that stands there already
        g += [
            shapely.LineString(FR.to_m(np.array(f["pts"]))).buffer(17.0)
            for f in S["features"]
            if f["d"] < 2600 and f["kind"] in ("rail", "road") and f["tags"].get("bridge") in ("yes", "viaduct")
        ]
        g += [
            shapely.LineString(FR.to_m(np.array(f["pts"]))).buffer(13.0)
            for f in S["features"]
            if f["kind"] == "road" and f["tags"].get("highway") in ("motorway", "trunk", "primary")
        ]
        _spare.g = unary_union(g)
        shapely.prepare(_spare.g)
    return _spare.g


def _clear(mid, cell):
    """no wood on a road, a lot, water or a building of the drawn ground: judged by the whole cell"""
    P = mid.reshape(-1, 2)
    n = np.abs(P - [188.0, 153.0]).max(1) < 1400
    o = np.ones(len(P), bool)
    h = cell / 2 - 5.0
    o[n] = ~shapely.intersects(_spare(), shapely.box(P[n, 0] - h, P[n, 1] - h, P[n, 0] + h, P[n, 1] + h))
    return o.reshape(mid.shape[:2])


def closed(mid):
    """the woods as the 2024 helicopter shows them: from the back straight to the towers' feet one closed dark belt with a clearing here and there, a thinner one all round the north; the land-cover picture calls most of it fields"""
    import weather as WEA

    P = mid.reshape(-1, 2)
    q = P - np.array([89.0, 252.0])
    R = np.hypot(*q.T)
    b = np.degrees(np.arctan2(q[:, 0], q[:, 1]))
    n = WEA.soft(733, 330.0, P) + 0.5 * WEA.soft(734, 120.0, P)
    st = lambda x, a, c: np.clip((x - a) / (c - a), 0, 1)
    want = np.where((b > 24) & (b < 124), 1.55 * st(R, 760, 900) * st(-R, -2500, -2250) - 0.05, 0.0)
    north = (b > -80) & (b <= 24)
    want = np.where(north, 0.95 * st(R, 1150, 1400) * st(-R, -2700, -2400), want)
    o = (
        (want > 0.02)
        & (n > 1.0 - 2.2 * want)
        & (cover(P, 50) < 0.35)
        & (cover(P, 80) < 0.25)
        & ~shapely.contains_xy(_spare(), P[:, 0], P[:, 1])
    )
    return o.reshape(mid.shape[:2])


def canopy(m, site, reach=3400.0, seed=4):
    """the woods beyond the site: one uneven roof of crowns over every wooded cell, rounded off down to the ground at its edges; coarser and paler far out"""
    r = np.random.default_rng(seed)
    x0, y0, x1, y1 = site
    c = np.array([(x0 + x1) / 2, (y0 + y1) / 2])
    T = 46.0
    tot = 0
    big = 60.0
    R0 = 1500.0
    for key, cell in (("wood", 30.0), ("woodf", big)):
        g = np.arange(-3420.0, 3421.0, cell)
        X, Y = np.meshgrid(c[0] + g, c[1] + g)
        Q = np.stack([X, Y], -1)
        mid = (Q[:-1, :-1] + Q[1:, 1:]) / 2
        k = cover(mid.reshape(-1, 2), 10).reshape(mid.shape[:2])
        BC = c + (np.floor((mid - c + 3420.0) / big) + 0.5) * big - 3420.0
        nr = np.abs(BC - c).max(-1) < R0
        out = (mid[..., 0] < x0 - cell / 2) | (mid[..., 0] > x1 + cell / 2) | (mid[..., 1] < y0 - cell / 2) | (mid[..., 1] > y1 + cell / 2)
        on = (
            ((k > 0.52) | closed(mid))
            & out
            & _clear(mid, cell)
            & (nr if key == "wood" else ~nr)
            & (np.hypot(*np.moveaxis(mid - c, -1, 0)) < reach)
        )
        nb = np.zeros(X.shape, int)
        for di, dj in ((0, 0), (0, 1), (1, 0), (1, 1)):
            nb[di : X.shape[0] - 1 + di, dj : X.shape[1] - 1 + dj] += on
        rim = (nb > 0) & (nb < 4)
        Z = np.where(rim, 6.0, 9.8) + r.normal(0, 1.9, X.shape)
        Q = Q + r.uniform(-0.2, 0.2, Q.shape) * cell
        w_ = X.shape[1]
        i, j = np.nonzero(on)
        a, b, c_, d = i * w_ + j, i * w_ + j + 1, (i + 1) * w_ + j + 1, (i + 1) * w_ + j
        F = [np.c_[a, b, c_], np.c_[a, c_, d]]
        n = X.size
        V = np.c_[Q.reshape(-1, 2), Z.ravel()]
        pad = np.pad(on, 1)
        W_ = np.zeros((n, 2))
        ed = []
        for di, dj, e0, e1 in ((-1, 0, a, b), (0, 1, b, c_), (1, 0, c_, d), (0, -1, d, a)):
            s_ = ~pad[i + 1 + di, j + 1 + dj]
            p, q = e0[s_], e1[s_]
            t = V[q, :2] - V[p, :2]
            o = np.c_[t[:, 1], -t[:, 0]] / np.linalg.norm(t, axis=1, keepdims=True)
            np.add.at(W_, p, o)
            np.add.at(W_, q, o)
            ed.append((p, q))
        W_ /= np.maximum(np.linalg.norm(W_, axis=1, keepdims=True), 1e-6)
        low = np.c_[V[:, :2] + W_ * 3.2, np.full(n, -0.7)]
        UV = np.r_[V[:, :2], V[:, :2] + W_ * 7.5] / T
        V = np.r_[V, low]
        F += [np.r_[np.c_[p, p + n, q + n], np.c_[p, q + n, q]] for p, q in ed]
        F = np.concatenate(F)
        fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
        fn /= np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-9)
        N = np.zeros((2 * n, 3))
        for q in range(3):
            np.add.at(N, F[:, q], fn)
        u, inv = np.unique(F, return_inverse=True)
        N = N[u] + [0, 0, 0.35]
        N /= np.linalg.norm(N, axis=1, keepdims=True)
        m.add(key, V[u], N, UV[u], inv.reshape(-1, 3))
        tot += len(i)
    return tot


def rimline(m, site, R=4300.0, seed=9):
    """the last thing before the sky, inside the game's 5.5 km view: one ragged pale edge of far roofs and trees all round"""
    r = np.random.default_rng(seed)
    x0, y0, x1, y1 = site
    c = np.array([(x0 + x1) / 2, (y0 + y1) / 2])
    for R_, lo, hi, n, key in (
        (R, 9, 21, 1500, "haze1"),
        (R + 160, 17, 34, 1100, "haze2"),
    ):  # tree tops, no blocks: a line that rises and falls softly
        a = np.linspace(0, 2 * np.pi, n + 1)
        h = np.zeros(n)
        for w_, k_ in ((90, 1.0), (24, 0.8), (6, 0.7), (2, 0.45)):
            g_ = np.exp(-0.5 * (np.arange(-3 * w_, 3 * w_ + 1) / w_) ** 2)
            z_ = np.convolve(np.tile(r.standard_normal(n), 3), g_, "same")[n : 2 * n]
            h += k_ * z_ / z_.std()
        h = lo + (hi - lo) * np.clip(0.45 + 0.22 * h, 0, 1.15)
        h = np.r_[h, h[:1]]
        q = c + R_ * np.stack([np.cos(a), np.sin(a)], 1)
        P = np.stack([np.c_[q, np.full(n + 1, -3.0)], np.c_[q, h]], 1)
        V = np.concatenate([P[:, 0], P[:, 1]])
        z = np.arange(n)
        m.add(
            key,
            V,
            np.tile([0, 0, 1.0], (len(V), 1)),
            np.zeros((len(V), 2)),
            np.r_[np.c_[z, z + n + 2, z + 1], np.c_[z, z + n + 1, z + n + 2]],
        )

    for k in range(12):  # the haze over it: twelve pieces, each sorted on its own behind the fences
        a = np.linspace(k, k + 1, 9) / 12 * 2 * np.pi
        q = c + (R + 330) * np.stack([np.cos(a), np.sin(a)], 1)
        P = np.stack([np.c_[q, np.full(9, -3.0)], np.c_[q, np.full(9, 210.0)]], 1)
        m.grid(f"hz{k:02d}", P, np.stack([np.zeros((9, 2)), np.tile([0.99, 0.01], (9, 1))], -1), flip=True)
        V_, N_, U_, F_ = m.d[f"hz{k:02d}"][:4]
        N_[-1] = np.tile([0, 0, 1.0], (len(N_[-1]), 1))


def blocks(m, site, reach=3500.0, seed=6):
    """the built-up land: slabs of flats and houses to the east, sheds to the west and south, on a street grid as the city's (turned 22 deg)"""
    r = np.random.default_rng(seed)
    x0, y0, x1, y1 = site
    c = np.array([(x0 + x1) / 2, (y0 + y1) / 2])
    th = np.radians(22.0)
    e, f = np.array([np.cos(th), np.sin(th)]), np.array([-np.sin(th), np.cos(th)])
    n = 0
    for u in np.arange(-reach, reach, 74.0):
        for v in np.arange(-reach, reach, 52.0):
            p = c + e * u + f * v
            R_ = np.hypot(*(p - c))
            if (
                R_ > reach
                or x0 - 60 < p[0] < x1 + 60
                and y0 - 60 < p[1] < y1 + 60
                or r.random() > np.interp(R_, [1200, 2200, reach], [0.62, 0.5, 0.28])
            ):
                continue
            q = cover(np.array([p, p + e * 20, p - e * 20]), 50)
            if q.min() < 0.85 or _spare().intersects(shapely.Point(p).buffer(30.0)):
                continue
            b = np.degrees(np.arctan2(p[0] - c[0], p[1] - c[1]))
            east = 42 < b < 118
            low = -95 < b <= 42 or 118 <= b < 180
            n += 1
            if low:
                l, w_, h, key, ts = (
                    r.uniform(26, 48),
                    r.uniform(12, 24),
                    r.uniform(4.5, 7.5),
                    r.choice(["shed1", "tower1", "tower3"]),
                    24.0,
                )  # north of the circuit nothing stands over the trees (walk 500-632 s), nor past the end of the back straight (704-832 s)
            elif east:
                l, w_, h, key, ts = (
                    (56, 13, r.choice([17, 20, 32]), f"tower{r.integers(0, 4)}", 24.0)
                    if r.random() < 0.62
                    else (30, 22, r.uniform(48, 82), f"tower{r.integers(0, 4)}", 24.0)
                    if r.random() < 0.28 and R_ > 1700
                    else (r.uniform(26, 48), r.uniform(14, 26), r.uniform(6, 11), "tower1", 24.0)
                )
            else:
                l, w_, h, key, ts = (
                    (r.uniform(38, 62), r.uniform(22, 38), r.uniform(7, 12), f"shed{r.integers(0, 2)}", 24.0)
                    if r.random() < 0.7
                    else (r.uniform(30, 52), 13, r.choice([14, 17, 20]), f"tower{r.integers(0, 4)}", 24.0)
                )
            Q = [p - e * l / 2 - f * w_ / 2, p + e * l / 2 - f * w_ / 2, p + e * l / 2 + f * w_ / 2, p - e * l / 2 + f * w_ / 2]
            m.prism(key, Q, -0.7, h, tile=ts, vscale=48.0, topkey="roofs" if key[0] == "t" else "roofb" if key == "shed0" else "roofw")
    return n


# The skyline tower by tower: bearing (deg) and distance (m) from (89, 252) m, top (m), width (m), look. Bearings measured in
# 5-7 pictures each and crossed between T7, T8, T10 and T13 (pe_088, pf_012-014, pf_032-034, pg_036-040; within 0.3 deg).
# Looks: 0 cream, 1 white, 2 grey-blue, 3 sand. Nothing stands north of 42 deg or south of 118 deg (pd_020-030, pg_032).
SKYLINE = [
    (42.6, 2019, 76, 32, 0),
    (43.9, 1965, 58, 28, 0),
    (45.5, 1943, 50, 26, 0),
    (48.2, 1900, 71, 28, 0),
    (49.3, 2150, 24, 40, 1),
    (57.5, 1831, 57, 30, 3),
    (58.4, 1962, 60, 34, 3),
    (59.2, 2034, 57, 30, 3),
    (62.9, 2080, 80, 38, 0),
    (64.7, 2099, 76, 38, 0),
    (69.8, 1831, 62, 24, 1),
    (70.7, 1760, 69, 30, 1),
    (72.0, 2050, 36, 30, 3),
    (73.0, 2060, 59, 34, 3),
    (74.0, 2100, 28, 28, 3),
    (75.6, 2500, 32, 40, 1),
    (77.2, 2500, 38, 24, 1),
    (78.1, 2520, 41, 20, 1),
    (78.8, 2500, 40, 24, 1),
    (79.7, 2500, 43, 26, 1),
    (80.6, 2500, 40, 24, 0),
    (81.6, 2540, 34, 26, 0),
    (82.7, 2400, 45, 20, 3),
    (83.6, 2400, 44, 20, 3),
    (85.4, 2319, 66, 24, 1),
    (86.7, 2280, 62, 28, 1),
    (87.7, 2400, 62, 20, 1),
    (89.0, 2230, 90, 24, 2),
    (89.6, 2250, 91, 26, 1),
    (90.3, 2330, 81, 24, 2),
    (90.9, 2280, 102, 28, 1),
    (91.5, 2200, 63, 22, 2),
    (92.2, 2300, 62, 26, 1),
    (93.0, 2250, 59, 26, 1),
    (94.0, 2300, 49, 22, 0),
    (94.9, 2250, 58, 26, 1),
    (95.8, 2300, 53, 26, 1),
    (96.6, 2300, 57, 24, 1),
    (97.8, 2350, 58, 22, 1),
    (98.7, 2330, 57, 22, 0),
    (99.8, 2400, 54, 26, 1),
    (100.9, 2350, 64, 20, 0),
    (101.6, 2300, 64, 20, 1),
    (102.4, 2350, 67, 22, 0),
    (103.3, 2300, 67, 20, 0),
    (104.3, 2300, 75, 22, 2),
    (105.1, 2350, 72, 22, 0),
    (106.1, 2300, 67, 20, 0),
    (107.0, 2350, 71, 22, 2),
    (107.9, 2300, 66, 20, 0),
    (108.8, 2350, 71, 22, 2),
    (109.6, 2300, 74, 26, 2),
    (110.6, 2350, 55, 22, 0),
    (112.1, 2400, 60, 32, 2),
    (113.0, 2450, 60, 26, 0),
    (114.1, 2400, 62, 32, 2),
    (116.1, 2450, 66, 28, 2),
    (116.8, 2450, 67, 26, 2),
]

# the 2024 race film's helicopter shot over T1 (s88), the camera set on five known places: the towers it shows that the onboards could not (bearing, distance from the same point, height, width, look; 2 = in the haze, 5 = the glass tower)
SKY24 = [
    (28.1, 2601, 76, 43, 2),
    (29.1, 2598, 47, 47, 2),
    (30.1, 2596, 54, 38, 2),
    (30.9, 2594, 115, 37, 2),
    (32.0, 2592, 39, 62, 2),
    (33.7, 2588, 55, 50, 2),
    (34.7, 2587, 35, 44, 2),
    (36.3, 2584, 60, 78, 2),
    (37.8, 2582, 55, 62, 2),
    (39.2, 2581, 64, 57, 2),
    (40.5, 2580, 53, 62, 2),
    (41.4, 1930, 88, 24, 2),
    (50.3, 1932, 61, 39, 0),
    (51.6, 1934, 123, 33, 1),
    (52.8, 1936, 70, 44, 1),
    (54.3, 1938, 107, 58, 1),
    (56.5, 1942, 52, 45, 2),
    (58.8, 3599, 226, 64, 5),
    (62.3, 1956, 83, 58, 4),
    (64.3, 1963, 71, 41, 3),
    (68.4, 1977, 91, 37, 0),
    (75.2, 2008, 86, 57, 0),
]  # bearings corrected against the poles and stands in the same shot
SKY24 = [
    (b + (8.4 if b > 45 else 0.0), *q) for b, *q in SKY24
]  # the glass tower and its neighbours stand further round: the race film's opening shot, its camera set on the wing, the road and the horizon
# and tower by tower as the sprint film's helicopter saw them over T1 (two frames, the cameras set on the circuit): between 45 and 104.6 degrees these stand instead of the older ones
SKY28 = [
    (45, 2179, 61, 25, 1),
    (45.5, 2269, 80, 18, 1),
    (46.2, 2607, 51, 28, 1),
    (46.7, 2475, 109, 20, 4),
    (46.9, 2183, 99, 9, 3),
    (47.6, 2386, 58, 51, 0),
    (48.4, 2413, 46, 12, 1),
    (48.9, 2221, 59, 37, 4),
    (49.5, 2566, 53, 10, 4),
    (49.7, 2194, 42, 14, 0),
    (50.3, 2360, 52, 35, 0),
    (50.8, 2436, 60, 19, 3),
    (51.5, 2385, 53, 43, 3),
    (52.2, 2479, 60, 23, 3),
    (52.6, 2569, 54, 10, 3),
    (52.8, 2701, 47, 16, 3),
    (53.2, 2298, 53, 10, 3),
    (54, 2517, 58, 68, 3),
    (54.9, 2546, 53, 14, 1),
    (55.4, 2305, 81, 21, 4),
    (56, 2131, 58, 12, 0),
    (56.5, 2715, 82, 71, 3),
    (57.8, 2312, 54, 21, 0),
    (58.1, 2322, 42, 10, 1),
    (58.4, 2669, 66, 39, 1),
    (59, 2486, 51, 9, 2),
    (59.7, 2419, 61, 43, 3),
    (60.1, 2601, 49, 9, 4),
    (61.2, 2157, 101, 27, 0),
    (61.4, 2564, 50, 38, 4),
    (62.4, 2367, 102, 13, 0),
    (62.9, 2540, 63, 22, 0),
    (63, 2198, 94, 12, 0),
    (63.1, 2703, 72, 14, 0),
    (64.6, 2272, 84, 47, 3),
    (65.2, 2682, 32, 57, 2),
    (65.5, 2291, 25, 62, 2),
    (66.2, 2644, 78, 20, 3),
    (66.2, 3999, 158, 43, 5),
    (66.6, 2633, 83, 17, 2),
    (67.4, 2333, 83, 19, 2),
    (68.3, 2702, 77, 22, 3),
    (68.8, 2600, 52, 9, 3),
    (69.5, 2617, 64, 59, 3),
    (70.8, 2703, 47, 51, 3),
    (71.8, 2479, 24, 9, 2),
    (71.8, 2669, 38, 27, 2),
    (71.8, 3074, 12, 17, 2),
    (73.6, 2280, 63, 28, 2),
    (73.6, 2730, 74, 28, 2),
    (74.8, 2443, 22, 37, 2),
    (75.7, 2515, 43, 49, 2),
    (77, 2319, 68, 25, 1),
    (77.3, 2653, 59, 40, 2),
    (78.6, 2413, 65, 28, 2),
    (78.6, 2762, 70, 44, 0),
    (79.9, 2409, 57, 9, 2),
    (79.9, 2581, 71, 24, 1),
    (81.1, 2490, 66, 69, 2),
    (81.7, 2621, 62, 9, 2),
    (82.2, 2704, 67, 9, 3),
    (82.4, 2708, 76, 11, 1),
    (82.6, 2374, 74, 9, 1),
    (82.6, 2811, 34, 9, 0),
    (82.9, 2365, 68, 12, 3),
    (82.9, 2599, 67, 9, 1),
    (83.6, 2774, 64, 17, 2),
    (84.1, 2387, 62, 22, 1),
    (84.4, 2847, 97, 9, 0),
    (85.1, 2645, 83, 9, 2),
    (85.4, 2372, 97, 16, 0),
    (85.5, 2637, 104, 20, 0),
    (85.5, 2857, 40, 14, 2),
    (86.1, 2749, 71, 11, 0),
    (86.4, 2752, 76, 10, 0),
    (87.5, 2504, 73, 9, 1),
    (87.6, 2801, 63, 10, 1),
    (87.9, 2316, 67, 9, 1),
    (88.3, 2337, 63, 10, 3),
    (88.3, 2403, 69, 9, 1),
    (88.5, 2416, 69, 9, 1),
    (89.4, 2369, 68, 23, 2),
    (89.5, 2807, 53, 19, 0),
    (89.6, 2473, 74, 28, 3),
    (89.7, 2593, 40, 11, 2),
    (89.7, 2879, 66, 25, 3),
    (91, 2731, 69, 63, 3),
    (92.9, 2645, 48, 9, 3),
    (93.1, 2445, 53, 31, 3),
    (93.1, 2744, 55, 44, 3),
    (95.1, 2742, 59, 46, 0),
    (96.7, 2105, 30, 37, 2),
    (96.8, 2565, 37, 48, 1),
    (96.9, 2701, 47, 9, 1),
    (97, 2750, 47, 9, 1),
    (97.2, 2751, 37, 11, 0),
    (97.8, 2667, 48, 16, 1),
    (98.3, 2690, 48, 9, 1),
    (99.6, 2663, 58, 9, 1),
    (99.7, 2483, 47, 44, 0),
    (100.9, 2665, 46, 9, 3),
    (101.1, 2450, 80, 53, 0),
    (101.4, 2703, 85, 54, 3),
    (101.6, 2849, 82, 13, 3),
    (102.9, 2629, 87, 40, 3),
    (103.3, 2714, 58, 10, 3),
    (103.4, 2845, 49, 9, 2),
    (104.4, 2413, 77, 10, 3),
    (104.5, 2527, 44, 9, 2),
    (104.6, 2640, 81, 26, 3),
]


def flats(m, r, o, th, h, w0, look):
    """one tower: a comb of bays along both long sides with recesses between them, a parapet, one or two lift houses on top; the glass one plain"""
    u = np.array([np.cos(th), np.sin(th)])
    v = np.array([-u[1], u[0]])
    w_, d_ = w0 / 2, 8.0
    key = f"tower{look}"
    at = lambda x, y: o + u * x + v * y
    if look == 5:
        m.prism(
            key,
            [at(*q) for q in ((-w_, -d_ * 2), (w_, -d_ * 2), (w_, d_ * 2), (-w_, d_ * 2))],
            -1.0,
            h,
            tile=24.0,
            vscale=48.0,
            topkey="roofs",
        )
        return
    if w0 > 46:
        g = 3.0
        [
            flats(m, r, at(s * (w0 / 4 + g / 4), 0), th, h * (1 if s * (look - 1.5) > 0 else r.uniform(0.82, 0.97)), (w0 - g) / 2, look)
            for s in (-1, 1)
        ]
        return
    nb = max(2, int(round(w0 / 13.0)))
    bw = w0 / nb
    rc = min(2.6, bw * 0.24)
    P = [(-w_, -d_ + 1.8)]
    for i in range(nb):
        x = -w_ + i * bw
        P += [(x + rc / 2, -d_ + 1.8), (x + rc / 2, -d_), (x + bw - rc / 2, -d_), (x + bw - rc / 2, -d_ + 1.8)]
    P += [(w_, -d_ + 1.8)]
    P = P + [(-x, -y) for x, y in P]
    m.prism(key, [at(*q) for q in P], -1.0, h - 3.2, tile=24.0, vscale=48.0, topkey="roofs")
    q = r.uniform(0.30, 0.62)
    x0 = r.uniform(-w_ * 0.5, w_ * (0.9 - q))
    m.prism(
        key,
        [at(*c) for c in ((x0, -d_ * 0.55), (x0 + w0 * q * 0.8, -d_ * 0.55), (x0 + w0 * q * 0.8, d_ * 0.55), (x0, d_ * 0.55))],
        h - 3.2,
        h + 1.2,
        tile=24.0,
        vscale=48.0,
        topkey="roofs",
    )


def towers(m, seed=8):
    """the city's residential towers on the horizon, from the table above, and the low blocks at their feet"""
    r = np.random.default_rng(seed)
    c = np.array([89.0, 252.0])
    n = 0
    for b, R, h, w0, look in SKY28:
        b = np.radians(b)
        n += 1
        flats(m, r, c + R * np.array([np.sin(b), np.cos(b)]), -b + r.uniform(-0.12, 0.12), h, w0, look)
    for b, R, h, w0, look in [
        q for q in SKYLINE + [t for t in SKY24 if t[1] > 3000 or all(abs(t[0] - q[0]) > 0.45 for q in SKYLINE)] if not 44.8 < q[0] < 104.8
    ]:
        far = b > 104
        k = r.uniform(0.82, 1.22) if far else 1.0
        k *= min(1.0, 4100.0 / R)
        sky = any(t[0] == b and t[1] == R for t in SKY24)
        R, h, w0 = (
            R * k,
            1 + (h - 1) * k * (r.choice([0.55, 0.7, 0.85, 1.0, 1.15, 1.35]) * r.uniform(0.93, 1.07) * 0.8 if far else 1.0 if sky else 1.3),
            w0 * min(1.0, k) * (r.uniform(0.6, 1.45) if far else 1.0),
        )
        b = np.radians(b + (r.uniform(-0.25, 0.25) if far else 0.0))
        o = c + R * np.array([np.sin(b), np.cos(b)])
        th = -b + (
            r.uniform(-0.5, 0.7) if far else r.uniform(-0.15, 0.5)
        )  # (qualifying 2024 over T14: the near ones stand a third higher than the onboards let one guess)
        n += 1
        flats(m, r, o, th, h, w0, look)
    # the wide grey block south of the circuit, over the paddock's roofs (crossed from pg_067-073): two faces, a step in its top, pale in the haze
    for x0_, x1_, y0_, h, look in ((-54, -6, 0, 71, 1), (-6, 54, -9, 76, 1), (-14, 12, 6, 80, 1)):
        o = c + 1762 * np.array([np.sin(np.radians(173.9)), np.cos(np.radians(173.9))])
        m.box(f"tower{look}", o[0] + x0_, o[0] + x1_, o[1] + y0_ - 20, o[1] + y0_ + 20, -1, h, tile=24.0, topkey="roofs")
    for e in range(9):  # low town blocks at their feet
        b = np.radians(r.uniform(44, 117))
        R = r.uniform(1700, 2600)
        p = c + R * np.array([np.sin(b), np.cos(b)])
        w_, d_ = r.uniform(18, 45), r.uniform(8, 20)
        h = r.uniform(6, 11)
        m.box("tower1", p[0] - w_, p[0] + w_, p[1] - d_, p[1] + d_, -1, h, tile=24.0, topkey="roofs")
    return n


def ramped(m, P, half, top, thick, ends, key="deck"):
    """a road bridge that comes down to the ground where the road before and behind it lies there: closed sides at its ramps, piers where it stands high"""
    P = B.resample(np.asarray(P, float), 8.0)
    T = np.gradient(P, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    N = np.c_[-T[:, 1], T[:, 0]]
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    L_ = s[-1]
    r = min(130.0, L_ * 0.46)
    f = lambda x: np.clip(x, 0, 1) ** 2 * (3 - 2 * np.clip(x, 0, 1))
    z = (
        np.minimum(f(s / r) if ends[0] else 1.0, f((L_ - s) / r) if ends[1] else 1.0)
        * np.ones(len(s))
        * (min(top, 0.041 * r) if sum(ends) == 2 else top)
        - 0.42
    )
    low = np.where(z < 3.4, -1.0, z - thick)
    col = lambda a, h: np.c_[P + N * a, h]
    uv = np.stack([np.repeat(s[:, None] / 12, 2, 1), np.repeat([[0, 0.5]], len(P), 0)], -1)
    for a, sg in ((-half, 1), (half, -1)):
        Q = np.stack([col(a, z + 0.9), col(a, low)], 1)
        m.grid(key, Q if sg > 0 else Q[:, ::-1], uv, flip=False)
        Q = np.stack([col(a * 0.965, z + 0.9), col(a * 0.965, z)], 1)
        m.grid(key, Q[:, ::-1] if sg > 0 else Q, uv, flip=False)
        Q = np.stack([col(a * 0.965, z + 0.9), col(a, z + 0.9)], 1)
        m.grid(key, Q if sg > 0 else Q[:, ::-1], uv, flip=False)
    m.grid(key, np.stack([col(-half, low), col(half, low)], 1), uv, flip=False)
    m.grid("road", np.stack([col(-half, z), col(half, z)], 1), np.zeros((len(P), 2, 2)), flip=True)
    for t in np.arange(16.0, L_, 32.0):
        i = min(np.searchsorted(s, t), len(P) - 1)
        p = P[i]
        if z[i] > 3.4:
            m.box(key, p[0] - 1.1, p[0] + 1.1, p[1] - 1.1, p[1] + 1.1, -1.0, z[i] - thick + 0.02, tile=6.0, top=False)


def deck(m, P, half, top, thick, key="deck", pier=32.0, parapet=1.0):
    P = B.resample(np.asarray(P, float), 40.0) if len(P) > 2 else np.asarray(P, float)
    T = np.gradient(P, axis=0)
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    N = np.c_[-T[:, 1], T[:, 0]]
    sec = [
        (-half, top + parapet),
        (-half, top - thick * 0.5),
        (-half * 0.55, top - thick),
        (half * 0.55, top - thick),
        (half, top - thick * 0.5),
        (half, top + parapet),
    ]
    Q = np.stack([np.c_[P + N * a, np.full(len(P), z)] for a, z in sec], 1)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    for k in range(len(sec) - 1):
        m.grid(key, Q[:, k : k + 2], np.stack([np.repeat(s[:, None] / 12, 2, 1), np.repeat([[0, 0.5]], len(P), 0)], -1), flip=False)
    R = np.stack([np.c_[P - N * half, np.full(len(P), top)], np.c_[P + N * half, np.full(len(P), top)]], 1)
    m.grid("road", R, np.zeros((len(P), 2, 2)), flip=True)
    for t in np.arange(pier / 2, s[-1], pier):
        i = min(np.searchsorted(s, t), len(P) - 1)
        p = P[i]
        m.box(key, p[0] - 1.1, p[0] + 1.1, p[1] - 1.1, p[1] + 1.1, -1.0, top - thick, tile=6.0, top=False)


def viaducts(m):
    br = [f for f in S["features"] if f["tags"].get("bridge") in ("yes", "viaduct") and f["kind"] in ("rail", "road")]
    tip = [
        (FR.to_m(np.array(f["pts"], float)[[0, -1]]), f["kind"])
        for f in br
        if len(f["pts"]) > 1 and shapely.LineString(f["pts"]).length >= 60
    ]
    for f in br:
        if f["d"] > 2600:
            continue
        P = FR.to_m(np.array(f["pts"]))
        L_ = np.linalg.norm(np.diff(P, axis=0), axis=1).sum()
        if L_ < 60:
            continue
        if f["kind"] == "rail":
            deck(m, P, 4.6, 10.0, 2.2, pier=30.0)
        elif f["tags"].get("highway") in ("motorway", "motorway_link", "trunk", "primary", "secondary"):
            ends = [sum(np.linalg.norm(q - e, axis=1).min() < 6.0 for q, k in tip if k == "road") < 2 for e in (P[0], P[-1])]
            ramped(
                m, P, 4.5 if "link" in f["tags"]["highway"] or f["tags"]["highway"] == "secondary" else 8.5, 5.4, 1.6, ends
            )  # an end no other bridge goes on from comes down to the road


def beam(m, key, a, b, w):
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = b - a
    d /= np.linalg.norm(d)
    s1 = np.cross(d, [0.3, 0.2, 1.0] if abs(d[2]) > 0.95 else [0, 0, 1.0])
    s1 = s1 / np.linalg.norm(s1) * w / 2
    s2 = np.cross(d, s1)
    C = [s1 + s2, s1 - s2, -s1 - s2, -s1 + s2]
    for k in range(4):
        m._quad(key, a + C[(k + 1) % 4], a + C[k], b + C[k], b + C[(k + 1) % 4], [(0, 0)] * 4)  # the outside showing
    if w > 0.12:
        m._quad(key, *(a + q for q in C), [(0, 0)] * 4)
        m._quad(key, *(b + q for q in C[::-1]), [(0, 0)] * 4)  # both ends closed


def pylons(m):
    """lattice transmission towers, 38 m, three cross-arms"""
    n = 0
    for q in S["pylons"]:
        p = FR.to_m(np.array([q]))[0]
        n += 1
        leg = lambda sx, sy, z: np.array(
            [p[0] + sx * np.interp(z, [0, 24, 38], [3.2, 1.1, 0.5]), p[1] + sy * np.interp(z, [0, 24, 38], [3.2, 1.1, 0.5]), z]
        )
        for sx, sy in ((1, 1), (1, -1), (-1, -1), (-1, 1)):
            beam(m, "steel", leg(sx, sy, -0.5), leg(sx, sy, 24), 0.26)
            beam(m, "steel", leg(sx, sy, 24), leg(sx, sy, 38), 0.2)
        Z = [0, 7, 13.5, 19, 24, 29, 34] if np.hypot(*(p - [188, 153])) < 1700 else [0, 13, 24, 34]  # the far ones plainer
        for z0, z1 in zip(Z[:-1], Z[1:]):
            for a, b in (((1, 1), (1, -1)), ((1, -1), (-1, -1)), ((-1, -1), (-1, 1)), ((-1, 1), (1, 1))):
                beam(m, "steel", leg(*a, z0), leg(*b, z1), 0.11)
        for z, l in ((24, 7.5), (29, 6.4), (34, 5.4)):
            for sg in (-1, 1):
                e = np.array([p[0] + sg * l, p[1], z + 0.5])
                beam(m, "steel", (p[0], p[1], z + 1.6), e, 0.14)
                beam(m, "steel", (p[0], p[1], z), e, 0.14)
    return n


# the light masts: foot (working frame), height, lamp frame ("h" = two banks either side of the pole, "w" = the wide one by T10, "s" = one short arm, "p" = a bare pole).
# Feet: where a mast's lean and its shadow meet on the plan, checked on / crossed from the pole lap's frames; heights: the lamp frames in the same frames.
MASTS = [
    ((-799.8, 337.4), 30.0, "p"),
    ((-403, 5.5), 7.2, "t"),
    ((-418.9, 28.9), 5.6, "t"),
    ((-40.7, 396.8), 16.5, "w"),
    ((44.6, 408), 21.0, "h"),
    ((71, 350), 21.0, "h"),
    ((93.2, 325.8), 21.0, "h"),
    ((-191.3, 664.6), 16.3, "h"),
    ((-210.4, 693.5), 20.0, "h"),
    ((-301, 747), 17.5, "h"),
    ((-256.5, 844), 17.6, "h"),
    ((-299, 804), 15.5, "h"),
    ((-175.5, 785), 28.5, "h"),
    ((-198.2, 823.3), 17.0, "h"),
    *[
        (q, 21.0, "h")
        for q in (
            (-25.9, 728.3),
            (-4.4, 684.6),
            (15.7, 642.4),
            (36.1, 602),
            (56, 560.7),
            (89.1, 521.5),
            (122.2, 451.1),
            (162.4, 389.5),
            (194.1, 337.8),
            (229.4, 284.2),
            (262.3, 233.1),
            (295.3, 179.8),
            (328.3, 129.6),
        )
    ],
    *[
        (q, 16.0, "e")
        for q in ((288.4, 49.6), (268.2, 76.9), (248.4, 103.9), (226.8, 133.2), (206.8, 159.8), (186.4, 189.6), (166.4, 217.1))
    ],  # inside T14 (2025 aerial)
    *[(q, 15.0, "h") for q in ((118.8, 229.1), (98.7, 253.3), (73.8, 278.5), (50.6, 299.4))],  # the paddock's row (2025 aerial, pg_061-072)
    ((-63.3, 445.2), 16.5, "w"),
    ((-92.3, 491.5), 17.5, "w"),
    ((-116.8, 537.6), 18.0, "w"),
    ((-140.2, 579.2), 18.4, "w"),
    ((-165.6, 623.3), 17.0, "w"),  # behind the T10-T11 left wall (pf_041-059)
]

_LJ = json.loads((V2 / "path_lamps.json").read_text())
MASTS += [
    (tuple(np.linalg.solve(FR.MM, np.array(p) - FR.MC)), 6.5, "s")
    for key in ("T1", "T6_T9", "T10_T11", "T14", "T16", "NW", "SW")
    for p in _LJ[key]
] + [(tuple(np.linalg.solve(FR.MM, np.array(p) - FR.MC)), 3.6, "t") for p in _LJ["T5_T7"]]  # the path lamps along the outside service road
# (walk 196-242 s) the slim posts with two small lamps that go down the bank from T3's exit to T5 and on along the outside road to T6
MASTS += [(tuple(np.linalg.solve(FR.MM, np.array(p) - FR.MC)), 3.9, "b") for p in _LJ["BS"]] + [
    (tuple(np.linalg.solve(FR.MM, np.array(p) - FR.MC)), 5.6, "c") for p in [[361.73, 337.48], [449.15, 201.77]]
]  # (walk 746-830 s) the one-armed lamps along the promenade side of the service path, two camera poles behind the back straight's wall
MASTS = [q for q in MASTS if np.hypot(*(FR.to_m(np.array([q[0]], float))[0] - (48, 559))) > 4] + [
    (tuple(np.linalg.solve(FR.MM, np.array(p, float) - FR.MC)), 20.0, "h") for p in ((36.0, 573.0), (-10.0, 547.0))
]  # the two behind T12's outside, set out from the walk (586-594 s)
MASTS += [
    (tuple(np.linalg.solve(FR.MM, np.array(p) - FR.MC)), 2.8, "t")
    for p in (
        (-335.0, 14.3),
        (-344.1, 32.9),
        (-352.1, 50.5),
        (-361.0, 69.0),
        (-372.3, 85.4),
        (-377.3, 95.0),
        (-397.1, 127.6),
        (-406.4, 147.4),
        (-415.8, 164.2),
        (-425.2, 180.9),
    )
]
PIT_ROW = FR.to_m(np.array([(288.4, 49.6), (166.4, 217.1)]))
PIT_ROW = (PIT_ROW[1] - PIT_ROW[0]) / np.linalg.norm(PIT_ROW[1] - PIT_ROW[0])
UTIL = []


def drum(m, c, d, r, l, n=9):
    """a round flood lamp: dark shell, pale glass in front"""
    d = np.asarray(d, float) / np.linalg.norm(d)
    s1 = np.cross(d, [0, 0, 1.0] if abs(d[2]) < 0.95 else [1.0, 0, 0])
    s1 /= np.linalg.norm(s1)
    s2 = np.cross(s1, d)
    a = np.linspace(0, 2 * np.pi, n)
    R = np.outer(np.cos(a), s1) + np.outer(np.sin(a), s2)
    c = np.asarray(c, float)
    m.grid("steel", np.stack([c + R * 0.35 * r, c + d * l * 0.45 + R * r, c + d * l + R * r], 1)[::-1], np.zeros((n, 3, 2)))
    m.grid("white", np.stack([c + d * l * 0.97 + R * r * 0.94, c + d * l * 0.97 + R * 0.01], 1)[::-1], np.zeros((n, 2, 2)))


def lathe(m, key, c, d, prof, n=10):
    """a turned part along d from c: prof = (distance, radius) from the back to the front, the outside showing"""
    d = np.asarray(d, float) / np.linalg.norm(d)
    s1 = np.cross(d, [0, 0, 1.0] if abs(d[2]) < 0.95 else [1.0, 0, 0])
    s1 /= np.linalg.norm(s1)
    s2 = np.cross(s1, d)
    a = np.linspace(0, 2 * np.pi, n + 1)
    R = np.outer(np.cos(a), s1) + np.outer(np.sin(a), s2)
    c = np.asarray(c, float)
    m.grid(key, np.stack([c + d * l + R * max(r, 1e-3) for l, r in prof], 1)[::-1], np.zeros((n + 1, len(prof), 2)))


def bell(m, c, d):
    """a flood lamp (2018 drone film, 46-50 s): a black ribbed drum, a pale bell in front of it, the glass deep inside"""
    lathe(m, "mdark", c, d, [(-0.32, 0.0), (-0.32, 0.15), (-0.27, 0.18), (0.0, 0.18), (0.02, 0.12)], 8)
    lathe(m, "mpale", c, d, [(0.0, 0.11), (0.10, 0.155), (0.36, 0.245), (0.40, 0.265)], 10)
    lathe(m, "white", c, d, [(0.40, 0.265), (0.30, 0.20), (0.12, 0.12), (0.11, 0.0)], 10)


def mast_head(m, at, u, k):
    """the big masts' head (2018 drone film 46-50 s from right beside it; the same heads in the 2024 walk 482-594 s): two levels of a long frame, straight at the back, its front corners cut, rings round the pole, bell lamps with their boxes on the front bars, a cabinet at the back, a domed cap on a wider collar, a lightning rod"""
    up = np.array([0, 0, 1.0])
    PL = [(-2.25, -0.52), (2.25, -0.52), (2.25, 0.02), (1.72, 0.62), (-1.72, 0.62), (-2.25, 0.02)]
    z0, z1 = -1.45, -0.45
    for z in (z0, z1):
        for p, q in zip(PL, PL[1:] + PL[:1]):
            beam(m, "mpale", at(*p, z), at(*q, z), 0.085)
        for x in (-0.85, 0.85):
            beam(m, "mpale", at(x, -0.52, z), at(x, 0.62, z), 0.07)
        a = np.linspace(0, 2 * np.pi, 13)
        ring = [at(0.47 * np.cos(t), 0.47 * np.sin(t), z) for t in a]
        [beam(m, "mpale", p, q, 0.06) for p, q in zip(ring[:-1], ring[1:])]
        for x, y in ((0.85, 0.0), (-0.85, 0.0), (0.0, 0.62), (0.0, -0.52)):
            h = np.hypot(x, y)
            beam(m, "mpale", at(x * 0.45 / h, y * 0.45 / h, z), at(x, y, z), 0.06)
    for p in PL + [(-0.85, 0.62), (0.85, 0.62), (0.0, -0.52)]:
        beam(m, "mpale", at(*p, z0), at(*p, z1), 0.07)
    lathe(m, "mpale", at(0, 0, -0.55), up, [(0.0, 0.215), (0.0, 0.36), (0.72, 0.36)], 12)
    lathe(
        m,
        "mpale",
        at(0, 0, 0.12),
        -up,
        [(-0.47, 0.03), (-0.42, 0.25), (-0.27, 0.50), (-0.06, 0.70), (0.0, 0.72), (0.012, 0.70), (-0.05, 0.36)],
        12,
    )
    beam(m, "steel", at(0, 0, 0.5), at(0, 0, 2.7), 0.035)
    for x, y, z, du, dk in (
        (-2.05, 0.24, z1, -0.75, 0.75),
        (-1.35, 0.62, z1, -0.35, 1),
        (-0.55, 0.62, z1, -0.1, 1),
        (1.15, 0.62, z1, 0.25, 1),
        (1.98, 0.32, z1, 0.75, 0.75),
        (-1.55, 0.62, z0, -0.45, 1),
        (-0.35, 0.62, z0, 0.05, 1),
        (1.30, 0.62, z0, 0.2, 1),
        (2.05, 0.24, z0, 0.6, 0.8),
        (1.45, -0.52, z0, 0.35, -1),
    ):
        d = np.r_[u * du + k * dk, 0.0]
        d /= np.linalg.norm(d)
        c = at(x, y, z) + d * 0.30 + up * 0.20
        f = d - up * 0.42
        bell(m, c, f)
        s = np.r_[-d[1], d[0], 0.0]
        [beam(m, "mdark", at(x, y, z) + s * o + up * 0.03, c + s * o, 0.05) for o in (-0.21, 0.21)]
        beam(m, "mdark", at(x, y, z) - s * 0.23 + up * 0.04, at(x, y, z) + s * 0.23 + up * 0.04, 0.045)
        e = at(x, y, z) - d * 0.24 + up * 0.12
        beam(m, "mpale", e - s * 0.17, e + s * 0.17, 0.17)
    beam(m, "mpale", at(-1.6, -0.72, z0 + 0.05), at(-1.6, -0.72, z0 + 0.95), 0.44)
    beam(m, "mpale", at(-1.05, -0.70, z0 + 0.05), at(-1.05, -0.70, z0 + 0.45), 0.38)
    for x in (-1.6, -1.05):
        beam(m, "steel", at(x, -0.52, z0 + 0.3), at(x, -0.74, z0 + 0.3), 0.05)


def masts(m):
    """the site's light masts: a tapered pole and its lamp frame, square to the lap"""
    lap = B.O + B.LAP[:, :1] * B.E + B.LAP[:, 1:] * B.L
    n = 0
    for q, h_, kind in MASTS:
        p = FR.to_m(np.array([q]))[0]
        dl = np.linalg.norm(lap - p, axis=1)
        if dl.min() < 9:
            print("mast on the road?", q)
            continue
        g = float(FR.height(p[None])[0])
        n += 1
        a = np.linspace(0, 2 * np.pi, 9)
        k = lap[int(dl.argmin())] - p
        k /= np.linalg.norm(k)
        u = np.array([-k[1], k[0]])  # k to the track, u along it
        if kind == "e":
            u = PIT_ROW
            k = np.array([-u[1], u[0]])  # the pit entry's row stands square to that road, not to the lap
        thin = 0.6 if kind in "spc" else 0.5 if kind in "tb" else 1.4
        prof = (
            [(0.29, g - 0.5), (0.27, g + 1.0), (0.21, g + h_)]
            if kind == "h"
            else [(0.19 * thin, g - 0.5), ((0.09 if kind != "b" else 0.17) * thin, g + h_)]
        )  # the lap's masts half a metre thick at the foot (walk 746, 826 s)
        P = np.stack([np.stack([p[0] + r * np.cos(a), p[1] + r * np.sin(a), np.full(9, z)], -1) for r, z in prof], 1)
        m.grid("mdark" if kind == "b" else "steel" if kind == "c" else "mpale" if kind == "h" else "white", P, np.zeros((9, len(prof), 2)))
        if kind == "h":  # the foot: a square plate on a concrete block, a small door in the pole
            for w_, z, key in ((0.40, 0.10, "steel"),):
                beam(m, key, (p[0], p[1], g + z - 0.05), (p[0], p[1], g + z), 2 * w_)
            beam(m, "b_conc", (p[0], p[1], g - 0.4), (p[0], p[1], g + 0.05), 1.05)
            beam(m, "steel", (*(p - k * 0.27), g + 0.75), (*(p - k * 0.27), g + 1.35), 0.10)
        at = lambda x, y, z: np.array([*(p + u * x + k * y), g + h_ + z])
        if (
            kind == "s"
        ):  # a path lamp (walk 508-544 s, first practice from the air): a white tube, a flat white disc 1.3 m wide, tilted along the path, a white spike over it
            beam(m, "steel", at(0, 0, -1.10), at(0, 0, 0.0), 0.125)
            beam(m, "white", at(0, 0, 0.0), at(0, 0, 2.05), 0.085)
            D = np.stack(
                [
                    np.stack(
                        [p[0] + r * np.cos(a), p[1] + r * np.sin(a), g + h_ + z + 0.26 * r * (np.cos(a) * u[0] + np.sin(a) * u[1])], -1
                    )
                    for r, z in ((0.06, -0.13), (0.62, -0.03), (0.64, 0.0), (0.62, 0.03), (0.03, 0.08))
                ],
                1,
            )
            m.grid("white", D, np.zeros((9, 5, 2)))
            continue
        if kind == "t":  # the slim posts with two small lamps behind T3's exit wall (pe_004-013)
            for sg in (-1, 1):
                beam(m, "steel", at(0, 0.05, 0.0), at(sg * 0.55, 0.05, 0.05), 0.06)
                beam(m, "steel", at(sg * 0.30, 0.12, 0.08), at(sg * 0.72, 0.12, 0.08), 0.22)
            continue
        if kind == "b":  # one thick arm back along the lap, a wider block on the post's head
            beam(m, "mdark", at(0, 0, -0.42), at(0, 0, 0.10), 0.30)
            beam(m, "mdark", at(0.0, 0, -0.16), at(-0.72, 0, -0.10), 0.13)
            beam(m, "mdark", at(-0.62, 0, -0.20), at(-0.92, 0, -0.02), 0.22)
            beam(m, "white", at(-0.70, 0, -0.23), at(-0.88, 0, -0.13), 0.16)
            continue
        if kind == "c":  # a camera pole: a short arm towards the track, a dome under its end
            beam(m, "steel", at(0, 0, -0.10), at(0.12, 0.62, -0.02), 0.09)
            drum(m, at(0.12, 0.62, -0.04), (0, 0, -1.0), 0.15, 0.26)
            beam(m, "white", at(0, 0.10, -1.45), at(0, 0.32, -1.45), 0.34)
            continue
        if (
            kind == "e"
        ):  # (walk 974-982 s) a small open box behind the pole, braced from below, eight round floods in a cluster on the road's side, a lightning rod
            hl, y0, y1, z0, z1 = 1.25, -0.86, -0.12, -0.92, -0.18
            for x in (-hl, 0.0, hl):
                q_ = [at(x, y, z) for y, z in ((y0, z0), (y1, z0), (y1, z1), (y0, z1))]
                [beam(m, "white", a_, b_, 0.085) for a_, b_ in zip(q_, q_[1:] + q_[:1])]
            for y, z in ((y0, z0), (y1, z0), (y1, z1), (y0, z1)):
                beam(m, "white", at(-hl, y, z), at(hl, y, z), 0.07)
            for x in (-0.75, 0.75):
                beam(m, "steel", at(0, -0.08, z0 - 0.75), at(x, y0, z0), 0.05)
            for z in (-0.28, -0.98):
                beam(m, "steel", at(-1.15, 0.20, z), at(1.15, 0.20, z), 0.08)
                beam(m, "steel", at(0, -0.12, z), at(0, 0.24, z), 0.12)
            beam(m, "steel", at(0, 0, -0.1), at(0, 0, 1.15), 0.035)
            for x, z, du in (
                (-0.98, 0.02, -0.45),
                (-0.33, 0.02, -0.12),
                (0.33, 0.02, 0.15),
                (0.98, 0.02, 0.5),
                (-0.98, -0.72, -0.35),
                (-0.33, -0.72, -0.1),
                (0.33, -0.72, 0.1),
                (0.98, -0.72, 0.4),
            ):
                beam(m, "steel", at(x, 0.20, z - 0.28), at(x, 0.27, z), 0.05)
                drum(m, at(x, 0.27, z), np.r_[u * du + k * 0.85, -0.55], 0.23, 0.44)
            continue
        if kind == "p":
            continue  # a bare radio pole beyond the public road (pe_024-032)
        if kind == "h":  # (walk 476-560 s) a small landing, an open square frame on the far side, six round flood lamps on the track's side
            mast_head(m, at, u, k)
            continue
        cols, half = ((0.9, 2.1), 2.45)
        for z in (-1.0, -0.1):
            beam(m, "steel", at(-half, 0.12, z), at(half, 0.12, z), 0.10)  # the two cross arms, the lamps in front of them
        for x in cols:
            for sg in (-1, 1):
                for z in (-1.0, -0.1):
                    c = at(sg * x, 0.34, z)
                    w_ = 0.19 if kind == "h" else 0.30
                    beam(m, "steel", c + np.r_[u * -w_, 0.0], c + np.r_[u * w_, 0.0], 0.40)
    for p, h_ in UTIL:
        g = float(FR.height(np.array([p]))[0])
        p = np.array(p)
        a = np.linspace(0, 2 * np.pi, 9)
        m.grid(
            "mdark",
            np.stack(
                [np.stack([p[0] + r * np.cos(a), p[1] + r * np.sin(a), np.full(9, z)], -1) for r, z in ((0.15, g - 0.6), (0.10, g + h_))], 1
            ),
            np.zeros((9, 2, 2)),
        )
        for z, l in ((h_ - 1.9, 0.95), (h_ - 2.9, 1.15)):
            beam(m, "mdark", (p[0] - l * 0.8, p[1] - l * 0.6, g + z), (p[0] + l * 0.8, p[1] + l * 0.6, g + z), 0.11)
    p = FR.to_m(np.array([(-262.5, 848.5)]))[0]
    g = float(FR.height(p[None])[0])
    m.box(
        "steel", p[0] - 0.06, p[0] + 0.06, p[1] - 0.06, p[1] + 0.06, g - 0.3, g + 5.0, bottom=True
    )  # the slim post by the T13 rail, a grey cabinet at its foot (onboard pg_036-041)
    m.box("steel", p[0] + 0.1, p[0] + 0.7, p[1] - 0.25, p[1] + 0.25, g - 0.3, g + 1.1, bottom=True)
    for k in (-1, 0, 1):  # three flagpoles with plain white flags beside the paddock garden (crossed in pd_050-054)
        p = FR.to_m(np.array([(-349.8 + 0.9 * k, 8.1 - 0.7 * k)]))[0]
        g = float(FR.height(p[None])[0])
        m.box("white", p[0] - 0.05, p[0] + 0.05, p[1] - 0.05, p[1] + 0.05, g - 0.3, g + 15.0, bottom=True)
        m.box("white", p[0] + 0.05, p[0] + 0.80, p[1] - 0.012, p[1] + 0.012, g + 10.2, g + 12.8, bottom=True)
    return n


def _hz(c, f=0.42):
    return tuple(int(a * (1 - f) + b * f) for a, b in zip(c, (203, 201, 203)))


def tex_flats(wall, glass, seed):
    """24 x 48 m of a residential tower: upright bands of wall with small windows, of glazed balconies and of shaded recesses, storeys of 3 m"""
    from PIL import Image, ImageDraw

    r = np.random.default_rng(seed)
    W_, H_ = 256, 512
    im = Image.new("RGB", (W_, H_), wall)
    d = ImageDraw.Draw(im)
    X = lambda v: int(round(v * W_ / 24))
    f = lambda c, q: tuple(int(max(0, min(255, v * q))) for v in c)
    low = tuple(int(0.45 * a_ + 0.55 * b_) for a_, b_ in zip(wall, glass))
    for x0, kind in ((0, 0), (12, 1)):
        S_ = ((0, 2.2, "w"), (2.2, 5.6, "g"), (5.6, 6.5, "r"), (6.5, 9.6, "w"), (9.6, 10.6, "r"), (10.6, 12, "g"))
        S_ = S_ if not kind else tuple((12 - b_, 12 - a_, k_) for a_, b_, k_ in S_)
        for a_, b_, k_ in S_:
            u0, u1 = X(x0 + a_), X(x0 + b_) - 1
            if k_ == "r":
                d.rectangle((u0, 0, u1, H_), fill=f(low, 0.93))
            for j in range(16):
                y = j * 32
                if k_ == "g":
                    d.rectangle((u0, y, u1, y + 31), fill=f(glass, r.uniform(0.90, 1.10)))
                    d.rectangle((u0, y + 24, u1, y + 31), fill=f(wall, 0.97))
                    d.line((u0, y + 23, u1, y + 23), fill=f(glass, 0.82))
                elif k_ == "w":
                    m_ = (u0 + u1) // 2
                    w2 = 5 if b_ - a_ < 2.5 else 8
                    d.rectangle((m_ - w2, y + 7, m_ + w2, y + 20), fill=f(glass, r.uniform(0.84, 1.02)))
                else:
                    d.rectangle((u0 + 1, y + 6, u1 - 1, y + 18), fill=f(glass, 0.86))
    return B.png(im)


def tex_cover(seed=3, n=1100):
    """the land cover as seen from above: fields in strips, woods, built-up land with its streets and roofs, water"""
    from PIL import Image
    from scipy.ndimage import gaussian_filter

    r = np.random.default_rng(seed)
    H, W_ = LC.shape
    h, w_ = int(n * H / W_), n
    i, j = (np.arange(h) * H / h).astype(int), (np.arange(w_) * W_ / w_).astype(int)
    K = LC[i][:, j][::-1]
    a = np.zeros((h, w_, 3))
    no = lambda s_, a_: gaussian_filter(r.normal(0, 1, (h, w_)), s_) * a_ * s_
    y, x = np.mgrid[0:h, 0:w_]
    th = np.radians(22.0)
    u, v = x * np.cos(th) - y * np.sin(th), x * np.sin(th) + y * np.cos(th)
    lot = lambda p, q, k_: r.uniform(0, 1, (400, 400, k_))[(u // p).astype(int) % 400, (v // q).astype(int) % 400]
    f = lot(26, 14, 1)
    a[:] = (128, 138, 84)
    fld = (K == 40)[..., None]
    a = np.where(fld, np.where(f < 0.35, (150, 146, 96), np.where(f < 0.7, (112, 132, 70), (134, 142, 88))), a)
    b = lot(6, 4, 1)
    road = ((u % 24 < 1.4) | (v % 20 < 1.4))[..., None]
    a = np.where(
        (K == 50)[..., None],
        np.where(
            road,
            (118, 120, 116),
            np.where(b < 0.16, (150, 152, 150), np.where(b < 0.4, (136, 138, 128), np.where(b < 0.46, (122, 134, 146), (122, 132, 96)))),
        ),
        a,
    )
    for k, c in ((10, (74, 96, 52)), (30, (126, 142, 78)), (60, (168, 160, 142)), (80, (66, 82, 92)), (90, (110, 130, 84))):
        a[K == k] = c
    im = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    from PIL import ImageDraw

    dr = ImageDraw.Draw(im)  # the main roads and railways as they run
    for f_ in S["features"]:
        hw = f_["tags"].get("highway", "")
        wd = 3 if hw in ("motorway", "trunk") else 2 if hw in ("primary", "secondary", "tertiary", "motorway_link", "trunk_link") else 0
        if wd == 0 or f_["kind"] != "road":
            continue
        q = np.array(f_["pts"], float)
        dr.line(
            [tuple(p) for p in np.c_[(q[:, 0] - LX) / (W_ * LS) * w_, (1 - (q[:, 1] - LY_) / (H * LS)) * h]], fill=(112, 114, 112), width=wd
        )
    a = np.array(im, float)
    wx, wy = LX + (x + 0.5) / w_ * W_ * LS, LY_ + (1 - (y + 0.5) / h) * H * LS
    far = np.clip((np.hypot(wx, wy) - 1900) / 2600, 0, 1)[..., None]
    P_ = FR.to_m(np.stack([wx.ravel(), wy.ravel()], 1))
    g_ = np.maximum.reduce([-698 - P_[:, 0], P_[:, 0] - 1074, -634 - P_[:, 1], P_[:, 1] - 941]).reshape(h, w_)
    near = np.clip(1 - (g_ - 40) / 260, 0, 1)[..., None] * 0.85
    keep = np.isin(K, (10, 80))[..., None] | (
        np.abs(a - (112, 114, 112)).max(-1, keepdims=True) < 1
    )  # close to the site the open ground is the site's own grass
    a = np.where(keep, a, a * (1 - near) + np.array([106, 123, 59]) * near)
    a = gaussian_filter(a, (0.55, 0.55, 0)) + (no(1.0, 5) + no(6.0, 9))[..., None]
    a[K == 80] = (66, 82, 92)
    a = a * (1 - 0.62 * far) + np.array([146, 158, 158]) * 0.62 * far
    return B.png(Image.fromarray(np.clip(a * COVER_LIFT, 0, 255).astype(np.uint8)))


COVER_LIFT = (1.0, 1.0, 1.0)


def tex_haze():
    from PIL import Image

    a = np.full((64, 4, 4), 255.0)
    h = np.linspace(210, 0, 64)
    a[..., 3] = (np.clip((185 - h) / 130, 0, 1) ** 1.6 * 245)[:, None]
    return B.png(Image.fromarray(a.astype(np.uint8)))


def tex_wood(seed=5, n=512):
    """crowns from above, 46 m a tile, seamless"""
    from PIL import Image

    r = np.random.default_rng(seed)
    a = np.full((n, n, 3), (34.0, 46.0, 24.0))
    y, x = np.mgrid[0:n, 0:n]
    pal = np.array([(88, 112, 52), (74, 100, 46), (102, 120, 58), (62, 86, 44), (116, 126, 66)], float)
    for q in range(230):
        cx, cy = r.uniform(0, n, 2)
        R_ = r.uniform(20, 38)
        dx, dy = (x - cx + n / 2) % n - n / 2, (y - cy + n / 2) % n - n / 2
        d = np.hypot(dx, dy) / (R_ * (1 + 0.12 * np.sin(5 * np.arctan2(dy, dx) + q)))
        k = d < 1
        sh = np.clip(1.10 - 0.55 * d**2 + (-dx - dy) / R_ * 0.16, 0.3, 1.3)
        a[k] = (pal[q % 5] * r.uniform(0.85, 1.12))[None] * sh[k][:, None]
    return B.png(Image.fromarray(np.clip(a + r.normal(0, 7, (n, n, 1)), 0, 255).astype(np.uint8)))


def tex_shed(col, seed):
    """24 x 48 m of a works hall's side: sheet panels, a window band, doors"""
    from PIL import Image, ImageDraw

    r = np.random.default_rng(seed)
    im = Image.new("RGB", (128, 256), col)
    d = ImageDraw.Draw(im)
    for x in range(0, 128, 8):
        d.line((x, 0, x, 255), fill=tuple(int(v * 0.93) for v in col))
    d.rectangle((0, 26, 127, 36), fill=(118, 132, 144))
    [d.rectangle((x, 40, x + 18, 78), fill=tuple(int(v * 0.72) for v in col)) for x in (14, 78)]
    return B.png(im)


def main(out, td, site):
    m = M3()
    w = W()
    tx = lambda b: w.texture(b, repeat=True)
    plain(m, site)
    rimline(m, site)
    cn, bn = canopy(m, site), blocks(m, site)
    t = towers(m)
    viaducts(m)
    p = pylons(m)
    k = masts(m)
    tw = tx(tex_wood())
    hz = w.material("Bg_Haze", (0.33, 0.353, 0.355), 1.0, tex=w.texture(tex_haze(), repeat=False), alpha="BLEND")
    M = {
        "plain": w.material("Bg_Plain", (1, 1, 1), 1.0, tex=tx(tex_cover())),
        "wood": w.material("Bg_Wood", (1.10, 1.13, 1.25), 1.0, tex=tw),
        "woodf": w.material("Bg_Wood_Far", (1.13, 1.23, 1.42), 1.0, tex=tw),
        "haze1": w.material("Bg_Far_Edge", (0.30, 0.37, 0.36), 1.0),
        "haze2": w.material("Bg_Far_City", (0.42, 0.49, 0.51), 1.0),
        "b_road": w.material("Bg_Near_Asphalt", (0.120, 0.1155, 0.0944), 1.0),
        "b_conc": w.material("Bg_Near_Concrete", (0.325, 0.294, 0.230), 1.0),
        "b_ballast": w.material("Bg_Near_Ballast", (0.10, 0.085, 0.07), 1.0),
        "b_yard": w.material("Bg_Near_Yard", (0.115, 0.095, 0.075), 1.0),
        "b_lawn": w.material("Bg_Near_Lawn", (0.128, 0.182, 0.039), 1.0),
        **{f"hz{k:02d}": hz for k in range(12)},
        "roofb": w.material("Bg_Roof_Blue", (0.30, 0.42, 0.56), 0.8),
        "roofw": w.material("Bg_Roof_Pale", (0.66, 0.68, 0.70), 0.8),
        "shed0": w.material("Bg_Shed_0", (1, 1, 1), 0.9, tex=tx(tex_shed((206, 210, 212), 1))),
        "shed1": w.material("Bg_Shed_1", (1, 1, 1), 0.9, tex=tx(tex_shed((190, 186, 172), 2))),
        "roofs": w.material("Bg_Roof", (0.55, 0.54, 0.52), 0.9),
        "deck": w.material("Bg_Viaduct", (0.62, 0.62, 0.60), 0.9, double=True),
        "road": w.material("Bg_Road", (0.12, 0.12, 0.125), 0.95),
        "steel": w.material("Bg_Steel", (0.48, 0.50, 0.52), 0.6, metal=0.3),
        "mpale": w.material("Bg_Mast_Grey", (0.60, 0.615, 0.62), 0.5),
        "white": w.material("Bg_Mast", (0.86, 0.87, 0.88), 0.5),
        "mdark": w.material("Bg_Pole_Dark", (0.085, 0.09, 0.095), 0.7),
        "tower0": w.material("Bg_Flats_0", (1, 1, 1), 0.9, tex=tx(tex_flats(_hz((214, 205, 194), 0.3), _hz((146, 148, 148), 0.30), 1))),
        "tower1": w.material("Bg_Flats_1", (1, 1, 1), 0.9, tex=tx(tex_flats(_hz((228, 226, 222), 0.3), _hz((136, 150, 156), 0.30), 2))),
        "tower2": w.material("Bg_Flats_2", (1, 1, 1), 0.9, tex=tx(tex_flats(_hz((172, 176, 182), 0.36), _hz((122, 134, 144), 0.30), 3))),
        "tower3": w.material("Bg_Flats_3", (1, 1, 1), 0.9, tex=tx(tex_flats(_hz((196, 182, 168), 0.36), _hz((140, 134, 128), 0.30), 4))),
        "tower4": w.material("Bg_Flats_4", (1, 1, 1), 0.9, tex=tx(tex_flats(_hz((172, 157, 148), 0.36), _hz((124, 120, 118), 0.30), 5))),
        "tower5": w.material(
            "Bg_Glass_Tower", (0.92, 0.97, 1.0), 0.5, tex=tx(tex_flats(_hz((150, 176, 190), 0.42), _hz((134, 164, 182), 0.30), 6))
        ),
    }
    off = np.array(json.loads(Path(td).read_text())["metadata"]["modelOffset"])
    tris = 0
    for key in sorted(m.d):
        V, N, UV, F = (np.concatenate(q) for q in m.d[key][:4])
        w.TILE = 4000.0
        if key.startswith("tower"):
            N = N + [0.0, 0.0, 1.0] * (np.abs(N[:, 2:]) < 0.5)
            N = N / np.linalg.norm(N, axis=1, keepdims=True)  # hazy light from all round: their shaded faces stay pale (qualifying 2024)
        w.tri_mesh(f"Env_{key}", np.c_[V[:, 0], V[:, 2], -V[:, 1]] + off, F, UV, M[key], N=np.c_[N[:, 0], N[:, 2], -N[:, 1]], cast=False)
        tris += len(F)
    w.write(out)
    print(
        f"backdrop: {cn} wood cells, {bn} blocks, {t} towers, {p} pylons, {k} masts, {tris} triangles, {Path(out).stat().st_size / 1e6:.1f} MB -> {out}"
    )


if __name__ == "__main__":
    from shapely import wkt

    x0, y0, x1, y1 = FR.mgeom(wkt.loads(json.loads((V2 / "out/roads2d.json").read_text())["network"])).bounds
    main(sys.argv[1], sys.argv[2], (x0 - 80, y0 - 80, x1 + 80, y1 + 80))  # the ground's box in build3d.py
