"""
What carries the front of the LC-GT3, and what is bolted to it: the tubes that go on from the cage to the dampers' towers and the radiator, the dampers,
the steering, the oil and water tanks with their hoses.
"""
import numpy as np

from bay_kit import SHEET, TUBE, B, K, Part, axle, bar, box, brick, coolant, curve, fitting, line, patch, pipe, rod, spin, stud
from bay_tub import WALL_Y
from blocks import turn
from skin import grid, tube
from smooth import unit

TOWER = np.array([0.513, -1.345, 0.684])                      # the top of the left damper
FOOT = np.array([0.556, -1.345, 0.362])
UPRIGHT = axle((0, 0, 1.0), (1.0, 0, 0))


def build(P, L):
    p = P["bay_frame"] = Part("bay_frame")
    half = Part("half")
    tubes(half)
    tower(half)
    damper(half)
    p.merge(half.both())
    middle(p)
    steering(p)
    oil(p)
    water(p)


def tubes(p):
    """The upper rail each side: a leg of the cage that comes through the firewall, runs to the tower and on down to the radiator"""
    bar(p, [(0.530, WALL_Y + 0.004, 0.690), (0.530, -1.290, 0.652)], 0.0165)
    bar(p, [(0.530, -1.400, 0.640), (0.534, -1.700, 0.572), (0.537, -1.950, 0.425)], 0.0165, bend=0.16)
    for at, d in (((0.530, WALL_Y - 0.002, 0.690), (0, -1.0, 0)), ((0.537, -1.946, 0.4275), (0.0, 0.86, 0.50))):       # its feet
        M = axle(d)
        spin(p, [(-0.006, 0.027), (0.004, 0.027), (0.004, 0.017)], M, at, segs=12, colour="tube", crisp=40)
    # the brace from the middle of the firewall to the tower
    a, b = np.array([0.030, -0.982, 0.7545]), np.array([0.498, -1.236, 0.7270])
    d = unit(b - a)
    bar(p, [a + d * 0.036, b - d * 0.036], TUBE, segs=16)
    for q, w in ((a, 1), (b, -1)):                             # each end screwed in, with a spherical bearing
        M = axle(d * w)
        spin(p, [(0.004, 0.0105), (0.030, 0.0105), (0.030, 0.0180), (0.033, 0.0212), (0.049, 0.0212), (0.049, 0.0185)], M, q, segs=16, colour="alloy", crisp=40)
        box(p, q, (0.026, 0.014, 0.026), M=axle((0, 0, 1.0), d), r=0.012, bevel=0.003, colour="steel")
        stud(p, q + [0, 0, 0.007], UPRIGHT, 0.0095, 0.0060, "socket", 10, colour="blue")


def tower(p):
    """Two milled plates with the damper hung between them on a pin, open at the top, and behind them the plate that the braces are bolted to"""
    x, y, z = TOWER
    for s in (1, -1):
        box(p, (x + 0.006, y + 0.052 * s, 0.603), (0.092, 0.0080, 0.206), M=np.diag([s, s, 1.0]), r=0.022, bevel=0.0016, colour="alloy", back=True)
    box(p, (x + 0.005, -1.248, 0.707), (0.090, 0.0120, 0.098), M=UPRIGHT, r=0.012, bevel=0.0025, colour="alloy")
    for a, b in ((0.039, -1.211), (-0.029, -1.211), (0.039, -1.284), (-0.029, -1.284)):
        stud(p, (x + a, b, 0.713), UPRIGHT, 0.0062, 0.0050, "socket", 8, colour="steel")
    rod(p, [(x, y - 0.060, z), (x, y + 0.060, z)], 0.0065, "steel", 8)
    for s in (1, -1):
        stud(p, (x, y + 0.056 * s, z), axle((0, s, 0)), 0.0125, 0.0070, "socket", 10, colour="blue")
    brick(p, (x + 0.045, y, 0.694), (0.0090, 0.0980, 0.0120), colour="alloy")


