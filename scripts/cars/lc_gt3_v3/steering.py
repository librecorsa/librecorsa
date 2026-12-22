"""
The steering wheel. A machined aluminium frame with a carbon plate let into it, a black control panel down each side, a screen
and nine shift lights between the horns, five rotaries below; two moulded grips in suede; behind it the electronics' carbon
box, two shift and two clutch paddles, and the quick release with its cable coiled round the column, so that it looks right
at any angle of lock.

Drawn in the wheel's own frame (cockpit.WHEEL): x to the driver's left, y towards the driver, z up its face; the middle of
the grips is at y = 0. Every outline and control is listed in wheel_plan.py, everything printed in wheel_print.py.
"""
import math

import bpy
import numpy as np

import cockpit as C
import wheel_plan as W
import wheel_print as print_
from lettering import ribbons
from milled import cloth, inset, laid, screw, set_on, slab
from skin import Part, cap, grid, plate, tube
from smooth import Spline, area2, curve, unit
from turned import disc_cap, revolve

FACE, ALLOY, BARE, NYLON, TWILL, SUEDE = "steer_print", "alloy_anodised", "alloy_bare", "trim_black_satin", "interior_carbon", "grip_suede"
Y_PLATE, Y_POD, Y_BEZEL = 0.0100, 0.0128, 0.0152         # how far the plate's, the panels' and the screen frame's faces stand forward


def loop(points, step=13.0):
    return W.fillet(points, step)


def coloured(name):
    """Every point of a piece in one plain colour of the wheel's picture"""
    at = print_.ink(name)
    return lambda V, N: np.tile(at, (len(V), 1))


def seen_flat(V, N):
    return print_.flat(V)


# ---------------------------------------------------------------------------------------------------------------------
# The face
# ---------------------------------------------------------------------------------------------------------------------
def plates(p):
    q = loop(W.whole(W.PLATE))
    q = q if area2(q) > 0 else q[::-1]
    # the frame: its edge shows all round the carbon as a bright machined chamfer
    slab(p, [q], 0.0040, 0.0086, ALLOY, bevel=0.0011, bevel_material=BARE, back_bevel=0.0006)
    first = len(p.V)
    slab(p, [inset(q, 0.0016)], 0.0085, Y_PLATE, FACE, bevel=0.0004, back=False)
    for s in (1, -1):
        slab(p, [loop(W.side(W.POD, s))], Y_PLATE - 0.0002, Y_POD, FACE, edge=ALLOY, bevel=0.0006, bevel_material=ALLOY, back=False)
    laid(p, first, seen_flat)
    for s in (1, -1):
        for at in ((0.0925, 0.0965), (0.1158, 0.0845), (0.0605, 0.0690), (0.0600, -0.0290), (0.0795, -0.0290)):
            set_on(p, screw(0.0021, 0.0011), (s * at[0], at[1]), Y_POD)
        # what holds the grips' cores to the frame
        for at in ((0.1242, 0.0935), (0.1165, -0.0772), (0.1035, -0.0868)):
            set_on(p, screw(0.0036, 0.0019), (s * at[0], at[1]), Y_PLATE, 0.5)


