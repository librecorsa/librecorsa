"""
What lies behind the openings in the LC-GT3 v3's nose: the oval with its stepped surround, its mesh and the ducts at its two ends, the
mouth over the splitter with its vanes, the brake ducts beside it, and the radiator that both of them feed.
"""
import numpy as np

from form import FRONTV, land
from panels import BASE, BLACK, CARBON, PAINT, oval
from parts import closed, drawn, duct, fin, flat_loop, grow, hexmesh, mesh_sheet
from skin import cap, grid, plate, tube
from smooth import step, unit

A, B, Z = 0.552, 0.094, 0.379        # the oval
ROLL = 0.0120                        # how far its painted edge is rounded
SIDE = 0.428                         # where the partitions stand between the radiator's part of it and the ducts
MOUTH = 0.2225                       # the top of the mouth
VANES = (0.160, 0.310, 0.455)
CORE = ((-1.911, 0.106), (-2.035, 0.500))        # the radiator's face, seen from the side: its foot and its top, which leans forward


def on_front(flat):
    return land(BASE, FRONTV, np.asarray(flat, float))


def _stations(n=4000):
    """Which points of a dense oval to use: closer together where it turns"""
    q = oval(A, B, n=n, p=3.8, q=2.8)
    t = np.roll(q, -1, 0) - q
    turn = np.abs(np.angle(np.exp(1j * np.diff(np.unwrap(np.arctan2(t[:, 1], t[:, 0])), append=0))))
    turn[-1] = turn[0]
    count = np.r_[0.0, np.cumsum(np.linalg.norm(t, axis=1) / 0.030 + turn / np.radians(7.0))]
    return np.searchsorted(count, np.linspace(0, count[-1], int(count[-1]) + 1)[:-1])


STATIONS = _stations()


def oval_at(d):
    """The oval's outline drawn in by d"""
    return oval(A - 1.25 * d, B - d, n=4000, p=3.8, q=2.8)[STATIONS] + [0, Z]


def frame(p, runs):
    """A frame that goes in by steps: `runs` is a list of (d, how far back, the material from the last step to here). Every
    step is flat across, so its edges stay crisp"""
    pts = [on_front(oval_at(d)) + [0.0, y, 0.0] for d, y, _m in runs]
    for a, b, (_d, _y, m) in zip(pts[:-1], pts[1:], runs[1:]):
        t = np.roll(a, -1, 0) - np.roll(a, 1, 0)
        n = unit(np.cross(t, b - a))
        n = n * np.where((n * (np.array([0, -1.0, 0]) - 0.6 * unit((a - a.mean(0)) * [1, 0, 1]))).sum(1, keepdims=True) < 0, -1.0, 1.0)
        grid(p, np.stack([a, b]), m, closed_v=True, N=np.stack([n, n]))
    return pts[-1]


