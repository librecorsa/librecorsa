"""
The LC-GT3 v3's front end, low and sharp: the bonnet runs down to a hard crest just over the oval. Everything on it lies flat: the
lamps are wedges under the front of the wings, the paint ends in one straight line all round the car's corner, and under that a
single slot runs the full width and feeds radiator and brakes.

Where the air goes: the slot over the splitter and the oval feed the radiator behind them, which empties through the bonnet's two
exits (top.py). The oval's two ends and the slot's feed the front brakes, and each corner's upright duct blows along the wheel.
"""
import numpy as np

import cheek as C
import corner
import form as F
import intake
import lamps
import splitter
from cheek import SHELL
from form import FRONTV, HOOD, RIM, SIDEV, land
from panels import BASE, CARBON, CLIP_Z, PAINT, arch_angle, arch_point, arch_run, chain_open, split_at, whole
from parts import seal
from skin import Part

EDGE = 0.236                         # the height the paint ends at
CORNER = 0.585                       # where the bonnet's side meets the shut line
BONNET, BONNET_CORNER = HOOD, ("front", CORNER, SHELL)


def on_front(flat):
    """Flat (x, z) points on the body, seen from the front"""
    return land(BASE, FRONTV, np.asarray(flat, float))


def lines():
    """One level line from wheel to wheel: over it the bonnet and the wings, under it the face; the lamp hangs from it"""
    lead, upper, after, lower = lamps.edges()
    front_, lead = split_at(lead, CORNER, 0)
    return {"bonnet_front": front_, "clip": chain_open(lead, upper, after), "lamp_lead": lead, "lamp_top": upper, "lamp_after": after, "lamp_low": lower}


def guides():
    """More rows for the nose panel's mesh to follow (panels.guides)"""
    end = float(RIM.flat(land(BASE, SIDEV, np.array([[-1.93, 0.55]])))[0, 0])
    sh = F.shoulder_guide(BASE, RIM, 0.0, end)
    rows = sh + [r * [-1, 1, 1] for r in sh], F.shoulder_mask(BASE, -2.4, -1.94)
    return {"nose": [fold_guide(), cheek_guide(), side_guide()], "bonnet": [rows], "wing": [rows]}


AT = (-0.10, 0.02, 0.14, 0.34, 0.60, 0.84, 0.98, 1.12)          # how far down the cheek's sides its rows run


def cheek_guide():
    """Rows round the cheek: up the snout's side, along under the ledge and down the post, each a step further in"""
    rows = []
    for c in AT:
        top = C.LEDGE - c * C.DOWN
        x0 = lambda z: C.SNOUT[0] + C.SNOUT[1] * (C.LEDGE - z) + c * C.FLANK
        x1 = lambda z: C.POST[0] + C.POST[1] * (C.LEDGE - z) - c * C.FACE
        # the same stations on every row, so that they meet the next row's squarely right up to the mitred corners
        z = np.r_[np.linspace(EDGE, top - 0.0135, 9), top - 0.0065, top]
        x = np.r_[x0(top), x0(top) + 0.0070, np.linspace(x0(top) + 0.0160, x1(top) - 0.0160, 12), x1(top) - 0.0070, x1(top)]
        q = np.concatenate([np.stack([x0(z), z], 1), np.stack([x, np.full(16, top)], 1)[1:-1], np.stack([x1(z), z], 1)[::-1]])
        rows += [on_front(q), on_front(q) * [-1, 1, 1]]

    def mask(P):
        u, v, w = C.across(P[:, 0], P[:, 2])
        t = np.minimum(np.minimum(u, v), w)
        return (P[:, 1] < -1.96) & (t > AT[0] - 0.10) & (t < AT[-1] + 0.10)
    return rows, mask


