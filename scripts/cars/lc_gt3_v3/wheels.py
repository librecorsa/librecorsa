"""
The LC-GT3's wheels: 18 inch forged centre-lock rims, 12.5J front and 13J rear, each with seven spokes that part into two
near the rim. Front and rear are the same drawing on a different dish: the front's hub sits 7 cm inside the rim's edge, the
rear's 12, behind a deep stepped lip. Tyres are in tyres.py, what stands behind the spokes in brakes.py.

Each part is laid out for a left wheel about its own axle: x out of the car, y to the rear, z up. place() makes the nodes the
game looks for: WHEEL_xx (turns) with WHEEL_xx_RIM and WHEEL_xx_TYRE, and HUB_xx (steers, does not turn) with the caliper
and the upright.
"""
import math

import bpy
import numpy as np

import blocks
import brakes
import tyres
from parts import ring_flat
from skin import WOVEN, Part, cap, fill, grid, tube
from smooth import Spline, simplify_closed, smin, unit
from turned import block, bolt, disc_cap, polar, revolve

AXLES = {"F": dict(y=-1.35, half=0.85, camber=-3.2), "R": dict(y=1.35, half=0.845, camber=-2.3)}
ALLOY, EDGE, NUT = "rim_alloy_black", "alloy_bare", "hub_nut_alloy"

N = 7                                  # spokes
STEP = 2 * math.pi / N
SEGS, FINE = 70, 105                   # round the rim, and round its outer lip, which is seen against the tyre: a whole number per spoke
HUB_R, BORE, FACE_R, WINDOW_R = 0.0740, 0.0360, 0.2140, 0.2040        # the hub's disc, its bore, where the face meets the barrel, the windows' outer edge
FORK, SPREAD = 0.128, STEP / 4         # where a spoke parts, and how far its two feet stand either side of it at the rim
ROLL = 0.0032                          # the rounding of the windows' front edges
BARREL_R = 0.2222                      # the barrel's bore behind the face: the caliper has to turn freely in it

# the face over the radius, from the hub to the barrel: how far out its front stands, and how thick it is
_R = [0.036, 0.074, 0.110, 0.150, 0.190, 0.214]
FRONT = {"F": Spline(_R, [0.0740, 0.0748, 0.0806, 0.0950, 0.1135, 0.1215]), "R": Spline(_R, [0.0330, 0.0338, 0.0375, 0.0490, 0.0680, 0.0780])}
THICK = Spline(_R, [0.042, 0.042, 0.037, 0.033, 0.029, 0.026])


def lip_x(axle):
    """The rim's outer edge along the axle"""
    return tyres.W[axle] / 2 - 0.0095


# ---------------------------------------------------------------------------------------------------------------------
# the face
# ---------------------------------------------------------------------------------------------------------------------
def bar(q, a, b, wa, wb):
    """The distance from a tapering bar between a and b, wa and wb wide"""
    d = np.asarray(b) - a
    t = np.clip(((q - a) @ d) / (d @ d), 0, 1)
    return np.linalg.norm(q - (np.asarray(a) + t[:, None] * d), axis=1) - 0.5 * (wa + (wb - wa) * t)


def metal(q):
    """How far a point of the wheel's plane is from the metal of the spokes (more than 0 in the windows); the first spoke
    lies along the first axis. Its blends are the fillets"""
    at = lambda r, a: np.array([r * math.cos(a), r * math.sin(a)])
    d = None
    for k in (-1, 0, 1):
        a = k * STEP
        for piece in (bar(q, at(0.04, a), at(FORK + 0.012, a), 0.0300, 0.0205), bar(q, at(FORK, a), at(0.232, a + SPREAD), 0.0170, 0.0150), bar(q, at(FORK, a), at(0.232, a - SPREAD), 0.0170, 0.0150)):
            d = piece if d is None else smin(d, piece, 0.016)
    r = np.linalg.norm(q, axis=1)
    return smin(smin(d, r - HUB_R, 0.020), WINDOW_R - r, 0.014)


