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
from kart_driver import Figure, copy_accessor, m2q
from port_sketchfab_gt3 import GlbWriter, SourceGlb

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

# Nominal steering-rim tube radius (m) fitted inside the C-shaped fist pocket of DRV_GLOVES
TARGET_RIM_TUBE_RADIUS_M = 0.016

FINGER_BONES = {
    'L': {
        'f1': ('DRV_HAND_Index1', 'DRV_HAND_Middle1', 'DRV_HAND_Ring1', 'DRV_HAND_Pinkie1'),
        'f2': ('DRV_HAND_Index2', 'DRV_HAND_Middle2', 'DRV_HAND_Ring2', 'DRV_HAND_Pinkie2'),
        'f3': ('DRV_HAND_Index3', 'DRV_HAND_Middle3', 'DRV_HAND_Ring3', 'DRV_HAND_Pinkie3'),
        'thumb': ('DRV_HAND_L_Thumb1', 'DRV_HAND_L_Thumb2', 'DRV_HAND_L_Thumb3'),
    },
    'R': {
        'f1': ('DRV_HAND_Index4', 'DRV_HAND_Middle4', 'DRV_HAND_Ring4', 'DRV_HAND_Pinkie4'),
        'f2': ('DRV_HAND_Index5', 'DRV_HAND_Middle5', 'DRV_HAND_Ring5', 'DRV_HAND_Pinkie5'),
        'f3': ('DRV_HAND_Index6', 'DRV_HAND_Middle6', 'DRV_HAND_Ring6', 'DRV_HAND_Pinkie6'),
        'thumb': ('DRV_HAND_R_Thumb1', 'DRV_HAND_R_Thumb2', 'DRV_HAND_R_Thumb3'),
    },
}


def _r6(v):
    return [round(float(x), 6) for x in v]


def _unit(v):
    n = float(np.linalg.norm(v))
    assert n > 1e-9, 'Zero-length basis vector'
    return v / n


def skin_gloves_bind_pose(src, fig, WR0, Wt0):
    """Evaluate skinned world positions and dominant joint names of DRV_GLOVES in bind pose."""
    N = src.j['nodes']
    skin = src.j['skins'][0]
    joints = skin['joints']
    ibms = src.accessor(skin['inverseBindMatrices']).astype(np.float64).reshape(-1, 4, 4)
    # glTF stores 4x4 matrices column-major; transpose each into row-major for numpy
    ibms = np.transpose(ibms, (0, 2, 1))
    joint_mats = np.empty((len(joints), 4, 4), dtype=np.float64)
    for k, (j_idx, ibm) in enumerate(zip(joints, ibms)):
        M = np.eye(4, dtype=np.float64)
        M[:3, :3] = WR0[j_idx]
        M[:3, 3] = Wt0[j_idx]
        joint_mats[k] = M @ ibm

    joint_names = [N[j].get('name', '') for j in joints]
    gloves_node = fig.by_name['DRV_GLOVES']
    gloves_mesh = src.j['meshes'][N[gloves_node]['mesh']]

    world_chunks = []
    dom_chunks = []
    for prim in gloves_mesh['primitives']:
        pos = src.accessor(prim['attributes']['POSITION']).astype(np.float64)
        ji = src.accessor(prim['attributes']['JOINTS_0']).astype(np.int64)
        jw = src.accessor(prim['attributes']['WEIGHTS_0']).astype(np.float64)
        hom = np.c_[pos, np.ones(len(pos))]
        out = np.zeros((len(pos), 3), dtype=np.float64)
        for k in range(4):
            out += jw[:, k:k + 1] * np.einsum('nij,nj->ni', joint_mats[ji[:, k]], hom)[:, :3]
        world_chunks.append(out)
        dom_idx = ji[np.arange(len(pos)), np.argmax(jw, axis=1)]
        dom_chunks.append(np.array([joint_names[i] for i in dom_idx], dtype=object))

    assert world_chunks, 'No skinned primitives found on DRV_GLOVES'
    return np.concatenate(world_chunks, axis=0), np.concatenate(dom_chunks, axis=0)


