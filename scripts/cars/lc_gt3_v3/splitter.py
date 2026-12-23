"""The LC-GT3 v3's splitter: a carbon plate whose middle steps up over the floor's mouth, a fence on each side edge, and its stays."""
import numpy as np

from form import FRONTV, land
from panels import BASE, CARBON
from parts import bolt, fin
from skin import Part, plate, tube
from smooth import path, step, unit

STAY_X = 0.455                      # where the stays stand, in line with the mouth's outer vanes
OUTLINE = [(0.0, -2.290), (0.25, -2.284), (0.50, -2.256), (0.72, -2.190), (0.88, -2.098), (0.980, -1.998), (1.016, -1.900), (1.0235, -1.815)]
STEP_X = (0.318, 0.346)             # where the splitter's middle steps up, over a wider mouth for the floor


def splitter_height(x, y):
    ax = np.abs(x)
    raised = 0.030 * step(ax, STEP_X[1], STEP_X[0]) * (1 - step(y, -2.02, -1.76) * 0.7)
    roll = 0.008 * step(y, -2.22, -2.30)                                                # the front edge turned up a little
    ends = 0.018 * step(ax, 0.88, 1.02) * step(y, -1.93, -1.74)                         # its corners kicked up behind
    climb = 0.046 * step(ax, 0.590, 0.635) * step(ax, 0.880, 0.835) * np.clip((y + 1.935) / 0.225, 0, 1) ** 1.5      # the front diffuser: up to the wheel arch
    return 0.073 + raised + roll + ends + climb


def splitter():
    p = Part("splitter")
    half = path(OUTLINE + [(1.0235, -1.745, "c"), (0.990, -1.722, "c"), (0.70, -1.710), (0.0, -1.710)], per=6)
    loop = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    embed = lambda q: np.stack([q[:, 0], q[:, 1], splitter_height(q[:, 0], q[:, 1])], 1)
    plate(p, loop, embed, 0.020, CARBON, r=0.0045, h=0.10, corner=0.012, edge_h=0.05, angle=9, round_n=2)
    q = Part("tmp")
    # end fences: a plate along each side edge, its top falling to the front, turned out along the top
    fence = path([(-2.040, 0.084, "c"), (-1.97, 0.112), (-1.88, 0.148), (-1.795, 0.174, "c"), (-1.762, 0.150), (-1.750, 0.100, "c"), (-1.90, 0.084)], per=5)
    fin(q, fence, 1.0, 0.0055, CARBON, bend=lambda y, z: edge_x(y) - 0.0125 - 1.0 + 0.9 * np.maximum(z - 0.125, 0) ** 1.5, corner=0.010)
    stay(q)
    # what holds it to the chin: a row of bolts along its foot
    for x in (0.10, 0.27, 0.56, 0.72, 0.85):
        P = land(BASE, FRONTV, np.array([[x, float(splitter_height(np.array(x), np.array(-2.05))) + 0.030]]))[0]
        n = BASE.normal(P[None])[0] * [1, 1, 0]
        y = P[1] + unit(n)[1] * 0.018
        bolt(q, [P[0] + unit(n)[0] * 0.018, y, float(splitter_height(np.array(P[0]), np.array(y))) + 0.0100], (0, 0, 1), 0.0055, 0.0045)
    p.merge(q.both())
    return p


def stay(p):
    """One of the two rods that hold the splitter up, in line with the mouth's outer vanes: a bracket on the bumper and one on the
    splitter, each two ears on a bolted foot with a pin through them, and between them the rod with its joints and lock nuts"""
    x = STAY_X
    a0 = land(BASE, FRONTV, np.array([[x, 0.2285]]))[0]
    n0 = unit(BASE.normal(a0[None])[0] * [0, 1, 1])
    y1 = float(np.interp(x, [k[0] for k in OUTLINE], [k[1] for k in OUTLINE])) + 0.040
    b0, n1 = np.array([x, y1, float(splitter_height(np.array(x), np.array(y1))) + 0.0100]), np.array([0.0, 0.0, 1.0])
    pins = []
    for at, n, along, half in ((a0, n0, np.array([1.0, 0, 0]), (0.0175, 0.0062)), (b0, n1, np.array([0, 1.0, 0]), (0.0200, 0.0120))):
        side = np.cross(n, along)
        foot = np.array([(-half[0], -half[1]), (half[0], -half[1]), (half[0], half[1]), (-half[0], half[1])])
        plate(p, foot, lambda q, at=at, n=n, along=along, side=side: at + q[:, :1] * along + q[:, 1:] * side + n * 0.0010, 0.0032, "steel_dark", corner=0.004, r=0.0008, h=0.05, round_n=1)
        pin = at + n * 0.0165
        for s in (1, -1):
            # an ear, seen from the side of the car
            t = np.array([0.0, n[2], -n[1]])
            ear = path([(-0.0075, 0.0, "c"), (0.0075, 0.0, "c"), (0.0075, 0.0165), (0.0053, 0.0218), (0.0, 0.0240), (-0.0053, 0.0218), (-0.0075, 0.0165)], per=3, closed=True)
            plate(p, ear, lambda q, at=at, n=n, t=t, s=s: at + q[:, :1] * t + q[:, 1:] * n + [s * 0.0068, 0, 0], 0.0026, "steel_dark", h=0.05, round_n=1)
            bolt(p, pin + [s * 0.0081, 0, 0], (s, 0, 0), 0.0036, 0.0030, "alloy_bare", washer=0.0008)
        for s in (1, -1):
            bolt(p, at + along * s * half[0] * 0.70 + n * 0.0026, n, 0.0026, 0.0022, "alloy_bare", washer=0)
        pins.append(pin)
    a, b = pins
    d, long = unit(b - a), float(np.linalg.norm(b - a))
    for c, s in ((a, 1), (b, -1)):
        tube(p, [c - [0.0050, 0, 0], c + [0.0050, 0, 0]], 0.0078, "alloy_bare", segs=14)                          # the joint's eye
        tube(p, [c + d * s * k for k in (0.0060, 0.0240)], (0.0046, 0.0036), "alloy_bare", segs=10)
        tube(p, [c + d * s * k for k in (0.0215, 0.0265)], 0.0068, "steel_dark", segs=6)
    tube(p, [a + d * 0.0265, a + d * 0.034, b - d * 0.034, b - d * 0.0265], (0.0042, 0.0050, 0.0050, 0.0042), "steel_dark", segs=12)
    m = 0.5 * (a + b)
    tube(p, [m - d * 0.010, m + d * 0.010], 0.0064, "alloy_anodised", segs=6)
    assert long > 0.08


def edge_x(y):
    """The splitter's side edge at a station along the car"""
    c = path(OUTLINE + [(1.0235, -1.70, "c")], per=8)
    k = c[:, 0] > 0.5
    return np.interp(y, c[k, 1], c[k, 0])
