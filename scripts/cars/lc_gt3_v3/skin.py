"""
Panels cut from the body's form (form.py), and the plates and tubes everything else is made of.

A panel is a region of the surface bounded by shut lines. Its points are found on the form itself and carry the form's
own normals, so two panels either side of a gap reflect as one surface and nothing pinches at a cut. Its edge is a real
one: held back by half the gap, rolled over a small radius, then turned in as a flange.

Everything collects in a Part (points, normals, triangles, material names) and becomes a Blender object at the end.
"""
import math

import numpy as np

import form as F
from smooth import unit, inside, loop_distance, round_corners, area2


# ---------------------------------------------------------------------------------------------------------------------
# Mesh collection
# ---------------------------------------------------------------------------------------------------------------------
SHEETS = ("interior_details", "interior_print", "steer_print", "exterior_details", "bay_details")
WOVEN, REPEAT = "carbon_fibre", 0.032        # the outside's carbon, and the metres that one repeat of its cloth covers


class Part:
    def __init__(self, name):
        self.name = name
        self.V, self.N, self.T, self.M = [], [], [], []
        self.U = {}            # texture coordinates, for the pieces that have them: {which piece: (n, 2)}
        self.flat = {}         # a painted piece's own flat shape in metres, where it needn't be worked out (paint_map.py)
        self.n = 0
        self.shade = None       # how much light each point gets, 0 to 1 (sight.py)

    def add(self, V, N, T, material, uv=None):
        V, N, T = np.asarray(V, float), np.asarray(N, float), np.asarray(T, int).reshape(-1, 3)
        if len(T) == 0:
            return self
        assert np.isfinite(V).all(), self.name
        if uv is not None:
            self.U[len(self.V)] = np.asarray(uv, float)
        self.V.append(V)
        self.N.append(unit(N))
        self.T.append(T + self.n)
        self.M += [material] * len(T)
        self.n += len(V)
        return self

    def merge(self, other):
        k = len(self.V)
        self.U.update({k + i: u for i, u in other.U.items()})
        self.V += other.V
        self.N += other.N
        self.T += [t + self.n for t in other.T]
        self.M += other.M
        self.n += other.n
        return self

    def joined(self, flat):
        """All its pieces as one, with one flat shape for all their points; they have to be of one material"""
        out = Part(self.name)
        V, N, T = self.arrays()
        out.add(V, N, T, self.M[0])
        out.flat[0] = flat
        return out

    def pieces(self):
        """The material of each piece"""
        ends = np.cumsum([0] + [len(t) for t in self.T])
        return [self.M[a] if a < len(self.M) else None for a in ends[:-1]]

    def arrays(self):
        return np.concatenate(self.V), np.concatenate(self.N), np.concatenate(self.T)

    def uvs(self):
        """Every point's texture coordinates; zero where a piece has none"""
        return np.concatenate([self.U.get(i, np.zeros((len(v), 2))) for i, v in enumerate(self.V)])

    def moved(self, M, origin=(0.0, 0.0, 0.0)):
        """This part turned by the 3 x 3 matrix M and moved"""
        M = np.asarray(M, float)
        self.V, self.N = [v @ M.T + origin for v in self.V], [n @ M.T for n in self.N]
        return self

    def mirrored(self, name=None):
        out = Part(name or self.name)
        f = np.array([-1.0, 1.0, 1.0])
        out.V, out.N, out.T, out.M, out.n = [v * f for v in self.V], [n * f for n in self.N], [t[:, ::-1] for t in self.T], list(self.M), self.n
        # a repeating picture runs the other way, so that lettering still reads the right way round; a sheet of small
        # pictures can't be turned over like that
        for i, m in enumerate(self.pieces() if self.U else ()):
            if i in self.U:
                out.U[i] = self.U[i] if m in SHEETS else self.U[i] * [-1, 1]
        return out

    def both(self):
        """This part and its mirror image"""
        m = self.mirrored()
        return self.merge(m)

    def tris(self):
        return sum(len(t) for t in self.T)

    def welded(self, eps=2e-5):
        """Points that share place, normal and texture coordinates become one"""
        V, N, T = self.arrays()
        U = self.uvs()
        key = np.concatenate([np.round(V / eps), np.round(N * 300), np.round(U * 1e5)], axis=1).astype(np.int64)
        _u, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
        T = inv.reshape(-1)[T]
        ok = (T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 2] != T[:, 0])
        A, B, C = (V[first][T[:, i]] for i in range(3))
        ok &= np.linalg.norm(np.cross(B - A, C - A), axis=1) > 1e-12
        return V[first], N[first], T[ok], [m for m, k in zip(self.M, ok) if k], U[first], None if self.shade is None else self.shade[first]

    def emit(self, mats, origin=(0, 0, 0)):
        """A Blender object with these normals; `mats` maps the material names used here to Blender materials"""
        import bpy
        V, N, T, M, U, shade = self.welded()
        V = V - np.asarray(origin, float)
        me = bpy.data.meshes.new(self.name)
        me.vertices.add(len(V))
        me.vertices.foreach_set("co", V.astype(np.float32).ravel())
        me.loops.add(3 * len(T))
        me.loops.foreach_set("vertex_index", T.astype(np.int32).ravel())
        me.polygons.add(len(T))
        me.polygons.foreach_set("loop_start", np.arange(0, 3 * len(T), 3, dtype=np.int32))
        names = sorted(set(M))
        for n in names:
            me.materials.append(mats[n])
        idx = {n: i for i, n in enumerate(names)}
        me.polygons.foreach_set("material_index", np.array([idx[m] for m in M], np.int32))
        me.update(calc_edges=True)
        me.polygons.foreach_set("use_smooth", np.ones(len(T), bool))
        if self.U or "grille_mesh_sheet" in idx:
            uv = U[T.ravel()]
            if "grille_mesh_sheet" in idx:          # the honeycomb's texture is laid on from the front, or from the side where it faces that way
                from palette import CELL
                k = np.repeat([m == "grille_mesh_sheet" for m in M], 3)
                at, side = V[T.ravel()[k]], np.repeat(np.abs(N[T][k[::3]][:, :, 0]).mean(1) > 0.75, 3)
                uv[k] = np.stack([np.where(side, at[:, 1], at[:, 0]) / CELL, at[:, 2] / (CELL * math.sqrt(3))], 1)
            me.uv_layers.new(name="UVMap").data.foreach_set("uv", uv.astype(np.float32).ravel())
        me.normals_split_custom_set_from_vertices([tuple(n) for n in N])
        if shade is not None:
            c = me.color_attributes.new("shade", "FLOAT_COLOR", "POINT")
            c.data.foreach_set("color", np.stack([shade, shade, shade, np.ones(len(V))], 1).astype(np.float32).ravel())
            me.color_attributes.active_color = c
        o = bpy.data.objects.new(self.name, me)
        o.location = origin
        bpy.context.scene.collection.objects.link(o)
        return o


