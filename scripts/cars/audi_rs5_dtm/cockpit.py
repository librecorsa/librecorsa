"""The Class 1 cabin, after photographs of the RS 5 DTM's and the M4 DTM's and the 2019 technical regulations.

There is no dashboard: the driver sits in the bare carbon tub, far back (no part of the helmet ahead of x = 1.745 m,
its top under z = 1.000 m), behind an open wheel whose column carries the one display the regulations allow, a Bosch
DDU 10 (198 x 134 x 35 mm, a 7" 800 x 480 screen, ten LEDs on top and five down each side). Beside it stands the rear
camera's monitor, which replaces the interior mirror: it is MIRROR_0, and the game shows its live rear view on it. The
brake balance is a dial on a gold bracket over a pad of twenty lit keys, both turned to the driver; under them, on the
tunnel, the master switch and the extinguisher's trigger. Three pedals: the clutch is a foot clutch.

Geometry helpers, the seat's surface and the harness come from the LC-GT3 (lc_gt3_v2/lc_gt3_cockpit.py). Frames are
Blender's: +X the car's left, -Y the nose, +Z up, metres on the road.
"""
import math
import os

import numpy as np
from mathutils import Matrix, Vector

import lc_gt3_cockpit as CK
import lc_gt3_materials as MAT
from lc_gt3_cockpit import (XZ, YZ, _at_z, _densify, _simplify, _unit, _v, c_button, c_rotary, c_toggle, catmull, fillet_path, frame, g_bolt, g_box, g_cyl,
                            g_grid, g_loft, g_prism, g_rev, g_ribbon, g_shell, g_tube, lay_sheet, rot, rounded_rect, smooth_outline, tf, xf)

# The display, measured from the offer drawing in its operation manual (chapter 5): the LEDs stand two, six and two along
# the top and five down each side; x to the reader's right and z up from the case's centre
DDU = dict(at=(0.36, -0.205, 0.794), tilt=13.0, size=(0.198, 0.1338, 0.035), screen=(0.1524, 0.0914), screen_z=-0.0058,
           top_leds=((0.0045, 0.0572), (0.0135, 0.0571), (0.0225, 0.0568), (0.0384, 0.0556), (0.0474, 0.0548)),
           side_leds=(0.0892, (0.0404, 0.0315, 0.0225, 0.0135, 0.0044)), sensor=(0.0892, -0.0157))
# rpm at which each pair of top LEDs lights, and all of them flash: `RS5_DTM_SHIFT_RPM` for the middle gears. The live
# display has its own table for each gear
DDU_PAIRS = (7000, 7350, 7700, 8050, 8350)
MONITOR = dict(at=(0.118, -0.285, 0.798), screen=(0.1524, 0.0914))      # within 0.15 m of the centre line: see MIRROR_0
DIAL_AT, DIAL_N = (0.056, -0.078, 0.606), (0.40, 0.80, 0.44)
PAD_AT, PAD_N = (0.058, 0.030, 0.478), (0.34, 0.58, 0.74)
DASH_BAR = (-0.585, 0.665)              # (y, z) of the cage's bar under the scuttle
SIDE_X = 0.590                          # the tub's side walls
SILL = [(-0.90, 0.665), (-0.62, 0.660), (-0.36, 0.605), (0.0, 0.560), (0.35, 0.562), (0.62, 0.615), (0.87, 0.660)]


def sill_z(y):
    return float(np.interp(y, *zip(*SILL)))


# ---------------------------------------------------------------------------------------------------------------
# Materials and printed pictures
# ---------------------------------------------------------------------------------------------------------------
def palette(m):
    """m: v1.mat"""
    lit = dict(rough=0.2, emission=(0.1, 0.35, 0.4), emit_strength=1.2)
    return {
        "cage": m("interior_cage_tube", (0.150, 0.153, 0.160), rough=0.38),
        "tape": m("interior_tape_black", (0.012, 0.012, 0.013), rough=0.30),
        "yellow": m("interior_marker_yellow", (0.75, 0.47, 0.01), rough=0.45),
        "blue": m("interior_anodised_blue", (0.012, 0.075, 0.42), metallic=0.6, rough=0.35),
        "purple": m("interior_anodised_purple", (0.16, 0.012, 0.30), metallic=0.6, rough=0.35),
        "white": m("interior_marker_white", (0.62, 0.62, 0.60), rough=0.5),
        "fluid": m("interior_fluid_bottle", (0.30, 0.25, 0.15), rough=0.35),
        "pad_keys": m("cockpit_keypad", (0.02, 0.02, 0.02), **lit),
        "plate": m("cockpit_nameplate", (0.6, 0.6, 0.6), rough=0.4),
        "dial": m("cockpit_brake_dial", (0.02, 0.02, 0.02), rough=0.35),
        "legend_console": m("interior_legend_console", (0.02, 0.02, 0.022), rough=0.42),
        "label_wheel": m("steer_label_print", (0.02, 0.02, 0.022), rough=0.5),
        "page_dash": m("dash_lcd_page", (0.004, 0.004, 0.005), **lit),
        "monitor": m("rear_monitor_lcd", (0.004, 0.004, 0.005), **lit),
        "led_side": m("lc_rev_led_side", CK.REV_OFF["shift"], rough=0.25),
    }


SPECS = {
    "interior_tape_black": dict(color=(0.012, 0.012, 0.013), rough=0.30, metal=0.0),
    # the cage of the car in the photograph is steel under lacquer. No "steel" in its name: the game would brush it
    "interior_cage_tube": dict(color=(0.150, 0.153, 0.160), rough=0.38, metal=0.0),
}

# wheel controls, (x to the driver's left, z up) on its face: everything article 10.12b allows there and nothing else
COLUMN_X, COLUMN_Z = 0.0905, (0.034, 0.0105, -0.013, -0.0365)
WHEEL_COLUMNS = {1: (("RADIO", "yellow"), ("PIT", "tow"), ("FLASH", "blue"), ("< IND", "nut")),
                 -1: (("RESET", "yellow"), ("N", "tow"), ("DRINK", "blue"), ("IND >", "nut"))}
WHEEL_PLATE = ((0.050, 0.019, "ALS", "purple"), (-0.050, 0.019, "WIPER", "blue"), (0.050, -0.004, "SLOW", "yellow"), (-0.050, -0.004, "START", "tow"))
WHEEL_ROTARIES = ((0.031, -0.0255, "MAP", 40), (-0.031, -0.0255, "SPRAY", -50))
WHEEL_HORNS = {1: ("DRS", "blue"), -1: ("P2P", "tow")}
LABEL = (0.0128, 0.0042)
LABELS = dict(size=(0.28, 0.14), centre=(0.0, 0.01), px=(1600, 800))

KEYS = (("IGN", "green"), ("PAGE -", "pink"), ("PAGE +", "pink"), ("RESET", "pink"), ("DIM", "pink"),
        ("LIGHT", "white"), ("RAIN", "white"), ("FLASH", "white"), ("PIT LT", "white"), ("HAZ", "cyan"),
        ("WIPE 1", "white"), ("WIPE 2", "white"), ("WASH", "white"), ("SCREEN", "white"), ("FAN", "white"),
        ("< IND", "yellow"), ("DRINK", "white"), ("SPRAY", "white"), ("SERVO", "white"), ("IND >", "yellow"))
KEY_PITCH, KEY = 0.0235, 0.0185
PAD = (0.1240, 0.1005)
CONSOLE = (0.165, 0.285)                                              # the tunnel box's plate, across x along
MASTER, TRIGGER = (-0.034, 0.080), (0.036, -0.002)                    # on it, from its centre: x to the right, y forward
CONSOLE_TOGGLES = ((0.022, 0.108, "WARN LT"), (0.046, 0.108, "GEAR EM"), (0.022, 0.062, "RADIO"), (0.046, 0.062, "SCREEN"))
PLATE = (0.300, 0.188)
DIAL_R = 0.0265


