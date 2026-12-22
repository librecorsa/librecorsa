"""
The LC-GT3 v3's front end: the oval grille, the wide duct under it, the corner ducts, the lamps' openings, splitter and
dive planes.

Where the air goes: the duct over the splitter and the oval feed the radiator, which leans forward behind them and empties
through the bonnet's two exits (top.py). Each corner duct feeds the brake behind it, and its outer slot blows along the wheel.
"""

import numpy as np

from form import FRONTV, RIM, SIDEV, TOPV, land, line
from panels import BASE, BLACK, CARBON, CLIP_Z, PAINT, arch_angle, arch_point, arch_run, chain_open, oval, split_at, whole
from parts import across, duct, fin, flat_loop, grow, hexmesh, mesh_sheet, recess
from skin import Part, cap, grid, panel, plate, tube, wall
from smooth import Spline, path, polyline_resample, round_corners, step, unit

GRILLE = dict(a=0.578, b=0.096, z=0.390, p=3.0, q=2.3)
MOUTH = (0.119, 0.223)              # its foot and its top


def shape():
    """This front end needs nothing changed in form.py's tables: they are its own"""


def lines():
    """The shut lines ahead of the front wheel"""
    # the front end's shut line: over the bonnet's front edge just behind the crease, on over the lamp and down to the wheel, all one line
    keys = [("top", 0, -2.006), ("top", 0.25, -1.998), ("top", 0.44, -1.970), ("top", 0.585, -1.922), ("top", 0.70, -1.867), ("top", 0.80, -1.804), ("top", 0.885, -1.737)]
    over = line(BASE, TOPV, keys[:-1])
    round_ = line(BASE, RIM, keys[3:] + [("side", -1.713, 0.640), ("side", -1.701, 0.572), ("side", *arch_point("F", CLIP_Z, True))])
    bonnet_front, rest = split_at(over, 0.585, 0)
    clip = chain_open(split_at(rest, 0.70, 0)[0], split_at(round_, 0.70, 0)[1])
    return {"bonnet_front": bonnet_front, "clip": clip}


CHIN_Z = 0.150


def chin_line():
    """Where the nose's paint ends and the carbon round the mouth begins, from the middle to the wheel opening"""
    mid = line(BASE, FRONTV, [("front", 0, 0.262), ("front", 0.35, 0.261), ("front", 0.56, 0.250), ("front", 0.68, 0.205), ("front", 0.78, 0.164), ("front", 0.86, 0.153)])
    end = line(BASE, RIM, [("front", 0.68, 0.205), ("front", 0.78, 0.164), ("front", 0.86, 0.153), ("side", -1.80, CHIN_Z), ("side", *arch_point("F", CHIN_Z, True))])
    return chain_open(split_at(mid, 0.78, 0)[0], split_at(end, 0.78, 0)[1])


def lamp_loop():
    """The headlight's opening: a slim blade that starts at a point beside the grille and widens to the corner"""
    keys = [("front", 0.452, 0.513, "c"), ("front", 0.58, 0.535), ("front", 0.72, 0.562), ("front", 0.882, 0.595, "c"), ("front", 0.896, 0.568),
            ("front", 0.890, 0.543, "c"), ("front", 0.74, 0.520), ("front", 0.60, 0.509), ("front", 0.452, 0.513, "c")]
    return line(BASE, FRONTV, keys)[:-1]


def cut_panels(cut, L):
    """The painted nose and the carbon under it"""
    # nose clip: everything ahead of the bonnet and the wings, down to the carbon of the chin
    chin = chin_line()
    a0, a1 = arch_angle("F", CLIP_Z, True), arch_angle("F", CHIN_Z, True)
    cut("nose", "nose", BASE, RIM, whole(chain_open(L["bonnet_front"], L["clip"], arch_run("F", a0, a1), chin[::-1])), PAINT, 0.005, 0.028)
    foot_l = line(BASE, RIM, [("side", *arch_point("F", 0.105, True)), ("side", -1.75, 0.105), ("front", 0.80, 0.105), ("front", 0.5, 0.105), ("front", 0, 0.105)])
    cut("chin", "chin", BASE, RIM, whole(chain_open(chin, arch_run("F", a1, arch_angle("F", 0.105, True), 8), foot_l)), CARBON, 0.004, 0.018)


