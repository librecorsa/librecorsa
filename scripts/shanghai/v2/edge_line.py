"""lines along the GP's edge: off("L", [[s, d], ...]) = the points d metres out from the left edge between those laps (smooth between them)"""

import json
from pathlib import Path
import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter1d
import glab

V2 = Path(__file__).resolve().parent


def frame():
    """the GP's centre, width, lap distance and left normal (smoothed)"""
    N = json.loads((V2 / "out/roads2d.json").read_text())["roads"]
    C = np.array(N["GP"]["centre"])
    W = np.array(N["GP"]["width"])
    S = glab.arc(C)
    t = np.gradient(C, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    L = np.stack([-t[:, 1], t[:, 0]], 1)
    L = np.stack([gaussian_filter1d(L[:, k], 6) for k in (0, 1)], 1)
    L /= np.linalg.norm(L, axis=1, keepdims=True)
    return C, W, S, L


C, W, S, Lft = frame()


def off(side, knots, step=1.0):
    k = np.array(knots, float)
    ss = np.arange(k[0, 0], k[-1, 0] + 1e-9, step)
    d = PchipInterpolator(k[:, 0], k[:, 1])(ss)
    c = np.stack([np.interp(ss, S, C[:, j]) for j in (0, 1)], 1)
    n = np.stack([np.interp(ss, S, Lft[:, j]) for j in (0, 1)], 1)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    hw = np.interp(ss, S, W) / 2
    sg = 1.0 if side == "L" else -1.0
    return c + sg * n * (hw + d)[:, None]
