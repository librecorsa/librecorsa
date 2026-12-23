"""The cockpit inside the body: the carbon tub from the bulkhead behind the seat to the pedals, the return under the opening's
edge, the dash panel, the seat with its belts, the headrest, the knee pads, the steering column, the pedals and the wiring.

Three materials: `carbon` (the body's own, no extra draw), `soft` (matt black foam) and `detail` (the atlas in atlas.py)."""
import numpy as np
from scipy.interpolate import PchipInterpolator

from rim import lip
from shapes import both, box, facing, grid, join, picture, pipe, plate, smooth_path, solid, strap, turned, unit

curve = lambda rows: PchipInterpolator(*np.array(rows).T)

# The tub's inside, by the distance ahead of the car's reference point (z)
FLOOR = curve([(-.33, .15), (.30, .115), (.95, .112), (1.0, .128), (1.05, .205), (1.10, .295), (1.16, .341), (1.45, .334)])
WALL = curve([(-.33, .300), (-.1, .312), (.05, .314), (.12, .308), (.2, .298), (.3, .289), (.4, .281), (.5, .273), (.6, .265), (.7, .256), (.8, .246), (.9, .235),
              (1.0, .224), (1.1, .213), (1.2, .202), (1.3, .192), (1.45, .176)])
KEEL = curve([(-.33, .26), (.0, .25), (.2, .235), (.3, .216), (.4, .192), (.5, .172), (.6, .158), (.7, .146), (.8, .134), (.9, .120), (1.0, .098), (1.06, .10), (1.12, .16), (1.18, .19), (1.45, .17)])
SHELF = curve([(-.33, .22), (.2, .25), (.4, .30), (.6, .315), (1.0, .318), (1.10, .340), (1.18, .36), (1.45, .36)])      # where the keel widens into the walls
ROOF = curve([(.50, .660), (.6, .668), (.7, .670), (.8, .667), (.9, .658), (1.0, .647), (1.1, .634), (1.2, .619), (1.3, .602), (1.45, .574)])
DASH_Z = .548
SIDE = 23                                                                  # points down one side of the tub's section
COLUMN = [(0, .5960, .520), (0, .5880, .640), (0, .5640, .900), (0, .5330, 1.180), (0, .5200, 1.300)]
# The seat's surface along the car's centre line, under the seated driver (shared-driver-hands.ts): z, height
SEAT = curve([(-.235, .640), (-.20, .585), (-.15, .525), (-.10, .470), (.0, .371), (.1, .311), (.2, .262), (.3, .224), (.4, .203), (.5, .199), (.6, .208), (.645, .214)])
SEAT_HALF = curve([(-.235, .195), (-.1, .222), (.0, .240), (.1, .248), (.2, .245), (.3, .222), (.4, .192), (.5, .168), (.645, .152)])
SEAT_SIDE = curve([(-.235, .015), (-.1, .075), (.0, .105), (.15, .120), (.3, .125), (.45, .105), (.6, .070), (.645, .055)])
HEEL = (.430, 1.205)                                                       # the driver's heels: height, distance ahead (the model's extras)


def rounded_line(points, r, steps=5):
    """A polyline with its inner corners rounded"""
    p = [np.asarray(q, float) for q in points]
    out = [p[0]]
    for a, b, c in zip(p, p[1:], p[2:]):
        k = min(r, .45 * np.linalg.norm(b - a), .45 * np.linalg.norm(c - b))
        s, e = b + unit(a - b) * k, b + unit(c - b) * k
        for t in np.linspace(0, 1, steps):
            out.append((1 - t) ** 2 * s + 2 * t * (1 - t) * b + t * t * e)
    return np.array(out + [p[-1]])


def even(line, n):
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    return np.stack([np.interp(np.linspace(0, s[-1], n), s, line[:, k]) for k in range(line.shape[1])], 1)


def side(z, top):
    """The section's left half from the top of the wall to the middle of the floor: (x, y)"""
    w, f, k, s = float(WALL(z)), float(FLOOR(z)), float(KEEL(z)), float(SHELF(z))
    pts = [(w - .012 * (z > .5), top), (w, top - .05), (w, s + .05), (min(k + .012, w - .001), s - .012 if s - .012 > f + .03 else f + .03), (k - .008, f), (0, f)]
    return even(rounded_line(pts, .032), SIDE)


