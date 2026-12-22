"""
The cabin's inside skin: the roof and its pillars, the side of the footwells, floor, sills, the bulkheads before and behind,
and the black bands round the glass as they look from inside. Together with the doors (cabin_doors.py) they close the cabin:
every line of sight from the driver's eye ends on one of these or goes out through a window.
"""
import numpy as np

import blocks as K
import trim_sheet as D
from form import ARC, SIDEV, TOPV, land, line
from panels import BASE, DOOR, chain, chain_open, quarter_window, screen_band, shrink, side_band, split_at, whole
from parts import grow
from skin import Part, grid
from smooth import curve, polyline_resample, unit
from top import hatch_loop

FLOOR_Z, FIREWALL_Y, BULKHEAD_Y, SHELF_Z = 0.105, -0.935, 0.880, 0.800
SKIN, DOOR_SKIN = 0.018, 0.030           # how far under the paint the roof's lining is, and the door's
SHELF = np.array([(0.940, BULKHEAD_Y, SHELF_Z), (0.930, 1.10, 0.812), (0.900, 1.40, 0.845), (0.860, 1.58, 0.880), (0.500, 1.645, 0.922), (0.460, 1.66, 0.930)])      # over the fuel cell


def build(P, L):
    p = P["cabin_shell"] = Part("interior_shell")
    roof(p, L)
    bands(p, L)
    sides(p, L)
    tub(p)


def roof(p, L):
    """Roof, windscreen pillars and rear pillars in one, with the hatch let into it"""
    first = len(p.V)
    half = chain_open(L["screen_top"], L["screen_side"][::-1], L["pillar_foot"], L["dlo_top"], L["pillar_rear"], L["rear_side"][::-1], L["rear_top"][::-1])
    K.lining(p, BASE, ARC, [whole(half), hatch_loop()], SKIN, K.CARBON)
    h = land(BASE, TOPV, grow(hatch_loop()[:, :2], 0.014))
    K.lining(p, BASE, ARC, [h], SKIN + 0.005, K.CARBON)
    K.unwrapped(p, first)
    K.reveal(p, BASE, np.concatenate([h, h[:1]]), SKIN - 0.001, SKIN + 0.005, K.CARBON)
    for s in (1, -1):
        f = np.array([s, 1.0, 1.0])
        for name, step, high in (("screen_side", 0.020, 0.003), ("dlo_top", 0.020, 0.003), ("rear_side", 0.020, 0.003), ("pillar_foot", 0.006, 0.007)):
            q = polyline_resample(L[name], spacing=step)
            n = BASE.normal(q)
            A, B = (q - n * high) * f, (q - n * (SKIN + 0.001)) * f
            K.bridge(p, A, B, K.CARBON)
    for run in (L["screen_top"], L["rear_top"]):
        q = np.concatenate([run[::-1] * [-1, 1, 1], run[1:]])
        K.reveal(p, BASE, q, 0.003, SKIN, K.CARBON)


def bands(p, L):
    """The printed black bands of the glass, from inside. The windscreen's is deep along the top, against the sun"""
    screen = whole(chain_open(L["screen_top"], L["screen_side"][::-1], L["screen_foot"][::-1]))
    K.lining(p, BASE, TOPV, [screen, shrink(BASE, TOPV, screen, screen_band(L))], 0.0045, K.BLACK)
    down = split_at(L["screen_side"], 0.012)
    edge = line(BASE, TOPV, [("top", float(down[1][0, 0]), 0.012), ("top", 0.42, -0.012), ("top", 0.22, -0.026), ("top", 0.0, -0.030)])
    K.lining(p, BASE, TOPV, [whole(chain_open(L["screen_top"], down[1][::-1], edge)[:-1])], 0.0050, K.BLACK)
    rear = whole(chain_open(L["rear_top"], L["rear_side"], L["rear_foot"][::-1]))
    K.lining(p, BASE, TOPV, [rear, shrink(BASE, TOPV, rear, 0.028)], 0.0045, K.BLACK)
    # the door's window, and the closed panel behind it
    top, foot = L["dlo_top"], L["dlo_foot"]
    t0, f0 = split_at(top, 0.520), split_at(foot, 0.555)
    front = chain(t0[0], line(BASE, ARC, [("side", *t0[0][-1][1:]), ("side", *f0[0][-1][1:])]), f0[0][::-1])
    q = Part("half")
    K.lining(q, BASE, ARC, [front, shrink(BASE, ARC, front, side_band)], 0.0045, K.BLACK)
    rear = chain(t0[1], f0[1][::-1], line(BASE, ARC, [("side", *f0[0][-1][1:]), ("side", *t0[0][-1][1:])]))
    first = len(q.V)
    out = shrink(BASE, ARC, quarter_window(L), 0.024)
    K.lining(q, BASE, ARC, [rear, out], 0.034, K.CARBON)
    K.unwrapped(q, first)
    outlet(q, out)
    K.reveal(q, BASE, line(BASE, ARC, [("side", *t0[0][-1][1:]), ("side", *f0[0][-1][1:])]), 0.003, 0.034, K.CARBON)
    for run in (t0[1], f0[1]):
        K.reveal(q, BASE, run, 0.010, 0.034, K.CARBON)
    p.merge(q.both())


