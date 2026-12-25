"""
#3 LibreCorsa Handover, the works car, in the site's own colours: chalk, volt, void and carbon. A white car is handed over to a black one through lines that
lean like the door's front edge. They start thin and dark on the white and get wider towards the back; volt fills the gaps between them, never next to white,
until only one volt line is left, which runs back along the crest and round the tail. Over the roof the first gap opens into a volt arrow that carries the
start number.

LibreCorsa's wordmark and emblem are the real files' (public/branding). On white the wordmark is one colour; on black its second half is volt.
"""
import math
import os
import re

import numpy as np
import skia

import paint_type as T
from paint_canvas import Art, band, drawing, soft

WHITE, VOLT, VOID, CARBON = "#f1f3f4", "#ccff00", "#08090d", "#1a1d25"      # (carbon a little lighter than the site's: matte, in the sun, it would else be as black as the gloss)
STEEL, ASH = "#5d6675", "#8e96aa"                                          # the small print on white, and on black
GLOSS, MATTE = dict(coat=1.0, rough=0.26, metal=0.0), dict(coat=0.0, rough=0.46, metal=0.0)
NUMBER = "3"
DRIVERS = ("ARKENDAL", "SOVERIN", "HASKEVOR")
LEAN = 0.40                                                                # how far a line runs back for each metre up

# the lines from the front to the back: how wide on the flank (m), the colour, and where their front edge crosses the roof's middle (y). The ones ahead of the
# volt draw together there, into an arrow whose field has room for the start number
FIRST, SIDE, ROOF = 0.580, 0.95, 1.23                                      # where the first one lies on the flank, half the car's width there, the roof's height
LINES = [(0.006, VOID, 0.062), (0.088, WHITE, 0.068), (0.014, VOID, 0.100), (0.078, WHITE, 0.114), (0.030, VOID, 0.142), (0.074, VOLT, 0.172),
         (0.052, VOID, 1.065), (0.050, VOLT, 1.117), (0.080, VOID, 1.167), (0.029, VOLT, 1.247), (0.112, VOID, 1.276)]


# ---------------------------------------------------------------------------------------------------------------------
# LibreCorsa's own marks, from their files
# ---------------------------------------------------------------------------------------------------------------------
def branding(name):
    with open(os.path.join(T.ROOT, "public/branding", name), "rb") as f:
        return f.read()


def wordmark(tall):
    """The wordmark's two halves, its letters `tall` mm high: [(LIBRE, 0), (CORSA, 1)]"""
    text = branding("librecorsa-logo-mono.svg").decode()
    halves = [T.svg(d) for d in re.findall(r'<path[^>]*? d="([^"]+)"', text[text.index("</mask>"):])[1:3]]
    b = T.joined(*halves).computeTightBounds()
    k = tall / b.height()
    for p in halves:
        p.transform(skia.Matrix.MakeAll(k, 0, -k * b.centerX(), 0, -k, k * b.centerY(), 0, 0, 1))
    return [(p, i) for i, p in enumerate(halves)]


def emblem(tall):
    """The badge from the logo's file, `tall` mm high"""
    file = skia.SVGDOM.MakeFromStream(skia.MemoryStream.MakeCopy(branding("librecorsa-logo-on-light.svg")))
    file.setContainerSize(skia.Size(895, 128))
    k = tall / 118

    def draw(c):
        c.scale(k, -k)
        c.translate(-64, -64)
        c.clipRect(skia.Rect.MakeLTRB(4, 4, 124, 124))
        file.render(c)
    return Art(1.04 * tall / 1e3, 1.04 * tall / 1e3, draw, 0.00025).fine(0.001)


# ---------------------------------------------------------------------------------------------------------------------
# The team's partners
# ---------------------------------------------------------------------------------------------------------------------
def vexholt(t):
    """Dampers: a spring between its two seats"""
    path = skia.Path()
    T.ink("#000000", 0.15 * t).getFillPath(T.polygon([(-0.34 * t, -0.26 * t), (0.34 * t, -0.09 * t), (-0.34 * t, 0.09 * t), (0.34 * t, 0.26 * t)], close=False), path)
    seats = T.joined(T.rounded(0, 0.49 * t, 0.86 * t, 0.15 * t, 0), T.rounded(0, -0.49 * t, 0.86 * t, 0.15 * t, 0))
    return T.beside([(path, 1), (seats, 0)], T.words("VEXHOLT", 0.94 * t, "bold", stretch=1.02, spread=0.05), 0.26 * t)


