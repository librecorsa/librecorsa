"""The Audi RS 5 DTM's bodywork as an implicit solid, in the coordinates of the 2019 DTM Technical Regulations.

Frame (metres): x = 0 at the front axle, positive to the rear; y = the distance from the centre line (the body is
symmetrical, so only y >= 0 exists here); z = 0 at the reference plane (the flat floor). `body(x, y, z)` is negative
inside the solid and close to a distance near its surface, so mesher.py can polygonise it, project vertices onto it and
take exact shading normals from it.

What fixes the shape:
  - the reference points of the regulations (Table 9): AP1 (0, 0, 0.720) on the bonnet, AP4 (3.570, 0, 0.800) on the
    boot, AP6 (-0.650, 0, 0.560 +- 0.015) on the nose, AP5 (0.655 out at z = 0.950) on the greenhouse; the bodywork's
    planes at x = -0.875 (KVs), x = 3.775 (KHs) and z = 1.150 (KD); the windscreen at 27.5 +- 2.5 degrees;
  - the maximum contour in plan view (drawing Z15) and the design line in side view (Z2), below which every car wears
    the same spec parts: arches of 400 mm radius at the front and 500 mm at the rear, meeting z = 0.275 at x = -0.550,
    0.750 and 1.900, and z = 0.400 at x = 3.650;
  - between those, the B9 RS 5 coupe's own surfaces (shoulder line, clamshell bonnet, fast roof, tail), read by eye
    from photographs of the 2019 car. Those numbers are estimates, good to a centimetre or two.
"""
from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from scipy.ndimage import map_coordinates, spline_filter

WHEELBASE = 2.750
WHEEL_Z = 0.275          # wheel centre height the arch radii of the design line are struck from
HALF_WIDTH = 0.975       # 1.950 m overall
NOSE_X, TAIL_X = -0.875, 3.775
SPLITTER_X, DIFFUSER_X = -0.925, 3.800
DESIGN_Z = 0.275
ROOF_Z = 1.150
F_OPEN_R = 0.366         # wheel openings (the tyres are 0.3425 and 0.356)
R_OPEN_R = 0.384


# ---------------------------------------------------------------------------------------------------------------
# Splines
# ---------------------------------------------------------------------------------------------------------------
class Spline:
    """Natural cubic spline through (x, y); straight on beyond its ends. Broadcasts over any array."""

    def __init__(self, pts):
        p = np.array(pts, dtype=np.float64)
        self.x, self.y = p[:, 0], p[:, 1]
        n = len(p)
        h = np.diff(self.x)
        A = np.eye(n)
        r = np.zeros(n)
        for i in range(1, n - 1):
            A[i, i - 1: i + 2] = h[i - 1], 2 * (h[i - 1] + h[i]), h[i]
            r[i] = 6 * ((self.y[i + 1] - self.y[i]) / h[i] - (self.y[i] - self.y[i - 1]) / h[i - 1])
        self.m = np.linalg.solve(A, r)
        self.h = h
        self.s0 = (self.y[1] - self.y[0]) / h[0] - h[0] * self.m[1] / 6
        self.s1 = (self.y[-1] - self.y[-2]) / h[-1] + h[-1] * self.m[-2] / 6

    def __call__(self, x):
        x = np.asarray(x, dtype=np.float64)
        xc = np.clip(x, self.x[0], self.x[-1])
        i = np.clip(np.searchsorted(self.x, xc, side="right") - 1, 0, len(self.h) - 1)
        h = self.h[i]
        a = (self.x[i + 1] - xc) / h
        b = 1 - a
        v = a * self.y[i] + b * self.y[i + 1] + ((a ** 3 - a) * self.m[i] + (b ** 3 - b) * self.m[i + 1]) * h * h / 6
        return v + np.where(x < self.x[0], (x - self.x[0]) * self.s0, 0) + np.where(x > self.x[-1], (x - self.x[-1]) * self.s1, 0)

    def cardinal(self, x):
        """Values of the knots' cardinal splines at x (inside the knots): shape x.shape + (knots,)"""
        if not hasattr(self, "M"):
            eye = np.eye(len(self.x))
            self.M = np.stack([Spline(list(zip(self.x, row))).m for row in eye], axis=1)   # second derivatives, per knot
            self.I = eye
        x = np.asarray(x, dtype=np.float64)
        i = np.clip(np.searchsorted(self.x, x, side="right") - 1, 0, len(self.h) - 1)
        h = self.h[i]
        a = (self.x[i + 1] - x) / h
        b = 1 - a
        ca, cb = (a ** 3 - a) * h * h / 6, (b ** 3 - b) * h * h / 6
        return a[..., None] * self.I[i] + b[..., None] * self.I[i + 1] + ca[..., None] * self.M[i] + cb[..., None] * self.M[i + 1]


