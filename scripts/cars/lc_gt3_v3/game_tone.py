"""
The game's own tone mapping (src/lib/render/gt7-curve.ts, SDR), for the studio's pictures: a livery or a lit lamp is then seen in the
colours the game shows. The operator is Polyphony Digital's from SIGGRAPH 2025 (MIT License, CREDITS.md).
"""
import math

import numpy as np

PEAK, SCALE, ALPHA, MID, LINEAR, TOE, BLEND, FADE = 2.5, 1.75, 0.25, 0.538, 0.444, 1.28, 0.6, (0.98, 1.16)
TO_2020 = np.array([[0.627404, 0.329282, 0.0433136], [0.069097, 0.91954, 0.0113612], [0.0163916, 0.0880132, 0.895595]])
TO_709 = np.array([[1.660491, -0.5876411, -0.0728499], [-0.1245505, 1.1328999, -0.0083494], [-0.0181508, -0.1005789, 1.1187297]])
TO_LMS = np.array([[1688, 2146, 262], [683, 2951, 462], [99, 309, 3688]]) / 4096
TO_ICTCP = np.array([[2048, 2048, 0], [6610, -13613, 7003], [17933, -17390, -543]]) / 4096
M1, M2, C1, C2, C3 = 2610 / 16384, 2523 / 4096 * 128, 3424 / 4096, 2413 / 4096 * 32, 2392 / 4096 * 32


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def curve(x):
    k = (LINEAR - 1) / (ALPHA - 1)
    w = smooth(0, MID, x)
    low = (1 - w) * MID * np.power(np.maximum(x, 0) / MID, TOE) + w * x
    high = PEAK * LINEAR + PEAK * k - PEAK * k * math.exp(LINEAR / k) * np.exp(-x / (k * PEAK))
    return np.where(x < LINEAR * PEAK, low, high)


def encode(x):
    y = np.power(np.maximum(x, 0) / 100, M1)
    return np.power((C1 + C2 * y) / (1 + C3 * y), M2) * (x > 0)


def decode(n):
    m = np.power(np.maximum(n, 0), 1 / M2)
    return np.power(np.maximum(m - C1, 0) / np.maximum(C2 - C3 * m, 1e-7), 1 / M1) * 100


def tone(rgb):
    """Linear colours (n, 3), exposed, to the screen's (0..1, linear)"""
    a = np.maximum(rgb, 0) * SCALE @ TO_2020.T
    own, bent = encode(a @ TO_LMS.T) @ TO_ICTCP.T, curve(a)
    white = (encode(np.full((1, 3), PEAK) @ TO_LMS.T) @ TO_ICTCP.T)[0, 0]
    kept = 1 - smooth(*FADE, own[:, :1] / white)
    held = decode(np.concatenate([(encode(bent @ TO_LMS.T) @ TO_ICTCP.T)[:, :1], own[:, 1:] * kept], 1) @ np.linalg.inv(TO_ICTCP).T) @ np.linalg.inv(TO_LMS).T
    return np.clip(np.minimum(PEAK, (1 - BLEND) * bent + BLEND * held) / PEAK @ TO_709.T, 0, 1)


def screen(rgb):
    """A linear picture (rows, columns, 3) as the game's sRGB values, 0..1"""
    out = np.empty(rgb.shape, np.float32)
    for i in range(0, len(rgb), 64):
        c = tone(rgb[i:i + 64].reshape(-1, 3).astype(float)).reshape(rgb[i:i + 64].shape)
        out[i:i + 64] = np.where(c <= 0.0031308, 12.92 * c, 1.055 * np.power(np.maximum(c, 1e-9), 1 / 2.4) - 0.055)
    return out
