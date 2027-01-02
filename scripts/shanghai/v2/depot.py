"""The metro depot west of the outer highway: the tracks where the map has them, their sleepers and rails, parked trains, the pale wall round it, the tunnel's mouth, two small houses. Called by buildings.py.
Lines in true metres from depot.json (OpenStreetMap); trains of a plain silver kind with a dark red band, no names or signs."""

import json
from pathlib import Path
import numpy as np
from raceweek import Obj, cell

J = json.loads((Path(__file__).resolve().parent / "depot.json").read_text())
_len = lambda P: np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]


def at(P, u):
    l = _len(P)
    return np.stack([np.interp(u, l, P[:, k]) for k in (0, 1)], -1)


def tex_bed(png, Image, n=128):
    """1.4 m of track, 2.8 m wide: two concrete sleepers in the ballast, the rails' dark feet"""
    r = np.random.default_rng(5)
    a = np.array([118, 110, 101.0]) + r.normal(0, 17, (n, n, 1)) + r.normal(0, 4, (n, n, 3))
    y, x = np.mgrid[0:n, 0:n] / n
    s = (np.abs((y * 2) % 1 - 0.5) < 0.19) & (np.abs(x - 0.5) < 0.43)
    a = np.where(s[..., None], np.array([158, 154, 146.0]) + r.normal(0, 6, (n, n, 1)), a)
    f = np.abs(np.abs(x - 0.5) - 0.256) < 0.03
    a = np.where(f[..., None], a * 0.55, a)
    return png(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)))