def fold_guide():
    """Rows along the fold in the cheek, close on both sides of it"""
    t = np.diff(C.RIDGE, axis=0)[0]
    n = np.array([-t[1], t[0]]) / np.linalg.norm(t)
    k = np.linspace(0.0, 1.0, 10)[:, None]
    rows = [on_front(C.RIDGE[0] + n * d + (t - 0 * t) * (0.215 + 0.785 * k)) for d in (-0.018, -0.0070, -0.0032, 0.0, 0.0032, 0.0070, 0.018)]
    top = float(C.RIDGE[0, 1] + 0.215 * t[1])
    return rows + [r * [-1, 1, 1] for r in rows], lambda P: (P[:, 1] < -1.96) & (np.abs(C.past(P[:, 2], P[:, 0])) < 0.024) & (P[:, 2] < top + 0.004)


def side_guide():
    """Rows along the ledge round on the side, from behind the post to where it has run out"""
    rows, y = [], np.linspace(-1.955, -1.775, 11)
    for c in AT:
        P = land(BASE, SIDEV, np.stack([y, np.full(11, C.LEDGE - c * C.DOWN)], 1))
        rows += [P, P * [-1, 1, 1]]

    def mask(P):
        v = (C.LEDGE - P[:, 2]) / C.DOWN
        return (P[:, 1] > -1.965) & (P[:, 1] < -1.77) & (np.abs(P[:, 0]) > 0.8) & (v > AT[0] - 0.10) & (v < AT[-1] + 0.10)
    return rows, mask


def level(z):
    """A level line round the front, from the middle to the wheel opening"""
    end = land(BASE, SIDEV, np.array([arch_point("F", z, True)]))
    s = np.linspace(0, float(RIM.flat(end)[0, 0]), 70)
    return land(BASE, RIM, np.stack([s, np.full(70, z - RIM.Z0)], 1))


def chin_foot():
    """The chin's lower edge: it stands on the splitter, up over its raised middle and down again beside it"""
    s, z = np.linspace(0, 1, 90), np.full(90, 0.10)
    for _ in range(4):
        end = land(BASE, SIDEV, np.array([arch_point("F", float(z[-1]), True)]))
        P = land(BASE, RIM, np.stack([s * float(RIM.flat(end)[0, 0]), z - RIM.Z0], 1))
        z = splitter.splitter_height(P[:, 0], P[:, 1]) + 0.0125
    return P


def at_arch(r):
    """Corners rounded by r, but sharp where the front end's shut line runs out into the wheel opening"""
    end = RIM.flat(land(BASE, SIDEV, np.array([arch_point("F", CLIP_Z, True)])))[0]
    return lambda q: 0.0 if np.hypot(abs(q[0]) - end[0], q[1] - end[1]) < 0.02 else r


def cut_panels(cut, L):
    edge, foot = level(EDGE), chin_foot()
    a0, a1, a2 = (arch_angle("F", z, True) for z in (CLIP_Z, EDGE, float(foot[-1, 2])))
    top = chain_open(L["bonnet_front"], L["lamp_lead"], L["lamp_low"], L["lamp_after"])
    cut("nose", "nose", BASE, RIM, whole(chain_open(top, arch_run("F", a0, a1), edge[::-1])), PAINT, at_arch(0.005), 0.028, roll=3)
    cut("chin", "chin", BASE, RIM, whole(chain_open(edge, arch_run("F", a1, a2, 12), foot[::-1])), CARBON, 0.004, 0.018)


def holes(L):
    m = np.array([-1, 1, 1])
    both = lambda q: [q, q * m]
    return {"nose": ([on_front(intake.oval_at(0)), *both(on_front(corner.opening()))], [(0.0, intake.ROLL, 0.0015)] + [(0.0, corner.ROLL, 0.002)] * 2),
            "chin": ([on_front(intake.slot()), *both(on_front(intake.side_slot()))], [(0.0, 0.0070, 0.020)] * 3)}


def build(P, L):
    p = P["front_openings"] = Part("front_openings")
    intake.grille(p)
    intake.mouth(p)
    intake.tow_box(p)
    q = Part("tmp")
    intake.brake_duct(q)
    corner.duct(q)
    corner.dive_planes(q)
    p.merge(q.both())
    q = P["headlights"] = Part("headlights")
    lamps.headlight(q, L)
    seal(q, L["lamp_after"], wide=0.008)
    q.both()
    P["splitter"] = splitter.splitter()