class Table:
    """Tensor-product cubic spline of a table: rows at `u` knots, columns at `v` knots"""

    def __init__(self, u, v, rows):
        self.T = np.array(rows, dtype=np.float64)
        self.u = Spline([(a, 0.0) for a in u])
        self.v = Spline([(a, 0.0) for a in v])
        self.lim = (u[0], u[-1], v[0], v[-1])

    def __call__(self, u, v):
        u = np.clip(u, self.lim[0], self.lim[1])
        v = np.clip(v, self.lim[2], self.lim[3])
        Bu, Bv = self.u.cardinal(u), self.v.cardinal(v)
        return (np.tensordot(Bu, self.T, axes=(-1, 0)) * Bv).sum(axis=-1)


def step(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3 - 2 * t)


def ramp(x, a, b):
    """0 before a, 1 after b, smooth between"""
    return step((x - a) / (b - a))


def bump(x, c, w):
    return np.exp(-((x - c) / w) ** 2)


# ---------------------------------------------------------------------------------------------------------------
# CSG with rounded edges (distances in, distances out)
# ---------------------------------------------------------------------------------------------------------------
def rmax(a, b, r):
    """Intersection of two solids, their edge rounded to radius r"""
    if np.ndim(r) == 0 and r <= 0:
        return np.maximum(a, b)
    u, v = np.maximum(a + r, 0), np.maximum(b + r, 0)
    return np.minimum(np.maximum(a, b), -r) + np.sqrt(u * u + v * v)


def rmin(a, b, r):
    """Union, its inner corner filled with a fillet of radius r"""
    return -rmax(-a, -b, r)


EPS = 1e-3



class Sheet:
    """A surface w = fn(u, v), sampled once every 4 mm and read back as a cubic spline, with
    1 / sqrt(1 + slope squared) to turn heights above it into distances. Far quicker than fn itself on many points."""

    STEP = 0.004

    def __init__(self, fn, ulim, vlim):
        self.fn, self.lim = fn, (ulim, vlim)
        self.F = None

    def _sample(self):
        h = self.STEP
        (u0, u1), (v0, v1) = self.lim
        self.u0, self.v0 = u0 - 2 * h, v0 - 2 * h
        u = np.arange(self.u0, u1 + 4 * h, h)
        v = np.arange(self.v0, v1 + 4 * h, h)
        F = np.broadcast_to(self.fn(u[:, None], v[None, :]), (len(u), len(v))).astype(np.float64)
        fu, fv = np.gradient(F, h)
        self.F, self.S = F, 1 / np.sqrt(1 + fu * fu + fv * fv)

    def read(self, u, v):
        if self.F is None:
            self._sample()
            self.C = spline_filter(self.F, order=3, mode="nearest").astype(np.float64)
        u, v = np.broadcast_arrays(np.asarray(u, dtype=np.float64), np.asarray(v, dtype=np.float64))
        c = np.stack([(u - self.u0) / self.STEP, (v - self.v0) / self.STEP])
        f = map_coordinates(self.C, c.reshape(2, -1), order=3, mode="nearest", prefilter=False).reshape(u.shape)
        s = map_coordinates(self.S, c.reshape(2, -1), order=1, mode="nearest").reshape(u.shape)
        return f, s

    def __call__(self, u, v):
        return self.read(u, v)[0]

    def dist(self, w, u, v):
        f, s = self.read(u, v)
        return (w - f) * s