def window(centre, n=420):
    """The outline of the window round a point: rays out to the metal"""
    a = np.linspace(0, 2 * math.pi, n, endpoint=False)
    D = np.stack([np.cos(a), np.sin(a)], 1)
    lo, hi = np.zeros(n), np.zeros(n)
    live = np.ones(n, bool)
    for t in np.arange(0.002, 0.12, 0.002):
        out = metal(centre + D * t) < 0
        hit = live & out
        lo[hit], hi[hit] = t - 0.002, t
        live &= ~out
        if not live.any():
            break
    for _ in range(18):
        m = 0.5 * (lo + hi)
        out = metal(centre + D * m[:, None]) < 0
        lo, hi = np.where(out, lo, m), np.where(out, m, hi)
    return simplify_closed(centre + D * lo[:, None], 0.00016)


def spun(L, k):
    c, s = math.cos(k * STEP), math.sin(k * STEP)
    return L @ np.array([[c, s], [-s, c]])


def outward(L):
    t = unit(np.roll(L, -1, 0) - np.roll(L, 1, 0))
    return np.stack([t[:, 1], -t[:, 0]], 1)


def pocket():
    """The slot milled down the middle of each spoke's face"""
    a, b, w0, w1 = 0.0800, 0.1290, 0.0058, 0.0036
    t = np.linspace(-math.pi / 2, math.pi / 2, 5)
    return np.concatenate([np.stack([b + w1 * np.cos(t), w1 * np.sin(t)], 1), np.stack([a - w0 * np.cos(t), -w0 * np.sin(t)], 1)])


def face(p, axle):
    """The spokes with their fillets, the hub's disc and the ring that joins the barrel: a front, a back, and walls between"""
    xf = lambda q: FRONT[axle](np.linalg.norm(q, axis=1))
    xb = lambda q: xf(q) - THICK(np.linalg.norm(q, axis=1))
    lift = lambda q, x: np.stack([x, q[:, 0], q[:, 1]], 1)

    def normal(q, fn, sign):
        e = 1e-4
        g = np.stack([(fn(q + [e, 0]) - fn(q - [e, 0])) / (2 * e), (fn(q + [0, e]) - fn(q - [0, e])) / (2 * e)], 1)
        return unit(np.stack([np.ones(len(q)), -g[:, 0], -g[:, 1]], 1)) * sign
    big = window(np.array([0.150 * math.cos(STEP / 2), 0.150 * math.sin(STEP / 2)]))
    small = window(np.array([0.188, 0.0]))
    wins = [spun(L, k) for k in range(N) for L in (big, small)]
    slots = [spun(pocket(), k) for k in range(N)]
    outer, inner = ring_flat((0, 0), FACE_R, FINE), ring_flat((0, 0), BORE, 28)
    for fn, sign, loops, keep in ((xf, 1.0, [L + outward(L) * ROLL for L in wins] + slots, True), (xb, -1.0, wins, False)):
        # a few loose points along the spokes and round the hub, so the dish is followed
        r = np.array([0.055, 0.092, 0.118]) if not keep else np.array([0.056])
        loose = np.concatenate([[(k * math.cos(j * STEP), k * math.sin(j * STEP)) for k in r] for j in range(N)])
        Q, T, _b = fill([outer, inner] + loops, loose)
        M = normal(Q, fn, sign)
        p.add(lift(Q, fn(Q)), M, T if sign > 0 else T[:, ::-1], ALLOY)
    for L in wins:
        o = outward(L)
        G, front, back = L + o * ROLL, xf(L), xb(L)
        side = np.stack([0 * front, -o[:, 0], -o[:, 1]], 1)
        # a chamfer that is lit as a rounding: its normals turn from the face's to the wall's
        grid(p, np.stack([lift(G, xf(G)), lift(L, front - ROLL)]), ALLOY, closed_v=True, N=np.stack([normal(G, xf, 1.0), side]))
        grid(p, np.stack([lift(L, front - ROLL), lift(L, back)]), ALLOY, closed_v=True, N=np.stack([side, side]))
    for L in slots:
        o = outward(L)
        down = np.stack([0 * o[:, 0], -o[:, 0], -o[:, 1]], 1)
        grid(p, np.stack([lift(L, xf(L)), lift(L - o * 0.0012, xf(L) - 0.0050)]), ALLOY, closed_v=True, N=np.stack([down, down]))
        q = L - o * 0.0012
        cap(p, lift(q, xf(q) - 0.0050), ALLOY, (1, 0, 0))


