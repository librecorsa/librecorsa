"""
The LC-GT3 v3 body's panels: where the shut lines run, and each panel cut along them from the form.

A shut line is drawn once, by a few keys measured in whichever view shows it best, and both panels that meet there use
it, so the gap between them is even all the way. The left side is drawn; symmetric panels cross the middle.
"""
import math

import numpy as np

import form as F
from form import RIM, RIMT, ARC, TOPV, SIDEV, line, land
from skin import Part, densify, panel, thin
from smooth import area2, inside, loop_distance, unit

BASE, DOOR = F.Form(), F.Form(door=True)
GAP = 0.0040           # between two panels


def sill_z(y):
    """The top of the sill, and the foot of the doors: it climbs a little towards the rear wheel"""
    return 0.205 + 0.045 * min(max((y + 0.5) / 1.5, 0.0), 1.0)



def mirror_run(P):
    """A half line that starts on the middle line, made whole: right side reversed, then the left"""
    P = np.asarray(P, float)
    M = P[::-1] * [-1, 1, 1]
    return np.concatenate([M[:-1] if abs(P[0, 0]) < 1e-6 else M, P])


def arch_run(end, a0, a1, n=48, form=BASE):
    """The edge of a wheel opening from angle a0 to a1 (degrees; 0 straight behind the hub, 90 above it)"""
    c = F.ARCH[end]
    yc = (-F.WHEEL_Y if end == "F" else F.WHEEL_Y) + c["dy"]
    zc = F.HUB_Z[end] + c["dz"]
    a = np.radians(np.linspace(a0, a1, n))
    return land(form, SIDEV, np.stack([yc + c["r"] * np.cos(a), zc + c["r"] * np.sin(a)], 1))


def arch_angle(end, z, front):
    c = F.ARCH[end]
    a = math.degrees(math.asin((z - F.HUB_Z[end] - c["dz"]) / c["r"]))
    return 180.0 - a if front else a


def between(L, k0, k1):
    """The part of a dense line between two fractions of its length"""
    P = np.asarray(L)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    t = np.unique(np.r_[k0 * s[-1], s[(s > k0 * s[-1]) & (s < k1 * s[-1])], k1 * s[-1]])
    return np.stack([np.interp(t, s, P[:, i]) for i in range(3)], 1)


def split_at(L, value, axis=1):
    """A line cut in two where a coordinate first passes `value`"""
    P = np.asarray(L)
    d = P[:, axis] - value
    k = int(np.nonzero(np.sign(d[1:]) != np.sign(d[:-1]))[0][0])
    t = d[k] / (d[k] - d[k + 1])
    c = P[k] + (P[k + 1] - P[k]) * t
    return np.vstack([P[:k + 1], c]), np.vstack([c, P[k + 1:]])


def chain(*runs):
    """Runs of points joined into one closed loop; repeated points at the joints are dropped"""
    out = [np.asarray(runs[0], float)]
    for r in runs[1:]:
        r = np.asarray(r, float)
        out.append(r[1:] if np.linalg.norm(r[0] - out[-1][-1]) < 2e-3 else r)
    P = np.concatenate(out)
    return P[:-1] if np.linalg.norm(P[0] - P[-1]) < 2e-3 else P