def cindral(t):
    """Carbon parts: four tiles of cloth, two of them dark"""
    r = 0.30 * t
    tile = lambda x, y: T.polygon([(x, y + r), (x + r, y), (x, y - r), (x - r, y)])
    return T.beside([(tile(0, 0.33 * t), 0), (tile(0.33 * t, 0), 1), (tile(0, -0.33 * t), 0), (tile(-0.33 * t, 0), 1)], T.words("cindral", 1.06 * t, "black", spread=-0.015), 0.26 * t)


def quillastra(t):
    """Timing: a dial with its hand past the hour"""
    a = skia.Path()
    T.ink("#000000", 0.15 * t).getFillPath(arc(0.52 * t, 60, 330), a)
    return T.beside([(a, 0), (T.polygon([(-0.07 * t, -0.05 * t), (0.40 * t, 0.56 * t), (0.53 * t, 0.46 * t), (0.05 * t, -0.13 * t)]), 1)], T.words("QUILLASTRA", 0.80 * t, "wide-6", stretch=0.92, spread=0.03), 0.30 * t)


def arc(r, start, sweep):
    p = skia.Path()
    p.addArc(skia.Rect.MakeLTRB(-r, -r, r, r), start, sweep)
    return p


# ---------------------------------------------------------------------------------------------------------------------
# Numbers, plates and small print
# ---------------------------------------------------------------------------------------------------------------------
def three(tall):
    """The team's own 3: one bar of even width that leans like the wordmark, with the emblem's cut corners"""
    s, w = 0.232, 0.90
    p = [(0, 1), (w - 0.13, 1), (w, 0.87), (w, 0.595), (w - 0.095, 0.5), (w, 0.405), (w, 0.13), (w - 0.13, 0), (0, 0), (0, s), (w - s, s), (w - s, 0.384), (0.27, 0.384), (0.27, 0.616), (w - s, 0.616), (w - s, 1 - s), (0, 1 - s)]
    return T.polygon([((x - w / 2 + math.tan(math.radians(12)) * (y - 0.5)) * tall, (y - 0.5) * tall) for x, y in p])


def figure(tall):
    return three(tall) if NUMBER == "3" else T.words(NUMBER, tall, "petch-i")


def number(tall, colour):
    return drawing([(figure(tall), colour)]).fine(0.001)


def art(mark, colours, texel=0.0005):
    return drawing([(p, colours[min(k, len(colours) - 1)]) for p, k in mark], texel).fine(0.001)


def text(s, tall, colour, face="petch", **kw):
    return drawing([(T.words(s, tall, face, **kw), colour)], 0.00025 if tall < 24 else 0.0005).fine(0.001)


def plate(tall):
    """The door's panel, with the contents every car of the series has: class, series, number, drivers"""
    w, h = 1.56 * tall, 1.02 * tall
    items = [(T.rounded(0, 0, w, h, 0.05 * tall), VOID), (T.moved(figure(0.60 * tall), 0, 0.035 * tall), WHITE)]
    items += [(T.polygon([(-w / 2 + 0.05 * tall, h / 2), (-0.02 * tall, h / 2), (-0.07 * tall, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.125 * tall), (-w / 2, h / 2 - 0.05 * tall)]), VOLT)]
    line = h / 2 - 0.0635 * tall
    items += [(T.moved(T.words("GT3", 0.075 * tall, "wide"), -w / 2 + 0.16 * tall, line), VOID), (T.moved(T.words("PRO", 0.060 * tall, "wide"), -w / 2 + 0.49 * tall, line), VOID),
              (T.moved(T.words("LIBRECORSA GT", 0.047 * tall, "wide"), w / 2 - 0.35 * tall, line), WHITE)]
    items.append((T.rounded(0, -h / 2 + 0.143 * tall, w - 0.10 * tall, 0.006 * tall, 0), ASH))
    for x, d in zip((-0.51, 0.0, 0.51), DRIVERS):
        items.append((T.moved(T.words(d, 0.057 * tall, "petch", spread=0.04), x * tall, -h / 2 + 0.072 * tall), WHITE))
    return drawing(items, 0.00025).fine(0.001)