def fit_hand_fist_pocket(fig, WR0, Wt0, gloves_world, dom_names, side, sign):
    """Measure the hollow curled-finger grip pocket center and anatomical orthonormal basis
    (`rimAxisInHand`, `radialInHand`, `columnInHand`) directly from skinned DRV_GLOVES vertices
    and finger bones in `DRV_RIG_HAND_{side}` local space."""
    hand_name = BONE_NAMES[f'hand{side}']
    h_id = fig.by_name[hand_name]
    hr, ht = WR0[h_id], Wt0[h_id]
    bones = FINGER_BONES[side]
    f1, f2, f3 = bones['f1'], bones['f2'], bones['f3']

    def bpos(name):
        return hr.T @ (Wt0[fig.by_name[name]] - ht)

    p1 = np.array([bpos(n) for n in f1])  # Index, Middle, Ring, Pinkie MCP
    p2 = np.array([bpos(n) for n in f2])  # Index, Middle, Ring, Pinkie PIP
    p3 = np.array([bpos(n) for n in f3])  # Index, Middle, Ring, Pinkie DIP

    # 1. rimAxisInHand: finger-stack cylinder axis (Pinkie -> Index averaged across MCP + PIP knuckles)
    e_rim = _unit((p1[0] - p1[3]) + (p2[0] - p2[3]))
    ang_p1 = np.degrees(np.arccos(np.clip(float(np.dot(e_rim, _unit(p1[0] - p1[3]))), -1.0, 1.0)))
    ang_p2 = np.degrees(np.arccos(np.clip(float(np.dot(e_rim, _unit(p2[0] - p2[3]))), -1.0, 1.0)))
    assert ang_p1 < 6.0 and ang_p2 < 6.0, f'Finger stack axis misaligned on side {side}: {ang_p1:.1f}°/{ang_p2:.1f}°'

    # 2. Preliminary cross-section plane perpendicular to e_rim:
    #    u0 = wrist-to-knuckles forward (-Y_hand projected perp to e_rim)
    #    r0 = outward radial from palm toward back of hand (sign * (e_rim x u0))
    neg_y = np.array([0.0, -1.0, 0.0], dtype=np.float64)
    u0 = _unit(neg_y - float(np.dot(neg_y, e_rim)) * e_rim)
    r0 = _unit(sign * np.cross(e_rim, u0))
    B0 = np.vstack([r0, e_rim, u0])

    v_h = (gloves_world - ht) @ hr
    v_b = v_h @ B0.T  # (rad, rim, col) in metres

    # 4-finger grip vertical center along e_rim (symmetric between L and R)
    rim_vals = np.array([float(np.dot(p, e_rim)) for p in np.vstack([p1, p2])])
    rim_lo = float(min(p1[3] @ e_rim, p2[3] @ e_rim))
    rim_hi = float(max(p1[0] @ e_rim, p2[0] @ e_rim))
    rim_center = float(rim_vals.mean())

    # 3. Fit a TARGET_RIM_TUBE_RADIUS_M rim cylinder snugly inside the 3-wall C-curl cavity:
    #    palm inner wall (+rad/-col), proximal+middle finger wall (+col), distal fingertip wall (-rad)
    is_palm = (dom_names == hand_name) & (v_b[:, 1] >= rim_lo) & (v_b[:, 1] <= rim_hi + 0.010)
    is_front = np.isin(dom_names, f1[:3] + f2[:3])
    is_tip = np.isin(dom_names, f3[:3])
    p_palm = v_b[is_palm][:, [0, 2]]
    p_front = v_b[is_front][:, [0, 2]]
    p_tip = v_b[is_tip][:, [0, 2]]
    assert len(p_palm) > 0 and len(p_front) > 0 and len(p_tip) > 0, f'Missing C-curl glove vertices on side {side}'

    imr1_b = p1[:3] @ B0.T
    imr2_b = p2[:3] @ B0.T
    imr3_b = p3[:3] @ B0.T
    r_min = float(imr3_b[:, 0].mean()) + 0.006
    r_max = float(imr1_b[:, 0].mean()) - 0.008
    c_min = 0.085
    c_max = float(imr2_b[:, 2].mean()) - 0.008

    r_grid = np.linspace(r_min, r_max, 141)
    c_grid = np.linspace(c_min, c_max, 141)
    rr, cc = np.meshgrid(r_grid, c_grid)
    cand = np.column_stack([rr.ravel(), cc.ravel()])

    d_palm = np.linalg.norm(cand[:, None, :] - p_palm[None, :, :], axis=2).min(axis=1)
    d_front = np.linalg.norm(cand[:, None, :] - p_front[None, :, :], axis=2).min(axis=1)
    d_tip = np.linalg.norm(cand[:, None, :] - p_tip[None, :, :], axis=2).min(axis=1)
    err = np.maximum(
        np.maximum(np.abs(d_palm - TARGET_RIM_TUBE_RADIUS_M), np.abs(d_front - TARGET_RIM_TUBE_RADIUS_M)),
        np.abs(d_tip - TARGET_RIM_TUBE_RADIUS_M),
    )
    best = int(np.argmin(err))
    rc, cc_val = float(cand[best, 0]), float(cand[best, 1])
    w_palm, w_front, w_tip = float(d_palm[best]), float(d_front[best]), float(d_tip[best])
    assert 0.0135 <= w_palm <= 0.0195 and 0.0135 <= w_front <= 0.0195 and 0.0135 <= w_tip <= 0.0195, (
        f'Unexpected C-curl pocket walls on side {side}: palm={w_palm * 1e3:.1f}mm '
        f'front={w_front * 1e3:.1f}mm tip={w_tip * 1e3:.1f}mm'
    )

    grip_h = rc * r0 + rim_center * e_rim + cc_val * u0

    # 4. columnInHand & radialInHand:
    #    columnInHand (+steerZ forward) points from the enclosed rim center straight through the
    #    curled 4-finger centroid (projected perp to e_rim), so the curled fingers wrap cleanly
    #    around the front (+Z) face of the rim and the palm heel rests on the back/outer side.
    all4_v_h = v_h[np.isin(dom_names, f1 + f2 + f3)].mean(axis=0)
    fwd_raw = all4_v_h - grip_h
    e_col = _unit(fwd_raw - float(np.dot(fwd_raw, e_rim)) * e_rim)
    e_rad = _unit(sign * np.cross(e_rim, e_col))
    det = float(np.linalg.det(np.column_stack([sign * e_rad, e_rim, e_col])))
    assert det > 0.999999, f'Hand basis not right-handed on side {side}: det={det}'

    B = np.vstack([e_rad, e_rim, e_col])
    f_rel = (B @ (all4_v_h - grip_h)) * 1000.0
    print(
        f'Fist pocket {side}: walls=(palm={w_palm * 1e3:.1f}, front={w_front * 1e3:.1f}, tip={w_tip * 1e3:.1f}) mm, '
        f'stackErr=(MCP={ang_p1:.1f}°, PIP={ang_p2:.1f}°), '
        f'all4Verts-grip=({f_rel[0]:+.1f}, {f_rel[1]:+.1f}, {f_rel[2]:+.1f}) mm, det={det:+.6f}'
    )

    return {
        f'gripInHand{side}': _r6(grip_h),
        f'rimAxisInHand{side}': _r6(e_rim),
        f'radialInHand{side}': _r6(e_rad),
        f'columnInHand{side}': _r6(e_col),
    }


def compute_shared_hands(src, fig):
    """Compute exact retargeting metadata from bind-pose skeleton and skinned DRV_GLOVES fist pocket."""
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

    # Measure hollow fist pocket center and anatomical rim/radial/column basis directly from
    # skinned DRV_GLOVES vertices and finger bones in each hand's local frame (independent L & R)
    gloves_world, dom_names = skin_gloves_bind_pose(src, fig, WR0, Wt0)
    grips = {}
    for side, sign in (('L', 1.0), ('R', -1.0)):
        grips.update(fit_hand_fist_pocket(fig, WR0, Wt0, gloves_world, dom_names, side, sign))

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