def screen(p):
    """The frame round the screen and the row of lights over it; returns the screen's own glass and the lights"""
    (cx, cz), (w, h) = (np.array(W.SCREEN["at"]) * 1e-3, np.array(W.SCREEN["size"]) * 1e-3)
    box = lambda x, z, a, b, r: W.fillet([(1e3 * (x + a / 2), 1e3 * (z + b / 2), r), (1e3 * (x - a / 2), 1e3 * (z + b / 2), r), (1e3 * (x - a / 2), 1e3 * (z - b / 2), r), (1e3 * (x + a / 2), 1e3 * (z - b / 2), r)], 45)
    L = W.LEDS
    lz = L["z"] * 1e-3
    window, slot = box(cx, cz, w + 0.0016, h + 0.0016, 1.2), box(0, lz, (L["n"] * L["step"] + 1.0) * 1e-3, 0.0062, 1.5)
    slab(p, [loop(W.whole(W.BEZEL)), window, slot], Y_PLATE - 0.0002, Y_BEZEL, NYLON, bevel=0.0010, back=False)
    cap(p, _at(slot, Y_BEZEL - 0.0022), "liner_black", (0, 1, 0))
    glass = Part("STEER_screen")
    y = Y_BEZEL - 0.0016
    V = np.array([(cx + w / 2, y, cz - h / 2), (cx - w / 2, y, cz - h / 2), (cx - w / 2, y, cz + h / 2), (cx + w / 2, y, cz + h / 2)])
    glass.add(V, np.tile([0, 1.0, 0], (4, 1)), [[0, 1, 2], [0, 2, 3]], "INT_DISPLAY", uv=[(0, 0), (1, 0), (1, 1), (0, 1)])
    lights = []
    a, b = np.array(L["size"]) * 1e-3
    for i in range(L["n"]):
        x = (L["n"] - 1) / 2 * L["step"] * 1e-3 - i * L["step"] * 1e-3            # they fill from the driver's left
        q = Part(f"REVLED_WHEEL_{i}")
        slab(q, [box(x, lz, a, b, 1.4)], Y_BEZEL - 0.0024, Y_BEZEL - 0.0002, "lc_rev_led_" + C.rev_band(i, L["n"]), bevel=0.0006, back=False)
        lights.append(q)
    return glass, lights


def _at(q, y):
    return np.stack([q[:, 0], np.full(len(q), y), q[:, 1]], 1)


def button(colour, guard):
    """A push button: a black collar with a coloured cap in it; a guarded one sits down inside a taller bright collar"""
    p = Part("button")
    top = 0.0058 if guard else 0.0026
    if guard:
        revolve(p, [(0, 0.0091), (top - 0.0007, 0.0091), (top, 0.0084), (top, 0.0074), (top - 0.0009, 0.0067), (0.0012, 0.0067)], 24, BARE, crisp=25)
    else:
        revolve(p, [(0, 0.0086), (top - 0.0007, 0.0086), (top, 0.0079), (top, 0.0070), (top - 0.0013, 0.0060)], 24, ALLOY, crisp=25)
    if guard:
        disc_cap(p, 0.0012, 0.0068, 16, "liner_black")
    first = len(p.V)
    h = 0.0042 if guard else 0.0052
    revolve(p, [(0.0008, 0.0056), (h - 0.0012, 0.0056), (h - 0.00035, 0.0052), (h, 0.0043)], 20, FACE, crisp=80)
    revolve(p, [(h, 0.0043), (h - 0.0004, 0.0032), (h - 0.0006, 0.0)], 20, FACE, crisp=80)          # hollowed for the thumb
    laid(p, first, coloured(colour))
    return p


def knob(colour):
    """A rotary: a flange, a knurled barrel, a hollow top with a raised bar across it and a white line to read it by"""
    p = Part("knob")
    revolve(p, [(0, 0.0121), (0.0014, 0.0121), (0.0020, 0.0115), (0.0020, 0.0100)], 26, ALLOY, crisp=25)
    teeth, segs = 22, 22 * 3
    bite = lambda a, r: r - 0.00075 * np.abs(((a * teeth / (2 * math.pi)) % 1.0) - 0.5) * 2 * (r > 0.0101)
    revolve(p, [(0.0020, 0.0107), (0.0092, 0.0107), (0.0102, 0.0098)], segs, ALLOY, crisp=25, lobes=bite)
    first = len(p.V)
    revolve(p, [(0.0102, 0.0098), (0.0102, 0.0086)], 28, FACE)
    laid(p, first, coloured(colour))
    revolve(p, [(0.0102, 0.0086), (0.0088, 0.0082), (0.0088, 0.0)], 24, ALLOY, crisp=25)
    # the bar, and the line on it (up is the way it points)
    bar = Part("bar")
    q = W.fillet([(2.1, 11.6, 1.2), (2.6, 0, 1), (2.3, -8.0, 1.6), (-2.3, -8.0, 1.6), (-2.6, 0, 1), (-2.1, 11.6, 1.2)], 40)
    slab(bar, [q], 0.0088, 0.0142, ALLOY, bevel=0.0007, back=False)
    first = len(bar.V)
    V = np.array([(0.0006, 0.01426, 0.0012), (-0.0006, 0.01426, 0.0012), (-0.0006, 0.01426, 0.0106), (0.0006, 0.01426, 0.0106)])
    bar.add(V, np.tile([0, 1.0, 0], (4, 1)), [[0, 1, 2], [0, 2, 3]], FACE)
    laid(bar, first, coloured("white"))
    return p, bar


