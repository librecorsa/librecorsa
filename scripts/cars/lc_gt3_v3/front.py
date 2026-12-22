"""
The LC-GT3 v3's front end: the oval grille, the radiator's mouth, the corner ducts, the lamps' openings, splitter and
dive planes.

Where the air goes: the lower mouth and the oval feed the radiator, which leans forward behind them and empties through
the bonnet's two exits (top.py). Each corner duct feeds the brake behind it, and its outer slot blows along the wheel.
"""
import math

import numpy as np

import form as F
from form import FRONTV, RIM, land, line
from panels import BASE, BLACK, CARBON, PAINT, lamp_loop, oval
from parts import duct, fin, flat_loop, grow, hexmesh
from skin import Part, cap, grid, plate, tube, wall
from smooth import curve, path, step, unit, round_corners

GRILLE = dict(a=0.560, b=0.082, z=0.432, p=3.2, q=2.4)


def grille_flat(d=0.0):
    g = GRILLE
    o = oval(g["a"] + d, g["b"] + d, n=150, p=g["p"], q=g["q"])
    o[:, 1] += g["z"] + 0.012 * (o[:, 0] / g["a"]) ** 2       # the ends lift a little
    return o


def mouth_flat():
    half = path([(0.0, 0.292), (0.30, 0.294), (0.520, 0.302, "c"), (0.600, 0.215), (0.668, 0.120, "c"), (0.35, 0.117), (0.0, 0.117)], per=8)
    P = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    return round_corners(P, 0.034)


def corner_duct():
    """The left corner's opening: a tall blade that follows the corner's own line"""
    keys = [("front", 0.752, 0.452, "c"), ("front", 0.842, 0.470), ("front", 0.905, 0.478, "c"), ("front", 0.918, 0.33), ("front", 0.905, 0.175, "c"),
            ("front", 0.85, 0.150), ("front", 0.800, 0.142, "c"), ("front", 0.792, 0.29), ("front", 0.752, 0.452, "c")]
    return line(BASE, RIM, keys)[:-1]


def holes(L):
    """The openings in the nose clip and their edges (gap, roll, flange)"""
    o = land(BASE, FRONTV, grille_flat())
    m = land(BASE, FRONTV, mouth_flat())
    c, lamp = corner_duct(), lamp_loop()
    fl = np.array([-1, 1, 1])
    edges = [(0.0, 0.0060, 0.030), (0.0, 0.0050, 0.030)] + [(0.0, 0.0050, 0.025)] * 2 + [(0.0, 0.0030, 0.020)] * 2
    return {"nose": ([o, m, c, c * fl, lamp, lamp * fl], edges)}


def build(P, L):
    p = P["front_openings"] = Part("front_openings")
    grille(p)
    mouth(p)
    q = Part("tmp")
    corner(q)
    lamp(q)
    dive_planes(q)
    p.merge(q.both())
    P["splitter"] = splitter()


def grille(p):
    o = land(BASE, FRONTV, grille_flat())
    duct(p, FRONTV, o, (0, 1, -0.10), 0.16, BLACK, taper=0.10, start=0.028, inset=0.006, corner=0)
    # a carbon collar inside the painted lip
    q = grille_flat(-0.0065)
    for d0, d1, y0, y1 in ((0.0, -0.013, 0.012, 0.018), (-0.013, -0.016, 0.018, 0.045)):
        A, B = (land(BASE, FRONTV, grow(flat_loop(FRONTV, q), d)) + [0, y, 0] for d, y in ((d0, y0), (d1, y1)))
        wall(p, A, B, CARBON, inwards=(0, -1, 0))
    inner = grow(flat_loop(FRONTV, grille_flat()), -0.012)

    def back(f):
        P_ = land(BASE, FRONTV, f)
        return P_ + np.array([0, 0.062, 0]) + np.stack([0 * f[:, 0], 0.02 * (np.abs(f[:, 0]) / 0.55) ** 2, 0 * f[:, 0]], 1)
    hexmesh(p, inner, back, 0.021, 0.0030, "grille_mesh_black")
    # one full-width blade across the oval
    z = GRILLE["z"]

    def blade(f):
        x, u = f[:, 0], f[:, 1]
        base = land(BASE, FRONTV, np.stack([x, np.full(len(x), z)], 1))
        return np.stack([x, base[:, 1] + 0.016 + u, z + 0.012 * (x / GRILLE["a"]) ** 2 - 0.10 * u - 2.2 * u * u * 0 + 0.004], 1)
    plate(p, [(-0.545, 0), (0.545, 0), (0.53, 0.046), (-0.53, 0.046)], blade, 0.0085, CARBON, h=0.07, corner=0.006, edge_h=0.05)


