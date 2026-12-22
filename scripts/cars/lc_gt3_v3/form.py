"""
The LC-GT3 v3 body's form: one solid, written as a function that is negative inside the car and positive outside.

The solid is drawn the way a car is drawn, in three views. Each table below is a height field on a grid of stations:
how far the side stands out (SIDE, over y and z), how high the top is (TOP, over y and x), how far forward the nose
reaches (NOSE, over x and z), how far back the tail does (TAIL), and the same for the cabin (GLASS_SIDE, ROOF). They are
C2 splines through the numbers and are joined by blends whose radius is chosen place by place (smooth.smax), so a line
is as crisp or as soft as it is asked to be and the highlights run over it unbroken. Nothing is meshed here: skin.py
finds the surface by walking a ray out from inside the body, which also gives exact normals (the function's gradient).

Axes: x to the car's left, y to the rear (the front axle at -1.35, the rear at +1.35), z up from the ground; metres.
Only x >= 0 is written; the car is its own mirror image. All numbers here are my own drawing.
"""
import math

import numpy as np

from smooth import Table, smax, smin, step, band, unit

WHEEL_Y = 1.35
TYRE_R = {"F": 0.340, "R": 0.3525}
HUB_Z = {"F": 0.340, "R": 0.3525}
# the openings: their radius, and how far their centre stands above and behind the hub
ARCH = {"F": dict(r=0.369, dy=0.004, dz=0.008), "R": dict(r=0.381, dy=0.0, dz=0.005)}

SIDE = Table(
    [-2.32, -2.105, -1.895, -1.685, -1.35, -1.0, -0.6, -0.1, 0.4, 0.8, 1.1, 1.35, 1.7, 1.96, 2.23],
    [0.05, 0.25, 0.45, 0.62, 0.80, 1.0],
    [[0.925, 0.920, 0.900, 0.875, 0.835, 0.79],
     [0.963, 0.958, 0.943, 0.920, 0.880, 0.83],
     [0.996, 0.995, 0.988, 0.974, 0.940, 0.89],
     [1.009, 1.010, 1.007, 0.999, 0.973, 0.92],
     [1.006, 1.009, 1.010, 1.008, 0.996, 0.95],
     [0.999, 1.004, 1.006, 1.000, 0.980, 0.935],
     [0.958, 0.963, 0.966, 0.959, 0.932, 0.886],
     [0.905, 0.916, 0.928, 0.930, 0.907, 0.866],
     [0.894, 0.906, 0.920, 0.924, 0.903, 0.863],
     [0.928, 0.939, 0.953, 0.955, 0.932, 0.887],
     [0.990, 0.997, 1.006, 1.006, 0.988, 0.939],
     [1.002, 1.007, 1.010, 1.010, 1.007, 0.965],
     [1.000, 1.004, 1.007, 1.005, 0.988, 0.940],
     [0.974, 0.979, 0.983, 0.980, 0.956, 0.911],
     [0.940, 0.945, 0.948, 0.944, 0.919, 0.873]])

