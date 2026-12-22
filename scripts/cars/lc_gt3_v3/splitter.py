"""The LC-GT3 v3's splitter: a carbon plate whose middle steps up over the floor's mouth, a fence on each side edge, and its stays."""
import numpy as np

from form import FRONTV, land
from panels import BASE, CARBON
from parts import fin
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
    return 0.073 + raised + roll + ends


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
    # the stays that hold it, in line with the mouth's outer vanes, each with a fork at both ends
    x = STAY_X
    a = land(BASE, FRONTV, np.array([[x, 0.240]]))[0] + [0, -0.004, 0]
    y1 = float(np.interp(x, [k[0] for k in OUTLINE], [k[1] for k in OUTLINE])) + 0.030
    b = np.array([x, y1, float(splitter_height(np.array(x), np.array(y1))) + 0.010])
    d = unit(b - a)
    tube(q, [a - d * 0.012, b], 0.0038, "steel_dark", segs=8)
    for e, s in ((a, 1), (b, -1)):
        tube(q, [e - d * s * 0.004, e + d * s * 0.016], 0.0068, "steel_dark", segs=8)
    p.merge(q.both())
    return p


def edge_x(y):
    """The splitter's side edge at a station along the car"""
    c = path(OUTLINE + [(1.0235, -1.70, "c")], per=8)
    k = c[:, 0] > 0.5
    return np.interp(y, c[k, 1], c[k, 0])