def section(z, top):
    left = side(z, top)
    return np.vstack([left, (left * [-1, 1])[-2::-1]])


def within(rim, ring, z, gap=.007):
    """A section kept inside the body: a point nearer its skin than `gap`, or past it, comes in towards the middle"""
    ring = np.array(ring)
    mid = np.array([0.0, (ring[:, 1].min() + min(ring[:, 1].max(), .62)) / 2])
    way = ring - mid
    far = np.linalg.norm(way, axis=1)
    way /= far[:, None]
    skin = rim.ray.first(np.tile([mid[0], mid[1], z], (len(ring), 1)), np.stack([way[:, 0], way[:, 1], np.zeros(len(ring))], 1))
    return mid + way * np.minimum(far, skin - gap)[:, None]


def hull(rim):
    """The tub itself: open above the driver, roofed over the legs, closed by a bulkhead at each end"""
    zs = np.r_[np.linspace(-.325, .50, 13)]
    # The wall ends just under the body beside the opening
    near = np.linspace(-.35, .53, 89)
    under = np.min([rim.coaming(WALL(near) + d, near) for d in (-.012, 0, .012)], axis=0) - .014
    under = np.array([np.nanmin(under[max(0, i - 3):i + 4]) for i in range(len(near))])
    top = lambda z: float(np.clip(np.interp(z, near, under), .62, .735))
    rows = [np.c_[within(rim, section(z, top(z)), z), np.full(2 * SIDE - 1, z)] for z in zs]
    rows.append(rows[-1] + np.c_[np.sign(rows[-1][:, :1]) * .003, np.zeros((len(rows[-1]), 1)), np.full((len(rows[-1]), 1), .015)])  # behind the next piece's first section
    parts = [grid(rows, "black")]
    rows = []
    for z in np.r_[.50, np.r_[np.linspace(.56, .98, 6), 1.02, 1.05, 1.08, 1.11, 1.14, 1.17, 1.21, 1.28, 1.36, 1.45]]:
        roof, w = float(ROOF(z)), float(WALL(z))
        over = even(rounded_line([(0, roof), (w - .012, roof), (w - .002, roof - .06)], .045), 10)
        left = side(z, roof - .06)
        half = np.vstack([over[:-1], left])
        rows.append(np.c_[within(rim, np.vstack([half, (half * [-1, 1])[-2:0:-1]]), z), np.full(2 * len(half) - 2, z)])
    parts.append(grid(rows, "black", close=True))
    for ring, z, turn in ((within(rim, section(-.325, top(-.325)), -.325), -.325, 1), (rows[-1][:, :2], 1.45, -1)):
        out = [tuple(p) for p in (ring if turn > 0 else ring[::-1])]
        cap = plate(out if area(out) > 0 else out[::-1], .002, "black", .0005)
        parts.append(cap.at((0, 0, z), None if turn > 0 else np.diag([-1.0, 1, -1])))
    return join(parts)


def area(p):
    p = np.asarray(p)
    return .5 * np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1])


def under_rim(rim):
    """The return under the opening's edge: from behind the painted lip down, round, and out to the tub's walls"""
    p, out, top = rim.ring(120)
    ahead = p[:, 1] > .46
    drop = np.where(p[:, 1] > .3, np.interp(np.abs(p[:, 0]), [0, .09, .16], [.050, .060, .062]), .062)
    drop = np.convolve(np.r_[drop[-4:], drop, drop[:4]], np.ones(9) / 9, "valid")
    edge = lip(p[:, 1])
    shape = [(.0040, edge - .001, 0), (.0028, edge, 0), (.0024, edge + .004, 0), (.003, None, -.016), (.0045, None, -.008), (.009, None, -.002), (.016, None, 0), (.06, None, .001), (.12, None, .002)]
    rows = []
    for o, d, more in shape:
        depth = drop + more if d is None else d
        reach = np.where(ahead, np.minimum(o, .105), o)
        q = p + out * reach[:, None]
        rows.append(np.stack([q[:, 0], top - depth, q[:, 1]], 1))
    skirt = grid(rows, "black", close=True, crease=75)
    if skirt_faces_out(skirt, p):
        skirt.tri, skirt.nrm = skirt.tri[:, ::-1].copy(), -skirt.nrm
    # A rubber edge along the lip, where the paint ends
    ring = np.stack([p[:, 0] + out[:, 0] * .0008, top - edge - .0005, p[:, 1] + out[:, 1] * .0008], 1)
    ring = np.vstack([ring, ring[:1]])
    return skirt, pipe(ring, .0021, "rubber", 5, smooth=False, ends=False)


