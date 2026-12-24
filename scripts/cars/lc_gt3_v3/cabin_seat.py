"""
The driver's seat: a one-piece carbon shell with deep sides and a head restraint, its edge rolled over; the insert, a block of
foam moulded to the driver's back and legs and covered in knitted cloth, which fills the shell up to them; the mount. The six belts are there twice, each time as a part of its own, for the game to show one of them: in the empty seat they lie the way they were dropped, their
buckle on the cushion; round the driver they are pulled tight.
"""
import functools
import math

import numpy as np

import blocks as K
import trim_sheet as D
from cabin_cage import HOOP_Y, TUBE
from cabin_print import PLACES, corners, label
from cabin_shell import FLOOR_Z
from milled import slab
from skin import Part, grid, grid_normals
from smooth import Spline, curve, polyline_resample, unit

X = 0.362
# the shell's inside down its middle, from the front of the thighs to the top of the head restraint: (y, z)
SPINE = [(-0.030, 0.372), (0.060, 0.345), (0.170, 0.285), (0.275, 0.232), (0.370, 0.215), (0.450, 0.262), (0.510, 0.365), (0.555, 0.500), (0.595, 0.640), (0.625, 0.775), (0.648, 0.900), (0.662, 1.010), (0.668, 1.085)]
_K = [0.0, 0.12, 0.26, 0.40, 0.50, 0.62, 0.74, 0.86, 0.93, 1.0]
HALF = Spline(_K, [0.190, 0.198, 0.205, 0.202, 0.190, 0.192, 0.212, 0.150, 0.138, 0.120])            # half the width of the flat part
SIDE = Spline(_K, [0.075, 0.140, 0.165, 0.185, 0.175, 0.150, 0.170, 0.150, 0.165, 0.110])            # how far the sides stand in towards the driver
OPEN = Spline(_K, [0.030, 0.034, 0.036, 0.034, 0.030, 0.034, 0.030, 0.022, 0.020, 0.020])            # and how far they lean out
PER = 3                                                                                             # points between two keys of a section
COLUMNS = 2 * 5 * PER + 1


def section(k, inside=0.0):
    """Across the seat at k (0 front, 1 top): (sideways, in towards the driver), `inside` from the shell's inner face"""
    w, h, o = float(HALF(k)), float(SIDE(k)), float(OPEN(k))
    half = curve(np.array([(0.0, 0.0), (0.45 * w, 0.001), (0.82 * w, 0.012), (0.99 * w, min(0.045, 0.30 * h)), (w + 0.35 * o, 0.52 * h), (w + o, h)]), PER)
    t = unit(np.gradient(half, axis=0))
    half = half + np.stack([-t[:, 1], t[:, 0]], 1) * inside
    half[0, 0] = 0.0
    return np.concatenate([(half * [-1, 1])[:0:-1], half])


@functools.cache
def spine():
    P = curve(np.array(SPINE), 12)
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    return P, d / d[-1], unit(np.gradient(P, axis=0))


@functools.cache
def leaning():
    """The way in towards the driver at each point of the spine, as an angle: at the shell itself, and at the top of its sides,
    where the turn from thigh to back is spread so wide that their edges run round it in one bend"""
    _P, d, T = spine()
    low = np.unwrap(np.arctan2(T[:, 0], -T[:, 1]))
    even = np.linspace(0, 1, 400)
    a = np.interp(even, d, low)
    for _ in range(2):
        a = np.convolve(np.r_[np.full(50, a[0]), a, np.full(50, a[-1])], np.ones(101) / 101, "valid")
    return d, low, np.interp(d, even, a)


def shell_points(ks, inside=0.0):
    P, _d, _T = spine()
    d, low, high = leaning()
    out = []
    for k in ks:
        c = np.array([np.interp(k, d, P[:, i]) for i in (0, 1)])
        q = section(k, inside)
        up = np.clip(q[:, 1] / 0.120, 0, 1)
        a = np.interp(k, d, low) * (1 - up) + np.interp(k, d, high) * up
        out.append(np.stack([X + q[:, 0], c[0] + np.cos(a) * q[:, 1], c[1] + np.sin(a) * q[:, 1]], 1))
    return np.array(out)


