"""
The pedal box: clutch, brake and throttle milled from plate, hinged at the floor on a base that slides on two rails; two master
cylinders on a balance bar for the brakes and one for the clutch, with their hoses; and the driver's heel plate and foot rest.
"""
import math

import numpy as np

import blocks as K
import trim_sheet as D
from cabin_shell import FLOOR_Z
from milled import slab
from skin import Part, grid, tube
from smooth import curve

X0, Y0 = 0.372, -0.580                       # the brake pedal's middle, and the hinge line
HINGE_Z = FLOOR_Z + 0.044
SIDE = np.array([[0, 1.0, 0], [-1.0, 0, 0], [0, 0, 1.0]])          # plates that stand along the car: (ahead, thickness, up)
AHEAD = K.turn("z", 180)                                           # turned parts that point to the nose
UP = 0.600                                                         # where the hoses run out of sight, under the dash
I = np.eye(3)


def build(P, L):
    p = P["cabin_pedals"] = Part("interior_pedals")
    base(p)
    pedal(p, X0 + 0.112, 0.235, (0.064, 0.074), 0.004, (-0.019, 0.0, 0.019))
    pedal(p, X0, 0.240, (0.088, 0.074), 0.004, (-0.030, -0.010, 0.010, 0.030))
    pedal(p, X0 - 0.104, 0.232, (0.054, 0.186), -0.050, (-0.016, 0.0, 0.016))          # the throttle: one long blade
    hydraulics(p)
    heel(p)


def base(p):
    K.box(p, (X0, Y0 - 0.030, FLOOR_Z + 0.020), (0.310, 0.330, 0.010), K.ALLOY, r=0.004, bevel=0.0015)
    for s in (1, -1):                        # the rails, with a row of holes for the pin
        x = X0 + s * 0.120
        K.box(p, (x, Y0 - 0.010, FLOOR_Z + 0.0075), (0.036, 0.520, 0.013), K.ALLOY, r=0.002, bevel=0.0012)
        for i in range(7):
            K.spin(p, [(0, 0.0052), (0.0004, 0.0050)], K.turn("x", 90), (x, Y0 + 0.150 + i * 0.016, FLOOR_Z + 0.0140), segs=10, face="dish", colour="dark")
        for y in (Y0 - 0.255, Y0 + 0.238):
            K.stud(p, (x, y, FLOOR_Z + 0.0140), K.turn("x", 90), 0.0060, 0.0044, "socket", 10)
        for y in (Y0 - 0.165, Y0 + 0.110):
            K.stud(p, (x, y, FLOOR_Z + 0.0250), K.turn("x", 90), 0.0070, 0.0050, "stud", 6)
    # the bar the driver lifts to slide it
    tube(p, curve(np.array([(X0 + 0.120, Y0 + 0.128, FLOOR_Z + 0.022), (X0 + 0.112, Y0 + 0.146, FLOOR_Z + 0.034), (X0, Y0 + 0.150, FLOOR_Z + 0.036), (X0 - 0.112, Y0 + 0.146, FLOOR_Z + 0.034), (X0 - 0.120, Y0 + 0.128, FLOOR_Z + 0.022)]), 5), 0.0038, K.BARE, segs=8)


def circle(at, r, n=10):
    a = np.linspace(0, 2 * math.pi, n, endpoint=False)
    return np.stack([at[0] + r * np.cos(a), at[1] + r * np.sin(a)], 1) * 1e-3


