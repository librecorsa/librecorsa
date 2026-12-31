"""The paddock's poured concrete: 4 x 4 slabs of 5 m with sawn joints, a little change of tone from slab to slab, faint wheel wear and a few stains. A 20 m tile that repeats, own work (seeded): parts/ground/ground_yard_{color,normal}.webp.
Also lifts the concrete and gravel tiles once (stored brighter, so a tint can go paler): run with --lift ONE time only (the shipped tiles have it)."""

import json, sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter

P = Path(__file__).resolve().parent / "parts/ground"
N, T, K = 1024, 20.0, 4
r = np.random.default_rng(31)
lin = lambda c: np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
srgb = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 1e-9) ** (1 / 2.4) - 0.055)


def noise(e, s):
    f = np.fft.fft2(np.random.default_rng(s).normal(0, 1, (N, N)))
    k = np.hypot(np.fft.fftfreq(N)[:, None], np.fft.fftfreq(N)[None]) * N
    k[0, 0] = 1
    c = np.real(np.fft.ifft2(f * k**-e))
    return (c - c.mean()) / c.std()


y, x = (np.mgrid[0:N, 0:N] + 0.5) / N * K
ix, iy = x.astype(int), y.astype(int)
fx, fy = np.minimum(x - ix, 1 - x + ix) * T / K, np.minimum(y - iy, 1 - y + iy) * T / K
d = np.minimum(fx, fy)
tone = r.normal(0, 1, (K, K))[iy, ix]
joint = np.clip(1.3 - d / 0.016, 0, 1)
rim = np.exp(-d / 0.10)
c = (
    np.array([0.455, 0.440, 0.415])
    * (1 + 0.042 * tone + 0.040 * noise(1.6, 1) + 0.030 * noise(0.8, 2) + 0.022 * noise(0.1, 3) - 0.05 * rim)[..., None]
)
for _ in range(9):
    cx, cy, s_, a = r.uniform(0, K), r.uniform(0, K), r.uniform(0.05, 0.22), r.uniform(0.05, 0.16)
    q = np.hypot((x - cx + K / 2) % K - K / 2, ((y - cy + K / 2) % K - K / 2) * r.uniform(0.7, 1.4))
    c *= (1 - a * np.clip(1.4 - q / s_, 0, 1) * (1 + 0.25 * noise(1.2, 9 + _)))[..., None]
c *= (1 - 0.45 * joint)[..., None]
Image.fromarray((np.clip(srgb(np.clip(c, 0, 1)), 0, 1) * 255).astype(np.uint8)).save(P / "ground_yard_color.webp", quality=88, method=6)
z = gaussian_filter(-1.6 * joint + 0.10 * noise(0.4, 5), 0.6, mode="wrap")
gx, gy = (np.roll(z, -1, 1) - np.roll(z, 1, 1)) / 2, (np.roll(z, -1, 0) - np.roll(z, 1, 0)) / 2
m = np.dstack([-gx, gy, np.ones_like(z)])
m /= np.linalg.norm(m, axis=2, keepdims=True)
Image.fromarray(np.clip((m * 0.5 + 0.5) * 255, 0, 255).astype(np.uint8)).resize((512, 512), Image.LANCZOS).save(
    P / "ground_yard_normal.webp", quality=72, method=6
)
J = json.loads((P / "ground_tiles.json").read_text())
J["yard"] = T
(P / "ground_tiles.json").write_text(json.dumps(J))
print("yard", {f.name: f.stat().st_size for f in P.glob("ground_yard*")}, "mean linear", c.mean((0, 1)).round(3))
for k, f in (("concrete", 1.35 / 1.12), ("gravel", 1.36 / 1.16)):
    i = Image.open(P / f"ground_{k}_color.webp").convert("RGB")
    a = lin(np.asarray(i) / 255.0)
    print(k, i.size, "mean linear", a.mean((0, 1)).round(3), "brightest 0.5 %", np.percentile(a, 99.5).round(3))
    if "--lift" in sys.argv:
        b = np.clip(a * f, 0, 1)
        Image.fromarray((srgb(b) * 255 + 0.5).astype(np.uint8)).save(P / f"ground_{k}_color.webp", quality=88, method=6)
        print("  lifted", f)
