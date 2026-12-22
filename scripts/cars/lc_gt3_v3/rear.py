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

import exterior_print as X
import form as F
from form import REARV, RIMT, TOPV, land, line
from panels import BASE, BLACK, CARBON, TAIL_C, TAIL_SINK, bezel_flat
from parts import fasteners, fin, flat_loop, grow, mesh_sheet, recess, shelves
from skin import Part, cap, grid, plate, tube, wall
from smooth import Spline, path, step, unit

BEZEL = (0.842, 0.1275)
HAZARD_X = 0.735                    # the lamp's blocks further out than this are amber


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
    """The lamp: a black frame, a channel with fluted sides under a clear cover flush with it, and in the channel two rows of light: a
    thin guide all the way round (the tail light), and inside it blocks, red along the top and the foot (the brake light) and
    amber round both ends (the hazard lights). Inside the channel a carbon frame, then the mesh"""
    flat = flat_loop(REARV, bezel_flat(*BEZEL), h=0.05)
    flat = np.concatenate([flat, flat[:1]])                 # (open, so that the fluting can run round it)
    at = lambda d, y: land(BASE, REARV, np.concatenate([grow(flat[:-1], d), grow(flat[:-1], d)[:1]])) + [0, y - TAIL_SINK, 0]
    far = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(at(-0.021, 0), axis=0), axis=1))]
    far *= round(far[-1] / 0.032) * 0.032 / far[-1]
    middle = at(-0.021, 0)
    in_ = unit((middle.mean(0) - middle) * [1, 0, 1])          # roughly towards the lamp's middle

    def strip_(a, b, material, face, flutes=False):
        """A strip of the profile between two loops, facing `face`: (towards the middle, out of the car)"""
        t = np.gradient(a, axis=0)
        n = unit(np.cross(t, b - a))
        n = n * np.where((n * (in_ * face[0] + np.array([0, 1.0, 0]) * face[1])).sum(1, keepdims=True) < 0, -1.0, 1.0)
        n[0] = n[-1] = unit(n[0] + n[-1])
        if flutes:
            p.U[len(p.V)] = X.strip("flutes", far[None], np.array([[0.0], [1.0]])).reshape(-1, 2)
        grid(p, np.stack([a, b]), material, N=np.stack([n, n]))
    # the frame, the channel's outer side, its floor, its inner side, the carbon frame, and the step down to the mesh
    profile = [(-0.0035, -0.0200), (-0.0035, -0.0030), (-0.0046, -0.0014), (-0.0072, -0.0010), (-0.0080, -0.0020), (-0.0095, -0.0175), (-0.0330, -0.0175), (-0.0345, -0.0020), (-0.0353, -0.0010),
               (-0.0434, -0.0022), (-0.0454, -0.0060), (-0.0454, -0.0480)]
    looks = [(BLACK, (-1, 0)), (BLACK, (-1, 1)), (BLACK, (0, 1)), (BLACK, (1, 1)), (X.SHEET, (1, 0.2)), (X.SHEET, (0, 1)), (X.SHEET, (-1, 0.2)), (CARBON, (-1, 1)), (CARBON, (0, 1)), (CARBON, (1, 1)), (BLACK, (1, 0))]
    loops = [at(*k) for k in profile]
    for a, b, (m, face) in zip(loops[:-1], loops[1:], looks):
        strip_(a, b, m, face, m == X.SHEET)
    strip_(at(0.0060, -0.0100), at(-0.0040, -0.0100), "liner_black", (0, 1))          # the dark behind the frame's gap
    # the tail light's guide: a rounded bar standing clear of the channel's floor
    c, w, y0, y1 = -0.0132, 0.0023, -0.0150, -0.0060
    r = 0.0018
    k = np.linspace(0, np.pi / 2, 3)
    prof = [(c + w, y0)] + [(c + w - r + r * np.cos(q), y1 - r + r * np.sin(q)) for q in k] + [(c - w + r - r * np.sin(q), y1 - r + r * np.cos(q)) for q in k] + [(c - w, y0)]
    G = np.stack([at(*q) for q in prof])
    d = np.gradient(np.array(prof), axis=0)
    d[3], d[4] = d[3] * [1, 0], d[4] * [1, 0]
    grid(p, G, "lc_taillight_ring", N=unit(-in_[None] * d[:, None, 1:2] - np.array([0, 1.0, 0]) * d[:, None, 0:1]))
    light_blocks(p, at)
    # the cover, a little crowned
    rows, lean = [(-0.0079, -0.0021), (-0.0213, -0.0006), (-0.0346, -0.0021)], np.array([-0.32, 0.0, 0.32])
    grid(p, np.stack([at(*q) for q in rows]), "lamp_cover_glass", N=unit(np.array([0, 1.0, 0]) + in_[None] * lean[:, None, None]))
    mesh_sheet(p, grow(flat[:-1], -0.0449), lambda q: land(BASE, REARV, q) + [0, -0.036 - TAIL_SINK, 0])
    cap(p, at(-0.0454, -0.13)[:-1], "liner_black", (0, 1, 0))
    wall(p, at(-0.0454, -0.0480)[:-1], at(-0.0454, -0.13)[:-1], "liner_black", inwards=in_[:-1])
    rain_light(p)


