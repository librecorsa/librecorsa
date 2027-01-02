"""The v2 frame and heights, shared by build3d.py and track_data_post.py: the working (TUM) frame -> true metres, the GP centre midway between the edges, and the height field (OpenF1 lap profile
carried off the lap by a distance-adaptive Gaussian)."""

import json
from pathlib import Path
import numpy as np
import shapely
from scipy.spatial import cKDTree

V2 = Path(__file__).resolve().parent
SH = V2.parent
DATA = SH / "data"


def metric():
    fr = json.loads((DATA / "scenery.json").read_text())["frame"]
    A = np.array(fr["A"])
    b = np.array(fr["b"])
    g = np.stack(np.meshgrid(np.linspace(-1500, 1500, 13), np.linspace(-1500, 1500, 13)), -1).reshape(-1, 2)
    q = (g - b) @ np.linalg.inv(A).T
    lon = q[:, 0] / fr["kx"] + fr["lon0"]
    lat = q[:, 1] / fr["ky"] + fr["lat0"]
    a_, e2 = 6378137.0, 6.69437999014e-3
    ph0 = np.radians(fr["lat0"])
    s2 = np.sin(ph0) ** 2
    Nr = a_ / np.sqrt(1 - e2 * s2)
    Mr = a_ * (1 - e2) / (1 - e2 * s2) ** 1.5
    E = np.stack([np.radians(lon - fr["lon0"]) * Nr * np.cos(ph0), np.radians(lat - fr["lat0"]) * Mr], 1)
    sol, *_ = np.linalg.lstsq(np.c_[g, np.ones(len(g))], E, rcond=None)
    return sol[:2].T, sol[2]


MM, MC = metric()


def to_m(P):
    return np.asarray(P, float) @ MM.T + MC  # working frame -> true metres (east, north)


def mgeom(g):
    return shapely.transform(g, lambda P: to_m(P))


F = json.loads((DATA / "track_fit.json").read_text())
G = to_m(np.stack([F["x"], F["y"]], 1))
wl, wr = np.array(F["w_left"]), np.array(F["w_right"])
gt = np.roll(G, -1, 0) - np.roll(G, 1, 0)
gt /= np.linalg.norm(gt, axis=1, keepdims=True)
gr = np.stack([gt[:, 1], -gt[:, 0]], 1)
GC = G + gr * ((wr - wl) / 2)[:, None]  # GP centre midway between the edges
gs = np.r_[0, np.cumsum(np.linalg.norm(np.diff(GC, axis=0), axis=1))]
LAP = gs[-1] + np.linalg.norm(GC[0] - GC[-1])
EP = json.loads((DATA / "elevation_profile.json").read_text())
ER = np.array(EP["rows"], float)
hs = np.interp(gs / LAP * EP["lap_m"], np.r_[ER[:, 0] - EP["lap_m"], ER[:, 0], ER[:, 0] + EP["lap_m"]], np.r_[ER[:, 1], ER[:, 1], ER[:, 1]])
TREE = cKDTree(GC)


def height_lap(P):
    """the lap's own height carried a little way off it (exact on the road)"""
    # a Gaussian over the nearest stations whose width grows with the distance from the lap: exact on the road
    # (sigma ~2 m), broad far away (no creases where the nearest stations switch between two parts of the lap)
    P = np.atleast_2d(P)
    d, i = TREE.query(P, k=96)
    dmin = d[:, :1]
    sig = 2.0 + 0.6 * dmin
    w = np.exp(-(((d - dmin) / sig) ** 2))
    return (w * hs[i]).sum(1) / w.sum(1)


# ---- the ground: a smooth membrane ----
# The lap's heights spread by nearest stations crease where two parts of the lap pull differently (ridges across the
# infield). The ground is instead the harmonic surface (Laplace) through the road: cells within 12 m of the lap's
# centre are held at the lap's height, every other cell is the average of its neighbours, solved on an 8 m grid and
# read back with cubic interpolation; within 9 m of the centre the exact lap height, blended into the membrane by 21 m.
_GRID = V2 / "out/height_membrane.npz"
HOLD_BEHIND = 6.0
HOLD_SMOOTH = 25.0
SMOOTH_CELLS, SMOOTH_PASSES = 1.6, 4


