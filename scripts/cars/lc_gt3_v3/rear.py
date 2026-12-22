"""
The LC-GT3 v3's rear end: the ring light and the mesh inside it, the rain light, the diffuser and its strakes, and the
wing on its two swan necks.

The mesh lets the heat of the gearbox and the rear brakes out into the low pressure behind the car. The diffuser starts
ahead of the rear axle and widens behind the tyres; its strakes keep the tyres' wake out of the middle.
"""
import math

import numpy as np

import form as F
from form import REARV, RIMT, TOPV, land
from panels import BASE, BLACK, CARBON, PAINT, bezel_flat
from parts import fasteners, fin, flat_loop, grow, hexmesh, lip
from skin import Part, cap, grid, plate, tube, wall
from smooth import Spline, path, polyline_resample, step, unit

BEZEL = (0.868, 0.150)


def build(P, L):
    p = P["tail_light"] = Part("tail_light")
    light(p)
    P["diffuser"] = diffuser()
    P["wing_plane"] = wing()


# ---------------------------------------------------------------------------------------------------------------------
# the light
# ---------------------------------------------------------------------------------------------------------------------
def light(p):
    flat = flat_loop(REARV, bezel_flat(*BEZEL))
    at = lambda d, y: land(BASE, REARV, grow(flat, d)) + [0, y, 0]
    # from the body's edge: a bevelled black frame, the light in its channel, an inner frame, then the mesh
    runs = [(-0.0030, -0.0060, BLACK), (-0.0030, -0.0030, BLACK), (-0.0055, -0.0015, BLACK), (-0.0090, -0.0030, BLACK), (-0.0105, -0.0140, BLACK),
            (-0.0245, -0.0140, BLACK), (-0.0260, -0.0050, CARBON), (-0.0285, -0.0030, CARBON), (-0.0370, -0.0045, CARBON), (-0.0395, -0.0080, CARBON), (-0.0395, -0.0600, BLACK)]
    pts = [at(d, y) for d, y, _m in runs]
    wall(p, at(-0.0030, -0.020), pts[0], BLACK, inwards=(0, 1, 0))
    for a, b, (_d, _y, m) in zip(pts[:-1], pts[1:], runs[1:]):
        grid(p, np.stack([a, b]), m, closed_v=True, out=(np.array([0, 1.0, 0]) - 0.6 * unit(a - a.mean(0))))
    tube(p, at(-0.0175, -0.0095), 0.0058, "lc_taillight_ring", segs=12, closed=True)
    inner = grow(flat, -0.0385)

    def back(q):
        S = land(BASE, REARV, q)
        return S + [0, -0.034, 0]
    hexmesh(p, inner, back, 0.026, 0.0034, "grille_mesh_black", depth=0.005)
    cap(p, at(-0.0395, -0.13), "liner_black", (0, 1, 0))
    wall(p, at(-0.0395, -0.0600), at(-0.0395, -0.13), "liner_black", inwards=-(pts[0] - pts[0].mean(0)))
    # the rain light, on the middle line above the frame's lower edge
    zc = 0.592
    y0 = land(BASE, REARV, np.array([[0.0, zc]]))[0, 1] - 0.012
    box = lambda a, b, y: np.stack([a * np.sign(np.cos(T)) * np.abs(np.cos(T)) ** 0.35, np.full(len(T), y), zc + b * np.sign(np.sin(T)) * np.abs(np.sin(T)) ** 0.35], 1)
    T = np.linspace(0, 2 * np.pi, 40, endpoint=False)
    rings = [box(0.075, 0.032, y0 - 0.05), box(0.075, 0.032, y0 - 0.002), box(0.073, 0.030, y0), box(0.069, 0.026, y0), box(0.068, 0.025, y0 - 0.004)]
    for a, b in zip(rings[:-1], rings[1:]):
        grid(p, np.stack([a, b]), BLACK, closed_v=True, out=unit(a - a.mean(0) + [0, 0.02, 0]) if a is rings[0] else np.array([0, 1.0, 0]) + 0.3 * unit(a - a.mean(0)))
    cap(p, rings[-1], "lc_rain_light_lens", (0, 1, 0))


# ---------------------------------------------------------------------------------------------------------------------
# the diffuser
# ---------------------------------------------------------------------------------------------------------------------
Y0, Y1 = 1.10, 2.345


def ramp(x, y):
    """The height of the diffuser's roof"""
    t = np.clip((y - Y0) / (Y1 - Y0), 0, 1)
    z = 0.068 + 0.235 * (t ** 1.55) * (1 - 0.10 * t ** 4)
    return z + 0.014 * step(np.abs(x), 0.55, 0.80) * step(y, 1.95, 2.35) - 0.012 * step(np.abs(x), 0.28, 0.0) * step(y, 1.5, 2.2)


