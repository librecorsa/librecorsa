"""
The LC-GT3 v3's rear wing: one plane on two swan necks, which stand on machined brackets on a carbon plate let into the deck, and end
plates with the plane's angle set at their screws.
"""
import math

import numpy as np

from form import TOPV, land
from milled import screw, slab
from panels import BASE, CARBON, GAP, PAINT
from parts import bolt, drawn, fin
from skin import Part, cap, cut, densify, grid, panel, plate
from smooth import round_corners, step, unit


NECK_X, FOOT_Y = 0.405, 1.806                 # where the necks stand on the deck
PLATE = (0.098, 0.168)                        # the carbon plate under each bracket: across and along the car


def plate_loop():
    x, y = PLATE[0] / 2, PLATE[1] / 2
    return round_corners(densify(np.array([(NECK_X - x, FOOT_Y - y), (NECK_X + x, FOOT_Y - y), (NECK_X + x, FOOT_Y + y), (NECK_X - x, FOOT_Y + y)]), 0.02), 0.016, n=8)


def holes(L):
    e = land(BASE, TOPV, plate_loop())
    return {"deck": ([e, e * [-1, 1, 1]], [(GAP, 0.0022, 0.010)] * 2)}


def build(P, L):
    P["wing_plane"] = wing()
    P["wing_top"], P["wing_under"] = skins()


HALF, CHORD = 0.925, 0.305
LE_Y, LE_Z = 2.030, 1.110
UNDER_FROM = 0.128                            # how far from the nose, round the section, the livery's piece of the underside begins


def aerofoil(n=20, camber=0.085, thick=0.115, tail=0.010):
    """An upside-down cambered section, chord 1, from the trailing edge over the top (the pressure side) to the nose and
    back underneath: (along, up)"""
    b = np.linspace(0, math.pi, n)
    x = 0.5 * (1 - np.cos(b))
    t = thick / 0.2 * (0.2969 * np.sqrt(x) - 0.1260 * x - 0.3516 * x ** 2 + 0.2843 * x ** 3 - 0.1036 * x ** 4) + tail / 2 * x
    m = 0.42
    yc = np.where(x < m, camber / m ** 2 * (2 * m * x - x * x), camber / (1 - m) ** 2 * (1 - 2 * m + 2 * m * x - x * x))
    dy = np.where(x < m, 2 * camber / m ** 2 * (m - x), 2 * camber / (1 - m) ** 2 * (m - x))
    th = np.arctan(dy)
    up = np.stack([x - t * np.sin(th), yc + t * np.cos(th)], 1)
    lo = np.stack([x + t * np.sin(th), yc - t * np.cos(th)], 1)
    up[:, 1], lo[:, 1] = -up[:, 1], -lo[:, 1]
    top, under = lo, up             # turned over: the hollow side is on top
    return top[::-1], under


def section(x):
    """Where the wing's section sits at a sideways position: its nose (y, z), chord and incidence"""
    outer = step(np.abs(x) / HALF, 0.50, 0.90)
    return LE_Y + 0.006 * outer, LE_Z - 0.005 * outer, CHORD - 0.009 * outer, math.radians(9.0 - 1.5 * outer)


def place(x, S):
    y0, z0, c, inc = section(x)
    u, v = S[:, 0] * c, S[:, 1] * c
    return np.stack([np.full(len(S), x), y0 + u * math.cos(inc) - v * math.sin(inc), z0 + u * math.sin(inc) + v * math.cos(inc)], 1)


def wing_top(x, share):
    """A point on the wing's upper side at a share of the chord"""
    top, _under = aerofoil()
    P = place(x, top[::-1])
    s = np.interp(share, top[::-1][:, 0], np.arange(len(top)))
    return np.array([np.interp(s, np.arange(len(P)), P[:, i]) for i in range(3)])


def across():
    """The places across the car where the plane's section is drawn"""
    xs = np.concatenate([[0, 0.24], np.linspace(0.44, 0.84, 7), [HALF]])
    return np.concatenate([-xs[:0:-1], xs])