def _runoff_hold(Q):
    """the run-off is level with its own stretch of track out
    to the barrier: the membrane alone let the wide T1 run-off sag 2.8 m (8 %) towards the lower parts of the lap, so the
    barrier stood below the horizon. Held here: for every designed barrier run (v2/barriers.json), the area between it
    (plus HOLD_BEHIND m behind it) and its nearest GP stations, at those stations' heights (level across, like the lap)."""
    from shapely import contains_xy
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    hm = np.zeros(len(Q), bool)
    hv = np.zeros(len(Q))
    try:
        runs = json.loads((V2 / "barriers.json").read_text())["runs"]
    except Exception:
        return hm, hv
    quads, spine, sval = [], [], []
    for r in runs:
        P = to_m(np.array(r.get("d", {}).get("pts") or r.get("pts") or [], float).reshape(-1, 2))
        if len(P) < 2:
            continue
        dd, j = TREE.query(P)
        u = P - GC[j]
        u /= np.linalg.norm(u, axis=1, keepdims=True) + 1e-9
        Pb = P + u * HOLD_BEHIND
        # the held height is the nearest
        # station's, smoothed along the barrier (sigma HOLD_SMOOTH m of barrier length): the nearest station steps and,
        # round the T1 spiral, jumps between parts of the lap, which waved the ground and every barrier on it by 0.2-1.1 m
        from scipy.ndimage import gaussian_filter1d

        _arc = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
        _g = np.arange(0, _arc[-1] + 1e-9, 1.0)
        _hv = np.interp(_arc, _g, gaussian_filter1d(np.interp(_g, _arc, hs[j]), HOLD_SMOOTH, mode="nearest")) if len(_g) > 3 else hs[j]
        for i in range(len(P) - 1):
            if abs(gs[j[i]] - gs[j[i + 1]]) > 20 or dd[i] > 90:
                continue  # the nearest station jumps to another part of the lap
            q = Polygon([GC[j[i]], Pb[i], Pb[i + 1], GC[j[i + 1]]])
            if q.is_valid and q.area > 0:
                quads.append(q)
        for i in range(len(P)):
            for t in np.linspace(0, 1, max(2, int((dd[i] + HOLD_BEHIND) / 2))):
                spine.append(GC[j[i]] + (Pb[i] - GC[j[i]]) * t)
                sval.append(_hv[i])
    if not quads:
        return hm, hv
    U = unary_union(quads).buffer(1.0)
    hm = contains_xy(U, Q[:, 0], Q[:, 1])
    if hm.any():
        _, k = cKDTree(np.array(spine)).query(Q[hm])
        hv[hm] = np.array(sval)[k]
    return hm, hv


def _membrane():
    import scipy.sparse as sp
    from scipy.sparse.linalg import spsolve

    key = (
        float(hs.sum() + GC.sum())
        + HOLD_SMOOTH * 1e-3
        + SMOOTH_CELLS * 1e-4
        + SMOOTH_PASSES * 1e-5
        + ((V2 / "barriers.json").stat().st_mtime % 1e5 if (V2 / "barriers.json").exists() else 0.0)
    )  # rebuilt when the barriers move
    if _GRID.exists():
        z = np.load(_GRID)
        if abs(float(z["key"]) - key) < 1e-6:
            return z["x0"], z["y0"], float(z["h"]), z["Z"]
    h = 8.0
    lo = GC.min(0) - 400
    hi = GC.max(0) + 400
    nx, ny = int((hi[0] - lo[0]) / h) + 1, int((hi[1] - lo[1]) / h) + 1
    X, Y = np.meshgrid(lo[0] + h * np.arange(nx), lo[1] + h * np.arange(ny))
    Q = np.c_[X.ravel(), Y.ravel()]
    d, _ = TREE.query(Q)
    fixed = d < 12.0
    val = np.zeros(len(Q))
    val[fixed] = height_lap(Q[fixed])
    hm, hv = _runoff_hold(Q)
    hm &= ~fixed
    fixed |= hm
    val[hm] = hv[hm]
    idx = -np.ones(len(Q), int)
    free = np.where(~fixed)[0]
    idx[free] = np.arange(len(free))
    rows, cols, vals = [], [], []
    b = np.zeros(len(free))
    for k, q in enumerate(free):
        iy, ix = divmod(q, nx)
        nb = [(iy, ix - 1), (iy, ix + 1), (iy - 1, ix), (iy + 1, ix)]
        cnt = 0
        for jy, jx in nb:
            if 0 <= jy < ny and 0 <= jx < nx:
                cnt += 1
                qq = jy * nx + jx
                if fixed[qq]:
                    b[k] += val[qq]
                else:
                    rows.append(k)
                    cols.append(idx[qq])
                    vals.append(-1.0)
        rows.append(k)
        cols.append(k)
        vals.append(float(cnt))  # Neumann at the grid's border
    A = sp.csr_matrix((vals, (rows, cols)), shape=(len(free), len(free)))
    val[free] = spsolve(A, b)
    Z = val.reshape(ny, nx)
    # the held run-off is level per
    # nearest station, i.e. terraces on the 8 m grid: 0.1-0.5 m bumps every 10-25 m at the barriers. Everything beyond
    # the lap's 12 m band is smoothed (sigma SMOOTH_CELLS, a few passes with the band held), so the ground out to and
    # behind the barriers is one smooth slope; the track and its first metres stay exact.
    from scipy.ndimage import gaussian_filter

    lap_band = (d < 12.0).reshape(ny, nx)
    for _ in range(SMOOTH_PASSES):
        Z = np.where(lap_band, Z, gaussian_filter(Z, SMOOTH_CELLS, mode="nearest"))
    _GRID.parent.mkdir(exist_ok=True)
    np.savez_compressed(_GRID, key=key, x0=lo[0], y0=lo[1], h=h, Z=Z)
    return lo[0], lo[1], h, Z


