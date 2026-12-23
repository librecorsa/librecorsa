"""
The engine bay's walls: carbon panels along the wheel arches up to the bonnet's side, the firewall under its heat blanket, the shelf behind it that the
bonnet's rear edge lies on, and the tray over the radiator. Whatever the bonnet closes on carries a rubber seal.
"""
import numpy as np

from bay_kit import CARBON, SHEET, K, Part, axle, brick, patch, pipe, sheet, spin, stud, under
from form import TOPV
from panels import BASE
from skin import grid, tube
from smooth import polyline_resample

WALL_X, WALL_Y, FOOT, SHELF_Z = 0.562, -0.945, 0.074, 0.778       # the arch panels' foot, the firewall, the bay's floor, the shelf's front edge
RAD_TOP = (-1.985, 0.532)                                         # where the tray meets the radiator (y, z)


def build(P, L):
    p = P["bay_tub"] = Part("bay_tub")
    half = Part("half")
    arch_panel(half, L)
    p.merge(half.both())
    firewall(p)
    shelf(p, L)
    tray(p, L)


def side_line(L, y, down, inwards):
    """Points along the bonnet's side line at the stations y, `down` under it and `inwards` of it"""
    e = L["bonnet_side"]
    e = e[np.argsort(e[:, 1])]
    return np.stack([np.interp(y, e[:, 1], e[:, 0]) - inwards, y, np.interp(y, e[:, 1], e[:, 2]) - down], 1)


def arch_panel(p, L):
    y = np.array([-2.135, -2.04, -1.93, -1.82, -1.72, -1.60, -1.48, -1.36, -1.24, -1.12, -1.03, -0.946, -0.944, -0.84, -0.72, -0.62, -0.565])      # (its rear end stays outside the cabin)
    top = side_line(L, y, 0.014, 0.004)
    foot = np.where(y < WALL_Y, FOOT, SHELF_Z)
    foot = np.where(y < -1.75, np.interp(y, [-2.135, -1.75], [0.46, FOOT]), foot)              # (ahead of the arch it ends on the splitter's stays)
    x0 = np.minimum(WALL_X, top[:, 0] - 0.004)
    rows = []
    for k in (0.0, 0.5, 1.0):
        rows.append(np.stack([x0, y, foot + (top[:, 2] + 0.003 - foot) * k], 1))
    grid(p, np.stack(rows), CARBON, out=(-1.0, 0, 0))
    grid(p, np.stack(rows) + [0.002, 0, 0], CARBON, out=(1.0, 0, 0))              # (its back shows from the wheel arch, where the arms go through)
    grid(p, np.stack([rows[2], top]), CARBON, out=(0, 0, 1.0))              # (a ledge over the arch's liner, which comes up to a finger under the bonnet)
    # its rim turns in under the bonnet, with the seal on it
    q = polyline_resample(side_line(L, np.linspace(-2.13, -0.57, 30), 0.0, 0.0), n=26)
    a, b = q + [-0.004, 0, -0.014], q + [-0.020, 0, -0.015]
    grid(p, np.stack([a, b]), CARBON, out=(0, 0, 1.0))
    grid(p, np.stack([b, b - [0, 0, 0.010]]), CARBON, out=(-1.0, 0, 0))
    s = Part("seal")
    tube(s, q + [-0.012, 0, -0.0105], 0.0048, SHEET, segs=5)
    p.merge(K.coloured(s, 0, "rubber"))
    # a blanket over the hot part beside the exhaust, taped along its edge, and what holds the panel
    y = np.linspace(-1.265, -0.955, 5)
    z = np.linspace(0.12, 0.57, 5)
    sheet(p, np.stack([np.stack([np.full(5, WALL_X - 0.0035), y, np.full(5, k)], 1) for k in z]), "foil", out=(-1.0, 0, 0))
    side = axle((-1.0, 0, 0), (0, 1.0, 0))
    for yy, zz in ((-1.27, 0.60), (-1.11, 0.60), (-0.965, 0.60), (-1.46, 0.60), (-1.60, 0.52), (-1.60, 0.30)):
        stud(p, (WALL_X - 0.0005, yy, zz), side, 0.0075, 0.0022, "turn", 8)


