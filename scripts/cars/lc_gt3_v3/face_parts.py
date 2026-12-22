"""Pieces the proposals for the front end share: stepped frames, open ducts, projectors and light bars."""
import numpy as np

from form import FRONTV, RIM, SIDEV, land
from panels import BASE, BLACK
from parts import across, duct, flat_loop, recess
from skin import cap, grid, tube
from smooth import path, round_corners, smax, smin, step, unit


def closed(half, corner=0.0):
    """The left half of a flat loop, from the middle line's top round to its foot, made whole"""
    P = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    return round_corners(P, corner) if corner else P


def drawn(keys, corner=0.0, per=6):
    """A closed flat loop through keys (x, z) or (x, z, "c")"""
    P = path(keys, per=per, closed=True)
    return round_corners(P, corner) if corner else P


def front(flat):
    """Flat (x, z) points on the body, seen from the front"""
    return land(BASE, FRONTV, np.asarray(flat, float))


def frame(p, at, runs):
    """A frame that goes in by steps: `at(d)` is the opening's loop drawn in by d, `runs` a list of (d, how far back,
    the material from the last step to here). Every step is flat across, so its edges stay crisp"""
    pts = [at(d) + [0.0, y, 0.0] for d, y, _m in runs]
    for a, b, (_d, _y, m) in zip(pts[:-1], pts[1:], runs[1:]):
        t = np.roll(a, -1, 0) - np.roll(a, 1, 0)
        n = unit(np.cross(t, b - a))
        n = n * np.where((n * (np.array([0, -1.0, 0]) - 0.6 * unit((a - a.mean(0)) * [1, 0, 1]))).sum(1, keepdims=True) < 0, -1.0, 1.0)
        grid(p, np.stack([a, b]), m, closed_v=True, N=np.stack([n, n]))
    return pts[-1]


def box_duct(p, fam, loop, depth, axis=(0, 1, 0), start=0.012, inset=0.003, corner=0.006, taper=0.12):
    duct(p, fam, loop, axis, depth, BLACK, taper=taper, start=start, inset=inset, corner=corner, back=0.98, back_material="liner_black", rows=1)


def lamp_bowl(p, loop, depth=0.070, start=0.010):
    recess(p, RIM, loop, lambda q: np.full(len(q), depth), "lc_headlight_housing", corner=0.004, start=start, inset=0.002, h=0.04)


def light_bar(p, S, r, sink):
    """A light bar along points S of the body, `sink` under the skin, on a dark carrier"""
    n = BASE.normal(S)
    tube(p, S - n * sink, r, "lc_headlight_ring", segs=8)
    tube(p, S - n * (sink + 1.6 * np.max(r)), np.asarray(r) * 1.7, "steel_dark", segs=8)


def along_lamp(loop, a, b, share, n=14):
    """Points along a lamp's opening, from a to b of its length, at `share` of its height"""
    q = flat_loop(RIM, loop)
    s = q[:, 0].min() + np.linspace(a, b, n) * np.ptp(q[:, 0])
    ends = [across(q, 0, k) for k in s]
    return land(BASE, RIM, np.stack([s, [lo + share * (hi - lo) for lo, hi in ends]], 1))


def projector(p, c, r, sink=0.030, aim=(0.10, -1.0, -0.03)):
    """A projector: a dark barrel with a bright lens set in it"""
    d = unit(np.asarray(aim, float))
    c = np.asarray(c, float) - d * sink
    th = np.linspace(0, 2 * np.pi, 20, endpoint=False)
    u = unit(np.cross(d, [0, 0, 1.0]))
    v = np.cross(u, d)
    o = np.cos(th)[:, None] * u + np.sin(th)[:, None] * v
    ring = lambda rr, k: c + o * rr + d * k
    G = [ring(r * 1.30, -0.030), ring(r * 1.30, 0.0), ring(r * 1.14, 0.0), ring(r * 1.02, -0.006)]
    for a, b, out in ((G[0], G[1], o), (G[1], G[2], d), (G[2], G[3], d - o)):
        grid(p, np.stack([a, b]), "steel_dark", closed_v=True, out=out)
    cap(p, G[3], "lc_headlight_ring", d)


class Hollow:
    """The lower part of the nose cut in: under a level edge at `ledge`, and beside the middle where `snout` (half its
    width at the ledge, and how much it gains per metre down) is given. `deep` is reached `steep` = (sideways, down)
    metres past the edges, which meet in a mitred corner. It runs out ahead of the wheel opening"""

    def __init__(self, ledge, deep, steep, snout=None):
        self.ledge, self.deep, self.steep, self.snout = ledge, deep, steep, snout

    def uv(self, x, z):
        v = (self.ledge - z) / self.steep[1]
        if self.snout is None:
            return np.full_like(v, 9.0), v
        return (np.abs(x) - self.snout[0] - self.snout[1] * (self.ledge - z)) / self.steep[0], v

    def share(self, x, z):
        u, v = self.uv(x, z)
        t = smin(u, v, 0.16)
        return smin(smax(t, np.zeros_like(t), 0.14), np.ones_like(t), 0.22)

    def nose(self, z, x):
        return self.deep * self.share(x, z)

    def side(self, y, z):
        return self.deep * self.share(np.full_like(z, 0.95), z) * step(y, -1.77, -2.01)

    def guide(self, foot, at=(-0.22, -0.05, 0.05, 0.20, 0.5, 0.80, 0.95, 1.06, 1.25)):
        """Rows along both edges, from the paint's foot up and round to the side, and the region they look after"""
        end = float(RIM.flat(land(BASE, SIDEV, np.array([[-1.78, self.ledge]])))[0, 0])
        rows = []
        for c in at:
            z = self.ledge - c * self.steep[1]
            s = np.linspace(-end, end, 90)
            P = land(BASE, RIM, np.stack([s, np.full(90, z - RIM.Z0)], 1))
            u = self.uv(P[:, 0], P[:, 2])[0]
            for side in (P[:, 0] > 0, P[:, 0] <= 0) if self.snout else (np.ones(90, bool),):
                rows.append(P[side & (u > c + 0.12)])
            if self.snout:
                zz = np.linspace(foot, self.ledge - (c + 0.12) * self.steep[1], 9)
                x = self.snout[0] + self.snout[1] * (self.ledge - zz) + c * self.steep[0]
                rows += [front(np.stack([k * x, zz], 1)) for k in (1, -1)]

        def mask(P):
            u, v = self.uv(P[:, 0], P[:, 2])
            near = lambda a: (a > at[0] - 0.12) & (a < at[-1] + 0.12)
            return (P[:, 1] < -1.78) & ((near(v) & (u > at[0] - 0.12)) | (near(u) & (v > at[0] - 0.12)))
        return [r for r in rows if len(r) > 1], mask
