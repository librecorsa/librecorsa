"""
The LC-GT3's windscreen wiper: one arm on a post in the middle of the cowl, parked upright, with a blade that can be swept.

Three nodes, one inside the other, each to be turned about its own axis: WIPER on the shaft, WIPER_ARM on the hinge that the
arm's spring pulls towards the glass, WIPER_BLADE where the blade is clipped to the arm. The glass is bent both ways, so the
blade can only stay on it if the arm lifts, the blade tips and bends a little while they go round: sweep() works out how much
for every few degrees, and WIPER carries that table for the game. The blade's bend is the shape BEND of its mesh.
"""
import math

import numpy as np

import exterior_print as X
from form import TOPV, land
from panels import BASE, BLACK
from parts import bolt
from skin import Part, cap, grid, tube
from smooth import curve, unit
from turned import revolve

PANE = 0.0030                          # the glass lies this far under the body's surface (panels.pane)
POST = (0.045, -0.716)
SHAFT = unit(np.array([0.0, -0.42, 0.907]))          # the shaft's axis, about square to the middle of the glass
PARK = math.radians(10.0)              # how far the parked arm leans to the car's left
FROM, TO = math.radians(-44), math.radians(51)       # how far it goes to the right and to the left of straight up
KNEE, HINGE = 0.030, 0.030             # the arm's hinge pin: how far along the arm from the shaft, and how high over its foot
REACH = 0.395                          # from the shaft to the clip
HALF = 0.292                           # half the blade's length
CLIP = 0.0230                          # the clip's pin over the glass
BEND = 0.010                           # how far the blade's ends go down against its middle with BEND at 1


def on_glass(xy):
    """Points of the windscreen's outer face over flat points (x, y), and the way it faces there"""
    P = land(BASE, TOPV, np.asarray(xy, float))
    n = BASE.normal(P)
    return P - n * PANE, n


def over_glass(P):
    """How far points stand off the glass"""
    S, n = on_glass(P[:, :2])
    return ((P - S) * n).sum(1)


FOOT = on_glass([POST])[0][0]
UP = unit(np.array([0.0, 1.0, 0.0]) - SHAFT * SHAFT[1])
LEFT = np.cross(UP, SHAFT) * (1.0 if np.cross(UP, SHAFT)[0] > 0 else -1.0)


def frame(turn):
    """The axes of WIPER as columns, with the arm `turn` to the left of straight up: across the arm, along it, up the shaft"""
    y = UP * math.cos(turn) + LEFT * math.sin(turn)
    return np.stack([np.cross(y, SHAFT), y, SHAFT], 1)


def about_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1.0, 0, 0], [0, c, -s], [0, s, c]])


def blade_edge(turn, lift, tip, bend, rest, t):
    """Points t along the blade's lower edge, for a pose. `rest`: the edge's height over the clip's foot with no bend"""
    q = np.stack([0 * t, t, rest(t) - BEND * bend * (t / HALF) ** 2 - CLIP], 1) @ about_x(tip).T + [0, REACH - KNEE, CLIP_Z]
    return (q @ about_x(lift).T + [0, KNEE, HINGE]) @ frame(turn).T + FOOT


def settle(turn, rest, guess, free=3):
    """The arm's lift, the blade's tip and its bend that put it on the glass, by least squares; and how far off it still is"""
    t = np.linspace(-HALF, HALF, 21)
    v = np.array(guess, float)
    f = lambda v: over_glass(blade_edge(turn, *v, rest, t))
    for _ in range(12):
        r = f(v)
        J = np.stack([(f(v + np.eye(3)[k] * 1e-5) - r) / 1e-5 for k in range(free)], 1)
        v[:free] -= np.linalg.lstsq(J, r, rcond=None)[0]
    return v, f(v)


