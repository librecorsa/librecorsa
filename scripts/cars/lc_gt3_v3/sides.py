"""
The LC-GT3 v3's flanks: the exit behind the front wheel with its board and vanes, the floor's edge, the side exhausts,
the intake ahead of the rear wheel, the vent behind it, and the mirrors.

The front wheel throws its air into the hollow behind it; the board keeps that air off the ground and the vanes turn it
along the door. The intake feeds the rear brake; the slats behind the rear wheel let its arch breathe out.
"""
import numpy as np

import form as F
from form import RIM, RIMT, SIDEV, land, line
from panels import BASE, BLACK, CARBON, DOOR
from parts import across, duct, fin, flat_loop, lip, recess, shelves
from skin import Part, cap, grid, plate, tube
from smooth import Spline, curve, path, step, unit


def intake_loop():
    """A blade that stands along the rear arch, like the front corner's duct"""
    return line(BASE, RIM, [("side", 0.722, 0.372, "c"), ("side", 0.728, 0.470), ("side", 0.757, 0.580), ("side", 0.812, 0.690, "c"), ("side", 0.942, 0.712, "c"),
                            ("side", 0.886, 0.620), ("side", 0.856, 0.510), ("side", 0.846, 0.386, "c"), ("side", 0.722, 0.372, "c")])[:-1]


def outlet_loop():
    """Behind the rear wheel, from the arch right round the corner to the back"""
    return line(BASE, RIMT, [("side", 1.822, 0.272, "c"), ("side", 1.834, 0.355), ("side", 1.822, 0.434, "c"), ("side", 1.900, 0.456), ("rear", 0.915, 0.476),
                             ("rear", 0.800, 0.484, "c"), ("rear", 0.768, 0.425), ("rear", 0.792, 0.364, "c"), ("rear", 0.900, 0.316), ("side", 1.880, 0.286), ("side", 1.822, 0.272, "c")])[:-1]


def pipes_loop():
    return line(BASE, RIM, [("side", 0.585, 0.099, "c"), ("side", 0.575, 0.153, "c"), ("side", 0.825, 0.153, "c"), ("side", 0.815, 0.099, "c"), ("side", 0.585, 0.099, "c")])[:-1]


def holes(L):
    fl = np.array([-1, 1, 1])
    o = outlet_loop()
    return {"quarter": ([intake_loop()], [(0.0, 0.0050, 0.016)]),
            "tail": ([o, o * fl], [(0.0, 0.0030, 0.014)] * 2),
            "sill": ([pipes_loop()], [(0.0, 0.0025, 0.012)])}


def build(P, L):
    p = Part("side_aero")
    exit_board(p)
    skirt(p)
    exhausts(p)
    intake(p)
    outlet(p)
    P["side_aero"] = p.both()
    p = Part("mirrors")
    mirror(p)
    P["mirrors"] = p.both()


BOARD_TOP = Spline([-0.930, -0.86, -0.76, -0.64, -0.55, -0.48], [0.378, 0.338, 0.268, 0.204, 0.176, 0.164])
TRAIL = Spline([-0.95, -0.90, -0.78, -0.60, -0.462], [0.486, 0.508, 0.555, 0.618, 0.655])


def exit_board(p):
    """The board flush with the car's side below the exit, and the vanes that fan out between it and the wing's edge"""
    y = np.linspace(-0.930, -0.500, 24)
    outline = np.concatenate([[(-0.500, 0.070), (-0.934, 0.070), (-0.940, 0.22)], np.stack([y, BOARD_TOP(y)], 1)])
    on = lambda q: land(BASE, SIDEV, q) - BASE.normal(land(BASE, SIDEV, q)) * 0.0035
    plate(p, outline, on, 0.0065, CARBON, h=0.07, corner=0.010, angle=9)
    # it stands on struts out from the hollow's skin
    for y, z in ((-0.86, 0.20), (-0.72, 0.150)):
        a, b = land(DOOR, SIDEV, np.array([[y, z]]))[0], land(BASE, SIDEV, np.array([[y, z]]))[0]
        tube(p, [a - [0.004, 0, 0], b - [0.006, 0, 0]], 0.0055, "steel_dark", segs=8)
    # each vane's root lies on the hollow's skin and its edge on the car's side, so it fades away where the two meet
    for share, y0, y1 in ((0.27, -0.915, -0.535), (0.52, -0.922, -0.515), (0.77, -0.915, -0.500)):
        length = y1 - y0

        def embed(q, share=share, y0=y0):
            y = y0 + q[:, 0]
            z = BOARD_TOP(y) * (1 - share) + TRAIL(y) * share
            u = q[:, 1] / 0.12
            A, B = land(DOOR, SIDEV, np.stack([y, z], 1)), land(BASE, SIDEV, np.stack([y, z], 1))
            return np.stack([A[:, 0] + (B[:, 0] - A[:, 0] - 0.007) * u, y, z - 0.006 * u], 1)
        plate(p, path([(0.0, -0.006, "c"), (0.008, 0.07), (0.045, 0.12, "c"), (length * 0.6, 0.12), (length, 0.12, "c"), (length, -0.006, "c")], per=5), embed, 0.0045, CARBON,
              h=0.07, corner=0.008, angle=9)