def controls(p):
    """The buttons on the panels. Returns the five rotaries, each a part of its own, drawn pointing straight up and standing on
    its shaft: {node: (part, where it stands, how far it is turned)}"""
    for name, ((x, z), colour, guard) in W.BUTTONS.items():
        set_on(p, button(colour, guard), (x * 1e-3, z * 1e-3), Y_POD)
    dials = {}
    for name, ((x, z), _a, _b, now, colour) in W.ROTARIES.items():
        body, bar = knob(colour)
        q = set_on(Part("ROT_" + name), body, (0, 0), 0.0).merge(bar)
        dials[q.name] = (q, (x * 1e-3, Y_PLATE, z * 1e-3), W.dial_angle(name, now))
    return dials


# ---------------------------------------------------------------------------------------------------------------------
# The grips
# ---------------------------------------------------------------------------------------------------------------------
def bell(t, at, wide):
    return np.exp(-((t - at) / wide) ** 2)


# along the grip, 0 at its upper end and 1 at its lower one: half its width, how deep it is in front and behind (mm)
_T = [0.0, 0.10, 0.22, 0.36, 0.50, 0.68, 0.84, 1.0]
_WIDE = Spline(_T, [12.6, 13.4, 14.2, 14.2, 14.7, 15.4, 14.2, 12.4])
_FRONT = Spline(_T, [8.7, 10.4, 14.2, 15.2, 15.6, 16.6, 13.4, 8.7])
_BACK = Spline(_T, [9.0, 13.5, 16.8, 17.2, 17.6, 18.4, 15.2, 9.0])


SEAM = math.radians(126)          # where the seam runs, round the grip from its outer side towards the driver


