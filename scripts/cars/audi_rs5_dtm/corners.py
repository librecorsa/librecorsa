"""The RS 5 DTM's running gear, as parts the game moves: double wishbones, pushrods, track and toe rods and drive shafts
(ARM_<corner>_<n>, children of BODY) and the wheel carriers with their brake ducts (HUB_<corner>_carrier).

The joints are physics.toml's own points, so the drawn suspension and the simulated one are the same; the layout of the
members is the regulations' drawing Z67. The game turns each arm about its root to keep its outer end on the wheel
(src/lib/render/suspension-arms.ts): a wishbone's node has its local z on its hinge line and x across it, a rod's has
its local z along itself, in glTF's axes."""
from __future__ import annotations

import math
import os
import tomllib

import bpy
import numpy as np
from mathutils import Matrix

import field as F
from kit import CK, RIDE_F, RIDE_R, Kit, to_bl

g_box, g_rev, g_tube, g_join, xf = CK.g_box, CK.g_rev, CK.g_tube, CK.g_join, CK.xf

HERE = os.path.dirname(os.path.abspath(__file__))
CORNERS = ("LF", "RF", "LR", "RR")
WHEEL_Z = {"front": 0.3425 - RIDE_F, "rear": 0.3560 - RIDE_R}     # the model stands on unloaded tyres


def points(end):
    """physics.toml's suspension points of an axle, on the car's right, in the regulations' frame. The points on the
    wheel carrier go up by what the unloaded tyre adds to the wheel's height"""
    with open(os.path.join(HERE, "physics.toml"), "rb") as f:
        s = tomllib.load(f)["suspension"][end]
    lift = WHEEL_Z[end] - s["wheel_centre_m"][2]
    outer = ("wheel_centre_m", "upper_ball_joint_m", "lower_ball_joint_m", "steering_arm_m", "toe_link_outer_m", "pushrod_lower_m")
    return {k[:-2]: np.array([-v[0], v[1], v[2] + (lift if k in outer else 0.0)]) for k, v in s.items() if k.endswith("_m") and isinstance(v, list) and len(v) == 3 and isinstance(v[0], float)}


def rod(a, b, r, eye_a=0.0, eye_b=0.0):
    """A tube from joint to joint: rod ends with their eyes and lock nuts on threads, then the full tube"""
    a, b = np.asarray(a, float), np.asarray(b, float)
    L = np.linalg.norm(b - a)
    prof = [(0.012, r * 0.62), (0.030, r * 0.62), (0.031, r * 1.05), (0.037, r * 1.05), (0.038, r * 0.70), (0.044, r * 0.70), (0.062, r)]
    prof = prof + [(L - z, q) for z, q in prof[::-1]]
    parts = [CK.tf(CK.frame(a, b - a), g_rev(prof, 16)[0])]
    faces = [g_rev(prof, 16)[1]]
    for p, e in ((a, eye_a), (b, eye_b)):
        if e:
            V, f = g_rev([(-e, 0)] + [(e * math.sin(t), e * math.cos(t)) for t in np.linspace(-1.2, 1.2, 7)] + [(e, 0)], 14)
            parts.append(V + p)
            faces.append(f)
    return g_join(*zip(parts, faces))