# ---------------------------------------------------------------------------------------------------------------------
# Filling a flat region with triangles
# ---------------------------------------------------------------------------------------------------------------------
def fill(loops, pts, scale=(1.0, 1.0), runs=()):
    """Triangles over the region the loops bound (a loop inside a loop is a hole), through the loose points `pts`; `runs`
    are rows of points whose steps have to be edges of the triangles.
    Returns (Q, T, back): the points used, the triangles, and for each loop the indices of its points in Q"""
    from mathutils import Vector
    from mathutils.geometry import delaunay_2d_cdt
    sc = np.asarray(scale, float)
    allp, edges, k = [], [], 0
    for L in loops:
        n = len(L)
        allp.append(np.asarray(L, float))
        edges += [(k + i, k + (i + 1) % n) for i in range(n)]
        k += n
    if len(pts):
        allp.append(np.asarray(pts, float))
        k += len(pts)
    for L in runs:
        allp.append(L)
        edges += [(k + i, k + i + 1) for i in range(len(L) - 1)]
        k += len(L)
    A = np.concatenate(allp)
    B = A * sc
    vo, _e, fo, vorig, _eo, _fo = delaunay_2d_cdt([Vector((float(a), float(b))) for a, b in B], edges, [], 0, 1e-9)
    Q = np.array([(v[0], v[1]) for v in vo]) / sc
    where = np.full(len(A), -1, int)
    for i, src in enumerate(vorig):
        for j in src:
            where[j] = i
            Q[i] = A[j]
    T = np.array([f for f in fo if len(f) == 3], int).reshape(-1, 3)
    C = Q[T].mean(1)
    T = T[inside(C, loops)]
    a = np.cross(Q[T[:, 1]] - Q[T[:, 0]], Q[T[:, 2]] - Q[T[:, 0]])
    T[a < 0] = T[a < 0][:, ::-1]
    T = T[np.abs(a) > 1e-13]
    back, k = [], 0
    for L in loops:
        back.append(where[k:k + len(L)])
        k += len(L)
    return Q, T, back


