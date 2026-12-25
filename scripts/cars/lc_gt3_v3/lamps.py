"""
The LC-GT3 v3's headlights. The lamp is a wedge laid on its side: deep and cut square beside the oval, its lower edge level as far as
the corner's duct, then rising as it runs round the corner, so that it ends in a point on the car's side. Its upper edge is the shut
line itself. Behind a clear cover lie a light bar the length of it and three projectors in a row under the bar.
"""
import numpy as np

from cheek import SHELL
from form import FRONTV, RIM, land, line
from panels import BASE, CLIP_Z, arch_point, chain, shrink, split_at
from parts import across, flat_loop, recess
from skin import cap, grid, panel
from smooth import unit

INNER, TIP = 0.598, -1.845          # where its upper edge starts (x) and where it ends in its point (y)
DOTS = (0.672, 0.732, 0.792)        # the projectors, x
COVER, BAR, LENS, MASK = "lamp_cover_glass", "lc_headlight_ring", "lc_headlight_lens", "alloy_anodised"


def shut_line():
    """The front end's shut line from the middle to the wheel opening: level over the oval, a little higher round the corner"""
    return line(BASE, RIM, [("front", 0.0, SHELL), ("front", 0.30, SHELL), ("front", 0.585, SHELL), ("front", 0.78, SHELL + 0.0005), ("side", -1.955, 0.5035), ("side", TIP, 0.5080),
                            ("side", -1.775, 0.5065), ("side", *arch_point("F", CLIP_Z, True))], per=14)


def edges():
    """The shut line in three runs, up to the lamp, along it and on from its point, and the lamp's lower edge from its inner corner to
    its point"""
    lead, rest = split_at(shut_line(), INNER, 0)
    upper, after = split_at(rest, TIP, 1)
    a, b = upper[0], upper[-1]
    lower = line(BASE, RIM, [("front", a[0], a[2], "c"), ("front", 0.630, 0.4430, "c"), ("front", 0.76, 0.4445), ("front", 0.872, 0.4470), ("side", -1.960, 0.4630), ("side", -1.905, 0.4855),
                             ("side", b[1], b[2], "c")])
    lower[0], lower[-1] = a, b
    return lead, upper, after, lower


def headlight(p, L):
    lens = chain(L["lamp_low"], L["lamp_top"][::-1])
    recess(p, RIM, lens, lambda q: np.full(len(q), 0.056), "liner_black", corner=0.004, start=0.0030, inset=0.0002, h=0.05)
    # the cover: its edge printed black, clear inside that
    inner = shrink(BASE, RIM, lens, 0.0042)
    panel(p, BASE, RIM, [lens, inner], "trim_black_satin", gap=0.004, corner=0.004, sink=0.0030, edges=[(0.0040, 0.0012, 0.0050), (0.0, 0.0, 0.0)], edge_h=0.02)
    panel(p, BASE, RIM, [inner], COVER, corner=0.003, sink=0.0030, edges=[(0.0, 0.0, 0.0)], edge_h=0.02)
    # the face inside it, with a slot for the bar and a hole for each projector
    face = shrink(BASE, RIM, lens, 0.0030)
    bar = bar_loop(lens, 0.0045)
    eyes = land(BASE, FRONTV, np.array([[x, 0.4618] for x in DOTS]))
    holes = [ring_on(e, 0.0142, 28) for e in eyes]
    panel(p, BASE, RIM, [face, bar] + holes, MASK, corner=0.003, sink=0.0170, edges=[(0.0, 0.0, 0.020), (0.0, 0.0014, 0.012)] + [(0.0, 0.0012, 0.004)] * 3, edge_h=0.02)
    # the bar: a light guide with a rounded front that stands out of its slot
    guide = bar_loop(lens, 0.0037)
    panel(p, BASE, RIM, [guide], BAR, corner=0, sink=0.0110, edges=[(0.0, 0.0024, 0.0160)], edge_h=0.02, roll=3)
    for e in eyes:
        projector(p, e - BASE.normal(e[None])[0] * 0.0170, unit(BASE.normal(e[None])[0] + np.array([0.0, -2.0, -0.05])))


def bar_loop(lens, r):
    """The light bar's outline, or its slot's: a band 2 r wide under the lamp's upper edge, from its inner end to where the wedge gets too thin"""
    q = flat_loop(RIM, lens, h=0.01)
    s = np.linspace(q[:, 0].min() + 0.034, q[:, 0].max(), 80)[:-1]
    ends = np.array([across(q, 0, k) or (0, 0) for k in s])
    ok = (ends[:, 1] - ends[:, 0] > 0.0235)
    s, mid = s[ok], ends[ok, 1] - 0.0130
    a = np.linspace(-np.pi / 2, np.pi / 2, 9)
    end = r * np.stack([np.cos(a), np.sin(a)], 1)
    low, high = np.stack([s, mid - r], 1), np.stack([s, mid + r], 1)
    return land(BASE, RIM, np.concatenate([low[:-1], [s[-1], mid[-1]] + end, high[1:-1][::-1], [s[0], mid[0]] - end]))


def ring_on(c, r, n):
    """A circle about a point of the body, laid on it"""
    m = BASE.normal(c[None])[0]
    u = unit(np.cross(m, [0, 0, 1.0]))
    v = np.cross(u, m)
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    return land(BASE, RIM, RIM.flat(c + r * (np.cos(a)[:, None] * u + np.sin(a)[:, None] * v)))


def projector(p, c, d, r=0.0112, segs=28):
    """A projector at c, looking along d: a bright bezel, a dark barrel, and the lens, a piece of a ball, in it"""
    a = np.linspace(0, 2 * np.pi, segs, endpoint=False)
    u = unit(np.cross(d, [0, 0, 1.0]))
    v = np.cross(u, d)
    o = np.cos(a)[:, None] * u + np.sin(a)[:, None] * v
    ring = lambda rr, k: c + o * rr + d * k
    prof = [(r + 0.0030, -0.012), (r + 0.0030, 0.0006), (r + 0.0021, 0.0016), (r + 0.0008, 0.0012), (r + 0.0002, -0.0030)]
    for (r0, k0), (r1, k1), m in zip(prof[:-1], prof[1:], ("steel_dark", "alloy_bare", "alloy_bare", "steel_dark")):
        n = unit(o * (k1 - k0) - d * (r1 - r0))
        n = n if (k1, r1) != prof[1] else o
        n = n * np.sign((n @ d).sum() or 1.0) if abs((n @ d).mean()) > 0.2 else (o if r1 >= r0 else -o)
        grid(p, np.stack([ring(r0, k0), ring(r1, k1)]), m, closed_v=True, N=np.stack([n, n]))
    # the lens: its top 6 mm proud of its rim
    high = 0.0058
    R = (r * r + high * high) / (2 * high)
    t = np.linspace(np.arcsin(min(r / R, 1.0)), 0.10, 5)
    G = np.stack([ring(R * np.sin(k), -0.0045 + R * (np.cos(k) - np.cos(t[0]))) for k in t])
    N = np.stack([o * np.sin(k) + d * np.cos(k) for k in t])
    grid(p, G, LENS, closed_v=True, N=N)
    cap(p, G[-1], LENS, d)