TOP = Table(
    [-2.275, -2.105, -1.935, -1.685, -1.35, -1.0, -0.65, -0.2, 0.3, 0.8, 1.2, 1.5, 1.78, 2.005, 2.23],
    [0.0, 0.2, 0.4, 0.55, 0.70, 0.82, 0.92, 1.02],
    [[0.552, 0.550, 0.542, 0.532, 0.518, 0.502, 0.482, 0.450],
     [0.624, 0.621, 0.610, 0.598, 0.585, 0.571, 0.551, 0.518],
     [0.683, 0.679, 0.666, 0.653, 0.648, 0.644, 0.626, 0.590],
     [0.745, 0.740, 0.724, 0.713, 0.727, 0.750, 0.737, 0.695],
     [0.799, 0.794, 0.776, 0.762, 0.787, 0.829, 0.820, 0.775],
     [0.844, 0.839, 0.820, 0.802, 0.812, 0.842, 0.833, 0.792],
     [0.880, 0.876, 0.860, 0.841, 0.832, 0.834, 0.820, 0.784],
     [0.900, 0.896, 0.884, 0.868, 0.850, 0.838, 0.820, 0.787],
     [0.905, 0.901, 0.891, 0.878, 0.862, 0.849, 0.832, 0.800],
     [0.915, 0.911, 0.903, 0.894, 0.884, 0.877, 0.863, 0.830],
     [0.925, 0.922, 0.916, 0.911, 0.913, 0.923, 0.913, 0.875],
     [0.924, 0.922, 0.917, 0.914, 0.919, 0.933, 0.921, 0.878],
     [0.912, 0.911, 0.908, 0.905, 0.904, 0.907, 0.889, 0.845],
     [0.913, 0.913, 0.910, 0.905, 0.898, 0.890, 0.867, 0.823],
     [0.936, 0.935, 0.930, 0.922, 0.909, 0.891, 0.863, 0.815]], even=True)

NOSE = Table(    # the y of the front face, over z (rows) and x
    [0.05, 0.20, 0.35, 0.50, 0.62, 0.75],
    [0.0, 0.25, 0.50, 0.70, 0.85, 1.0, 1.1],
    [[-2.195, -2.184, -2.150, -2.082, -1.985, -1.828, -1.660],
     [-2.215, -2.204, -2.170, -2.100, -2.000, -1.843, -1.675],
     [-2.215, -2.204, -2.168, -2.097, -1.996, -1.840, -1.672],
     [-2.192, -2.181, -2.144, -2.073, -1.975, -1.824, -1.660],
     [-2.135, -2.124, -2.088, -2.019, -1.925, -1.782, -1.626],
     [-2.010, -1.999, -1.965, -1.900, -1.815, -1.686, -1.545]], even=True)

TAIL = Table(    # the y of the rear face, over z and x
    [0.05, 0.20, 0.38, 0.52, 0.66, 0.80, 0.92],
    [0.0, 0.25, 0.50, 0.70, 0.85, 1.0, 1.1],
    [[1.987, 1.983, 1.969, 1.938, 1.884, 1.789, 1.690],
     [2.050, 2.046, 2.030, 1.999, 1.940, 1.841, 1.737],
     [2.122, 2.117, 2.101, 2.068, 2.007, 1.902, 1.793],
     [2.167, 2.163, 2.146, 2.111, 2.048, 1.940, 1.827],
     [2.183, 2.179, 2.163, 2.127, 2.064, 1.955, 1.840],
     [2.194, 2.189, 2.172, 2.136, 2.072, 1.962, 1.847],
     [2.216, 2.211, 2.193, 2.156, 2.090, 1.978, 1.861]], even=True)

GLASS_SIDE = Table(
    [-0.9, -0.5, -0.1, 0.3, 0.7, 1.1, 1.5, 1.9],
    [0.75, 0.90, 1.05, 1.20, 1.30],
    [[0.790, 0.750, 0.678, 0.585, 0.510],
     [0.822, 0.782, 0.712, 0.620, 0.547],
     [0.840, 0.802, 0.735, 0.645, 0.573],
     [0.838, 0.800, 0.734, 0.645, 0.573],
     [0.803, 0.766, 0.700, 0.612, 0.540],
     [0.738, 0.702, 0.638, 0.551, 0.480],
     [0.655, 0.621, 0.560, 0.476, 0.408],
     [0.565, 0.533, 0.475, 0.394, 0.328]])