def lattice(land, normal, loops, h=0.045, angle=7.0, smallest=0.0032, clear=0.35, even=None):
    """Loose points for a region: a grid of cells h wide, each halved (along the way it bends) until the surface turns
    less than `angle` degrees across it. `even`: and until halfway between its corners the surface faces, to that many degrees, where
    shading that runs evenly from corner to corner says it does; a highlight's edge then has no kinks"""
    P = np.concatenate(loops)
    lo, hi = P.min(0), P.max(0)
    nx, ny = max(1, int(np.ceil((hi[0] - lo[0]) / h))), max(1, int(np.ceil((hi[1] - lo[1]) / h)))
    xs, ys = np.linspace(lo[0], hi[0], nx + 1), np.linspace(lo[1], hi[1], ny + 1)
    cells = np.array([(xs[i], ys[j], xs[i + 1], ys[j + 1]) for i in range(nx) for j in range(ny)])
    cache = {}

    def normals(Q):
        key = [tuple(k) for k in np.round(Q / 1e-7).astype(np.int64)]
        new = [i for i, k in enumerate(key) if k not in cache]
        if new:
            seen, uniq = set(), []
            for i in new:
                if key[i] not in seen:
                    seen.add(key[i])
                    uniq.append(i)
            N = normal(land(Q[uniq]))
            for i, n in zip(uniq, N):
                cache[key[i]] = n
        return np.array([cache[k] for k in key])

    out = []
    cos = math.cos(math.radians(angle))
    # only cells that touch the region
    def touching(c):
        mid = 0.5 * (c[:, :2] + c[:, 2:])
        rad = 0.5 * np.linalg.norm(c[:, 2:] - c[:, :2], axis=1)
        return inside(mid, loops) | (loop_distance(mid, loops) < rad)
    cells = cells[touching(cells)]
    for _ in range(9):
        if len(cells) == 0:
            break
        a, b, c, d = cells.T
        n00, n10, n01, n11 = (normals(np.stack(q, 1)) for q in ((a, b), (c, b), (a, d), (c, d)))
        nm = normals(np.stack([(a + c) / 2, (b + d) / 2], 1))
        du = np.minimum((n00 * n10).sum(1), (n01 * n11).sum(1))
        dv = np.minimum((n00 * n01).sum(1), (n10 * n11).sum(1))
        mid = np.minimum((nm * n00).sum(1), (nm * n11).sum(1))
        w, hh = c - a, d - b
        su = (du < cos) & (w > 2 * smallest)
        sv = (dv < cos) & (hh > 2 * smallest)
        if even:
            tell = math.cos(math.radians(even))
            for one, two, x, y, sel, wide in (((n00, n10, (a + c) / 2, b, su, w), (n01, n11, (a + c) / 2, d, su, w), (n00, n01, a, (b + d) / 2, sv, hh), (n10, n11, c, (b + d) / 2, sv, hh))):
                off = ((unit(one + two) * normals(np.stack([x, y], 1))).sum(1) < tell) & (wide > 0.007)
                sel |= off
        both = (mid < cos) & ~su & ~sv & (np.maximum(w, hh) > 2 * smallest)
        su |= both & (w >= hh)
        sv |= both & (hh > w)
        done = ~(su | sv)
        out.append(cells[done])
        nxt = []
        for sel, fu, fv in ((su & sv, 1, 1), (su & ~sv, 1, 0), (~su & sv, 0, 1)):
            q = cells[sel]
            if len(q) == 0:
                continue
            a, b, c, d = q.T
            mx, my = (a + c) / 2, (b + d) / 2
            if fu and fv:
                nxt += [np.stack(t, 1) for t in ((a, b, mx, my), (mx, b, c, my), (a, my, mx, d), (mx, my, c, d))]
            elif fu:
                nxt += [np.stack(t, 1) for t in ((a, b, mx, d), (mx, b, c, d))]
            else:
                nxt += [np.stack(t, 1) for t in ((a, b, c, my), (a, my, c, d))]
        cells = np.concatenate(nxt) if nxt else np.empty((0, 4))
        if len(cells):
            cells = cells[touching(cells)]
    out.append(cells)
    C = np.concatenate([c for c in out if len(c)])
    pts = np.concatenate([C[:, [0, 1]], C[:, [2, 1]], C[:, [0, 3]], C[:, [2, 3]]])
    size = np.tile(np.minimum(C[:, 2] - C[:, 0], C[:, 3] - C[:, 1]), 4)
    key = np.round(pts / 1e-6).astype(np.int64)
    order = np.lexsort((size, key[:, 1], key[:, 0]))
    pts, size, key = pts[order], size[order], key[order]
    first = np.r_[True, (np.diff(key, axis=0) != 0).any(1)]
    pts, size = pts[first], size[first]
    ok = inside(pts, loops)
    ok[ok] = loop_distance(pts[ok], loops) > clear * size[ok]
    return pts[ok]