def draw(out, tx):
    """Paints every printed or lit face into `out`; tx: the LC-GT3's texture maker, for its lettering. Returns the
    materials' specs"""
    from PIL import Image, ImageDraw
    S = 2
    word = tx._word
    white, dim, black = (240, 244, 246), (130, 140, 150), (0, 0, 0)

    def new(w, h, bg):
        im = Image.new("RGB", (w * S, h * S), bg)
        return im, ImageDraw.Draw(im)

    def save(im, name):
        path = os.path.join(out, name)
        im.resize((im.width // S, im.height // S), Image.LANCZOS).save(path, "PNG", optimize=True)
        return path

    # ---- the display: the race page of its live interface (src/lib/render/ddu10), a still until the game draws its own
    page = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ddu10_page.png")

    # ---- the rear camera's monitor, waiting for a picture (the game shows its live rear view here)
    im, d = new(640, 384, (6, 8, 10))
    for j in range(384 * S):
        c = int(8 + 16 * j / (384 * S))
        d.line([0, j, 640 * S, j], fill=(c, c + 2, c + 5))
    for x0, x1 in ((230, 60), (410, 580)):
        d.line([x0 * S, 190 * S, x1 * S, 372 * S], fill=(196, 160, 20), width=4 * S)
    for y, a, b in ((190, 230, 410), (250, 174, 466), (320, 109, 531)):
        d.line([a * S, y * S, b * S, y * S], fill=(150, 40, 34) if y > 300 else (110, 96, 24), width=3 * S)
    word(d, (24 * S, 30 * S), "REAR", 17 * S, (150, 160, 170), "lm")
    monitor = save(im, "display_rear.png")

    # ---- the pad's keys: each lit in its colour, its word in black
    tones = dict(green=(40, 214, 84), pink=(232, 62, 214), white=(206, 210, 246), cyan=(40, 206, 226), yellow=(250, 212, 24))
    k = 6000                                                            # pixels a metre
    im, d = new(int(PAD[0] * k), int(PAD[1] * k), (4, 4, 5))
    for i, (w, tone) in enumerate(KEYS):
        cx, cy = key_at(i)
        x, y = (cx + PAD[0] / 2) * k * S, (PAD[1] / 2 - cy) * k * S
        h = KEY * k * S / 2
        c = tones[tone]
        d.rounded_rectangle([x - h, y - h, x + h, y + h], radius=h * 0.25, fill=tuple(int(v * 0.42) for v in c))
        d.rounded_rectangle([x - h * 0.84, y - h * 0.84, x + h * 0.84, y + h * 0.84], radius=h * 0.2, fill=c)
        parts = w.split(" ") if " " in w and "<" not in w and ">" not in w else [w]
        if len(parts) == 2:
            word(d, (x, y - h * 0.30), parts[0], h * 0.34, (10, 10, 16))
            word(d, (x, y + h * 0.34), parts[1], h * 0.38, (10, 10, 16))
        else:
            word(d, (x, y), w, h * (0.34 if len(w) > 4 else 0.42), (10, 10, 16))
    keys = save(im, "keypad.png")

    # ---- the plate on the passenger's bulkhead: the car's number and name (no driver, no sponsor)
    k = 3000
    w, h = int(PLATE[0] * k), int(PLATE[1] * k)
    im, d = new(w, h, (238, 238, 234))
    q = S
    d.rounded_rectangle([10 * q, 10 * q, (w - 10) * q, (h - 10) * q], radius=26 * q, outline=(14, 14, 16), width=7 * q)
    for y in (0.30, 0.74):
        d.line([10 * q, h * y * q, (w - 10) * q, h * y * q], fill=(14, 14, 16), width=5 * q)
    d.line([w * 0.28 * q, 10 * q, w * 0.28 * q, h * 0.30 * q], fill=(14, 14, 16), width=5 * q)
    word(d, (w * 0.145 * q, h * 0.165 * q), "33", h * 0.15 * q, (14, 14, 16))
    word(d, (w * 0.635 * q, h * 0.165 * q), "RS 5 DTM", h * 0.115 * q, (14, 14, 16))
    word(d, (w * 0.5 * q, h * 0.52 * q), "LIBRECORSA", h * 0.17 * q, (206, 8, 22))
    word(d, (w * 0.5 * q, h * 0.862 * q), "CLASS 1   2019 / 2020", h * 0.082 * q, (14, 14, 16))
    plate = save(im, "nameplate.png")

    # ---- the brake balance dial: the front axle's share
    n = 512
    im, d = new(n, n, (8, 8, 9))
    c = n * S / 2
    for j in range(41):
        a = math.radians(-135 + 270 * j / 40)
        r0 = 0.94 - (0.17 if j % 10 == 0 else 0.11 if j % 5 == 0 else 0.07)
        d.line([c + math.sin(a) * c * r0, c - math.cos(a) * c * r0, c + math.sin(a) * c * 0.94, c - math.cos(a) * c * 0.94], fill=white, width=(7 if j % 10 == 0 else 4) * S)
        if j % 10 == 0:
            word(d, (c + math.sin(a) * c * 0.60, c - math.cos(a) * c * 0.60), str(50 + j // 2), c * 0.15, white)
    word(d, (c, c * 1.52), "% FRONT", c * 0.085, white)
    dial = save(im, "brake_dial.png")

    # ---- the tunnel box's plate: the master switch's blue triangle with its red spark, the extinguisher's red E
    k = 5000
    w, h = int(CONSOLE[0] * k), int(CONSOLE[1] * k)
    im, d = new(w, h, (15, 15, 17))

    def at(x, y):
        return (x / CONSOLE[0] + 0.5) * w * S, (0.5 - y / CONSOLE[1]) * h * S
    m = k * S
    for grow, col in ((1.0, white), (0.80, (16, 60, 178))):
        x, y = at(*MASTER)
        r = 0.024 * m * grow
        d.polygon([(x + r * math.sin(a), y - r * math.cos(a)) for a in (0, 2 * math.pi / 3, 4 * math.pi / 3)], fill=col)
    d.polygon([(x + dx * m, y + dy * m) for dx, dy in ((0.0015, -0.0125), (-0.0052, 0.0016), (-0.0010, 0.0010), (-0.0030, 0.0088), (0.0050, -0.0022), (0.0008, -0.0016))], fill=(222, 20, 24))
    x, y = at(*TRIGGER)
    r = 0.0215 * m
    d.ellipse([x - r, y - r, x + r, y + r], fill=(214, 16, 22))
    d.ellipse([x - r * 0.87, y - r * 0.87, x + r * 0.87, y + r * 0.87], fill=(240, 240, 238))
    word(d, (MASTER[0] * m + w * S / 2, at(0, MASTER[1] - 0.0225)[1]), "MASTER", 0.0032 * m, white)
    word(d, (TRIGGER[0] * m + w * S / 2, at(0, TRIGGER[1] - 0.0275)[1]), "FIRE", 0.0036 * m, (232, 52, 44))
    for tx_, ty_, w_ in CONSOLE_TOGGLES:
        word(d, at(tx_, ty_ - 0.0125), w_, 0.0021 * m, white)
    console = save(im, "legend_console.png")

    # ---- the wheel's labels, where their plates stand
    W, H = LABELS["px"]
    im, d = new(W, H, (12, 12, 13))
    kx = W * S / LABELS["size"][0]
    tone = {"yellow": ((250, 200, 20), black), "tow": ((200, 16, 22), white), "blue": ((20, 90, 200), white), "purple": ((110, 30, 170), white), "nut": ((16, 16, 18), white)}
    for x, z, w_, t in wheel_labels():
        px, py = (0.5 - (x - LABELS["centre"][0]) / LABELS["size"][0]) * W * S, (0.5 - (z - LABELS["centre"][1]) / LABELS["size"][1]) * H * S
        hw, hh = LABEL[0] / 2 * kx * 1.1, LABEL[1] / 2 * kx * 1.1
        bg, fg = tone[t]
        d.rectangle([px - hw, py - hh, px + hw, py + hh], fill=bg)
        word(d, (px, py), w_, min(0.0025 * kx, 0.0118 * kx / max(len(w_), 3) * 1.25), fg)
    px, py = W * S / 2, (0.5 - (0.0205 - LABELS["centre"][1]) / LABELS["size"][1]) * H * S
    word(d, (px, py), "33", 0.0105 * kx, white)
    labels = save(im, "legend_wheel.png")

    flat = dict(uv="sheet", metal=0.0)
    lit = dict(flat, color=(0.004, 0.004, 0.005), rough=0.2)
    return dict(SPECS, **{
        "dash_lcd_page": dict(lit, emit=page, emit_strength=1.6),
        "rear_monitor_lcd": dict(lit, emit=monitor, emit_strength=1.0),
        "cockpit_keypad": dict(lit, emit=keys, emit_strength=1.3),
        "cockpit_nameplate": dict(flat, map=plate, color=(0.6, 0.6, 0.6), rough=0.40),
        "cockpit_brake_dial": dict(flat, map=dial, color=(0.02, 0.02, 0.02), rough=0.30),
        "interior_legend_console": dict(flat, map=console, color=(0.02, 0.02, 0.022), rough=0.42),
        "steer_label_print": dict(flat, map=labels, color=(0.02, 0.02, 0.022), rough=0.5),
    })


def key_at(i):
    return (i % 5 - 2) * KEY_PITCH, (1.5 - i // 5) * KEY_PITCH


def wheel_labels():
    """[(x, z, word, tone)] of each label's centre on the wheel's face"""
    out = [(sgn * (COLUMN_X - 0.0184), z, w, t) for sgn in (1, -1) for z, (w, t) in zip(COLUMN_Z, WHEEL_COLUMNS[sgn])]
    out += [(x, z - 0.0112, w, t) for x, z, w, t in WHEEL_PLATE[:2]]
    out += [(x, z - 0.0112, w, t) for x, z, w, t in WHEEL_PLATE[2:]]
    out += [(x * 0.02, z + (0.0070 if w == "MAP" else -0.0010), w + (" <" if w == "MAP" else " >"), "nut") for x, z, w, _ in WHEEL_ROTARIES]
    return out


# ---------------------------------------------------------------------------------------------------------------
# Small parts
# ---------------------------------------------------------------------------------------------------------------
class Kit(CK.Kit):
    """The LC-GT3's collector, which can leave out some of its builders' groups"""
    skip = ()

    def add(self, mat, geo, M=None, angle=35, fit=None):
        if self.group in self.skip:
            return None
        return super().add(mat, geo, M, angle, fit)


def facing(origin, normal):
    """A panel's frame as the driver reads it: +Z out along `normal`, +X to the reader's right, +Y up the panel"""
    return frame(origin, normal, (-1, 0, 0))


def sheet(P, t, towards):
    """The open surface P[u, v] made a plate of thickness t, its front to the point `towards`"""
    P = np.asarray(P, float)
    n = np.cross(np.gradient(P, axis=0), np.gradient(P, axis=1))
    n /= np.maximum(np.linalg.norm(n, axis=2, keepdims=True), 1e-9)
    n[np.einsum("uvk,uvk->uv", n, np.asarray(towards) - P) < 0] *= -1
    return g_shell(P, n, t)


def duct(path, outline, wall=0.004, mouth=0.07, up=(0, 0, 1), scale=None):
    """A duct along `path` with the section `outline` (across, up), its far end open: (its shell, its dark throat)"""
    path, outline = np.asarray(path, float), np.asarray(outline, float)
    t = np.gradient(path, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    side = np.cross(t, up)
    side /= np.linalg.norm(side, axis=1, keepdims=True)
    top = np.cross(side, t)
    sc = np.ones(len(path)) if scale is None else np.asarray(scale, float)

    def ring(i, shrink, back=0.0):
        o = outline * sc[i]
        o = o * (1 - shrink / np.abs(o).max(0))
        return path[i] - t[i] * back + o[:, :1] * side[i] + o[:, 1:] * top[i]
    rings = [ring(i, 0.0) for i in range(len(path))] + [ring(-1, wall), ring(-1, wall, mouth)]
    return g_loft(rings), g_loft([ring(-1, wall + 0.0008, mouth - 0.012), ring(-1, wall + 0.0008, mouth - 0.009)])


HOSE_ANGLE = 80                                                       # no other part has it, so the hose is a mesh of its own


def hose(path, r, ribs=0.0026, per=0.0056, segs=14):
    """A ribbed hose: a ring every `per` metres, in and out"""
    P = catmull(np.asarray(path, float), 24)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    q = np.linspace(0, s[-1], max(int(s[-1] / per) | 1, 5))
    P = np.stack([np.interp(q, s, P[:, i]) for i in range(3)], 1)
    return g_tube(P, r + ribs * np.cos(np.arange(len(P)) * math.pi) * 0.5, segs)


def plug(k, M, r=0.011, boot=0.034, mark="yellow", loom=None, thick=None):
    """A round motorsport connector on a panel: flange, shell, its marker band and boot, and the cable from it"""
    k.add("nut", g_box((r * 3.0, r * 3.0, 0.0025), 0.0008), M)
    k.add("nut", g_rev([(0.001, r * 1.12), (0.007, r * 1.12), (0.008, r * 1.28), (0.017, r * 1.28), (0.018, r), (0.021, r)], 16, flute=(16, 0.0005, 0.0078, 0.0172)), M)
    if mark:
        k.add(mark, g_rev([(0.0205, r * 1.02), (0.0275, r * 1.02), (0.0275, 0.0)], 16), M)
    k.add("boot", g_rev([(0.0265, r * 0.96), (boot, r * 0.80), (boot + 0.012, r * 0.55), (boot + 0.012, 0.0)], 12), M)
    if loom is not None:
        a = tf(M, [(0, 0, boot + 0.004), (0, 0, boot + 0.03)])
        k.add("boot", g_tube(catmull(np.array([a[0], a[1], *loom]), 6), thick or r * 0.46, 8), angle=60)


def bolts(k, M, pts, r=0.0035, h=0.0025):
    for x, y in pts:
        k.add("nut", g_bolt(r, h), M @ xf((x, y, 0)))


def corners(w, h):
    return [(sx * w / 2, sy * h / 2) for sx in (-1, 1) for sy in (-1, 1)]


# ---------------------------------------------------------------------------------------------------------------
# The tub: floor, tunnel, sides, scuttle and bulkheads, all bare carbon
# ---------------------------------------------------------------------------------------------------------------
def build_tub(k, fit):
    k.group = "tub"
    fz, tz = CK.FLOOR_Z, CK.TUNNEL_Z
    yf, yr = CK.FIREWALL_Y, CK.BULKHEAD_Y
    k.add("interior", g_box((1.18, yr - yf + 0.02, 0.02)), xf((0, (yr + yf) / 2, fz - 0.01)))
    k.add("interior", g_prism([(-0.112, fz - 0.005), (0.112, fz - 0.005), (0.088, tz), (-0.088, tz)], -yr, -yf, bevel=0.016, segs=3), xf(R=XZ), angle=50)
    ys = np.linspace(yf, yr - 0.005, 22)
    for s in (1, -1):
        # the side: up from the floor, over the sill's round edge and out to the door
        P = [[(s * x, y, z) for x, z in ((0.572, fz), (0.584, 0.28), (SIDE_X, sill_z(y) - 0.085), (SIDE_X + 0.004, sill_z(y) - 0.045), (SIDE_X + 0.016, sill_z(y) - 0.017),
                                         (SIDE_X + 0.040, sill_z(y) - 0.002), (SIDE_X + 0.085, sill_z(y)), (0.758, sill_z(y) - 0.004), (0.776, sill_z(y) - 0.018), (0.782, sill_z(y) - 0.05))]
             for y in ys]
        k.add("interior", sheet(P, 0.006, (0, 0, 0.9)), angle=50)
        # the door's seal along the sill, and its two catches
        k.add("boot", g_tube([(s * 0.742, y, sill_z(y) + 0.001) for y in np.linspace(-0.56, 0.70, 24)], 0.0055, 8), angle=60)
        for y in (-0.30, 0.42):
            M = frame((s * 0.690, y, sill_z(y)), (0, 0, 1), (1, 0, 0))
            k.add("nut", g_rev([(0.0, 0.020), (0.003, 0.0195), (0.0045, 0.012), (0.0045, 0.0085), (0.0015, 0.0075), (0.0015, 0.0)], 20), M)
    # firewall in front of the driver's feet, and the footwell's inner side
    k.add("interior", g_box((0.52, 0.016, 0.64), 0.004), xf((0.345, yf - 0.004, fz + 0.31)))
    k.add("interior", g_box((0.012, 0.29, 0.56), 0.004), xf((0.100, -0.785, fz + 0.27)))
    # the passenger's bulkhead stands nearer: a slope down from the scuttle to the cage's bar, then a wall to the floor
    prof = [(-0.735, 0.792), (-0.712, 0.788), (-0.700, 0.775), (-0.640, 0.700), (-0.628, 0.672), (-0.634, 0.640), (-0.652, 0.615), (-0.660, 0.585), (-0.656, 0.36), (-0.650, fz)]
    P = [[(x, y, z) for y, z in prof] for x in np.linspace(-0.586, 0.106, 12)]
    k.add("interior", sheet(P, 0.008, (0, 0.6, 0.9)), angle=40)
    # its recessed panels: one in the slope, one round the plate
    a, b = np.array(prof[2]), np.array(prof[3])
    n = _unit(np.array([0.0, (a - b)[1], -(a - b)[0]]))
    n = n if n[1] > 0 else -n
    c = (a + b) / 2
    M = facing((-0.330, c[0], c[1]), n)
    k.add("carbon", g_prism(rounded_rect(0.40, 0.062, 0.012), 0.0, 0.0025, bevel=0.001), M)
    bolts(k, M @ xf((0, 0, 0.0025)), [(x, y) for x in (-0.188, -0.063, 0.063, 0.188) for y in (-0.024, 0.024)], 0.0030, 0.0016)
    M = facing((-0.335, -0.6575, 0.415), (0.10, 0.99, 0.02))
    k.add("black", g_prism(rounded_rect(0.360, 0.270, 0.016), 0.0, 0.003, bevel=0.0012), M)
    k.add("plate", g_prism(rounded_rect(PLATE[0], PLATE[1], 0.010), 0.003, 0.0045), M @ xf(R=rot("z", -3)))
    lay_sheet("cockpit_nameplate", M @ xf(R=rot("z", -3)), PLATE)
    bolts(k, M @ xf((0, 0, 0.003)), corners(0.334, 0.244), 0.004, 0.002)
    # pressed ribs down the wall by the footwell
    for x in (-0.13, -0.545):
        k.add("interior", g_box((0.030, 0.012, 0.40), 0.005), xf((x, -0.650, 0.36)))


def lip_y(x):
    """The scuttle's rear edge: over the column on the driver's side, back under the screen's foot on the passenger's"""
    t = float(np.clip((x + 0.16) / 0.22, 0, 1))
    return -0.715 + 0.225 * t * t * (3 - 2 * t)


def build_scuttle(k, fit):
    """The carbon shelf under the windscreen, the demister's slots at the glass, and the two air ducts to the driver"""
    k.group = "scuttle + ducts"
    zt = CK.DASH_Z
    rings = []
    for x in np.r_[np.linspace(-0.80, -0.20, 9), np.linspace(-0.14, 0.12, 8), np.linspace(0.20, 0.80, 9)]:
        yl, yf = lip_y(x), CK.dash_front_y(x)
        prof = [(y, zt + 0.006 * math.sin(math.pi * (y - yl) / (yf - yl)) - 0.45 * max(0.0, -0.98 - y)) for y in np.linspace(yf, yl - 0.03, 7)]
        prof += [(yl - 0.012, zt - 0.003), (yl - 0.003, zt - 0.011), (yl, zt - 0.022), (yl - 0.006, zt - 0.032), (yl - 0.022, zt - 0.036), (yf + 0.05, zt - 0.050)]
        rings.append([(x, y, z) for y, z in prof])
    V, F = g_grid(np.array(rings))
    k.add("interior", (fit.clamp(V, 0.012), F), angle=50)
    for x in (-0.46, 0.0, 0.40):
        y = CK.dash_front_y(x) + 0.10
        M = xf((x, y, zt + 0.004))
        k.add("black", g_prism(rounded_rect(0.26, 0.026, 0.010), 0.0, 0.004, bevel=0.0015), M, fit=0.008)
    # the passenger side's: out of the scuttle by the centre line, over the bar, its end taped up behind the wheel
    sec = rounded_rect(0.092, 0.054, 0.016, n=4)
    path = catmull(np.array([(-0.47, -0.735, 0.808), (-0.34, -0.610, 0.812), (-0.205, -0.460, 0.798), (-0.085, -0.310, 0.764), (0.018, -0.185, 0.722), (0.078, -0.112, 0.698)]), 6)
    shell, throat = duct(path, sec, scale=np.linspace(1.12, 0.92, len(path)))
    k.add("tape", shell, angle=50)
    k.add("void", throat)
    q = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
    for at in (0.20, 0.215, 0.40, 0.52, 0.53):                          # tape ends standing a hair proud
        i = int(np.argmin(abs(q - at)))
        j = min(i + 1, len(path) - 1)
        k.add("tape", duct([path[i - 1] * 0.75 + path[i] * 0.25, path[i], path[j]], sec * np.interp(at, q, np.linspace(1.12, 0.92, len(path))) * 1.022, mouth=0.004)[0], angle=50)
    # the driver's side: a folded carbon duct along the door, its six-sided mouth beside the wheel
    six = np.array([(-0.050, -0.012), (-0.028, -0.036), (0.030, -0.036), (0.052, -0.012), (0.052, 0.014), (0.032, 0.036), (-0.030, 0.036), (-0.050, 0.014)])
    path = catmull(np.array([(0.650, -0.700, 0.772), (0.632, -0.560, 0.772), (0.612, -0.420, 0.768), (0.596, -0.300, 0.764), (0.584, -0.225, 0.762)]), 5)
    shell, throat = duct(path, six, wall=0.0025, mouth=0.09, scale=np.linspace(0.92, 1.0, len(path)))
    k.add("carbon", shell, angle=25)
    k.add("void", throat)
    k.add("carbon", g_loft([[p + (path[-1] - path[-2]) / np.linalg.norm(path[-1] - path[-2]) * d for p in _ring(path, -1, six * 1.05)] for d in (-0.020, 0.0)]), angle=25)
    for z in (-0.026, 0.026):
        k.add("nut", g_bolt(0.0042, 0.0025), frame((0.5325, -0.262, 0.764 + z * 0.6), (-1, 0, 0)))
    # the helmet's air: a ribbed hose from that duct up the cage's front leg to the roof, down to the driver's shoulder
    return path


def _ring(path, i, outline, up=(0, 0, 1)):
    t = _unit(path[i] - path[i - 1])
    side = _unit(np.cross(t, up))
    top = np.cross(side, t)
    return path[i] + outline[:, :1] * side + outline[:, 1:] * top


# ---------------------------------------------------------------------------------------------------------------
# Column, display and monitor
# ---------------------------------------------------------------------------------------------------------------
def column_axis(v1):
    t = math.radians(v1.STEER_TILT_DEG)
    return np.array(v1.STEER_PIVOT[:]), _v(0.0, -math.cos(t), -math.sin(t))


def build_column(k, v1):
    k.group = "column + display"
    DX = v1.DRIVER_X
    piv, col = column_axis(v1)
    M = frame(piv, col, (1, 0, 0))                                      # +Z down the column, from the wheel's face
    k.add("black", g_rev([(0.150, 0.0), (0.150, 0.0262), (0.160, 0.0285), (0.205, 0.0285), (0.212, 0.0245), (0.395, 0.0245), (0.402, 0.031), (0.440, 0.031), (0.446, 0.0245), (0.90, 0.0245)], 24), M, angle=40)
    for z in (0.168, 0.196):
        k.add("nut", g_rev([(z - 0.003, 0.0290), (z + 0.003, 0.0290)], 24), M)
    # its hanger: two carbon cheeks from the cage's bar
    y0, z0 = DASH_BAR
    at = lambda s: piv + col * s
    for s in (1, -1):
        p, q = at(0.36), at(0.56)
        plate = [(p[1], p[2] - 0.022), (p[1], p[2] + 0.030), (p[1] - 0.05, p[2] + 0.052), (y0 + 0.018, z0 + 0.022), (y0 - 0.022, z0 + 0.024), (q[1] - 0.03, q[2] + 0.02), (q[1] - 0.02, q[2] - 0.026)]
        k.add("carbon", g_prism(smooth_outline(plate, 3), DX + s * 0.036 - 0.0025, DX + s * 0.036 + 0.0025), xf(R=YZ))
        for y, z in ((p[1] - 0.02, p[2] + 0.01), (q[1] + 0.02, q[2]), (y0, z0 - 0.034)):
            k.add("nut", g_bolt(0.0048, 0.0035), frame((DX + s * 0.0385, y, z), (s, 0, 0)))
    # ---- the display on its horseshoe
    a = math.radians(DDU["tilt"])
    c = _v(*DDU["at"])
    Md = facing(c, (0, math.cos(a), math.sin(a)))
    w, h, dep = DDU["size"]
    top = lambda x: h / 2 - 0.0105 * (x / (w / 2)) ** 2                 # its upper edge is a shallow arch
    half = [(0.0, top(0)), (0.03, top(0.03)), (0.06, top(0.06)), (0.080, top(0.080)), (w / 2 - 0.007, top(w / 2 - 0.007) - 0.001), (w / 2, top(w / 2) - 0.010), (w / 2, -0.031), (w / 2 - 0.0076, -h / 2 + 0.005), (w / 2 - 0.0105, -h / 2 + 0.0012), (w / 2 - 0.015, -h / 2), (0.0, -h / 2)]
    out = CK._mirror_outline(half)
    k.add("black", g_prism(out, -dep, -0.002, bevel=0.004, segs=2), Md, angle=50)
    k.add("trim", g_prism(v1.offset_poly(out, -0.0035), -0.002, 0.0), Md)
    CK.c_page(k, Md @ xf((0, DDU["screen_z"], 0.0002)), DDU["screen"], "page_dash", "dash_lcd_page")
    # its carbon hood
    arch = [(x, top(x)) for x in np.linspace(-w / 2 + 0.010, w / 2 - 0.010, 13)]
    line = [(-w / 2 - 0.003, -h / 2 + 0.030), (-w / 2 - 0.003, top(w / 2) - 0.012)] + [(x, z + 0.004) for x, z in arch] + [(w / 2 + 0.003, top(w / 2) - 0.012), (w / 2 + 0.003, -h / 2 + 0.030)]
    P = [[(x, z, d) for d in (-0.050, -0.02, 0.016)] for x, z in line]
    V, F = sheet(P, -0.003, (0, 0, 0))
    k.add("carbon", (V, F), Md, angle=40)
    leds = []
    lamp = g_box((0.0055, 0.0019, 0.0014), 0.0004)
    row = [(-x, z) for x, z in reversed(DDU["top_leds"])] + list(DDU["top_leds"])
    for i, (x, z) in enumerate(row):                                    # ten along the top, lit from the reader's left
        leds.append((f"REVLED_DDU_{i:02d}", lamp, Md @ xf((x, z, 0.0004)), i))
    side_x, side_z = DDU["side_leds"]
    for s in (-1, 1):
        for j, z in enumerate(side_z):                                  # and five down each side
            leds.append((f"REVLED_DDU_{'L' if s < 0 else 'R'}{j}", lamp, Md @ xf((s * side_x, z, 0.0004)), None))
    k.add("glass", g_rev([(-0.001, 0.0028), (0.0003, 0.0028), (0.0003, 0.0)], 20), Md @ xf((*DDU["sensor"], 0.0)))
    hi = CK.REV_RANGE[1]
    for name, geo, Mi, i in leds:
        band = "shift" if i is None else ("green", "green", "yellow", "yellow", "red")[i // 2]
        o = v1.mesh_from(name, tf(Mi, geo[0]), geo[1], k.pal["led_side"] if i is None else rev_material(v1, k.pal, band))
        v1.shade_smooth(o, 35)
        CK.REV_LEDS.append(dict(node=name, rpm=int(hi) if i is None else DDU_PAIRS[i // 2], color=CK._linear(CK.REV_SRGB[band])))
        k.loose.append(o)
    # the horseshoe: a carbon plate up both sides of the column to the display's back, slotted for its height
    b = at(0.262)
    Mb = frame(b, -col, (-1, 0, 0))
    shoe = [(0.040, -0.034), (0.050, 0.0), (0.066, 0.050), (0.078, 0.100), (0.060, 0.104), (0.046, 0.060), (0.034, 0.030), (0.0, 0.033)]
    k.add("carbon", g_prism(CK._mirror_outline([(0.0, -0.038), (0.030, -0.040)][::1] + shoe), -0.006, 0.006, bevel=0.002), Mb, angle=40)
    for s in (-1, 1):
        for j in range(4):
            k.add("nut", g_bolt(0.0040, 0.003), Mb @ xf((s * (0.048 + 0.0062 * j), 0.036 + 0.018 * j, 0.006)))
        k.add("nut", g_box((0.012, 0.040, 0.004), 0.0012), frame(tf(Md, [(s * 0.060, -0.02, -dep - 0.002)])[0], tf(Md, [(0, 0, 1)])[0] - c, (1, 0, 0)))
    # the cable from the wheel: a coil beside the column, its plug on the horseshoe
    p0, p1 = piv + col * 0.118 + _v(-0.040, 0, -0.018), piv + col * 0.292 + _v(-0.082, 0, 0.004)
    path = np.array([p0 + (p1 - p0) * f + _v(-0.006, 0, -0.034) * math.sin(math.pi * f) for f in np.linspace(0, 1, 190)])
    t = np.gradient(path, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    u = np.cross(t, _v(1, 0, 0)); u /= np.linalg.norm(u, axis=1, keepdims=True)
    w_ = np.cross(t, u)
    ang = np.linspace(0, 2 * math.pi * 19, len(path))[:, None]
    env = 0.0085 * np.clip(np.minimum(np.linspace(0, 12, len(path)), np.linspace(12, 0, len(path))), 0, 1)[:, None]
    k.add("boot", g_tube(path + env * (np.cos(ang) * u + np.sin(ang) * w_), 0.0021, 5), angle=70)
    plug(k, frame(p1 + _v(-0.001, -0.040, -0.004), (0, 1, 0.1)), r=0.0070, boot=0.030)
    k.add("nut", g_box((0.030, 0.004, 0.030), 0.001), xf(p1 + _v(0.006, -0.042, -0.004)))


def rev_material(v1, pal, band):
    key = "rev_led_" + band
    if key not in pal:
        pal[key] = v1.mat("lc_rev_led_" + band, CK.REV_OFF[band], rough=0.25)
    return pal[key]


def build_monitor(k, v1):
    """The rear camera's monitor (LB20-030). MIRROR_0 is its screen: the game turns the reflection of a mirror this
    near to the centre line straight back, which is what the camera shows"""
    k.group = "monitor"
    c = _v(*MONITOR["at"])
    n = _unit(np.array(CK.EYE) - c)
    n = _unit(_v(n[0] * 0.8, n[1], n[2] * 0.75))
    M = facing(c, n)
    w, h = MONITOR["screen"]
    k.add("black", g_prism(rounded_rect(w + 0.026, h + 0.030, 0.007), -0.026, -0.001, bevel=0.003, segs=2), M, angle=50)
    k.add("trim", g_prism(rounded_rect(w + 0.016, h + 0.020, 0.004), -0.001, 0.0), M)
    for j in range(5):
        k.add("boot", g_cyl(0.0028, 0.0016, 10), M @ xf((-0.030 + 0.015 * j, -h / 2 - 0.0062, 0.0)))
    V, F = g_prism(rounded_rect(w, h, 0.0015, n=1), 0.0002, 0.0008)
    o = v1.mesh_from("MIRROR_0", tf(M, V), F, k.pal["monitor"])
    lay_sheet("rear_monitor_lcd", M, (w, h))
    k.loose.append(o)
    # its arm: a ball joint on the back, a tube down to the cage's bar
    back = tf(M, [(0, 0.0, -0.032)])[0]
    foot = _v(0.112, DASH_BAR[0], DASH_BAR[1])
    k.add("nut", g_rev([(-0.014, 0.0), (-0.010, 0.010), (0.0, 0.014), (0.010, 0.010), (0.014, 0.0)], 14), xf(back))
    k.add("black", g_tube(fillet_path([back, back + _v(0, -0.05, -0.012), foot + _v(0, 0.03, 0.06), foot], 0.03, 4), 0.0085, 10))
    k.add("nut", g_cyl(CK.TUBE_R + 0.005, 0.026, 18, bevel=0.002, z0=-0.013), frame(foot, (1, 0, 0)))
    side = tf(M, [(w / 2 + 0.012, 0.012, -0.013)])[0]
    r = _unit(tf(M, [(1, 0, 0)])[0] - c)
    plug(k, frame(side, r), r=0.0058, boot=0.024, mark=None, loom=[side + r * 0.055 + _v(0, -0.03, -0.02), side + _v(-0.03, -0.12, -0.05), _v(0.02, DASH_BAR[0] + 0.02, DASH_BAR[1] + 0.01)])


# ---------------------------------------------------------------------------------------------------------------
# Brake balance, key pad and the tunnel's box
# ---------------------------------------------------------------------------------------------------------------
def build_controls(k, v1):
    k.group = "controls"
    tz = CK.TUNNEL_Z
    # two carbon plates stand on the tunnel and carry the dial and the pad between them
    fin = [(-0.350, tz - 0.01), (0.120, tz - 0.01), (0.122, 0.368), (0.092, 0.420), (0.050, 0.452), (0.002, 0.520), (-0.044, 0.560), (-0.070, 0.622), (-0.100, 0.660), (-0.140, 0.668), (-0.172, 0.645),
           (-0.190, 0.560), (-0.215, 0.470), (-0.350, 0.400)]
    for x in (0.004, 0.106):
        k.add("carbon", g_prism(fin, x - 0.003, x + 0.003, bevel=0.0015), xf(R=YZ), angle=40)
        for y, z, r in ((-0.29, 0.350, 0.022), (-0.20, 0.385, 0.026), (-0.13, 0.475, 0.030), (-0.055, 0.40, 0.030)):      # holes to lighten them, edged
            for s in (-1, 1):
                k.add("void", g_cyl(r, 0.0006, 20), frame((x + s * 0.0030, y, z), (s, 0, 0)))
                k.add("carbon", g_rev([(0.0, r + 0.003), (0.0012, r + 0.002), (0.0012, r), (0.0, r)], 20), frame((x + s * 0.0030, y, z), (s, 0, 0)))
    k.add("carbon", g_box((0.104, 0.004, 0.060)), xf((0.055, -0.205, 0.49), rot("x", 12)))
    # ---- the pad of keys
    M = facing(PAD_AT, PAD_N)
    k.add("black", g_prism(rounded_rect(PAD[0] + 0.012, PAD[1] + 0.012, 0.007), -0.020, 0.0, bevel=0.002), M, angle=50)
    k.add("carbon", g_prism(rounded_rect(PAD[0] + 0.030, PAD[1] + 0.030, 0.010), -0.024, -0.020, bevel=0.001), M)
    for i in range(len(KEYS)):
        x, y = key_at(i)
        k.add("pad_keys", g_prism(rounded_rect(KEY, KEY, 0.0028, n=2), 0.0, 0.0036, bevel=0.0010), M @ xf((x, y, 0)), angle=50)
    lay_sheet("cockpit_keypad", M, PAD)
    bolts(k, M, corners(PAD[0] + 0.004, PAD[1] + 0.004), 0.0022, 0.0012)
    base = tf(M, [(0, 0, -0.024)])[0]
    k.add("carbon", g_box((0.098, 0.05, 0.05), 0.006), frame(base + (np.array([0.055, 0.0, 0.44]) - base) * 0.55, _unit(np.array(PAD_N)), (-1, 0, 0)))
    # ---- the balance adjuster: a knurled drum behind its dial on a gold fork, its cable away under the scuttle
    M = facing(DIAL_AT, DIAL_N)
    k.add("nut", g_rev([(-0.006, DIAL_R + 0.0015), (0.0035, DIAL_R + 0.0015), (0.0045, DIAL_R), (0.0045, DIAL_R - 0.0012), (0.0015, DIAL_R - 0.0014)], 36), M)
    k.add("dial", g_cyl(DIAL_R - 0.0010, 0.0014, 36), M)
    lay_sheet("cockpit_brake_dial", M, (2 * DIAL_R, 2 * DIAL_R))
    hand = -135 + 270 * (58.5 - 50) / 20
    Mn = M @ xf((0, 0, 0.0030), rot("z", -hand))
    k.add("tow", g_prism([(-0.0011, -0.006), (0.0011, -0.006), (0.0005, 0.0205), (-0.0005, 0.0205)], -0.0004, 0.0004), Mn)
    k.add("black", g_cyl(0.0032, 0.0016, 14), M @ xf((0, 0, 0.0030)))
    k.add("nut", g_rev([(-0.006, 0.0), (-0.006, 0.0225), (-0.012, 0.0235), (-0.014, 0.0305), (-0.040, 0.0305), (-0.042, 0.024), (-0.052, 0.020), (-0.052, 0.0)], 48, flute=(24, 0.0016, -0.0395, -0.0145)), M, angle=30)
    k.add("purple", g_rev([(-0.052, 0.0), (-0.052, 0.013), (-0.066, 0.013), (-0.066, 0.0)], 18), M)
    for s in (-1, 1):                                                   # the fork's arms and the ears over the dial
        arm = [(s * x, y) for x, y in ((0.036, 0.006), (0.044, 0.012), (0.049, 0.034), (0.041, 0.040), (0.0375, 0.026), (0.0335, 0.012), (0.0335, -0.020), (0.030, -0.040), (0.036, -0.044), (0.041, -0.022))]
        k.add("caliper", g_prism(smooth_outline(arm, 2), -0.026, -0.021), M, angle=40)
        k.add("nut", g_bolt(0.0040, 0.003), M @ xf((s * 0.0375, -0.012, -0.021)))
        k.add("caliper", g_box((0.005, 0.020, 0.030), 0.0015), M @ xf((s * 0.0355, -0.036, -0.036)))
    k.add("caliper", g_box((0.076, 0.006, 0.030), 0.0015), M @ xf((0, -0.0445, -0.036)))
    k.add("yellow", g_prism([(-0.0035, -0.010), (0.0035, -0.010), (0.0035, 0.002), (0.0075, 0.002), (0.0, 0.012), (-0.0075, 0.002), (-0.0035, 0.002)], 0.0, 0.0008), M @ xf((0.0, 0.0405, -0.0235)))
    k.add("black", g_prism(rounded_rect(0.024, 0.030, 0.004), -0.0265, -0.0236, bevel=0.0008), M @ xf((0.0, 0.0405, 0.0)))
    end = tf(M, [(0, 0, -0.066)])[0]
    k.add("boot", g_tube(catmull(np.array([end, end + _v(-0.01, -0.05, -0.02), _v(0.050, -0.30, 0.56), _v(0.115, -0.52, 0.50), _v(0.190, -0.66, 0.36)]), 8), 0.0052, 8), angle=60)
    # ---- the box on the tunnel
    yc, hw, hl = 0.268, CONSOLE[0] / 2 + 0.006, CONSOLE[1] / 2 + 0.006
    ring = lambda z, g: [(x + 0.018, y + yc, z + 0.018 * (-(y) / hl)) for x, y in rounded_rect(2 * (hw + g), 2 * (hl + g), 0.020, n=4)]
    k.add("interior", g_loft([ring(tz - 0.02, 0.010), ring(0.378, 0.004), ring(0.384, 0.0), ring(0.386, -0.004)]), angle=50)
    M = facing((0.018, yc, 0.3862), (0, 0.018 / hl, 1))
    k.add("legend_console", g_prism(rounded_rect(CONSOLE[0], CONSOLE[1], 0.014), 0.0, 0.0015), M)
    lay_sheet("interior_legend_console", M, CONSOLE)
    M = M @ xf((0, 0, 0.0015))
    bolts(k, M, corners(CONSOLE[0] - 0.014, CONSOLE[1] - 0.014) + [(-CONSOLE[0] / 2 + 0.007, 0), (CONSOLE[0] / 2 - 0.007, 0)], 0.0028, 0.0018)
    c_toggle(k, M @ xf((MASTER[0], MASTER[1] + 0.034, 0)), lean=-20)
    k.add("tow", g_rev([(0.0, 0.0145), (0.004, 0.0145), (0.0095, 0.0125), (0.0115, 0.008), (0.0115, 0.0)], 24), M @ xf((TRIGGER[0] + 0.0, TRIGGER[1], 0)) @ xf(scale=(0.42, 0.42, 1.0)))
    for x, y, _ in CONSOLE_TOGGLES:
        c_toggle(k, M @ xf((x, y, 0)), lean=16)
    # behind them: two sockets with their caps on and a phone-sized blank
    for x in (-0.040, 0.0, 0.040):
        k.add("nut", g_rev([(0.0, 0.0145), (0.003, 0.0145), (0.003, 0.0125), (0.010, 0.0125)], 20), M @ xf((x, -0.088, 0)))
        k.add("black", g_rev([(0.010, 0.0138), (0.020, 0.0138), (0.0215, 0.0125), (0.0215, 0.0)], 20, flute=(14, 0.0006, 0.0105, 0.0195)), M @ xf((x, -0.088, 0)))
    # ---- three fluid bottles on the plates' outer side, over the clutch and brake lines
    for j in range(3):
        c = _v(0.1335, -0.305 + 0.048 * j, 0.320 + 0.012 * j)
        k.add("fluid", g_rev([(0.0, 0.0), (0.0, 0.0165), (0.003, 0.0185), (0.050, 0.0185), (0.054, 0.0170), (0.054, 0.0)], 20), xf(c))
        k.add("white", g_rev([(0.040, 0.0188), (0.0555, 0.0188), (0.0555, 0.0)], 20), xf(c))
        k.add("black", g_rev([(0.055, 0.0205), (0.069, 0.0205), (0.071, 0.0190), (0.071, 0.0)], 24, flute=(18, 0.0006, 0.0555, 0.0685)), xf(c))
        k.add("boot", g_rev([(0.024, 0.0194), (0.030, 0.0194)], 20), xf(c))
        k.add("nut", g_box((0.012, 0.024, 0.014), 0.002), xf(c + _v(-0.021, 0, 0.027)))
        k.add("boot", g_tube(catmull(np.array([c, c + _v(0.0, -0.01, -0.05), _v(0.150, -0.42, 0.20), _v(0.20 + 0.02 * j, -0.52, 0.18)]), 6), 0.0042, 8), angle=60)


# ---------------------------------------------------------------------------------------------------------------
# Seat, harness, pedals
# ---------------------------------------------------------------------------------------------------------------
# the seat is the tub itself, its foam cut to the driver: the LC-GT3's surface with higher sides
SEAT = [(-0.240, 0.178, 0.150, 0.196, 0.060, 0.000), (-0.195, 0.222, 0.155, 0.202, 0.100, 0.002), (-0.020, 0.196, 0.150, 0.206, 0.165, 0.004), (0.165, 0.166, 0.140, 0.206, 0.235, 0.006),
        (0.272, 0.186, 0.135, 0.204, 0.250, 0.006), (0.322, 0.300, 0.130, 0.202, 0.205, 0.006), (0.372, 0.500, 0.130, 0.208, 0.165, 0.006), (0.408, 0.660, 0.150, 0.222, 0.180, 0.006),
        (0.418, 0.780, 0.140, 0.222, 0.170, 0.006), (0.398, 0.862, 0.100, 0.172, 0.180, 0.008), (0.350, 0.930, 0.088, 0.152, 0.285, 0.006), (0.330, 1.000, 0.088, 0.152, 0.295, 0.006),
        (0.324, 1.058, 0.084, 0.148, 0.240, 0.006), (0.338, 1.090, 0.070, 0.128, 0.100, 0.002)]


def build_seat(k, v1, fit):
    seat = CK.build_seat(k, v1, fit)
    DX = v1.DRIVER_X
    k.group = "leg supports"
    # a foam roll outside each thigh, up to the wheel, its seams stitched in red
    for s in (1, -1):
        ys = np.linspace(0.215, -0.330, 13)
        f = np.linspace(0, 1, 13)
        xo = DX + s * (0.190 - 0.012 * f)
        zt = np.interp(f, (0, 0.35, 0.75, 1.0), (0.400, 0.452, 0.482, 0.440))
        half = np.interp(f, (0, 0.10, 0.85, 1.0), (0.022, 0.030, 0.031, 0.016))
        rings, seams = [], ([], [])
        for y, x, z, a in zip(ys, xo, zt, half):
            low = 0.190
            sec = [(-a * 0.92, low), (-a, z - 0.055), (-a * 0.94, z - 0.020), (-a * 0.66, z - 0.005), (-a * 0.25, z), (a * 0.25, z), (a * 0.66, z - 0.005), (a * 0.94, z - 0.020), (a, z - 0.055), (a * 0.92, low)]
            rings.append([(x + p, y, q) for p, q in sec])
            for sm, p in zip(seams, (sec[3], sec[6])):
                sm.append((x + p[0], y, p[1] + 0.0004))
        k.add("seat", g_loft(rings), angle=60)
        for sm in seams:
            P = catmull(np.array(sm[1:-1]), 6)
            for i in range(0, len(P) - 1, 2):                           # stitches, not a line
                k.add("belt", g_tube(P[i:i + 2], 0.0011, 4))
    # yellow pull tabs on the lap and shoulder straps
    k.group = "harness"
    for s in (1, -1):
        for u, v, turn in ((6.35, 4 + s * 0.90, 0), (3.12, 4 + s * 1.65, 90)):
            M = seat.frame(u, v, lift=0.034) @ xf(R=rot("z", turn))
            k.add("yellow", g_ribbon(catmull(np.array([tf(M, [p])[0] for p in ((0, 0.018, -0.006), (0, 0.004, 0.004), (0, -0.022, 0.006), (0, -0.046, -0.004))]), 4), _v(*(seat.normal(u, v))), 0.044, 0.0022))
    return seat


def build_pedals(k, v1):
    """The common pedal box: clutch, brake and throttle hang from its front beam, their foot plates each on two screws"""
    k.group = "pedal box + footwell"
    DX, z0, py = v1.DRIVER_X, CK.FLOOR_Z, CK.PEDAL_Y
    k.add("carbon", g_prism(rounded_rect(0.40, 0.60, 0.03), 0.0, 0.004, bevel=0.0015), xf((DX - 0.005, py + 0.13, z0)))
    for j in range(5):
        k.add("black", g_box((0.32, 0.020, 0.0016)), xf((DX - 0.005, py + 0.18 + 0.05 * j, z0 + 0.0048)))
    heel = [(0.0, 0.0), (0.075, 0.0), (0.060, 0.030), (0.0, 0.052)]      # the heels rest against a wedge
    k.add("black", g_prism([(py + 0.02 + a, z0 + 0.004 + b) for a, b in heel], DX - 0.175, DX + 0.165, bevel=0.004), xf(R=YZ), angle=50)
    k.add("nut", g_box((0.36, 0.030, 0.050), 0.004), xf((DX - 0.005, py - 0.115, z0 + 0.030)))
    for x in (DX - 0.180, DX + 0.170):
        k.add("nut", g_box((0.008, 0.200, 0.070), 0.002), xf((x, py - 0.045, z0 + 0.040)))
    lean = 12.0

    def pedal(x, w, h, arm, grid):
        M = xf((x, py, z0 + 0.040), rot("x", -lean))
        k.add("steel_dark", g_cyl(0.007, 0.052, 12, bevel=0.001, z0=-0.026), xf((x, py, z0 + 0.040), rot("y", 90)))
        k.add("alu", g_prism([(-0.013, -0.010), (0.013, -0.010), (0.009, arm), (-0.009, arm)], -0.007, 0.007, bevel=0.002), M @ xf(R=rot("x", 90)))
        k.add("black", g_box((0.0146, 0.009, arm * 0.55), 0.003), M @ xf((0, 0, arm * 0.46)))
        Mp = M @ xf((0, 0.014, arm)) @ xf(R=rot("x", 90) @ rot("y", 180)) @ xf(R=rot("x", 6))
        k.add("steel_dark" if not grid else "black", g_prism(rounded_rect(w, h, 0.009), -0.003, 0.003, bevel=0.0012), Mp)
        if grid:                                                        # punched, its holes' edges raised for grip
            nx, ny = max(int(w / 0.0165), 2), max(int(h / 0.0165), 2)
            for i in range(nx):
                for j in range(ny):
                    p = ((i - (nx - 1) / 2) * 0.0160, (j - (ny - 1) / 2) * 0.0160)
                    k.add("alu", g_rev([(0.003, 0.0064), (0.0046, 0.0060), (0.0046, 0.0044), (0.003, 0.0044)], 10), Mp @ xf((*p, 0)))
                    k.add("void", g_cyl(0.0046, 0.0004, 10, z0=0.003), Mp @ xf((*p, 0)))
        bolts(k, Mp @ xf((0, 0, 0.003)), [(0, h * 0.26), (0, -h * 0.26)] if not grid else [(0, h / 2 - 0.007), (0, -h / 2 + 0.007)], 0.0045, 0.0018)
        # its rod and cylinder ahead of it
        a = tf(M, [(0, -0.008, 0.085)])[0]
        b = a + _v(0, -0.055, -0.004)
        k.add("steel", g_tube([a, b], 0.0045, 8))
        k.add("black", g_rev([(0.0, 0.0), (0.0, 0.017), (0.010, 0.019), (0.080, 0.019), (0.086, 0.013), (0.105, 0.013), (0.105, 0.0)], 16), frame(b, (0, -1, 0)))
        k.add("caliper", g_rev([(0.024, 0.0194), (0.030, 0.0194)], 16), frame(b, (0, -1, 0)))
        return M
    pedal(DX + 0.112, 0.070, 0.090, 0.215, False)                       # clutch: a plain plate
    pedal(DX - 0.002, 0.084, 0.092, 0.225, True)                        # brake: the punched one
    pedal(DX - 0.112, 0.052, 0.150, 0.195, True)                        # throttle
    # the footrest beside the clutch, on the tub's side
    Mf = xf((DX + 0.186, py - 0.010, z0 + 0.150), rot("x", 72))
    k.add("black", g_prism(rounded_rect(0.056, 0.170, 0.010), -0.003, 0.003, bevel=0.001), Mf)
    for j in range(5):
        k.add("alu", g_box((0.044, 0.004, 0.003), 0.001), Mf @ xf((0, -0.060 + 0.030 * j, 0.0042)))
    k.add("nut", g_box((0.012, 0.04, 0.12), 0.003), xf((DX + 0.212, py - 0.03, z0 + 0.140)))


# ---------------------------------------------------------------------------------------------------------------
# Cage, doors and the passenger's side
# ---------------------------------------------------------------------------------------------------------------
def build_cage(k, v1, fit):
    """Front legs on the sills with their roof rails, the main hoop, header, scuttle bar and the bars along the sills;
    on the passenger's side a brace from the scuttle bar to the roof, clear of the driver's view"""
    k.group = "cage"
    r, hy = CK.TUBE_R, CK.HOOP_Y
    clear = r + 0.024
    tube = lambda P, rr=r: k.add("cage", g_tube(P, rr, 14), angle=60)

    def bent(pts, fillet=0.085):
        P = fit.clamp(_densify(pts, 0.09), clear)
        for _ in range(3):
            P[1:-1] = 0.25 * P[:-2] + 0.5 * P[1:-1] + 0.25 * P[2:]
        return fillet_path(_simplify(P, 0.003), fillet, 5)
    legs = {}
    for s in (1, -1):
        a = bent([(s * 0.655, -0.620, sill_z(-0.62) - 0.01), (s * 0.690, -0.585, 0.760), (s * 0.700, -0.40, 0.90), (s * 0.660, -0.18, 1.03), (s * 0.615, -0.03, 1.11), (s * 0.600, 0.12, 1.15), (s * 0.600, hy, 1.14)])
        legs[s] = a
        tube(a)
        # along the sill and up to the hoop's shoulder
        tube(bent([(s * 0.640, DASH_BAR[0], DASH_BAR[1]), (s * 0.660, -0.36, 0.655), (s * 0.668, 0.02, 0.612), (s * 0.668, 0.36, 0.625), (s * 0.668, 0.60, 0.720), (s * 0.660, hy, 0.900)], 0.12), 0.0195)
        tube(fit.clamp(np.array([(s * 0.62, hy, 1.06), (s * 0.60, 1.40, 0.80)]), clear), 0.019)
        tube(fit.clamp(np.array([(s * 0.44, hy + 0.02, 1.125), (-s * 0.47, 1.42, 0.81)]), clear), 0.019)
        k.add("cage", g_box((0.10, 0.12, 0.006), 0.0015), xf((s * 0.655, -0.620, sill_z(-0.62) + 0.003)))
        bolts(k, xf((s * 0.655, -0.620, sill_z(-0.62) + 0.006)), corners(0.074, 0.092), 0.0055, 0.004)
    hoop = bent([(0.60, hy, 0.20), (0.64, hy, 0.62), (0.68, hy, 0.92), (0.64, hy, 1.08), (0.55, hy, 1.14), (-0.55, hy, 1.14), (-0.64, hy, 1.08), (-0.68, hy, 0.92), (-0.64, hy, 0.62), (-0.60, hy, 0.20)], 0.10)
    tube(hoop)
    hdr = {s: min(legs[s], key=lambda p: abs(p[1] - CK.HEADER_Y) + (0 if p[2] > 1.0 else 9)) for s in (1, -1)}
    top = {s: legs[s][-1] for s in (1, -1)}

    def under_roof(a, b, n=9):
        P = [a + (b - a) * t for t in np.linspace(0, 1, n)]
        for p in P[1:-1]:
            p[2] = max(p[2], fit.roof_z(p[0], p[1]) - clear - 0.006)
        return catmull(np.array(P), 4)
    tube(under_roof(hdr[1], hdr[-1]))
    tube(under_roof(hdr[1], top[-1]), 0.019)
    tube(under_roof(hdr[-1], top[1]), 0.019)
    y0, z0 = DASH_BAR
    tube(np.array([(0.655, y0, z0), (-0.655, y0, z0)]))
    h = len(hoop) // 2
    hb = {1: _at_z(hoop[:h], 0.745), -1: _at_z(hoop[h:], 0.745)}
    tube(np.array([hb[1], hb[-1]]))
    tube(np.array([top[1], _at_z(hoop[h:], 0.26)]), 0.019)
    node = _v(-0.430, y0, z0)
    hi = min(legs[-1], key=lambda p: abs(p[1] + 0.20))
    tube(np.array([node, hi]), 0.0185)
    k.add("cage", g_rev([(-0.030, r + 0.0005), (-0.026, r + 0.0035), (0.026, r + 0.0035), (0.030, r + 0.0005)], 16), frame(node, (1, 0, 0)))
    for s in (1, -1):
        CK.c_gusset(k, hdr[s], (-s, 0, 0), top[s] - hdr[s])
        CK.c_gusset(k, top[s], (-s, 0, 0), hdr[s] - top[s])
        CK.c_gusset(k, hb[s], (-s, 0, 0), (0, 0, 1), leg=0.09)
        CK.c_gusset(k, _v(s * 0.655, y0, z0), (-s, 0, 0), (0, 0, -1) if s < 0 else (0, 0.1, -1), leg=0.06)
    # a foam sleeve on the rail and the hoop by the driver's head
    for run in (np.array([p for p in legs[1] if 0.22 < p[1] < hy - 0.09]), np.array([p for p in hoop if 0.08 < p[0] < top[1][0] - 0.06 and p[2] > 1.0])):
        if len(run) > 1:
            k.add("boot", g_tube(run, r + 0.012, 14), fit=0.004)
    return legs


def build_helmet_hose(k, legs, mouth, fit):
    """The helmet's air: from the driver's duct up the front leg, held by ties, back under the rail to the shoulder"""
    k.group = "scuttle + ducts"
    leg = np.array([p for p in legs[1] if -0.50 < p[1] < 0.42 and p[2] > 0.80])
    off = np.stack([leg[:, 0] - 0.052, leg[:, 1] + 0.012, leg[:, 2] - 0.022], 1)
    off = off[np.linspace(0, len(off) - 1, 9).astype(int)]
    path = np.concatenate([[mouth[len(mouth) // 2] + _v(-0.01, 0.0, 0.034), off[0] + _v(-0.012, -0.01, -0.050)], off, [off[-1] + _v(-0.06, 0.06, -0.035), off[-1] + _v(-0.115, 0.07, -0.060)]])
    k.add("boot", hose(fit.clamp(path, 0.028), 0.0185), angle=HOSE_ANGLE)
    for i in (2, 4, 6):
        p, q = off[i], leg[np.argmin(np.linalg.norm(leg - off[i], axis=1))]
        k.add("black", g_rev([(-0.0022, 0.0218), (0.0022, 0.0218)], 14), frame(p, off[i + 1] - off[i]))
        k.add("black", g_box((0.0044, 0.0044, float(np.linalg.norm(p - q))), 0.001), frame((p + q) / 2, q - p))


def build_doors(k, fit):
    """The doors are single carbon skins over a frame: their inside above the sill, a strap, a cable to open them"""
    k.group = "doors"
    ys = np.linspace(-0.57, 0.72, 16)
    for s in (1, -1):
        foot = []
        for y in ys:                                                    # where the window starts
            z = next((z - 0.012 for z in np.arange(0.72, 0.98, 0.008) if (lambda h: h[0] is not None and fit.glass[h[1]])(fit.cast((s * 0.3, y, z), (s, 0, 0)))), 0.84)
            foot.append(z)
        foot = np.convolve(np.r_[foot[0], foot, foot[-1]], [0.25, 0.5, 0.25], mode="valid")
        P = np.array([[(s * (abs(fit.side_x(y, z, s)) - 0.030), y, z) for z in np.linspace(sill_z(y) - 0.03, zt, 6)] for y, zt in zip(ys, foot)])
        P = fit.clamp(P.reshape(-1, 3), 0.024).reshape(P.shape)
        k.add("interior", sheet(P, 0.006, (0, 0, 0.75)), angle=50)
        mid = lambda y, f, lift: _v(*(P[int(np.argmin(abs(ys - y))), int(round(f * 5))])) + _v(-s * lift, 0, 0)
        # the frame's swage, and a cloth strap to pull the door shut
        k.add("interior", g_tube([mid(y, 0.5, 0.004) for y in np.linspace(-0.50, 0.66, 12)], 0.013, 8, squash=0.6), angle=60)
        a, b = mid(0.02, 0.8, 0.010), mid(0.26, 0.8, 0.010)
        P2 = catmull(np.array([a, a * 0.8 + b * 0.2 + _v(-s * 0.018, 0, 0), (a + b) / 2 + _v(-s * 0.030, 0, 0), a * 0.2 + b * 0.8 + _v(-s * 0.018, 0, 0), b]), 5)
        k.add("belt", g_ribbon(P2, np.cross(np.gradient(P2, axis=0), _v(0, 0, 1)), 0.026, 0.0025))
        for p in (a, b):
            k.add("nut", g_prism(rounded_rect(0.034, 0.034, 0.006), -0.002, 0.0035, bevel=0.001), frame(p, (-s, 0, 0), (0, 1, 0)))
            k.add("nut", g_bolt(0.0045, 0.003), frame(p + _v(-s * 0.0035, 0, 0), (-s, 0, 0)))
        ring = mid(-0.20, 0.6, 0.012)
        k.add("tow", g_tube([ring + _v(-s * 0.010 * (1 - math.cos(t)), 0.026 * math.cos(t), 0.018 * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 18, endpoint=False)], 0.0030, 8, closed=True))
        k.add("nut", g_box((0.012, 0.030, 0.022), 0.003), xf(ring + _v(s * 0.004, -0.030, 0)))


def build_electronics(k, v1):
    """The passenger's side is the electronics bay: the engine's control unit and the power modules under the plate, the
    recorder and the marshalling system behind, their looms in black sleeves with yellow marks"""
    k.group = "electronics"
    fz = CK.FLOOR_Z
    # ---- a carbon shelf leaning on the bulkhead with the engine's control unit
    Ms = xf((-0.345, -0.470, fz + 0.075), rot("x", -20))
    k.add("carbon", g_prism(rounded_rect(0.40, 0.27, 0.014), -0.004, 0.0, bevel=0.001), Ms)
    for x in (-0.17, 0.17):
        k.add("nut", g_cyl(0.007, 0.055, 10, z0=-0.058), Ms @ xf((x, 0.10, 0)))
        k.add("nut", g_cyl(0.007, 0.090, 10, z0=-0.093), Ms @ xf((x, -0.10, 0)))
    M = Ms @ xf((0.075, 0.005, 0))
    k.add("alu", g_box((0.206, 0.166, 0.024), 0.004), M @ xf((0, 0, 0.014)))
    for j in range(13):
        k.add("alu", g_box((0.0035, 0.150, 0.012), 0.001), M @ xf((-0.084 + 0.014 * j, 0, 0.031)))
    M2 = Ms @ xf((-0.120, 0.005, 0))
    k.add("black", g_box((0.130, 0.170, 0.036), 0.005), M2 @ xf((0, 0, 0.019)), angle=50)
    k.add("white", g_box((0.070, 0.036, 0.0006)), M2 @ xf((0.005, -0.030, 0.0374)))
    trunk = lambda j: [_v(-0.120 - 0.012 * (j % 2), -0.31 + 0.02 * j, fz + 0.022 + 0.010 * (j // 2)), _v(-0.128, -0.16, fz + 0.026 + 0.008 * (j % 3)), _v(-0.126, 0.10, fz + 0.026 + 0.008 * (j % 3))]
    for j, (x, r) in enumerate(((0.140, 0.0125), (0.095, 0.0125), (0.050, 0.0095), (0.012, 0.0095), (-0.100, 0.0110), (-0.140, 0.0110))):
        p = Ms @ xf((x, 0.088, 0.018)) @ xf(R=rot("x", -90))
        a = tf(p, [(0, 0, 0.075)])[0]
        plug(k, p, r=r, mark="yellow" if j != 2 else "blue", loom=[a + _v(0.02, 0.03, -0.02), *trunk(j)])
    # ---- behind the extinguisher: a box against the rear bulkhead, its sloped alloy lid a panel of sockets
    y0, y1, x0, x1 = 0.420, CK.BULKHEAD_Y - 0.004, -0.555, -0.135
    prof = [(y0, fz), (y0, fz + 0.115), (y1 - 0.060, 0.520), (y1, 0.535), (y1, fz)]
    k.add("interior", g_prism(prof, x0, x1, bevel=0.008), xf(R=YZ), angle=40)
    a, b = np.array(prof[1]), np.array(prof[2])
    n = _unit(_v(0, -(b - a)[1], (b - a)[0]))
    c = (a + b) / 2
    M = frame(((x0 + x1) / 2, c[0], c[1]), n, (1, 0, 0))                 # +Y up the slope, rearwards; read from the front
    L = float(np.linalg.norm(b - a))
    k.add("nut", g_prism(rounded_rect(x1 - x0 - 0.030, L - 0.030, 0.012), 0.0, 0.003, bevel=0.001), M)
    bolts(k, M @ xf((0, 0, 0.003)), corners(x1 - x0 - 0.052, L - 0.052) + [(0, L / 2 - 0.026), (0, -L / 2 + 0.026)], 0.004, 0.0025)
    for j in range(8):
        x, y = -0.140 + 0.0933 * (j % 4), -0.085 + 0.075 * (j // 4)
        p = M @ xf((x, y, 0.003))
        q = tf(p, [(0, 0, 0.08)])[0]
        plug(k, p, r=(0.0125, 0.0095, 0.0110, 0.0095)[j % 4], mark=("yellow", "yellow", "tow", "yellow", "blue", "yellow", "yellow", "yellow")[j],
             loom=[q + _v(0.02, -0.03, -0.01), _v(-0.150, y0 - 0.03 - 0.012 * (j // 4), fz + 0.13 - 0.012 * (j % 4)), _v(-0.126, 0.25, fz + 0.030 + 0.007 * (j % 4))])
    k.add("black", g_box((0.120, 0.080, 0.030), 0.004), M @ xf((-0.090, 0.110, 0.018)), angle=50)         # the accident recorder
    k.add("tow", g_box((0.122, 0.018, 0.0310), 0.004), M @ xf((-0.090, 0.110, 0.018)))
    k.add("black", g_box((0.100, 0.080, 0.022), 0.004), M @ xf((0.090, 0.110, 0.014)), angle=50)
    # ---- the loom's trunk along the tunnel, tied down, up to the bar and across under the scuttle
    main = catmull(np.array([_v(-0.128, 0.40, fz + 0.045), _v(-0.126, 0.10, fz + 0.040), _v(-0.126, -0.30, fz + 0.040), _v(-0.118, -0.52, 0.22), _v(-0.112, -0.625, 0.40), _v(-0.100, -0.610, 0.62), _v(0.05, DASH_BAR[0] + 0.030, DASH_BAR[1] - 0.012),
                                     _v(0.30, DASH_BAR[0] + 0.030, DASH_BAR[1] - 0.014)]), 7)
    k.add("boot", g_tube(main, 0.0150, 10), angle=60)
    for i in range(4, len(main) - 4, 6):
        k.add("yellow" if i % 12 == 4 else "black", g_rev([(-0.004, 0.0156), (0.004, 0.0156)], 12), frame(main[i], main[i + 1] - main[i]))
    # ---- the driver's drink on the tub's passenger side, behind the extinguisher's bracket
    p = _v(-0.520, 0.330, fz + 0.004)
    k.add("white", g_rev([(0.0, 0.0), (0.0, 0.032), (0.005, 0.036), (0.150, 0.036), (0.176, 0.024), (0.184, 0.016)], 20), xf(p))
    k.add("tow", g_rev([(0.182, 0.018), (0.200, 0.018), (0.204, 0.014), (0.204, 0.0)], 16, flute=(10, 0.0010, 0.184, 0.199)), xf(p))
    k.add("nut", g_rev([(0.070, 0.0368), (0.082, 0.0368)], 20), xf(p))


# ---------------------------------------------------------------------------------------------------------------
def cockpit(v1, shell, pal):
    """The cabin's parts for `build_car` to join into BODY; the display's LEDs and the monitor's screen stay their own"""
    fit = CK.Fit(shell)
    CK.REV_LEDS.clear()
    k = Kit(v1, pal, "cockpit")
    k.fit = fit
    skin = CK.inner_skin(v1, shell, pal)
    build_tub(k, fit)
    CK.build_rear(k, fit)
    mouth = build_scuttle(k, fit)
    build_column(k, v1)
    build_monitor(k, v1)
    build_controls(k, v1)
    k.skip = ("seat mounts", "electrics + hose")
    seat = build_seat(k, v1, fit)
    CK.build_equipment(k, v1, seat, fit)                                # of it only the extinguisher
    k.skip = ()
    build_pedals(k, v1)
    build_doors(k, fit)
    legs = build_cage(k, v1, fit)
    build_helmet_hose(k, legs, mouth, fit)
    build_electronics(k, v1)
    parts = k.objects()
    print("[rs5-dtm cockpit]", dict(k.groups), sum(k.groups.values()), flush=True)
    return [skin] + parts + k.loose


# ---------------------------------------------------------------------------------------------------------------
# The wheel, in its own frame (face in local XZ, +Y to the driver, the column along -Y)
# ---------------------------------------------------------------------------------------------------------------
def steering_wheel(v1, pal, trim=None):
    """Two grips open at both ends on a machined alloy plate (carbon is only allowed for add-on parts, 100 g of it: the
    thin cover and the shift levers), a thumb button on each horn, a column of ringed buttons by each hand, and the long
    alloy quick release with its gold collar. No screen: the display stands behind it. Returns (STEER, column axis)"""
    k = Kit(v1, pal, "steer")
    k.group = "steering wheel"
    F0 = frame((0, 0, 0), (0, 1, 0), (-1, 0, 0))
    fc = lambda x, z, h=0.0, turn=0.0: F0 @ xf((-x, z, h), rot("z", turn))

    def ringed(x, z, tone, h, r=0.0070, ring=0.0112):
        M = fc(x, z, h)
        k.add("black", g_cyl(ring * 1.12, 0.0022, 20, bevel=0.0006), M)
        k.add(tone, g_rev([(0.0020, ring), (0.0062, ring), (0.0075, ring * 0.90), (0.0075, r * 1.10), (0.0050, r * 1.08)], 22), M)
        k.add("black", g_rev([(0.0030, r), (0.0082, r), (0.0095, r * 0.86), (0.0098, 0.0)], 18), M)
    # ---- grips
    line = np.array([(0.1130, 0.0900), (0.1225, 0.0760), (0.1330, 0.0460), (0.1385, 0.0080), (0.1365, -0.0300), (0.1260, -0.0620), (0.1080, -0.0840), (0.0960, -0.0905)])
    lean = np.array([0.012, 0.007, 0.001, 0.0, 0.0, 0.001, 0.003, 0.004])
    rad = np.array([0.0165, 0.0190, 0.0205, 0.0190, 0.0198, 0.0192, 0.0165, 0.0140])
    P = catmull(np.concatenate([line, lean[:, None], rad[:, None]], 1), 6)
    for s in (1, -1):
        g = np.stack([-s * P[:, 0] * -1, P[:, 2], P[:, 1]], 1)
        k.add("grip", g_tube(g, P[:, 3], 18, up=(0, 1, 0), squash=0.86), angle=70)
        # a hand stitch down the inside of the grip
        for i in range(8, len(g) - 8, 2):
            q = [g[j] + _v(-s * P[j, 3] * 0.80, P[j, 3] * 0.50, 0) for j in (i, i + 1)]
            k.add("belt", g_tube(q, 0.0009, 4))
        # the horn: a moulded head tipped to the driver, its button under the thumb
        t = _unit(g[0] - g[2])
        c = g[0] + t * 0.006
        face = _unit(_v(-s * 0.35, 1.0, 0.25))
        Mh = frame(c, t, (0, 1, 0))
        k.add("black", g_loft([[tf(Mh, [(math.cos(a) * r * 1.05, math.sin(a) * r, z)])[0] for a in np.linspace(0, 2 * math.pi, 20, endpoint=False)]
                               for z, r in ((-0.018, 0.0168), (-0.012, 0.0186), (0.006, 0.0192), (0.016, 0.0172), (0.021, 0.0120), (0.022, 0.0040))]), angle=50)
        Mb = frame(c + face * 0.0190, face, (s, 0, 0))
        k.add("nut", g_cyl(0.0112, 0.0070, 20, bevel=0.0008, z0=-0.005), Mb)
        k.add(WHEEL_HORNS[s][1], g_rev([(0.002, 0.0100), (0.0052, 0.0098), (0.0064, 0.0082), (0.0064, 0.0064), (0.0040, 0.0062)], 20), Mb)
        k.add("black", g_rev([(0.002, 0.0060), (0.0074, 0.0060), (0.0084, 0.0048), (0.0086, 0.0)], 16), Mb)
        # the lower end's cap
        t = _unit(g[-1] - g[-3])
        k.add("tow", g_rev([(-0.004, 0.0143), (0.002, 0.0143), (0.0075, 0.0110), (0.0090, 0.0)], 18), frame(g[-1], t, (0, 1, 0)) @ xf(scale=(0.86, 1.0, 1.0)))
    # ---- the plate: bright alloy, its edge seen from the side, black faces, a thin cover in the middle
    half = [(0.0, 0.047), (0.060, 0.047), (0.078, 0.052), (0.100, 0.052), (0.124, 0.046), (0.130, 0.032), (0.130, -0.020), (0.124, -0.046), (0.102, -0.053), (0.080, -0.053), (0.064, -0.045), (0.040, -0.044), (0.0, -0.044)]
    out = CK._mirror_outline(half)
    k.add("alu", g_prism(out, -0.0090, 0.0010, bevel=0.0012), F0, angle=40)
    k.add("steer_plate", g_prism(v1.offset_poly(out, -0.0022), 0.0010, 0.0016), F0)
    k.add("carbon", g_prism(rounded_rect(0.128, 0.084, 0.012), 0.0016, 0.0028, bevel=0.0006), fc(0, 0.0015))
    bolts(k, fc(0, 0.0015, 0.0028), corners(0.116, 0.072), 0.0024, 0.0014)
    bolts(k, fc(0, 0, 0.0016), [(s * x, z) for s in (-1, 1) for x, z in ((0.120, 0.036), (0.120, -0.040))], 0.0032, 0.0020)
    for s in (1, -1):
        for z, (_, tone) in zip(COLUMN_Z, WHEEL_COLUMNS[s]):
            ringed(s * COLUMN_X, z, tone, 0.0016, r=0.0060, ring=0.0096)
    for x, z, _, tone in WHEEL_PLATE:
        ringed(x, z, tone, 0.0028, r=0.0052, ring=0.0078)
    for x, z, _, turn in WHEEL_ROTARIES:
        c_rotary(k, fc(x, z, 0.0028), r=0.0088, turn=turn, pointer="yellow")
    for x, z, _w, _t in wheel_labels():
        k.add("label_wheel", g_box((*LABEL, 0.0004)), fc(x, z, 0.0030 if abs(x) < 0.064 else 0.0022))
    k.add("label_wheel", g_prism(rounded_rect(0.030, 0.022, 0.003), 0.0028, 0.0034), fc(0, 0.0205))
    lay_sheet("steer_label_print", fc(*LABELS["centre"]), LABELS["size"], space="local")
    # ---- the shift levers, behind the plate and inside the grips
    lever = [(0.058, 0.030), (0.084, 0.044), (0.112, 0.050), (0.119, 0.034), (0.117, 0.004), (0.108, -0.018), (0.092, -0.022), (0.080, -0.006), (0.060, 0.006)]
    for s in (1, -1):
        o2 = smooth_outline([(-s * x, z) for x, z in lever], 4)
        k.add("carbon", g_prism(o2, -0.030, -0.0265, bevel=0.001), F0 @ xf((0, 0, 0), rot("y", -s * 4)), angle=50)
        k.add("alu", g_box((0.034, 0.016, 0.010), 0.002), fc(s * 0.052, 0.018, -0.0215))
        k.add("nut", g_cyl(0.0050, 0.020, 12, bevel=0.001, z0=-0.034), fc(s * 0.044, 0.018))
    # ---- quick release: a long alloy body, its collar anodised gold, and the column's shaft
    M = frame((0, 0, 0), (0, -1, 0), (1, 0, 0))
    k.add("alu", g_rev([(0.009, 0.0), (0.009, 0.0400), (0.014, 0.0400), (0.017, 0.0330), (0.028, 0.0325), (0.030, 0.0350), (0.040, 0.0350), (0.042, 0.0310), (0.066, 0.0305), (0.068, 0.0335), (0.076, 0.0335), (0.078, 0.0270), (0.088, 0.0265)], 32), M, angle=30)
    for j in range(6):
        a = math.radians(60 * j + 30)
        k.add("nut", g_bolt(0.0030, 0.0022), fc(math.sin(a) * 0.036 * 0.93, math.cos(a) * 0.036 * 0.93, -0.0162) @ xf(R=rot("y", 180)))
    k.add("caliper", g_rev([(0.086, 0.026), (0.086, 0.0470), (0.0885, 0.0490), (0.0945, 0.0490), (0.097, 0.0460), (0.104, 0.0330), (0.112, 0.0285), (0.112, 0.020)], 40, flute=(10, 0.0028, 0.0862, 0.0968)), M, angle=30)
    k.add("black", g_rev([(0.108, 0.0), (0.108, 0.0205), (0.200, 0.0205), (0.200, 0.0)], 20), M)
    parts = k.objects()
    if trim:
        trim([o for o in parts if not any(m and m.name == "steer_label_print" for m in o.data.materials)])
    steer = v1.join(parts, "STEER")
    _, col = column_axis(v1)
    col = Vector(col)
    y = -col
    z = (Vector((0, 0, 1)) - Vector((0, 0, 1)).dot(y) * y).normalized()
    x = y.cross(z)
    mtx = Matrix.Identity(4)
    for r in range(3):
        mtx[r][0], mtx[r][1], mtx[r][2], mtx[r][3] = x[r], y[r], z[r], v1.STEER_PIVOT[r]
    steer.matrix_world = mtx
    print("[rs5-dtm wheel]", sum(k.groups.values()), flush=True)
    return steer, col
