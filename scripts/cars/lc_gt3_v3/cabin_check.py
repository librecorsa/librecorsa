"""
What the driver can and can't see: the cabin's rules, checked by casting rays from the game's cockpit camera.

  Blender -b --factory-startup --python scripts/cars/lc_gt3_v3/cabin_check.py -- --glb car.glb

Faces that look away aren't drawn in the game, so rays pass through them here too. Checked: no line of sight leaves the cabin
except through glass, from the eye and from everywhere the head moves to; nothing comes near enough to be cut by the
camera's near plane; both displays and both rows of shift lights can be read past the wheel; the bonnet and both front wings
show over the dash; how much the front leg of the cage hides; the wheel turns to full lock without touching anything. Then the same for the game's
dash view: how much of its picture the dash fills, and what comes near its lens.
"""
import argparse
import math
import sys
import os

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cockpit as C  # noqa: E402

HEAD = [(0, 0, 0), (0.045, 0, 0), (-0.045, 0, 0), (0, -0.06, 0), (0, 0, 0.02), (0, 0, -0.02), (0.045, -0.06, 0.02), (-0.045, -0.06, -0.02)]     # how far the game's helmet view moves
NEAR = 0.18                         # a point this close to the eye can be cut off in a corner of the picture (0.12 m along its middle)
GLASS = ("glass_window", "lens")
CABIN = ("interior", "seat", "STEER", "ROT_", "REVLED", "dash_display", "MIRROR_0")
FRAMES = ("windscreen", "side_glass", "rear_screen", "side_post")         # the glass's own edges
PILLAR = {-3: 8.0, 0: 8.0, 5: 10.5}                                       # the most the front leg may hide, degrees, at these heights
# the dash view: ahead of the eye, up from it, tilt, vertical view: as the game has it (OVER_WHEEL in onboard-views.ts), and
# from where the dash fills a quarter of the picture
DASH_VIEWS = {"as the game has it": (0.56, -0.03, -5, 58), "for a quarter of dash": (0.62, 0.03, -5, 58)}


class Scene:
    def __init__(self):
        V, T, self.who, self.what = [], [], [], []
        n = 0
        for o in bpy.data.objects:
            if o.type != "MESH":
                continue
            me = o.data
            me.calc_loop_triangles()
            v = np.empty(3 * len(me.vertices))
            me.vertices.foreach_get("co", v)
            M = np.array(o.matrix_world)
            V.append(v.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3])
            t = np.empty(3 * len(me.loop_triangles), int)
            me.loop_triangles.foreach_get("vertices", t)
            m = np.empty(len(me.loop_triangles), int)
            me.loop_triangles.foreach_get("material_index", m)
            T.append(t.reshape(-1, 3) + n)
            names = [s.material.name for s in o.material_slots]
            self.who += [o.name.split(".")[0]] * len(m)
            self.what += [names[i] for i in m]
            n += len(me.vertices)
        self.V, self.T = np.concatenate(V), np.concatenate(T)
        self.glass = np.array([any(g in m for g in GLASS) for m in self.what])
        self.tree = BVHTree.FromPolygons(self.V.tolist(), self.T.tolist())

    def look(self, eye, d, far=60.0):
        """The first thing seen from `eye` along d: (its name or None, how far, whether through glass)"""
        o, d, t, through = Vector(eye), Vector(d).normalized(), 0.0, False
        for _ in range(60):
            hit, n, i, k = self.tree.ray_cast(o, d, far)
            if hit is None:
                return None, None, through
            t += k + 1e-5
            if self.glass[i]:
                through = True
            elif n.dot(d) < 0:
                return self.who[i], t, through
            o = hit + d * 1e-5
        return None, None, through


def towards(right, up):
    """A direction from degrees to the right of straight ahead and degrees up"""
    a, b = math.radians(right), math.radians(up)
    return (-math.sin(a) * math.cos(b), -math.cos(a) * math.cos(b), math.sin(b))


