"""
The LC-GT3 v3's flanks: the exit behind the front wheel with its board and vanes, the floor's edge, the side exhausts,
the intake ahead of the rear wheel, the vent behind it, and the mirrors.

The front wheel throws its air into the hollow behind it; the board keeps that air off the ground and the vanes turn it
along the door. The intake feeds the rear brake; the slats behind the rear wheel let its arch breathe out.
"""
import numpy as np

import form as F
from form import RIM, RIMT, SIDEV, land, line
from panels import BASE, BLACK, CARBON, DOOR, PAINT
from parts import duct, fasteners, fin, flat_loop, grow, hexmesh, lip, louvres, recess
from skin import Part, cap, grid, loft, plate, tube
from smooth import curve, path, step, unit


def intake_loop():
    return line(BASE, RIM, [("side", 0.712, 0.478, "c"), ("side", 0.722, 0.590, "c"), ("side", 0.80, 0.632), ("side", 0.882, 0.660, "c"), ("side", 0.893, 0.55),
                            ("side", 0.872, 0.430, "c"), ("side", 0.79, 0.450), ("side", 0.712, 0.478, "c")])[:-1]


def outlet_loop():
    return line(BASE, RIMT, [("side", 1.826, 0.268, "c"), ("side", 1.836, 0.355), ("side", 1.826, 0.440, "c"), ("side", 1.90, 0.462), ("side", 1.972, 0.486, "c"),
                             ("side", 1.970, 0.40), ("side", 1.940, 0.300, "c"), ("side", 1.826, 0.268, "c")])[:-1]


def pipes_loop():
    return line(BASE, RIM, [("side", 0.660, 0.099, "c"), ("side", 0.650, 0.153, "c"), ("side", 0.905, 0.153, "c"), ("side", 0.895, 0.099, "c"), ("side", 0.660, 0.099, "c")])[:-1]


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