# ---------------------------------------------------------------------------------------------------------------------
# The shut lines
# ---------------------------------------------------------------------------------------------------------------------
def shut_lines():
    B = BASE
    L = {}
    # bonnet: its front edge over the nose, its sides in the valley beside the wings' crowns, its rear edge at the cowl
    L["bonnet_front"] = line(B, TOPV, [("top", 0, -2.060), ("top", 0.25, -2.054), ("top", 0.44, -2.026), ("top", 0.585, -1.962)])
    L["bonnet_side"] = line(B, TOPV, [("top", 0.585, -1.962), ("top", 0.601, -1.80), ("top", 0.622, -1.60), ("top", 0.643, -1.30),
                                      ("top", 0.658, -1.0), ("top", 0.667, -0.75), ("top", 0.672, -0.515)])
    L["bonnet_rear"] = line(B, TOPV, [("top", 0, -0.715), ("top", 0.30, -0.690), ("top", 0.52, -0.615), ("top", 0.672, -0.515)])
    # windscreen and rear screen
    L["screen_foot"] = line(B, TOPV, [("top", 0, -0.622), ("top", 0.30, -0.597), ("top", 0.52, -0.510), ("top", 0.705, -0.362)])
    L["screen_side"] = line(B, ARC, [("top", 0.705, -0.362), ("top", 0.680, -0.25), ("top", 0.640, -0.10), ("top", 0.585, 0.082)])
    L["screen_top"] = line(B, TOPV, [("top", 0, 0.050), ("top", 0.30, 0.056), ("top", 0.585, 0.082)])
    L["rear_top"] = line(B, TOPV, [("top", 0, 0.985), ("top", 0.28, 0.990), ("top", 0.475, 1.010)])
    L["rear_side"] = line(B, TOPV, [("top", 0.475, 1.010), ("top", 0.512, 1.20), ("top", 0.522, 1.42), ("top", 0.505, 1.60)])
    L["rear_foot"] = line(B, TOPV, [("top", 0, 1.640), ("top", 0.28, 1.632), ("top", 0.505, 1.60)])
    # the side glass's opening: its top edge from the front tip to the rear one, its bottom edge
    L["dlo_top"] = line(B, ARC, [("side", -0.318, 0.868), ("side", -0.302, 0.887), ("side", -0.262, 0.914), ("side", -0.20, 0.947), ("side", -0.05, 1.024), ("side", 0.10, 1.080), ("side", 0.30, 1.113),
                                 ("side", 0.50, 1.117), ("side", 0.70, 1.094), ("side", 0.90, 1.036), ("side", 1.09, 0.945)])
    L["dlo_foot"] = line(B, ARC, [("side", -0.318, 0.868), ("side", -0.22, 0.869), ("side", -0.10, 0.873), ("side", 0.20, 0.879), ("side", 0.50, 0.888), ("side", 0.80, 0.903),
                                  ("side", 1.09, 0.945)])
    # from the cowl to the screen's lower corner, and over the A-pillar's foot to the side glass's tip
    L["cowl_corner"] = line(B, RIM, [("top", 0.672, -0.515), ("top", 0.695, -0.44), ("top", 0.705, -0.362)])
    L["pillar_foot"] = line(B, ARC, [("top", 0.705, -0.362), ("top", 0.750, -0.350), ("side", -0.318, 0.868)])
    # nose clip to front wing: from the bonnet's corner over the lamp to the wheel arch
    L["clip"] = line(B, RIM, [("top", 0.585, -1.962), ("top", 0.70, -1.915), ("top", 0.80, -1.862), ("top", 0.885, -1.805),
                              ("side", -1.742, 0.632), ("side", -1.708, 0.568), ("side", *arch_point("F", 0.50, True))])
    # doors
    L["door_front"] = line(B, RIM, [("side", -0.318, 0.868), ("side", -0.362, 0.812), ("side", -0.425, 0.74), ("side", -0.462, 0.655)])
    L["door_front_low"] = line(DOOR, RIM, [("side", -0.462, 0.655), ("side", -0.478, 0.52), ("side", -0.468, 0.34), ("side", -0.440, sill_z(-0.44))])
    rear_top = split_at(L["dlo_foot"], 0.585)[0][-1]
    L["door_rear"] = line(B, RIM, [("side", rear_top[1], rear_top[2]), ("side", 0.618, 0.80), ("side", 0.642, 0.64), ("side", 0.625, 0.45),
                                   ("side", 0.570, 0.28), ("side", 0.505, sill_z(0.505))])
    # the front wing's trailing edge, over the open exit behind the wheel
    L["wing_trail"] = line(B, RIM, [("side", -0.462, 0.655), ("side", -0.60, 0.618), ("side", -0.78, 0.555), ("side", -0.90, 0.508),
                                    ("side", *arch_point("F", 0.468, False))])
    # roof to rear quarter, over the C-pillar
    L["pillar_rear"] = line(B, ARC, [("side", 1.09, 0.945), ("top", 0.625, 1.21), ("top", 0.568, 1.33), ("top", *rear_side_x(L, 1.44))])
    # the tail: the light's bezel, deck, quarter and lower tail
    L["bezel"] = bezel_loop(0.868, 0.150)
    k = np.argmin(np.abs(L["bezel"][:, 0] - 0.62) + (L["bezel"][:, 2] < TAIL_C) * 9)
    top_pt = L["bezel"][k]
    L["deck_side"] = line(B, RIMT, [("top", 0.505, 1.60), ("top", 0.560, 1.72), ("top", 0.610, 1.87), ("top", 0.632, 2.03), ("rear", 0.628, 0.862),
                                    ("rear", top_pt[0], top_pt[2])])
    j = np.argmin(np.abs(L["bezel"][:, 0] - 0.800) + (L["bezel"][:, 2] > TAIL_C) * 9)
    low_pt = L["bezel"][j]
    L["tail_low"] = line(B, RIMT, [("side", *arch_point("R", 0.455, False)), ("side", 1.80, 0.474), ("side", 1.92, 0.508),
                                   ("side", 2.02, 0.532), ("rear", low_pt[0], low_pt[2])])
    L["bezel_keys"] = (k, j)
    L["sill_top"] = line(B, RIM, [("side", y, sill_z(y)) for y in (-0.25, 0.2, 0.5, 0.75, 0.95)])
    return L


