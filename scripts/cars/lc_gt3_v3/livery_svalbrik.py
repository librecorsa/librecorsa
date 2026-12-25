"""
#17 Svalbrik Racing: in the far north the summer sun never sets, it only rises and sinks. A white band takes that path along the car: up over the
front wheel, down under the door, up over the rear wheel, and round nose and tail. The two wheel arches carry it. A yellow line, the sun
itself, runs over it and is widest where it stands highest. Everything else is cobalt.

Finish: gloss all over. Only the wing's underside and the partners' names on the white band are dull, so that no reflection hides them. All names are invented.
"""
import math

import numpy as np
import skia
from scipy.spatial import cKDTree

import paint_type as T
from livery_crest import GLOSS, SATIN, note, plate, wedge, wordmark
from livery_dornvek import art, text
from paint_canvas import band, drawing, soft

COBALT, NIGHT, WHITE, YELLOW, PALE = "#0044a2", "#06225c", "#f1f3f4", "#ffc91f", "#a9c1ec"
DRIVERS = ("VINDESKAR", "ORMHELLE", "BRATTMOOR")
LOW, HALF = 0.366, 0.098                          # the band's middle where it is lowest, and half its width


# ---------------------------------------------------------------------------------------------------------------------
# Marks
# ---------------------------------------------------------------------------------------------------------------------
def figure(tall, colour):
    return drawing([(T.words("17", tall, "petch-i", stretch=1.10, spread=0.02), colour)]).fine(0.001)


def svalbrik(tall, colour):
    """The team's name"""
    return drawing([(T.words("SVALBRIK", tall, "wide", stretch=1.06, lean=0.14, spread=0.02), colour)], 0.00025 if tall < 24 else 0.0005).fine(0.001)


def sun(tall, disc, sea):
    """The team's sign: the sun, half sunk behind its own path"""
    r, p = tall / 2, skia.Path()
    p.addCircle(0, 0, r)
    rise = lambda x: -0.06 * tall + 0.13 * tall * math.sin(x / r * math.pi)
    x = [float(v) for v in np.linspace(-1.1 * r, 1.1 * r, 60)]
    above = T.polygon([*[(v, rise(v) + 0.05 * tall) for v in x], (1.1 * r, 1.2 * r), (-1.1 * r, 1.2 * r)])
    below = T.polygon([*[(v, rise(v) - 0.05 * tall) for v in x], (1.1 * r, -1.2 * r), (-1.1 * r, -1.2 * r)])
    return drawing([(skia.Op(p, above, skia.PathOp.kIntersect_PathOp), disc), (skia.Op(p, below, skia.PathOp.kIntersect_PathOp), sea)], 0.00025).fine(0.001)


def skaldrin(t):
    """Clothing for the cold: a hood seen from ahead, and the name in heavy small letters"""
    r, hood, face = 0.62 * t, skia.Path(), skia.Path()
    hood.addPath(T.polygon([(-r, -0.62 * t), (-r, 0.02 * t), (0, 0.72 * t), (r, 0.02 * t), (r, -0.62 * t)]))
    face.addPath(T.polygon([(-0.54 * r, -0.62 * t), (-0.54 * r, -0.10 * t), (0, 0.24 * t), (0.54 * r, -0.10 * t), (0.54 * r, -0.62 * t)]))
    return T.beside([(skia.Op(hood, face, skia.PathOp.kDifference_PathOp), 1)], T.words("skaldrin", 1.02 * t, "black"), 0.32 * t)


def navrulen(t):
    """Instruments: a needle in its ring, and the name set wide"""
    ring, hole = skia.Path(), skia.Path()
    ring.addCircle(0, 0, 0.60 * t)
    hole.addCircle(0, 0, 0.47 * t)
    north, south = T.polygon([(0.24 * t, 0.36 * t), (-0.12 * t, 0.07 * t), (0.08 * t, -0.07 * t)]), T.polygon([(-0.24 * t, -0.36 * t), (0.12 * t, -0.07 * t), (-0.08 * t, 0.07 * t)])
    return T.beside([(skia.Op(ring, hole, skia.PathOp.kDifference_PathOp), 0), (north, 1), (south, 0)], T.words("NAVRULEN", 0.86 * t, "wide", spread=0.06), 0.34 * t)