def members(end):
    """[(name, kind, geometry, root, tip, hinge or None, material, smooth angle)] on the car's right"""
    p = points(end)
    front = end == "front"
    out = []
    for name, u, r in (("upper", "upper", 0.0110), ("lower", "lower", 0.0125)):
        a, b, t = p[f"{u}_front_inner"], p[f"{u}_rear_inner"], p[f"{u}_ball_joint"]
        g = g_join(rod(a, t, r, 0.0165), rod(b, t, r, 0.0165, 0.0185))
        h = (b - a) / np.linalg.norm(b - a)
        out.append((name, "wishbone", g, a + h * ((t - a) @ h), t, h, "steel_dark"))
    a, t = (p["rack_end"], p["steering_arm"]) if front else (p["toe_link_inner"], p["toe_link_outer"])
    out.append(("track rod" if front else "toe link", "trackrod" if front else "link", rod(a, t, 0.0095, 0.0145, 0.0145), a, t, None, "steel_dark"))
    a, t = p["pushrod_upper"], p["pushrod_lower"]
    out.append(("pushrod", "pushrod", rod(a, t, 0.0110, 0.0155, 0.0155), a, t, None, "steel_dark"))
    if not front:
        c = p["wheel_centre"]
        a, t = np.array([c[0], 0.150, c[2]]), np.array([c[0], c[1] - 0.150, c[2]])
        boot = [(0, 0.036), (0.012, 0.046), (0.022, 0.034), (0.034, 0.040), (0.044, 0.028), (0.056, 0.032), (0.070, 0.019)]
        L = t[1] - a[1]
        shaft = g_rev(boot + [(0.074, 0.0165), (L - 0.074, 0.0165)] + [(L - z, r) for z, r in boot[::-1]], 24)
        out.append(("drive shaft", "link", (CK.tf(CK.frame(a, t - a), shaft[0]), shaft[1]), a, t, None, "steel_dark"))
    return out


def _axes(root, tip, hinge):
    """The node's axes in Blender for glTF's (x, y, z) = Blender's (x, z, -y): z along the rod or the hinge"""
    z = np.asarray(tip - root if hinge is None else hinge, float)
    z = z / np.linalg.norm(z)
    x = tip - root if hinge is not None else np.array([0.0, 0.0, 1.0])
    x = x - z * (x @ z)
    x = x / np.linalg.norm(x)
    Y = -z
    M = np.eye(4)
    M[:3, 0], M[:3, 1], M[:3, 2], M[:3, 3] = x, Y, np.cross(x, Y), root
    return M


def arms(v1, pal, body):
    """The ARM_ nodes under BODY; returns {node: its `arm` extras}"""
    extras = {}
    for c in CORNERS:
        end, side = ("front" if c[1] == "F" else "rear"), (-1.0 if c[0] == "L" else 1.0)
        flip = np.array([1.0, side, 1.0])
        for i, (label, kind, (V, faces), root, tip, hinge, mat) in enumerate(members(end), 1):
            name = f"ARM_{c}_{i}"
            fs = faces if side > 0 else [f[::-1] for f in faces]
            o = Kit()._object(name, mat, np.asarray(V) * flip, fs, 40, True, v1, pal)
            q = to_bl(np.stack([root, tip] + ([] if hinge is None else [root + hinge])) * flip)
            M = Matrix(_axes(q[0], q[1], None if hinge is None else q[2] - q[0]).tolist())
            o.data.transform(M.inverted())
            o.parent = body
            o.matrix_parent_inverse = body.matrix_world.inverted()
            o.matrix_world = M
            extras[name] = {"arm": {"kind": kind, "tip": [round(x, 5) for x in v1.to_gltf(q[1])], **({"steers": True} if end == "front" and kind != "trackrod" else {})}, "part": label}
    return extras


