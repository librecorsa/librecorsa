"""Extract a standalone, compact shared F1 2007 driver hands/arms/suit GLB.

Reads Cimmerian Iter's plain Honda F1 2007 suit and gloves from a ported F1 2007 GLB
(the same source scripts/cars/kart_driver.py uses) and writes a standalone glTF 2.0 binary
(`f1-2007-driver.glb`) containing:

  - The `DRIVER` root node with `DRIVER.extras.sharedHands` retargeting metadata
  - The full `DRV_DRIVER` bone hierarchy (including all finger bones and legs kept for skinning)
  - The two skinned meshes `DRV_GLOVES` and `DRV_SUIT`, with their materials, textures, and skin
  - The `steer`, `shift_up`, and `shift_dw` animations

Stripped nodes (never shown on other cars):
  - `DRV_HELMET`, `DRV_HELMET_SUB0`, `DRV_HELMET_GLASS`
  - `DRV_GEO_Driver_FACE`
  - `DRV_COLLARE_HANS`
  - `DRV_LOD`

usage:
  python3 -P scripts/cars/extract_shared_driver.py [source.glb] [out.glb ...]
"""
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kart_driver import Figure, copy_accessor, m2q, q2m
from port_sketchfab_gt3 import GlbWriter, SourceGlb, local_matrix

DEFAULT_SRC = '/Users/alpyalay/Documents/GitHub/librecorsa/public/cars/f1-2007/model/f1-2007-honda.glb'
DEFAULT_OUTS = (
    '/Users/alpyalay/Documents/GitHub/librecorsa/public/cars/shared/driver/f1-2007-driver.glb',
    '/Users/alpyalay/Documents/GitHub/lc-wt-circ/public/cars/shared/driver/f1-2007-driver.glb',
)

STRIP_NODES = frozenset({
    'DRV_HELMET',
    'DRV_HELMET_SUB0',
    'DRV_HELMET_GLASS',
    'DRV_GEO_Driver_FACE',
    'DRV_COLLARE_HANS',
    'DRV_LOD',
})

BONE_NAMES = {
    'center': 'DRV_RIG_Center',
    'hips': 'DRV_RIG_Hips',
    'chest': 'DRV_RIG_Cest',
    'neck': 'DRV_RIG_Nek',
    'head': 'DRV_RIG_Head',
    'clavicleL': 'DRV_RIG_Clave_L',
    'clavicleR': 'DRV_RIG_Clave_R',
    'armL': 'DRV_RIG_Arm_L',
    'armR': 'DRV_RIG_Arm_R',
    'forearmL': 'DRV_RIG_ForeArm_L',
    'forearmR': 'DRV_RIG_ForeArm_R',
    'forearmEndL': 'DRV_RIG_ForeArm_END_L',
    'forearmEndR': 'DRV_RIG_ForeArm_END_R',
    'handL': 'DRV_RIG_HAND_L',
    'handR': 'DRV_RIG_HAND_R',
}

KEEP_ANIMATIONS = ('steer', 'shift_up', 'shift_dw')


def _r6(v):
    return [round(float(x), 6) for x in v]


def _unit(v):
    n = float(np.linalg.norm(v))
    assert n > 1e-9, 'Zero-length basis vector'
    return v / n


def sample_steer_at(src, fig, u=0.5):
    """Evaluate the DRIVER world rotations and translations at normalized steer clip time u."""
    anim = next(a for a in src.j['animations'] if a.get('name') == 'steer')
    R = {i: r.copy() for i, r in fig.R0.items()}
    t = {i: v.copy() for i, v in fig.t.items()}
    for ch in anim['channels']:
        s = anim['samplers'][ch['sampler']]
        assert s.get('interpolation', 'LINEAR') != 'CUBICSPLINE'
        times = src.accessor(s['input']).astype(np.float64)
        vals = src.accessor(s['output']).astype(np.float64)
        tq = float(np.clip(u, times[0], times[-1]))
        k = int(np.searchsorted(times, tq, side='right')) - 1
        k = max(0, min(len(times) - 2, k))
        dt = float(times[k + 1] - times[k])
        a = (tq - float(times[k])) / dt if dt > 1e-12 else 0.0
        node = ch['target']['node']
        path = ch['target']['path']
        if path == 'translation':
            t[node] = (1.0 - a) * vals[k] + a * vals[k + 1]
        elif path == 'rotation':
            q0 = vals[k]
            q1 = vals[k + 1]
            if float(np.dot(q0, q1)) < 0.0:
                q1 = -q1
            q = (1.0 - a) * q0 + a * q1
            R[node] = q2m(q / np.linalg.norm(q))
    return fig.worlds(R, t)


