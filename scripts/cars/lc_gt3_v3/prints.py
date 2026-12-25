"""
A picture to paint a part's print on: flat colours, frames, rings, lines and my own lettering on a sheet measured in
millimetres, with the roughness, metal, height and glow that go with each. The sheets themselves are in cabin_print.py.
"""
import math

import numpy as np

import lettering as A
from wheel_print import INKS, halve, picture


def ink(c):
    return np.array(INKS[c] if isinstance(c, str) else c, float)


class Sheet:
    """`size`: columns and rows; `texel`: millimetres each. x runs right and y up from the lower left corner"""

    def __init__(self, size, texel, colour=(0.012, 0.012, 0.013), rough=0.5, metal=0.0):
        self.w, self.h = size
        self.t = texel
        self.col = np.tile(np.array(colour, np.float32), (self.h, self.w, 1))
        self.rough = np.full((self.h, self.w), rough, np.float32)
        self.metal = np.full((self.h, self.w), metal, np.float32)
        self.high = np.zeros((self.h, self.w), np.float32)
        self.glow = np.zeros((self.h, self.w, 3), np.float32)

    # -- where ------------------------------------------------------------------------------------------------------
    def window(self, x0, y0, x1, y1):
        """The texels between two corners, and their middles in millimetres"""
        i0, i1 = (int(np.clip(round(v / self.t), 0, self.w)) for v in (x0, x1))
        j0, j1 = (int(np.clip(round(v / self.t), 0, self.h)) for v in (y0, y1))
        x, y = np.meshgrid((np.arange(i0, i1) + 0.5) * self.t, (np.arange(j0, j1) + 0.5) * self.t)
        return (slice(j0, j1), slice(i0, i1)), x, y

    def far_box(self, at, size, r=0.0):
        """How far outside a rounded rectangle each texel near it lies (negative inside)"""
        (cx, cy), (w, h) = at, size
        m = 3 * self.t
        where, x, y = self.window(cx - w / 2 - m, cy - h / 2 - m, cx + w / 2 + m, cy + h / 2 + m)
        a, b = np.abs(x - cx) - w / 2 + r, np.abs(y - cy) - h / 2 + r
        return where, np.hypot(np.maximum(a, 0), np.maximum(b, 0)) + np.minimum(np.maximum(a, b), 0) - r

    # -- paint ------------------------------------------------------------------------------------------------------
    def put(self, where, cover, colour, rough=None, metal=None, high=None, glow=None):
        c = cover[..., None]
        self.col[where] = self.col[where] * (1 - c) + ink(colour) * c
        for name, v in (("rough", rough), ("metal", metal), ("high", high)):
            if v is not None:
                a = getattr(self, name)
                a[where] = a[where] * (1 - cover) + v * cover
        if glow:
            self.glow[where] = self.glow[where] * (1 - c) + ink(colour) * c * glow
        return self

    def soft(self, far):
        return np.clip(0.5 - far / self.t, 0, 1)

    def box(self, at, size, colour, r=0.0, **kw):
        where, far = self.far_box(at, size, r)
        return self.put(where, self.soft(far), colour, **kw)

    def frame(self, at, size, wide, colour, r=0.0, gap=None, **kw):
        """A line round a rectangle, `wide` thick inside its edge. `gap`: (from, to) along the top edge that stays clear"""
        where, far = self.far_box(at, size, r)
        c = self.soft(np.maximum(far, -far - wide))
        if gap:
            _w, x, y = self.window(at[0] - size[0] / 2 - 3 * self.t, at[1] - size[1] / 2 - 3 * self.t, at[0] + size[0] / 2 + 3 * self.t, at[1] + size[1] / 2 + 3 * self.t)
            c = c * ~((x > gap[0]) & (x < gap[1]) & (y > at[1]))
        return self.put(where, c, colour, **kw)

    def ring(self, at, r0, r1, colour, a0=-math.pi, a1=math.pi, **kw):
        """A ring, or the part of it from angle a0 to a1 (clockwise from up)"""
        where, x, y = self.window(at[0] - r1 - 1, at[1] - r1 - 1, at[0] + r1 + 1, at[1] + r1 + 1)
        x, y = x - at[0], y - at[1]
        r = np.hypot(x, y)
        c = np.clip(np.minimum(r - r0, r1 - r) / self.t + 0.5, 0, 1) if r0 > 0 else np.clip((r1 - r) / self.t + 0.5, 0, 1)
        if a1 - a0 < 2 * math.pi - 1e-6:
            a = np.arctan2(x, y)
            c = c * np.clip(np.minimum(a - a0, a1 - a) * r / self.t + 0.5, 0, 1)
        return self.put(where, c, colour, **kw)

    def line(self, points, wide, colour, **kw):
        P = np.array(points, float)
        (x0, y0), (x1, y1) = P.min(0) - wide - 1, P.max(0) + wide + 1
        where, x, y = self.window(x0, y0, x1, y1)
        far = np.full(x.shape, 1e9)
        for a, b in zip(P[:-1], P[1:]):
            d = b - a
            t = np.clip(((x - a[0]) * d[0] + (y - a[1]) * d[1]) / (d @ d), 0, 1)
            far = np.minimum(far, np.hypot(x - a[0] - t * d[0], y - a[1] - t * d[1]))
        return self.put(where, self.soft(far - wide / 2), colour, **kw)

    def area(self, points, colour, **kw):
        """A filled convex shape, its corners anticlockwise"""
        P = np.array(points, float)
        (x0, y0), (x1, y1) = P.min(0) - 1, P.max(0) + 1
        where, x, y = self.window(x0, y0, x1, y1)
        far = np.full(x.shape, -1e9)
        for a, b in zip(P, np.roll(P, -1, 0)):
            d = (b - a) / np.linalg.norm(b - a)
            far = np.maximum(far, (x - a[0]) * d[1] - (y - a[1]) * d[0])
        return self.put(where, self.soft(far), colour, **kw)

    def text(self, words, tall, at, colour="white", stroke=0.17, side=0, **kw):
        """A line of lettering `tall` mm high: centred on `at`, or starting there (side=1), or ending there (side=-1)"""
        lines, wide = A.strokes(words, tall, stroke=stroke, gap=0.27)
        cx = at[0] + side * wide / 2
        i, j = int(round(cx / self.t)), int(round(at[1] / self.t))
        nx, ny = int(wide / self.t / 2) + 4, int(tall / self.t / 2) + 4
        c = A.paint((2 * ny, 2 * nx), (self.t, self.t), lines, tall * stroke, (cx - i * self.t, at[1] - j * self.t))
        j0, i0 = max(0, ny - j), max(0, nx - i)
        c = c[j0:min(2 * ny, self.h - j + ny), i0:min(2 * nx, self.w - i + nx)]
        return self.put((slice(j - ny + j0, j - ny + j0 + c.shape[0]), slice(i - nx + i0, i - nx + i0 + c.shape[1])), c, colour, **kw)

    # -- pictures ---------------------------------------------------------------------------------------------------
    def pictures(self, name, glow=False, small=True):
        """Colour, normals and roughness with metal (glTF's order), and the glow; all but the colour at half size"""
        half = halve if small else (lambda a: a)
        k = 2 if small else 1
        rough, metal = half(self.rough), half(self.metal)
        out = [picture(name + "_colour", self.col, True), picture(name + "_normal", A.heights_to_normals(half(self.high), (k * self.t,) * 2), False),
               picture(name + "_rough", np.stack([np.ones_like(rough), rough, metal], -1), False)]
        if glow:
            out.append(picture(name + "_glow", halve(halve(self.glow)), True))
        return out

    def uv(self, x, y):
        """Texture coordinates of points in millimetres on the sheet"""
        return np.stack([np.asarray(x, float) / (self.w * self.t), np.asarray(y, float) / (self.h * self.t)], -1)
