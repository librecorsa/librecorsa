"""The old runway's concrete: 4 lanes of slabs, 5.25 m each way, forty years of rain on them. The sawn joints have filled up and only show here and there, one long joint has opened into a crack that wanders,
a few hair cracks run across the slabs, pale scrapes. A 21 m tile that repeats, own work (seeded): parts/ground/ground_runway_{color,normal}.webp. x runs along the runway."""

import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter

P = Path(__file__).resolve().parent / "parts/ground"
N, T, K = 1024, 21.0, 4
r = np.random.default_rng(77)
srgb = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 1e-9) ** (1 / 2.4) - 0.055)


def noise(e, s):
    f = np.fft.fft2(np.random.default_rng(s).normal(0, 1, (N, N)))
    k = np.hypot(np.fft.fftfreq(N)[:, None], np.fft.fftfreq(N)[None]) * N
    k[0, 0] = 1
    c = np.real(np.fft.ifft2(f * k**-e))
    return (c - c.mean()) / c.std()


def line(n, s, sig):
    """one smooth random line that closes on itself, unit spread"""
    q = gaussian_filter(np.random.default_rng(s).normal(size=n), sig, mode="wrap")
    return (q - q.mean()) / q.std()


y, x = (np.mgrid[0:N, 0:N] + 0.5) / N * K
ix, iy = x.astype(int), y.astype(int)
m_ = T / K
tone = r.normal(0, 1, (K, K))[iy, ix]
J = np.zeros((N, N))
D = np.full((N, N), 9.0)
for j in range(K):  # joints along the runway (rows), then across it (columns): each fades in and out on its way
    for ax, a_, w_, wob in (
        (0, (0.10, 0.38, 0.10, 0.14)[j], 0.016, (0.010, 0.045, 0.010, 0.012)[j]),
        (1, (0.26, 0.15, 0.22, 0.12)[j], 0.014, 0.008),
    ):
        c0 = j * N / K + line(N, 100 + 10 * j + ax, 30) * wob / T * N + line(N, 150 + 10 * j + ax, 6) * wob * 0.35 / T * N
        fade = np.clip(0.55 + 0.55 * line(N, 200 + 10 * j + ax, 38), 0.05, 1.0)
        g = np.arange(N)
        d = (
            np.abs((g[:, None] - c0[None] + N / 2) % N - N / 2) * T / N
            if ax == 0
            else np.abs((g[None] - c0[:, None] + N / 2) % N - N / 2) * T / N
        )
        f = fade[None] if ax == 0 else fade[:, None]
        J = np.maximum(J, a_ * f * np.clip(1.4 - d / w_, 0, 1))
        D = np.minimum(D, d / np.maximum(f, 0.2))
im = Image.new("L", (N * 2, N * 2))
dr = ImageDraw.Draw(im)  # hair cracks
for _ in range(7):
    q = r.uniform(0.12, 0.88, 2) * N * 2
    a = r.uniform(0, 2 * np.pi)
    pts = [tuple(q)]
    for _k in range(int(r.integers(7, 18))):
        a += r.normal(0, 0.35)
        q = q + 26 * np.array([np.cos(a), np.sin(a)])
        pts.append(tuple(q))
    dr.line(pts, fill=int(r.integers(90, 170)), width=2)
hair = np.asarray(im.resize((N, N), Image.LANCZOS)).astype(float) / 255
c = (
    np.array([0.455, 0.440, 0.415])
    * (1 + 0.026 * tone + 0.048 * noise(1.6, 21) + 0.034 * noise(0.8, 22) + 0.022 * noise(0.1, 23) - 0.035 * np.exp(-D / 0.16))[..., None]
)
sc = np.zeros((N, N))
for _ in range(26):  # pale scrapes, mostly along
    cx, cy, a, l, w = r.uniform(0, K), r.uniform(0, K), r.normal(0, 0.45), r.uniform(0.05, 0.28), r.uniform(0.006, 0.02)
    u, v = (x - cx + K / 2) % K - K / 2, (y - cy + K / 2) % K - K / 2
    sc += r.uniform(0.02, 0.06) * np.exp(-(((u * np.cos(a) + v * np.sin(a)) / l) ** 2) - ((v * np.cos(a) - u * np.sin(a)) / w) ** 2)
for _ in range(6):  # soft stains
    cx, cy, s_, a = r.uniform(0, K), r.uniform(0, K), r.uniform(0.10, 0.34), r.uniform(0.03, 0.08)
    q = np.hypot((x - cx + K / 2) % K - K / 2, ((y - cy + K / 2) % K - K / 2) * r.uniform(0.7, 1.4))
    c *= (1 - a * np.exp(-((q / s_) ** 2)) * (1 + 0.3 * noise(1.2, 40 + _)))[..., None]
c *= ((1 + sc) * (1 - J) * (1 - 0.22 * hair))[..., None]
c *= np.array([0.455, 0.440, 0.415]) * 0.985 / c.mean((0, 1))
Image.fromarray((np.clip(srgb(np.clip(c, 0, 1)), 0, 1) * 255).astype(np.uint8)).save(P / "ground_runway_color.webp", quality=84, method=6)
z = gaussian_filter(-2.4 * J - 0.4 * hair + 0.10 * noise(0.4, 25), 0.6, mode="wrap")
gx, gy = (np.roll(z, -1, 1) - np.roll(z, 1, 1)) / 2, (np.roll(z, -1, 0) - np.roll(z, 1, 0)) / 2
m = np.dstack([-gx, gy, np.ones_like(z)])
m /= np.linalg.norm(m, axis=2, keepdims=True)
Image.fromarray(np.clip((m * 0.5 + 0.5) * 255, 0, 255).astype(np.uint8)).resize((512, 512), Image.LANCZOS).save(
    P / "ground_runway_normal.webp", quality=72, method=6
)
G_ = json.loads((P / "ground_tiles.json").read_text())
G_["runway"] = T
(P / "ground_tiles.json").write_text(json.dumps(G_))
print("runway", {f.name: f.stat().st_size for f in P.glob("ground_runway*")}, "mean linear", c.mean((0, 1)).round(3))
