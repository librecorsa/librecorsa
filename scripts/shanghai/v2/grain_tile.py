"""The grain of loose ground, measured size by size against five 2024 helicopter shots: trodden gravel has crisp little hollows and heaps of 10-30 cm all over
it, grass stands in tufts of 15-50 cm, darker green and paler straw. Nothing here is broader than half a metre: broader patches would come back with every tile and show from the air (those are in the
vertex colours, weather.py). The alpha of both tiles is no transparency: it says how readily this spot is still overgrown, .5 .. 1, for the ragged edge strips (fringe.py)."""

import numpy as np
from scipy.ndimage import gaussian_filter as GF


def band(m, seed, n, tile_m):
    """periodic noise of one size (m), spread 1"""
    q = np.random.default_rng(seed).standard_normal((n, n)).astype(np.float32)
    s = m / tile_m * n / 2.6
    q = GF(q, s, mode="wrap") - GF(q, 1.7 * s, mode="wrap")
    return q / q.std()


def spots(m, seed, thr, n, tile_m, full=0.7, frayed=0.0, fine_m=0.05):
    """single spots of one size with their own shapes: the part of the noise above thr, 0 .. 1; frayed: how much a finer noise eats their edges"""
    q = band(m, seed, n, tile_m)
    if frayed:
        q = q + frayed * band(fine_m, seed + 100, n, tile_m)
    return np.tanh(np.maximum(q - thr, 0) / full)


def even(q):
    """any noise -> 0 .. 1 with every value equally often"""
    r = np.empty(q.size, np.float32)
    r[np.argsort(q, axis=None)] = (np.arange(q.size) + 0.5) / q.size
    return r.reshape(q.shape)


def slope(h, tile_m, n_map, k=1.0):
    """bumps of a height field (m) added to a normal map (0..1, y up the picture)"""
    d = tile_m / h.shape[0]
    gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / (2 * d)
    gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / (2 * d)
    v = n_map * 2 - 1
    v = v / np.maximum(v[..., 2:3], 0.2)
    v[..., 0] -= k * gx
    v[..., 1] += k * gy
    v[..., 2] = 1.0
    return v / np.linalg.norm(v, axis=2, keepdims=True) * 0.5 + 0.5


HOLLOWS = ((0.24, 1, 1.00, 0.058), (0.15, 2, 0.95, 0.088), (0.10, 7, 1.0, 0.078))
HEAPS = ((0.20, 3, 1.0, 0.07), (0.12, 4, 1.0, 0.10))  # (size m, seed, how rare, how much darker / paler)


def gravel(col, nor, tile_m):
    """raked and trodden gravel over the plain scan"""
    n = col.shape[0]
    f = np.zeros((n, n), np.float32)
    h = np.zeros((n, n), np.float32)
    w = np.clip(1 + 0.4 * np.tanh(band(0.34, 31, n, tile_m)), 0.3, 1.7)
    for m, s, t, a in HOLLOWS:
        z = spots(m, s, t, n, tile_m, 0.6, 0.25, 0.04) * w
        f -= a * z
        h -= 0.11 * m * z
    for m, s, t, a in HEAPS:
        z = spots(m, s, t, n, tile_m, 0.8, 0.25, 0.04)
        f += a * z
        h += 0.09 * m * z
    f += 0.006 * np.tanh(0.8 * band(0.32, 33, n, tile_m)) / 0.62
    mean = col.reshape(-1, 3).mean(0)
    o = (1 + (col / mean - 1) * 1.2) * (1 + (f - f.mean())[..., None] * np.array([0.93, 1.0, 1.08], np.float32))
    return o / o.reshape(-1, 3).mean(0) * mean, slope(GF(h, 0.012 / tile_m * n, mode="wrap"), tile_m, nor)


DARK, STRAW = (-1.0, -0.78, -1.0), (1.0, 0.80, 0.50)
TUFTS = (
    (0.48, 11, 0.70, 0.11, DARK),
    (0.26, 12, 0.75, 0.15, DARK),
    (0.14, 15, 0.9, 0.13, DARK),
    (0.44, 13, 0.80, 0.11, STRAW),
    (0.22, 14, 0.85, 0.14, STRAW),
)


def grass(col, nor, tile_m):
    """tufts over the plain scan: rank green ones and dry ones, their edges frayed by the blades"""
    n = col.shape[0]
    mean = col.reshape(-1, 3).mean(0)
    o = 1 + (col / mean - 1) * 1.15
    h = np.zeros((n, n), np.float32)
    for m, s, t, a, c in TUFTS:
        z = spots(m, s, t, n, tile_m, 0.7, 0.75, 0.055)
        o = o * (1 + (a * z)[..., None] * np.array(c, np.float32))
        h += 0.10 * m * z
    return o / o.reshape(-1, 3).mean(0) * mean, slope(GF(h, 0.02 / tile_m * n, mode="wrap"), tile_m, nor, 0.8)


LEVELS, SHARE = (
    (0.54, 0.62, 0.72, 0.85, 1.0),
    (0.20, 0.30, 0.25, 0.15, 0.10),
)  # the strip of width w holds a level out to 0.14, 0.38, 0.60, 0.82 and 0.99 w (its corners' own share falls from 1 to .5); this much of the ground each


def overgrown(kind, n, tile_m):
    """one picture channel: where the strip along the edge lets go first (.54) and last (1); few levels, so that it packs small"""
    if kind == "grass":
        q = (
            1.0 * band(1.3, 51, n, tile_m)
            + 0.9 * band(0.55, 52, n, tile_m)
            + 0.8 * band(0.24, 53, n, tile_m)
            + 0.6 * band(0.11, 54, n, tile_m)
        )
    else:
        q = (
            0.3 * band(0.9, 61, n, tile_m)
            + 0.5 * band(0.28, 62, n, tile_m)
            + 1.0 * band(0.10, 63, n, tile_m)
            + 0.7 * band(0.065, 64, n, tile_m)
        )
    return np.array(LEVELS, np.float32)[np.searchsorted(np.cumsum(SHARE)[:-1], even(q))]
