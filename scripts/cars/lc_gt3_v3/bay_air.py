"""
The air under the bonnet. Behind the radiator stand two carbon ducts, one for each of the bonnet's exits: whoever looks into an exit looks down its
ramp onto the radiator's back, not at the engine. Between them the engine's own air runs back to the airbox, and beside them the brakes' hoses.
"""
import numpy as np

import intake
from bay_kit import B, CARBON, SHEET, K, Part, axle, clamp, lined, loft, patch, pipe, ring_box, sheet, spin, stud, under
from bay_tub import WALL_X
from parts import grow
from skin import cap, grid, tube
from smooth import curve, unit
from top import exit_flat

BLACK = "liner_black"
FACE, TOP = np.array([0, *intake.CORE[0]]), np.array([0, *intake.CORE[1]])
UP = TOP - FACE                                                # up the radiator
AFT = unit(np.array([0.0, UP[2], -UP[1]]))                     # out of its back
DEEP = 0.058                                                   # how thick it is
IN, OUT = 0.047, 0.446                                         # the duct's two sides at the radiator
AIRBOX = (-1.315, -0.972, 0.613)                               # its front and rear, and the height of its middle


def build(P, L):
    p = P["bay_air"] = Part("bay_air")
    half = Part("half")
    duct(half)
    radiator_back(half)
    brake_hose(half)
    cabin_vent(half)
    p.merge(half.both())
    snorkel(p)
    airbox(p)


def corners():
    """The directions, seen from the exit's middle, in which its points lie: close together at its four round corners"""
    q = exit_flat()
    lo, hi = q.min(0), q.max(0)
    w = (q - 0.5 * (lo + hi)) / (0.5 * (hi - lo))
    a, r = np.degrees(np.arctan2(w[:, 1], w[:, 0])) % 360, np.hypot(w[:, 0], w[:, 1])
    out = []
    for k in range(4):
        m = (a >= 90 * k) & (a < 90 * k + 90)
        c = a[m][np.argmax(r[m])]
        out += [90 * k, 0.5 * (90 * k + c - 12), c - 12, c - 8, c - 4, c, c + 4, c + 8, c + 12, 0.5 * (90 * k + 90 + c + 12)]
    return np.radians(out)


def exit_mouth(d):
    """The duct's upper end under the bonnet's exit, d larger all round, as flat points at ANGLES round its middle"""
    q = grow(exit_flat(), d)
    lo, hi = q.min(0), q.max(0)
    c, h = 0.5 * (lo + hi), 0.5 * (hi - lo)
    w = (q - c) / h
    a, r = np.arctan2(w[:, 1], w[:, 0]) % (2 * np.pi), np.hypot(w[:, 0], w[:, 1])
    k = np.argsort(a)
    r = np.interp(ANGLES, a[k], r[k], period=2 * np.pi)
    return c + h * np.stack([r * np.cos(ANGLES), r * np.sin(ANGLES)], 1)


ANGLES = corners()                                             # ten to a quarter turn; 0, 10, 20 and 30 are square to the sides


def wall(d):
    """The duct's skin from the radiator to the bonnet, d larger all round than the exit, as rings of points"""
    m = exit_mouth(d)
    top = under(m[:, 0], m[:, 1], 0.026)
    x, y = np.cos(ANGLES), np.sin(ANGLES)
    r = 1 / np.maximum(np.maximum(np.abs(x), np.abs(y)), 0.735)              # a square with its corners cut
    low = FACE + AFT * DEEP + UP * (0.5 - (0.485 + d) * r * y)[:, None]
    low[:, 0] = 0.5 * (IN + OUT) + (0.5 * (OUT - IN) + d - 0.007) * r * x
    far = np.linalg.norm(top - low, axis=1)[:, None]
    b = low + AFT * far * 0.36
    c = top - unit(np.array([0.0, 0.42, 0.90])) * far * 0.34
    return [(1 - t) ** 3 * low + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * top for t in np.linspace(0, 1, 9)]