def grille_flat(d=0.0):
    g = GRILLE
    o = oval(g["a"] + d, g["b"] + d, n=130, p=g["p"], q=g["q"])
    o[:, 1] += g["z"] + 0.010 * (o[:, 0] / g["a"]) ** 2       # the ends lift a little
    return o


def mouth_flat():
    z0, z1 = MOUTH
    half = path([(0.0, z1), (0.30, z1), (0.555, z1 - 0.008, "c"), (0.625, z0 + 0.045), (0.648, z0 + 0.003, "c"), (0.35, z0), (0.0, z0)], per=5)
    P = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    return round_corners(P, 0.022)


def corner_duct():
    """The left corner's opening: a tall blade whose top runs out under the lamp's outer end"""
    keys = [("front", 0.742, 0.432, "c"), ("front", 0.812, 0.454), ("front", 0.878, 0.468, "c"), ("front", 0.892, 0.33), ("front", 0.878, 0.205, "c"),
            ("front", 0.83, 0.188), ("front", 0.786, 0.183, "c"), ("front", 0.777, 0.30), ("front", 0.742, 0.432, "c")]
    return line(BASE, FRONTV, keys)[:-1]


def holes(L):
    """The openings in the nose clip and the chin, and their edges (gap, roll, flange)"""
    c, lamp = corner_duct(), lamp_loop()
    fl = np.array([-1, 1, 1])
    edges = [(0.0, 0.0060, 0.030)] + [(0.0, 0.0050, 0.0)] * 2 + [(0.0, 0.0025, 0.034)] * 2
    return {"nose": ([land(BASE, FRONTV, grille_flat()), c, c * fl, lamp, lamp * fl], edges), "chin": ([land(BASE, FRONTV, mouth_flat())], [(0.0, 0.0060, 0.024)])}


def build(P, L):
    p = P["front_openings"] = Part("front_openings")
    grille(p)
    mouth(p)
    q = Part("tmp")
    corner(q)
    lamp(q)
    dive_planes(q)
    p.merge(q.both())
    P["splitter"] = splitter()


def grille(p):
    o = land(BASE, FRONTV, grille_flat())
    duct(p, FRONTV, o, (0, 1, -0.06), 0.16, BLACK, taper=0.10, start=0.028, inset=0.006, corner=0, rows=1)
    # a carbon collar inside the painted lip
    q = flat_loop(FRONTV, grille_flat(-0.0065), h=0.04)
    for d0, d1, y0, y1 in ((0.0, -0.013, 0.012, 0.018), (-0.013, -0.016, 0.018, 0.045)):
        A, B = (land(BASE, FRONTV, grow(q, d)) + [0, y, 0] for d, y in ((d0, y0), (d1, y1)))
        wall(p, A, B, CARBON, inwards=(0, -1, 0))
    inner = grow(flat_loop(FRONTV, grille_flat()), -0.012)

    def back(f):
        P_ = land(BASE, FRONTV, f)
        return P_ + np.array([0, 0.062, 0]) + np.stack([0 * f[:, 0], 0.02 * (np.abs(f[:, 0]) / 0.55) ** 2, 0 * f[:, 0]], 1)
    hexmesh(p, inner, back, 0.0245, 0.0034, "grille_mesh_black")
    # one full-width blade across the oval
    g = GRILLE

    def blade(f):
        x, u = f[:, 0], f[:, 1]
        base = land(BASE, FRONTV, np.stack([x, np.full(len(x), g["z"])], 1))
        return np.stack([x, base[:, 1] + 0.014 + u, g["z"] + 0.010 * (x / g["a"]) ** 2 - 0.10 * u + 0.004], 1)
    w = g["a"] - 0.013
    plate(p, [(-w, 0), (w, 0), (w - 0.015, 0.046), (0.015 - w, 0.046)], blade, 0.0085, CARBON, h=0.09, corner=0.006, edge_h=0.09)