# ---------------------------------------------------------------------------------------------------------------
# The RS 5's own surfaces (above the design line)
# ---------------------------------------------------------------------------------------------------------------
DECK_Z = Spline([(-0.92, 0.452), (-0.80, 0.514), (-0.65, 0.566), (-0.40, 0.632), (0.0, 0.720), (0.30, 0.764), (0.47, 0.784),
                 (0.90, 0.800), (1.5, 0.800), (2.3, 0.802), (2.9, 0.804), (3.2, 0.799), (3.57, 0.800), (3.76, 0.806)])
# How far the deck falls from its centre line at each y: bonnet, wing tops, waist, haunches, boot
DECK_DROP = Table(
    [-0.90, -0.70, -0.50, -0.25, 0.0, 0.45, 0.90, 1.5, 2.1, 2.75, 3.2, 3.5, 3.78],
    [0.0, 0.20, 0.40, 0.55, 0.70, 0.80, 0.90],
    [
        [0.0, 0.003, 0.014, 0.034, 0.075, 0.120, 0.190],
        [0.0, 0.003, 0.014, 0.032, 0.056, 0.080, 0.130],
        [0.0, 0.003, 0.013, 0.027, 0.036, 0.048, 0.090],
        [0.0, 0.003, 0.013, 0.027, 0.033, 0.043, 0.080],
        [0.0, 0.003, 0.014, 0.032, 0.046, 0.062, 0.100],
        [0.0, 0.003, 0.012, 0.028, 0.055, 0.082, 0.128],
        [0.0, 0.000, 0.004, 0.010, 0.018, 0.064, 0.130],
        [0.0, 0.000, 0.002, 0.004, 0.008, 0.060, 0.132],
        [0.0, 0.000, 0.002, 0.004, 0.012, 0.055, 0.122],
        [0.0, 0.000, 0.004, 0.008, 0.024, 0.052, 0.098],
        [0.0, 0.002, 0.008, 0.020, 0.044, 0.070, 0.115],
        [0.0, 0.003, 0.011, 0.026, 0.056, 0.090, 0.150],
        [0.0, 0.004, 0.016, 0.036, 0.075, 0.120, 0.190],
    ])

# The bonnet's crease each side: from the grille's upper corners back to the windscreen's feet
CREASE_Y = Spline([(-0.85, 0.400), (-0.45, 0.455), (0.0, 0.520), (0.50, 0.640)])


def deck(x, y):
    z = DECK_Z(x) - DECK_DROP(x, y)
    # the raised middle of the bonnet, its edge the crease
    on = ramp(x, -0.86, -0.66) * (1 - ramp(x, 0.30, 0.52))
    z = z + on * 0.011 * ramp(CREASE_Y(x) - y, -0.030, 0.012)
    # the boot's spoiler lip turns up towards its edge
    z = z + 0.006 * ramp(x, 3.60, 3.74) * (1 - ramp(y, 0.55, 0.72))
    return z


DECK = Sheet(deck, (-1.0, 3.9), (0.0, 1.0))


# Half width of the flank at the shoulder line, along the car
FLANK_Y = Spline([(-0.90, 0.748), (-0.60, 0.800), (-0.40, 0.816), (0.0, 0.846), (0.60, 0.860), (1.30, 0.867), (2.0, 0.870),
                  (2.6, 0.866), (3.0, 0.838), (3.3, 0.794), (3.55, 0.744), (3.80, 0.680)])
SHOULDER_Z = Spline([(-0.9, 0.50), (-0.5, 0.590), (0.0, 0.655), (0.6, 0.672), (1.4, 0.688), (2.2, 0.704), (2.75, 0.732), (3.3, 0.715), (3.8, 0.66)])


def flank(x, z):
    s = SHOULDER_Z(x)
    t = s - z                                           # down from the shoulder
    w = FLANK_Y(x)
    mid = ramp(x, 0.35, 0.95) * (1 - ramp(x, 2.0, 2.6))  # the door
    w = w - 0.010 * ramp(t, 0.0, 0.055)                 # the shoulder's undercut
    w = w - mid * 0.013 * bump(t, 0.20, 0.10)           # the door's hollow
    w = w + mid * 0.018 * ramp(t, 0.27, 0.36)           # the crease above the sill, out to y > 0.860 at the bottom
    w = w - (1 - mid) * 0.018 * np.maximum(t - 0.05, 0) / 0.3
    return w


