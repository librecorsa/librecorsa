"""
The LC-GT3 v3 body's panels: where the shut lines run, and each panel cut along them from the form.

A shut line is drawn once, by a few keys measured in whichever view shows it best, and both panels that meet there use
it, so the gap between them is even all the way. The left side is drawn; symmetric panels cross the middle.
"""
import math

import numpy as np

import form as F
from form import RIM, RIMT, ARC, REARV, TOPV, SIDEV, line, land
from skin import Part, densify, panel, thin
from smooth import Spline, area2, inside, loop_distance, unit

BASE, DOOR = F.Form(), F.Form(door=True)
GAP = 0.0040           # between two panels


_SILL = Spline([-0.96, -0.80, -0.62, -0.45, -0.25, 0.0, 0.50, 1.0], [0.306, 0.284, 0.238, 0.206, 0.198, 0.201, 0.224, 0.250])


def sill_z(y):
    """The top of the sill, which is the foot of the doors: it climbs a little towards the rear wheel, and more towards
    the front one, where it becomes the board behind it"""
    return _SILL(y)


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
LEAVE = 38             # the angle at which both openings' edges leave the circle behind their wheel (0 straight behind, 90 above)


def leave_arch(end, keys, fam):
    """The edge that carries on from a wheel opening and runs out along the flank: it leaves the circle along its own line"""
    c = F.ARCH[end]
    yc = (-F.WHEEL_Y if end == "F" else F.WHEEL_Y) + c["dy"]
    on = [("side", yc + c["r"] * math.cos(a), F.HUB_Z[end] + c["dz"] + c["r"] * math.sin(a)) for a in np.radians((LEAVE + 16, LEAVE + 8, LEAVE))]
    return line(BASE, fam, on + keys, per=10)[20:]


