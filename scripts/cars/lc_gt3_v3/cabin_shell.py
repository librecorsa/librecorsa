"""
The cabin's inside skin, painted grey: the roof and its pillars, the side of the footwells, floor, sills, the bulkheads before and
behind; and the black bands round the glass as they look from inside. Together with the doors (cabin_doors.py) they close the cabin:
every line of sight from the driver's eye ends on one of these or goes out through a window.
"""
import numpy as np

import blocks as K
import trim_sheet as D
from cabin_paint import caulk, flange, paint, rib, ribs
from form import ARC, SIDEV, TOPV, land, line
from panels import BASE, DOOR, chain, chain_open, quarter_window, screen_band, shrink, side_band, split_at, whole
from parts import grow
from skin import Part, ease, grid
from smooth import curve, polyline_resample, unit
from top import hatch_loop

FLOOR_Z, SILL_Z, FIREWALL_Y, BULKHEAD_Y, SHELF_Z = 0.105, 0.222, -0.935, 0.880, 0.800
SKIN, DOOR_SKIN = 0.018, 0.030           # how far under the paint the roof's lining is, and the door's
SHELF = np.array([(0.940, BULKHEAD_Y, SHELF_Z), (0.930, 1.10, 0.812), (0.900, 1.40, 0.845), (0.860, 1.58, 0.880), (0.500, 1.645, 0.922), (0.460, 1.66, 0.930)])      # over the fuel cell


def build(P, L):
    p = P["cabin_shell"] = Part("interior_shell")
    roof(p, L)
    bands(p, L)
    sides(p, L)
    tub(p)


def roof(p, L):
    """Roof, windscreen pillars and rear pillars in one, with the carbon hatch let into it on a rubber seal"""
    half = chain_open(L["screen_top"], L["screen_side"][::-1], L["pillar_foot"], L["dlo_top"], L["pillar_rear"], L["rear_side"][::-1], L["rear_top"][::-1])
    K.lining(p, BASE, ARC, [whole(half), hatch_loop()], SKIN, K.DETAIL)
    paint(p, 0)
    first = len(p.V)
    h = land(BASE, TOPV, grow(hatch_loop()[:, :2], 0.014))
    K.lining(p, BASE, ARC, [h], SKIN + 0.005, K.CARBON)
    K.unwrapped(p, first)
    K.reveal(p, BASE, np.concatenate([h, h[:1]]), SKIN - 0.001, SKIN + 0.005, K.CARBON)
    ring = land(BASE, TOPV, ease(h[:, :2], h, BASE.normal(h), off=0.0003, bend=16))
    ring = np.concatenate([ring, ring[:1]])
    K.pipe(p, ring - BASE.normal(ring) * (SKIN + 0.002), 0.0052, "seal", 7)
    first = len(p.V)
    for s in (1, -1):                              # ribs across the roof between the hatch and the cage
        for y in (0.200, 0.315, 0.430, 0.545, 0.660):
            q = land(BASE, TOPV, np.stack([s * np.linspace(0.345, 0.560, 6), np.full(6, y)], 1))
            n = BASE.normal(q)
            rib(p, q - n * SKIN, -n, high=0.0060, spacing=0.05)
    for s in (1, -1):
        f = np.array([s, 1.0, 1.0])
        for name, step, high in (("screen_side", 0.020, 0.003), ("dlo_top", 0.020, 0.003), ("rear_side", 0.020, 0.003), ("pillar_foot", 0.006, 0.007)):
            q = polyline_resample(L[name], spacing=step)
            n = BASE.normal(q)
            A, B = (q - n * high) * f, (q - n * (SKIN + 0.001)) * f
            K.bridge(p, A, B, K.DETAIL)
    for run in (L["screen_top"], L["rear_top"]):
        q = np.concatenate([run[::-1] * [-1, 1, 1], run[1:]])
        K.reveal(p, BASE, q, 0.003, SKIN, K.DETAIL)
    paint(p, first)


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
    K.lining(q, BASE, ARC, [rear, out], 0.034, K.DETAIL)
    K.reveal(q, BASE, line(BASE, ARC, [("side", *t0[0][-1][1:]), ("side", *f0[0][-1][1:])]), 0.003, 0.034, K.DETAIL)
    for run in (t0[1], f0[1]):
        K.reveal(q, BASE, run, 0.010, 0.034, K.DETAIL)
    paint(q, first)
    outlet(q, out)
    p.merge(q.both())


