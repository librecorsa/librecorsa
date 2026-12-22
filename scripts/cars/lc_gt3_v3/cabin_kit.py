"""
What the cabin carries on the passenger's side and the tunnel: the car's computers with their looms, the fire system, the
radio, the driver's drink, and the blower whose hoses cool the seat's back and the helmet.
"""
import numpy as np

import blocks as K
from cabin_cage import HOOP_Y, under_roof
from cabin_print import PLACES, corners, label, wrapped
from cabin_shell import BULKHEAD_Y, FIREWALL_Y, FLOOR_Z
from skin import Part, tube
from smooth import curve

UP = K.turn("x", 90)                         # a thing that stands on the floor, read from the car's rear
TRAY_Z = FLOOR_Z + 0.034


def build(P, L):
    p = P["cabin_kit"] = Part("interior_kit")
    computers(p)
    looms(p)
    fire(p)
    radio(p)
    drink(p)
    blower(p)


def case(p, at, size, name, sockets, fins=0, wide=None):
    """An alloy box screwed to the tray: cooling fins or a flat lid, its label on top, plugs in the side that faces the rear.
    Returns where its cables start"""
    w, d, h = size
    c = np.array([at[0], at[1], TRAY_Z + h / 2])
    K.box(p, c, (w, d, h), K.ALLOY, r=0.007, bevel=0.0025)
    for x in (-1, 1):
        for y in (-0.36, 0.36):
            K.box(p, c + [x * (w / 2 + 0.008), y * d, -h / 2 + 0.002], (0.022, 0.0040, 0.018), K.ALLOY, UP, r=0.006, bevel=0.0008)
            K.stud(p, c + [x * (w / 2 + 0.010), y * d, -h / 2 + 0.004], UP, 0.0050, 0.0040, "socket", 8)
    for i in range(fins):
        K.brick(p, c + [(i / (fins - 1) - 0.5) * (w - 0.020), -0.26 * d, h / 2 + 0.0035], (0.0030, 0.40 * d, 0.0070), K.ALLOY)
    label(p, name, UP, c + [0, 0.20 * d if fins else 0, h / 2], wide or 0.40 * d * 84 / 48)
    out = []
    for i, r in enumerate(sockets):
        q = c + [(i - (len(sockets) - 1) / 2) * w / len(sockets), d / 2, 0]
        out.append(plug(p, q, np.eye(3), r))
    return out


def plug(p, at, M, r=0.012):
    """A round locking plug: its flange with four screws' worth of plate, the knurled ring, and the rubber boot of its cable"""
    K.box(p, at + M @ [0, 0.0012, 0], (2.5 * r, 0.0024, 2.5 * r), K.DETAIL, M, r=0.004, bevel=0.0005, colour="dark")
    K.spin(p, [(0.002, 0.88 * r), (0.007, 0.88 * r)], M, at, segs=12, colour="alloy")
    K.spin(p, [(0.007, r), (0.021, r), (0.022, 0.80 * r)], M, at, segs=14, strip="knurl", crisp=40)
    K.spin(p, [(0.022, 0.78 * r), (0.030, 0.60 * r), (0.046, 0.46 * r)], M, at, segs=10, colour="rubber")
    return at + M @ [0, 0.044, 0]


def computers(p):
    K.box(p, (-0.430, -0.330, FLOOR_Z + 0.030), (0.420, 0.0080, 0.420), K.CARBON, UP, r=0.012, bevel=0.0015)
    for x in (-0.225, -0.635):
        for y in (-0.525, -0.135):
            K.stud(p, np.array([x, y, TRAY_Z]), UP, 0.0085, 0.0024, "quarter_turn", 12, turned=300 * y)
            K.spin(p, [(0, 0.011), (0.026, 0.011)], UP, (x, y, FLOOR_Z), segs=10, colour="rubber")
    ends = case(p, (-0.330, -0.430), (0.150, 0.150, 0.044), "ecu", (0.0125, 0.0125, 0.0100), fins=11)
    ends += case(p, (-0.530, -0.430), (0.150, 0.150, 0.036), "logger", (0.0100, 0.0125), fins=11)
    more = case(p, (-0.450, -0.235), (0.260, 0.120, 0.054), "fuses", (0.0140, 0.0140, 0.0100, 0.0100), wide=0.128)
    label(p, "power", K.turn("z", 90) @ np.eye(3), (-0.3199, -0.235, TRAY_Z + 0.027), 0.075)
    # every cable goes to the loom beside the tunnel
    for i, q in enumerate(ends + more):
        low = TRAY_Z + 0.006 + 0.007 * (i % 3)
        turn_y = q[1] + (0.018 if i < 5 else 0.022) + 0.006 * (i % 2)
        run = curve(np.array([q, [q[0] + 0.010, turn_y, low + 0.006], [0.5 * (q[0] - 0.215), turn_y + 0.004, low], [-0.205, turn_y + 0.006, low], [-0.178, turn_y + 0.050, 0.185]]), 3)
        K.pipe(p, run, 0.0048 if i % 2 else 0.0060, "sleeve", 5)


