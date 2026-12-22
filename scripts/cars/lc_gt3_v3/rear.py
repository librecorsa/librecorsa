"""
The LC-GT3 v3's rear end: the ring light and the mesh inside it, the rain light, the diffuser with its strakes, and the
wing on its two swan necks.

The mesh lets the heat round the gearbox out into the low pressure behind the car, and the slot under it is the way out for
the gearbox oil cooler's own air. The diffuser is a tunnel: the floor kicks up just behind the rear axle's line, the tail is
cut up to meet it, and two side walls keep the tyres' wake out. The walls run on up to the bumper's corners, so behind each
tyre the car is open and the wheel arch empties there.
"""
import math

import numpy as np

import form as F
from form import REARV, RIMT, TOPV, land, line
from panels import BASE, BLACK, CARBON, TAIL_SINK, bezel_flat
from parts import fasteners, fin, flat_loop, grow, mesh_sheet, recess, shelves
from skin import Part, cap, grid, plate, tube, wall
from smooth import Spline, path, step, unit

BEZEL = (0.842, 0.1275)


def cooler_loop():
    """The gearbox cooler's exit, across the middle of the tail panel's foot"""
    half = [("rear", 0.0, 0.402), ("rear", 0.350, 0.402, "c"), ("rear", 0.392, 0.468, "c"), ("rear", 0.0, 0.464)]
    r = line(BASE, RIMT, half)
    return np.concatenate([r, (r[::-1] * [-1, 1, 1])[1:-1]])


def holes(L):
    return {"tail": ([land(BASE, REARV, bezel_flat(*BEZEL)), cooler_loop()], [(0.0, 0.0030, 0.012), (0.0, 0.0030, 0.014)])}


def build(P, L):
    p = P["tail_light"] = Part("tail_light")
    light(p)
    p = P["cooler_exit"] = Part("cooler_exit")
    recess(p, REARV, cooler_loop(), lambda q: np.full(len(q), 0.060), "liner_black", corner=0.012, start=0.012, h=0.08)
    shelves(p, REARV, cooler_loop(), 1, 2, 0.050, CARBON, proud=-0.012, tilt=0.012, h=0.14)
    P["diffuser"] = diffuser(L)
    P["wing_plane"] = wing()


# ---------------------------------------------------------------------------------------------------------------------
# the light
# ---------------------------------------------------------------------------------------------------------------------
def light(p):
    flat = flat_loop(REARV, bezel_flat(*BEZEL), h=0.05)
    at = lambda d, y: land(BASE, REARV, grow(flat, d)) + [0, y - TAIL_SINK, 0]
    # from the panel's edge: a black frame, the light in its channel, a carbon frame, then the mesh
    runs = [(-0.0035, -0.0030, BLACK), (-0.0080, -0.0010, BLACK), (-0.0095, -0.0130, BLACK), (-0.0240, -0.0130, BLACK), (-0.0255, -0.0020, CARBON),
            (-0.0365, -0.0030, CARBON), (-0.0390, -0.0070, CARBON), (-0.0390, -0.0480, BLACK)]
    pts = [at(d, y) for d, y, _m in runs]
    wall(p, at(-0.0035, -0.020), pts[0], BLACK, inwards=(0, 1, 0))
    wall(p, at(0.0060, -0.0100), at(-0.0040, -0.0100), "liner_black", inwards=(0, 1, 0))          # the dark behind the frame's gap
    for a, b, (_d, _y, m) in zip(pts[:-1], pts[1:], runs[1:]):
        grid(p, np.stack([a, b]), m, closed_v=True, out=(np.array([0, 1.0, 0]) - 0.6 * unit(a - a.mean(0))))
    tube(p, at(-0.0168, -0.0085), 0.0058, "lc_taillight_ring", segs=8, closed=True)
    mesh_sheet(p, grow(flat, -0.0385), lambda q: land(BASE, REARV, q) + [0, -0.036 - TAIL_SINK, 0])
    cap(p, at(-0.0390, -0.13), "liner_black", (0, 1, 0))
    wall(p, at(-0.0390, -0.0480), at(-0.0390, -0.13), "liner_black", inwards=-(pts[0] - pts[0].mean(0)))
    # the rain light, on the middle line above the frame's lower edge
    zc = 0.622
    y0 = land(BASE, REARV, np.array([[0.0, zc]]))[0, 1] - 0.012 - TAIL_SINK
    T = np.linspace(0, 2 * np.pi, 32, endpoint=False)
    box = lambda a, b, y: np.stack([a * np.sign(np.cos(T)) * np.abs(np.cos(T)) ** 0.35, np.full(len(T), y), zc + b * np.sign(np.sin(T)) * np.abs(np.sin(T)) ** 0.35], 1)
    rings = [box(0.075, 0.032, y0 - 0.05), box(0.075, 0.032, y0 - 0.002), box(0.073, 0.030, y0), box(0.069, 0.026, y0), box(0.068, 0.025, y0 - 0.004)]
    for a, b in zip(rings[:-1], rings[1:]):
        grid(p, np.stack([a, b]), BLACK, closed_v=True, out=unit(a - a.mean(0) + [0, 0.02, 0]) if a is rings[0] else np.array([0, 1.0, 0]) + 0.3 * unit(a - a.mean(0)))
    cap(p, rings[-1], "lc_rain_light_lens", (0, 1, 0))


