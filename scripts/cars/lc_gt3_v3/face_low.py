"""
Front end, proposal "low": the nose comes down 50 mm and the bonnet runs on to a hard crest just over the oval. Everything
on it lies flat: the lamps are blades tucked under the crest, the paint ends in one straight line all round the car's
corner, and under that a single slot runs the full width and feeds radiator and brakes.
"""
import numpy as np

import face_parts as K
import form as F
import front
from form import FRONTV, HOOD, RIM, SIDEV, land
from panels import BASE, BLACK, CARBON, CLIP_Z, PAINT, arch_angle, arch_point, arch_run, chain_open, oval, split_at, whole
from parts import flat_loop, hexmesh
from skin import Part, panel, plate
from smooth import step

EDGE = 0.236                         # the height the paint ends at
SHELL, CORNER = CLIP_Z, 0.585        # the shut line's height, and where the bonnet's side meets it
BONNET, BONNET_CORNER = HOOD, ("front", CORNER, SHELL)
A, B_, Z = 0.552, 0.094, 0.379       # the oval
CHEEK = K.Hollow(ledge=0.436, deep=0.050, steep=(0.045, 0.036), snout=(0.600, 0.10))        # cut in under the lamps and beside the middle


def under(z):
    """The face stands this far in under the shell's edge, so the line casts a shadow"""
    return 0.011 * step(z, SHELL - 0.0005, SHELL - 0.0032)          # (past the line itself, so both panels are cut on smooth ground)


def shape():
    F.TOP = F.TOP.with_rows({
        -2.275: [0.496, 0.496, 0.494, 0.488, 0.474, 0.452, 0.428, 0.395],
        -2.105: [0.556, 0.556, 0.553, 0.546, 0.531, 0.507, 0.480, 0.445],
        -1.935: [0.624, 0.622, 0.614, 0.605, 0.600, 0.596, 0.575, 0.535],
        -1.685: [0.710, 0.706, 0.692, 0.681, 0.700, 0.734, 0.723, 0.682]})
    F.NOSE = F._face([0.05, 0.20, 0.35, 0.45, 0.52, 0.62, 0.75],
                     [(-2.110, 0.98), (-2.152, 1.0), (-2.179, 1.0), (-2.192, 1.0), (-2.190, 1.0), (-2.160, 0.98), (-2.09, 0.95)],
                     [0.0, 0.006, 0.027, 0.075, 0.150, 0.300, 0.480])
    F.NOSE_K = 0.085
    F.CARVE.update(nose=lambda z, x: CHEEK.nose(z, x) + under(z), side=lambda y, z: CHEEK.side(y, z) + 0.6 * under(z) * (y < -F.WHEEL_Y))
    F._K_SHOULDER = F._K_SHOULDER.with_rows({-2.33: [0.008] * 2, -2.02: [0.010] * 2, -1.77: [0.022] * 2})


def lines():
    """One level line from wheel to wheel: over it the bonnet and the wings, under it the face"""
    q = level(SHELL)
    front_, clip = split_at(q, CORNER, 0)
    return {"bonnet_front": front_, "clip": clip}


def guides():
    """More rows for the nose panel's mesh to follow (panels.guides)"""
    end = float(RIM.flat(land(BASE, SIDEV, np.array([[-1.93, 0.55]])))[0, 0])
    sh = F.shoulder_guide(BASE, RIM, 0.0, end)
    rows = sh + [r * [-1, 1, 1] for r in sh], F.shoulder_mask(BASE, -2.4, -1.94)
    return {"nose": [CHEEK.guide(EDGE)], "bonnet": [rows], "wing": [rows]}


def level(z):
    """A level line round the front, from the middle to the wheel opening"""
    end = land(BASE, SIDEV, np.array([arch_point("F", z, True)]))
    s = np.linspace(0, float(RIM.flat(end)[0, 0]), 70)
    return land(BASE, RIM, np.stack([s, np.full(70, z - RIM.Z0)], 1))


def cut_panels(cut, L):
    edge, foot = level(EDGE), level(0.105)
    a0, a1, a2 = (arch_angle("F", z, True) for z in (CLIP_Z, EDGE, 0.105))
    cut("nose", "nose", BASE, RIM, whole(chain_open(L["bonnet_front"], L["clip"], arch_run("F", a0, a1), edge[::-1])), PAINT, 0.005, 0.028)
    cut("chin", "chin", BASE, RIM, whole(chain_open(edge, arch_run("F", a1, a2, 12), foot[::-1])), CARBON, 0.004, 0.018)