VANES = (0.215, 0.455)


def mouth(p, flat=None, vanes=None, top=MOUTH[1]):
    """The duct over the splitter, with its mesh, the radiator behind it and turning vanes at `vanes`"""
    flat = mouth_flat() if flat is None else flat
    m = land(BASE, FRONTV, flat)
    duct(p, FRONTV, m, (0, 1, 0.22), 0.26, BLACK, taper=0.05, start=0.022, inset=0.005, corner=0, back_material=None, rows=1)
    f = grow(flat_loop(FRONTV, flat), -0.006)

    def back(q):
        P_ = land(BASE, FRONTV, q)
        return np.stack([q[:, 0], np.maximum(P_[:, 1], -2.16) + 0.110 + (q[:, 1] - 0.12) * 0.45, q[:, 1]], 1)
    mesh_sheet(p, f, back)
    # the radiator's face, leaning back behind the mouth and the grille
    x, t = np.linspace(-0.66, 0.66, 9), np.array([0.0, 1.0])
    core = np.stack([np.stack([x, np.full(9, -1.890 + 0.20 * k), np.full(9, 0.078 + 0.50 * k)], 1) for k in t])
    grid(p, core, "liner_black", out=(0, -1, 0.4))
    # turning vanes: two a side; the outer pair stands in line with the splitter's stays
    for x in vanes or VANES:
        y0 = float(land(BASE, FRONTV, np.array([[x, 0.16]]))[0, 1])
        for s in (1, -1):
            fin(p, [(y0 + 0.012, 0.075), (y0 + 0.030, top + 0.012), (y0 + 0.19, top + 0.012), (y0 + 0.22, 0.075)], s * x, 0.0065, CARBON, corner=0.008, h=0.2)


def corner(p):
    """The corner's duct: a painted chamfer leads in from the skin, wide on the inner side, to the opening of the duct"""
    q = flat_loop(RIM, corner_duct(), 0.005, h=0.028)
    share = np.clip((q[:, 0] - q[:, 0].min()) / np.ptp(q[:, 0]), 0, 1)
    P = land(BASE, RIM, q)
    A = P - BASE.normal(P) * 0.0050
    inset = (0.0270 - 0.0200 * step(share, 0.15, 0.75))[:, None]
    B = land(BASE, RIM, grow(q, -inset)) + np.array([0.0, 0.024, 0.0])
    grid(p, np.stack([A, B]), PAINT, closed_v=True, N=chamfer_normals(A, B))
    ax = unit(np.array([-0.20, 1.0, 0.02]))
    c = B.mean(0)
    end = B + ax * 0.16
    end = c + ax * 0.16 + (end - ax * ((end - (c + ax * 0.16)) @ ax)[:, None] - c - ax * 0.16) * 0.84
    grid(p, np.stack([B, end]), BLACK, closed_v=True, out=(c + ax * 0.08) - 0.5 * (B + end))
    cap(p, end, "liner_black", -ax)
    # the vane that splits the brake's air (inside) from the air curtain (outside)
    top, bot = np.array([0.826, 0.452]), np.array([0.842, 0.190])
    G = []
    for t in np.linspace(0.02, 0.98, 6):
        x, zz = top + (bot - top) * t
        e = land(BASE, FRONTV, np.array([[x, zz]]))[0]
        G.append([e + [0.0, 0.022, 0], e + [-0.012, 0.080, 0], e + [-0.040, 0.15, 0]])
    G = np.array(G)
    for o in (0.0030, -0.0030):
        grid(p, G + [o, 0, 0], CARBON, out=(o, 0, 0))
    e0, e1 = G[:, 0] + [0.0030, 0, 0], G[:, 0] - [0.0030, 0, 0]
    wall(p, e0, G[:, 0] - [0, 0.003, 0], CARBON, closed=False, inwards=(0.5, -1, 0))
    wall(p, G[:, 0] - [0, 0.003, 0], e1, CARBON, closed=False, inwards=(-0.5, -1, 0))