def exit_board(p):
    """The board flush with the car's side below the exit, and three vanes between the hollow and the outside"""
    outline = path([(-0.934, 0.070, "c"), (-0.940, 0.24), (-0.926, 0.372, "c"), (-0.880, 0.352), (-0.80, 0.292), (-0.68, 0.215), (-0.575, 0.178), (-0.500, 0.166, "c"),
                    (-0.500, 0.070, "c")], per=6)
    on = lambda q: land(BASE, SIDEV, q) - BASE.normal(land(BASE, SIDEV, q)) * 0.0035
    plate(p, outline, on, 0.0065, CARBON, h=0.07, corner=0.010, angle=9)
    # it stands on struts out from the hollow's skin
    for y, z in ((-0.86, 0.20), (-0.70, 0.155)):
        a, b = land(DOOR, SIDEV, np.array([[y, z]]))[0], land(BASE, SIDEV, np.array([[y, z]]))[0]
        tube(p, [a - [0.004, 0, 0], b - [0.006, 0, 0]], 0.0055, "steel_dark", segs=8)
    # the vanes: root on the hollow's skin, tip on the body's line, each shorter than the one above
    for z0, y0, y1, up in ((0.372, -0.905, -0.660, 0.030), (0.445, -0.915, -0.600, 0.034), (0.518, -0.915, -0.560, 0.036)):
        length = y1 - y0

        def embed(q, z0=z0, y0=y0, length=length, up=up):
            y = y0 + q[:, 0]
            t = np.clip(q[:, 0] / length, -0.05, 1.05)
            z = z0 + up * np.sin(np.pi * np.clip(t, 0, 1) * 0.62) + 0.02 * t
            A, B = land(DOOR, SIDEV, np.stack([y, z], 1)), land(BASE, SIDEV, np.stack([y, z], 1))
            u = q[:, 1] / 0.12
            X = A[:, 0] - 0.004 + (B[:, 0] - A[:, 0] - 0.004) * u
            return np.stack([X, y, z - 0.010 * u], 1)
        plate(p, path([(0.0, 0.0, "c"), (0.006, 0.07), (0.030, 0.12, "c"), (length * 0.6, 0.12), (length, 0.12, "c"), (length, 0.0, "c")], per=5), embed, 0.0050, CARBON,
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
    fence = path([(0.690, 0.072, "c"), (0.76, 0.100), (0.86, 0.150), (0.945, 0.176, "c"), (0.958, 0.12), (0.955, 0.072, "c")], per=5)
    fin(p, fence, 0.0, 0.0055, CARBON, bend=lambda y, z: edge(y) - 0.012 + 0.10 * np.maximum(z - 0.10, 0), corner=0.010)


def exhausts(p):
    L = pipes_loop()
    duct(p, RIM, L, (-1, -0.25, 0.0), 0.085, "steel_dark", taper=0.03, start=0.012, inset=0.0025, corner=0.012, back_material="liner_black")
    for y in (0.722, 0.832):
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
    q = RIM.flat(L)
    a, b = q[:, 0].min(), q[:, 0].max()
    depth = lambda f: 0.004 + 0.070 * step(f[:, 0], a - 0.02, b + 0.02)
    recess(p, RIM, L, depth, CARBON, "liner_black", corner=0.012,
           shift=lambda f: np.stack([0 * f[:, 0], 0.030 * step(f[:, 0], a + 0.04, b), 0 * f[:, 0]], 1))
    run = line(BASE, RIM, [("side", 0.8885, 0.655), ("side", 0.8985, 0.55), ("side", 0.8785, 0.435)])
    lip(p, BASE, run, [0.005, 0.016, 0.018, 0.016, 0.005], 0.0045, CARBON, lean=(0, -0.45, 0))


def outlet(p):
    L = outlet_loop()
    recess(p, RIMT, L, lambda q: np.full(len(q), 0.045), "liner_black", corner=0.012)
    louvres(p, RIMT, L, 0, 4, 0.052, 0.024, CARBON, margin=0.026)


def mirror(p):
    """A door mirror: a pod drawn out like a drop on a flat arm, its glass set in from the edge"""
    c = np.array([0.995, -0.300, 0.945])
    ys = np.array([-0.082, -0.078, -0.066, -0.046, -0.020, 0.010, 0.036, 0.050])
    w = np.array([0.012, 0.030, 0.050, 0.068, 0.082, 0.090, 0.093, 0.093])
    h = np.array([0.008, 0.018, 0.030, 0.041, 0.049, 0.053, 0.0545, 0.0545])
    th = np.linspace(0, 2 * np.pi, 44, endpoint=False)
    from smooth import Spline
    t = np.linspace(0, 1, len(ys))
    tt = np.linspace(0, 1, 20)
    ys, w, h = Spline(t, ys)(tt), Spline(t, w)(tt), Spline(t, h)(tt)
    co, si = np.cos(th), np.sin(th)
    ring = lambda a, b, y: np.stack([c[0] + a * np.sign(co) * np.abs(co) ** 0.72 + 0.012 * (y / 0.08), np.full(len(th), c[1] + y) + 0.16 * (a * co) * 0,
                                     c[2] + b * np.sign(si) * np.abs(si) ** 0.80 - 0.004 * co], 1)
    S = np.stack([ring(a, b, y) for a, b, y in zip(w, h, ys)])
    # toe it in: the outer end sits a little further back
    S[..., 1] += 0.16 * (S[..., 0] - c[0])
    grid(p, S, "body_paint_accent", closed_v=True, out=S - S.mean(1, keepdims=True) + [0, -0.02, 0])
    cap(p, S[0], "body_paint_accent", (0, -1, 0))
    back = lambda a, b, dy: np.stack([S[-1][:, 0] * a + S[-1][:, 0].mean() * (1 - a), S[-1][:, 1] + dy, S[-1][:, 2] * b + S[-1][:, 2].mean() * (1 - b)], 1)
    r1, r2, r3 = back(0.985, 0.975, 0.0035), back(0.945, 0.91, 0.0035), back(0.94, 0.90, -0.006)
    grid(p, np.stack([S[-1], r1]), "body_paint_accent", closed_v=True, out=S[-1] - S[-1].mean(0) + [0, 0.05, 0])
    grid(p, np.stack([r1, r2]), BLACK, closed_v=True, out=(0, 1, 0))
    grid(p, np.stack([r2, r3]), BLACK, closed_v=True, out=-(r2 - r2.mean(0)))
    cap(p, r3, "mirror_glass", unit(np.array([-0.16, 1, 0])))
    # the arm: a flat blade from the door's shoulder, under the pod
    foot = land(BASE, SIDEV, np.array([[-0.268, 0.846]]))[0]
    mid, tip = np.array([0.925, -0.285, 0.885]), np.array([0.975, -0.305, 0.905])
    C = curve([foot - [0.02, 0, 0.006], foot + [0.012, -0.002, 0.008], mid, tip], 7)
    e = np.linspace(0, 2 * np.pi, 20, endpoint=False)
    chord = np.linspace(0.044, 0.032, len(C))
    S = np.stack([k + np.stack([0 * e, ch * np.cos(e) * (1 + 0.15 * np.cos(e)), 0.0075 * np.sin(e)], 1) for k, ch in zip(C, chord)])
    grid(p, S, CARBON, closed_v=True, out=S - S.mean(1, keepdims=True))