def skirt_faces_out(part, p):
    c = part.pos[part.tri].mean(1)
    n = np.cross(part.pos[part.tri[:, 1]] - part.pos[part.tri[:, 0]], part.pos[part.tri[:, 2]] - part.pos[part.tri[:, 0]])
    to = p.mean(0) - c[:, [0, 2]]
    return (n[:, [0, 2]] * to).sum() < 0


def dash():
    """The panel across the front of the cockpit, over the driver's legs, with the switches either side of the column"""
    w = float(WALL(DASH_Z)) + .004
    edge = rounded_line([(w, .655), (-w, .655), (-w, .470), (-w + .035, .470), (-.150, .520), (-.055, .537), (.055, .537), (.150, .520), (w - .035, .470), (w, .470), (w, .655)], .03, 6)[:-1]
    back = np.diag([-1.0, 1, -1])                                          # (a panel's front faces the driver)
    carbon = [plate(edge if area(edge) > 0 else edge[::-1], .006, "black", .0018).at((0, 0, DASH_Z), back)]
    lip = np.array([(x, y) for x, y in edge if y < .6 and abs(x) < w - .002])
    lip = lip[np.argsort(lip[:, 0])]
    detail = [pipe(np.c_[even(lip, 60), np.full(60, DASH_Z - .003)], .0042, "rubber", 8, smooth=False)]
    face = DASH_Z - .003

    def on(part, x, y, z=0.0):
        detail.append(part.at((x, y, face - z), back))

    for s in (1, -1):                                                     # a box of controls on each side, turned to the driver
        turn = facing((-.30 * s, .16, -1))
        at = np.array([.198 * s, .572, face - .014])
        put = lambda part, x, y, z=0.0: detail.append(part.at(at + turn @ np.array([x, y, .0115 + z]), turn))
        detail.append(box((.088, .096, .023), .005, "black", 2).at(at, turn))
        for x, y in ((-.038, -.042), (.038, -.042), (-.038, .042), (.038, .042)):
            put(screw(.0032), x, y)
        if s > 0:                                                         # left hand: neutral, radio, drink
            put(button(.0115, "blue"), -.019, .022), put(picture("neutral", .013), -.019, .022, .0095)
            put(toggle(), .018, .024), put(picture("ign", .026), .018, .006, .0004)
            put(button(.0085, "green"), -.019, -.016), put(picture("radio", .026), -.019, -.031, .0004)
            put(button(.0085, "yellow"), .018, -.016), put(picture("drink", .026), .018, -.031, .0004)
        else:                                                             # right hand: the extinguisher, a dial, the pump
            put(button(.0125, "red"), .018, .022), put(picture("fire", .0165), .018, .022, .0095)
            put(turned([(.0145, 0), (.0145, .002), (.0095, .0026), (.0092, .013), (.0078, .0145), (0, .0145)], "anodised", 20), -.018, .020, .0006)
            put(picture("dial", .036), -.018, .020, .0005), put(box((.0022, .009, .001), .0004, "white"), -.018, .0235, .0146)
            put(toggle(), .018, -.014), put(picture("pump", .026), .018, -.031, .0004)
            put(button(.0085, "white"), -.018, -.016), put(picture("pit", .026), -.018, -.031, .0004)
    # The column's bearing, the bolts along the panel and a loom through it
    on(turned([(.044, -.004), (.044, .005), (.040, .008), (.026, .008), (.026, .020), (.022, .024), (.017, .024)], "anodised", 28), 0, .594)
    for k in range(6):
        a = np.radians(30 + 60 * k)
        on(screw(.0036), .034 * np.cos(a), .594 + .034 * np.sin(a), .008)
    for x, y in ((-.258, .49), (.258, .49), (-.135, .60), (.135, .60), (-.095, .552), (.095, .552), (-.258, .63), (.258, .63)):
        on(screw(.0038), x, y)
    on(picture("plate", .068), -.098, .585, .0004)
    return carbon, detail


