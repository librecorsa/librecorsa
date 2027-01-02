"""The grass spectator banks: part of the ground itself. mounds.json names every lawn between the service road behind the walls and the promenade, and the line and height of its crest;
the ground inside spans like a membrane from its own height at the lawn's edge up to the crest and down again. frame.height adds delta; nothing is laid over the ground any more."""

import json
from pathlib import Path
import numpy as np, shapely

V2 = Path(__file__).resolve().parent
STEP = 2.0
SRC, CACHE = V2 / "mounds.json", V2 / "out/mounds.npz"
_D = None


def mounds():
    return json.loads(SRC.read_text())["mounds"] if SRC.exists() else []


def region(m):
    return shapely.union_all([shapely.Polygon(p[0], p[1:]).buffer(0) for p in m["region"]])


def _key():
    return sum(
        p.stat().st_mtime % 1e6
        for p in (SRC, V2 / "out/ground_smooth.npz", V2 / "out/road_heights.npz", V2 / "lowland.json", V2 / "pads.json", V2 / "inner.json")
        if p.exists()
    )


def ledge(m):
    """a retaining wall at a lawn's edge (mounds.json: ledge = its foot and its height over the ground in front): foot (n, 2), height of its top, height over the ground in front, unit normal into the lawn, metres along"""
    import frame as FR
    from scipy.ndimage import gaussian_filter1d

    A = np.array(m["ledge"], float)
    P = A[:, :2]
    t = np.gradient(P, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    n = np.c_[-t[:, 1], t[:, 0]]
    i = len(P) // 3
    n = n * (-1 if shapely.contains_xy(shapely.Polygon(m["front"]), *(P[i] + n[i])) else 1)
    return (
        P,
        gaussian_filter1d(FR.height(P - n * 0.8, mounds=False), 3.0, mode="nearest") + A[:, 2],
        A[:, 2],
        n,
        np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))],
    )


def _step(m):
    """how much of a lawn's lift the ground gets at P: none in front of its wall, all of it behind (the ground climbs inside the wall's thickness)"""
    l, fr = shapely.linestrings(np.array(m["ledge"], float)[:, :2]), shapely.Polygon(m["front"]).buffer(0.01)
    shapely.prepare(l)
    shapely.prepare(fr)

    def f(P):
        u = np.clip((shapely.distance(l, shapely.points(P)) - 0.04) / 0.2, 0, 1)
        return np.where(shapely.contains_xy(fr, P[:, 0], P[:, 1]), 0.0, u * u * (3 - 2 * u))

    return f


def _solve(g, crest, base, level=(), half=2.4, hold=(), wall=None):
    """heights over one lawn's cells: the ground's own outside it, the crest line's on the crest, evenly between"""
    import scipy.sparse as sp
    from scipy.sparse.linalg import spsolve

    x0, y0, x1, y1 = g.bounds
    x0, y0 = np.floor(x0 / STEP) * STEP - 3 * STEP, np.floor(y0 / STEP) * STEP - 3 * STEP
    nx, ny = int((x1 - x0) / STEP) + 4, int((y1 - y0) / STEP) + 4
    X, Y = np.meshgrid(x0 + STEP * np.arange(nx), y0 + STEP * np.arange(ny))
    Q = np.c_[X.ravel(), Y.ravel()]
    near = shapely.contains_xy(g.buffer(4 * STEP), Q[:, 0], Q[:, 1])
    q = shapely.points(Q)
    b = np.zeros(len(Q))
    b[near] = base(Q[near])
    d = np.where(shapely.contains_xy(g, Q[:, 0], Q[:, 1]), shapely.distance(g.boundary, q), 0.0)
    l = shapely.linestrings(crest[:, :2])
    dc = np.full(len(Q), 1e9)
    dc[near] = shapely.distance(l, q[near])
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(crest[:, :2], axis=0), axis=1))]
    z = b.copy()
    top = (dc < 1.5) & (d > 2.5)
    z[top] = np.maximum(b[top], np.interp(shapely.line_locate_point(l, q[top]), u, crest[:, 2]))
    for q_ in level:  # a road on the slope: level across, at its own height
        q_ = np.array(q_, float)
        lq = shapely.linestrings(q_[:, :2])
        uq = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q_[:, :2], axis=0), axis=1))]
        dq = np.full(len(Q), 1e9)
        dq[near] = shapely.distance(lq, q[near])
        on = (dq < half) & (d > 0.6)
        z[on] = np.interp(shapely.line_locate_point(lq, q[on]), uq, q_[:, 2])
        top = top | on
    if (
        wall is not None
    ):  # the ground behind a wall starts at its top; the lift runs on under the ground in front, where it is not used (_step)
        P_, zt, fr = wall
        lw = shapely.linestrings(P_)
        uw = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P_, axis=0), axis=1))]
        dw = np.full(len(Q), 1e9)
        dw[near] = shapely.distance(lw, q[near])
        on = ((dw < 0.9) | (shapely.contains_xy(fr, Q[:, 0], Q[:, 1]) & near)) & (d > 0.3)
        z[on] = np.interp(shapely.line_locate_point(lw, q[on]), uw, zt)
        top = top | on
    held = np.zeros(len(Q), bool)
    for h_ in hold:
        held |= shapely.contains_xy(shapely.Polygon(h_).buffer(0.3), Q[:, 0], Q[:, 1])  # a road along the lawn's edge that keeps its height
    z[held] = b[held]
    top = top | held
    un = (d > 0.6) & ~top
    ix = np.full(len(Q), -1)
    ix[un] = np.arange(un.sum())
    k = np.flatnonzero(un)
    n = len(k)
    r, c, rhs = [k * 0 + np.arange(n)], [np.arange(n)], np.zeros(n)
    v = [np.full(n, 4.0)]
    for o in (1, -1, nx, -nx):
        t = k + o
        i = ix[t]
        m = i >= 0
        r.append(np.flatnonzero(m))
        c.append(i[m])
        v.append(np.full(m.sum(), -1.0))
        rhs[~m] += z[t[~m]]
    z[k] = spsolve(sp.csr_matrix((np.concatenate(v), (np.concatenate(r), np.concatenate(c))), shape=(n, n)).tocsc(), rhs)
    return (
        x0,
        y0,
        (z - b).reshape(ny, nx),
        d.reshape(ny, nx),
        (np.clip(shapely.distance(shapely.MultiPoint(Q[held]), q) / 6.0, 0, 1) if held.any() else np.ones(len(Q))).reshape(ny, nx),
    )


