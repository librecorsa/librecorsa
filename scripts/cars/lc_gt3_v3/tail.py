"""
The LC-GT3 v3's tail. The painted shell ends in an open edge, and the bumper, painted too, stands free inside it: round in plan, back under the
deck's lip, with the lamp's ring let into its face (rear_lamp.py). Beside it, behind each wheel, an upright outlet with blades empties
the wheel arch. Under it, cut in, sits a piece of its own: the crash structure in the middle with the rain light in its end, an outlet
either side for the gearbox's cooler, and at its corners a pocket for the towing strap and one for the air jacks' line.
"""
import numpy as np

import exterior_print as X
import form as F
from blocks import brick
from form import SIDEV, land
from milled import screw
from panels import BASE, BLACK, CARBON, PAINT, TAIL_C, arch_run
from parts import bolt, recess, shelves
from skin import Part, cap, cut, grid, panel, tube
from smooth import Spline, curve, polyline_resample, smax, step, unit
from turned import disc_cap, revolve

DARK = "liner_black"
TURN = np.array([[0.0, 0, 1], [1, 0, 0], [0, 1, 0]])                            # stands what is turned about x on a face that looks to the rear
TOP_Z, FOOT_Z = 0.838, 0.512                   # the bumper's upper edge, under the deck's lip, and its lower one
FACE_Y = 1.970                                 # how far forward round the corners the livery's piece of the bumper goes
SPLIT = Spline([1.27, 1.70, 1.80, 1.92, 2.04, 2.13, 2.19], [0.612, 0.617, 0.645, 0.704, 0.755, 0.780, 0.788])      # the diffuser's side walls, seen from above


class Wrap(F.Rim):
    """(s, z - 1) round the tail: straight back over the middle, a fan round each corner, straight out along the flanks"""
    X0, Z0 = 0.35, 1.0

    def __init__(self):
        super().__init__(tail=True, yr=1.95)

    def along(self, y):
        """The s of a point on the left flank, ahead of the corner"""
        return self.X0 + self.A + (y - self.YF)

    def right(self, s):
        """The s of the same point on the car's right"""
        return 2 * self.TOTAL - s


WRAP, BACK = Wrap(), F.EndView(+1, y0=1.96)


class Bumper(F.Form):
    """A wall that runs along one flank, round the back and up the other side. `face`: its line in side view; `sweep`: how far it falls
    away towards the corners; `flank(y, z)`: its half width"""

    def __init__(self, face, sweep, half, power, flank, k):
        self.face, self.sweep, self.half, self.power, self.flank, self.k = face, sweep, half, power, flank, k

    def f(self, P):
        x, y, z = np.abs(P[..., 0]), P[..., 1], P[..., 2]
        return smax(x - self.flank(y, z), y - (self.face(z) - self.sweep * (x / self.half) ** self.power), self.k)


_wide = Spline([0.50, 0.67, 0.85], [0.822, 0.834, 0.826])
UPPER = Bumper(Spline([0.50, 0.56, 0.67, 0.78, 0.86], [2.108, 2.122, 2.130, 2.122, 2.104]), 0.120, 0.83, 2.5,
               lambda y, z: 0.615 + (_wide(z) - 0.615) * step(y, 1.66, 2.04), 0.090)
LOWER = Bumper(Spline([0.30, 0.40, 0.50], [1.985, 2.040, 2.066]), 0.100, 0.76, 2.4, lambda y, z: SPLIT(np.minimum(y, 2.05)) - 0.014, 0.060)


def ramp(y):
    """The height of the diffuser's roof"""
    return 0.066 + 0.312 * np.clip((y - 1.270) / 0.916, 0, 1) ** 1.22


def build(P, L):
    p = P["tail"] = Part("tail_panel")
    upper(p)
    q = Part("left")
    outlet(q, L)
    lower(p, q)
    p.merge(q.both())


# ---------------------------------------------------------------------------------------------------------------------
# The bumper
# ---------------------------------------------------------------------------------------------------------------------
def belt(form, y0, low, high, n=60):
    """A flat loop on WRAP from one flank at y0 round to the other, between two edges: heights, or functions of the points"""
    a = WRAP.along(y0)
    s = np.linspace(a, WRAP.right(a), n)

    def edge(h):
        z = np.full(n, 0.5 * (FOOT_Z + 0.3)) if callable(h) else np.full(n, h)
        for _ in range(12 if callable(h) else 0):
            z = h(land(form, WRAP, np.stack([s, z - 1.0], 1)))
        return np.stack([s, z - 1.0], 1)
    return np.concatenate([edge(low), edge(high)[::-1]])