def outlet(q, loop):
    """Where the cabin's air leaves through the louvres behind the door (sides.py), from inside: a screwed frame, a honeycomb in it, and the dark
    duct behind that"""
    inner = shrink(BASE, ARC, loop, 0.012)
    outer = land(BASE, ARC, grow(ARC.flat(inner), 0.018))
    K.lining(q, BASE, ARC, [outer, inner], 0.0375, K.NYLON)
    for k, a, b in ((outer, 0.0375, 0.033), (inner, 0.0375, 0.026)):
        K.reveal(q, BASE, np.concatenate([k, k[:1]]), b, a, K.NYLON)
    K.lining(q, BASE, ARC, [inner], 0.0335, "grille_mesh_sheet")
    K.lining(q, BASE, ARC, [inner], 0.0268, K.BLACK)
    ring = polyline_resample(np.concatenate([outer, outer[:1]]), spacing=0.085)[:-1]
    mid = land(BASE, ARC, ARC.flat(ring) + (ARC.flat(inner).mean(0) - ARC.flat(ring)) * 0.045)
    n = BASE.normal(mid)
    for c, m in zip(mid - n * 0.0375, -n):
        x = unit(np.cross(m, [0, 1.0, 0]))
        K.stud(q, c, np.stack([x, m, np.cross(x, m)], 1), 0.0042, 0.0016, "socket_black", 8, "dark")