def _rest():
    """The parked blade's own shape: that of the glass under it, over the plane square to the shaft; and the clip's height"""
    y = REACH + np.linspace(-HALF, HALF, 25)
    M, h = frame(PARK), np.zeros(25)
    for _ in range(20):
        P = FOOT + np.stack([0 * y, y, h], 1) @ M.T
        h -= over_glass(P) / (on_glass(P[:, :2])[1] @ SHAFT)
    c = np.polyfit(y - REACH, h, 4)
    return lambda t: np.polyval(c, t) - c[-1], c[-1]


REST, _middle = _rest()
CLIP_Z = _middle + CLIP - HINGE        # the clip's height over the hinge


def sweep(step=5.0):
    """The table: how far the arm is turned from where it parks, and the lift, the tip and the bend that go with it (degrees, and 0 to 1)"""
    turns = np.unique(np.concatenate([np.arange(PARK, FROM - 1e-9, -math.radians(step)), [FROM, TO], np.arange(PARK, TO, math.radians(step))]))
    rows, worst = [], 0.0
    for order in (turns[turns >= PARK], turns[turns < PARK][::-1]):
        v = np.zeros(3)
        for turn in order:
            v, off = settle(turn, REST, v)
            rows.append((turn - PARK, *v))
            worst = max(worst, float(np.abs(off).max()))
    rows = np.array(sorted(rows))
    return rows, worst


def table():
    """What WIPER carries for the game. The axes are the nodes' own in the file: y is up the shaft, x is across the arm"""
    rows, worst = sweep()
    d = np.degrees(rows[:, :3])
    sign = float(np.sign(np.cross(frame(PARK)[:, 1], frame(PARK + 0.01)[:, 1]) @ SHAFT))          # left as a turn about the shaft
    print("wiper: %.0f to %.0f degrees, the blade stays within %.1f mm of the glass" % (d[0, 0], d[-1, 0], worst * 1e3))
    return {"turn": "WIPER about y", "lift": "WIPER_ARM about x", "tip": "WIPER_BLADE about x", "bend": "WIPER_BLADE shape BEND",
            "turns": [round(float(v) * sign, 2) for v in d[:, 0]], "lifts": [round(float(v), 3) for v in d[:, 1]], "tips": [round(float(v), 3) for v in d[:, 2]],
            "bends": [round(float(v), 3) for v in rows[:, 3]]}


# ---------------------------------------------------------------------------------------------------------------------
# The parts, each in its own node's frame: x across the arm, y along it to the blade's tip, z up the shaft
# ---------------------------------------------------------------------------------------------------------------------
UPRIGHT = np.array([[0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]])        # turned.py's axle (x) stood up


def post():
    """The shaft's collar in the cowl, the arm's head on its splines, and the nut that holds it"""
    p, q = Part("wiper_post"), Part("tmp")
    revolve(q, [(-0.030, 0.0145), (-0.0060, 0.0145), (-0.0040, 0.0125), (-0.0040, 0.0085)], 20, BLACK)
    revolve(q, [(-0.0040, 0.0085), (0.0060, 0.0085)], 14, "steel_dark")
    revolve(q, [(0.0040, 0.0120), (0.0060, 0.0132), (0.0200, 0.0132), (0.0215, 0.0118), (0.0215, 0.0060)], 20, "alloy_anodised", crisp=25)
    p.merge(q.moved(UPRIGHT))
    bolt(p, [0, 0, 0.0210], [0, 0, 1], r=0.0065, high=0.0062, material="alloy_bare", washer=0.0012)
    # the two ears that carry the arm's hinge pin
    for s in (1, -1):
        ear = np.array([(0.004, 0.0060), (0.024, 0.0215), (0.0335, 0.0245), (0.0365, 0.0300), (0.0335, 0.0355), (0.0265, 0.0360), (0.0130, 0.0215), (0.004, 0.0200)])
        slab(p, ear, s * 0.0085, 0.0030, "alloy_anodised")
    tube(p, [[-0.0118, KNEE, HINGE], [0.0118, KNEE, HINGE]], 0.0030, "alloy_bare", segs=8)
    return p


