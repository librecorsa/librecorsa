"""
The dash and what stands in it: the flocked top with the hood that grows out of it over the driver's display, the carbon face
in five panels under its brow, the outlets, the rear camera's screen on its bracket, the fire pull and the battery's switch, the car's plate; and the
steering column. The shape itself is in dash_form.py, the switch panel in cabin_switches.py, the pedals in cabin_pedals.py.
"""
import math

import numpy as np

import blocks as K
import cockpit as C
import trim_sheet as D
from cabin_print import label
from dash_form import ENDS, FACE_FOOT, FACE_TOP, FLOCK_ROWS, HOOD_X, JOINTS, Dash, brow_y
from milled import inset, slab
from skin import Part, cap, grid, tube
from smooth import area2, curve, unit
from turned import disc_cap

GLOW = "lc_rev_led_"
SCREEN = dict(at=np.array([0.362, -0.306, 0.806]), tilt=11.0, size=(0.128, 0.096), lights=11, step=0.0150)
REAR = dict(at=np.array([0.004, -0.262, 0.795]), left=14.5, tilt=9.0, size=(0.150, 0.086))


def looking(left, tilt):
    """The frame of a face turned `left` degrees to the driver's left and leaning back by `tilt`: x left, y out of it, z up it"""
    return K.turn("z", -left) @ K.turn("x", tilt)


def standing(n, up=(0.0, 0.0, 1.0)):
    """The frame of a face with the normal n: x left, y out of it, z up it"""
    z = np.asarray(up, float)
    z = unit(z - n * (z @ n))
    return np.stack([np.cross(n, z), n, z], 1)


def build(P, L):
    p = P["cabin_dash"] = Part("interior_dash")
    form = Dash(L)
    beam(p, form)
    fittings(p, form)
    P.update(display(p))
    P["MIRROR_0"] = rear_screen(p, form)
    column(p)


def beam(p, form):
    flanks = np.concatenate([HOOD_X + s * np.array([0.0, 0.050, 0.096, 0.108, 0.117, 0.126, 0.135, 0.144, 0.154, 0.166, 0.180]) for s in (1, -1)])
    xs = np.linspace(-ENDS, ENDS, 47)
    xs = np.unique(np.round(np.concatenate([xs[np.abs(np.abs(xs - HOOD_X) - 0.09) > 0.085], flanks]), 4))
    S = form.section(xs)
    K.draped(p, S[:FLOCK_ROWS], K.FLOCK, out=np.array([0, 0.3, 1.0]))
    # the flock ends in a rubber bead under the brow; a sewn seam runs along the top, a hand's breadth back from it
    K.pipe(p, S[FLOCK_ROWS - 1][::2] + [0, 0, 0.0002], 0.0024, "seal", 5)
    run = np.linspace(-0.66, 0.70, 60)
    y = brow_y(run)
    G = np.stack([np.stack([run, y - d, form.top(run, y - d) + 0.0006], 1) for d in (0.026, 0.036, 0.046)])
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(G[1], axis=0), axis=1))]
    p.U[len(p.V)] = np.concatenate([D.strip("seam", far, k) for k in (0.0, 0.5, 1.0)])
    grid(p, G, K.DETAIL, out=(0, 0, 1))
    # the face, panel by panel, with a gap between them that shows the dark behind
    cuts = [ENDS, *JOINTS, -ENDS]
    gap = 0.0011
    for b, a in zip(cuts[:-1], cuts[1:]):
        lo, hi = a + (gap if a > -ENDS else 0), b - (gap if b < ENDS else 0)
        keep = xs[(xs > lo + 0.004) & (xs < hi - 0.004)]
        F = form.section(np.concatenate([[lo], keep, [hi]]))[FACE_TOP:FACE_FOOT]
        K.draped(p, F, K.CARBON, out=np.array([0, 1.0, 0.0]) + np.array([0, 0, -1.0]) * np.linspace(0, 1, len(F))[:, None, None])
    # its foot is trimmed with rubber, and from there a black liner runs forward to the firewall
    foot = S[FACE_FOOT - 1]
    K.pipe(p, foot[::2] + [0, 0.0010, 0], 0.0034, "seal", 6)
    grid(p, np.stack([foot, S[-2], S[-1]]), K.BLACK, out=(0, 0.2, -1.0))
    for x in JOINTS:
        A, B = (form.section([x + s * gap])[FACE_TOP:FACE_FOOT, 0] for s in (1, -1))
        n = np.array([0, -0.0030, 0]) * np.linspace(1, 0.2, len(A))[:, None] + np.array([0, 0, 0.0030]) * np.linspace(0, 1, len(A))[:, None]
        G = np.stack([A, A + n, B + n, B])
        grid(p, G[:2], K.BLACK, out=(-1, 0, 0))
        grid(p, G[1:3], K.BLACK, out=-n)
        grid(p, G[2:], K.BLACK, out=(1, 0, 0))
    for x in JOINTS:                                # each panel's quarter-turns
        for s in (1, -1):
            for z in (0.775, 0.712):
                if abs(x + s * 0.016 - HOOD_X) < 0.19 and z > 0.75:
                    z += 0.012
                at, n = form.on_face(x + s * 0.016, z)
                K.stud(p, at, standing(n), 0.0068, 0.0024, "quarter_turn", 12, "dark", turned=37 * s + 900 * x)


