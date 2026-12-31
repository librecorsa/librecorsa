"""Rough quarry stones for the pond's banks: a 3 m tile that repeats, own work (seeded): parts/ground/ground_rubble_{color,normal}.webp. Run once by hand."""

import json
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree

V2 = Path(__file__).resolve().parent / "parts/ground"
T, N = 3.0, 512
r = np.random.default_rng(12)
g = 8
c = (
    (np.stack(np.meshgrid(np.arange(g), np.arange(g)), -1).reshape(-1, 2) + r.uniform(0.08, 0.92, (g * g, 2))) / g * T
)  # 64 stones a tile, 25-50 cm
A = np.concatenate([c + (i * T, j * T) for i in (-1, 0, 1) for j in (-1, 0, 1)])
idx = np.tile(np.arange(len(c)), 9)
yy, xx = np.mgrid[0:N, 0:N] * T / N


def wave(f, s):
    q = np.random.default_rng(s)
    return (
        sum(
            np.sin(2 * np.pi * (a * xx + b * yy) / T + p)
            for a, b, p in zip(q.integers(-f, f + 1, 9), q.integers(-f, f + 1, 9), q.uniform(0, 6.3, 9))
        )
        / 3
    )


P = np.stack([xx + 0.035 * wave(6, 1), yy + 0.035 * wave(6, 2)], -1).reshape(-1, 2)
d, k = cKDTree(A).query(P, k=2)
e = (d[:, 1] - d[:, 0]).reshape(N, N)
s = idx[k[:, 0]].reshape(N, N)
off = (P - A[k[:, 0]]).reshape(N, N, 2)
tilt = r.normal(0, 0.22, (len(c), 2))
hs = r.uniform(0.0, 0.10, len(c))
edge = np.clip(e / 0.055, 0, 1)
edge = edge * edge * (3 - 2 * edge)
H = edge * (0.10 + hs[s] + (off * tilt[s]).sum(-1)) + 0.006 * wave(22, 3) + 0.004 * wave(40, 4)
base = np.array([186, 181, 170.0]) * r.uniform(0.72, 1.12, (len(c), 1)) + r.normal(0, 1.6, (len(c), 3))
col = base[s] * (0.30 + 0.70 * edge[..., None]) * (1 + 0.05 * wave(26, 5) + 0.04 * wave(48, 6))[..., None] + r.normal(0, 3.5, (N, N, 1))
gx = (np.roll(H, -1, 1) - np.roll(H, 1, 1)) / (2 * T / N)
gy = (np.roll(H, -1, 0) - np.roll(H, 1, 0)) / (2 * T / N)
n = np.dstack([-gx * 0.8, gy * 0.8, np.ones_like(H)])
n /= np.linalg.norm(n, axis=2, keepdims=True)
col *= (0.86 + 0.20 * np.clip(-gx * 0.3 - gy * 0.5, -1, 1))[..., None]
Image.fromarray(np.clip(col, 0, 255).astype(np.uint8)).save(V2 / "ground_rubble_color.webp", quality=80, method=6)
Image.fromarray(((n * 0.5 + 0.5) * 255).astype(np.uint8)).save(V2 / "ground_rubble_normal.webp", quality=80, method=6)
J = json.loads((V2 / "ground_tiles.json").read_text())
J["rubble"] = T
(V2 / "ground_tiles.json").write_text(json.dumps(J))
print({f.name: f.stat().st_size for f in V2.glob("ground_rubble*")})
