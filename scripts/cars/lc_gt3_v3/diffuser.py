"""
The LC-GT3 v3's diffuser: a tunnel whose roof climbs from just ahead of the rear axle's line, with three strakes a side, no two alike,
and side walls that keep the tyres' wake out and end in a foot. Behind each tyre the car is open and the wheel arch empties there.
"""
import numpy as np

from panels import CARBON
from parts import fin
from skin import Part, plate
from smooth import path, polyline_resample, step
from tail import SPLIT, ramp

Y0, Y1 = 1.270, 2.186
FLOOR = 0.0735                      # the strakes' and walls' lower edges: just over the floor's plane
# each strake: its x at the front and at the rear, where it starts, where its foot leaves the floor's plane, the rear edge's foot (y, z)
# and its top y
STRAKES = (((0.121, 0.134), 1.560, 1.790, (2.098, 0.212), 2.128), ((0.312, 0.358), 1.430, 1.930, (2.150, 0.128), 2.166), ((0.498, 0.585), 1.360, 1.850, (2.040, 0.168), 2.082))


def build(P, L):
    p = P["diffuser"] = Part("diffuser")
    y = np.linspace(Y0, 2.168, 16)
    rear = path([(float(SPLIT(2.168)), 2.168), (0.45, 2.181), (0.0, Y1)], per=5)
    half = np.concatenate([[(0.0, Y0)], np.stack([SPLIT(y), y], 1), rear[1:]])
    loop = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    plate(p, loop, lambda q: np.stack([q[:, 0], q[:, 1], ramp(q[:, 1]) + 0.004], 1), 0.006, CARBON, h=0.16, edge_h=0.09, corner=0.004, angle=7, round_n=2)
    # the lip on the roof's trailing edge
    R = polyline_resample(np.concatenate([rear, rear[::-1][1:] * [-1, 1]]), n=25)
    R = R[::-1]

    def on_edge(q):
        yy = np.interp(q[:, 0], R[:, 0], R[:, 1])
        return np.stack([q[:, 0], yy - 0.0030 + 0.22 * q[:, 1], ramp(yy - 0.0030) + 0.004 + q[:, 1]], 1)
    w = float(rear[0, 0]) - 0.004
    plate(p, [(-w, 0), (w, 0), (w - 0.004, 0.0125), (-w + 0.004, 0.0125)], on_edge, 0.0032, CARBON, h=0.14, edge_h=0.08, angle=9, round_n=2)
    q = Part("tmp")
    for k in STRAKES:
        strake(q, *k)
    side_wall(q)
    p.merge(q.both())


def strake(q, xs, front, leaves, foot, top_y):
    """A thin upright blade that turns out with the flow: a rounded nose, its foot on the floor's plane until it `leaves` it, and a rear
    edge cut straight"""
    top = np.linspace(front + 0.030, top_y, 9)
    under = path([(foot[0], foot[1], "c"), (0.55 * foot[0] + 0.45 * leaves, FLOOR + 0.26 * (foot[1] - FLOOR)), (leaves, FLOOR), (leaves - 0.06, FLOOR, "c"), (front + 0.060, FLOOR, "c"),
                  (front + 0.012, FLOOR + 0.2 * (ramp(front) - FLOOR) + 0.002), (front + 0.030, float(ramp(front + 0.030)) + 0.002, "c")], per=6)
    loop = np.concatenate([np.stack([top, ramp(top) + 0.002], 1), under[:-1]])
    x0, x1 = xs
    end = max(top_y, foot[0])
    fin(q, loop, x0, 0.0036, CARBON, bend=lambda yy, zz: (x1 - x0) * (np.maximum(yy - front, 0) / (end - front)) ** 1.6, corner=lambda c: 0.012 if abs(c[0] - foot[0]) < 0.004 and c[1] < foot[1] + 0.01 else 0.002, h=0.16)


def side_wall(q):
    """From the floor's plane up to the roof, its rear edge cut back towards the ground, and along its foot a flange turned out that grows from
    behind the tyre and curls up with the edge"""
    edge = path([(Y0 + 0.05, FLOOR, "c"), (1.900, FLOOR, "c"), (2.000, 0.088), (2.080, 0.136), (2.128, 0.214), (2.150, 0.300), (2.158, 0.372, "c")], per=5)
    along = np.linspace(2.158, Y0 + 0.03, 14)
    out = np.concatenate([edge[:-1], np.stack([along, ramp(along) + 0.010 * step(along, 1.72, 1.80)], 1)])
    wall_x = lambda y: SPLIT(y) - 0.0020
    plate(q, out, lambda f: np.stack([wall_x(f[:, 0]), f[:, 0], f[:, 1]], 1), 0.0044, CARBON, h=0.14, edge_h=0.05, corner=0.004, angle=7, round_n=1)
    # the foot
    run = polyline_resample(edge[(edge[:, 0] > 1.735)], n=40)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(run, axis=0), axis=1))]
    end = float(np.interp(2.115, run[:, 0], s))
    wide = lambda t: 0.040 * step(t, 0.0, 0.150) * (1 - 0.80 * step(t, 0.62 * end, end))

    def embed(f):
        t = np.clip(f[:, 0], 0, end)
        y, z = np.interp(t, s, run[:, 0]), np.interp(t, s, run[:, 1])
        u = f[:, 1] / 0.040
        o = wide(t) * u
        return np.stack([wall_x(y) - 0.001 + o, y, z + 0.0020 + 0.0060 * np.maximum(u, 0) ** 3], 1)
    plate(q, [(0.012, 0), (end, 0), (end, 0.040), (0.012, 0.040)], embed, 0.0040, CARBON, h=0.08, edge_h=0.050, corner=0.003, angle=10, round_n=1)