def holes(S):
    """Lines of sight that leave the cabin without passing a window, and what is nearest to the eye"""
    leaks, near = {}, {}
    for h in HEAD:
        eye = C.EYE + np.array(h)
        step = 1.5 if h == (0, 0, 0) else 3.0
        for up in np.arange(-88, 89, step):
            for right in np.arange(-180, 180, step / max(math.cos(math.radians(up)), 0.05)):
                who, t, through = S.look(eye, towards(right, up))
                if not through and (who is None or not who.startswith(CABIN + FRAMES)):
                    leaks.setdefault(who, []).append((h, round(float(right), 1), round(float(up), 1)))
                elif t and not through and abs(right) < 107:
                    near[who] = min(near.get(who, 9), t)
    return leaks, near


def reads(S, name):
    """The share of a thing's surface that reaches the eye"""
    k = np.array([w == name for w in S.who])
    if not k.any():
        return None
    A = S.V[S.T[k]]
    w = np.linalg.norm(np.cross(A[:, 1] - A[:, 0], A[:, 2] - A[:, 0]), axis=1)
    rng = np.random.default_rng(1)
    seen = 0
    pick = A[rng.choice(len(A), 400, p=w / w.sum())]
    b = np.sort(rng.random((400, 2)), axis=1)
    b = np.stack([b[:, 0], b[:, 1] - b[:, 0], 1 - b[:, 1]], 1)
    faces = np.cross(pick[:, 1] - pick[:, 0], pick[:, 2] - pick[:, 0])
    total = 0
    for q, n in zip((pick * b[..., None]).sum(1), faces):
        d = q - C.EYE
        if n @ d >= 0:
            continue
        total += 1
        who, t, _g = S.look(C.EYE, d)
        seen += who == name
    return seen / max(total, 1)


def outlook(S):
    """Over the dash and past the pillars, straight ahead"""
    rows = {}
    for right in np.arange(-44, 45, 1.0):
        col = [(S.look(C.EYE, towards(right, up))[0], up) for up in np.arange(-10, 3, 0.1)]
        top = max([up for w, up in col if w and w.startswith(CABIN)], default=-10)
        out = [up for w, up in col if w in ("bonnet", "front_wing")]
        rows[right] = (round(float(top), 1), round(len(out) * 0.1, 1), {w for w, up in col if w in ("bonnet", "front_wing")})
    return rows


def pillar(S, up):
    """How many degrees of the view the front leg, the pillar and its bands hide at this height, on the left and on the right"""
    out = []
    for s in (-1, 1):
        a = np.arange(10, 75, 0.1)
        shut = np.array([(S.look(C.EYE, towards(s * k, up))[0] or "").startswith(("interior", "roof", "windscreen", "side_glass")) for k in a])
        first = int(np.argmax(shut))
        rest = shut[first:]
        n = int(np.argmin(rest)) if not rest.all() else len(rest)
        out.append((round(float(s * a[first]), 1), round(n * 0.1, 1)))
    return out


def sweep(S):
    """The least room round the wheel as it turns"""
    k = np.array([w.startswith(("STEER", "ROT_", "REVLED_WHEEL")) for w in S.who])
    local = lambda P: (P - C.PIVOT) @ C.WHEEL

    def spread(T):
        A = S.V[T]
        w = np.random.default_rng(2).dirichlet((1, 1, 1), (len(A), 12))
        return local(np.concatenate([A.reshape(-1, 3), np.einsum("nki,nij->nkj", w, A).reshape(-1, 3)]))
    W = spread(S.T[k])
    r, y = np.hypot(W[:, 0], W[:, 2]), W[:, 1]
    edge = np.arange(-0.130, 0.040, 0.004)
    most = np.array([r[(y >= a - 0.002) & (y < a + 0.006)].max(initial=0) for a in edge])
    names = np.array(S.who)[~k]
    Q = spread(S.T[~k])
    names = np.concatenate([np.repeat(names, 3), np.repeat(names, 12)])
    r, y = np.hypot(Q[:, 0], Q[:, 2]), Q[:, 1]
    ok = (y > edge[0]) & (y < edge[-1]) & (r > 0.030) & (r < 0.5)
    gap = r[ok] - most[np.clip(((y[ok] - edge[0]) / 0.004).astype(int), 0, len(edge) - 1)]
    out = {}
    for n in set(names[ok]):
        out[n] = round(float(gap[names[ok] == n].min()), 3)
    return dict(sorted(out.items(), key=lambda q: q[1])[:4]), round(float(most.max()), 4)