# ---------------------------------------------------------------------------------------------------------------------
# the diffuser
# ---------------------------------------------------------------------------------------------------------------------
Y0, Y1 = 1.270, 2.186
FLOOR = 0.0735                      # the strakes' and walls' lower edges: just over the floor's plane
WALL_X = Spline([1.27, 1.70, 1.80, 1.92, 2.04, 2.13, 2.19], [0.612, 0.617, 0.645, 0.704, 0.755, 0.780, 0.788])


def ramp(y):
    """The height of the tunnel's roof"""
    return 0.066 + 0.312 * np.clip((y - Y0) / (Y1 - Y0), 0, 1) ** 1.22


def diffuser(L):
    p = Part("diffuser")
    y = np.linspace(Y0, 2.168, 16)
    half = np.concatenate([[(0.0, Y0)], np.stack([WALL_X(y), y], 1), path([(float(WALL_X(2.168)), 2.168), (0.45, 2.181), (0.0, Y1)], per=5)[1:]])
    loop = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    plate(p, loop, lambda q: np.stack([q[:, 0], q[:, 1], ramp(q[:, 1]) + 0.004], 1), 0.008, CARBON, h=0.16, edge_h=0.09, corner=0.004, angle=7, round_n=2)
    q = Part("tmp")
    # three strakes a side, turning out with the flow; each one's tail is cut up from the floor to the roof in one curve
    for x0, x1, y0 in ((0.118, 0.130, 1.60), (0.315, 0.358, 1.50), (0.500, 0.580, 1.42)):
        y = np.linspace(y0, 2.172, 10)
        top = np.stack([y, ramp(y) + 0.002], 1)
        foot = path([(2.176, float(ramp(2.176)) - 0.01, "c"), (2.166, 0.215), (2.126, 0.122), (2.040, 0.080), (1.950, FLOOR, "c"), (y0 + 0.08, FLOOR, "c")], per=5)
        fin(q, np.concatenate([top, foot]), x0, 0.0050, CARBON, bend=lambda yy, zz, a=x1 - x0, y0=y0: a * ((np.maximum(yy - y0, 0)) / (2.17 - y0)) ** 1.6, corner=0.006, h=0.16)
    # the side walls: on the floor's plane below, up to the roof beside the wheel and to the bumper's corner behind it
    edge = L["quarter_low"]
    z = np.linspace(0.312, 0.500, 7)
    up = np.stack([F.TAIL(z, np.full(7, 0.780)) - TAIL_SINK - 0.004, z], 1)
    y = np.linspace(up[-1, 0], 1.745, 8)[1:]
    up = np.concatenate([up, np.stack([y, np.interp(y, edge[:, 1], edge[:, 2]) + 0.010], 1)])
    along = np.linspace(1.735, Y0 + 0.03, 8)
    shelf = np.linspace(2.150, 2.050, 5)
    out = np.concatenate([path([(Y0 + 0.05, FLOOR, "c"), (1.850, FLOOR, "c"), (1.980, 0.090), (2.085, 0.150), (2.146, 0.245), (2.168, 0.374, "c")], per=5), np.stack([shelf, ramp(shelf) + 0.0075], 1), up, np.stack([along, ramp(along)], 1)])
    plate(q, out, lambda f: np.stack([WALL_X(f[:, 0]), f[:, 0], f[:, 1]], 1), 0.0060, CARBON, h=0.14, edge_h=0.05, corner=0.005, angle=7, round_n=1)
    p.merge(q.both())
    return p


# ---------------------------------------------------------------------------------------------------------------------
# the wing
# ---------------------------------------------------------------------------------------------------------------------
HALF, CHORD = 0.925, 0.305
LE_Y, LE_Z = 2.030, 1.110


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