def upper(p):
    import rear_lamp
    loop = belt(UPPER, 1.755, FOOT_Z, TOP_Z)
    # Its face wears the livery, right across the car: from behind it is most of what one sees. Its flanks, inside the outlets and behind their blades, stay carbon
    q = Part("face")
    panel(q, UPPER, WRAP, [loop, land(UPPER, BACK, rear_lamp.outline())], PAINT, corner=0.010, edges=[(0.0, 0.0032, 0.022), (0.0, 0.0034, 0.004)], edge_h=0.045, h=0.07, angle=10)
    for i in range(len(q.V)):
        T = q.T[i] - sum(len(v) for v in q.V[:i])
        if i < 2:                                                       # (the face, and its outer edge)
            face, flank = cut(q.V[i], q.N[i], T, q.V[i][:, 1] - FACE_Y)
            p.add(*face, PAINT)
            p.add(*flank, CARBON)
        else:
            p.add(q.V[i], q.N[i], T, PAINT)
    # the dark behind the gap under the deck's lip, and the ledge under the bumper
    s = np.linspace(loop[0, 0], WRAP.right(loop[0, 0]), 48)
    at = lambda z: land(UPPER, WRAP, np.stack([s, np.full(len(s), z - 1.0)], 1))
    out = lambda P_: unit(UPPER.normal(P_) * [1, 1, 0])
    T = at(TOP_Z)
    n = out(T)
    grid(p, np.stack([T - n * 0.046 + [0, 0, h] for h in (-0.045, 0.030)]), DARK, N=np.stack([n, n]))
    B = at(FOOT_Z)
    n = out(B)
    under = land(LOWER, WRAP, np.stack([s, np.full(len(s), FOOT_Z + 0.004 - 1.0)], 1))
    grid(p, np.stack([B - n * 0.0036 + [0, 0, 0.0040], under - n * 0.006 + [0, 0, 0.0]]), CARBON, out=(0, 0, -1.0))


# ---------------------------------------------------------------------------------------------------------------------
# The outlet behind the wheel
# ---------------------------------------------------------------------------------------------------------------------
def side_in(y, z, d=0.027):
    """The inside of the painted flank: x, d under its skin"""
    P = land(BASE, SIDEV, np.stack([y, z], 1))
    return P[:, 0] - d


