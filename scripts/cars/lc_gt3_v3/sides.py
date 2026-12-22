"""
The LC-GT3 v3's flanks: the open hollow behind the front wheel with its vane, the sill that rises into the board behind
that wheel, the floor's edge, the side exhausts, the rear intake, the cabin's air outlet, and the mirrors.

One line runs from the front wheel opening to the rear intake and everything under it is cut in. The front wheel throws its
air into the hollow behind it; the board keeps that air off the ground and it runs on along the undercut into the intake,
which feeds the rear brake.
"""

import numpy as np

import form as F
import exterior_print as X
from form import ARC, SIDEV, TOPV, land, line
from panels import BASE, BLACK, CARBON, DOOR, quarter_window, shrink, sill_z
from parts import bolt, duct, fin, louvres, recess
from skin import Part, cap, grid, plate
from smooth import curve, path, step, unit


def pipes_loop():
    return line(BASE, SIDEV, [("side", 0.556, 0.103, "c"), ("side", 0.540, 0.197, "c"), ("side", 0.866, 0.204, "c"), ("side", 0.850, 0.103, "c"), ("side", 0.556, 0.103, "c")])[:-1]


def holes(L):
    return {"side_rear": ([window_loop(L)], [(0.0, 0.0022, 0.010)])}


def window_loop(L):
    """The cabin's outlet behind the door's window fills its panel but for a narrow frame"""
    return shrink(BASE, ARC, quarter_window(L), 0.015)


def build(P, L):
    p = Part("sill")
    sill(p)
    P["sill"] = p.both()
    p = Part("side_aero")
    trough(p)
    vane(p)
    skirt(p)
    exhausts(p)
    w = window_loop(L)
    recess(p, ARC, w, lambda q: np.full(len(q), 0.026), "liner_black", h=0.08)
    louvres(p, ARC, w, 1, 7, 0.012, 0.016, CARBON, corner=0.0)
    P["side_aero"] = p.both()
    p, glass = Part("mirrors"), Part("MIRROR_1")
    mirror(p, glass)
    P["mirrors"], P["MIRROR_1"], P["MIRROR_2"] = p.both(), glass, glass.mirrored("MIRROR_2")


def flank(form, y, z):
    return land(form, SIDEV, np.stack([np.broadcast_to(y, np.shape(z)), np.broadcast_to(z, np.shape(y))], 1).astype(float))


def sill(p):
    """The sill stands out at the car's full width with the door cut in above it. Ahead of the door it carries on as the
    board behind the front wheel, open on both sides, so the board grows out of the floor's edge in one piece"""
    c = F.ARCH["R"]
    zc = F.HUB_Z["R"] + c["dz"]
    z1 = float(sill_z(0.985))
    zz = np.linspace(0.072, z1, 9)
    arch = np.stack([F.WHEEL_Y - np.sqrt((c["r"] + 0.002) ** 2 - (zz - zc) ** 2), zz], 1)
    y = np.linspace(arch[-1, 0], -0.935, 40)[1:]
    top = np.stack([y, sill_z(y) - np.where(y > -0.45, 0.002, 0.0)], 1)
    outline = np.concatenate([arch, top, path([(-0.935, float(sill_z(-0.935)), "c"), (-0.957, 0.20), (-0.984, 0.072, "c")], per=5)[1:]])

    def on(q):
        S = land(BASE, SIDEV, q)
        return S - BASE.normal(S) * 0.0035
    plate(p, outline, on, 0.0070, CARBON, h=0.12, corner=lambda k: 0.028 if k[0] < -0.9 and k[1] > 0.2 else 0.004, edge_h=0.045, angle=9, round_n=2, holes=[pipes_loop()[:, 1:]])