def skirt(p):
    """The floor's edge along the side: a flat board with its rim turned up, ending in a fence ahead of the rear tyre"""
    half = path([(0.80, -0.945, "c"), (0.955, -0.940), (1.000, -0.905, "c"), (1.010, -0.55), (0.990, 0.0), (0.985, 0.50), (1.000, 0.90), (0.990, 0.962, "c"), (0.80, 0.970, "c")], per=6)

    def edge(y):
        return np.interp(y, [-0.94, -0.905, -0.55, 0.0, 0.50, 0.90, 0.962], [0.985, 1.000, 1.010, 0.990, 0.985, 1.000, 0.992])

    def embed(q):
        d = np.maximum(edge(q[:, 1]) - q[:, 0], 0)
        z = 0.0665 + 0.016 * step(d, 0.034, 0.0)
        return np.stack([q[:, 0], q[:, 1], z], 1)
    plate(p, half, embed, 0.009, CARBON, h=0.10, corner=0.012, angle=8)
    fence = path([(0.770, 0.072, "c"), (0.82, 0.098), (0.885, 0.142), (0.950, 0.172, "c"), (0.958, 0.12), (0.955, 0.072, "c")], per=5)
    fin(p, fence, 0.0, 0.0055, CARBON, bend=lambda y, z: edge(y) - 0.012 + 0.10 * np.maximum(z - 0.10, 0), corner=0.010)


def exhausts(p):
    L = pipes_loop()
    duct(p, RIM, L, (-1, -0.25, 0.0), 0.085, BLACK, taper=0.03, start=0.012, inset=0.0025, corner=0.012, back_material="liner_black")
    for y in (0.645, 0.752):
        mouth = land(BASE, SIDEV, np.array([[y, 0.126]]))[0]
        d = unit(np.array([0.86, 0.50, 0.0]))
        back = np.array([0.0, 0.0, 1.0])
        th = np.linspace(0, 2 * np.pi, 36, endpoint=False)
        u, v = np.array([-d[1], d[0], 0.0]), back

        def ring(s, a, b):
            c = mouth + d * s
            R = c + a * np.cos(th)[:, None] * u + b * np.sin(th)[:, None] * v
            # cut flush with the car's side
            return R + d * (((mouth[0] - 0.004 - R[:, 0]) / d[0])[:, None] if s == 0 else 0)
        grid(p, np.stack([ring(0, 0.0345, 0.0225), ring(-0.11, 0.0345, 0.0225)]), "exhaust_titanium", closed_v=True, out=(np.cos(th)[:, None] * u + np.sin(th)[:, None] * v)[None])
        grid(p, np.stack([ring(0, 0.0345, 0.0225), ring(0, 0.0318, 0.0198)]), "exhaust_titanium", closed_v=True, out=d)
        grid(p, np.stack([ring(0, 0.0318, 0.0198), ring(-0.11, 0.0318, 0.0198)]), "exhaust_titanium", closed_v=True, out=-(np.cos(th)[:, None] * u + np.sin(th)[:, None] * v)[None])
        cap(p, ring(-0.10, 0.0318, 0.0198), "liner_black", d)


