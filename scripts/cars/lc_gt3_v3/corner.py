"""
The corners of the LC-GT3 v3's nose. The cheek under the lamp ends at an upright post; between the two stands a tall duct, whose upper
end lies under the kink of the lamp's lower edge. Its inner side is a broad painted chamfer that leads the cheek's air in. The
dive planes start from the duct's outer edge and climb at the angle of the lamp's lower edge behind it.
"""
import numpy as np

from form import FRONTV, RIM, land, line
from panels import BASE, BLACK, CARBON, PAINT
from parts import bolt, drawn, fin, flat_loop, grow
from skin import cap, grid, plate
from smooth import Spline, path, polyline_resample, step, unit
from splitter import edge_x

Z0, Z1 = 0.2545, 0.4170              # the duct's foot and its top
IN, OUT = (0.8370, 0.8240), (0.9010, 0.8935)          # its inner and its outer edge, x at the foot and at the top
INWARD = np.array([-0.16, 1.0, 0.04])
LEAD = 0.0230                        # how wide the chamfer is on its inner side
ROLL = 0.0030                        # the rounding of the paint's edge round it


def edge(ends, z):
    return ends[0] + (ends[1] - ends[0]) * (z - Z0) / (Z1 - Z0)


def opening():
    """The duct's opening, seen from the front"""
    return drawn([(IN[0], Z0, "c"), (OUT[0], Z0, "c"), (OUT[1], Z1, "c"), (IN[1], Z1, "c")], per=12)


def duct(p):
    q = flat_loop(FRONTV, opening(), 0.005, h=0.02)
    P = land(BASE, FRONTV, grow(q, 0.0007))
    first = P - BASE.normal(P) * (ROLL + 0.0010)
    # the chamfer ends on a flat frame: every point goes in by a share of how near it is to each side, so straight edges stay straight
    x, z = q[:, 0], q[:, 1]
    u, v = (x - edge(IN, z)) / (edge(OUT, z) - edge(IN, z)), (z - Z0) / (Z1 - Z0)
    second = np.stack([x + LEAD * (1 - u) - 0.0045 * u, np.full(len(q), first[:, 1].max() + 0.012), z + 0.0120 * (1 - v) - 0.0120 * v], 1)
    grid(p, np.stack([first, second]), PAINT, closed_v=True, N=flat_across(first, second))
    mid = second.mean(0)
    third = mid + (second - mid) * [0.955, 1, 0.985] + [0, 0.0012, 0]
    grid(p, np.stack([second, third]), CARBON, closed_v=True, N=np.tile([0.0, -1.0, 0.0], (2, len(q), 1)))
    back = mid + (third - mid) * [0.90, 1, 0.90] + INWARD * 0.150
    grid(p, np.stack([third, back]), BLACK, closed_v=True, out=mid + INWARD * 0.075 - 0.5 * (third + back))
    cap(p, back, "liner_black", -INWARD)
    # a vane down the middle of it: the brake's air on one side, the wheel's on the other
    y0 = mid[1] + 0.010
    lean = lambda zz: 0.5 * (edge(IN, zz) + LEAD + edge(OUT, zz) - 0.0045)
    z0, z1 = Z0 + 0.0125, Z1 - 0.0125
    fin(p, [(y0, z0), (y0, z1), (y0 + 0.12, z1), (y0 + 0.12, z0)], 0.0, 0.0050, CARBON, bend=lambda yy, zz: lean(zz) - 0.16 * (yy - y0), corner=0.001, h=0.2, taper=lambda f: np.interp(f[:, 0] - y0, [0.0, 0.03, 0.12], [1.0, 1.0, 0.5]))


def flat_across(A, B):
    """The normals of a strip between two loops, the same across it, so that its two edges stay crisp"""
    t = np.roll(B, -1, 0) - np.roll(B, 1, 0)
    n = unit(np.cross(t, B - A))
    n = n * np.sign((n * (A.mean(0) - A + [0, -0.05, 0])).sum(1, keepdims=True))
    return np.stack([n, n])


