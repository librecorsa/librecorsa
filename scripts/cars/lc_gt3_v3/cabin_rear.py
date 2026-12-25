"""
Behind the seats: the fuel cell under the shelf with its lid, filler and vent lines, and the bulkhead in front of it. The driver
never sees it; everybody else does, through the side and rear glass.
"""
import numpy as np

import blocks as K
from cabin_print import label
from cabin_shell import BULKHEAD_Y, SHELF
from skin import Part, tube
from smooth import curve, unit


def on_shelf(x, y, d=0.0):
    """A place d over the shelf, and the shelf's frame there as somebody behind the car reads it"""
    z = lambda k: float(np.interp(k, SHELF[:, 1], SHELF[:, 2]))
    n = unit(np.array([0, -(z(y + 0.01) - z(y - 0.01)) / 0.02, 1.0]))
    X = np.array([1.0, 0, 0])
    return np.array([x, y, z(y)]) + n * d, np.stack([X, n, np.cross(X, n)], 1)


def build(P, L):
    p = P["cabin_rear"] = Part("interior_fuel_cell")
    lid(p)
    bulkhead(p)


def fitting(p, at, M, r=0.0110, colour="blue"):
    """A hose's screwed end: a hexagon in anodised alloy and a ring behind it"""
    K.spin(p, [(0.0, 0.85 * r), (0.006, 0.85 * r)], M, at, segs=10, colour="dark")
    K.spin(p, [(0.006, 1.15 * r), (0.018, 1.15 * r)], M, at, segs=6, colour=colour, crisp=30)
    K.spin(p, [(0.018, r), (0.030, r)], M, at, segs=10, colour=colour)
    return at + M[:, 1] * 0.028


def lid(p):
    c, M = on_shelf(0.0, 1.170)
    at = lambda x, z, y=0.0: c + M @ [x, y, z]
    K.box(p, at(0, 0, 0.0030), (0.560, 0.0060, 0.380), K.CARBON, M, r=0.030, bevel=0.0015)             # a doubler on the shelf
    K.box(p, at(0, 0, 0.0085), (0.440, 0.0060, 0.290), K.BARE, M, r=0.034, bevel=0.0012)
    w, h = 0.202, 0.127
    around = [(s * w, z) for s in (1, -1) for z in np.linspace(-0.085, 0.085, 4)] + [(x, s * h) for s in (1, -1) for x in np.linspace(-0.165, 0.165, 6)]
    for i, (x, z) in enumerate(around):
        K.stud(p, at(x, z, 0.0115), M, 0.0080, 0.0055, "stud", 6, turned=37 * i)
    label(p, "fuel", M, at(-0.075, 0.040, 0.0115), 0.150)
    # the filler's neck: a flange, a dry-break valve in it, and the big hose to the side of the car
    f = at(0.110, 0.030, 0.0115)
    K.spin(p, [(0, 0.062), (0.008, 0.062), (0.009, 0.050), (0.040, 0.046), (0.042, 0.052), (0.056, 0.052), (0.058, 0.044)], M, f, segs=24, colour="alloy", face="dish", face_r=0.044)
    for i in range(6):
        a = np.pi / 3 * i
        K.stud(p, f + M @ [0.0555 * np.cos(a), 0.008, 0.0555 * np.sin(a)], M, 0.0048, 0.0032, "socket", 8)
    side = np.stack([[0, -1.0, 0], [1.0, 0, 0], [0, 0, 1.0]], 1)
    n = f + np.array([0.030, 0, 0.026])
    K.spin(p, [(0, 0.032), (0.040, 0.032)], side, n, segs=16, colour="alloy")
    K.hose(p, curve(np.array([n + [0.030, 0, 0], n + [0.120, 0.004, 0.004], n + [0.270, 0.030, 0.018], [0.480, 1.215, 0.868], [0.530, 1.225, 0.835], [0.535, 1.225, 0.790]]), 6), 0.0330, 14)
    # a second outlet and hose, round behind the lid, for the coupling on the other haunch
    way = unit(np.array([-0.50, 0.86, 0.0]))
    m = f + way * 0.030 + [0, 0, 0.026]
    K.spin(p, [(0, 0.032), (0.040, 0.032)], np.stack([np.cross(way, [0, 0, 1.0]), way, [0, 0, 1.0]], 1), m, segs=16, colour="alloy")
    K.hose(p, curve(np.array([m + way * 0.030, m + way * 0.110 + [0, 0, 0.004], [-0.140, 1.345, 0.892], [-0.320, 1.350, 0.890], [-0.465, 1.285, 0.876], [-0.528, 1.236, 0.836], [-0.535, 1.225, 0.790]]), 6), 0.0330, 14)
    K.spin(p, [(0.034, 0.0350), (0.046, 0.0350)], np.stack([np.cross(way, [0, 0, 1.0]), way, [0, 0, 1.0]], 1), m, segs=16, colour="dark")
    for s in (1, -1):
        q, Q = on_shelf(s * 0.535, 1.225, 0.0)
        K.spin(p, [(0, 0.052), (0.006, 0.052), (0.008, 0.042), (0.018, 0.037)], Q, q, segs=20, colour="rubber")
    K.spin(p, [(0.034, 0.0350), (0.046, 0.0350)], side, n, segs=16, colour="dark")
    # two fuel lines forward through the bulkhead, and the vent with its loop
    for x, z, to in ((-0.120, -0.075, -0.300), (-0.070, -0.075, -0.250)):
        e = fitting(p, at(x, z, 0.0115), M, 0.0110, "blue" if x < -0.1 else "red")
        run = curve(np.array([e, e + M @ [0, 0.030, 0.0], e + M @ [-0.030, 0.050, 0.070], [to, 0.990, 0.846], [to, 0.948, 0.835], [to, 0.935, 0.800]]), 5)
        K.pipe(p, run, 0.0085, "steel", 8, wraps=2)
        q, Q = on_shelf(run[-1][0], run[-1][1], 0.0)
        K.spin(p, [(0, 0.0160), (0.004, 0.0160), (0.006, 0.0110)], Q, q, segs=14, colour="rubber")
    e = fitting(p, at(0.020, -0.080, 0.0115), M, 0.0085, "blue")
    run = curve(np.array([e, e + [0.010, 0.010, 0.050], [0.110, 1.330, 0.930], [0.290, 1.380, 0.915], [0.420, 1.330, 0.915], [0.560, 1.290, 0.905], [0.640, 1.240, 0.893], [0.665, 1.216, 0.872], [0.668, 1.212, 0.850]]), 5)
    K.pipe(p, run, 0.0065, "steel", 7, wraps=2)
    # it goes out through the shelf in a fitting on a screwed plate
    q, Q = on_shelf(0.668, 1.212, 0.0)
    K.box(p, q + Q[:, 1] * 0.0015, (0.052, 0.0030, 0.052), K.BARE, Q, r=0.008, bevel=0.0008)
    for x in (-0.019, 0.019):
        for z in (-0.019, 0.019):
            K.stud(p, q + Q @ [x, 0.0030, z], Q, 0.0038, 0.0022, "socket", 8)
    fitting(p, q + Q[:, 1] * 0.0030, Q, 0.0090, "blue")
    # the level sensor's plug and its cable
    s = at(-0.170, -0.055, 0.0115)
    K.spin(p, [(0, 0.020), (0.006, 0.020), (0.007, 0.012), (0.020, 0.012)], M, s, segs=14, colour="dark", face="pins")
    K.pipe(p, curve(np.array([s + M @ [0, 0.018, 0], s + M @ [-0.020, 0.040, 0.020], [-0.330, 1.080, 0.822], [-0.385, 0.985, 0.818], [-0.392, 0.970, 0.795]]), 5), 0.0050, "sleeve", 6)
    q, Q = on_shelf(-0.391, 0.973, 0.0)
    K.spin(p, [(0, 0.0120), (0.004, 0.0120), (0.006, 0.0065)], Q, q, segs=12, colour="rubber")


