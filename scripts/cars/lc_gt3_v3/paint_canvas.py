"""
A livery's canvas: the car's painted skin laid on its map (paint_map.py), to paint on in the car's own space.

Every texel the paint covers knows where on the car it lies, which way it faces and which piece it belongs to. A stripe is drawn once, from
the side, from above or from ahead, and comes out right on every panel it crosses, so it runs on over the shut lines. Lettering and marks
are stamped flat on the skin where they belong. The drawing is skia's; this module only carries it onto the car.

Runs outside Blender: `uv run --with skia-python --with fonttools --with brotli --with numpy --with pillow python scripts/cars/build_lc_gt3_liveries.py`
"""
import json
import math
import struct

import numpy as np
import skia

from paint_map import PIECES, SIZE
from paint_raster import shares, triangles

ROOF_NUMBER = (0.0, 0.60)          # where the middle of the roof's start number lies: across the car and along it
BARE = ("tail", "wing_top", "wing_under")          # what stays plain dark carbon on a livery that doesn't draw on it
WING_MIDDLE = {"wing_top": 2.110, "wing_under": 2.250}         # along the car: the middle of what the cameras behind it see of the rear wing, from above and from below

TYPES = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTHS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def linear(c):
    """A colour written as "#rrggbb" (or 0..1 sRGB) in linear light"""
    c = np.array([int(c[i:i + 2], 16) / 255 for i in (1, 3, 5)] if isinstance(c, str) else c, np.float32)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).astype(np.float32)


def srgb(c):
    return np.where(c <= 0.0031308, 12.92 * c, 1.055 * np.maximum(c, 1e-9) ** (1 / 2.4) - 0.055)


def painted_mesh(path, material="body_paint_primary"):
    """The painted triangles of a built model in the car's coordinates (x left, y to the rear, z up), with their places on the map"""
    with open(path, "rb") as f:
        b = f.read()
    n = struct.unpack("<I", b[12:16])[0]
    g, data = json.loads(b[20:20 + n]), memoryview(b)[28 + n:]

    def read(i):
        a = g["accessors"][i]
        v = g["bufferViews"][a["bufferView"]]
        k = WIDTHS[a["type"]]
        return np.frombuffer(data, TYPES[a["componentType"]], a["count"] * k, v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, k)
    V, N, U, T, name, k = [], [], [], [], [], 0
    for node in g["nodes"]:
        for p in g["meshes"][node["mesh"]]["primitives"] if "mesh" in node else []:
            if g["materials"][p["material"]]["name"] == material:
                v = read(p["attributes"]["POSITION"]) + np.array(node.get("translation", (0, 0, 0)))
                V.append(v)
                N.append(read(p["attributes"]["NORMAL"]))
                U.append(read(p["attributes"]["TEXCOORD_0"]))
                t = read(p["indices"]).reshape(-1, 3).astype(int)
                T.append(t + k)
                name += [node["name"]] * len(t)
                k += len(v)
    turn = lambda a: np.concatenate(a)[:, [0, 2, 1]] * [1, -1, 1]
    return turn(V), turn(N), np.concatenate(U), np.concatenate(T), np.array(name)


OBJECTS = {"nose": "nose", "front_openings": "nose", "bonnet": "bonnet", "roof": "roof", "roof_hatch": "hatch", "deck": "deck", "front_wing": "wing", "door": "door", "intake_cheek": "cheek",
           "rear_quarter": "quarter", "mirrors": "mirror",
           "windscreen_banner": "banner", "rear_wing": "plate", "tail_panel": "tail", "rear_wing_top": "wing_top", "rear_wing_under": "wing_under"}