def shut_lines():
    B, D = BASE, DOOR
    L = {}
    # the nose clip: over the bonnet's front edge just behind the crease, on over the lamp and down to the wheel, all one line
    keys = [("top", 0, -2.006), ("top", 0.25, -1.998), ("top", 0.44, -1.970), ("top", 0.585, -1.922), ("top", 0.70, -1.867), ("top", 0.80, -1.804), ("top", 0.885, -1.737)]
    over = line(B, TOPV, keys[:-1])
    round_ = line(B, RIM, keys[3:] + [("side", -1.713, 0.640), ("side", -1.701, 0.572), ("side", *arch_point("F", 0.50, True))])
    L["bonnet_front"], rest = split_at(over, 0.585, 0)
    L["clip"] = chain_open(split_at(rest, 0.70, 0)[0], split_at(round_, 0.70, 0)[1])
    # bonnet: its sides in the valley beside the wings' crowns, its rear edge at the cowl
    L["bonnet_side"] = line(B, TOPV, [("top", 0.585, -1.922), ("top", 0.600, -1.79), ("top", 0.622, -1.60), ("top", 0.643, -1.30),
                                      ("top", 0.658, -1.0), ("top", 0.667, -0.75), ("top", 0.672, -0.515)])
    L["bonnet_rear"] = line(B, TOPV, [("top", 0, -0.715), ("top", 0.30, -0.690), ("top", 0.52, -0.615), ("top", 0.672, -0.515)])
    # windscreen and rear screen
    L["screen_foot"] = line(B, TOPV, [("top", 0, -0.622), ("top", 0.30, -0.597), ("top", 0.52, -0.510), ("top", 0.705, -0.362)])
    L["screen_side"] = line(B, ARC, [("top", 0.705, -0.362), ("top", 0.680, -0.25), ("top", 0.640, -0.10), ("top", 0.585, 0.082)])
    L["screen_top"] = line(B, TOPV, [("top", 0, 0.050), ("top", 0.30, 0.056), ("top", 0.585, 0.082)])
    L["rear_top"] = line(B, TOPV, [("top", 0, 0.985), ("top", 0.30, 0.991), ("top", 0.535, 1.014)])
    L["rear_side"] = line(B, TOPV, [("top", 0.535, 1.014), ("top", 0.556, 1.18), ("top", 0.553, 1.40), ("top", 0.525, 1.60)])
    L["rear_foot"] = line(B, TOPV, [("top", 0, 1.640), ("top", 0.30, 1.631), ("top", 0.525, 1.60)])
    # the side glass's opening: its top edge from the front tip to the rear one, its bottom edge
    L["dlo_top"] = line(B, ARC, [("side", -0.318, 0.868), ("side", -0.302, 0.887), ("side", -0.262, 0.914), ("side", -0.20, 0.947), ("side", -0.05, 1.024), ("side", 0.10, 1.080), ("side", 0.30, 1.113),
                                 ("side", 0.50, 1.117), ("side", 0.70, 1.094), ("side", 0.90, 1.036), ("side", 1.09, 0.945)])
    L["dlo_foot"] = line(B, ARC, [("side", -0.318, 0.868), ("side", -0.22, 0.869), ("side", -0.10, 0.873), ("side", 0.20, 0.879), ("side", 0.50, 0.888), ("side", 0.80, 0.903),
                                  ("side", 1.09, 0.945)])
    # from the cowl to the screen's lower corner, and over the A-pillar's foot to the side glass's tip
    L["cowl_corner"] = line(B, RIM, [("top", 0.672, -0.515), ("top", 0.695, -0.44), ("top", 0.705, -0.362)])
    L["pillar_foot"] = line(B, ARC, [("top", 0.705, -0.362), ("top", 0.750, -0.350), ("side", -0.318, 0.868)])
    # the front wing's lower edge: out of the wheel opening and into the crease along the door
    zc = float(F.CREASE(DOOR_Y))
    L["wing_trail"] = leave_arch("F", [("side", y, float(F.CREASE(y))) for y in (-1.005, -0.955, -0.90, -0.80, -0.65, DOOR_Y)], SIDEV)
    # doors: down the outer skin to the crease, then on down the undercut
    L["door_front"] = line(B, RIM, [("side", -0.318, 0.868), ("side", -0.362, 0.812), ("side", -0.420, 0.735), ("side", -0.452, 0.640), ("side", DOOR_Y, zc)])
    L["door_front_low"] = line(D, SIDEV, [("side", DOOR_Y, zc), ("side", -0.460, 0.38), ("side", -0.450, 0.28), ("side", -0.436, float(sill_z(-0.436)))])
    rear_top = split_at(L["dlo_foot"], 0.585)[0][-1]
    ys, zs = SCOOP_TOP, float(F.CREASE(SCOOP_TOP))
    L["door_rear"] = line(B, RIM, [("side", rear_top[1], rear_top[2]), ("side", 0.622, 0.80), ("side", 0.648, 0.70), ("side", ys, zs)])
    L["door_rear_low"] = line(D, SIDEV, [("side", ys, zs), ("side", 0.650, 0.45), ("side", 0.618, 0.30), ("side", 0.590, float(sill_z(0.590)))])
    # the rear intake's lip: the haunch's leading edge, from the end of the crease down to the sill
    L["scoop_lip"] = line(B, RIM, [("side", ys, zs), ("side", 0.714, 0.582), ("side", 0.764, 0.500), ("side", 0.792, 0.390), ("side", 0.803, 0.300), ("side", 0.806, float(sill_z(0.806)))])
    # roof to rear quarter: from the side window's rear tip along the C-pillar's foot to the rear screen's lower corner
    L["pillar_rear"] = line(B, ARC, [("side", 1.09, 0.945), ("top", 0.676, 1.22), ("top", 0.640, 1.36), ("top", 0.592, 1.50), ("top", 0.525, 1.60)])
    # the tail: deck to quarter, the edge of the paint under the deck's lip, the quarter's rear edge, and its lower edge out of
    # the wheel opening
    L["deck_side"] = line(B, RIMT, [("top", 0.525, 1.60), ("top", 0.560, 1.72), ("top", 0.606, 1.88), ("top", 0.634, 2.05), ("rear", 0.645, LIP_Z)])
    L["lip_in"], L["lip_out"] = split_at(line(B, REARV, [("rear", 0, LIP_Z), ("rear", 0.30, LIP_Z), ("rear", 0.645, LIP_Z), ("rear", 0.80, LIP_Z - 0.002), ("rear", 0.892, LIP_Z - 0.007)]), 0.645, 0)
    L["quarter_rear"] = line(B, REARV, [("rear", 0.892, LIP_Z - 0.007), ("rear", 0.902, 0.70), ("rear", 0.902, 0.58), ("rear", 0.894, QUARTER_Z)])
    L["quarter_low"] = leave_arch("R", [("side", 1.705, 0.542), ("side", 1.760, 0.516), ("side", 1.827, 0.506), ("side", 1.93, 0.504), ("side", 2.02, 0.5035), ("rear", 0.894, QUARTER_Z)], RIMT)
    L["sill_top"] = line(B, RIM, [("side", y, float(sill_z(y))) for y in (-0.42, 0.0, 0.4, 0.75, 0.95)])
    return L