def grip(s, rows=47, segs=22):
    """One grip and the seam sewn down its inner side. The thumb lies in a hollow under the upper horn, behind a swell; three
    shallow hollows on the back take the fingers"""
    p = Part("grip")
    P = curve(np.array(W.GRIP) * 1e-3, 12)
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    L = d[-1]
    ends = np.array([0.0, 0.0012, 0.0045, 0.0100]) / L          # close rows where the ends round over
    t = np.concatenate([ends, np.linspace(ends[-1], 1 - ends[-1], rows - 6)[1:-1], 1 - ends[::-1]])
    P = np.stack([np.interp(t * L, d, P[:, k]) for k in (0, 1)], 1)
    T = unit(np.gradient(P, t, axis=0))
    out = np.stack([-T[:, 1], T[:, 0]], 1)                     # outwards, away from the plate
    out *= np.sign(out[:, :1])
    # round the grip: 0 outwards, a quarter turn is towards the driver. The seam lies in a groove of its own
    a = np.linspace(0, 2 * math.pi, segs, endpoint=False)
    a = np.sort(np.r_[a[np.abs(a - SEAM) > 0.12], SEAM - 0.085, SEAM, SEAM + 0.085])
    segs = len(a)

    def surface(t, a):
        """How far out and how far forward the skin is, in mm"""
        co, si = np.cos(a), np.sin(a)
        n = 0.86                                               # squarer than an oval
        x, y = np.sign(co) * np.abs(co) ** n, np.sign(si) * np.abs(si) ** n
        wide, deep = _WIDE(t), np.where(si > 0, _FRONT(t), _BACK(t))
        inner = np.clip(-co, 0, 1)
        thumb = 6.8 * bell(t, 0.185, 0.050) * inner ** 1.5 - 2.4 * bell(t, 0.315, 0.075) * np.clip(0.75 * inner + 0.6 * np.clip(si, 0, 1) - 0.35, 0, 1)
        fingers = -1.5 * (bell(t, 0.44, 0.045) + bell(t, 0.57, 0.045) + bell(t, 0.70, 0.045)) * np.clip(-si, 0, 1) ** 2
        groove = -0.75 * bell(a, SEAM, 0.05)
        r = 1 + (thumb + fingers + groove) / 15.0
        far = np.minimum(t, 1 - t) * L / 0.0100                 # the ends are rounded off
        r = r * (0.62 + 0.38 * np.sqrt(np.clip(1 - (1 - np.minimum(far, 1)) ** 2, 0, 1)))
        return x * wide * r, y * deep * r
    X, Y = surface(t[:, None], a[None])
    G = np.stack([s * (P[:, :1] + out[:, :1] * X * 1e-3), Y * 1e-3, P[:, 1:] + out[:, 1:] * X * 1e-3], -1)
    first = len(p.V)
    mid = np.stack([s * P[:, 0], 0 * P[:, 0], P[:, 1]], 1)[:, None]
    # one column more than there are points, so the cloth's picture closes on itself
    G = np.concatenate([G, G[:, :1]], 1)
    around = np.gradient(G, axis=1)
    around[:, 0] = around[:, -1] = 0.5 * (G[:, 1] - G[:, -2])
    N = unit(np.cross(np.gradient(G, axis=0), around))
    N *= np.sign((N * (G - mid)).sum())
    grid(p, G, SUEDE, N=N)
    round_ = np.r_[a, 2 * math.pi] / (2 * math.pi) * 0.10
    uv = np.stack([np.broadcast_to(round_, (rows, segs + 1)), np.broadcast_to(t[:, None] * L, (rows, segs + 1))], -1) / print_.SUEDE
    p.U[first] = uv.reshape(-1, 2)
    for k, e in ((0, -1), (-1, 1)):
        n = e * np.array([s * T[k, 0], 0, T[k, 1]])
        cap(p, G[k, :-1], NYLON, n)
    # the thread: one slanted stitch across the seam every 4.6 mm
    first = len(p.V)

    def at(k, a):
        x, y = surface(np.array(k), np.array(a))
        c, o = (np.array([np.interp(k, t, q[:, j]) for j in (0, 1)]) for q in (P, out))
        q = c + o * float(x) * 1e-3
        return np.array([s * q[0], float(y) * 1e-3, q[1]])
    for k in np.arange(0.075, 0.930, 0.0046 / L):
        A, B = at(k - 0.0010 / L, SEAM - 0.17), at(k + 0.0010 / L, SEAM + 0.17)
        n = unit(A + B - 2 * np.array([s * np.interp(k, t, P[:, 0]), 0, np.interp(k, t, P[:, 1])]))
        tube(p, np.array([A - n * 0.0002, 0.5 * (A + B) + n * 0.0002, B - n * 0.0002]), [0.00042, 0.00052, 0.00042], FACE, segs=4, caps=False)
    laid(p, first, coloured("teal"))
    return p


# ---------------------------------------------------------------------------------------------------------------------
# Behind the face
# ---------------------------------------------------------------------------------------------------------------------
Y_BOX = -0.0250


def box(p):
    """The electronics' box: carbon, with a bolted aluminium lid and two round plugs"""
    slab(p, [loop(W.whole(W.HOUSING))], Y_BOX, 0.0042, TWILL, bevel=0.0, front=False, back_bevel=0.0060, weave=print_.TWILL)
    lid = [(42, 60, 5), (54, 48, 5), (58, 8, 20), (58, -34, 12), (50, -62, 8)]
    slab(p, [loop(W.whole(lid))], Y_BOX - 0.0022, Y_BOX + 0.0001, ALLOY, bevel=0.0, front=False, back_bevel=0.0007)
    back = np.diag([1.0, -1.0, -1.0])
    for x, z in ((38, 55), (50, 44), (53.5, 4), (53, -36), (45, -57), (0, 55.5), (0, -57.5)):
        for s in (1, -1) if x else (1,):
            q = screw(0.0024, 0.0013, segs=8, socket=False)
            p.merge(set_on(Part("s"), q, (0, 0), 0).moved(back, (s * x * 1e-3, Y_BOX - 0.0022, z * 1e-3)))
    for x in (0.030, -0.030):
        q = Part("plug")
        revolve(q, [(0, 0.0085), (0.0030, 0.0085), (0.0030, 0.0070), (0.0110, 0.0070), (0.0120, 0.0062), (0.0120, 0.0030), (0.0170, 0.0026)], 18, ALLOY, crisp=25)
        p.merge(set_on(Part("s"), q, (0, 0), 0).moved(back, (x, Y_BOX - 0.0022, -0.046)))


