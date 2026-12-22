"""
The dash and what the driver reads and reaches: the beam under the windscreen, covered in black flock so that it doesn't
show in the glass; the display in its hooded box behind the wheel, with eleven shift lights over it; the rear camera's screen
to the right of it; the switch panel at the driver's right knee; the column, and the pedals.

Nothing here stands higher than 6.5 degrees under the driver's level gaze: over it are the bonnet and the wings' crests.
"""
import math

import numpy as np

import blocks as K
import cockpit as C
import steering
from cabin_shell import FLOOR_Z
from milled import inset, set_on, slab
from skin import Part, cap, grid, tube
from smooth import area2, curve, step, unit
from turned import disc_cap, revolve

GLOW = "lc_rev_led_"
FACE_Y = -0.318                                     # the dash's rear edge in front of the driver
SCREEN = dict(at=np.array([0.362, -0.306, 0.806]), tilt=11.0, size=(0.120, 0.090), lights=11, step=0.0150)
REAR = dict(at=np.array([0.004, -0.262, 0.795]), left=14.5, tilt=9.0, size=(0.150, 0.086))
TOWER = dict(at=np.array([0.062, -0.030, 0.612]), left=17.0, tilt=46.0, size=(0.176, 0.276))


def looking(left, tilt):
    """The frame of a face turned `left` degrees to the driver's left and leaning back by `tilt`: x left, y out of it, z up it"""
    return K.turn("z", -left) @ K.turn("x", tilt)


def build(P, L):
    p = P["cabin_dash"] = Part("interior_dash")
    beam(p, L)
    P.update(display(p))
    P["MIRROR_0"] = rear_screen(p)
    tower(p)
    column(p)
    pedals(p)


def rear_edge(x):
    """Where the dash's face is: it draws forward to the doors at its ends"""
    return FACE_Y - 0.075 * step(np.abs(x), 0.62, 0.82)


def beam(p, L):
    x = np.linspace(-0.835, 0.835, 57)
    foot = np.concatenate([L["screen_foot"], [[0.750, -0.318, 0.868], [0.840, -0.300, 0.868]]])
    ax = np.abs(x)
    y0, z0 = np.interp(ax, foot[:, 0], foot[:, 1]) - 0.010, np.interp(ax, foot[:, 0], foot[:, 2]) - 0.030
    y1 = rear_edge(x)
    y0 = np.minimum(y0, y1 - 0.030)
    low = 0.024 * step(ax, 0.70, 0.79)                           # its ends stay under the wings' skin
    rows = []
    for t in np.linspace(0, 1, 6):                               # the top, falling away from the glass
        rows.append((y0 + (y1 - 0.030 - y0) * t, z0 + (0.832 - z0) * (1 - (1 - t) ** 1.8) - low))
    for a in np.radians((22, 45, 68, 90)):                       # rolled over a 30 mm edge
        rows.append((y1 - 0.030 + 0.030 * math.sin(a), 0.802 + 0.030 * math.cos(a) - low))
    rows += [(y1 - 0.006, np.full(57, 0.760)), (y1 - 0.030, np.full(57, 0.690)), (y1 - 0.060, np.full(57, 0.668)), (y1 - 0.42, np.full(57, 0.662))]
    G = np.stack([np.stack([x, y, z], 1) for y, z in rows])
    grid(p, G[:8], K.FLOCK, out=np.array([0, 0.3, 1.0]))
    grid(p, G[7:], K.CARBON, out=np.array([0, 1.0, 0.0]) + np.array([0, 0, -1.0]) * np.linspace(0, 1, len(G) - 7)[:, None, None])
    # round outlets at both ends, one of them for the driver's face, two for the passenger's side
    for x0 in (0.668, -0.330, -0.655):
        vent(p, np.array([x0, float(rear_edge(np.array(x0))) - 0.003, 0.758]), looking(-10 if x0 > 0 else 20, -7))
    # the join down the middle of the passenger's side: a bolted cover over the looms, with a grab handle
    K.box(p, (-0.330 - 0.165, FACE_Y - 0.012, 0.735), (0.150, 0.012, 0.075), K.ALLOY, looking(0, -12), r=0.010)


