"""The land inside the back straight and T16: inner.json names its outline, the line of the retaining wall along the back straight and lines of known height across it (the old runway, the pit
entry road, the wall outside T16). Between them the ground spans evenly; at the outline it meets the ground as it was, at the wall it steps up inside the wall's own thickness. frame.height adds delta."""

import json
from pathlib import Path
import numpy as np, shapely

V2 = Path(__file__).resolve().parent
STEP = 1.5
SRC, CACHE = V2 / "inner.json", V2 / "out/inner.npz"
_D = None


def _key():
    return sum(
        p.stat().st_mtime % 1e6
        for p in (SRC, V2 / "out/ground_smooth.npz", V2 / "out/road_heights.npz", V2 / "lowland.json", V2 / "pads.json")
        if p.exists()
    )


def wall_line():
    """the lines where the ground parts (true metres): the wall on either side of the link road, which comes through on a ramp"""
    return (
        shapely.multilinestrings([shapely.linestrings(np.array(w, float)) for w in json.loads(SRC.read_text())["wall"]])
        if SRC.exists()
        else shapely.MultiLineString()
    )


def build():
    import frame as FR, scipy.sparse as sp
    from scipy.sparse.linalg import spsolve
    from scipy.ndimage import gaussian_filter

    J = json.loads(SRC.read_text())
    g = shapely.Polygon(J["region"]).buffer(0)
    lw = wall_line()
    x0, y0, x1, y1 = g.bounds
    x0, y0 = np.floor(x0) - 6 * STEP, np.floor(y0) - 6 * STEP
    nx, ny = int((x1 - x0) / STEP) + 8, int((y1 - y0) / STEP) + 8
    X, Y = np.meshgrid(x0 + STEP * np.arange(nx), y0 + STEP * np.arange(ny))
    Q = np.c_[X.ravel(), Y.ravel()]
    q = shapely.points(Q)
    near = shapely.contains_xy(g.buffer(4 * STEP), Q[:, 0], Q[:, 1])
    b = np.zeros(len(Q))
    b[near] = FR.height(Q[near], mounds=False, inner=False)
    ins = shapely.contains_xy(g, Q[:, 0], Q[:, 1])
    dw = np.full(len(Q), 1e9)
    dw[near] = shapely.distance(lw, q[near])
    ow = (
        ~ins & near & (dw < 3.2 * STEP) & (shapely.distance(lw.boundary, q) > 3.4 * STEP)
    )  # just beyond the wall: the high side carried on, so the step itself is sharp
    d = np.where(ins, shapely.distance(shapely.LineString(np.r_[J["region"], J["region"][:1]]).difference(lw.buffer(0.3)), q), 0.0)
    z = b.copy()
    fix = np.zeros(len(Q), bool)
    for l in J["lines"]:
        l = np.array(l, float)
        li = shapely.linestrings(l[:, :2])
        u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(l[:, :2], axis=0), axis=1))]
        dl = np.full(len(Q), 1e9)
        dl[near] = shapely.distance(li, q[near])
        on = (dl < 0.9) & ins & (d > 1.5)
        z[on] = np.interp(shapely.line_locate_point(li, q[on]), u, l[:, 2])
        fix |= on
    un = (ins & (d > 0.4) & ~fix) | ow
    k = np.flatnonzero(un)
    ix = np.full(len(Q), -1)
    ix[k] = np.arange(len(k))
    n = len(k)
    r, c, v, rhs, dg = [], [], [], np.zeros(n), np.zeros(n)
    for o in (1, -1, nx, -nx):
        t = k + o
        free = (ow[k] | (dw[k] < 2 * STEP)) & ~(ins[t] | ow[t])
        i = ix[t]
        m = (i >= 0) & ~free
        r.append(np.flatnonzero(m))
        c.append(i[m])
        v.append(np.full(m.sum(), -1.0))
        kn = ~m & ~free
        rhs[kn] += z[t[kn]]
        dg[~free] += 1.0  # nothing pulls it down across the wall
    r.append(np.arange(n))
    c.append(np.arange(n))
    v.append(np.maximum(dg, 1e-6))
    z[k] = spsolve(sp.csr_matrix((np.concatenate(v), (np.concatenate(r), np.concatenate(c))), shape=(n, n)).tocsc(), rhs)
    D = (z - b).reshape(ny, nx)
    M = (ins | ow).reshape(ny, nx).astype(float)
    s = 2.2 / STEP
    D = np.where(M > 0, gaussian_filter(D * M, s) / np.maximum(gaussian_filter(M, s), 1e-6), 0.0)
    f = np.where(ow, 1.0, np.clip(d / 6.0, 0, 1)).reshape(ny, nx)
    D = D * f * f * (3 - 2 * f)
    np.savez_compressed(CACHE, key=_key(), x0=x0, y0=y0, D=D.astype(np.float32))
    print(f"  inner land: {g.area / 1e4:.1f} ha, up to {D.max():.1f} m over the old ground")


def delta(P):
    """how far this land stands over the ground as it was, at P (true metres)"""
    global _D
    from scipy.ndimage import map_coordinates

    if _D is None:
        if not SRC.exists():
            _D = False
            return np.zeros(len(P))
        try:
            ok = abs(float(np.load(CACHE)["key"]) - _key()) < 1e-3
        except (OSError, KeyError):
            ok = False
        if not ok:
            build()
        Z = np.load(CACHE)
        J = json.loads(SRC.read_text())
        g = shapely.Polygon(J["region"]).buffer(0)
        l = wall_line()
        r = shapely.union_all([g, l.buffer(0.2, cap_style="flat")])
        shapely.prepare(r)
        shapely.prepare(g)
        _D = dict(x0=float(Z["x0"]), y0=float(Z["y0"]), D=Z["D"].astype(float), g=g, r=r, l=l, box=np.array(r.bounds))
    out = np.zeros(len(P))
    if not _D:
        return out
    b = _D["box"]
    k = np.flatnonzero((P[:, 0] > b[0]) & (P[:, 0] < b[2]) & (P[:, 1] > b[1]) & (P[:, 1] < b[3]))
    k = k[shapely.contains_xy(_D["r"], P[k, 0], P[k, 1])]
    if not len(k):
        return out
    v = map_coordinates(_D["D"], [(P[k, 1] - _D["y0"]) / STEP, (P[k, 0] - _D["x0"]) / STEP], order=1, mode="nearest")
    q = shapely.points(P[k])
    sd = np.where(shapely.contains_xy(_D["g"], P[k, 0], P[k, 1]), 1, -1) * shapely.distance(_D["l"], q)
    out[k] = v * np.where(np.abs(sd) < 0.12, np.clip((sd + 0.08) / 0.16, 0, 1), (sd > 0).astype(float))
    return out
