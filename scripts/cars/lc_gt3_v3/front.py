"""
The LC-GT3 v3's front end, low and sharp: the bonnet runs down to a hard crest just over the oval. Everything on it lies flat: the
lamps are blades tucked under the crest, the paint ends in one straight line all round the car's corner, and under that a single
slot runs the full width and feeds radiator and brakes.

Where the air goes: the slot over the splitter and the oval feed the radiator, which leans forward behind them and empties
through the bonnet's two exits (top.py). The slot's ends feed the front brakes, and each corner's upright duct blows along the
wheel.
"""
import numpy as np

import cheek as C
import corner
import form as F
import lamps
import splitter
from cheek import SHELL
from form import FRONTV, HOOD, RIM, SIDEV, land
from panels import BASE, BLACK, CARBON, CLIP_Z, PAINT, arch_angle, arch_point, arch_run, chain_open, oval, split_at, whole
from parts import closed, drawn, duct, fin, flat_loop, grow, hexmesh, mesh_sheet
from skin import Part, grid, panel, plate
from smooth import unit

EDGE = 0.236                         # the height the paint ends at
CORNER = 0.585                       # where the bonnet's side meets the shut line
BONNET, BONNET_CORNER = HOOD, ("front", CORNER, SHELL)
A, B_, Z = 0.552, 0.094, 0.379       # the oval


def on_front(flat):
    """Flat (x, z) points on the body, seen from the front"""
    return land(BASE, FRONTV, np.asarray(flat, float))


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
    return {"nose": [cheek_guide(EDGE)], "bonnet": [rows], "wing": [rows]}


def cheek_guide(foot, at=(-0.22, -0.05, 0.05, 0.20, 0.5, 0.80, 0.95, 1.06, 1.25)):
    """Rows along both edges of the cheeks, from the paint's foot up and round to the side, and the region they look after"""
    end = float(RIM.flat(land(BASE, SIDEV, np.array([[-1.78, C.LEDGE]])))[0, 0])
    rows = []
    for c in at:
        z = C.LEDGE - c * C.STEEP[1]
        s = np.linspace(-end, end, 90)
        P = land(BASE, RIM, np.stack([s, np.full(90, z - RIM.Z0)], 1))
        u = C.across(P[:, 0], P[:, 2])[0]
        for side in (P[:, 0] > 0, P[:, 0] <= 0):
            rows.append(P[side & (u > c + 0.12)])
        zz = np.linspace(foot, C.LEDGE - (c + 0.12) * C.STEEP[1], 9)
        x = C.SNOUT[0] + C.SNOUT[1] * (C.LEDGE - zz) + c * C.STEEP[0]
        rows += [on_front(np.stack([k * x, zz], 1)) for k in (1, -1)]

    def mask(P):
        u, v = C.across(P[:, 0], P[:, 2])
        near = lambda a: (a > at[0] - 0.12) & (a < at[-1] + 0.12)
        return (P[:, 1] < -1.78) & ((near(v) & (u > at[0] - 0.12)) | (near(u) & (v > at[0] - 0.12)))
    return [r for r in rows if len(r) > 1], mask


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
    return on_front(oval(A - 1.25 * d, B_ - d, n=130, p=3.8, q=2.8) + [0, Z])


def slot():
    return closed(np.array([(0.0, 0.214), (0.40, 0.214), (0.672, 0.214), (0.640, 0.121), (0.40, 0.120), (0.0, 0.120)]), 0.012)


def side_slot():
    return drawn([(0.704, 0.214, "c"), (0.80, 0.214), (0.898, 0.214, "c"), (0.886, 0.121, "c"), (0.78, 0.121), (0.672, 0.121, "c")], 0.012)


def lamp():
    return on_front(drawn([(0.628, 0.443, "c"), (0.604, 0.486, "c"), (0.76, 0.488), (0.930, 0.492, "c"), (0.936, 0.450, "c"), (0.78, 0.445)], 0.005))


def curtain():
    """A slit at the outer corner, whose air runs along the wheel"""
    return on_front(drawn([(0.884, 0.268, "c"), (0.908, 0.268, "c"), (0.930, 0.422, "c"), (0.903, 0.422, "c")], 0.006))


def holes(L):
    m = np.array([-1, 1, 1])
    both = lambda q: [q, q * m]
    return {"nose": ([grille_at(0), *both(lamp()), *both(curtain())], [(0.0, 0.0040, 0.010)] + [(0.0, 0.0020, 0.012)] * 2 + [(0.0, 0.0030, 0.020)] * 2),
            "chin": ([on_front(slot()), *both(on_front(side_slot()))], [(0.0, 0.0050, 0.020)] * 3)}


