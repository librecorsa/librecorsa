"""What the engine bay is put together from: the cabin's building blocks (blocks.py) in the bay's own sheet, hoses with their ends, and tubes."""
import math
from functools import partial

import numpy as np

import bay_print as B
import blocks as K
from blocks import bent, loft
from form import TOPV, land
from panels import BASE
from skin import Part, tube
from smooth import curve, unit

SHEET, CARBON = B.SHEET, "carbon_fibre"
TUBE = 0.0190                          # the radius of the bay's frame tubes
box, brick, tape, spin, stud, pipe, patch = (partial(f, material=SHEET) for f in (K.box, K.brick, K.tape, K.spin, K.stud, K.pipe, K.patch))


def under(x, y, d):
    """Points d under the body at (x, y), seen from above"""
    x, y = np.broadcast_arrays(np.asarray(x, float), np.asarray(y, float))
    P = land(BASE, TOPV, np.stack([x.ravel(), y.ravel()], 1))
    return (P - BASE.normal(P) * d).reshape(*x.shape, 3)


def axle(d, side=(1.0, 0.0, 0.0)):
    """The axes of a part whose axle (its y) runs along d"""
    y = unit(np.asarray(d, float))
    x = np.asarray(side, float) - y * (y @ np.asarray(side, float))
    if np.linalg.norm(x) < 0.2:
        x = np.array([0.0, 1.0, 0.0]) - y * y[1]
    x = unit(x)
    return np.stack([x, y, np.cross(x, y)], 1)


def sheet(p, G, strip, across=1.0, out=None, turned=False, N=None):
    """A sheet through a grid of points G[i, j] in one of the bay's strips, which runs along j; every step of i is `across` strips wide. `turned`: along i"""
    from skin import grid
    G = np.asarray(G, float)
    if turned:
        G = G.transpose(1, 0, 2)
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(G.mean(0), axis=0), axis=1))]
    for i in range(len(G) - 1):                       # (row by row: a strip has a foot and a head, so it can't run on into the next)
        A = G[i:i + 2]
        p.U[len(p.V)] = np.concatenate([B.strip(strip, far + 0.137 * i, k) for k in (0.0, across)])
        n = None if N is None else np.asarray(N)[i:i + 2]
        grid(p, A, SHEET, out=out, N=n)
    return p


def lined(p, q, material, thick):
    """The inside of a skin q (a Part of one material), `thick` in from it"""
    for V, N, T, first in zip(q.V, q.N, q.T, np.cumsum([0] + [len(v) for v in q.V])):
        p.add(V - N * thick, -N, (T - first)[:, ::-1], material)
    return p


def bar(p, points, r=TUBE, colour="tube", bend=0.07, segs=12, caps=True):
    """A frame tube"""
    q = Part("bar")
    tube(q, bent(points, bend) if len(points) > 2 else np.asarray(points, float), r, SHEET, segs=segs, caps=caps)
    return p.merge(K.coloured(q, 0, colour))


def rod(p, points, r, colour, segs=8, per=4):
    q = Part("rod")
    tube(q, curve(points, per) if len(points) > 2 else np.asarray(points, float), r, SHEET, segs=segs)
    return p.merge(K.coloured(q, 0, colour))


def clamp(p, at, d, r):
    """A worm-drive clamp round a hose of radius r: a band and its screw's housing"""
    M = axle(d)
    spin(p, [(-0.0045, r + 0.0016), (0.0045, r + 0.0016)], M, at, segs=10, colour="alloy", crisp=20)
    return brick(p, np.asarray(at) + M @ [0, 0, r + 0.0045], (0.012, 0.0085, 0.008), M=M, colour="steel")


def fitting(p, at, d, r, colours=("blue", "red")):
    """The end of a braided hose at `at`, its socket along d and the nut beyond it"""
    M = axle(d)
    spin(p, [(-0.004, r * 1.05), (-0.002, r * 1.28), (0.014, r * 1.28), (0.016, r * 1.0)], M, at, segs=8, colour=colours[1], crisp=40)
    return spin(p, [(0.016, r * 1.0), (0.016, r * 1.50), (0.027, r * 1.50), (0.027, r * 0.8)], M, at, segs=6, colour=colours[0], crisp=40)


def line(p, points, r, strip="steel", ends=("blue", "red"), segs=6, per=3, clips=()):
    """A hose along points, with a fitting on each end (`ends`: their two colours, or None); `clips`: how far along it is held by one"""
    P = curve(points, per)
    pipe(p, P, r, strip, segs)
    if ends:
        fitting(p, P[0], P[0] - P[1], r, ends)
        fitting(p, P[-1], P[-1] - P[-2], r, ends)
    for k in clips:
        i = int(k * (len(P) - 2))
        brick(p, P[i], (2.9 * r, 0.010, 2.9 * r), M=axle(P[i + 1] - P[i]), colour="black")
    return P


def coolant(p, points, r=0.0190, rubber=0.075, per=5):
    """An alloy coolant pipe with a short length of blue silicone hose and two clamps at each end"""
    P = curve(points, per)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    at = lambda t: np.stack([np.interp(t, s, P[:, i]) for i in range(3)], -1)
    rod(p, at(np.linspace(0.5 * rubber, s[-1] - 0.5 * rubber, max(4, int(s[-1] / 0.042)))), r - 0.0022, "alloy", segs=10, per=1)
    for a, b in ((0, rubber), (s[-1] - rubber, s[-1])):
        q = at(np.linspace(a, b, 4))
        pipe(p, q, r, "silicone", 10)
        for k in (0.18, 0.82):
            t = a + (b - a) * k
            clamp(p, at(t), at(t + 0.004) - at(t - 0.004), r)
    return P


def ring_box(w, h, r, n=3):
    """A rounded rectangle about (0, 0) as (4 n) points, the same number for every size"""
    out = []
    r = min(r, 0.49 * w, 0.49 * h)
    for k, (sx, sy) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
        a = np.radians(90 * k + np.linspace(0, 90, n))
        out.append(np.stack([sx * (w / 2 - r) + r * np.cos(a), sy * (h / 2 - r) + r * np.sin(a)], 1))
    return np.concatenate(out)


__all__ = ["B", "CARBON", "K", "Part", "SHEET", "TUBE", "axle", "bar", "bent", "box", "brick", "clamp", "coolant", "curve", "fitting", "line", "lined", "loft", "math", "patch", "pipe", "ring_box", "rod", "sheet", "spin", "stud",
           "tape", "under"]
