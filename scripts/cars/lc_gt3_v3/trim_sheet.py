"""
The cabin's small stuff on one picture: strips that repeat along a part (webbing, hoses, looms, weld beads, seals, seams, and the
painted metal of the shell), flat colours and metals, and the faces of fasteners, plugs and grilles. A bolt is then a short turned stud with its face
printed on it, and a new kind of trim needs no new material.

Strips run right across the picture, so they repeat along their length; across they are used from edge to edge.
"""
import math

import numpy as np

import lettering as A
from prints import Sheet, ink
from wheel_print import halve, picture

SIZE, HIGH = 1024, 1280                         # columns and rows
TEAL, CAGE_GREY = (0.004, 0.115, 0.130), (0.235, 0.240, 0.245)
SHELL_GREY = (0.105, 0.107, 0.112)             # what the shell is painted: the cage's grey, a shade darker
# name: (texels across, millimetres a texel)
STRIPS = {"belt": (96, 0.5), "web": (64, 0.5), "red_web": (48, 0.5), "sleeve": (64, 0.6), "duct": (32, 0.5), "weld": (32, 0.25), "seal": (32, 0.5), "steel": (32, 0.4),
          "knurl": (48, 0.14), "seam": (48, 0.5), "grit": (64, 0.5), "hide": (128, 0.8), "caulk": (32, 0.4), "shell": (160, 2.0), "spots": (48, 0.5)}
# name: colour, roughness, metal
PLAIN = {"white": ((0.62, 0.62, 0.60), 0.45, 0), "red": ((0.40, 0.010, 0.008), 0.45, 0), "yellow": ((0.60, 0.33, 0.012), 0.45, 0), "green": ((0.03, 0.30, 0.06), 0.45, 0), "blue": ((0.02, 0.13, 0.42), 0.45, 0),
         "orange": ((0.62, 0.15, 0.012), 0.45, 0), "black": ((0.013, 0.013, 0.014), 0.50, 0), "grey": ((0.10, 0.10, 0.105), 0.50, 0), "gold": ((0.62, 0.42, 0.14), 0.35, 1), "alloy": ((0.56, 0.56, 0.57), 0.36, 1),
         "dark": ((0.050, 0.051, 0.055), 0.42, 1), "copper": ((0.50, 0.25, 0.14), 0.38, 1), "rubber": ((0.010, 0.010, 0.010), 0.88, 0), "teal": (TEAL, 0.55, 0), "foam": ((0.030, 0.030, 0.032), 0.96, 0), "cage": (CAGE_GREY, 0.42, 0)}
CELLS = ["socket", "socket_black", "quarter_turn", "rivet", "stud", "pins", "grille", "mesh", "pedal", "foam_end", "belt_stitch", "web_stitch", "gauge", "buckle", "cap", "dish"]
CELL, PATCH = 128, 64
_foot, _y = {}, 0
for _name, (_h, _mm) in STRIPS.items():
    _foot[_name] = _y
    _y += _h
PLAIN_Y = _y
CELLS_Y = PLAIN_Y + PATCH


def strip(name, along, across):
    """Texture coordinates `along` metres down a strip, `across` it from 0 to 1"""
    h, mm = STRIPS[name]
    a, b = np.broadcast_arrays(np.asarray(along, float), np.asarray(across, float))
    return np.stack([a * 1e3 / mm / SIZE, (_foot[name] + 1.5 + b * (h - 3)) / HIGH], -1)


def plain(name):
    return np.array([(list(PLAIN).index(name) + 0.5) * PATCH, PLAIN_Y + PATCH / 2]) / (SIZE, HIGH)