# ---------------------------------------------------------------------------------------------------------------------
# barrel, nut and small parts
# ---------------------------------------------------------------------------------------------------------------------
def barrel(p, axle):
    e, r0 = lip_x(axle), tyres.RIM_R
    xf, xb = float(FRONT[axle](FACE_R)), float(FRONT[axle](FACE_R) - THICK(FACE_R))
    # inside: from the face's back out to the bore and along it to the inboard edge
    revolve(p, [(xb, FACE_R), (xb - 0.010, BARREL_R), (-e + 0.012, BARREL_R), (-e, r0 + 0.0080), (-e + 0.0005, r0 + 0.0155), (-e + 0.0050, r0 + 0.0182), (-e + 0.0100, r0 + 0.0140)], SEGS, ALLOY)
    # outside: the edge that holds the tyre's bead, a bright turned face on it, and the stepped lip down to the face
    revolve(p, [(e - 0.0100, r0 + 0.0140), (e - 0.0055, r0 + 0.0182), (e - 0.0020, r0 + 0.0172)], FINE, ALLOY)
    # (the rear's is turned bright as far in as its first step, so that its depth can be seen)
    bright = [(e - 0.0020, r0 + 0.0172), (e, r0 + 0.0140), (e - 0.0010, r0 + 0.0060)]
    if axle == "R":
        lip = [(e - 0.0060, r0 - 0.0035), (e - 0.0300, r0 - 0.0050), (e - 0.0330, r0 - 0.0100), (xf + 0.0030, r0 - 0.0112), (xf, FACE_R)]
        bright += lip[:2]
        lip = lip[1:]
    else:
        lip = [(e - 0.0010, r0 + 0.0060), (e - 0.0050, r0 - 0.0040), (xf + 0.0110, r0 - 0.0060), (xf + 0.0085, r0 - 0.0112), (xf + 0.0020, r0 - 0.0124), (xf, FACE_R)]
    revolve(p, bright, FINE, EDGE)
    revolve(p, lip, FINE, ALLOY, crisp=20)
    # the balance weights: a row of stick-on segments on the flat band behind the face, and the valve in the next window
    for k in range(7):
        block(p, (xb - 0.032, xb - 0.014), (BARREL_R - 0.0040, BARREL_R + 0.0002), 0.0145, 2.5 * STEP + (k - 3) * 0.0152 / BARREL_R, "steel_dark", slope=0.0008)
    a = 4.5 * STEP
    foot, top = polar(xf - 0.014, FACE_R + 0.001, a), polar(xf + 0.020, FACE_R - 0.018, a)
    d = unit(top - foot)
    tube(p, [foot, foot + d * 0.004, foot + d * 0.0045, top - d * 0.010], [0.0062, 0.0062, 0.0040, 0.0040], EDGE, segs=8, caps=False)
    tube(p, [top - d * 0.011, top - d * 0.0015, top], [0.0050, 0.0050, 0.0034], "trim_black_satin", segs=8)


LOBES = 10


