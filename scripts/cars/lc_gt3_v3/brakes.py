"""
What stands behind the LC-GT3's spokes: iron discs, vented and grooved, floating on black anodised bells; one-piece calipers, six
pistons in front and four behind, on a brake maker's name of my own, Mordane; the brake duct's end plate, and the upright
with the ends of its arms as far as they show.

Everything is laid out for a left wheel about its own axle: x out of the car, y to the rear, z up.
"""
import math

import numpy as np

import exterior_print as X
import lettering as A
from skin import Part, grid, plate, tube
from smooth import path
from turned import arc_box, block, bolt, disc_cap, polar, revolve

IRON, TEAL, BELL, HAT, STEEL = "brake_disc_iron", "brake_caliper_teal", "alloy_bare", "alloy_anodised", "steel_dark"
DISC = {"F": dict(r=0.1950, band=0.060, x=-0.0660, half=0.0175, grooves=12), "R": dict(r=0.1825, band=0.050, x=-0.0850, half=0.0160, grooves=12)}
CALIPER = {"F": dict(at=28.0, long=0.262, wide=0.030, pistons=((-0.066, 0.0165), (-0.004, 0.0180), (0.060, 0.0200))),        # degrees from straight back, towards the top
           "R": dict(at=152.0, long=0.206, wide=0.028, pistons=((-0.036, 0.0190), (0.036, 0.0170)))}
PAD = 0.0210                           # from the disc's face to the caliper's half: the pad and its plate
NAME = "MORDANE"


def disc(p, axle, bell_x):
    """The disc and its bell; `bell_x`: the back of the wheel's hub, which the bell is clamped against"""
    d = DISC[axle]
    r1, r0, xo, xi = d["r"], d["r"] - d["band"], d["x"] + d["half"], d["x"] - d["half"]
    n, wide, deep = d["grooves"], 0.0034, 0.0016
    u = np.linspace(0, 1, 5)
    r = r0 + (r1 - r0) * u
    lead = 0.36 * u - 0.10 * u ** 2 - 0.42 * np.maximum(u - 0.62, 0) ** 2 * 4          # each groove leans back and hooks at its outer end
    step = 2 * math.pi / n
    half = wide / 2 / r
    out = np.array([1.0, 0, 0])
    for k in range(n):
        a = k * step + lead
        t = np.linspace(0, 1, 5)[:, None]
        A0, A1 = a + half, a + step - half
        G = polar(xo, r[None], A0 + (A1 - A0) * t)
        p.U[len(p.V)] = X.disc_uv(u[None], A0 + (A1 - A0) * t).reshape(-1, 2)
        grid(p, G, IRON, N=np.broadcast_to(out, G.shape))
        G = polar(xo - deep, r[None], np.stack([a - half, a + half]))
        grid(p, G, "liner_black", N=np.broadcast_to(out, G.shape))
        for s in (1, -1):
            e = polar(0, 1, a)
            side = np.stack([0 * a, e[:, 2], -e[:, 1]], 1) * s
            G = np.stack([polar(xo, r, a + s * half), polar(xo - deep, r, a + s * half)])
            grid(p, G, IRON, N=np.broadcast_to(side, G.shape))
    cheek = 0.0092                    # the thickness of each of the disc's two plates; between them the vanes
    m = 48
    revolve(p, [(xo - 0.0008, r1), (xo - cheek, r1)][::-1], m, IRON)
    revolve(p, [(xi, r1), (xi + cheek, r1)], m, IRON)
    revolve(p, [(xi + cheek, r1), (xi + cheek, r1 - 0.014)], m, IRON)
    revolve(p, [(xo - cheek, r1 - 0.014), (xo - cheek, r1)], m, IRON)
    revolve(p, [(xi + cheek, r1 - 0.014), (xo - cheek, r1 - 0.014)], m, "liner_black")
    a = np.linspace(0, 2 * math.pi, m + 1)
    p.U[len(p.V)] = X.disc_uv(np.array([[0.0], [1.0]]), a[None]).reshape(-1, 2)
    G = polar(xi, np.array([[r0], [r1]]), a[None])
    grid(p, G, IRON, N=np.broadcast_to([-1.0, 0, 0], G.shape))
    revolve(p, [(xo, r0), (xi, r0)], m, IRON)
    w = (xi + cheek, xo - cheek)
    for k in range(36):
        a = 2 * math.pi * k / 36
        q = np.array([a - 0.011, a + 0.011])
        G = polar(np.array(w)[:, None], r1 - 0.0015, q[None])
        grid(p, G, IRON, N=np.broadcast_to(polar(0, 1, a), G.shape))
    # the bell: a hat from the hub's back to a flange, and the bobbins that carry the disc on it
    rb = r0 - 0.0155
    revolve(p, [(bell_x, 0.050), (bell_x, 0.0905), (bell_x - 0.0045, 0.0950), (xo + 0.0060, rb - 0.0080), (xo + 0.0010, rb), (xo - 0.0085, rb)][::-1], 36, HAT, crisp=40)
    rc, count = r0 - 0.0070, 8
    for k in range(count):
        a = 2 * math.pi * (k + 0.5) / count
        block(p, (xo - 0.0085, xo - 0.0012), (rb - 0.006, r0 + 0.002), 0.0195, a, STEEL, slope=0.0)
        bolt(p, xo - 0.0014, (rc * math.cos(a), rc * math.sin(a)), 0.0072, 0.0030, 8, BELL)