def damper(p):
    d = unit(TOWER - FOOT)
    M, long = axle(d, (0, 1.0, 0)), float(np.linalg.norm(TOWER - FOOT))
    spin(p, [(-0.040, 0.010), (-0.040, 0.0235), (0.165, 0.0235), (0.170, 0.019), (0.172, 0.0072)], M, FOOT, segs=14, colour="gold", crisp=40)
    spin(p, [(0.170, 0.0072), (long, 0.0072)], M, FOOT, segs=8, colour="steel")
    for a, colour in ((0.060, "alloy"), (long - 0.036, "blue")):        # the spring's two seats
        spin(p, [(a - 0.006, 0.0240), (a - 0.006, 0.0390), (a + 0.003, 0.0390), (a + 0.003, 0.0080)], M, FOOT, segs=26, colour=colour, crisp=40)
    spin(p, [(-0.015, 0.0070), (-0.015, 0.0165), (0.015, 0.0165), (0.015, 0.0070)], axle((0, 1.0, 0)), TOWER, segs=20, colour="alloy", crisp=40)
    turns, n = 5.5, 45
    a, k = np.linspace(0, 2 * np.pi * turns, n), np.linspace(0, 1, n)
    lift = 0.068 + (long - 0.036 - 0.012 - 0.068) * (0.06 * np.sin(2 * np.pi * k) * -0.4 + k)
    q = Part("spring")
    tube(q, FOOT + (M @ np.stack([0.0315 * np.cos(a), lift, 0.0315 * np.sin(a)])).T, 0.0056, SHEET, segs=5)
    p.merge(K.coloured(q, 0, "teal"))
    # its gas canister lies along the rail, with two knobs
    A = axle((0, 1.0, 0), (1.0, 0, 0))
    at = np.array([0.4925, -1.290, 0.646])
    spin(p, [(0.0, 0.012), (0.004, 0.0205), (0.084, 0.0205), (0.088, 0.017), (0.091, 0.0095), (0.104, 0.0095)], A, at, segs=12, colour="gold", face="turn", face_r=0.0095, crisp=50)
    for y in (0.022, 0.066):
        brick(p, at + [0.018, y, 0.004], (0.050, 0.012, 0.030), colour="dark")
    line(p, [FOOT + d * 0.150 + [-0.022, 0.006, 0], FOOT + d * 0.190 + [-0.047, 0.018, 0], (0.484, -1.312, 0.615), at + [0, -0.004, 0]], 0.0052, "steel", None, 5)


def middle(p):
    """The block on the firewall that both braces meet in, the tube from tower to tower, and the fire system's nozzle"""
    box(p, (0, WALL_Y - 0.026, 0.744), (0.100, 0.052, 0.042), r=0.010, bevel=0.004, M=axle((0, -1.0, 0)), colour="alloy")
    for x in (-0.036, 0.036):
        stud(p, (x, WALL_Y - 0.052, 0.744), axle((0, -1.0, 0)), 0.0060, 0.0050, "socket", 8, colour="steel")
    bar(p, [(-0.466, -1.203, 0.6920), (0.466, -1.203, 0.6920)], 0.0125, segs=10)
    for s in (1, -1):
        spin(p, [(-0.004, 0.0175), (0.016, 0.0175), (0.018, 0.0140)], axle((-s, 0, 0)), (0.470 * s, -1.203, 0.6920), segs=10, colour="alloy", crisp=40)
    rod(p, [(-0.150, WALL_Y, 0.660), (-0.150, WALL_Y - 0.030, 0.662), (-0.150, WALL_Y - 0.040, 0.690)], 0.0045, "alloy", 6)
    spin(p, [(0.0, 0.0085), (0.016, 0.0085), (0.020, 0.006)], axle((0.25, -0.9, 0.35)), (-0.150, WALL_Y - 0.040, 0.694), segs=10, colour="red", face="mesh")


def steering(p):
    """The rack ahead of the engine, and the column down to it through the driver's side of the firewall"""
    rod(p, [(-0.330, -1.415, 0.190), (0.330, -1.415, 0.190)], 0.0220, "alloy", 10)
    for s in (1, -1):
        q = curve([(0.330 * s, -1.415, 0.190), (0.440 * s, -1.412, 0.192), (0.560 * s, -1.405, 0.200)], 2)
        pipe(p, q, np.linspace(0.026, 0.016, len(q)), "duct", 8)
    joint, pinion, wall = np.array([0.322, -1.225, 0.362]), np.array([0.270, -1.412, 0.226]), np.array([0.352, WALL_Y, 0.470])
    brick(p, pinion - [0, 0, 0.024], (0.064, 0.060, 0.056), colour="cast")
    rod(p, [pinion, joint], 0.0100, "steel", 8)
    rod(p, [joint, wall], 0.0125, "tube", 8)
    for q, d in ((joint, wall - pinion), (wall + unit(joint - wall) * 0.030, joint - wall)):
        spin(p, [(-0.024, 0.0125), (-0.022, 0.0170), (0.022, 0.0170), (0.024, 0.0125)], axle(d), q, segs=8, colour="dark", crisp=40)
    spin(p, [(0.0, 0.030), (0.006, 0.030), (0.012, 0.018)], axle((0, -1.0, 0)), wall, segs=12, colour="rubber")