def bulkhead(p):
    """The carbon wall in front of the cell: a stiffened panel held by quarter turns, and where pipes and wires go through it"""
    M = np.stack([[-1.0, 0, 0], [0, -1.0, 0], [0, 0, 1.0]], 1)            # as seen from the seats
    y = BULKHEAD_Y - 0.0040
    for x, w in ((-0.450, 0.420), (0.330, 0.560)):
        K.box(p, (x, y, 0.560), (w, 0.0080, 0.330), K.CARBON, M, r=0.024, bevel=0.0020)
        for a in np.linspace(-0.5, 0.5, 4):
            for z in (0.415, 0.705):
                K.stud(p, np.array([x + a * (w - 0.050), y - 0.0040, z]), M, 0.0085, 0.0020, "quarter_turn", 10, turned=400 * a + 90 * z)
    # the shelf's edge: an alloy angle with rivets
    K.box(p, (0.0, BULKHEAD_Y + 0.006, 0.8020), (1.800, 0.0040, 0.030), K.ALLOY, K.turn("x", 90), r=0.002, bevel=0.0006)
    for x in np.linspace(-0.840, 0.840, 13):
        K.stud(p, np.array([x, BULKHEAD_Y + 0.008, 0.8040]), K.turn("x", 90), 0.0045, 0.0016, "rivet", 7)
    for x, r in ((-0.170, 0.024), (-0.245, 0.016)):
        K.spin(p, [(0, r), (0.006, r), (0.007, 0.7 * r)], M, (x, BULKHEAD_Y, 0.262 if x > -0.2 else 0.330), segs=14, colour="rubber")
    tube(p, curve(np.array([(-0.245, BULKHEAD_Y, 0.330), (-0.245, 0.830, 0.330), (-0.215, 0.780, 0.240), (-0.200, 0.600, 0.135), (-0.200, 0.200, 0.120)]), 5), 0.0075, K.BARE, segs=7)
