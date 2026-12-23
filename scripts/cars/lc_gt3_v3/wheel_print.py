"""
The steering wheel's picture: the carbon plate and the two black control panels as the driver sees them, with every ring,
number and name, laid straight on from the front. Below it a strip of plain colours for the caps, pointers and thread.
Eight texels to the millimetre: a 4 mm letter is 30 texels tall. Also the two cloths that repeat: carbon twill and suede.
"""
import functools
import math
import os
import tempfile

import bpy
import numpy as np

import lettering as A
import wheel_plan as W

TEX = (2048, 1664)
WIDTH = 0.270                                   # metres across the picture
TEXEL = WIDTH / TEX[0]
STRIP = 64                                      # rows of plain colours at the foot
MIDDLE_Z = 0.0055                               # the height on the wheel of the middle of what's above the strip
INKS = {"white": (0.70, 0.70, 0.68), "red": (0.62, 0.018, 0.012), "yellow": (0.78, 0.42, 0.010), "green": (0.035, 0.42, 0.075), "blue": (0.020, 0.20, 0.62),
        "orange": (0.80, 0.17, 0.010), "violet": (0.26, 0.075, 0.55), "teal": (0.004, 0.24, 0.27), "black": (0.012, 0.012, 0.013), "grey": (0.20, 0.20, 0.20)}
TWILL = 0.032                                   # metres that one repeat of the carbon cloth covers
SUEDE = (0.050, 0.200)                          # the grips' suede: round the grip it repeats, along it once is enough


def flat(P):
    """Texture coordinates of points on the wheel's face"""
    return np.stack([0.5 - P[:, 0] / WIDTH, ((P[:, 2] - MIDDLE_Z) / TEXEL + (TEX[1] + STRIP) / 2) / TEX[1]], 1)


def ink(name):
    """The texture coordinate of a plain colour"""
    k = list(INKS).index(name)
    return np.array([(k + 0.5) / len(INKS), 0.5 * STRIP / TEX[1]])


def region(loop, X, Z):
    """Which texels lie inside a loop (x, z), row by row"""
    a, b = loop, np.roll(loop, -1, 0)
    out = np.zeros((len(Z), len(X)), bool)
    order = np.argsort(X)
    xs = X[order]
    for j, z in enumerate(Z):
        hit = (a[:, 1] > z) != (b[:, 1] > z)
        if hit.any():
            x = np.sort(a[hit, 0] + (z - a[hit, 1]) * (b[hit, 0] - a[hit, 0]) / (b[hit, 1] - a[hit, 1]))
            out[j, order] = np.searchsorted(x, xs) % 2 == 1
    return out


