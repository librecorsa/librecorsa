"""
A quick look at a livery without Blender: the built model drawn from a few sides with a plain light, the livery painted straight onto what each
side shows. Good enough to place marks and to judge shapes; the studio (studio.py --livery) is for colour and shine.

  uv run --with skia-python ... python scripts/cars/build_lc_gt3_liveries.py --glb car.glb --out DIR --preview front34,side,top --only handover
"""
import hashlib
import json
import math
import os
import struct
import tempfile

import numpy as np

from paint_canvas import OBJECTS, TYPES, WIDTHS, Canvas, srgb, unit
from paint_map import PIECES
from paint_raster import shares, triangles

GAME = 91.5                        # the game's camera: 60 degrees high at 16:9
# name: (eye, target, width of the view in degrees; 0: drawn to scale, and then the width in metres)
VIEWS = {"side": ((9, 0.0, 0.62), (0, 0.0, 0.62), 0, 4.9), "sideright": ((-9, 0.0, 0.62), (0, 0.0, 0.62), 0, 4.9), "top": ((0, 0.0, 9), (0, 0.0, 0), 0, 4.9), "front": ((0, -9, 0.62), (0, 0, 0.62), 0, 2.4),
         "rear": ((0, 9, 0.62), (0, 0, 0.62), 0, 2.4), "front34": ((3.05, -5.05, 1.05), (0.02, -0.35, 0.54), 40, 0), "rear34": ((3.25, 5.15, 1.45), (0.02, 0.35, 0.56), 40, 0),
         "front34high": ((2.7, -4.6, 2.5), (0.0, -0.3, 0.5), 42, 0), "door": ((9, 0.08, 0.62), (0, 0.08, 0.62), 0, 1.5), "nose": ((1.0, -4.2, 1.1), (0.1, -1.9, 0.5), 38, 0),
         "wingside": ((9, -0.95, 0.62), (0, -0.95, 0.62), 0, 1.3), "quarterside": ((9, 1.55, 0.72), (0, 1.55, 0.72), 0, 1.3), "deck": ((0.9, 4.0, 2.2), (0.0, 1.6, 0.9), 34, 0),
         "roof": ((0, 0.5, 9), (0, 0.5, 0), 0, 1.6), "bonnet": ((0, -1.4, 9), (0, -1.4, 0), 0, 1.9),
         # as the game shows the car from behind: from 6 m at a follower's height, and the chase camera
         "rear6": ((-1.0, 5.8, 0.90), (0.0, 1.3, 0.55), GAME, 0), "chase": ((0.0, 4.50, 1.93), (0.0, 3.503, 1.853), GAME, 0),
         "tail": ((0, 9, 0.70), (0, 0, 0.70), 0, 2.1), "wingunder": ((0.0, 5.2, 0.05), (0.0, 2.18, 1.10), 40, 0), "wingtop": ((0.0, 3.2, 3.9), (0.0, 2.18, 1.13), 42, 0)}
SHAPES = {"side": 0.30, "sideright": 0.30, "top": 0.46, "door": 0.5, "roof": 0.95, "bonnet": 1.0, "rear6": 9 / 16, "chase": 9 / 16, "tail": 0.40, "wingtop": 0.30}
TONES = {"glass": (0.035, 0.04, 0.045), "tyre": (0.02, 0.02, 0.02), "rim": (0.10, 0.10, 0.11), "lens": (0.5, 0.52, 0.55), "headlight": (0.6, 0.62, 0.65), "taillight": (0.35, 0.01, 0.01), "carbon": (0.03, 0.031, 0.034)}


def everything(path):
    """All triangles of a model in the car's coordinates, with their normals, material and object"""
    with open(path, "rb") as f:
        b = f.read()
    n = struct.unpack("<I", b[12:16])[0]
    g, data = json.loads(b[20:20 + n]), memoryview(b)[28 + n:]

    def read(i):
        a = g["accessors"][i]
        v = g["bufferViews"][a["bufferView"]]
        k = WIDTHS[a["type"]]
        return np.frombuffer(data, TYPES[a["componentType"]], a["count"] * k, v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, k)
    V, N, T, M, names, k = [], [], [], [], [], 0
    parent = {c: i for i, node in enumerate(g["nodes"]) for c in node.get("children", [])}
    for i, node in enumerate(g["nodes"]):
        if "mesh" not in node:
            continue
        move, j, spin = np.zeros(3), i, []
        while j is not None:
            t = g["nodes"][j]
            spin.append(t.get("rotation", (0, 0, 0, 1)))
            move = turned(move, spin[-1]) + np.array(t.get("translation", (0, 0, 0)))
            j = parent.get(j)
        for p in g["meshes"][node["mesh"]]["primitives"]:
            v, m = np.array(read(p["attributes"]["POSITION"])), np.array(read(p["attributes"]["NORMAL"]))
            for q in spin:
                v, m = turned(v, q), turned(m, q)
            t = read(p["indices"]).reshape(-1, 3).astype(int)
            V.append(v + move)
            N.append(m)
            T.append(t + k)
            M += [(g["materials"][p["material"]]["name"], node["name"])] * len(t)
            k += len(v)
    turn = lambda a: np.concatenate(a)[:, [0, 2, 1]] * [1, -1, 1]
    names = sorted(set(M))
    return turn(V), turn(N), np.concatenate(T), np.array([names.index(m) for m in M], np.int32), names


