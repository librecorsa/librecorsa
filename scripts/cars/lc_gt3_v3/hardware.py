"""
The small hardware on the outside of the LC-GT3 v3: what the crew and the marshals reach for. Bonnet latches, quarter-turns and the
arches' screws, the towing straps, the fuel coupling, the air jacks' socket, the two switches at the foot of the screen with their
marks, the aerials, the lamps over the start numbers, the side markers and the washers' jets.
"""
import numpy as np

import exterior_print as X
import form as F
from form import FRONTV, RIM, SIDEV, TOPV, land
from intake import TOW_X, TOW_Z
from panels import BASE, BLACK, CARBON, DOOR, sill_z
from parts import bolt, drawn, recess, ring_flat
from skin import Part, cap, grid, panel, plate, tube
from smooth import Spline, loop_distance, path, step, unit
from placed import lid, spot, spun, stood
from tail import BACK, LOWER, POCKET_X, POCKET_Z
from turned import disc_cap, revolve

SHEET = X.SHEET
FUEL, FUEL_R = (0.790, 1.300), 0.0660          # the fuel coupling on the haunch, behind the fuel's limit at y 1.10, and its hole
HANDLE, HANDLE_SIZE = (0.505, 0.750), (0.126, 0.042)      # the doors' outside handles: the middle (y, z) of the hollow, and its size
MARK = 0.085                                   # how large the marshals' marks are
KILL, PULL = (0.722, -0.490), (0.722, -0.605)  # the main switch and the extinguisher's handle, on the left wing beside the cowl


def holes(L):
    return {"door": ([land(DOOR, SIDEV, handle_loop())], [(0.0, 0.0026, 0.008)]),
            "quarter": ([land(BASE, TOPV, ring_flat(FUEL, FUEL_R, 52))], [(0.0, 0.0024, 0.010)])}


def build(P, L):
    p = Part("hardware")
    q = Part("left")
    bonnet_latches(q)
    turns(q)
    arch_screws(q)
    number_lamp(q)
    handle(q)
    marker(q, [-0.800, 0.618], "lc_side_marker")
    jet(q)
    p.merge(q.both())
    for s in (1, -1):
        fuel(p, s)
        X.laid(p, "open", BASE, RIM, land(BASE, SIDEV, np.array([[HANDLE[0], HANDLE[1] - 0.046]]))[0] * [s, 1, 1], 0.046, (0, 0, 1))
    front_eye(p)
    rear_eye(p)
    air_socket(p)
    switches(p)
    aerials(p)
    P["hardware"] = p
    q = Part("markers")                         # with the rear lamp, whose light they share
    marker(q, [1.862, 0.598], "lc_taillight_ring")
    P["tail_light"].merge(q.both())


# ---------------------------------------------------------------------------------------------------------------------
# Fasteners
# ---------------------------------------------------------------------------------------------------------------------
def bonnet_latches(p):
    """One near each corner, along the car: a flush latch in a black frame, whose lever springs up when its button is pushed"""
    for at in ((0.440, -2.030), (0.560, -0.748)):
        c, M = spot(TOPV, at)

        def lay(high):
            def embed(q):
                S = land(BASE, TOPV, (c + q[:, :1] * M[:, 1] + q[:, 1:] * M[:, 2])[:, :2])
                return S + BASE.normal(S) * high
            return embed
        shape = lambda d: drawn([(-0.0390 + d, -0.0130 + d, "c"), (0.0390 - d, -0.0165 + d, "c"), (0.0390 - d, 0.0165 - d, "c"), (-0.0390 + d, 0.0130 - d, "c")], 0.0095 - 0.8 * d)
        kw = dict(h=0.06, edge_h=0.030, corner=0, bottom=False)
        X.dyed(p, "soot", lambda t: plate(t, shape(0.0020), lay(0.0002), 0.0006, SHEET, r=0.0001, round_n=1, **kw))
        X.dyed(p, "black", lambda t: plate(t, shape(0.0), lay(0.0008), 0.0024, SHEET, r=0.0009, round_n=2, holes=[shape(0.0034)], **kw))
        in_ = shape(0.0043)
        lever = np.concatenate([in_[in_[:, 0] < 0.0135], [[0.0135, 0.0165 - 0.0045], [0.0118, 0.0], [0.0135, -0.0165 + 0.0045]]])
        lever = lever[np.argsort(np.arctan2(lever[:, 1], lever[:, 0] + 0.010))]
        X.dyed(p, "dark", lambda t: plate(t, lever, lay(0.0007), 0.0020, SHEET, r=0.0006, round_n=2, **kw))
        q = Part("button")
        spun(q, [(0.0002, 0.0088), (0.0014, 0.0088), (0.0019, 0.0082), (0.0019, 0.0070), (0.0014, 0.0064)], 20, "alloy", crisp=40)
        lid(q, 0.0014, 0.0064, 20, "alloy")
        p.merge(q.moved(M, c + M[:, 1] * 0.0245))


