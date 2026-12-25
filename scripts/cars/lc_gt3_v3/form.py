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

import cheek
from smooth import Spline, Table, smax, smin, step, unit

WHEEL_Y = 1.35
HUB_Z = {"F": 0.340, "R": 0.3525}
# the openings: their radius, and how far their centre stands above and behind the hub
ARCH = {"F": dict(r=0.369, dy=0.004, dz=0.008), "R": dict(r=0.381, dy=0.0, dz=0.005)}

LIP = 0.028             # the flat band round each opening, and how steeply it flares
FLARE = 0.36

SIDE = Table(
    [-2.32, -2.105, -1.895, -1.685, -1.35, -1.0, -0.6, -0.1, 0.4, 0.8, 1.1, 1.35, 1.7, 1.96, 2.23],
    [0.05, 0.25, 0.45, 0.62, 0.80, 1.0],
    [[0.925, 0.920, 0.900, 0.875, 0.835, 0.79],
     [0.963, 0.958, 0.943, 0.920, 0.880, 0.83],
     [0.996, 0.995, 0.988, 0.974, 0.940, 0.89],
     [1.009, 1.011, 1.009, 1.001, 0.975, 0.92],
     [1.006, 1.009, 1.011, 1.010, 0.999, 0.955],
     [0.998, 1.005, 1.010, 1.006, 0.985, 0.939],
     [0.965, 0.970, 0.973, 0.963, 0.934, 0.888],
     [0.930, 0.936, 0.940, 0.934, 0.908, 0.866],
     [0.920, 0.927, 0.932, 0.929, 0.906, 0.865],
     [0.946, 0.956, 0.965, 0.963, 0.937, 0.890],
     [0.992, 1.001, 1.009, 1.009, 0.991, 0.941],
     [1.002, 1.007, 1.011, 1.012, 1.008, 0.965],
     [1.002, 1.007, 1.010, 1.009, 0.992, 0.942],
     [0.980, 0.984, 0.987, 0.984, 0.961, 0.914],
     [0.952, 0.956, 0.958, 0.953, 0.928, 0.880]])

TOP = Table(
    [-2.275, -2.105, -1.935, -1.685, -1.35, -1.0, -0.65, -0.2, 0.3, 0.8, 1.2, 1.5, 1.78, 2.005, 2.23],
    [0.0, 0.2, 0.4, 0.55, 0.70, 0.82, 0.92, 1.02],
    [[0.496, 0.496, 0.494, 0.488, 0.474, 0.452, 0.428, 0.395],
     [0.556, 0.556, 0.553, 0.546, 0.531, 0.507, 0.480, 0.445],
     [0.624, 0.622, 0.614, 0.605, 0.600, 0.596, 0.575, 0.535],
     [0.710, 0.706, 0.692, 0.681, 0.700, 0.734, 0.723, 0.682],
     [0.793, 0.788, 0.770, 0.756, 0.780, 0.820, 0.813, 0.771],
     [0.841, 0.836, 0.817, 0.798, 0.806, 0.834, 0.826, 0.787],
     [0.879, 0.875, 0.859, 0.840, 0.831, 0.836, 0.823, 0.786],
     [0.900, 0.896, 0.884, 0.868, 0.849, 0.838, 0.825, 0.798],
     [0.905, 0.901, 0.891, 0.877, 0.858, 0.846, 0.836, 0.814],
     [0.915, 0.911, 0.903, 0.892, 0.876, 0.873, 0.870, 0.851],
     [0.925, 0.922, 0.915, 0.906, 0.904, 0.914, 0.917, 0.898],
     [0.922, 0.920, 0.915, 0.908, 0.909, 0.923, 0.926, 0.905],
     [0.908, 0.907, 0.904, 0.900, 0.900, 0.909, 0.910, 0.889],
     [0.902, 0.902, 0.901, 0.899, 0.897, 0.899, 0.896, 0.874],
     [0.914, 0.914, 0.912, 0.910, 0.906, 0.902, 0.893, 0.868]], even=True)


def _face(z, centre, sweep):
    """A front or rear face: its line in side view, and how far it is swept back towards the corners"""
    return Table(z, [0.0, 0.25, 0.50, 0.70, 0.85, 1.0, 1.1], [[c + d * k for d in sweep] for c, k in centre], even=True)