_ROOF_Y = [-1.0, -0.75, -0.5, -0.25, 0.0, 0.17, 0.38, 0.62, 0.92, 1.2, 1.5, 1.8, 2.1]
_ROOF_C = [0.700, 0.833, 0.963, 1.083, 1.178, 1.215, 1.235, 1.229, 1.188, 1.115, 1.018, 0.912, 0.800]
_DROP_F = [0.0, 0.010, 0.046, 0.094, 0.160, 0.245]      # the windscreen's sweep, as a drop towards its edges
_DROP_M = [0.0, 0.004, 0.017, 0.036, 0.064, 0.105]      # the roof's crown
_DROP_R = [0.0, 0.006, 0.026, 0.054, 0.095, 0.150]      # the rear screen's
_wF = [1, 1, 1, 0.95, 0.70, 0.35, 0.10, 0, 0, 0, 0, 0, 0]
_wR = [0, 0, 0, 0, 0, 0, 0, 0.10, 0.45, 0.85, 1, 1, 1]
ROOF = Table(_ROOF_Y, [0.0, 0.2, 0.4, 0.55, 0.70, 0.85],
             [[c - (wf * f + wr * r + (1 - wf - wr) * m) for f, m, r in zip(_DROP_F, _DROP_M, _DROP_R)]
              for c, wf, wr in zip(_ROOF_C, _wF, _wR)], even=True)

# How soft the shoulder is along the car (the blend between the side and the top), over y: a crisp line runs over the
# front wing, dies away along the door and comes back over the rear wheel
_K_SHOULDER = Table([-2.33, -2.02, -1.77, -1.35, -0.9, -0.5, 0.1, 0.7, 1.05, 1.4, 1.8, 2.23], [0.0, 1.0],
                    [[v, v] for v in (0.10, 0.070, 0.045, 0.038, 0.045, 0.065, 0.075, 0.065, 0.045, 0.034, 0.032, 0.032)])


def arch_r(y, z, end):
    a = ARCH[end]
    yc = (-WHEEL_Y if end == "F" else WHEEL_Y) + a["dy"]
    return np.hypot(y - yc, z - (HUB_Z[end] + a["dz"]))


class Form:
    """The body as f(P) < 0. `door`: the skin under the front wing's trailing edge, which dives in behind the wheel;
    `inset`: the whole surface moved in (for glass, liners and inner skins)"""

    def __init__(self, door=False, inset=0.0, cabin=True):
        self.door, self.inset, self.cabin = door, inset, cabin

    # -- the views -------------------------------------------------------------------------------------------------
    def side(self, y, z):
        x = SIDE(y, z)
        # the wheel arches' flares: a crisp step out round each opening, then level to its edge. The front one has melted
        # away by the time it meets the shoulder over the wheel
        low = TOP(y, np.full_like(y, 0.95)) - _K_SHOULDER(y, np.zeros_like(y))
        x = x + 0.0125 * step(arch_r(y, z, "F"), 0.432, 0.409) * step(z, 0.02, 0.20) * step(z, low, low - 0.10)
        x = x + 0.0125 * step(arch_r(y, z, "R"), 0.446, 0.421) * step(z, 0.02, 0.20)
        # the body side's one feature line: rising from behind the front wheel to the haunch, the metal under it
        # falling away
        zl = 0.475 + 0.085 * step(y, -0.9, 0.95)
        fall = smax(zl - z, np.zeros_like(z), 0.018)
        x = x - 0.24 * smin(fall, np.full_like(z, 0.20), 0.06) * band(y, -0.45, 0.42, 0.50)
        if self.door:
            x = x - door_inset(y, z)
        return x

    def top(self, x, y):
        z = TOP(y, x)
        # the bonnet's raised centre: a crisp-edged plateau that starts at the nose and widens to the screen
        xb = 0.40 + 0.20 * step(y, -2.13, -0.75)
        z = z + 0.014 * step(np.abs(x), xb + 0.055, xb) * band(y, -1.90, -0.62, 0.30)
        return z

    @staticmethod
    def shoulder_k(x, y):
        ks = _K_SHOULDER(y, np.zeros_like(y))
        # over the nose the roll from the face to the bonnet is softer in the middle than at the lamps
        ks = ks + 0.05 * step(y, -1.90, -2.14) * step(x, 0.75, 0.35)
        # the tail's lip is crisp
        return ks * (1 - 0.20 * step(y, 1.95, 2.13))

    def f(self, P):
        x, y, z = np.abs(P[..., 0]), P[..., 1], P[..., 2]
        fs = x - self.side(y, z)
        fn = NOSE(z, x) - y
        ft = y - TAIL(z, x)
        a = smax(smax(fs, fn, 0.16), ft, 0.10)
        body = smax(a, z - self.top(x, y), self.shoulder_k(x, y))
        if not self.cabin:
            return body + self.inset
        gx = x - GLASS_SIDE(y, z)
        gz = z - ROOF(y, x)
        kg = 0.062 + 0.070 * step(y, -0.1, 0.8)
        g = np.maximum(smax(gx, gz, kg), 0.62 - z)     # (that limit lies inside the body)
        g = smax(g, y - 1.84, 0.12)
        ku = 0.030 + 0.170 * step(y, 0.72, 1.30)
        return smin(body, g, ku) + self.inset

    def shoulder(self, P):
        """Where a point lies across the blend between the side and the top: -1 at its top edge, 1 at its side edge"""
        x, y, z = np.abs(P[..., 0]), P[..., 1], P[..., 2]
        a = smax(smax(x - self.side(y, z), NOSE(z, x) - y, 0.16), y - TAIL(z, x), 0.10)
        return (a - (z - self.top(x, y))) / self.shoulder_k(x, y)

    def grad(self, P, e=4e-4):
        G = np.empty_like(P)
        for i in range(3):
            d = np.zeros(3)
            d[i] = e
            G[..., i] = self.f(P + d) - self.f(P - d)
        return G / (2 * e)

    def normal(self, P):
        return unit(self.grad(P))


