"""Ragged edges (five 2024 helicopter shots): grass grows into the gravel in tufts, up to a metre far, a little over the edge of paths and old asphalt; stones lie scattered over the asphalt
beside the gravel. A strip of the same grass (or gravel) lies a centimetre over the other surface along the edge; the picture's alpha (grain_tile.overgrown) times the corner's own lets it go
bit by bit. Picture, colour and shade are those of the ground it grows from, so where it starts there is nothing to see. Only drawn: the wheels feel the ground below."""

import numpy as np, shapely
from scipy.spatial import cKDTree

STEP = 2.0  # metres between the points along the edge


class Ground:
    """the drawn ground's own height: the triangles themselves, not the smooth field they were taken from"""

    def __init__(s, meshes, near):
        T = []
        for V, F in meshes:
            Q = V[F]
            c = Q.mean(1)
            m = shapely.intersects_xy(near, c[:, 0], -c[:, 2]) | (np.ptp(Q[..., 0], axis=1) > 6) | (np.ptp(Q[..., 2], axis=1) > 6)
            T.append(Q[m])
        s.T = np.concatenate(T)
        P = np.stack([s.T[..., 0], -s.T[..., 2]], -1)
        s.P = P
        s.tree = shapely.STRtree(shapely.polygons(np.concatenate([P, P[:, :1]], 1)))

    def at(s, P, other):
        h = np.full(len(P), -1e9)
        i, t = s.tree.query(shapely.points(P), predicate="dwithin", distance=0.02)
        a, b, c = (s.P[t, k] for k in range(3))
        p = P[i]
        d = (b[:, 1] - c[:, 1]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 1] - c[:, 1])
        ok = np.abs(d) > 1e-5
        i, t, a, b, c, p, d = (q[ok] for q in (i, t, a, b, c, p, d))
        u = ((b[:, 1] - c[:, 1]) * (p[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (p[:, 1] - c[:, 1])) / d
        v = ((c[:, 1] - a[:, 1]) * (p[:, 0] - c[:, 0]) + (a[:, 0] - c[:, 0]) * (p[:, 1] - c[:, 1])) / d
        z = s.T[t, 0, 1] * u + s.T[t, 1, 1] * v + s.T[t, 2, 1] * (1 - u - v)
        np.maximum.at(h, i, z)
        return np.where(h > -1e8, h, other)


def strip(src, dst, wide, area=None, inner=0.06):
    """where src may grow over dst, wide metres deep, and its edge there: (polygons, edge line)"""
    e = src.boundary.intersection(dst.buffer(0.03))
    if area is not None:
        e = e.intersection(area)
    e = shapely.union_all([q for q in shapely.get_parts(e) if q.geom_type in ("LineString", "LinearRing") and q.length > 0.4])
    if e.is_empty:
        return None, e
    room = dst.buffer(-1.05 * wide).buffer(1.2 * wide)  # a narrow piece would be overgrown from both sides and vanish
    g = e.buffer(wide, quad_segs=3).intersection(
        shapely.union_all([dst.intersection(room), e.buffer(inner, cap_style="flat").intersection(src)]).buffer(0.004)
    )
    return shapely.union_all([q for q in shapely.get_parts(g.simplify(0.03)) if q.geom_type == "Polygon" and q.area > 0.05]), e


def mesh(g, e, wide, ground, height, lift):
    """V (glTF), F, each corner's nearest point on the edge, and its alpha .5 .. 1"""
    g = shapely.segmentize(g, STEP)
    t = shapely.get_parts(shapely.constrained_delaunay_triangles(shapely.get_parts(g)))
    t = t[shapely.area(t) > 1e-5]
    C = shapely.get_coordinates(shapely.get_exterior_ring(t)).reshape(-1, 4, 2)[:, :3]
    P, F = np.unique(np.round(C.reshape(-1, 2), 3), axis=0, return_inverse=True)
    F = F.reshape(-1, 3)
    F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 0] != F[:, 2])]
    L = shapely.get_coordinates(shapely.segmentize(e, 0.2))
    d, i = cKDTree(L).query(P)
    d = np.where(d < 0.13, 0.0, np.sqrt(np.maximum(d * d - 0.0025, 0)))
    V = np.c_[P[:, 0], ground.at(P, height(P)) + lift, -P[:, 1]]
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    fl = np.cross(b - a, c - a)[:, 1] < 0
    F[fl] = F[fl][:, ::-1]
    return V, F, L[i], 1 - 0.5 * np.clip(d / wide, 0, 1)