def light_blocks(p, at, step_=0.0385, gap=0.0045, outer=-0.0180, inner=-0.0318):
    """The lamp's inner row: moulded blocks end to end round the channel, each with rounded edges and a hollow along its middle.
    `at(d, y)`: the lamp's outline drawn in by d, at depth y"""
    line_ = at(0.5 * (outer + inner), 0)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(line_, axis=0), axis=1))]
    count = int(round(s[-1] / step_ / 2)) * 2
    pitch, e, y0, y1 = s[-1] / count, 0.0022, -0.0165, -0.0062
    mid = 0.5 * (outer + inner)
    prof = [(outer, y0), (outer, y1 - e), (outer - e, y1), (mid, y1 - 0.0016), (inner + e, y1), (inner, y1 - e), (inner, y0)]
    first = s[np.argmin(np.abs(line_[:, 0]) + 9 * (line_[:, 2] < TAIL_C))]      # a gap, not a block, on the middle line
    rows = [at(d, 0) for d, _y in prof]
    low = np.array([1, 0, 0, 0, 0, 0, 0, 1]) > 0                               # the first and the last row stand on the channel's floor
    lip = np.array([1, 1, 0, 0, 0, 0, 1, 1]) > 0                               # and the ones beside them are the end's rounded edge
    for i in range(count):
        a, b = first + i * pitch + gap / 2, first + (i + 1) * pitch - gap / 2
        t = np.array([a, a, a + e, a + (b - a) / 3, a + (b - a) * 2 / 3, b - e, b, b]) % s[-1]
        G = np.empty((len(prof), len(t), 3))
        for k, (L, (_d, y)) in enumerate(zip(rows, prof)):
            G[k] = np.stack([np.interp(t, s, L[:, m]) for m in range(3)], 1) + np.stack([0 * t, np.where(low, y0, np.where(lip, min(y, y1 - e), y)), 0 * t], 1)
        amber = abs(G[3, 3:5, 0].mean()) > HAZARD_X
        grid(p, G, "lc_hazard_ends" if amber else "lc_brakelight_blocks", out=G - (G.mean((0, 1)) - [0, 0.012, 0]))


def rain_light(p):
    """On the middle line above the frame's lower edge: three rows of small lenses in a black tray under a clear cover"""
    zc = 0.628
    y0 = land(BASE, REARV, np.array([[0.0, zc]]))[0, 1] - 0.012 - TAIL_SINK
    T = np.linspace(0, 2 * np.pi, 32, endpoint=False)
    box = lambda a, b, y: np.stack([a * np.sign(np.cos(T)) * np.abs(np.cos(T)) ** 0.35, np.full(len(T), y), zc + b * np.sign(np.sin(T)) * np.abs(np.sin(T)) ** 0.35], 1)
    rings = [box(0.075, 0.032, y0 - 0.05), box(0.075, 0.032, y0 - 0.002), box(0.073, 0.030, y0), box(0.0695, 0.0265, y0), box(0.0680, 0.0250, y0 - 0.0075)]
    for a, b in zip(rings[:-1], rings[1:]):
        grid(p, np.stack([a, b]), BLACK, closed_v=True, out=unit(a - a.mean(0) + [0, 0.02, 0]) if a is rings[0] else np.array([0, 1.0, 0]) + 0.3 * unit(a - a.mean(0)))
    cap(p, rings[-1], BLACK, (0, 1, 0))
    a = np.linspace(0, 2 * np.pi, 8, endpoint=False) + np.pi / 8
    o = np.stack([np.cos(a), 0 * a, np.sin(a)], 1)
    for i in range(9):
        for j in range(3):
            c = np.array([(i - 4) * 0.0147, y0 - 0.0076, zc + (j - 1) * 0.0152])
            foot, top = c + o * 0.0058, c + o * 0.0034 + [0, 0.0042, 0]
            grid(p, np.stack([foot, top]), "lc_rain_light_lens", closed_v=True, N=np.stack([unit(o + [0, 0.25, 0]), unit(o * 0.6 + [0, 1.0, 0])]))
            cap(p, top, "lc_rain_light_lens", (0, 1, 0))
    cap(p, box(0.0697, 0.0267, y0 - 0.0008), "lamp_cover_glass", (0, 1, 0))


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