def fittings(p, form):
    for x, z, aim in ((0.626, 0.742, -14), (-0.405, 0.745, 26), (-0.660, 0.742, 20)):
        at, n = form.on_face(x, z)
        vent(p, at, standing(n), aim)
    at, n = form.on_face(-0.232, 0.748)
    M = standing(n)
    K.box(p, at + n * 0.0012, (0.106, 0.0028, 0.042), K.ALLOY, M, r=0.004, bevel=0.0006)
    label(p, "plate", M, at + n * 0.0026, 0.104)
    for x, z in ((0.047, 0.0155), (-0.047, 0.0155), (0.047, -0.0155), (-0.047, -0.0155)):
        K.stud(p, at + n * 0.0028 + M @ [x, 0, z], M, 0.0018, 0.0008, "rivet", 8)
    # the demister's slots along the foot of the glass, as dull as the dash's cover: anything brighter glints there in the driver's view
    for x in (0.10, -0.14, -0.38):
        q, m = form.on_top(x, form.front(np.array(x))[0] + 0.050)
        M = np.stack([[1, 0, 0], m, np.cross([1, 0, 0], m)], 1)
        K.box(p, q, (0.170, 0.0024, 0.020), K.FLOCK, M, r=0.008, bevel=0.0008, back=False)
        for i in range(8):
            K.brick(p, q + M @ [(i - 3.5) * 0.019, 0.0013, 0], (0.013, 0.0004, 0.010), K.BLACK, M)
    # under their marks, where a marshal reaches in through the window net: the pull for the fire system, and the battery's switch
    at, n = form.on_face(0.142, 0.727)
    M = standing(n)
    K.spin(p, [(0, 0.014), (0.004, 0.014), (0.006, 0.012), (0.006, 0.0075), (0.024, 0.0075), (0.024, 0.0)], M, at, segs=16, colour="alloy")
    c = at + n * 0.040
    tube(p, [at + n * 0.022, c], 0.0022, K.BARE, segs=8)
    first = len(p.V)
    tube(p, np.array([c + M @ [k * 0.024, 0, 0] for k in (-1, -0.86, -0.4, 0, 0.4, 0.86, 1)]), [0.0052, 0.0072, 0.0068, 0.0062, 0.0068, 0.0072, 0.0052], K.DETAIL, segs=12)
    K.coloured(p, first, "red")
    at, n = form.on_face(0.084, 0.727)
    K.spin(p, [(0, 0.0165), (0.0030, 0.0165), (0.0045, 0.0150), (0.0045, 0.0110), (0.0130, 0.0100), (0.0140, 0.0085)], M, at, segs=20, colour="dark", crisp=30)
    K.box(p, at + n * 0.0215, (0.0085, 0.0190, 0.0330), K.DETAIL, M, r=0.0035, bevel=0.0018, colour="red")                 # its key
    for x, name in ((0.142, "exit"), (0.084, "cutoff")):
        at, n = form.on_face(x, 0.764)
        label(p, name, standing(n), at + n * 0.0002, 0.027)