def nut(p, axle):
    """The centre-lock nut: ten lugs for the wheel gun's socket, a cone seat under it, the spindle's end inside it, and the
    spring-loaded pin with its two ears that keeps it from backing off"""
    x = float(FRONT[axle](BORE))

    def lugs(a, r):
        w = np.cos(LOBES * a)
        return np.where(r > 0.0385, r - 0.0052 * (0.5 - 0.5 * np.clip(w * 1.7, -1, 1)) * np.clip((r - 0.0385) / 0.003, 0, 1), r)
    revolve(p, [(x - 0.004, 0.0480), (x + 0.0035, 0.0480), (x + 0.0050, 0.0465), (x + 0.0050, 0.0400)], 30, NUT)
    revolve(p, [(x + 0.0050, 0.0452), (x + 0.0300, 0.0452), (x + 0.0345, 0.0405), (x + 0.0345, 0.0315), (x + 0.0325, 0.0295), (x + 0.0080, 0.0290)], LOBES * 6, NUT, phase=math.pi / (LOBES * 6), lobes=lugs, crisp=24)
    # the spindle, its end hollow, the pin through it
    revolve(p, [(x + 0.0080, 0.0290), (x + 0.0080, 0.0262)], 20, "steel_dark")
    revolve(p, [(x + 0.0080, 0.0262), (x + 0.0275, 0.0262), (x + 0.0290, 0.0245), (x + 0.0290, 0.0165), (x + 0.0180, 0.0165)], 20, "steel_dark")
    revolve(p, [(x + 0.0180, 0.0165), (x + 0.0180, 0.0100), (x + 0.0400, 0.0100), (x + 0.0430, 0.0076), (x + 0.0415, 0.0040)], 14, EDGE)
    disc_cap(p, x + 0.0415, 0.0040, 14, EDGE)
    for k in (0.0, math.pi):
        block(p, (x + 0.0300, x + 0.0365), (0.0085, 0.0310), 0.0075, k + 0.5 * STEP, EDGE, slope=0.0010)


def pins(p, axle):
    """The seven drive pins that carry the torque from the hub, in the metal between the spokes' roots"""
    x = float(FRONT[axle](0.060))
    for k in range(N):
        a = (k + 0.5) * STEP
        bolt(p, x - 0.0002, (0.0590 * math.cos(a), 0.0590 * math.sin(a)), 0.0074, 0.0052, 12, EDGE)


def rim(axle):
    p = Part("rim")
    face(p, axle)
    barrel(p, axle)
    nut(p, axle)
    pins(p, axle)
    brakes.disc(p, axle, float(FRONT[axle](HUB_R) - THICK(HUB_R)))
    return p


# ---------------------------------------------------------------------------------------------------------------------
# the nodes
# ---------------------------------------------------------------------------------------------------------------------
def node(name, at):
    o = bpy.data.objects.new(name, None)
    o.empty_display_size = 0.2
    o.location = at
    bpy.context.scene.collection.objects.link(o)
    return o


def place(mats):
    """The four corners; returns the triangles of each piece"""
    tris = {}
    for axle, spec in AXLES.items():
        c, s = math.cos(math.radians(spec["camber"])), math.sin(math.radians(spec["camber"]))
        lean = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
        pieces = {"TYRE": tyres.tyre(axle), "RIM": rim(axle), "caliper": brakes.caliper(axle), "upright": brakes.upright(axle)}
        for q in pieces.values():
            q.moved(lean)
        for side, sign in (("L", 1.0), ("R", -1.0)):
            corner = side + axle
            at = (sign * spec["half"], spec["y"], tyres.R[axle])
            turning, still = node(f"WHEEL_{corner}", at), node(f"HUB_{corner}", at)
            q = brakes.arms((spec["half"], spec["y"], tyres.R[axle]), axle)
            q = q if sign > 0 else q.mirrored()
            q.name = f"SUSPENSION_{corner}"
            tris[f"{axle} arms"] = tris.get(f"{axle} arms", 0) + len(q.emit(mats).data.polygons)
            for name, q in pieces.items():
                parent = turning if name.isupper() else still
                m = q if sign > 0 else q.mirrored()
                m.name = f"{parent.name}_{name}"
                o = blocks.weave(m, WOVEN).emit(mats)
                o.parent = parent
                tris[f"{axle} {name}"] = tris.get(f"{axle} {name}", 0) + len(o.data.polygons)
    return tris
