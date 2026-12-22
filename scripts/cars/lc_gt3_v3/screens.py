"""
The still pages on the cabin's two live screens. The game redraws both while you drive (src/lib/render/steering-display.ts
and gt3-dash-display.ts); these are what shows until it does, and in the studio.
"""
import numpy as np

import lettering as A
from wheel_print import INKS, picture

WHITE, CYAN = (0.85, 0.87, 0.87), (0.02, 0.55, 0.62)


def page(name, size, boxes, words):
    """A black page `size` texels large. `boxes`: (x, y, w, h, colour), `words`: (text, x, y, height, colour, stroke), in texels
    from the lower left; words are centred"""
    w, h = size
    px = np.zeros((h, w, 3)) + 0.0025
    for x, y, a, b, colour in boxes:
        px[int(y):int(y + b), int(x):int(x + a)] = colour
    for text, x, y, tall, colour, stroke in words:
        lines, _wide = A.strokes(text, tall, stroke=stroke, gap=0.24)
        c = A.paint((h, w), (1, 1), lines, tall * stroke, (x - w / 2, y - h / 2))[..., None]
        px = px * (1 - c) + np.array(colour) * c
    return picture(name, px, True)


def tile(x, y, w, h, colour, label, value):
    """A coloured box with a name over a number"""
    ink = (0.01, 0.01, 0.01) if sum(colour) > 0.75 else WHITE
    return (x, y, w, h, colour), [(label, x + w / 2, y + 0.80 * h, 0.23 * h, ink, 0.18), (value, x + w / 2, y + 0.35 * h, 0.50 * h, ink, 0.17)]


def lay(tiles):
    boxes, words = [], []
    for t in tiles:
        b, w = tile(*t)
        boxes.append(b)
        words += w
    return boxes, words


def wheel():
    boxes, words = lay([(8, 8, 118, 78, INKS["blue"], "TC", "4"), (134, 8, 118, 78, INKS["yellow"], "ABS", "4"),
                        (260, 8, 118, 78, INKS["red"], "MAP", "1"), (386, 8, 118, 78, INKS["green"], "BB", "56")])
    boxes += [(8, 96, 496, 2, (0.12, 0.12, 0.12)), (176, 104, 2, 186, (0.12, 0.12, 0.12)), (334, 104, 2, 186, (0.12, 0.12, 0.12))]
    words += [("N", 256, 196, 140, INKS["yellow"], 0.17), ("0", 92, 214, 72, WHITE, 0.15), ("KM/H", 92, 144, 22, CYAN, 0.17), ("P1", 420, 240, 50, WHITE, 0.16), ("LAP 1", 420, 160, 34, CYAN, 0.17)]
    return page("lc_wheel_page", (512, 298), boxes, words)


def dash():
    boxes, words = lay([(10, 10, 150, 108, INKS["blue"], "TC", "4"), (170, 10, 150, 108, INKS["yellow"], "ABS", "4"),
                        (330, 10, 150, 108, INKS["red"], "MAP", "1"), (490, 10, 140, 108, INKS["green"], "BB", "56")])
    boxes += [(10, 130, 620, 3, (0.12, 0.12, 0.12)), (10, 436, 620, 34, (0.05, 0.05, 0.05)), (10, 436, 90, 34, INKS["green"])]
    words += [("N", 300, 285, 190, INKS["yellow"], 0.16), ("0", 104, 330, 96, WHITE, 0.15), ("KM/H", 104, 240, 28, CYAN, 0.17), ("OIL 92", 526, 360, 36, WHITE, 0.16), ("H2O 84", 530, 290, 36, WHITE, 0.16),
              ("FUEL 60", 530, 220, 36, CYAN, 0.16), ("0", 26, 412, 18, WHITE, 0.17), ("4", 330, 412, 18, WHITE, 0.17), ("8", 616, 412, 18, WHITE, 0.17)]
    return page("lc_dash_page", (640, 480), boxes, words)
