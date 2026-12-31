"""The stone slabs of the plaza and the promenades (own work, seeded): 60 x 60 cm pale granite, thin dark joints, laid square to the main straight (13 degrees off east: 13 : 3, so the 8 m tile closes on itself).
Writes parts/ground/ground_slab_{color,normal}.webp and its size into ground_tiles.json.   python3 v2/slab_tile.py"""

import json
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

P = Path(__file__).resolve().parent / "parts/ground"
N, A, B_ = 1024, 13, 3
K = A * A + B_ * B_
T = 0.6 * K**0.5
r = np.random.default_rng(17)


def noise(e, s):
    f = np.fft.fft2(np.random.default_rng(s).normal(0, 1, (N, N)))
    k = np.hypot(np.fft.fftfreq(N)[:, None], np.fft.fftfreq(N)[None]) * N
    k[0, 0] = 1
    c = np.real(np.fft.ifft2(f * k**-e))
    return (c - c.mean()) / c.std()


y, x = (np.mgrid[0:N, 0:N] + 0.5) / N
a, b = A * x + B_ * y, -B_ * x + A * y
ia, ib = np.floor(a).astype(int), np.floor(b).astype(int)
fa, fb = a - ia, b - ib
idx = (ia * 1 + ib * 0) % K
cen = np.stack([((A * (ia + 0.5) - B_ * (ib + 0.5)) / K) % 1, ((B_ * (ia + 0.5) + A * (ib + 0.5)) / K) % 1], -1)
key = (cen * 4096).round().astype(int)
_, idx = np.unique(key[..., 0] * 5000 + key[..., 1], return_inverse=True)
idx = idx.reshape(N, N)
n = idx.max() + 1
tone, warm = r.normal(0, 1, n)[idx], r.normal(0, 1, n)[idx]
joint = np.clip(1.25 - np.minimum(np.minimum(fa, 1 - fa), np.minimum(fb, 1 - fb)) * 0.6 / 0.0052, 0, 1)
c = (
    np.array([0.395, 0.375, 0.345])
    * (1 + 0.055 * tone + 0.045 * noise(1.5, 3) + 0.035 * noise(0.25, 4))[..., None]
    * (1 + 0.02 * warm[..., None] * np.array([1, 0, -1.4]))
)
c = c * (1 - 0.62 * joint[..., None])
print(n, "slabs, mean (linear)", c.mean((0, 1)).round(3))
s = np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 1e-9) ** (1 / 2.4) - 0.055)
Image.fromarray(np.clip(s * 255, 0, 255).astype(np.uint8)).save(P / "ground_slab_color.webp", quality=74, method=6)
z = gaussian_filter(-2.2 * joint + 0.25 * tone * (1 - joint) + 0.12 * noise(0.5, 9), 0.7, mode="wrap")
gx, gy = (np.roll(z, -1, 1) - np.roll(z, 1, 1)) / 2, (np.roll(z, -1, 0) - np.roll(z, 1, 0)) / 2
m = np.dstack([-gx, gy, np.full_like(z, 2.6)])
m /= np.linalg.norm(m, axis=2, keepdims=True)
Image.fromarray(np.clip((m * 0.5 + 0.5) * 255, 0, 255).astype(np.uint8)).resize((512, 512), Image.LANCZOS).save(
    P / "ground_slab_normal.webp", quality=72, method=6
)
J = json.loads((P / "ground_tiles.json").read_text())
J["slab"] = round(T, 5)
(P / "ground_tiles.json").write_text(json.dumps(J))