def pedal(p, x, tall, pad, low, holes):
    """An arm of 9 mm plate with holes to lighten it, on a pin between two lugs, and its pad: a milled plate, bright on its edges, w by d, its middle
    `low` over the arm's end, with rows of holes for the shoe to grip; `holes`: where they are across it, every second row between them"""
    h = tall * 1e3
    arm = [(-13, -12, 9), (15, -12, 9), (14, 0.30 * h, 60), (-10, 0.72 * h, 50), (-26, h, 5), (-42, h - 4, 5), (-31, 0.66 * h, 60), (-14, 0.30 * h, 50)]
    q = Part("arm")
    shape = K.W.fillet(arm, 24)
    slab(q, [shape] + [circle(c, r) for c, r in (((0.5, 0.16 * h), 7.5), ((-1.5, 0.29 * h), 7.0), ((-6.0, 0.42 * h), 6.2), ((-12.5, 0.545 * h), 5.4))], -0.0045, 0.0045, K.ALLOY, bevel=0.0009, bevel_material=K.BARE, back_bevel=0.0)
    p.merge(q.moved(SIDE, (x, Y0, HINGE_Z)))
    for s in (1, -1):
        K.box(p, (x + s * 0.0105, Y0, HINGE_Z - 0.005), (0.030, 0.0060, 0.034), K.ALLOY, K.turn("z", 90), r=0.008, bevel=0.0008)
        K.stud(p, (x + s * 0.0135, Y0, HINGE_Z), K.turn("z", -90 * s), 0.0070, 0.0050, "stud", 6)
    top = np.array([x, Y0 + 0.0395, HINGE_Z + tall - 0.028])
    w, d = pad
    lean = K.turn("x", 13)
    at = top + lean @ [0, 0.0055, low]
    across = np.array(holes)
    n = 2 * int((d / 2 - 0.009) / 0.0155) + 1
    rows = [(across if (i - n // 2) % 2 else 0.5 * (across[1:] + across[:-1]), (i - n // 2) * 0.0155) for i in range(n)]
    q = Part("pad")
    slab(q, [K.plaque(w, d, 0.009)] + [circle((a * 1e3, z * 1e3), 5.0, 9) for xs, z in rows for a in xs], -0.0025, 0.0035, "steel_dark", bevel=0.0010, bevel_material=K.BARE, back=False)
    p.merge(q.moved(lean, at))
    # the plate it's screwed to, with slots to move it sideways; its screws stand in the gaps of the rows
    K.box(p, top + lean @ [0, -0.0010, min(low, -0.004)], (0.036, 0.0070, min(0.110, d - 0.024)), K.ALLOY, lean, r=0.004, bevel=0.0010)
    side = across[-1] + 0.5 * (across[1] - across[0]) * (len(holes) == 3)
    for i in (n // 2 - 2 * (n > 6), n // 2 + 2 * (n > 6)):
        for s in (1, -1):
            K.stud(p, at + lean @ [s * side, 0.0035, (i - n // 2) * 0.0155], lean, 0.0040, 0.0020, "socket_black", 8, "dark")


def hydraulics(p):
    z = HINGE_Z + 0.052
    # the balance bar through the brake pedal, its two rods and the cable that turns it
    y = Y0 - 0.006
    tube(p, [(X0 - 0.040, y, z), (X0 + 0.040, y, z)], 0.0045, K.BARE, segs=10)
    K.spin(p, [(-0.008, 0.0085), (0.008, 0.0085)], K.turn("z", 90), (X0, y, z), segs=14, colour="gold")
    K.spin(p, [(0, 0.0080), (0.0140, 0.0080), (0.0150, 0.0070), (0.0150, 0.0)], K.turn("z", 90), (X0 - 0.040, y, z), segs=14, strip="knurl", crisp=30)
    K.pipe(p, curve(np.array([(X0 - 0.055, y, z), (X0 - 0.085, y - 0.030, z + 0.030), (X0 - 0.110, y - 0.110, z + 0.170), (X0 - 0.120, -0.800, UP)]), 4), 0.0034, "seal", 5)
    for x, colour in ((X0 - 0.027, "alloy"), (X0 + 0.027, "alloy"), (X0 + 0.112, "alloy")):
        K.spin(p, [(-0.004, 0.0075), (0.010, 0.0075), (0.012, 0.0060)], AHEAD, (x, y, z), segs=10, colour="alloy")
        tube(p, [(x, y - 0.008, z), (x, y - 0.080, z + 0.004)], 0.0040, K.BARE, segs=8)
        c = np.array([x, y - 0.058, z + 0.003])
        K.spin(p, [(0, 0.0085), (0.004, 0.0115), (0.010, 0.0095), (0.014, 0.0130), (0.020, 0.0105), (0.024, 0.0140)], AHEAD, c, segs=10, colour="rubber", crisp=70)          # the boot
        K.spin(p, [(0.024, 0.0060), (0.024, 0.0165), (0.034, 0.0165), (0.034, 0.0140), (0.100, 0.0140), (0.1015, 0.0125), (0.108, 0.0125), (0.110, 0.0110), (0.110, 0.0)], AHEAD, c, segs=12, colour="dark", crisp=25)
        for s in (1, -1):
            K.stud(p, c + [0.0, -0.0245, s * 0.0130], I, 0.0030, 0.0030, "socket", 8)
        K.box(p, c + [0, -0.029, -0.030], (0.046, 0.008, 0.062), K.ALLOY, r=0.006, bevel=0.0010)          # the bracket it is bolted to
        # a hose from the reservoir on top, and a braided line out of the end
        t = c + [0, -0.060, 0.013]
        K.spin(p, [(0, 0.0060), (0.004, 0.0060), (0.004, 0.0045), (0.012, 0.0050), (0.012, 0.0)], K.turn("x", 90), t, segs=10, colour="alloy")
        K.pipe(p, curve(np.array([t + [0, 0, 0.008], t + [0, -0.004, 0.050], (0.8 * x + 0.2 * X0, -0.760, z + 0.200), (0.6 * x + 0.4 * X0, -0.860, UP)]), 3), 0.0062, "sleeve", 6)
        e = c + [0, -0.110, 0]
        K.spin(p, [(0, 0.0055), (0.006, 0.0055), (0.006, 0.0040), (0.014, 0.0040)], AHEAD, e, segs=6, colour="blue", crisp=20)
        K.pipe(p, curve(np.array([e + [0, -0.010, 0], e + [0.004, -0.040, 0.004], (x + 0.02, -0.850, z + 0.03), (x + 0.02, -0.934, z + 0.06)]), 3), 0.0032, "steel", 5)
    # the throttle's spring and its sensor
    x = X0 - 0.104
    tube(p, [(x, Y0 - 0.010, HINGE_Z + 0.070), (x, Y0 - 0.105, HINGE_Z + 0.010)], 0.0030, K.BARE, segs=8)
    a = np.linspace(0, 2 * math.pi * 7, 7 * 8)
    s = np.linspace(0.18, 0.85, len(a))
    A, B = np.array([x, Y0 - 0.010, HINGE_Z + 0.070]), np.array([x, Y0 - 0.105, HINGE_Z + 0.010])
    n = np.cross([1.0, 0, 0], (B - A) / np.linalg.norm(B - A))
    tube(p, A + (B - A) * s[:, None] + 0.0085 * (np.cos(a)[:, None] * [1.0, 0, 0] + np.sin(a)[:, None] * n), 0.0013, K.BARE, segs=4)
    K.box(p, (x, Y0 - 0.112, HINGE_Z + 0.006), (0.026, 0.020, 0.030), K.ALLOY, r=0.004, bevel=0.001)
    K.box(p, (x - 0.026, Y0 - 0.004, HINGE_Z), (0.030, 0.020, 0.026), K.DETAIL, K.turn("z", 90), r=0.004, bevel=0.001, colour="black")
    K.pipe(p, curve(np.array([(x - 0.034, Y0 - 0.010, HINGE_Z), (x - 0.048, Y0 - 0.060, HINGE_Z - 0.004), (x - 0.052, Y0 - 0.200, FLOOR_Z + 0.030), (x - 0.040, -0.932, FLOOR_Z + 0.080)]), 5), 0.0036, "sleeve", 6)


def heel(p):
    """A tray for the heels with worn strips of grit, bent up at its front, and the rest for the left foot"""
    y0, y1 = Y0 + 0.262, Y0 + 0.480
    z = FLOOR_Z + 0.010
    x0, x1 = X0 - 0.165, X0 + 0.235
    run = np.array([(y0 - 0.052, z + 0.036), (y0 - 0.040, z + 0.024), (y0 - 0.016, z + 0.005), (y0, z), (y1, z), (y1 + 0.010, z - 0.004), (y1 + 0.012, z - 0.010)])
    G = np.stack([np.stack([np.full(len(run), x), run[:, 0], run[:, 1]], 1) for x in np.linspace(x0, x1, 3)], 1)
    grid(p, G, K.ALLOY, out=(0, 0, 1))
    for y in (y0 + 0.030, y0 + 0.078, y0 + 0.126, y0 + 0.174):
        x = np.linspace(x0 + 0.025, x1 - 0.025, 3)
        G = np.stack([np.stack([x, np.full(3, y + d), np.full(3, z + 0.0006)], 1) for d in (-0.016, 0.016)])
        p.U[len(p.V)] = np.concatenate([D.strip("grit", x, k) for k in (0, 1)])
        grid(p, G, K.DETAIL, out=(0, 0, 1))
    for x in (x0 + 0.012, x1 - 0.012):
        for y in (y0 + 0.012, y1 - 0.012):
            K.stud(p, (x, y, z), K.turn("x", 90), 0.0050, 0.0030, "socket_black", 10, "dark")
    M = K.turn("x", 48)
    c = np.array([X0 + 0.232, Y0 + 0.050, FLOOR_Z + 0.100])
    K.box(p, c, (0.080, 0.006, 0.190), K.ALLOY, M, r=0.012, bevel=0.0015)
    for k in (-0.055, 0.0, 0.055):
        V = np.array([c + M @ [sx * 0.032, 0.0034, k + sz * 0.018] for sx, sz in ((1, -1), (-1, -1), (-1, 1), (1, 1))])
        p.add(V, np.tile(M[:, 1], (4, 1)), [[0, 1, 2], [0, 2, 3]], K.DETAIL, uv=np.concatenate([D.strip("grit", [0, 0.064], 0.0), D.strip("grit", [0.064, 0], 1.0)]))
    K.brick(p, c + [0, -0.070, -0.050], (0.040, 0.012, 0.120), K.ALLOY, M)