def door_inset(y, z):
    """How far the door's skin stands in under the front wing's trailing edge (the open exit behind the wheel)"""
    return 0.118 * step(y, -0.42, -0.80) * step(z, 0.68, 0.46)


# ---------------------------------------------------------------------------------------------------------------------
# Rays: where on the surface a pair of flat coordinates lands. Two families cover the car
# ---------------------------------------------------------------------------------------------------------------------
class Rim:
    """(s, w): s runs round the car from the nose's middle (0) past the left side to the tail's middle; w is height
    below Z0 and an angle over the shoulder above it, so one flat sheet covers bumper, wings, doors, quarters and tail.
    Negative s is the car's right"""
    X0, YF, Z0, RW, A = 0.55, -1.72, 0.50, 0.45, 0.62
    reach = 1.35

    def __init__(self, tail=False, yr=1.72):
        self.YR = yr
        self.L = yr - self.YF
        self.TOTAL = 2 * self.X0 + 2 * self.A + self.L
        self.tail = tail       # flat() runs on past the tail's middle instead of back from the nose: for the rear end

    def rays(self, q):
        s, w = np.abs(q[:, 0]), q[:, 1]
        sg = np.where(q[:, 0] < 0, -1.0, 1.0)
        past = s > self.TOTAL
        s, sg = np.where(past, 2 * self.TOTAL - s, s), np.where(past, -sg, sg)
        X0, YF, YR, A, L = self.X0, self.YF, self.YR, self.A, self.L
        s1, s2, s3 = X0 + A, X0 + A + L, X0 + 2 * A + L
        ph = np.where(s < X0, 0.0, np.where(s < s1, (s - X0) / A * math.pi / 2, np.where(s < s2, math.pi / 2,
             np.where(s < s3, math.pi / 2 + (s - s2) / A * math.pi / 2, math.pi))))
        hx, hy = np.sin(ph), -np.cos(ph)
        ox = np.where(s < X0, s, np.where(s < s3, X0, X0 - (s - s3)))
        oy = np.where(s < s1, YF, np.where(s < s2, YF + (s - s1), YR))
        psi = np.maximum(w, 0.0) / self.RW
        O = np.stack([sg * ox, oy, self.Z0 + np.minimum(w, 0.0)], 1)
        D = np.stack([sg * hx * np.cos(psi), hy * np.cos(psi), np.sin(psi)], 1)
        return O, D

    def flat(self, P):
        P = np.asarray(P, float)
        x, y, z = np.abs(P[:, 0]), P[:, 1], P[:, 2]
        sg = np.where(P[:, 0] < 0, -1.0, 1.0)
        X0, YF, YR, A, L = self.X0, self.YF, self.YR, self.A, self.L
        s1, s2, s3 = X0 + A, X0 + A + L, X0 + 2 * A + L
        front, rear = y < YF, y > YR
        ph = np.where(front, np.arctan2(np.maximum(x - X0, 0), YF - y), 0.0)
        pr = np.where(rear, np.arctan2(y - YR, np.maximum(x - X0, 1e-9)), 0.0)
        s = np.where(front, np.where(x < X0, x, X0 + ph / (math.pi / 2) * A),
                     np.where(rear, np.where(x < X0, s3 + (X0 - x), s2 + pr / (math.pi / 2) * A), s1 + (y - YF)))
        hd = np.where(front, np.where(x < X0, YF - y, np.hypot(x - X0, y - YF)),
                      np.where(rear, np.where(x < X0, y - YR, np.hypot(x - X0, y - YR)), x - X0))
        w = np.where(z < self.Z0, z - self.Z0, self.RW * np.arctan2(z - self.Z0, hd))
        if self.tail:
            return np.stack([np.where(sg < 0, 2 * self.TOTAL - s, s), w], 1)
        return np.stack([sg * s, w], 1)