def chamfer_normals(A, B):
    """Flat across the chamfer, so its two edges stay crisp"""
    t = np.roll(A, -1, 0) - np.roll(A, 1, 0)
    n = unit(np.cross(t, B - A))
    n = n * np.sign((n * [0, -1.0, 0]).sum(1).sum() or 1.0)
    return np.stack([n, n])


def lamp(p):
    """The lamp: its lens set back under the skin's edge, over a dark bowl deep enough for projectors, with the two light bars'
    carriers standing in it"""
    L = lamp_loop()
    recess(p, RIM, L, lambda q: np.full(len(q), 0.078), "lc_headlight_housing", corner=0.006, start=0.016, inset=0.003, h=0.04)
    panel(p, BASE, RIM, [L], "lc_headlight_lens", gap=0.0062, r=0.0014, flange=0.006, corner=0.006, sink=0.0080)
    q = flat_loop(RIM, L)
    for a, b in ((0.16, 0.56), (0.62, 0.93)):
        t = np.linspace(a, b, 14)
        s = q[:, 0].min() + t * np.ptp(q[:, 0])
        ends = [across(q, 0, k) for k in s]
        w = np.array([0.52 * hi + 0.48 * lo for lo, hi in ends])
        S = land(BASE, RIM, np.stack([s, w], 1))
        n = BASE.normal(S)
        r = np.minimum(0.0058, 0.26 * np.array([hi - lo for lo, hi in ends])) * np.minimum(1, np.minimum(t - a, b - t) / 0.02 + 0.5)
        tube(p, S - n * 0.028, r, "lc_headlight_ring", segs=8)
        tube(p, S - n * 0.040, r * 1.9, "steel_dark", segs=8)


# ---------------------------------------------------------------------------------------------------------------------
# splitter and dive planes
# ---------------------------------------------------------------------------------------------------------------------
OUTLINE = [(0.0, -2.290), (0.25, -2.284), (0.50, -2.256), (0.72, -2.190), (0.88, -2.098), (0.980, -1.998), (1.016, -1.900), (1.0235, -1.815)]
STEP_X = (0.318, 0.346)             # where the splitter's middle steps up, over a wider mouth for the floor


def splitter_height(x, y):
    ax = np.abs(x)
    raised = 0.030 * step(ax, STEP_X[1], STEP_X[0]) * (1 - step(y, -2.02, -1.76) * 0.7)
    roll = 0.008 * step(y, -2.22, -2.30)                                                # the front edge turned up a little
    ends = 0.018 * step(ax, 0.88, 1.02) * step(y, -1.93, -1.74)                         # its corners kicked up behind
    return 0.073 + raised + roll + ends


def splitter():
    p = Part("splitter")
    half = path(OUTLINE + [(1.0235, -1.745, "c"), (0.990, -1.722, "c"), (0.70, -1.710), (0.0, -1.710)], per=6)
    loop = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    embed = lambda q: np.stack([q[:, 0], q[:, 1], splitter_height(q[:, 0], q[:, 1])], 1)
    plate(p, loop, embed, 0.020, CARBON, r=0.0045, h=0.10, corner=0.012, edge_h=0.05, angle=9, round_n=2)
    q = Part("tmp")
    # end fences: a plate along each side edge, its top falling to the front, turned out along the top
    fence = path([(-2.040, 0.084, "c"), (-1.97, 0.112), (-1.88, 0.148), (-1.795, 0.174, "c"), (-1.762, 0.150), (-1.750, 0.100, "c"), (-1.90, 0.084)], per=5)
    fin(q, fence, 1.0, 0.0055, CARBON, bend=lambda y, z: edge_x(y) - 0.0125 - 1.0 + 0.9 * np.maximum(z - 0.125, 0) ** 1.5, corner=0.010)
    # the stays that hold it, in line with the mouth's outer vanes, each with a fork at both ends
    x = VANES[1]
    a = land(BASE, FRONTV, np.array([[x, 0.240]]))[0] + [0, -0.004, 0]
    y1 = float(np.interp(x, [k[0] for k in OUTLINE], [k[1] for k in OUTLINE])) + 0.030
    b = np.array([x, y1, float(splitter_height(np.array(x), np.array(y1))) + 0.010])
    d = unit(b - a)
    tube(q, [a - d * 0.012, b], 0.0038, "steel_dark", segs=8)
    for e, s in ((a, 1), (b, -1)):
        tube(q, [e - d * s * 0.004, e + d * s * 0.016], 0.0068, "steel_dark", segs=8)
    p.merge(q.both())
    return p