# ---------------------------------------------------------------------------------------------------------------------
# The sun's path
# ---------------------------------------------------------------------------------------------------------------------
def path(y):
    """How high the band's middle lies along the car. Its two summits stand over the wheels, 1.35 m ahead of and behind the car's middle"""
    y = np.asarray(y, float)
    top = 0.820 + 0.019 * np.tanh(y / 0.5)
    u = np.abs(y - 0.055 * np.clip(1 - np.abs(y), 0, 1)) / 1.35
    u = np.where(u < 1, u ** 1.22, np.where(y < 0, 1 + 0.915 * (u - 1), u))           # (ahead of the wheel it sinks a little slower, to end on the lamps)
    return LOW + (top - LOW) * (1 - np.cos(np.pi * u)) / 2


def along(y):
    """The upward direction square to the path there, for marks that run along it"""
    s = float(path(y + 0.01) - path(y - 0.01)) / 0.02
    return (0.0, -s / math.hypot(1, s), 1 / math.hypot(1, s))


def off(c, lines):
    """How far over the path's middle each place lies (metres, below 0 under it). Past the crest the band runs on over the car's shoulder"""
    k = np.argsort(lines["crest"].line[:, 1])
    edge = np.interp(c.y, lines["crest"].line[k, 1], lines["crest"].line[k, 0])
    over, _s = lines["crest"](np.stack([np.abs(c.x), c.y, c.z], 1))
    z = c.z + np.where(over > 0, 0.8 * np.maximum(edge - np.abs(c.x), 0), 0)
    y = np.linspace(-2.6, 2.6, 4000)
    gap, _k = cKDTree(np.stack([y, path(y)], 1)).query(np.stack([c.y, z], 1), workers=2)
    return gap * np.sign(z - path(c.y))


def shapes(c, lines):
    c.lay(1.0, COBALT, **GLOSS)
    c.lay(1.0, COBALT, c.on("tail", "wing_top"), **GLOSS)
    c.lay(1.0, COBALT, c.on("wing_under"), **SATIN)
    d = off(c, lines)
    body = c.on("nose", "bonnet", "wing", "door", "cheek", "quarter", "deck")
    c.lay(band(d, -HALF, HALF) * body, WHITE, **GLOSS)
    high = np.clip((path(c.y) - LOW) / 0.45, 0, 1)
    c.lay(soft(d - HALF - 0.020) * soft(HALF + 0.034 + 0.022 * high - d) * body, YELLOW, **GLOSS)
    # round the tail the path runs on under the lamp
    x = np.clip(np.abs(c.x) / 0.83, 0, 1)
    e = 0.548 + 0.118 * x ** 2.4 - c.z
    c.lay(soft(e) * c.on("tail"), WHITE, **GLOSS)
    c.lay(band(e, -0.020 - 0.026 * x, -0.020) * (x > 0.62) * c.on("tail"), YELLOW, **GLOSS)
    # small: mirrors, end plates, the lip and the banner
    c.lay(1.0, YELLOW, c.on("mirror") | c.lip(), **GLOSS)
    c.lay(1.0, WHITE, c.on("banner"), **GLOSS)
    lean = c.z - 0.103 * (c.y - 2.18) - 1.045 - 0.030 * np.cos((c.y - 2.18) / 0.17 * math.pi / 2)
    c.lay(soft(-lean) * c.on("plate"), WHITE, **GLOSS)
    c.lay(band(lean, 0.010, 0.026) * c.on("plate"), YELLOW, **GLOSS)


