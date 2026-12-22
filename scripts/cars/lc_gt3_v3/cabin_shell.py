"""
The cabin's inside skin: the roof and its pillars, the doors, the side of the footwells, floor, sills, the bulkheads before
and behind, and the black bands round the glass as they look from inside. Together they close the cabin: every line of sight
from the driver's eye ends on one of these or goes out through a window.
"""
import numpy as np

import blocks as K
from form import ARC, RIM, SIDEV, TOPV, land, line
from panels import BASE, DOOR, chain, chain_open, screen_band, shrink, side_band, sill_z, split_at, whole
from parts import grow
from skin import Part, grid, plate
from smooth import polyline_resample, unit
from top import hatch_loop

FLOOR_Z, FIREWALL_Y, BULKHEAD_Y, SHELF_Z = 0.105, -0.935, 0.880, 0.800
SKIN, DOOR_SKIN = 0.018, 0.030           # how far under the paint the roof's lining is, and the door's


def build(P, L):
    p = P["cabin_shell"] = Part("interior_shell")
    roof(p, L)
    bands(p, L)
    sides(p, L)
    tub(p)
    P["cabin_doors"] = doors(L)


def roof(p, L):
    """Roof, windscreen pillars and rear pillars in one, with the hatch let into it"""
    half = chain_open(L["screen_top"], L["screen_side"][::-1], L["pillar_foot"], L["dlo_top"], L["pillar_rear"], L["rear_side"][::-1], L["rear_top"][::-1])
    K.lining(p, BASE, ARC, [whole(half), hatch_loop()], SKIN, K.CARBON)
    h = land(BASE, TOPV, grow(hatch_loop()[:, :2], 0.014))
    K.lining(p, BASE, ARC, [h], SKIN + 0.005, K.CARBON)
    K.reveal(p, BASE, np.concatenate([h, h[:1]]), SKIN - 0.001, SKIN + 0.005, K.CARBON)
    for s in (1, -1):
        f = np.array([s, 1.0, 1.0])
        for run in (L["screen_side"], L["dlo_top"], L["rear_side"], L["pillar_foot"]):
            q = polyline_resample(run, spacing=0.012)
            n = BASE.normal(q)
            A, B = (q - n * 0.003) * f, (q - n * (SKIN + 0.001)) * f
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
    K.lining(q, BASE, ARC, [rear], 0.034, K.CARBON)
    K.reveal(q, BASE, line(BASE, ARC, [("side", *t0[0][-1][1:]), ("side", *f0[0][-1][1:])]), 0.003, 0.034, K.CARBON)
    for run in (t0[1], f0[1]):
        K.reveal(q, BASE, run, 0.010, 0.034, K.CARBON)
    p.merge(q.both())


def doors(L):
    """The door's inside: one bare carbon shell, with a raised box of crash foam, a pull strap and the latch's handle"""
    p = Part("interior_door")
    foot = split_at(L["dlo_foot"], 0.585)
    low = line(DOOR, RIM, [("side", y, float(sill_z(y))) for y in (0.590, 0.35, 0.10, -0.15, -0.30, -0.436)])
    loop = chain(foot[0], L["door_rear"], L["door_rear_low"], low, L["door_front_low"][::-1], L["door_front"][::-1])
    K.lining(p, DOOR, RIM, [loop], DOOR_SKIN, K.CARBON, h=0.06)
    K.reveal(p, BASE, foot[0], 0.003, DOOR_SKIN, K.CARBON)
    # the crash box: a pillow of foam in carbon that stands 45 mm off the shell beside the seat

    def on(d):
        def embed(q):
            A = land(DOOR, SIDEV, q)
            return A - DOOR.normal(A) * [1, 0, 0] * (DOOR_SKIN + d)
        return embed
    pad = K.W.fillet([(-120, 640, 30), (-120, 330, 40), (430, 330, 40), (490, 640, 30)], 18)
    plate(p, pad, on(0.022), 0.034, K.CARBON, h=0.08, r=0.012, angle=9, edge_h=0.05)
    a, b = on(0.008)(np.array([[-0.300, 0.745]]))[0], on(0.008)(np.array([[-0.080, 0.700]]))[0]
    mid = 0.5 * (a + b) - [0.040, 0, 0.012]
    K.strap(p, K.bent([a, a - [0.020, -0.030, 0.004], mid, b - [0.020, 0.030, -0.002], b], 0.03), (0, 0.2, 1), 0.030, K.RED, 0.003)
    for q in (a, b):
        K.box(p, q, (0.030, 0.012, 0.040), K.ALLOY, K.turn("z", 90), r=0.006)
    # the latch: a lever in a dished plate, at the rear edge
    c = on(0.004)(np.array([[0.520, 0.760]]))[0]
    K.box(p, c, (0.120, 0.008, 0.070), K.ALLOY, K.turn("z", 90), r=0.012)
    K.box(p, c - [0.016, 0.012, 0], (0.085, 0.010, 0.018), K.RED, K.turn("z", 90), r=0.008, bevel=0.003)
    return p.both()