def caliper(axle):
    """Two halves joined by three bridges over the disc, so the pads' plates show between them; piston caps on the outer half,
    bleed nipples, the line that joins the halves and the hose that feeds them"""
    c, d = CALIPER[axle], DISC[axle]
    p = Part("caliper")
    at, L = math.radians(c["at"]), c["long"] / 2
    r1, r0 = d["r"], d["r"] - d["band"]
    top, foot = r1 + 0.0175, r0 - 0.0080             # (the rim's bore is 27 mm outside the front disc)
    rm = 0.5 * (r0 + r1)
    # flat coordinates: s along the disc's circle at its outer edge, r out from the axle
    lay = lambda x: (lambda q: polar(np.full(len(q), x) if np.isscalar(x) else x(q), q[:, 1], at + q[:, 0] / r1))
    ends = 0.014
    outline = [(-L + ends, foot + 0.012, "c"), (-L, foot + 0.030, "c"), (-L, top - 0.016, "c"), (-L + 0.020, top, "c"), (L - 0.020, top, "c"), (L, top - 0.016, "c"), (L, foot + 0.030, "c"),
               (L - ends, foot + 0.012, "c")]
    # the lower edge follows the pistons
    for s, rad in sorted(c["pistons"], reverse=True):
        outline += [(s + rad * 0.95, foot + 0.004, "c"), (s, foot - 0.002), (s - rad * 0.95, foot + 0.004, "c")]
    P = path(outline, per=2, closed=True)
    plain = path(outline[:8] + [(L - 0.05, foot, "c"), (0.05 - L, foot, "c")], per=1, closed=True)
    w = c["wide"]
    x_out, x_in = d["x"] + d["half"] + PAD + w / 2, d["x"] - d["half"] - PAD - w / 2
    plate(p, P, lay(x_out), w, TEAL, r=0.0050, h=0.08, corner=0.0, edge_h=0.05, angle=16, round_n=1)
    plate(p, plain, lay(x_in), w, TEAL, r=0.0050, h=0.09, corner=0.0, edge_h=0.06, angle=16, round_n=1)
    # bridges: one at each end, one in the middle, over the disc's edge
    turn = lambda s: at + s / r1
    for s0, s1 in ((-L + 0.010, -L + 0.042), (-0.0135, 0.0135), (L - 0.042, L - 0.010)):
        arc_box(p, (x_in, x_out), (top - 0.0145, top - 0.0020), (turn(s0), turn(s1)), 2, TEAL)
    # pads: the steel plate behind each and the lining against the disc
    for sign in (1, -1):
        face = d["x"] + sign * d["half"]
        back = sorted((face + sign * 0.0135, face + sign * 0.0195))
        arc_box(p, back, (r0 + 0.002, r1 + 0.0110), (turn(-L + 0.046), turn(L - 0.046)), 4, STEEL)
        arc_box(p, sorted((face + sign * 0.0008, face + sign * 0.0135)), (r0 + 0.002, r1 - 0.0010), (turn(-L + 0.052), turn(L - 0.052)), 4, "liner_black")
    # the outer half's piston caps, each a stepped plug with a ring groove
    face = x_out + w / 2
    for s, rad in c["pistons"]:
        y, z = polar(0, rm - 0.002, at + s / r1)[1:]
        revolve(p, [(face - 0.0010, rad + 0.0032), (face + 0.0024, rad + 0.0028), (face + 0.0038, rad + 0.0010), (face + 0.0038, rad - 0.0012), (face + 0.0012, rad - 0.0040)], 16, TEAL, centre=(y, z), crisp=40)
        disc_cap(p, face + 0.0012, rad - 0.0040, 16, TEAL, centre=(y, z))
    # the name, along the outer half above the pistons
    text, _w = A.strokes(NAME, 0.0125, stroke=0.24, gap=0.26)
    turned = lambda q: polar(np.full(len(q), face + 0.0003), top - 0.0125 + q[:, 1], at - q[:, 0] / r1)
    X.dyed(p, "white", lambda q: A.ribbons(q, text, 0.0125 * 0.24, turned, X.SHEET, normal=(1, 0, 0)))
    # nipples, the crossover line and the hose
    for s in (-L + 0.026, L - 0.026):
        q = polar(x_out - 0.004, np.array([top - 0.003, top + 0.0022, top + 0.0024, top + 0.0062]), at + s / r1)
        tube(p, q, [0.0048, 0.0048, 0.0030, 0.0026], BELL, segs=6)
    s = np.linspace(-1, 1, 9)
    line = polar(d["x"] + s * (x_out - d["x"] - 0.012), top + 0.0012 + 0.0024 * (1 - s ** 4), at + (L - 0.0265 + 0.0045 * np.cos(s * 3)) / r1)
    tube(p, line, 0.0024, STEEL, segs=6)
    a = polar(x_in - 0.004, top - 0.012, at)
    hose = path([tuple(a), tuple(a + [-0.030, 0, 0.004]), tuple(a * [1, 0.80, 0.92] + [-0.075, 0, 0]), tuple(a * [1, 0.45, 0.75] + [-0.150, 0, 0])], per=3)
    tube(p, hose, 0.0052, "trim_black_satin", segs=6)
    return p


