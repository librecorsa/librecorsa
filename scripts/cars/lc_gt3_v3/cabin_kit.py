"""
What the cabin carries: the net between the driver and the passenger's side and the one in the door's window, fire bottle,
drink, radio, the car's electronics with their looms, and the air for the driver: a blower whose hoses feed the seat's back
and the helmet, and the outlet under the roof's vent.
"""
import numpy as np

import blocks as K
from cabin_cage import HOOP_Y, under_roof
from cabin_shell import BULKHEAD_Y, FIREWALL_Y, FLOOR_Z, SKIN
from form import TOPV, land
from milled import set_on
from panels import BASE
from skin import Part, tube
from smooth import curve
from turned import disc_cap, revolve


def build(P, L):
    p = P["cabin_nets"] = Part("seat_belt_nets")
    centre_net(p)
    window_net(p)
    p = P["cabin_kit"] = Part("interior_kit")
    bottle(p)
    electronics(p)
    air(p)
    hatch(p)


def net(p, corners, across, down, width=0.024):
    """Webbing over a four-sided field: `corners` are front top, rear top, rear foot, front foot; `across` and `down` where the
    straps run, as shares of the way"""
    a, b, c, d = (np.array(k, float) for k in corners)
    at = lambda u, v: (a + (b - a) * u) * (1 - v) + (d + (c - d) * u) * v
    t = np.linspace(0, 1, 5)
    n = np.cross(b - a, d - a)
    for v in across:
        run = np.array([at(u, v) for u in t])
        K.strap(p, run, np.cross(n, b - a), width, K.BELT if v in (0, 1) else K.NYLON)
    for u in down:
        run = np.array([at(u, v) for v in t]) + n / np.linalg.norm(n) * 0.0024
        K.strap(p, run, np.cross(n, d - a), width, K.NYLON)


def centre_net(p):
    """From the head restraint to the dash, low enough to look over: it keeps the driver's arms and head on their own side"""
    front, rear = np.array([-0.080, -0.280, 0.700]), np.array([0.105, 0.560, 0.905])
    net(p, (front, rear, rear - [0.010, 0.020, 0.420], front + [0.0, 0.150, -0.320]), (0, 0.33, 0.66, 1), (0.02, 0.22, 0.42, 0.62, 0.82, 0.98))
    K.strap(p, np.array([rear, [0.100, HOOP_Y - 0.02, 0.960]]), (0, 0, 1), 0.024, K.BELT)
    K.strap(p, np.array([front, [-0.085, -0.350, 0.715]]), (0, 0, 1), 0.024, K.BELT)
    # the latch at the front, with a red tab to pull
    K.box(p, front + [0, -0.012, 0.0], (0.040, 0.010, 0.032), K.ALLOY, K.turn("z", 90), r=0.006)
    K.strap(p, front + np.array([[0.006, -0.010, -0.012], [0.010, -0.004, -0.050], [0.012, 0.004, -0.085]]), (0, 1, 0), 0.022, K.RED)


def window_net(p):
    """In the door's window beside the driver's shoulder, behind the view to the mirror"""
    top, foot = under_roof(0.640, 0.300, 0.060), np.array([0.735, 0.255, 0.850])
    rear, low = under_roof(0.632, 0.660, 0.060), np.array([0.735, 0.680, 0.850])
    net(p, (top, rear, low, foot), (0, 0.33, 0.66, 1), (0.0, 0.33, 0.66, 1.0))
    for q in (top, foot):
        K.box(p, q, (0.030, 0.010, 0.026), K.ALLOY, K.turn("z", 90), r=0.005)