def diffuser():
    p = Part("diffuser")
    half = path([(0.0, Y0), (0.640, Y0, "c"), (0.648, 1.60), (0.655, 1.735, "c"), (0.76, 1.765), (0.900, 1.790, "c"), (0.905, 2.00), (0.885, 2.190, "c"), (0.80, 2.265),
                 (0.60, 2.325), (0.30, 2.342), (0.0, 2.345)], per=7)
    loop = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    plate(p, loop, lambda q: np.stack([q[:, 0], q[:, 1], ramp(q[:, 0], q[:, 1]) + 0.004], 1), 0.008, CARBON, h=0.09, corner=0.014, angle=7)
    q = Part("tmp")
    # strakes: they start one after another and lean out with the flow
    for x, y0, low, out in ((0.125, 1.62, 0.088, 0.02), (0.315, 1.52, 0.080, 0.06), (0.500, 1.46, 0.076, 0.10), (0.672, 1.76, 0.078, 0.08)):
        y = np.linspace(y0, 2.325, 14)
        bend = lambda yy, zz, out=out, y0=y0: out * step(yy, y0, 2.6) * 1.6
        top = np.stack([y, ramp(x + bend(y, 0), y) + 0.002], 1)
        foot = path([(2.352, float(ramp(np.array(x), np.array(2.345))) - 0.030), (2.368, 0.215), (2.350, 0.150, "c"), (2.20, 0.112), (1.95, low + 0.006), (y0 + 0.10, low)], per=5)
        fin(q, np.concatenate([top, foot]), x, 0.0060, CARBON, bend=bend, corner=0.010)
    # the end fences
    fence = path([(1.782, 0.095, "c"), (1.792, 0.215), (1.90, 0.262), (2.03, 0.302), (2.140, 0.372, "c"), (2.215, 0.360), (2.262, 0.290), (2.268, 0.200), (2.225, 0.135, "c"),
                  (2.05, 0.102)], per=6)
    fin(q, fence, 0.905, 0.0065, CARBON, bend=lambda y, z: -0.030 * step(y, 1.95, 2.30) + 0.35 * np.maximum(z - 0.27, 0) ** 1.2 * step(y, 1.95, 2.15), corner=0.014)
    # two stays to the body
    for x in (0.42,):
        a = land(BASE, REARV, np.array([[x, 0.385]]))[0]
        tube(q, [a - [0, 0.004, 0], [x, 2.300, float(ramp(np.array(x), np.array(2.30))) + 0.008]], 0.0045, "steel_dark", segs=8)
    p.merge(q.both())
    # the dark behind the lower tail's edge
    x = np.linspace(-0.88, 0.88, 40)
    y = np.interp(np.abs(x), [0, 0.5, 0.75, 0.88], [2.08, 2.06, 2.00, 1.92])
    grid(p, np.stack([np.stack([x, y, ramp(x, y) + 0.006], 1), np.stack([x, y - 0.02, np.full(len(x), 0.43)], 1)]), "liner_black", out=(0, 1, 0))
    return p


# ---------------------------------------------------------------------------------------------------------------------
# the wing
# ---------------------------------------------------------------------------------------------------------------------
HALF, CHORD = 0.925, 0.305
LE_Y, LE_Z = 2.085, 1.110


def aerofoil(n=26, camber=0.085, thick=0.115, tail=0.010):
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
    a = np.abs(x) / HALF
    outer = step(a, 0.52, 0.86)
    return LE_Y + 0.012 * outer, LE_Z - 0.010 * outer, CHORD - 0.018 * outer, math.radians(9.0 - 3.0 * outer)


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