DOOR_Y = -0.462                       # the door's front edge where it crosses the crease
SCOOP_TOP = 0.655                     # where the crease ends in the rear intake's lip
LIP_Z, QUARTER_Z = 0.846, F.TAIL_FOOT       # the paint's edges at the back: under the deck's lip, and at the quarter's foot
TAIL_C = 0.672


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
    """The tail light's outline in the rear view: a wide oval, a little flatter along the top"""
    o = oval(a, b, n=120, p=3.6, q=2.6)
    o[:, 1] += TAIL_C + 0.006 * (o[:, 0] / a) ** 2
    return o


def lamp_loop():
    """The headlight's opening: a slim blade that starts at a point beside the grille and widens to the corner"""
    keys = [("front", 0.452, 0.513, "c"), ("front", 0.58, 0.535), ("front", 0.72, 0.562), ("front", 0.882, 0.595, "c"), ("front", 0.896, 0.568),
            ("front", 0.890, 0.543, "c"), ("front", 0.74, 0.520), ("front", 0.60, 0.509), ("front", 0.452, 0.513, "c")]
    return line(BASE, F.FRONTV, keys)[:-1]


# ---------------------------------------------------------------------------------------------------------------------
# The panels
# ---------------------------------------------------------------------------------------------------------------------
PAINT, CARBON, BLACK, GLASS = "body_paint_primary", "carbon_fibre", "trim_black_satin", "glass_window_tint"


def whole(half):
    """A half loop that starts and ends on the middle line, closed by its mirror image"""
    return np.concatenate([half, (half[::-1] * [-1, 1, 1])[1:-1]])


