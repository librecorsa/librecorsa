"""The driver's seat: a one-piece carbon shell with deep sides and a head restraint, its pads, the six belts, and its mount"""
import numpy as np

import blocks as K
from cabin_cage import HOOP_Y
from cabin_shell import FLOOR_Z
from milled import set_on
from skin import Part, grid
from smooth import Spline, curve, unit
from turned import disc_cap, revolve

X = 0.362
# the shell's inside down its middle, from the front of the thighs to the top of the head restraint: (y, z)
SPINE = [(-0.030, 0.372), (0.060, 0.345), (0.170, 0.285), (0.275, 0.232), (0.370, 0.215), (0.450, 0.262), (0.510, 0.365), (0.555, 0.500), (0.595, 0.640), (0.625, 0.775), (0.648, 0.900), (0.662, 1.010), (0.668, 1.085)]
_K = [0.0, 0.12, 0.26, 0.40, 0.50, 0.62, 0.74, 0.86, 0.93, 1.0]
HALF = Spline(_K, [0.190, 0.198, 0.205, 0.202, 0.190, 0.192, 0.212, 0.150, 0.138, 0.120])            # half the width of the flat part
SIDE = Spline(_K, [0.075, 0.140, 0.165, 0.185, 0.175, 0.150, 0.170, 0.150, 0.165, 0.110])            # how far the sides stand in towards the driver
OPEN = Spline(_K, [0.030, 0.034, 0.036, 0.034, 0.030, 0.034, 0.030, 0.022, 0.020, 0.020])            # and how far they lean out


def section(k, inside=0.0):
    """Across the seat at k (0 front, 1 top): (sideways, in towards the driver), `inside` from the shell's inner face"""
    w, h, o = float(HALF(k)), float(SIDE(k)), float(OPEN(k))
    half = curve(np.array([(0.0, 0.0), (0.45 * w, 0.001), (0.82 * w, 0.012), (0.99 * w, 0.045), (w + 0.35 * o, 0.5 * h), (w + o, h)]), 5)
    t = unit(np.gradient(half, axis=0))
    half = half + np.stack([-t[:, 1], t[:, 0]], 1) * inside
    half[0, 0] = 0.0
    return np.concatenate([(half * [-1, 1])[:0:-1], half])


def shell_points(ks, inside=0.0):
    P = curve(np.array(SPINE), 12)
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))] / np.linalg.norm(np.diff(P, axis=0), axis=1).sum()
    T = unit(np.gradient(P, axis=0))
    out = []
    for k in ks:
        c, t = np.array([np.interp(k, d, P[:, i]) for i in (0, 1)]), unit(np.array([np.interp(k, d, T[:, i]) for i in (0, 1)]))
        n = np.array([-t[1], t[0]])                    # in towards the driver
        q = section(k, inside)
        out.append(np.stack([X + q[:, 0], c[0] + n[0] * q[:, 1], c[1] + n[1] * q[:, 1]], 1))
    return np.array(out)


def build(P, L):
    p = P["cabin_seat"] = Part("seat_shell")
    ks = np.linspace(0, 1, 45)
    A, B = shell_points(ks), shell_points(ks, -0.013)
    middle = np.array([X, 0.30, 0.62])
    grid(p, A, K.CARBON, out=middle - A)
    grid(p, B, K.CARBON, out=B - middle)
    for a, b, n in ((A[0], B[0], A[0] - A[1]), (A[-1], B[-1], A[-1] - A[-2]), (A[:, 0], B[:, 0], A[:, 0] - A[:, 3]), (A[:, -1], B[:, -1], A[:, -1] - A[:, -4])):
        grid(p, np.stack([a, b]), K.CARBON, out=n)
    m = A.shape[1]
    for k0, k1, i0, i1, thick in ((0.02, 0.30, 6, m - 6, 0.030), (0.33, 0.50, 6, m - 6, 0.024), (0.53, 0.66, 5, m - 5, 0.026), (0.68, 0.80, 7, m - 7, 0.022), (0.05, 0.30, 1, 6, 0.020), (0.05, 0.30, m - 6, m - 1, 0.020),
                                  (0.845, 0.985, 9, m - 9, 0.030), (0.845, 0.985, 1, 8, 0.030), (0.845, 0.985, m - 8, m - 1, 0.030)):
        pad(p, k0, k1, i0, i1, thick)
    for s in (1, -1):
        K.box(p, (X + s * 0.225, 0.270, FLOOR_Z + 0.075), (0.006, 0.420, 0.150), K.ALLOY, r=0.002, bevel=0.001)
    belts(p)


def pad(p, k0, k1, i0, i1, thick):
    """A cushion laid in the shell, its edges rolled down to it"""
    ks = np.linspace(k0, k1, 12)
    A, B = shell_points(ks)[:, i0:i1], shell_points(ks, thick)[:, i0:i1]
    u, v = np.minimum(np.linspace(0, 1, 12), np.linspace(1, 0, 12)), np.linspace(0, 1, i1 - i0)
    v = np.minimum(v, 1 - v)
    f = np.minimum(u[:, None] * 6, 1) * np.minimum(v[None] * 5, 1)
    f = np.sqrt(np.clip(1 - (1 - f) ** 2, 0, 1))[..., None]
    G = A + (B - A) * f + (A - B) * 0.02
    grid(p, G, K.CLOTH, out=B - A)


def belts(p):
    """Six straps to one buckle"""
    buckle = np.array([X, 0.215, 0.395])
    ks = np.linspace(0.60, 0.80, 7)
    back = shell_points(ks, 0.034)
    for s in (1, -1):
        mid = back.shape[1] // 2
        front = [r[mid + int(s * 5)] for r in back]
        run = curve(np.array([buckle + [s * 0.016, 0.010, 0.030], buckle + [s * 0.050, 0.090, 0.110], front[0] + [0, -0.030, 0], *front[1:-1:2], front[-1], front[-1] + [0, 0.050, 0.018], [X + s * 0.085, HOOP_Y - 0.022, 0.735]]), 6)
        K.strap(p, run, (1, 0, 0), 0.050, K.BELT)
        lap = curve(np.array([buckle + [s * 0.024, 0.002, 0.0], buckle + [s * 0.110, 0.050, -0.030], [X + s * 0.185, 0.345, 0.300], [X + s * 0.205, 0.370, 0.250]]), 7)
        K.strap(p, lap, (0, 0.6, 0.8), 0.046, K.BELT)
        crotch = curve(np.array([buckle + [s * 0.008, -0.004, -0.022], [X + s * 0.025, 0.180, 0.310], [X + s * 0.030, 0.175, 0.262]]), 6)
        K.strap(p, crotch, (1, 0, 0), 0.040, K.BELT)
    b = Part("buckle")
    revolve(b, [(-0.008, 0.027), (0.006, 0.027), (0.010, 0.023), (0.010, 0.0)], 28, K.ALLOY, crisp=25)
    disc_cap(b, -0.008, 0.027, 28, K.ALLOY, out=-1.0)
    q = set_on(Part("q"), b, (0, 0), 0)
    K.box(q, (0, 0.0125, 0), (0.012, 0.006, 0.046), K.RED, r=0.004, bevel=0.0015)
    p.merge(q.moved(K.turn("z", 180) @ K.turn("x", 40), buckle))