def screw(r):
    """A button-head bolt with its socket"""
    return turned([(r, 0), (r, r * .3), (r * .8, r * .62), (r * .5, r * .72), (r * .46, r * .3), (0, r * .3)], "steel", 8)


def button(r, colour):
    ring = turned([(r + .0032, 0), (r + .0032, .003), (r + .002, .0045), (r + .0006, .0045), (r + .0004, .002)], "anodised", 16)
    return join([ring, turned([(r, .001), (r, .0076), (r * .88, .009), (0, .0092)], colour, 16)])


def toggle():
    base = turned([(.0062, 0), (.0062, .003), (.0050, .0042), (.0032, .0042)], "steel", 12)
    lever = turned([(.0016, 0), (.0018, .010), (.0030, .018), (.0028, .0205), (0, .0215)], "steel", 10)
    guard = [box((.0016, .020, .015), .0006, "red").at((x, 0, .0075)) for x in (-.0085, .0085)]
    c, s = np.cos(.35), np.sin(.35)
    return join([base, lever.at((0, 0, .003), [[1, 0, 0], [0, c, s], [0, -s, c]]), *guard])


def column():
    path = smooth_path(COLUMN, 24)
    parts = [pipe(path[2:], .0150, "black", 16, smooth=False)]
    d = unit(np.array(COLUMN[1]) - COLUMN[0])
    turn = facing(d)
    parts.append(turned([(.0125, -.012), (.030, -.012), (.033, -.009), (.033, .006), (.030, .009), (.021, .009), (.021, .020), (.017, .022)], "gold", 26).at((0, .5953, .5405), turn))
    parts.append(turned([(.0150, 0), (.0235, .002), (.0235, .026), (.0150, .028)], "steel", 20).at((0, .5835, .668), facing(np.array(COLUMN[2]) - COLUMN[1])))      # the joint
    parts.append(box((.032, .034, .040), .004, "heat").at((0, .560, .930), facing(np.array(COLUMN[3]) - COLUMN[2])))                                               # the torque sensor
    return parts