# the y of the front face over z and x: it swells round the oval, and falls away to its foot and to the crest
NOSE = _face([0.05, 0.20, 0.35, 0.45, 0.52, 0.62, 0.75],
             [(-2.096, 0.98), (-2.152, 1.0), (-2.188, 1.0), (-2.194, 1.0), (-2.185, 1.0), (-2.150, 0.98), (-2.08, 0.95)],
             [0.0, 0.006, 0.027, 0.075, 0.150, 0.300, 0.480])
NOSE_K = 0.085         # the blend round the nose's corners
# the y of the rear face: nearly flat, cut in under the deck's lip, and under TAIL_FOOT leaning in to the diffuser's roof
_TAIL = _face([0.05, 0.20, 0.38, 0.52, 0.66, 0.80, 0.92],
             [(2.040, 1.0), (2.092, 1.0), (2.136, 1.0), (2.150, 1.0), (2.156, 1.0), (2.170, 1.0), (2.222, 1.0)],
             [0.0, -0.003, -0.013, -0.031, -0.058, -0.110, -0.165])

TAIL_FOOT = 0.503


def TAIL(z, x):
    return _TAIL(z, x) - 0.55 * smin(smax(TAIL_FOOT - z, np.zeros_like(z), 0.010), np.full_like(z, 0.20), 0.05)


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

# How soft the shoulder is along the car (the blend between the side and the top), over y: one line runs from the lamps
# over the front wing and the door, and sharpens over the rear wheel until it runs out in the tail's corner. Ahead of the front
# wheel it also changes across the car (x): the bonnet ends in a crisp crest over the oval, the wings roll down to the lamps
_K_SHOULDER = Table([-2.33, -2.02, -1.77, -1.35, -0.9, -0.5, 0.1, 0.7, 1.05, 1.4, 1.8, 2.23], [0.0, 0.50, 0.64, 0.80, 1.0],
                    [[0.008, 0.008, 0.014, 0.030, 0.032], [0.010, 0.010, 0.016, 0.034, 0.036], [0.024, 0.024, 0.026, 0.033, 0.034]]
                    + [[v] * 5 for v in (0.034, 0.036, 0.038, 0.036, 0.032, 0.028, 0.025, 0.021, 0.016)])

# the line the flank is cut in under, from the front wheel to the intake ahead of the rear one (its height over y), how
# deep the cut goes and over what height it gets there
CREASE = Spline([-1.005, -0.955, -0.90, -0.80, -0.65, -0.46, -0.10, 0.30, 0.65, 0.95], [0.5295, 0.507, 0.498, 0.493, 0.490, 0.491, 0.511, 0.553, 0.612, 0.668])
_TUCK = Spline([-1.0, -0.80, -0.62, -0.46, -0.30, -0.10, 0.20, 0.45, 0.65, 0.95], [0.160, 0.140, 0.102, 0.069, 0.054, 0.047, 0.042, 0.038, 0.035, 0.034])
_TUCK_H = Spline([-1.0, -0.70, -0.46, 0.0, 0.65, 0.95], [0.110, 0.125, 0.150, 0.170, 0.150, 0.130])


def arch_r(y, z, end):
    a = ARCH[end]
    yc = (-WHEEL_Y if end == "F" else WHEEL_Y) + a["dy"]
    return np.hypot(y - yc, z - (HUB_Z[end] + a["dz"]))


def arch_turn(y, z, end):
    """The angle round a wheel opening in degrees: 0 straight behind the hub, 90 above it, 180 ahead"""
    a = ARCH[end]
    yc = (-WHEEL_Y if end == "F" else WHEEL_Y) + a["dy"]
    d = np.degrees(np.arctan2(z - (HUB_Z[end] + a["dz"]), y - yc))
    return np.where(d < -90, d + 360, d)


def flare(y, z, end):
    """The band round a wheel opening: from a crisp line LIP outside the edge the skin turns out to it. Behind the wheel,
    where the edge leaves the circle and becomes the line along the flank, the band runs out"""
    d = np.minimum(smax(ARCH[end]["r"] + LIP - arch_r(y, z, end), np.zeros_like(z), 0.006), LIP + 0.006)
    return FLARE * d * step(arch_turn(y, z, end), 36, 74)