def vent(p, at, M, r=0.040):
    """A round outlet with three blades"""
    t = Part("vent")
    revolve(t, [(-0.004, r), (0.010, r), (0.014, r - 0.004), (0.014, r - 0.008), (-0.004, r - 0.011)], 32, K.NYLON, crisp=40)
    disc_cap(t, -0.002, r - 0.010, 24, K.BLACK)
    q = Part("q")
    set_on(q, t, (0, 0), 0)
    for z in (-0.016, 0.0, 0.016):
        K.box(q, (0, 0.005, z), (2 * math.sqrt((r - 0.008) ** 2 - z * z), 0.012, 0.0025), K.NYLON, K.turn("x", -20), r=0.001, bevel=0.0005)
    p.merge(q.moved(M, at))


def display(p):
    """The main display: a carbon box with a hood round its screen and lights. Returns the screen and the lights"""
    M, at = looking(0, SCREEN["tilt"]), SCREEN["at"]
    w, h = SCREEN["size"]
    t = Part("display")
    # seen from the seat: straight across the top, drawn in towards the foot
    outer = wound(K.W.fillet([(100, 70, 16), (-100, 70, 16), (-86, -62, 14), (86, -62, 14)], 15))
    inner, e = inset(outer, 0.0045), outward(outer)

    def ring(q, y):
        """An outline at depth y; the hood's edge runs back towards its foot"""
        return np.stack([q[:, 0], y - 0.030 * np.clip((0.020 - q[:, 1]) / 0.09, 0, 1) * (y > 0), q[:, 1]], 1)
    y0, y1 = -0.120, 0.022
    grid(t, np.stack([ring(outer, y0), ring(outer, y1)]), K.CARBON, closed_v=True, N=np.stack([e, e]))
    grid(t, np.stack([ring(outer, y1), ring(inner, y1)]), K.CARBON, closed_v=True, out=(0, 1, 0))
    grid(t, np.stack([ring(inner, y1), ring(inner, -0.0005)]), K.BLACK, closed_v=True, N=-np.stack([e, e]))
    s0, z_lit = -0.0065, 0.0525
    glass = K.plaque(w + 0.002, h + 0.002, 0.002) + [0, s0]
    slot = K.plaque(SCREEN["lights"] * SCREEN["step"] + 0.003, 0.0085, 0.003) + [0, z_lit]
    slab(t, [inset(inner, -0.001), glass, slot], -0.006, 0.0, K.NYLON, bevel=0.0010, back=False)
    cap(t, np.stack([slot[:, 0], 0 * slot[:, 0] - 0.0030, slot[:, 1]], 1), K.BLACK, (0, 1, 0))
    p.merge(t.moved(M, at))
    made = {}
    q = Part("dash_display")
    V = np.array([(w / 2, -0.0020, s0 - h / 2), (-w / 2, -0.0020, s0 - h / 2), (-w / 2, -0.0020, s0 + h / 2), (w / 2, -0.0020, s0 + h / 2)])
    q.add(V, np.tile([0, 1.0, 0], (4, 1)), [[0, 1, 2], [0, 2, 3]], "dash_lcd_page", uv=[(0, 0), (1, 0), (1, 1), (0, 1)])
    made["dash_display"] = q.moved(M, at)
    n = SCREEN["lights"]
    for i in range(n):
        q = Part(f"REVLED_COWL_{i:02d}")
        slab(q, [K.plaque(0.0112, 0.0056, 0.0018) + [((n - 1) / 2 - i) * SCREEN["step"], z_lit]], -0.0030, 0.0006, GLOW + C.rev_band(i, n), bevel=0.0008, back=False)
        made[q.name] = q.moved(M, at)
    return made


