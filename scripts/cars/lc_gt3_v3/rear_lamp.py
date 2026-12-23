"""
The LC-GT3 v3's rear lamps. The ring lies in a recess of the carbon bumper and does three jobs, each with a material of its own so that the
game can switch it: a thin guide all the way round (tail light), inside it separate blocks, red along the top and the foot (brake light)
and amber round both ends (hazard lights). The rain light sits in the end of the crash structure.
"""
import numpy as np

import exterior_print as X
import palette
from form import land
from panels import BLACK, CARBON, TAIL_C, bezel_flat
from parts import flat_loop, grow, mesh_sheet
from skin import Part, cap, grid
from smooth import unit

BEZEL = (0.775, 0.1275)
HAZARD_X = 0.672                    # the blocks further out than this are amber
DEEP = 0.030                        # how far the lamp lies under the bumper's face
MESH = 0.094                        # and the mesh


def outline():
    """The recess's edge in the rear view, its points closer together where it turns"""
    q = bezel_flat(*BEZEL, n=3000)
    t = np.roll(q, -1, 0) - q
    turn = np.abs(np.angle(np.exp(1j * np.diff(np.arctan2(t[:, 1], t[:, 0]), prepend=np.arctan2(*t[-1, ::-1])))))
    count = np.r_[0.0, np.cumsum(np.linalg.norm(t, axis=1) / 0.055 + turn / np.radians(7.5))]
    return q[np.searchsorted(count, np.linspace(0, count[-1], int(count[-1]) + 1)[:-1])]


def build(P, L):
    from tail import BACK, UPPER, bay
    p = P["tail_light"] = Part("tail_light")
    flat = flat_loop(BACK, outline(), h=0.07)
    flat = np.concatenate([flat, flat[:1]])                 # (open, so that the fluting can run round it)

    def at(d, y):
        """The outline drawn in by -d, and moved out by y square to the bumper, level"""
        q = grow(flat[:-1], d)
        S = land(UPPER, BACK, q)
        S = S + unit(UPPER.normal(S) * [1, 1, 0]) * y
        return np.concatenate([S, S[:1]])
    ring(p, at)
    q = grow(flat[:-1], -0.0517)

    def sheet(f):
        S = land(UPPER, BACK, f)
        return S - unit(UPPER.normal(S) * [1, 1, 0]) * MESH
    mesh_sheet(p, q, sheet)
    P["gearbox_bay"] = bay(at(-0.0517, -MESH - 0.004)[:-1])


def ring(p, at):
    far = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(at(-0.027, 0), axis=0), axis=1))]
    far *= round(far[-1] / 0.032) * 0.032 / far[-1]
    middle, face = at(-0.027, 0), at(-0.027, 1.0) - at(-0.027, 0)
    in_ = (middle.mean(0) - middle) * [1, 0, 1]                # towards the lamp's middle, square to the way it faces
    in_ = unit(in_ - (in_ * face).sum(1, keepdims=True) * face)

    def strip_(a, b, material, look, flutes=False):
        """A strip of the profile between two loops, facing `look`: (towards the middle, out of the car)"""
        t = np.gradient(a, axis=0)
        n = unit(np.cross(t, b - a))
        n = n * np.where((n * (in_ * look[0] + face * look[1])).sum(1, keepdims=True) < 0, -1.0, 1.0)
        n[0] = n[-1] = unit(n[0] + n[-1])
        if flutes:
            p.U[len(p.V)] = X.strip("flutes", far[None], np.array([[0.0], [1.0]])).reshape(-1, 2)
        grid(p, np.stack([a, b]), material, N=np.stack([n, n]))
    # the recess's own wall, leaning in; the lamp's black frame; the channel's outer side, its floor and its inner side; the carbon frame, and
    # the throat down to the mesh
    D = DEEP
    profile = [(0.0006, -0.0040), (-0.0062, -D), (-0.0092, -D - 0.0026), (-0.0104, -D + 0.0004), (-0.0132, -D + 0.0008), (-0.0140, -D - 0.0004), (-0.0155, -D - 0.0159), (-0.0390, -D - 0.0159),
               (-0.0405, -D - 0.0004), (-0.0413, -D + 0.0006), (-0.0492, -D - 0.0006), (-0.0512, -D - 0.0044), (-0.0517, -MESH - 0.004)]
    looks = [(CARBON, (1, 1)), (BLACK, (0, 1)), (BLACK, (-1, 1)), (BLACK, (0, 1)), (BLACK, (1, 1)), (X.SHEET, (1, 0.2)), (X.SHEET, (0, 1)), (X.SHEET, (-1, 0.2)), (CARBON, (-1, 1)), (CARBON, (0, 1)),
             (CARBON, (1, 1)), (BLACK, (1, 0))]
    loops = [at(*k) for k in profile]
    for a, b, (m, look) in zip(loops[:-1], loops[1:], looks):
        strip_(a, b, m, look, m == X.SHEET)
    # the tail light's guide: a rounded bar standing clear of the channel's floor
    c, w, y0, y1 = -0.0192, 0.0023, -D - 0.0134, -D - 0.0044
    r = 0.0018
    k = np.linspace(0, np.pi / 2, 3)
    prof = [(c + w, y0)] + [(c + w - r + r * np.cos(q), y1 - r + r * np.sin(q)) for q in k] + [(c - w + r - r * np.sin(q), y1 - r + r * np.cos(q)) for q in k] + [(c - w, y0)]
    G = np.stack([at(*q) for q in prof])
    d = np.gradient(np.array(prof), axis=0)
    d[3], d[4] = d[3] * [1, 0], d[4] * [1, 0]
    p.U[len(p.V)] = palette.glow_uv("tail", *G.shape[:2])
    grid(p, G, "lc_taillight_ring", N=unit(-in_[None] * d[:, None, 1:2] - face[None] * d[:, None, 0:1]))
    blocks(p, at, face)
    # the cover, a little crowned
    rows, lean = [(-0.0139, -D - 0.0005), (-0.0273, -D + 0.0010), (-0.0406, -D - 0.0005)], np.array([-0.32, 0.0, 0.32])
    grid(p, np.stack([at(*q) for q in rows]), "lamp_cover_glass", N=unit(face + in_[None] * lean[:, None, None]))


