"""
Front end, proposal "framed": a blunt carbon mask from the bonnet down to the splitter, with the oval in a stepped frame
that stands proud of it and then goes a hand's breadth deep, over one big radiator duct. The paint is two corner pieces,
and in each the lamp and the brake duct share one dark upright opening.
"""
import numpy as np

import face_parts as K
import form as F
import front
from form import FRONTV, RIM, TOPV, line
from panels import BASE, BLACK, CARBON, CLIP_Z, PAINT, arch_angle, arch_point, arch_run, chain_open, oval, split_at, whole
from parts import flat_loop, hexmesh
from skin import Part, panel, plate, tube

A, B_, Z = 0.520, 0.100, 0.408       # the oval
CHIN, SINK = 0.150, 0.012            # where the corner's paint ends; how far the mask is set in from it
SIDED = ("nose",)


def shape():
    F.TOP = F.TOP.with_rows({
        -2.275: [0.512, 0.511, 0.507, 0.500, 0.488, 0.470, 0.447, 0.415],
        -2.105: [0.578, 0.577, 0.572, 0.565, 0.553, 0.536, 0.512, 0.478],
        -1.935: [0.644, 0.641, 0.632, 0.622, 0.617, 0.614, 0.596, 0.558],
        -1.685: [0.722, 0.718, 0.704, 0.693, 0.709, 0.737, 0.727, 0.686]})
    F.NOSE = F._face([0.05, 0.20, 0.35, 0.50, 0.62, 0.75],
                     [(-2.166, 0.98), (-2.188, 1.0), (-2.192, 1.0), (-2.180, 1.0), (-2.140, 0.98), (-2.05, 0.95)],
                     [0.0, 0.003, 0.018, 0.070, 0.152, 0.310, 0.490])
    F.NOSE_K = 0.080
    F._K_SHOULDER = F._K_SHOULDER.with_rows({-2.33: [0.012] * 2, -2.02: [0.013] * 2, -1.77: [0.022] * 2})


def lines():
    keys = [("top", 0, -2.128), ("top", 0.25, -2.124), ("top", 0.44, -2.108), ("top", 0.585, -2.076), ("top", 0.70, -2.026), ("top", 0.80, -1.955), ("top", 0.87, -1.880)]
    over = line(BASE, TOPV, keys[:-1])
    round_ = line(BASE, RIM, keys[3:] + [("side", -1.80, 0.600), ("side", -1.735, 0.545), ("side", *arch_point("F", CLIP_Z, True))])
    bonnet_front, rest = split_at(over, 0.585, 0)
    return {"bonnet_front": bonnet_front, "clip": chain_open(split_at(rest, 0.70, 0)[0], split_at(round_, 0.70, 0)[1])}


BONNET_CORNER = ("top", 0.585, -2.076)


def cut_panels(cut, L):
    side = line(BASE, RIM, [("top", 0.585, -2.076), ("front", 0.594, 0.520), ("front", 0.606, 0.420), ("front", 0.632, 0.280), ("front", 0.668, CHIN, "c")])
    chin = line(BASE, RIM, [("front", 0.668, CHIN), ("front", 0.80, CHIN), ("side", -1.85, CHIN), ("side", *arch_point("F", CHIN, True))])
    foot = line(BASE, RIM, [("side", *arch_point("F", 0.105, True)), ("side", -1.75, 0.105), ("front", 0.80, 0.105), ("front", 0.5, 0.105), ("front", 0, 0.105)])
    a0, a1, a2 = (arch_angle("F", z, True) for z in (CLIP_Z, CHIN, 0.105))
    cut("nose", "nose", BASE, RIM, chain_open(L["clip"], arch_run("F", a0, a1), chin[::-1], side[::-1])[:-1], PAINT, 0.004, 0.024)
    cut("chin", "chin", BASE, RIM, whole(chain_open(L["bonnet_front"], side, chin, arch_run("F", a1, a2, 8), foot)), CARBON, 0.004, 0.012, sink=SINK)


def grille_at(d):
    return K.front(oval(A - 1.15 * d, B_ - d, n=130, p=3.6, q=2.7) + [0, Z])


def slot():
    return K.closed(np.array([(0.0, 0.272), (0.30, 0.272), (0.560, 0.272), (0.610, 0.121), (0.35, 0.120), (0.0, 0.120)]), 0.016)


