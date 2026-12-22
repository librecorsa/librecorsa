"""
Front end, proposal "ring": the oval runs the full width of the car and round its corners, and a thin line of light runs all
the way round it, as the red one does at the back. The lamps are two slim bars in each of its ends, the mesh is between
them. At night the car is a wide ring with a pair of bars either side, from the front as from behind.
"""
import numpy as np

import face_parts as K
import form as F
import front
from form import FRONTV, RIM, SIDEV, TOPV, land, line
from panels import BASE, BLACK, CARBON, CLIP_Z, PAINT, arch_angle, arch_point, arch_run, chain_open, oval, split_at, whole
from parts import fin, flat_loop, hexmesh
from skin import Part, panel, plate, tube

A, B_, Z = 0.892, 0.100, 0.411       # the ring
EDGE = 0.258                         # the height the paint ends at
INNER, CUT = 0.0290, 0.545           # the opening inside the ring's frame; where its middle ends and the lamps begin
UNDER = K.Hollow(ledge=0.288, deep=0.045, steep=(0.05, 0.034))


def shape():
    F.TOP = F.TOP.with_rows({
        -2.275: [0.500, 0.500, 0.498, 0.493, 0.484, 0.468, 0.445, 0.410],
        -2.105: [0.565, 0.565, 0.562, 0.556, 0.544, 0.525, 0.500, 0.465],
        -1.935: [0.632, 0.630, 0.622, 0.613, 0.608, 0.604, 0.585, 0.547],
        -1.685: [0.716, 0.712, 0.698, 0.687, 0.705, 0.736, 0.725, 0.684]})
    F.NOSE = F._face([0.05, 0.20, 0.35, 0.47, 0.56, 0.75],
                     [(-2.130, 0.98), (-2.168, 1.0), (-2.190, 1.0), (-2.192, 1.0), (-2.184, 0.99), (-2.12, 0.95)],
                     [0.0, 0.005, 0.026, 0.074, 0.146, 0.292, 0.470])
    F.NOSE_K = 0.090
    F.CARVE.update(nose=UNDER.nose, side=UNDER.side)
    F._K_SHOULDER = F._K_SHOULDER.with_rows({-2.33: [0.009] * 2, -2.02: [0.012] * 2, -1.77: [0.022] * 2})


BONNET_CORNER = ("top", 0.585, -2.094)


def lines():
    keys = [("top", 0, -2.150), ("top", 0.25, -2.145), ("top", 0.44, -2.126), ("top", 0.585, -2.094), ("top", 0.70, -2.046), ("top", 0.80, -1.976), ("top", 0.87, -1.895)]
    over = line(BASE, TOPV, keys[:-1])
    round_ = line(BASE, RIM, keys[3:] + [("side", -1.80, 0.590), ("side", -1.735, 0.540), ("side", *arch_point("F", CLIP_Z, True))])
    bonnet_front, rest = split_at(over, 0.585, 0)
    return {"bonnet_front": bonnet_front, "clip": chain_open(split_at(rest, 0.70, 0)[0], split_at(round_, 0.70, 0)[1])}


def guides():
    return {"nose": [UNDER.guide(EDGE)]}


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


def ring_flat(d, n=180):
    return oval(A - d, B_ - d, n=n, p=6.4, q=2.6) + [0, Z]


def at(d):
    return K.front(ring_flat(d))


def slot():
    return K.closed(np.array([(0.0, 0.234), (0.40, 0.234), (0.590, 0.234), (0.628, 0.121), (0.40, 0.120), (0.0, 0.120)]), 0.012)


def side_slot():
    return K.drawn([(0.660, 0.234, "c"), (0.80, 0.234), (0.880, 0.234, "c"), (0.893, 0.121, "c"), (0.78, 0.121), (0.698, 0.121, "c")], 0.012)