def lying(k, x, off):
    """A point `off` over the shell at k, x to the driver's left of the seat's middle, and the way out of the seat there"""
    A = shell_points([k], off)[0]
    e = 0.006
    at = lambda G, u: np.array([np.interp(u, G[:, 0] - X, G[:, i]) for i in range(3)])
    q = at(A, x)
    B = shell_points([min(k + e, 1.0)], off)[0]
    n = unit(np.cross(at(A, x + 0.01) - q, at(B, x) - q))
    return q, n if n @ (np.array([X, 0.30, 0.62]) - q) > 0 else -n


# The insert, taken off the driver whom the game puts in the seat (src/lib/render/shared-driver-hands.ts) as that figure sits in this car, so that its back and thighs rest on it. One row
# for each station: k on the shell; the insert's face down the middle, (y, z); how much higher it stands 0.08, 0.12 and 0.145 to each side of that; how far up the shell's side it ends (of 1)
INSERT = [(0.030, 0.012, 0.366, -0.006, 0.000, 0.022, 0.50), (0.085, 0.071, 0.367, -0.003, 0.007, 0.030, 0.52), (0.122, 0.113, 0.378, 0.000, 0.013, 0.038, 0.54), (0.170, 0.169, 0.397, 0.005, 0.019, 0.045, 0.54),
          (0.228, 0.230, 0.422, 0.008, 0.022, 0.047, 0.50), (0.283, 0.276, 0.444, 0.009, 0.025, 0.048, 0.42), (0.345, 0.314, 0.462, 0.012, 0.030, 0.048, 0.33), (0.405, 0.345, 0.482, 0.015, 0.032, 0.046, 0.33),
          (0.460, 0.379, 0.507, 0.016, 0.031, 0.043, 0.48), (0.520, 0.411, 0.539, 0.014, 0.027, 0.038, 0.60), (0.580, 0.446, 0.581, 0.011, 0.021, 0.033, 0.68), (0.638, 0.478, 0.631, 0.010, 0.018, 0.030, 0.74),
          (0.698, 0.505, 0.690, 0.013, 0.023, 0.035, 0.78), (0.752, 0.515, 0.747, 0.017, 0.030, 0.043, 0.80), (0.782, 0.516, 0.782, 0.020, 0.036, 0.050, 0.80)]
PIPING = 0.108                                                                                      # its panels in the middle are sewn to those at the sides this far from the seat's middle
MIDDLE, EDGE = 14, 10                                                                               # strips across the middle, and across each side
SEAMS = (0.205, 0.345, 0.530, 0.665)                                                                # and across the seat at these k


@functools.cache
def moulded():
    T = np.array(INSERT)
    return Spline(T[:, 0], T[:, 1:])


