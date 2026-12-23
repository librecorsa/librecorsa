"""
#3 LibreCorsa Factory: three directions to choose from. White, teal and near-black in all of them, each drawn from lines the body already
has. Only colours, shapes, the number and the name so far; the small marks come once one of them is chosen.

  1 Crest     three layers divided by the body's own two lines: teal over the crest, white flanks, near-black under the flank's crease
  2 Echo      a white car, and rings that spread from the oval in the nose and from the lamp in the tail, thinner the further they get
  3 Handover  white in front, near-black at the back; teal takes over from white, and black from teal, in bars that grow along the haunch
"""
import numpy as np

import paint_type as T
from paint_canvas import band, drawing, linear, soft

WHITE, TEAL, BLACK = "#f1f3f4", "#007f8c", "#14171c"
FLAKE = dict(metal=0.28, rough=0.30)          # the teal is a metallic paint; white and black are plain ones
PLAIN = dict(metal=0.0, rough=0.28)


def begin(c, colour=WHITE):
    c.lay(1.0, colour, coat=1.0, rough=0.30, metal=0.0)
    return np.stack([np.abs(c.x), c.y, c.z], 1)                      # the skin on one half, for lines drawn on the left


def number(tall, colour, face="petch-i", lean=0.0, text="3"):
    p = T.words(text, tall * 1e3, face, stretch=1.06, lean=lean, spread=0.02)
    return drawing([(p, colour)]).fine(0.001)


def name(tall, colour):
    return drawing([(T.librecorsa(tall * 1e3), colour)]).fine(0.001)


def crest(c, lines):
    q = begin(c)
    over, _s = lines["crest"](q)
    # over the crest: teal, set off by a black line that leaves the edge itself white, so its highlight stays the car's
    c.lay(soft(over - 0.026), TEAL, **FLAKE)
    c.lay(band(over, 0.010, 0.017), BLACK, **PLAIN)
    c.lay(1.0, TEAL, c.on("mirror"), **FLAKE)
    # under the crease: black, from the carbon behind the front wheel to the intake, and a teal line that runs along it
    under, _s = lines["crease"](q, 0.5)
    flank = c.on("door", "cheek")
    c.lay(soft(-under - 0.002) * flank, BLACK)
    c.lay(band(under, 0.010, 0.018) * c.on("door", "wing") * soft(c.y + 0.99, 0.10), TEAL, **FLAKE)
    c.flank(number(0.215, BLACK), 0.085, 0.668)
    c.flank(name(0.088, WHITE), 0.075, 0.372)
    c.above(number(0.30, WHITE), 0, -1.00)
    c.above(number(0.50, WHITE), 0, 0.62)
    c.above(name(0.066, WHITE), 0, 1.99, behind=True, only=("deck",))
    c.lay(1.0, BLACK, c.on("banner"), **PLAIN)
    c.above(name(0.060, WHITE), 0, -0.03, only=("banner",))


def rings(first, steps, wide, gap, grow, shrink):
    """Stripes one after the other: [(from, to)], each narrower than the last and further from it"""
    out, at = [], first
    for _ in range(steps):
        out.append((at, at + wide))
        at += wide + gap
        wide, gap = wide * shrink, gap * grow
    return out


def echo(c, lines):
    begin(c)
    dark, teal = linear(BLACK), linear(TEAL)
    for source, first in (("oval", 0.030), ("ring", 0.030)):
        d, _s = lines[source](c.P)
        d = np.abs(d)
        for i, (a, b) in enumerate(rings(first, 11, 0.092, 0.026, 1.20, 0.80)):
            k = np.clip((i - 0.5) / 3.0, 0, 1)
            c.lay(band(d, a, b) * (c.y < 0.1 if source == "oval" else c.y > 0.1), dark + (teal - dark) * k, metal=0.28 * k, rough=0.29)
    c.flank(number(0.330, BLACK), 0.075, 0.600)
    c.flank(name(0.080, BLACK), 0.075, 0.330)
    c.above(number(0.50, BLACK), 0, 0.62)
    c.above(number(0.26, BLACK), 0, -0.965)
    c.lay(1.0, BLACK, c.on("banner", "mirror"), **PLAIN)
    c.above(name(0.060, WHITE), 0, -0.03, only=("banner",))


def handover(c, lines):
    q = begin(c)
    # one dark line round the oval answers the dark tail
    d, _s = lines["oval"](c.P)
    c.lay(soft(0.013 - np.abs(d)) * c.on("nose"), BLACK, **PLAIN)
    # bars that lean like the door's front edge and meet over the car's middle in an arrow
    t = c.y - 0.40 * (c.z - 0.60) + 0.30 * (0.95 - q[:, 0])
    p = 0.105
    k = (t - 0.42) / p
    for i in range(7):
        w = (i + 0.8) / 7.2
        c.lay(band(k, i + 1 - w, i + 1 + 0.02, 0.0013 / p), TEAL, **FLAKE)
    c.lay(soft(t - 0.42 - 7 * p), TEAL, **FLAKE)
    k = (t - 0.42 - 5.5 * p) / p
    for i in range(6):
        w = (i + 0.8) / 6.2
        c.lay(band(k, i + 1 - w, i + 1 + 0.02, 0.0013 / p), BLACK, **PLAIN)
    c.lay(soft(t - 0.42 - 11.5 * p), BLACK, **PLAIN)
    c.lay(1.0, TEAL, c.on("mirror"), **FLAKE)
    c.flank(number(0.210, BLACK), -0.060, 0.668)
    c.flank(name(0.068, BLACK), -0.040, 0.385)
    c.above(number(0.30, BLACK), 0, -1.00)
    c.above(name(0.066, WHITE), 0, 1.99, behind=True, only=("deck",))
    c.lay(1.0, BLACK, c.on("banner"), **PLAIN)
    c.above(name(0.060, WHITE), 0, -0.03, only=("banner",))


DIRECTIONS = {"factory_1_crest": crest, "factory_2_echo": echo, "factory_3_handover": handover}