def twill(u, v, tow=0.0020, seed=1):
    """A 2 x 2 twill of carbon tows: how bright each point of the cloth is, and how high"""
    i, j = np.floor(u / tow).astype(int), np.floor(v / tow).astype(int)
    fu, fv = u / tow - i, v / tow - j
    warp = (i + j) % 4 < 2
    # along a tow's float (two cells) it rises out from under the crossing one and dives again
    s = np.where(warp, (i + j) % 4 + fv, (i + j) % 4 - 2 + fu) / 2
    across = np.where(warp, fu, fv)
    arch = np.sin(np.pi * s)
    body = 1 - (2 * across - 1) ** 4
    rng = np.random.default_rng(seed)
    streaks = rng.random(4096)
    fibre = np.where(warp, streaks[(np.floor(u / 0.000125).astype(int) + 97 * j // 2) % 4096], streaks[(np.floor(v / 0.000125).astype(int) + 53 * i // 2 + 1000) % 4096])
    bright = (np.where(warp, 0.042, 0.022) * (0.72 + 0.56 * fibre) * (0.55 + 0.45 * arch)) * (0.35 + 0.65 * np.clip(body * 1.6, 0, 1))
    return bright, 0.00009 * arch + 0.00005 * body + 0.000006 * fibre


def ring_cover(X, Z, at, r0, r1, a0=-math.pi, a1=math.pi):
    """The cover of a ring round `at` between two radii, from angle a0 to a1 (clockwise from up, as the driver sees it)"""
    i0, i1 = np.searchsorted(-X, [-(at[0] + r1 + 0.002), -(at[0] - r1 - 0.002)])
    j0, j1 = np.searchsorted(Z, [at[1] - r1 - 0.002, at[1] + r1 + 0.002])
    x, z = np.meshgrid(X[i0:i1] - at[0], Z[j0:j1] - at[1])
    r = np.hypot(x, z)
    c = np.clip(np.minimum(r - r0, r1 - r) / TEXEL + 0.5, 0, 1)
    if a1 - a0 < 2 * math.pi - 1e-6:
        a = np.arctan2(-x, z)
        c *= np.clip(np.minimum(a - a0, a1 - a) * r / TEXEL + 0.5, 0, 1)
    return (slice(j0, j1), slice(i0, i1)), c


def write(text, size, at, stroke=0.17):
    """The cover of a word centred at (x, z) on the wheel, and the texels it takes"""
    lines, wide = A.strokes(text, size, stroke=stroke, gap=0.27)
    across, up = -at[0] / TEXEL + TEX[0] / 2, (at[1] - MIDDLE_Z) / TEXEL + (TEX[1] - STRIP) / 2
    nx, nz = int(wide / TEXEL / 2) + 6, int(size / TEXEL / 2) + 6
    i, j = int(round(across)), int(round(up))
    cover = A.paint((2 * nz, 2 * nx), (TEXEL, TEXEL), lines, size * stroke, ((across - i) * TEXEL, (up - j) * TEXEL))
    return (slice(j - nz, j + nz), slice(i - nx, i + nx)), cover


def face():
    """The picture's colour (linear), roughness and height"""
    w, h = TEX[0], TEX[1] - STRIP
    X = -(np.arange(w) + 0.5 - w / 2) * TEXEL
    Z = (np.arange(h) + 0.5 - h / 2) * TEXEL + MIDDLE_Z
    x, z = np.meshgrid(X, Z)
    bright, height = twill(x + 0.5, z + 0.5)
    col = bright[..., None] * np.array([1.0, 1.0, 1.04])
    rough = np.full((h, w), 0.34)
    pods = np.zeros((h, w), bool)
    for s in (1, -1):
        pods |= region(W.fillet(W.side(W.POD, s)) * 1.0, X, Z)
    # the panels: bead-blasted and anodised black
    rng = np.random.default_rng(5)
    grain = rng.random((h, w)).astype(np.float32)
    grain = 0.5 * grain + 0.25 * np.roll(grain, 1, 0) + 0.25 * np.roll(grain, 1, 1)
    col[pods] = 0.0125 + 0.0050 * grain[pods, None]
    rough[pods] = 0.52
    height = np.where(pods, 0.000012 * grain, height)

    def print_on(where, cover, name, strength=1.0):
        c = cover[..., None] * strength
        col[where] = col[where] * (1 - c) + np.array(INKS[name]) * c
        rough[where] = rough[where] * (1 - cover) + 0.55 * cover
    for name, (at, colour, guard) in W.BUTTONS.items():
        at = np.array(at) * 1e-3
        a = 0 if guard else math.radians(118)
        print_on(*ring_cover(X, Z, at, 0.0092, 0.0098, -a or -math.pi, a or math.pi), colour)
        dx = -0.0010 * np.sign(at[0]) if name in ("FLASH", "PAGE") else 0.0
        print_on(*write(name, 0.0036, at + [dx, -0.0133 if guard else -0.0120]), "white")
    for name, (at, first, last, _now, colour) in W.ROTARIES.items():
        at = np.array(at) * 1e-3
        dark = ring_cover(X, Z, at, 0.0, 0.0197)            # a black field, so the numbers don't sit on the weave
        col[dark[0]] = col[dark[0]] * (1 - dark[1][..., None]) + 0.011 * dark[1][..., None]
        rough[dark[0]] = rough[dark[0]] * (1 - dark[1]) + 0.55 * dark[1]
        height[dark[0]] *= 1 - dark[1]
        print_on(*ring_cover(X, Z, at, 0.0192, 0.0197), colour, 0.8)
        a0, a1 = W.dial_angle(name, first), W.dial_angle(name, last)
        print_on(*ring_cover(X, Z, at, 0.0129, 0.0136, a0, a1), colour)
        for k in range(first, last + 1):
            a = W.dial_angle(name, k)
            e = np.array([-math.sin(a), math.cos(a)])
            print_on(*write(str(k), 0.0029, at + e * 0.0165, 0.17), "white")
        print_on(*write(name, 0.0033, at + [0, -0.0169]), "white")
    print_on(*write(W.BADGE[0], 0.0048, np.array(W.BADGE[1]) * 1e-3, 0.2), "white", 0.9)
    return col, rough, height


def picture(name, px, colour):
    h, w = px.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.colorspace_settings.name = "sRGB" if colour else "Non-Color"
    if colour:
        px = np.where(px < 0.0031308, px * 12.92, 1.055 * np.power(np.maximum(px, 1e-6), 1 / 2.4) - 0.055)
    a = np.ones((h, w, 4), np.float32)
    a[..., :3] = px
    img.pixels.foreach_set(a.ravel())
    img.file_format = "JPEG"
    with tempfile.TemporaryDirectory() as d:          # (packed straight from memory, it would be saved at full quality: four times the size)
        path = os.path.join(d, name + ".jpg")
        img.save(filepath=path, quality=88)
        bpy.data.images.remove(img)
        img = bpy.data.images.load(path)
        img.name = name
        img.colorspace_settings.name = "sRGB" if colour else "Non-Color"
        img.pack()
    return img


def halve(a):
    return 0.25 * (a[::2, ::2] + a[1::2, ::2] + a[::2, 1::2] + a[1::2, 1::2])


def orm(rough):
    return np.stack([np.ones_like(rough), rough, np.zeros_like(rough)], -1)


def wheel():
    """Colour, normals and roughness of the wheel's face with the strip of colours under it"""
    col, rough, height = face()
    w = TEX[0]
    strip = np.zeros((STRIP, w, 3))
    k = (np.arange(w) * len(INKS) // w)
    strip[:] = np.array(list(INKS.values()))[k]
    col = np.concatenate([strip, col])
    rough = np.concatenate([np.full((STRIP, w), 0.46), rough])
    height = np.concatenate([np.zeros((STRIP, w)), height])
    small = halve(height)
    return (picture("lc_wheel_colour", col, True), picture("lc_wheel_normal", A.heights_to_normals(small, (2 * TEXEL, 2 * TEXEL)), False),
            picture("lc_wheel_rough", orm(halve(rough)), False))


@functools.cache
def carbon(n=512):
    """The cabin's carbon: the cloth under a satin resin, its two sets of tows close enough in tone that it doesn't run into
    stripes on a face that is seen at a slant"""
    t = TWILL / n
    u, v = np.meshgrid((np.arange(n) + 0.5) * t, (np.arange(n) + 0.5) * t)
    bright, height = twill(u, v)
    bright, height = bright.mean() + 0.5 * (bright - bright.mean()), 0.45 * height
    return picture("lc_twill_colour", bright[..., None] * np.array([1.0, 1.0, 1.04]), True), picture("lc_twill_normal", A.heights_to_normals(height, (t, t)), False)


def carbon_outside(n=512):
    """The body's carbon: the same cloth under a satin lacquer, a dark grey rather than a black. Most of it lies under the tail, in the car's own shade, where a
    true black shows no shape at all; its threads differ less than the cabin's, so that they don't flicker from a few metres off"""
    t = TWILL / n
    u, v = np.meshgrid((np.arange(n) + 0.5) * t, (np.arange(n) + 0.5) * t)
    bright, height = twill(u, v)
    bright = 2.60 * bright.mean() + 1.35 * (bright - bright.mean())
    return picture("lc_weave_colour", np.maximum(bright, 0.002)[..., None] * np.array([1.0, 1.0, 1.05]), True), picture("lc_weave_normal", A.heights_to_normals(0.42 * height, (t, t)), False)


def knit(n=256):
    """The seat's cover: a fine flat knit"""
    x, y = np.meshgrid(np.arange(n) + 0.5, np.arange(n) + 0.5)
    k = 8.0                                       # a stitch is 0.9 mm wide
    v = (y + 3.0 * np.abs((x / k) % 1 - 0.5) * 2) / 6.4
    loop_ = np.abs(np.sin(math.pi * v)) * (0.55 + 0.45 * np.sin(math.pi * ((x / k) % 1)))
    rng = np.random.default_rng(9)
    col = 0.0165 * (0.62 + 0.55 * loop_) * (0.93 + 0.14 * rng.random((n, n)))
    return picture("lc_knit_colour", col[..., None] * np.array([1.0, 1.0, 1.06]), True), picture("lc_knit_normal", A.heights_to_normals(0.00006 * loop_, (0.030 / n,) * 2), False)


def suede(n=512):
    """A short nap: fine noise at three sizes. Where the palms sit, in the middle of the grip, it's rubbed flat and a little grey"""
    v = np.linspace(0, 1, 2 * n)[:, None]
    rng = np.random.default_rng(12)
    blot = np.kron(rng.random((16, 8)), np.ones((n // 8, n // 8)))
    for size in (n // 8, n // 16):
        for axis in (0, 1):
            blot = sum(np.roll(blot, k * size // 4, axis) for k in range(-2, 3)) / 5
    worn = np.clip(1.25 * np.exp(-((v - 0.46) / 0.20) ** 4) * (0.35 + 1.3 * blot) - 0.25, 0, 1)
    return nap("lc_suede", 0.0215 * (1 + 0.75 * worn), 0.24 * (1 - 0.5 * worn), 0.000020 * (1 - 0.6 * worn), (2 * n, n), (SUEDE[0] / n, SUEDE[1] / 2 / n))


def flock(n=256):
    """The dash's cover: darker and duller than suede, so it doesn't show in the glass"""
    return nap("lc_flock", 0.0085, 0.16, 0.000012, (n, n), (0.040 / n,) * 2)


def nap(name, tone, vary, deep, shape, texel):
    rng = np.random.default_rng(11)
    total = np.zeros(shape)
    for size, amount in ((1, 0.35), (2, 0.35), (5, 0.20), (32, 0.10)):
        a = rng.random([-(-m // size) for m in shape]).repeat(size, 0).repeat(size, 1)[:shape[0], :shape[1]]
        for _ in range(2):
            a = (a + np.roll(a, max(1, size // 2), 0) + np.roll(a, max(1, size // 2), 1) + np.roll(a, (max(1, size // 2),) * 2, (0, 1))) / 4
        total += amount * (a - a.mean()) / max(a.std(), 1e-6)
    total /= total.std()
    col = np.clip(tone * (1 + vary * total), 0.004, 1)[..., None] * np.array([1.0, 0.99, 1.0])
    return picture(name + "_colour", col, True), picture(name + "_normal", A.heights_to_normals(deep * total, texel), False)
