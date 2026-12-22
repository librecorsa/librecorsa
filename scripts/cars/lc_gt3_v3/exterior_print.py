"""
What is printed or worked into the small parts on the outside of the car, on one picture: the glass's dots, heated titanium, foil,
the fluting inside the rear lamp, plain colours and metals, and the marks for the marshals. Whatever isn't painted, carbon or a
lamp finds its look here, so new hardware needs no new material. The brake disc's face is a small picture of its own: the game
makes that material glow.

Strips run right across the picture, so they repeat along their length; across they are used from edge to edge. The picture is
cut out where it is clear: round each mark, and between the dots.
"""
import math

import bpy
import numpy as np

import lettering as A
from form import land
from prints import Sheet, ink
from skin import Part, grid
from smooth import unit
from wheel_print import halve, picture

SHEET = "exterior_details"
SIZE, CELL, PATCH = 1024, 256, 64
# name: (texels across, millimetres a texel)
STRIPS = {"dots": (64, 0.25), "heat": (64, 1.0), "foil": (64, 0.5), "flutes": (64, 0.5)}
# name: colour, roughness, metal
PLAIN = {"white": ((0.70, 0.70, 0.69), 0.45, 0), "red": ((0.36, 0.0030, 0.0026), 0.42, 0), "blue": ((0.0030, 0.028, 0.27), 0.42, 0), "amber": ((0.62, 0.20, 0.010), 0.25, 0),
         "yellow": ((0.68, 0.40, 0.012), 0.42, 0), "black": ((0.014, 0.014, 0.015), 0.48, 0), "gloss": ((0.0045, 0.0045, 0.005), 0.05, 0), "edge": ((0.006, 0.0165, 0.0145), 0.10, 0),
         "alloy": ((0.56, 0.56, 0.57), 0.33, 1), "steel": ((0.36, 0.36, 0.37), 0.38, 1), "dark": ((0.050, 0.051, 0.055), 0.42, 1), "gold": ((0.62, 0.42, 0.14), 0.35, 1),
         "rubber": ((0.011, 0.011, 0.011), 0.88, 0), "grey": ((0.12, 0.12, 0.125), 0.50, 0), "soot": ((0.012, 0.011, 0.010), 0.95, 0), "lens": ((0.24, 0.006, 0.005), 0.12, 0)}
MARKS = ["fire", "battery", "tow", "flap", "air", "turn", "open"]
_foot, _y = {}, 0
for _name, (_h, _mm) in STRIPS.items():
    _foot[_name] = _y
    _y += _h
PLAIN_Y = _y
CELLS_Y = PLAIN_Y + PATCH


# ---------------------------------------------------------------------------------------------------------------------
# Where things are on it, and laying them on a part
# ---------------------------------------------------------------------------------------------------------------------
def strip(name, along, across):
    """Texture coordinates `along` metres down a strip, `across` it from 0 to 1"""
    h, mm = STRIPS[name]
    a, b = np.broadcast_arrays(np.asarray(along, float), np.asarray(across, float))
    return np.stack([a * 1e3 / mm / SIZE, (_foot[name] + 1.0 + b * (h - 2)) / SIZE], -1)


def plain(name):
    return np.array([(list(PLAIN).index(name) + 0.5) * PATCH, PLAIN_Y + PATCH / 2]) / SIZE


