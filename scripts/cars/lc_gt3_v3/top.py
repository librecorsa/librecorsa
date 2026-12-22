"""
What sits in the LC-GT3 v3's upper surfaces: the bonnet's two exits, the louvres over the front wheels, the wiper, and the
roof's escape hatch.

The radiator's and the engine bay's air comes up through the two big exits; the slats over the front wheels let the pressure
out of the wheel arches.
"""
import numpy as np

import form as F
from form import ARC, RIM, TOPV, land, line
from panels import BASE, BLACK, CARBON, GAP, PAINT
from parts import fasteners, fin, flat_loop, grow, lip, louvres, recess
from skin import Part, densify, grid, panel, tube
from smooth import curve, path, round_corners, unit

MIRROR = np.array([-1.0, 1.0, 1.0])
LOUVRE_X, LOUVRE_Y = (0.790, 0.858), (-1.560, -1.090)          # where the wheel arch's roof is open under the louvres


def exit_front(x):
    return -1.795 + 0.10 * x + 0.32 * x * x


def exit_rear(x):
    return -1.315 + 0.16 * x


def exit_flat():
    x = np.linspace(0.066, 0.385, 10)
    xr = np.linspace(0.452, 0.066, 10)
    q = np.concatenate([np.stack([x, exit_front(x)], 1), np.stack([xr, exit_rear(xr)], 1)])
    return densify(round_corners(q, 0.024), 0.03)


def exit_frame():
    """The outline of the carbon round an exit"""
    return grow(exit_flat(), 0.026)


def arch_loop():
    return line(BASE, RIM, [("top", 0.764, -1.610, "c"), ("top", 0.862, -1.574, "c"), ("top", 0.900, -1.46), ("top", 0.915, -1.32), ("top", 0.910, -1.18), ("top", 0.896, -1.074, "c"),
                            ("top", 0.782, -1.058, "c"), ("top", 0.772, -1.35), ("top", 0.764, -1.610, "c")])[:-1]


def hatch_loop():
    half = [(0.0, 0.250), (0.245, 0.262, "c"), (0.262, 0.48), (0.235, 0.720, "c"), (0.0, 0.732)]
    P = path(half, per=8)
    return land(BASE, TOPV, round_corners(np.concatenate([P, (P[::-1] * [-1, 1])[1:-1]]), 0.034, n=7))


def vent_loop():
    """The mouth of the cabin's vent in the hatch: flush with the roof, narrow in front and widening to the rear"""
    half = np.array([(0.0110, 0.300), (0.0135, 0.328), (0.0205, 0.354), (0.0320, 0.379), (0.0435, 0.401), (0.0500, 0.428)])
    x = curve(half, 3)
    return np.concatenate([x, x[::-1] * [-1, 1]])


def holes(L):
    e = land(BASE, TOPV, exit_frame())
    return {"bonnet": ([e, e * MIRROR], [(GAP, 0.0022, 0.012)] * 2),
            "wing": ([arch_loop()], [(0.0, 0.0030, 0.012)]),
            "roof": ([hatch_loop()], [(GAP, 0.0022, 0.012)])}


def build(P, L):
    p = Part("bonnet_openings")
    radiator_exit(p)
    P["bonnet_openings"] = p.both()
    p = Part("arch_louvres")
    wheel_louvres(p)
    P["arch_louvres"] = p.both()
    p = P["hatch"] = Part("roof_hatch")
    v = vent_loop()
    panel(p, BASE, ARC, [hatch_loop(), land(BASE, TOPV, v)], PAINT, corner=0, edges=[(GAP, 0.0022, 0.012), (0.0, 0.0016, 0.006)])
    deep = lambda q: 0.0004 + 0.0205 * np.clip((q[:, 1] - 0.300) / 0.122, 0, 1) ** 1.15
    floor = recess(p, TOPV, v, deep, CARBON, corner=0, start=0.003, h=0.02)
    x = np.linspace(-0.047, 0.047, 7)                              # the dark hole at its rear end
    q = np.stack([x, np.full(7, 0.4255)], 1)
    grid(p, np.stack([land(BASE, TOPV, q) - BASE.normal(land(BASE, TOPV, q)) * 0.0045, floor(q) + [0, 0, 0.0012]]), "liner_black", out=(0, -1.0, 0))
    fasteners(p, BASE, land(BASE, TOPV, np.array([[s * x, y] for s in (1, -1) for x, y in ((0.215, 0.295), (0.208, 0.688))])), segs=10)
    wiper(P)