class Top:
    """(x, y) seen from above: bonnet, screens, roof and deck"""
    reach = 0.95

    def __init__(self, z0=0.42):
        self.z0 = z0

    def rays(self, q):
        n = len(q)
        return np.stack([q[:, 0], q[:, 1], np.full(n, self.z0)], 1), np.tile([0.0, 0.0, 1.0], (n, 1))

    def flat(self, P):
        return np.asarray(P, float)[:, :2].copy()


class SideView:
    """(y, z) seen from the left: rays run outwards"""
    reach = 0.95

    def __init__(self, x0=0.20):
        self.x0 = x0

    def rays(self, q):
        n = len(q)
        return np.stack([np.full(n, self.x0), q[:, 0], q[:, 1]], 1), np.tile([1.0, 0.0, 0.0], (n, 1))

    def flat(self, P):
        return np.asarray(P, float)[:, 1:].copy()


class EndView:
    """(x, z) seen from the front (sign -1) or the rear (+1)"""
    reach = 1.1

    def __init__(self, sign, y0=1.45):
        self.sign, self.y0 = sign, y0

    def rays(self, q):
        n = len(q)
        return np.stack([q[:, 0], np.full(n, self.sign * self.y0), q[:, 1]], 1), np.tile([0.0, self.sign, 0.0], (n, 1))

    def flat(self, P):
        return np.asarray(P, float)[:, [0, 2]].copy()


class Arc:
    """(a, y): an angle round the car's middle line, from one side over the roof to the other"""
    Z0, R = 0.55, 0.60
    reach = 1.25

    def rays(self, q):
        n = len(q)
        a = q[:, 0] / self.R
        return (np.stack([np.zeros(n), q[:, 1], np.full(n, self.Z0)], 1),
                np.stack([np.sin(a), np.zeros(n), np.cos(a)], 1))

    def flat(self, P):
        P = np.asarray(P, float)
        return np.stack([self.R * np.arctan2(P[:, 0], P[:, 2] - self.Z0), P[:, 1]], 1)


RIM, RIMT, ARC, TOPV, SIDEV, FRONTV, REARV = Rim(), Rim(tail=True, yr=1.48), Arc(), Top(), SideView(), EndView(-1), EndView(+1)
VIEWS = {"side": SIDEV, "top": TOPV, "front": FRONTV, "rear": REARV, "rim": RIM, "rimt": RIMT, "arc": ARC}