def dive_planes(p):
    """Two on each corner, their front ends on the duct's outer edge, one under the other"""
    for z, run, width in ((0.2680, [(-1.900, 0.2850), (-1.830, 0.3120), (-1.762, 0.3500)], [0.036, 0.046, 0.053, 0.057, 0.057, 0.052]),
                          (0.3720, [(-1.900, 0.3930), (-1.830, 0.4200), (-1.757, 0.4580)], [0.032, 0.041, 0.047, 0.050, 0.050, 0.046])):
        dive_plane(p, [("front", edge(OUT, z) + 0.0060, z)] + [("side", *k) for k in run], width)


def dive_plane(p, root, width, thick=0.0055):
    """A dive plane: a blade that follows a line on the nose's corner (`root`: keys for form.line) and stands out from it by `width` (along the line),
    never past the splitter's edge, with its outer edge turned up. Its front edge is cut off straight and blunt; it is held by a
    foot, a narrow strip along the skin on its upper side with three screws, and a fillet of glue runs under it"""
    R = polyline_resample(line(BASE, RIM, root, per=8), n=60)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(R, axis=0), axis=1))]
    total = s[-1]
    out = unit(BASE.normal(R) * [1, 0.35, 0])
    w = Spline(np.linspace(0, 1, len(width)), width)(s / total)
    T = R + out * w[:, None]
    T[:, 0] = np.minimum(T[:, 0], edge_x(T[:, 1]) - 0.0050)
    k = np.linspace(0, total, 15)
    fit = lambda A: Spline(k, np.stack([np.interp(k, s, A[:, i]) for i in range(3)], 1))
    r, e = fit(R), fit(T)
    wide = 0.06

    def embed(q):
        t, u = np.clip(q[:, 0], -0.01, total + 0.01), q[:, 1] / wide
        u = np.where(u < 0, u * np.clip(t / 0.05, 0.12, 1), u)               # its root goes no deeper than the duct's wall at the front
        A, B = r(t), e(t)
        P = A + (B - A) * u[:, None]
        P[:, 2] = A[:, 2] + 0.004 * np.maximum(u, 0) + 0.0125 * step(u, 0.66, 1.04) * step(t, 0.012, 0.150)
        return P
    plate(p, path([(0.0, -0.016, "c"), (0.008, wide, "c"), (total - 0.004, wide, "c"), (total, -0.016, "c")], per=8), embed, thick, CARBON,
          h=0.050, corner=0.0070, edge_h=0.026, angle=9, round_n=2)
    foot(p, r, total, thick / 2)
    # the fillet under it: a quarter round of 5 mm that runs out at both ends
    n = 16
    t = np.linspace(0.002, total - 0.004, n)
    A, B = r(t), e(t)
    o = unit((B - A) * [1, 1, 0])
    rad = 0.005 * np.minimum(1, np.minimum((t - t[0]) / 0.012 + 0.2, (t[-1] - t) / 0.012))[:, None]
    a = np.linspace(0, np.pi / 2, 4)
    G = np.stack([A + o * rad * (1 - np.cos(k)) - np.array([0, 0, 1.0]) * (thick / 2 + rad * (1 - np.sin(k))) for k in a])
    grid(p, G, CARBON, N=np.stack([o * np.cos(k) - np.array([0, 0, 1.0]) * np.sin(k) for k in a]))


def foot(p, root, total, up, high=0.0170, thick=0.0026):
    """The strip a dive plane is screwed on by: from the blade's upper side up along the skin. `root(t)`: the blade's line on the skin"""
    def embed(q):
        P = root(q[:, 0]) + np.stack([0 * q[:, 1], 0 * q[:, 1], up + q[:, 1]], 1)
        S = land(BASE, RIM, RIM.flat(P))
        return S + BASE.normal(S) * thick / 2
    a, b = 0.014, total - 0.010
    plate(p, [(a, -0.0010), (b, -0.0010), (b, high), (a, high)], embed, thick, CARBON, r=0.0010, h=0.050, edge_h=0.036, corner=lambda c: 0.0080 if c[1] > 0.01 else 0.0, round_n=1, angle=8, bottom=False)
    q = np.array([(a + (b - a) * k, 0.0094) for k in (0.10, 0.50, 0.90)])
    P = embed(q)
    for c, n in zip(P, BASE.normal(P)):
        bolt(p, c + n * thick / 2, n, r=0.0044, high=0.0020, material="steel_dark", washer=0, segs=8)