TAIL_C = 0.672


def rear_side_x(L, y):
    P = L["rear_side"]
    return float(np.interp(y, P[:, 1], P[:, 0])), y


def arch_point(end, z, front):
    c = F.ARCH[end]
    a = math.radians(arch_angle(end, z, front))
    return ((-F.WHEEL_Y if end == "F" else F.WHEEL_Y) + c["dy"] + c["r"] * math.cos(a), F.HUB_Z[end] + c["dz"] + c["r"] * math.sin(a))


def oval(a, b, n=160, p=2.6, q=None, top=1.0):
    """A wide oval (a superellipse), anticlockwise from its left (+x) end"""
    t = np.linspace(0, 2 * math.pi, n, endpoint=False)
    q = q or p
    c, s = np.cos(t), np.sin(t)
    x = a * np.sign(c) * np.abs(c) ** (2 / p)
    z = b * np.sign(s) * np.abs(s) ** (2 / q)
    return np.stack([x, np.where(z > 0, z * top, z)], 1)


def bezel_flat(a, b):
    """The tail light's outline in the rear view: a wide oval, a little flatter along the top, its ends drawn up"""
    o = oval(a, b, n=220, p=3.4, q=2.5)
    o[:, 1] += TAIL_C + 0.020 * (o[:, 0] / a) ** 2
    return o


def bezel_loop(a, b):
    return land(BASE, F.REARV, bezel_flat(a, b))


def lamp_loop(grow=0.0):
    """The headlight's opening: a slim blade that starts at a point beside the grille and widens to the corner"""
    keys = [("front", 0.455, 0.541, "c"), ("front", 0.58, 0.560), ("front", 0.72, 0.583), ("front", 0.84, 0.601), ("side", -1.812, 0.622, "c"),
            ("side", -1.856, 0.583), ("front", 0.86, 0.556), ("front", 0.74, 0.536), ("front", 0.60, 0.524), ("front", 0.455, 0.541, "c")]
    return line(BASE, RIM, keys)[:-1]


# ---------------------------------------------------------------------------------------------------------------------
# The panels
# ---------------------------------------------------------------------------------------------------------------------
PAINT, CARBON, BLACK, GLASS = "body_paint_primary", "carbon_fibre", "trim_black_satin", "glass_window_tint"


def whole(half):
    """A half loop that starts and ends on the middle line, closed by its mirror image"""
    return np.concatenate([half, (half[::-1] * [-1, 1, 1])[1:-1]])


