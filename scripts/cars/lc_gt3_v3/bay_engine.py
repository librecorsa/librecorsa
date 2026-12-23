"""
The LC-GT3's own engine: a small flat-plane V8 at 90 degrees with a dry sump, so low that its crank runs 20 cm over the road, and so far back that every
cylinder stands behind the front axle. Its cam covers are cast with a deep channel for the coils between two rows of slanted ribs. The airbox sits in
the vee on eight throttle bodies; the exhausts go down on the outside, blue and straw from the heat.
"""
import numpy as np

from bay_kit import B, SHEET, K, Part, axle, box, brick, curve, fitting, line, pipe, ring_box, rod, sheet, spin, stud
from bay_tub import WALL_Y
from skin import cap, frames, grid
from smooth import unit
from turned import polar

CRANK, MIDDLE, PITCH = 0.200, -1.1385, 0.088                 # the crank's height, the middle of the banks along the car, and from bore to bore
CYLINDERS = MIDDLE + (np.arange(4) - 1.5) * PITCH
HEAD, COVER = (0.150, 0.330), 0.352                           # along a bank's axis from the crank: the head from its foot to its top, the cover's top
R = np.sqrt(0.5)


def build(P, L):
    p = P["bay_engine"] = Part("bay_engine")
    block(p)
    for s in (1, -1):
        bank(p, s)
        exhaust(p, s)
    half = Part("half")
    throttles(half)
    p.merge(half.both())
    looms(p)


def frame_of(s):
    """A bank's axes: along the engine, up the bank, and across it"""
    X, Y = np.array([0, 1.0, 0]), np.array([s * R, 0, R])
    return np.stack([X, Y, np.cross(X, Y)], 1)


def block(p):
    long = 2 * PITCH + 0.0075
    brick(p, (0, MIDDLE, 0.215), (0.230, 2 * long, 0.230), colour="cast")
    brick(p, (0, MIDDLE, 0.092), (0.180, 2 * long - 0.02, 0.026), colour="alloy")
    brick(p, (0, MIDDLE, 0.375), (0.170, 2 * long, 0.100), colour="cast")
    # the timing chest in front, as wide as the two banks
    front = np.array([(-0.105, 0.085), (0.105, 0.085), (0.145, 0.235), (0.292, 0.385), (0.196, 0.482), (0.090, 0.415), (-0.090, 0.415), (-0.196, 0.482), (-0.292, 0.385), (-0.145, 0.235)])
    t = Part("chest")
    K.slab(t, [front], 0.0, 0.026, SHEET, bevel=0.005, back=False)
    K.coloured(t, 0, "cast")
    p.merge(t.moved(np.diag([-1.0, -1.0, 1.0]), (0, MIDDLE - long, 0)))


def bank(p, s):
    M, at = frame_of(s), np.array([0, MIDDLE, CRANK])
    q = Part("bank")
    brick(q, (0, 0.5 * sum(HEAD), 0), (0.366, HEAD[1] - HEAD[0], 0.128), colour="cast")
    # the cover: a flange, a step, and its top; one picture is laid on it from above
    rows = [(0.384, 0.134, 0.012, HEAD[1] - 0.002), (0.384, 0.134, 0.012, HEAD[1] + 0.005), (0.352, 0.102, 0.012, HEAD[1] + 0.005), (0.340, 0.090, 0.016, COVER)]
    G = []
    for w, h, r, y in rows:
        e = ring_box(w, h, r, 4)
        G.append(np.stack([e[:, 0], np.full(len(e), y), e[:, 1]], 1))
    out = [np.stack([g[:, 0], 0 * g[:, 0], g[:, 2]], 1) for g in G]
    for i, up in enumerate((0.0, 1.0, 0.30)):
        n = unit(unit(out[i]) * (0.0 if i == 1 else 1.0) + [0, up, 0])
        q.U[len(q.V)] = np.concatenate([B.cover(g[:, 0], -g[:, 2]) for g in G[i:i + 2]])
        grid(q, np.stack(G[i:i + 2]), SHEET, closed_v=True, N=np.stack([n, n]))
    k = len(q.V)
    cap(q, G[3], SHEET, (0, 1.0, 0))
    q.U[k] = B.cover(q.V[k][:, 0], -q.V[k][:, 2])
    for x in (np.arange(4) - 1.5) * PITCH:                    # the coils
        box(q, (x, COVER + 0.004, 0), (0.044, 0.016, 0.036), r=0.005, bevel=0.002, colour="black", back=False)
        K.patch(q, "coil", (x, COVER + 0.0122, 0), (-1.0, 0, 0), (0, 0, -1.0), (0.039, 0.031), material=SHEET)
    # their loom in the channel, and the breather's stub at the rear
    pipe(q, curve([(-0.150, COVER + 0.006, 0.021), (0.0, COVER + 0.007, 0.0225), (0.150, COVER + 0.007, 0.021), (0.186, COVER + 0.012, 0.012), (0.215, COVER + 0.028, 0.0)], 3), 0.0050, "sleeve", 6)
    p.merge(q.moved(M, at))


