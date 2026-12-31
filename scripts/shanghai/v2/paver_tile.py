"""The mint painted paving grid beside the line outside T1 (own work, seeded): concrete grid pavers 40 x 60 cm, their ribs painted pale mint, the filled openings darker, some blocks more worn than others.
Writes parts/ground/ground_mint_{color,normal,orm}.webp (2.4 m tile) and its size into ground_tiles.json.   python3 v2/paver_tile.py"""

import json
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

P = Path(__file__).resolve().parent / "parts/ground"
N, T = 768, 2.4
r = np.random.default_rng(11)


def noise(e, s):
    f = np.fft.fft2(np.random.default_rng(s).normal(0, 1, (N, N)))
    k = np.hypot(np.fft.fftfreq(N)[:, None], np.fft.fftfreq(N)[None]) * N
    k[0, 0] = 1
    c = np.real(np.fft.ifft2(f * k**-e))
    return (c - c.mean()) / c.std()


y, x = (np.mgrid[0:N, 0:N] + 0.5) / N * T
bu, bv = 0.40, 0.60
col, rowb = np.floor(x / bu).astype(int), np.floor((y + 0.0) / bv).astype(int)
fx, fy = x % bu, y % bv  # the blocks, straight joints
pu, pv = 0.20, 0.15
hx, hy = np.abs((fx % pu) - pu / 2), np.abs((fy % pv) - pv / 2)
rr = 0.018
qx, qy = np.maximum(hx - (0.058 - rr), 0), np.maximum(hy - (0.044 - rr), 0)
d = np.hypot(qx, qy) - rr + np.minimum(np.maximum(hx - 0.058 + rr, hy - 0.044 + rr), 0)
hole = np.clip(0.5 - (d + 0.004 * noise(1.0, 3)) / 0.007, 0, 1)
joint = np.clip(1 - np.minimum(np.minimum(fx, bu - fx), np.minimum(fy, bv - fy)) / 0.004, 0, 1)
nb = (int(T / bu), int(T / bv))
w = r.uniform(0, 1, nb)[col % nb[0], rowb % nb[1]]
tone = r.normal(0, 1, nb)[col % nb[0], rowb % nb[1]]
rib = np.array([0.60, 0.755, 0.69])
bare = np.array([0.43, 0.43, 0.40])
fill = np.array([0.125, 0.195, 0.172])
wear = np.clip(0.16 + 0.22 * w + 0.16 * noise(1.1, 5) + 0.10 * noise(0.4, 6), 0, 0.75)[..., None]
c = (rib * (1 - wear) + bare * wear) * (1 + 0.035 * tone + 0.030 * noise(0.5, 7))[..., None]
fillc = fill * (1 + 0.35 * noise(0.9, 8) + 0.30 * (w - 0.5))[..., None]
c = c * (1 - hole[..., None]) + np.clip(fillc, 0.03, 1) * hole[..., None]
c = c * (1 - 0.55 * joint * (1 - hole))[..., None]
print("mean (linear)", c.mean((0, 1)).round(3))
s = np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 1e-9) ** (1 / 2.4) - 0.055)
Image.fromarray(np.clip(s * 255, 0, 255).astype(np.uint8)).save(P / "ground_mint_color.webp", quality=84, method=6)
z = gaussian_filter(-7.0 * hole - 1.6 * joint + 0.35 * noise(0.6, 9), 1.0, mode="wrap")
gx, gy = (np.roll(z, -1, 1) - np.roll(z, 1, 1)) / 2, (np.roll(z, -1, 0) - np.roll(z, 1, 0)) / 2
n = np.dstack([-gx, gy, np.full_like(z, 2.2)])
n /= np.linalg.norm(n, axis=2, keepdims=True)
Image.fromarray(np.clip((n * 0.5 + 0.5) * 255, 0, 255).astype(np.uint8)).resize((512, 512), Image.LANCZOS).save(
    P / "ground_mint_normal.webp", quality=80, method=6
)
o = np.dstack(
    [1 - 0.40 * gaussian_filter(hole, 1.5, mode="wrap"), np.clip(0.80 + 0.14 * hole + 0.04 * noise(0.8, 10), 0, 1), np.zeros((N, N))]
)
Image.fromarray((np.clip(o, 0, 1) * 255).astype(np.uint8)).resize((384, 384), Image.LANCZOS).save(
    P / "ground_mint_orm.webp", quality=80, method=6
)
J = json.loads((P / "ground_tiles.json").read_text())
J["mint"] = T
(P / "ground_tiles.json").write_text(json.dumps(J))