def cut(V, N, T, d):
    """A sheet of triangles cut in two along d = 0 (a number for each point), its shape unchanged: (V, N, T) of the part above it and of the part below"""
    V, N, T, d = list(V), list(N), np.asarray(T), list(d)
    made, sides = {}, ([], [])

    def point(a, b):
        k = (min(a, b), max(a, b))
        if k not in made:
            t = d[a] / (d[a] - d[b])
            V.append(V[a] + (V[b] - V[a]) * t)
            N.append(unit(N[a] + (N[b] - N[a]) * t))
            d.append(0.0)
            made[k] = len(V) - 1
        return made[k]
    for tri in T.tolist():
        for side, sign in enumerate((1, -1)):
            out = []
            for a, b in zip(tri, tri[1:] + tri[:1]):
                if d[a] * sign >= 0:
                    out.append(a)
                if d[a] * d[b] < 0:
                    out.append(point(a, b))
            if len(out) > 2 and any(d[k] * sign > 0 for k in out):
                sides[side].extend([out[0], out[i], out[i + 1]] for i in range(1, len(out) - 1))
    V, N = np.array(V), np.array(N)
    result = []
    for t in sides:
        used, t = np.unique(np.array(t), return_inverse=True)
        result.append((V[used], N[used], t.reshape(-1, 3)))
    return result


# ---------------------------------------------------------------------------------------------------------------------
# Panels
# ---------------------------------------------------------------------------------------------------------------------
def ring_faces(a, b, n, flip=False):
    """Two rings of n points, starting at indices a and b, joined all the way round"""
    i = np.arange(n)
    j = (i + 1) % n
    T = np.concatenate([np.stack([a + i, a + j, b + j], 1), np.stack([a + i, b + j, b + i], 1)])
    return T[:, ::-1] if flip else T


def densify(L, h):
    """A closed loop with no edge longer than h"""
    out = []
    for i in range(len(L)):
        a, b = L[i], L[(i + 1) % len(L)]
        m = max(1, int(math.ceil(np.linalg.norm(b - a) / h)))
        out += [a + (b - a) * t for t in np.arange(m) / m]
    return np.array(out)


def thin(L, h_min, angle=4.0):
    """A closed loop without points that sit closer than h_min on a nearly straight run"""
    keep = [0]
    for i in range(1, len(L)):
        a, b, c = L[keep[-1]], L[i], L[(i + 1) % len(L)]
        u, v = b - a, c - b
        lu, lv = np.linalg.norm(u), np.linalg.norm(v)
        if lu < 1e-7:
            continue
        turn = math.degrees(abs(math.atan2(u[0] * v[1] - u[1] * v[0], u @ v))) if lv > 1e-9 else 0
        if lu >= h_min or turn > angle:
            keep.append(i)
    return L[keep]


def ease(q, P, n, off=0.00008, angle=5.0, bend=9.0, longest=0.060):
    """A closed loop without the points it can do without: those left are never further apart than `longest`, the edge P stays within `off`
    of where it was, and neither the surface (its normals n) nor the edge turns by more than `angle` and `bend` degrees from one to the next"""
    m = len(q)
    if m < 12:
        return q
    way = unit(np.roll(P, -1, 0) - P)
    start = int(np.argmin((way * np.roll(way, 1, 0)).sum(1)))          # from the sharpest corner
    q, P, n, way = (np.roll(a, -start, 0) for a in (q, P, n, way))
    face, turn = math.cos(math.radians(angle)), math.cos(math.radians(bend))
    keep, i = [0], 0
    while i < m - 1:
        j = i + 1
        while j + 1 <= m:
            k = (j + 1) % m
            c = P[k] - P[i]
            size = np.linalg.norm(c)
            if size > longest or size < 1e-6 or n[i] @ n[k] < face or way[i] @ way[j] < turn:
                break
            between = P[i + 1:j + 1] - P[i]
            if np.linalg.norm(between - np.outer(between @ c, c) / size ** 2, axis=1).max() > off:
                break
            j += 1
        i = j
        if i < m:
            keep.append(i)
    return q[keep]