def turned(v, q):
    u, w = np.array(q[:3]), q[3]
    return v + 2 * np.cross(u, np.cross(u, v) + w * v)


def seen(path, view, width):
    """What one view shows, pixel by pixel: where on the car, which way it faces, and what it is. Kept in the temporary folder, so the next look is quick"""
    key = hashlib.sha1(f"2{path}{os.path.getmtime(path)}{view}{VIEWS[view]}{width}".encode()).hexdigest()[:16]
    kept = os.path.join(tempfile.gettempdir(), f"lc-gt3-{key}.npz")
    if os.path.exists(kept):
        z = np.load(kept, allow_pickle=False)
        return z["P"], z["N"], z["what"], [tuple(k.split("|")) for k in z["names"]], z["shape"]
    eye, target, wide, metres = VIEWS[view]
    eye, target = np.array(eye, float), np.array(target, float)
    V, N, T, what, names = everything(path)
    ahead = unit(target - eye)
    up = np.array([-1.0, 0, 0]) if abs(ahead[2]) > 0.99 else np.array([0, 0, 1.0])
    right = unit(np.cross(ahead, up))
    up = np.cross(right, ahead)
    d = V - eye
    far = d @ ahead
    k = width / (2 * math.tan(math.radians(wide / 2))) / far if wide else np.full(len(V), width / metres)
    height = round(width * SHAPES.get(view, 0.5 if wide else 0.62))
    q = np.stack([width / 2 + d @ right * k, height / 2 - d @ up * k], 1)
    a, b, c = (V[T[:, i]] for i in range(3))
    n = np.cross(b - a, c - a)
    toward = ((eye - a) if wide else -ahead[None]) * n
    keep = toward.sum(1) > 0
    keep &= (q[T].max(1) > 0).all(1) & (q[T].min(1) < [width, height]).all(1)
    T, what = T[keep], what[keep]
    order = np.argsort(far[T].min(1))                               # (the nearest first: most of what's behind is then left out at once)
    T, what = T[order], what[order]
    hit = triangles(q, T, (height, width), far=far)
    share, t = shares(q, T, hit)
    mix = lambda A: (A[t] * share[..., None]).sum(1).astype(np.float32)
    P, N = mix(V), unit(mix(N))
    w = np.full((height, width), -1, np.int32)
    w[hit >= 0] = what[hit[hit >= 0]]
    np.savez(kept, P=P, N=N, what=w, names=np.array(["|".join(k) for k in names]), shape=(height, width))
    return P, N, w, names, (height, width)


class Look(Canvas):
    """A canvas whose texels are the pixels of a view that show paint"""

    def __init__(self, path, view, width=1500):
        self.PX, self.NX, self.what, self.names, self.shape = seen(path, view, width)
        inside = self.what[self.what >= 0]
        paint = np.array([m.startswith("body_paint") for m, _o in self.names])
        self.mine = paint[inside]
        self.P, self.N = self.PX[self.mine], self.NX[self.mine]
        order = list(PIECES)
        objects = np.array([OBJECTS.get(o.split(".")[0], "") for _m, o in self.names])[inside[self.mine]]
        left = np.where(self.P[:, 0] > 0, "_left", "_right")
        self.piece = np.array([order.index(k) if k in order else order.index(k + s) if k + s in order else -1 for k, s in zip(objects, left)], np.int8)
        n = len(self.P)
        self.at, self.size = np.arange(n), 4096
        self.colour, self.coat, self.rough, self.metal = np.zeros((n, 3), np.float32), np.ones(n, np.float32), np.full(n, 0.3, np.float32), np.zeros(n, np.float32)
        self.x, self.y, self.z = self.P.T
        self.drawn = set()

    def show(self):
        """The view as a picture (rows, columns, 3), 0..255"""
        self.finished()
        inside = self.what[self.what >= 0]
        base = np.array([next((v for k, v in TONES.items() if k in m), (0.045, 0.046, 0.05)) for m, _o in self.names], np.float32)[inside]
        base[self.mine] = self.colour
        light = unit(np.array([0.45, -0.45, 0.8]))
        lit = 0.50 + 0.22 * self.NX[:, 2] + 0.55 * np.clip(self.NX @ light, 0, 1)
        out = np.full((*self.shape, 3), 0.30, np.float32)
        out[self.what >= 0] = base * lit[:, None]
        return (np.clip(srgb(out), 0, 1) * 255 + 0.5).astype(np.uint8)