def dash_view(S, ahead, up, pitch, fov, shape=16 / 9):
    """The share of the picture's rows that the car's inside fills, from its left edge to its right, how much of the picture that
    is, the nearest thing in it, along the middle of the view, and how near the wheel comes to the lens as it turns"""
    at = C.EYE + np.array([0, -ahead, up])
    a, t = math.radians(pitch), math.tan(math.radians(fov / 2))
    f, u, r = np.array([0, -math.cos(a), math.sin(a)]), np.array([0, math.sin(a), math.cos(a)]), np.array([-1.0, 0, 0])
    own, near = np.zeros((40, 33), bool), 9.0
    for i, v in enumerate(np.linspace(1, -1, 81)[1::2]):
        for j, h in enumerate(np.linspace(-1, 1, 33)):
            d = f + u * v * t + r * h * t * shape
            who, k, _glass = S.look(at, d)
            if who and who.startswith(CABIN + FRAMES + ("cowl", "backing")):
                own[i, j], near = True, min(near, k / float(np.linalg.norm(d)))
    wheel = np.array([w.startswith(("STEER", "ROT_", "REVLED_WHEEL")) for w in S.who])
    W, p = (S.V[S.T[wheel]].reshape(-1, 3) - C.PIVOT) @ C.WHEEL, (at - C.PIVOT) @ C.WHEEL
    turning = np.hypot(np.hypot(W[:, 0], W[:, 2]) - math.hypot(p[0], p[2]), W[:, 1] - p[1]).min()
    return [round(float(own[:, j].mean()), 2) for j in range(0, 33, 8)], round(float(own.mean()), 2), round(near, 3), round(float(turning), 3)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--glb", required=True)
    a = ap.parse_args(sys.argv[sys.argv.index("--") + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=a.glb)
    S = Scene()
    leaks, near = holes(S)
    print("lines of sight that leave the cabin past no window:", {str(k): (len(v), [q[1:] for q in v[:: max(1, len(v) // 6)]]) for k, v in leaks.items()} or "none")
    print(f"nearer to the eye than {NEAR} m:", {k: round(v, 3) for k, v in near.items() if v < NEAR} or "nothing", "; nearest", sorted((round(v, 3), k) for k, v in near.items())[:4])
    for n in ["dash_display", "STEER_screen", "MIRROR_0", "MIRROR_1"] + [f"REVLED_COWL_{i:02d}" for i in (0, 5, 10)] + [f"REVLED_WHEEL_{i}" for i in (0, 4, 8)]:
        r = reads(S, n)
        print("  seen of", n, "-" if r is None else f"{100 * r:.0f} %")
    O = outlook(S)
    print("degrees to the right: the cabin's top edge, degrees of bonnet and wing over it")
    for k in range(-24, 45, 4):
        print("  ", k, O[k][0], O[k][1], sorted(O[k][2]))
    for up, most in PILLAR.items():
        wide = pillar(S, up)
        print(f"the front leg and pillar at {up:+d} degrees, left and right (from, degrees wide):", wide, "ok" if max(w for _a, w in wide) <= most else f"MORE THAN {most}")
    print("room round the turning wheel, m, and its greatest radius:", sweep(S))
    for name, view in DASH_VIEWS.items():
        rows, share, near, turning = dash_view(S, *view)
        print(f"dash view {name} {view}: rows filled, left to right", rows, "of the picture", share, "; nearest in view", near, "ok" if near > 0.12 else "CUT", "; the turning wheel stays", turning, "m from the lens")
    n = sum(w.startswith(CABIN) for w in S.who)
    print("triangles in the cockpit:", n, "ok" if n <= 130_000 else "TOO MANY", "of", len(S.who))


if __name__ == "__main__":
    main()