def slab(p, outline, x, thick, material):
    """A flat piece seen from the side, (y, z), with a small chamfer round its two faces"""
    L = np.asarray(outline, float)
    mid, n = L.mean(0), len(L)
    lift = lambda q, a: np.stack([np.full(n, a), q[:, 0], q[:, 1]], 1)
    small = mid + (L - mid) * 0.93
    for s in (1, -1):
        cap(p, lift(small, x + s * thick / 2), material, (s, 0, 0))
        grid(p, np.stack([lift(small, x + s * thick / 2), lift(L, x + s * (thick / 2 - 0.0005))]), material, closed_v=True, out=lift(L - mid, s * 0.02))
    a, b = lift(L, x + thick / 2 - 0.0005), lift(L, x - thick / 2 + 0.0005)
    t = np.roll(L, -1, 0) - np.roll(L, 1, 0)
    o = unit(np.stack([0 * t[:, 0], t[:, 1], -t[:, 0]], 1))
    o = o * np.sign((o * lift(L - mid, 0)).sum())
    grid(p, np.stack([a, b]), material, closed_v=True, N=np.stack([o, o]))


def arm():
    """A flat bar that narrows towards the blade, with its spring under it, and the fork that holds the blade. Laid out from the shaft,
    then moved to the hinge pin's frame"""
    p = Part("wiper_arm")
    C = curve([[0, KNEE, 0], [0, 0.060, 0.0050], [0, 0.140, 0.5 * CLIP_Z + 0.0100], [0, 0.270, 0.82 * CLIP_Z + 0.0075], [0, REACH - 0.030, CLIP_Z + 0.0035], [0, REACH - 0.004, CLIP_Z + 0.0005]], 4)
    n = len(C)
    s = np.linspace(0, 1, n)
    t = unit(np.gradient(C, axis=0))
    up = np.cross([1.0, 0, 0], t)
    wide, high = np.interp(s, [0, 0.12, 1], [0.0130, 0.0150, 0.0085]) / 2, np.interp(s, [0, 0.12, 1], [0.0095, 0.0085, 0.0050]) / 2
    sect = np.array([(1, 0.45), (0.62, 1), (-0.62, 1), (-1, 0.45), (-1, -1), (1, -1)])          # chamfered along its upper edges
    for (a, b) in zip(sect, np.roll(sect, -1, 0)):
        G = np.stack([C + np.array([1.0, 0, 0]) * (wide * k[0])[:, None] + up * (high * k[1])[:, None] for k in (a, b)])
        e = np.array([b[1] - a[1], -(b[0] - a[0])])
        N = unit(np.array([1.0, 0, 0]) * e[0] * 0.6 + up * e[1])
        grid(p, G, BLACK, N=np.stack([N, N]) * np.sign(e @ (a + b)))
    for k, d in ((0, -1), (-1, 1)):
        cap(p, np.stack([C[k] + np.array([1.0, 0, 0]) * wide[k] * a[0] + up[k] * high[k] * a[1] for a in sect]), BLACK, t[k] * d)
    # the spring, from under the pin to a hook on the arm
    a = np.linspace(0, 2 * math.pi * 8, 8 * 5 + 1)
    y = np.interp(a, [0, a[-1]], [KNEE + 0.020, KNEE + 0.066])
    mid = np.interp(y, C[:, 1], C[:, 2]) - 0.0100
    tube(p, np.stack([0.0034 * np.cos(a), y, mid + 0.0034 * np.sin(a)], 1), 0.0009, "alloy_bare", segs=4, caps=False)
    for y0, y1 in ((KNEE + 0.004, KNEE + 0.020), (KNEE + 0.066, KNEE + 0.078)):
        z0, z1 = (float(np.interp(v, C[:, 1], C[:, 2])) for v in (y0, y1))
        tube(p, [[0, y0, z0 - (0.003 if y0 < 0.05 else 0.0100)], [0, y1, z1 - (0.0100 if y0 < 0.05 else 0.004)]], 0.0010, "alloy_bare", segs=5)
    # the fork round the blade's clip, and its pin
    for s_ in (1, -1):
        slab(p, np.array([(REACH - 0.020, CLIP_Z - 0.0010), (REACH - 0.004, CLIP_Z - 0.0052), (REACH + 0.0050, CLIP_Z - 0.0042), (REACH + 0.0062, CLIP_Z + 0.0020), (REACH, CLIP_Z + 0.0055), (REACH - 0.022, CLIP_Z + 0.0060)]), s_ * 0.0060, 0.0022, BLACK)
    tube(p, [[-0.0088, REACH, CLIP_Z], [0.0088, REACH, CLIP_Z]], 0.0022, "alloy_bare", segs=8)
    return p.moved(np.eye(3), (0, -KNEE, 0))


