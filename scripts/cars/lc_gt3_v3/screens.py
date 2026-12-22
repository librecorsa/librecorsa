"""
The still pages on the cabin's two live screens. The game redraws both while you drive (src/lib/render/steering-display.ts
and gt3-dash-display.ts); these are what shows until it does, and in the studio. No number stands on both: the wheel has what the
driver sets and needs at once, the dash the race and the engine.
"""
import numpy as np

import lettering as A
from wheel_plan import ROTARIES
from wheel_print import INKS, picture

WHITE, CYAN, LINE, BLACK = (0.85, 0.87, 0.87), (0.02, 0.55, 0.62), (0.085, 0.090, 0.095), (0.0025, 0.0025, 0.0025)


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
    """What the driver sets and needs at once: gear, speed, and the numbers of the five dials and the brakes' balance, in their colours"""
    now = {name: str(v[3]) for name, v in ROTARIES.items()}
    boxes, words = lay([(8, 8, 118, 78, INKS["blue"], "TC", now["TC"]), (134, 8, 118, 78, INKS["yellow"], "ABS", now["ABS"]), (260, 8, 118, 78, INKS["red"], "MAP", now["MAP"]),
                        (386, 8, 118, 78, INKS["green"], "BB", "56"), (386, 197, 118, 93, INKS["blue"], "CUT", now["CUT"]), (386, 96, 118, 93, INKS["blue"], "SLIP", now["SLIP"])])
    boxes += [(186, 100, 2, 186, LINE), (376, 100, 2, 186, LINE)]
    words += [("N", 281, 194, 158, INKS["yellow"], 0.17), ("0", 96, 216, 84, WHITE, 0.15), ("KM/H", 96, 134, 24, CYAN, 0.17)]
    return page("lc_wheel_page", (512, 298), boxes, words)


def cell(x, y, w, h, name, value, tall, colour=WHITE):
    """A framed field of the race page: its name small at the top, the number under it"""
    return [(x, y, w, h, LINE), (x + 2, y + 2, w - 4, h - 4, BLACK)], [(name, x + w / 2, y + h - 18, 18, CYAN, 0.18), (value, x + w / 2, y + (h - 26) / 2, tall, colour, 0.16)]


def dash():
    """The race and the engine: this lap and how it compares, the position, fuel and how far it goes, and what's warm and under pressure"""
    boxes, words = [], []
    for c in ((10, 262, 130, 104, "POSITION", "4", 62), (150, 262, 235, 104, "LAST", "1:48.31", 46), (395, 262, 235, 104, "BEST", "1:47.90", 46, INKS["violet"]),
              (10, 134, 180, 118, "FUEL L", "46.2", 58, INKS["yellow"]), (200, 134, 185, 118, "LAPS LEFT", "15", 58),
              (10, 10, 118, 114, "WATER", "84", 46), (138, 10, 118, 114, "OIL", "97", 46), (266, 10, 119, 114, "OIL BAR", "5.1", 46)):
        b, w = cell(*c)
        boxes += b
        words += w
    # this lap's time, and how far ahead of the best lap it is
    boxes += [(10, 376, 375, 94, (0.030, 0.033, 0.035)), (395, 376, 235, 94, INKS["green"])]
    words += [("LAP 7", 52, 452, 18, CYAN, 0.18), ("1:12.4", 197, 416, 60, WHITE, 0.15), ("DELTA", 512, 454, 18, BLACK, 0.18), ("-0.21", 512, 413, 48, BLACK, 0.16)]
    # the four tyres where they are on the car: pressure over temperature
    boxes += [(395, 10, 235, 242, LINE), (397, 12, 231, 238, BLACK)]
    words.append(("TYRES BAR", 512, 234, 18, CYAN, 0.18))
    for x, y, bar, warm in ((405, 120, "1.86", "88"), (517, 120, "1.85", "86"), (405, 20, "1.83", "91"), (517, 20, "1.82", "90")):
        boxes.append((x, y, 103, 94, (0.012, 0.150, 0.030)))
        words += [(bar, x + 51, y + 61, 34, WHITE, 0.17), (warm, x + 51, y + 22, 22, WHITE, 0.17)]
    return page("lc_dash_page", (640, 480), boxes, words)