def edge_x(y):
    """The splitter's side edge at a station along the car"""
    c = path(OUTLINE + [(1.0235, -1.70, "c")], per=8)
    k = c[:, 0] > 0.5
    return np.interp(y, c[k, 1], c[k, 0])


def dive_plane(p, root, width, thick=0.0055):
    """A dive plane: a blade that follows a line on the nose's corner and stands out from it by `width` (along the line),
    never past the splitter's edge, with its outer edge turned up and a fillet where it meets the skin. Blade, edge and
    fillet all start from nothing at the front, so its tip grows out of the bumper"""
    R = polyline_resample(line(BASE, SIDEV, [("side", *k) for k in root], per=8), n=60)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(R, axis=0), axis=1))]
    total = s[-1]
    out = unit(BASE.normal(R) * [1, 1, 0])
    w = np.interp(s / total, np.linspace(0, 1, len(width)), width)
    T = R + out * w[:, None]
    T[:, 0] = np.minimum(T[:, 0], edge_x(T[:, 1]) - 0.0050)
    k = np.linspace(0, total, 7)
    fit = lambda A: Spline(k, np.stack([np.interp(k, s, A[:, i]) for i in range(3)], 1))
    r, e = fit(R), fit(T)
    wide = 0.06

    def embed(q):
        t, u = np.clip(q[:, 0], -0.01, total + 0.01), q[:, 1] / wide
        A, B = r(t), e(t)
        P = A + (B - A) * u[:, None]
        P[:, 2] = A[:, 2] + 0.004 * np.maximum(u, 0) + 0.0125 * step(u, 0.70, 1.02) * step(t, 0.004, 0.075)
        return P
    plate(p, path([(0.0, -0.016, "c"), (0.022, wide, "c"), (total - 0.004, wide, "c"), (total, -0.016, "c")], per=8), embed, thick, CARBON,
          h=0.05, corner=0.008, edge_h=0.030, angle=8, round_n=2)
    # the fillets: a quarter round of 7 mm above and below
    n = 16
    t = np.linspace(0.010, total - 0.004, n)
    A, B = r(t), e(t)
    o = unit((B - A) * [1, 1, 0])
    rad = 0.007 * np.minimum(1, np.minimum((t - t[0]) / 0.030, (t[-1] - t) / 0.012))[:, None]
    a = np.linspace(0, np.pi / 2, 4)
    for s_ in (1, -1):
        G = np.stack([A + o * rad * (1 - np.cos(k)) + np.array([0, 0, s_]) * (thick / 2 + rad * (1 - np.sin(k))) for k in a])
        N = np.stack([o * np.cos(k) + np.array([0, 0, s_]) * np.sin(k) for k in a])
        grid(p, G, CARBON, N=N)


def dive_planes(p):
    """Two blades on each corner"""
    dive_plane(p, [(-1.898, 0.214), (-1.858, 0.232), (-1.812, 0.264), (-1.764, 0.312)], [0.010, 0.050, 0.060, 0.052])
    dive_plane(p, [(-1.890, 0.362), (-1.850, 0.380), (-1.802, 0.411), (-1.756, 0.456)], [0.010, 0.045, 0.055, 0.048])
