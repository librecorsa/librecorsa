"""The one picture the cockpit's small parts share: plain swatches, belt webbing and printed labels. Colour in one image,
roughness and metal in a second at half the size."""
import io

import numpy as np

SIZE = 1024
# name: (sRGB colour, roughness, metal)
SWATCHES = {
    "black": ((24, 24, 26), .55, 0), "rubber": ((15, 15, 16), .9, 0), "grey": ((70, 72, 76), .6, 0), "piping": ((58, 60, 64), .7, 0),
    "steel": ((176, 178, 182), .32, 1), "titanium": ((142, 134, 124), .38, 1), "anodised": ((40, 42, 48), .35, 1), "gold": ((196, 150, 62), .35, 1),
    "red": ((196, 22, 24), .42, 0), "green": ((24, 138, 62), .42, 0), "blue": ((28, 84, 190), .42, 0), "yellow": ((232, 184, 20), .42, 0),
    "white": ((224, 224, 220), .5, 0), "orange": ((228, 96, 18), .45, 0), "hose": ((40, 52, 72), .4, 0), "heat": ((168, 140, 84), .45, 1),
}
CELL, SWATCH_X, WEB = 48, 160, 128          # px: a swatch's side, where their column starts, the webbing strip's width
LABELS = {}


def spot(name):
    i = list(SWATCHES).index(name)
    return np.array([SWATCH_X + CELL * (i % 4) + CELL / 2, CELL * (i // 4) + CELL / 2]) / SIZE


def webbing_u(u):
    return (4 + np.asarray(u) * (WEB - 8)) / SIZE


def _layout():
    x, y, row = 384, 8, 0
    for name, (w, h) in {
        "plate": (300, 96), "fire": (120, 120), "neutral": (96, 96), "radio": (150, 44), "drink": (150, 44), "pump": (150, 44),
        "pit": (150, 44), "ign": (150, 44), "on_off": (150, 44), "dial": (160, 160), "pin": (220, 60), "pull": (220, 60),
        "warn": (260, 110), "grip": (150, 260), "belt": (220, 90), "loom": (150, 44),
    }.items():
        if x + w > SIZE - 8:
            x, y, row = 384, y + row + 8, 0
        LABELS[name] = (x, y, x + w, y + h)
        x, row = x + w + 8, max(row, h)


_layout()


def draw():
    """The two images: (colour png, roughness and metal png)"""
    from matplotlib import font_manager
    from PIL import Image, ImageDraw, ImageFont
    face = font_manager.findfont("DejaVu Sans:bold")
    font = lambda s: ImageFont.truetype(face, s)
    rng = np.random.default_rng(25)
    col = Image.new("RGB", (SIZE, SIZE), (24, 24, 26))
    orm = Image.new("RGB", (SIZE, SIZE), (255, int(.6 * 255), 0))
    d, o = ImageDraw.Draw(col), ImageDraw.Draw(orm)
    for i, (rgb, rough, metal) in enumerate(SWATCHES.values()):
        x, y = SWATCH_X + CELL * (i % 4), CELL * (i // 4)
        d.rectangle([x, y, x + CELL - 1, y + CELL - 1], fill=rgb)
        o.rectangle([x, y, x + CELL - 1, y + CELL - 1], fill=(255, int(rough * 255), int(metal * 255)))

    # Webbing: a herringbone of dark ribs with two lighter lines and stitched edges; it repeats down the picture
    yy, xx = np.mgrid[0:SIZE, 0:WEB]
    rib = (((yy + np.abs((xx % 32) - 16)) % 8) < 4) * 10
    web = 34 + rib + rng.normal(0, 2.5, (SIZE, WEB))
    line = (np.abs(xx - 22) < 3) | (np.abs(xx - (WEB - 23)) < 3)
    stitch = ((np.abs(xx - 10) < 2) | (np.abs(xx - (WEB - 11)) < 2)) & (yy % 16 < 9)
    rgb = np.stack([web, web, web * 1.08], -1)
    rgb[line] = rgb[line] * .4 + np.array([120, 124, 132]) * .6
    rgb[stitch] = (168, 168, 172)
    col.paste(Image.fromarray(rgb.clip(0, 255).astype(np.uint8)), (0, 0))
    o.rectangle([0, 0, WEB, SIZE], fill=(255, int(.86 * 255), 0))

    def label(name, back, rough=.5, edge=None, radius=8, metal=0):
        box = LABELS[name]
        inner = [box[0], box[1], box[2] - 1, box[3] - 1]
        d.rectangle(inner, fill=back)
        if edge:
            d.rounded_rectangle([inner[0] + 4, inner[1] + 4, inner[2] - 4, inner[3] - 4], radius, outline=edge, width=3)
        o.rectangle(inner, fill=(255, int(rough * 255), int(metal * 255)))
        return inner, ((inner[0] + inner[2]) / 2, (inner[1] + inner[3]) / 2)

    def words(at, text, size, fill, dy=0):
        d.text((at[0], at[1] + dy), text, font=font(size), fill=fill, anchor="mm")

    white, dark = (230, 230, 226), (22, 22, 24)
    _, c = label("plate", (150, 152, 156), .4, dark, metal=1)
    words(c, "LC25 PROTOTYPE", 28, dark, -20), words(c, "CHASSIS 01   2025", 22, dark, 20)
    b, c = label("fire", (200, 24, 24), .5, white)                          # (the extinguisher's mark: a red E in a white ring)
    d.ellipse([c[0] - 42, c[1] - 42, c[0] + 42, c[1] + 42], fill=white)
    words(c, "E", 64, (200, 24, 24))
    b, c = label("neutral", (28, 84, 190), .5, white)
    d.ellipse([c[0] - 34, c[1] - 34, c[0] + 34, c[1] + 34], fill=white)
    words(c, "N", 50, (28, 84, 190))
    for name, text in {"radio": "RADIO", "drink": "DRINK", "pump": "PUMP", "pit": "PIT", "ign": "IGN", "on_off": "ON  OFF", "loom": "ECU  A"}.items():
        _, c = label(name, (20, 20, 22), .55)
        words(c, text, 28, white)
    b, c = label("dial", (20, 20, 22), .5)
    for k in range(11):
        a = np.radians(150 + 24 * k)
        x, y = np.cos(a), np.sin(a)
        d.line([c[0] + 58 * x, c[1] + 58 * y, c[0] + 72 * x, c[1] + 72 * y], fill=white if k % 5 else (232, 184, 20), width=4)
    _, c = label("pin", (200, 24, 24), .5)
    words(c, "HEADREST PIN", 25, white)
    _, c = label("pull", (232, 184, 20), .5)
    words(c, "PULL", 40, dark)
    b, c = label("warn", (232, 184, 20), .5, dark)
    words(c, "HARNESS CHECKED", 23, dark, -20), words(c, "BEFORE EVERY RUN", 20, dark, 16)
    b, c = label("grip", (150, 152, 156), .45, metal=1)                     # (a pedal's face: rows of drilled holes)
    for i in range(4):
        for j in range(8):
            x, y = b[0] + 26 + 33 * i + (8 if j % 2 else -8), b[1] + 20 + 32 * j
            d.ellipse([x - 8, y - 8, x + 8, y + 8], fill=(16, 16, 18))
            o.ellipse([x - 8, y - 8, x + 8, y + 8], fill=(255, 210, 0))
    _, c = label("belt", (26, 26, 29), .7, (120, 124, 132))
    words(c, "6 POINT", 34, white)

    def png(im):
        f = io.BytesIO()
        im.save(f, "PNG", optimize=True)
        return f.getvalue()

    return png(col), png(orm.resize((SIZE // 2, SIZE // 2)))
