"""What the cabin is put together from: linings that follow the body's form from inside, bent tubes, boxes, straps, hoses."""
import math

import numpy as np

import wheel_plan as W
from form import land
from milled import cloth, slab
from skin import Part, grid, grid_normals, panel, tube
from smooth import polyline_resample, unit
from wheel_print import TWILL

# the cabin's materials (palette.py); a name with "interior" or "seat" in it is kept readable in a dark cabin by the game
CARBON, FLOCK, CAGE, NYLON, BLACK, ALLOY = "interior_carbon", "interior_flock", "interior_cage", "nylon_black", "liner_black", "alloy_anodised"
CLOTH, BELT, FOAM, HOSE, RED, BARE = "seat_cloth", "seat_belt_teal", "seat_cloth", "nylon_black", "tow_red", "alloy_bare"


def turn(axis, deg):
    """The matrix that turns by deg about x, y or z"""
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    i, j = {"x": (1, 2), "y": (2, 0), "z": (0, 1)}[axis]
    M = np.eye(3)
    M[i, i] = M[j, j] = c
    M[i, j], M[j, i] = -s, s
    return M


def lining(p, form, fam, loops, sink, material, h=0.07, angle=9):
    """The inside of a piece of body: the same region of the form, `sink` further in, facing inwards. It reaches 3 mm past its
    outline, so that it crosses the strips that close its edges (reveal) and no light comes between"""
    t = Part("t")
    panel(t, form, fam, loops, material, corner=0.004, sink=sink, h=h, angle=angle, edge_h=0.05, edges=[(-0.006, 0.0, 0.0)] * len(loops))
    V, N, T = t.arrays()
    return p.add(V, -N, T[:, ::-1], material)


def reveal(p, form, run, d0, d1, material, towards=None):
    """The return round an opening: a strip along a line of the form from d0 to d1 under it, facing the point `towards`, or
    both ways"""
    run = polyline_resample(run, spacing=0.012)
    n = form.normal(run)
    A, B = run - n * d0, run - n * (d1 + 0.001)
    if towards is None:
        return bridge(p, A, B, material)
    return grid(p, np.stack([A, B]), material, out=np.asarray(towards, float) - 0.5 * (A + B))


def bridge(p, A, B, material):
    """A strip between two runs of as many points, seen from both sides"""
    G = np.stack([A, B])
    n = grid_normals(G) * 0.0002
    grid(p, G + n, material)
    return grid(p, G - n, material, flip=True)


def bent(points, r, step=12.0):
    """A run of straight bars with true bends of radius r (one for all, or one for each inner point) between them"""
    P = [np.asarray(q, float) for q in points]
    out = [P[0]]
    for i in range(1, len(P) - 1):
        a, b = P[i - 1] - P[i], P[i + 1] - P[i]
        la, lb = np.linalg.norm(a), np.linalg.norm(b)
        a, b = a / la, b / lb
        half = 0.5 * math.acos(np.clip(a @ b, -1, 1))
        rr = r[i - 1] if np.ndim(r) else r
        cut = min(rr / math.tan(half), 0.48 * la, 0.48 * lb)
        if math.pi - 2 * half < 0.03 or cut < 1e-5:
            out.append(P[i])
            continue
        rr = cut * math.tan(half)
        m = P[i] + unit(a + b) * rr / math.sin(half)
        u, w = unit(P[i] + a * cut - m), unit(P[i] + b * cut - m)
        full = math.acos(np.clip(u @ w, -1, 1))
        n = max(2, int(math.ceil(math.degrees(full) / step)))
        out += [m + rr * (math.sin(full * (1 - k / n)) * u + math.sin(full * k / n) * w) / math.sin(full) for k in range(n + 1)]
    return np.array(out + [P[-1]])


def bar(p, points, r=0.0190, material=CAGE, bend=0.09, segs=16, mirror=False):
    P = bent(points, bend) if len(points) > 2 else np.asarray(points, float)
    tube(p, P, r, material, segs=segs)
    if mirror:
        tube(p, P * [-1, 1, 1], r, material, segs=segs)
    return p


def plaque(w, h, r):
    """A rounded rectangle's outline about (0, 0), metres"""
    a, b, r = 5e2 * w, 5e2 * h, 1e3 * r
    return W.fillet([(a, b, r), (-a, b, r), (-a, -b, r), (a, -b, r)])


def box(p, at, size, material, M=None, r=0.006, bevel=0.002, edge=None, holes=()):
    """A box with rounded corners: `size` is (x, y, z), its face towards +y, turned by M about its middle"""
    w, d, h = size
    t = Part("box")
    slab(t, [plaque(w, h, min(r, 0.49 * min(w, h)))] + [np.asarray(q) for q in holes], -d / 2, d / 2, material, edge=edge, bevel=min(bevel, 0.4 * d))
    return p.merge(t.moved(np.eye(3) if M is None else M, at))


def weave(p):
    """Lays the carbon cloth on every piece that has no picture of its own yet"""
    uv = cloth(TWILL)
    for i, (V, N) in enumerate(zip(p.V, p.N)):
        if i not in p.U:
            p.U[i] = uv(V, N)
    return p


def strap(p, run, side, width, material, thick=0.0022):
    """Webbing along a run of points: `side` points across it (one vector, or one for each point)"""
    P = np.asarray(run, float)
    s = unit(np.broadcast_to(np.asarray(side, float), P.shape))
    t = unit(np.gradient(P, axis=0))
    s = unit(s - (s * t).sum(1, keepdims=True) * t)
    n = np.cross(t, s)
    e, d = s * width / 2, n * thick / 2
    G = np.stack([P + e + d, P - e + d, P - e - d, P + e - d], 1)
    for i, j, nn in ((0, 1, n), (1, 2, -s), (2, 3, -n), (3, 0, s)):
        grid(p, np.stack([G[:, i], G[:, j]]), material, N=np.stack([nn, nn]))
    return p


def hose(p, run, r, material=HOSE, pitch=0.008, segs=12):
    """A ribbed hose along a run of points"""
    P = polyline_resample(run, spacing=pitch / 2)
    return tube(p, P, r * (1 - 0.10 * (np.arange(len(P)) % 2)), material, segs=segs)


def sheet(p, form, fam, a, b, sink, material):
    """A lining over a rectangle of the family's flat coordinates, a[0] to a[-1] by b[0] to b[-1]"""
    A, B = np.meshgrid(a, b, indexing="ij")
    P = land(form, fam, np.stack([A.ravel(), B.ravel()], 1))
    P = P - form.normal(P) * sink
    return grid(p, P.reshape(len(a), len(b), 3), material, out=np.array([0, 0.3, 0.7]) - P.reshape(len(a), len(b), 3))