def looms(p):
    """The main loom along the tunnel and up into the dash, held in rubber-lined clips, and the battery cable beside it"""
    loom = curve(np.array([(-0.170, BULKHEAD_Y - 0.01, 0.262), (-0.166, 0.50, 0.205), (-0.166, 0.0, 0.190), (-0.166, -0.35, 0.205), (-0.150, -0.520, 0.360), (-0.110, -0.500, 0.640)]), 5)
    K.pipe(p, loom, 0.0130, "sleeve", 10, wraps=2)
    off = loom + [-0.002, 0, 0.026]
    tube(p, off, 0.0062, K.NYLON, segs=7)
    for i in range(3, len(loom) - 5, 4):
        q = loom[i]
        K.box(p, q + [0.010, 0, 0.012], (0.052, 0.0120, 0.062), K.DETAIL, np.stack([[0, 0, 1.0], [0, 1.0, 0], [-1.0, 0, 0]], 1), r=0.014, bevel=0.0016, colour="dark")
    for q, name in ((loom[7], "eng"), (loom[15], "rear")):            # what each one is, on a flag round it
        wrapped(p, name, q, 0.0138, 0.026, 90, 250, K.turn("z", 90) @ np.eye(3), segs=6)


def fire(p):
    """The fire bottle lies across the passenger's floor in two steel bands. A steel line runs from its valve along the tunnel to
    the nozzles: one at the driver's legs, one in the engine bay"""
    at = np.array([-0.430, 0.130, FLOOR_Z + 0.086])
    lie = np.stack([[0, 1.0, 0], [1.0, 0, 0], [0, 0, -1.0]], 1)         # its axle towards the tunnel
    K.spin(p, [(-0.180, 0.0), (-0.180, 0.045), (-0.172, 0.058), (-0.150, 0.066), (0.130, 0.066), (0.154, 0.060), (0.172, 0.040), (0.178, 0.022)], lie, at, K.BARE, segs=28, crisp=40)
    K.spin(p, [(0.176, 0.024), (0.186, 0.024), (0.187, 0.019), (0.226, 0.019), (0.228, 0.016)], lie, at, segs=14, colour="dark", face="cap")
    wrapped(p, "bottle", at, 0.0664, 0.170, -18, 80, np.eye(3))
    for x in (-0.118, 0.102):
        a = np.linspace(-2.5, 2.5, 19)
        ring = at + np.stack([np.full(19, x), 0.0676 * np.sin(a), 0.0676 * np.cos(a)], 1)
        K.tape(p, ring, (1, 0, 0), 0.022, "steel", 0.0018)
        K.box(p, at + [x, 0.0, -0.074], (0.030, 0.100, 0.026), K.ALLOY, r=0.004, bevel=0.0010)
        K.box(p, at + [x, 0.052, 0.050], (0.020, 0.0100, 0.044), K.DETAIL, K.turn("x", -46), r=0.004, bevel=0.0012, colour="dark")
        K.tape(p, at + np.array([[x, 0.062, 0.036], [x, 0.074, 0.018], [x, 0.077, -0.004]]), (1, 0, 0), 0.018, "red_web")
    K.box(p, at + [-0.008, 0, -0.0835], (0.300, 0.0040, 0.150), K.ALLOY, UP, r=0.010, bevel=0.0010)
    M = np.stack([[1.0, 0, 0], [0, 0.5, 0.866], [0, -0.866, 0.5]], 1)
    K.spin(p, [(0.012, 0.0135), (0.030, 0.0135), (0.032, 0.0125)], M, at + [0.204, 0, 0], segs=16, colour="alloy", face="gauge", face_r=0.0125)
    run = curve(np.array([(-0.200, 0.130, 0.191), (-0.176, 0.090, 0.215), (-0.158, -0.060, 0.262), (-0.156, -0.400, 0.262), (-0.140, -0.640, 0.262), (-0.120, FIREWALL_Y, 0.300)]), 5)
    tube(p, run, 0.0042, K.BARE, segs=7)
    K.spin(p, [(-0.012, 0.0075), (0.012, 0.0075)], K.turn("x", 0), run[6], segs=6, colour="blue", crisp=70)
    # the nozzle over the tunnel's edge
    tube(p, curve(np.array([run[9], run[9] + [0.020, -0.030, 0.050], [-0.060, run[9][1] - 0.050, 0.312], [0.040, run[9][1] - 0.060, 0.310]]), 4), 0.0042, K.BARE, segs=7)
    q = np.array([0.044, run[9][1] - 0.060, 0.312])
    K.box(p, q, (0.020, 0.026, 0.020), K.ALLOY, r=0.004, bevel=0.0012)
    N = np.stack([[0, 1.0, 0], [0.94, 0, -0.34], [-0.34, 0, -0.94]], 1)
    K.spin(p, [(0.006, 0.0085), (0.024, 0.0085), (0.027, 0.0060)], N, q, segs=12, colour="red", face="mesh")