def cell(name, x, y):
    """Texture coordinates in a cell: x to the right and y up, -1 to 1 from edge to edge"""
    k = CELLS.index(name)
    r = CELL / 2 - 2
    return np.stack([(k % 8 + 0.5) * CELL + np.asarray(x, float) * r, CELLS_Y + (k // 8 + 0.5) * CELL + np.asarray(y, float) * r], -1) / (SIZE, HIGH)


# ---------------------------------------------------------------------------------------------------------------------
# The strips. Each returns colour, roughness, metal and height in millimetres over (u, v) in texels
# ---------------------------------------------------------------------------------------------------------------------
def webbing(u, v, h, colour, rng):
    """Woven tape: ribs along it, each a zigzag of crossing threads, and a firm edge"""
    rib = np.floor(v / 4).astype(int)
    lean = np.where(rib % 2, 1, -1)
    thread = np.abs(((u + lean * (v % 4)) / 4) % 2 - 1)
    arch = np.sin(math.pi * (v % 4 + 0.5) / 4.5)
    edge = np.minimum(v, h - 1 - v)
    tone = (0.55 + 0.30 * thread + 0.28 * arch) * (0.92 + 0.16 * rng.random(h)[v.astype(int)]) * np.where(edge < 4, 0.80, 1.0)
    return tone[..., None] * ink(colour), 0.86, 0, 0.16 * arch + 0.10 * thread + 0.14 * (edge < 4)


def braid(u, v, wide, colour, rough, metal, deep):
    """Two sets of strands crossing over and under"""
    a, b = (u + v) / wide, (u - v) / wide
    over = (np.floor(a) + np.floor(b)) % 2 < 1
    s = np.where(over, a % 1, b % 1)
    arch = np.sin(math.pi * s)
    run = np.sin(math.pi * np.where(over, b % 1, a % 1))
    tone = (0.45 + 0.55 * arch) * (0.75 + 0.35 * run)
    return tone[..., None] * ink(colour), rough, metal, deep * (arch * 0.6 + run * 0.4)


def cloud(rng, shape, long_, wide):
    """Soft noise that closes on itself, its spots about long_ by wide texels"""
    fy, fx = np.meshgrid(np.fft.fftfreq(shape[0]), np.fft.fftfreq(shape[1]), indexing="ij")
    a = np.fft.ifft2(np.fft.fft2(rng.standard_normal(shape)) * np.exp(-2 * (math.pi * fx * long_) ** 2 - 2 * (math.pi * fy * wide) ** 2)).real
    return a / a.std()


def scratches(rng, h, n, middle, spread, lengths, lean):
    """Fine scratches along a strip, most of them near the row `middle`"""
    out = np.zeros((h, SIZE))
    for a, b, long_, k in zip(rng.uniform(0, SIZE, n), rng.normal(middle, spread, n), rng.uniform(*lengths, n), rng.normal(0, lean, n)):
        i = np.arange(int(long_))
        out[np.clip(b + k * i, 0, h - 1).astype(int), (a + i).astype(int) % SIZE] = np.sin(math.pi * i / long_)
    return out


def painted(v, h, rng):
    """The shell's satin paint. Across the strip: from the middle of the floor (0) to its corner (0.3), and from there up the walls:
    dust and rubber lie in the corner, shoes have scuffed what is near it, and it's clean higher up. Only the driver's footwell uses the
    dirty rows (cabin_paint.grime); everywhere else it is sheet metal with smooth, even paint"""
    k = v / (h - 1)
    soft = cloud(rng, v.shape, 26, 9)
    dirt = np.clip(0.52 * np.exp(-((k - 0.30) / 0.040) ** 2) + 0.16 * np.exp(-((k - 0.30) / 0.10) ** 2), 0, 1) * np.clip(0.80 + 0.25 * soft, 0, 1.2)
    c = ink(SHELL_GREY) * (1 + 0.006 * soft)[..., None]
    c = c * (1 - 0.72 * dirt[..., None]) + np.array((0.040, 0.036, 0.031)) * 0.72 * dirt[..., None]
    scuff = scratches(rng, h, 90, 0.35 * h, 0.03 * h, (6, 22), 0.03) + scratches(rng, h, 60, 0.18 * h, 0.05 * h, (6, 22), 0.05)
    c = c * (1 - 0.13 * np.clip(scuff, 0, 1))[..., None]
    return c, 0.31 + 0.38 * dirt, 0, 0


def strips():
    rng = np.random.default_rng(3)
    col, rough, metal, high = np.zeros((PLAIN_Y, SIZE, 3)), np.zeros((PLAIN_Y, SIZE)), np.zeros((PLAIN_Y, SIZE)), np.zeros((PLAIN_Y, SIZE))
    for name, (h, mm) in STRIPS.items():
        u, v = np.meshgrid(np.arange(SIZE) + 0.0, np.arange(h) + 0.0)
        mid = np.abs(v - (h - 1) / 2) / (h / 2)
        if name in ("belt", "web", "red_web"):
            c, r, m, z = webbing(u, v, h, {"belt": np.array(TEAL) * 1.25, "web": (0.021, 0.021, 0.022), "red_web": (0.33, 0.010, 0.009)}[name], rng)
            if name == "red_web":                 # the door's strap is gripped from 5 to 20 cm along: grubby there
                c = c * (1 - 0.42 * np.exp(-((u * mm - 125) / 70) ** 4) * (0.7 + 0.3 * np.sin(u / 23) * np.sin(u / 9 + 2)))[..., None]
        elif name == "sleeve":
            c, r, m, z = braid(u, v, 8, (0.026, 0.026, 0.028), 0.72, 0, 0.35)
        elif name == "steel":
            c, r, m, z = braid(u, v, 4, (0.52, 0.52, 0.53), 0.42, 1, 0.20)
        elif name == "duct":
            wave = 0.5 + 0.5 * np.cos(2 * math.pi * u / 16)
            c = (0.010 + 0.014 * wave)[..., None] * np.ones(3)
            thread = np.exp(-(((u + 8) % 16 - 8) / 1.3) ** 2)[..., None]
            c, r, m, z = c * (1 - thread) + np.array((0.20, 0.17, 0.11)) * thread, 0.80, 0, 1.5 * wave ** 0.7
        elif name == "weld":
            phase = (u + 7 * mid ** 2) / 8
            scale = phase % 1
            body = np.sqrt(np.clip(1 - mid ** 2, 0, 1))
            c, r, m, z = (0.80 + 0.24 * scale * body + 0.10 * body)[..., None] * ink(CAGE_GREY) * 0.95, 0.42, 0, 0.9 * body + 0.32 * scale * body
        elif name == "seal":
            c, r, m, z = (0.0085 + 0.005 * np.exp(-((mid - 0.45) / 0.12) ** 2))[..., None] * np.ones(3), 0.82, 0, 0.5 * np.cos(math.pi * mid * 1.4)
        elif name == "knurl":
            a, b = np.abs(((u + v) / 8) % 1 - 0.5) * 2, np.abs(((u - v) / 8) % 1 - 0.5) * 2
            z = 0.42 * np.minimum(a, b)
            c, r, m = (0.7 + 0.5 * np.minimum(a, b))[..., None] * ink(PLAIN["dark"][0]), 0.40, 1
        elif name == "seam":
            x = v - (h - 1) / 2
            c = np.ones((h, SIZE, 1)) * np.array((0.0155, 0.0155, 0.0170)) * (0.85 + 0.3 * rng.random((h, SIZE, 1)))
            z = 0.9 * (1 - np.exp(-(x / 2.2) ** 2)) - 0.5 * np.exp(-((np.abs(x) - 7) / 2.6) ** 2)
            on = (np.abs(np.abs(x) - 7) < 1.3) & (u % 8 < 5.6)
            c[on] = ink(TEAL) * 1.8
            r, m, z = 0.92, 0, z + 0.45 * on
        elif name == "grit":
            g = rng.random((h, SIZE))
            g = 0.5 * g + 0.25 * np.roll(g, 1, 0) + 0.25 * np.roll(g, 1, 1)
            worn = np.clip((g - 0.62) * 6, 0, 1)
            c, r, m, z = (0.011 + 0.045 * worn)[..., None] * np.ones(3), 0.90, 0, 0.40 * np.clip((g - 0.45) * 3, 0, 1)
        elif name == "hide":
            # grained hide, rubbed smooth and pale along its middle, with scuffs where the driver slides in
            g = rng.random((h, SIZE))
            grain = sum(np.roll(np.roll(g, a, 0), b, 1) for a in (0, 1) for b in (0, 1)) / 4
            worn = np.exp(-((mid + 0.0) / 0.42) ** 2) * (0.45 + 0.25 * np.sin(2 * math.pi * u / SIZE * 3) * np.sin(2 * math.pi * u / SIZE * 7 + 1))
            scuff = scratches(rng, h, 90, h / 2, h / 7, (14, 70), 0.10)
            c = (0.0125 * (0.80 + 0.4 * grain) * (1 + 1.1 * worn) + 0.020 * scuff)[..., None] * np.array([1.0, 0.98, 0.96])
            r, m, z = 0.66 - 0.20 * worn, 0, 0.10 * grain * (1 - worn)
        elif name == "shell":
            c, r, m, z = painted(v, h, rng)
        elif name == "caulk":                     # sealant smoothed into a corner with a finger, and painted over
            c, r, m, z = ink(SHELL_GREY) * (0.90 + 0.025 * cloud(rng, v.shape, 9, 5))[..., None], 0.40, 0, 0.14 * cloud(rng, v.shape, 7, 4)
        elif name == "spots":                     # the edge of one sheet on another, held by a row of spot welds
            far = np.hypot((u % 80) - 40, v - (h - 1) / 2)
            c = ink(SHELL_GREY) * (1.02 - 0.20 * np.exp(-((far - 10) / 2.0) ** 2))[..., None]
            r, m, z = 0.33, 0, -1.1 * np.clip((11 - far) / 3, 0, 1)
        k = slice(_foot[name], _foot[name] + h)
        col[k], rough[k], metal[k], high[k] = c, r, m, z / mm
    return col, rough, metal, high


# ---------------------------------------------------------------------------------------------------------------------
# The faces
# ---------------------------------------------------------------------------------------------------------------------
def hexagon(at, r, turn=0.0):
    a = turn + np.arange(6) * math.pi / 3
    return np.stack([at[0] + r * np.cos(a), at[1] + r * np.sin(a)], 1)


def faces(s):
    """Every cell, painted on the sheet s in texels"""
    dark, alloy, black, white = (PLAIN[k][0] for k in ("dark", "alloy", "black", "white"))
    metal = dict(rough=0.36, metal=1.0)
    r = CELL / 2
    for k, name in enumerate(CELLS):
        c = np.array([(k % 8 + 0.5) * CELL, CELLS_Y + (k // 8 + 0.5) * CELL])
        disc = lambda rr, colour, at=(0, 0), **kw: s.ring(c + at, 0, rr, colour, **kw)
        if name.startswith("socket"):
            m = alloy if name == "socket" else dark
            s.box(c, (CELL, CELL), np.array(m) * 0.55, high=0.0, **metal)
            disc(0.80 * r, np.array(m) * 1.1, high=2.4, **metal)
            disc(0.70 * r, m, high=3.0, **metal)
            s.area(hexagon(c, 0.42 * r), (0.004, 0.004, 0.004), rough=0.8, metal=0.0, high=-3.0)
        elif name == "quarter_turn":
            s.box(c, (CELL, CELL), dark, high=0, **metal)
            s.ring(c, 0.70 * r, 0.76 * r, (0.006, 0.006, 0.006), rough=0.8, metal=0, high=-3.0)
            disc(0.70 * r, alloy, high=0.0, **metal)
            s.ring(c, 0.52 * r, 0.60 * r, np.array(alloy) * 0.8, high=-1.0, **metal)
            s.line([c - [0.46 * r, 0], c + [0.46 * r, 0]], 0.15 * r, (0.006, 0.006, 0.006), rough=0.8, metal=0, high=-3.0)
            disc(0.055 * r, PLAIN["red"][0], (0, 0.80 * r), rough=0.5, metal=0)
        elif name == "rivet":
            s.box(c, (CELL, CELL), np.array(alloy) * 0.7, high=0, **metal)
            for q, z in ((0.86, 1.4), (0.66, 2.4), (0.44, 2.9)):
                disc(q * r, np.array(alloy) * (0.7 + 0.1 * z), high=z, **metal)
            disc(0.16 * r, np.array(alloy) * 0.4, high=1.6, **metal)
        elif name == "stud":
            s.box(c, (CELL, CELL), np.array(alloy) * 0.85, high=0, **metal)
            s.ring(c, 0.44 * r, 0.52 * r, np.array(alloy) * 0.35, high=-1.6, **metal)
            disc(0.42 * r, np.array(alloy) * 0.75, high=2.0, **metal)
            disc(0.12 * r, np.array(alloy) * 0.35, high=1.0, **metal)
        elif name == "pins":
            s.box(c, (CELL, CELL), dark, high=0, **metal)
            s.ring(c, 0.80 * r, 0.90 * r, np.array(alloy) * 0.7, high=2, **metal)
            disc(0.78 * r, (0.020, 0.018, 0.016), rough=0.6, metal=0, high=-3)
            for q, n in ((0.0, 1), (0.28, 6), (0.56, 12)):
                for a in np.arange(n) * 2 * math.pi / n:
                    disc(0.075 * r, PLAIN["gold"][0], (q * r * math.cos(a), q * r * math.sin(a)), high=0, **metal)
        elif name == "grille":
            s.box(c, (CELL, CELL), (0.004, 0.004, 0.004), rough=0.9, metal=0, high=-3)
            for a in np.arange(7) * 2 * math.pi / 7:
                P = [c + r * q * np.array([math.cos(a + 0.9 * q), math.sin(a + 0.9 * q)]) for q in (0.30, 0.5, 0.7, 0.88)]
                s.line(P, 9, (0.022, 0.022, 0.024), rough=0.5, metal=0, high=-1.5)
            for q in np.arange(0.34, 1.0, 0.13):
                s.ring(c, q * r - 1.6, q * r + 1.6, np.array(alloy) * 0.8, high=1.5, **metal)
            for a in np.arange(3) * 2 * math.pi / 3 + 0.4:
                s.line([c, c + 0.97 * r * np.array([math.cos(a), math.sin(a)])], 4, np.array(alloy) * 0.8, high=2, **metal)
            disc(0.24 * r, black, rough=0.45, metal=0, high=2.5)
        elif name == "mesh":
            s.box(c, (CELL, CELL), dark, high=0, **metal)
            for i in range(16):
                for j in range(16):
                    disc(2.6, (0.003, 0.003, 0.003), (8 * i - 60 + 4 * (j % 2), 8 * j - 60), rough=0.9, metal=0, high=-2)
        elif name == "pedal":
            s.box(c, (CELL, CELL), dark, high=0, **metal)
            for i in range(5):
                for j in range(5):
                    q = (24 * (i - 2), 24 * (j - 2))
                    if (i + j) % 2:
                        disc(8.5, (0.003, 0.003, 0.003), q, rough=0.9, metal=0, high=-4)
                    else:
                        disc(8.0, np.array(alloy) * 0.75, q, high=2.5, **metal)          # worn bright by the shoe
                        disc(4.0, np.array(alloy), q, high=3.5, **metal)
        elif name == "foam_end":
            rng = np.random.default_rng(8)
            s.box(c, (CELL, CELL), black, rough=0.96, metal=0, high=0)
            disc(0.90 * r, (0.055, 0.055, 0.058), rough=0.98, metal=0, high=-1)
            for x, y, q in rng.uniform((-1, -1, 1.0), (1, 1, 2.6), (420, 3)):
                if math.hypot(x, y) < 0.86:
                    disc(q, (0.018, 0.018, 0.019), (x * r, y * r), high=-2.5)
            s.ring(c, 0.56 * r, 0.62 * r, (0.006, 0.006, 0.006), high=-4)
        elif name in ("belt_stitch", "web_stitch"):
            u, v = np.meshgrid(np.arange(CELL) + 0.0, np.arange(CELL) + 0.0)
            belt = name == "belt_stitch"
            col, rr, _m, z = webbing(u, v % 64, 64, np.array(TEAL) * 1.25 if belt else (0.021, 0.021, 0.022), np.random.default_rng(4))
            k0 = (slice(int(c[1] - r), int(c[1] + r)), slice(int(c[0] - r), int(c[0] + r)))
            s.col[k0], s.rough[k0], s.metal[k0], s.high[k0] = col, rr, 0, z
            thread = (0.30, 0.42, 0.42) if belt else np.array(TEAL) * 2.2
            q = 0.74 * r
            loop = [(-q, -q), (q, -q), (q, q), (-q, q), (-q, -q), (q, q), (q, -q), (-q, q)]
            for a, b in zip(loop[:-1], loop[1:]):
                a, b = np.array(a), np.array(b)
                n = max(2, int(np.linalg.norm(b - a) / 9))
                for i in range(n):
                    s.line([c + a + (b - a) * (i + 0.15) / n, c + a + (b - a) * (i + 0.80) / n], 3.2, thread, rough=0.7, high=1.2)
        elif name == "gauge":
            s.box(c, (CELL, CELL), np.array(alloy) * 0.8, high=0, **metal)
            disc(0.86 * r, white, rough=0.3, metal=0, high=-1.5)
            s.ring(c, 0.56 * r, 0.76 * r, "red", -2.2, -0.9, rough=0.3)
            s.ring(c, 0.56 * r, 0.76 * r, "green", -0.9, 0.9, rough=0.3)
            s.ring(c, 0.56 * r, 0.76 * r, "yellow", 0.9, 2.2, rough=0.3)
            s.line([c - [2, 10], c + [8, 0.62 * r]], 3.4, black, rough=0.4)
            disc(6, black)
        elif name == "buckle":
            s.box(c, (CELL, CELL), np.array(dark) * 0.8, high=-1.5, **metal)
            disc(0.88 * r, dark, high=0, **metal)
            disc(0.80 * r, black, rough=0.42, metal=0, high=0.8)
            s.ring(c, 0.74 * r, 0.78 * r, np.array(TEAL) * 2, rough=0.42)
            for a in np.arange(3) * 2 * math.pi / 3:
                s.line([c + 0.30 * r * np.array([math.sin(a), math.cos(a)]), c + 0.66 * r * np.array([math.sin(a), math.cos(a)])], 15, (0.03, 0.03, 0.032), rough=0.4, high=4.0)
            disc(0.30 * r, (0.03, 0.03, 0.032), rough=0.4, high=4.0)
            disc(0.17 * r, "red", rough=0.4, high=5.0)
        elif name == "cap":
            s.box(c, (CELL, CELL), np.array(alloy) * 0.6, high=-2, **metal)
            disc(0.90 * r, alloy, high=0, **metal)
            s.ring(c, 0.60 * r, 0.66 * r, np.array(alloy) * 0.6, high=-1.0, **metal)
            s.line([c - [0.5 * r, 0], c + [0.5 * r, 0]], 0.34 * r, np.array(alloy) * 0.75, high=-2.5, **metal)
            s.line([c - [0.42 * r, 0], c + [0.42 * r, 0]], 0.14 * r, np.array(alloy) * 1.05, high=1.5, **metal)
        else:
            s.box(c, (CELL, CELL), np.array(dark), high=0, **metal)
            for q in np.linspace(1.0, 0.2, 5):
                disc(q * r, np.array(dark) * (0.6 + 0.4 * q), high=-3 * (1 - q), **metal)


def pictures():
    """Colour, normals, and roughness with metal"""
    s = Sheet((SIZE, HIGH), 1.0)
    s.col[:PLAIN_Y], s.rough[:PLAIN_Y], s.metal[:PLAIN_Y], s.high[:PLAIN_Y] = strips()
    for i, (c, r, m) in enumerate(PLAIN.values()):
        s.box(((i + 0.5) * PATCH, PLAIN_Y + PATCH / 2), (PATCH, PATCH), c, rough=r, metal=float(m))
    faces(s)
    rough, metal = halve(s.rough), halve(s.metal)
    return (picture("lc_details_colour", s.col, True), picture("lc_details_normal", A.heights_to_normals(s.high * 0.55, (1.0, 1.0)), False),
            picture("lc_details_rough", np.stack([np.ones_like(rough), rough, metal], -1), False))