def _near_level(m, x0, y0, shape):
    """how much the slopes are softened: hardly at all under the ramps and paths that lie level across, fully 8 m away from them"""
    l = shapely.multilinestrings([shapely.linestrings(np.array(q, float)[:, :2]) for q in m["level"]])
    X, Y = np.meshgrid(x0 + STEP * np.arange(shape[1]), y0 + STEP * np.arange(shape[0]))
    return np.interp(shapely.distance(l, shapely.points(X, Y)), [2.5, 8.0], [0.25, 1.0])


def build():
    import frame as FR
    from scipy.ndimage import gaussian_filter

    out = {}
    for i, m in enumerate(mounds()):
        L = ledge(m) if m.get("ledge") else None
        fr = shapely.Polygon(m["front"]).buffer(0) if L else None
        x0, y0, z, d, far = _solve(
            shapely.union_all([region(m).buffer(0.35), fr]) if L else region(m),
            np.array(m["crest"], float),
            lambda P: FR.height(P, mounds=False),
            m.get("level", ()),
            m.get("half", 2.4),
            m.get("hold", ()),
            (L[0], L[1], fr) if L else None,
        )
        far = far * _near_level(m, x0, y0, z.shape) if m.get("crisp") else far
        f = np.clip(d / 4.0, 0, 1)
        z = (z + (gaussian_filter(z, 1.1) - z) * far) * f * f * (3 - 2 * f)
        out[f"x{i}"], out[f"z{i}"] = np.array([x0, y0]), z.astype(np.float32)
    np.savez_compressed(CACHE, key=_key(), n=len(mounds()), **out)
    print(
        f"  banks: {len(mounds())} lawns raised, highest {max((float(out[k].max()) for k in out if k[0] == 'z'), default=0):.1f} m over the land"
    )


def delta(P):
    """how far the banks lift the ground at P (true metres)"""
    global _D
    from scipy.ndimage import map_coordinates, spline_filter

    if _D is None:
        if not SRC.exists():
            _D = []
            return np.zeros(len(P))
        try:
            ok = abs(float(np.load(CACHE)["key"]) - _key()) < 1e-3
        except (OSError, KeyError):
            ok = False
        if not ok:
            build()
        J = np.load(CACHE)
        _D = [
            (J[f"x{i}"], spline_filter(J[f"z{i}"].astype(float), order=3), _step(q) if q.get("ledge") else None)
            for i, q in enumerate(mounds()[: int(J["n"])])
        ]
    out = np.zeros(len(P))
    for o, z, st in _D:
        a, b = (P[:, 1] - o[1]) / STEP, (P[:, 0] - o[0]) / STEP
        k = np.flatnonzero((a > 0) & (b > 0) & (a < z.shape[0] - 1) & (b < z.shape[1] - 1))
        if len(k):
            v = map_coordinates(z, [a[k], b[k]], order=3, mode="nearest", prefilter=False)
            v = v * st(P[k]) if st else v
            out[k] += np.where(np.abs(v) < 2e-3, 0.0, v)
    return out


def slopes(name, step=3.0):
    """triangles on a bank's viewing side, for the crowd: V (true metres and height), T, height over the lawn's foot / the crest's, unit normals"""
    import frame as FR
    from scipy.spatial import Delaunay

    m = next(q for q in mounds() if q["name"] == name)
    g = region(m).buffer(-1.0)
    x0, y0, x1, y1 = g.bounds
    X, Y = np.meshgrid(np.arange(x0, x1, step), np.arange(y0, y1, step))
    Q = np.c_[X.ravel(), Y.ravel()]
    Q = Q[shapely.contains_xy(g, Q[:, 0], Q[:, 1])]
    T = Delaunay(Q).simplices
    c = Q[T].mean(1)
    T = T[shapely.contains_xy(g, c[:, 0], c[:, 1])]
    V = np.c_[Q, FR.height(Q)]
    k = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    fl = k[:, 2] < 0
    T[fl] = T[fl][:, ::-1]
    k[fl] *= -1
    cr = np.array(m["crest"], float)
    l = shapely.linestrings(cr[:, :2])
    q = shapely.points(V[T].mean(1)[:, :2])
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(cr[:, :2], axis=0), axis=1))]
    top = np.interp(shapely.line_locate_point(l, q), u, cr[:, 2])
    return (
        V,
        T,
        V[T].mean(1)[:, 2] / np.maximum(top, 0.5),
        k / np.linalg.norm(k, axis=1, keepdims=True),
        shapely.line_locate_point(l, q) / u[-1],
        shapely.distance(l, q),
    )


def fields():
    return []  # the banks are the ground's own shape: nothing for the callers that used to lay them on top


def meshes():
    return []


def crest(name="T3T5", f=0.93):
    return np.zeros((0, 2))


if __name__ == "__main__":
    build()
