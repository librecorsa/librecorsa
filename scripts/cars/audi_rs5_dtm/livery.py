"""The RS 5 DTM's livery: one picture over the whole shell, painted from the car's own coordinates.

`Atlas` lays the shell's triangles flat (each side, the top, the nose and the tail seen square on), works out where on
the car every pixel lies, and `paint` gives it its colour from that place. So a stripe drawn as a line in space runs
on over every seam. To make another livery, write another `paint` or pass a finished picture (build script, --livery);
`Atlas.template` draws the empty layout to paint on.

The design is LibreCorsa's own: black, red and white after Audi Sport's works colours of the time, no sponsors."""
from __future__ import annotations

import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import distance_transform_edt, map_coordinates

import field as F
import outlines as O

NUMBER = "33"
STRIP_TEXT = "LIBRECORSA"

BLACK = (13, 14, 16)
GRAPHITE = (44, 46, 50)
RED = (187, 10, 28)
DARK_RED = (112, 6, 18)
WHITE = (236, 238, 240)
YELLOW = (250, 200, 0)
BLUE = (20, 70, 170)

FONTS = ("/usr/share/fonts/opentype/inter/Inter-BlackItalic.otf", "/usr/share/fonts/opentype/inter/Inter-ExtraBoldItalic.otf",
         "/usr/share/fonts/truetype/dejavu/DejaVuSans-BoldOblique.ttf", "DejaVuSans-BoldOblique.ttf", "Arial Bold Italic.ttf", "arialbi.ttf")

X0, X1, ZT = -0.935, 4.050, 1.160
GAP = 0.012


def _font(px):
    for f in FONTS:
        try:
            return ImageFont.truetype(f, px)
        except OSError:
            continue
    return ImageFont.load_default(px)


class Chart:
    """A flat view: pixel (u, v) = origin + scale * (the picture's right, down)"""

    def __init__(self, name, right, down, r0, d0, w, h, ox, oy):
        self.name, self.right, self.down = name, np.array(right, float), np.array(down, float)
        self.r0, self.d0, self.w, self.h, self.ox, self.oy = r0, d0, w, h, ox, oy
        self.out = np.cross(self.right, -self.down)                             # towards the viewer

    def uv(self, P):
        """Metres on the sheet"""
        return np.stack([P @ self.right - self.r0 + self.ox, P @ self.down - self.d0 + self.oy], -1)


def _charts():
    L = X1 - X0
    y = 0.0
    right = Chart("right", (-1, 0, 0), (0, 0, -1), -X1, -ZT, L, ZT, 0, y)
    y += ZT + GAP
    left = Chart("left", (1, 0, 0), (0, 0, -1), X0, -ZT, L, ZT, 0, y)
    y += ZT + GAP
    top = Chart("top", (1, 0, 0), (0, -1, 0), X0, -0.98, L, 1.96, 0, y)          # seen from above, nose to the left
    y += 1.96 + GAP
    front = Chart("front", (0, -1, 0), (0, 0, -1), -0.98, -0.64, 1.96, 0.64, 0, y)
    rear = Chart("rear", (0, 1, 0), (0, 0, -1), -0.98, -0.83, 1.96, 0.83, 1.96 + GAP, y)
    y += 0.83
    return [right, left, top, front, rear], max(L, y)


CHARTS, SPAN = _charts()


