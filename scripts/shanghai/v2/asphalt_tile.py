"""The colour tiles of the road and the run-offs, made from the plain scan tiles: stones one can see from standing height (8-16 mm, some
pale, some dark holes) and, on the road, fine streaks along the driving direction, as in the 2024 track walk. The road's tile lies with u across the
road and v along it (build3d.road_uv); 6 m a tile. ground_tex.py calls it; alone: python asphalt_tile.py track|runoff PLAIN.webp OUT.webp"""

import sys
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter as G, gaussian_filter1d as G1


def tile(a, seed, streaks, warm, k=1.0):
    """a: the plain tile (n, n, 3), 0..1"""
    r = np.random.default_rng(seed)
    n = len(a)
    px = 6.0 / n
    g = lambda x, s: G(x, s, mode="wrap")
    lum = a.mean(2)
    fine = (lum - g(lum, 0.012 / px)) / lum.mean()

    def grain(mm, h):  # stones of one size: smoothed noise, sharpened
        q = g(r.standard_normal((n, n)), mm / 1000 / px / 2.35)
        q /= q.std()
        return np.tanh(q * h)

    def lines(w, amp):  # a pattern across the road that fades and comes back slowly along it
        q = G1(r.standard_normal(n), w / px / 2.35, mode="wrap")
        q /= q.std()
        f = g(r.standard_normal((n, n)), (n * 0.16, n * 0.03))
        return amp * q[None, :] * (0.75 + 0.25 * np.tanh(f / f.std()))

    f = 1 + k * (
        0.058 * grain(9, 1.3)
        + 0.047 * grain(16, 1.1)
        + 0.020 * grain(70, 0.6)
        + 0.48 * np.clip(grain(11, 1.0) - 0.72, 0, 1)
        - 0.39 * np.clip(grain(8, 1.0) - 0.70, 0, 1)
        + 1.5 * fine
    )
    if streaks:  # a few white stones per hand's breadth, worn bare; they catch the eye before anything else does
        q = g(r.standard_normal((n, n)), 0.0055 / px)
        q /= q.std()
        f += 0.85 * np.clip((q - 2.75) / 0.35, 0, 1) - 0.30 * np.clip((-q - 2.7) / 0.35, 0, 1)
    if streaks:
        f += lines(0.035, 0.012) + lines(0.10, 0.018) + lines(0.32, 0.026)
    return np.clip(a.mean((0, 1)) * np.array(warm) * (f / f.mean())[..., None], 0, 1)


ROAD = dict(seed=271, streaks=True, warm=(1.03, 1.0, 0.985))
RUNOFF = dict(seed=272, streaks=False, warm=(1.01, 1.0, 0.99), k=0.85)

if __name__ == "__main__":
    im = tile(np.asarray(Image.open(sys.argv[2]).convert("RGB"), float) / 255, **{"track": ROAD, "runoff": RUNOFF}[sys.argv[1]])
    Image.fromarray((im * 255).round().astype(np.uint8)).save(sys.argv[3], quality=90, method=6)