def mouth(p):
    m = land(BASE, FRONTV, mouth_flat())
    duct(p, FRONTV, m, (0, 1, 0.12), 0.26, BLACK, taper=0.06, start=0.028, inset=0.005, corner=0, back_material=None)
    f = grow(flat_loop(FRONTV, mouth_flat()), -0.006)

    def back(q):
        P_ = land(BASE, FRONTV, q)
        return np.stack([q[:, 0], np.maximum(P_[:, 1], -2.30) + 0.105 + (q[:, 1] - 0.12) * 0.55, q[:, 1]], 1)
    hexmesh(p, f, back, 0.024, 0.0032, "grille_mesh_black")
    # turning vanes: two a side, carrying the splitter
    for x, lean in ((0.215, 0.04), (0.455, 0.16)):
        for s in (1, -1):
            y0 = float(land(BASE, FRONTV, np.array([[x, 0.2]]))[0, 1])
            fin(p, [(y0 + 0.012, 0.075), (y0 + 0.055, 0.312), (y0 + 0.20, 0.312), (y0 + 0.24, 0.075)], s * x, 0.0065, CARBON, lean=-s * lean, z0=0.09, corner=0.012)


def corner(p):
    L = corner_duct()
    ax = (-0.20, 1.0, 0.02)
    duct(p, RIM, L, ax, 0.17, BLACK, taper=0.16, start=0.024, inset=0.005, corner=0.008, back_material="liner_black", rows=3)
    # the vane that splits the brake's air (inside) from the air curtain (outside)
    top, bot = np.array([0.842, 0.470]), np.array([0.858, 0.150])
    z = np.linspace(0.02, 0.98, 9)
    G = []
    for t in z:
        x, zz = top + (bot - top) * t
        e = land(BASE, FRONTV, np.array([[x, zz]]))[0]
        G.append([e + [0.0, 0.010, 0], e + [-0.012, 0.075, 0], e + [-0.040, 0.15, 0]])
    G = np.array(G)
    for o, m in ((0.0032, CARBON), (-0.0032, CARBON)):
        grid(p, G + [o, 0, 0], m, out=(o, 0, 0))
    e0, e1 = G[:, 0] + [0.0032, 0, 0], G[:, 0] - [0.0032, 0, 0]
    wall(p, np.stack([e0, G[:, 0] - [0, 0.003, 0], e1])[0], G[:, 0] - [0, 0.003, 0], CARBON, closed=False, inwards=(0.5, -1, 0))
    wall(p, G[:, 0] - [0, 0.003, 0], e1, CARBON, closed=False, inwards=(-0.5, -1, 0))


def lamp(p):
    """The lamp's housing: a dark bowl behind a flush lens, with the two light bars' carriers standing in it"""
    L = lamp_loop()
    duct(p, RIM, L, (-0.10, 1.0, -0.12), 0.085, "lc_headlight_housing", taper=0.12, start=0.018, inset=0.003, corner=0.006,
         back_material="lc_headlight_housing")
    from skin import panel
    panel(p, BASE, RIM, [L], "lc_headlight_lens", gap=0.0065, r=0.0014, flange=0.006, corner=0.008, sink=0.0012)
    # two light bars, one above the other, running with the lamp's own sweep
    for a, b, dz in ((0.10, 0.52, 0.0), (0.58, 0.93, 0.0)):
        t = np.linspace(a, b, 22)
        x = 0.475 + t * 0.435
        z = np.interp(x, [0.455, 0.60, 0.74, 0.86, 0.95], [0.541, 0.5435, 0.561, 0.580, 0.600]) + 0.0045
        c = land(BASE, RIM, RIM.flat(land(BASE, FRONTV, np.stack([np.minimum(x, 0.90), z], 1)))) + [-0.004, 0.022, -0.002]
        r = 0.0062 * np.minimum(1, np.minimum(t - a, b - t) / 0.012 + 0.45)
        tube(p, c, r, "lc_headlight_ring", segs=10)
        tube(p, c + [0, 0.012, 0], 0.0115, "steel_dark", segs=10)