def paddle(p, s, outline, y0, reach, sign=None):
    """A paddle: a dished carbon blade on an aluminium arm that swings on a pin, held off by a magnet"""
    q = loop(W.side(outline, s), 20)
    hinge = 0.060

    def bend(k):
        x = np.maximum(np.abs(k[:, 0]) - 0.078, 0)
        return np.stack([k[:, 0], y0 + reach * (x / 0.040) ** 1.6, k[:, 1]], 1)
    first = len(p.V)
    plate(p, q, bend, 0.0030, TWILL, r=0.0010, h=0.03, angle=11, edge_h=0.03, round_n=1)
    laid(p, first, cloth(print_.TWILL))
    zs = [z for _x, z, _r in outline if _x <= 62]
    z0, z1 = min(zs) * 1e-3, max(zs) * 1e-3
    mid = 0.5 * (z0 + z1)
    # the arm the blade is screwed to, its pin and the fork that carries it
    arm = [(s * 1e3 * (hinge - 0.006), 1e3 * z0 + 1, 2), (s * 1e3 * (hinge + 0.020), 1e3 * z0 + 4, 3), (s * 1e3 * (hinge + 0.020), 1e3 * z1 - 4, 3), (s * 1e3 * (hinge - 0.006), 1e3 * z1 - 1, 2)]
    slab(p, [loop(arm, 30)], y0 - 0.0060, y0 - 0.0014, ALLOY, bevel=0.0006)
    x = s * (hinge - 0.0045)
    tube(p, [(x, y0 - 0.0037, z0 - 0.0055), (x, y0 - 0.0037, z1 + 0.0055)], 0.0021, BARE, segs=8)
    for z in (z0 - 0.0032, z1 + 0.0032):
        ear = [(s * 1e3 * (hinge - 0.0115), 1e3 * (y0 - 0.0085), 2), (s * 1e3 * (hinge + 0.0025), 1e3 * (y0 - 0.0085), 2.4), (s * 1e3 * (hinge + 0.0025), 1e3 * (y0 + 0.001), 2.4), (s * 1e3 * (hinge - 0.002), 1e3 * (Y_BOX + 0.004), 1),
               (s * 1e3 * (hinge - 0.0115), 1e3 * (Y_BOX + 0.004), 1)]
        e = Part("ear")
        slab(e, [loop(ear, 30)], -0.0018, 0.0018, ALLOY, bevel=0.0005)
        p.merge(e.moved([[1, 0, 0], [0, 0, 1], [0, -1, 0]], (0, 0, z)))
    for z in (mid - 0.0085, mid + 0.0085):
        set_on(p, screw(0.0026, 0.0014, segs=10), (s * (hinge + 0.0115), z), float(bend(np.array([[s * (hinge + 0.0115), z]]))[0, 1]) + 0.0015)
    m = Part("magnet")
    revolve(m, [(0, 0.0048), (0.0052, 0.0048), (0.0058, 0.0042), (0.0058, 0.0)], 14, BARE, crisp=25)
    set_on(p, m, (s * (hinge + 0.004), mid), y0 + 0.0010)
    if sign:
        lines = {"+": [[(-1, 0), (1, 0)], [(0, -1), (0, 1)]], "-": [[(-1, 0), (1, 0)]]}[sign]
        at = np.array([s * 0.1030, 0.0360])
        put = lambda k: bend(k + at) + [0, 0.0021, 0]           # (the blade is flat between its corners: up to 0.4 mm over the curve)
        first = len(p.V)
        ribbons(p, [np.array(k) * 0.0042 for k in lines], 0.0016, put, FACE, normal=(0, 1, 0))
        laid(p, first, coloured("white"))