def skins():
    """The plane itself, for the livery to paint, in two sheets that meet at its nose and at its trailing edge: what shows from above and from ahead, with the
    front of the gurney, and what shows from behind and from below, with the gurney's rear face. Each brings its own flat shape along, as the
    plane is the same all the way across: x, and the way round its section from the nose"""
    top, under = aerofoil()
    top, xs = top[::-1], across()
    A = np.stack([place(x, top[-1:])[0] for x in xs[1:-1]])

    def gurney(q):
        t = np.clip(q[:, 0], A[0, 0], A[-1, 0])
        return np.stack([q[:, 0], np.interp(t, A[:, 0], A[:, 1]) + 0.0012 + 0.12 * q[:, 1], np.interp(t, A[:, 0], A[:, 2]) + q[:, 1]], 1)
    # the gurney standing on its trailing edge
    g = Part("gurney")
    plate(g, [(-HALF + 0.004, -0.006), (HALF - 0.004, -0.006), (HALF - 0.004, 0.0205), (-HALF + 0.004, 0.0205)], gurney, 0.0030, PAINT, h=0.14, edge_h=0.14, angle=9, round_n=1)
    height = lambda V: V[:, 2] - np.interp(V[:, 0], A[:, 0], A[:, 2])
    out = []
    for name, S, up in (("rear_wing_top", top, 1), ("rear_wing_under", under, -1)):
        q = Part(name)
        grid(q, np.stack([place(x, S) for x in xs]), PAINT, out=(0, 0, up))
        way = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(S, axis=0), axis=1))] * CHORD
        flat = [np.stack([q.V[0][:, 0], np.tile(way, len(xs))], 1)]
        for i in (0,) if up > 0 else (1, 2):                                    # (the gurney's front; its rear face and its rounded edges)
            V = g.V[i]
            q.add(V, g.N[i], g.T[i] - sum(len(v) for v in g.V[:i]), PAINT)
            round_ = np.maximum(gurney(np.stack([V[:, 0], height(V)], 1))[:, 1] + 0.0015 - V[:, 1], 0) if i == 2 else 0.0
            flat.append(np.stack([V[:, 0], way[-1] + (np.maximum(height(V), 0) if up > 0 else height(V) + 0.0075) + round_], 1))
        q = q.joined(np.concatenate(flat))
        if up < 0:
            # The underside's front part turns away from who looks from behind: it only takes on the colour of the rest
            (V, N, T), (W, M, S) = cut(np.hstack([q.V[0], q.flat[0]]), q.N[0], q.T[0], q.flat[0][:, 1] - UNDER_FROM)
            q = Part(name)
            q.add(V[:, :3], N, T, PAINT)
            q.add(W[:, :3], M, S, PAINT)
            q.flat[0] = V[:, 3:]
        out.append(q)
    return out


def wing():
    p = Part("rear_wing")
    top, under = aerofoil()
    grid(p, np.stack([np.stack([place(x, k)[0] for x in across()]) for k in (top[:1], under[-1:])]), CARBON, out=(0, 1, 0))         # its trailing edge, behind the gurney
    q = Part("tmp")
    end_plate(q)
    neck(q)
    p.merge(q.both())
    return p


PLATE_X = HALF + 0.0042


def end_plate(p):
    """An upright carbon plate, its outer face painted with the livery: its nose raked, a notch cut out of its rear edge under the plane, and its foot bent outwards. Four flush
    screws hold the plane; where the rear one goes through the adjuster's row of holes, it sets the plane's angle"""
    outline = drawn([(1.992, 1.092, "c"), (2.032, 1.186, "c"), (2.352, 1.219, "c"), (2.352, 1.122, "c"), (2.304, 1.090, "c"), (2.304, 1.020, "c"), (2.326, 0.996, "c"), (2.316, 0.957, "c"), (2.136, 0.957, "c"), (2.060, 1.036, "c")],
                    lambda c: 0.026 if 2.29 < c[0] < 2.31 else 0.013)
    fin(p, outline, PLATE_X, 0.0072, CARBON, corner=0, h=0.05, bend=lambda y, z: 0.030 * np.clip((1.030 - z) / 0.072, 0, 1) ** 2, edge_h=0.030, face=PAINT)
    out = PLATE_X + 0.0036
    at = lambda s, d=0.0: place(HALF, np.array([[s, -0.052 + d]]))[0] * [0, 1, 1] + [out, 0, 0]
    pivot = at(0.20)
    for c in (pivot, at(0.46)):
        p.merge(screw(r=0.0052, height=0.0012, material="alloy_bare", segs=14).moved(np.eye(3), c))
    # the adjuster: a milled plate with an arc of holes about the front screw, one of them in use
    r, e = 0.170, unit(at(0.76) - pivot)
    a0 = math.atan2(e[2], e[1])
    on = lambda rr, a: np.stack([rr * np.cos(a0 + a), rr * np.sin(a0 + a)], -1) + pivot[1:]
    w = np.radians(11.0)
    k = np.linspace(-w, w, 9)
    loop = np.concatenate([on(r + 0.0095, k), on(r - 0.0095, k[::-1])])
    q = Part("adjuster")
    slab(q, [round_corners(loop * [-1, 1], 0.005, n=3)], 0.0, 0.0022, "alloy_bare", bevel=0.0005, back=False)
    TURN = np.array([[0.0, 1, 0], [-1, 0, 0], [0, 0, 1]])                   # its face (y) to the left, its x forwards
    p.merge(q.moved(TURN, (out - 0.0002, 0, 0)))
    for i, a in enumerate(np.radians((-8.0, -4.0, 0.0, 4.0, 8.0))):
        c = np.array([out + 0.0020, *on(r, a)])
        if i == 2:
            p.merge(screw(r=0.0048, height=0.0014, material="steel_dark", segs=14).moved(np.eye(3), c))
        else:
            t = np.linspace(0, 2 * np.pi, 12, endpoint=False)
            cap(p, c + [0.0002, 0, 0] + 0.0031 * np.stack([0 * t, np.cos(t), np.sin(t)], 1), "liner_black", (1, 0, 0))