FLANK = Sheet(flank, (-1.0, 3.9), (0.0, 1.2))


# Front and rear faces: x at the centre line for each height, plus their plan curve
FRONT_X = Spline([(0.20, -0.835), (0.275, -0.848), (0.34, -0.862), (0.43, -0.873), (0.50, -0.868), (0.56, -0.842), (0.64, -0.76)])
REAR_X = Spline([(0.20, 3.745), (0.30, 3.758), (0.42, 3.772), (0.53, 3.772), (0.60, 3.732), (0.70, 3.700), (0.80, 3.722), (0.86, 3.738)])


def front_face(y, z):
    return FRONT_X(z) + y * y / (2 * 1.75) + 0.55 * np.maximum(y - 0.50, 0) ** 2


FRONT_FACE = Sheet(front_face, (0.0, 1.0), (0.0, 1.2))


def rear_face(y, z):
    return REAR_X(z) - y * y / (2 * 2.1) - 0.45 * np.maximum(y - 0.45, 0) ** 2


REAR_FACE = Sheet(rear_face, (0.0, 1.0), (0.0, 1.2))


# Greenhouse
ROOF_X = Spline([(0.90, 1.045), (1.05, 1.092), (1.25, 1.1245), (1.45, 1.143), (1.65, 1.150), (1.90, 1.1475), (2.15, 1.129),
                 (2.40, 1.090), (2.65, 1.022), (2.90, 0.926), (3.10, 0.840), (3.3, 0.752)])
GLASS_Y = Spline([(0.40, 0.628), (0.70, 0.655), (1.05, 0.663), (1.40, 0.659), (1.75, 0.652), (2.10, 0.637), (2.45, 0.606), (2.80, 0.555), (3.1, 0.495)])
SCREEN_X, SCREEN_Z, SCREEN_DEG = 0.474, 0.782, 27.7


def roof(x, y):
    front = 1 - ramp(x, 1.9, 2.9)
    return ROOF_X(x) - 0.066 * front * y * y - 0.50 * np.maximum(y - 0.385, 0) ** 2


ROOF = Sheet(roof, (0.3, 3.5), (0.0, 1.0))


def side_glass(x, z):
    t = 0.950 - z
    return GLASS_Y(x) + 0.38 * t - 0.10 * t * t - 0.10 * np.maximum(-t, 0)


SIDE_GLASS = Sheet(side_glass, (0.3, 3.5), (0.0, 1.2))


def screen(x, y):
    """The windscreen: a cone wrapped round the cowl, a little convex up its height"""
    u = x - SCREEN_X - 0.39 * y * y
    return SCREEN_Z + np.tan(np.radians(SCREEN_DEG)) * u + 0.028 * np.clip(u, 0, 0.7) * (0.62 - np.clip(u, 0, 0.7)) / 0.31


SCREEN = Sheet(screen, (0.3, 3.5), (0.0, 1.0))


def upper_body(x, y, z):
    """The scaled production car: deck, flanks, nose and tail"""
    top = DECK.dist(z, x, y)
    side = FLANK.dist(y, x, z)
    front = -FRONT_FACE.dist(x, y, z)
    rear = REAR_FACE.dist(x, y, z)
    # the shoulder's crease: tight along the doors and haunches, softer over the nose and tail corners
    f = rmax(top, side, 0.016)
    f = rmax(f, front, 0.050)
    return rmax(f, rear, 0.010)


def greenhouse(x, y, z):
    f = rmax(ROOF.dist(z, x, y), SIDE_GLASS.dist(y, x, z), 0.055)
    f = rmax(f, SCREEN.dist(z, x, y), 0.050)
    return np.maximum(f, 0.70 - z)