def guides(L, only=None):
    """The rows of points each panel follows over the shoulders and round the wheel openings"""
    G = {}
    fl = np.array([-1, 1, 1])
    B = BASE
    want = lambda *names: only is None or any(n in only for n in names)
    front_r, rear_r = (0.3800, 0.3930, 0.4055, 0.4095, 0.4140, 0.4185, 0.4230, 0.4275, 0.4320, 0.4365), (0.3920, 0.4045, 0.4170, 0.4215, 0.4260, 0.4310, 0.4360, 0.4410, 0.4460, 0.4510)
    if want("wing", "nose"):
        r = F.arch_guide(B, "F", front_r)
        m = F.arch_mask("F", front_r[0] - 0.006, front_r[-1] + 0.006)
        G["nose"] = [(np.concatenate([r, r * fl]), m)]
        sh = F.shoulder_guide(B, RIM, float(RIM.flat(np.array([[0.9, -1.88, 0.62]]))[0, 0]), float(RIM.flat(np.array([[0.9, -0.30, 0.8]]))[0, 0]))
        sm = F.shoulder_mask(B, -1.90, -0.29)
        G["wing"] = [(r, m), (sh, sm)]
    if want("quarter", "tail"):
        r = F.arch_guide(B, "R", rear_r)
        m = F.arch_mask("R", rear_r[0] - 0.006, rear_r[-1] + 0.006)
        G["tail"] = [(np.concatenate([r, r * fl]), m)]
        a = float(RIM.flat(np.array([[0.9, 0.62, 0.8]]))[0, 0])
        sh = F.shoulder_guide(B, RIM, a, RIM.TOTAL - 0.05)
        sm = F.shoulder_mask(B, 0.61, 2.5)
        G["quarter"] = [(r, m), (sh, sm)]
    if want("door", "quarter"):
        r = F.ledge_guide(B, RIM, L["dlo_foot"], -0.24, 0.90)
        m = F.ledge_mask(B, -0.25, 0.91)
        for name in ("door", "quarter"):
            G[name] = G.get(name, []) + [(r, m)]
    return G