def end_flat(d):
    """The left end of the opening inside the frame, where the lamp is"""
    o = ring_flat(d, 240)
    lean = lambda z: CUT + 0.012 + 0.25 * (Z - z)
    keep = o[o[:, 0] > lean(o[:, 1])]
    keep = keep[np.argsort(np.arctan2(keep[:, 1] - Z, keep[:, 0] - 0.70))]
    # start from the gap, so the slanted side closes the loop
    gap = np.argmax(np.linalg.norm(np.roll(keep, -1, 0) - keep, axis=1))
    return np.roll(keep, -gap - 1, 0)


def holes(L):
    m = np.array([-1, 1, 1])
    s = K.front(side_slot())
    return {"nose": ([at(0)], [(0.0, 0.0035, 0.008)]), "chin": ([K.front(slot()), s, s * m], [(0.0, 0.0050, 0.020)] * 3)}


def build(P, L):
    p = P["front_openings"] = Part("front_openings")
    K.frame(p, at, [(0.0030, 0.0040, BLACK), (0.0045, 0.0130, BLACK), (0.0165, 0.0130, BLACK), (0.0175, 0.0010, CARBON), (0.0265, 0.0020, CARBON), (INNER, 0.0050, CARBON), (INNER + 0.001, 0.150, BLACK)])
    tube(p, at(0.0105) + [0, 0.0065, 0], 0.0050, "lc_headlight_ring", segs=8, closed=True)
    o = ring_flat(INNER + 0.003, 200)
    x = np.clip(o[:, 0], -CUT, CUT)
    mesh = flat_loop(FRONTV, np.stack([x, np.where(np.abs(o[:, 0]) < CUT, o[:, 1], Z + (o[:, 1] - Z))], 1)[np.abs(o[:, 0]) < CUT + 0.02], h=0.04)
    hexmesh(p, mesh, lambda f: K.front(f) + [0, 0.066, 0], 0.0245, 0.0034, "grille_mesh_black")

    def blade(f):
        base = K.front(np.stack([f[:, 0], np.full(len(f), Z)], 1))
        return np.stack([f[:, 0], base[:, 1] + 0.012 + f[:, 1], Z + 0.003 - 0.10 * f[:, 1]], 1)
    plate(p, [(-CUT, 0), (CUT, 0), (CUT, 0.044), (-CUT, 0.044)], blade, 0.010, CARBON, h=0.09, corner=0.003, edge_h=0.09)
    front.mouth(p, slot(), top=0.232)
    q = Part("tmp")
    K.box_duct(q, FRONTV, K.front(side_slot()), 0.17, (-0.12, 1, 0.10), start=0.018)
    # the strut between the mesh and the lamp
    y = float(K.front([(CUT, Z)])[0, 1])
    h = B_ - INNER + 0.004
    fin(q, [(y + 0.006, Z - h), (y + 0.004, Z + h), (y + 0.110, Z + h), (y + 0.110, Z - h)], CUT, 0.009, CARBON, lean=-0.25, z0=Z, corner=0.003, h=0.2)
    lens = K.front(end_flat(INNER + 0.002))
    K.lamp_bowl(q, lens, 0.080, start=0.012)
    for share in (0.70, 0.33):
        K.light_bar(q, K.along_lamp(lens, 0.10, 0.74, share), 0.0065, 0.030)
    panel(q, BASE, RIM, [lens], "lc_headlight_lens", gap=0.002, r=0.0010, flange=0.004, corner=0.003, sink=0.0080)
    front.dive_plane(q, [(-1.950, 0.262), (-1.89, 0.276), (-1.825, 0.303), (-1.760, 0.345)], [0.010, 0.045, 0.058, 0.052])
    front.dive_plane(q, [(-1.880, 0.392), (-1.845, 0.405), (-1.80, 0.428), (-1.750, 0.465)], [0.010, 0.036, 0.048, 0.044])
    p.merge(q.both())
    P["splitter"] = front.splitter()
