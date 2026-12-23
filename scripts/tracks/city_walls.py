"""The walls of a free-roam map (called by city-physics.mjs): the outline, near the ground, of everything solid that
stands in the city, and the edge of the map.

  city_walls.py <work folder>

Reads work/in.json (models, placements, streets) with work/triangles.f32 and work/ground.f32 (the ground's triangles),
writes work/out.json: `segments` [ax, az, bx, bz, low, high], `closed` [x, y, z, out x, out z, width] where the edge cuts
a street, and `patches`, triangles (9 numbers each) over the ground's cracks.
"""
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree
from shapely.affinity import affine_transform
from shapely import box as boxes
from shapely import LineString, MultiLineString, MultiPoint, Point, STRtree, area, box, constrained_delaunay_triangles, is_valid, polygons, unary_union

work = Path(sys.argv[1])
data = json.loads((work / "in.json").read_text())
soup = np.fromfile(work / "triangles.f32", dtype="<f4").reshape(-1, 3, 3).astype(np.float64)
ground_soup = np.fromfile(work / "ground.f32", dtype="<f4").reshape(-1, 3, 3).astype(np.float64)
ground = np.unique(ground_soup.reshape(-1, 3), axis=0)

# A gap a car can't get into is closed (this much from each side, m), and an outline follows its model this closely (m)
CLOSE_M = 0.9
FOLLOW_M = 0.2
CELL_M = 0.1
# A yard walled in on all sides keeps its inner walls when it has room for a car (m2)
YARD_M2 = 120
# A trunk thinner than this gives way (m across)
TRUNK_M = 0.14
# A crack between two pieces of the ground up to twice this wide is filled (m)
CRACK_M = 0.25
# How far inside the streets' cut the map ends (m)
EDGE_IN_M = 10
WALL_BELOW_M = 1.5
WALL_ABOVE_M = 4.0

tree = cKDTree(ground[:, [0, 2]])


def ground_at(xz):
    return ground[tree.query(xz)[1], 1]


def rotation(q):
    x, y, z, w = q
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def slice_at(t, h):
    """The lines a level cut at height h makes through triangles t (n, 3, 3), as (m, 2, 2) on the ground plane"""
    above = t[:, :, 1] > h
    k = above.sum(1)
    t, above, k = t[(k == 1) | (k == 2)], above[(k == 1) | (k == 2)], k[(k == 1) | (k == 2)]
    if not len(t):
        return np.zeros((0, 2, 2))
    # The corner alone on its side of the cut, and the two others
    lone = np.where(k == 1, above.argmax(1), (~above).argmax(1))
    r = np.arange(len(t))
    a, b, c = t[r, lone], t[r, (lone + 1) % 3], t[r, (lone + 2) % 3]
    p = a + (b - a) * ((h - a[:, 1]) / (b[:, 1] - a[:, 1]))[:, None]
    q = a + (c - a) * ((h - a[:, 1]) / (c[:, 1] - a[:, 1]))[:, None]
    return np.stack([p[:, [0, 2]], q[:, [0, 2]]], axis=1)


def outline(model, t):
    """The filled outline of triangles t, whose own upright axis is at 0, 0 and the ground at height 0"""
    cuts = []
    for up in model["heights"]:
        cut = slice_at(t, up)
        cuts.append(cut)
    cut = np.concatenate(cuts)
    cut = cut[np.hypot(*(cut[:, 0] - cut[:, 1]).T) > 1e-4] if len(cut) else cut
    if not len(cut):
        return None
    if model["kind"] == "prop":
        return MultiPoint(cut.reshape(-1, 2)).convex_hull.buffer(0.05, join_style="mitre").simplify(0.1)
    if model["kind"] == "trunk":
        # The thickest of what bark there is: the rest are low branches
        parts = unary_union(MultiLineString(list(cut)).buffer(0.02, quad_segs=1))
        shape = max((g.convex_hull for g in getattr(parts, "geoms", [parts])), key=lambda g: g.area)
        r = math.sqrt(shape.area / math.pi)
        return shape.centroid.buffer(max(r, 0.12), quad_segs=1) if r * 2 >= TRUNK_M else None
    # Drawn on a fine grid, gaps closed and (a building: nobody gets inside one) filled, and its cells joined up again
    cell = CELL_M if model["kind"] == "building" else CELL_M / 2
    steps = np.ceil(np.hypot(*(cut[:, 0] - cut[:, 1]).T) / (cell / 2)).astype(int) + 1
    k = np.concatenate([np.linspace(0, 1, n) for n in steps])[:, None]
    p = np.repeat(cut[:, 0], steps, 0) * (1 - k) + np.repeat(cut[:, 1], steps, 0) * k
    pad = math.ceil(CLOSE_M / cell) + 1
    low = p.min(0) - pad * cell
    at = np.floor((p - low) / cell).astype(int)
    grid = np.zeros(at.max(0) + pad + 1, dtype=bool)
    grid[at[:, 0], at[:, 1]] = True
    grid = ndimage.distance_transform_edt(~grid) <= CLOSE_M / cell
    if model["kind"] == "building":
        grid = ndimage.binary_fill_holes(grid)
    grid = ndimage.distance_transform_edt(grid) > CLOSE_M / cell
    runs = np.diff(np.pad(grid, ((0, 0), (1, 1))).astype(np.int8), axis=1)
    row, start = np.nonzero(runs == 1)
    _, end = np.nonzero(runs == -1)
    return unary_union(boxes(low[0] + row * cell, low[1] + start * cell, low[0] + (row + 1) * cell, low[1] + end * cell)).simplify(cell)