def bottle(p):
    """The fire bottle lies across the passenger's floor in two steel bands; the drink stands behind the seat"""
    t = Part("fire")
    revolve(t, [(-0.180, 0.0), (-0.180, 0.045), (-0.165, 0.062), (-0.145, 0.066), (0.135, 0.066), (0.158, 0.060), (0.176, 0.038), (0.182, 0.018), (0.205, 0.018), (0.205, 0.0)], 32, K.RED, crisp=40)
    for x in (-0.095, 0.085):
        revolve(t, [(x - 0.012, 0.0665), (x - 0.012, 0.0685), (x + 0.012, 0.0685), (x + 0.012, 0.0665)], 32, K.BARE, crisp=25)
    p.merge(t.moved(np.eye(3), (-0.420, 0.120, FLOOR_Z + 0.082)))
    K.box(p, (-0.420, 0.120, FLOOR_Z + 0.008), (0.260, 0.150, 0.014), K.ALLOY, r=0.004)
    tube(p, curve(np.array([(-0.215, 0.120, 0.187), (-0.180, 0.090, 0.210), (-0.165, -0.150, 0.300), (-0.120, -0.450, 0.330), (-0.110, FIREWALL_Y, 0.380)]), 8), 0.0050, K.BARE, segs=8)
    # the pull for it, red, on the hoop's side of the console where the driver and a marshal both reach it
    tube(p, [(0.118, 0.095, 0.440), (0.118, 0.095, 0.468)], 0.0040, K.BARE, segs=8)
    tube(p, [(0.092, 0.095, 0.470), (0.144, 0.095, 0.470)], 0.0085, K.RED, segs=12)
    d = Part("drink")
    revolve(d, [(-0.120, 0.0), (-0.120, 0.040), (-0.112, 0.046), (0.075, 0.046), (0.100, 0.030), (0.106, 0.022), (0.128, 0.022), (0.128, 0.0)], 24, K.NYLON, crisp=40)
    up = K.turn("y", -90)
    p.merge(d.moved(up, (0.045, 0.800, 0.440)))
    # its tube comes over the shoulder to the helmet's chin
    tube(p, curve(np.array([(0.045, 0.800, 0.565), (0.060, 0.790, 0.700), (0.115, 0.720, 0.850), (0.165, 0.600, 0.900), (0.180, 0.530, 0.840), (0.215, 0.440, 0.760)]), 8), 0.0045, K.HOSE, segs=8)


def electronics(p):
    """Engine and data computers, power unit and radio on a carbon tray on the passenger's floor, with their looms"""
    K.box(p, (-0.430, -0.330, FLOOR_Z + 0.030), (0.420, 0.420, 0.008), K.CARBON, r=0.003, bevel=0.002)
    for at, size in (((-0.330, -0.420, 0.0), (0.170, 0.130, 0.045)), ((-0.530, -0.420, 0.0), (0.150, 0.150, 0.050)), ((-0.430, -0.230, 0.0), (0.240, 0.110, 0.060))):
        at = np.array(at) + [0, 0, FLOOR_Z + 0.034 + size[2] / 2]
        K.box(p, at, size, K.ALLOY, r=0.006, bevel=0.004)
        for i in (-1, 0, 1):
            y = at[1] + size[1] / 2
            c = Part("plug")
            revolve(c, [(0, 0.013), (0.014, 0.013), (0.014, 0.010), (0.034, 0.009), (0.034, 0.0)], 14, K.NYLON, crisp=25)
            set_on(p, c, (at[0] + i * size[0] * 0.30, at[2]), y)
            tube(p, curve(np.array([(at[0] + i * size[0] * 0.30, y + 0.030, at[2]), (at[0] + i * size[0] * 0.2, y + 0.060, at[2] - 0.004), (-0.190, y + 0.070 + i * 0.004, FLOOR_Z + 0.050 + i * 0.008)]), 6), 0.0055, K.HOSE, segs=8)
    # the main loom along the tunnel and up into the dash
    loom = curve(np.array([(-0.172, BULKHEAD_Y - 0.01, 0.300), (-0.172, 0.50, 0.200), (-0.172, 0.0, 0.180), (-0.172, -0.35, 0.200), (-0.150, -0.520, 0.360), (-0.110, -0.500, 0.640)]), 8)
    tube(p, loom, 0.0130, K.HOSE, segs=10)
    for q in loom[4:-4:7]:
        K.box(p, q, (0.034, 0.010, 0.030), K.NYLON, r=0.010)
    # the radio on the tunnel beside the seat, its coiled lead up to the driver
    K.box(p, (-0.030, 0.300, 0.345), (0.120, 0.170, 0.050), K.ALLOY, r=0.006, bevel=0.003)
    for x in (-0.062, 0.002):
        t = Part("k")
        revolve(t, [(0, 0.011), (0.012, 0.010), (0.012, 0.0)], 18, K.NYLON, crisp=25)
        p.merge(t.moved(K.turn("y", -90), (x, 0.250, 0.369)))
    base = curve(np.array([(-0.030, 0.385, 0.350), (0.000, 0.450, 0.400), (0.060, 0.560, 0.560), (0.090, 0.640, 0.760), (0.110, 0.700, 0.880)]), 30)
    a = np.linspace(0, 2 * np.pi * 26, len(base) * 4)
    q = np.stack([np.interp(np.linspace(0, 1, len(a)), np.linspace(0, 1, len(base)), base[:, i]) for i in range(3)], 1)
    fade = np.minimum(np.linspace(0, 1, len(a)), np.linspace(1, 0, len(a)))[:, None]
    tube(p, q + np.stack([np.cos(a), 0 * a, np.sin(a)], 1) * 0.0080 * np.minimum(fade * 12, 1), 0.0022, K.HOSE, segs=5)


