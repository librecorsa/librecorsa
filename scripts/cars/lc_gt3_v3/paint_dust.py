"""
What a stint leaves on the paint: grey-brown dust and rubber that the wheels throw at what's behind them, and small dark specks on the front edges.
A picture of its own with its cover in the alpha, weak, so that the garage can show a clean car and any livery can wear it.
"""
import numpy as np

import form as F
from paint_canvas import linear


def step(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def noise(P, size, seed):
    """Soft random values 0..1 in space; `size` how large its blots are along x, y and z"""
    rng = np.random.default_rng(seed)
    G = rng.random((64, 64, 64)).astype(np.float32)
    q = P / np.asarray(size, np.float32) + 32
    i = np.floor(q).astype(int)
    f = q - i
    f = f * f * (3 - 2 * f)
    out = np.zeros(len(P), np.float32)
    for a in (0, 1):
        for b in (0, 1):
            for c in (0, 1):
                w = np.where(a, f[:, 0], 1 - f[:, 0]) * np.where(b, f[:, 1], 1 - f[:, 1]) * np.where(c, f[:, 2], 1 - f[:, 2])
                out += w * G[(i[:, 0] + a) % 64, (i[:, 1] + b) % 64, (i[:, 2] + c) % 64]
    return out


def dust(c):
    """(cover, linear colours) for each texel of a canvas"""
    x, y, z = np.abs(c.x), c.y, c.z
    streaks = noise(np.stack([x, y - 0.35 * z, z], 1), (0.05, 0.40, 0.012), 1) * 0.6 + noise(c.P, (0.03, 0.12, 0.03), 2) * 0.4
    spots = noise(c.P, (0.0032, 0.0050, 0.0032), 3)
    out = np.zeros(len(x), np.float32)
    # behind each wheel: a fan that opens to the rear and dies away with the distance
    for end, far, strong in (("F", 1.15, 0.42), ("R", 0.85, 0.60)):
        a = F.ARCH[end]
        yc, zc = (-F.WHEEL_Y if end == "F" else F.WHEEL_Y) + a["dy"], F.HUB_Z[end] + a["dz"]
        back = y - yc - 0.18
        top = zc + 0.02 + 0.12 * np.clip(back, 0, 2)
        fan = step(back, 0.0, 0.16) * np.exp(-np.clip(back, 0, 9) / (0.45 * far)) * (1 - step(z, top - 0.10, top + 0.16)) * step(x, 0.55, 0.78)
        lip = np.exp(-np.clip(np.hypot(y - yc, z - zc) - a["r"], 0, 1) / 0.022) * step(np.arctan2(z - zc, y - yc), 2.6, 0.4) * step(x, 0.70, 0.85)
        out = np.maximum(out, strong * np.maximum(fan * (0.35 + 0.9 * streaks), 0.45 * lip * (0.5 + streaks)))
    # the foot of the flanks
    out = np.maximum(out, 0.22 * (1 - step(z, 0.20, 0.42)) * (0.3 + streaks) * step(x, 0.6, 0.8))
    # the front edges: specks of rubber where the air meets the car, on a faint film
    facing = np.clip(-c.N[:, 1], 0, 1) * step(-y, 0.2, 1.0)
    out = np.maximum(out, 0.10 * facing * (0.4 + streaks))
    out = np.maximum(out, 0.62 * step(spots, 0.80, 0.88) * step(facing, 0.10, 0.75) * step(noise(c.P, (0.05, 0.05, 0.05), 4), 0.30, 0.75))
    # and what hangs on the tail
    out = np.maximum(out, 0.20 * step(y, 1.95, 2.18) * (1 - step(z, 0.62, 0.92)) * (0.4 + streaks))
    tone = noise(c.P, (0.2, 0.3, 0.1), 5)[:, None]
    return np.clip(out, 0, 0.62), linear("#4a433b") * tone + linear("#2b2a29") * (1 - tone)


def save(c, path, size=2048):
    """Writes the layer, with its cover in the alpha"""
    from PIL import Image

    from paint_canvas import srgb
    cover, colour = dust(c)
    a = c.spread(np.concatenate([colour, cover[:, None]], 1))
    px = np.concatenate([srgb(a[..., :3]), a[..., 3:]], 2)
    im = Image.fromarray(np.clip(px * 255 + 0.5, 0, 255).astype(np.uint8), "RGBA")
    im.resize((min(size, c.size),) * 2, Image.BOX).save(path, quality=80, method=5, alpha_quality=80)