def trough(p):
    """What the air runs over between the sill and the flank: up from the floor behind the front wheel, then level along
    the sill's top, to the back of the rear intake"""
    y = np.concatenate([np.linspace(-0.940, -0.42, 12), np.linspace(-0.30, 0.55, 7), np.linspace(0.64, 0.922, 7)])
    low = sill_z(y) - 0.0045
    z = np.where(y < -0.42, 0.076 + (low - 0.076) * step(y, -0.92, -0.42), low)
    inner, outer = flank(DOOR, y, z) - [0.040, 0, 0], flank(BASE, y, z) - [0.005, 0, 0]
    grid(p, np.stack([inner, outer]), CARBON, out=(0, 0, 1))
    # on to the rear wheel's opening, under the haunch's foot
    y = np.linspace(0.900, 0.986, 4)
    outer = flank(BASE, y, sill_z(y) - 0.0045) - [0.005, 0, 0]
    grid(p, np.stack([outer - [0.035, 0, 0], outer]), CARBON, out=(0, 0, 1))
    # the dark at the back of the intake, where its duct turns in to the brake
    z = np.linspace(low[-1], float(F.CREASE(0.922)) - 0.004, 9)
    yy = np.full(9, 0.922)
    grid(p, np.stack([flank(DOOR, yy, z) - [0.004, 0, 0], flank(BASE, yy, z) - [0.026, 0, 0]]), "liner_black", out=(0, -1, 0))


def vane(p):
    """One turning vane across the hollow: its root on the hollow's skin, its edge on the car's side, so it fades away
    where the two draw together"""
    y0, y1 = -0.925, -0.500
    height = lambda y: 0.402 - 0.030 * step(y, -0.95, -0.55)

    def embed(q):
        y, u = y0 + q[:, 0], q[:, 1] / 0.12
        z = height(y)
        A, B = flank(DOOR, y, z), flank(BASE, y, z)
        return np.stack([A[:, 0] + (B[:, 0] - A[:, 0] - 0.010) * u, y, z - 0.010 * u], 1)
    n = y1 - y0
    plate(p, path([(0.0, -0.006, "c"), (0.050, 0.108), (0.110, 0.12, "c"), (0.62 * n, 0.12), (n, 0.085, "c"), (n, -0.006, "c")], per=5), embed, 0.0060, CARBON, h=0.09, corner=0.010, angle=9, round_n=2)


def skirt(p):
    """The floor's edge along the side: a flat board with its rim turned up, ending in a fence ahead of the rear tyre"""
    half = path([(0.80, -0.945, "c"), (0.955, -0.940), (1.000, -0.905, "c"), (1.010, -0.55), (0.994, 0.0), (0.990, 0.50), (1.000, 0.90), (0.990, 0.962, "c"), (0.80, 0.970, "c")], per=6)

    def edge(y):
        return np.interp(y, [-0.94, -0.905, -0.55, 0.0, 0.50, 0.90, 0.962], [0.985, 1.000, 1.010, 0.994, 0.990, 1.000, 0.992])

    def embed(q):
        d = np.maximum(edge(q[:, 1]) - q[:, 0], 0)
        return np.stack([q[:, 0], q[:, 1], 0.0665 + 0.014 * step(d, 0.030, 0.0)], 1)
    plate(p, half, embed, 0.009, CARBON, h=0.14, corner=0.012, angle=9, edge_h=0.08, round_n=2)
    fence = path([(0.770, 0.072, "c"), (0.82, 0.098), (0.885, 0.142), (0.950, 0.172, "c"), (0.958, 0.12), (0.955, 0.072, "c")], per=5)
    fin(p, fence, 0.0, 0.0055, CARBON, bend=lambda y, z: edge(y) - 0.012 + 0.10 * np.maximum(z - 0.10, 0), corner=0.010)