def splitter():
    p = Part("splitter")
    half = path([(0.0, -2.452), (0.25, -2.448), (0.50, -2.425), (0.72, -2.365), (0.88, -2.270), (0.975, -2.150), (1.012, -2.02), (1.016, -1.80, "c"),
                 (0.985, -1.735, "c"), (0.70, -1.72), (0.0, -1.72)], per=8)
    loop = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])

    def height(x, y):
        ax = np.abs(x)
        raised = 0.034 * (1 - step(ax, 0.27, 0.44)) * (1 - step(y, -2.10, -1.80) * 0.6)     # the tunnel in the middle
        roll = 0.012 * step(y, -2.36, -2.46)                                                # the front lip turned up
        ends = 0.020 * step(ax, 0.86, 1.02) * step(y, -2.05, -1.74)                         # its corners kicked up behind
        return 0.070 + raised + roll + ends

    embed = lambda q: np.stack([q[:, 0], q[:, 1], height(q[:, 0], q[:, 1])], 1)
    plate(p, loop, embed, 0.013, CARBON, r=0.0055, h=0.07, corner=0.014, edge_h=0.028, angle=6)
    q = Part("tmp")
    # end fences: a plate along each side edge, its top falling to the front, turned out along the top
    fence = path([(-2.215, 0.078, "c"), (-2.10, 0.112), (-1.95, 0.150), (-1.80, 0.176, "c"), (-1.765, 0.150), (-1.752, 0.095, "c"), (-2.0, 0.078)], per=6)

    def bend(y, z):
        edge = np.interp(y, [-2.25, -2.15, -2.02, -1.80, -1.70], [0.900, 0.962, 0.998, 1.003, 1.000])
        return edge - 1.0 + 0.9 * np.maximum(z - 0.125, 0) ** 1.5
    fin(q, fence, 1.0, 0.0055, CARBON, bend=bend, corner=0.010)
    # the stays that hold it to the nose
    for x in (0.335,):
        a = land(BASE, FRONTV, np.array([[x, 0.312]]))[0]
        tube(q, [a + [0, 0.012, -0.002], [x + 0.004, -2.405, height(np.array(x), np.array(-2.405)) + 0.006]], 0.0042, "steel_dark", segs=8)
    p.merge(q.both())
    return p


def dive_plane(p, keys, widths, up, outline, thick=0.0055):
    """A dive plane: a curved blade whose root follows the corner of the nose. widths: along its length; up: how far its
    outer edge curls up"""
    root = line(BASE, RIM, keys, per=12)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(root, axis=0), axis=1))]
    N = BASE.normal(root)
    N[:, 2] = 0
    N = unit(N)
    from smooth import Spline
    kk = np.linspace(0, s[-1], 9)
    cp, cn = Spline(kk, np.stack([np.interp(kk, s, root[:, i]) for i in range(3)], 1)), Spline(kk, np.stack([np.interp(kk, s, N[:, i]) for i in range(3)], 1))
    total = s[-1]

    def embed(q):
        t, u = q[:, 0] * total, q[:, 1]
        w = np.interp(q[:, 0], np.linspace(0, 1, len(widths)), widths)
        return cp(t) + unit(cn(t)) * (u * w - 0.012)[:, None] + np.stack([0 * u, 0 * u, up * np.maximum(u, 0) ** 2.4], 1)

    # the outline is drawn in (length, width) shares; scale it so the plate's rounding is even
    L = path(outline, per=8)
    sc = np.array([total, max(widths)])
    plate(p, L * sc, lambda q: embed(q / sc), thick, CARBON, h=0.05, corner=0.012, edge_h=0.022, angle=6)


def dive_planes(p):
    dive_plane(p, [("front", 0.930, 0.205), ("side", -1.93, 0.232), ("side", -1.84, 0.272), ("side", -1.735, 0.336)], [0.030, 0.060, 0.085, 0.092], 0.020,
               [(0.0, 0.0, "c"), (0.03, 0.55), (0.12, 0.93), (0.40, 1.0), (0.985, 1.0, "c"), (1.0, 0.0, "c")])
    dive_plane(p, [("front", 0.950, 0.385), ("side", -1.90, 0.405), ("side", -1.82, 0.436), ("side", -1.735, 0.488)], [0.020, 0.042, 0.058, 0.062], 0.014,
               [(0.0, 0.0, "c"), (0.04, 0.55), (0.14, 0.93), (0.42, 1.0), (0.985, 1.0, "c"), (1.0, 0.0, "c")])