def seat():
    """A moulded carbon shell round the driver's back and hips, with thin pads on it"""
    zs = np.r_[np.linspace(-.235, .60, 20), .628, .645]
    u = np.linspace(-1, 1, 21)

    def surface(z, u, lift=0.0):
        half, rise = SEAT_HALF(z), SEAT_SIDE(z)
        x = half * np.sin(u * np.pi / 2 * .96) / np.sin(np.pi / 2 * .96)
        return np.stack([x, SEAT(z) - .010 + rise * (1 - np.sqrt(np.maximum(1 - (.985 * np.abs(u)) ** 2.6, 0))) + lift, np.broadcast_to(z, np.shape(x))], -1)

    top = np.array([surface(z, u) for z in zs])
    n = np.zeros_like(top)
    n[1:-1, 1:-1] = np.cross(top[2:, 1:-1] - top[:-2, 1:-1], top[1:-1, 2:] - top[1:-1, :-2])
    n[0], n[-1], n[:, 0], n[:, -1] = n[1], n[-2], n[:, 1], n[:, -2]
    n = unit(n)
    n *= np.where(n[..., 1:2] < 0, -1, 1)
    low = top - n * .009
    ring = lambda a: np.concatenate([a[0, :], a[1:, -1], a[-1, -2::-1], a[-2:0:-1, 0]])
    a, b = ring(top), ring(low)
    out = unit(a - np.roll(top.mean((0, 1))[None], 0, 0))
    mid = (a + b) / 2 + out * .005
    shell = [upward(grid(top, "black")), upward(grid(low, "black"), -1), outward(grid([a, mid, b], "black", close=True, crease=80), top.mean((0, 1)))]
    pads = []
    ROWS, COLS = 10, 12
    for z0, z1, u0, u1 in ((-.19, .02, -.62, .62), (.05, .27, -.66, .66), (.31, .56, -.60, -.06), (.31, .56, .06, .60)):
        zz, uu = np.linspace(z0, z1, ROWS), np.linspace(u0, u1, COLS)
        e = np.minimum.outer(np.minimum(np.arange(ROWS), ROWS - 1 - np.arange(ROWS)), np.full(COLS, 9)).astype(float)
        e = np.minimum(e, np.minimum(np.arange(COLS), COLS - 1 - np.arange(COLS))[None])
        lift = np.array([-.002, .0055, .008, .0088])[np.minimum(e, 3).astype(int)]
        pads.append(upward(grid(np.array([surface(z, uu, l) for z, l in zip(zz, lift)]), "rubber")))
    # The belts: over the shoulders, across the lap and between the legs, meeting at the buckle
    buckle = np.array([0, float(SEAT(.335)) + .024, .335])
    belts = []

    def lie(points, width, lift=.0130, n=20, tail=0):
        uz = smooth_path([(x, 0, z) for x, z in points], n)
        half = SEAT_HALF(uz[:, 2])
        k = np.arcsin(np.clip(uz[:, 0] / half * np.sin(np.pi / 2 * .96), -1, 1)) / (np.pi / 2 * .96)
        p = np.array([surface(z, a, lift) for z, a in zip(uz[:, 2], k)])
        if tail:
            w = np.clip((np.arange(n) - (n - tail)) / tail, 0, 1)[:, None] ** 1.5
            p = p * (1 - w) + (buckle + (p[-1] - buckle) * .22) * w
        fall = (SEAT(uz[:, 2] + .01) - SEAT(uz[:, 2] - .01)) / .02            # (the seat's own slope: the belts face away from it)
        up = unit(np.stack([-.9 * p[:, 0] / half, np.ones(n), -fall], 1))
        belts.append(strap(p, up, width, .0024))
        return p

    for s in (1, -1):
        a = lie([(.072 * s, -.225), (.070 * s, -.10), (.062 * s, .08), (.040 * s, .23), (.018 * s, .312)], .050, tail=6)
        b = lie([(.200 * s, .235), (.150 * s, .262), (.085 * s, .300), (.028 * s, .333)], .044, tail=6)
        c = lie([(.045 * s, .560), (.038 * s, .49), (.026 * s, .42), (.012 * s, .362)], .036, tail=6)
        i = 10                                                            # an adjuster on each shoulder belt
        belts.append(box((.058, .034, .006), .0018, "grey").at(a[i] + [0, .003, 0], facing(unit(np.cross(a[i + 1] - a[i - 1], [1.0, 0, 0])) * -1, a[i + 1] - a[i - 1])))
        del b, c
    turn = facing((0, 1, -.25), (0, .25, 1))
    belts += [turned([(.027, -.006), (.030, -.003), (.030, .005), (.027, .008), (.018, .008), (.018, .011), (.015, .013), (0, .013)], "anodised", 26).at(buckle, turn),
              box((.012, .040, .005), .002, "red").at(buckle + turn @ np.array([0, 0, .014]), turn), box((.040, .012, .005), .002, "red").at(buckle + turn @ np.array([0, 0, .014]), turn)]
    return shell, pads, belts


def upward(p, sign=1):
    """Turned so it mostly faces up (or down)"""
    n = np.cross(p.pos[p.tri[:, 1]] - p.pos[p.tri[:, 0]], p.pos[p.tri[:, 2]] - p.pos[p.tri[:, 0]])
    if n[:, 1].sum() * sign < 0:
        p.tri, p.nrm = p.tri[:, ::-1].copy(), -p.nrm
    return p


def outward(p, centre):
    n = np.cross(p.pos[p.tri[:, 1]] - p.pos[p.tri[:, 0]], p.pos[p.tri[:, 2]] - p.pos[p.tri[:, 0]])
    if (n * (p.pos[p.tri].mean(1) - centre)).sum() < 0:
        p.tri, p.nrm = p.tri[:, ::-1].copy(), -p.nrm
    return p