def oil(p):
    """The dry sump's tank in the right rear corner, strapped to the frame, its lines, and the two catch cans on the firewall"""
    c, r = np.array([-0.4680, -1.0620, 0.150]), 0.0640
    spin(p, [(0.0, 0.046), (0.014, 0.060), (0.020, r), (0.458, r), (0.474, 0.058), (0.486, 0.034), (0.492, 0.030)], UPRIGHT, c, segs=28, colour="alloy", crisp=50)
    spin(p, [(0.490, 0.031), (0.512, 0.031), (0.515, 0.028)], UPRIGHT, c, segs=22, colour="black", face="cap")
    a = np.linspace(0, 2 * np.pi, 29)
    for z in (0.170, 0.390):
        K.tape(p, c + np.stack([(r + 0.0014) * np.cos(a), (r + 0.0014) * np.sin(a), np.full(29, z)], 1), (0, 0, 1.0), 0.020, "sleeve", 0.0020, material=SHEET)
    label(p, "oil", c + [0, 0, 0.305], r + 0.0006, 64, 0.052)
    line(p, [c + [0.030, 0.046, 0.485], c + [0.034, 0.056, 0.520], (-0.395, -0.985, 0.655), (-0.330, -0.972, 0.590), (-0.285, -0.962, 0.505)], 0.0085, "steel", ("blue", "red"), 6)
    line(p, [c + [-0.030, -0.052, 0.060], (-0.515, -1.170, 0.210), (-0.536, -1.300, 0.235), (-0.536, -1.600, 0.250), (-0.524, -1.860, 0.215)], 0.0110, "steel", ("blue", "red"), 6, per=2, clips=(0.35, 0.75))
    line(p, [c + [0.030, -0.052, 0.040], (-0.420, -1.180, 0.170), (-0.470, -1.300, 0.165), (-0.505, -1.600, 0.185), (-0.505, -1.860, 0.165)], 0.0110, "wrap", ("blue", "red"), 6, per=2)
    for i, x in enumerate((-0.232, -0.300)):
        at = np.array([x, WALL_Y - 0.040, 0.572])
        spin(p, [(0.0, 0.022), (0.004, 0.0290), (0.086, 0.0290), (0.090, 0.0300), (0.102, 0.0300), (0.106, 0.020)], UPRIGHT, at, segs=22, colour="black" if i else "alloy", face="turn", face_r=0.020, crisp=50)
        label(p, "oil" if i else "water", at + [0, 0, 0.044], 0.0296, -90, 0.034)
        line(p, [at + [0, 0.004, 0.110], at + [0.006, 0.0, 0.130], (x * 0.98 + 0.030, -1.000, 0.690), (x + 0.050, -0.990, 0.600), (-0.215 + 0.012 * i, -0.965, 0.470)], 0.0068, "sleeve", None, 6)
    brick(p, (-0.266, WALL_Y - 0.006, 0.625), (0.150, 0.010, 0.026), colour="alloy")


def label(p, name, at, r, facing, size):
    """One of the sheet's labels bent round an upright cylinder at `at`; `facing` degrees from the car's left towards its tail"""
    k = np.linspace(-1, 1, 4)
    a = np.radians(facing) + k * size / 2 / r
    N = np.stack([np.cos(a), np.sin(a), 0 * a], 1)
    p.U[len(p.V)] = np.concatenate([B.cell(name, k, 0 * k + z) for z in (-1, 1)])
    return grid(p, np.stack([at + N * r + [0, 0, z * size / 2] for z in (-1, 1)]), SHEET, N=np.stack([N, N]))


def water(p):
    """The header tank on the left, its cap where it can be reached, and the hot pipe forward to the radiator on the right"""
    c = np.array([0.4350, -1.1000, 0.636])
    for z, h, colour in ((-0.026, 0.052, "coolant"), (0.028, 0.050, "tank")):
        box(p, c + [0, 0, z], (0.128, h, 0.146), M=UPRIGHT, r=0.022, bevel=0.007 if colour == "tank" else 0.001, colour=colour)
    box(p, c + [0, 0, 0.001], (0.136, 0.0050, 0.154), M=UPRIGHT, r=0.025, bevel=0.0012, colour="tank")
    top = c + [0.010, -0.012, 0.052]
    spin(p, [(0.0, 0.0250), (0.010, 0.0250), (0.010, 0.0275), (0.026, 0.0275), (0.029, 0.0245)], UPRIGHT, top, segs=22, colour="black", face="cap", crisp=40)
    patch(p, "hot", c + [-0.034, 0.030, 0.0533], (0, -1.0, 0), (-1.0, 0, 0), 0.036)
    patch(p, "water", c + [-0.0646, 0.012, 0.030], (0, 1.0, 0), (0, 0, 1.0), 0.038)
    pipe(p, curve([c + [-0.030, -0.040, -0.050], c + [-0.034, -0.075, -0.095], (0.352, -1.260, 0.470), (0.290, -1.385, 0.400), (0.205, -1.392, 0.372), (0.188, -1.356, 0.370)], 3), 0.0130, "silicone", 8)
    line(p, [c + [0.050, -0.060, 0.044], (0.512, -1.215, 0.690), (0.553, -1.300, 0.600), (0.553, -1.480, 0.570), (0.553, -1.700, 0.520), (0.530, -1.935, 0.470)], 0.0060, "sleeve", None, 6, per=2, clips=(0.3, 0.6))
    for s in (1, -1):                                         # the outlets in front of the two banks
        spin(p, [(0.0, 0.028), (0.006, 0.028), (0.006, 0.0160), (0.030, 0.0160)], axle((0, -1.0, 0)), (0.188 * s, -1.346, 0.370), segs=10, colour="alloy", crisp=40)
    coolant(p, [(-0.188, -1.356, 0.370), (-0.196, -1.392, 0.372), (-0.270, -1.412, 0.382), (-0.380, -1.408, 0.392), (-0.470, -1.440, 0.415), (-0.4880, -1.560, 0.452), (-0.4880, -1.720, 0.470), (-0.484, -1.948, 0.458)], r=0.0175)


__all__ = ["build", "fitting", "turn"]
