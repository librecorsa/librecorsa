"""The GLB writer of the v2 build (triangles, loose lines, nodes), for the scenery files built on their own."""

import re, json, struct
import numpy as np
from frame import height


class W:
    def __init__(s):
        s.bin = bytearray()
        s.views, s.acc, s.meshes, s.nodes, s.mats = [], [], [], [], []

    def view(s, data, target=None):
        while len(s.bin) % 4:
            s.bin += b"\0"
        s.views.append({"buffer": 0, "byteOffset": len(s.bin), "byteLength": len(data), **({"target": target} if target else {})})
        s.bin += data
        return len(s.views) - 1

    def accessor(s, arr, kind, comp, target=None, mm=False):
        arr = np.ascontiguousarray(arr)
        v = s.view(arr.tobytes(), target)
        a = {"bufferView": v, "componentType": comp, "count": int(len(arr)), "type": kind}
        if mm:
            a["min"] = arr.min(0).tolist()
            a["max"] = arr.max(0).tolist()
        s.acc.append(a)
        return len(s.acc) - 1

    def material(s, name, rgb, rough=0.9, tex=None, normal=None, orm=None, metal=0.0, alpha=None, double=False, detail=None):
        pbr = {"baseColorFactor": [*rgb, 1.0], "metallicFactor": metal, "roughnessFactor": rough}
        if tex is not None:
            pbr["baseColorTexture"] = {"index": tex}
        m = {"name": name, "pbrMetallicRoughness": pbr}
        if orm is not None:
            pbr["metallicRoughnessTexture"] = {"index": orm}
            m["occlusionTexture"] = {"index": orm}
        if normal is not None:
            m["normalTexture"] = {"index": normal}
        if alpha == "BLEND":
            m["alphaMode"] = "BLEND"
            m["extras"] = {
                "alphaKind": "soft"
            }  # (said outright, or the game cuts the wires hard and a far fence becomes a cloud of dots)                     # (the barrier kit's chain-link: thin wires fade to a haze)
        elif alpha:
            m["alphaMode"] = "MASK"
            m["alphaCutoff"] = float(alpha)
        # nothing here is see-through, but the game's baked ground cover skips cut-out materials: a 4 m cell whose probe stood inside a wall
        # or under a board drew an orange stain on the ground and roofs round it. Not the fence cables: the game smooths those only as solid ones
        elif name.startswith(
            (
                "Bld_",
                "Kit_Wall",
                "Kit_board",
                "Kit_banner",
                "Kit_Belt",
                "Kit_Tyre",
                "Kit_TecPro",
                "Kit_Pit",
                "Kit_Gantry",
                "Kit_Panel",
                "Kit_Start",
                "Kit_Guardrail",
                "Kit_Fence_Post",
                "Kit_Galvanised",
                "Kit_Sealant",
            )
        ):
            m["alphaMode"] = "MASK"
            m["alphaCutoff"] = 0.4
        if double:
            m["doubleSided"] = True
        if detail is not None:  # the game's world-tiled ground detail (src/lib/render/ground-detail.ts, as upstream's
            # converter writes it): the detail map in the black emissive slot, extras.groundDetail = {tileM, mean (linear)}
            m["emissiveTexture"] = {"index": detail[0]}
            m["emissiveFactor"] = [0.0, 0.0, 0.0]
            m["extras"] = {"groundDetail": {"tileM": detail[1], "mean": detail[2]}}
        s.mats.append(m)
        return len(s.mats) - 1

    def texture(s, png, repeat=False):
        # sampler 0 = repeat along u, clamp v (boards, banners, kerb strips: no bleed at the top / bottom edge);
        # sampler 1 = repeat both (ground tiles, chain-link): with sampler 0 the tiles smeared their edge row into stripes
        # one texture per distinct image: identical PNGs (e.g. a board and a banner of the same design) share it;
        # the venue split needs every image unique within a file
        if not hasattr(s, "imgs"):
            s.imgs, s.texs, s.tex_of = [], [], {}
        k = hash(png) if isinstance(png, (bytes, bytearray)) else None
        k = None if k is None else (k, repeat)
        if k is not None and k in s.tex_of and s.tex_of[k][1] == png:
            return s.tex_of[k][0]
        s.imgs.append({"bufferView": s.view(png), "mimeType": "image/png"})
        s.texs.append({"source": len(s.imgs) - 1, "sampler": 1 if repeat else 0})
        if k is not None:
            s.tex_of[k] = (len(s.texs) - 1, bytes(png))
        return len(s.texs) - 1

    def tri_mesh(s, name, V, F, UV, mat, extras=None, N=None, cast=None, COL=None):
        # normals from the smooth height field (sliver triangles from the per-cell triangulation would otherwise give
        # star-shaped shading): n ~ (-dh/dx, 1, -dh/dz) in glTF, with z = -north; objects (the barrier kit) pass their own N
        if N is not None:
            nrm = np.asarray(N, float)
        else:
            E = np.c_[V[:, 0], -V[:, 2]]
            e = 0.5
            hx = (height(E + [e, 0]) - height(E - [e, 0])) / (2 * e)
            hn = (height(E + [0, e]) - height(E - [0, e])) / (2 * e)
            nrm = np.c_[-hx, np.ones(len(V)), hn]
            nrm /= np.linalg.norm(nrm, axis=1, keepdims=True)
        # split into TILE m tiles: upstream's compression quantizes each mesh to 16 bits over ITS OWN bounding box,
        # so one site-wide mesh got a 1-3 cm grid (and a different one per surface: cracks, steps, wobbly lines, brown
        # slits). A 150 m tile gets a ~2 mm grid. Each tile keeps its surface's name as a prefix ("Road.t3_5": the
        # builder still reads it as Road) and in extras.name (the game's noShadowMeshes matches that tag).
        TILE = getattr(s, "TILE", 0.0)
        if not TILE:  # fewer draws: buildings and furniture in 300 m tiles, kinds with little in them 450 m (a 5-7 mm grid); 150 m where thin things lie on others
            TILE = 150.0
            if extras is None and not re.search(
                r"Line|Logo|Sign|Print|Face|Stripe|Number|Name|Banner|Band|Kerb|Slab|Mat$|Carpet|Cloth|Joint|Step|Tread|Coping|Water",
                s.mats[mat].get("name", ""),
            ):
                _n = len(np.unique(np.floor(np.c_[V[F[:, 0], 0], -V[F[:, 0], 2]] / 150.0).astype(int), axis=0))
                TILE = 450.0 if len(F) / max(_n, 1) < 600 else 300.0
        if extras is not None:  # a hidden physics mesh: one node, kept bit-exact by the compressor (never quantized)
            pr = {
                "attributes": {
                    "POSITION": s.accessor(V.astype(np.float32), "VEC3", 5126, 34962, True),
                    "NORMAL": s.accessor(nrm.astype(np.float32), "VEC3", 5126, 34962),
                    "TEXCOORD_0": s.accessor(UV.astype(np.float32), "VEC2", 5126, 34962),
                },
                "indices": s.accessor(F.reshape(-1).astype(np.uint32), "SCALAR", 5125, 34963),
                "mode": 4,
            }
            s.meshes.append({"name": name, "primitives": [pr]})
            s.nodes.append({"name": name, "mesh": len(s.meshes) - 1, "extras": extras})
            return
        # (J1: dotted lines of sky across the road along tile edges: each tile is quantized on its own, so
        # the vertices of a seam rounded differently in the two tiles) a triangle touching a tile goes into it: the seam
        # triangles are in both tiles (same surface, same depth: no flicker) and cover each other's pin-holes
        vk = np.floor(np.c_[V[:, 0], -V[:, 2]] / TILE).astype(int)
        tk = vk[F]  # (nF, 3, 2)
        # as build3d.py: big triangles and see-through pieces go into one tile only (drawn twice they flicker or show as darker patches)
        Q_ = V[F]
        one = np.max(np.linalg.norm(Q_ - np.roll(Q_, 1, axis=1), axis=2), axis=1) > 12.0
        if s.mats[mat].get("alphaMode") == "BLEND":
            one[:] = True
        tk[one] = tk[one][:, :1]
        for kx, ky in sorted(set(map(tuple, tk.reshape(-1, 2)))):
            sel = ((tk[..., 0] == kx) & (tk[..., 1] == ky)).any(1)
            Ft = F[sel]
            used, inv = np.unique(Ft.reshape(-1), return_inverse=True)
            pr = {
                "attributes": {
                    "POSITION": s.accessor(V[used].astype(np.float32), "VEC3", 5126, 34962, True),
                    "NORMAL": s.accessor(nrm[used].astype(np.float32), "VEC3", 5126, 34962),
                    "TEXCOORD_0": s.accessor(UV[used].astype(np.float32), "VEC2", 5126, 34962),
                },
                "indices": s.accessor(inv.astype(np.uint32), "SCALAR", 5125, 34963),
                "material": mat,
                "mode": 4,
            }
            if COL is not None:
                pr["attributes"]["COLOR_0"] = s.accessor(np.asarray(COL)[used].astype(np.float32), "VEC3", 5126, 34962)
            tn = f"{name}.t{kx}_{ky}"
            s.meshes.append({"name": tn, "primitives": [pr]})
            s.nodes.append(
                {"name": tn, "mesh": len(s.meshes) - 1, "extras": {"name": name, **({"castShadow": cast} if cast is not None else {})}}
            )

    def line_mesh(s, name, P, closed):
        idx = np.arange(len(P))
        E = np.c_[idx[:-1], idx[1:]]
        if closed:
            E = np.r_[E, [[len(P) - 1, 0]]]
        pr = {
            "attributes": {"POSITION": s.accessor(P.astype(np.float32), "VEC3", 5126, 34962, True)},
            "indices": s.accessor(E.reshape(-1).astype(np.uint32), "SCALAR", 5125, 34963),
            "mode": 1,
        }
        s.meshes.append({"name": name, "primitives": [pr]})
        s.nodes.append({"name": name, "mesh": len(s.meshes) - 1})

    def empty(s, name, pos, quat):
        s.nodes.append({"name": name, "translation": [float(x) for x in pos], "rotation": [float(x) for x in quat]})

    def write(s, path):
        while len(s.bin) % 4:
            s.bin += b"\0"
        j = {
            "asset": {"version": "2.0", "generator": "scripts/shanghai/v2/build3d.py"},
            "scene": 0,
            "scenes": [{"nodes": list(range(len(s.nodes)))}],
            "nodes": s.nodes,
            "meshes": s.meshes,
            "materials": s.mats,
            "accessors": s.acc,
            "bufferViews": s.views,
            "buffers": [{"byteLength": len(s.bin)}],
        }
        if getattr(s, "imgs", None):
            j.update(
                images=s.imgs,
                textures=s.texs,
                samplers=[
                    {"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 33071},
                    {"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497},
                ],
            )
        js = json.dumps(j, separators=(",", ":")).encode()
        js += b" " * ((4 - len(js) % 4) % 4)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(s.bin)))
            f.write(struct.pack("<II", len(js), 0x4E4F534A))
            f.write(js)
            f.write(struct.pack("<II", len(s.bin), 0x004E4942))
            f.write(bytes(s.bin))