def upright(axle):
    """The duct's end plate over the disc's inner face with its hose, and the upright"""
    d, c = DISC[axle], CALIPER[axle]
    p = Part("upright")
    x = d["x"] - d["half"] - 0.0120
    gap, r1, r0 = math.radians(47 if axle == "F" else 40), d["r"] - 0.004, 0.066
    at = math.radians(c["at"])
    # the plate: round the disc from one end of the caliper to the other, dished, with a rolled outer edge
    a = np.linspace(at + gap, at + 2 * math.pi - gap, 24)
    prof = [(x + 0.0075, r1), (x + 0.0065, r1 + 0.0012), (x, r1 - 0.004), (x - 0.006, 0.5 * (r0 + r1)), (x - 0.008, r0)]
    G = np.stack([polar(px, pr, a) for px, pr in prof])
    for s in (1, -1):
        N = np.stack([np.broadcast_to([s * 1.0, 0, 0], (len(a), 3))] * len(prof))
        grid(p, G + [0.0008 * s, 0, 0], "carbon_fibre", N=N)
    # the duct comes in ahead of the axle and turns into the plate
    if axle == "F":
        b = np.array([x - 0.004, -0.086, -0.020])
        run = path([tuple(b), tuple(b + [-0.045, -0.004, 0.0]), tuple(b + [-0.095, -0.028, 0.006]), tuple(b + [-0.190, -0.075, 0.018])], per=3)
        tube(p, run, np.linspace(0.044, 0.040, len(run)), "trim_black_satin", segs=12)
    # the upright: a milled block from the lower joint to the upper one, and the bearing's housing
    lo, hi = JOINT[axle]
    back = x - 0.022
    body = [(-0.030, lo[2] - 0.010), (0.030, lo[2] - 0.010), (0.056, -0.040), (0.052, 0.045), (0.026, hi[2] + 0.010), (-0.026, hi[2] + 0.010), (-0.052, 0.045), (-0.056, -0.040)]
    plate(p, body, lambda q: np.stack([np.full(len(q), back - 0.016), q[:, 0], q[:, 1]], 1), 0.034, BELL, r=0.004, h=0.2, corner=0.012, edge_h=0.2, angle=20, round_n=1)
    revolve(p, [(back - 0.060, 0.030), (back - 0.060, 0.046), (back - 0.034, 0.056), (x - 0.004, 0.058)], 24, BELL)
    disc_cap(p, back - 0.060, 0.030, 24, STEEL, out=-1.0)
    for q in (lo, hi):
        tube(p, [np.array(q) - [0, 0, 0.022], np.array(q) + [0, 0, 0.022]], 0.0115, STEEL, segs=10)
    return p


JOINT = {"F": ((-0.1290, 0.0, -0.140), (-0.1330, 0.012, 0.138)), "R": ((-0.1440, 0.0, -0.140), (-0.1460, -0.010, 0.138))}       # the arms' outer joints


def arms(centre, axle):
    """The wishbones' tubes from their joints on the upright in to the wheel arch's wall, for the left side of the car. They
    belong to the body: the joints lie on the line the wheel steers about"""
    p = Part("arms")
    lo, hi = (np.array(q) for q in JOINT[axle])
    wall = {"F": 0.560, "R": 0.605}[axle] - centre[0]
    for q, z, spread in ((lo, lo[2] + 0.016, 0.215), (hi, hi[2] - 0.022, 0.165)):
        for s in (1, -1):
            end = np.array([wall, q[1] + s * spread, z])
            tube(p, [q + (end - q) * 0.03, q + (end - q) * 0.13, q + (end - q) * 0.17, end], [0.0085, 0.0085, 0.0130, 0.0130], STEEL, segs=9)
    toe = np.array([lo[0] + 0.004, 0.098 if axle == "R" else -0.098, -0.030])
    tube(p, [toe, [wall, toe[1] * 1.05, -0.020]], 0.0100, STEEL, segs=9)
    rod = np.array([hi[0] - 0.03, 0.02, hi[2] - 0.015])
    tube(p, [rod * [1, 1, -0.95], [wall, 0.045, 0.21]], 0.0125, STEEL, segs=9)
    return p.moved(np.eye(3), centre)