def air(p):
    """A blower on the passenger's floor. One hose goes to the seat's back, one over the hoop to the helmet"""
    K.box(p, (-0.420, 0.520, FLOOR_Z + 0.110), (0.300, 0.240, 0.200), K.CARBON, r=0.02, bevel=0.006)
    t = Part("fan")
    revolve(t, [(0, 0.075), (0.030, 0.075), (0.036, 0.068), (0.036, 0.040), (0.020, 0.036)], 32, K.NYLON, crisp=30)
    disc_cap(t, 0.020, 0.036, 32, K.BLACK)
    p.merge(t.moved(K.turn("y", -90), (-0.420, 0.500, FLOOR_Z + 0.210)))
    K.hose(p, curve(np.array([(-0.270, 0.560, 0.240), (-0.150, 0.640, 0.330), (0.050, 0.720, 0.430), (0.250, 0.730, 0.520), (0.330, 0.640, 0.560)]), 10), 0.0260)
    top = under_roof(0.120, HOOP_Y - 0.035, 0.070)
    K.hose(p, curve(np.array([(-0.340, 0.630, 0.270), (-0.330, 0.740, 0.420), (-0.250, 0.752, 0.800), (-0.120, 0.755, 1.060), top, [0.230, 0.700, 1.120], [0.300, 0.640, 1.105]]), 10), 0.0190)


def hatch(p):
    """On the roof's hatch: its two latches, the frame, and the vent's outlet at its front edge with blades to aim it"""
    for x in (0.180, -0.180):
        q = land(BASE, TOPV, np.array([[x, 0.650]]))[0] - [0, 0, SKIN + 0.004]
        K.box(p, q, (0.030, 0.010, 0.090), K.ALLOY, K.turn("x", -90), r=0.006)
        K.box(p, q - [0, 0.020, 0.010], (0.018, 0.008, 0.060), K.RED, K.turn("x", -90), r=0.006)
    c = land(BASE, TOPV, np.array([[0.0, 0.322]]))[0] - [0, 0, SKIN + 0.010]
    M = K.turn("x", -90 + 12)
    K.box(p, c, (0.300, 0.028, 0.070), K.NYLON, M, r=0.012, bevel=0.004)
    for i in range(7):
        K.box(p, c + M @ [(i - 3) * 0.040, 0.016, 0], (0.003, 0.012, 0.056), K.BLACK, M, r=0.001, bevel=0.0005)