def exhausts(p):
    """Two thin-walled pipes in a deep pocket lined with a heat shield"""
    d = unit(np.array([0.88, 0.47, 0.0]))
    duct(p, SIDEV, pipes_loop(), -d, 0.120, "steel_dark", taper=0.04, start=0.0065, inset=0.0005, corner=0.003, back_material="liner_black", rows=1)
    th = np.linspace(0, 2 * np.pi, 29)
    u, v = np.array([-d[1], d[0], 0.0]), np.array([0.0, 0.0, 1.0])
    round_ = np.cos(th)[:, None] * u + np.sin(th)[:, None] * v
    deep = np.array([0.0, 0.055, 0.125])
    for k, y in enumerate((0.628, 0.758)):
        mouth = land(BASE, SIDEV, np.array([[y, 0.152]]))[0]

        def ring(s, wall):
            R = mouth - d * s + (0.0400 - wall) * np.cos(th)[:, None] * u + (0.0320 - wall) * np.sin(th)[:, None] * v
            # cut parallel to the car's side, a little inside the pocket
            return R + d * (((mouth[0] - 0.012 - R[:, 0]) / d[0])[:, None] if s == 0 else 0)
        for wall, face in ((0.0, round_), (0.0014, -round_)):               # the metal's colours run in from the pipe's end
            p.U[len(p.V)] = X.strip("heat", (th * 0.0815 + 0.13 * k)[None], np.minimum(deep / 0.060, 1)[:, None]).reshape(-1, 2)
            grid(p, np.stack([ring(s, wall) for s in deep]), X.SHEET, N=np.broadcast_to(face, (3, *face.shape)))
        p.U[len(p.V)] = X.strip("heat", (th * 0.0815)[None], np.array([[0.02], [0.04]])).reshape(-1, 2)
        grid(p, np.stack([ring(0, 0), ring(0, 0.0014)]), X.SHEET, out=d)
        cap(p, ring(0.115, 0.0014)[:-1], "liner_black", d)