def collect_steer_local_verts(src, steer_id):
    """Return (M_steer, verts_in_steer_local) for all mesh primitives under STEER."""
    N = src.j['nodes']
    M_steer = local_matrix(N[steer_id])
    inv_steer = np.linalg.inv(M_steer)
    chunks = []

    def walk(node_idx, parent_m):
        n = N[node_idx]
        m = parent_m @ local_matrix(n)
        if 'mesh' in n:
            for prim in src.j['meshes'][n['mesh']]['primitives']:
                pos = src.accessor(prim['attributes']['POSITION']).astype(np.float64)
                hom = np.c_[pos, np.ones(len(pos))]
                world = (hom @ m.T)[:, :3]
                local = (np.c_[world, np.ones(len(world))] @ inv_steer.T)[:, :3]
                chunks.append(local)
        for c in n.get('children', []):
            walk(c, m)

    walk(steer_id, np.eye(4, dtype=np.float64))
    assert chunks, 'No mesh geometry found under STEER'
    return M_steer, np.concatenate(chunks, axis=0)


def compute_shared_hands(src, fig):
    """Compute exact retargeting metadata from bind pose + STEER node + steer clip u=0.5."""
    N = src.j['nodes']
    by_name = fig.by_name
    WR0, Wt0 = fig.worlds(fig.R0, fig.t)

    arm_l = Wt0[by_name[BONE_NAMES['armL']]]
    arm_r = Wt0[by_name[BONE_NAMES['armR']]]
    fa_l = Wt0[by_name[BONE_NAMES['forearmL']]]
    fa_r = Wt0[by_name[BONE_NAMES['forearmR']]]
    hand_l = Wt0[by_name[BONE_NAMES['handL']]]
    hand_r = Wt0[by_name[BONE_NAMES['handR']]]

    cest_id = by_name[BONE_NAMES['chest']]
    cest_r = WR0[cest_id]
    cest_t = Wt0[cest_id]
    head_t = Wt0[by_name[BONE_NAMES['head']]]

    arm_lengths = {
        'upperL': round(float(np.linalg.norm(fa_l - arm_l)), 6),
        'upperR': round(float(np.linalg.norm(fa_r - arm_r)), 6),
        'forearmL': round(float(np.linalg.norm(hand_l - fa_l)), 6),
        'forearmR': round(float(np.linalg.norm(hand_r - fa_r)), 6),
    }
    shoulder_in_chest = {
        'left': _r6(cest_r.T @ (arm_l - cest_t)),
        'right': _r6(cest_r.T @ (arm_r - cest_t)),
    }
    head_in_chest = _r6(cest_r.T @ (head_t - cest_t))

    # Measure grip points and orthonormal steering basis in each hand's local frame at u = 0.5
    steer_id = by_name['STEER']
    M_steer, steer_verts = collect_steer_local_verts(src, steer_id)
    steer_R = M_steer[:3, :3]
    steer_R = np.column_stack([_unit(steer_R[:, 0]), _unit(steer_R[:, 1]), _unit(steer_R[:, 2])])
    max_abs_x = float(np.abs(steer_verts[:, 0]).max())

    WR_mid, Wt_mid = sample_steer_at(src, fig, u=0.5)
    grips = {}
    for side, sign in (('L', 1.0), ('R', -1.0)):
        # Outer lateral handle band around the 9-and-3 straight-ahead grip zone
        mask = (steer_verts[:, 0] * sign > 0.78 * max_abs_x) & (np.abs(steer_verts[:, 1]) < 0.04)
        band = steer_verts[mask]
        assert len(band) > 0, f'No STEER grip vertices found on side {side}'
        grip_steer = band.mean(axis=0)
        grip_world = (M_steer @ np.append(grip_steer, 1.0))[:3]

        h_id = by_name[BONE_NAMES[f'hand{side}']]
        hr, ht = WR_mid[h_id], Wt_mid[h_id]
        grips[f'gripInHand{side}'] = _r6(hr.T @ (grip_world - ht))
        grips[f'rimAxisInHand{side}'] = _r6(_unit(hr.T @ steer_R[:, 1]))
        grips[f'radialInHand{side}'] = _r6(_unit(hr.T @ (steer_R[:, 0] * sign)))
        grips[f'columnInHand{side}'] = _r6(_unit(hr.T @ steer_R[:, 2]))

    drv_extras = N[fig.root].get('extras', {})
    src_shift = drv_extras.get('shift', {})
    src_steer = drv_extras.get('steer', {})

    return {
        'boneNames': BONE_NAMES,
        'armLengthsM': arm_lengths,
        'shoulderInChest': shoulder_in_chest,
        'headInChest': head_in_chest,
        **grips,
        'shift': {
            'blendMs': src_shift.get('blendMs'),
            'positiveMs': src_shift.get('positiveMs'),
            'staticMs': src_shift.get('staticMs'),
            'negativeMs': src_shift.get('negativeMs'),
            'invertHands': src_shift.get('invertHands', False),
            'shift_up': list(src_shift.get('shift_up', ())),
            'shift_dw': list(src_shift.get('shift_dw', ())),
        },
        'steer': {
            'clip': src_steer.get('clip', 'steer'),
            'clipLockDeg': src_steer.get('clipLockDeg'),
            'hands': src_steer.get('hands', []),
        },
    }


