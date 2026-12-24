"""Where things lie on the RS 5 DTM's skin: lamps, glass, vents, shut lines, in the frame of field.py (metres; y is the
distance from the centre line).

Read from five photographs of the 2019 car. Their cameras were solved together from 57 pixels of 20 points (wheel
centres, wing end plates, sun strip, lamps, grille, aerial), then each outline was projected from the photographs onto
the body. Residuals were 1 to 8 mm on most points. Three things nobody told the solver came out where the
regulations put them: the exhaust's exit (x = 1.51, z = 0.36; allowed 1.35 to 1.60, 0.275 to 0.425), the roof hatch
(x = 1.70 to 2.12; prescribed 1.70 to 2.13) and the wing's trailing edge (x = 4.04; Audi's 4.958 m overall length
puts it at 4.033)."""
from __future__ import annotations

import numpy as np

X, Y, Z = np.eye(3)


def catmull(P, n=8, closed=False):
    P = np.array(P, dtype=float)
    m = len(P)
    out = []
    for i in range(m if closed else m - 1):
        a = P[(i - 1) % m] if closed or i else 2 * P[0] - P[1]
        b, c = P[i], P[(i + 1) % m]
        d = P[(i + 2) % m] if closed or i + 2 < m else 2 * P[-1] - P[-2]
        for t in np.linspace(0, 1, n, endpoint=False):
            out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    if not closed:
        out.append(P[-1])
    return np.array(out)


def seg_dist(q, A, B):
    """Distances from points q (n, 2) to segments A-B (m, 2): (n, m)"""
    d = B - A
    L = np.maximum((d * d).sum(1), 1e-18)
    w = q[:, None] - A[None]
    t = np.clip((w * d).sum(-1) / L, 0, 1)
    r = w - t[..., None] * d
    return np.sqrt((r * r).sum(-1))


class Outline:
    """A closed curve drawn in a plane (axes u, v) and pushed through the body along the plane's normal. Called with
    points, gives the signed distance in that plane (negative inside); `near` limits it to one side of the car."""

    def __init__(self, pts, u, v, r=0.0, near=None):
        self.u, self.v = np.array(u, float) / np.linalg.norm(u), np.array(v, float) / np.linalg.norm(v)
        P = np.array(pts, float)
        if P.shape[1] == 3:
            P = np.stack([P @ self.u, P @ self.v], 1)
        if ((P[:, 0] * np.roll(P[:, 1], -1) - np.roll(P[:, 0], -1) * P[:, 1]).sum()) < 0:
            P = P[::-1]
        self.r = r
        self.P = self._inset(P, r) if r else P
        self.near = near

    @staticmethod
    def _inset(P, r):
        a, b = P - np.roll(P, 1, 0), np.roll(P, -1, 0) - P
        na = np.stack([-a[:, 1], a[:, 0]], 1) / np.linalg.norm(a, axis=1, keepdims=True)
        nb = np.stack([-b[:, 1], b[:, 0]], 1) / np.linalg.norm(b, axis=1, keepdims=True)
        n = na + nb
        n /= np.maximum((n * na).sum(1, keepdims=True), 0.35)
        return P + r * n

    def __call__(self, p, chunk=60000):
        p = np.asarray(p)
        q = np.stack([p @ self.u, p @ self.v], 1)
        out = np.empty(len(q))
        A, B = self.P, np.roll(self.P, -1, 0)
        lo, hi = A.min(0) - 0.06, A.max(0) + 0.06
        far = ((q < lo) | (q > hi)).any(1)
        out[far] = 0.06
        idx = np.nonzero(~far)[0]
        for s in range(0, len(idx), chunk):
            i = idx[s: s + chunk]
            k = q[i]
            d = seg_dist(k, A, B).min(1)
            c = ((A[None, :, 1] > k[:, 1:2]) != (B[None, :, 1] > k[:, 1:2]))
            with np.errstate(divide="ignore", invalid="ignore"):
                xs = A[None, :, 0] + (k[:, 1:2] - A[None, :, 1]) * (B - A)[None, :, 0] / (B - A)[None, :, 1]
            inside = (c & (k[:, 0:1] < xs)).sum(1) % 2 == 1
            out[i] = np.where(inside, -d, d)
        out -= self.r
        if self.near is not None:
            out = np.where(self.near(p), out, 0.06)
        return out