_MX0, _MY0, _MH, _MZ = _membrane()
# the cubic lookup's filter over the whole grid, once instead of at every call; padded 12 cells as scipy does
# itself for mode="nearest", so every height is the same to the last bit
from scipy.ndimage import spline_filter as _spf

_MZF = _spf(np.pad(_MZ, 12, mode="edge"), order=3, output=np.float64, mode="nearest")


def height_base(P, ground=None):
    """terrain / road height at points (n, 2) in metres: the lap's height on and by the road, the membrane away from it"""
    from scipy.ndimage import map_coordinates

    P = np.atleast_2d(P)
    d, _ = TREE.query(P)
    m = (
        ground(P)
        if ground is not None
        else map_coordinates(_MZF, [(P[:, 1] - _MY0) / _MH + 12, (P[:, 0] - _MX0) / _MH + 12], order=3, mode="nearest", prefilter=False)
    )
    w = np.clip((d - 9.0) / 21.0, 0, 1)
    w = w * w * (3 - 2 * w)
    near = w < 1
    out = m.copy()
    if near.any():
        out[near] = (1 - w[near]) * height_lap(P[near]) + w[near] * m[near]
    return out


# ---- per-road profiles + the ground regraded to them (v2/heights.py) -------------------------------
_RH = None


def _load_rh():
    global _RH
    if _RH is None:
        try:
            import heights as _HM

            c = _HM.CACHE
            r2 = V2 / "out/roads2d.json"
            if c.exists() and abs(float(np.load(c)["key"]) - r2.stat().st_mtime) < 1e-3:
                _RH = _HM.RoadHeights()
            else:
                _RH = False
        except Exception as e:  # no cache yet: the old rule
            print("  (road heights not loaded:", e, ")")
            _RH = False
    return _RH


# ---- T1's shelf: the run-off at T1's exit is level out to its wall and the service road behind it; the ground drops
# to T3 only at the tall concrete wall, which holds it up (pole onboard pd_019-031: the wall's foot stands at eye level;
# race_015: the concrete face seen from T3). The membrane had made one slope of it, 2-4 m down before the wall.
TALL = [
    (-486.0, -37.0),
    (-478.5, -30.0),
    (-471.8, -18.0),
    (-467.6, -7.0),
    (
        -465.0,
        8.0,
    ),  # from here on set out again: 4 m of road between it and T3's wall, the ring road and a verge on its other side
    (-467.7, 28.5),
    (-470.1, 36.6),
    (-473.6, 44.9),
    (-477.8, 52.5),
    (-483.1, 59.8),
    (-489.0, 66.5),
    (-495.3, 72.6),
    (-502.3, 78.2),
    (-509.6, 82.9),
    (-517.7, 87.0),
    (-526.9, 90.4),
    (-536.4, 93.3),
    (-545.7, 95.8),
    (-554.4, 97.8),
]


def tall_line(step=0.5):
    """the tall wall's centre line in metres, every `step` m"""
    from scipy.interpolate import splprep, splev

    Q = np.array(TALL)
    k, _ = splprep(Q.T, s=len(Q) * 0.15)
    D = to_m(np.array(splev(np.linspace(0, 1, 2000), k)).T)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(D, axis=0), axis=1))]
    q = np.linspace(0, u[-1], int(u[-1] / step) + 1)
    return np.c_[np.interp(q, u, D[:, 0]), np.interp(q, u, D[:, 1])]