def exhaust(p, s):
    """Four pipes into one, titanium: blue where they leave the head, then straw, and grey where they meet"""
    u, v = np.array([s * R, 0, R]), np.array([s * R, 0, -R])
    for i, y in enumerate(CYLINDERS):
        a = np.array([0, y, CRANK]) + u * 0.262 + v * 0.062
        end = np.array([s * (0.352 + 0.0205 * (1 if i in (1, 2) else -1)), -1.010, 0.176 + 0.0205 * (1 if i > 1 else -1)])
        out = a + v * (0.052 + 0.004 * (3 - i))
        mid = np.array([s * (0.352 + 0.012 * (1.5 - i)), 0.62 * y - 0.38 * 1.015, 0.262 - 0.010 * (3 - i)])
        P = curve([a, out, mid, end], 3)
        t, n1, n2 = frames(P)
        th = np.linspace(0, 2 * np.pi, 11)
        N = n1[:, None] * np.cos(th)[None, :, None] + n2[:, None] * np.sin(th)[None, :, None]
        far = np.linspace(0, 1, len(P))
        p.U[len(p.V)] = B.strip("heat", th[None] * 0.0205 + 0.13 * i, (0.60 - 0.58 * far)[:, None]).reshape(-1, 2)
        grid(p, P[:, None] + N * 0.0205, SHEET, N=N)
        spin(p, [(-0.002, 0.029), (0.006, 0.029), (0.006, 0.020)], axle(v), a, segs=10, colour="steel", crisp=40)       # its flange
    M = axle((0.0, 1.0, -0.35))
    spin(p, [(-0.012, 0.046), (0.0, 0.047), (0.020, 0.040), (0.050, 0.034)], M, (0.352 * s, -1.018, 0.178), segs=12, colour="steel")
    # a dimpled shield over them, and its two stays
    y = np.array([-1.235, -1.165, -1.095, -1.025, -0.962])
    G = np.stack([np.stack([np.full(5, a * s), y, np.full(5, b)], 1) for a, b in ((0.334, 0.350), (0.362, 0.340), (0.395, 0.314), (0.410, 0.262))])
    sheet(p, G, "gold", across=0.55, out=(0.45 * s, 0, 0.9))
    sheet(p, G - [0.002 * s, 0, 0.004], "foil", across=0.4, out=(-0.45 * s, 0, -0.9))


def throttles(p):
    """Four throttle bodies, their rubber boots under the airbox, the injectors and the fuel rail"""
    for y in CYLINDERS:
        a, b = np.array([0.102, y, 0.440]), np.array([0.080, y, 0.572])
        M = axle(b - a, (0, 1.0, 0))
        spin(p, [(0.0, 0.026), (0.010, 0.026), (0.010, 0.0215), (0.066, 0.0225), (0.066, 0.0265), (0.080, 0.0265)], M, a, segs=10, colour="alloy", crisp=40)
        spin(p, [(0.080, 0.0270), (0.112, 0.0290), (0.135, 0.0290)], M, a, segs=10, colour="rubber")
        brick(p, a + M @ [0, 0.060, 0] + [0.030, 0, 0.006], (0.026, 0.013, 0.030), M=M, colour="blue")          # the injector's plug
    rail = np.array([(0.1420, CYLINDERS[0] - 0.030, 0.528), (0.1420, CYLINDERS[-1] + 0.030, 0.528)])
    rod(p, rail, 0.0088, "red", segs=8)
    for y, d in ((rail[0], -1.0), (rail[1], 1.0)):
        fitting(p, y, (0, -d, 0), 0.0072, ("blue", "alloy"))


def looms(p):
    """What runs from the bulkhead plate and the rails to the engine"""
    wall = WALL_Y - 0.034
    line(p, [(0.205, wall, 0.680), (0.196, wall - 0.022, 0.640), (0.200, -1.005, 0.560), (0.232, -0.985, 0.500), (0.255, -0.962, 0.482)], 0.0085, "sleeve", None, 6)
    line(p, [(0.255, wall, 0.680), (0.235, wall - 0.030, 0.632), (0.120, -0.976, 0.545), (-0.060, -0.966, 0.530), (-0.200, -0.968, 0.510), (-0.255, -0.962, 0.482)], 0.0085, "sleeve", None, 6)
    line(p, [(0.305, wall, 0.680), (0.322, wall - 0.026, 0.640), (0.335, -1.040, 0.560), (0.330, -1.200, 0.505), (0.355, -1.262, 0.515), (0.440, -1.262, 0.545), (0.486, -1.272, 0.560)], 0.0070, "sleeve", None, 6, clips=(0.45, 0.75))
    brick(p, (0.490, -1.280, 0.561), (0.030, 0.020, 0.024), colour="black")            # the damper's travel sensor, on the tower's plate
    # fuel from the wall to both rails
    end = CYLINDERS[-1] + 0.058
    line(p, [(0.060, WALL_Y - 0.020, 0.625), (0.066, -0.985, 0.615), (0.122, -0.968, 0.560), (0.142, end, 0.528)], 0.0062, "steel", ("blue", "red"), 7)
    line(p, [(-0.142, end, 0.528), (-0.110, -0.968, 0.575), (0.0, -0.964, 0.590), (0.030, -0.975, 0.612), (0.030, WALL_Y - 0.018, 0.625)], 0.0062, "steel", ("blue", "red"), 7)


__all__ = ["build", "polar", "stud"]
