"""The shapes the cockpit's parts are made from. A part is (positions, normals, uvs, triangles), in the car's metres:
+X left, +Y up, +Z forward, triangles counter-clockwise from outside."""
from dataclasses import dataclass

import numpy as np

import atlas


@dataclass
class Part:
    pos: np.ndarray
    nrm: np.ndarray
    uv: np.ndarray
    tri: np.ndarray

    def at(self, move=(0, 0, 0), turn=None):
        """Turned by a 3x3 matrix, then moved"""
        r = np.eye(3) if turn is None else np.asarray(turn, float)
        return Part(self.pos @ r.T + np.asarray(move, float), self.nrm @ r.T, self.uv.copy(), self.tri.copy())

    def mirrored(self):
        f = np.array([-1.0, 1, 1])
        return Part(self.pos * f, self.nrm * f, self.uv.copy(), self.tri[:, ::-1].copy())


def unit(v):
    v = np.asarray(v, float)
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def join(parts):
    parts = [p for p in parts if p is not None and len(p.tri)]
    base = np.cumsum([0] + [len(p.pos) for p in parts[:-1]])
    return Part(np.vstack([p.pos for p in parts]), np.vstack([p.nrm for p in parts]), np.vstack([p.uv for p in parts]),
                np.vstack([p.tri + b for p, b in zip(parts, base)]))


def both(p):
    """The part and its mirror image on the other side"""
    return join([p, p.mirrored()])


def facing(direction, up=(0, 1, 0)):
    """The turn that takes +Z to `direction` and +Y near `up`"""
    z = unit(direction)
    x = unit(np.cross(up, z))
    return np.stack([x, np.cross(z, x), z], 1)


def shaded(v, f, swatch, crease=40.0):
    """Normals smooth over edges flatter than `crease` degrees and split at sharper ones; one swatch for the whole part"""
    v, f = np.asarray(v, float), np.asarray(f, int)
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    fn = np.cross(b - a, c - a)
    keep = np.linalg.norm(fn, axis=1) > 1e-14
    f, fn = f[keep], fn[keep]
    un = unit(fn)
    key = np.unique(np.round(v / 1e-6).astype(np.int64), axis=0, return_inverse=True)[1].ravel()
    fk = key[f]
    around = [[] for _ in range(key.max() + 1)]
    for t, k in enumerate(fk):
        for i in range(3):
            around[k[i]].append((t, i))
    limit, corner = np.cos(np.radians(crease)), np.zeros((len(f), 3, 3))
    for faces in around:
        ts = np.array([t for t, _ in faces], int)
        if not len(ts):
            continue
        near = un[ts] @ un[ts].T >= limit
        sums = near @ fn[ts]
        for (t, i), n in zip(faces, sums):
            corner[t, i] = n
    corner = unit(corner)
    flat = np.concatenate([v[f].reshape(-1, 3), corner.reshape(-1, 3)], 1)
    u, inv = np.unique(np.round(flat, 6), axis=0, return_inverse=True)
    return Part(u[:, :3], unit(u[:, 3:]), np.tile(atlas.spot(swatch), (len(u), 1)), inv.reshape(-1, 3))


def grid(p, swatch=None, uv=None, close=False, flip=False, crease=60.0):
    """A sheet through rows x columns of points; `close` joins the last column to the first"""
    p = np.asarray(p, float)
    r, c, _ = p.shape
    i = np.arange(r * c).reshape(r, c)
    j = np.concatenate([i, i[:, :1]], 1) if close else i
    q = np.stack([j[:-1, :-1], j[:-1, 1:], j[1:, 1:], j[1:, :-1]], -1).reshape(-1, 4)
    f = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
    if flip:
        f = f[:, ::-1]
    if uv is None:
        return shaded(p.reshape(-1, 3), f, swatch, crease)
    v = p.reshape(-1, 3)
    n = np.zeros_like(v)
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    for k in range(3):
        np.add.at(n, f[:, k], fn)
    return Part(v, unit(n), np.asarray(uv, float).reshape(-1, 2), f)


