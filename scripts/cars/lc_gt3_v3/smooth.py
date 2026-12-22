"""
The smooth functions the LC-GT3 v3 body is written in: C2 splines through tables of measurements, and blends whose
curvature never jumps, so that a highlight runs over every join without a kink. Plain numpy, no Blender.
"""
import numpy as np


class Spline:
    """A natural C2 cubic through `keys`, straight beyond its ends. `c` may be (K,) or (K, J): J splines at once"""

    def __init__(self, keys, c):
        self.k = np.asarray(keys, float)
        self.c = np.asarray(c, float)
        n = len(self.k)
        h = np.diff(self.k)
        A, B = np.eye(n), np.zeros((n, n))
        for i in range(1, n - 1):
            A[i, i - 1], A[i, i], A[i, i + 1] = h[i - 1], 2 * (h[i - 1] + h[i]), h[i]
            B[i, i - 1], B[i, i], B[i, i + 1] = 6 / h[i - 1], -6 / h[i - 1] - 6 / h[i], 6 / h[i]
        self.D = np.linalg.solve(A, B)
        self.m = self.D @ self.c

    def parts(self, q):
        q = np.asarray(q, float)
        k = self.k
        qc = np.clip(q, k[0], k[-1])
        i = np.clip(np.searchsorted(k, qc, side="right") - 1, 0, len(k) - 2)
        h = k[i + 1] - k[i]
        a = (k[i + 1] - qc) / h
        b = 1.0 - a
        return i, a, b, h, q - qc

    def __call__(self, q):
        i, a, b, h, over = self.parts(q)
        x = (lambda v: v[..., None]) if self.c.ndim == 2 else (lambda v: v)
        c0, c1, m0, m1 = self.c[i], self.c[i + 1], self.m[i], self.m[i + 1]
        v = x(a) * c0 + x(b) * c1 + (x(a ** 3 - a) * m0 + x(b ** 3 - b) * m1) * x(h * h) / 6
        if np.any(over != 0.0):
            slope = (c1 - c0) / x(h) + (x(1 - 3 * a * a) * m0 + x(3 * b * b - 1) * m1) * x(h) / 6
            v = v + slope * x(over)
        return v


class Table:
    """A height field f(p, q) through a table of values: rows at the p keys, columns at the q keys (bicubic, C2).
    `even`: q is a distance from the centre line, so the table is mirrored about q = 0 and passes it level"""

    def __init__(self, p, q, rows, even=False):
        q, rows = np.asarray(q, float), np.asarray(rows, float)
        assert rows.shape == (len(p), len(q)), (rows.shape, len(p), len(q))
        if even:
            assert q[0] == 0.0
            q = np.concatenate([-q[:0:-1], q])
            rows = np.concatenate([rows[:, :0:-1], rows], axis=1)
        self.p, self.q, self.rows, self.even = list(p), q, rows, even
        self.sp = Spline(p, rows)
        self.sq = Spline(q, np.eye(len(q)))

    def with_rows(self, new):
        """The same table with other values in some rows, {p key: values}"""
        half = len(self.q) // 2 if self.even else 0
        rows = self.rows[:, half:].copy()
        for p, v in new.items():
            rows[self.p.index(p)] = v
        return Table(self.p, self.q[half:], rows, self.even)

    def __call__(self, p, q):
        return np.einsum("...j,...j->...", self.sp(p), self.sq(q))


def smax(a, b, k):
    """The larger of a and b, rounded over a band k wide (C2). A square corner comes out with a radius of about 0.57 k"""
    h = np.maximum(k - np.abs(a - b), 0.0) / k
    return np.maximum(a, b) + h * h * h * k / 6.0


def smin(a, b, k):
    return -smax(-a, -b, k)


def step(x, e0, e1):
    """0 before e0, 1 after e1, C2 between (e0 may be the larger)"""
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * t * (t * (6.0 * t - 15.0) + 10.0)


def band(x, a, b, soft):
    """1 between a and b, easing to 0 over `soft` outside them"""
    return step(x, a - soft, a) * (1.0 - step(x, b, b + soft))


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def polyline_resample(P, spacing=None, n=None):
    """Points at even steps along a polyline (open; ends kept)"""
    P = np.asarray(P, float)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    if n is None:
        n = max(2, int(np.ceil(s[-1] / spacing)) + 1)
    t = np.linspace(0.0, s[-1], n)
    return np.stack([np.interp(t, s, P[:, i]) for i in range(P.shape[1])], 1)


def curve(points, per=12):
    """A C2 curve through points (chord-length spline), dense"""
    P = np.asarray(points, float)
    if len(P) == 2:
        return polyline_resample(P, n=per + 1)
    s = np.r_[0.0, np.cumsum(np.maximum(np.linalg.norm(np.diff(P, axis=0), axis=1), 1e-9) ** 0.75)]
    t = np.unique(np.concatenate([np.linspace(s[i], s[i + 1], per + 1) for i in range(len(s) - 1)]))
    return Spline(s, P)(t)