def sides(p, L):
    """Beside the footwells ahead of the doors, and behind the doors to the bulkhead and along the shelf"""
    q = Part("half")
    K.sheet(q, DOOR, SIDEV, np.linspace(FIREWALL_Y, -0.28, 12), np.linspace(FLOOR_Z, 0.835, 14), 0.036, K.TUBS)
    K.sheet(q, DOOR, SIDEV, np.linspace(0.520, 0.930, 8), np.linspace(FLOOR_Z, 0.830, 14), 0.036, K.TUBS)
    # up to the foot of the closed panel and of the rear screen's pillar
    run = np.concatenate([split_at(L["dlo_foot"], 0.52)[1], L["pillar_rear"][1:]])
    run = polyline_resample(run, spacing=0.05)
    rows = []
    for k in np.linspace(0, 1, 5):
        z = 0.76 + (0.84 - 0.76) * k
        A = land(BASE, SIDEV, np.stack([run[:, 1], np.full(len(run), z)], 1))
        rows.append(A - BASE.normal(A) * 0.036)
    # over the panels' own folded edges, and up past the pillar's lining, so no light comes between
    rows += [run - BASE.normal(run) * d - [s, 0, 0] for d, s in ((SKIN + 0.016, 0.004), (SKIN - 0.004, 0.016))]
    G = np.stack(rows)
    K.draped(q, G, K.TUBS, out=np.array([0, 1.0, 0.9]) - G)
    # what hangs from the glass at the foot of the windscreen and its pillar, down behind the dash
    beside = chain_open(L["pillar_foot"], split_at(L["dlo_foot"], -0.24)[0][1:])
    for run, material in ((L["screen_foot"], K.BLACK), (beside, K.CARBON)):
        run = polyline_resample(run, spacing=0.012 if material == K.BLACK else 0.008)
        n = BASE.normal(run)
        inward = unit(np.array([0, 0.2, 0]) - run * [1, 1, 0])
        if material == K.CARBON:                    # round the pillar's foot, square to the gap there, so that it stays behind the roof's edge
            up = unit(np.cross(n, np.gradient(run, axis=0)))
            up = up * np.where(up @ [0, 0.5, 1.0] < 0, -1.0, 1.0)[:, None]
            far = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(run, axis=0), axis=1))]
            end = np.linalg.norm(np.diff(L["pillar_foot"], axis=0), axis=1).sum()
            inward = unit(inward + (up - inward) * np.interp(far, [0.004, 0.018, end - 0.018, end - 0.004], [0.0, 1.0, 1.0, 0.0])[:, None])
        run = run + inward * 0.005
        deep = np.interp(run[:, 0], [0.715, 0.735], [0.060, DOOR_SKIN])[:, None]         # (deep by the cage's leg, then into the door's own lining)
        K.bridge(q, run - n * 0.0012, run - n * (deep if material == K.CARBON else 0.095), material)
    foot = polyline_resample(L["rear_foot"], spacing=0.02)
    K.bridge(q, foot - [0, 0.003, 0.0015], foot - [0, 0.003, 0.070], K.BLACK)
    # the box sill, that the cage stands on, and the rough strip on it where the driver climbs in
    y = np.linspace(FIREWALL_Y, BULKHEAD_Y, 12)
    prof = np.array([(0.880, 0.222), (0.720, 0.222), (0.698, 0.216), (0.690, 0.200), (0.682, FLOOR_Z)])
    G = np.stack([np.stack([np.full(12, x), y, np.full(12, z)], 1) for x, z in prof])
    K.draped(q, G, K.TUBS, out=(-1, 0, 1))
    y = np.linspace(-0.300, 0.420, 7)
    for x in (0.752, 0.790):
        G = np.stack([np.stack([np.full(7, x + d), y, np.full(7, 0.2226)], 1) for d in (-0.016, 0.016)])
        q.U[len(q.V)] = np.concatenate([D.strip("grit", y, k) for k in (0, 1)])
        grid(q, G, K.DETAIL, out=(0, 0, 1))
    p.merge(q.both())


def tub(p):
    """Floor, bulkheads, and the shelf over the fuel cell behind the seats"""
    x = 0.700
    y = np.linspace(FIREWALL_Y, BULKHEAD_Y, 5)
    grid(p, np.stack([np.stack([np.full(5, s * x), y, np.full(5, FLOOR_Z)], 1) for s in (1, -1)]), K.TUBS, out=(0, 0, 1))
    W0, z = 0.930, np.linspace(FLOOR_Z, 0.780, 4)
    grid(p, np.stack([np.stack([np.full(4, s * W0), np.full(4, FIREWALL_Y), z], 1) for s in (1, -1)]), K.TUBS, out=(0, 1, 0))
    z = np.linspace(FLOOR_Z, SHELF_Z, 4)
    grid(p, np.stack([np.stack([np.full(4, s * W0), np.full(4, BULKHEAD_Y), z], 1) for s in (1, -1)]), K.TUBS, out=(0, -1, 0))
    # the shelf's edge is rounded over, then it climbs to the rear screen
    K.draped(p, np.stack([SHELF * [s, 1, 1] for s in (1, -1)]), K.TUBS, out=(0, 0, 1))
    # the tunnel over the drive shaft
    prof = curve(np.array([(-0.150, FLOOR_Z), (-0.143, 0.250), (-0.134, 0.284), (-0.108, 0.300), (0.048, 0.300), (0.074, 0.284), (0.083, 0.250), (0.090, FLOOR_Z)]), 2)
    y = np.linspace(FIREWALL_Y, BULKHEAD_Y, 6)
    G = np.stack([np.stack([np.full(6, a), y, np.full(6, b)], 1) for a, b in prof])
    K.draped(p, G, K.TUBS, out=G - [-0.03, 0, 0.12] * np.array([1, 0, 1]) - G * [0, 1, 0])
