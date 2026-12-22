"""
The LC-GT3 v3's rear end: the ring light and the mesh inside it, the rain light, the diffuser and its strakes, and the
wing on its two swan necks.

The mesh lets the heat round the gearbox out into the low pressure behind the car, and the slot under it is the way out
for the gearbox oil cooler's own air. The diffuser starts
ahead of the rear axle and widens behind the tyres; its strakes keep the tyres' wake out of the middle.
"""
import math

import numpy as np

import form as F
from form import REARV, RIMT, TOPV, land, line
from panels import BASE, BLACK, CARBON, bezel_flat
from parts import fasteners, fin, flat_loop, grow, hexmesh, recess, shelves
from skin import Part, cap, grid, plate, tube, wall
from smooth import path, step, unit

BEZEL = (0.868, 0.150)


def cooler_loop():
    """The gearbox cooler's exit, across the middle of the lower tail"""
    half = [("rear", 0.0, 0.402), ("rear", 0.355, 0.402, "c"), ("rear", 0.395, 0.476, "c"), ("rear", 0.0, 0.470)]
    r = line(BASE, RIMT, half)
    return np.concatenate([r, (r[::-1] * [-1, 1, 1])[1:-1]])


def holes(L):
    return {"tail": ([cooler_loop()], [(0.0, 0.0035, 0.014)])}


def build(P, L):
    p = P["tail_light"] = Part("tail_light")
    light(p)
    p = P["cooler_exit"] = Part("cooler_exit")
    recess(p, REARV, cooler_loop(), lambda q: np.full(len(q), 0.055), "liner_black", corner=0.014)
    shelves(p, REARV, cooler_loop(), 1, 2, 0.048, CARBON, proud=-0.004, tilt=0.012)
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
Y0, Y1 = 1.10, 2.300


def ramp(x, y):
    """The height of the diffuser's roof"""
    t = np.clip((y - Y0) / (Y1 - Y0), 0, 1)
    z = 0.068 + 0.262 * (t ** 1.55) * (1 - 0.10 * t ** 4)
    return z + 0.014 * step(np.abs(x), 0.55, 0.80) * step(y, 1.90, 2.30) - 0.012 * step(np.abs(x), 0.28, 0.0) * step(y, 1.5, 2.2)


def diffuser():
    p = Part("diffuser")
    half = path([(0.0, Y0), (0.640, Y0, "c"), (0.648, 1.60), (0.655, 1.735, "c"), (0.76, 1.765), (0.897, 1.790, "c"), (0.894, 1.98), (0.876, 2.155, "c"), (0.80, 2.220),
                 (0.60, 2.280), (0.30, 2.297), (0.0, 2.300)], per=7)
    loop = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    plate(p, loop, lambda q: np.stack([q[:, 0], q[:, 1], ramp(q[:, 0], q[:, 1]) + 0.004], 1), 0.008, CARBON, h=0.09, corner=0.014, angle=7)
    q = Part("tmp")
    # strakes: they start one after another and turn out with the flow
    for x, y0, out in ((0.125, 1.62, 0.02), (0.315, 1.52, 0.05), (0.500, 1.46, 0.08), (0.690, 1.77, 0.05)):
        y = np.linspace(y0, 2.291, 14)
        bend = lambda yy, zz, out=out, y0=y0: out * ((np.maximum(yy - y0, 0)) / (2.295 - y0)) ** 2
        top = np.stack([y, ramp(x + bend(y, 0), y) + 0.002], 1)
        end = float(top[-1, 1])
        foot = path([(2.291, end, "c"), (2.295, 0.5 * end + 0.06), (2.281, 0.108, "c"), (2.08, 0.088), (1.90, 0.080), (y0 + 0.07, 0.076, "c")], per=5)
        fin(q, np.concatenate([top[:-1], foot]), x, 0.0060, CARBON, bend=bend, corner=0.016)
    # the end fences: they carry the car's side on down behind the wheel
    fence = path([(1.785, 0.090, "c"), (1.785, 0.215, "c"), (1.94, 0.248), (2.07, 0.294), (2.180, 0.350, "c"), (2.237, 0.344, "c"), (2.225, 0.23), (2.195, 0.112, "c"), (2.03, 0.096)], per=6)
    fin(q, fence, 0.905, 0.0065, CARBON, bend=lambda y, z: -0.034 * step(y, 1.90, 2.275) + 0.10 * np.maximum(z - 0.26, 0), corner=0.012)
    # two stays to the body
    for x in (0.42,):
        a = land(BASE, REARV, np.array([[x, 0.385]]))[0]
        tube(q, [a - [0, 0.004, 0], [x, 2.255, float(ramp(np.array(x), np.array(2.255))) + 0.008]], 0.0045, "steel_dark", segs=8)
    p.merge(q.both())
    # the dark behind the lower tail's edge
    x = np.linspace(-0.88, 0.88, 40)
    y = np.interp(np.abs(x), [0, 0.5, 0.75, 0.88], [2.035, 2.015, 1.960, 1.885])
    grid(p, np.stack([np.stack([x, y, ramp(x, y) + 0.006], 1), np.stack([x, y - 0.02, np.full(len(x), 0.43)], 1)]), "liner_black", out=(0, 1, 0))
    return p