def wound(q):
    """A closed loop, anticlockwise"""
    return q if area2(q) > 0 else q[::-1]


def outward(q):
    """The normals of the wall that stands on a loop (x, z), along y"""
    t = unit(np.roll(q, -1, 0) - np.roll(q, 1, 0))
    return np.stack([t[:, 1], 0 * t[:, 0], -t[:, 0]], 1)


def rear_screen(p):
    """The rear camera's screen on its arm. The picture is the game's live mirror (MIRROR_0): the glass is modelled a little
    round, so that it shows as wide a view as the camera of a real one"""
    M, at, (w, h) = looking(REAR["left"], REAR["tilt"]), REAR["at"], REAR["size"]
    t = Part("rear")
    frame = K.plaque(w + 0.020, h + 0.018, 0.009)
    slab(t, [frame, K.plaque(w, h, 0.003)], -0.014, 0.003, K.NYLON, bevel=0.0020, back=K.NYLON)
    K.box(t, (0, -0.017, 0), (w - 0.02, 0.012, h - 0.02), K.ALLOY, r=0.006)
    p.merge(t.moved(M, at))
    tube(p, curve([at + M @ [0, -0.020, -0.010], at + [0.004, -0.045, -0.030], at + [0.004, -0.085, -0.032]], 5), 0.010, K.ALLOY, segs=12)
    g = Part("MIRROR_0")
    x, z = np.linspace(w / 2, -w / 2, 9), np.linspace(-h / 2, h / 2, 5)
    X, Z = np.meshgrid(x, z, indexing="ij")
    G = np.stack([X, 0 * X - 0.0005, Z], -1)
    N = unit(np.stack([X / (w / 2) * math.sin(math.radians(7)), np.ones_like(X), Z / (h / 2) * math.sin(math.radians(3))], -1))
    grid(g, G, "mirror_glass", N=N)
    return g.moved(M, at)


# the switch panel, from the top row down: (colour, whether it's guarded) for a button, a name for the rest
ROWS = [[("red", True), ("red", True), "toggle", "toggle"], [("white", False), ("white", False), ("blue", False), ("blue", False)], [("green", False), ("green", False), ("yellow", False), ("yellow", False)],
        ["toggle", "toggle", "toggle", "toggle"], ["knob", "knob", "knob"], [("green", False), ("white", False), ("orange", False), ("red", True)]]


def tower(p):
    M, at, (w, h) = looking(TOWER["left"], TOWER["tilt"]), TOWER["at"], TOWER["size"]
    t = Part("tower")
    face = K.W.fillet([(5e2 * w - 6, 5e2 * h, 14), (-5e2 * w + 6, 5e2 * h, 14), (-5e2 * w, -5e2 * h, 14), (5e2 * w, -5e2 * h, 14)], 15)
    slab(t, [face], -0.055, 0.0, K.CARBON, bevel=0.003, front=False)
    slab(t, [inset(wound(face), 0.005)], -0.004, 0.0030, K.ALLOY, bevel=0.0012, back=False)
    pitch = h / len(ROWS)
    for j, row in enumerate(ROWS):
        z = h / 2 - pitch * (j + 0.5)
        for i, what in enumerate(row):
            x = (len(row) - 1) / 2 * (w / len(row) * 0.92) - i * (w / len(row) * 0.92)
            if what == "toggle":
                switch(t, x, z)
            elif what == "knob":
                a, b = steering.knob("teal")
                set_on(t, a, (x, z), 0.0030)
                t.merge(b.moved(np.eye(3), (x, 0.0030, z)))
            else:
                set_on(t, steering.button(*what), (x, z), 0.0030)
    p.merge(t.moved(M, at))
    # what carries it: a box down to the tunnel and a brace to the dash
    lower = at + M @ [0, -0.040, -0.120]
    K.box(p, (0.030, 0.090, 0.360), (0.150, 0.300, 0.120), K.CARBON, r=0.02, bevel=0.004)
    K.box(p, 0.5 * (lower + [0.030, 0.0, 0.40]), (0.130, 0.090, 0.200), K.CARBON, K.turn("x", 24), r=0.012)
    top = at + M @ [0, -0.045, 0.100]
    tube(p, [top, (0.050, -0.360, 0.700)], 0.013, K.ALLOY, segs=12)