_SH = None
END_FADE = 10.0  # m: past the tall wall's two ends the lower ground comes up to the upper one over this length, not in a step


def _shelf():
    global _SH
    if _SH is None:
        from shapely.geometry import Polygon, LineString

        T = tall_line()
        k = LAP / 5446.31
        lat = -gr
        rng = lambda a, b: np.flatnonzero((gs >= a * k) & (gs <= b * k))
        hw = (wl + wr) / 2
        a, b = rng(690, 885), rng(950, 1185)
        ea, eb = GC[a] + lat[a] * hw[a, None], GC[b] + lat[b] * hw[b, None]
        A = Polygon(np.r_[ea, T, to_m(np.array([(-575.0, 95.0), (-600.0, 93.0), (-628.0, 85.0), (-650.0, 68.0), (-668.0, 45.0)]))]).buffer(
            0
        )
        B_ = Polygon(np.r_[T[::-1], eb]).buffer(0)
        A = max(getattr(A, "geoms", [A]), key=lambda g: g.area)
        B_ = max(getattr(B_, "geoms", [B_]), key=lambda g: g.area)
        shapely.prepare(A)
        shapely.prepare(B_)
        ra, rb = rng(650, 900), rng(935, 1220)
        _SH = dict(
            ends=shapely.MultiLineString([[T[0], eb[0]], [eb[-1], T[-1]]]),
            T=T,
            tree=cKDTree(T),
            line=LineString(T),
            A=A,
            B=B_,
            ta=cKDTree(GC[ra]),
            ha=hs[ra],
            tb=cKDTree(GC[rb]),
            hb=hs[rb],
            box=(
                np.minimum(np.array(A.bounds[:2]), np.array(B_.bounds[:2])) - 16,
                np.maximum(np.array(A.bounds[2:]), np.array(B_.bounds[2:])) + 16,
            ),
        )
    return _SH


def _near(tree, h, P):
    d, i = tree.query(P, k=48)
    m = d[:, :1]
    w = np.exp(-(((d - m) / (3.0 + 0.6 * m)) ** 2))
    return (w * h[i]).sum(1) / w.sum(1)


