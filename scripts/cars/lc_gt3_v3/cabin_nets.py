"""
The two nets that keep the driver's arms and head inside: one between the seats, one in the door's window. Black webbing,
sewn where the straps cross, with a red tab at the latch that lets each of them go.
"""
import numpy as np

import blocks as K
from cabin_cage import HOOP_Y, STAY, under_roof
from skin import Part
from smooth import unit


def build(P, L):
    p = P["cabin_nets"] = Part("seat_belt_nets")
    centre_net(p)
    window_net(p)


def net(p, corners, across, down, width=0.024):
    """Webbing over a four-sided field: `corners` are front top, rear top, rear foot, front foot; `across` and `down` where the
    straps run, as shares of the way"""
    a, b, c, d = (np.array(k, float) for k in corners)
    at = lambda u, v: (a + (b - a) * u) * (1 - v) + (d + (c - d) * u) * v
    n = unit(np.cross(b - a, d - a))
    t = np.linspace(0, 1, 4)
    for v in across:
        K.tape(p, np.array([at(u, v) for u in t]), np.cross(n, b - a), width, "web", 0.0020)
    for u in down:
        K.tape(p, np.array([at(u, v) for v in t]) + n * 0.0022, np.cross(n, d - a), width, "web", 0.0020)
        for v in across:
            K.patch(p, "web_stitch", at(u, v) + n * 0.0011, unit(b - a), unit(a - d), 0.020, 0.0026, both=True)


def centre_net(p):
    """From the head restraint to the dash, low enough to look over"""
    front, rear = np.array([-0.080, -0.280, 0.700]), np.array([0.105, 0.560, 0.905])
    net(p, (front, rear, rear - [0.010, 0.020, 0.420], front + [0.0, 0.150, -0.320]), (0, 0.33, 0.66, 1), (0.02, 0.22, 0.42, 0.62, 0.82, 0.98))
    tie(p, rear, (0.100, HOOP_Y, 0.748))
    tie(p, rear - [0.010, 0.020, 0.420], (0.060, 0.640, 0.318), bar=False)
    tie(p, front + [0.0, 0.150, -0.320], (-0.055, -0.150, 0.306), bar=False)
    K.tape(p, np.array([front, [-0.085, -0.350, 0.715]]), (0, 0, 1), 0.024, "web")
    latch(p, front + [0, -0.012, 0.0], K.turn("z", 90))


def tie(p, a, b, bar=True):
    """The strap from a corner of the net to where it's held: sewn round a tube of the cage, or bolted to the tunnel"""
    a, b = np.array(a, float), np.array(b, float)
    way = unit(b - a)
    side = unit(np.cross(way, [1.0, 0, 0]))
    if bar:
        t = unit(np.array([1.325, 0, 0.88]))                       # the diagonal behind the seats
        n = unit(-way - t * (-way @ t))
        m = np.cross(t, n)
        r = STAY + 0.0016
        ring = np.array([b + (n * np.cos(k) + m * np.sin(k)) * r for k in np.linspace(-2.6, 2.6, 13)])
        K.tape(p, ring, t, 0.024, "web")
        K.tape(p, np.array([a, b + n * (r + 0.001)]), side, 0.024, "web")
        K.patch(p, "web_stitch", a + (b - a) * 0.86, side, way, 0.020, 0.0026, both=True)
        return
    K.tape(p, np.array([a, b]), side, 0.024, "web")
    K.box(p, b, (0.032, 0.0040, 0.036), K.DETAIL, K.turn("x", 90), r=0.006, bevel=0.0008, colour="dark")
    K.stud(p, b + [0, 0, 0.002], K.turn("x", 90), 0.0075, 0.0060, "stud", 6)


def window_net(p):
    """Beside the driver's shoulder, behind the view to the mirror"""
    top, foot = under_roof(0.640, 0.300, 0.060), np.array([0.735, 0.255, 0.850])
    rear, low = under_roof(0.632, 0.660, 0.060), np.array([0.735, 0.680, 0.850])
    net(p, (top, rear, low, foot), (0, 0.33, 0.66, 1), (0.0, 0.33, 0.66, 1.0))
    K.pipe(p, np.array([top + unit(top - rear) * 0.030, rear + unit(rear - top) * 0.030]), 0.0048, "steel", 8, caps=True)
    latch(p, top + [-0.004, -0.004, 0.0], K.turn("z", 90))
    K.box(p, foot, (0.030, 0.0080, 0.026), K.DETAIL, K.turn("z", 90), r=0.005, bevel=0.0010, colour="dark")


def latch(p, at, M):
    """A seat belt's kind of latch: a dark housing, its steel tongue, and the red tab to pull"""
    K.box(p, at, (0.042, 0.0130, 0.034), K.DETAIL, M, r=0.006, bevel=0.0020, colour="dark")
    K.box(p, at + M @ [0.028, 0, 0], (0.030, 0.0026, 0.026), K.BARE, M, r=0.004, bevel=0.0006)
    K.tape(p, at + np.array([[-0.004, -0.010, -0.014], [-0.002, -0.006, -0.032], [0.002, 0.002, -0.050]]), (0, 1, 0), 0.016, "red_web")
    K.patch(p, "web_stitch", at + [-0.004, -0.010, -0.010], (0, 1, 0), (0, 0, 1), 0.014, 0.0030, both=True)