def box(size, r=0.002, swatch="black", steps=1):
    """A box with rounded edges, centred"""
    h = np.asarray(size, float) / 2
    r = min(r, h.min() * 0.999)
    a = np.sin(np.linspace(0, np.pi / 4, steps + 1)) / np.sin(np.pi / 4) if steps else np.array([1.0])
    v, f, n = [], [], 0
    for ax in range(3):
        for s in (-1, 1):
            u, w = [(1, 2), (2, 0), (0, 1)][ax]
            ku = np.r_[-h[u] + r - r * np.tan(np.linspace(np.pi / 4, 0, steps + 1)), h[u] - r + r * np.tan(np.linspace(0, np.pi / 4, steps + 1))]
            kw = np.r_[-h[w] + r - r * np.tan(np.linspace(np.pi / 4, 0, steps + 1)), h[w] - r + r * np.tan(np.linspace(0, np.pi / 4, steps + 1))]
            g = np.zeros((len(ku), len(kw), 3))
            g[..., ax], g[..., u], g[..., w] = s * h[ax], ku[:, None], kw[None, :]
            core = np.clip(g, -(h - r), h - r)
            g = core + unit(g - core) * r
            i = np.arange(len(ku) * len(kw)).reshape(len(ku), len(kw)) + n
            q = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4)
            t = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
            v.append(g.reshape(-1, 3))
            f.append(t if s > 0 else t[:, ::-1])
            n += g.shape[0] * g.shape[1]
    del a
    return shaded(np.vstack(v), np.vstack(f), swatch, 50)


def turned(profile, swatch="black", sides=20, crease=35.0):
    """A turned part about +Z: `profile` is (radius, z) from its back to its front"""
    pr = np.asarray(profile, float)
    a = np.linspace(0, 2 * np.pi, sides, endpoint=False)
    p = np.stack([pr[:, :1] * np.cos(a), pr[:, :1] * np.sin(a), np.repeat(pr[:, 1:], sides, 1)], -1)
    return grid(p, swatch, close=True, crease=crease)


def frames(path, up=(0, 1, 0)):
    """The way along a path at each point, and two directions across it that don't twist"""
    path = np.asarray(path, float)
    t = unit(np.gradient(path, axis=0))
    side = np.zeros_like(path)
    s = unit(np.cross(up, t[0]))
    for i, d in enumerate(t):
        s = unit(s - d * (s @ d))
        side[i] = s
    return t, side, np.cross(t, side)


def smooth_path(points, n):
    """`n` points along a smooth curve through `points`"""
    from scipy.interpolate import CubicSpline
    p = np.asarray(points, float)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1) ** 0.5)]
    c = CubicSpline(s, p)
    fine = c(np.linspace(0, s[-1], 400))
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(fine, axis=0), axis=1))]
    return np.stack([np.interp(np.linspace(0, d[-1], n), d, fine[:, k]) for k in range(3)], 1)


def pipe(points, r, swatch="black", sides=10, n=None, smooth=True, ends=True):
    path = smooth_path(points, n or max(8, 6 * len(points))) if smooth else np.asarray(points, float)
    _, s, u = frames(path)
    a = np.linspace(0, 2 * np.pi, sides, endpoint=False)
    p = path[:, None] + r * (s[:, None] * np.cos(a)[None, :, None] + u[:, None] * np.sin(a)[None, :, None])
    if ends:
        p = np.concatenate([np.repeat(path[None, :1], sides, 1), p, np.repeat(path[None, -1:], sides, 1)])
    return grid(p, swatch, close=True, crease=50)


def strap(path, up, width, thick, tile=0.12):
    """A belt lying along `path`, its face towards `up` at each point. Webbing texture"""
    path = np.asarray(path, float)
    t = unit(np.gradient(path, axis=0))
    across = unit(np.cross(np.broadcast_to(up, path.shape), t))
    up = unit(np.cross(t, across))
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))] / tile
    ring = [(-.5, 0), (-.5, .7), (-.46, 1), (.46, 1), (.5, .7), (.5, 0)]
    p = np.stack([path + across * (w * width) + up * (h * thick) for w, h in ring], 1)
    u = np.array([0.0, 0.02, 0.05, 0.95, 0.98, 1.0])
    out = grid(p, uv=np.stack(np.broadcast_arrays(atlas.webbing_u(u)[None, :], d[:, None]), -1))
    if (out.nrm[2::6] * up).sum() < 0:
        out.tri, out.nrm = out.tri[:, ::-1].copy(), -out.nrm
    return out