def line(form, fam, keys, per=10):
    """A line drawn on the surface, as a dense run of 3D points. Each key is (view, a, b) or (view, a, b, "c") for a
    corner: the view it is measured in and its two coordinates there; between keys the line is a smooth curve in the
    family's own flat coordinates"""
    from smooth import path
    flat = []
    for k in keys:
        P = land(form, VIEWS[k[0]], np.array([[k[1], k[2]]]))
        flat.append(tuple(fam.flat(P)[0]) + (("c",) if len(k) > 3 else ()))
    return land(form, fam, path(flat, per))


def land(form, fam, q):
    """Where the family's rays through the flat points q meet the surface"""
    q = np.asarray(q, float)
    out = np.empty((len(q), 3))
    for i in range(0, len(q), 60000):
        O, D = fam.rays(q[i:i + 60000])
        out[i:i + 60000] = O + D * walk_out(form, fam, O, D, q[i:i + 60000])[:, None]
    return out


def walk_out(form, fam, O, D, q):
    """How far along each ray the surface is. The function never climbs faster than about 1.8 per metre, so a step of
    -f / 1.8 can't pass through the surface; once close, secant steps finish it"""
    t = np.zeros(len(O))
    f = form.f(O)
    live = np.arange(len(O))
    for _ in range(14):
        live = live[(f[live] < -2e-3) & (t[live] < fam.reach)]
        if len(live) == 0:
            break
        t[live] += np.minimum(-f[live] / 1.8, 0.12)
        f[live] = form.f(O[live] + D[live] * t[live, None])
    a, fa = t.copy(), f.copy()
    b = a + np.maximum(-fa, 1e-5) * 1.1
    fb = form.f(O + D * b[:, None])
    for _ in range(5):
        d = fb - fa
        c = b - fb * (b - a) / np.where(np.abs(d) < 1e-14, 1e-14, d)
        a, fa, b = b, fb, c
        live = np.abs(b - a) > 1e-9
        if not live.any():
            break
        fb = fb.copy()
        fb[live] = form.f(O[live] + D[live] * b[live, None])
        a, fa = np.where(live, a, b), np.where(live, fa, fb * 0 - 1e-12)
    bad = np.nonzero(~(np.abs(form.f(O + D * b[:, None])) < 1e-6) | (b < 0) | (b > fam.reach + 0.05) | (np.abs(b - t) > 0.02))[0]
    if len(bad):
        b[bad] = search(form, fam, O[bad], D[bad], q[bad])
    return b


def search(form, fam, O, D, q, coarse=40, fine=22):
    """The slow way, for rays that graze the surface: small steps, then halving"""
    t0, t1 = np.zeros(len(O)), np.full(len(O), np.nan)
    found = np.zeros(len(O), bool)
    for t in np.linspace(0.0, fam.reach, coarse + 1)[1:]:
        todo = np.nonzero(~found)[0]
        if len(todo) == 0:
            break
        hit = form.f(O[todo] + D[todo] * t) > 0
        t1[todo[hit]], found[todo[hit]] = t, True
        t0[todo[~hit]] = t
    if not found.all():
        raise ValueError(f"{(~found).sum()} rays never leave the body, e.g. {O[~found][:4]}, {q[~found][:4]}")
    for _ in range(fine):
        tm = 0.5 * (t0 + t1)
        up = form.f(O + D * tm[:, None]) > 0
        t1, t0 = np.where(up, tm, t1), np.where(up, t0, tm)
    return 0.5 * (t0 + t1)


# ---------------------------------------------------------------------------------------------------------------------
# Guides: rows of points along the form's quick turns, for the panels' meshes to follow (skin.panel)
# ---------------------------------------------------------------------------------------------------------------------
def crest(form, fam, s, r):
    """The points at stations s of a rim family that lie at r across the shoulder (Form.shoulder)"""
    lo, hi = np.full(len(s), 0.02), np.full(len(s), 0.52)
    for _ in range(18):
        w = 0.5 * (lo + hi)
        low = form.shoulder(land(form, fam, np.stack([s, w], 1))) > r        # still on the side's half
        lo, hi = np.where(low, w, lo), np.where(low, hi, w)
    return land(form, fam, np.stack([s, w], 1))