def blocks(p, at, face, step_=0.0385, gap=0.0045, outer=-0.0240, inner=-0.0378):
    """The lamp's inner row: moulded blocks end to end round the channel, each with rounded edges and a hollow along its middle"""
    line_ = at(0.5 * (outer + inner), 0)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(line_, axis=0), axis=1))]
    count = int(round(s[-1] / step_ / 2)) * 2
    pitch, e, y0, y1 = s[-1] / count, 0.0022, -DEEP - 0.0149, -DEEP - 0.0046
    mid = 0.5 * (outer + inner)
    prof = [(outer, y0), (outer, y1 - e), (outer - e, y1), (mid, y1 - 0.0016), (inner + e, y1), (inner, y1 - e), (inner, y0)]
    first = s[np.argmin(np.abs(line_[:, 0]) + 9 * (line_[:, 2] < TAIL_C))]      # a gap, not a block, on the middle line
    rows = [at(d, 0) for d, _y in prof]
    for i in range(count):
        a, b = first + i * pitch + gap / 2, first + (i + 1) * pitch - gap / 2
        amber = abs(np.interp(0.5 * (a + b) % s[-1], s, line_[:, 0])) > HAZARD_X
        t = np.r_[a, a, a + e, np.linspace(a, b, 6 if amber else 3)[1:-1], b - e, b, b] % s[-1]            # (closer together where the ring turns)
        n = len(t)
        low, lip = np.isin(np.arange(n), (0, n - 1)), np.isin(np.arange(n), (0, 1, n - 2, n - 1))         # the ends stand on the channel's floor, and have a rounded edge
        G = np.empty((len(prof), n, 3))
        f = np.stack([np.interp(t, s, face[:, m]) for m in range(3)], 1)
        for k, (L, (_d, y)) in enumerate(zip(rows, prof)):
            G[k] = np.stack([np.interp(t, s, L[:, m]) for m in range(3)], 1) + f * np.where(low, y0, np.where(lip, min(y, y1 - e), y))[:, None]
        if not amber:
            p.U[len(p.V)] = palette.glow_uv("brake", *G.shape[:2])
        grid(p, G, "lc_hazard_ends" if amber else "lc_brakelight_blocks", out=G - (G.mean((0, 1)) - f.mean(0) * 0.012))


def rain_light(p, box_z, end, edge):
    """Three rows of small lenses in a black tray under a clear cover, let into the crash structure's end plate, whose outline is `edge`"""
    zc = box_z + 0.008
    n = len(edge)
    T = np.linspace(0, 2 * np.pi, n, endpoint=False)
    c, s = np.cos(T), np.sin(T)
    box = lambda a, b, y: np.stack([a * np.sign(c) * np.abs(c) ** 0.30, np.full(n, y), zc + b * np.sign(s) * np.abs(s) ** 0.30], 1)
    a, b = 0.0755, 0.0275
    hole = box(a + 0.0022, b + 0.0022, end)
    grid(p, np.stack([edge, hole]), BLACK, closed_v=True, out=(0, 1.0, 0))
    grid(p, np.stack([hole, box(a + 0.0022, b + 0.0022, end - 0.012)]), "liner_black", closed_v=True, out=(edge.mean(0) - hole) * [1, 0, 1])
    grid(p, np.stack([box(a + 0.0022, b + 0.0022, end - 0.010), box(a, b, end - 0.010)]), "liner_black", closed_v=True, out=(0, 1.0, 0))
    rings = [box(a, b, end - 0.010), box(a, b, end + 0.0045), box(a - 0.0020, b - 0.0020, end + 0.0065), box(a - 0.0055, b - 0.0055, end + 0.0065), box(a - 0.0070, b - 0.0070, end - 0.0010)]
    for i, (A, B) in enumerate(zip(rings[:-1], rings[1:])):
        o = unit((A - A.mean(0)))
        grid(p, np.stack([A, B]), BLACK, closed_v=True, out=(o, o + [0, 1.0, 0], np.array([0, 1.0, 0]) + 0 * o, -o)[i])
    cap(p, rings[-1], BLACK, (0, 1, 0))
    k = np.linspace(0, 2 * np.pi, 8, endpoint=False) + np.pi / 8
    o = np.stack([np.cos(k), 0 * k, np.sin(k)], 1)
    for i in range(9):
        for j in range(3):
            q = np.array([(i - 4) * 0.0146, end - 0.0011, zc + (j - 1) * 0.0130])
            foot, top = q + o * 0.0056, q + o * 0.0033 + [0, 0.0042, 0]
            grid(p, np.stack([foot, top]), "lc_rain_light_lens", closed_v=True, N=np.stack([unit(o + [0, 0.25, 0]), unit(o * 0.6 + [0, 1.0, 0])]))
            cap(p, top, "lc_rain_light_lens", (0, 1, 0))
    cap(p, box(a - 0.0053, b - 0.0053, end + 0.0056), "lamp_cover_glass", (0, 1, 0))