def note(lines, tall, colour, sign=None, spot=None):
    """Small print of a few lines, with an arrow (degrees, 0 is up) in the colour `spot` to its right"""
    items, w = [], 0
    for i, s in enumerate(lines):
        p = T.words(s, tall, "petch-6", spread=0.07, side=1)
        w = max(w, T.size(p)[0])
        items.append((T.moved(p, 0, (len(lines) / 2 - 0.5 - i) * 1.65 * tall), colour))
    if sign is not None:
        k = max(1.65 * tall * len(lines), 1.8 * tall)
        a = T.polygon([(x * k, y * k) for x, y in ((-0.17, -0.5), (0.17, -0.5), (0.17, 0.02), (0.42, 0.02), (0, 0.5), (-0.42, 0.02), (-0.17, 0.02))])
        a.transform(skia.Matrix.RotateDeg(sign))
        items.append((T.moved(a, w + 0.75 * k, 0), spot or colour))
        w += 1.3 * k
    return drawing([(T.moved(p, -w / 2), q) for p, q in items], 0.00025).fine(0.001)


# ---------------------------------------------------------------------------------------------------------------------
# The car
# ---------------------------------------------------------------------------------------------------------------------
def shapes(c, lines):
    q = np.stack([np.abs(c.x), c.y, c.z], 1)
    over, _s = lines["crest"](q)
    c.lay(1.0, WHITE, **GLOSS)
    # the lines: each is painted over all that lies behind its front edge
    t = c.y - LEAN * (c.z - 0.60)
    inside = SIDE - np.abs(c.x)
    a = FIRST
    for wide, colour, middle in LINES:
        ahead = (a + LEAN * (ROOF - 0.60) - middle) / SIDE                 # how much further ahead it lies for each metre towards the car's middle
        c.lay(soft(t + ahead * inside - a), colour, **GLOSS)
        a += wide
    # the last volt line goes up the haunch, turns at the crest and runs along it, wider and wider, until it is all of the tail's lip; behind it the quarter is matte
    k = np.clip((c.y - 1.45) / 0.70, 0, 1) ** 1.4
    back = np.minimum(t - a, -over - (0.020 - 0.013 * k))
    c.lay(soft(back), VOLT, **GLOSS)
    c.lay(soft(back - (0.014 + 0.030 * k)), CARBON, **MATTE)
    # the nose: a black frame round the oval, and in it a volt line
    oval, _s = lines["oval"](c.P)
    oval = np.abs(oval)
    c.lay(soft(0.036 - oval) * c.on("nose"), VOID, **GLOSS)
    c.lay(band(oval, 0.010, 0.020) * c.on("nose"), VOLT, **GLOSS)
    c.lay(1.0, VOID, c.on("banner"), **GLOSS)
    c.lay(1.0, VOLT, c.on("mirror"), **GLOSS)
    # the wing's end plates: white once more, and behind the slot the same change to black (volt plates were lost in front of the volt roof)
    c.lay(1.0, WHITE, c.on("plate"), **GLOSS)
    t = (c.y - LEAN * (c.z - 1.09)) * c.on("plate")
    c.lay(soft(t - 2.288), VOID, **GLOSS)
    c.lay(band(t, 2.297, 2.313), VOLT, **GLOSS)
    back_view(c)


def back_view(c):
    """What one sees from behind: the wing, handed over from white to black along its chord, with a volt edge, and the tail's face round the lamp"""
    c.lay(1.0, WHITE, c.on("wing_top"), **GLOSS)
    c.lay(soft(c.y - 2.168) * c.on("wing_top"), VOID, **GLOSS)             # (from here back the lip hides it from the chase camera, but for a thin line between the white and the volt)
    c.lay(1.0, VOID, c.on("wing_under"), **GLOSS)
    c.lay(1.0, VOLT, c.lip(), **GLOSS)
    # the flank's lines once more, in the same widths, from the name in the middle out to the lamp's ends, where all is volt
    face, out = c.on("tail"), np.abs(c.x) + LEAN * (c.z - 0.672)
    c.lay(1.0, VOID, face, **GLOSS)
    for a, b in ((0.411, 0.440), (0.520, 0.570), (0.622, 9.0)):
        c.lay(band(out, a, b) * face, VOLT, **GLOSS)


def column(c, marks, y, z, step, colours, only, lean=0.0):
    """Marks one under the other, their rear ends in line: `lean`, how far that line runs back for each metre up"""
    for i, m in enumerate(marks):
        at = z - i * step
        c.flank(art(m, colours), y + lean * (at - z) - T.extent(m)[0] / 2e3, at, only=only, coat=1.0, rough=0.30, metal=0.0)