def switch(t, x, z):
    """A toggle between two guards"""
    q = Part("switch")
    revolve(q, [(0, 0.0062), (0.0030, 0.0062), (0.0040, 0.0048), (0.0040, 0.0022)], 14, "alloy_bare", crisp=25)
    set_on(t, q, (x, z), 0.0030)
    tube(t, [(x, 0.005, z), (x, 0.0200, z + 0.0055)], [0.0018, 0.0030], "alloy_bare", segs=8)
    for s in (1, -1):
        K.box(t, (x + s * 0.0095, 0.0115, z), (0.0018, 0.018, 0.022), K.ALLOY, r=0.0008, bevel=0.0004)


def column(p):
    """The steering column from the quick release to the firewall, in its carbon shroud, and the bracket it hangs in"""
    a = C.WHEEL[:, 1]
    at = lambda d: C.PIVOT - a * d
    tube(p, [at(0.112), at(0.150)], 0.0245, K.ALLOY, segs=20)
    tube(p, [at(0.112), at(0.520)], 0.0150, "steel_dark", segs=14)
    tube(p, [at(0.520), (0.330, -0.930, 0.330)], 0.0110, "steel_dark", segs=10)
    t = Part("shroud")
    q = K.W.fillet([(34, 34, 14), (-34, 34, 14), (-40, -30, 16), (40, -30, 16)], 18)
    slab(t, [q], -0.330, -0.140, K.CARBON, bevel=0.004)
    p.merge(t.moved(C.WHEEL, C.PIVOT))
    K.box(p, at(0.300) + [0, 0, 0.034], (0.150, 0.080, 0.030), K.ALLOY, C.WHEEL, r=0.008)


def pedals(p):
    """Three pedals on a slotted plate, hinged at the floor, with their master cylinders ahead of them"""
    x0, y0 = 0.372, -0.560
    K.box(p, (x0, y0 - 0.030, FLOOR_Z + 0.012), (0.330, 0.360, 0.012), K.ALLOY, r=0.012)
    heel = K.turn("x", 62)
    K.box(p, (x0, y0 + 0.165, FLOOR_Z + 0.030), (0.330, 0.006, 0.110), K.ALLOY, heel, r=0.010)
    for x, w, h, z in ((x0 + 0.108, 0.058, 0.080, 0.330), (x0 + 0.005, 0.082, 0.085, 0.330), (x0 - 0.100, 0.052, 0.150, 0.300)):
        foot, top = np.array([x, y0 - 0.020, FLOOR_Z + 0.030]), np.array([x, y0 + 0.012, z + 0.02])
        for s in (1, -1):
            tube(p, [foot + [s * 0.014, 0, 0], top + [s * 0.010, -0.014, 0]], 0.0070, K.ALLOY, segs=10)
        K.box(p, top + [0, 0, -0.015], (w, 0.008, h), "alloy_bare", K.turn("x", 14), r=0.008, holes=[K.plaque(0.010, 0.010, 0.0049) + [i * 0.018, j * 0.022] for i in (-1, 1) for j in (-1, 0, 1)])
        tube(p, [foot + [-0.030, 0, 0], foot + [0.030, 0, 0]], 0.0090, "alloy_bare", segs=12)
        tube(p, [foot + [0, -0.030, 0.050], foot + [0, -0.200, 0.040]], 0.0170, K.ALLOY, segs=14)