def turns(p):
    """Quarter-turns where panels come off in the pits: the bumper's side and its chin, the bonnet's edge, the deck, the tail and the
    sill. Each is a low head whose slot is on the sheet"""
    y = np.array([-0.78, -0.50, -0.14, 0.22, 0.47])
    k = 0
    for fam, flat in ((SIDEV, [(-1.768, 0.405), (-1.768, 0.285), (-1.770, 0.165)]), (TOPV, [(0.575, -1.690), (0.630, -1.200), (0.500, 1.680), (0.590, 2.020)]),
                            (SIDEV, np.stack([y, sill_z(y) - 0.022], 1))):
        for at in np.array(flat, float):
            c, M = spot(fam, at)
            k += 1
            a = 2.4 * k                                    # (no two were turned to the same place)
            turn = np.array([[1.0, 0, 0], [0, np.cos(a), -np.sin(a)], [0, np.sin(a), np.cos(a)]])

            def head(q, r=0.0088, segs=16):
                spun(q, [(-0.0006, r), (0.0007, r * 0.96), (0.0013, r * 0.80)], segs, "steel", crisp=80)
                e = np.linspace(0, 2 * np.pi, segs, endpoint=False)
                q.U[len(q.V)] = X.mark_uv("turn", np.cos(e), np.sin(e))
                disc_cap(q, 0.0013, r * 0.80, segs, SHEET)
            stood(p, (c, M @ turn), head)


def arch_screws(p):
    """Five small round heads on the flat band round each opening: they hold the liner"""
    for end, angles in (("F", (52, 78, 104, 130, 151)), ("R", (52, 80, 108, 136, 162))):
        c, a = F.ARCH[end], np.radians(angles)
        r, y, z = c["r"] + 0.5 * F.LIP, (-F.WHEEL_Y if end == "F" else F.WHEEL_Y) + c["dy"], F.HUB_Z[end] + c["dz"]
        for q in np.stack([y + r * np.cos(a), z + r * np.sin(a)], 1):
            stood(p, spot(SIDEV, q, up=(0, 0, 1)), lambda t: (spun(t, [(-0.0004, 0.0056), (0.0014, 0.0050), (0.0026, 0.0030), (0.0010, 0.0026)], 10, "steel", crisp=50), lid(t, 0.0010, 0.0026, 10, "soot")))


# ---------------------------------------------------------------------------------------------------------------------
# Towing straps
# ---------------------------------------------------------------------------------------------------------------------
def front_eye(p):
    """A strap in its box in the mouth (intake.tow_box), with its arrow on the paint above"""
    c = land(BASE, FRONTV, np.array([[TOW_X, TOW_Z + 0.012]]))[0] + [0, 0.0330 + 0.018, 0]
    M = np.stack([[0, -1.0, 0], [0, 0, 1.0], np.cross([0, -1.0, 0], [0, 0, 1.0])], 1)
    strap(p, c, M, [(0.004, -0.0088), (-0.0085, -0.003), (-0.006, 0.0075), (0.012, 0.0095), (0.052, 0.002), (0.086, -0.016), (0.092, -0.036), (0.072, -0.046), (0.042, -0.035), (0.014, -0.013), (0.001, -0.0092)], wide=0.036, pin=0.052)
    X.laid(p, "tow", BASE, FRONTV, land(BASE, FRONTV, np.array([[TOW_X, 0.2605]]))[0], 0.041, (0, 0, 1))