def radiator_exit(p):
    """One exit: a carbon surround set a little under the paint, a ramp up from the radiator, two vanes the length of it"""
    frame, e = land(BASE, TOPV, exit_frame()), exit_flat()
    panel(p, BASE, TOPV, [frame, land(BASE, TOPV, e)], CARBON, corner=0, sink=0.0045, edges=[(GAP, 0.0015, 0.010), (0.0, 0.0050, 0.012)])
    share = lambda q: np.clip((q[:, 1] - exit_front(np.abs(q[:, 0]))) / (exit_rear(np.abs(q[:, 0])) - exit_front(np.abs(q[:, 0]))), 0, 1)
    depth = lambda q: 0.0220 + 0.160 * (1 - share(q)) ** 1.7
    shift = lambda q: np.stack([0 * q[:, 0], -0.050 * (1 - share(q)) ** 2, 0 * q[:, 0]], 1)
    floor = recess(p, TOPV, e, depth, CARBON, "liner_black", shift=shift, corner=0, start=0.008, h=0.05)
    for x in (0.168, 0.282):
        y = np.linspace(exit_front(x) + 0.010, exit_rear(x) - 0.004, 9)
        fan = 0.16 * x
        q = np.stack([x + fan * (y - y[0]), y], 1)
        top, low = land(BASE, TOPV, q)[:, 1:] - [0, 0.0065], floor(q)[:, 1:] - [0, 0.004]
        fin(p, np.concatenate([low, top[::-1]]), x, 0.0050, CARBON, bend=lambda yy, zz, y0=y[0], fan=fan: fan * (yy - y0), corner=0.002, h=0.12)
    # a small upstand ahead of the exit, that pulls the air out
    x = np.linspace(0.085, 0.368, 10)
    lip(p, BASE, land(BASE, TOPV, np.stack([x, exit_front(x) - 0.0085], 1)), [-0.003, 0.009, 0.012, 0.009, -0.003], 0.0035, CARBON, lean=(0, 0.35, 0), root=0.012)


def wheel_louvres(p):
    """Thin blades with open slots between them, over a shaft that goes down to the wheel arch. Each blade's front edge is
    tucked under the one before it, so straight from above the tyre stays covered"""
    a = arch_loop()
    louvres(p, RIM, a, 0, 9, 0.011, 0.034, CARBON, corner=0.012, thick=0.0028, drop=0.0020, end=0.55, down=(0, 0, -1), edge_h=0.018)
    q = grow(flat_loop(RIM, a, 0.012, h=0.04), -0.0015)
    top = land(BASE, RIM, q)
    c = F.ARCH["F"]
    r, yc, zc = c["r"] + 0.022, -F.WHEEL_Y + c["dy"], F.HUB_Z["F"] + c["dz"]
    low = np.stack([top[:, 0], top[:, 1], zc + np.sqrt(r * r - (top[:, 1] - yc) ** 2) - 0.002], 1)
    top = top - BASE.normal(top) * 0.004
    grid(p, np.stack([top, low]), "liner_black", closed_v=True, out=np.array([top[:, 0].mean(), top[:, 1].mean(), 0]) * [1, 1, 0] - top * [1, 1, 0])


def wiper(P):
    """One arm, parked across the foot of the screen"""
    p = P["wiper"] = Part("wiper")
    off = lambda x, y, d: land(BASE, TOPV, np.array([[x, y]]))[0] + BASE.normal(land(BASE, TOPV, np.array([[x, y]])))[0] * d
    root = off(0.045, -0.716, -0.016)
    tube(p, [root - [0, 0, 0.012], root + [0, 0, 0.036]], 0.0105, BLACK, segs=12)
    keys = [(0.045, -0.716, 0.018), (0.052, -0.625, 0.034), (0.066, -0.50, 0.030), (0.090, -0.345, 0.024)]
    arm = curve([off(*k) for k in keys], 5)
    tube(p, arm, np.linspace(0.0075, 0.0045, len(arm)), BLACK, segs=7)
    a, b = (0.052, -0.620), (0.150, -0.080)
    t = np.linspace(0, 1, 14)
    S = land(BASE, TOPV, np.stack([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], 1))
    N = BASE.normal(S)
    tube(p, S + N * 0.0125, 0.0050 * np.minimum(1, 0.5 + np.minimum(t, 1 - t) * 12), BLACK, segs=7)
    side = unit(np.cross(N, np.gradient(S, axis=0)))
    for s in (1, -1):
        grid(p, np.stack([S + N * 0.010 + side * 0.0016 * s, S + N * 0.0005 + side * 0.0006 * s]), BLACK, out=side * s)