# ---------------------------------------------------------------------------------------------------------------
# Spec aero: plan contour (Z15), wheel arches (Z2)
# ---------------------------------------------------------------------------------------------------------------
def contour_front(y, inset=0.0, nose=SPLITTER_X):
    """x of the front arc of the maximum contour: R2000, meeting the sides with R300 corners"""
    R, rc = 2.0, 0.300
    cy = HALF_WIDTH - rc
    # centre of the corner circle: tangent to the side and, from inside, to the front arc
    cx = nose + R - np.sqrt((R - rc) ** 2 - cy ** 2)
    yb = cy + rc * cy / (R - rc)                       # where the arc hands over to the corner
    y = np.minimum(np.abs(y) + inset * 0, HALF_WIDTH - 1e-9)
    arc = nose + R - np.sqrt(R * R - y * y)
    cor = cx - np.sqrt(np.maximum(rc * rc - (y - cy) ** 2, 0))
    return np.where(y < yb, arc, cor) + inset


def contour_side(x, inset=0.0):
    """Half width of the maximum contour behind the front corner: 0.975, then R1000 from x = 3.200"""
    t = np.maximum(x - 3.200, 0)
    return HALF_WIDTH - (1.0 - np.sqrt(np.maximum(1.0 - t * t, 0))) - inset


def arch_line(x, R, a, za, b, zb):
    """Upper edge of an arch in side view about (0, WHEEL_Z): the circle R, its tangents down to (a, za) and (b, zb)"""
    def tangent(px, pz):
        dx, dz = px, pz - WHEEL_Z
        d = np.hypot(dx, dz)
        base = np.arctan2(dz, dx) % (2 * np.pi)
        off = np.arccos(R / d)
        ang = base - off if px < 0 else base + off
        return R * np.cos(ang), WHEEL_Z + R * np.sin(ang)
    ax, az = tangent(a, za)
    bx, bz = tangent(b, zb)
    circ = WHEEL_Z + np.sqrt(np.maximum(R * R - x * x, 0))
    left = za + (x - a) * (az - za) / (ax - a)
    right = bz + (x - bx) * (zb - bz) / (b - bx)
    return np.where(x < ax, left, np.where(x > bx, right, circ))


def front_box_top(x, y):
    return arch_line(x, 0.400, -0.550, 0.275, 0.750, 0.275) + 0.0 * y


FRONT_BOX_TOP = Sheet(front_box_top, (-1.0, 1.0), (0.0, 1.0))


def front_box_side(x, z):
    """Outer face of the front arch: flat at 0.975, tapering into the door behind the wheel"""
    return HALF_WIDTH - 0.121 * ramp(x, 0.36, 0.86) + 0.0 * z


FRONT_BOX_SIDE = Sheet(front_box_side, (-1.0, 1.0), (0.0, 1.2))


def rear_box_top(x, y):
    """The rear arch: the design line's 500 mm arch where it leaves the body, falling to 400 mm at the outer lip"""
    u = x - WHEELBASE
    inner = arch_line(u, 0.500, -0.850, 0.275, 0.900, 0.400)
    t = np.clip((y - 0.865) / (0.975 - 0.865), 0, 1.3)
    drop = 0.098 * ramp(u, -0.86, -0.42) * (1 - 0.72 * ramp(u, 0.42, 0.95))
    return inner - drop * t


REAR_BOX_TOP = Sheet(rear_box_top, (1.7, 3.9), (0.0, 1.0))


def rear_box_side(x, z):
    flare = 0.862 + (HALF_WIDTH - 0.862) * ramp(x, 1.86, 2.36) ** 1.25
    return np.minimum(flare, HALF_WIDTH) - (HALF_WIDTH - contour_side(x)) + 0.0 * z


REAR_BOX_SIDE = Sheet(rear_box_side, (1.7, 3.9), (0.0, 1.2))


def front_box(x, y, z):
    f = rmax(FRONT_BOX_TOP.dist(z, x, y), FRONT_BOX_SIDE.dist(y, x, z), 0.012)
    return np.maximum(np.maximum(f, x - 0.80), np.maximum(-0.56 - x, 0.262 - z))


def flick_box(x, y, z):
    """The nose's outer corners below the design line, inside the contour"""
    d = contour_front(y, inset=0.022) - x
    n = np.sqrt(1 + ((contour_front(y + EPS, 0.022) - contour_front(y, 0.022)) / EPS) ** 2)
    f = rmax(d / np.minimum(n, 6.0), z - 0.300, 0.012)
    f = np.maximum(f, y - (HALF_WIDTH - 0.004))
    f = np.maximum(f, 0.640 - y)
    return np.maximum(f, x + 0.20)