def headrest(rim):
    """One padded horseshoe round the driver's head, down both sides to the steering wheel"""
    inner = curve([(-.305, .194), (-.12, .194), (.0, .197), (.10, .202), (.22, .206), (.32, .204), (.40, .196)])
    height = curve([(-.32, .772), (-.12, .770), (-.08, .757), (-.03, .722), (.02, .689), (.07, .676), (.20, .673), (.38, .668)])

    def field(p):
        x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
        r, top = rim.at(x, z)
        out = (r - .0035 - np.hypot(x, z - .12)) * -1                      # inside the opening's edge
        front = z - .383
        hole = np.minimum(inner(np.clip(z, -.305, .40)) - x, z + .218)     # the space the head and shoulders have
        plan = blend_max(blend_max(out, front, .020), hole, .016)
        crown = .034 * np.exp(-(x / .085) ** 2) * np.clip((-.205 - z) / .02, 0, 1)
        roof = (y - height(np.clip(z, -.32, .38)) - crown) * .85
        base = .598 + .135 * np.clip((-.21 - z) / .02, 0, 1) - y
        return blend_max(blend_max(plan, roof, .024), base, .016)

    pad = solid(field, (-.30, .585, -.33), (.30, .83, .40), .0055, 3000, "rubber")
    detail = []
    # Piping along the inner top edge, a pull tab each side and the two pins that hold the headrest
    z = np.linspace(.350, -.19, 40)
    line = np.stack([inner(z) + .0045, height(z) - .0035, z], 1)
    for s in (1, -1):
        q = line * [s, 1, 1]
        for _ in range(3):
            g = np.stack([(field(q + e) - field(q - e)) / .002 for e in np.eye(3) * .001], 1)
            q = q - g * (field(q) / np.maximum((g * g).sum(1), .05))[:, None]
        detail.append(pipe(even(q, 26), .0019, "piping", 6, smooth=False))
        for zz in (.10, .235):                                           # stitched seams across the pads
            y = np.linspace(.612, height(zz) - .004, 7)
            c = np.stack([np.full(7, float(inner(zz))) - .0004, y, np.full(7, zz)], 1) * [s, 1, 1]
            detail.append(pipe(c, .0011, "piping", 5, smooth=False))
        detail.append(turned([(.0085, 0), (.0085, .003), (.0065, .005), (.0040, .005), (.0040, .013), (0, .014)], "red", 16).at((.236 * s, float(height(.13)) - .0008, .13), facing((0, 1, 0), (0, 0, 1))))
        detail.append(picture("pull", .023).at((s * (float(inner(.29)) - .0012), .640, .290), facing((-s, 0, 0))))
        detail.append(picture("pin", .030).at((.236 * s, float(height(.155)) + .0010, .158), facing((0, 1, 0), (0, 0, 1))))
    return pad, detail


def blend_max(a, b, r):
    """The two fields' intersection with its edge rounded to `r`"""
    return np.minimum(-r, np.maximum(a, b)) + np.hypot(np.maximum(a + r, 0), np.maximum(b + r, 0))


def knee_pads():
    """Foam along the walls beside the knees and shins"""
    soft, detail = [], []
    for z0, z1, y0, y1 in ((.60, .82, .375, .560), (.86, 1.06, .375, .545)):
        mid, tall = (z0 + z1) / 2, (z1 + z0) / 2
        del tall

        def field(p, z0=z0, z1=z1, y0=y0, y1=y1, mid=mid):
            d = WALL(np.clip(p[:, 2], -.3, 1.4)) - p[:, 0]
            q = np.stack([p[:, 1] - (y0 + y1) / 2, p[:, 2] - mid], 1)
            e = np.abs(q) - np.array([(y1 - y0) / 2, (z1 - z0) / 2]) + .022
            plan = np.hypot(*np.maximum(e, 0).T) + np.minimum(e.max(1), 0) - .022
            return blend_max(blend_max(plan, d - .020, .009), -d - .006, .002)

        w = float(WALL(mid))
        soft.append(both(solid(field, (w - .05, y0 - .01, z0 - .01), (w + .03, y1 + .01, z1 + .01), .006, 300, "rubber")))
    return soft, detail