def release(p):
    """The quick release and the cable coiled round it: turned parts about the column"""
    back = np.array([[1.0, 0, 0], [0, -1, 0], [0, 0, -1]])
    y = Y_BOX - 0.0022
    q = Part("release")
    revolve(q, [(0, 0.031), (0.0048, 0.031), (0.0060, 0.0298), (0.0060, 0.0200), (0.0150, 0.0185), (0.0150, 0.0150)], 40, ALLOY, crisp=25)
    revolve(q, [(0.0440, 0.0150), (0.0440, 0.0205), (0.0455, 0.0220), (0.0465, 0.0220)], 40, BARE, crisp=25)
    teeth = 30
    revolve(q, [(0.0465, 0.0226), (0.0585, 0.0226)], teeth * 3, BARE, lobes=lambda a, r: r - 0.0009 * np.abs(((a * teeth / (2 * math.pi)) % 1.0) - 0.5) * 2)
    revolve(q, [(0.0585, 0.0220), (0.0600, 0.0205), (0.0600, 0.0130), (0.0900, 0.0130)], 40, BARE, crisp=25)
    revolve(q, [(0.0900, 0.0130), (0.0900, 0.0)], 20, BARE)
    revolve(q, [(0.0150, 0.0150), (0.0440, 0.0150)], 28, "steel_dark")
    p.merge(set_on(Part("s"), q, (0, 0), 0).moved(back, (0, y, 0)))
    for k in range(6):
        a = math.radians(60 * k + 30)
        bolt = set_on(Part("s"), screw(0.0028, 0.0026, segs=10, socket=False), (0, 0), 0)
        p.merge(bolt.moved(back, (0.0255 * math.sin(a), y - 0.0060, 0.0255 * math.cos(a))))
    # five turns of cable, from the plug on the box to the collar on the column
    n, turns = 12 * 5 + 1, 5.0
    a = np.linspace(0, 2 * math.pi * turns, n)
    ys = np.linspace(y - 0.0178, y - 0.0408, n)
    coil = np.stack([0.0212 * np.sin(a - 0.8), ys, 0.0212 * np.cos(a - 0.8)], 1)
    start = curve(np.array([(-0.030, y - 0.0165, -0.046), (-0.030, y - 0.0230, -0.044), (-0.0270, y - 0.0240, -0.020), coil[0]]), 5)
    tube(p, np.concatenate([start[:-1], coil]), 0.0024, NYLON, segs=5)


def build():
    """The steering wheel's parts in the wheel's frame, its shift lights in the order they come on, and its rotaries"""
    p = Part("STEER_wheel")
    plates(p)
    glass, lights = screen(p)
    dials = controls(p)
    for s in (1, -1):
        p.merge(grip(s))
        paddle(p, s, W.SHIFT, -0.0350, 0.0075, "-" if s > 0 else "+")
        paddle(p, s, W.CLUTCH, -0.0350, 0.0060)
    box(p)
    release(p)
    return [p, glass], lights, dials


def place(mats):
    """The wheel as Blender objects under STEER, which the game turns about its own y (glTF's z). Its rotaries are the nodes
    ROT_TC, ROT_ABS, ROT_CUT, ROT_MAP and ROT_SLIP under it, to be turned about their own y in the same way: at no turn a
    knob points straight up, and wheel_plan.dial_angle says how far each number lies from there"""
    parts, lights, dials = build()
    hub = bpy.data.objects.new("STEER", None)
    bpy.context.scene.collection.objects.link(hub)
    hub.location = C.PIVOT
    hub.rotation_mode = "QUATERNION"
    hub.rotation_quaternion = (math.cos(math.radians(C.TILT / 2)), math.sin(math.radians(C.TILT / 2)), 0, 0)
    tris = {}
    for q in parts + lights:
        o = q.emit(mats)
        o.parent = hub
        key = "REVLED_WHEEL" if q.name.startswith("REVLED") else q.name
        tris[key] = tris.get(key, 0) + len(o.data.polygons)
    for name, (q, at, turn) in dials.items():
        o = q.emit(mats)
        o.parent = hub
        o.location = at
        o.rotation_mode = "QUATERNION"
        o.rotation_quaternion = (math.cos(turn / 2), 0, -math.sin(turn / 2), 0)
        tris["ROT"] = tris.get("ROT", 0) + len(o.data.polygons)
    return tris, [C.rev_light(q.name, i, len(lights)) for i, q in enumerate(lights)]
