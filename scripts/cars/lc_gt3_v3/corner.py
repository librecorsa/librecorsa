"""The corners of the LC-GT3 v3's nose: the upright duct under the lamp's outer end and the dive planes behind it."""
import numpy as np

from form import SIDEV, line
from panels import BASE, CARBON
from skin import grid, plate
from smooth import Spline, path, polyline_resample, step, unit
from splitter import edge_x


def dive_plane(p, root, width, thick=0.0055):
    """A dive plane: a blade that follows a line on the nose's corner and stands out from it by `width` (along the line),
    never past the splitter's edge, with its outer edge turned up and a fillet where it meets the skin. Blade, edge and
    fillet all start from nothing at the front, so its tip grows out of the bumper"""
    R = polyline_resample(line(BASE, SIDEV, [("side", *k) for k in root], per=8), n=60)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(R, axis=0), axis=1))]
    total = s[-1]
    out = unit(BASE.normal(R) * [1, 1, 0])
    w = np.interp(s / total, np.linspace(0, 1, len(width)), width)
    T = R + out * w[:, None]
    T[:, 0] = np.minimum(T[:, 0], edge_x(T[:, 1]) - 0.0050)
    k = np.linspace(0, total, 7)
    fit = lambda A: Spline(k, np.stack([np.interp(k, s, A[:, i]) for i in range(3)], 1))
    r, e = fit(R), fit(T)
    wide = 0.06

    def embed(q):
        t, u = np.clip(q[:, 0], -0.01, total + 0.01), q[:, 1] / wide
        A, B = r(t), e(t)
        P = A + (B - A) * u[:, None]
        P[:, 2] = A[:, 2] + 0.004 * np.maximum(u, 0) + 0.0125 * step(u, 0.70, 1.02) * step(t, 0.004, 0.075)
        return P
    plate(p, path([(0.0, -0.016, "c"), (0.022, wide, "c"), (total - 0.004, wide, "c"), (total, -0.016, "c")], per=8), embed, thick, CARBON,
          h=0.05, corner=0.008, edge_h=0.030, angle=8, round_n=2)
    # the fillets: a quarter round of 7 mm above and below
    n = 16
    t = np.linspace(0.010, total - 0.004, n)
    A, B = r(t), e(t)
    o = unit((B - A) * [1, 1, 0])
    rad = 0.007 * np.minimum(1, np.minimum((t - t[0]) / 0.030, (t[-1] - t) / 0.012))[:, None]
    a = np.linspace(0, np.pi / 2, 4)
    for s_ in (1, -1):
        G = np.stack([A + o * rad * (1 - np.cos(k)) + np.array([0, 0, s_]) * (thick / 2 + rad * (1 - np.sin(k))) for k in a])
        N = np.stack([o * np.cos(k) + np.array([0, 0, s_]) * np.sin(k) for k in a])
        grid(p, G, CARBON, N=N)