# ---------------------------------------------------------------------------------------------------------------------
# the wing
# ---------------------------------------------------------------------------------------------------------------------
HALF, CHORD = 0.925, 0.305
LE_Y, LE_Z = 2.030, 1.110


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
    outline = path([(1.975, 1.066, "c"), (1.967, 1.168, "c"), (2.165, 1.203), (2.345, 1.218, "c"), (2.349, 1.10), (2.330, 0.982, "c"), (2.235, 0.968, "c"), (2.10, 1.022)], per=7)
    fin(p, outline, HALF + 0.004, 0.0080, CARBON, bend=lambda y, z: 0.012 * step(z, 1.09, 0.97), corner=0.018)
    # the bolts that hold the plane
    for s in (0.22, 0.68):
        c = place(HALF, np.array([[s, -0.055]]))[0]
        tube(p, [c + [0.007, 0, 0], c + [0.0115, 0, 0]], 0.0075, "alloy_bare", segs=12)


NECK_X = 0.405


def neck(p):
    """A swan neck: up from the deck, over the plane's nose, down on to its upper side, so the air under it stays clean"""
    on = [wing_top(NECK_X, s)[1:] for s in np.linspace(0.90, 0.20, 9)]
    base = lambda y: land(BASE, TOPV, np.array([[NECK_X, y]]))[0, 2] - 0.012
    pts = [(1.900, base(1.90), "c"), (1.872, 0.965), (1.868, 1.045), (1.912, 1.108), (1.982, 1.140), (*(on[-1] + [0, -0.004]), "c")]
    inner = path(pts, per=8)
    run = np.array(on[::-1]) + [0, -0.003]
    outer = path([(on[0][0] + 0.004, on[0][1] + 0.006, "c"), (2.245, 1.184), (2.115, 1.188), (1.995, 1.202), (1.893, 1.186), (1.808, 1.122), (1.765, 1.030), (1.735, 0.955),
                  (1.672, base(1.672), "c")], per=8)
    loop = np.concatenate([inner[:-1], run, outer[1:] if np.linalg.norm(outer[0] - run[-1]) < 1e-3 else outer])
    slot = path([(1.826, 0.965), (1.827, 1.035), (1.858, 1.098), (1.843, 1.106), (1.799, 1.040), (1.793, 0.970)], per=5, closed=True)
    fin(p, loop, NECK_X, 0.0085, CARBON, corner=0.006, holes=[slot])
    # its foot on the deck
    foot = [(-0.028, 1.652), (0.028, 1.652), (0.028, 1.930), (-0.028, 1.930)]

    def on_deck(q):
        S = land(BASE, TOPV, q + [NECK_X, 0])
        return S + BASE.normal(S) * 0.0028
    plate(p, foot, on_deck, 0.0060, "steel_dark", r=0.0018, h=0.08, corner=0.016, angle=8, bottom=False)
    F_ = np.array([[NECK_X + s * 0.0165, yy] for s in (1, -1) for yy in (1.674, 1.755, 1.838, 1.910)])
    S = land(BASE, TOPV, F_)
    fasteners(p, BASE, S + BASE.normal(S) * 0.0058, r=0.0050, segs=10)
    # where the plane's angle is set: a row of holes with one bolt in it
    for y_, z_, m in ((2.095, 1.171, "alloy_bare"), (2.210, 1.166, "alloy_bare"), (2.230, 1.174, BLACK), (2.190, 1.160, BLACK)):
        for s in (1, -1):
            tube(p, [[NECK_X + s * 0.003, y_, z_], [NECK_X + s * (0.0082 if m != BLACK else 0.0047), y_, z_]], 0.0062 if m != BLACK else 0.004, m, segs=10)
