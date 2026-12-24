"""Shared tools of the RS 5 DTM's parts: a collector for geometry in the regulations' frame (field.py), and ways to lay
things on the body's skin. The primitive makers (g_box, g_rev, g_tube, ...) are the LC-GT3 cockpit's."""
from __future__ import annotations

import math
import os
import sys

import bmesh
import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [p for p in (HERE, os.path.join(HERE, "..", "lc_gt3_v2"), os.path.join(HERE, "..")) if p not in sys.path]

import field as F  # noqa: E402
import mesher as M  # noqa: E402
import lc_gt3_cockpit as CK  # noqa: E402

# Ride height of the reference plane z = 0 at the axles on the grid: the wheel hubs sit 300 mm above it at the front
# and 270 mm at the rear in the photographs, the tyres are 342.5 and 356 mm in radius
RIDE_F, RIDE_R = 0.0425, 0.0860
RAKE = (RIDE_R - RIDE_F) / F.WHEELBASE

XZ = np.array([[1.0, 0, 0], [0, 0, -1.0], [0, 1.0, 0]])      # a g_prism outline in (x, z), extruded towards -y
YZ = np.array([[0, 0, 1.0], [1.0, 0, 0], [0, 1.0, 0]])       # a g_prism outline in (y, z), extruded towards +x


def to_bl(P):
    """The regulations' frame (x rearward, y right, z up from the reference plane) to Blender's (x left, y rearward, z up
    from the road), with the car's rake"""
    P = np.asarray(P, dtype=float)
    return np.stack([-P[:, 1], P[:, 0] - F.WHEELBASE / 2, P[:, 2] + RIDE_F + P[:, 0] * RAKE], 1)


def dir_bl(N):
    N = np.asarray(N, dtype=float)
    out = np.stack([-N[:, 1], N[:, 0] - RAKE * N[:, 2], N[:, 2]], 1)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)


def outer_field(x, y, z):
    return F.body(x, y, z, cavities=False)


def skin(P, d, reach=0.35, back=0.35, fn=outer_field, step=0.004):
    """Where the rays from P (n, 3) along d first enter the body, starting `back` before P"""
    P = np.asarray(P, dtype=float).reshape(-1, 3)
    d = np.asarray(d, dtype=float) / np.linalg.norm(d)
    t = np.arange(-back, reach, step)
    Q = (P[:, None] + t[None, :, None] * d).reshape(-1, 3)
    f = F.at(fn, Q).reshape(len(P), len(t))
    hit = (f[:, 1:] < 0) & (f[:, :-1] >= 0)
    k = np.where(hit.any(1), hit.argmax(1), np.abs(f).argmin(1).clip(0, len(t) - 2))
    lo, hi = t[k], t[k + 1]
    for _ in range(14):
        m = 0.5 * (lo + hi)
        inside = F.at(fn, P + m[:, None] * d) < 0
        lo, hi = np.where(inside, lo, m), np.where(inside, m, hi)
    return P + lo[:, None] * d


def normals_at(P, fn=outer_field):
    g = F.gradient(fn, np.asarray(P, dtype=float))
    return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)


def seat(P, d, x_hint=(1, 0, 0), lift=0.0):
    """A 4x4 frame standing on the skin where the ray hits it: local +Z the outward normal, +X near the hint"""
    q = skin(P, d)
    n = normals_at(q)[0]
    return CK.frame(q[0] + n * lift, n, x_hint)


def lay(grid, d, lift=0.0):
    """A sheet on the skin: grid (nu, nv, 3) of points projected along d, lifted off (or sunk, < 0) along the normal"""
    grid = np.asarray(grid, dtype=float)
    q = skin(grid.reshape(-1, 3), d)
    q = q + normals_at(q) * lift
    return CK.g_grid(q.reshape(grid.shape))


def bead(path, d, width, height, lift=0.0, closed=False):
    """A flat band along a path on the skin, standing `height` proud"""
    q = skin(path, d)
    n = normals_at(q)
    if closed:
        q, n = np.vstack([q, q[:1]]), np.vstack([n, n[:1]])
    return CK.g_ribbon(q + n * (lift + height / 2), n, width, height)


