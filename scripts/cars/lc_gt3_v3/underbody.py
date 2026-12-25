"""
What is bolted under the LC-GT3's flat floor: the plank with its skid blocks, the floor's own joints and fasteners, the air jacks, the heat shields along the
exhausts' way to the sills, and the strakes of the front diffuser behind the splitter. All of it uses the engine bay's sheet.
"""
import numpy as np

from bay_kit import CARBON, SHEET, B, K, Part, axle, box, patch, sheet, spin
from parts import fin
from skin import grid
from splitter import splitter_height

UNDER = 0.0610                                 # the floor's lower face
DOWN = axle((0, 0, -1.0), (1.0, 0, 0))
PLANK = (0.150, -1.300, 1.120)                 # half its width, its front and its rear end
JOINTS = ((-0.900, 0.560), (0.020, 0.560), (0.900, 0.800))       # the seams across: where, and how far out they go
JACKS = ((0.330, -1.330), (0.420, 0.985))
DUSTY = 0.70                                   # all of it is dulled by the road's dust
SHIELD = ((-0.880, 0.585), (0.560, 0.780))     # the heat shield: its front end (y, inner edge), its rear end


def build(P, L):
    p = P["underbody"] = Part("underbody")
    plank(p)
    half = Part("half")
    joints(half)
    jacks(half)
    shield(half)
    strakes(half)
    p.merge(half.both())
    p.shade = np.full(p.n, DUSTY)


def face_down(p, name, x, y, size, z=UNDER - 0.0004):
    """One of the sheet's round pictures seen from below, cut to eight sides"""
    a = np.arange(8) * np.pi / 4 + np.pi / 8
    V = np.stack([x + 0.5 * size * np.cos(a), y + 0.5 * size * np.sin(a), np.full(8, z)], 1)
    p.add(V, np.tile([0, 0, -1.0], (8, 1)), [(0, k + 1, k) for k in range(1, 7)], SHEET, uv=B.cell(name, -0.90 * np.cos(a), -0.90 * np.sin(a)))


def strip(p, a, b, wide, colour, z):
    """A flat band from a to b, both (x, y)"""
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = (b - a) / np.linalg.norm(b - a)
    s = np.array([-d[1], d[0]]) * wide / 2
    G = np.array([[a - s, a + s], [b - s, b + s]])
    q = Part("strip")
    grid(q, np.concatenate([G, np.full((2, 2, 1), z)], 2), SHEET, out=(0, 0, -1.0))
    p.merge(K.coloured(q, 0, colour))


def plank(p):
    half, y0, y1 = PLANK
    box(p, (0, 0.5 * (y0 + y1), UNDER - 0.0015), (2 * half, 0.0036, y1 - y0), M=DOWN, r=0.030, bevel=0.0016, colour="plank", back=False)
    face = UNDER - 0.0037
    for y in np.linspace(y0 + 0.200, y1 - 0.200, 9):
        for x in (-0.118, 0.118):
            face_down(p, "socket", x, y, 0.022, face)
    for y in (y0 + 0.085, y1 - 0.085):                         # a titanium block at each corner, held by two screws
        for x in (-0.095, 0.095):
            box(p, (x, y, face), (0.070, 0.0020, 0.110), M=DOWN, r=0.008, bevel=0.0008, colour="steel", back=False)
            for k in (-0.034, 0.034):
                face_down(p, "socket", x, y + k, 0.020, face - 0.0013)


def joints(p):
    """The floor comes off in sections: a seam between each two, and quarter-turn fasteners on both sides of it"""
    for y, out in JOINTS:
        strip(p, (0.158, y), (out, y), 0.0035, "rubber", UNDER - 0.0004)
        for x in np.arange(0.200, out - 0.01, 0.120):
            for k in (-0.020, 0.020):
                face_down(p, "turn", x, y + k, 0.019)
    strip(p, (0.470, -0.900), (0.470, 0.900), 0.0035, "rubber", UNDER - 0.0004)
    for y in np.arange(-0.780, 0.880, 0.160):
        face_down(p, "turn", 0.450, y, 0.019)
    for y in np.arange(-1.600, -0.960, 0.150):                 # along the edge beside the front wheel, and the rear one
        face_down(p, "turn", 0.558, y, 0.019)
    for x, y in ((0.230, -1.690), (0.400, -1.690), (0.200, 1.262), (0.330, 1.262), (0.460, 1.262), (0.588, 1.262)):
        face_down(p, "turn", x, y, 0.019)


def jacks(p):
    for x, y in JACKS:
        box(p, (x, y, UNDER - 0.0004), (0.150, 0.0016, 0.150), M=DOWN, r=0.030, bevel=0.0008, colour="alloy", back=False)
        spin(p, [(0.0008, 0.050), (0.0030, 0.048)], DOWN, (x, y, UNDER), segs=16, colour="steel", face="pulley")
        for a, b in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
            face_down(p, "socket", x + 0.058 * a, y + 0.058 * b, 0.016, UNDER - 0.0016)


def shield(p):
    """Over each exhaust, from the engine's collector back to the pipes' ends in the sill: a dimpled steel cover with rows of slots that let the heat out"""
    (y0, x0), (y1, x1) = SHIELD
    y = np.linspace(y0, y1, 8)
    x = np.interp(y, [y0, y0 + 0.35, y1], [x0, x0 + 0.060, x0 + 0.060])
    G = np.stack([np.stack([x + (x1 - x0) * k, y, np.full(8, UNDER - 0.0012)], 1) for k in (0.0, 0.5, 1.0)])
    G[-1][0, 0] = x0 + 0.135
    sheet(p, G, "foil", across=0.62, out=(0, 0, -1.0))
    for a in (G[0], G[-1]):                                    # its turned edges
        edge = np.stack([a, a + [0, 0, 0.0014]])
        q = Part("edge")
        grid(q, edge, SHEET, out=(a - G[1]) * [1, 1, 0])
        p.merge(K.coloured(q, 0, "steel"))
        s = np.sign((G[1] - a)[4, 0])
        for t in np.linspace(0.04, 0.96, 9):
            i = t * 7
            c = a[int(i)] + (a[min(int(i) + 1, 7)] - a[int(i)]) * (i % 1)
            face_down(p, "socket", c[0] + 0.012 * s, c[1], 0.013, UNDER - 0.0016)
    for t in np.linspace(0.08, 0.93, 11):
        c = 0.5 * (G[0] + G[-1])
        i = t * 7
        c = c[int(i)] + (c[min(int(i) + 1, 7)] - c[int(i)]) * (i % 1)
        patch(p, "vent", (c[0], c[1], UNDER - 0.0017), (-1.0, 0, 0), (0, -1.0, 0), (0.100, 0.026))


def strakes(p):
    """Three blades a side under the splitter's rear, where it climbs towards the wheel arch"""
    for x, y0 in ((0.665, -1.900), (0.735, -1.888), (0.805, -1.876)):
        y = np.linspace(y0, -1.716, 6)
        roof = splitter_height(np.full(6, x), y) - 0.0085
        foot = np.array([(-1.716, 0.0660), (y0 + 0.050, 0.0640)])
        fin(p, np.concatenate([np.stack([y, roof], 1), foot]), x, 0.0045, CARBON, bend=lambda yy, zz, y0=y0: 0.10 * (yy - y0), corner=0.001, h=0.12)


__all__ = ["build"]