def wing():
    p = Part("rear_wing")
    top, under = aerofoil()
    xs = np.concatenate([[0, 0.24], np.linspace(0.44, 0.84, 7), [HALF]])
    xs = np.concatenate([-xs[:0:-1], xs])
    for S, up in ((top, 1), (under, -1)):
        G = np.stack([place(x, S) for x in xs])
        grid(p, G, CARBON, out=(0, 0, up))
    te = np.stack([np.stack([place(x, top[:1])[0] for x in xs]), np.stack([place(x, under[-1:])[0] for x in xs])])
    grid(p, te, CARBON, out=(0, 1, 0))
    # the gurney standing on its trailing edge
    A = np.stack([place(x, top[:1])[0] for x in xs[1:-1]])

    def gurney(q):
        t = np.clip(q[:, 0], A[0, 0], A[-1, 0])
        return np.stack([q[:, 0], np.interp(t, A[:, 0], A[:, 1]) + 0.0012 + 0.12 * q[:, 1], np.interp(t, A[:, 0], A[:, 2]) + q[:, 1]], 1)
    plate(p, [(-HALF + 0.004, -0.006), (HALF - 0.004, -0.006), (HALF - 0.004, 0.0205), (-HALF + 0.004, 0.0205)], gurney, 0.0030, CARBON, h=0.14, edge_h=0.14, angle=9, round_n=1)
    q = Part("tmp")
    end_plate(q)
    neck(q)
    p.merge(q.both())
    return p


def end_plate(p):
    """Flat and upright, cut in steps: the lower part ends ahead of the upper one"""
    outline = [(1.985, 1.058), (1.985, 1.146), (2.036, 1.190), (2.350, 1.217), (2.350, 1.108), (2.314, 1.086), (2.314, 0.976), (2.136, 0.966), (2.096, 1.034)]
    fin(p, outline, HALF + 0.004, 0.0060, CARBON, corner=0.007, h=0.3)
    # the bolts that hold the plane
    for s in (0.22, 0.68):
        c = place(HALF, np.array([[s, -0.055]]))[0]
        tube(p, [c + [0.006, 0, 0], c + [0.0105, 0, 0]], 0.0075, "alloy_bare", segs=10)


NECK_X = 0.405


def neck(p):
    """A swan neck: a raked blade up from the deck, a tight knuckle ahead of the plane's nose, and an arm along its upper
    side, so the air under it stays clean"""
    on = np.array([wing_top(NECK_X, s)[1:] for s in np.linspace(0.18, 0.88, 7)]) - [0, 0.003]
    base = lambda y: land(BASE, TOPV, np.array([[NECK_X, y]]))[0, 2] - 0.012
    y0, y1 = 1.766, 1.846                                # the blade's front and rear edge at the deck
    top = np.array([(on[-1][0] + 0.004, on[-1][1] + 0.009), (2.150, 1.180), (1.990, 1.180)])
    loop = np.concatenate([[(y1, base(y1)), (1.948, 1.088), (1.974, 1.126), (2.022, 1.141)], on, top, [(1.935, 1.148), (y0, base(y0))]])
    fin(p, loop, NECK_X, 0.0090, CARBON, corner=lambda c: 0.030 if c[1] > 1.07 and c[0] < 2.03 else 0.004, h=0.3)
    # its foot on the deck
    foot = [(-0.026, y0 - 0.022), (0.026, y0 - 0.022), (0.026, y1 + 0.024), (-0.026, y1 + 0.024)]

    def on_deck(q):
        S = land(BASE, TOPV, q + [NECK_X, 0])
        return S + BASE.normal(S) * 0.0028
    plate(p, foot, on_deck, 0.0060, "steel_dark", r=0.0018, h=0.08, corner=0.010, angle=8, bottom=False, round_n=1)
    F_ = np.array([[NECK_X + s * 0.0165, yy] for s in (1, -1) for yy in (y0 - 0.004, 0.5 * (y0 + y1), y1 + 0.006)])
    S = land(BASE, TOPV, F_)
    fasteners(p, BASE, S + BASE.normal(S) * 0.0058, r=0.0050, segs=8)
    # where the plane's angle is set: two bolts half way up the arm
    for y_ in (2.095, 2.190):
        z_ = 0.5 * (np.interp(y_, on[:, 0], on[:, 1]) + np.interp(y_, top[::-1, 0], top[::-1, 1]))
        for s in (1, -1):
            tube(p, [[NECK_X + s * 0.004, y_, z_], [NECK_X + s * 0.0085, y_, z_]], 0.0058, "alloy_bare", segs=10)