def neck(p):
    """A swan neck: a raked blade up from the deck, a tight knuckle ahead of the plane's nose, and an arm along its upper
    side, so the air under it stays clean. It stands in a fork milled from solid, bolted through a carbon plate that is let into the deck"""
    on = np.array([wing_top(NECK_X, s)[1:] for s in np.linspace(0.18, 0.88, 7)]) - [0, 0.003]
    c = land(BASE, TOPV, np.array([[NECK_X, FOOT_Y]]))[0]
    n = BASE.normal(c[None])[0] * [0, 1, 1]
    n = unit(n)
    aft = np.array([0.0, n[2], -n[1]])
    foot = lambda y: float(c[2] + (y - c[1]) * aft[2] / aft[1])
    y0, y1 = FOOT_Y - 0.040, FOOT_Y + 0.040                                # the blade's front and rear edge at the deck
    top = np.array([(on[-1][0] + 0.004, on[-1][1] + 0.009), (2.150, 1.180), (1.990, 1.180)])
    loop = np.concatenate([[(y1, foot(y1) + 0.013), (y1 + 0.012, foot(y1) + 0.050), (1.948, 1.088), (1.974, 1.126), (2.022, 1.141)], on, top, [(1.935, 1.148), (y0 + 0.004, foot(y0) + 0.045), (y0, foot(y0) + 0.013)]])
    fin(p, loop, NECK_X, 0.0090, CARBON, corner=lambda k: 0.030 if k[1] > 1.07 and k[0] < 2.03 else 0.004, h=0.3)
    # the plate in the deck, a little under the paint
    e = land(BASE, TOPV, plate_loop())
    panel(p, BASE, TOPV, [e], CARBON, corner=0, sink=0.0022, edges=[(GAP, 0.0012, 0.008)], h=0.06)
    # the fork: a base and two cheeks, each with a window
    M = np.stack([[1.0, 0, 0], n, -aft], 1)                                 # (across, up, forwards)
    q = Part("fork")
    b = drawn([(-0.0290, -0.0610, "c"), (0.0290, -0.0610, "c"), (0.0290, 0.0610, "c"), (-0.0290, 0.0610, "c")], 0.009)
    slab(q, [b], -0.0030, 0.0065, "alloy_bare", bevel=0.0012, back=False)
    p.merge(q.moved(M, c))
    S = np.stack([-aft, [1.0, 0, 0], n], 1)                                 # (forwards, across, up)
    cheek = lambda s: drawn([(s * a, *k) for a, *k in ((-0.0500, 0.0040, "c"), (0.0500, 0.0040, "c"), (0.0440, 0.0230), (0.0300, 0.0430, "c"), (-0.0380, 0.0430, "c"), (-0.0480, 0.0230))], 0.008, per=3)
    window = lambda s: drawn([(s * a, *k) for a, *k in ((-0.0170, 0.0130, "c"), (0.0170, 0.0130, "c"), (0.0100, 0.0260, "c"), (-0.0130, 0.0260, "c"))], 0.004, per=2)
    for s in (1, -1):
        q = Part("cheek")
        slab(q, [cheek(s), window(s)], -0.0028, 0.0028, "alloy_bare", bevel=0.0010, back=False)            # (its inner face lies on the blade)
        p.merge(q.moved(S @ np.diag([s, s, 1.0]), c + [s * 0.0076, 0, 0]))
        for k in (-0.0290, 0.0270):                                         # the bolts through fork and neck
            at = c - aft * k + n * (0.0265 if k > 0 else 0.0300)
            bolt(p, at + [s * 0.0104, 0, 0], (s, 0, 0), r=0.0040, high=0.0034, material="steel_dark", washer=0.0010, segs=6)
        for k in (-0.0500, 0.0, 0.0500):                                    # the bolts through the base and the deck
            bolt(p, c - aft * k + n * 0.0063 + [s * 0.0205, 0, 0], n, r=0.0038, high=0.0030, material="steel_dark", washer=0.0010, segs=6)
        for k in (-0.0720, 0.0720):                                         # and the flush screws round the plate
            f = land(BASE, TOPV, np.array([[NECK_X + s * 0.0360, FOOT_Y - k]]))[0]
            m = BASE.normal(f[None])[0]
            u = unit(np.cross(m, [1.0, 0, 0]))
            p.merge(screw(r=0.0044, height=0.0008, material="alloy_bare", segs=12).moved(np.stack([m, u, np.cross(m, u)], 1), f - m * 0.0023))
    # what holds the plane: three screws along the arm
    for y_ in (2.070, 2.140, 2.210):
        z_ = 0.5 * (np.interp(y_, on[:, 0], on[:, 1]) + np.interp(y_, top[::-1, 0], top[::-1, 1]))
        for s in (1, -1):
            p.merge(screw(r=0.0044, height=0.0016, material="steel_dark", segs=12).moved(np.diag([s, s, 1.0]), (NECK_X + s * 0.0044, y_, z_)))
