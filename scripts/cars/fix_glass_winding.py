"""Turns every glass triangle of a car GLB to face out of the car and gives the glass smooth normals.

A converted body can carry glass whose triangles face both ways in one pane (mirrored halves, panes modelled
inside out): each patch then lights and reflects on its own and the pane looks broken into shards. The file is
patched in place: index order and normal values only, no accessor changes size.

usage: fix_glass_winding.py <in.glb> <out.glb> [--inside x,y,z] [--match glass]
"""
import argparse, json, re, struct
import numpy as np

COMP = {5126: ("f", 4), 5123: ("H", 2), 5125: ("I", 4), 5121: ("B", 1)}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def span(j, i):
    a = j["accessors"][i]
    bv = j["bufferViews"][a["bufferView"]]
    fmt, size = COMP[a["componentType"]]
    k = WIDTH[a["type"]]
    assert bv.get("byteStride", size * k) == size * k, "interleaved buffer views are not handled"
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    return off, a["count"] * k, fmt, k


def read(j, blob, i):
    off, n, fmt, k = span(j, i)
    return np.frombuffer(blob, "<" + fmt, n, off).reshape(-1, k).copy()


def write(j, blob, i, values):
    off, n, fmt, k = span(j, i)
    raw = np.ascontiguousarray(values, "<" + fmt).reshape(-1)
    assert len(raw) == n
    blob[off:off + raw.nbytes] = raw.tobytes()


def orient(P, I, inside):
    """Triangles of one primitive, turned so that neighbours agree and each connected sheet faces away from `inside`."""
    weld = {}
    w = np.array([weld.setdefault(tuple(p), len(weld)) for p in np.round(P, 4)])
    T = w[I]
    # A pane modelled as two coincident sheets, one facing each way, is right as it is
    twins = {}
    for t, tri in enumerate(T):
        twins.setdefault(tuple(sorted(tri)), []).append(t)
    paired = np.zeros(len(T), bool)
    for ts in twins.values():
        if len(ts) > 1:
            paired[ts] = True
    edges = {}
    for t, (a, b, c) in enumerate(T):
        if paired[t]:
            continue
        for u, v in ((a, b), (b, c), (c, a)):
            edges.setdefault((min(u, v), max(u, v)), []).append((t, u < v))
    nb = [[] for _ in T]
    for users in edges.values():
        if len(users) == 2:  # an edge three sheets meet at says nothing
            (t0, d0), (t1, d1) = users
            same = d0 == d1  # the same direction along the shared edge: one of the two is turned
            nb[t0].append((t1, same))
            nb[t1].append((t0, same))
    N = np.cross(P[I[:, 1]] - P[I[:, 0]], P[I[:, 2]] - P[I[:, 0]])
    C = P[I].mean(1)
    flip = np.zeros(len(T), bool)
    seen = np.zeros(len(T), bool)
    mended = np.zeros(len(T), bool)  # sheets that had a triangle turned: only these get new normals
    for start in range(len(T)):
        if seen[start] or paired[start]:
            continue
        seen[start] = True
        sheet = [start]
        stack = [start]
        while stack:
            t = stack.pop()
            for o, turned in nb[t]:
                if not seen[o]:
                    seen[o] = True
                    flip[o] = flip[t] ^ turned
                    sheet.append(o)
                    stack.append(o)
        s = np.array(sheet)
        n = np.where(flip[s, None], -N[s], N[s])
        if float((n * (C[s] - inside)).sum()) < 0:  # area-weighted: the cross product's length is twice the area
            flip[s] = ~flip[s]
        mended[s] = flip[s].any()
    return flip, w, mended


def smooth_normals(P, I, N, w, old, crease_deg=60.0):
    """A normal per vertex: the faces meeting at its position, less those across a crease from the vertex's own
    faces (the two sides of a pane with thickness, welded at its rim, stay apart)."""
    own = np.zeros((len(P), 3))
    for c in range(3):
        np.add.at(own, I[:, c], N)
    own /= np.maximum(np.linalg.norm(own, axis=1, keepdims=True), 1e-12)
    at = {}
    for t, tri in enumerate(w[I]):
        for v in tri:
            at.setdefault(int(v), []).append(t)
    unit = N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    limit = np.cos(np.radians(crease_deg))
    vn = old.copy()
    for v in range(len(P)):
        ts = np.array(at.get(int(w[v]), []))
        if not len(ts) or not own[v].any():  # a vertex of an untouched sheet keeps its normal
            continue
        keep = ts[unit[ts] @ own[v] > limit]
        s = N[keep].sum(0)
        if np.linalg.norm(s) > 1e-12:
            vn[v] = s / np.linalg.norm(s)
    return vn


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--inside", default="0,0.5,0.75", help="a point inside the cabin, in the model's metres (x right, y up, z forward)")
    ap.add_argument("--match", default="^glass", help="regex of the glass materials' names")
    ap.add_argument("--mesh", default="^BODY", help="regex of the meshes to treat")
    o = ap.parse_args()
    inside = np.array([float(v) for v in o.inside.split(",")])
    raw = open(o.src, "rb").read()
    magic, version, total = struct.unpack_from("<III", raw, 0)
    assert magic == 0x46546C67
    n, kind = struct.unpack_from("<II", raw, 12)
    j = json.loads(raw[20:20 + n])
    boff = 20 + n + 8
    blob = bytearray(raw[boff:])
    used = {}
    for me in j["meshes"]:
        for pr in me["primitives"]:
            for acc in [pr.get("indices"), *pr["attributes"].values()]:
                used[acc] = used.get(acc, 0) + 1
    done = 0
    for me in j["meshes"]:
        if not re.search(o.mesh, me["name"]):
            continue
        for pr in me["primitives"]:
            name = j["materials"][pr["material"]]["name"]
            if not re.search(o.match, name) or pr.get("mode", 4) != 4:
                continue
            ia, pa, na = pr["indices"], pr["attributes"]["POSITION"], pr["attributes"]["NORMAL"]
            assert used[ia] == used[pa] == used[na] == 1, "accessors shared with another primitive"
            P = read(j, blob, pa).astype(np.float64)
            I = read(j, blob, ia).reshape(-1, 3).astype(np.int64)
            flip, w, mended = orient(P, I, inside)
            I[flip] = I[flip][:, [0, 2, 1]]
            N = np.cross(P[I[:, 1]] - P[I[:, 0]], P[I[:, 2]] - P[I[:, 0]])
            vn = smooth_normals(P, I[mended], N[mended], w, read(j, blob, na).astype(np.float64))
            write(j, blob, ia, I)
            write(j, blob, na, vn)
            area = np.linalg.norm(N, axis=1) / 2
            print(f"{me['name']} / {name}: {int(flip.sum())} of {len(I)} triangles turned, "
                  f"{area[flip].sum():.3f} of {area.sum():.3f} m2; normals rebuilt on {int(mended.sum())} triangles")
            done += 1
    assert done, "no glass primitive matched"
    open(o.out, "wb").write(raw[:boff] + bytes(blob))


if __name__ == "__main__":
    main()