def tuck(y, z):
    """How far the flank stands in under its crease: the open hollow behind the front wheel, the door's undercut, and the
    cheek that runs in under the lip of the rear intake"""
    y = np.clip(y, -1.0, 0.95)
    t = np.clip(smax(CREASE(y) - z, np.zeros_like(z), 0.009) / _TUCK_H(y), 0, 1)
    d = _TUCK(y) + 0.085 * step(y, 0.645, 0.92)
    back = 0.55 * step(y, -0.55, -0.10) * (1 - step(y, 0.55, 0.75)) * step(z, 0.34, 0.14)      # it comes out again to the sill
    return d * (1 - (1 - t) ** 3) * (1 - back)


class Form:
    """The body as f(P) < 0. `door`: the flank cut in under its crease (the door, the hollow ahead of it and the cheek
    behind it); without it the skin of the wings and the sill, which stand proud of that. `inset`: the whole surface moved
    in (for glass, liners and inner skins)"""

    def __init__(self, door=False, inset=0.0, cabin=True):
        self.door, self.inset, self.cabin = door, inset, cabin

    # -- the views -------------------------------------------------------------------------------------------------
    def side(self, y, z):
        x = SIDE(y, z)
        # the bands round the wheel openings; the front one has run out where it meets the shoulder over the wheel
        low = TOP(y, np.full_like(y, 0.95)) - _K_SHOULDER(y, np.full_like(y, 0.95))
        x = x + flare(y, z, "F") * step(z, 0.02, 0.20) * step(z, low + 0.01, low - 0.07) + flare(y, z, "R") * step(z, 0.02, 0.20)
        x = x - cheek.side(y, z)
        return x - tuck(y, z) if self.door else x

    def top(self, x, y):
        z = TOP(y, x)
        # the bonnet's raised centre: a crisp-edged plateau that grows out of the nose and widens towards the screen
        xb = 0.415 + 0.145 * (y + 1.95)
        z = z + 0.013 * step(np.abs(x), xb + 0.042, xb) * step(y, -1.97, -1.62) * step(y, -0.60, -0.95)
        # it falls away to the foot of the glass over its last hand's breadth, where the driver looks down on it
        z = z - 0.017 * step(np.abs(x), 0.66, 0.50) * step(y, -0.90, -0.70) * step(y, 0.30, -0.20)
        return z

    @staticmethod
    def shoulder_k(x, y):
        return _K_SHOULDER(y, np.minimum(np.abs(x), 1.0))

    def around(self, x, y, z):
        """The car's side, nose and tail as one wall"""
        return smax(smax(x - self.side(y, z), NOSE(z, x) + cheek.nose(z, x) - y, NOSE_K), y - TAIL(z, x), TAIL_K)

    def f(self, P):
        x, y, z = np.abs(P[..., 0]), P[..., 1], P[..., 2]
        body = smax(self.around(x, y, z), z - self.top(x, y), self.shoulder_k(x, y))
        if not self.cabin:
            return body + self.inset
        gx = x - GLASS_SIDE(y, z)
        gz = z - ROOF(y, x)
        kg = 0.062 + 0.070 * step(y, -0.1, 0.8)
        g = np.maximum(smax(gx, gz, kg), 0.62 - z)     # (that limit lies inside the body)
        g = smax(g, y - 1.84, 0.12)
        ku = 0.030 + 0.170 * step(y, 0.72, 1.30) - 0.020 * step(y, -0.50, -0.64)
        return smin(body, g, ku) + self.inset

    def shoulder(self, P):
        """Where a point lies across the blend between the side and the top: -1 at its top edge, 1 at its side edge"""
        x, y, z = np.abs(P[..., 0]), P[..., 1], P[..., 2]
        return (self.around(x, y, z) - (z - self.top(x, y))) / self.shoulder_k(x, y)

    def grad(self, P, e=4e-4):
        G = np.empty_like(P)
        for i in range(3):
            d = np.zeros(3)
            d[i] = e
            G[..., i] = self.f(P + d) - self.f(P - d)
        return G / (2 * e)

    def normal(self, P):
        return unit(self.grad(P))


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


