"""
The doors from inside: one carbon moulding each, with a box of crash foam bolted to it beside the driver's hips, a strap to
pull it shut, the lever that opens it, two catches that let the window go, the boot its wiring runs through, and a rubber seal
all round. The passenger's door is the same but for the strap.
"""
import numpy as np

import blocks as K
from cabin_print import label
from cabin_shell import DOOR_SKIN
from form import RIM, SIDEV, land, line
from milled import slab
from panels import BASE, DOOR, sill_z, split_at
from skin import Part, tube
from smooth import curve, polyline_resample, unit

BOX = [(-120, 640, 30), (-120, 330, 40), (430, 330, 40), (490, 640, 30)]          # the crash box: (y, z), corner radius, mm
LEVER = (0.455, 0.755)                                                           # the lever's plate: (y, z)


def on(y, z, d=0.0):
    """The place d off the inside of the left door"""
    A = land(DOOR, SIDEV, np.array([[y, z]]))
    return (A - DOOR.normal(A) * [1, 0, 0] * (DOOR_SKIN + d))[0]


def frame(y, z, s=1):
    """The door's own frame there: x to the reader's left (the car's rear on the driver's door, s = 1), y into the cabin, z up"""
    n = -unit(DOOR.normal(land(DOOR, SIDEV, np.array([[y, z]])))[0]) * [s, 1, 1]
    x = unit(np.cross(n, [0, 0, 1.0]))
    return np.stack([x, n, np.cross(x, n)], 1)


def flat(y, z, w, h, s=1):
    """A place for something flat, w wide and h high: clear of the door's curve everywhere under it. Its middle and frame"""
    Q = np.array([on(y + a * w / 2, z + b * h / 2) for a in (-1, 0, 1) for b in (-1, 0, 1)])
    c = Q.mean(0)
    n = np.linalg.svd(Q - c)[2][2]
    n = n * -np.sign(n[0])
    c = c + n * ((Q - c) @ n).max()
    n, c = n * [s, 1, 1], c * [s, 1, 1]
    x = unit(np.cross(n, [0, 0, 1.0]))
    return c, np.stack([x, n, np.cross(x, n)], 1)


def build(P, L):
    p = Part("interior_door")
    shell(p, L)
    crash_box(p)
    lever(p)
    for y in (0.095, 0.400):
        catch(p, y, L)
    boot(p)
    p.both()
    strap(p)
    for s in (1, -1):
        c, M = flat(LEVER[0], LEVER[1] - 0.056, 0.075, 0.018, s)
        label(p, "open", M, c + M[:, 1] * 0.0004, 0.075)
    P["cabin_doors"] = p


def shell(p, L):
    """The moulding, as one net of points between the door's four edges, so that its creases run true along it"""
    foot = split_at(L["dlo_foot"], 0.585)[0]
    low = line(DOOR, RIM, [("side", y, float(sill_z(y))) for y in (0.590, 0.35, 0.10, -0.15, -0.30, -0.436)])
    rear = np.concatenate([L["door_rear"], L["door_rear_low"][1:]])
    front = np.concatenate([L["door_front"], L["door_front_low"][1:]])
    u = np.linspace(0, 1, 27)
    # down from the window: close together over the rolled edge and the waist, wider below
    v = np.unique(np.concatenate([np.linspace(0, 0.30, 13), np.linspace(0.30, 1.0, 14)]))
    at = lambda run, t: np.stack([np.interp(t, np.linspace(0, 1, 60), polyline_resample(run, n=60)[:, k]) for k in (1, 2)], 1)
    U, V = u[:, None, None], v[None, :, None]
    top, foot_, a, b = at(foot, u) + [0, 0.002], at(low[::-1], u) - [0, 0.006], at(front, v) - [0.006, 0], at(rear, v) + [0.006, 0]
    corner = lambda q, k: q[k][None, None]
    G = (1 - V) * top[:, None] + V * foot_[:, None] + (1 - U) * a[None] + U * b[None]
    G = G - (1 - U) * (1 - V) * corner(a, 0) - U * (1 - V) * corner(b, 0) - (1 - U) * V * corner(a, -1) - U * V * corner(b, -1)
    A = land(DOOR, SIDEV, G.reshape(-1, 2))
    A = (A - DOOR.normal(A) * DOOR_SKIN).reshape(len(u), len(v), 3)
    K.draped(p, A.transpose(1, 0, 2), K.TUBS, out=(-1.0, 0, 0))
    K.reveal(p, BASE, foot, 0.003, DOOR_SKIN, K.CARBON)
    # the rubber seal, on the door's edge below the window
    edge = np.concatenate([L["door_rear"], L["door_rear_low"][1:], low[1:], L["door_front_low"][::-1][1:], L["door_front"][::-1][1:]])
    edge = polyline_resample(edge, spacing=0.045)
    inwards = unit(np.array([0, 0.09, 0.55]) - edge * [0, 1, 1])
    K.pipe(p, edge + inwards * 0.012 - DOOR.normal(edge) * (DOOR_SKIN + 0.003), 0.0065, "seal", 6)