class Atlas:
    def __init__(self, size=4096):
        self.size, self.scale = size, size / SPAN
        n = size * size
        self.pos = np.zeros((n, 3), np.float32)
        self.depth = np.full(n, -np.inf, np.float32)
        self.zone = np.zeros(n, np.int8)
        self.lines = []

    def choose(self, V, T, force=None):
        """A chart for each triangle: the view it faces most"""
        if force is not None:
            return np.full(len(T), [c.name for c in CHARTS].index(force))
        p = V[T]
        n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        # a slope belongs to the sides or the top first; the nose and tail views take what neither sees well
        w = np.array([1.0, 1.0, 1.0, 0.95, 0.95])
        return np.argmax(np.stack([(n @ c.out) * k for c, k in zip(CHARTS, w)], 1), axis=1)

    def add(self, V, T, zone=0, force=None):
        """Lays triangles in; returns their UVs (len(T), 3, 2)"""
        which = self.choose(V, T, force)
        uv = np.zeros((len(T), 3, 2))
        for i, c in enumerate(CHARTS):
            m = which == i
            if m.any():
                px = c.uv(V[T[m]]) * self.scale
                uv[m] = px
                self._raster(px, V[T[m]], c.out, zone)
        self.lines.append(uv.copy())
        return np.stack([uv[..., 0] / self.size, 1 - uv[..., 1] / self.size], -1)

    def _raster(self, px, P, out, zone):
        lo = np.floor(px.min(1) - 0.5).astype(int)
        hi = np.ceil(px.max(1) + 0.5).astype(int)
        ext = (hi - lo).max(1) + 1
        for k in (4, 8, 16, 32, 64, 128, 256, 512, 1024):
            m = np.nonzero((ext <= k) & (ext > k // 2 if k > 4 else ext <= k))[0]
            step = max(1, 4_000_000 // (k * k))
            for s in range(0, len(m), step):
                self._fill(px[m[s: s + step]], P[m[s: s + step]], lo[m[s: s + step]], k, out, zone)

    def _fill(self, q, P, lo, k, out, zone):
        g = np.arange(k)
        gx, gy = np.meshgrid(g, g, indexing="xy")
        X = lo[:, 0, None] + gx.ravel()[None]
        Y = lo[:, 1, None] + gy.ravel()[None]
        x, y = X + 0.5, Y + 0.5
        a, b, c = q[:, 0], q[:, 1], q[:, 2]
        d = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
        d = np.where(np.abs(d) < 1e-9, 1e-9, d)[:, None]
        w1 = ((x - a[:, 0:1]) * (c[:, 1:2] - a[:, 1:2]) - (c[:, 0:1] - a[:, 0:1]) * (y - a[:, 1:2])) / d
        w2 = ((b[:, 0:1] - a[:, 0:1]) * (y - a[:, 1:2]) - (x - a[:, 0:1]) * (b[:, 1:2] - a[:, 1:2])) / d
        w0 = 1 - w1 - w2
        # half a pixel over the edge, so no gap opens between neighbours
        tol = 0.7 * np.linalg.norm(q - np.roll(q, 1, 1), axis=2).max(1)[:, None] / np.abs(d)
        hit = (np.minimum(np.minimum(w0, w1), w2) >= -np.minimum(tol, 0.8)) & (X >= 0) & (Y >= 0) & (X < self.size) & (Y < self.size)
        t, j = np.nonzero(hit)
        W = np.stack([w0[t, j], w1[t, j], w2[t, j]], 1)
        pos = (W[..., None] * P[t]).sum(1)
        dep = pos @ out
        idx = Y[t, j] * self.size + X[t, j]
        o = np.argsort(dep, kind="stable")
        idx, pos, dep = idx[o], pos[o], dep[o]
        ok = dep > self.depth[idx]
        idx, pos, dep = idx[ok], pos[ok], dep[ok]
        self.pos[idx], self.depth[idx], self.zone[idx] = pos, dep, zone

    def bake(self, paint, chunk=1_500_000):
        n = self.size * self.size
        img = np.zeros((n, 3), np.uint8)
        used = np.nonzero(np.isfinite(self.depth))[0]
        for s in range(0, len(used), chunk):
            i = used[s: s + chunk]
            img[i] = np.clip(paint(self.pos[i].astype(np.float64), self.zone[i], 1 / self.scale), 0, 255).round().astype(np.uint8)
        img = img.reshape(self.size, self.size, 3)
        empty = ~np.isfinite(self.depth).reshape(self.size, self.size)
        near = distance_transform_edt(empty, return_distances=False, return_indices=True)
        return Image.fromarray(img[near[0], near[1]])

    def template(self):
        """The empty layout with the shell's outline and zones, to paint a livery on"""
        im = np.full((self.size, self.size, 3), 24, np.uint8)
        u = np.isfinite(self.depth).reshape(self.size, self.size)
        im[u] = 235
        z = self.zone.reshape(self.size, self.size)
        im[u & (z == 1)] = (190, 215, 235)
        return Image.fromarray(im)


# ---------------------------------------------------------------------------------------------------------------
# Painting
# ---------------------------------------------------------------------------------------------------------------
class Decal:
    """Lettering stood on the car: `centre`, the reader's right and up, cap height in metres"""

    def __init__(self, text, centre, right, up, height, where=None, stretch=1.0, spacing=0.0):
        px = 400
        f = _font(px)
        gap = int(px * spacing)
        widths = [f.getlength(c) for c in text]
        W = int(sum(widths) + gap * (len(text) - 1)) + 160
        im = Image.new("L", (W, px + 200), 0)
        d = ImageDraw.Draw(im)
        x = 80
        for c, w in zip(text, widths):
            d.text((x, 60), c, font=f, fill=255)
            x += w + gap
        a = np.asarray(im)
        ys, xs = np.nonzero(a > 127)
        a = a[max(ys.min() - 8, 0): ys.max() + 9, max(xs.min() - 8, 0): xs.max() + 9]
        self.a = a.astype(np.float32) / 255
        self.k = (a.shape[0] - 16) / height                                      # pixels per metre
        self.kx = self.k / stretch
        self.c, self.r, self.u = (np.array(v, float) for v in (centre, right, up))
        self.where = where

    def __call__(self, p):
        q = p - self.c
        x = (q @ self.r) * self.kx + self.a.shape[1] / 2
        y = -(q @ self.u) * self.k + self.a.shape[0] / 2
        out = np.zeros(len(p))
        m = (x > 0) & (y > 0) & (x < self.a.shape[1] - 1) & (y < self.a.shape[0] - 1)
        if self.where is not None:
            m &= self.where(p)
        # a small box filter: the picture is finer than the sheet
        s = 0.3 * self.k / 800
        for dx in (-s, s):
            for dy in (-s, s):
                out[m] += 0.25 * map_coordinates(self.a, [y[m] + dy - 0.5, x[m] + dx - 0.5], order=1, mode="constant")
        return out


def poly(pts, u=(1, 0, 0), v=(0, 0, 1), near=None, r=0.0):
    return O.Outline(pts, u, v, r=r, near=near)


def works_livery():
    """Returns paint(points, zone, metres per pixel) -> sRGB 0..255"""
    side = lambda p: np.abs(p[:, 1]) > 0.52
    R = lambda s: ((lambda p: p[:, 1] > 0.5) if s > 0 else (lambda p: p[:, 1] < -0.5))
    decals = []
    for s in (1, -1):
        right = (-s, 0, 0)
        decals += [(Decal(NUMBER, (1.225, 0, 0.520), right, (0, 0, 1), 0.235, R(s)), WHITE),
                   (Decal("RS 5 DTM", (0.755, 0, 0.130), right, (0, 0, 1), 0.050, R(s), spacing=0.03), WHITE)]
    roof = lambda p: p[:, 2] > 0.95
    decals += [(Decal(NUMBER, (2.02, 0, 0), (0, 1, 0), (-1, 0, 0), 0.36, lambda p: roof(p) & (p[:, 0] > 1.6) & (p[:, 0] < 2.5)), WHITE),
               (Decal(STRIP_TEXT, (1.083, 0, 0), (0, -1, 0), (1, 0, 0), 0.066, lambda p: (p[:, 2] > 0.95) & (p[:, 0] < 1.25), spacing=0.05), RED),
               (Decal(STRIP_TEXT, (2.632, 0, 0), (0, 1, 0), (-1, 0, 0), 0.056, lambda p: (p[:, 2] > 0.90) & (p[:, 0] > 2.45), spacing=0.05), RED),
               (Decal("RS 5", (3.70, 0.395, 0.520), (0, 1, 0), (0, 0, 1), 0.034, lambda p: p[:, 0] > 3.4), WHITE)]
    # bonnet blade between the outlets, up to the rings
    blade = poly([(-0.690, 0.0), (-0.660, 0.045), (-0.380, 0.082), (0.330, 0.340), (0.350, 0.0), (0.330, -0.340), (-0.380, -0.082), (-0.660, -0.045)], (1, 0, 0), (0, 1, 0), near=lambda p: p[:, 2] > 0.5)
    key = 0.014
    # front corners: a red wedge over the flick box, rising to the arch
    corner = poly([(-0.95, 0.075), (-0.95, 0.292), (-0.60, 0.296), (-0.41, 0.400), (-0.350, 0.400), (-0.350, 0.255), (-0.62, 0.150)], (1, 0, 0), (0, 0, 1),
                  near=lambda p: (np.abs(p[:, 1]) > 0.62) & (p[:, 0] < -0.2))

    def wave(p):
        """How far behind the red's leading edge: a plane leaning forward, bent into an arrow over the roof"""
        y = np.minimum(np.abs(p[:, 1]), 0.60)
        return p[:, 0] - (2.335 - 1.00 * (p[:, 2] - 0.27)) + 0.36 * (0.60 - y) * np.clip((p[:, 2] - 0.80) / 0.2, 0, 1)

    def paint(p, zone, px):
        c = np.tile(np.array(BLACK, float), (len(p), 1))

        def over(col, a, m=None):
            a = np.clip(a, 0, 1)
            if m is not None:
                a = a * m
            c[:] = c + (np.array(col, float) - c) * a[:, None]

        cover = lambda d: np.clip(0.5 - d / px, 0, 1)                            # inside where d < 0
        band = lambda d, lo, hi: cover(lo - d) * cover(d - hi)
        w = wave(p)
        body = p[:, 2] < 1.2
        # leading slashes, then the red: over the rear arch, the pillar, the roof and the boot
        for lo, hi in ((-0.335, -0.315), (-0.270, -0.225), (-0.170, -0.090)):
            over(RED, band(w, lo, hi), body)
        over(WHITE, band(w, -0.030, -0.012), body)
        over(RED, cover(-w), body)
        # the tail goes back to black behind a line falling to the bumper, with its white edge
        t = p[:, 0] - (3.470 - 0.62 * (p[:, 2] - 0.42)) - 0.10 * (0.7 - np.minimum(np.abs(p[:, 1]), 0.7))
        lowz = p[:, 2] < 0.80
        deck = (p[:, 2] >= 0.70) & (np.abs(p[:, 1]) < 0.68)
        tail = np.where(deck, 3.40 - p[:, 0] - 0.05, -t)
        over(WHITE, cover(tail - 0.016), w > 0)
        over(BLACK, cover(tail), w > 0)
        # rockers and shoeboxes stay black under a red pinstripe
        low = p[:, 2] - 0.262
        over(BLACK, cover(low), (p[:, 0] > 0.38) & (p[:, 0] < 2.42))
        over(RED, band(p[:, 2], 0.243, 0.252), (p[:, 0] > 0.38) & (p[:, 0] < 2.42) & side(p))
        for k in range(3):
            d = (p[:, 0] - 1.98 - 0.085 * k) + 1.0 * (p[:, 2] - 0.13)
            over(RED if k else WHITE, band(d, -0.022, 0.022) * band(p[:, 2], 0.055, 0.205), (p[:, 0] > 1.7) & (p[:, 0] < 2.42) & side(p))
        # rear corners' skins under the arch: graphite
        over(GRAPHITE, cover(p[:, 2] - 0.20), (p[:, 0] > 3.0) & side(p))
        # nose
        b = blade(p)
        over(WHITE, cover(b - key))
        over(RED, cover(b))
        q = corner(p)
        over(WHITE, cover(q - 0.011) * cover(0.060 - p[:, 2]))
        over(RED, cover(q))
        # along the crest over each front wheel
        over(RED, band(np.abs(p[:, 1]) - (0.690 + 0.10 * np.clip((p[:, 0] + 0.45) / 0.9, 0, 1)), -0.006, 0.006), (p[:, 0] > -0.42) & (p[:, 0] < 0.42) & (p[:, 2] > 0.50))
        # sun strips
        strip = zone == 1
        c[strip] = WHITE
        edge = np.where(p[:, 0] < 1.8, np.abs(p[:, 0] - O.STRIP_X(p[:, 1]) - 0.006) - 0.004, np.abs(p[:, 0] - O.REAR_STRIP_X(p[:, 1]) + 0.006) - 0.004)
        over(RED, cover(edge), strip)
        for d, col in decals:
            over(col, d(p))
        # safety marks: extinguisher, battery cut-off, towing eyes
        disc = lambda x, y, r: np.hypot(p[:, 0] - x, p[:, 1] - y) - r
        top = (p[:, 2] > 0.6) & (p[:, 0] < 0.6)
        d = disc(0.335, -0.560, 0.036)
        over(RED, cover(d), top)
        over(WHITE, cover(d + 0.004), top)
        over(RED, _letter_e(p, 0.335, -0.560, 0.040, px), top)
        tri = poly([(0.300, 0.525), (0.300, 0.605), (0.370, 0.565)], (1, 0, 0), (0, 1, 0))(p)
        over(WHITE, cover(tri - 0.004), top)
        over(BLUE, cover(tri), top)
        bolt = poly([(0.352, 0.563), (0.326, 0.553), (0.330, 0.566), (0.306, 0.560), (0.330, 0.576), (0.327, 0.564)], (1, 0, 0), (0, 1, 0))(p)
        over(WHITE, cover(bolt), top)
        # towing arrows, front and rear
        for xs, y0, z0, up in ((-1, 0.155, 0.294, -1), (1, 0.0, 0.322, -1)):
            m = (p[:, 0] < -0.5) if xs < 0 else (p[:, 0] > 3.4)
            a = poly([(y0 - 0.020, z0 + 0.012), (y0 + 0.020, z0 + 0.012), (y0, z0 - 0.013)], (0, 1, 0), (0, 0, 1))(p)
            over(YELLOW, cover(a), m)
        return c

    return paint


def _letter_e(p, cx, cy, h, px):
    """An upright E read from the front of the car, standing on the scuttle"""
    x, y = p[:, 0] - cx, -(p[:, 1] - cy)
    cover = lambda d: np.clip(0.5 - d / px, 0, 1)
    box = lambda y0, y1, x0, x1: cover(np.maximum(np.maximum(y0 - y, y - y1), np.maximum(x0 - x, x - x1)))
    s = h / 0.04
    return np.clip(box(-0.011 * s, -0.004 * s, -0.018 * s, 0.018 * s) + box(-0.011 * s, 0.011 * s, 0.012 * s, 0.018 * s)
                   + box(-0.011 * s, 0.008 * s, -0.003 * s, 0.003 * s) + box(-0.011 * s, 0.011 * s, -0.018 * s, -0.012 * s), 0, 1)