solids = []
kinds = []
empty = defaultdict(int)
for model in data["models"]:
    node = np.array(model["node"]).reshape(4, 4).T
    own = soup[model["first"] : model["first"] + model["count"]]
    # A placement differs from the next by its turn and by how deep it stands: one outline for each size and depth
    known = {}
    for place in model["placements"]:
        turn = rotation(place["r"])
        o = node[:3, :3] @ np.array(place["t"]) + node[:3, 3]
        x, z = turn[0, 0], turn[2, 0]
        if model["kind"] == "trunk":
            foot = ground_at([[o[0], o[2]]])[0]
        else:
            reach = np.abs(own[:, :, [0, 2]]).max((0, 1)) * np.array(place["s"])[[0, 2]]
            local = np.array([[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) * reach
            foot = np.median(ground_at(np.stack([o[0] + local[:, 0] * x - local[:, 1] * z, o[2] + local[:, 0] * z + local[:, 1] * x], 1)))
        deep = round((o[1] - foot) / 0.2)
        key = (deep, *(round(s, 2) for s in place["s"]))
        if key not in known:
            known[key] = outline(model, own * np.array(place["s"]) + np.array([0, deep * 0.2, 0]))
        shape = known[key]
        if shape is None or shape.is_empty:
            empty[model["name"]] += 1
            continue
        solids.append(affine_transform(shape, [x, -z, z, x, o[0], o[2]]))
        kinds.append((model["kind"], model["name"]))
    print(f"{model['name']}: {len(model['placements'])} placements, {len(known)} outlines", file=sys.stderr)
print(f"{len(solids)} solid placements; nothing near the ground: {sum(empty.values())}", dict(sorted(empty.items(), key=lambda e: -e[1])[:12]))

# What stands in a street's way: the lanes stay clear
index = STRtree(solids)
blocked = defaultdict(float)
drop = set()
for street in data["streets"]["streets"]:
    p = np.array(street["points"]).reshape(-1, 3)
    if len(p) < 2:
        continue
    lanes = LineString(p[:, [0, 2]]).buffer(street["widthM"] / 2 - 0.25, cap_style="flat")
    for i in index.query(lanes, predicate="intersects"):
        blocked[kinds[i]] += lanes.intersection(solids[i]).area
        drop.add(int(i))
print("in a street:", {f"{k[0]} {k[1]}": round(v, 1) for k, v in blocked.items()})

city = unary_union([s for i, s in enumerate(solids) if i not in drop or kinds[i][0] == "building"])
city = city.buffer(CLOSE_M / 2, join_style="mitre", mitre_limit=2).buffer(-CLOSE_M / 2, join_style="mitre", mitre_limit=2)

x0, z0, x1, z1 = data["streets"]["bounds"]
edge = box(x0 + EDGE_IN_M, z0 + EDGE_IN_M, x1 - EDGE_IN_M, z1 - EDGE_IN_M)
closed = []
for street in data["streets"]["streets"]:
    p = np.array(street["points"]).reshape(-1, 3)
    for a, b in zip(p[:-1], p[1:]):
        cross = LineString([a[[0, 2]], b[[0, 2]]]).intersection(edge.exterior)
        if cross.is_empty:
            continue
        c = cross.centroid
        # Out over the nearest side of the edge; the street may meet it at a slant
        ex0, ez0, ex1, ez1 = edge.bounds
        out = min((abs(c.x - ex0), (-1, 0)), (abs(c.x - ex1), (1, 0)), (abs(c.y - ez0), (0, -1)), (abs(c.y - ez1), (0, 1)))[1]
        d = b[[0, 2]] - a[[0, 2]]
        slant = abs(np.dot(d / np.hypot(*d), out))
        closed.append([round(float(v), 3) for v in (c.x, ground_at([[c.x, c.y]])[0], c.y, *out, street["widthM"] / max(slant, 0.5))])

segments = []


def ring(coords, below, above, piece_m=None):
    c = np.array(coords)[:, :2]
    for a, b in zip(c[:-1], c[1:]):
        n = max(1, math.ceil(np.hypot(*(b - a)) / piece_m)) if piece_m else 1
        cuts = [a + (b - a) * k / n for k in range(n + 1)]
        for u, v in zip(cuts[:-1], cuts[1:]):
            if np.hypot(*(v - u)) < 0.05:
                continue
            g = ground_at([u, v, (u + v) / 2])
            segments.append([round(float(x), 3) for x in (*u, *v, g.min() - below, g.max() + above)])


n_rings = 0
for shape in getattr(city, "geoms", [city]):
    if not shape.intersects(edge):
        continue
    shape = shape.simplify(FOLLOW_M)
    for r in [shape.exterior, *(i for i in shape.interiors if polygons(i).area > YARD_M2)]:
        n_rings += 1
        ring(r.coords, WALL_BELOW_M, WALL_ABOVE_M)
city_walls = len(segments)
ring(edge.exterior.coords, 20, 40, 20)
# Cracks: what closing the ground's outline adds to it, at the height of the triangle beside it
flat = polygons(ground_soup[:, :, [0, 2]])
normal = np.cross(ground_soup[:, 1] - ground_soup[:, 0], ground_soup[:, 2] - ground_soup[:, 0])
# The game's ground query leaves out a face steeper than this, or one that looks down
carries = is_valid(flat) & (area(flat) > 1e-5) & (normal[:, 1] > 0.2 * np.linalg.norm(normal, axis=1))
flat, solid = flat[carries], ground_soup[carries]
paved = unary_union(flat)
cracks = paved.buffer(CRACK_M, join_style="mitre", mitre_limit=2).buffer(-CRACK_M, join_style="mitre", mitre_limit=2).difference(paved)
beside = STRtree(flat)
patches = []
for g in getattr(cracks, "geoms", [cracks]):
    if g.geom_type != "Polygon" or g.area < 2e-3:
        continue
    for t in constrained_delaunay_triangles(g).geoms:
        if t.area < 1e-5:
            continue
        c = np.array(t.exterior.coords)[:3]
        a, b, d = np.moveaxis(solid[beside.nearest([Point(*v) for v in c])], 1, 0)
        n = np.cross(b - a, d - a)
        y = a[:, 1] - ((c[:, 0] - a[:, 0]) * n[:, 0] + (c[:, 1] - a[:, 2]) * n[:, 2]) / n[:, 1]
        # Its face up, as the rest of the ground's
        (ux, uz), (vx, vz) = c[1] - c[0], c[2] - c[0]
        if ux * vz - uz * vx > 0:
            c, y = c[::-1], y[::-1]
        patches += [round(float(v), 4) for p, h in zip(c, y) for v in (p[0], h, p[1])]
print(f"{len(patches) // 9} triangles over the ground's cracks")

if "--count" in sys.argv:
    for kind in ("building", "wall", "prop", "trunk"):
        u = unary_union([s for s, k in zip(solids, kinds) if k[0] == kind and s.intersects(edge)])
        g = [x.simplify(FOLLOW_M) for x in getattr(u, "geoms", [u])]
        print(kind, len(g), [sum(len(x.simplify(t).exterior.coords) - 1 for x in g) for t in (0.12, 0.2, 0.3)])
    from shapely import to_wkb
    (work / "city.wkb").write_bytes(to_wkb(city))
print(f"{n_rings} outlines, {city_walls} walls; the edge is {len(segments) - city_walls} more and closes {len(closed)} streets")
(work / "out.json").write_text(json.dumps({"segments": segments, "closed": closed, "patches": patches}))