def plate(outline, thick, swatch="black", bevel=0.0015, holes=()):
    """A flat plate in XY facing +Z, its outline (counter-clockwise) and holes cut through, with a bevelled front edge"""
    import mapbox_earcut as earcut
    from shapely.geometry import Polygon
    poly = Polygon(outline, holes)
    inner = poly.buffer(-bevel, join_style=2)
    rings = [np.asarray(r.coords)[:-1] for r in [inner.exterior, *inner.interiors]]
    v2 = np.vstack(rings)
    t = earcut.triangulate_float64(v2, np.cumsum([len(r) for r in rings]).astype(np.uint32)).reshape(-1, 3).astype(int)
    a, b, c = v2[t[:, 0]], v2[t[:, 1]], v2[t[:, 2]]
    bad = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0]) < 0
    t[bad] = t[bad][:, ::-1]
    parts = [shaded(np.c_[v2, np.full(len(v2), thick / 2)], t, swatch)]
    outer = [np.asarray(r.coords)[:-1] for r in [poly.exterior, *poly.interiors]]
    for r in outer:
        ccw = 0.5 * np.sum(r[:, 0] * np.roll(r[:, 1], -1) - np.roll(r[:, 0], -1) * r[:, 1]) > 0
        solid = r is outer[0]
        near = [np.asarray(i.coords)[:-1] for i in [inner.exterior, *inner.interiors]]
        top = min(near, key=lambda q: abs(len(q) - len(r)) + np.linalg.norm(q.mean(0) - r.mean(0)))
        if len(top) != len(r):
            top = r
        else:
            top = np.roll(top, -int(np.argmin(np.linalg.norm(top - r[0], axis=1))), 0)
            if np.linalg.norm(top[1] - r[1]) > np.linalg.norm(top[-1] - r[1]):
                top = np.roll(top[::-1], 1, 0)
        rows = np.stack([np.c_[r, np.full(len(r), -thick / 2)], np.c_[r, np.full(len(r), thick / 2 - bevel)], np.c_[top, np.full(len(r), thick / 2)]])
        parts.append(grid(rows, swatch, close=True, crease=30, flip=not ccw if solid else ccw))
    return join(parts)


def picture(name, width, height=None):
    """A flat label from the atlas in XY, facing +Z, upright"""
    x0, y0, x1, y1 = atlas.LABELS[name]
    height = height or width * (y1 - y0) / (x1 - x0)
    v = np.array([[-.5, -.5, 0], [.5, -.5, 0], [.5, .5, 0], [-.5, .5, 0]]) * [width, height, 1]
    s = atlas.SIZE
    uv = np.array([[x0, y1], [x1, y1], [x1, y0], [x0, y0]], float) / s
    return Part(v, np.tile([0.0, 0, 1], (4, 1)), uv, np.array([[0, 1, 2], [0, 2, 3]]))


def solid(field, low, high, step, triangles, swatch="black", keep=None):
    """The surface where `field(points)` is zero, inside it negative: marching cubes, then every corner pulled onto the surface
    and its normal taken from the field, so a coarse mesh still shades smoothly"""
    import fast_simplification
    from skimage.measure import marching_cubes
    axes = [np.arange(a, b + step, step) for a, b in zip(low, high)]
    g = np.stack(np.meshgrid(*axes, indexing="ij"), -1)
    val = np.concatenate([field(c) for c in np.array_split(g.reshape(-1, 3), 40)]).reshape(g.shape[:3])
    v, f, _, _ = marching_cubes(val, 0.0, spacing=(step,) * 3)
    v = v + np.asarray(low)

    def slope(p, h=5e-4):
        return np.stack([(field(p + h * e) - field(p - h * e)) / (2 * h) for e in np.eye(3)], 1)

    def onto(p, times):
        for _ in range(times):
            d = slope(p)
            p = p - d * (field(p) / np.maximum((d * d).sum(1), 0.05))[:, None].clip(-step, step)
        return p

    v = onto(v, 2)
    if len(f) > triangles:
        v, f = fast_simplification.simplify(v.astype(np.float32), f.astype(np.int32), target_count=triangles, agg=3)
        v = onto(v.astype(float), 3)
    n = unit(slope(v))
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    if (fn * (n[f[:, 0]] + n[f[:, 1]] + n[f[:, 2]])).sum() < 0:
        f = f[:, ::-1]
    if keep is not None:
        f = f[keep(v[f].mean(1))]
    used, f = np.unique(f, return_inverse=True)
    return Part(v[used], n[used], np.tile(atlas.spot(swatch), (len(used), 1)), f.reshape(-1, 3))


def smin(a, b, k):
    """The union of two fields, blended over `k` metres where they meet"""
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * h * k / 6