def intake(p):
    """A hollow that deepens towards the wheel and goes in under its rear edge, behind a thin lip"""
    L = intake_loop()
    q = flat_loop(RIM, L, 0.012)

    ws = np.linspace(q[:, 1].min() + 0.012, q[:, 1].max() - 0.012, 40)
    ends = np.array([across(q, 1, w) for w in ws])

    def share(f):
        a, b = np.interp(f[:, 1], ws, ends[:, 0]), np.interp(f[:, 1], ws, ends[:, 1])
        return np.clip((f[:, 0] - a) / (b - a), 0, 1)
    recess(p, RIM, L, lambda f: 0.004 + 0.080 * step(share(f), -0.10, 1.05), CARBON, "liner_black", corner=0.012,
           shift=lambda f: np.stack([0 * f[:, 0], 0.030 * step(share(f), 0.3, 1.0), 0 * f[:, 0]], 1))
    shelves(p, RIM, L, 1, 2, 0.075, CARBON, proud=-0.010)
    run = line(BASE, RIM, [("side", 0.9405, 0.706), ("side", 0.8885, 0.620), ("side", 0.8585, 0.510), ("side", 0.8490, 0.394)])
    lip(p, BASE, run, [0.004, 0.012, 0.017, 0.012, 0.004], 0.0065, CARBON, lean=(0, -0.35, 0), root=0.012)


def outlet(p):
    L = outlet_loop()
    recess(p, RIMT, L, lambda q: np.full(len(q), 0.060), "liner_black", corner=0.014)
    shelves(p, RIMT, L, 1, 4, 0.050, CARBON, tilt=-0.018)


def mirror(p):
    """A door mirror: a pod with a flat foot and a cut-off back on a blade of an arm, its glass set in from the edge"""
    c = np.array([1.000, -0.300, 0.948])
    t = [0.0, 0.10, 0.25, 0.45, 0.70, 1.0]
    ys, w = Spline(t, [-0.098, -0.090, -0.070, -0.036, 0.006, 0.046]), Spline(t, [0.004, 0.044, 0.074, 0.093, 0.101, 0.102])
    up, low = Spline(t, [0.001, 0.018, 0.034, 0.045, 0.0505, 0.0505]), Spline(t, [0.002, 0.015, 0.025, 0.032, 0.0355, 0.0355])
    tt = np.linspace(0, 1, 22) ** 1.25
    th = np.linspace(0, 2 * np.pi, 56, endpoint=False)
    co, si = np.cos(th), np.sin(th)

    def ring(k):
        x = w(k) * np.sign(co) * np.abs(co) ** 0.56
        z = np.where(si > 0, up(k), low(k)) * np.sign(si) * np.abs(si) ** 0.66
        # the outer end is a little lower and further back than the inner one
        z = z * (1 - 0.16 * step(x, 0.0, 0.11)) - 0.006 * x / 0.1
        return np.stack([c[0] + x, c[1] + ys(k) + 0.20 * x + 0.10 * np.maximum(x, 0) ** 2 / 0.1, c[2] + z], 1)
    S = np.stack([ring(k) for k in tt])
    grid(p, S, "body_paint_accent", closed_v=True, out=S - S.mean(1, keepdims=True) + [0, -0.02, 0])
    cap(p, S[0], "body_paint_accent", (0, -1, 0))
    back = lambda a, b, dy: np.stack([S[-1][:, 0] * a + S[-1][:, 0].mean() * (1 - a), S[-1][:, 1] + dy, S[-1][:, 2] * b + S[-1][:, 2].mean() * (1 - b)], 1)
    r1, r2, r3 = back(0.985, 0.975, 0.0035), back(0.945, 0.91, 0.0035), back(0.94, 0.90, -0.006)
    grid(p, np.stack([S[-1], r1]), "body_paint_accent", closed_v=True, out=S[-1] - S[-1].mean(0) + [0, 0.05, 0])
    grid(p, np.stack([r1, r2]), BLACK, closed_v=True, out=(0, 1, 0))
    grid(p, np.stack([r2, r3]), BLACK, closed_v=True, out=-(r2 - r2.mean(0)))
    cap(p, r3, "mirror_glass", unit(np.array([-0.20, 1, 0])))
    # the arm: a flat blade from the door's shoulder, under the pod
    foot = land(BASE, SIDEV, np.array([[-0.268, 0.846]]))[0]
    mid, tip = np.array([0.925, -0.285, 0.885]), np.array([0.975, -0.305, 0.905])
    C = curve([foot - [0.02, 0, 0.006], foot + [0.012, -0.002, 0.008], mid, tip], 7)
    e = np.linspace(0, 2 * np.pi, 20, endpoint=False)
    chord = np.linspace(0.044, 0.032, len(C))
    S = np.stack([k + np.stack([0 * e, ch * np.cos(e) * (1 + 0.15 * np.cos(e)), 0.0075 * np.sin(e)], 1) for k, ch in zip(C, chord)])
    grid(p, S, CARBON, closed_v=True, out=S - S.mean(1, keepdims=True))