def vent(p, at, M, aim, r=0.0385):
    """A round outlet: a screwed ring, a ball in it that turns, and its blades"""
    t = Part("vent")
    I = np.eye(3)
    K.spin(t, [(0, r + 0.0065), (0.0030, r + 0.0065), (0.0050, r + 0.0045), (0.0050, r + 0.0005), (0.0020, r - 0.0010), (-0.0160, r - 0.0010)], I, (0, 0, 0), K.NYLON, 32, crisp=40)
    for k in range(3):
        a = math.radians(120 * k + 60)
        K.stud(t, ((r + 0.0032) * math.sin(a), 0.0050, (r + 0.0032) * math.cos(a)), I, 0.0021, 0.0010, "socket_black", 8, "dark")
    B = K.turn("z", -aim) @ K.turn("x", 12)
    q = Part("ball")
    K.spin(q, [(-0.0160, r - 0.0075), (-0.006, r - 0.0030), (0.004, r - 0.0030), (0.0095, r - 0.0065), (0.0095, r - 0.0090), (-0.0140, r - 0.0100)], I, (0, 0, 0), K.NYLON, 28, crisp=40)
    disc = Part("disc")
    disc_cap(disc, -0.0135, r - 0.0095, 20, K.BLACK)
    q.merge(disc.moved([[0.0, 0, 1], [1, 0, 0], [0, 1, 0]]))
    ri = r - 0.0098
    for z in (-0.0165, -0.0055, 0.0055, 0.0165):
        K.brick(q, (0, 0.0015, z), (2 * math.sqrt(ri ** 2 - z * z), 0.0130, 0.0016), K.NYLON, K.turn("x", -14))
    for x in (-0.012, 0.012):
        K.brick(q, (x, -0.0060, 0), (0.0014, 0.0100, 2 * math.sqrt(ri ** 2 - x * x)), K.NYLON)
    K.box(q, (0, 0.0090, 0), (0.0080, 0.0050, 0.0130), K.ALLOY, r=0.002, bevel=0.0008)
    t.merge(q.moved(B, (0, 0, 0)))
    p.merge(t.moved(M, at))


def display(p):
    """The main display under the hood: a machined case with a black glass front. Returns the screen and the lights"""
    M, at = looking(0, SCREEN["tilt"]), SCREEN["at"]
    w, h = SCREEN["size"]
    t = Part("display")
    outer = wound(K.W.fillet([(99, 57.5, 9), (-99, 57.5, 9), (-94, -64, 11), (94, -64, 11)], 18))
    s0, z_lit = -0.0070, 0.0490
    glass = K.plaque(w + 0.002, h + 0.002, 0.002) + [0, s0]
    slot = K.plaque(SCREEN["lights"] * SCREEN["step"] + 0.003, 0.0085, 0.003) + [0, z_lit]
    slab(t, [outer], -0.0100, -0.0012, K.ALLOY, bevel=0.0012, back=False)
    slab(t, [inset(outer, 0.0022), glass, slot], -0.0060, 0.0030, K.NYLON, bevel=0.0010, back=False)
    cap(t, np.stack([slot[:, 0], 0 * slot[:, 0] - 0.0004, slot[:, 1]], 1), K.BLACK, (0, 1, 0))
    # the case behind it, ribbed to shed its heat
    ring = lambda k, y: np.stack([outer[:, 0] * k, np.full(len(outer), y), outer[:, 1] * k - 0.004 * (1 - k)], 1)
    K.loft(t, [ring(0.975, -0.0098), ring(0.965, -0.0160), ring(0.86, -0.0480)], K.ALLOY)
    for x in np.linspace(-0.070, 0.070, 9):
        K.brick(t, (x, -0.0290, -0.0585), (0.0022, 0.0300, 0.0100), K.ALLOY)
    label(t, "radio", np.eye(3), (0.0, 0.0030, -0.0585), 0.030, a=(0.345, 0.09), b=(0.655, 0.23))
    for x in (0.076, 0.064, -0.064, -0.076):
        K.spin(t, [(0, 0.0032), (0.0010, 0.0032), (0.0016, 0.0026), (0.0016, 0.0)], np.eye(3), (x, 0.0030, -0.0585), segs=10, colour="grey")
    for x in (0.0800, -0.0800):                      # four keys down each side of the glass
        for z in (0.0265, 0.0085, -0.0095, -0.0275):
            K.box(t, (x, 0.0034, z), (0.0150, 0.0024, 0.0110), K.DETAIL, r=0.002, bevel=0.0007, colour="grey", back=False)
    for x in (0.0905, -0.0905):
        for z in (0.0500, -0.0560):
            K.stud(t, (x - math.copysign(0.002, x) * (z < 0), 0.0030, z), np.eye(3), 0.0026, 0.0011, "socket_black", 8, "dark")
    # it hangs between two plates bolted to the face
    for s in (1, -1):
        K.box(t, (s * 0.0935, -0.030, -0.030), (0.0040, 0.0560, 0.0360), K.ALLOY, r=0.006, bevel=0.0008)
        K.stud(t, (s * 0.0955, -0.024, -0.030), K.turn("z", -90 * s), 0.0048, 0.0030, "socket", 10)
    p.merge(t.moved(M, at))
    made = {}
    q = Part("dash_display")
    y = -0.0002
    V = np.array([(w / 2, y, s0 - h / 2), (-w / 2, y, s0 - h / 2), (-w / 2, y, s0 + h / 2), (w / 2, y, s0 + h / 2)])
    q.add(V, np.tile([0, 1.0, 0], (4, 1)), [[0, 1, 2], [0, 2, 3]], "dash_lcd_page", uv=[(0, 0), (1, 0), (1, 1), (0, 1)])
    made["dash_display"] = q.moved(M, at)
    n = SCREEN["lights"]
    for i in range(n):
        q = Part(f"REVLED_COWL_{i:02d}")
        slab(q, [K.plaque(0.0112, 0.0056, 0.0018) + [((n - 1) / 2 - i) * SCREEN["step"], z_lit]], -0.0006, 0.0026, GLOW + C.rev_band(i, n), bevel=0.0008, back=False)
        made[q.name] = q.moved(M, at)
    return made


