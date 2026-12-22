"""The LC-GT3 v3's underside: the flat floor, the wheel arches' liners, and the dark strips behind the shut lines."""
import math

import numpy as np

import form as F
from form import SIDEV, land
from panels import BASE, CARBON, DOOR
from skin import Part, cap, grid, plate
from smooth import path, polyline_resample, unit


def build(P, L):
    p = P["floor"] = Part("floor")
    half = path([(0.0, -1.735), (0.582, -1.735, "c"), (0.582, -0.950, "c"), (0.815, -0.940, "c"), (0.815, 0.965, "c"), (0.640, 0.975, "c"), (0.640, 1.115, "c"), (0.0, 1.115)], per=4)
    loop = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    plate(p, loop, lambda q: np.stack([q[:, 0], q[:, 1], np.full(len(q), 0.066)], 1), 0.010, CARBON, h=0.4, corner=0.02, edge_h=0.2, round_n=2)
    q = Part("liners")
    liner(q, "F", 0.575, -24, 196, (-0.948, 0.071), (-1.732, 0.071))
    liner(q, "R", 0.625, -24, 205, (1.748, 0.184), (0.968, 0.071))
    P["liners"] = q.both()
    P["backing"] = backing(L)


def liner(p, end, x_in, a0, a1, behind, ahead):
    """The inside of a wheel arch: a drum round the wheel from the inner wall to just inside the body's skin, running
    down at both ends to the floor (`behind` and `ahead`: y, z)"""
    c = F.ARCH[end]
    yc, zc = (-F.WHEEL_Y if end == "F" else F.WHEEL_Y) + c["dy"], F.HUB_Z[end] + c["dz"]
    r = c["r"] + 0.022
    a = np.radians(np.linspace(a0, a1, 45))
    y, z = yc + r * np.cos(a), zc + r * np.sin(a)
    N = -np.stack([0 * y, np.cos(a), np.sin(a)], 1)
    y, z = np.r_[behind[0], y, ahead[0]], np.r_[behind[1], z, ahead[1]]
    N = np.concatenate([N[:1], N, N[-1:]])
    q = np.stack([y, z], 1)
    xb = land(BASE, SIDEV, q)[:, 0] - 0.010
    if end == "F":          # behind the front wheel the arch opens into the exit
        xb = np.where(y > yc, land(DOOR, SIDEV, q)[:, 0] - 0.004, xb)
    G = np.stack([np.stack([x_in + (xb - x_in) * t, y, z], 1) for t in (0, 0.5, 1)])
    grid(p, G, "liner_black", N=np.tile(N, (3, 1, 1)))
    # the inner wall
    cap(p, np.stack([np.full(len(y), x_in), y, z], 1), "liner_black", (1, 0, 0))


def backing(L):
    """A dark strip under every shut line, so no gap shows daylight"""
    p = Part("backing")
    both = ("bonnet_side", "cowl_corner", "screen_side", "pillar_foot", "rear_side", "clip", "door_front", "door_rear", "wing_trail", "pillar_rear", "deck_side", "tail_low", "dlo_top",
            "dlo_foot", "sill_top")
    middle = ("bonnet_front", "bonnet_rear", "screen_foot", "screen_top", "rear_top", "rear_foot")
    q = Part("half")
    for name in both + middle:
        P = polyline_resample(L[name], spacing=0.03)
        n = BASE.normal(P)
        o = unit(np.cross(unit(np.gradient(P, axis=0)), n)) * 0.012
        grid(q, np.stack([P - n * 0.0145 - o, P - n * 0.0145 + o]), "liner_black", N=np.stack([n, n]))
    P = polyline_resample(L["door_front_low"], spacing=0.03)
    n = DOOR.normal(P)
    o = unit(np.cross(unit(np.gradient(P, axis=0)), n)) * 0.012
    grid(q, np.stack([P - n * 0.0145 - o, P - n * 0.0145 + o]), "liner_black", N=np.stack([n, n]))
    p.merge(q.both())
    return p