def guides(L, only=None):
    """The rows of points each panel follows over the shoulders, along the flank's crease and round the wheel openings"""
    G = {}
    both = lambda rows: rows + [r * [-1, 1, 1] for r in rows]
    B, D = BASE, DOOR
    want = lambda *names: only is None or any(n in only for n in names)
    at = lambda x, y, z: float(RIM.flat(np.array([[x, y, z]]))[0, 0])

    def arch(end):
        r = [F.ARCH[end]["r"] + F.LIP + d for d in (-0.018, -0.009, -0.0035, 0.0, 0.0035, 0.009, 0.020)]
        return F.arch_guide(B, end, r), F.arch_mask(end, r[0] - 0.006, r[-1] + 0.006)
    if want("wing", "nose"):
        r, m = arch("F")
        sh = F.shoulder_guide(B, RIM, 0.0, at(0.9, -1.72, 0.65))
        G["nose"] = [(both(r), m), (both(sh), F.shoulder_mask(B, -2.4, -1.66))]
        sh = F.shoulder_guide(B, RIM, at(0.9, -1.90, 0.62), at(0.9, -0.30, 0.8))
        G["wing"] = [(r, m), (sh, F.shoulder_mask(B, -1.95, -0.29)), F.under_guide(B, sh[-1], -1.62, -0.31)]
    if want("quarter"):
        sh = F.shoulder_guide(B, RIM, at(0.9, 0.62, 0.8), RIM.TOTAL - 0.45)
        G["quarter"] = [arch("R"), (sh, F.shoulder_mask(B, 0.61, 2.5)), (F.tail_corner(B, 0.515, 0.865), F.tail_corner_mask(B, 0.50, 0.872)), F.under_guide(B, sh[-1], 0.63, 2.02)]
    if want("deck"):
        sh = F.shoulder_guide(B, RIM, RIM.TOTAL - 0.80, RIM.TOTAL)
        low = sh[-1][np.argsort(sh[-1][:, 0])]
        G["deck"] = [(both(sh), F.shoulder_mask(B, 1.95, 2.5)), F.across_guide(B, lambda x: np.interp(x, low[:, 0], low[:, 2]), (0.010, 0.024), float(low[-1, 0]) - 0.02)]
    if want("tail"):
        G["tail"] = [F.across_guide(B, lambda x: F.TAIL_FOOT + 0 * x, (-0.022, -0.010, -0.005, 0.0, 0.005, 0.010, 0.022), 0.88)]
    if want("door", "quarter"):
        r = F.ledge_guide(B, RIM, L["dlo_foot"], -0.24, 0.90)
        m = F.ledge_mask(B, -0.25, 0.91)
        for name in ("door", "quarter"):
            G[name] = G.get(name, []) + [(r, m)]
    if want("door"):
        sh = F.shoulder_guide(B, RIM, at(0.9, -0.42, 0.8), at(0.9, 0.66, 0.8))
        G["door"] += [(sh, F.shoulder_mask(B, -0.43, 0.67)), (F.crease_guide(D, DOOR_Y + 0.006, SCOOP_TOP - 0.004), F.crease_mask(DOOR_Y, SCOOP_TOP)), F.under_guide(B, sh[-1], -0.41, 0.65)]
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
    foot = split_at(L["dlo_foot"], 0.585)

    loop = chain(mirror_run(L["bonnet_front"]), L["bonnet_side"], mirror_run(L["bonnet_rear"])[::-1], L["bonnet_side"][::-1] * [-1, 1, 1])
    cut("bonnet", "bonnet", B, TOPV, loop, PAINT, 0.014, 0.016)

    loop = whole(chain_open(L["bonnet_rear"], L["cowl_corner"], L["screen_foot"][::-1]))
    cut("cowl", "cowl", B, TOPV, loop, BLACK, 0.004, 0.012, sink=0.006)

    # nose clip: everything ahead of the bonnet and the wings, down to the carbon of the chin
    chin = chin_line()
    a0, a1 = arch_angle("F", 0.50, True), arch_angle("F", CHIN_Z, True)
    cut("nose", "nose", B, RIM, whole(chain_open(L["bonnet_front"], L["clip"], arch_run("F", a0, a1), chin[::-1])), PAINT, 0.005, 0.028)
    foot_l = line(B, RIM, [("side", *arch_point("F", 0.105, True)), ("side", -1.75, 0.105), ("front", 0.80, 0.105), ("front", 0.5, 0.105), ("front", 0, 0.105)])
    cut("chin", "chin", B, RIM, whole(chain_open(chin, arch_run("F", a1, arch_angle("F", 0.105, True), 8), foot_l)), CARBON, 0.004, 0.018)

    loop = chain(L["clip"][::-1], L["bonnet_side"], L["cowl_corner"], L["pillar_foot"], L["door_front"], L["wing_trail"][::-1], arch_run("F", LEAVE, a0, 80))
    cut("wing", "front_wing", B, RIM, loop, PAINT, 0.007, 0.028, r=0.0020)

    # the hollow behind the wheel, under the wing's lower edge
    low = [("side", y, float(F.CREASE(y)) - 0.006) for y in (-0.945, -0.90, -0.80, -0.65, DOOR_Y)]
    loop = chain(line(D, SIDEV, low), L["door_front_low"], line(D, SIDEV, [("side", -0.436, float(sill_z(-0.436)), "c"), ("side", -0.436, 0.074, "c"), ("side", -0.945, 0.074, "c"), low[0]]))
    cut("cove", "wheel_exit_skin", D, SIDEV, loop, CARBON, 0.004, 0.012, r=0.0040)

    foot_d = line(D, RIM, [("side", y, float(sill_z(y))) for y in (0.590, 0.35, 0.10, -0.15, -0.30, -0.436)])
    loop = chain(foot[0], L["door_rear"], L["door_rear_low"], foot_d, L["door_front_low"][::-1], L["door_front"][::-1])
    cut("door", "door", D, RIM, loop, PAINT, 0.006, 0.018)
    # the cheek: the door's undercut carried on in under the haunch
    y1 = 0.925
    loop = chain(L["door_rear_low"], line(D, SIDEV, [("side", y, float(sill_z(y))) for y in (0.590, 0.70, 0.80, y1)]),
                 line(D, SIDEV, [("side", y1, float(sill_z(y1))), ("side", y1, float(F.CREASE(y1)) - 0.012)]),
                 line(D, SIDEV, [("side", y, float(F.CREASE(y)) - 0.012) for y in (y1, 0.84, 0.75)] + [("side", SCOOP_TOP, float(F.CREASE(SCOOP_TOP)))]))
    cut("cheek", "intake_cheek", D, SIDEV, loop, PAINT, 0.003, 0.012)

    corner = ("side", *arch_point("R", float(sill_z(0.985)), True))
    c0 = arch_angle("R", float(sill_z(0.985)), True)
    sill = line(B, RIM, [corner, ("side", 0.90, float(sill_z(0.90))), ("side", 0.806, float(sill_z(0.806)))])
    loop = chain(foot[1], L["pillar_rear"], L["deck_side"], L["lip_out"], L["quarter_rear"], L["quarter_low"][::-1], arch_run("R", LEAVE, c0, 80), sill, L["scoop_lip"][::-1],
                 L["door_rear"][::-1])
    cut("quarter", "rear_quarter", B, RIM, loop, PAINT, 0.005, 0.028, r=0.0022)

    half = chain_open(L["screen_top"], L["screen_side"][::-1], L["pillar_foot"], L["dlo_top"], L["pillar_rear"], L["rear_side"][::-1], L["rear_top"][::-1])
    cut("roof", "roof", B, ARC, whole(half), PAINT, 0.007, 0.014)

    cut("deck", "deck", B, RIMT, whole(chain_open(L["rear_foot"], L["deck_side"], L["lip_in"][::-1])), PAINT, 0.006, 0.020)

    # the panel round the light: carbon from corner to corner, set a little under the paint
    foot_l = line(B, REARV, [("rear", 0.894, QUARTER_Z, "c"), ("rear", 0.842, 0.499), ("rear", 0.804, 0.472), ("rear", 0.785, 0.420), ("rear", 0.778, 0.300, "c"), ("rear", 0.40, 0.313),
                             ("rear", 0.0, 0.318)])
    cut("tail", "tail_panel", B, RIMT, whole(chain_open(L["lip_in"], L["lip_out"], L["quarter_rear"], foot_l)), CARBON, 0.005, 0.024, r=0.0030, sink=TAIL_SINK)
    if only is None or "glass" in only:
        glazing(P, L, H)
    return P