def wound(q):
    """A closed loop, anticlockwise"""
    return q if area2(q) > 0 else q[::-1]


def rear_screen(p, form):
    """The rear camera's screen on its bracket. The picture is the game's live mirror (MIRROR_0): the glass is modelled a little
    round, so that it shows as wide a view as the camera of a real one"""
    M, at, (w, h) = looking(REAR["left"], REAR["tilt"]), REAR["at"], REAR["size"]
    t = Part("rear")
    frame = wound(K.W.fillet([(5e2 * w + 9, 5e2 * h + 9, 9), (-5e2 * w - 9, 5e2 * h + 9, 9), (-5e2 * w - 9, -5e2 * h - 17, 9), (5e2 * w + 9, -5e2 * h - 17, 9)], 18))
    slab(t, [frame, K.plaque(w, h, 0.003)], -0.0140, 0.0030, K.NYLON, bevel=0.0018, back=K.NYLON)
    K.box(t, (0, -0.0190, -0.003), (w - 0.030, 0.0120, h - 0.020), K.ALLOY, r=0.006, bevel=0.0015)
    zf = -h / 2 - 0.0095
    for x in (0.060, 0.047, 0.034):
        K.spin(t, [(0, 0.0036), (0.0010, 0.0036), (0.0016, 0.0030), (0.0016, 0.0)], np.eye(3), (x, 0.0030, zf), segs=10, colour="grey")
    label(t, "radio", np.eye(3), (-0.052, 0.0030, zf), 0.026, a=(0.345, 0.09), b=(0.655, 0.23))
    # a yoke on the back, clamped to the arm by a thumb wheel each side
    for s in (1, -1):
        K.box(t, (s * 0.030, -0.0340, 0.004), (0.0040, 0.0240, 0.0300), K.ALLOY, r=0.004, bevel=0.0008)
        K.spin(t, [(0, 0.0085), (0.0080, 0.0085), (0.0090, 0.0075), (0.0090, 0.0)], K.turn("z", -90 * s), (s * 0.032, -0.0360, 0.004), segs=18, strip="knurl", crisp=40)
    p.merge(t.moved(M, at))
    pin = at + M @ [0, -0.0360, 0.004]
    foot, n = form.on_face(0.004, 0.768)
    F = standing(n)
    K.box(p, foot + n * 0.002, (0.080, 0.004, 0.030), K.ALLOY, F, r=0.005, bevel=0.0008)
    for x in (0.031, -0.031):
        K.stud(p, foot + n * 0.004 + F @ [x, 0, 0], F, 0.0050, 0.0034, "socket", 10)
    d = unit(pin - foot)
    A = np.stack([unit(np.cross(d, [0, 0, 1.0])), d, unit(np.cross(unit(np.cross(d, [0, 0, 1.0])), d))], 1)
    A[:, 0] *= np.sign(np.linalg.det(A))
    K.box(p, 0.5 * (pin + foot), (0.0540, np.linalg.norm(pin - foot) + 0.006, 0.0070), K.ALLOY, A, r=0.002, bevel=0.0010)
    tail = at + M @ [-0.040, -0.026, -0.020]
    out, _n = form.on_face(-0.075, 0.745)
    K.pipe(p, curve(np.array([tail, tail + M @ [0, -0.030, -0.012], out + [0.01, 0.030, -0.004], out]), 5), 0.0032, "sleeve", 6)
    g = Part("MIRROR_0")
    x, z = np.linspace(w / 2, -w / 2, 9), np.linspace(-h / 2, h / 2, 5)
    X, Z = np.meshgrid(x, z, indexing="ij")
    G = np.stack([X, 0 * X - 0.0005, Z], -1)
    N = unit(np.stack([X / (w / 2) * math.sin(math.radians(7)), np.ones_like(X), Z / (h / 2) * math.sin(math.radians(3))], -1))
    grid(g, G, "mirror_glass", N=N)
    return g.moved(M, at)