def pedals():
    """The brake (left) and the throttle (right), each on its arm, with heel cups and the plate they stand on"""
    detail = []
    z0 = 1.345
    for x, wide, tall in ((.056, .070, .118), (-.056, .058, .150)):
        turn = facing((0, .34, -1))
        at = np.array([x, .487, z0])
        detail.append(box((wide, tall, .007), .003, "titanium").at(at, turn))
        detail.append(picture("grip", wide - .010, tall - .012).at(at + turn @ np.array([0, 0, .0038]), turn))
        for s in (-1, 1):                                                 # the guides that keep the foot on it
            detail.append(box((.003, tall * .82, .024), .001, "titanium").at(at + turn @ np.array([s * (wide / 2 - .001), 0, .010]), turn))
        detail.append(pipe([at + [0, -.045, .010], [x, .400, z0 + .035], [x, .350, z0 + .050]], .0085, "steel", 10))
        detail.append(turned([(.013, -.020), (.013, .020)], "steel", 14).at((x, .350, z0 + .050), facing((1, 0, 0))))
        heel = [(x - .036, .398, 1.170), (x - .033, .362, 1.150), (x, .352, 1.138), (x + .033, .362, 1.150), (x + .036, .398, 1.170)]
        detail.append(pipe(heel, .0055, "rubber", 8))
    detail.append(box((.250, .008, .300), .003, "black").at((0, .3405, 1.270)))
    detail.append(box((.004, .100, .190), .0015, "black").at((0, .392, 1.290)))
    for x in (-.105, .105):
        for z in (1.15, 1.39):
            detail.append(screw(.005).at((x, .3443, z), facing((0, 1, 0), (0, 0, 1))))
    return detail


def wiring():
    """A clipped loom and the driver's drink and radio lines along the walls"""
    detail = []
    wall = lambda y, z, off: (float(WALL(z)) - off, y, z)
    loom = [wall(.590, .535, .030), wall(.575, .46, .013), wall(.555, .36, .010), wall(.520, .22, .010), wall(.470, .08, .010), wall(.440, -.05, .012)]
    detail.append(pipe(loom, .0075, "rubber", 8, 26))
    second = [(x - .001, y - .021, z) for x, y, z in loom]
    detail.append(pipe(second, .0045, "hose", 7, 26))
    path = smooth_path(loom, 40)
    for i in (7, 17, 27):
        t = unit(path[i + 1] - path[i - 1])
        detail.append(box((.022, .036, .009), .002, "grey").at(path[i] + [.001, -.009, 0], facing(t)))
        detail.append(screw(.0030).at(path[i] + [-.010, -.0215 + .0125, 0], facing((-1, 0, 0))))
    right = [(-x, y, z) for x, y, z in (wall(.600, .535, .030), wall(.590, .45, .012), wall(.580, .32, .010), wall(.560, .16, .010), wall(.540, .0, .012))]
    detail.append(pipe(right, .0052, "orange", 7, 24))
    path = smooth_path(right, 36)
    for i in (8, 17, 26):
        detail.append(box((.016, .018, .009), .002, "grey").at(path[i] + [-.001, 0, 0], facing(unit(path[i + 1] - path[i - 1]))))
    # Connectors where the looms reach the wall, and the plates on it
    for s, y, z, label in ((1, .470, .40, "loom"), (-1, .500, .40, "loom")):
        w = float(WALL(z))
        turn = facing((-s, 0, 0))
        detail.append(box((.070, .046, .020), .004, "anodised").at((s * (w - .008), y, z), turn))
        detail.append(picture(label, .040).at((s * (w - .0185), y + .012, z), turn))
        for k in (-1, 1):
            detail.append(turned([(.0088, 0), (.0088, .010), (.0074, .012), (.0060, .012), (.0060, .020), (0, .021)], "steel", 14).at((s * (w - .018), y - .009, z + .019 * k), turn))
    detail.append(picture("warn", .072).at((float(WALL(.25)) - .0012, .375, .25), facing((-1, 0, -.1))))
    detail.append(picture("plate", .080).at((-float(WALL(.25)) + .0012, .405, .25), facing((1, 0, -.1))))
    return detail


def build(rim):
    """{material: [parts]}"""
    skirt, seal = under_rim(rim)
    dash_carbon, dash_detail = dash()
    shell, pads, belts = seat()
    pad, pad_detail = headrest(rim)
    knees, knee_detail = knee_pads()
    return {
        "shell": [hull(rim), skirt, *dash_carbon, *shell],
        "soft": [pad, *pads, *knees],
        "detail": [seal, *dash_detail, *belts, *pad_detail, *knee_detail, *column(), *pedals(), *wiring()],
    }
