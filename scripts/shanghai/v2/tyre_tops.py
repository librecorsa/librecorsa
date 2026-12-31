"""The painted tyres of the tyre walls from above (2024 helicopter shots of T8 and T12): rows of 0.62 m tyres, every second row half a tyre along, rings, worn paint, the dark hole and the treads
of the lower tyres in the gaps. One picture is 1.86 m along by four rows (2.40 m); it repeats both ways. Own work, seeded: parts/kit_tex/tyre_top{,_green,_mint}.png"""

from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

P = Path(__file__).resolve().parent / "parts/kit_tex"
W, H, D, ROW = 512, 660, 0.62, 0.60
S = 2
LOOK = {
    "tyre_top_green": ((92, 162, 130), (34, 68, 53), (17, 33, 27)),
    "tyre_top_mint": ((112, 178, 149), (44, 80, 65), (22, 40, 33)),
    "tyre_top": ((56, 56, 57), (17, 17, 17), (11, 11, 11)),
}
lin = lambda c: (np.array(c) / 255.0) ** 2.2
st = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))


def draw(name):
    ring, gap, hole = map(lin, LOOK[name])
    r = np.random.default_rng(7)
    h, w = H * S, W * S
    y, x = np.mgrid[0:h, 0:w]
    y = (y + 0.5) / h * 4 * ROW
    x = (x + 0.5) / w * 3 * D
    n = lambda k, s: (lambda a: a / a.std())(gaussian_filter(np.random.default_rng(s).normal(size=(h, w)), k * S, mode="wrap"))
    wear, fine = n(9, 1), n(1.2, 2)
    c = gap[None, None] * (1 + 0.30 * n(3, 3))[..., None]
    for j in range(-1, 5):
        for i in range(-1, 5):
            jj, ii = j % 4, i % 3
            q = np.random.default_rng(100 + 10 * jj + ii)
            cx = (i + 0.5 + 0.5 * (j % 2)) * D + q.normal(0, 0.007)
            cy = (j + 0.5) * ROW + q.normal(0, 0.007)
            d = np.hypot(x - cx, y - cy)
            a = np.arctan2(y - cy, x - cx)
            m = d < 0.312
            if not m.any():
                continue
            tone = 1 + q.normal(0, 0.13)
            d_, a_ = d[m], a[m]
            g = st(d_, 0.165, 0.185)
            shade = (
                0.62
                + 0.38 * st(d_, 0.185, 0.225)
                - 0.30 * st(d_, 0.272, 0.306)
                + 0.10 * np.exp(-(((d_ - 0.252) / 0.010) ** 2))
                - 0.13 * np.exp(-(((d_ - 0.236) / 0.005) ** 2))
            )  # bead, sidewall, the rounded shoulder
            shade = shade * (1 + 0.05 * np.sin(a_ * 34 + q.uniform(0, 6)) * st(d_, 0.262, 0.30))
            worn = np.clip(0.5 + 0.5 * wear[m], 0, 1) * 0.16
            col = ring[None] * (tone * shade * (1 + 0.07 * fine[m]))[:, None]
            col = col * (1 - worn[:, None]) + worn[:, None] * lin((118, 112, 98))[None] * (0.45 if name == "tyre_top" else 1.0)
            low = hole[None] * (1.0 + 1.6 * st(d_, 0.06, 0.17) * (0.6 + 0.4 * np.sin(a_ + 2.2)))[:, None]
            c[m] = col * g[:, None] + low * (1 - g[:, None])
    c = np.clip(c, 0, 1).reshape(H, S, W, S, 3).mean((1, 3))
    im = Image.fromarray((c ** (1 / 2.2) * 255 + 0.5).astype(np.uint8))
    im.save(P / f"{name}.png", optimize=True)
    print(name, im.size, np.asarray(im).reshape(-1, 3).mean(0).round(), (P / f"{name}.png").stat().st_size)


if __name__ == "__main__":
    for k in LOOK:
        draw(k)