def column(p):
    """The steering column from the quick release to the firewall, in its carbon shroud, and the bracket it hangs in"""
    a = C.WHEEL[:, 1]
    at = lambda d: C.PIVOT - a * d
    W = C.WHEEL
    K.spin(p, [(0, 0.0150), (0, 0.0235), (0.0015, 0.0250), (0.0100, 0.0250), (0.0115, 0.0235), (0.0115, 0.0205), (0.0300, 0.0205)], W @ K.turn("x", 180), at(0.112), K.ALLOY, 24, crisp=25)
    for k in range(4):
        e = W @ [0.0250 * math.sin(k * math.pi / 2 + 0.6), 0, 0.0250 * math.cos(k * math.pi / 2 + 0.6)]
        K.stud(p, at(0.1178) + e, standing(unit(e), a), 0.0026, 0.0014, "socket", 8)
    tube(p, [at(0.112), at(0.520)], 0.0150, "steel_dark", segs=14)
    tube(p, [at(0.520), (0.330, -0.930, 0.330)], 0.0110, "steel_dark", segs=10)
    K.spin(p, [(-0.030, 0.0190), (-0.022, 0.0215), (0.022, 0.0215), (0.030, 0.0190)], W, at(0.520), segs=12, colour="alloy")
    # the shroud: a tapered carbon tube, split along its sides
    q = lambda k, lift=0.0: K.W.fillet([(34 * k, 33 * k + lift, 13 * k), (-34 * k, 33 * k + lift, 13 * k), (-39 * k, -30 * k + lift, 15 * k), (39 * k, -30 * k + lift, 15 * k)], 18)
    rows = [(0.880, 0.1400), (0.945, 0.1408), (0.985, 0.1430), (1.0, 0.1470), (1.04, 0.220), (1.16, 0.330)]
    K.loft(p, [C.on_wheel(np.stack([q(k)[:, 0], np.full(len(q(k)), -d), q(k)[:, 1]], 1)) for k, d in rows], K.CARBON, caps=(True, False))
    for s in (1, -1):
        side = lambda d, k: C.on_wheel(np.array([[s * 0.0368 * k, -d, 0.0]]))[0]
        K.brick(p, 0.5 * (side(0.147, 1.0) + side(0.330, 1.16)), (0.0006, 0.183, 0.0014), K.BLACK, W @ K.turn("z", 1.9 * s))
        for d, k in ((0.165, 1.012), (0.225, 1.047)):
            for z in (0.012, -0.012):
                K.stud(p, side(d, k) + W @ [-s * z * 0.08, 0, z], W @ K.turn("z", -90 * s), 0.0034, 0.0016, "quarter_turn", 10, "dark")
    K.box(p, at(0.300) + [0, 0, 0.040], (0.150, 0.080, 0.012), K.ALLOY, W, r=0.008, bevel=0.0015)