def marks(c):
    vinyl = dict(coat=1.0, rough=0.30, metal=0.0)
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**vinyl, **kw})
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**vinyl, **kw})
    behind = lambda a, x, z=None, **kw: c.behind(a, x, z, **{**vinyl, **kw})
    dark, light, dull = (NIGHT, COBALT), (WHITE, YELLOW), dict(coat=0.0, rough=0.60)
    # numbers and plates
    flank(plate(226, "17", DRIVERS, NIGHT, WHITE, YELLOW, NIGHT, YELLOW, stretch=1.10), 0.050, 0.663)
    above(figure(250, WHITE), 0, -0.99)
    c.on_roof(figure(350, WHITE), **vinyl)
    # the team's name: in the band where it is lowest, on the banner and on the wing
    flank(svalbrik(77, COBALT), 0.075, LOW + 0.003)
    above(svalbrik(52, COBALT), 0, -0.040, only=("banner",))
    above(figure(50, COBALT), 0.430, -0.040, only=("banner",))
    above(text("LIBRECORSA GT", 16, COBALT, "wide"), -0.430, -0.045, only=("banner",))
    behind(svalbrik(62, WHITE), 0, only=("wing_top",))
    behind(svalbrik(116, WHITE), 0, only=("wing_under",), **SATIN)
    behind(text("SVALBRIK RACING", 13, NIGHT, "wide", spread=0.10), 0, only=("lip",))
    flank(svalbrik(18, COBALT), 2.185, 1.012, only=("plate",))
    behind(svalbrik(22, WHITE), 0, 0.8175)
    behind(text("LC-GT3", 15, COBALT, "wide", spread=0.16), 0, 0.529)
    behind(art(T.tarvane(20), dark), 0.700, 0.548)
    behind(art(skaldrin(18), dark), -0.705, 0.548)
    flank(text("  ".join(DRIVERS), 19, WHITE, "petch", spread=0.05), 0.355, 1.138, flat=False, only=("roof",), least=0.25)
    above(sun(96, YELLOW, WHITE), 0, -1.955, only=("bonnet",))
    above(art(T.sorvane(22), light), 0.285, -1.905, only=("bonnet",))
    above(art(T.brevorn(24), light), -0.285, -1.905, only=("bonnet",))
    # the partners: tyres and clothing over the wheels, the others run along the band ahead of the door and behind it
    flank(art(T.tarvane(36), dark), -1.300, 0.748, only=("wing",), **dull)
    flank(art(skaldrin(46), dark), 1.370, 0.856, only=("quarter",), **dull)
    for y, lift, m in ((-0.650, 0.042, navrulen(22)), (0.838, 0.026, T.solvrik(27)), (0.838, -0.030, T.keldrix(25)), (1.700, 0.0, T.koldbrik(27))):
        up = along(y)
        flank(art(m, dark), y + lift * up[1], float(path(y)) + lift * up[2], up=up, only=("wing", "quarter"), **dull)
    flank(art(T.tarvane(28), dark), 1.928, 0.664, only=("quarter",), **dull)
    above(art(T.mordane(38), light), 0, 1.800, behind=True, only=("deck",))
    for s in (1, -1):
        c.ahead(art(T.tarvane(24), light), 0.690 * s, 0.350, **vinyl)
    # the small print (the marshals' signs belong to the car: hardware.py; the red one under the door's handle needs a light ground)
    flank(drawing([(T.rounded(0, 0, 58, 40, 6), WHITE)]).fine(0.001), 0.506, 0.704, only=("door",))
    flank(note(("AIR JACKS 95 BAR", "TYRES MIN 1.35 BAR"), 8, PALE), 0.900, 0.300, only=("quarter",))
    flank(note(("LIFT HERE",), 8, PALE), 0.565, 0.300, only=("door",))
    flank(wedge(26, YELLOW), 0.565, 0.322, only=("door",))
    above(note(("ROOF HATCH", "PUSH BOTH CATCHES"), 11, WHITE, 0, YELLOW), 0.0, 0.205, only=("roof",))
    above(note(("RACE FUEL ONLY",), 10, WHITE), 0.790, 1.165, only=("quarter",))
    for s in (1, -1):
        above(note(("PRESS TO RELEASE",), 7, WHITE), 0.44 * s, -1.975, only=("bonnet",))
        above(note(("NO STEP",), 10, WHITE), 0.84 * s, -0.98, only=("wing",))
    above(note(("LC-GT3  CHASSIS 017", "BUILT FOR SVALBRIK RACING"), 9, WHITE), 0.0, -0.80, only=("bonnet",))


def svalbrik_racing(c, lines):
    shapes(c, lines)
    marks(c)