def _ss(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def shelf(P, h, rs=0.0):
    """height h at P with the shelf put in"""
    Z = _shelf()
    sel = np.flatnonzero(((P > Z["box"][0]) & (P < Z["box"][1])).all(1))
    if not len(sel):
        return h + rs
    Q = P[sel]
    q = shapely.points(Q)
    dA = shapely.distance(Z["A"], q)
    inB = shapely.contains(Z["B"], q)
    ok = (dA < 15) | inB
    sel, Q, q, dA, inB = sel[ok], Q[ok], q[ok], dA[ok], inB[ok]
    if not len(sel):
        return h + rs
    dg, jg = TREE.query(Q)
    wg = _ss((dg - (wl + wr)[jg] / 2 - 1.0) / 6.0)  # nothing changes on the lap or beside its edge
    h0 = h[sel]
    up = (
        h0 + (_near(Z["ta"], Z["ha"], Q) + bank_add(Q, 650, 900) - h0) * _ss(1 - dA / 15.0) + (rs[sel] if np.ndim(rs) else rs)
    )  # level with T1 out to the wall; open ends fade over 15 m
    dt, u, n = shapely.distance(Z["line"], q), shapely.line_locate_point(Z["line"], q), Z["line"].length
    taper = _ss(u / 10.0) * _ss((n - u) / 28.0)  # at both ends the wall runs into the slope
    low = up + (_near(Z["tb"], Z["hb"], Q) + bank_add(Q, 935, 1220) - up) * taper
    side = np.where(inB, 1.0, -1.0) * dt
    m = np.where(inB | (dt < 0.2), np.clip((side + 0.18) / 0.36, 0, 1), 0.0) * _ss(
        shapely.distance(Z["ends"], q) / END_FADE
    )  # the step lies inside the wall's 0.44 m
    out = h + rs
    out[sel] = h0 + (up + (low - up) * m - h0) * wg
    return out


# ---- the road's sideways tilt (v2/bank.json: measured from the onboards) ------------------------------------------
_BK = None


def _bank():
    global _BK
    if _BK is None:
        from scipy.interpolate import PchipInterpolator
        from scipy.ndimage import gaussian_filter1d

        J = json.loads((V2 / "bank.json").read_text())
        k = LAP / 5446.31
        n = int(round(LAP))
        u = np.arange(n) * LAP / n
        lp = lambda A: np.c_[np.interp(u, np.r_[gs, LAP], np.r_[A[:, 0], A[:1, 0]]), np.interp(u, np.r_[gs, LAP], np.r_[A[:, 1], A[:1, 1]])]
        c, r = lp(GC), lp(gr)
        r /= np.linalg.norm(r, axis=1, keepdims=True)
        T = np.array(J["tilt"], float)
        x = np.r_[T[-3:, 0] - 5446.31, T[:, 0], T[:3, 0] + 5446.31]
        y = np.r_[T[-3:, 1], T[:, 1], T[:3, 1]]
        sl = np.tan(np.radians(gaussian_filter1d(PchipInterpolator(x, y)(u / k), 10, mode="wrap")))
        rc = {
            s: [gaussian_filter1d(np.interp(u / k, np.array(J[s])[:, 0], np.array(J[s])[:, q]), 8, mode="wrap") for q in (1, 2)]
            for s in ("left", "right")
        }
        hw = np.interp(u, np.r_[gs, LAP], np.r_[(wl + wr) / 2, (wl[0] + wr[0]) / 2])
        O = np.array(J["outside"], float)
        sm = lambda q: gaussian_filter1d(np.interp(u / k, O[:, 0], O[:, q]), 5, mode="wrap")
        ow = _ss((u / k - O[0, 0]) / 20) * _ss((O[-1, 0] + 15 - u / k) / 30)
        _BK = dict(c=c, r=r, sl=sl, rc=rc, hw=hw, tree=cKDTree(c), u=u / k, oW=sm(1), oh=sm(2), ow=ow)
    return _BK


def bank_add(P, a=None, b=None):
    """what the tilt adds to the height at P: a plane through the centre line across the road and on over the run-off as far as
    bank.json says, then smoothly back to nothing; a, b: only from this stretch of the lap (either side of T1's tall wall)"""
    B = _bank()
    P = np.atleast_2d(P)
    if a is None:
        d, i = B["tree"].query(P, k=40)
    else:
        key = (a, b)
        if key not in B:
            j = np.flatnonzero((B["u"] >= a) & (B["u"] <= b))
            B[key] = (cKDTree(B["c"][j]), j)
        d, i = B[key][0].query(P, k=40)
        i = B[key][1][i]
    dm = d[:, :1]
    w = np.exp(-(((d - dm) / (1.0 + 0.3 * dm)) ** 2))
    w /= w.sum(1, keepdims=True)
    m = lambda q: (w * q[i]).sum(1)
    j = i[:, 0]
    lat = ((P - B["c"][j]) * B["r"][j]).sum(1)
    e = np.where(abs(lat) > B["hw"][j], np.sign(lat) * d[:, 0], lat)
    R = lat > 0
    r1 = np.where(R, m(B["rc"]["right"][0]), m(B["rc"]["left"][0]))
    r2 = np.where(R, m(B["rc"]["right"][1]), m(B["rc"]["left"][1]))
    sl = m(B["sl"])
    out = -sl * e * (1 - _ss((np.abs(e) - m(B["hw"]) - r1) / (r2 - r1)))
    k = np.flatnonzero(~R & (B["ow"][j] > 0))
    if len(
        k
    ):  # outside T13: the run-off bends from the road's own tilt to the measured height of the wall's foot, level behind it, then back down
        mk = lambda q: (w[k] * q[i[k]]).sum(1)
        hw, W, dh, v, s_ = mk(B["hw"]), mk(B["oW"]), mk(B["oh"]), mk(B["ow"]), sl[k]
        x = np.abs(e[k]) - hw
        c = (s_ * (hw + W) - dh) / W**2
        new = np.where(
            x <= 0, s_ * (hw + x), np.where(x < W, s_ * (hw + x) - c * np.maximum(x, 0) ** 2, dh * (1 - _ss((x - W - 5.0) / 45.0)))
        )
        out[k] += (new - out[k]) * v
    return out


# ---- T1's outside wall stands on a bank (bank.json "rise") -------------------------------------------------------------
_RS = None
LEDGE = 1.2  # m of level ground in front of the wall's line, so a wall a little off the line keeps one height


def _front(Q, reach=6.0):
    """the bank's line moved onto the front-most of the walls standing there (two overlap at every opening), so each stands on its level top"""
    from scipy.ndimage import gaussian_filter1d, maximum_filter1d

    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(Q, axis=0), axis=1))]
    q = np.arange(0, u[-1], 0.5)
    P = np.c_[np.interp(q, u, Q[:, 0]), np.interp(q, u, Q[:, 1])]
    t = np.gradient(np.c_[gaussian_filter1d(P[:, 0], 6, mode="nearest"), gaussian_filter1d(P[:, 1], 6, mode="nearest")], axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    n = np.c_[-t[:, 1], t[:, 0]]
    j = np.flatnonzero((gs > 480) & (gs < 900))
    n *= np.sign(((GC[j].mean(0) - P) * n).sum(1).mean())
    off = np.full(len(P), -np.inf)
    for r in json.loads((V2 / "barriers.json").read_text())["runs"]:
        B = np.array(r["d"].get("pts", []) if isinstance(r["d"], dict) else [], float)
        if r["id"].startswith(("T1_outer", "T1_stand")) and len(B) > 1:
            L = shapely.LineString(to_m(B[:, :2]))
            rays = shapely.linestrings(np.stack([P - n * reach, P + n * reach], 1))
            X = shapely.intersection(rays, L)
            for i in np.flatnonzero(~shapely.is_empty(X)):
                off[i] = max(off[i], max(float((c - P[i]) @ n[i]) for c in shapely.get_coordinates(X[i])))
    ok = np.isfinite(off)
    off = np.interp(q, q[ok], off[ok]) if ok.any() else np.zeros(len(q))
    return P + n * gaussian_filter1d(maximum_filter1d(off, 13, mode="nearest"), 4, mode="nearest")[:, None]


def _rise():
    global _RS
    if _RS is None:
        from scipy.ndimage import gaussian_filter1d

        J = json.loads((V2 / "bank.json").read_text())["rise"]
        Q = _front(to_m(np.array(J["line"], float)))
        u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(Q, axis=0), axis=1))]
        q = np.arange(0, u[-1], 1.0)
        W = gaussian_filter1d(np.c_[np.interp(q, u, Q[:, 0]), np.interp(q, u, Q[:, 1])], 2.0, axis=0, mode="nearest")
        j = np.flatnonzero((gs > 480) & (gs < 900))
        s = np.maximum.accumulate(gs[j][cKDTree(GC[j]).query(W)[1]] * 5446.31 / LAP)
        T = np.gradient(W, axis=0)
        T /= np.linalg.norm(T, axis=1, keepdims=True)
        N = np.c_[-T[:, 1], T[:, 0]]
        c = GC[j].mean(0)
        N *= np.sign(((c - W) * N).sum(1)).mean() or 1.0
        f, e = (gaussian_filter1d(np.interp(s, *np.array(J[k], float).T), 6.0, mode="nearest") for k in ("foot", "edge"))
        _RS = dict(
            W=W,
            line=shapely.LineString(W),
            N=N / np.abs(np.linalg.norm(N, axis=1, keepdims=True)),
            f=f,
            e=e,
            tree=cKDTree(W),
            b=J["bank"],
            lo=W.min(0) - 60,
            hi=W.max(0) + 60,
        )
    return _RS