def across(k):
    """The insert's face at k, from the right of the seat to its left, evenly spaced: the driver's form, over the edge in a soft roll, and down to the shell's side"""
    y, z, a, b, c, up = moulded()(k)
    P, d, _T = spine()
    foot = np.array([np.interp(k, d, P[:, i]) for i in (0, 1)])
    n = unit(np.array([y, z]) - foot)
    x = np.linspace(0, 0.145, 30)
    rise = Spline([-0.145, -0.12, -0.08, 0, 0.08, 0.12, 0.145], [c, b, a, 0, a, b, c])(x)
    top = np.stack([X + x, y + n[0] * rise, z + n[1] * rise], 1)
    q, G = section(k, -0.002), shell_points([k], -0.002)[0]
    half = slice(len(q) // 2, None)
    end = np.array([np.interp(up * float(SIDE(k)), q[half, 1], G[half, i]) for i in range(3)])
    run = polyline_resample(np.vstack([(top * [-1, 1, 1] + [2 * X, 0, 0])[:0:-1], top]), n=161)
    flank = polyline_resample(np.vstack([top[-1:], end[None]]), n=81)[1:]
    whole = polyline_resample(np.vstack([(flank * [-1, 1, 1] + [2 * X, 0, 0])[::-1], run, flank]), n=241)
    soft = np.vstack([2 * whole[0] - whole[8:0:-1], whole, 2 * whole[-1] - whole[-2:-10:-1]])
    for _ in range(2):
        soft = np.stack([np.convolve(soft[:, i], np.ones(9) / 9, "same") for i in range(3)], 1)
    soft = np.vstack([whole[:1], soft[9:-9], whole[-1:]])
    i, j = (np.searchsorted(soft[:, 0], X + s * PIPING) for s in (-1, 1))
    a, b = (np.array([np.interp(X + s * PIPING, soft[:, 0], soft[:, c]) for c in range(3)])[None] for s in (-1, 1))
    runs = np.vstack([soft[:i], a]), np.vstack([a, soft[i:j], b]), np.vstack([b, soft[j:]])
    return np.vstack([polyline_resample(run, n=n + 1)[first:] for run, n, first in zip(runs, (EDGE, MIDDLE, EDGE), (0, 1, 1))])


def resting(k, x, off):
    """A point `off` over the insert's face at k, x to the driver's left of its middle, and the way out of the seat there"""
    at = lambda k, x: np.array([np.interp(X + x, (G := across(k))[:, 0], G[:, i]) for i in range(3)])
    q = at(k, x)
    n = unit(np.cross(at(k, x + 0.008) - at(k, x - 0.008), at(k + 0.012, x) - at(k - 0.012, x)))
    return q + n * off, n


def sewn_on(p, name, k, wide):
    """A label in the middle of the insert at k, bent as the insert is"""
    _x, _y, w, h = PLACES[name]
    a = resting(k - 0.02, 0.0, 0.0)[0], resting(k + 0.02, 0.0, 0.0)[0]
    tall = 0.04 * wide * h / w / np.linalg.norm(a[1] - a[0])
    x, z = np.linspace(-0.5, 0.5, 7), np.linspace(-0.5, 0.5, 3)            # from the reader's left, who looks at the seat from ahead
    V, N = np.array([resting(k + tall * j, wide * i, 0.0014) for j in z for i in x]).transpose(1, 0, 2)
    (u0, v0), _b, (u1, v1), _d = corners(name)
    uv = np.stack([np.tile(np.linspace(u0, u1, 7), 3), np.repeat(np.linspace(v0, v1, 3), 7)], 1)
    i = (np.arange(6) + 7 * np.arange(2)[:, None]).ravel()
    p.add(V, N, np.concatenate([np.stack([i, i + 1, i + 8], 1), np.stack([i, i + 8, i + 7], 1)]), "interior_print", uv=uv)


def insert(p):
    """The foam insert: one skin over its face, its ends rolled over down to the shell; sewn from panels, and at the top a channel under each shoulder belt"""
    ks = np.concatenate([np.linspace(INSERT[0][0], 0.30, 12), np.linspace(0.30, 0.46, 9)[1:], np.linspace(0.46, INSERT[-1][0], 12)[1:]])
    beside = [0.012 / np.linalg.norm(moulded()(k + 0.01)[:2] - moulded()(k)[:2]) * 0.01 for k in SEAMS]
    ks = np.sort(np.concatenate([ks[(np.abs(ks[:, None] - SEAMS) > 1.3 * np.array(beside)).all(1)]] + [k + np.array([-d, 0, d]) for k, d in zip(SEAMS, beside)]))
    G = np.array([across(k) for k in ks])
    out = np.array([X, 0.10, 0.80]) - G
    N = grid_normals(G)
    N *= np.sign((N * out).sum())
    side = np.abs(G[..., 0] - X)
    groove = np.zeros(side.shape)                                       # pulled in where the panels meet
    groove[:, [EDGE, EDGE + MIDDLE]] = 0.0050
    groove[[0, -1]] = 0
    groove[np.isin(ks, SEAMS), EDGE:EDGE + MIDDLE + 1] = 0.0050
    channel = np.clip(1.6 - np.abs(side - 0.082) / 0.022, 0, 1)
    G = G - N * (groove + 0.0060 * channel * np.clip((ks - 0.66) / 0.10, 0, 1)[:, None])[..., None]
    K.draped(p, np.concatenate([end(G, ks, 0, channel * 0)[::-1], G, end(G, ks, -1, channel)]), K.CLOTH, out=np.array([X, 0.10, 0.80]))
    for run, n in [(G[1:-1, i], N[1:-1, i]) for i in (EDGE, EDGE + MIDDLE)] + [(G[i, EDGE:EDGE + MIDDLE + 1], N[i, EDGE:EDGE + MIDDLE + 1]) for i in np.flatnonzero(np.isin(ks, SEAMS))]:
        sewn(p, run, n)


def sewn(p, c, n):
    """A double seam along c on a face that looks along n"""
    side = unit(np.cross(n, np.gradient(c, axis=0)))
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(c, axis=0), axis=1))]
    p.U[len(p.V)] = np.concatenate([D.strip("seam", far, w) for w in (0.0, 0.5, 1.0)])
    grid(p, np.stack([c + side * 0.0085 * d + n * (0.0010 + 0.0034 * (d != 0)) for d in (-1, 0, 1)]), K.DETAIL, out=n[None] * np.ones((3, 1, 1)))