def outlet(p, L):
    """The shell's inside, from its rear edge forward to the wheel arch's drum, and the blades between it and the bumper"""
    E = polyline_resample(np.concatenate([[[0.0, *L["lip_in"][0, 1:]]], L["lip_in"], L["quarter_rear"]]), spacing=0.004)
    n = BASE.normal(E)
    t = unit(np.gradient(E, axis=0))
    o = np.cross(n, t)                                              # in the skin, towards the paint
    o *= np.sign((o * [0.3, 0, 1.0])[len(o) // 4].sum())
    A = E - n * 0.019 + o * 0.0045
    # under the deck's lip, over the middle
    k = E[:, 0] < 0.625
    a = polyline_resample(A[k], n=12)
    grid(p, np.stack([a, a * [1, 0, 1] + [0, 1.985, 0]]), DARK, out=(0, 0, -1.0))
    # the outlet itself: sections across it, each along the roof, round the corner and down the flank
    a = A[E[:, 0] > 0.615]
    i, j = np.argmin(np.abs(a[:, 0] - 0.845)), np.argmin(np.abs(a[:, 2] - 0.755))
    counts = (5, 7, 6)
    rows = [np.concatenate([polyline_resample(r, n=c + 1)[:-1] for r, c in zip((a[:i + 1], a[i:j + 1]), counts)] + [polyline_resample(a[j:], n=counts[2])])]
    low = np.concatenate([arch_run("R", 58, F_LEAVE, 24), L["quarter_low"][1:]])
    foot = lambda y: np.interp(y, low[:, 1], low[:, 2]) + 0.003
    for y, top, r in ((1.965, 0.848, 0.090), (1.900, 0.838, 0.085), (1.830, 0.818, 0.075), (1.755, 0.787, 0.060), (1.680, 0.750, 0.042), (1.615, 0.716, 0.022), (1.5695, 0.6955, 0.008)):
        xs = lambda z: side_in(np.full(np.size(z), y), np.atleast_1d(z))
        w = np.linspace(0, np.pi / 2, counts[1] + 1)
        z = top - r + r * np.sin(w[::-1])
        corner = np.stack([xs(z) - r + r * np.cos(w[::-1]), np.full(len(z), y), z], 1)
        roof = np.stack([np.linspace(0.616, corner[0, 0], counts[0] + 1), np.full(counts[0] + 1, y), np.full(counts[0] + 1, top)], 1)
        z = np.linspace(top - r, max(foot(y), 0) if foot(y) < top - r else top - r - 0.002, counts[2])
        rows.append(np.concatenate([roof[:-1], corner[:-1], np.stack([xs(z), np.full(len(z), y), z], 1)]))
    grid(p, np.stack(rows), DARK, out=(-0.5, 0, -1.0))
    for k, (z, chord, climb) in enumerate(((0.508, 0.088, 0.004), (0.560, 0.072, 0.020), (0.611, 0.072, 0.023), (0.662, 0.072, 0.026), (0.713, 0.072, 0.029), (0.764, 0.072, 0.032))):
        blade(p, z, chord, climb)


F_LEAVE = 38


def blade(p, z0, chord, climb, rear=1.992, thick=0.0034):
    """One blade across the outlet, rising to the rear, with its ends let into the bumper's flank and the shell: a rounded nose, and its
    rear edge cut square"""
    a, h = np.linspace(0, np.pi, 4), thick / 2
    v = np.array([0.012, 0.35, 0.70, 1.0])
    rows = [np.array([(k, s * h, 0.0, s) for k in v]) for s in (1.0, -1.0)]                   # (along the chord, up off its middle, normal along and up)
    rows += [np.stack([0.012 - h / chord * np.sin(a), h * np.cos(a), -np.sin(a), np.cos(a)], 1), np.array([(1.0, h, 1.0, 0.0), (1.0, -h, 1.0, 0.0)])]
    for R in rows:
        y = rear - chord + chord * R[:, 0]
        z = z0 - climb * (1 - np.clip(R[:, 0], 0, 1)) ** 1.5 + R[:, 1]
        inner = land(UPPER, SIDE_IN, np.stack([np.minimum(y, 1.985), z], 1))[:, 0] - 0.007
        G = np.stack([np.stack([inner + (side_in(y, z) + 0.005 - inner) * u, y, z], 1) for u in (0.0, 0.5, 1.0)])
        grid(p, G, CARBON, N=np.tile(unit(np.stack([0 * y, R[:, 2], R[:, 3]], 1)), (3, 1, 1)))


SIDE_IN = F.SideView(x0=0.40)


# ---------------------------------------------------------------------------------------------------------------------
# The lower piece
# ---------------------------------------------------------------------------------------------------------------------
BOX, BOX_Z, BOX_END = (0.116, 0.050), 0.452, 2.150        # the crash structure: half its width and height, its middle's height, its end
POCKET_X, POCKET_Z = 0.640, 0.446


def rect(x0, x1, z0, z1, lean=0.0):
    """A flat loop (x, z); `lean`: how much further out its outer end stands at the top"""
    return np.array([(x0, z0), (x1, z0), (x1 + lean, z1), (x0, z1)], float)


def lower(p, q):
    """`p`: the middle, `q`: what both sides have"""
    mouth = rect(-BOX[0] - 0.013, BOX[0] + 0.013, BOX_Z - BOX[1] - 0.011, BOX_Z + BOX[1] + 0.006)
    outlet_ = rect(0.180, 0.500, 0.402, 0.488, 0.018)
    pocket = rect(POCKET_X - 0.050, POCKET_X + 0.048, POCKET_Z - 0.046, POCKET_Z + 0.044)
    L = [land(LOWER, BACK, k) for k in (mouth, outlet_, pocket)]
    both = [L[0]] + L[1:] + [k * [-1, 1, 1] for k in L[1:]]
    loop = belt(LOWER, 1.790, lambda S: ramp(S[:, 1]) + 0.007, FOOT_Z + 0.022, n=52)
    corner = lambda c: 0.014
    # (painted satin black: between the woven bumper and the woven diffuser it reads as a part of its own, from far off too)
    panel(p, LOWER, WRAP, [loop] + both, BLACK, corner=corner, edges=[(0.0, 0.0016, 0.006)] + [(0.0, 0.0034, 0.010)] * 5, edge_h=0.045, h=0.09, angle=17)
    recess(p, BACK, L[0], lambda f: np.full(len(f), 0.055), DARK, corner=0.014, start=0.010, h=0.08, form=LOWER)
    recess(q, BACK, L[1], lambda f: np.full(len(f), 0.070), DARK, corner=0.014, start=0.010, h=0.08, form=LOWER)
    shelves(q, BACK, L[1], 1, 2, 0.050, CARBON, proud=-0.006, tilt=0.016, h=0.14, form=LOWER, thick=0.0034)
    recess(q, BACK, L[2], lambda f: np.full(len(f), 0.040), BLACK, corner=0.014, start=0.010, h=0.05, form=LOWER)
    crash_box(p)


def crash_box(p):
    """A carbon box that tapers to its end, where a plate is screwed on; the rain light sits in that plate"""
    import rear_lamp
    n = 40
    T = np.linspace(0, 2 * np.pi, n, endpoint=False)

    def ring(y, a, b, k=0.26):
        c, s = np.cos(T), np.sin(T)
        return np.stack([a * np.sign(c) * np.abs(c) ** k, np.full(n, y), BOX_Z + b * np.sign(s) * np.abs(s) ** k], 1)
    a, b = BOX
    body = [ring(1.975, a, b), ring(2.060, a, b), ring(BOX_END - 0.012, a - 0.007, b - 0.004)]
    grid(p, np.stack(body), CARBON, closed_v=True, out=body[1] - [0, 2.060, BOX_Z])
    a, b = a - 0.004, b - 0.0015
    end = [ring(BOX_END - 0.012, a, b), ring(BOX_END - 0.0015, a, b), ring(BOX_END, a - 0.0015, b - 0.0015)]
    for A, B in zip(end[:-1], end[1:]):
        grid(p, np.stack([A, B]), BLACK, closed_v=True, out=(A - [0, A[0, 1] - 0.02, BOX_Z]))
    A = ring(BOX_END - 0.012, a - 0.02, b - 0.02)
    grid(p, np.stack([end[0], A]), BLACK, closed_v=True, out=(0, -1.0, 0))
    rear_lamp.rain_light(p, BOX_Z, BOX_END, end[-1])
    for sx in (1, -1):
        for sz in (1, -1):
            p.merge(screw(r=0.0046, height=0.0016, material="steel_dark", segs=12).moved(TURN, (sx * 0.0950, BOX_END - 0.0002, BOX_Z + sz * 0.0310)))


# ---------------------------------------------------------------------------------------------------------------------
# Behind the mesh
# ---------------------------------------------------------------------------------------------------------------------
def bay(ring):
    """What stands in the dark behind the mesh, whose edge is `ring`: the gearbox's ribbed case with its cover, the crossmember the wing's plates
    are bolted to, the dampers, and the oil cooler with its hoses. All of it in a black box"""
    p = Part("gearbox_bay")
    c = np.array([0.0, 0.0, TAIL_C])
    wide = c + (ring - c) * [1.03, 1, 1.42] - [0, 0.004, 0]
    far = c + (ring - c) * [0.60 / 0.745, 0, 1.42] + [0, 1.715, 0]
    grid(p, np.stack([ring, wide]), DARK, closed_v=True, out=(0, -1.0, 0))
    grid(p, np.stack([wide, far]), DARK, closed_v=True, out=(c - ring) * [1, 0, 1])
    cap(p, far, DARK, (0, 1.0, 0))
    # the case, its ribs and the cover over the output bearing
    T = np.linspace(0, 2 * np.pi, 40, endpoint=False)
    sup = lambda a, b, y, k=0.35, z=0.655: np.stack([a * np.sign(np.cos(T)) * np.abs(np.cos(T)) ** k, np.full(40, y), z + b * np.sign(np.sin(T)) * np.abs(np.sin(T)) ** k], 1)
    rows = [sup(0.150, 0.125, 1.715), sup(0.146, 0.121, 1.838), sup(0.138, 0.113, 1.848)]
    for A, B in zip(rows[:-1], rows[1:]):
        grid(p, np.stack([A, B]), "steel_dark", closed_v=True, out=(A - A.mean(0)) + [0, 0.02, 0])
    cap(p, rows[-1], "steel_dark", (0, 1.0, 0))
    for x in (-0.112, -0.080, 0.080, 0.112):
        brick(p, (x, 1.8505, 0.655), (0.0050, 0.0230, 0.176), "steel_dark")
    q = Part("cover")
    revolve(q, [(-0.002, 0.058), (0.010, 0.058), (0.013, 0.055), (0.013, 0.040), (0.022, 0.036), (0.024, 0.033)], 32, "steel_dark")
    disc_cap(q, 0.024, 0.033, 32, "steel_dark")
    p.merge(q.moved(TURN, (0, 1.848, 0.655)))
    for a in np.arange(8) * np.pi / 4:
        bolt(p, (0.0485 * np.cos(a), 1.861, 0.655 + 0.0485 * np.sin(a)), (0, 1.0, 0), r=0.0042, high=0.0034, washer=0)
    # the crossmember, with the feet of the wing's plates
    tube(p, [(-0.520, 1.880, 0.768), (0.520, 1.880, 0.768)], 0.0170, "steel_dark", segs=14)
    for s in (1, -1):
        for x in (0.392, 0.418):
            brick(p, (s * x, 1.875, 0.776), (0.0045, 0.056, 0.048), "steel_dark")
        # a damper with its spring
        a, b = np.array([s * 0.215, 1.800, 0.585]), np.array([s * 0.330, 1.868, 0.758])
        d = unit(b - a)
        tube(p, [a, a + 0.55 * (b - a)], 0.0165, "steel_dark", segs=12)
        tube(p, [a + 0.5 * (b - a), b], 0.0065, "alloy_bare", segs=8)
        u = unit(np.cross(d, [0, 1.0, 0]))
        w = np.linspace(0, 2 * np.pi * 6, 55)
        m = a + (0.18 + 0.70 * np.linspace(0, 1, 55))[:, None] * (b - a)
        X.dyed(p, "red", lambda t: tube(t, m + 0.0265 * (np.cos(w)[:, None] * u + np.sin(w)[:, None] * np.cross(d, u)), 0.0042, X.SHEET, segs=4))
    # the cooler on the right: a finned core in a frame, and two hoses to the case
    x0, x1, z0, z1, y = -0.560, -0.385, 0.590, 0.742, 1.835
    g = np.array([[(x0, y, z0), (x0, y, z1)], [(x1, y, z0), (x1, y, z1)]], float)
    for k in range(5):
        a, b = z0 + (z1 - z0) * k / 5 + 0.003, z0 + (z1 - z0) * (k + 1) / 5 - 0.003
        h = g.copy()
        h[:, 0, 2], h[:, 1, 2] = a, b
        p.U[len(p.V)] = X.strip("flutes", h[..., 0], np.array([0.0, 1.0])).reshape(-1, 2)
        grid(p, h, X.SHEET, out=(0, 1.0, 0))
    grid(p, g - [0, 0.004, 0], DARK, out=(0, 1.0, 0))
    for x in (x0 - 0.010, x1 + 0.010):
        tube(p, [(x, y - 0.004, z0 - 0.010), (x, y - 0.004, z1 + 0.010)], 0.0130, "steel_dark", segs=10)
    for z, zz in ((0.612, 0.590), (0.726, 0.700)):
        X.dyed(p, "rubber", lambda t: tube(t, curve([(x1 + 0.014, y, z), (x1 + 0.060, y + 0.022, z), (-0.215, 1.838, zz + 0.012), (-0.148, 1.800, zz)], 4), 0.0110, X.SHEET, segs=7))
        tube(p, [(x1 + 0.012, y, z), (x1 + 0.034, y + 0.008, z)], 0.0135, "alloy_anodised", segs=8)
    return p