class Line:
    """An open curve drawn in a plane, as a groove 2 * half wide. `signed` is the distance to it, negative on its right,
    so the mesh can be cut cleanly along both edges; calling it gives the distance to the groove."""

    def __init__(self, pts, u, v, half=0.0021, near=None):
        self.u, self.v = np.array(u, float), np.array(v, float)
        P = np.array(pts, float)
        keep = np.r_[True, np.linalg.norm(np.diff(P, axis=0), axis=1) > 1e-6]
        self.P, self.half, self.near = P[keep], half, near
        d = np.diff(self.P, axis=0)
        n = np.stack([-d[:, 1], d[:, 0]], 1) / np.linalg.norm(d, axis=1, keepdims=True)
        self.n = n
        self.nv = np.vstack([n[:1], n[:-1] + n[1:], n[-1:]])                   # at the corners: the sum of both sides'

    def signed(self, p):
        q = np.stack([p @ self.u, p @ self.v], 1)
        A, B = self.P[:-1], self.P[1:]
        lo, hi = self.P.min(0) - 0.05, self.P.max(0) + 0.05
        k = ((q >= lo) & (q <= hi)).all(1)
        if self.near is not None:
            k &= self.near(p)
        out = np.full(len(q), 0.05)
        if k.any():
            w = q[k]
            d = B - A
            t = np.clip(((w[:, None] - A) * d).sum(-1) / (d * d).sum(1), 0, 1)
            r = w[:, None] - (A + t[..., None] * d)
            D = np.sqrt((r * r).sum(-1))
            i = D.argmin(1)
            row = np.arange(len(w))
            ti = t[row, i]
            n = np.where((ti <= 0)[:, None], self.nv[i], np.where((ti >= 1)[:, None], self.nv[i + 1], self.n[i]))
            out[k] = D[row, i] * np.where((r[row, i] * n).sum(1) >= 0, 1, -1)
        return out

    def __call__(self, p):
        return np.abs(self.signed(p)) - self.half


def outer(p):
    return p[:, 1] > 0.50


def above(z):
    return lambda p: p[:, 2] > z


# --- glass -------------------------------------------------------------------------------------------------------
_y = np.linspace(0, 1, 9)
SCREEN = Outline(
    [(0.418 + 0.40 * y * y, y) for y in _y * 0.655] + [(1.232, 0.548)] + [(1.140 + 0.30 * y * y, y) for y in _y[::-1] * 0.548][1:]
    + [(1.140, -0.2), (0.418, -0.2)], X, Y, r=0.0, near=above(0.70))
# the sun strip: the top 200 mm of the screen, the most the regulations allow
STRIP_X = lambda y: 1.140 + 0.30 * y * y - 0.150
FRONT_WINDOW = Outline(
    np.concatenate([[(0.868, 0.777), (1.10, 0.789), (1.40, 0.798), (1.849, 0.808), (1.873, 1.056)],
                    catmull([(1.76, 1.066), (1.64, 1.0695), (1.425, 1.058), (1.254, 1.022), (1.13, 0.957), (1.01, 0.866), (0.905, 0.790)], 6)]),
    X, Z, r=0.012, near=outer)
QUARTER_WINDOW = Outline(
    np.concatenate([[(1.905, 0.806), (1.929, 1.052)],
                    catmull([(2.083, 1.024), (2.219, 0.988), (2.357, 0.935), (2.475, 0.872), (2.560, 0.812)], 6),
                    [(2.548, 0.802), (2.30, 0.800)]]),
    X, Z, r=0.012, near=outer)
REAR_SCREEN = Outline(
    [(2.585 - 0.22 * y * y, y) for y in _y * 0.520] + [(2.70, 0.520), (2.853, 0.498), (3.004, 0.452), (3.14, 0.395)]
    + [(3.215 - 0.30 * y * y, y) for y in _y[::-1] * 0.37] + [(3.215, -0.2), (2.585, -0.2)], X, Y, near=above(0.70))
REAR_STRIP_X = lambda y: 2.585 - 0.22 * y * y + 0.135

# --- lamps -------------------------------------------------------------------------------------------------------
_corner = np.array([0.69, 0.72, 0.0])                       # along the nose's corner, seen square on
HEADLAMP = Outline([(-0.790, 0.452, 0.488), (-0.700, 0.545, 0.522), (-0.560, 0.690, 0.558), (-0.412, 0.806, 0.578),
                    (-0.384, 0.812, 0.545), (-0.412, 0.806, 0.450), (-0.560, 0.772, 0.446), (-0.717, 0.672, 0.445),
                    (-0.775, 0.560, 0.440), (-0.793, 0.518, 0.449)], _corner, Z, r=0.010,
                   near=lambda p: (p[:, 0] < -0.25) & (p[:, 1] > 0.38))
_tail = np.array([-0.50, 0.866, 0.0])
TAILLAMP = Outline([(3.684, 0.300, 0.658), (3.664, 0.403, 0.677), (3.600, 0.600, 0.683), (3.530, 0.735, 0.684), (3.478, 0.768, 0.676),
                    (3.462, 0.772, 0.600), (3.500, 0.757, 0.576), (3.588, 0.710, 0.570), (3.670, 0.550, 0.570), (3.690, 0.415, 0.603),
                    (3.690, 0.312, 0.640)], _tail, Z, r=0.008, near=lambda p: (p[:, 0] > 3.2) & (p[:, 1] > 0.25))