def grille(p):
    # the painted edge rolls in, then a step of paint, a carbon ledge, and the black well the mesh stands in
    frame(p, [(0.0004, 0.0125, PAINT), (0.0020, 0.0270, PAINT), (0.0150, 0.0285, CARBON), (0.0162, 0.0305, CARBON), (0.0185, 0.0560, CARBON), (0.0260, 0.0575, BLACK), (0.0275, 0.0595, BLACK),
              (0.0310, 0.1250, BLACK)])
    end = lambda q, y: on_front(q) + [0, y, 0]
    # the middle: the mesh, and behind it a shroud to the radiator
    loop = flat_loop(FRONTV, oval_at(0.0300), h=0.04)
    x = np.clip(loop[:, 0], -SIDE, SIDE)
    middle = np.stack([x, loop[:, 1]], 1)
    middle = middle[np.linalg.norm(middle - np.roll(middle, 1, 0), axis=1) > 1e-6]
    hexmesh(p, middle, lambda f: end(f, 0.086), 0.0245, 0.0034, BLACK)
    # a partition each side, and past it an open duct to the brake
    for s in (1, -1):
        hz = B - 0.030
        y0 = float(on_front([[SIDE, Z]])[0, 1])
        fin(p, [(y0 + 0.052, Z - hz), (y0 + 0.052, Z + hz), (y0 + 0.200, Z + hz), (y0 + 0.200, Z - hz)], s * (SIDE + 0.004), 0.0060, CARBON, corner=0.001, h=0.3,
            taper=lambda f, y0=y0: np.interp(f[:, 0] - y0, [0.052, 0.10], [1.0, 0.6]))
        q = loop[loop[:, 0] > SIDE + 0.004]
        q = q[np.argsort(np.arctan2(q[:, 1] - Z, q[:, 0] - SIDE - 0.03))]
        q = np.concatenate([[[SIDE + 0.007, q[0, 1]]], q, [[SIDE + 0.007, q[-1, 1]]]]) * [s, 1]
        rim, c = end(q, 0.120), np.array([s * 0.500, -1.945, Z - 0.010])
        a = np.arctan2(q[:, 1] - Z, (q[:, 0] - s * 0.478) * 1.0)
        hose = np.stack([c[0] + 0.040 * np.cos(a), np.full(len(a), c[1]), c[2] + 0.040 * np.sin(a)], 1)
        G = np.stack([rim + (hose - rim) * k for k in (0, 0.5, 1)])
        G[1, :, [0, 2]] = (rim + (hose - rim) * 0.62)[:, [0, 2]].T
        grid(p, G, BLACK, closed_v=True, out=G.mean((0, 1)) - G)
        ribs(p, c, np.array([0.0, 1.0, -0.15]), 0.040, 0.07)

    def blade(f):
        base = on_front(np.stack([f[:, 0], np.full(len(f), Z)], 1))
        return np.stack([f[:, 0], base[:, 1] + 0.040 + f[:, 1], Z + 0.003 - 0.10 * f[:, 1]], 1)
    w = A - 0.0235
    plate(p, [(-w, 0), (w, 0), (w - 0.012, 0.042), (0.012 - w, 0.042)], blade, 0.0095, CARBON, h=0.09, corner=0.004, edge_h=0.09)
    radiator(p)


def ribs(p, c, axis, r, long, pitch=0.0125, segs=22):
    """The inside of a ribbed hose from c along `axis`, dark at its end"""
    d = unit(np.asarray(axis, float))
    u = unit(np.cross(d, [0, 0, 1.0]))
    v = np.cross(u, d)
    a = np.linspace(0, 2 * np.pi, segs, endpoint=False)
    o = np.cos(a)[:, None] * u + np.sin(a)[:, None] * v
    rows = []
    for k in range(int(long / pitch)):
        rows += [c + d * pitch * k + o * r, c + d * pitch * (k + 0.5) + o * (r + 0.0045)]
    G = np.stack(rows)
    grid(p, G, BLACK, closed_v=True, out=c + d * long / 2 - G)
    cap(p, G[-1], "liner_black", -d)


def radiator(p, n=26, half=0.500):
    """Its face: flat tubes across the car with the fins' dark between them, and a tank at each end"""
    foot, top = np.array([0, *CORE[0]]), np.array([0, *CORE[1]])
    up = top - foot
    n_ = unit(np.cross(up, [1.0, 0, 0]))
    n_ = n_ if n_[1] < 0 else -n_
    prof = []
    for k in range(n):
        a = foot + up * (k + 0.2) / n
        pitch = up / n
        prof += [a, a + pitch * 0.10 + n_ * 0.004, a + pitch * 0.30 + n_ * 0.004, a + pitch * 0.40]
    prof = np.array(prof)
    G = np.stack([prof + [s * half, 0, 0] for s in (1, -1)])
    grid(p, G, "steel_dark", out=n_)
    # what stands round it closes the space behind both openings
    back = np.array([foot - up * 0.06, top + up * 0.05]) - n_ * 0.006
    grid(p, np.stack([back + [s * 0.735, 0, 0] for s in (1, -1)]), "liner_black", out=n_)
    for s in (1, -1):
        c = [foot + [s * (half + 0.020), 0, 0] + n_ * 0.004, top + [s * (half + 0.020), 0, 0] + n_ * 0.004]
        tube(p, c, 0.024, "alloy_anodised", segs=12)


def slot():
    return closed(np.array([(0.0, MOUTH), (0.40, MOUTH), (0.678, MOUTH), (0.644, 0.121), (0.40, 0.120), (0.0, 0.120)]), 0.012)