def rise(P):
    """how much the bank adds at P: from nothing beside the road, gently over the asphalt, steeply over the last 7 m to the wall's foot, level behind it, then back down"""
    R = _rise()
    out = np.zeros(len(P))
    k = np.flatnonzero(((P > R["lo"]) & (P < R["hi"])).all(1))
    if not len(k):
        return out
    Q = P[k]
    d, i = R["tree"].query(Q, k=12)
    dm = d[:, :1]
    w = np.exp(-(((d - dm) / (1.0 + 0.25 * dm)) ** 2))
    w /= w.sum(1, keepdims=True)
    f, e = (w * R["f"][i]).sum(1), (w * R["e"][i]).sum(1)
    x = shapely.distance(R["line"], shapely.points(Q))
    inside = ((Q - R["W"][i[:, 0]]) * R["N"][i[:, 0]]).sum(1) > 0
    dg, jg = TREE.query(Q)
    r = np.maximum(dg - (wl + wr)[jg] / 2 - 2.0, 0.0)  # r = from 2 m beside the road's edge
    b = np.minimum(R["b"], 0.45 * (x + r))
    foot = np.minimum(LEDGE, b * 0.5)
    over = np.maximum(x - b, 0.0)
    into = np.where(x < b, e + (f - e) * (1 - np.clip((x - foot) / np.maximum(b - foot, 1e-6), 0, 1)), e * r / np.maximum(r + over, 1e-6))
    into = np.where(r <= 0, 0.0, into)
    out[k] = np.where(inside, into, f * (1 - _ss((x - 14.0) / 30.0)) * _ss(r / 6.0))
    return out