def over_crests(q, normal, angle=9.0, shortest=0.0012):
    """A closed flat loop with points added halfway wherever the surface turns by more than `angle` degrees from one to the next"""
    for _ in range(3):
        n, after = normal(q), np.roll(q, -1, 0)
        split = ((n * np.roll(n, -1, 0)).sum(1) < math.cos(math.radians(angle))) & (np.linalg.norm(after - q, axis=1) > 2 * shortest)
        if not split.any():
            break
        q = np.concatenate([np.stack([a, b])[:1 + k] for a, b, k in zip(q, 0.5 * (q + after), split)])
    return q


def layers(rows):
    """The cloth's coordinates on a cut edge, a list of rows of points side by side: drawn out along the edge and close across it, so that the
    laminate's layers show as fine lines"""
    along = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(rows[0], axis=0), axis=1))]
    across = np.r_[0.0, np.cumsum([np.linalg.norm(b - a, axis=1).mean() for a, b in zip(rows[:-1], rows[1:])])]
    return np.concatenate([np.stack([along * 0.04, np.full(len(along), k * 5.0)], 1) for k in across]) / REPEAT


def crest(P, n):
    """How far below each point of a closed edge the normals of its neighbours meet: the radius it bends over by, endless where it is flat or
    hollow"""
    step, turn = np.roll(P, -1, 0) - P, np.roll(n, -1, 0) - n
    bend = (step * turn).sum(1) / np.maximum((step * step).sum(1), 1e-12)
    for _ in range(2):
        bend = np.maximum(bend, np.maximum(0.8 * np.roll(bend, 1), 0.8 * np.roll(bend, -1)))
    bend = np.maximum(bend, np.roll(bend, 1))
    return 1 / np.maximum(bend, 1e-3)


