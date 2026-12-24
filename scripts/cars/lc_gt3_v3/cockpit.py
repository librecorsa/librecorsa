"""Where the driver sits, looks and steers: the numbers the whole cabin is laid out from, in the car's own frame (metres)."""
import math

import numpy as np

EYE = np.array([0.362, 0.390, 0.965])               # extras.cameras.cockpit: the game's cockpit view starts here
PITCH, VIEW = -4.0, 58.0                            # and looks this far down, with this much vertical view, in degrees
PIVOT = np.array([0.370, 0.030, 0.765])             # the steering wheel's centre
TILT = 15.0                                         # its column falls this far towards the nose
_c, _s = math.cos(math.radians(TILT)), math.sin(math.radians(TILT))
WHEEL = np.array([[1.0, 0, 0], [0, _c, -_s], [0, _s, _c]])      # the wheel's frame (x left, y to the driver, z up its face) in the car's

REV_RANGE, REV_BLINK_HZ = (6400, 7800), 5           # src/lib/sim/rev-range.ts
REV_COLOURS = {"green": "#22ff55", "yellow": "#ffd21f", "red": "#ff2b2b", "shift": "#2f7bff"}


def on_wheel(P):
    """Points in the wheel's frame, in the car's"""
    return np.asarray(P, float) @ WHEEL.T + PIVOT


def seen(P):
    """Where the driver sees points of the car, straight ahead: degrees to the right and degrees up (in a flat picture's
    sense: the tangent's angle), and metres ahead"""
    d = np.asarray(P, float) - EYE
    a = math.radians(PITCH)
    ahead = -d[..., 1] * math.cos(a) + d[..., 2] * math.sin(a)
    up = d[..., 1] * math.sin(a) + d[..., 2] * math.cos(a)
    return np.degrees(np.arctan2(-d[..., 0], ahead)), np.degrees(np.arctan2(up, ahead)), ahead


def rev_band(i, n):
    """The colour of light i of n: a third green, a third yellow, then red, and the last ones blue for the shift"""
    return "green" if i < n / 3 else "yellow" if i < 2 * n / 3 else "red" if i < 13 * n / 15 else "shift"


def rev_light(node, i, n):
    """A shift light's entry in the CAR node's `revLeds` table"""
    lin = [int(REV_COLOURS[rev_band(i, n)][k:k + 2], 16) / 255 for k in (1, 3, 5)]
    s, f = REV_RANGE
    return dict(node=node, rpm=int(round(s + (i + 0.5) / n * (f - s))), color=[round(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4, 4) for v in lin])


def extras(lights):
    """What the game reads off the CAR node about the cabin (glTF's axes: x left, y up, z ahead)"""
    g = lambda p: [round(float(p[0]), 5), round(float(p[2]), 5), round(float(-p[1]), 5)]
    return {"steer": {"pivot": g(PIVOT), "columnAxis": g(-WHEEL[:, 1])},
            "cameras": {"cockpit": {"pos": g(EYE), "pitchDeg": int(PITCH), "fov": int(VIEW)}},
            "revLeds": {"leds": lights, "blinkRpm": REV_RANGE[1], "blinkHz": REV_BLINK_HZ}}