def track(B, m, P):
    l = _len(P)
    u = np.linspace(0, l[-1], max(2, int(l[-1] / 9) + 1))
    Q = at(P, u)
    t = np.gradient(Q, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    n = np.c_[-t[:, 1], t[:, 0]]
    g = np.array([B.ground(*q) for q in B.local(Q)])

    def strip(key, o0, o1, z0, z1, uv):
        a, b = B.local(Q + n * o0), B.local(Q + n * o1)
        V = np.r_[np.c_[a, g + z0], np.c_[b, g + z1]]
        k = len(Q)
        i = np.arange(k - 1)
        F = np.r_[np.c_[i, i + 1, i + k], np.c_[i + 1, i + k + 1, i + k]]
        N = np.cross(V[F[0, 1]] - V[F[0, 0]], V[F[0, 2]] - V[F[0, 0]])
        up = (
            np.array([0, 0, 1.0])
            if o0 != o1
            else np.array([*(B.local(Q[:1] + n[:1] * (o0 + np.sign(o0 - uv)))[0] - B.local(Q[:1] + n[:1] * o0)[0]), 0.0])
        )
        if N @ up < 0:
            F = F[:, ::-1]
        U = (
            np.r_[np.c_[np.zeros(k), u / 1.4], np.c_[np.ones(k), u / 1.4]]
            if key == "brbed"
            else np.tile(cell("steel" if z0 == z1 else "wood"), (2 * k, 1))
        )
        m.add(key, V, np.tile(up / np.linalg.norm(up), (2 * k, 1)), U, F)

    strip("brbed", -1.4, 1.4, 0.07, 0.07, 0)
    for c in (-0.7175, 0.7175):
        strip("brw", c - 0.035, c + 0.035, 0.23, 0.23, c)
        strip("brw", c - 0.035, c - 0.035, 0.07, 0.23, c)
        strip("brw", c + 0.035, c + 0.035, 0.07, 0.23, c)


SEC = [(-1.5, 0.98), (-1.5, 3.10), (-1.12, 3.72), (1.12, 3.72), (1.5, 3.10), (1.5, 0.98)]


def car(o, end=0):
    """one coach, 22.1 m; end = +1 / -1: a cab at that end"""
    L_ = 11.05
    c = (0, 0, 2.3)
    for (a, z0), (b, z1) in zip(SEC, SEC[1:] + SEC[:1]):
        o.face("dark" if z0 == z1 == 0.98 else "silver", [(-L_, a, z0), (L_, a, z0), (L_, b, z1), (-L_, b, z1)], c)
    for s in (-1, 1):
        o.face("silver" if end != s else "offwhite", [(s * L_, a, z) for a, z in SEC], c)
        if end == s:
            o.face("glass", [(s * (L_ + 0.02), a, z) for a, z in ((-1.2, 2.0), (1.2, 2.0), (1.05, 3.2), (-1.05, 3.2))], c)
            o.box("maroon", *sorted((s * L_, s * (L_ + 0.05))), -1.4, 1.4, 1.30, 1.62)
            [o.box("lamp", *sorted((s * L_, s * (L_ + 0.07))), y - 0.16, y + 0.16, 1.70, 1.84) for y in (-1.1, 1.1)]
        y = s * 1.512
        q = lambda col, a, b, z0, z1, e=0.0: o.face(
            col, [(a, y + s * e, z0), (b, y + s * e, z0), (b, y + s * e, z1), (a, y + s * e, z1)], c
        )
        q("maroon", -L_, L_, 1.28, 1.60)
        D = [-8.6, -4.3, 0, 4.3, 8.6]
        for d in D:
            q("steel", d - 0.70, d + 0.70, 1.02, 3.02, 0.012)
            q("glass", d - 0.55, d - 0.08, 1.85, 2.80, 0.024)
            q("glass", d + 0.08, d + 0.55, 1.85, 2.80, 0.024)
        for a, b in zip(D, D[1:]):
            q("glass", a + 0.95, b - 0.95, 1.85, 2.75, 0.012)
    for x in (-7.8, 7.8):
        o.box("dark", x - 1.6, x + 1.6, -1.2, 1.2, 0.25, 0.98, bottom=True)
    o.box("dark", -4.6, 4.6, -1.25, 1.25, 0.45, 0.98, bottom=True)
    [o.box("offwhite", x - 1.7, x + 1.7, -0.85, 0.85, 3.72, 3.98) for x in (-5.0, 5.0)]


def train(B, m, P, u0, n):
    for i in range(n):
        a, b = at(P, np.array([u0 + i * 22.9, u0 + i * 22.9 + 15.6]))
        car(Obj(B, m, (a + b) / 2, np.degrees(np.arctan2(*(b - a)[::-1])), 0.23 - 0.25), -1 if i == 0 else 1 if i == n - 1 else 0)


def wall(B, m, P, h=2.5, step=6.0):
    l = _len(P)
    Q = at(P, np.linspace(0, l[-1], max(2, int(l[-1] / step) + 1)))
    for a, b in zip(Q, Q[1:]):
        o = Obj(B, m, a, np.degrees(np.arctan2(*(b - a)[::-1])))
        w = np.linalg.norm(b - a)
        o.box("cream", 0, w, -0.09, 0.09, -0.6, h)
        o.box("grey", -0.17, 0.17, -0.17, 0.17, -0.6, h + 0.12)
        o.box("grey", 0, w, -0.13, 0.13, h, h + 0.07)


def house(o, l, w, h, col="cream"):
    x, y = l / 2, w / 2
    o.box(col, -x, x, -y, y, -0.4, h, top="grey")
    o.box("offwhite", -x - 0.25, x + 0.25, -y - 0.25, y + 0.25, h, h + 0.3, bottom=True)
    for s in (-1, 1):
        for a in np.arange(-x + 1.6, x - 1, 3.1):
            o.box("glass", a - 0.7, a + 0.7, *sorted((s * y, s * (y + 0.03))), 1.0, 2.5)
    o.box("dark", *sorted((x, x + 0.04)), -0.6, 0.6, 0, 2.2)
    o.box("steel", -1.2, 0.6, -0.9, 0.9, h + 0.3, h + 1.2)


def build(B, m):
    T = [np.array(p, float) for p in J["tracks"]]
    for p in T:
        track(B, m, p)
    for i, u, n in J["trains"]:
        train(B, m, T[i], u, n)
    for p in J["wall"]:
        wall(B, m, np.array(p, float))
    for p, d in J["stops"]:
        o = Obj(B, m, p, d)
        o.box("red", -0.2, 0.2, -1.3, 1.3, 0.7, 1.15)
        [o.box("dark", -0.15, 1.2, s * 0.72 - 0.1, s * 0.72 + 0.1, 0.2, 0.7) for s in (-1, 1)]
    # where the two tracks go down to the line under the ground: a concrete mouth, its roof falling away behind it
    c, d = J["mouth"]
    o = Obj(B, m, c, d)
    c_ = (17.0, 0, 1.5)
    for y0, y1 in ((-6.6, -6.0), (6.0, 6.6), (-0.3, 0.3)):
        o.side(
            "grey",
            [(-3.0, -0.5), (30.0, -0.5), (30.0, 0.35), (0.0, 5.6), (-3.0, 5.6)]
            if abs(y0) > 1
            else [(0, -0.5), (6, -0.5), (6, 4.6), (0, 4.9)],
            y0,
            y1,
        )
    o.face("offwhite", [(-0.2, -6.6, 5.6), (30.0, -6.6, 0.35), (30.0, 6.6, 0.35), (-0.2, 6.6, 5.6)], (10, 0, -9))
    o.box("offwhite", -0.5, 0.1, -6.8, 6.8, 4.9, 5.9, bottom=True)
    o.face("black", [(5.0, -6.0, -0.3), (5.0, 6.0, -0.3), (5.0, 6.0, 5.0), (5.0, -6.0, 5.0)], (20, 0, 2))
    o.face("dark", [(0, -6, 4.95), (5, -6, 4.6), (5, 6, 4.6), (0, 6, 4.95)], (2, 0, 99))
    for c, d, l, w, h in J["houses"]:
        house(Obj(B, m, c, d), l, w, h)