def strap(p, c, M, keys, wide=0.040, thick=0.0034, pin=0.056):
    """A loop of red webbing round a steel pin. `c`: the pin's middle; `M`: axes as columns: out of the car, up, across; `keys`: the
    loop's middle line (out, up), from under the pin round to over it; `pin`: half the pin's length"""
    K = path(keys, per=6)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(K, axis=0), axis=1))]
    at = Spline(np.linspace(0, s[-1], 26), np.stack([np.interp(np.linspace(0, s[-1], 26), s, K[:, i]) for i in (0, 1)], 1))

    def web(q):
        k = at(np.clip(q[:, 0], 0, s[-1]))
        return c + k[:, :1] * M[:, 0] + k[:, 1:] * M[:, 1] + (q[:, 1:] - wide / 2) * M[:, 2]
    X.dyed(p, "red", lambda t: plate(t, [(0, 0), (s[-1], 0), (s[-1], wide), (0, wide)], web, thick, SHEET, r=0.0014, h=0.05, edge_h=0.016, angle=14, corner=0.0, round_n=1))
    X.dyed(p, "steel", lambda t: tube(t, [c - M[:, 2] * pin, c + M[:, 2] * pin], 0.0065, SHEET, segs=12))
    # where the two ends are sewn together: three rows of thread
    for k in (0.10, 0.15, 0.20):
        X.dyed(p, "white", lambda t, k=k: tube(t, web(np.array([[s[-1] * (1 - k), 0.004], [s[-1] * (1 - k), wide - 0.004]])) + M[:, 1] * thick * 0.55, 0.0006, SHEET, segs=4))


def level(at):
    """A place from spot() with its axes turned level: out of the car, up, and across"""
    c, M = at
    n = unit(M[:, 0] * [1, 1, 0])
    return c, np.stack([n, [0, 0, 1.0], np.cross(n, [0, 0, 1.0])], 1)


def rear_eye(p):
    """A strap in the left pocket of the lower tail, with its arrow beside it"""
    c, M = level(spot(BACK, (POCKET_X, POCKET_Z + 0.014), form=LOWER))
    strap(p, c - M[:, 0] * 0.016, M, [(0.004, -0.0088), (-0.0085, -0.003), (-0.006, 0.0075), (0.012, 0.0095), (0.054, 0.003), (0.090, -0.020), (0.094, -0.048), (0.072, -0.060), (0.042, -0.043), (0.014, -0.014), (0.001, -0.0092)], wide=0.036)
    X.laid(p, "tow", LOWER, BACK, land(LOWER, BACK, np.array([[POCKET_X - 0.083, POCKET_Z]]))[0], 0.044, (0, 0, 1), lift=0.0010)


# ---------------------------------------------------------------------------------------------------------------------
# Fuel and air
# ---------------------------------------------------------------------------------------------------------------------
def fuel(p, side):
    """The coupling on the haunch: a dished surround, the alloy collar with the three slots the filler locks into, and the sprung flap
    that closes it, on its hinge"""
    c, M = spot(TOPV, FUEL, up=(0, 1.0, 0))
    q = Part("fuel")
    spun(q, [(-0.0040, 0.0640), (-0.0052, 0.0622), (-0.0180, 0.0590), (-0.0200, 0.0575), (-0.0200, 0.0480)], 48, "black", crisp=25)
    # the collar: a slotted ring, bevelled on both edges
    prof = [(-0.0200, 0.0500), (-0.0062, 0.0500), (-0.0046, 0.0486), (-0.0046, 0.0412), (-0.0060, 0.0398), (-0.0230, 0.0398)]
    lugs = lambda a, r: np.where(r > 0.0470, r, r + 0.0050 * (np.cos(3 * a) > 0.86) * (r < 0.0450))
    X.dyed(q, "alloy", lambda t: revolve(t, prof, 54, SHEET, crisp=25, lobes=lugs))
    spun(q, [(-0.0215, 0.0470), (-0.0215, 0.0360)], 36, "soot")
    # the flap, a little under the collar's edge, to be read from beside the car: the top of its picture points at the car's middle
    spun(q, [(-0.0215, 0.0384), (-0.0112, 0.0384), (-0.0098, 0.0370)], 36, "dark", crisp=25)
    disc_cap(q, -0.0098, 0.0370, 36, SHEET)
    e = q.V[-1] @ M.T / 0.0370
    q.U[len(q.V) - 1] = X.mark_uv("flap", e[:, 1] * side, -e[:, 0])
    # its hinge across the front edge, with the spring's coils
    X.dyed(q, "steel", lambda t: tube(t, [[-0.0082, -0.0345, -0.0175], [-0.0082, -0.0345, 0.0175]], 0.0022, SHEET, segs=8))
    a = np.linspace(0, 2 * np.pi * 6, 43)
    X.dyed(q, "alloy", lambda t: tube(t, np.stack([-0.0082 + 0.0036 * np.cos(a), -0.0345 + 0.0036 * np.sin(a), np.linspace(-0.0085, 0.0085, 43)], 1), 0.0008, SHEET, segs=4))
    q.moved(M, c)
    p.merge(q if side > 0 else q.mirrored())