def corner():
    """The upright opening that holds lamp and duct: its outline, then the lamp's and the duct's in the dark plate inside it"""
    return K.front(K.drawn([(0.650, 0.540, "c"), (0.78, 0.543), (0.912, 0.540, "c"), (0.920, 0.42), (0.905, 0.176, "c"), (0.800, 0.170, "c"), (0.782, 0.30), (0.768, 0.462, "c"), (0.668, 0.480, "c")], 0.010))


def lamp():
    return K.front(K.drawn([(0.664, 0.533, "c"), (0.78, 0.536), (0.904, 0.533, "c"), (0.909, 0.487, "c"), (0.79, 0.484), (0.677, 0.487, "c")], 0.006))


def corner_duct():
    return K.front(K.drawn([(0.800, 0.452, "c"), (0.910, 0.452, "c"), (0.910, 0.36), (0.896, 0.186, "c"), (0.812, 0.182, "c"), (0.806, 0.30)], 0.010))


def holes(L):
    return {"nose": ([corner()], [(0.0, 0.0035, 0.014)]),
            "chin": ([grille_at(-0.004), K.front(slot())], [(0.0, 0.0010, 0.0), (0.0, 0.0050, 0.020)])}


def build(P, L):
    p = P["front_openings"] = Part("front_openings")
    K.frame(p, grille_at, [(-0.0150, 0.0130, CARBON), (-0.0110, -0.0060, CARBON), (0.0, -0.0080, CARBON), (0.0040, 0.0280, CARBON), (0.0160, 0.0310, BLACK), (0.0190, 0.0580, CARBON),
                           (0.0290, 0.0610, CARBON), (0.0310, 0.160, BLACK)])
    mesh = flat_loop(FRONTV, oval(A - 0.036, B_ - 0.030, n=130, p=3.6, q=2.7) + [0, Z], h=0.04)
    hexmesh(p, mesh, lambda f: K.front(f) + [0, 0.088, 0], 0.0245, 0.0034, "grille_mesh_black")

    def blade(f):
        base = K.front(np.stack([f[:, 0], np.full(len(f), Z)], 1))
        return np.stack([f[:, 0], base[:, 1] + 0.046 + f[:, 1], Z + 0.003 - 0.10 * f[:, 1]], 1)
    w = A - 0.034
    plate(p, [(-w, 0), (w, 0), (w - 0.015, 0.040), (0.015 - w, 0.040)], blade, 0.009, CARBON, h=0.09, corner=0.005, edge_h=0.09)
    front.mouth(p, slot(), top=0.262)
    q = Part("tmp")
    dark, lens, duct = corner(), lamp(), corner_duct()
    panel(q, BASE, RIM, [dark, lens, duct], BLACK, corner=0.004, sink=0.0090, edges=[(0.0010, 0.0, 0.006), (0.0, 0.0020, 0.010), (0.0, 0.0030, 0.016)])
    K.lamp_bowl(q, lens, 0.075, start=0.018)
    K.box_duct(q, RIM, duct, 0.16, (-0.16, 1, 0.02), start=0.024)
    for a in (0.18, 0.42, 0.66):
        K.projector(q, K.along_lamp(lens, a, a, 0.42, 1)[0], 0.0120, sink=0.036)
    # the light bar runs along the lamp's top and on down the duct's outer side
    z = np.linspace(0.462, 0.200, 14)
    bar = K.front(np.stack([np.interp(z, [0.186, 0.36, 0.46], [0.9005, 0.9145, 0.9145]) - 0.012, z], 1))
    K.light_bar(q, K.along_lamp(lens, 0.03, 0.97, 0.86), 0.0040, 0.022)
    n = BASE.normal(bar)
    tube(q, bar - n * 0.0145, 0.0048, "lc_headlight_ring", segs=8)
    panel(q, BASE, RIM, [lens], "lc_headlight_lens", gap=0.005, r=0.0014, flange=0.006, corner=0.004, sink=0.0120)
    front.dive_plane(q, [(-1.945, 0.240), (-1.885, 0.256), (-1.82, 0.285), (-1.757, 0.330)], [0.010, 0.045, 0.058, 0.052])
    front.dive_plane(q, [(-1.930, 0.372), (-1.875, 0.388), (-1.81, 0.416), (-1.750, 0.460)], [0.010, 0.040, 0.050, 0.046])
    p.merge(q.both())
    P["splitter"] = front.splitter()