def mark_uv(name, x, y):
    """Texture coordinates on a mark: x to the right and y up, -1 to 1 from edge to edge"""
    k, r = MARKS.index(name), CELL / 2 - 2
    return np.stack([(k % 4 + 0.5) * CELL + np.asarray(x, float) * r, CELLS_Y + (k // 4 + 0.5) * CELL + np.asarray(y, float) * r], -1) / SIZE


def dye(part, colour, first=0):
    """Gives the pieces of this sheet that have no place on it yet, from piece `first` on, a plain colour"""
    for i, m in enumerate(part.pieces()):
        if i >= first and m == SHEET and i not in part.U:
            part.U[i] = np.tile(plain(colour), (len(part.V[i]), 1))
    return part


def dyed(part, colour, make):
    """What `make(q)` builds on an empty part q in this sheet's material, in a plain colour"""
    q = Part("tmp")
    make(q)
    return part.merge(dye(q, colour))


def laid(part, name, form, fam, at, size, up, lift=0.0008, n=6):
    """A mark laid on the body at a point of it, `size` across, readable from outside with its top towards `up`"""
    at = land(form, fam, fam.flat(np.asarray(at, float)[None]))[0]
    m = form.normal(at[None])[0]
    u = unit(np.asarray(up, float) - m * (np.asarray(up, float) @ m))
    r = np.cross(u, m)
    k = np.linspace(-1, 1, n)
    X, Y = np.meshgrid(k, k, indexing="ij")
    P = land(form, fam, fam.flat((at + (X[..., None] * r + Y[..., None] * u) * size / 2).reshape(-1, 3)))
    N = form.normal(P)
    part.U[len(part.V)] = mark_uv(name, X, Y).reshape(-1, 2)
    return grid(part, (P + N * lift).reshape(n, n, 3), SHEET, N=N.reshape(n, n, 3))


# ---------------------------------------------------------------------------------------------------------------------
# The strips
# ---------------------------------------------------------------------------------------------------------------------
def dots(h):
    """The black print's edge on a pane: rows of dots that shrink away from it. Returns how solid each texel is"""
    u, v = np.meshgrid(np.arange(SIZE) + 0.5, np.arange(h) + 0.5)
    solid = np.zeros((h, SIZE))
    for k, r in enumerate((7.2, 6.2, 5.2, 4.1, 3.0)):
        y = 5.0 + 11.6 * k
        x = (u + 8.0 * (k % 2)) % 16 - 8
        solid = np.maximum(solid, np.clip(r - np.hypot(x, v - y) + 0.5, 0, 1))
    return solid


def heat(h):
    """Titanium that has been hot, from the pipe's end (0) inwards: straw, then violet and blue, then grey"""
    rng = np.random.default_rng(6)
    u, v = np.meshgrid(np.arange(SIZE) / SIZE, np.arange(h) / h)
    wave = sum(a * np.sin(2 * math.pi * (k * u + p)) for a, k, p in ((0.045, 3, 0.1), (0.030, 7, 0.6), (0.018, 13, 0.3)))
    t = np.clip(v + wave, 0, 1)
    keys = [0.0, 0.10, 0.22, 0.34, 0.46, 0.62, 1.0]
    tones = np.array([(0.33, 0.29, 0.25), (0.42, 0.31, 0.18), (0.40, 0.22, 0.16), (0.25, 0.15, 0.26), (0.13, 0.17, 0.33), (0.30, 0.30, 0.31), (0.36, 0.33, 0.30)])
    c = np.stack([np.interp(t, keys, tones[:, i]) for i in range(3)], -1)
    return c * (0.93 + 0.14 * rng.random((h, SIZE, 1)))


def strips(s, clear):
    for name, (h, mm) in STRIPS.items():
        k = slice(_foot[name], _foot[name] + h)
        u, v = np.meshgrid(np.arange(SIZE) + 0.0, np.arange(h) + 0.0)
        if name == "dots":
            s.col[k], s.rough[k], s.metal[k], clear[k] = ink(PLAIN["gloss"][0]), 0.05, 0, dots(h)
        elif name == "heat":
            s.col[k], s.rough[k], s.metal[k] = heat(h), 0.34, 1
        elif name == "foil":                                    # pressed foil: a dimple every 8 mm, in rows
            x, y = (u + 8 * (np.floor(v / 16) % 2)) % 16 - 8, v % 16 - 8
            d = np.clip(1 - np.hypot(x, y) / 7, 0, 1)
            s.col[k], s.rough[k], s.metal[k], s.high[k] = (0.50 * (0.65 + 0.45 * d))[..., None] * np.array([1.0, 0.97, 0.92]), 0.30, 1, 3.2 * d ** 0.7
        else:                                                   # fluting: a rib every 4 mm, square to the strip
            w = np.abs((u % 8) / 4 - 1)
            s.col[k], s.rough[k], s.metal[k], s.high[k] = (0.055 + 0.20 * w ** 2)[..., None] * np.ones(3), 0.24, 1, 3.0 * np.sqrt(w)


# ---------------------------------------------------------------------------------------------------------------------
# The marks
# ---------------------------------------------------------------------------------------------------------------------
def marks(s, clear):
    white, red, blue, dark = (PLAIN[k][0] for k in ("white", "red", "blue", "dark"))
    r, one, print_ = CELL / 2 - 2, (1.0, 1.0, 1.0), dict(rough=0.45, metal=0)
    for k, name in enumerate(MARKS):
        c, o = np.array([(k % 4 + 0.5) * CELL, CELLS_Y + (k // 4 + 0.5) * CELL]), np.full(2, CELL / 2)
        cut = Sheet((CELL, CELL), 1.0, colour=(0, 0, 0))        # the mark's outline, white on black
        deep = dict(rough=0.55, metal=0.6)                      # (part metal, so that the sky's reflection takes the colour on instead of washing it out)
        if name == "fire":                                      # the extinguisher: a red E in a white circle with a red edge
            s.box(c, (CELL, CELL), red, **deep)
            s.ring(c, 0, 0.80 * r, white, **print_)
            s.text("E", 1.04 * r, c, red, stroke=0.27, **deep)
            cut.ring(o, 0, r, one)
        elif name == "battery":                                 # the main switch: a red spark in a blue triangle with a white edge
            tri = lambda at, q: [at + q * r * np.array(p) + [0, -0.24 * r] for p in ((-1.0, -0.62), (1.0, -0.62), (0.0, 1.11))]
            s.box(c, (CELL, CELL), white, **print_)
            s.area(tri(c, 0.90), blue, **deep)
            for colour, e in ((white, 1.0), (red, 0.0)):
                for a in (((-0.02, 0.56), (-0.22, -0.16), (0.10, -0.06)), ((0.02, -0.72), (0.22, 0.00), (-0.10, -0.10))):
                    m = np.mean(a, 0)
                    s.area([c + r * (np.array(q) + e * (np.array(q) - m) * [0.36, 0.15]) for q in a], colour, **(deep if colour is red else print_))
            cut.area(tri(o, 1.0), one)
        elif name == "tow":                                     # an arrow that points down, red with a white edge
            s.box(c, (CELL, CELL), white, **print_)
            for sheet, at, e, colour in ((cut, o, 0, one), (s, c, 9, red)):
                sheet.box(at + [0, 0.44 * r - e], (0.60 * r - 2 * e, 1.08 * r), colour)
                sheet.area([at + p for p in ((-0.92 * r + 2.2 * e, 0.06 * r - e), (0, -0.98 * r + 1.5 * e), (0.92 * r - 2.2 * e, 0.06 * r - e))], colour)
        elif name == "flap":                                    # the sprung flap in the fuel coupling
            s.box(c, (CELL, CELL), dark, rough=0.36, metal=1.0, high=0)
            for q, m in ((0.94, 0.7), (0.78, 1.15)):
                s.ring(c, (q - 0.03) * r, q * r, np.array(dark) * m, high=2.0)
            s.text("FUEL", 0.34 * r, c + [0, 0.10 * r], white, rough=0.5, metal=0)
            s.line([c + [-0.34 * r, -0.30 * r], c + [0.34 * r, -0.30 * r]], 0.06 * r, red, rough=0.5, metal=0)
            cut.box(o, (CELL, CELL), one)
        elif name == "turn":                                    # a quarter-turn's head: a slot, and the ring it is let in by
            alloy = np.array(PLAIN["steel"][0])
            s.box(c, (CELL, CELL), alloy, rough=0.40, metal=1.0, high=0)
            s.ring(c, 0.74 * r, 0.80 * r, alloy * 0.10, rough=0.7, high=-5.0)
            s.ring(c, 0, 0.74 * r, alloy * 1.15, rough=0.34, high=0.0)
            for q, v in ((0.24, 0.55), (0.16, 0.04)):
                s.line([c - [0.50 * r, 0], c + [0.50 * r, 0]], q * r, alloy * v, rough=0.6, high=-5.0 * (1 - v))
            cut.box(o, (CELL, CELL), one)
        elif name == "open":                                    # over the word, a triangle that points at the door's handle
            s.box(c, (CELL, CELL), red, **print_)
            cut.area([o + r * np.array(p) for p in ((-0.34, 0.16), (0.34, 0.16), (0.0, 0.72))], one)
            cut.text("OPEN", 0.46 * r, o - [0, 0.30 * r], one, stroke=0.20)
        else:                                                   # just its letters
            s.box(c, (CELL, CELL), white, **print_)
            cut.text(name.upper(), 0.80 * r, o, one)
        j, i = int(c[1] - CELL / 2), int(c[0] - CELL / 2)
        clear[j:j + CELL, i:i + CELL] = cut.col[..., 0]


def cut_out(name, col, clear):
    """A colour picture with its clear parts, as a PNG: a JPEG can't have any"""
    img = bpy.data.images.new(name, SIZE, SIZE, alpha=True)
    img.colorspace_settings.name = "sRGB"
    px = np.ones((SIZE, SIZE, 4), np.float32)
    px[..., :3] = np.where(col < 0.0031308, col * 12.92, 1.055 * np.power(np.maximum(col, 1e-6), 1 / 2.4) - 0.055)
    px[..., 3] = clear
    img.pixels.foreach_set(px.ravel())
    img.file_format = "PNG"
    img.pack()
    return img


def pictures():
    """Colour with what is cut out, normals, and roughness with metal"""
    s, clear = Sheet((SIZE, SIZE), 1.0), np.ones((SIZE, SIZE), np.float32)
    strips(s, clear)
    for i, (c, r, m) in enumerate(PLAIN.values()):
        s.box(((i + 0.5) * PATCH, PLAIN_Y + PATCH / 2), (PATCH, PATCH), c, rough=r, metal=float(m))
    marks(s, clear)
    rough, metal = halve(s.rough), halve(s.metal)
    return (cut_out("lc_exterior_colour", s.col, clear), picture("lc_exterior_normal", A.heights_to_normals(halve(s.high), (2.0, 2.0)), False),
            picture("lc_exterior_rough", np.stack([np.ones_like(rough), rough, metal], -1), False))


# ---------------------------------------------------------------------------------------------------------------------
# The brake disc's face
# ---------------------------------------------------------------------------------------------------------------------
def disc_uv(share, angle):
    """Texture coordinates on the disc's picture: `share` of the way from the band's inner edge to its outer one, and the angle"""
    a, b = np.broadcast_arrays(np.asarray(angle, float), np.asarray(share, float))
    return np.stack([a / (2 * math.pi) * 2, 0.02 + 0.96 * b], -1)


def disc(w=512, h=256):
    """An iron face turned on a lathe and worked by the pads: fine rings, a bright band where they run, blue and straw where it
    has been hottest, darker at both edges. Half the way round, then again"""
    rng = np.random.default_rng(14)
    u, v = np.meshgrid((np.arange(w) + 0.5) / w, (np.arange(h) + 0.5) / h)
    ring = rng.standard_normal(h)
    ring = (ring + 0.6 * np.roll(ring, 1) + 0.6 * np.roll(ring, -1)) / 1.6
    slow = np.interp(np.arange(h), np.linspace(0, h, 18), rng.standard_normal(18))
    patch = sum(a * np.sin(2 * math.pi * (k * u + p)) for a, k, p in ((0.5, 2, 0.2), (0.35, 5, 0.7), (0.25, 9, 0.4)))
    iron = 0.40 * (1 + 0.055 * ring[:, None] + 0.06 * slow[:, None] + 0.035 * patch)
    keys = [0.0, 0.06, 0.20, 0.38, 0.55, 0.72, 0.88, 0.96, 1.0]
    tint = np.array([(0.55, 0.50, 0.46), (0.86, 0.80, 0.72), (1.02, 0.96, 0.86), (0.98, 0.98, 1.00), (0.80, 0.90, 1.12), (0.86, 0.90, 1.06), (1.04, 0.95, 0.80), (0.80, 0.70, 0.62), (0.50, 0.46, 0.44)])
    t = np.clip(v + 0.035 * patch, 0, 1)
    col = np.clip(iron[..., None] * np.stack([np.interp(t, keys, tint[:, i]) for i in range(3)], -1), 0.01, 0.9)
    rough = np.clip(0.30 + 0.05 * slow[:, None] + 0.05 * np.abs(2 * v - 1) ** 3 + 0.02 * patch, 0.2, 0.6)
    high = 0.0000045 * np.broadcast_to(ring[:, None], (h, w))
    ones = np.ones((h, w))
    return (picture("lc_exterior_disc_colour", col, True), picture("lc_exterior_disc_normal", A.heights_to_normals(high, (0.0006, 0.00024)), False),
            picture("lc_exterior_disc_rough", np.stack([ones, rough, ones], -1), False))