def frame(p, at, runs):
    """A frame that goes in by steps: `at(d)` is the opening's loop drawn in by d, `runs` a list of (d, how far back,
    the material from the last step to here). Every step is flat across, so its edges stay crisp"""
    pts = [at(d) + [0.0, y, 0.0] for d, y, _m in runs]
    for a, b, (_d, _y, m) in zip(pts[:-1], pts[1:], runs[1:]):
        t = np.roll(a, -1, 0) - np.roll(a, 1, 0)
        n = unit(np.cross(t, b - a))
        n = n * np.where((n * (np.array([0, -1.0, 0]) - 0.6 * unit((a - a.mean(0)) * [1, 0, 1]))).sum(1, keepdims=True) < 0, -1.0, 1.0)
        grid(p, np.stack([a, b]), m, closed_v=True, N=np.stack([n, n]))
    return pts[-1]


def box_duct(p, fam, loop, depth, axis=(0, 1, 0), start=0.012, inset=0.003, corner=0.006, taper=0.12):
    duct(p, fam, loop, axis, depth, BLACK, taper=taper, start=start, inset=inset, corner=corner, back=0.98, back_material="liner_black", rows=1)


VANES = (0.215, 0.455)


def mouth(p, flat, top):
    """The duct over the splitter, with its mesh, the radiator behind it and the turning vanes"""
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
    for x in VANES:
        y0 = float(land(BASE, FRONTV, np.array([[x, 0.16]]))[0, 1])
        for s in (1, -1):
            fin(p, [(y0 + 0.012, 0.075), (y0 + 0.030, top + 0.012), (y0 + 0.19, top + 0.012), (y0 + 0.22, 0.075)], s * x, 0.0065, CARBON, corner=0.008, h=0.2)


def build(P, L):
    p = P["front_openings"] = Part("front_openings")
    frame(p, grille_at, [(0.0035, 0.004, PAINT), (0.013, 0.022, PAINT), (0.0135, 0.034, BLACK), (0.030, 0.030, CARBON), (0.033, 0.034, CARBON), (0.036, 0.140, BLACK)])
    mesh = flat_loop(FRONTV, oval(A - 0.044, B_ - 0.035, n=130, p=3.8, q=2.8) + [0, Z], h=0.04)
    hexmesh(p, mesh, lambda f: on_front(f) + [0, 0.080, 0], 0.0245, 0.0034, "grille_mesh_black")

    def blade(f):
        base = on_front(np.stack([f[:, 0], np.full(len(f), Z)], 1))
        return np.stack([f[:, 0], base[:, 1] + 0.036 + f[:, 1], Z + 0.003 - 0.10 * f[:, 1]], 1)
    w = A - 0.040
    plate(p, [(-w, 0), (w, 0), (w - 0.015, 0.040), (0.015 - w, 0.040)], blade, 0.009, CARBON, h=0.09, corner=0.005, edge_h=0.09)
    mouth(p, slot(), top=0.214)
    q = Part("tmp")
    box_duct(q, FRONTV, on_front(side_slot()), 0.17, (-0.12, 1, 0.10), start=0.018)
    box_duct(q, FRONTV, curtain(), 0.12, (0.05, 1, 0), start=0.016, inset=0.002, corner=0.004)
    lens = lamp()
    lamps.lamp_bowl(q, lens)
    lamps.light_bar(q, lamps.along_lamp(lens, 0.10, 0.94, 0.80), 0.0045, 0.020)
    for a in (0.30, 0.47, 0.64):
        lamps.projector(q, lamps.along_lamp(lens, a, a, 0.36, 1)[0], 0.0105)
    panel(q, BASE, RIM, [lens], "lc_headlight_lens", gap=0.005, r=0.0014, flange=0.006, corner=0.004, sink=0.0060)
    corner.dive_plane(q, [(-1.965, 0.262), (-1.90, 0.276), (-1.83, 0.303), (-1.762, 0.345)], [0.010, 0.045, 0.058, 0.052])
    corner.dive_plane(q, [(-1.945, 0.372), (-1.885, 0.386), (-1.82, 0.412), (-1.755, 0.455)], [0.010, 0.040, 0.050, 0.046])
    p.merge(q.both())
    P["splitter"] = splitter.splitter()