def crash_box(p):
    """Honeycomb in a flat carbon skin, held by six quarter-turns"""
    mid = np.array([0.185, 0.485])
    c, M = flat(*mid, 0.610, 0.310)
    q = Part("box")
    slab(q, [K.W.fillet([(y - 185, z - 485, r) for y, z, r in BOX], 18)], -0.030, 0.026, K.CARBON, bevel=0.0060, back=False)
    for i in range(len(q.V)):                       # its cloth runs on a slant, as cut from the roll
        a = np.stack([0.6 * q.V[i][:, 0] - 0.8 * q.V[i][:, 2], 0.8 * q.V[i][:, 0] + 0.6 * q.V[i][:, 2]], 1)
        q.U[i] = (a + q.V[i][:, 1:2]) / K.REPEAT[K.CARBON]
    for y, z in ((-0.085, 0.605), (-0.085, 0.365), (0.170, 0.612), (0.170, 0.360), (0.395, 0.365), (0.450, 0.605)):
        K.stud(q, np.array([y - mid[0], 0.0262, z - mid[1]]), np.eye(3), 0.0095, 0.0022, "quarter_turn", 12, turned=900 * y)
    q = q.moved(M, c)
    for V in q.V:                                   # its flat back stays clear of the door's skin, which curves in at the front
        V[:, 0] = np.minimum(V[:, 0], land(DOOR, SIDEV, V[:, 1:])[:, 0] - 0.006)
    p.merge(q)


def strap(p):
    """The narrow red strap the driver pulls the door shut with: sewn round a steel bow at each end, slack in the middle"""
    a, b = on(-0.235, 0.742, 0.012), on(0.000, 0.700, 0.012)
    mid = 0.5 * (a + b) - [0.026, 0, 0.016]
    run = K.bent([a, a + [-0.012, 0.030, -0.004], mid, b + [-0.012, -0.030, 0.003], b], 0.08)
    K.tape(p, run, (0, 0.15, 1), 0.019, "red_web", 0.0022)
    for y, z in ((-0.247, 0.744), (0.012, 0.698)):
        M, q = frame(y, z), on(y, z, 0.0)
        K.box(p, q + M[:, 1] * 0.0020, (0.036, 0.0040, 0.038), K.DETAIL, M, r=0.006, bevel=0.0008, colour="dark")
        K.box(p, q + M[:, 1] * 0.0110, (0.0060, 0.0130, 0.026), K.DETAIL, M, r=0.003, bevel=0.0008, colour="dark")
        for z1 in (-0.013, 0.013):
            K.stud(p, q + M @ [-0.012 if y > -0.1 else 0.012, 0.0040, z1], M, 0.0050, 0.0036, "socket_black", 8, "dark")


def lever(p):
    """The lever that opens the door, in a dished plate"""
    c, M = flat(*LEVER, 0.130, 0.074)
    K.box(p, c + M[:, 1] * 0.0030, (0.130, 0.0060, 0.074), K.NYLON, M, r=0.014, bevel=0.0016)
    K.box(p, c + M[:, 1] * 0.0062, (0.110, 0.0006, 0.054), K.BLACK, M, r=0.010, bevel=0.0, back=False)
    K.spin(p, [(0, 0.0150), (0.0205, 0.0150), (0.0220, 0.0135)], M, c + M @ [0.036, 0.0050, 0], segs=16, colour="alloy", face="socket", crisp=30)
    K.box(p, c + M @ [-0.010, 0.0175, 0], (0.092, 0.0080, 0.0190), K.ALLOY, M, r=0.008, bevel=0.0022)
    K.box(p, c + M @ [-0.048, 0.0230, 0], (0.022, 0.0110, 0.0230), K.DETAIL, M, r=0.007, bevel=0.0020, colour="red")
    for a, b in ((-0.057, -0.029), (-0.057, 0.029), (0.057, -0.029), (0.057, 0.029)):
        K.stud(p, c + M @ [a, 0.0060, b], M, 0.0042, 0.0018, "socket_black", 8, "dark")


def catch(p, y, L):
    """On the window's foot: a swinging tab that holds it, and lets it out when it's turned"""
    foot = L["dlo_foot"]
    q = np.array([np.interp(y, foot[:, 1], foot[:, i]) if foot[-1, 1] > foot[0, 1] else np.interp(-y, -foot[:, 1], foot[:, i]) for i in range(3)])
    n = -unit(BASE.normal(q[None])[0])
    x = unit(np.cross(n, [0, 0, 1.0]))
    M = np.stack([x, n, np.cross(x, n)], 1)
    c = q + n * (DOOR_SKIN + 0.001) - M[:, 2] * 0.014
    K.box(p, c + n * 0.0060, (0.022, 0.0120, 0.024), K.DETAIL, M, r=0.005, bevel=0.0010, colour="dark")
    K.box(p, c + M @ [0, 0.0145, 0.012], (0.016, 0.0040, 0.052), K.ALLOY, M, r=0.0075, bevel=0.0010)
    K.stud(p, c + M @ [0, 0.0165, 0.0], M, 0.0088, 0.0070, "cap", 12)


def boot(p):
    """The wires to the door's mirror and lamp, in a ribbed rubber boot at its front edge"""
    a, b = on(-0.395, 0.640, 0.004), np.array([0.742 + 0.040, -0.500, 0.655])
    run = curve(np.array([on(-0.330, 0.630, 0.006), a - [0.016, 0, 0], 0.5 * (a + b) - [0.034, 0, 0.010], b]), 6)
    K.pipe(p, run, 0.0130, "duct", 10)
    M = frame(-0.330, 0.630)
    K.box(p, on(-0.322, 0.630, 0.009), (0.030, 0.0180, 0.036), K.NYLON, M, r=0.008, bevel=0.0024)
    loom = curve(np.array([on(-0.310, 0.630, 0.010), on(-0.240, 0.640, 0.007), on(-0.140, 0.668, 0.007), on(0.080, 0.672, 0.007), on(0.340, 0.690, 0.007), on(0.385, 0.730, 0.006)]), 4)
    tube(p, loom, 0.0040, K.NYLON, segs=6)
    for y, z in ((-0.150, 0.667), (0.100, 0.673), (0.300, 0.681)):
        K.brick(p, on(y, z, 0.007), (0.012, 0.0100, 0.0140), K.NYLON, frame(y, z))
