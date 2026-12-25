"""
The LC-GT3 v3 body's panels: where the shut lines run, and each panel cut along them from the form.

A shut line is drawn once, by a few keys measured in whichever view shows it best, and both panels that meet there use
it, so the gap between them is even all the way. The left side is drawn; symmetric panels cross the middle.
"""
import math

import numpy as np

import exterior_print as X
import form as F
from form import RIM, RIMT, ARC, REARV, TOPV, SIDEV, line, land
from skin import Part, densify, grid, panel, thin
from smooth import Spline, area2, inside, loop_distance, round_corners, unit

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


def shut_lines(face):
    """Every shut line by name. `face`: the module that draws the front end; the lines ahead of the front wheel are its own"""
    B, D = BASE, DOOR
    L = face.lines()
    # bonnet: its sides in the valley beside the wings' crowns, its rear edge at the cowl
    L["bonnet_side"] = line(B, face.BONNET, [face.BONNET_CORNER, ("top", 0.600, -1.79), ("top", 0.622, -1.60), ("top", 0.643, -1.30),
                                      ("top", 0.658, -1.0), ("top", 0.667, -0.75), ("top", 0.672, -0.515)])
    L["bonnet_rear"] = line(B, TOPV, [("top", 0, -0.735), ("top", 0.30, -0.711), ("top", 0.52, -0.632), ("top", 0.672, -0.515)])
    # windscreen and rear screen
    # (the glass runs down behind the bonnet's edge, under the driver's line over the bonnet)
    L["screen_foot"] = line(B, TOPV, [("top", 0, -0.700), ("top", 0.30, -0.676), ("top", 0.52, -0.592), ("top", 0.705, -0.362)])
    L["screen_side"] = line(B, ARC, [("top", 0.705, -0.362), ("top", 0.680, -0.25), ("top", 0.640, -0.10), ("top", 0.585, 0.082)])
    L["screen_top"] = line(B, TOPV, [("top", 0, 0.050), ("top", 0.30, 0.056), ("top", 0.585, 0.082)])
    L["rear_top"] = line(B, TOPV, [("top", 0, 0.985), ("top", 0.30, 0.991), ("top", 0.535, 1.014)])
    L["rear_side"] = line(B, TOPV, [("top", 0.535, 1.014), ("top", 0.556, 1.18), ("top", 0.553, 1.40), ("top", 0.525, 1.60)])
    L["rear_foot"] = line(B, TOPV, [("top", 0, 1.640), ("top", 0.30, 1.631), ("top", 0.525, 1.60)])
    # the side glass's opening: its top edge from the front tip to the rear one, its bottom edge
    L["dlo_top"] = line(B, ARC, [("side", -0.318, 0.868), ("side", -0.302, 0.887), ("side", -0.262, 0.914), ("side", -0.20, 0.947), ("side", -0.05, 1.029), ("side", 0.10, 1.083), ("side", 0.30, 1.113),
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
    # the tail: deck to quarter; the shell's open edge, under the deck's lip to the middle and round the corner down to the quarter's foot; and
    # the quarter's lower edge out of the wheel opening
    L["deck_side"] = line(B, RIMT, [("top", 0.525, 1.60), ("top", 0.560, 1.72), ("top", 0.606, 1.88), ("top", 0.634, 2.05), ("rear", 0.645, LIP_Z)])
    L["lip_in"], L["quarter_rear"] = split_at(line(B, REARV, [("rear", x, z) for x, z in ((0, LIP_Z), (0.30, LIP_Z), (0.645, LIP_Z), (0.780, LIP_Z - 0.001), (0.858, LIP_Z - 0.008), (0.904, LIP_Z - 0.030), (0.926, 0.774),
                                                                                         (0.934, 0.710), (0.936, 0.640), (0.935, 0.570), (0.932, QUARTER_Z))]), 0.645, 0)
    L["quarter_low"] = leave_arch("R", [("side", 1.705, 0.542), ("side", 1.760, 0.516), ("side", 1.827, 0.506), ("side", 1.93, 0.504), ("rear", 0.932, QUARTER_Z)], RIMT)
    L["sill_top"] = line(B, RIM, [("side", y, float(sill_z(y))) for y in (-0.42, 0.0, 0.4, 0.75, 0.95)])
    return L


DOOR_Y = -0.462                       # the door's front edge where it crosses the crease
SCOOP_TOP = 0.655                     # where the crease ends in the rear intake's lip
LIP_Z, QUARTER_Z = 0.846, F.TAIL_FOOT       # the paint's edges at the back: under the deck's lip, and at the quarter's foot
TAIL_C = 0.672                        # the height of the rear lamp's middle
CLIP_Z = 0.50                         # how high the front end's shut line meets the wheel opening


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


def bezel_flat(a, b, n=120):
    """The tail light's outline in the rear view: a wide oval, a little flatter along the top"""
    o = oval(a, b, n=n, p=3.6, q=2.6)
    o[:, 1] += TAIL_C + 0.006 * (o[:, 0] / a) ** 2
    return o


# ---------------------------------------------------------------------------------------------------------------------
# The panels
# ---------------------------------------------------------------------------------------------------------------------
PAINT, CARBON, BLACK = "body_paint_primary", "carbon_fibre", "trim_black_satin"
TINTED, CLEAR = "glass_window_tint", "glass_window_clear"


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
    if want("door", "quarter"):
        r = F.ledge_guide(B, RIM, L["dlo_foot"], -0.24, 0.90)
        m = F.ledge_mask(B, -0.25, 0.91)
        for name in ("door", "quarter"):
            G[name] = G.get(name, []) + [(r, m)]
    if want("door"):
        sh = F.shoulder_guide(B, RIM, at(0.9, -0.42, 0.8), at(0.9, 0.66, 0.8))
        G["door"] += [(sh, F.shoulder_mask(B, -0.43, 0.67)), (F.crease_guide(D, DOOR_Y + 0.006, SCOOP_TOP - 0.004), F.crease_mask(DOOR_Y, SCOOP_TOP)), F.under_guide(B, sh[-1], -0.41, 0.65)]
    return G


SMOOTH = dict(even=0.20, angle=4.5)     # the painted skin's mesh: how far its shading may lie beside the form, and how far it may bend from one point to the next (degrees)


def build_panels(L, H, face, only=None):
    """Every body panel as a dict of Parts. H: the holes cut in them (loops on the surface) and those holes' edges, from
    the modules that fill them. `face` cuts the panels ahead of the front wheel. `only`: just the panels named"""
    P, G = {}, guides(L, only)
    for name, rows in face.guides().items():
        G[name] = G.get(name, []) + rows

    a0 = arch_angle("F", CLIP_Z, True)

    def cut(name, title, form, fam, loop, material, corner, flange, r=0.0025, **kw):
        if only is None or name in only:
            p = P[name] = Part(title)
            panel(p, form, fam, [loop] + H.get(name, []), material, corner=corner, edges=[(GAP, r, flange)] + H.get(name + "_edges", []),
                  guides=G.get(name, ()), **{**(SMOOTH if material == PAINT else {}), **kw})

    B, D = BASE, DOOR
    foot = split_at(L["dlo_foot"], 0.585)

    loop = chain(mirror_run(L["bonnet_front"]), L["bonnet_side"], mirror_run(L["bonnet_rear"])[::-1], L["bonnet_side"][::-1] * [-1, 1, 1])
    cut("bonnet", "bonnet", B, face.BONNET, loop, PAINT, 0.014, 0.016)

    loop = whole(chain_open(L["bonnet_rear"], L["cowl_corner"], L["screen_foot"][::-1]))
    cut("cowl", "cowl", B, TOPV, loop, BLACK, 0.004, 0.012, sink=COWL_SINK)

    face.cut_panels(cut, L)

    loop = chain(L["clip"][::-1], L["bonnet_side"], L["cowl_corner"], L["pillar_foot"], L["door_front"], L["wing_trail"][::-1], arch_run("F", LEAVE, a0, 80))
    cut("wing", "front_wing", B, RIM, loop, PAINT, face.at_arch(0.007), 0.028, r=0.0020)

    # the hollow behind the wheel, under the wing's lower edge
    low = [("side", y, float(F.CREASE(y)) - 0.006) for y in (-0.945, -0.90, -0.80, -0.65, DOOR_Y)]
    front_low = L["door_front_low"]
    loop = chain(line(D, SIDEV, low), front_low[front_low[:, 2] < low[-1][2] - 0.004], line(D, SIDEV, [("side", -0.436, float(sill_z(-0.436)), "c"), ("side", -0.436, 0.074, "c"), ("side", -0.945, 0.074, "c"), low[0]]))
    cut("cove", "wheel_exit_skin", D, SIDEV, loop, CARBON, 0.004, 0.012, r=0.0040)

    foot_d = line(D, RIM, [("side", y, float(sill_z(y))) for y in (0.590, 0.35, 0.10, -0.15, -0.30, -0.436)])
    loop = chain(foot[0], L["door_rear"], L["door_rear_low"], foot_d, L["door_front_low"][::-1], L["door_front"][::-1])
    cut("door", "door", D, RIM, loop, PAINT, 0.006, 0.018)
    # the cheek: the door's undercut carried on in under the haunch
    y1 = 0.925
    loop = chain(L["door_rear_low"], line(D, SIDEV, [("side", y, float(sill_z(y))) for y in (0.590, 0.70, 0.80, y1)]),
                 line(D, SIDEV, [("side", y1, float(sill_z(y1))), ("side", y1, float(F.CREASE(y1)) - 0.012)]),
                 line(D, SIDEV, [("side", y, float(F.CREASE(y)) - 0.012) for y in (y1, 0.84, 0.75)] + [("side", SCOOP_TOP, float(F.CREASE(SCOOP_TOP)))]))
    cut("cheek", "intake_cheek", D, SIDEV, loop, PAINT, 0.006, 0.012)

    corner = ("side", *arch_point("R", float(sill_z(0.985)), True))
    c0 = arch_angle("R", float(sill_z(0.985)), True)
    sill = line(B, RIM, [corner, ("side", 0.90, float(sill_z(0.90))), ("side", 0.806, float(sill_z(0.806)))])
    loop = chain(foot[1], L["pillar_rear"], L["deck_side"], L["quarter_rear"], L["quarter_low"][::-1], arch_run("R", LEAVE, c0, 80), sill, L["scoop_lip"][::-1],
                 L["door_rear"][::-1])
    cut("quarter", "rear_quarter", B, RIM, loop, PAINT, 0.005, 0.028, r=0.0022)

    half = chain_open(L["screen_top"], L["screen_side"][::-1], L["pillar_foot"], L["dlo_top"], L["pillar_rear"], L["rear_side"][::-1], L["rear_top"][::-1])
    cut("roof", "roof", B, ARC, whole(half), PAINT, 0.007, 0.014)

    cut("deck", "deck", B, RIMT, whole(chain_open(L["rear_foot"], L["deck_side"], L["lip_in"][::-1])), PAINT, 0.006, 0.020)

    if only is None or "glass" in only:
        glazing(P, L, H)
    return P


COWL_SINK = 0.018                     # the trough the wiper stands in, between the bonnet and the glass
FRIT, PILLAR_FRIT = 0.028, 0.008      # how wide the black band printed round the windscreen is along its top, and up its pillars


def chain_open(*runs):
    out = [np.asarray(runs[0], float)]
    for r in runs[1:]:
        r = np.asarray(r, float)
        out.append(r[1:] if np.linalg.norm(r[0] - out[-1][-1]) < 2e-3 else r)
    return np.concatenate(out)


def shrink(form, fam, L, d):
    """A loop drawn in by d all round (or by d(points), where it differs); where it is too narrow for that the ends pull back"""
    q = fam.flat(np.asarray(L, float))
    q = q[np.linalg.norm(q - np.roll(q, 1, 0), axis=1) > 1e-6]
    if area2(q) < 0:
        q = q[::-1]
    q = densify(q, 0.006)
    t = unit(np.roll(q, -1, 0) - np.roll(q, 1, 0))
    d = d(q)[:, None] if callable(d) else np.full((len(q), 1), d)
    r = q - np.stack([t[:, 1], -t[:, 0]], 1) * d
    r = r[inside(r, [q]) & (loop_distance(r, [q]) > 0.985 * d[:, 0])]
    return land(form, fam, thin(r, 0.012))


def glazing(P, L, H):
    """Windscreen, rear screen and side glass: each pane sits a few millimetres under the body in a black band"""
    p = P["screen"] = Part("windscreen")
    loop = whole(chain_open(L["screen_top"], L["screen_side"][::-1], L["screen_foot"][::-1]))
    # the strip of vinyl along its top, from band to band, painted with the livery. It takes the glass's place there, so the two never flicker
    strip = pane(p, TOPV, loop, screen_band(L), dots=True, cut=banner_foot(L))
    panel(P.setdefault("banner", Part("windscreen_banner")), BASE, TOPV, [strip], PAINT, corner=0, sink=0.0030, edges=[(0.0, 0.0, 0.0)], h=0.06)
    V, N, T = P["banner"].arrays()
    p.add(V - N * 0.0006, -N, T[:, ::-1], TINTED)                  # from inside it's a dark strip the driver can still see the start lights through
    p = P["rear_screen"] = Part("rear_screen")
    loop = whole(chain_open(L["rear_top"], L["rear_side"], L["rear_foot"][::-1]))
    pane(p, TOPV, loop, 0.022, dots=True)
    # side: the door's window ahead of the B-post, a carbon panel behind it
    top, foot = L["dlo_top"], L["dlo_foot"]
    ya, yb = 0.555, 0.610          # the post at its foot and its lean back
    t0, t1 = split_at(top, ya - 0.035), split_at(top, yb - 0.030)
    f0, f1 = split_at(foot, ya), split_at(foot, yb)
    p = P["side_glass"] = Part("side_glass")
    front = chain(t0[0], line(BASE, ARC, [("side", *t0[0][-1][1:]), ("side", *f0[0][-1][1:])]), f0[0][::-1])
    pane(p, ARC, front, side_band, CLEAR)
    p = P["side_post"] = Part("side_post")
    post = chain(t0[0][-1:], split_at(t0[1], yb - 0.030)[0], line(BASE, ARC, [("side", *t1[0][-1][1:]), ("side", *f1[0][-1][1:])]),
                 split_at(f0[1], yb)[0][::-1], line(BASE, ARC, [("side", *f0[0][-1][1:]), ("side", *t0[0][-1][1:])]))
    panel(p, BASE, ARC, [post], BLACK, gap=0.003, r=0.0015, flange=0.010, corner=0.003)
    p = P["side_rear"] = Part("side_rear_panel")
    rear = quarter_window(L)
    panel(p, BASE, ARC, [rear] + H.get("side_rear", []), CARBON, corner=0.010, sink=0.0015, edges=[(0.004, 0.0018, 0.010)] + H.get("side_rear_edges", []))


def side_band(q):
    """The door window's black band at points (n, 2) of ARC: narrow beside the windscreen pillar, wider towards the back"""
    return np.interp(land(BASE, ARC, q)[:, 1], [0.0, 0.28], [PILLAR_FRIT, 0.016])


def screen_band(L):
    """The windscreen's black band: next to nothing along the foot, where the driver looks over the bonnet, and narrow up the
    pillars, where it would only make them wider for the driver"""
    foot = np.concatenate([L["screen_foot"][::-1] * [-1, 1, 1], L["screen_foot"][1:]])[:, :2]
    return lambda q: np.where(np.abs(q[:, 1] - np.interp(q[:, 0], foot[:, 0], foot[:, 1])) + 9 * (np.abs(q[:, 0]) > 0.700) < 0.006, 0.006, np.interp(np.abs(q[:, 0]), [0.40, 0.54], [FRIT, PILLAR_FRIT]))


def quarter_window(L):
    """The panel behind the door's window: its outline"""
    t, f = split_at(L["dlo_top"], 0.580)[1], split_at(L["dlo_foot"], 0.610)[1]
    return chain(t, f[::-1], line(BASE, ARC, [("side", *f[0][1:]), ("side", *t[0][1:])]))


def banner_foot(L, high=0.106):
    """The lower edge of the strip along the windscreen's top, `high` under the black band (seen from above): its y at x"""
    top = L["screen_top"][:, :2]
    return lambda x: np.interp(np.abs(x), top[:, 0], top[:, 1]) - FRIT - high


def cut_across(q, line):
    """A flat loop cut in two along y = line(x): the part behind the line and the part ahead of it, with the same points along the cut"""
    q = densify(q, 0.004)
    over = q[:, 1] - line(q[:, 0])
    k = np.nonzero((over > 0) & (np.roll(over, 1) <= 0))[0][0]
    q, over = np.roll(q, -k, 0), np.roll(over, -k)                 # starts just behind the line
    m = int(np.nonzero(over <= 0)[0][0])
    assert (over[m:] <= 0).all()
    cross = lambda i, j: q[i] + (q[j] - q[i]) * over[i] / (over[i] - over[j])
    a, b = cross(-1, 0), cross(m - 1, m)
    x = np.linspace(b[0], a[0], 48)
    seam = np.concatenate([[b], np.stack([x, line(x)], 1)[1:-1], [a]])
    clear = lambda run: run[(np.linalg.norm(run - a, axis=1) > 0.003) & (np.linalg.norm(run - b, axis=1) > 0.003)]
    return np.concatenate([seam, clear(q[:m])]), np.concatenate([seam[::-1], clear(q[m:])])


def pane(part, fam, loop, band, glass=TINTED, dots=False, sink=0.0030, cut=None):
    """A pane with the black band printed behind its edge: the band is a frame of its own, as smooth as the glass and flush with it, and
    the pane's cut edge is the glass's own green. `dots`: the print runs out in dots. `cut`: the glass stops at this line, y at x; what's
    left of the pane behind it comes back as an outline"""
    inner = shrink(BASE, fam, loop, band)
    k = len(part.V)
    panel(part, BASE, fam, [loop, inner], X.SHEET, gap=0.004, r=0.0016, flange=0.012, corner=0.014, sink=sink,
          edges=[(0.005, 0.0016, 0.012), (0.0, 0.0, 0.0)])
    part.U[k] = np.tile(X.plain("gloss"), (len(part.V[k]), 1))
    X.dye(part, "edge", k + 1)
    edge, rest = round_corners(fam.flat(inner), 0.014), None
    if cut:
        rest, clear = cut_across(edge, cut)
        panel(part, BASE, fam, [clear], glass, corner=0, sink=sink, edges=[(0.0, 0.0, 0.0)])
    else:
        panel(part, BASE, fam, [inner], glass, corner=0.014, sink=sink, edges=[(0.0, 0.0, 0.0)])
    if dots:
        fringe(part, fam, edge, sink + 0.0012, cut=cut)
    return rest


def fringe(part, fam, q, sink, wide=0.0160, cut=None):
    """Rows of dots along the inside of a band's edge, a hair under the glass. `q`: that edge, a flat loop, anticlockwise. `cut`: none behind this line"""
    if cut:
        q = densify(q, 0.004)
        ahead = q[:, 1] <= cut(q[:, 0])
        k = np.nonzero(ahead & ~np.roll(ahead, 1))[0][0]
        q = np.roll(q, -k, 0)[np.roll(ahead, -k)]
    P = land(BASE, fam, thin(densify(q, 0.030) if not cut else q, 0.012))
    if not cut:
        P = np.concatenate([P, P[:1]])
    n = BASE.normal(P)
    a = unit(np.diff(P, axis=0))
    a = np.concatenate([a[:1], a, a[-1:]] if cut else [a[-1:], a, a[:1]])
    t, share = unit(a[:-1] + a[1:]), np.sqrt(0.5 + 0.5 * (a[:-1] * a[1:]).sum(1))
    o = np.cross(n, t) / np.maximum(share, 0.6)[:, None]
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    s *= round(s[-1] / 0.032) * 0.032 / s[-1]                     # a whole number of dots all the way round
    G = np.stack([P - o * 0.0010, P + o * (wide - 0.0010)])
    part.U[len(part.V)] = X.strip("dots", s[None], np.array([[0.0], [1.0]])).reshape(-1, 2)
    grid(part, G - n * sink, X.SHEET, N=np.stack([n, n]))