def outlet(q, loop):
    """Where the cabin's air leaves through the louvres behind the door (sides.py), from inside: a screwed frame, a honeycomb in it, and the dark
    duct behind that"""
    inner = shrink(BASE, ARC, loop, 0.012)
    outer = land(BASE, ARC, grow(ARC.flat(loop), 0.006))              # (from the hole's own edge, so that it closes its narrow corner too)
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
    K.sheet(q, DOOR, SIDEV, np.linspace(FIREWALL_Y, -0.28, 12), np.linspace(FLOOR_Z, 0.835, 14), 0.036, K.DETAIL)
    K.sheet(q, DOOR, SIDEV, np.linspace(0.520, 0.930, 8), np.linspace(FLOOR_Z, 0.830, 14), 0.036, K.DETAIL)
    for y0, z0, y1, z1 in ((-0.870, 0.345, -0.545, 0.345), (-0.870, 0.445, -0.545, 0.445), (-0.870, 0.545, -0.545, 0.545), (0.625, 0.300, 0.625, 0.700), (0.710, 0.300, 0.710, 0.700)):
        a = land(DOOR, SIDEV, np.linspace((y0, z0), (y1, z1), 6))
        n = DOOR.normal(a)
        rib(q, a - n * 0.036, -n, spacing=0.08)
    # up to the foot of the closed panel and of the rear screen's pillar
    run = np.concatenate([split_at(L["dlo_foot"], 0.52)[1], L["pillar_rear"][1:]])
    run = polyline_resample(run, spacing=0.032)
    rows = []
    for k in np.linspace(0, 1, 5):
        z = 0.76 + (0.84 - 0.76) * k
        A = land(BASE, SIDEV, np.stack([run[:, 1], np.full(len(run), z)], 1))
        rows.append(A - BASE.normal(A) * 0.036)
    # over the panels' own folded edges, and up past the pillar's lining, so no light comes between
    rows += [run - BASE.normal(run) * d - [s, 0, 0] for d, s in ((SKIN + 0.016, 0.004), (SKIN - 0.004, 0.016))]
    rows[5:5] = [rows[4] + (rows[5] - rows[4]) * k for k in (0.25, 0.5, 0.75)]
    G = np.stack(rows)
    # it gives way to the fuel coupling, whose back comes in through the haunch there (hardware.py)
    c = land(BASE, TOPV, np.array([[0.790, 1.300]]))
    G = G - BASE.normal(c) * (0.026 * np.exp(-(np.linalg.norm(G - c, axis=2) / 0.095) ** 4))[..., None]
    K.draped(q, G, K.DETAIL, out=np.array([0, 1.0, 0.9]) - G)
    paint(q, 0)
    for y, top in ((-0.280, 0.835), (0.520, 0.830)):                    # the door's rubber seal, on the edges of its opening
        a = land(DOOR, SIDEV, np.linspace((y, SILL_Z), (y, top), 10))
        K.pipe(q, a - DOOR.normal(a) * 0.0380, 0.0080, "seal", 7)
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
    foot = land(BASE, TOPV, foot[:, :2] - [0, 0.014])               # (from behind the glass's black band, so that no light comes in under it)
    K.bridge(q, foot - BASE.normal(foot) * 0.0035, foot - [0, 0, 0.075], K.BLACK)
    # the box sill, that the cage stands on, and the rough strip on it where the driver climbs in
    y = np.linspace(FIREWALL_Y, BULKHEAD_Y, 12)
    prof = np.array([(0.880, SILL_Z), (0.720, SILL_Z), (0.698, 0.216), (0.690, 0.200), (0.682, FLOOR_Z)])
    G = np.stack([np.stack([np.full(12, x), y, np.full(12, z)], 1) for x, z in prof])
    first = len(q.V)
    K.draped(q, G, K.DETAIL, out=(-1, 0, 1))
    paint(q, first)
    way = unit(np.array([-0.111, 0, 0.0165]))
    ribs(q, [[(0.6897, a, 0.158), (0.6897, b, 0.158)] for a, b in ((-0.900, -0.540), (-0.400, 0.040), (0.100, 0.500), (0.560, 0.830))], way, wide=0.034)
    flange(q, [(0.7280, FIREWALL_Y, 0.2222), (0.7280, BULKHEAD_Y, 0.2222)], (1, 0, 0), 0.0150)
    caulk(q, [(0.6825, FIREWALL_Y, FLOOR_Z), (0.6825, BULKHEAD_Y, FLOOR_Z)])
    for end in (FIREWALL_Y, BULKHEAD_Y):
        caulk(q, [(0.6825, end, FLOOR_Z), (0.6980, end, 0.216), (0.7200, end, 0.222), (0.8000, end, 0.222)])
        up = land(DOOR, SIDEV, np.linspace((end, 0.222), (end, 0.780), 8))
        caulk(q, up - DOOR.normal(up) * 0.036)
    y = np.linspace(-0.300, 0.420, 7)
    for x in (0.752, 0.790):
        G = np.stack([np.stack([np.full(7, x + d), y, np.full(7, 0.2226)], 1) for d in (-0.016, 0.016)])
        q.U[len(q.V)] = np.concatenate([D.strip("grit", y, k) for k in (0, 1)])
        grid(q, G, K.DETAIL, out=(0, 0, 1))
    p.merge(q.both())