TAIL_SINK = 0.009
CHIN_Z = 0.150


def chin_line():
    """Where the nose's paint ends and the carbon round the mouth begins, from the middle to the wheel opening"""
    mid = line(BASE, F.FRONTV, [("front", 0, 0.262), ("front", 0.35, 0.261), ("front", 0.56, 0.250), ("front", 0.68, 0.205), ("front", 0.78, 0.164), ("front", 0.86, 0.153)])
    end = line(BASE, RIM, [("front", 0.68, 0.205), ("front", 0.78, 0.164), ("front", 0.86, 0.153), ("side", -1.80, CHIN_Z), ("side", *arch_point("F", CHIN_Z, True))])
    return chain_open(split_at(mid, 0.78, 0)[0], split_at(end, 0.78, 0)[1])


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
    rear = quarter_window(L)
    panel(p, BASE, ARC, [rear] + H.get("side_rear", []), CARBON, corner=0.010, sink=0.0015, edges=[(0.004, 0.0018, 0.010)] + H.get("side_rear_edges", []))


def quarter_window(L):
    """The panel behind the door's window: its outline"""
    t, f = split_at(L["dlo_top"], 0.580)[1], split_at(L["dlo_foot"], 0.610)[1]
    return chain(t, f[::-1], line(BASE, ARC, [("side", *f[0][1:]), ("side", *t[0][1:])]))


def pane(part, fam, loop, band, sink=0.0030):
    """A pane with its printed black band: the band is a frame of its own, flush with the glass"""
    inner = shrink(BASE, fam, loop, band)
    panel(part, BASE, fam, [loop, inner], BLACK, gap=0.004, r=0.0016, flange=0.012, corner=0.014, sink=sink,
          edges=[(0.005, 0.0016, 0.012), (0.0, 0.0, 0.0)])
    panel(part, BASE, fam, [inner], GLASS, corner=0.014, sink=sink, edges=[(0.0, 0.0, 0.0)])