def wing():
    p = Part("rear_wing")
    top, under = aerofoil()
    xs = np.unique(np.concatenate([np.linspace(0, 0.45, 5), np.linspace(0.45, 0.82, 9), [HALF]]))
    xs = np.concatenate([-xs[:0:-1], xs])
    for S, up in ((top, 1), (under, -1)):
        G = np.stack([place(x, S) for x in xs])
        grid(p, G, CARBON, out=(0, 0, up))
    te = np.stack([np.stack([place(x, top[:1])[0] for x in xs]), np.stack([place(x, under[-1:])[0] for x in xs])])
    grid(p, te, CARBON, out=(0, 1, 0))
    # the gurney along its trailing edge
    A = np.stack([place(x, top[:1])[0] for x in xs[1:-1]])

    def gurney(q):
        t = np.clip(q[:, 0], A[0, 0], A[-1, 0])
        return np.stack([q[:, 0], np.interp(t, A[:, 0], A[:, 1]) + 0.001 + 0.10 * q[:, 1], np.interp(t, A[:, 0], A[:, 2]) + q[:, 1]], 1)
    plate(p, [(-HALF + 0.006, -0.005), (HALF - 0.006, -0.005), (HALF - 0.006, 0.0135), (-HALF + 0.006, 0.0135)], gurney, 0.0026, CARBON, h=0.12, angle=9)
    q = Part("tmp")
    end_plate(q)
    neck(q)
    p.merge(q.both())
    return p


def end_plate(p):
    outline = path([(2.020, 1.150, "c"), (2.10, 1.188), (2.25, 1.212), (2.425, 1.222, "c"), (2.440, 1.12), (2.405, 1.020, "c"), (2.330, 1.000), (2.265, 0.985, "c"),
                    (2.215, 1.030), (2.12, 1.062), (2.030, 1.078, "c")], per=7)
    fin(p, outline, HALF + 0.004, 0.0080, CARBON, bend=lambda y, z: 0.010 * step(z, 1.09, 0.99), corner=0.014)
    # the bolts that hold the plane
    for s in (0.22, 0.68):
        c = place(HALF, np.array([[s, -0.055]]))[0]
        tube(p, [c + [0.007, 0, 0], c + [0.0115, 0, 0]], 0.0075, "alloy_bare", segs=12)


NECK_X = 0.405


def neck(p):
    """A swan neck: up from the deck, over the plane's nose, down on to its upper side, so the air under it stays clean"""
    on = [wing_top(NECK_X, s)[1:] for s in np.linspace(0.90, 0.20, 9)]
    base = lambda y: land(BASE, TOPV, np.array([[NECK_X, y]]))[0, 2] - 0.012
    pts = [(1.930, base(1.93), "c"), (1.905, 0.965), (1.905, 1.045), (1.955, 1.108), (2.030, 1.140), (*(on[-1] + [0, -0.004]), "c")]
    inner = path(pts, per=8)
    run = np.array(on[::-1]) + [0, -0.003]
    outer = path([(on[0][0] + 0.004, on[0][1] + 0.006, "c"), (2.30, 1.166 + 0.018), (2.17, 1.186), (2.05, 1.202), (1.940, 1.188), (1.850, 1.125), (1.800, 1.030), (1.765, 0.955),
                  (1.700, base(1.70), "c")], per=8)
    loop = np.concatenate([inner[:-1], run, outer[1:] if np.linalg.norm(outer[0] - run[-1]) < 1e-3 else outer])
    slot = path([(1.858, 0.965), (1.862, 1.035), (1.900, 1.100), (1.885, 1.108), (1.835, 1.040), (1.825, 0.970)], per=5, closed=True)
    fin(p, loop, NECK_X, 0.0085, CARBON, corner=0.006, holes=[slot])
    # its foot on the deck
    y = np.linspace(1.672, 1.958, 12)
    for s in (1, -1):
        a = land(BASE, TOPV, np.stack([np.full(12, NECK_X + s * 0.030), y], 1))
        b = land(BASE, TOPV, np.stack([np.full(12, NECK_X + s * 0.0043), y], 1))
        n = BASE.normal(a)
        G = np.stack([a + n * 0.0005, a + n * 0.0035, a * 0.72 + b * 0.28 + n * 0.0042, b + n * 0.0065, b + n * 0.016])
        grid(p, G, "steel_dark", out=np.array([s * 0.6, 0, 1.0]))
    F_ = np.array([[NECK_X + s * 0.021, yy] for s in (1, -1) for yy in (1.70, 1.79, 1.88, 1.935)])
    S = land(BASE, TOPV, F_)
    fasteners(p, type("Flat", (), {"normal": staticmethod(BASE.normal)}), S + BASE.normal(S) * 0.0036, r=0.0055, segs=10)
    # where the plane's angle is set: a row of holes with one bolt in it
    for y_, z_, m in ((2.150, 1.171, "alloy_bare"), (2.265, 1.166, "alloy_bare"), (2.285, 1.174, BLACK), (2.245, 1.160, BLACK)):
        for s in (1, -1):
            tube(p, [[NECK_X + s * 0.003, y_, z_], [NECK_X + s * (0.0082 if m != BLACK else 0.0047), y_, z_]], 0.0062 if m != BLACK else 0.004, m, segs=10)