def rear_box(x, y, z):
    f = rmax(REAR_BOX_TOP.dist(z, x, y), REAR_BOX_SIDE.dist(y, x, z), 0.010)
    return np.maximum(np.maximum(f, x - 3.742), 1.84 - x)


def cylinder(x, z, cx, cz, r):
    return np.hypot(x - cx, z - cz) - r


def body(x, y, z, cavities=True):
    f = rmin(upper_body(x, y, z), greenhouse(x, y, z), 0.022)
    f = rmin(f, front_box(x, y, z), 0.012)
    f = rmin(f, flick_box(x, y, z), 0.008)
    f = rmin(f, rear_box(x, y, z), 0.022)
    if not cavities:
        return f
    # below the design line only the tub's sides (y < 0.60), the flick boxes and the rear corners' outer skins: the
    # floor, the closing plates, the skirts and the diffuser are parts of their own (aero.py)
    low = np.maximum(z - DESIGN_Z, 0.600 - y)
    corner = y - (REAR_BOX_SIDE(x, z) - 0.013)                          # the rear corner's skin, behind the wheel
    skirt = 0.030 + 0.16 * np.maximum(x - 3.20, 0) - z                  # its lower edge climbs to the tail
    keep = np.maximum(np.maximum(-corner, 3.08 - x), skirt)             # inside: what stays of the corner
    f = np.maximum(f, -np.maximum(np.maximum(low, -0.345 - x), -keep))
    f = np.maximum(f, -np.maximum(np.maximum(z - DESIGN_Z, x + 0.42), y - 0.650))      # behind the front skirt
    f = np.maximum(f, -np.maximum(np.maximum(z - DESIGN_Z, 3.05 - x), y - 0.780))      # above the diffuser
    # wheel openings, and the houses behind them with room for the front wheels to steer; deep, as the real ones are open
    # to the wishbones' inner ends
    f = np.maximum(f, -np.maximum(cylinder(x, z, 0.0, 0.2725, F_OPEN_R), 0.70 - y))
    f = np.maximum(f, -np.maximum(cylinder(x, z, 0.0, 0.2725, F_OPEN_R + 0.022), np.maximum(0.385 - y, y - 0.945)))
    f = np.maximum(f, -np.maximum(cylinder(x, z, WHEELBASE, 0.285, R_OPEN_R), 0.370 - y))
    # behind the front wheel the arch panel stands off the body: the wheelhouse vents through the gap
    slot = np.maximum(np.maximum(0.30 - x, x - 0.90), np.maximum(y - (FRONT_BOX_SIDE(x, z) - 0.013), 0.80 - y))
    slot = np.maximum(slot, z - (FRONT_BOX_TOP(x, y) - 0.012))
    f = np.maximum(f, -np.maximum(slot, -(FLANK.dist(y, x, z) - 0.004)))
    # the rear arch is a shell open to the back
    cav = np.maximum(np.maximum(0.795 - y, y - (REAR_BOX_SIDE(x, z) - 0.013)), np.maximum(z - (REAR_BOX_TOP(x, y) - 0.016), 2.75 - x))
    f = np.maximum(f, -np.maximum(cav, -(FLANK.dist(y, x, z) - 0.004)))
    return np.maximum(f, 0.004 - z)


_pool = ThreadPoolExecutor(os.cpu_count() or 4)


def at(fn, P, chunk=20000):
    """fn(x, |y|, z) at points P (n, 3), on all cores"""
    parts = [P[i: i + chunk] for i in range(0, len(P), chunk)]
    if not parts:
        return np.zeros(0)
    if len(parts) > 1:
        fn(*np.abs(parts[0][:2]).T)                      # sample the sheets once, before the threads race for them
    return np.concatenate(list(_pool.map(lambda p: np.asarray(fn(p[:, 0], np.abs(p[:, 1]), p[:, 2])), parts)))


def gradient(fn, P, h=4e-4):
    """Central-difference gradient of a field at points P (n, 3)"""
    g = np.empty_like(P)
    for k in range(3):
        d = np.zeros(3)
        d[k] = h
        g[:, k] = (at(fn, P + d) - at(fn, P - d)) / (2 * h)
    return g