def blade(n=17):
    """A one-piece blade: the rubber's lip on the glass, the spring steel's sheath over it and a low fin that keeps the air from
    lifting it. Laid out from the clip's pin"""
    p = Part("wiper_blade")
    t = np.linspace(-HALF, HALF, n)
    z = REST(t) - CLIP + 0.0002
    e = np.clip((HALF - np.abs(t)) / 0.030, 0.0, 1.0) ** 0.6
    # half its section: the lip, its neck, the sheath's side and the fin, leaning back from the wind
    sect = [(0.0005, 0.0), (0.0009, 0.0040), (0.0060, 0.0058), (0.0062, 0.0082), (0.0030, 0.0100), (0.0010, 0.0165), (-0.0010, 0.0165), (-0.0030, 0.0100), (-0.0062, 0.0082), (-0.0060, 0.0058), (-0.0009, 0.0040), (-0.0005, 0.0)]
    row = lambda k: np.stack([k[0] * (0.55 + 0.45 * e), t, z + min(k[1], 0.0085) + max(k[1] - 0.0085, 0.0) * e], 1)         # the fin runs out at both ends
    for i, (a, b) in enumerate(zip(sect, sect[1:] + sect[:1])):
        d = np.array([b[1] - a[1], -(b[0] - a[0])])
        N = np.tile([d[0], 0.0, d[1]], (n, 1))
        G = np.stack([row(a), row(b)])
        if i in (0, 10, 11):
            X.dyed(p, "rubber", lambda q: grid(q, G, X.SHEET, N=np.stack([N, N])))
        else:
            grid(p, G, BLACK, N=np.stack([N, N]))
    for k, s in ((0, -1), (-1, 1)):
        cap(p, np.stack([row(c)[k] for c in sect]), BLACK, (0, s, 0))
    # the clip in its middle
    for s in (1, -1):
        slab(p, np.array([(-0.026, 0.0070), (0.026, 0.0070), (0.022, 0.0165), (0.0080, 0.0270), (-0.0080, 0.0270), (-0.022, 0.0165)]) - [0, CLIP], s * 0.0034, 0.0030, BLACK)
    return p


def place(mats):
    """The three nodes with their meshes; returns the triangles"""
    import bpy
    from mathutils import Matrix

    def node(name, at, M=np.eye(3), parent=None):
        o = bpy.data.objects.new(name, None)
        o.empty_display_size = 0.1
        bpy.context.scene.collection.objects.link(o)
        o.parent = parent
        T = np.eye(4)
        T[:3, :3], T[:3, 3] = M, at
        o.rotation_mode = "QUATERNION"
        o.location, o.rotation_quaternion = at, Matrix(T.tolist()).to_quaternion()
        return o
    root = node("WIPER", FOOT, frame(PARK))
    lift = node("WIPER_ARM", (0, KNEE, HINGE), parent=root)
    tip = node("WIPER_BLADE", (0, REACH - KNEE, CLIP_Z), parent=lift)
    n = 0
    for part, parent in ((post(), root), (arm(), lift), (blade(), tip)):
        o = part.emit(mats)
        o.parent = parent
        n += len(o.data.polygons)
    o.shape_key_add(name="Basis")
    key = o.shape_key_add(name="BEND")
    for v in key.data:
        v.co.z -= BEND * (v.co.y / HALF) ** 2
    root["wiper"] = table()
    return n
