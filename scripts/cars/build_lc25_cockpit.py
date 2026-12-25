"""
Gives the LC25 Prototype its cockpit and a new halo. It works on the model as first ported (port_lc25_body.mjs,
shunqi's "F1 2025 McLaren MCL39", CC BY 4.0), unpacked, and writes the finished model, still unpacked:

  node scripts/cars/unpack-car-glb.mjs <lc25.glb of 2 Dec 2026> /tmp/raw.glb
  uv run --with numpy,scipy,trimesh,embreex,scikit-image,fast-simplification,mapbox-earcut,shapely,pillow,matplotlib,networkx \
      scripts/cars/build_lc25_cockpit.py /tmp/raw.glb public/cars/lc25-r2/model/lc25.glb
  node scripts/cars/compress-car-glb.mjs public/cars/lc25-r2/model/lc25.glb

What it adds (scripts/cars/lc25_cockpit/): tub.py the cockpit, halo.py the hoop and the pillar (`HALO_PILLAR`, a node of its own
so the game can hide it), rim.py the cut in the body, atlas.py the small parts' picture, bake.py the shading.
"""
import os
import sys

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "lc25_cockpit"))

import atlas  # noqa: E402
import halo  # noqa: E402
import tub  # noqa: E402
from bake import Ray, occlusion  # noqa: E402
from glb import Glb  # noqa: E402
from rim import MID_Z, Rim  # noqa: E402
from shapes import join, unit  # noqa: E402

PAINT = ("EXT_PAINT_PRIMARY", "EXT_PAINT_SECONDARY", "EXT_PAINT_ACCENT")


def pieces(pos, tri):
    """The mesh's connected pieces: a label per triangle"""
    _, key = np.unique(np.round(pos * 20000).astype(np.int64), axis=0, return_inverse=True)
    w = key.ravel()[tri]
    e = np.vstack([w[:, :2], w[:, 1:]])
    n = w.max() + 1
    return connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)[1][w[:, 0]]