def mirror(p, glass):
    """A door mirror: a thin wedge of a pod, square across the back round its glass, on a flat blade of an arm that comes
    straight out from the foot of the window"""
    c = np.array([1.005, -0.300, 0.958])
    tt = np.concatenate([[0.00001, 0.003, 0.010, 0.022, 0.040], np.linspace(0.09, 1, 8)])
    turn = lambda a, n: np.sign(a) * np.abs(a) ** n

    def ring(t, th, grow_x=1.0, grow_z=1.0, back=0.0):
        co, si = np.cos(th), np.sin(th)
        nose = np.sqrt(np.clip(1 - (1 - min(t / 0.04, 1)) ** 2, 0, 1))              # a small round leading edge
        rise = 0.17 + 0.83 * (1 - (1 - t) ** 1.7)
        x = 0.100 * (0.90 + 0.10 * t ** 0.5) * (1 - 0.05 * (1 - nose)) * turn(co, 0.30) * grow_x
        z = np.where(si > 0, 0.047, 0.036) * rise * nose * turn(si, 0.46) * grow_z
        z = z * (1 - 0.20 * step(x, -0.04, 0.10)) - 0.045 * x                          # lower and thinner at its outer end
        front, rear = -0.108 + 0.85 * np.maximum(x + 0.02, 0) ** 1.6, 0.030 + 0.20 * x
        # the upper edge stands a little further back than the lower one, over the glass
        return np.stack([c[0] + x, c[1] + front + (rear - front) * t + back + 0.012 * t * np.clip(z / 0.047, -1, 1), c[2] + z], 1)

    def spread(a, n=25):
        """Angles over the half that starts at a, closer together where the pod's outline turns, so its long edges stay smooth"""
        k = np.linspace(0, 1, 1500)
        k = k ** 4 / (k ** 4 + (1 - k) ** 4) * np.pi / 2
        th = a + np.concatenate([k, np.pi / 2 + k[1:]])
        d = np.diff(ring(1, th)[:, [0, 2]], axis=0)
        way = np.unwrap(np.arctan2(d[:, 1], d[:, 0]))
        count = np.r_[0.0, np.cumsum(np.linalg.norm(d, axis=1) / 0.030 + np.abs(np.diff(way, prepend=way[0])) / np.radians(11.0))]
        return np.interp(np.linspace(0, count[-1], n), count, th)
    whole = np.concatenate([spread(0.0)[:-1], spread(np.pi)[:-1]])
    mid = ring(0.5, whole).mean(0)
    # the shell in two halves that meet in a seam round its edge
    tiny = 6e-5                                          # (the seam's half width as an angle: the edge is that blunt)
    for a, b, m in ((0.0, np.pi, "body_paint_accent"), (-np.pi, 0.0, CARBON)):
        th = spread(a)
        th[0], th[-1] = a + tiny, b - tiny
        S = np.stack([ring(k, th) for k in tt])
        grid(p, S, m, out=S - mid)
        for k in (0, -1):
            deep = S[2:, k] + unit((mid - S[2:, k]) * [1, 0, 0]) * 0.0022
            grid(p, np.stack([S[2:, k], deep]), "liner_black", out=(0, 0, -1.0 if a == 0 else 1.0))
    edge = ring(tt[0], spread(0.0)) * [1, 1, 0.5] + ring(tt[0], -spread(0.0)) * [0, 0, 0.5] + [0, 0.0010, 0]       # behind the seam along the pod's front edge
    grid(p, np.stack([edge - [0, 0, 0.0012], edge + [0, 0, 0.0012]]), "liner_black", out=(0, -1, 0))
    r0, r1 = ring(1, whole), ring(1, whole, 0.985, 0.965)
    r2, r3 = ring(1, whole, 0.970, 0.930, -0.010), ring(1, whole, 0.945, 0.870, -0.011)
    grid(p, np.stack([r0, r1]), CARBON, closed_v=True, out=(0, 1, 0))
    grid(p, np.stack([r1, r2]), BLACK, closed_v=True, out=-(r1 - r1.mean(0)))
    grid(p, np.stack([r2, r3]), BLACK, closed_v=True, out=(0, 1, 0))
    # the glass, its edge ground to a bevel
    facing = unit(np.array([-0.20, 1, 0]))
    r4 = r3 + (r3.mean(0) - r3) * [0.022, 0, 0.055] + facing * 0.0009
    p.U[len(p.V)] = np.tile(X.plain("edge"), (2 * len(r3), 1))
    grid(p, np.stack([r3, r4]), X.SHEET, closed_v=True, out=facing)
    cap(glass, r4, "mirror_glass", facing)
    # the arm: an aerofoil on its side, 50 mm from nose to tail, out of a plate on the door's shoulder
    foot = land(BASE, TOPV, np.array([[0.822, -0.236]]))[0]
    n = BASE.normal(foot[None])[0]
    C = curve([foot - n * 0.004, foot + n * 0.022 + [0.010, -0.006, 0], [0.905, -0.268, 0.908], [0.958, -0.292, 0.934]], 5)
    e = np.linspace(0, 2 * np.pi, 20, endpoint=False)
    t = np.linspace(0, 1, len(C))
    chord, thick = 0.027 + 0.010 * (1 - t) ** 3, 0.0070 + 0.0050 * (1 - t) ** 3
    along = unit(np.gradient(C, axis=0))
    up = unit(np.cross(along, np.array([0.0, 1.0, 0.0])))
    up = up * np.sign(up[:, 2:3])
    # blunt at the front, drawn out to the rear
    S = np.stack([k + np.stack([0 * e, ch * (np.cos(e) + 0.12), 0 * e], 1) + (th * np.sin(e) * (1 - 0.55 * np.maximum(np.cos(e), 0) ** 1.5))[:, None] * w for k, ch, th, w in zip(C, chord, thick, up)])
    grid(p, S, CARBON, closed_v=True, out=S - S.mean(1, keepdims=True))
    # the seams where it is bonded into its foot and into the pod: a dark bead round it
    for k, i in ((0.30, 0), (0.86, 1)):
        j = min(int(k * (len(C) - 1)), len(C) - 2)
        a, b = S[j] + (S[j + 1] - S[j]) * 0.0, S[j] + (S[j + 1] - S[j]) * (0.0014 / np.linalg.norm(C[j + 1] - C[j]))
        n_ = unit(a - C[j])
        grid(p, np.stack([a + n_ * 0.0003, b + n_ * 0.0003]), "liner_black", closed_v=True, N=np.stack([n_, n_]))

    def on(q):
        A = land(BASE, TOPV, q)
        return A + BASE.normal(A) * 0.0022
    plate(p, [(foot[0] - 0.024, foot[1] - 0.046), (foot[0] + 0.024, foot[1] - 0.046), (foot[0] + 0.024, foot[1] + 0.052), (foot[0] - 0.024, foot[1] + 0.052)], on, 0.0050, CARBON,
          h=0.05, corner=0.016, angle=9, bottom=False, round_n=2)
    for dy in (-0.034, 0.040):
        A = land(BASE, TOPV, np.array([[foot[0], foot[1] + dy]]))[0]
        bolt(p, A + BASE.normal(A[None])[0] * 0.0046, BASE.normal(A[None])[0], r=0.0040, high=0.0022, material="steel_dark", washer=0, segs=8)