def shoulder_guide(form, fam, s0, s1, rows=(-1.0, -0.72, -0.48, -0.26, -0.06, 0.14, 0.34, 0.58, 0.85)):
    """Rows along the shoulder between two stations of a rim family, the stations closer where the shoulder is crisper"""
    s = np.linspace(s0, s1, int(abs(s1 - s0) / 0.02) + 1)
    P = crest(form, fam, s, 0.0)
    k = form.shoulder_k(np.abs(P[:, 0]), P[:, 1])
    count = np.r_[0.0, np.cumsum(np.diff(s) / np.clip(0.45 * 0.5 * (k[1:] + k[:-1]), 0.008, 0.028))]
    s = np.interp(np.linspace(0, count[-1], int(count[-1]) + 1), count, s)
    out = []
    for r in rows:
        P = crest(form, fam, s, r)
        out.append(P[np.abs(form.shoulder(P) - r) < 0.02])
    return np.concatenate(out)


def shoulder_mask(form, y0, y1):
    return lambda P: (np.abs(form.shoulder(P) + 0.075) < 1.02) & (P[:, 1] > y0) & (P[:, 1] < y1) & (P[:, 2] < 1.0)


def ledge_guide(form, fam, foot, y0, y1, shares=(0.17, 0.34, 0.51, 0.67, 0.82, 0.94), h=0.020):
    """Rows along the ledge between the shoulder and the foot of the side window, where the body turns up to the glass"""
    y = np.linspace(y0, y1, int((y1 - y0) / h) + 1)
    top = fam.flat(np.stack([np.interp(y, foot[:, 1], foot[:, i]) for i in range(3)], 1))
    low = fam.flat(crest(form, fam, top[:, 0], -1.0))
    return np.concatenate([land(form, fam, low + (top - low) * k) for k in shares])


def ledge_mask(form, y0, y1):
    return lambda P: (form.shoulder(P) < -0.99) & (P[:, 1] > y0) & (P[:, 1] < y1) & (np.abs(P[:, 0]) > 0.6) & (P[:, 2] < 1.0)


def arch_guide(form, end, radii, step_deg=2.4, close=0.0032):
    """Rings round a wheel opening, over its flare. Where the shoulder comes down to the opening the rings draw together
    under its lowest row, and every other one ends"""
    c = ARCH[end]
    yc, zc = (-WHEEL_Y if end == "F" else WHEEL_Y) + c["dy"], HUB_Z[end] + c["dz"]
    a = np.radians(np.arange(-28, 208, step_deg))
    at = lambda r: land(form, SIDEV, np.stack([yc + r * np.cos(a), zc + r * np.sin(a)], 1))
    lo, hi = np.full(len(a), radii[0]), np.full(len(a), radii[-1])
    free = form.shoulder(at(hi)) > 0.97
    for _ in range(12):
        m = 0.5 * (lo + hi)
        under = form.shoulder(at(m)) > 0.97
        lo, hi = np.where(under, m, lo), np.where(under, hi, m)
    share = np.where(free, 1.0, (lo - radii[0]) / (radii[-1] - radii[0]))
    out = []
    for i, r in enumerate(radii):
        P = at(radii[0] + (r - radii[0]) * share)
        gap = share * (radii[-1] - radii[0]) / (len(radii) - 1)
        out.append(P[(P[:, 2] > 0.10) & (((len(radii) - 1 - i) % 2 == 0) | (gap > close))])
    return np.concatenate(out)


def arch_mask(end, r0, r1):
    return lambda P: (np.abs(P[:, 0]) > 0.80) & (arch_r(P[:, 1], P[:, 2], end) > r0) & (arch_r(P[:, 1], P[:, 2], end) < r1)