def grille_at(d):
    return K.front(oval(A - 1.25 * d, B_ - d, n=130, p=3.8, q=2.8) + [0, Z])


def slot():
    return K.closed(np.array([(0.0, 0.214), (0.40, 0.214), (0.672, 0.214), (0.640, 0.121), (0.40, 0.120), (0.0, 0.120)]), 0.012)


def side_slot():
    return K.drawn([(0.704, 0.214, "c"), (0.80, 0.214), (0.898, 0.214, "c"), (0.886, 0.121, "c"), (0.78, 0.121), (0.672, 0.121, "c")], 0.012)


def lamp():
    return K.front(K.drawn([(0.628, 0.443, "c"), (0.604, 0.486, "c"), (0.76, 0.488), (0.930, 0.492, "c"), (0.936, 0.450, "c"), (0.78, 0.445)], 0.005))


def curtain():
    """A slit at the outer corner, whose air runs along the wheel"""
    return K.front(K.drawn([(0.884, 0.268, "c"), (0.908, 0.268, "c"), (0.930, 0.422, "c"), (0.903, 0.422, "c")], 0.006))


def holes(L):
    m = np.array([-1, 1, 1])
    both = lambda q: [q, q * m]
    return {"nose": ([grille_at(0), *both(lamp()), *both(curtain())], [(0.0, 0.0040, 0.010)] + [(0.0, 0.0020, 0.012)] * 2 + [(0.0, 0.0030, 0.020)] * 2),
            "chin": ([K.front(slot()), *both(K.front(side_slot()))], [(0.0, 0.0050, 0.020)] * 3)}


def build(P, L):
    p = P["front_openings"] = Part("front_openings")
    K.frame(p, grille_at, [(0.0035, 0.004, PAINT), (0.013, 0.022, PAINT), (0.0135, 0.034, BLACK), (0.030, 0.030, CARBON), (0.033, 0.034, CARBON), (0.036, 0.140, BLACK)])
    mesh = flat_loop(FRONTV, oval(A - 0.044, B_ - 0.035, n=130, p=3.8, q=2.8) + [0, Z], h=0.04)
    hexmesh(p, mesh, lambda f: K.front(f) + [0, 0.080, 0], 0.0245, 0.0034, "grille_mesh_black")

    def blade(f):
        base = K.front(np.stack([f[:, 0], np.full(len(f), Z)], 1))
        return np.stack([f[:, 0], base[:, 1] + 0.036 + f[:, 1], Z + 0.003 - 0.10 * f[:, 1]], 1)
    w = A - 0.040
    plate(p, [(-w, 0), (w, 0), (w - 0.015, 0.040), (0.015 - w, 0.040)], blade, 0.009, CARBON, h=0.09, corner=0.005, edge_h=0.09)
    front.mouth(p, slot(), top=0.214)
    q = Part("tmp")
    K.box_duct(q, FRONTV, K.front(side_slot()), 0.17, (-0.12, 1, 0.10), start=0.018)
    K.box_duct(q, FRONTV, curtain(), 0.12, (0.05, 1, 0), start=0.016, inset=0.002, corner=0.004)
    lens = lamp()
    K.lamp_bowl(q, lens)
    K.light_bar(q, K.along_lamp(lens, 0.10, 0.94, 0.80), 0.0045, 0.020)
    for a in (0.30, 0.47, 0.64):
        K.projector(q, K.along_lamp(lens, a, a, 0.36, 1)[0], 0.0105)
    panel(q, BASE, RIM, [lens], "lc_headlight_lens", gap=0.005, r=0.0014, flange=0.006, corner=0.004, sink=0.0060)
    front.dive_plane(q, [(-1.965, 0.262), (-1.90, 0.276), (-1.83, 0.303), (-1.762, 0.345)], [0.010, 0.045, 0.058, 0.052])
    front.dive_plane(q, [(-1.945, 0.372), (-1.885, 0.386), (-1.82, 0.412), (-1.755, 0.455)], [0.010, 0.040, 0.050, 0.046])
    p.merge(q.both())
    P["splitter"] = front.splitter()
