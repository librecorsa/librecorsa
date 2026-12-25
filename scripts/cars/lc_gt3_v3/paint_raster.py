"""Triangles drawn on a picture: for every texel, which triangle covers it and where in the triangle it lies. Numpy only."""
import numpy as np


def triangles(q, T, shape, inside=0.0, far=None):
    """Which triangle covers each texel of a picture of `shape` (rows, columns), -1 where none does. `q`: the points in texels from the left and the
    top; a texel's middle is at a half. `inside`: how far outside an edge, as a share of the triangle, still counts. `far`: how far away each
    point is; then the nearest triangle wins, not the last"""
    h, w = shape
    out = np.full(shape, -1, np.int32)
    near = None if far is None else np.full(shape, np.inf, np.float32)
    A, B, C = (q[T[:, k]] for k in range(3))
    det = (B[:, 0] - A[:, 0]) * (C[:, 1] - A[:, 1]) - (C[:, 0] - A[:, 0]) * (B[:, 1] - A[:, 1])
    lo = np.floor(np.minimum(np.minimum(A, B), C) - 0.5).astype(int)
    hi = np.ceil(np.maximum(np.maximum(A, B), C) + 0.5).astype(int)
    lo, hi = np.maximum(lo, 0), np.minimum(hi, [w, h])
    for i in np.nonzero((np.abs(det) > 1e-12) & (lo < hi).all(1))[0]:
        (x0, y0), (x1, y1) = lo[i], hi[i]
        x, y = np.arange(x0, x1)[None] + 0.5 - A[i, 0], np.arange(y0, y1)[:, None] + 0.5 - A[i, 1]
        bx, by, cx, cy = B[i, 0] - A[i, 0], B[i, 1] - A[i, 1], C[i, 0] - A[i, 0], C[i, 1] - A[i, 1]
        u, v = (x * cy - y * cx) / det[i], (y * bx - x * by) / det[i]
        got = (u >= -inside) & (v >= -inside) & (u + v <= 1 + inside)
        if near is not None:
            f = far[T[i]]
            d = f[0] + (f[1] - f[0]) * u + (f[2] - f[0]) * v
            got &= d < near[y0:y1, x0:x1]
            near[y0:y1, x0:x1][got] = d[got]
        out[y0:y1, x0:x1][got] = i
    return out


def shares(q, T, which):
    """The three corners' shares at every covered texel: (texels, 3), in the order of np.nonzero(which >= 0)"""
    y, x = np.nonzero(which >= 0)
    t = T[which[y, x]]
    A, B, C = (q[t[:, k]] for k in range(3))
    px, py = x + 0.5 - A[:, 0], y + 0.5 - A[:, 1]
    det = (B[:, 0] - A[:, 0]) * (C[:, 1] - A[:, 1]) - (C[:, 0] - A[:, 0]) * (B[:, 1] - A[:, 1])
    u = (px * (C[:, 1] - A[:, 1]) - py * (C[:, 0] - A[:, 0])) / det
    v = (py * (B[:, 0] - A[:, 0]) - px * (B[:, 1] - A[:, 1])) / det
    return np.stack([1 - u - v, u, v], 1), t
