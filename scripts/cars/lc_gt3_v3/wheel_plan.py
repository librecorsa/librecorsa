"""
The steering wheel's plan: every outline and every control, in the wheel's own frame, so that the print (wheel_print.py) and
the metal (steering.py) can't disagree. x to the driver's left, z up its face, y towards the driver, in millimetres here.

The names are what the game calls the same things (src/i18n/messages/en/hud.json: BB, TC, ABS, MAP, TC CUT, TC SLIP), and
every control is something the car can do in the game: nothing is invented.
"""
import math

import numpy as np

SCREEN = dict(at=(0.0, 33.5), size=(94.6, 55.0))          # the live page is drawn 1.72 : 1
LEDS = dict(z=70.2, step=10.0, n=9, size=(7.4, 3.6))

# name: (x, z), the cap's colour, whether a raised collar guards it. The driver's left hand, then the right
BUTTONS = {
    "RADIO": ((104.5, 97.0), "white", False),
    "FLASH": ((83.0, 84.5), "blue", False),
    "LIGHT": ((69.5, 59.2), "yellow", False),
    "BB+": ((69.5, 34.8), "green", False),
    "BB-": ((69.5, 10.4), "green", False),
    "N": ((69.5, -14.0), "orange", True),
    "PIT": ((-104.5, 97.0), "red", True),
    "PAGE": ((-83.0, 84.5), "white", False),
    "WIPER": ((-69.5, 59.2), "blue", False),
    "SET+": ((-69.5, 34.8), "violet", False),
    "SET-": ((-69.5, 10.4), "violet", False),
    "R": ((-69.5, -14.0), "orange", True),
}
# name: (x, z), first and last number, the one it points at, the ring's colour
ROTARIES = {
    "TC": ((36.0, -21.5), 0, 12, 4, "blue"),
    "ABS": ((-36.0, -21.5), 0, 12, 4, "yellow"),
    "CUT": ((45.0, -63.5), 1, 12, 3, "blue"),
    "MAP": ((0.0, -53.0), 1, 5, 1, "red"),
    "SLIP": ((-45.0, -63.5), 0, 12, 5, "blue"),
}
SWEEP = 292.0            # degrees from a scale's first number to its last
BADGE = ("LC-GT3", (0.0, -13.5))

PLATE = [(54, 78, 8), (80, 100, 8), (103, 113, 7), (123.5, 104.5, 6), (131, 85.5, 2.5), (106.5, 73, 6), (93, 52, 14), (86, 22, 40), (85, -8, 40), (90, -40, 30), (100, -59, 5),
         (127, -71, 2.5), (120, -89, 6), (100, -99, 8), (62, -89.5, 20)]
POD = [(80.5, 96, 5), (102.5, 109, 6), (117.5, 102, 5), (124, 87, 3), (102, 76.5, 8), (89.5, 54, 14), (82.5, 22, 40), (81.5, -8, 40), (83, -32, 4), (57, -32, 4), (57, 68, 8)]
BEZEL = [(50.5, 75.5, 4), (54, 72, 4), (54, 6, 3), (49, 1.2, 3)]
HOUSING = [(50, 73, 10), (66, 58, 10), (72, 10, 30), (72, -40, 20), (62, -74, 14)]
GRIP = [(110.5, 95), (118.5, 80), (127.2, 59), (132.6, 34), (134.0, 8), (132.2, -20), (126.8, -43), (120.8, -56), (113.5, -66.5), (106.5, -81)]
SHIFT = [(60, 12, 2), (80, 6, 10), (106, -3, 6), (117, 6, 5), (118, 48, 7), (108, 63, 6), (86, 57, 10), (60, 50, 2)]
CLUTCH = [(60, -16, 2), (84, -11, 10), (108, -13, 6), (114, -24, 5), (110, -52, 6), (98, -60, 6), (80, -52, 10), (60, -46, 2)]


def whole(half):
    """A symmetric outline from its left half, listed from the top round to the foot"""
    return list(half) + [(-x, z, r) for x, z, r in reversed(half)]


def side(points, s):
    return [(s * x, z, *r) for x, z, *r in points]


def fillet(points, step=13.0):
    """A closed outline of straight edges with a true arc of radius r at each corner (x, z, r), as points in metres"""
    P = np.array([p[:2] for p in points], float)
    out = []
    for i, (_x, _z, r) in enumerate(points):
        c, a, b = P[i], P[i - 1] - P[i], P[(i + 1) % len(P)] - P[i]
        la, lb = np.linalg.norm(a), np.linalg.norm(b)
        a, b = a / la, b / lb
        half = 0.5 * math.acos(np.clip(a @ b, -1, 1))
        turn = math.pi - 2 * half
        cut = min(r / math.tan(half), 0.499 * la, 0.499 * lb) if turn > 1e-3 else 0.0
        if cut < 1e-6:
            out.append(c)
            continue
        r = cut * math.tan(half)
        m = c + (a + b) / np.linalg.norm(a + b) * r / math.sin(half)
        t0, t1 = c + a * cut - m, c + b * cut - m
        n = max(1, int(math.ceil(math.degrees(turn) / step)))
        a0 = math.atan2(t0[1], t0[0])
        d = (math.atan2(t1[1], t1[0]) - a0 + math.pi) % (2 * math.pi) - math.pi
        out += [m + r * np.array([math.cos(a0 + d * k / n), math.sin(a0 + d * k / n)]) for k in range(n + 1)]
    return np.array(out) * 1e-3


def dial_angle(name, number):
    """Which way a rotary's number lies from straight up, in radians clockwise as the driver sees it"""
    _at, first, last, _now, _colour = ROTARIES[name]
    return math.radians(SWEEP * ((number - first) / (last - first) - 0.5))