class Hood(Top):
    """(x, t) for a bonnet that runs on down over the nose: straight up like Top behind Y0, and ahead of it rays that fan
    out forwards round a line across the car, t metres of arc of radius R"""
    Y0, R = -1.95, 0.25

    def __init__(self):
        super().__init__(z0=0.40)

    def rays(self, q):
        O, D = super().rays(q)
        a = np.maximum(self.Y0 - q[:, 1], 0.0) / self.R
        O[:, 1] = np.maximum(q[:, 1], self.Y0)
        D[:, 1], D[:, 2] = -np.sin(a), np.cos(a)
        return O, D

    def flat(self, P):
        P = np.asarray(P, float)
        a = np.arctan2(self.Y0 - P[:, 1], P[:, 2] - self.z0)
        return np.stack([P[:, 0], np.where(P[:, 1] > self.Y0, P[:, 1], self.Y0 - self.R * a)], 1)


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


RIM, RIMT, ARC, TOPV, HOOD, SIDEV, FRONTV, REARV = Rim(), Rim(tail=True, yr=1.48), Arc(), Top(), Hood(), SideView(), EndView(-1), EndView(+1)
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
    lo, hi = np.full(len(s), -0.12), np.full(len(s), 0.52)
    for _ in range(19):
        w = 0.5 * (lo + hi)
        low = form.shoulder(land(form, fam, np.stack([s, w], 1))) > r        # still on the side's half
        lo, hi = np.where(low, w, lo), np.where(low, hi, w)
    return land(form, fam, np.stack([s, w], 1))


def shoulder_guide(form, fam, s0, s1, rows=(-1.0, -0.62, -0.32, -0.06, 0.20, 0.48, 0.85)):
    """Rows along the shoulder between two stations of a rim family, the stations closer where the shoulder is crisper"""
    s = np.linspace(s0, s1, int(abs(s1 - s0) / 0.02) + 1)
    P = crest(form, fam, s, 0.0)
    k = form.shoulder_k(np.abs(P[:, 0]), P[:, 1])
    count = np.r_[0.0, np.cumsum(np.diff(s) / np.clip(0.55 * 0.5 * (k[1:] + k[:-1]), 0.013, 0.030))]
    s = np.interp(np.linspace(0, count[-1], int(count[-1]) + 1), count, s)
    out = []
    for r in rows:
        P = crest(form, fam, s, r)
        out.append(P[np.abs(form.shoulder(P) - r) < 0.02])
    return out


def shoulder_mask(form, y0, y1):
    return lambda P: (np.abs(form.shoulder(P) + 0.075) < 1.02) & (P[:, 1] > y0) & (P[:, 1] < y1) & (P[:, 2] < 1.0)


def under_guide(form, row, y0, y1, drops=((0.013, 0.018), (0.032, 0.030)), clear=0.056):
    """Rows a little under the shoulder's lowest one (`row`), their points further and further apart (each drop comes with
    its spacing), so the close stations of the shoulder don't run straight into the side's big triangles; and the mask that
    goes with them. They stop short of the wheel openings' rings"""
    row = row[np.argsort(row[:, 1])]
    edge = lambda y: np.interp(y, row[:, 1], row[:, 2])
    free = lambda y, z: np.minimum(*(arch_r(y, z, end) - ARCH[end]["r"] for end in "FR")) > clear
    out = []
    for d, h in drops:
        y = np.linspace(y0, y1, int((y1 - y0) / h) + 1)
        z = edge(y) - d
        ok = free(y, z)
        out.append(land(form, SIDEV, np.stack([y[ok], z[ok]], 1)))
    low = drops[-1][0] + 0.012
    return out, lambda P: (P[:, 1] > y0) & (P[:, 1] < y1) & (P[:, 2] < edge(P[:, 1])) & (P[:, 2] > edge(P[:, 1]) - low) & (np.abs(P[:, 0]) > 0.6) & free(P[:, 1], P[:, 2])