def radio(p):
    """The radio on the tunnel beside the seat, its face tipped up to the driver, and the coiled lead to the helmet"""
    M = K.turn("z", -14) @ K.turn("x", 52)
    c = np.array([-0.030, 0.215, 0.338])
    K.box(p, c - M[:, 1] * 0.021, (0.128, 0.0420, 0.056), K.ALLOY, M, r=0.006, bevel=0.0020)
    label(p, "radio", M, c + M[:, 1] * 0.0002, 0.116)
    for x in (-0.044, 0.044):
        K.spin(p, [(0, 0.0095), (0.0110, 0.0085), (0.0120, 0.0075)], M, c + M @ [x, 0, 0.004], segs=16, strip="knurl", face="cap", face_r=0.0075, crisp=40)
    for x in (-0.050, 0.050):
        K.brick(p, c + M @ [x, -0.030, -0.030], (0.012, 0.050, 0.020), K.DETAIL, M, "dark")
    end = plug(p, np.array([-0.070, 0.268, 0.318]), K.turn("z", -10), 0.0090)
    base = curve(np.array([end, (-0.060, 0.400, 0.335), (-0.010, 0.560, 0.480), (0.060, 0.660, 0.740), (0.105, 0.715, 0.880)]), 24)
    turns, n = 13, 13 * 8
    a, t = np.linspace(0, 2 * np.pi * turns, n), np.linspace(0, 1, n)
    q = np.stack([np.interp(t, np.linspace(0, 1, len(base)), base[:, i]) for i in range(3)], 1)
    fade = np.clip(np.minimum(t - 0.08, 0.94 - t) * 14, 0, 1)[:, None]
    tube(p, q + np.stack([np.cos(a), 0 * a, np.sin(a)], 1) * 0.0085 * fade, 0.0021, K.NYLON, segs=4)


def band(p, name, at, r, wide, facing, segs=8):
    """A label round an upright cylinder, read from `facing` degrees (0: from the car's left, -90: from its nose)"""
    _x, _y, w, h = PLACES[name]
    a = np.radians(facing + np.degrees(wide / r) * np.linspace(-0.5, 0.5, segs + 1))
    n = np.stack([np.cos(a), np.sin(a), 0 * a], 1)
    V = np.concatenate([at + n * r + [0, 0, s * wide * h / w / 2] for s in (-1, 1)])
    i, m, k = np.arange(segs), segs + 1, np.linspace(0, 1, segs + 1)
    (u0, v0), (u1, _v), (_u, v1) = corners(name)[[0, 1, 2]]
    uv = np.concatenate([np.stack([u0 + (u1 - u0) * k, np.full(m, v)], 1) for v in (v0, v1)])
    p.add(V, np.concatenate([n, n]), np.concatenate([np.stack([i, i + 1, i + m + 1], 1), np.stack([i, i + m + 1, i + m], 1)]), K.PRINT, uv=uv)