def air_socket(p):
    """Where the air line for the jacks goes in: on a boss in the right pocket of the lower tail"""
    c, M = level(spot(BACK, (-POCKET_X, POCKET_Z), form=LOWER))
    at = (c - M[:, 0] * 0.010, M)
    stood(p, at, lambda q: spun(q, [(-0.0320, 0.0330), (-0.0030, 0.0300), (-0.0010, 0.0290), (-0.0010, 0.0200)], 24, "black", crisp=25))

    def socket(q):
        spun(q, [(-0.0010, 0.0290), (0.0012, 0.0290), (0.0026, 0.0276), (0.0026, 0.0205)], 24, "dark", crisp=50)
        spun(q, [(0.0026, 0.0205), (0.0120, 0.0195), (0.0135, 0.0180), (0.0135, 0.0142), (0.0125, 0.0130), (0.0020, 0.0130)], 24, "alloy", crisp=25)
        spun(q, [(0.0020, 0.0130), (0.0020, 0.0066), (0.0090, 0.0060), (0.0105, 0.0044)], 16, "gold", crisp=25)
        lid(q, 0.0105, 0.0044, 16, "gold")
    stood(p, at, socket)
    for k in range(4):
        a = np.pi / 4 + k * np.pi / 2
        bolt(p, at[0] + (M[:, 1] * np.cos(a) + M[:, 2] * np.sin(a)) * 0.0248 + M[:, 0] * 0.0024, M[:, 0], r=0.0023, high=0.0018, material="steel_dark", washer=0, segs=6)
    X.laid(p, "air", LOWER, BACK, land(LOWER, BACK, np.array([[-POCKET_X + 0.083, POCKET_Z]]))[0], 0.042, (0, 0, 1), lift=0.0010)


# ---------------------------------------------------------------------------------------------------------------------
# The marshals' switches, the aerials
# ---------------------------------------------------------------------------------------------------------------------
def switches(p):
    """At the foot of the screen on the driver's side: the main switch, a red key to turn, and the extinguisher's red ring to pull, each
    with its mark beside it, to be read from beside the car"""
    in_ = (-1.0, 0.0, 0.0)

    def key(q):
        spun(q, [(-0.0005, 0.0220), (0.0020, 0.0220), (0.0036, 0.0204), (0.0036, 0.0130), (0.0085, 0.0118), (0.0098, 0.0104)], 24, "black", crisp=40)
        lid(q, 0.0098, 0.0104, 24, "black")
        loop = drawn([(-0.0175, -0.0050, "c"), (0.0175, -0.0036, "c"), (0.0175, 0.0036, "c"), (-0.0175, 0.0050, "c")], 0.0032)
        X.dyed(q, "red", lambda t: plate(t, loop, lambda f: np.stack([np.full(len(f), 0.0150), f[:, 0], f[:, 1]], 1), 0.0110, SHEET, r=0.0020, h=0.2, corner=0, edge_h=0.05, round_n=2))
    stood(p, spot(TOPV, KILL, up=in_), key)

    def ring(q):
        spun(q, [(-0.0005, 0.0170), (0.0020, 0.0170), (0.0034, 0.0156), (0.0034, 0.0090), (0.0110, 0.0074), (0.0122, 0.0060)], 20, "black", crisp=40)
        lid(q, 0.0122, 0.0060, 20, "black")
        a = np.linspace(0, 2 * np.pi, 22, endpoint=False)
        o = np.stack([0.0140 + 0.0050 * (1 - np.cos(a)) * 0.5, 0.0165 * (1 - np.cos(a)) - 0.0020, 0.0165 * np.sin(a)], 1)
        X.dyed(q, "red", lambda t: tube(t, o, 0.0024, SHEET, segs=6, closed=True))
        X.dyed(q, "steel", lambda t: tube(t, [[0.0110, 0.0, 0.0], [0.0165, 0.0, 0.0]], 0.0034, SHEET, segs=10))
    stood(p, spot(TOPV, PULL, up=in_), ring)
    for name, at in (("battery", KILL), ("fire", PULL)):
        X.laid(p, name, BASE, TOPV, land(BASE, TOPV, np.array([[at[0] + 0.078, at[1]]]))[0], MARK, in_)