def duct(p):
    rows, inner = wall(0.0070), wall(0.0035)
    top = inner[-1]
    loft(p, rows, CARBON)
    q = Part("lining")
    loft(q, inner[::2], CARBON)
    lined(p, q, CARBON, 0.0)
    # its rim: a satin alloy frame, bent down a little way into the duct, with the seal on it that the bonnet presses on. Its bright edge is what shows
    # from outside that this is an opening and not a black lid
    m2 = exit_mouth(0.019)
    rim = under(m2[:, 0], m2[:, 1], 0.026)
    down = unit(inner[-2] - top)
    lip = top + unit(top.mean(0) - top) * 0.0012
    f = Part("frame")
    grid(f, np.stack([lip + down * 0.016, lip]), SHEET, closed_v=True, out=top.mean(0) - top)
    grid(f, np.stack([lip, rim]), SHEET, closed_v=True, out=(0, 0, 1.0))
    grid(f, np.stack([rim, rim - [0, 0, 0.004]]), SHEET, closed_v=True, out=rim - rim.mean(0))
    p.merge(K.coloured(f, 0, "cast"))
    m3 = exit_mouth(0.013)
    s = Part("seal")
    tube(s, under(m3[:, 0], m3[:, 1], 0.0215), 0.0050, SHEET, segs=5, closed=True)
    p.merge(K.coloured(s, 0, "rubber"))
    guide_vanes(p)
    # it is made in two halves: their flanges and rivets run round it
    a, b = (rows[3] + (rows[3] - rows[3].mean(0)) * k for k in (0.0, 0.052))
    for f in (a, b):
        f += AFT * 0.0008
    grid(p, np.stack([a, b]), CARBON, closed_v=True, out=(0, 0.2, 1.0))
    grid(p, np.stack([b, b - unit(rows[4] - rows[2]) * 0.004]), CARBON, closed_v=True, out=b - b.mean(0))
    for j in (20, 21, 25, 29, 30, 31, 35, 39, 0):
        stud(p, 0.45 * a[j] + 0.55 * b[j], axle(unit(rows[4][j] - rows[2][j])), 0.0060, 0.0018, "turn", 8)
    # a heat blanket on the ramp's back, towards the engine
    mid = [k for k in range(len(ANGLES)) if np.radians(58) < ANGLES[k] < np.radians(122)]
    G = np.stack([row[mid] for row in rows[2:8]])
    n = K.grid_normals(G)
    n = n * np.sign((n * [0, 0.8, -0.6]).sum())
    sheet(p, G + n * 0.0040, "foil", across=0.7, out=(0, 0.8, -0.6))
    for t, j in ((3, 0), (5, 0), (3, 20), (5, 20)):               # catches on its two sides
        d = 1.0 if rows[t][j, 0] > 0.25 else -1.0
        at = 0.5 * (rows[t][j] + rows[t + 1][j]) + [0.0016 * d, 0, 0]
        patch(p, "catch", at, (0, -d, 0), (0, 0, 1.0), (0.030, 0.030))


def guide_vanes(p):
    """Four bent plates across the duct's mouth, that turn the air up and out. They stand where daylight still reaches, so whoever opens the bonnet
    sees satin metal there instead of two black holes"""
    mouth = exit_mouth(-0.0045)
    front, rear = mouth[:, 1].min(), mouth[:, 1].max()
    chord = np.array([(0.0, 0.034), (-0.010, 0.050), (-0.026, 0.064), (-0.048, 0.074)])           # from the upper edge: how far ahead, how far under the bonnet
    q = Part("vanes")
    for s in (0.20, 0.42, 0.64, 0.86):
        y = front + (rear - front) * s
        a, b = mouth, np.roll(mouth, -1, 0)
        cut = (a[:, 1] - y) * (b[:, 1] - y) < 0
        x = np.sort(a[cut, 0] + (b[cut, 0] - a[cut, 0]) * (y - a[cut, 1]) / (b[cut, 1] - a[cut, 1]))
        G = np.stack([under(np.linspace(x[0], x[-1], 5), y + d, z) for d, z in chord])
        thick = np.array([0, 0.0022, 0])
        grid(q, G, SHEET, out=(0, -0.4, 1.0))
        grid(q, G + thick, SHEET, out=(0, 0.4, -1.0))
        grid(q, np.stack([G[0], G[0] + thick]), SHEET, out=(0, 0, 1.0))
    p.merge(K.coloured(q, 0, "tube"))


def radiator_back(p):
    """What is seen of the radiator down the duct: its fins; and the plate that closes off the space beside it"""
    n = 13
    k = np.linspace(-0.02, 1.0, n + 1)
    x = np.array([IN - 0.004, 0.18, 0.32, OUT + 0.004])
    at = lambda s, x, d: FACE + UP * s + AFT * d + np.stack([x, 0 * x, 0 * x], 1)
    sheet(p, np.stack([at(s, x, DEEP - 0.002) for s in k]), "fins", out=AFT)
    x = np.array([OUT - 0.004, 0.510, WALL_X + 0.010])
    grid(p, np.stack([at(s, x, DEEP + 0.004) for s in (-0.10, 0.35, 0.70, 1.04)]), CARBON, out=AFT)


def brake_hose(p):
    """From the oval's end back through the arch's panel to the front brake"""
    run = curve([(0.505, -1.900, 0.366), (0.506, -1.862, 0.362), (0.520, -1.790, 0.352), (0.552, -1.722, 0.345), (0.592, -1.690, 0.342)], 3)
    pipe(p, run, 0.0440, "duct", 12)
    clamp(p, run[1], run[2] - run[0], 0.0440)
    d = unit(np.array([0.75, 0.62, -0.05]))
    spin(p, [(-0.004, 0.056), (-0.001, 0.058), (0.004, 0.058), (0.004, 0.044)], axle(-d), (WALL_X - 0.004, -1.713, 0.3445), segs=14, colour="alloy", crisp=40)