def end(G, ks, i, channel):
    """The insert's edge at its front (i 0) or its top (-1): it's rolled over, and runs back to the shell"""
    run, before = G[i], G[1 if i == 0 else -2]
    shell = shell_points([ks[i]], -0.002)[0]
    base = np.stack([run[:, 0], *(np.interp(run[:, 0], shell[:, 0], shell[:, j]) for j in (1, 2))], 1)
    base[[0, -1]] = run[[0, -1]]
    deep = np.linalg.norm(base - run, axis=1)[:, None]
    down = (base - run) / np.maximum(deep, 1e-6)
    along = run - before
    along = unit(along - down * (along * down).sum(1, keepdims=True))
    r = np.minimum(0.016, 0.45 * deep)
    out = [run + along * r * math.sin(a) + down * r * (1 - math.cos(a)) for a in np.radians((22, 45, 68, 90))]
    out.append(base + along * r)
    return np.array([q - along * (0.007 * channel[i][:, None] * f) for q, f in zip(out, (0.4, 0.7, 0.9, 1, 1))])


def build(P, L):
    p = P["cabin_seat"] = Part("seat_shell")
    ks = np.concatenate([np.linspace(0, 0.5, 18), np.linspace(0.5, 1, 18)[1:]])
    A, B = shell_points(ks), shell_points(ks[::2], -0.012)
    middle = np.array([X, 0.30, 0.62])
    K.draped(p, A, K.CARBON, N=calm(A, middle - A))
    K.draped(p, B, K.CARBON, N=calm(B, B - middle))
    # the edge is rolled over a rope of cloth, all the way round
    rim = polyline_resample(np.vstack([(r := curve(rolled(shell_points(ks, -0.006)), 2)), r[:1]]), spacing=0.020)[:-1]
    K.rope(p, rim, 0.0088, K.CARBON, 6)
    m = COLUMNS - 1
    for k0, k1, i0, i1, thick in ((0.05, 0.30, 0.02, 0.11, 0.020), (0.05, 0.30, 0.89, 0.98, 0.020), (0.845, 0.985, 0.18, 0.82, 0.030), (0.845, 0.985, 0.02, 0.16, 0.030), (0.845, 0.985, 0.84, 0.98, 0.030)):
        pad(p, k0, k1, int(round(i0 * m)), int(round(i1 * m)) + 1, thick, k1 < 0.5)
    insert(p)
    sewn_on(p, "seat", 0.722, 0.085)
    mount(p)
    slots(p)
    P["cabin_belts"], P["cabin_belts_worn"] = Part("BELTS_LOOSE"), Part("BELTS_WORN")
    belts(P["cabin_belts"], p)
    worn(P["cabin_belts_worn"])


def calm(G, out, rounds=6):
    """A sheet's normals evened out over their neighbours, so that a gloss runs over it in one sweep"""
    N = grid_normals(G)
    N = N * np.sign((N * out).sum())
    for _ in range(rounds):
        for axis in (0, 1):
            M = np.moveaxis(N, axis, 0)
            N = unit(np.moveaxis(np.concatenate([M[:1], 0.25 * M[:-2] + 0.5 * M[1:-1] + 0.25 * M[2:], M[-1:]]), 0, axis))
    return N


def rolled(G, r=0.013):
    """Round the four edges of a sheet of points, with its corners rounded off"""
    runs = [G[:, 0], G[-1], G[::-1, -1], G[0, ::-1]]
    out = []
    for i, run in enumerate(runs):
        a, b = run[0], run[-1]
        run = run[(np.linalg.norm(run - a, axis=1) > 1.3 * r) & (np.linalg.norm(run - b, axis=1) > 1.3 * r)]
        following = runs[(i + 1) % 4]
        after = following[np.linalg.norm(following - b, axis=1) > 1.3 * r][0]
        out += [run, K.bent([run[-1], b, after], r, 24)[1:-1]]
    return np.concatenate(out)


def facing(n, up=(0, 0, 1.0)):
    z = np.asarray(up, float)
    z = unit(z - n * (z @ n))
    return np.stack([np.cross(n, z), n, z], 1)