def ledge_guide(form, fam, foot, y0, y1, shares=(0.17, 0.34, 0.51, 0.67, 0.82, 0.94), h=0.020):
    """Rows along the ledge between the shoulder and the foot of the side window, where the body turns up to the glass"""
    y = np.linspace(y0, y1, int((y1 - y0) / h) + 1)
    top = fam.flat(np.stack([np.interp(y, foot[:, 1], foot[:, i]) for i in range(3)], 1))
    low = fam.flat(crest(form, fam, top[:, 0], -1.0))
    return [land(form, fam, low + (top - low) * k) for k in shares]


def ledge_mask(form, y0, y1):
    return lambda P: (form.shoulder(P) < -0.99) & (P[:, 1] > y0) & (P[:, 1] < y1) & (np.abs(P[:, 0]) > 0.6) & (P[:, 2] < 1.0)


def arch_guide(form, end, radii, step_deg=3.2, close=0.0030):
    """Rings round a wheel opening, over its flare. Where the shoulder comes down to the opening the rings draw together
    under its lowest row, and every other one ends"""
    c = ARCH[end]
    yc, zc = (-WHEEL_Y if end == "F" else WHEEL_Y) + c["dy"], HUB_Z[end] + c["dz"]
    a = np.radians(np.arange(30, 208, step_deg))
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
    return out


def arch_mask(end, r0, r1):
    return lambda P: (np.abs(P[:, 0]) > 0.80) & (arch_r(P[:, 1], P[:, 2], end) > r0) & (arch_r(P[:, 1], P[:, 2], end) < r1)


def crease_guide(form, y0, y1, drops=(-0.030, -0.009, -0.003, 0.003, 0.009, 0.028, 0.055, 0.090), h=0.028):
    """Rows along the flank's crease, over and under it"""
    y = np.linspace(y0, y1, int((y1 - y0) / h) + 1)
    return [land(form, SIDEV, np.stack([y, CREASE(y) - d], 1)) for d in drops]


def crease_mask(y0, y1, over=0.036, under=0.100):
    return lambda P: (P[:, 1] > y0) & (P[:, 1] < y1) & (P[:, 2] < CREASE(P[:, 1]) + over) & (P[:, 2] > CREASE(P[:, 1]) - under) & (np.abs(P[:, 0]) > 0.6)


def across_guide(form, z, drops, half, h=0.040):
    """Rows straight across the tail, each a `drop` under the height z(|x|); and the mask that goes with them"""
    x = np.linspace(-half, half, 2 * int(half / h) + 1)
    rows = [land(form, REARV, np.stack([x, z(np.abs(x)) - d], 1)) for d in drops]
    return rows, lambda P: (P[:, 1] > 1.9) & (np.abs(P[:, 0]) < half) & (P[:, 2] < z(np.abs(P[:, 0])) - drops[0] + 0.004) & (P[:, 2] > z(np.abs(P[:, 0])) - drops[-1] - 0.006)


TAIL_K = 0.050         # the blend round the tail's corners


def tail_corner(form, z0, z1, rows=(-0.95, -0.62, -0.32, 0.0, 0.32, 0.62, 0.95), h=0.035):
    """Rows up the tail's corner, from the rear face round to the side"""
    z = np.linspace(z0, z1, int((z1 - z0) / h) + 1)
    out = []
    for r in rows:
        m = -(1 - abs(r)) ** 3 * TAIL_K / 6
        fs, ft = (m, m - r * TAIL_K) if r > 0 else (m + r * TAIL_K, m)
        x, y = np.full(len(z), 0.93), np.full(len(z), 2.08)
        for _ in range(60):
            x, y = 0.5 * x + 0.5 * (form.side(y, z) + fs), 0.5 * y + 0.5 * (TAIL(z, x) + ft)
        out.append(np.stack([x, y, z], 1))
    return out


def tail_corner_mask(form, z0, z1):
    def mask(P):
        x, y, z = np.abs(P[:, 0]), P[:, 1], P[:, 2]
        r = (x - form.side(y, z) - (y - TAIL(z, x))) / TAIL_K
        return (np.abs(r) < 1.05) & (z > z0) & (z < z1) & (y > 1.9)
    return mask