def main(source, target):
    g = Glb(source)
    body = g.json["nodes"][g.node("BODY")]
    prims = {g.json["materials"][p["material"]]["name"]: p for p in g.json["meshes"][body["mesh"]]["primitives"]}
    mesh = {k: [g.arrays[p["attributes"]["POSITION"]][0].astype(float), g.arrays[p["attributes"]["NORMAL"]][0].astype(float),
                bytes_of(g.arrays[p["attributes"]["_OCCLUSION"]][0]), g.arrays[p["indices"]][0].reshape(-1, 3).astype(int)] for k, p in prims.items()}
    before = sum(len(m[3]) for m in mesh.values())

    # The old halo (the largest piece of the second colour around the cockpit) goes; the winglets behind it stay
    pos, _, _, tri = mesh["EXT_PAINT_SECONDARY"]
    label = pieces(pos, tri)
    for k in np.unique(label):
        p = pos[tri[label == k]].reshape(-1, 3)
        if np.abs(p[:, 0]).max() < .42 and p[:, 1].min() > .6 and -.6 < p[:, 2].min() and p[:, 2].max() < .8 and (label == k).sum() > 2000:
            tri = tri[label != k]
            break
    else:
        raise SystemExit("no halo found: is this the model as first ported?")
    mesh["EXT_PAINT_SECONDARY"][3] = tri

    shell = Ray(np.vstack([mesh[k][0] for k in PAINT]), stack([mesh[k] for k in PAINT]))
    rim = Rim(shell)
    for k in PAINT:                                                       # the painted dish goes, down from the lip
        m = mesh[k]
        m[0], (m[1], m[2]), m[3], n = rim.cut(m[0], [m[1], m[2]], m[3])
        print(f"  {k}: {n} triangles of the old dish touched")
        # Behind the driver the lip turns forward: shaded as part of the deck, or the livery's front view would show on it
        r, top = rim.at(m[0][:, 0], m[0][:, 2])
        lip = (m[0][:, 2] < -.16) & (np.hypot(m[0][:, 0], m[0][:, 2] - MID_Z) < r + .006) & (np.abs(m[0][:, 1] - top) < .012) & (m[1][:, 2] > 0)
        m[1][lip] = unit(m[1][lip] * [.3, 1, .3] + [0, .3, 0])
    mesh["INT_cockpit"] = [np.zeros((0, 3)), np.zeros((0, 3)), np.zeros(0), np.zeros((0, 3), int)]

    open_shell = Ray(np.vstack([mesh[k][0] for k in PAINT]), stack([mesh[k] for k in PAINT]))

    def cowl(x, z):
        x, z = np.asarray(x), np.clip(z, rim_front, .80)
        y = cowl_grid((np.clip(np.abs(x), 0, .118), z))
        return y

    rim_front = float(rim.at(0.0, 1.0)[0]) + .12 + .004
    cowl_grid = height_of(open_shell, rim_front)
    ring, post = halo.build(cowl)
    # The tub is fitted inside the body and its floor
    rim.ray = Ray(np.vstack([mesh[k][0] for k in (*PAINT, "EXT_carbon")]), stack([mesh[k] for k in (*PAINT, "EXT_carbon")]))
    parts = tub.build(rim)

    add = {"EXT_PAINT_SECONDARY": [ring], "EXT_carbon": parts["shell"], "INT_cockpit": parts["soft"]}
    done = {}
    for k, m in mesh.items():
        new = add.get(k, [])
        p = join(new) if new else None
        old = len(m[0])
        done[k] = {"pos": m[0], "nrm": m[1], "occ": m[2], "tri": m[3], "old": old}
        if p is not None:
            done[k].update(pos=np.vstack([m[0], p.pos]), nrm=np.vstack([m[1], p.nrm]), tri=np.vstack([m[3], p.tri + old]))
    detail = join(parts["detail"])
    # Shaded without the pillar, which the game can hide: what its ends cover would come out black round their edges
    everything = [(d["pos"], d["tri"]) for d in done.values()] + [(detail.pos, detail.tri)]
    ray = Ray(np.vstack([p for p, _ in everything]), stack([[p, None, None, t] for p, t in everything]))

    def inside(p):
        """The cockpit is deeper than the body's gaps, so its shade reaches further and gets darker"""
        return (np.abs(p[:, 0]) < .33) & (p[:, 2] > -.34) & (p[:, 2] < 1.47) & (p[:, 1] < .83)

    def shade(pos, nrm, inner):
        out = np.empty(len(pos), np.uint8)
        out[inner] = occlusion(ray, pos[inner], nrm[inner], reach=.55, floor=.10, lift=.002)
        out[~inner] = occlusion(ray, pos[~inner], nrm[~inner])
        return out

    for k, d in done.items():
        fresh = np.arange(len(d["pos"])) >= d["old"]
        near = (np.abs(d["pos"][:, 0]) < .55) & (d["pos"][:, 2] > -.55) & (d["pos"][:, 2] < .95) & (d["pos"][:, 1] > .5)
        occ = np.zeros(len(d["pos"]))
        occ[:d["old"]] = d["occ"]
        again = fresh | near
        occ[again] = shade(d["pos"][again], d["nrm"][again], (fresh & inside(d["pos"]) & (k != "EXT_PAINT_SECONDARY"))[again])
        d["occ"] = np.round(occ).clip(0, 255).astype(np.uint8)
        prims[k].update(attributes={"POSITION": g.add(d["pos"].astype(np.float32)), "NORMAL": g.add(d["nrm"].astype(np.float32)),
                                    "_OCCLUSION": g.add(d["occ"], True)}, indices=g.add(index(d["tri"], len(d["pos"]))))

    g.json["materials"][g.material("INT_cockpit")]["pbrMetallicRoughness"].update(baseColorFactor=[.015, .015, .017, 1], roughnessFactor=.88)
    colour, surface = atlas.draw()
    g.json["materials"].append({"name": "INT_detail", "pbrMetallicRoughness": {
        "baseColorTexture": {"index": g.image(colour, "image/png", "lc25_cockpit")},
        "metallicRoughnessTexture": {"index": g.image(surface, "image/png", "lc25_cockpit_surface")}}})

    def node(name, part, material, inner):
        attributes = {"POSITION": g.add(part.pos.astype(np.float32)), "NORMAL": g.add(part.nrm.astype(np.float32)),
                      "_OCCLUSION": g.add(shade(part.pos, part.nrm, np.full(len(part.pos), inner)), True)}
        if name != "HALO_PILLAR":
            attributes["TEXCOORD_0"] = g.add(part.uv.astype(np.float32))
        g.json["meshes"].append({"name": name, "primitives": [{"attributes": attributes, "material": material, "indices": g.add(index(part.tri, len(part.pos)))}]})
        g.json["nodes"].append({"name": name, "mesh": len(g.json["meshes"]) - 1})
        body["children"].append(len(g.json["nodes"]) - 1)

    node("HALO_PILLAR", post, g.material("EXT_PAINT_SECONDARY"), False)
    node("COCKPIT_DETAIL", detail, g.material("INT_detail"), True)

    extras = g.json["nodes"][g.node("LC26")]["extras"]
    extras["footwell"] = {"heel": list(tub.HEEL), "footPitchDeg": 48}
    more = "; cockpit, headrest and halo rebuilt"
    if more not in extras["source"]["changes"]:
        extras["source"]["changes"] += more
    g.write(target)
    after = sum(len(d["tri"]) for d in done.values()) + len(post.tri) + len(detail.tri)
    print(f"  carbon tub {len(join(parts['shell']).tri)}, foam {len(join(parts['soft']).tri)}, detail {len(detail.tri)}, hoop {len(ring.tri)}, pillar {len(post.tri)} triangles")
    print(f"  BODY {before} -> {after} triangles; {target}: {os.path.getsize(target) / 1e6:.2f} MB unpacked")


def bytes_of(a):
    """The baked shading as 0-255, however the file was unpacked"""
    return a.astype(float) * (255 if a.dtype.kind == "f" else 1)


def index(tri, n):
    return tri.reshape(-1).astype(np.uint16 if n < 65536 else np.uint32)


def stack(meshes):
    base = np.cumsum([0] + [len(m[0]) for m in meshes[:-1]])
    return np.vstack([m[3] + b for m, b in zip(meshes, base)])


def height_of(ray, front):
    from scipy.interpolate import RegularGridInterpolator
    from scipy.ndimage import gaussian_filter
    x, z = np.linspace(0, .12, 25), np.linspace(front - .004, .81, 60)
    gx, gz = np.meshgrid(x, z, indexing="ij")
    y = ray.down(np.stack([gx.ravel(), np.full(gx.size, 1.0), np.maximum(gz.ravel(), front)], 1)).reshape(gx.shape)
    return RegularGridInterpolator((x, z), gaussian_filter(y, .7, mode="nearest"), bounds_error=False, fill_value=None)


if __name__ == "__main__":
    main(*sys.argv[1:3])