def sides(p, L):
    """Beside the footwells ahead of the doors, and behind the doors to the bulkhead and along the shelf"""
    q = Part("half")
    K.sheet(q, DOOR, SIDEV, np.linspace(FIREWALL_Y, -0.28, 12), np.linspace(FLOOR_Z, 0.835, 14), 0.036, K.CARBON)
    K.sheet(q, DOOR, SIDEV, np.linspace(0.520, 0.930, 8), np.linspace(FLOOR_Z, 0.830, 14), 0.036, K.CARBON)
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
    grid(q, G, K.CARBON, out=np.array([0, 1.0, 0.9]) - G)
    # what hangs from the glass at the foot of the windscreen and its pillar, down behind the dash
    beside = chain_open(L["pillar_foot"], split_at(L["dlo_foot"], -0.24)[0][1:])
    for run, material in ((L["screen_foot"], K.BLACK), (beside, K.CARBON)):
        run = polyline_resample(run, spacing=0.012)
        n = BASE.normal(run)
        run = run + unit(np.array([0, 0.2, 0]) - run * [1, 1, 0]) * 0.005
        deep = np.interp(run[:, 1], [-0.340, -0.250], [0.095, DOOR_SKIN])[:, None]       # (into the door's own lining at its rear end)
        K.bridge(q, run - n * 0.0012, run - n * (deep if material == K.CARBON else 0.095), material)
    foot = polyline_resample(L["rear_foot"], spacing=0.02)
    K.bridge(q, foot - [0, 0.003, 0.0015], foot - [0, 0.003, 0.070], K.BLACK)
    # the box sill, that the cage stands on
    y = np.linspace(FIREWALL_Y, BULKHEAD_Y, 12)
    prof = np.array([(0.880, 0.222), (0.720, 0.222), (0.698, 0.216), (0.690, 0.200), (0.682, FLOOR_Z)])
    G = np.stack([np.stack([np.full(12, x), y, np.full(12, z)], 1) for x, z in prof])
    grid(q, G, K.CARBON, out=(-1, 0, 1))
    p.merge(q.both())


def tub(p):
    """Floor, bulkheads, and the shelf over the fuel cell behind the seats"""
    x = 0.700
    y = np.linspace(FIREWALL_Y, BULKHEAD_Y, 5)
    grid(p, np.stack([np.stack([np.full(5, s * x), y, np.full(5, FLOOR_Z)], 1) for s in (1, -1)]), K.CARBON, out=(0, 0, 1))
    W0, z = 0.930, np.linspace(FLOOR_Z, 0.780, 4)
    grid(p, np.stack([np.stack([np.full(4, s * W0), np.full(4, FIREWALL_Y), z], 1) for s in (1, -1)]), K.CARBON, out=(0, 1, 0))
    z = np.linspace(FLOOR_Z, SHELF_Z, 4)
    grid(p, np.stack([np.stack([np.full(4, s * W0), np.full(4, BULKHEAD_Y), z], 1) for s in (1, -1)]), K.CARBON, out=(0, -1, 0))
    shelf = np.array([(0.940, BULKHEAD_Y, SHELF_Z), (0.930, 1.10, 0.812), (0.900, 1.40, 0.845), (0.860, 1.58, 0.880), (0.500, 1.645, 0.922), (0.460, 1.66, 0.930)])
    grid(p, np.stack([shelf * [s, 1, 1] for s in (1, -1)]), K.CARBON, out=(0, 0, 1))
    # the tunnel over the drive shaft
    prof = np.array([(-0.150, FLOOR_Z), (-0.140, 0.270), (-0.115, 0.300), (0.055, 0.300), (0.080, 0.270), (0.090, FLOOR_Z)])
    y = np.linspace(FIREWALL_Y, BULKHEAD_Y, 6)
    G = np.stack([np.stack([np.full(6, a), y, np.full(6, b)], 1) for a, b in prof])
    grid(p, G, K.CARBON, out=G - [-0.03, 0, 0.12] * np.array([1, 0, 1]) - G * [0, 1, 0])