def aerials(p):
    """On the roof behind the hatch: the radio's whip, the short one that listens to the tyres' pressure sensors, and the flat puck
    that times the car by satellite"""
    aft = np.array([0.0, 0.42, 0.907])
    c, M = spot(TOPV, (0.150, 0.835))
    stood(p, (c, M), lambda q: (spun(q, [(-0.0005, 0.0175), (0.0030, 0.0170), (0.0075, 0.0120), (0.0120, 0.0070)], 18, "rubber", crisp=60), lid(q, 0.0120, 0.0070, 18, "rubber")))
    foot = c + M[:, 0] * 0.0085
    X.dyed(p, "rubber", lambda q: tube(q, [foot + aft * k for k in (0, 0.022, 0.024, 0.175, 0.176, 0.182, 0.185)], [0.0042, 0.0036, 0.0016, 0.0010, 0.0022, 0.0022, 0.0010], SHEET, segs=7))
    c, M = spot(TOPV, (-0.150, 0.835))
    stood(p, (c, M), lambda q: (spun(q, [(-0.0005, 0.0125), (0.0030, 0.0125), (0.0042, 0.0113), (0.0042, 0.0070)], 16, "alloy", crisp=40), spun(q, [(0.0042, 0.0070), (0.0460, 0.0058), (0.0500, 0.0036)], 12, "rubber"), lid(q, 0.0500, 0.0036, 12, "rubber")))
    stood(p, spot(TOPV, (0.0, 0.860)), lambda q: (spun(q, [(-0.0005, 0.0240), (0.0060, 0.0235), (0.0098, 0.0205), (0.0112, 0.0150)], 24, "white", crisp=60), lid(q, 0.0112, 0.0150, 24, "white")))


# ---------------------------------------------------------------------------------------------------------------------
# Lamps along the sides, and the washers
# ---------------------------------------------------------------------------------------------------------------------
def number_lamp(p):
    """A slim lamp along the top of the door that shines down over the start number"""
    y = np.linspace(-0.010, 0.170, 9)
    top = 0.812
    foot = lambda z: land(BASE, SIDEV, np.stack([y, np.full(9, z)], 1))
    e = np.sin(np.linspace(0, np.pi, 9)) ** 0.35
    e[0] = e[-1] = 0.0
    A, B = foot(top), foot(top - 0.0135)
    n = unit(BASE.normal(B) * [1, 1, 0])
    down = np.array([0, 0, -1.0])
    rows = [A - BASE.normal(A) * 0.0004, A + BASE.normal(A) * 0.0030 + down * 0.0015, B + n * 0.0098 * (0.35 + 0.65 * e[:, None]) + [0, 0, 0.0055], B + n * 0.0100 * (0.35 + 0.65 * e[:, None]) + [0, 0, 0.0020]]
    G = np.stack(rows)
    X.dyed(p, "black", lambda q: grid(q, G, SHEET, out=n + [0, 0, 0.4]))
    inner = B + [0, 0, 0.0036]
    grid(p, np.stack([rows[-1], inner - n * 0.0004]), "lc_headlight_ring", N=np.broadcast_to(unit(np.array([0.25, 0, -1.0])), (2, 9, 3)))
    for k, s in ((0, -1), (-1, 1)):
        X.dyed(p, "black", lambda q, k=k, s=s: cap(q, np.concatenate([G[:, k], [inner[k] - n[k] * 0.0004]]), SHEET, (0, s, 0)))