class Canvas:
    """The skin's texels that paint covers, one after the other: `P` where on the car, `N` which way out, `piece` which piece of paint_map.PIECES"""

    def __init__(self, glb, size=SIZE):
        self.size, self.glb = size, glb
        V, N, U, T, name = painted_mesh(glb)
        q = U * size
        self.which = triangles(q, T, (size, size))
        share, t = shares(q, T, self.which)
        mix = lambda A: (A[t] * share[..., None]).sum(1)
        self.P, self.N = mix(V).astype(np.float32), unit(mix(N)).astype(np.float32)
        order = list(PIECES)
        of = np.array([order.index(k if k in order else k + ("_left" if x > 0 else "_right")) for k, x in zip((OBJECTS[n] for n in name), V[T].mean(1)[:, 0])], np.int8)
        self.piece = of[self.which[self.which >= 0]]
        self.at = np.nonzero(self.which.ravel() >= 0)[0]
        self.colour = np.zeros((len(self.at), 3), np.float32)
        self.coat = np.ones(len(self.at), np.float32)                 # 1: clear lacquer over it
        self.rough = np.full(len(self.at), 0.28, np.float32)
        self.metal = np.zeros(len(self.at), np.float32)
        self.x, self.y, self.z = self.P.T
        self.drawn = set()

    def texels(self, *names):
        """The texels of these pieces ("door" is both doors, "door_left" one)"""
        want = [i for i, k in enumerate(PIECES) if k in names or k.removesuffix("_left").removesuffix("_right") in names]
        return np.isin(self.piece, want)

    def on(self, *names):
        """The texels of these pieces, to draw on. The tail's face and the two sides of the rear wing (BARE) only show what is drawn on them if the livery
        asks for them here by their names, or puts a mark on them with behind(); if not, they stay carbon"""
        self.drawn.update(k for k in names if k in BARE)
        return self.texels(*names)

    def lip(self):
        """The upright strip along the wing's trailing edge (the gurney's rear face, 26 mm high): from the chase camera it is the wing's clearest part"""
        return self.on("wing_under") & (self.N[:, 1] > 0.8)

    def finished(self):
        """Lays carbon on what the livery hasn't drawn on, and forgets what it has, for the next livery on this canvas"""
        for k in BARE:
            if k not in self.drawn:
                self.carbon(self.texels(k))
        self.drawn = set()
        return self

    def carbon(self, where):
        """Bare carbon as on the car's floor and diffuser: a fine twill in dark grey under a satin lacquer"""
        k = np.nonzero(where)[0]
        side, flat = np.abs(self.N[k, 0]) > 0.7, np.abs(self.N[k, 2]) > 0.6
        u, v = np.where(side, self.y[k], self.x[k]) / 0.004, np.where(flat, self.y[k], self.z[k]) / 0.004
        warp = (np.floor(u) + np.floor(v)) % 4 < 2
        return self.lay(1.0, np.where(warp, 0.080, 0.050)[:, None] * np.array([1.0, 1.0, 1.05]), k, coat=0.25, rough=0.42, metal=0.0)

    # -- laying paint on --------------------------------------------------------------------------------------------
    def lay(self, cover, colour=None, where=None, coat=None, rough=None, metal=None):
        """Paint over the texels, `cover` 0..1; `colour`: one colour ("#rrggbb") or linear ones for each texel; `where`: only these texels
        (their numbers, or yes/no for each)"""
        if where is None:
            where = slice(None)
        elif where.dtype == bool:
            where = np.nonzero(where)[0]
        cover = np.broadcast_to(np.asarray(cover, np.float32), self.coat[where].shape)
        if colour is not None:
            c = linear(colour) if isinstance(colour, str) else np.asarray(colour, np.float32)
            self.colour[where] += (c - self.colour[where]) * cover[:, None]
        for a, v in ((self.coat, coat), (self.rough, rough), (self.metal, metal)):
            if v is not None:
                a[where] += (v - a[where]) * cover
        return self

    # -- drawings in the car's space --------------------------------------------------------------------------------
    def stamp(self, art, at, up=(0, 0, 1), towards=None, where=None, deep=0.12, **kw):
        """An Art laid flat on the skin: its middle at the place of the skin nearest to `at` (a None in it leaves that direction open), its top
        towards `up`. It is laid on square to the skin there (or along `towards`), so it keeps its shape, and runs on over shut lines"""
        near = np.arange(len(self.at)) if where is None else np.nonzero(where)[0]
        if not len(near):
            return self                                              # (a preview from another side)
        k, (n, r, u) = self.frame(at, up, towards, near)
        if any(v is not None and abs(self.P[k][i] - v) > 0.15 for i, v in enumerate(at)):
            return self
        d = self.P[near] - self.P[k]
        a, b = d @ r, d @ u
        i = (np.abs(a) < art.half[0]) & (np.abs(b) < art.half[1]) & (np.abs(d @ n) < deep) & (self.N[near] @ n > 0.25)
        cover, colour = art.sample(a[i], b[i])
        return self.lay(cover, colour, near[i], **kw)

    def frame(self, at, up, towards=None, near=None):
        """The texel (one of `near`) nearest to `at`, and the skin's directions there: out, to the right, up"""
        near = np.arange(len(self.at)) if near is None else near
        ok = [i for i in range(3) if at[i] is not None]
        P = self.P[near]
        k = near[int(((P[:, ok] - np.array([at[i] for i in ok], np.float32)) ** 2).sum(1).argmin())]
        n = unit(np.asarray(towards, np.float32)) if towards is not None else unit(self.N[near][((P - self.P[k]) ** 2).sum(1) < 0.02 ** 2].mean(0))
        u = np.asarray(up, np.float32)
        u = unit(u - n * (u @ n))
        return k, np.stack([n, np.cross(u, n), u])

    def flank(self, art, y, z, sides=(1, -1), flat=True, up=(0, 0, 1), only=None, least=0.45, **kw):
        """A mark on the car's side (1 left, -1 right), or the same on both, each the right way round. `flat`: laid on square to the car, so it stays level over
        the crease; otherwise square to the skin under it. `only`: just these pieces; `least`: how far the skin has to face sideways"""
        for s in sides:
            where = (self.x * s > 0.5) & (self.N[:, 0] * s > least)
            self.stamp(art[s] if isinstance(art, dict) else art, (None, y, z), up=up, towards=(s, 0, 0) if flat else None, where=where if only is None else where & self.on(*only), deep=0.16, **kw)
        return self

    def above(self, art, x, y, behind=False, only=None, **kw):
        """A mark on what faces up, read from ahead of the car, or from `behind` it"""
        where = self.N[:, 2] > 0.35
        return self.stamp(art, (x, y, None), up=(0, -1 if behind else 1, 0), where=where if only is None else where & self.on(*only), **kw)

    def on_roof(self, art, **kw):
        """The start number on the roof, the same place in every livery. It always reads from behind the car: the player looks at it from there all the time"""
        return self.above(art, *ROOF_NUMBER, behind=True, only=("roof", "hatch"), **kw)

    def ahead(self, art, x, z, only=("nose",), **kw):
        """A mark on what faces forward"""
        return self.stamp(art, (x, None, z), where=(self.N[:, 1] < -0.3) & self.on(*only), **kw)

    def behind(self, art, x, z=None, y=None, only=("tail",), **kw):
        """A mark on what one sees from behind the car, read from there. The tail's face: its middle at the height z. The rear wing, `only=("wing_under",)` for what the cameras
        behind the car see of it, or `("wing_top",)`: at y along the car (absent: the middle of what shows), and `only=("lip",)` on its trailing edge"""
        if "lip" in only:
            near = self.lip() & (np.abs(self.x - x) < 0.05)
            return self.stamp(art, (x, None, float(np.median(self.z[near]))), where=self.lip(), towards=(0, 1, 0), **kw) if near.any() else self
        if "tail" in only:
            return self.stamp(art, (x, None, z), where=(self.N[:, 1] > 0.3) & self.on(*only), **kw)
        up = (0, 1, 0) if "wing_under" in only else (0, -1, 0)                                                     # (from below, what is nearer stands higher)
        return self.stamp(art, (x, WING_MIDDLE[only[0]] if y is None else y, None), up=up, where=self.on(*only) & (np.abs(self.N[:, 1]) < 0.8), **kw)

    # -- pictures ---------------------------------------------------------------------------------------------------
    def spread(self, values, steps=40):
        """A picture (rows, columns, channels) with the texels' values, run on past the pieces' edges: so far that the front inlets are full, whose
        inner walls read the map straight across the opening"""
        n = self.size
        values = values.reshape(len(self.at), -1)
        out = np.zeros((n * n, values.shape[1]), np.float32)
        out[self.at] = values
        out = out.reshape(n, n, -1)
        got = self.which >= 0
        for _ in range(steps):
            total, count = np.zeros_like(out), np.zeros((n, n), np.float32)
            for axis, by in ((0, 1), (0, -1), (1, 1), (1, -1)):
                m = np.roll(got, by, axis)
                total += np.roll(out, by, axis) * m[..., None]
                count += m
            new = ~got & (count > 0)
            out[new] = total[new] / count[new][:, None]
            got = got | new
        out[~got] = values.mean(0)
        return out

    def save(self, path, finish=None, quality=92):
        """Writes the colour picture, and with `finish` the one that says how it shines: lacquer in red, roughness in green, metal in blue"""
        from PIL import Image
        self.finished()
        px = np.clip(srgb(self.spread(self.colour)) * 255 + 0.5, 0, 255).astype(np.uint8)
        Image.fromarray(px).save(path, quality=quality, method=5)
        if finish:
            px = np.clip(self.spread(np.stack([self.coat, self.rough, self.metal], 1)) * 255 + 0.5, 0, 255).astype(np.uint8)
            im = Image.fromarray(px)
            im.resize((self.size // 2,) * 2, Image.BOX).save(finish, quality=88, method=5)


class Art:
    """A drawing in metres, middle at 0, x to the right and y up: `draw(canvas)` gets a skia canvas measured in millimetres"""

    def __init__(self, width, height, draw, texel=0.0005, at=(0.0, 0.0)):
        """`width`, `height`: its size in metres; `at`: what lies in its middle; `texel`: how fine it is drawn"""
        self.half, self.at, self.texel = (width / 2, height / 2), at, texel
        w, h = int(math.ceil(width / texel)), int(math.ceil(height / texel))
        s = skia.Surface(w, h)
        c = s.getCanvas()
        c.clear(skia.ColorTRANSPARENT)
        c.translate(w / 2, h / 2)
        c.scale(0.001 / texel, -0.001 / texel)
        c.translate(-at[0] * 1e3, -at[1] * 1e3)
        draw(c)
        px = s.toarray(colorType=skia.kRGBA_8888_ColorType, alphaType=skia.kPremul_AlphaType).astype(np.float32) / 255
        self.levels = [px]
        while min(px.shape[:2]) > 8 and len(self.levels) < 5:
            px = px[:px.shape[0] // 2 * 2, :px.shape[1] // 2 * 2]
            px = 0.25 * (px[::2, ::2] + px[1::2, ::2] + px[::2, 1::2] + px[1::2, 1::2])
            self.levels.append(px)
        self.wanted = 0.0010

    def fine(self, texel):
        """How large the texels are that it will be read at, in metres"""
        self.wanted = texel
        return self

    def sample(self, u, v):
        """Cover and linear colour at places in metres"""
        k = int(np.clip(round(math.log2(max(self.wanted / self.texel, 1.0))), 0, len(self.levels) - 1))
        px, t = self.levels[k], self.texel * 2 ** k
        h, w = px.shape[:2]
        x, y = (np.asarray(u) - self.at[0]) / t + self.levels[0].shape[1] / 2 ** k / 2 - 0.5, self.levels[0].shape[0] / 2 ** k / 2 - (np.asarray(v) - self.at[1]) / t - 0.5
        i, j = np.floor(x).astype(int), np.floor(y).astype(int)
        fx, fy = (x - i).astype(np.float32)[:, None], (y - j).astype(np.float32)[:, None]
        out = np.zeros((len(x), 4), np.float32)
        for di, wx in ((0, 1 - fx), (1, fx)):
            for dj, wy in ((0, 1 - fy), (1, fy)):
                a, b = i + di, j + dj
                ok = (a >= 0) & (a < w) & (b >= 0) & (b < h)
                out[ok] += px[b[ok], a[ok]] * (wx * wy)[ok]
        a = out[:, 3]
        return a, linear_of(out[:, :3] / np.maximum(a, 1e-4)[:, None])


def linear_of(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).astype(np.float32)


def soft(d, wide=0.0013):
    """Cover of what lies where d (metres) is above 0, its edge about a texel wide"""
    return np.clip(d / wide + 0.5, 0, 1)


def band(d, a, b, wide=0.0013):
    """Cover of a stripe between a and b"""
    return np.clip((d - a) / wide + 0.5, 0, 1) * np.clip((b - d) / wide + 0.5, 0, 1)


def drawing(items, texel=0.0005, pad=4.0):
    """An Art of outlines in millimetres, [(outline, "#rrggbb")], just large enough for them; (0, 0) stays its middle"""
    from paint_type import ink
    b = [p.computeTightBounds() for p, _c in items]
    w, h = (2 * max(max(abs(getattr(k, m)()) for m in side) for k in b) + 2 * pad for side in (("left", "right"), ("top", "bottom")))

    def draw(c):
        for p, colour in items:
            c.drawPath(p, ink(colour))
    return Art(w / 1e3, h / 1e3, draw, texel)
