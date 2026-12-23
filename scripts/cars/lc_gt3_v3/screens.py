"""
The still pages on the cabin's two live screens: what they show in the studio, on the cars nobody sits in, and until the game
draws its own. They're laid out like the live ones (src/lib/render/lc-gt3-displays.ts: same boxes, same colours, positions from the
top left), with the numbers of a car that stands in the pits. No number stands on both: the wheel has the driver's, the dash the car's
and the stint's.
"""
import numpy as np

import lettering as A
from wheel_plan import ROTARIES
from wheel_print import picture


def ink(code):
    """A colour written as the web does (#rrggbb), as light"""
    c = np.array([int(code[i:i + 2], 16) for i in (1, 3, 5)]) / 255
    return tuple(np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4))


PANEL, WHITE, NAME, DIM, DARK = ink("#10151b"), ink("#f3f6f8"), ink("#3fc6d0"), ink("#8793a0"), ink("#05070a")
DIALS = {"TC": (ink("#2c7be6"), WHITE), "ABS": (ink("#efb21a"), DARK), "MAP": (ink("#d5281e"), WHITE), "BB": (ink("#2fb457"), DARK)}
WARM = ink("#2ee06b")                           # a tyre in its window
CAPS = 0.72                                     # how much of a type size its capitals fill, as in the live pages' font


def page(name, size, boxes, words):
    """A black page `size` texels large. `boxes`: (x, y, w, h, colour), `words`: (text, x, y, type size, colour, side) with y at the
    letters' middle and x at their middle, their left end ("left") or their right end ("right")"""
    w, h = size
    px = np.zeros((h, w, 3)) + 0.0008
    for x, y, a, b, colour in boxes:
        px[int(h - y - b):int(h - y), int(x):int(x + a)] = colour
    for text, x, y, type_size, colour, side in words:
        lines, wide = A.strokes(text, CAPS * type_size, stroke=0.18, gap=0.20)
        x += {"middle": 0, "left": wide / 2, "right": -wide / 2}[side]
        c = A.paint((h, w), (1, 1), lines, CAPS * type_size * 0.18, (x - w / 2, h / 2 - y))[..., None]
        px = px * (1 - c) + np.array(colour) * c
    return picture(name, px, True)


def wheel():
    """The driver's numbers: revs along the top, gear, speed, how this lap compares and its time"""
    boxes = [(8, 8, 496, 24, PANEL), (8, 8, 74, 24, WHITE), (8, 42, 188, 248, PANEL), (206, 42, 298, 108, PANEL), (206, 160, 298, 68, PANEL), (206, 238, 298, 52, PANEL)]
    words = [("N", 102, 166, 226, WHITE, "middle"), ("0", 412, 98, 112, WHITE, "right"), ("KM/H", 420, 124, 28, NAME, "left"),
             ("--.--", 355, 194, 60, DIM, "middle"), ("0:00.0", 355, 264, 46, WHITE, "middle")]
    return page("lc_wheel_page", (512, 298), boxes, words)


def dash():
    """The car and the stint: fuel, each tyre with its brake on its inner side, the dials' settings, the lap and the last one"""
    boxes = [(10, 10, 305, 112, PANEL), (325, 10, 305, 112, PANEL), (10, 132, 398, 112, PANEL), (10, 254, 398, 112, PANEL), (10, 376, 152, 94, PANEL), (172, 376, 458, 94, PANEL)]
    words = [("FUEL", 22, 70, 38, NAME, "left"), ("60.0", 301, 66, 78, WHITE, "right"), ("LAPS", 337, 70, 38, NAME, "left"), ("--", 616, 66, 78, DIM, "right"),
             ("L", 20, 426, 44, NAME, "left"), ("1", 152, 424, 58, WHITE, "right"), ("LAST", 184, 426, 42, NAME, "left"), ("-:--.-", 616, 424, 62, DIM, "right")]
    for i, (tyre, brake) in enumerate((("84", "310"), ("84", "305"), ("86", "265"), ("86", "260"))):
        x, y = (286 if i % 2 else 10), 132 + 122 * (i // 2)
        boxes.append((x, y, 122, 112, WARM))
        words += [(tyre, x + 61, y + 56, 74, DARK, "middle"), (brake, x - 38 if i % 2 else x + 160, y + 56, 32, WHITE, "middle")]
    set_to = {"TC": str(ROTARIES["TC"][3]), "ABS": str(ROTARIES["ABS"][3]), "MAP": str(ROTARIES["MAP"][3]), "BB": "56.0"}
    for i, (name, (back, letters)) in enumerate(DIALS.items()):
        x, y = 418 + 111 * (i % 2), 132 + 122 * (i // 2)
        boxes += [(x, y, 101, 112, PANEL), (x, y, 101, 42, back)]
        words += [(name, x + 50, y + 22, 34, letters, "middle"), (set_to[name], x + 50, y + 78, 64 if len(set_to[name]) < 3 else 42, WHITE, "middle")]
    return page("lc_dash_page", (640, 480), boxes, words)
