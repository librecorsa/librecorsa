"""The LC-GT3 v3's headlights: projectors and light bars in a dark bowl behind a lens."""
import numpy as np

from form import RIM, land
from panels import BASE
from parts import across, flat_loop, recess
from skin import cap, grid, tube
from smooth import unit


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