def handle_loop(d=0.0):
    """The hollow's outline in the door's side view, drawn in by d"""
    (y, z), (w, h) = HANDLE, HANDLE_SIZE
    return drawn([(y + a * (w / 2 - d), z + b * (h / 2 - d), "c") for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))], 0.0150 - 0.8 * d)


def handle(p):
    """The door's handle: a flush flap in a dished hollow. The fingers go in behind it, at the end where the door opens, and pull"""
    loop = handle_loop()
    recess(p, SIDEV, land(DOOR, SIDEV, loop), lambda q: 0.0035 + 0.0150 * step(loop_distance(q, [loop]), -0.001, 0.0130), BLACK, start=0.0020, inset=0.0003, h=0.010, form=DOOR)
    (y, z), (w, h) = HANDLE, HANDLE_SIZE
    y0, y1, b = y - w / 2 + 0.0030, y + 0.0260, h / 2 - 0.0030
    out = drawn([(y0, z - b, "c"), (y1, z - b, "c"), (y1 - 0.0045, z), (y1, z + b, "c"), (y0, z + b, "c")], lambda c: 0.0110 if c[0] < y else 0.0050)

    def flap(q):
        S = land(DOOR, SIDEV, q)
        return S + DOOR.normal(S) * (-0.0022 + 0.0016 * step(q[:, 0], y1 - 0.030, y1))[:, None]          # its free end stands a little proud
    plate(p, out, flap, 0.0044, CARBON, r=0.0014, h=0.050, edge_h=0.024, corner=0, round_n=2)
    # the pin it turns on
    c, M = spot(SIDEV, (y0 + 0.010, z), up=(0, 0, 1), form=DOOR)
    for s in (1, -1):
        bolt(p, c + M[:, 1] * s * 0.0105 - M[:, 0] * 0.0004, M[:, 0], r=0.0032, high=0.0016, material="steel_dark", washer=0, segs=8)


def marker(p, at, material):
    """A side marker: a slim lens in a black rim, standing 2 mm off the skin"""
    a, b, r = 0.031, 0.0062, 0.0061
    k = np.linspace(-np.pi / 2, np.pi / 2, 9)
    half = np.stack([a - r + r * np.cos(k), b * np.sin(k)], 1)
    q = np.concatenate([half, -half]) + at
    rim = lambda d: q + np.stack([np.sign(q[:, 0] - at[0]) * d, (q[:, 1] - at[1]) / b * d], 1)
    X.dyed(p, "black", lambda t: panel(t, BASE, SIDEV, [rim(0.0022), rim(0.0002)], SHEET, corner=0, sink=-0.0012, edges=[(0.0, 0.0008, 0.0010), (0.0, 0.0, 0.0010)], edge_h=0.03, roll=1))
    panel(p, BASE, SIDEV, [q], material, corner=0, sink=-0.0024, edges=[(0.0, 0.0012, 0.0020)], edge_h=0.03, roll=1)


def jet(p):
    """A washer's jet on the bonnet's rear edge: a low black dome with two holes that look at the glass"""
    c, M = spot(TOPV, (0.235, -0.758))
    q = Part("tmp")
    spun(q, [(-0.0004, 0.0088), (0.0016, 0.0082), (0.0040, 0.0060), (0.0050, 0.0030)], 14, "black", crisp=70)
    lid(q, 0.0050, 0.0030, 14, "black")
    p.merge(q.moved(M @ np.diag([1.0, 1.35, 1.0]), c))
    for s in (1, -1):
        d = unit(M[:, 1] + M[:, 0] * 0.55 + M[:, 2] * 0.22 * s)
        X.dyed(p, "alloy", lambda t: tube(t, [c + d * 0.0030 + M[:, 2] * s * 0.0026, c + d * 0.0098 + M[:, 2] * s * 0.0026], 0.0013, SHEET, segs=6))