def extract_shared_driver(src_path, out_paths):
    src = SourceGlb(src_path)
    fig = Figure(src)
    N = src.j['nodes']

    # Walk DRIVER subtree excluding stripped nodes (and their descendants)
    kept_order = []

    def walk_keep(i):
        name = N[i].get('name', '')
        if name in STRIP_NODES:
            return
        kept_order.append(i)
        for c in N[i].get('children', []):
            walk_keep(c)

    walk_keep(fig.root)
    kept_set = set(kept_order)

    # Confirm every skin joint is preserved
    assert len(src.j.get('skins', [])) == 1, 'Expected exactly one skin on source DRIVER'
    skin = src.j['skins'][0]
    for j_idx in skin['joints']:
        assert j_idx in kept_set, f'Skin joint {N[j_idx].get("name")} was stripped'
    assert skin['skeleton'] in kept_set, 'Skin skeleton root was stripped'

    shared_hands = compute_shared_hands(src, fig)

    writer = GlbWriter(use_quantization=False)
    writer.j['asset']['generator'] = 'scripts/cars/extract_shared_driver.py'
    writer.j['scenes'][0]['name'] = 'Scene'

    old_to_new = {old_idx: new_idx for new_idx, old_idx in enumerate(kept_order)}

    # Materials, textures, images, samplers (only those referenced by kept meshes)
    mat_map = {}
    tex_map = {}
    img_map = {}
    sampler_map = {}
    src_samplers = src.j.get('samplers', [])

    def copy_sampler(si):
        if si in sampler_map:
            return sampler_map[si]
        writer.j['samplers'].append(json.loads(json.dumps(src_samplers[si])))
        sampler_map[si] = len(writer.j['samplers']) - 1
        return sampler_map[si]

    def copy_image(ii):
        if ii in img_map:
            return img_map[ii]
        img = src.j['images'][ii]
        raw = src.view_bytes(img['bufferView'])
        out_img = {'bufferView': writer.add_view(raw), 'mimeType': img['mimeType']}
        if 'name' in img:
            out_img['name'] = img['name']
        writer.j['images'].append(out_img)
        img_map[ii] = len(writer.j['images']) - 1
        return img_map[ii]

    def copy_texture(ti):
        if ti in tex_map:
            return tex_map[ti]
        t = src.j['textures'][ti]
        nt = {'source': copy_image(t['source'])}
        if 'sampler' in t:
            nt['sampler'] = copy_sampler(t['sampler'])
        writer.j['textures'].append(nt)
        tex_map[ti] = len(writer.j['textures']) - 1
        return tex_map[ti]

    def copy_material(mi):
        if mi in mat_map:
            return mat_map[mi]
        m = json.loads(json.dumps(src.j['materials'][mi]))
        assert not m.get('extensions'), f'Unexpected material extension on {m.get("name")}'
        pbr = m.get('pbrMetallicRoughness', {})
        for holder, key in (
            (pbr, 'baseColorTexture'),
            (pbr, 'metallicRoughnessTexture'),
            (m, 'normalTexture'),
            (m, 'occlusionTexture'),
            (m, 'emissiveTexture'),
        ):
            if key in holder:
                assert not holder[key].get('extensions') and holder[key].get('texCoord', 0) == 0
                holder[key]['index'] = copy_texture(holder[key]['index'])
        m.pop('extras', None)
        writer.j['materials'].append(m)
        mat_map[mi] = len(writer.j['materials']) - 1
        return mat_map[mi]

    def copy_mesh(mesh_idx):
        prims = []
        for prim in src.j['meshes'][mesh_idx]['primitives']:
            assert prim.get('mode', 4) == 4 and 'targets' not in prim
            attrs = {}
            for k, a in prim['attributes'].items():
                attrs[k] = copy_accessor(src, writer, a, target=34962, bounds=(k == 'POSITION'))
            prims.append({
                'attributes': attrs,
                'indices': copy_accessor(src, writer, prim['indices'], target=34963),
                'material': copy_material(prim['material']),
            })
        writer.j['meshes'].append({'name': src.j['meshes'][mesh_idx].get('name', 'driver'), 'primitives': prims})
        return len(writer.j['meshes']) - 1

    # Nodes
    for old_idx in kept_order:
        n = N[old_idx]
        out = {'name': n.get('name')}
        if old_idx == fig.root or not np.allclose(fig.R[old_idx], np.eye(3)) or 'rotation' in n:
            out['rotation'] = [float(v) for v in m2q(fig.R[old_idx])]
        if np.any(fig.t[old_idx] != 0) or 'translation' in n:
            out['translation'] = [float(v) for v in fig.t[old_idx]]
        if 'mesh' in n:
            out['mesh'] = copy_mesh(n['mesh'])
        if 'skin' in n:
            out['skin'] = 0
        kept_children = [old_to_new[c] for c in n.get('children', []) if c in kept_set]
        if kept_children:
            out['children'] = kept_children
        if old_idx == fig.root:
            out['extras'] = {
                'model': 'f1-2007-driver',
                'source': 'F1 2007 by Cimmerian Iter (Honda plain suit and gloves), extracted by scripts/cars/extract_shared_driver.py',
                'sharedHands': shared_hands,
                'steer': shared_hands['steer'],
                'shift': shared_hands['shift'],
            }
        writer.j['nodes'].append(out)

    # Skin
    writer.j['skins'] = [{
        'name': skin.get('name', 'DRV_Gloves'),
        'joints': [old_to_new[j] for j in skin['joints']],
        'inverseBindMatrices': copy_accessor(src, writer, skin['inverseBindMatrices']),
        'skeleton': old_to_new[skin['skeleton']],
    }]

    # Animations (steer, shift_up, shift_dw)
    anims_by_name = {a.get('name'): a for a in src.j.get('animations', [])}
    out_anims = []
    for anim_name in KEEP_ANIMATIONS:
        anim = anims_by_name.get(anim_name)
        if anim is None:
            continue
        samplers = []
        channels = []
        for ch in anim['channels']:
            target_node = ch['target']['node']
            assert target_node in kept_set, f'Animation {anim_name} targets stripped node {N[target_node].get("name")}'
            s = anim['samplers'][ch['sampler']]
            assert s.get('interpolation', 'LINEAR') != 'CUBICSPLINE'
            s_idx = len(samplers)
            samplers.append({
                'input': copy_accessor(src, writer, s['input'], bounds=True),
                'output': copy_accessor(src, writer, s['output']),
                'interpolation': s.get('interpolation', 'LINEAR'),
            })
            channels.append({
                'sampler': s_idx,
                'target': {'node': old_to_new[target_node], 'path': ch['target']['path']},
            })
        out_anims.append({'name': anim_name, 'channels': channels, 'samplers': samplers})
    if out_anims:
        writer.j['animations'] = out_anims

    # Omit empty optional top-level arrays
    if not writer.j['samplers']:
        del writer.j['samplers']

    writer.j['scenes'][0]['nodes'] = [old_to_new[fig.root]]

    for out_path in out_paths:
        writer.save(out_path)
        size = os.path.getsize(out_path)
        print(f'Wrote {out_path} ({size:,} bytes, {size / 1024:.1f} KiB)')

    # Summary stats
    total_tris = 0
    for m in writer.j['meshes']:
        for p in m['primitives']:
            total_tris += writer.j['accessors'][p['indices']]['count'] // 3
    print(f'Nodes: {len(writer.j["nodes"])}, Meshes: {len(writer.j["meshes"])}, Tris: {total_tris}, '
          f'Materials: {len(writer.j["materials"])}, Textures: {len(writer.j["textures"])}, '
          f'Animations: {[a["name"] for a in writer.j.get("animations", [])]}')
    print('sharedHands:')
    print(json.dumps(shared_hands, indent=2))
    return shared_hands


def main(argv):
    if len(argv) == 1:
        src_path = DEFAULT_SRC
        out_paths = DEFAULT_OUTS
    elif len(argv) >= 3:
        src_path = argv[1]
        out_paths = tuple(argv[2:])
    else:
        raise SystemExit(f'usage: {argv[0]} [source.glb out.glb ...]')
    extract_shared_driver(src_path, out_paths)


if __name__ == '__main__':
    main(sys.argv)