def resample(P, n, closed=False):
    P = np.asarray(P, dtype=float)
    if closed:
        P = np.vstack([P, P[:1]])
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    t = np.linspace(0, s[-1], n + 1)[:-1] if closed else np.linspace(0, s[-1], n)
    return np.stack([np.interp(t, s, P[:, k]) for k in range(P.shape[1])], 1)


def recess(V, T, push):
    """Push a patch of the shell in: `push` maps its vertices to where they go. Returns the moved patch and the walls
    left round its border (not along the centre line, where the other half carries on)"""
    V2 = push(V)
    WV, WF = [], []
    for loop in M.border_loops(T):
        n = len(loop)
        for i in range(n):
            a, b = loop[i], loop[(i + 1) % n]
            if abs(V[a][1]) < 1e-6 and abs(V[b][1]) < 1e-6:
                continue
            k = len(WV)
            WV += [V[a], V[b], V2[b], V2[a]]
            WF.append((k, k + 1, k + 2, k + 3))
    return (V2, [tuple(t) for t in T]), (np.array(WV), WF)


def weld(geo, eps=1e-5):
    V, faces = geo
    key = np.round(np.asarray(V) / eps).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.ravel()
    out = []
    for f in faces:
        g = [int(inv[i]) for i in f]
        g = [v for i, v in enumerate(g) if v != g[i - 1]]
        if len(set(g)) >= 3:
            out.append(tuple(g))
    return np.asarray(V)[first], out


class Kit:
    """Geometry by material, in the regulations' frame. `side`: 0 as given (or symmetric in itself), 2 on both sides;
    `solid`: closed pieces, whose faces can be turned outwards; open sheets keep the winding they come with."""

    def __init__(self):
        self.buckets = {}
        self.loose = []

    def add(self, mat, geo, M4=None, side=2, angle=35, solid=True, name=None):
        V, faces = geo
        V = np.asarray(V, dtype=float)
        if M4 is not None:
            V = CK.tf(M4, V)
        sets = [(V, faces)]
        if side == 2:
            sets.append((V * [1, -1, 1], [f[::-1] for f in faces]))
        for k, (P, fs) in enumerate(sets):
            if name:
                self.loose.append((name + ("" if len(sets) == 1 else "RL"[k]), mat, P, fs, angle, solid))
                continue
            b = self.buckets.setdefault((mat, angle, solid), [[], [], 0])
            b[0].append(P)
            b[1] += [tuple(i + b[2] for i in f) for f in fs]
            b[2] += len(P)
        return V

    def _object(self, name, mat, V, faces, angle, solid, v1, pal):
        o = v1.mesh_from(name, to_bl(V), faces, pal[mat])
        if solid:
            bm = bmesh.new()
            bm.from_mesh(o.data)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(o.data)
            bm.free()
        v1.shade_smooth(o, angle)
        return o

    def objects(self, v1, pal, prefix):
        out = [self._object(f"{prefix}_{mat}_{angle}_{int(solid)}", mat, np.concatenate(Vs), Fs, angle, solid, v1, pal)
               for (mat, angle, solid), (Vs, Fs, _n) in self.buckets.items()]
        for name, mat, V, faces, angle, solid in self.loose:
            out.append(self._object(name, mat, V, faces, angle, solid, v1, pal))
        return out


def bmesh_out(o, triangulate=False):
    """Turn a closed mesh's faces outwards"""
    bm = bmesh.new()
    bm.from_mesh(o.data)
    if triangulate:
        bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(o.data)
    bm.free()


def shell_object(name, V, T, N, material, uv=None):
    """A mesh object from the shell's triangles with their exact normals; uv: (faces' corners, 3, 2)"""
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(V))
    me.vertices.foreach_set("co", to_bl(V).astype(np.float32).ravel())
    me.loops.add(len(T) * 3)
    me.loops.foreach_set("vertex_index", T.astype(np.int32).ravel())
    me.polygons.add(len(T))
    me.polygons.foreach_set("loop_start", np.arange(len(T), dtype=np.int32) * 3)
    if uv is not None:
        me.uv_layers.new(name="UVMap").data.foreach_set("uv", uv.astype(np.float32).ravel())
    me.update(calc_edges=True)
    me.polygons.foreach_set("use_smooth", np.ones(len(T), bool))
    me.normals_split_custom_set_from_vertices(dir_bl(N).astype(np.float32).tolist())
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    me.materials.append(material)
    return o