def panel(part, form, fam, loops, material, gap=0.004, r=0.0022, flange=0.012, h=0.045, angle=7.0, edge_h=0.030,
          corner=0.006, edge_material=None, sink=0.0, roll=2, edges=None, guides=(), even=None):
    """A panel of `form` bounded by `loops`: 3D polylines on the surface, the first the outline, the rest holes. Each is
    held back by gap/2 and rolled over r into a flange. `edges` gives (gap, r, flange) per loop where they differ;
    `corner` rounds the loops' corners (a number, or a function of the place). `sink` drops the whole panel below the surface (glass). `guides`: (rows, mask) pairs, rows of points that follow a
    feature of the form, and the region they look after by themselves. Returns the finished rims (3D, normals) per loop"""
    Q = []
    for i, L in enumerate(loops):
        L = np.asarray(L, float)
        q = fam.flat(L) if L.shape[1] == 3 else L
        q = round_corners(q, corner)
        q = over_crests(thin(densify(q, edge_h), 0.004), lambda k: form.normal(F.land(form, fam, k)))
        if not len(guides) and (edges[i] if edges else (gap, r, flange))[1] > 0:        # (where another panel carries on, both keep the same points)
            P = F.land(form, fam, q)
            q = ease(q, P, form.normal(P))
        want = 1 if i == 0 else -1
        if area2(q) * want < 0:
            q = q[::-1]
        Q.append(q)

    land = lambda q: F.land(form, fam, q)
    held, mitre = [], []
    e = 1e-4
    for i, q in enumerate(Q):
        g, rr, _f = edges[i] if edges else (gap, r, flange)
        P = land(q)
        Pu, Pv = (land(q + d) - land(q - d) for d in (np.array([e, 0]), np.array([0, e])))
        Pu, Pv = Pu / (2 * e), Pv / (2 * e)
        n = form.normal(P)
        t = np.roll(P, -1, 0) - np.roll(P, 1, 0)
        long = np.ones((len(P), 1))
        if callable(corner):             # corners may be sharp: their edges stay as wide as their neighbours' right into the corner
            a, b = unit(np.roll(P, -1, 0) - P), unit(P - np.roll(P, 1, 0))
            sharp = (a * b).sum(1) < 0.94
            t[sharp], long[sharp, 0] = (a + b)[sharp], np.minimum(1 / np.sqrt(0.5 + 0.5 * (a * b).sum(1)), 1.8)[sharp]
        mitre.append(long)
        t = unit(t - (t * n).sum(1, keepdims=True) * n)
        face = np.sign((np.cross(Pu, Pv) * n).sum(1, keepdims=True))      # which way (u, v) sits on the surface
        o = np.cross(t, n) * face                                          # outwards, off the panel, in the surface
        want = -o * (g / 2 + rr) * long
        a11, a12, a22 = (Pu * Pu).sum(1), (Pu * Pv).sum(1), (Pv * Pv).sum(1)
        b1, b2 = (Pu * want).sum(1), (Pv * want).sum(1)
        det = np.maximum(a11 * a22 - a12 * a12, 1e-12)
        dq = np.stack([(a22 * b1 - a12 * b2) / det, (a11 * b2 - a12 * b1) / det], 1)
        lim = np.linalg.norm(dq, axis=1, keepdims=True)
        dq *= np.minimum(1.0, 4 * abs(g / 2 + rr) / np.maximum(lim, 1e-12))
        held.append(q + dq)
    pts = lattice(land, form.normal, held, h=h, angle=angle, even=even)
    if len(guides):
        P = land(pts)
        for _rows, mask in guides:
            keep = ~mask(P)
            pts, P = pts[keep], P[keep]
    runs = []
    for rows, _mask in guides:
        for row in rows:
            q = fam.flat(row)
            ok = inside(q, held)
            ok[ok] = loop_distance(q[ok], held) > 0.0035
            ok[1:] &= np.linalg.norm(np.diff(row, axis=0), axis=1) > 1e-5
            cut = np.nonzero(~ok | np.r_[False, np.linalg.norm(np.diff(row, axis=0), axis=1) > 0.08])[0]
            runs += [k[1:] if not ok[k[0]] else k for k in (r for r in np.split(np.arange(len(q)), cut) if len(r))]
            runs = [q[k] if k.dtype.kind == "i" else k for k in runs if len(k)]
    P2, T, back = fill(held, pts, runs=runs)
    V = land(P2)
    N = form.normal(V)
    # the family may turn the surface over (its (u, v) left-handed seen from outside): point the triangles out
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    if (fn * N[T].mean(1)).sum() < 0:
        T = T[:, ::-1]
    V = V - N * sink
    part.add(V, N, T, material, uv=P2 / REPEAT if material == WOVEN else None)
    rims = []
    for i, idx in enumerate(back):
        g, rr, fl = edges[i] if edges else (gap, r, flange)
        p, n = V[idx], N[idx]
        if rr == 0 and fl == 0:          # another panel carries on from here
            rims.append((p, None, n))
            continue
        t = np.roll(p, -1, 0) - np.roll(p, 1, 0)
        long = mitre[i]
        sharp = long[:, 0] > 1
        t[sharp] = (unit(np.roll(p, -1, 0) - p) + unit(p - np.roll(p, 1, 0)))[sharp]
        t = unit(t - (t * n).sum(1, keepdims=True) * n)
        o = np.cross(t, n)
        # outwards means away from the filled side
        q = held[i]
        c = unit(np.roll(p, -1, 0) - p)
        sgn = np.sign((np.cross(c, n) * o).sum())
        o = o * sgn
        # test against the triangle side: the panel lies on -o
        tri_c = V[T].mean(1)
        j = np.argmin(np.linalg.norm(tri_c - p[0], axis=1))
        votes = 0
        for m in range(0, len(p), max(1, len(p) // 12)):
            j = np.argmin(np.linalg.norm(tri_c - p[m], axis=1))
            votes += np.sign((tri_c[j] - p[m]) @ o[m])
        if votes > 0:
            o = -o
        m = len(p)
        rows, nors = [p], [n]
        if rr > 0:
            for a in np.linspace(0, math.pi / 2, roll + 1)[1:]:
                rows.append(p + o * long * rr * math.sin(a) - n * rr * (1 - math.cos(a)))
                nors.append(n * math.cos(a) + o * math.sin(a))
        else:
            rows.append(p.copy())
            nors.append(o)
            rows[0], nors[0] = p, o
        if fl > 0:                       # (where the edge runs over a crest the flange stops short of where its sides would cross)
            rows.append(rows[-1] - n * np.minimum(fl, 0.62 * crest(rows[-1], n))[:, None])
            nors.append(o)
        VV, NN = np.concatenate(rows), np.concatenate(nors)
        TT = np.concatenate([ring_faces(k * m, (k + 1) * m, m) for k in range(len(rows) - 1)])
        a, b, c_ = (VV[TT[:, k]] for k in range(3))
        if (np.cross(b - a, c_ - a) * NN[TT].mean(1)).sum() < 0:
            TT = TT[:, ::-1]
        part.add(VV, NN, TT, edge_material or material, uv=layers(rows) if (edge_material or material) == WOVEN else None)
        rims.append((rows[-1], o, n))
    return rims


# ---------------------------------------------------------------------------------------------------------------------
# Walls, tubes and plates
# ---------------------------------------------------------------------------------------------------------------------
def grid_normals(G, closed_u=False, closed_v=False):
    """Normals of a grid of points G[i, j] by central differences"""
    def diff(A, ax, closed):
        if closed:
            return np.roll(A, -1, ax) - np.roll(A, 1, ax)
        return np.gradient(A, axis=ax)
    return unit(np.cross(diff(G, 0, closed_u), diff(G, 1, closed_v)))


def grid(part, G, material, closed_u=False, closed_v=False, out=None, N=None, flip=False):
    """A smooth sheet through a grid of points. `out`: a point, vector field or None: which way it faces"""
    G = np.asarray(G, float)
    n, m = G.shape[:2]
    if N is None:
        N = grid_normals(G, closed_u, closed_v)
    if flip:
        N = -N
    if out is not None:
        o = np.asarray(out, float)
        if (N * o).sum() < 0:
            N = -N
    iu = np.arange(n if closed_u else n - 1)
    iv = np.arange(m if closed_v else m - 1)
    I, J = np.meshgrid(iu, iv, indexing="ij")
    I, J = I.ravel(), J.ravel()
    a, b, c, d = I * m + J, ((I + 1) % n) * m + J, ((I + 1) % n) * m + (J + 1) % m, I * m + (J + 1) % m
    T = np.concatenate([np.stack([a, b, c], 1), np.stack([a, c, d], 1)])
    V, NN = G.reshape(-1, 3), N.reshape(-1, 3)
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    if (fn * NN[T].mean(1)).sum() < 0:
        T = T[:, ::-1]
    part.add(V, NN, T, material)
    return part


def wall(part, A, B, material, closed=True, inwards=None, rows=1):
    """A wall between two loops (or runs) of as many points"""
    A, B = np.asarray(A, float), np.asarray(B, float)
    t = np.linspace(0, 1, rows + 1)[:, None, None]
    G = A[None] * (1 - t) + B[None] * t
    grid(part, G, material, closed_v=closed, out=inwards)
    return part


def cap(part, L, material, normal, h=0.05, pts=None):
    """A flat (or gently bent) lid over a closed loop"""
    L = np.asarray(L, float)
    n = unit(np.asarray(normal, float))
    u = unit(np.cross([0.0, 0.0, 1.0] if abs(n[2]) < 0.9 else [1.0, 0.0, 0.0], n))
    v = np.cross(n, u)
    q = np.stack([L @ u, L @ v], 1)
    Q, T, back = fill([q], np.empty((0, 2)))
    V = np.empty((len(Q), 3))
    V[back[0]] = L
    miss = np.setdiff1d(np.arange(len(Q)), back[0])
    c = L @ n
    for i in miss:
        V[i] = Q[i, 0] * u + Q[i, 1] * v + n * c.mean()
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    if (fn @ n).sum() < 0:
        T = T[:, ::-1]
    part.add(V, np.tile(n, (len(V), 1)), T, material)
    return part


def frames(P, up=(0, 0, 1)):
    P = np.asarray(P, float)
    t = unit(np.gradient(P, axis=0))
    a = np.empty_like(t)
    v = np.asarray(up, float)
    v = v - t[0] * (v @ t[0])
    if np.linalg.norm(v) < 1e-3:
        v = np.cross(t[0], [1.0, 0.0, 0.0])
    a[0] = v / np.linalg.norm(v)
    for i in range(1, len(P)):
        v = a[i - 1] - t[i] * (a[i - 1] @ t[i])
        a[i] = v / np.linalg.norm(v)
    return t, a, np.cross(t, a)


def bar_skin(P, r, segs=10, closed=False):
    """The skin of a round bar along a run of points, and the way it faces: a ring of `segs` points at each"""
    P = np.asarray(P, float)
    if closed:
        P = np.vstack([P, P[:1]])
    t, a, b = frames(P)
    if closed:                                          # round a ring the frame comes back turned: that is spread along it
        w = np.linspace(0, math.atan2(a[0] @ b[-1], a[0] @ a[-1]), len(P))[:, None]
        a, b = a * np.cos(w) + b * np.sin(w), b * np.cos(w) - a * np.sin(w)
    rr = np.broadcast_to(np.asarray(r, float), (len(P),))[:, None, None]
    th = np.linspace(0, 2 * math.pi, segs, endpoint=False)
    N = a[:, None, :] * np.cos(th)[None, :, None] + b[:, None, :] * np.sin(th)[None, :, None]
    return P[:, None, :] + N * rr, N, t


def tube(part, P, r, material, segs=10, closed=False, caps=True):
    """A round bar along a run of points; r may vary along it"""
    G, N, t = bar_skin(P, r, segs, closed)
    grid(part, G, material, closed_v=True, N=N)
    if caps and not closed:
        cap(part, G[0], material, -t[0])
        cap(part, G[-1], material, t[-1])
    return part


def plate(part, outline, embed, thick, material, r=None, h=0.05, angle=7.0, corner=0.0, holes=(), edge_h=0.03,
          round_n=3, taper=None, edge_material=None, bottom=True, lattice_pts=True, face=None):
    """A sheet of real thickness: a flat outline (u, v), bent into place by `embed` (an (n, 2) array to points on its
    middle surface), with rounded edges. `taper(q)` scales the thickness at a point (thin trailing edges); `face`: another
    material for its upper side"""
    r = thick / 2 if r is None else min(r, thick / 2)
    loops = [np.asarray(outline, float)] + [np.asarray(x, float) for x in holes]
    held = []
    for i, L in enumerate(loops):
        if corner:
            L = round_corners(L, corner)
        L = thin(densify(L, edge_h), 0.003)
        if area2(L) * (1 if i == 0 else -1) < 0:
            L = L[::-1]
        t = unit(np.roll(L, -1, 0) - np.roll(L, 1, 0))
        held.append((L - np.stack([t[:, 1], -t[:, 0]], 1) * r, L))
    e = 1e-4

    def normal(q):
        du = embed(q + [e, 0]) - embed(q - [e, 0])
        dv = embed(q + [0, e]) - embed(q - [0, e])
        return unit(np.cross(du, dv))

    ins = [a for a, _b in held]
    # embed works on flat points here, so the lattice asks for normals by the flat points themselves
    if lattice_pts:
        store = {}

        def land(q):
            store["q"] = q
            return q

        pts = lattice(land, normal, ins, h=h, angle=angle)
    else:
        pts = np.empty((0, 2))
    Q, T, back = fill(ins, pts)
    M, N = embed(Q), normal(Q)
    ht = np.full(len(Q), thick / 2) if taper is None else thick / 2 * taper(Q)
    fn = np.cross(M[T[:, 1]] - M[T[:, 0]], M[T[:, 2]] - M[T[:, 0]])
    if (fn * N[T].mean(1)).sum() < 0:
        T = T[:, ::-1]
    cloth = Q / REPEAT if material == WOVEN else None
    part.add(M + N * ht[:, None], N, T, face or material, uv=None if face else cloth)
    if bottom:
        part.add(M - N * ht[:, None], -N, T[:, ::-1], material, uv=cloth)
    for (a, b), idx in zip(held, back):
        m = len(idx)
        p, n = M[idx], N[idx]
        o = embed(b) - p
        o = unit(o - (o * n).sum(1, keepdims=True) * n)
        hh = ht[idx][:, None]
        rr = np.minimum(r, hh)
        flat = hh - rr                       # a straight run between the two roundings
        rows, nors = [], []
        for s in ([1, -1] if bottom else [1]):
            seq = np.linspace(0, math.pi / 2, round_n + 1)
            if s < 0:
                seq = seq[::-1]
            for th in seq:
                rows.append(p + n * s * (flat + rr * math.cos(th)) + o * r * math.sin(th))
                nors.append(n * s * math.cos(th) + o * math.sin(th))
        VV, NN = np.concatenate(rows), np.concatenate(nors)
        TT = np.concatenate([ring_faces(k * m, (k + 1) * m, m) for k in range(len(rows) - 1)])
        A, B, C = (VV[TT[:, k]] for k in range(3))
        if (np.cross(B - A, C - A) * NN[TT].mean(1)).sum() < 0:
            TT = TT[:, ::-1]
        part.add(VV, NN, TT, edge_material or material, uv=layers(rows) if (edge_material or material) == WOVEN else None)
    return part