def tub(p):
    """Floor, bulkheads, and the shelf over the fuel cell behind the seats"""
    first = len(p.V)
    y = np.linspace(FIREWALL_Y, BULKHEAD_Y, 9)
    for xs in ((0.690, 0.390, 0.090), (-0.150, -0.420, -0.690)):                       # (its middle row carries the paint's wear)
        grid(p, np.stack([np.stack([np.full(9, x), y, np.full(9, FLOOR_Z)], 1) for x in xs]), K.DETAIL, out=(0, 0, 1))
    W0, z = 0.930, np.linspace(FLOOR_Z, 0.780, 4)
    grid(p, np.stack([np.stack([np.full(4, s * W0), np.full(4, FIREWALL_Y), z], 1) for s in (1, -1)]), K.DETAIL, out=(0, 1, 0))
    z = np.linspace(FLOOR_Z, SHELF_Z, 4)
    grid(p, np.stack([np.stack([np.full(4, s * W0), np.full(4, BULKHEAD_Y), z], 1) for s in (1, -1)]), K.DETAIL, out=(0, -1, 0))
    # the shelf's edge is rounded over, then it climbs to the rear screen
    K.draped(p, np.stack([SHELF * [s, 1, 1] for s in (1, -1)]), K.DETAIL, out=(0, 0, 1))
    # the tunnel over the drive shaft
    prof = curve(np.array([(-0.150, FLOOR_Z), (-0.143, 0.250), (-0.134, 0.284), (-0.108, 0.300), (0.048, 0.300), (0.074, 0.284), (0.083, 0.250), (0.090, FLOOR_Z)]), 2)
    y = np.linspace(FIREWALL_Y, BULKHEAD_Y, 6)
    G = np.stack([np.stack([np.full(6, a), y, np.full(6, b)], 1) for a, b in prof])
    K.draped(p, G, K.DETAIL, out=G - [-0.03, 0, 0.12] * np.array([1, 0, 1]) - G * [0, 1, 0])
    paint(p, first)
    pressed(p)


def pressed(p):
    """The ribs in the tub's sheets, clear of what stands on them, the flanges along the tunnel's foot, and the sealed corners. The passenger's footwell
    has none: from the driver's seat the game's own shading of hollows turned each into a black smear"""
    up = (0, 0, 1.0)
    line_ = lambda x, a, b: [(x, a, FLOOR_Z), (x, b, FLOOR_Z)]
    ribs(p, [line_(x, *b) for x in (-0.245, -0.360, -0.475, -0.590) for b in ((0.230, 0.405), (0.640, 0.850))], up)
    ribs(p, [line_(x, *b) for x in (0.160, 0.612) for b in ((-0.895, -0.500), (-0.430, 0.040), (0.510, 0.850))] + [line_(x, 0.560, 0.850) for x in (0.273, 0.386, 0.499)], up)
    ribs(p, [[(x, FIREWALL_Y, 0.170), (x, FIREWALL_Y, 0.520)] for x in (0.140, 0.235, 0.330, 0.425, 0.520, 0.615)], (0, 1.0, 0))
    ribs(p, [[(a, BULKHEAD_Y, z), (b, BULKHEAD_Y, z)] for a, b, z in ((-0.660, -0.060, 0.760), (0.060, 0.660, 0.760), (0.130, 0.640, 0.330), (-0.640, -0.300, 0.330), (0.130, 0.640, 0.230), (-0.640, -0.300, 0.230))], (0, -1.0, 0))
    over = lambda x, a, b: np.stack([np.full(8, x), np.linspace(a, b, 8), np.interp(np.linspace(a, b, 8), SHELF[:, 1], SHELF[:, 2]) + 0.0002], 1)
    ribs(p, [over(s * x, a, b) for s in (1, -1) for x, a, b in ((0.350, 0.950, 1.440), (0.440, 0.950, 1.440), (0.655, 0.950, 1.440))], unit(np.array([0, -0.10, 1.0])), spacing=0.12)
    for foot, wall, end in ((0.090, 0.0870, 1), (-0.150, -0.1470, -1)):
        ribs(p, [[(wall, a, 0.190), (wall, b, 0.190)] for a, b in ((-0.880, -0.500), (-0.420, 0.080), (0.160, 0.500), (0.560, 0.840))], unit(np.array([end, 0, 0.05])), wide=0.036)
        flange(p, [(foot + end * 0.0125, FIREWALL_Y, FLOOR_Z + 0.0002), (foot + end * 0.0125, BULKHEAD_Y, FLOOR_Z + 0.0002)], (1, 0, 0), 0.0190)
        caulk(p, [(foot, FIREWALL_Y, FLOOR_Z + 0.001), (foot, BULKHEAD_Y, FLOOR_Z + 0.001)], 0.0045)
    for y in (FIREWALL_Y, BULKHEAD_Y):
        for a, b in ((0.090, 0.6825), (-0.150, -0.6825)):
            caulk(p, [(a, y, FLOOR_Z), (b, y, FLOOR_Z)])