def marks(c):
    vinyl = dict(coat=1.0, rough=0.30, metal=0.0)
    flank = lambda a, y, z, **kw: c.flank(a, y, z, **{**vinyl, **kw})
    above = lambda a, x, y, **kw: c.above(a, x, y, **{**vinyl, **kw})
    dark, light = (VOID, VOID), (WHITE, VOLT)
    # numbers and plates
    flank(plate(226), 0.050, 0.663)
    above(number(280, VOID), 0, -0.99)
    c.on_roof(number(400, VOID), **vinyl)
    # LibreCorsa
    flank(art(wordmark(70), dark), 0.012, 0.358)
    flank(text("OPEN-SOURCE 500 HZ MOTORSPORT SIM", 12.5, STEEL, "mono", spread=0.20), 0.012, 0.296, only=("door",))
    above(emblem(98), 0, -1.985)
    above(art(wordmark(47), light), 0, -0.040, only=("banner",))
    above(number(52, VOLT), 0.420, -0.040, only=("banner",))
    above(text("LIBRECORSA GT", 15, WHITE, "wide"), -0.415, -0.045, only=("banner",))
    above(art(quillastra(34), light), 0, 1.95, behind=True, only=("deck",))        # (not the wordmark again: from the chase camera it stands on the wing just over this)
    flank(emblem(68), 2.168, 1.044, only=("plate",))
    flank(art(wordmark(16), dark), 2.136, 1.150, only=("plate",))
    behind = lambda a, x, z=None, **kw: c.behind(a, x, z, **{**vinyl, **kw})
    behind(art(wordmark(61), dark), 0, only=("wing_top",))
    behind(art(wordmark(118), light), 0, only=("wing_under",))
    behind(text("LIBRECORSA.ORG", 20, WHITE, "wide", spread=0.10), 0, 0.8175)
    for s in (1, -1):
        behind(number(16, VOID), 0.800 * s, only=("lip",))
    # the drivers, on the roof's edge
    flank(text("  ".join(DRIVERS), 17.5, VOID, "petch", spread=0.05), 0.318, 1.138, flat=False, only=("roof",), least=0.25)
    # tyres, at all four corners
    for s in (1, -1):
        c.ahead(art(T.tarvane(24), dark), 0.690 * s, 0.350, **vinyl)
    flank(art(T.tarvane(40), dark), -1.35, 0.752, only=("wing",))
    flank(art(T.tarvane(32), light), 2.045 - T.extent(T.tarvane(32))[0] / 2e3, 0.545, only=("quarter",))
    # the partners: dark on the white ahead of the door, white and volt on the black behind the wheel
    column(c, (T.mordane(32), vexholt(26), cindral(30)), -0.497, 0.712, 0.066, dark, ("wing",), LEAN)
    column(c, (T.brevorn(42), T.skorvek(27), T.koldbrik(29)), 2.045, 0.784, 0.066, light, ("quarter",))
    for s in (1, -1):
        above(art(quillastra(22), dark), 0.29 * s, -1.90, only=("bonnet",))
    # the small print (the signs for the marshals and the crew at the eyes, the switches and the handles belong to the car: hardware.py)
    flank(note(("MIN 1.35 BAR COLD   95 BAR AIR JACKS",), 8, ASH), 1.350, 0.790, only=("quarter",))
    flank(note(("LIFT HERE",), 8, STEEL), 0.300, 0.236, only=("door",))
    flank(drawing([(T.polygon([(-14, -12), (14, -12), (0, 13)]), VOID)], 0.00025).fine(0.001), 0.300, 0.258, only=("door",))
    above(note(("ROOF HATCH", "PUSH BOTH CATCHES"), 10, VOID, 0), 0.32, 0.830, behind=True, only=("roof", "hatch"))
    above(note(("RACE FUEL ONLY",), 10, WHITE), 0.79, 1.398, behind=True, only=("quarter",))
    for s in (1, -1):
        above(note(("PRESS TO RELEASE",), 7, STEEL), 0.44 * s, -1.975, only=("bonnet",))
        above(note(("NO STEP",), 10, STEEL), 0.84 * s, -0.98, only=("wing",))
    above(note(("LC-GT3  CHASSIS 001", "BUILT FOR LIBRECORSA GT"), 9, STEEL), 0.0, -0.80, only=("bonnet",))


def handover(c, lines):
    shapes(c, lines)
    marks(c)
