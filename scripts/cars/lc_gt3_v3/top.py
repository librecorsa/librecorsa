"""
What sits in the LC-GT3 v3's upper surfaces: the bonnet's exits and louvres, the vents over the front wheels, the cowl
with its wiper, and the roof's escape hatch.

The radiator's air comes up through the two big exits; the engine bay's heat leaves by the louvres behind them; the
slats over the front wheels let the pressure out of the wheel arches.
"""
import numpy as np

import form as F
from form import ARC, RIM, TOPV, land, line
from panels import BASE, BLACK, CARBON, GAP, PAINT
from parts import along, fasteners, fin, flat_loop, lip, louvres, recess
from skin import Part, cap, panel, plate, tube
from smooth import path, step, unit

MIRROR = np.array([-1.0, 1.0, 1.0])


def exit_front(x):
    return -1.770 + 0.10 * x + 0.32 * x * x


def exit_rear(x):
    return -1.455 + 0.16 * x


def exit_loop():
    x = np.linspace(0.052, 0.395, 12)
    xr = np.linspace(0.445, 0.052, 12)
    return land(BASE, TOPV, np.concatenate([np.stack([x, exit_front(x)], 1), np.stack([xr, exit_rear(xr)], 1)]))


def heat_loop():
    return line(BASE, TOPV, [("top", 0.250, -1.225, "c"), ("top", 0.505, -1.165, "c"), ("top", 0.490, -0.890, "c"), ("top", 0.300, -0.930, "c"), ("top", 0.250, -1.225, "c")])[:-1]


def arch_loop():
    return line(BASE, RIM, [("top", 0.752, -1.640, "c"), ("top", 0.890, -1.590, "c"), ("top", 0.912, -1.35), ("top", 0.902, -1.110, "c"), ("top", 0.765, -1.080, "c"),
                            ("top", 0.752, -1.35), ("top", 0.752, -1.640, "c")])[:-1]


def hatch_loop():
    half = [(0.0, 0.250), (0.245, 0.262, "c"), (0.262, 0.48), (0.235, 0.720, "c"), (0.0, 0.732)]
    P = path(half, per=8)
    return land(BASE, TOPV, np.concatenate([P, (P[::-1] * [-1, 1])[1:-1]]))


def holes(L):
    e, h, a = exit_loop(), heat_loop(), arch_loop()
    return {"bonnet": ([e, e * MIRROR, h, h * MIRROR], [(0.0, 0.0045, 0.014)] * 2 + [(0.0, 0.0030, 0.012)] * 2),
            "wing": ([a], [(0.0, 0.0030, 0.012)]),
            "roof": ([hatch_loop()], [(GAP, 0.0022, 0.012)])}


def build(P, L):
    p = Part("bonnet_openings")
    radiator_exit(p)
    h = heat_loop()
    recess(p, TOPV, h, lambda q: np.full(len(q), 0.050), "liner_black", corner=0.018)
    louvres(p, TOPV, h, 1, 6, 0.016, 0.022, CARBON, corner=0.018)
    P["bonnet_openings"] = p.both()

    p = Part("arch_louvres")
    a = arch_loop()
    recess(p, RIM, a, lambda q: np.full(len(q), 0.030), "liner_black", corner=0.012)
    louvres(p, RIM, a, 0, 8, 0.016, 0.021, CARBON, corner=0.012)
    P["arch_louvres"] = p.both()

    p = P["hatch"] = Part("roof_hatch")
    panel(p, BASE, ARC, [hatch_loop()], PAINT, gap=GAP, r=0.0022, flange=0.012, corner=0.030)
    fasteners(p, BASE, land(BASE, TOPV, np.array([[s * x, y] for s in (1, -1) for x, y in ((0.215, 0.295), (0.208, 0.688))])))
    wiper(P)


def radiator_exit(p):
    e = exit_loop()
    share = lambda q: np.clip((q[:, 1] - exit_front(np.abs(q[:, 0]))) / (exit_rear(np.abs(q[:, 0])) - exit_front(np.abs(q[:, 0]))), 0, 1)
    depth = lambda q: 0.010 + 0.150 * (1 - share(q)) ** 1.7
    shift = lambda q: np.stack([0 * q[:, 0], -0.050 * (1 - share(q)) ** 2, 0 * q[:, 0]], 1)
    floor = recess(p, TOPV, e, depth, CARBON, "liner_black", shift=shift, corner=0.018)
    # fins that keep the flow straight, standing on the ramp
    for x in (0.135, 0.222, 0.310):
        y = np.linspace(exit_front(x) + 0.004, exit_rear(x) - 0.055, 9)
        fan = x + 0.10 * (y - y[0]) * (x / 0.3)
        q = np.stack([fan, y], 1)
        top, low = land(BASE, TOPV, q)[:, 1:] - [0, 0.009], floor(q)[:, 1:] - [0, 0.004]
        fin(p, np.concatenate([low, top[::-1]]), x, 0.0045, CARBON, bend=lambda yy, zz, y0=y[0], x0=x: 0.10 * (yy - y0) * (x0 / 0.3), corner=0.010)
    # a small upstand ahead of the exit, that pulls the air out
    x = np.linspace(0.075, 0.375, 14)
    lip(p, BASE, land(BASE, TOPV, np.stack([x, exit_front(x) - 0.0075], 1)), [0.004, 0.013, 0.014, 0.013, 0.004], 0.0035, CARBON, lean=(0, 0.35, 0))


def wiper(P):
    """One arm, parked across the foot of the screen"""
    p = P["wiper"] = Part("wiper")
    off = lambda x, y, d: land(BASE, TOPV, np.array([[x, y]]))[0] + BASE.normal(land(BASE, TOPV, np.array([[x, y]])))[0] * d
    root = off(0.045, -0.652, 0.004)
    tube(p, [root - [0, 0, 0.012], root + [0, 0, 0.022]], 0.013, BLACK, segs=14)
    keys = [(0.045, -0.652, 0.024), (0.052, -0.600, 0.034), (0.066, -0.50, 0.030), (0.090, -0.345, 0.024)]
    from smooth import curve
    arm = curve([off(*k) for k in keys], 6)
    tube(p, arm, np.linspace(0.0075, 0.0045, len(arm)), BLACK, segs=8)
    a, b = (0.052, -0.585), (0.150, -0.045)
    t = np.linspace(0, 1, 20)
    xy = np.stack([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], 1)
    S = land(BASE, TOPV, xy)
    N = BASE.normal(S)
    tube(p, S + N * 0.0125, 0.0050 * np.minimum(1, 0.5 + np.minimum(t, 1 - t) * 12), BLACK, segs=8)
    side = unit(np.cross(N, np.gradient(S, axis=0)))
    from skin import grid
    for s in (1, -1):
        grid(p, np.stack([S + N * 0.010 + side * 0.0016 * s, S + N * 0.0005 + side * 0.0006 * s]), BLACK, out=side * s)