def side_slot():
    return drawn([(0.706, MOUTH, "c"), (0.80, MOUTH), (0.899, MOUTH, "c"), (0.888, 0.121, "c"), (0.78, 0.121), (0.674, 0.121, "c")], 0.012)


def mouth(p):
    """The duct over the splitter, with its turning vanes and the mesh behind them"""
    q = slot()
    duct(p, FRONTV, on_front(q), (0, 1, 0.20), 0.27, BLACK, taper=0.04, start=0.025, inset=0.0004, corner=0, back_material=None, rows=1)
    f = grow(flat_loop(FRONTV, q), -0.006)

    def back(q):
        return np.stack([q[:, 0], np.maximum(on_front(q)[:, 1], -2.16) + 0.118 + (q[:, 1] - 0.12) * 0.45, q[:, 1]], 1)
    mesh_sheet(p, f, back)
    # the vanes: thick and round in front, thin behind, each turned a little more outwards than the last
    for x in VANES:
        y0, low = (float(on_front([[x, z]])[0, 1]) for z in (0.170, 0.124))
        turn = 0.10 + 0.55 * x
        for s in (1, -1):
            fin(p, [(low + 0.014, 0.114), (y0 + 0.032, MOUTH + 0.010), (y0 + 0.175, MOUTH + 0.030), (y0 + 0.175, 0.114)], s * x, 0.0115, CARBON, corner=0.004, h=0.03, edge_h=0.03,
                bend=lambda y, z, s=s, y0=y0, turn=turn: s * turn * np.maximum(y - y0 - 0.03, 0) ** 1.6 * 2.6, taper=lambda f, y0=y0: np.interp(f[:, 0] - y0, [0.02, 0.045, 0.175], [0.9, 1.0, 0.22]))


TOW_X, TOW_Z = -0.235, 0.172         # the middle of the towing strap's box


def tow_box(p):
    """A box of its own for the towing strap, between two of the mouth's vanes: a frame flush with their front ends, and dark inside"""
    w, z0, z1 = 0.0690, 0.1175, MOUTH + 0.001
    out = [(TOW_X - w, z0), (TOW_X + w, z0), (TOW_X + w, z1), (TOW_X - w, z1)]
    hole = drawn([(TOW_X + a * 0.0500, z, "c") for a, z in ((-1, 0.1345), (1, 0.1345), (1, 0.2075), (-1, 0.2075))], 0.0120)
    face = lambda f: on_front(f) + [0, 0.0330, 0]
    plate(p, out, face, 0.0040, BLACK, r=0.0014, holes=[hole], h=0.06, edge_h=0.03, corner=0, round_n=2)
    A = face(hole) + [0, 0.0010, 0]
    B = np.concatenate([A[:, :1], np.full((len(A), 1), A[:, 1].max() + 0.048), A[:, 2:]], 1)
    grid(p, np.stack([A, B]), BLACK, closed_v=True, out=A.mean(0) - A)
    cap(p, B, "liner_black", (0, -1.0, 0))
    return face(np.array([[TOW_X, TOW_Z]]))[0]


def brake_duct(p):
    """The mouth's outer end: it narrows from the opening to a round ribbed hose"""
    q = grow(flat_loop(FRONTV, side_slot(), h=0.016), -0.0004)
    A_ = on_front(q)
    A_ = A_ - BASE.normal(A_) * 0.022
    c, r = np.array([0.775, float(A_[:, 1].max()) + 0.075, 0.172]), 0.039
    mid = q.mean(0)
    a = np.arctan2((q[:, 1] - mid[1]) * 2.0, q[:, 0] - mid[0])
    end = np.stack([c[0] + r * np.cos(a), np.full(len(a), c[1]), c[2] + r * np.sin(a)], 1)
    rows = []
    for k in np.linspace(0, 1, 6):
        e = float(step(np.array(k), 0, 1)) * 0.75 + 0.25 * k
        R = A_ + (end - A_) * e
        R[:, 1] = A_[:, 1] + (end[:, 1] - A_[:, 1]) * k
        rows.append(R)
    G = np.stack(rows)
    grid(p, G, CARBON, closed_v=True, out=G.mean(1, keepdims=True) - G)
    ribs(p, c, np.array([-0.15, 1.0, 0.12]), r, 0.075)