# --- openings ----------------------------------------------------------------------------------------------------
GRILLE = Outline([(0.0, 0.487), (0.366, 0.482), (0.455, 0.400), (0.440, 0.318), (0.0, 0.312), (-0.440, 0.318), (-0.455, 0.400), (-0.366, 0.482)],
                 Y, Z, r=0.010, near=lambda p: p[:, 0] < -0.60)
BONNET_VENT = Outline([(-0.368, 0.150), (-0.360, 0.492), (0.10, 0.556), (0.400, 0.556), (0.352, 0.413)], X, Y, r=0.006, near=above(0.50))
EXHAUST = Outline([(1.513 + 0.088 * np.cos(a), 0.364 + 0.063 * np.sin(a)) for a in np.linspace(0, 2 * np.pi, 40, endpoint=False)],
                  X, Z, near=outer)

# behind the front arch panel's trailing edge: the wheelhouse's outlet, a dark band widening downwards
ARCH_OUTLET = Outline([(0.292, 0.598), (0.330, 0.603), (0.470, 0.545), (0.620, 0.450), (0.740, 0.360), (0.845, 0.289), (0.742, 0.289), (0.52, 0.427)],
                      X, Z, r=0.004, near=lambda p: p[:, 1] > 0.70)

# --- shut lines --------------------------------------------------------------------------------------------------
DOOR_LINES = [
    Line(np.concatenate([[(0.600, 0.80), (0.545, 0.745)], catmull([(0.527, 0.700), (0.560, 0.610), (0.622, 0.490), (0.676, 0.370), (0.690, 0.270)], 6)]), X, Z, near=outer),
    Line(np.concatenate([[(1.889, 1.075), (1.866, 0.800)], catmull([(1.870, 0.760), (1.892, 0.690), (1.914, 0.590), (1.916, 0.480), (1.902, 0.380), (1.878, 0.270)], 6)]), X, Z, near=outer),
]
BONNET_LINES = [
    # clamshell: along the crest of the wing, down behind the headlamp and along the grille's top edge
    Line(catmull([(0.425, -0.02), (0.426, 0.20), (0.446, 0.40), (0.492, 0.600), (0.492, 0.690), (0.430, 0.750), (0.300, 0.775), (0.10, 0.765),
                  (-0.10, 0.738), (-0.30, 0.695), (-0.48, 0.632), (-0.62, 0.550), (-0.715, 0.455), (-0.765, 0.360), (-0.785, 0.250),
                  (-0.795, 0.120), (-0.798, -0.02)], 5), X, Y, near=lambda p: p[:, 2] > 0.498),
]
BOOT_LINES = [
    Line([(3.235, 0.0), (3.225, 0.20), (3.170, 0.400), (3.235, 0.530), (3.430, 0.640), (3.560, 0.655)], X, Y, near=lambda p: (p[:, 2] > 0.70) & (p[:, 0] > 3.1)),
    # the boot lid's lower edge across the tail: from the lamps down to the bumper's crease
    Line(np.concatenate([[(0.640, 0.690)], [(0.560, 0.565)], catmull([(0.520, 0.512), (0.470, 0.488), (0.30, 0.484), (0.0, 0.482)], 6)]), Y, Z,
         near=lambda p: (p[:, 0] > 3.55) & (p[:, 2] < 0.70)),
]
ROOF_HATCH = Line([(1.702, 0.020), (1.702, 0.420), (2.118, 0.420), (2.118, 0.020), (1.702, 0.020)], X, Y, half=0.0014, near=above(1.0))


def offset_points(outline, d=0.0, n=5, step=0.02):
    """The outline itself as points, moved out by d: corners rounded by its radius, long sides broken every `step`"""
    P, r = outline.P, outline.r + d
    out = []
    m = len(P)
    for i in range(m):
        a, b, c = P[i - 1], P[i], P[(i + 1) % m]
        na, nb = (np.array([q[1] - p[1], p[0] - q[0]]) / np.linalg.norm(q - p) for p, q in ((a, b), (b, c)))
        turn = (b - a)[0] * (c - b)[1] - (b - a)[1] * (c - b)[0]
        if turn > 0 and r > 0:
            t0, t1 = np.arctan2(na[1], na[0]), np.arctan2(nb[1], nb[0])
            dt = (t1 - t0) % (2 * np.pi)
            k = max(2, int(np.ceil(n * dt / (np.pi / 2))) + 1)
            out += [b + r * np.array([np.cos(t0 + dt * u), np.sin(t0 + dt * u)]) for u in np.linspace(0, 1, k)]
        else:
            w = na + nb
            out.append(b + w * r / max(w @ na, 0.35))
    Q = []
    for i in range(len(out)):
        a, b = out[i], out[(i + 1) % len(out)]
        k = max(1, int(np.ceil(np.linalg.norm(b - a) / step)))
        Q += [a + (b - a) * j / k for j in range(k)]
    return np.array(Q)