def firewall(p):
    """Alloy sheet under a quilted heat blanket in lengths, their taped seams level; the plugs of the car's loom in the middle of it"""
    x = np.linspace(-WALL_X, WALL_X, 9)
    z = np.linspace(FOOT, SHELF_Z - 0.012, 7)
    sheet(p, np.stack([np.stack([x, np.full(9, WALL_Y), np.full(9, k)], 1) for k in z]), "foil", across=0.86, out=(0, -1.0, 0))
    face = axle((0, -1.0, 0))
    for a, b in ((-0.52, 0.735), (-0.36, 0.735), (-0.18, 0.735), (0.18, 0.735), (0.36, 0.735), (0.52, 0.735), (-0.52, 0.44), (0.52, 0.44)):
        stud(p, (a, WALL_Y - 0.0004, b), face, 0.0090, 0.0020, "turn", 8)
    # the bulkhead plate with the loom's three round plugs
    brick(p, (0.255, WALL_Y - 0.003, 0.680), (0.150, 0.006, 0.062), colour="dark")
    for i, (a, r) in enumerate(((0.205, 0.0150), (0.255, 0.0175), (0.305, 0.0150))):
        spin(p, [(0.0, r + 0.003), (0.004, r + 0.003), (0.004, r), (0.022, r), (0.024, r - 0.003), (0.030, r - 0.005)], face, (a, WALL_Y - 0.006, 0.680), segs=12, colour=("gold", "alloy", "gold")[i], crisp=40)


def shelf(p, L):
    """From the firewall's top back under the bonnet's rear edge"""
    e = np.concatenate([L["bonnet_rear"][::-1] * [-1, 1, 1], L["bonnet_rear"][1:]])
    e = e[np.argsort(e[:, 0])]
    x = np.linspace(-0.655, 0.655, 15)
    ye, ze = np.interp(x, e[:, 0], e[:, 1]), np.interp(x, e[:, 0], e[:, 2])
    a = np.stack([x, np.full(15, WALL_Y - 0.014), np.full(15, SHELF_Z)], 1)
    c = np.stack([x, ye - 0.002 - 0.018 * np.clip((np.abs(x) - 0.46) / 0.10, 0, 1), ze - 0.016], 1)            # (its corners stay clear of the windscreen's)
    b = a * [1, 0.55, 0] + c * [0, 0.45, 0] + np.stack([0 * x, 0 * x, np.minimum(SHELF_Z + 0.012, c[:, 2] - 0.004)], 1)
    b[:, 0] = x
    grid(p, np.stack([a, b, c]), CARBON, out=(0, 0, 1.0))
    grid(p, np.stack([a, a - [0, 0, 0.016]]), CARBON, out=(0, -1.0, 0))
    q = Part("seal")
    tube(q, np.stack([x, ye - 0.012, ze - 0.0115], 1), 0.0048, SHEET, segs=5)
    p.merge(K.coloured(q, 0, "rubber"))
    up = axle((0, 0, 1.0), (1.0, 0, 0))
    for k in (-0.50, -0.30, -0.10, 0.10, 0.30, 0.50):
        stud(p, (k, WALL_Y + 0.010, SHELF_Z + 0.0014), up, 0.0070, 0.0022, "socket", 8)


def tray(p, L):
    """The panel over the radiator from the bonnet's front edge back; the bonnet's two pins stand on it"""
    e = np.concatenate([L["bonnet_front"][::-1] * [-1, 1, 1], L["bonnet_front"][1:]])
    e = e[np.argsort(e[:, 0])]
    x = np.linspace(-0.580, 0.580, 13)
    ye, ze = np.interp(x, e[:, 0], e[:, 1]), np.interp(x, e[:, 0], e[:, 2])
    rows = [np.stack([x, ye + 0.004, ze - 0.016], 1), np.stack([x, 0.5 * (ye + RAD_TOP[0]), 0.5 * (ze + RAD_TOP[1]) - 0.004], 1), np.stack([x, np.full(13, RAD_TOP[0]), np.full(13, RAD_TOP[1])], 1),
            np.stack([x, np.full(13, RAD_TOP[0] + 0.012), np.full(13, RAD_TOP[1] - 0.030)], 1)]
    grid(p, np.stack(rows[:3]), CARBON, out=(0, 0, 1.0))
    grid(p, np.stack(rows[2:]), CARBON, out=(0, 1.0, 0.2))
    q = Part("seal")
    tube(q, np.stack([x, ye + 0.012, ze - 0.0105], 1), 0.0048, SHEET, segs=5)
    p.merge(K.coloured(q, 0, "rubber"))
    up = axle((0, 0, 1.0), (1.0, 0, 0))
    for s in (1, -1):
        top = under(0.440 * s, -2.030, 0.020)
        spin(p, [(-0.050, 0.016), (-0.044, 0.016), (-0.040, 0.0075), (0.0, 0.0075), (0.002, 0.005)], up, top, segs=10, colour="alloy", crisp=40)
        for k in (0.16, 0.34, 0.53):
            stud(p, (k * s, -2.075, float(under(k * s, -2.075, 0)[2]) * 0 + np.interp(-2.075, [-2.17, RAD_TOP[0]], [0.487, 0.531]) + 0.0002), up, 0.0070, 0.0020, "turn", 8)


__all__ = ["BASE", "FOOT", "SHELF_Z", "TOPV", "WALL_X", "WALL_Y", "build", "patch", "pipe"]
