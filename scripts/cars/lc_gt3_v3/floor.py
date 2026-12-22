"""The LC-GT3 v3's underside: the flat floor, the wheel arches' liners, and the dark strips behind the shut lines."""

import numpy as np

import form as F
from form import SIDEV, land
from panels import BASE, CARBON, DOOR
from skin import Part, cap, grid, plate
from smooth import path, polyline_resample, unit
from top import LOUVRE_X, LOUVRE_Y

CLEAR = 0.022           # the liner stands this far outside the opening's edge


def build(P, L):
    p = P["floor"] = Part("floor")
    half = path([(0.0, -1.715), (0.582, -1.715, "c"), (0.582, -0.950, "c"), (0.815, -0.940, "c"), (0.815, 0.965, "c"), (0.612, 0.975, "c"), (0.612, 1.285, "c"), (0.0, 1.285)], per=4)
    loop = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    plate(p, loop, lambda q: np.stack([q[:, 0], q[:, 1], np.full(len(q), 0.066)], 1), 0.010, CARBON, h=0.4, corner=0.02, edge_h=0.2, round_n=2)
    q = Part("liners")
    front_liner(q, L)
    rear_liner(q, L)
    P["liners"] = q.both()
    P["backing"] = backing(L)


def drum(p, end, x_in, a0, a1, open_above=False):
    """The round part of a wheel arch's inside, from angle a0 to a1. `open_above`: with the hole under the louvres"""
    c = F.ARCH[end]
    yc, zc = (-F.WHEEL_Y if end == "F" else F.WHEEL_Y) + c["dy"], F.HUB_Z[end] + c["dz"]
    r = c["r"] + CLEAR
    a = np.radians(np.linspace(a0, a1, 33))
    if open_above:
        a = np.sort(np.concatenate([a, np.arccos((np.array(LOUVRE_Y) - yc) / r)]))
    y, z = yc + r * np.cos(a), zc + r * np.sin(a)
    N = -np.stack([0 * y, np.cos(a), np.sin(a)], 1)
    xb = land(BASE, SIDEV, np.stack([y, z], 1))[:, 0] - 0.010
    if not open_above:
        grid(p, np.stack([np.stack([np.full(len(y), x_in), y, z], 1), np.stack([xb, y, z], 1)]), "liner_black", N=np.stack([N, N]))
        return np.stack([y, z], 1)
    xs = [np.full(len(y), x_in), np.full(len(y), LOUVRE_X[0]), np.minimum(LOUVRE_X[1], xb), xb]
    under = (y > LOUVRE_Y[0] - 1e-6) & (y < LOUVRE_Y[1] + 1e-6)
    for k, (x0, x1) in enumerate(zip(xs[:-1], xs[1:])):
        for part in ([slice(None)] if k != 1 else [slice(0, int(np.argmax(under)) + 1), slice(int(len(y) - np.argmax(under[::-1])) - 1, None)]):
            grid(p, np.stack([np.stack([x0[part], y[part], z[part]], 1), np.stack([x1[part], y[part], z[part]], 1)]), "liner_black", N=np.stack([N[part], N[part]]))
    return np.stack([y, z], 1)


def front_liner(p, L):
    """Behind the wheel the drum stops where the wing's edge leaves the opening: a roof runs on under that edge, and a wall
    turns the air out into the hollow along the door"""
    x_in, y_wall = 0.575, -0.943
    D = drum(p, "F", x_in, 52, 196, open_above=True)
    e = L["wing_trail"]
    y = np.r_[D[0, 0], np.linspace(e[0, 1] + 0.004, y_wall, 7)]
    z = np.r_[D[0, 1], np.interp(y[1:], e[:, 1], e[:, 2]) + 0.012]
    roof = np.stack([y, z], 1)
    xb = land(BASE, SIDEV, roof)[:, 0] - 0.008
    grid(p, np.stack([np.stack([np.full(8, x_in), y, z], 1), np.stack([xb, y, z], 1)]), "liner_black", out=(0, 0, -1))
    zz = np.linspace(z[-1], 0.071, 10)
    q = np.stack([np.full(10, y_wall), zz], 1)
    x = land(DOOR, SIDEV, q)[:, 0] - 0.002
    grid(p, np.stack([np.stack([np.full(10, x_in), q[:, 0], zz], 1), np.stack([x, q[:, 0], zz], 1)]), "liner_black", out=(0, -1, 0))
    ring = np.concatenate([[(y_wall, 0.071)], roof[::-1], D[1:], [(-1.732, 0.071)]])
    cap(p, np.stack([np.full(len(ring), x_in), ring[:, 0], ring[:, 1]], 1), "liner_black", (1, 0, 0))


def rear_liner(p, L):
    """Behind the wheel the arch is open to the back: its roof runs on under the quarter's edge to the tail panel"""
    x_in = 0.622
    D = drum(p, "R", x_in, 52, 205)
    e = L["quarter_low"]
    y = np.r_[D[0, 0], np.linspace(e[0, 1] + 0.004, 2.092, 13)]
    z = np.r_[D[0, 1], np.interp(y[1:], e[:, 1], e[:, 2]) + 0.012]
    xb = land(BASE, SIDEV, np.stack([y, z], 1))[:, 0] - 0.008
    grid(p, np.stack([np.stack([np.full(len(y), x_in), y, z], 1), np.stack([xb, y, z], 1)]), "liner_black", out=(0, 0, -1))
    k = y < 1.75
    ring = np.concatenate([[(1.75, 0.071), (1.75, float(np.interp(1.75, y, z)))], np.stack([y[k], z[k]], 1)[::-1], D[1:], [(0.968, 0.071)]])
    cap(p, np.stack([np.full(len(ring), x_in), ring[:, 0], ring[:, 1]], 1), "liner_black", (1, 0, 0))


def backing(L):
    """A dark strip under every shut line, so no gap shows daylight"""
    p = Part("backing")
    outer = ("bonnet_side", "cowl_corner", "screen_side", "pillar_foot", "rear_side", "clip", "door_front", "door_rear", "pillar_rear", "deck_side", "dlo_top", "dlo_foot", "bonnet_front",
             "bonnet_rear", "screen_foot", "screen_top", "rear_top", "rear_foot", "lip_in", "lip_out", "quarter_rear")
    q = Part("half")
    for form, names in ((BASE, outer), (DOOR, ("door_front_low", "door_rear_low"))):
        for name in names:
            P = polyline_resample(L[name], spacing=0.05)
            n = form.normal(P)
            o = unit(np.cross(unit(np.gradient(P, axis=0)), n)) * 0.012
            grid(q, np.stack([P - n * 0.0145 - o, P - n * 0.0145 + o]), "liner_black", N=np.stack([n, n]))
    p.merge(q.both())
    return p