def _carrier(end):
    """A wheel carrier about the wheel's centre, on the car's right (regulations' axes): the bearing's housing, a horn to
    each joint, the calliper's lugs, and the brake's air duct. [(material, geometry, smooth angle, solid)]"""
    p = points(end)
    c = p["wheel_centre"]
    front = end == "front"
    house = [(-0.158, 0.040), (-0.157, 0.052), (-0.150, 0.062), (-0.128, 0.074), (-0.098, 0.074), (-0.092, 0.068), (-0.0915, 0.030)]
    if not front:
        house = [(-0.150, 0.049), (-0.149, 0.058), (-0.140, 0.068), (-0.126, 0.074), (-0.098, 0.074), (-0.092, 0.068), (-0.0915, 0.030)]
    Y = CK.frame((0, 0, 0), (0, 1, 0), (1, 0, 0))
    out = [("carrier", (CK.tf(Y, g_rev(house, 32)[0]), g_rev(house, 32)[1]), 35, True)]
    joints = [("upper_ball_joint", 0.054, 0.0205), ("lower_ball_joint", 0.056, 0.0215), ("steering_arm" if front else "toe_link_outer", 0.040, 0.0150), ("pushrod_lower", 0.034, 0.0165)]
    for key, w, e in joints:
        t = p[key] - c
        d = np.array([t[0], 0.0, t[2]])
        d /= np.linalg.norm(d)
        a = d * 0.048 + [0, np.clip(t[1], -0.135, -0.108), 0]
        b = t - (t - a) / np.linalg.norm(t - a) * 0.010
        if np.linalg.norm(b - a) > 0.02:
            out.append(("carrier", g_tube([a, a + (b - a) * 0.35, a + (b - a) * 0.72, b], [w * 0.46, w * 0.36, w * 0.27, e * 0.72], 16, squash=1.9, up=(0, 1, 0)), 50, True))
        cup = g_rev([(-e * 0.75, e * 0.80), (-e * 0.60, e * 1.08), (e * 0.60, e * 1.08), (e * 0.75, e * 0.80)], 18)     # the joint's cup, open to its sides
        out.append(("carrier", (CK.tf(CK.frame(t, d), cup[0]), cup[1]), 35, True))
    q = math.radians(28.0 if front else 152.0)                                             # the calliper's place (wheels.py)
    for s in (-0.30, 0.30):
        v = np.array([math.cos(q + s), 0, math.sin(q + s)])
        out.append(("carrier", g_tube([v * 0.050 + [0, -0.108, 0], v * 0.138 + [0, -0.104, 0]], [0.021, 0.0125], 12), 50, True))
    z, r, x0 = (0.004, 0.047, -0.150) if front else (0.060, 0.034, -0.140)
    duct = []
    for i, u in enumerate(np.linspace(0, 1, 7)):                                            # a scoop into the wind that turns out to the disc
        ang = u * math.pi / 2
        o = np.array([x0 + 0.085 * math.sin(ang), -0.170 + 0.058 * (1 - math.cos(ang)), z])
        T = np.array([math.cos(ang), math.sin(ang), 0])
        n = np.array([-T[1], T[0], 0])
        rr = r * (1.12 - 0.22 * u)
        duct.append([o + n * rr * 0.72 * math.cos(h) + np.array([0, 0, 1.0]) * rr * math.sin(h) for h in np.linspace(0, 2 * math.pi, 18, endpoint=False)])
    skin_ = CK.g_loft(duct, caps=False)
    inner = CK.g_loft([[pt * [1, 1, 1] + (np.mean(ring, 0) - pt) * 0.05 for pt in ring] for ring in duct], caps=False)
    out.append(("carbon", g_join(skin_, (inner[0], [f[::-1] for f in inner[1]])), 60, False))
    return out


def carriers(v1, pal):
    """HUB_<corner>_carrier under each HUB_ node (which steers and rides with the wheel, and does not spin)"""
    made = []
    for c in CORNERS:
        end, side = ("front" if c[1] == "F" else "rear"), (-1.0 if c[0] == "L" else 1.0)
        hub = bpy.data.objects[f"HUB_{c}"]
        at = points(end)["wheel_centre"]
        k = Kit()
        for mat, (V, faces), angle, solid in _carrier(end):
            k.add(mat, ((np.asarray(V) + at) * [1, side, 1], faces if side > 0 else [f[::-1] for f in faces]), side=0, angle=angle, solid=solid)
        o = v1.join(k.objects(v1, pal, f"carrier_{c}"), f"HUB_{c}_carrier")
        # its parts were made where they stand on the car: into the node's own frame
        o.data.transform(Matrix.Translation(-hub.location) @ o.matrix_world)
        o.matrix_world = Matrix.Identity(4)
        o.parent = hub
        made.append(o)
    return made