def build_panels(L, H, only=None):
    """Every body panel as a dict of Parts. H: the holes cut in them (loops on the surface) and those holes' edges, from
    the modules that fill them. `only`: just the panels named"""
    P, G = {}, guides(L, only)

    def cut(name, title, form, fam, loop, material, corner, flange, r=0.0025, **kw):
        if only is None or name in only:
            p = P[name] = Part(title)
            panel(p, form, fam, [loop] + H.get(name, []), material, corner=corner, edges=[(GAP, r, flange)] + H.get(name + "_edges", []),
                  guides=G.get(name, ()), **kw)

    B, D = BASE, DOOR
    foot, rside = split_at(L["dlo_foot"], 0.585), split_at(L["rear_side"], 1.44)
    bez, (k, j) = L["bezel"], L["bezel_keys"]
    n = len(bez)

    loop = chain(mirror_run(L["bonnet_front"]), L["bonnet_side"], mirror_run(L["bonnet_rear"])[::-1], L["bonnet_side"][::-1] * [-1, 1, 1])
    cut("bonnet", "bonnet", B, TOPV, loop, PAINT, 0.018, 0.016)

    loop = whole(chain_open(L["bonnet_rear"], L["cowl_corner"], L["screen_foot"][::-1]))
    cut("cowl", "cowl", B, TOPV, loop, BLACK, 0.004, 0.012, sink=0.006)

    # nose clip: everything ahead of the bonnet and the wings, down to the splitter
    a0, a1 = arch_angle("F", 0.50, True), arch_angle("F", 0.105, True)
    foot_l = line(B, RIM, [("side", *arch_point("F", 0.105, True)), ("side", -1.80, 0.105), ("front", 0.80, 0.105), ("front", 0.5, 0.105), ("front", 0, 0.105)])
    cut("nose", "nose", B, RIM, whole(chain_open(L["bonnet_front"], L["clip"], arch_run("F", a0, a1), foot_l)), PAINT, 0.005, 0.018)

    b0, b1 = arch_angle("F", 0.468, False), arch_angle("F", 0.50, True)
    loop = chain(L["clip"][::-1], L["bonnet_side"], L["cowl_corner"], L["pillar_foot"], L["door_front"], L["wing_trail"], arch_run("F", b0, b1, 80))
    cut("wing", "front_wing", B, RIM, loop, PAINT, 0.007, 0.022, r=0.0028)

    # the skin under the wing's trailing edge, behind the wheel
    loop = line(D, RIM, [("side", -0.462, 0.655, "c"), ("side", -0.60, 0.648), ("side", -0.78, 0.625), ("side", -0.94, 0.590, "c"), ("side", -0.965, 0.40),
                         ("side", -0.955, 0.078, "c"), ("side", -0.70, 0.078), ("side", -0.505, 0.078, "c"), ("side", -0.505, sill_z(-0.5), "c"), ("side", -0.440, sill_z(-0.44), "c")])
    cut("cove", "wheel_exit_skin", D, RIM, chain(loop, L["door_front_low"][::-1]), CARBON, 0.004, 0.014)

    foot_l = line(B, RIM, [("side", y, sill_z(y)) for y in (0.505, 0.13, -0.25)])
    foot_d = line(D, RIM, [("side", y, sill_z(y)) for y in (-0.25, -0.44)])
    cut("door", "door", D, RIM, chain(foot[0], L["door_rear"], foot_l, foot_d, L["door_front_low"][::-1], L["door_front"][::-1]), PAINT, 0.014, 0.018)

    c0, c1 = arch_angle("R", sill_z(1.0), True), arch_angle("R", 0.455, False)
    corner = ("side", *arch_point("R", sill_z(1.0), True))
    sill = line(B, RIM, [("side", 0.505, sill_z(0.505)), ("side", 0.75, sill_z(0.75)), corner])
    bez_run = bez[np.arange(k, j - n - 1, -1) % n] if j > k else bez[np.arange(k, j - 1, -1)]
    loop = chain(foot[1], L["pillar_rear"], rside[1], L["deck_side"], bez_run, L["tail_low"][::-1], arch_run("R", c1, c0, 80), sill[::-1], L["door_rear"][::-1])
    cut("quarter", "rear_quarter", B, RIM, loop, PAINT, 0.012, 0.022, r=0.0028)

    half = chain_open(L["screen_top"], L["screen_side"][::-1], L["pillar_foot"], L["dlo_top"], L["pillar_rear"], rside[0][::-1], L["rear_top"][::-1])
    cut("roof", "roof", B, ARC, whole(half), PAINT, 0.007, 0.014)

    top_run = bez[np.arange(k, n // 4 - 1, -1)] if k > n // 4 else bez[np.arange(k, n // 4 + 1)]
    cut("deck", "deck", B, RIMT, whole(chain_open(L["rear_foot"], L["deck_side"], top_run)), PAINT, 0.012, 0.014)

    bot = bez[np.arange(3 * n // 4, j + 1)] if j > 3 * n // 4 else bez[np.arange(3 * n // 4, j - 1, -1)]
    d0, d1 = arch_angle("R", 0.455, False), arch_angle("R", 0.205, False)
    low = line(B, RIMT, [("side", *arch_point("R", 0.205, False)), ("side", 1.80, 0.208), ("side", 1.90, 0.232), ("rear", 0.90, 0.285, "c"), ("rear", 0.80, 0.338),
                         ("rear", 0.70, 0.352, "c"), ("rear", 0.35, 0.352), ("rear", 0.0, 0.352)])
    cut("tail", "tail_lower", B, RIMT, whole(chain_open(bot, L["tail_low"][::-1], arch_run("R", d0, d1, 24), low)), CARBON, 0.010, 0.018, r=0.0028)

    # sill, under the door and up to the rear wheel
    loop = chain(line(B, RIM, [("side", y, sill_z(y)) for y in (-0.50, 0.0, 0.5, 0.75)] + [corner]),
                 arch_run("R", c0, arch_angle("R", 0.085, True), 12),
                 line(B, RIM, [("side", *arch_point("R", 0.085, True)), ("side", 0.3, 0.085), ("side", -0.50, 0.085)]))
    cut("sill", "sill", B, RIM, loop, CARBON, 0.006, 0.012)
    if only is None or "glass" in only:
        glazing(P, L, H)
    return P


def chain_open(*runs):
    out = [np.asarray(runs[0], float)]
    for r in runs[1:]:
        r = np.asarray(r, float)
        out.append(r[1:] if np.linalg.norm(r[0] - out[-1][-1]) < 2e-3 else r)
    return np.concatenate(out)


def shrink(form, fam, L, d):
    """A loop drawn in by d all round; where it is too narrow for that the ends pull back"""
    q = fam.flat(np.asarray(L, float))
    q = q[np.linalg.norm(q - np.roll(q, 1, 0), axis=1) > 1e-6]
    if area2(q) < 0:
        q = q[::-1]
    q = densify(q, 0.006)
    t = unit(np.roll(q, -1, 0) - np.roll(q, 1, 0))
    r = q - np.stack([t[:, 1], -t[:, 0]], 1) * d
    r = r[inside(r, [q]) & (loop_distance(r, [q]) > 0.985 * d)]
    return land(form, fam, thin(r, 0.012))


def glazing(P, L, H):
    """Windscreen, rear screen and side glass: each pane sits a few millimetres under the body in a black band"""
    p = P["screen"] = Part("windscreen")
    loop = whole(chain_open(L["screen_top"], L["screen_side"][::-1], L["screen_foot"][::-1]))
    pane(p, TOPV, loop, 0.030)
    p = P["rear_screen"] = Part("rear_screen")
    loop = whole(chain_open(L["rear_top"], L["rear_side"], L["rear_foot"][::-1]))
    pane(p, TOPV, loop, 0.028)
    # side: the door's window ahead of the B-post, a carbon panel behind it
    top, foot = L["dlo_top"], L["dlo_foot"]
    ya, yb = 0.555, 0.610          # the post at its foot and its lean back
    t0, t1 = split_at(top, ya - 0.035), split_at(top, yb - 0.030)
    f0, f1 = split_at(foot, ya), split_at(foot, yb)
    p = P["side_glass"] = Part("side_glass")
    front = chain(t0[0], line(BASE, ARC, [("side", *t0[0][-1][1:]), ("side", *f0[0][-1][1:])]), f0[0][::-1])
    pane(p, ARC, front, 0.016)
    p = P["side_post"] = Part("side_post")
    post = chain(t0[0][-1:], split_at(t0[1], yb - 0.030)[0], line(BASE, ARC, [("side", *t1[0][-1][1:]), ("side", *f1[0][-1][1:])]),
                 split_at(f0[1], yb)[0][::-1], line(BASE, ARC, [("side", *f0[0][-1][1:]), ("side", *t0[0][-1][1:])]))
    panel(p, BASE, ARC, [post], BLACK, gap=0.003, r=0.0015, flange=0.010, corner=0.003)
    p = P["side_rear"] = Part("side_rear_panel")
    rear = chain(t1[1], f1[1][::-1], line(BASE, ARC, [("side", *f1[0][-1][1:]), ("side", *t1[0][-1][1:])]))
    panel(p, BASE, ARC, [rear] + H.get("side_rear", []), CARBON, corner=0.010, sink=0.0015, edges=[(0.004, 0.0018, 0.010)] + H.get("side_rear_edges", []))


def pane(part, fam, loop, band, sink=0.0030):
    """A pane with its printed black band: the band is a frame of its own, flush with the glass"""
    inner = shrink(BASE, fam, loop, band)
    panel(part, BASE, fam, [loop, inner], BLACK, gap=0.004, r=0.0016, flange=0.012, corner=0.014, sink=sink,
          edges=[(0.005, 0.0016, 0.012), (0.0, 0.0, 0.0)])
    panel(part, BASE, fam, [inner], GLASS, corner=0.014, sink=sink, edges=[(0.0, 0.0, 0.0)])