def pad(p, k0, k1, i0, i1, thick, hide):
    """A cushion laid in the shell, its edges rolled down to it. The pads on the sides, which the driver slides in over, are covered in `hide` and rubbed smooth"""
    rows = max(8, int((k1 - k0) * 42))
    share = lambda n: 0.5 - 0.5 * np.cos(math.pi * np.linspace(0, 1, n))          # close together at the edges, where it rolls over
    ks = k0 + (k1 - k0) * share(rows)
    cols = np.arange(i0, i1)
    fine = cols if len(cols) < 8 else np.sort(np.r_[cols, i0 + 0.35, i1 - 1.35])
    pick = lambda G: np.stack([np.stack([np.interp(fine, np.arange(G.shape[1]), r[:, j]) for j in range(3)], 1) for r in G])
    A, B = pick(shell_points(ks)), pick(shell_points(ks, thick))
    u = np.minimum(share(rows), 1 - share(rows)) * (k1 - k0) * 1.65            # metres from the nearest edge, roughly
    share_v = (fine - i0) / (i1 - 1 - i0)
    v = np.minimum(share_v, 1 - share_v) * 0.030 * (i1 - 1 - i0)
    f = np.minimum(u[:, None] / 0.030, 1) * np.minimum(v[None] / 0.030, 1)
    f = np.sqrt(np.clip(1 - (1 - f) ** 2, 0, 1))
    G = A + (B - A) * f[..., None] + (A - B) * 0.02
    if hide:
        far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(G[:, G.shape[1] // 2], axis=0), axis=1))]
        p.U[len(p.V)] = D.strip("hide", far[:, None], share_v[None]).reshape(-1, 2)
        grid(p, G, K.DETAIL, out=B - A)
    else:
        K.draped(p, G, K.CLOTH, out=B - A)


def mount(p):
    """Two milled side plates on the floor, with slots to move the seat, and the bolts through the shell"""
    for s in (1, -1):
        plate_ = [(-205, -70, 8), (205, -70, 8), (190, -46, 12), (120, 28, 30), (70, 62, 12), (-60, 62, 12), (-120, 30, 30), (-190, -46, 12)]
        hole = lambda x, z, w, h: K.plaque(w * 1e-3, h * 1e-3, 0.45e-3 * min(w, h), 45.0) + np.array([x, z]) * 1e-3
        q = Part("side")
        slab(q, [K.W.fillet(plate_, 45), hole(-70, 38, 60, 11), hole(60, 38, 60, 11), hole(-60, -12, 66, 40), hole(48, -12, 74, 40)], -0.003, 0.003, K.ALLOY, bevel=0.0010, bevel_material=K.BARE)
        c = np.array([X + s * 0.222, 0.270, FLOOR_Z + 0.078])
        p.merge(q.moved(K.turn("z", -90 * s), c))
        for y in (-0.062, 0.050):
            K.stud(p, c + [s * 0.003, y, 0.038], K.turn("z", -90 * s), 0.0085, 0.0070, "socket", 8)
        K.box(p, c + [s * 0.012, 0, -0.0725], (0.030, 0.0060, 0.420), K.ALLOY, K.turn("x", 90), r=0.004, bevel=0.0010)
        for y in (-0.180, -0.060, 0.060, 0.180):
            K.stud(p, c + [s * 0.016, y, -0.0695], K.turn("x", 90), 0.0062, 0.0048, "socket", 6)


def slots(p):
    """Where the belts come through the shell, and through the insert between the legs: a moulded frame round a dark slot"""
    for k, x, size in ((0.812, 0.082, (0.072, 0.020)), (0.812, -0.082, (0.072, 0.020)), (0.150, 0.0, (0.100, 0.022))):
        q, n = lying(k, x, 0.0005) if k > 0.5 else resting(k, x, 0.0005)
        M = facing(n, (0, 0, 1.0) if k > 0.5 else (0, -1.0, 0.0))
        K.box(p, q, (size[0], 0.0060, size[1]), K.NYLON, M, r=0.45 * size[1], bevel=0.0020)
        K.box(p, q + n * 0.0031, (size[0] - 0.010, 0.0004, size[1] - 0.010), K.BLACK, M, r=0.004, bevel=0.0, back=False)


def along_seat(keys, per=6):
    """A run of points lying on the insert through (k, x, how far off it), and the way out of the seat at each"""
    q = curve(np.array(keys, float), per)
    got = [resting(k, x, off) for k, x, off in q]
    return np.array([g[0] for g in got]), np.array([g[1] for g in got])


def over_the_top(x):
    """From the slot in the shell over the insert's top edge, in its channel, to where the strap turns down its face"""
    k = INSERT[-1][0]
    (a, n), b = resting(k, x, 0.0), lying(k, x, 0.0)[0]
    up = unit(np.cross(n, [1.0, 0, 0]))
    up = up * np.sign(up[2])
    P = [lying(0.812, x, 0.004)[0], a + 0.70 * (b - a) + up * 0.0135, a + 0.35 * (b - a) + up * 0.0125, a - n * 0.0045 + up * 0.0100]
    return np.array(P), np.array([up, up, up, unit(n + up)])


def strap(p, P, n, width, strip="belt"):
    t = unit(np.gradient(P, axis=0))
    K.tape(p, P, np.cross(n, t), width, strip, 0.0024)
    return t


def slide(p, at, t, n, width):
    """The adjuster on a strap: a steel frame with a bar across it, and the loose end that is pulled to tighten it"""
    M = np.stack([np.cross(n, t), n, t], 1)
    q = Part("slide")
    w = width + 0.012
    slab(q, [K.plaque(w, 0.036, 0.005, 45.0), K.plaque(width + 0.002, 0.009, 0.002, 90.0) + [0, 0.0085], K.plaque(width + 0.002, 0.009, 0.002, 90.0) + [0, -0.0085]], 0.0014, 0.0054, K.BARE, bevel=0.0007, back=False)
    K.brick(q, (0, 0.0060, 0.0), (width - 0.002, 0.0026, 0.0075), K.DETAIL, colour="black")
    p.merge(q.moved(M, at))


# Where the straps lie on the driver whom the game puts in the seat, along their middles: (from the seat's middle to the side, y, z). They were pulled tight over that figure as it sits in
# this car (src/lib/render/shared-driver-hands.ts), 6 mm off its suit
OVER_SHOULDER = [(0.082, 0.630, 0.827), (0.083, 0.569, 0.834), (0.084, 0.523, 0.840), (0.087, 0.462, 0.848), (0.086, 0.430, 0.849), (0.081, 0.401, 0.842), (0.076, 0.362, 0.825), (0.071, 0.324, 0.806),
                 (0.065, 0.288, 0.782), (0.060, 0.254, 0.756), (0.055, 0.221, 0.728), (0.045, 0.187, 0.700), (0.035, 0.154, 0.672), (0.024, 0.118, 0.641)]
# (and which way they face there)
OVER_LAP = [((0.216, 0.391, 0.344), (0.90, 0.10, 0.10)), ((0.203, 0.342, 0.392), (0.92, 0.05, 0.05)), ((0.189, 0.292, 0.440), (0.94, 0.0, 0.0)), ((0.178, 0.251, 0.480), (0.95, -0.05, 0.0)), ((0.171, 0.227, 0.503), (0.95, -0.10, 0.02)),
            ((0.163, 0.194, 0.535), (0.93, -0.20, 0.14)), ((0.155, 0.178, 0.550), (0.88, -0.32, 0.29)), ((0.142, 0.165, 0.563), (0.79, -0.42, 0.42)), ((0.118, 0.147, 0.580), (0.60, -0.50, 0.62)), ((0.088, 0.132, 0.593), (0.42, -0.57, 0.70)),
            ((0.059, 0.119, 0.606), (0.25, -0.56, 0.79)), ((0.030, 0.108, 0.618), (0.08, -0.54, 0.84))]
UP_BETWEEN_LEGS = [(0.013, 0.100, 0.612), (0.016, 0.070, 0.606), (0.017, 0.035, 0.598), (0.016, 0.000, 0.586), (0.014, -0.030, 0.562), (0.012, -0.045, 0.535)]
BUCKLE = ((0.0, 0.105, 0.621), (0.0, -0.54, 0.84))


def worn(p):
    """The six belts round the driver"""
    for s in (1, -1):
        out = np.array([X, 0, 0]) + np.array(OVER_SHOULDER) * [s, 1, 1]
        P = curve(out, 3)
        K.tape(p, P, (1.0, 0, 0), 0.050, "belt", 0.0024)
        t = unit(np.gradient(P, axis=0))
        n = unit(np.cross(t, [1.0, 0, 0]))
        n *= np.sign((n * (P - [X, 0.40, 0.60])).sum(1, keepdims=True))
        i = int(0.70 * len(P))
        slide(p, P[i], t[i], n[i], 0.050)
        at, face = (np.array([k[j] for k in OVER_LAP]) * [s, 1, 1] for j in (0, 1))
        P, n = curve(at + [X, 0, 0], 3), unit(curve(face, 3))
        t = unit(np.gradient(P, axis=0))
        K.tape(p, P, np.cross(n, t), 0.050, "belt", 0.0024)
        i = int(0.74 * len(P))
        slide(p, P[i], t[i], unit(n[i] - t[i] * (n[i] @ t[i])), 0.050)
        K.tape(p, curve(np.array(UP_BETWEEN_LEGS) * [s, 1, 1] + [X, 0, 0], 3), (1.0, 0, 0), 0.044, "belt", 0.0024)
    buckle(p, np.array(BUCKLE[0]) + [X, 0, 0], unit(np.array(BUCKLE[1])))


def belts(p, seat):
    """Six straps to one buckle, in the empty seat; what runs behind and beside the `seat` belongs to it"""
    kb, xb = 0.215, 0.012
    at, n = resting(kb, xb, 0.012)
    for s in (1, -1):
        # over the shoulder: from the cage's bar through the shell, over the insert's top edge and down its face, then in a slack fold over the cushion
        keys = [(0.755, s * 0.081, -0.0020), (0.70, s * 0.078, 0.0015), (0.60, s * 0.070, 0.0035), (0.505, s * 0.064, 0.0050), (0.440, s * 0.075, 0.0110), (0.375, s * 0.088, 0.0080), (0.315, s * 0.078, 0.0080), (0.270, s * 0.050, 0.0120), (kb + 0.022, xb + s * 0.022, 0.0100)]
        (P, m), (Q, o) = along_seat(keys, 4), over_the_top(s * 0.082)
        Q = curve(np.vstack([Q, P[:3]]), 3)[:-6]
        P, m = np.vstack([Q, P]), unit(np.vstack([curve(np.vstack([o, m[:3]]), 3)[:-6], m]))
        t = strap(p, P, m, 0.050)
        i = int(0.56 * len(P))
        slide(p, P[i], t[i], m[i], 0.050)
        if s > 0:
            j = int(0.23 * len(P))
            label(p, "belt", np.stack([np.cross(m[j], -t[j]), m[j], -t[j]], 1), P[j] + m[j] * 0.0022, 0.030)
        tail, tm = along_seat([(0.434, s * 0.078, 0.0150), (0.405, s * 0.094, 0.0130), (0.350, s * 0.110, 0.0080), (0.300, s * 0.118, 0.0030)], 4)
        strap(p, tail, tm, 0.047)
        j = int(0.90 * len(P))
        K.patch(p, "belt_stitch", P[j] + m[j] * 0.0016, np.cross(m[j], t[j]), t[j], 0.042)
        back = curve(np.array([lying(0.812, s * 0.082, 0.004)[0], [X + s * 0.082, 0.700, 0.742], [X + s * 0.084, HOOP_Y - TUBE - 0.004, 0.722]]), 4)
        K.tape(seat, back, (1, 0, 0), 0.050, "belt", 0.0024)
        a = np.linspace(-2.4, 2.4, 9)
        ring = np.stack([np.full(9, X + s * 0.084), HOOP_Y + (TUBE + 0.0022) * -np.cos(a), 0.715 + (TUBE + 0.0022) * np.sin(a)], 1)
        K.tape(seat, ring, (1, 0, 0), 0.050, "belt", 0.0024)                 # and round the bar
        lap_belt(p, seat, s, kb, xb)
        # between the legs
        P, m = along_seat([(0.150, s * 0.024, 0.0030), (0.170, s * 0.024, 0.0130), (0.190, xb + s * 0.016, 0.0120), (kb - 0.016, xb + s * 0.012, 0.0100)], 4)
        strap(p, P, m, 0.044)
    buckle(p, at, n)


def in_the_side(k, height, s):
    """A place in the shell's side at k, this far up it: its inner face, its outer face, the way in, and the way along the seat"""
    def face(k, height, inside=0.0):
        q, G = section(k, inside), shell_points([k], inside)[0]
        half = slice(len(q) // 2, None) if s > 0 else slice(len(q) // 2, None, -1)
        return np.array([np.interp(height, q[half, 1], G[half, i]) for i in range(3)])
    along = unit(face(k + 0.02, height) - face(k - 0.02, height))
    n = unit(np.cross(along, face(k, height + 0.01) - face(k, height - 0.01)))
    return face(k, height), face(k, height, -0.012), n if n[0] * s < 0 else -n, along


def lap_belt(p, seat, s, kb, xb):
    """From its eye bolt on the tunnel or the sill, through a slot in the seat's side, over the insert's edge to the buckle"""
    a, b, n, along = in_the_side(0.385, 0.100, s)
    M = np.stack([along, n, np.cross(along, n)], 1)
    for at, way in ((a, 1), (b, -1)):
        F = M * [way, way, 1]
        K.box(seat, at + n * way * 0.0005, (0.074, 0.0060, 0.024), K.NYLON, F, r=0.0105, bevel=0.0020)
        K.box(seat, at + n * way * 0.0036, (0.062, 0.0004, 0.011), K.BLACK, F, r=0.0045, bevel=0.0, back=False)
    # inside: up beside the insert, and the slack lies over its edge
    Q, m = along_seat([(0.378, s * 0.184, 0.0075), (0.362, s * 0.168, 0.0060), (0.338, s * 0.146, 0.0050), (0.300, s * 0.108, 0.0050), (0.262, s * 0.072, 0.0110), (kb + 0.006, xb + s * 0.028, 0.0100)], 5)
    into = curve(np.array([a, a + n * 0.007 + [0, 0, 0.003], Q[0]]), 5)[:-1]
    P = np.concatenate([into, Q])
    t = unit(np.gradient(P, axis=0))
    side = np.cross(m, t[len(into):])
    if side[0] @ along < 0:
        along = -along
    turn = np.linspace(0, 1, len(into) + 1)[:-1, None]
    side = np.concatenate([unit(along * (1 - turn) + side[0] * turn), side])
    K.tape(p, P, side, 0.050, "belt", 0.0024)
    i = len(into) + int(0.30 * len(Q))
    slide(p, P[i], t[i], unit(np.cross(t[i], side[i])), 0.050)
    j = len(P) - 3
    K.patch(p, "belt_stitch", P[j] + m[-3] * 0.0016, side[j], t[j], (0.040, 0.040))
    # outside: down to the eye bolt
    eye = np.array([0.6805, 0.400, 0.188]) if s > 0 else np.array([0.0930, 0.430, 0.218])
    P = curve(np.array([b, b - n * 0.020 - [0, 0, 0.003], [eye[0], 0.5 * (b[1] + eye[1]), 0.5 * (b[2] + eye[2])], eye + [0, 0, 0.026]]), 5)
    turn = np.linspace(0, 1, len(P))[:, None]
    K.tape(seat, P, along * (1 - turn) + np.array([0, np.sign(along[1]), 0]) * turn, 0.050, "belt", 0.0024)
    K.box(seat, eye + [0, 0, 0.012], (0.046, 0.0040, 0.060), K.BARE, K.turn("z", 90), r=0.008, bevel=0.0010)
    W = K.turn("z", 90 * s)                                         # seen from the seat
    K.box(seat, eye + [s * 0.0050, 0, 0.004], (0.078, 0.0050, 0.066), K.CAGE, W, r=0.010, bevel=0.0010)                  # a doubler welded on, for its bolt
    K.stud(seat, eye + [-s * 0.002, 0, 0.004], W, 0.0110, 0.0090, "stud", 6)


def buckle(p, at, n):
    """The rotary buckle: a turned housing, the knob that opens it, and six steel tongues in its sides"""
    M = facing(n, (0.15, -1.0, 0.0))
    q = Part("buckle")
    K.spin(q, [(-0.0090, 0.0255), (-0.0080, 0.0290), (0.0040, 0.0290), (0.0052, 0.0278)], np.eye(3), (0, 0, 0), segs=28, colour="dark", crisp=25, face="buckle", face_r=0.0278)
    K.spin(q, [(0.0052, 0.0215), (0.0120, 0.0205), (0.0135, 0.0190)], np.eye(3), (0, 0, 0), segs=24, strip="knurl", crisp=30, face="buckle", face_r=0.0190)
    for a, w in ((28, 0.040), (-28, 0.040), (92, 0.040), (-92, 0.040), (160, 0.034), (-160, 0.034)):
        R = K.turn("y", a)
        K.box(q, R @ [0, -0.0030, 0.0360], (w, 0.0026, 0.0200), K.BARE, R, r=0.004, bevel=0.0007, back=False)
    p.merge(q.moved(M, at))