def height_rough(P):
    """the old smooth height (exact lap on the GP) + the smooth road correction (v2/heights.py) + the road's tilt + T1's shelf"""
    P = np.atleast_2d(np.asarray(P, float))
    rh = _load_rh()
    h = height_base(P) + bank_add(P)
    h = h + rh.corr(P) if rh else h
    s = shelf(P, h)
    return s, shelf(P, h, rise(P)) - s  # the ground, and what T1's bank adds to it


_SM = None


def _smoothed():
    """the ground beside the road, smoothed once more on a 2 m grid (heights.py): the fields above each leave a small ripple
    where they meet, and every wall copied it. Separately on each side of the tall wall, whose step stays."""
    global _SM
    if _SM is None:
        from scipy.ndimage import spline_filter
        import heights as _HM

        try:
            z = np.load(_HM.SMOOTH)
            ok = abs(float(z["key"]) - _HM.smooth_key()) < 1e-3
        except OSError:
            ok = False
        if not ok:
            print("  (ground not smoothed: run heights.py)")
        _SM = (
            dict(
                x0=float(z["x0"]),
                y0=float(z["y0"]),
                h=float(z["h"]),
                bx=float(z["bx"]),
                by=float(z["by"]),
                B=spline_filter(z["bank"].astype(float), order=3),
                Z=[spline_filter(z[k].astype(float), order=3) for k in ("all", "up", "low")],
            )
            if ok
            else False
        )
    return _SM


SM_NEAR = (2.0, 12.0)  # m from the road's edge: up to here exactly the lap's height, from here on the smoothed ground


def height(P, low_=True, mounds=True, inner=True):
    """one smooth function for every surface: the lap's own height on and by the road, the smoothed ground beyond, the land round T1 at its own level"""
    from scipy.ndimage import map_coordinates

    P = np.atleast_2d(np.asarray(P, float))
    s, rs = height_rough(P)
    S = _smoothed()
    if not S:
        return s + rs
    if mounds and low_:
        import banks as _BK, station as _ST

        return _ST.dip(P, height(P, low_, False) + _BK.delta(P))
    if inner and low_:  # the land inside the back straight, up to the retaining wall's top (inner.py)
        import inner as _IN

        return height(P, low_, False, False) + _IN.delta(P)
    d, j = TREE.query(P)
    de = d - (wl + wr)[j] / 2
    bh, bw = S["B"].shape
    iy, ix = P[:, 1] - S["by"], P[:, 0] - S["bx"]
    inb = (iy > 0) & (iy < bh - 1) & (ix > 0) & (ix < bw - 1)
    rs = np.zeros(len(P))
    rs[inb] = map_coordinates(S["B"], [iy[inb], ix[inb]], order=3, mode="nearest", prefilter=False) * _ss(de[inb] / 3.0)
    w = _ss((de - SM_NEAR[0]) / (SM_NEAR[1] - SM_NEAR[0]))
    k = np.flatnonzero(w > 0)
    if not len(k):
        return s + rs
    Q = P[k]
    ij = [(Q[:, 1] - S["y0"]) / S["h"], (Q[:, 0] - S["x0"]) / S["h"]]
    a, up, low = (map_coordinates(Z, ij, order=3, mode="nearest", prefilter=False) for Z in S["Z"])
    T, m = tall_side(Q)
    g = a + T * (up + (low - up) * m - a)
    out = s + rs
    out[k] += w[k] * (g - s[k])
    return rim(pads(P, lowland(P, out) if low_ else out), P)


# ---- the site's outer border: the ground runs out to the plain around it (backdrop.py: -0.55 m), no step
SITE, RIM = (-704.0, 1080.0, -640.0, 947.0), 45.0


def rim(h, P):
    d = np.minimum(np.minimum(P[:, 0] - SITE[0], SITE[1] - P[:, 0]), np.minimum(P[:, 1] - SITE[2], SITE[3] - P[:, 1]))
    w = _ss(1 - d / RIM)
    return h * (1 - w) - 0.5 * w


# ---- the land round T1: it lies level with the main straight (elevation data, helicopter shots of 2024); the corner stands on a bank whose top edges are drawn in
# lowland.json ("crests": points with the bank's slope), and the ground falls from them to the land's level. "region" is everything on the low side; it runs out over `fade` m elsewhere
_LW = None