def path(points, per=12, closed=False):
    """A line through points where some are corners: a point is a tuple of coordinates, with "c" as its last item for a
    corner. Runs between corners are smooth curves; `closed` joins the end to the start"""
    pts = [tuple(p) for p in points]
    corner = [isinstance(p[-1], str) for p in pts]
    xy = np.array([p[:-1] if c else p for p, c in zip(pts, corner)], float)
    if closed:
        if not any(corner):      # a smooth closed loop: go round once with an overlap, keep the middle
            n = len(xy)
            wrap = np.concatenate([xy[-3:], xy, xy[:4]])
            c = curve(wrap, per)
            return c[3 * per:(3 + n) * per]
        k = corner.index(True)
        xy = np.concatenate([xy[k:], xy[:k], xy[k:k + 1]])
        corner = corner[k:] + corner[:k] + [True]
    corner[0] = corner[-1] = True
    idx = [i for i, c in enumerate(corner) if c]
    out = []
    for a, b in zip(idx[:-1], idx[1:]):
        seg = curve(xy[a:b + 1], per)
        out.append(seg[:-1])
    if not closed:
        out.append(xy[-1:])
    return np.concatenate(out)


def round_corners(P, r, angle=22.0, n=5):
    """A closed 2D loop with every corner sharper than `angle` degrees cut back by about r (its two sides joined by a
    small curve). P is dense; r may be a function of the corner's position"""
    P = np.asarray(P, float)
    keep = np.linalg.norm(P - np.roll(P, 1, 0), axis=1) > 1e-7
    P = P[keep]
    a, b = P - np.roll(P, 1, 0), np.roll(P, -1, 0) - P
    turn = np.degrees(np.abs(np.arctan2(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0], (a * b).sum(1))))
    corners = np.nonzero(turn > angle)[0]
    if len(corners) == 0:
        return P
    s = np.r_[0.0, np.cumsum(np.linalg.norm(b, axis=1))]
    total = s[-1]
    Q = np.vstack([P, P[:1]])

    def at(t):
        t = t % total
        return np.array([np.interp(t, s, Q[:, 0]), np.interp(t, s, Q[:, 1])])

    cuts = []
    for c in corners:
        rc = r(P[c]) if callable(r) else r
        cuts.append((s[c], rc))
    # never more than 45 % of the way to the next corner
    for i in range(len(cuts)):
        t0, rc = cuts[i]
        nxt = (cuts[(i + 1) % len(cuts)][0] - t0) % total or total
        prv = (t0 - cuts[i - 1][0]) % total or total
        cuts[i] = (t0, min(rc, 0.45 * nxt, 0.45 * prv))
    out = []
    for i, (t0, rc) in enumerate(cuts):
        A, C, B = at(t0 - rc), at(t0), at(t0 + rc)
        for t in np.linspace(0, 1, n + 1):
            out.append((1 - t) ** 2 * A + 2 * t * (1 - t) * C + t * t * B)
        t1, r1 = cuts[(i + 1) % len(cuts)]
        lo, hi = t0 + rc, t0 + ((t1 - t0) % total or total) - r1
        inner = [v for v in np.concatenate([s[:-1], s[:-1] + total, s[:-1] + 2 * total]) if lo + 1e-6 < v < hi - 1e-6]
        out += [at(v) for v in sorted(inner)]
    return np.array(out)


def area2(P):
    return 0.5 * np.sum(P[:, 0] * np.roll(P[:, 1], -1) - np.roll(P[:, 0], -1) * P[:, 1])


def inside(Q, loops):
    """Whether each point of Q is inside the loops (even-odd, so a loop in a loop is a hole)"""
    Q = np.asarray(Q, float)
    res = np.zeros(len(Q), bool)
    for L in loops:
        x0, y0 = L[:, 0], L[:, 1]
        x1, y1 = np.roll(x0, -1), np.roll(y0, -1)
        for i in range(0, len(Q), 4096):
            q = Q[i:i + 4096]
            up = (y0[None] > q[:, 1:2]) != (y1[None] > q[:, 1:2])
            with np.errstate(divide="ignore", invalid="ignore"):
                xc = x0[None] + (q[:, 1:2] - y0[None]) * (x1 - x0)[None] / (y1 - y0)[None]
            res[i:i + 4096] ^= (np.count_nonzero(up & (q[:, 0:1] < xc), axis=1) % 2).astype(bool)
    return res


def loop_distance(Q, loops):
    """Each point's distance to the nearest loop edge"""
    Q = np.asarray(Q, float)
    d = np.full(len(Q), np.inf)
    for L in loops:
        A, B = L, np.roll(L, -1, 0)
        e = B - A
        ee = np.maximum((e * e).sum(1), 1e-18)
        for i in range(0, len(Q), 2048):
            q = Q[i:i + 2048, None, :]
            t = np.clip(((q - A[None]) * e[None]).sum(-1) / ee[None], 0, 1)
            d[i:i + 2048] = np.minimum(d[i:i + 2048], np.linalg.norm(q - (A[None] + t[..., None] * e[None]), axis=-1).min(1))
    return d


def simplify_closed(P, tol):
    """A closed dense loop with as few points as keep it within `tol` of the old one"""
    n = len(P)
    a = 0
    b = int(np.argmax(np.linalg.norm(P - P[0], axis=1)))
    Q = np.vstack([P, P[:1]])
    keep, todo = {a, b, n}, [(a, b), (b, n)]
    while todo:
        i, j = todo.pop()
        if j - i < 2:
            continue
        d = Q[j] - Q[i]
        L = np.linalg.norm(d)
        w = Q[i + 1:j] - Q[i]
        off = np.abs(w[:, 0] * d[1] - w[:, 1] * d[0]) / L if L > 1e-9 else np.linalg.norm(w, axis=1)
        k = int(np.argmax(off))
        if off[k] > tol:
            m = i + 1 + k
            keep.add(m)
            todo += [(i, m), (m, j)]
    return P[sorted(k for k in keep if k < n)]