def cabin_vent(p):
    """Fresh air for the driver and the gearbox's cooler: a carbon box on the firewall, open to the front under the bonnet"""
    c, rows = np.array([0.405, -0.946, 0.732]), []
    for y, w, h, z in ((-0.075, 0.156, 0.056, 0.006), (-0.060, 0.156, 0.056, 0.006), (-0.030, 0.140, 0.052, 0.0), (0.0, 0.130, 0.048, -0.004)):
        q = ring_box(w, h, 0.010, 3)
        rows.append(c + np.stack([q[:, 0], np.full(len(q), y), q[:, 1] + z], 1))
    loft(p, rows, CARBON)
    patch(p, "mesh", c + [0, -0.066, 0.006], (-1.0, 0, 0), (0, 0, 1.0), (0.148, 0.050))


def snorkel(p):
    """The engine's air: from the nose between the two ducts to the airbox, in gold foil where it passes over the heat"""
    keys = [(-2.110, 0.096, 0.040, 0.046), (-2.020, 0.092, 0.060, 0.050), (-1.900, 0.090, 0.078, 0.058), (-1.760, 0.090, 0.088, 0.064), (-1.620, 0.090, 0.092, 0.070), (-1.500, 0.088, 0.092, 0.084),
            (-1.400, 0.090, 0.090, None), (-1.312, 0.112, 0.086, None)]
    rows = []
    for y, w, h, d in keys:
        z = float(under(0.0, y, 0)[2]) - d if d else {-1.400: 0.662, -1.312: 0.619}[y]
        q = ring_box(w, h, 0.022, 4)
        rows.append(np.stack([q[:, 0], np.full(len(q), y), q[:, 1] + z], 1))
    loft(p, rows[:4], CARBON)
    cap(p, rows[0], BLACK, (0, -1.0, 0))
    # foil from there on: wound round it, its strip across the duct
    G = np.stack(rows[3:])
    n = len(G[0])
    for a, b in ((0, 4), (4, 8), (8, 12), (12, 16)):
        k = np.arange(a, b + 1) % n
        H = G[:, k]
        q = H + unit(H - G.mean(1, keepdims=True)) * 0.0010
        far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q.mean(1), axis=0), axis=1))]
        p.U[len(p.V)] = B.strip("gold", far[:, None], np.linspace(0, 1, b - a + 1)[None]).reshape(-1, 2)
        grid(p, q, SHEET, out=q - G.mean(1, keepdims=True))
    for y in (3, 6):                                          # and two straps
        q = np.concatenate([G[y - 3], G[y - 3][:1]])
        q = q + unit(q - G[y - 3].mean(0)) * 0.0022
        K.tape(p, q, (0, 1.0, 0), 0.014, "sleeve", 0.0016, material=SHEET)


def airbox(p):
    y0, y1, z = AIRBOX
    rows = []
    for y, w, h, r in ((y0, 0.124, 0.092, 0.024), (y0 + 0.030, 0.226, 0.116, 0.026), (y0 + 0.066, 0.296, 0.126, 0.026), (y1 - 0.034, 0.296, 0.126, 0.026), (y1 - 0.008, 0.284, 0.114, 0.026), (y1, 0.262, 0.094, 0.026)):
        q = ring_box(w, h, r, 4)
        rows.append(np.stack([q[:, 0], np.full(len(q), y), q[:, 1] + z], 1))
    loft(p, rows, CARBON, caps=(True, True))
    # the lid's joint, its catches, two stiffening ribs and the plate
    w = np.array([(0.130, y0 + 0.030), (0.1515, y0 + 0.066), (0.1515, y1 - 0.034), (0.144, y1 - 0.004)])
    loop = np.concatenate([w, w[::-1] * [-1, 1]])
    G = [np.stack([loop[:, 0], loop[:, 1], np.full(8, z + k)], 1) for k in (0.0080, 0.0125)]
    loft(p, G, CARBON, caps=(True, True))
    for s in (1, -1):
        for y in (-1.215, -1.125, -1.035):
            patch(p, "catch", (0.1524 * s, y, z + 0.010), (0, -s, 0), (0, 0, 1.0), (0.026, 0.030))
        K.box(p, (0.092 * s, 0.5 * (y0 + y1) + 0.014, z + 0.0635), (0.016, 0.0040, 0.235), CARBON, axle((0, 0, 1.0), (1.0, 0, 0)), r=0.0075, bevel=0.0012)
        patch(p, "badge_l" if s < 0 else "badge_r", (0.034 * s, -1.130, z + 0.0638), (-1.0, 0, 0), (0, 1.0, 0), 0.068)
    up = axle((0, 0, 1.0), (1.0, 0, 0))
    for x, y in ((0.0, -1.235), (0.0, -1.010), (0.128, -1.235), (-0.128, -1.235), (0.128, -1.010), (-0.128, -1.010)):
        stud(p, (x, y, z + 0.0628), up, 0.0075, 0.0022, "turn", 10)