def _lowland():
    """every stretch of low land in lowland.json: the one round T1 (the file itself) and the ones listed under "more" """
    global _LW
    if _LW is None:
        from scipy.ndimage import gaussian_filter1d

        f = V2 / "lowland.json"
        if not f.exists():
            _LW = []
            return _LW
        F = json.loads(f.read_text())
        out = []
        for J in [F] + F.get("more", []):
            C = []
            for c in J["crests"]:
                c = np.array(c, float)
                l = shapely.linestrings(c[:, :2])
                u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(c[:, :2], axis=0), axis=1))]
                t = np.arange(0, u[-1] + 0.5, 0.5)
                q = np.stack([np.interp(t, u, c[:, j]) for j in (0, 1)], 1)
                C.append((l, t, gaussian_filter1d(height(q, False), 5.0, mode="nearest"), np.interp(t, u, c[:, 2])))
            R = shapely.polygons(np.array(J["region"], float))
            shapely.prepare(R)
            top = shapely.union_all([c[0] for c in C]).buffer(4.0)
            out.append(
                dict(
                    C=C,
                    R=R,
                    rim=R.exterior.difference(top),
                    top=top,
                    level=J["level"],
                    fade=J["fade"],
                    box=np.array(R.bounds),
                    low=bool(J.get("lower_only")),
                )
            )
        _LW = out
    return _LW


def lowland(P, h):
    for J in _lowland():
        h = _lower(J, P, h)
    return h


def _lower(J, P, h):
    b = J["box"]
    k = np.flatnonzero((P[:, 0] > b[0]) & (P[:, 0] < b[2]) & (P[:, 1] > b[1]) & (P[:, 1] < b[3]))
    k = k[shapely.contains_xy(J["R"], P[k, 0], P[k, 1])]
    if not len(k):
        return h
    q = shapely.points(P[k])
    r = 0.30
    z = np.ones(len(k))
    dm = np.full(len(k), 1e9)  # the highest of the level land and every bank, rounded where they meet
    for l, t, hc, sl in J["C"]:
        d = shapely.distance(l, q)
        n = np.flatnonzero(d < 60.0)
        u = shapely.line_locate_point(l, q[n])
        z[n] += np.exp(np.clip((np.interp(u, t, hc) - np.interp(u, t, sl) * np.maximum(d[n] - 0.4, 0) - J["level"]) / r, -40, 200))
        dm = np.minimum(dm, d)
    z = J["level"] + r * np.log(z)
    e = z - h[k]
    if J["low"]:
        e = -0.12 * np.logaddexp(0.0, -e / 0.12)  # it only ever lowers, with a soft edge
    w = _ss(shapely.distance(J["rim"], q) / J["fade"])
    g = _ss(dm / 1.4)
    h = h.copy()
    h[k] += w * g * e
    return h


# ---- level ground under buildings (pads.json, drawn by hand): strips along the main straight, in its own axes, each with its height along x
_PD = None


def pads(P, h):
    global _PD
    if _PD is None:
        _PD = json.loads((V2 / "pads.json").read_text()) if (V2 / "pads.json").exists() else {"pads": []}
    for p in _PD["pads"]:
        o, e = np.array(_PD["origin"]), np.array(_PD["along"])
        q = P - o
        x, y = q @ e, q @ np.array([-e[1], e[0]])
        x0, x1, y0, y1 = p["box"]
        fx, fy = p["fade"]
        w = _ss(1 - np.maximum(np.maximum(x0 - x, x - x1), 0) / fx) * _ss(1 - np.maximum(np.maximum(y0 - y, y - y1), 0) / fy)
        k = np.flatnonzero(w > 0)
        if len(k):
            h = h.copy()
            h[k] += w[k] * (np.interp(x[k], *np.array(p["z"], float).T) - h[k])
    return h


def tall_side(Q):
    """at Q: how much the tall wall parts the ground (1 along it, 0 at its ends and away from it), and which side (0 up, 1 down)"""
    Z = _shelf()
    T, m = np.zeros(len(Q)), np.zeros(len(Q))
    k = np.flatnonzero(((Q > Z["box"][0] - 30) & (Q < Z["box"][1] + 30)).all(1))
    if len(k):
        q = shapely.points(Q[k])
        d = shapely.distance(Z["line"], q)
        u = shapely.line_locate_point(Z["line"], q)
        inB = shapely.contains(Z["B"], q)
        T[k] = _ss(u / 10.0) * _ss((Z["line"].length - u) / 28.0) * (1 - _ss((d - 20.0) / 10.0))
        m[k] = np.where(inB | (d < 0.2), np.clip((np.where(inB, d, -d) + 0.18) / 0.36, 0, 1), 0.0) * _ss(
            shapely.distance(Z["ends"], q) / END_FADE
        )
    return T, m