def drink(p):
    """The driver's bottle in a clip behind the seat, its tube over the shoulder to the helmet's chin"""
    up = np.stack([[1.0, 0, 0], [0, 0, 1.0], [0, -1.0, 0]], 1)
    at = np.array([0.045, 0.800, 0.440])
    K.spin(p, [(-0.120, 0.0), (-0.120, 0.040), (-0.112, 0.046), (0.075, 0.046), (0.100, 0.030), (0.104, 0.024)], up, at, segs=20, colour="grey", crisp=40)
    K.spin(p, [(0.100, 0.026), (0.122, 0.026), (0.124, 0.022)], up, at, segs=16, strip="knurl", crisp=40, face="cap", face_r=0.022)
    band(p, "drink", at - [0, 0, 0.02], 0.0464, 0.060, -90)
    for z in (-0.075, 0.045):
        a = np.linspace(-2.7, 2.7, 15)
        K.tape(p, at + np.stack([0.0474 * np.sin(a), -0.0474 * np.cos(a), np.full(15, z)], 1), (0, 0, 1), 0.016, "web", 0.0016)
    tube(p, curve(np.array([(0.045, 0.800, 0.562), (0.060, 0.790, 0.700), (0.112, 0.715, 0.850), (0.140, 0.655, 0.905), (0.150, 0.600, 0.900), (0.150, 0.560, 0.862)]), 6), 0.0042, K.NYLON, segs=6)
    K.spin(p, [(-0.012, 0.0), (-0.012, 0.0060), (0.004, 0.0060), (0.012, 0.0042), (0.022, 0.0042), (0.022, 0.0)], np.stack([[1.0, 0, 0], [0, -0.45, -0.89], [0, 0.89, -0.45]], 1), (0.150, 0.560, 0.862), segs=10, colour="blue")
    K.box(p, (0.146, 0.605, 0.900), (0.020, 0.0120, 0.014), K.NYLON, K.turn("z", 90), r=0.004, bevel=0.0012)          # clipped to the seat's side


def blower(p):
    """The driver's cool air: a filter box and fan on the passenger's floor. One hose goes to the seat's back, one over the hoop
    to the helmet"""
    c = np.array([-0.420, 0.520, FLOOR_Z + 0.100])
    K.box(p, c, (0.290, 0.180, 0.230), K.CARBON, UP, r=0.024, bevel=0.0060)
    for x in (-0.125, 0.125):
        for y in (-0.095, 0.095):
            K.stud(p, c + [x, y, 0.0900], UP, 0.0070, 0.0020, "quarter_turn", 10, turned=500 * x)
    K.spin(p, [(0, 0.082), (0.022, 0.082), (0.028, 0.076), (0.029, 0.068)], UP, c + [0.030, -0.006, 0.0895], K.NYLON, segs=28, crisp=30, face="grille", face_r=0.068)
    label(p, "air", UP, c + [-0.092, 0.040, 0.0900], 0.056)
    for q, r, run in ((c + [0.145, 0.040, 0.034], 0.0260, [(-0.150, 0.640, 0.330), (0.050, 0.720, 0.430), (0.250, 0.730, 0.520), (0.330, 0.640, 0.560)]),
                      (c + [0.080, 0.115, 0.060], 0.0190, [(-0.330, 0.740, 0.420), (-0.250, 0.752, 0.800), (-0.120, 0.755, 1.060), under_roof(0.120, HOOP_Y - 0.035, 0.070), (0.230, 0.700, 1.120), (0.300, 0.640, 1.105)])):
        way = np.array([1.0, 0, 0]) if r > 0.02 else np.array([0, 1.0, 0])
        M = np.stack([np.cross(way, [0, 0, 1.0]), way, [0, 0, 1.0]], 1)
        K.spin(p, [(-0.004, r + 0.004), (0.014, r + 0.004)], M, q, segs=18, colour="black")
        K.spin(p, [(0.014, r + 0.0022), (0.026, r + 0.0022)], M, q, segs=18, colour="alloy")                       # the hose's clip
        K.hose(p, curve(np.array([q + way * 0.010, q + way * 0.045, *run]), 8), r, 10)
    end = np.array([0.300, 0.640, 1.105])
    way = np.array([0.76, -0.62, -0.15]) / np.linalg.norm([0.76, -0.62, -0.15])
    x = np.cross(way, [0, 0, 1.0])
    x /= np.linalg.norm(x)
    K.spin(p, [(-0.012, 0.0215), (0.012, 0.0215), (0.013, 0.0170), (0.034, 0.0170), (0.035, 0.0140)], np.stack([x, way, np.cross(x, way)], 1), end, segs=16, colour="blue", crisp=40, face="dish")
