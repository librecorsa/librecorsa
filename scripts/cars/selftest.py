"""
Checks of the car converter's helpers on small made-up inputs, so they run without any mod source or model:

    python -P scripts/cars/selftest.py
"""
import contextlib
import io
import json
import os
import struct
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

import port_ac_car as pac  # noqa: E402


def _png_bytes(rgba, size=(4, 4)):
    buf = io.BytesIO()
    if callable(rgba):
        arr = rgba(size)
        Image.fromarray(arr, 'RGBA').save(buf, 'PNG')
    else:
        Image.new('RGBA', size, rgba).save(buf, 'PNG')
    return buf.getvalue()


def _pack_kn5_str(s):
    b = s.encode('utf-8')
    return struct.pack('<i', len(b)) + b


def _make_mesh_node(name, mat_idx, pos, nrm=None, uv=None, idx=None):
    pos = np.asarray(pos, np.float32)
    n = len(pos)
    if nrm is None:
        nrm = np.tile(np.array([0.0, 1.0, 0.0], np.float32), (n, 1))
    else:
        nrm = np.asarray(nrm, np.float32)
    if uv is None:
        uv = np.zeros((n, 2), np.float32)
    else:
        uv = np.asarray(uv, np.float32)
    if idx is None:
        idx = np.arange(n, dtype=np.uint16)
    else:
        idx = np.asarray(idx, np.uint16)
    tan = np.tile(np.array([1.0, 0.0, 0.0], np.float32), (n, 1))
    buf = bytearray()
    buf += struct.pack('<i', 2)  # kind = mesh
    buf += _pack_kn5_str(name)
    buf += struct.pack('<i', 0)  # 0 children
    buf += struct.pack('<BBBB', 1, 0, 1, 1)  # active, cast_shadows, visible, transparent=0? (actually visible, transparent, renderable)
    buf += struct.pack('<i', n)
    verts = np.hstack([pos, nrm, uv, tan]).astype('<f4')
    buf += verts.tobytes()
    buf += struct.pack('<i', len(idx))
    buf += idx.astype('<u2').tobytes()
    buf += struct.pack('<i', mat_idx)
    buf += struct.pack('<i', 0)  # layer
    buf += struct.pack('<f', 0.0)  # lod_in
    buf += struct.pack('<f', 0.0)  # lod_out
    buf += struct.pack('<ffff', 0.0, 0.0, 0.0, 1.0)  # sphere
    buf += struct.pack('<B', 1)  # is_renderable
    return bytes(buf)


def _make_transform_node(name, children_bytes, mat4=None):
    if mat4 is None:
        mat4 = np.eye(4, dtype=np.float32)
    buf = bytearray()
    buf += struct.pack('<i', 1)  # kind = transform
    buf += _pack_kn5_str(name)
    buf += struct.pack('<i', len(children_bytes))
    buf += struct.pack('<B', 1)  # active
    buf += np.asarray(mat4, dtype='<f4').T.tobytes()
    for cb in children_bytes:
        buf += cb
    return bytes(buf)


def _make_kn5(textures, materials, root_bytes):
    buf = bytearray(b'sc6969')
    buf += struct.pack('<ii', 6, 0)
    buf += struct.pack('<i', len(textures))
    for tname, tbytes in textures.items():
        buf += struct.pack('<i', 1) + _pack_kn5_str(tname) + struct.pack('<i', len(tbytes)) + tbytes
    buf += struct.pack('<i', len(materials))
    for m in materials:
        buf += _pack_kn5_str(m['name']) + _pack_kn5_str(m['shader'])
        buf += struct.pack('<BBi', m.get('blend', 0), int(m.get('alpha_tested', False)), 0)
        props = m.get('props', {})
        buf += struct.pack('<i', len(props))
        for pname, pval in props.items():
            buf += _pack_kn5_str(pname) + struct.pack('<f', float(pval)) + struct.pack('<9f', *([0.0] * 9))
        maps = m.get('maps', {})
        buf += struct.pack('<i', len(maps))
        for idx, (slot, tname) in enumerate(maps.items()):
            buf += _pack_kn5_str(slot) + struct.pack('<i', idx) + _pack_kn5_str(tname)
    buf += root_bytes
    return bytes(buf)


def _read_glb_json(path):
    raw = open(path, 'rb').read()
    jlen = struct.unpack_from('<I', raw, 12)[0]
    return json.loads(raw[20:20 + jlen].decode('utf-8'))


def test_csp_shader_helpers():
    """CSP shader variants (smCarPaint*, ksWindscreen*, smGlass, ksTyres*, st/nePerPixelAT) match their helpers
    and flow through metal_mask, auto_spec, detail_drawn_once, finish_map, weave_map, detect_paint,
    detect_windscreen, and detect_tyres."""
    for sh in ('ksPerPixelMultiMap', 'ksPerPixelMultiMap_NMDetail', 'smCarPaint', 'smCarPaint_chameleon',
               'stPerPixelMultiMap', 'nePerPixelMultiMap'):
        assert pac._is_multimap_shader(sh), sh
    for sh in ('ksPerPixel', 'ksTyres', 'smGlass', ''):
        assert not pac._is_multimap_shader(sh), sh

    for sh in ('ksWindscreen', 'ksWindscreenFX', 'smGlass', 'smGlass_ext'):
        assert pac._is_windscreen_shader(sh), sh
    for sh in ('ksPerPixel', 'smCarPaint', ''):
        assert not pac._is_windscreen_shader(sh), sh

    for sh in ('ksTyres', 'ksTyresFX'):
        assert pac._is_tyre_shader(sh), sh
    for sh in ('ksPerPixel', 'smCarPaint', ''):
        assert not pac._is_tyre_shader(sh), sh

    for sh in ('ksPerPixelAT', 'ksPerPixelAT_NM', 'stPerPixelAT', 'nePerPixelAT_NM', 'ksPerPixelMultiMap_AT'):
        assert pac._AT_SHADER.search(sh), sh
    for sh in ('ksPerPixel', 'ksWater', 'ksPerPixelFlat', 'smCarPaint'):
        assert not pac._AT_SHADER.search(sh), sh

    # Graded txMaps alpha + patterned diffuse/detail to exercise metal_mask, auto_spec, finish_map, weave_map
    def grad_maps(size):
        arr = np.full((size[1], size[0], 4), 200, np.uint8)
        arr[:, :size[0] // 2, 3] = 40
        arr[:, size[0] // 2:, 3] = 240
        return arr

    def pattern_tex(size):
        arr = np.zeros((size[1], size[0], 4), np.uint8)
        arr[:, :size[0] // 2] = (200, 40, 40, 100)
        arr[:, size[0] // 2:] = (40, 40, 200, 220)
        return arr

    src = {
        'diff.png': _png_bytes(pattern_tex, (8, 8)),
        'det.png': _png_bytes(pattern_tex, (8, 8)),
        'maps.png': _png_bytes(grad_maps, (8, 8)),
        'at.png': _png_bytes(lambda s: np.where(np.arange(s[0])[None, :, None] < 4,
                                                np.array([255, 0, 0, 0], np.uint8),
                                                np.array([0, 255, 0, 255], np.uint8)).repeat(s[1], 0), (8, 8)),
    }
    stats = pac.TexStats(src)

    m_paint = {
        'name': 'BODY_PAINT', 'shader': 'smCarPaint_chameleon', 'blend': 0, 'alpha_tested': False,
        'props': {'useDetail': 1.0, 'detailUVMultiplier': 1.0, 'ksSpecularEXP': 120.0, 'fresnelC': 0.05,
                  'fresnelMaxLevel': 0.9, 'ksDiffuse': 0.4},
        'maps': {'txDiffuse': 'diff.png', 'txDetail': 'det.png', 'txMaps': 'maps.png'},
    }
    assert pac.metal_mask(m_paint, src) is not None, 'smCarPaint should compute metal_mask'
    assert pac.detail_drawn_once(m_paint, src), 'smCarPaint should match detail_drawn_once'
    spec_p, cls_p = pac.auto_spec(m_paint, stats, {'paint': ('BODY_PAINT',)})
    assert cls_p == 'paint' and spec_p['tex'] == 'bake:BODY_PAINT', (cls_p, spec_p)
    fin_p = pac.ac_finish(m_paint, cls_p, spec_p)
    fmap, _ = pac.finish_map(m_paint, src, fin_p)
    assert fmap is not None, 'smCarPaint should produce finish_map'

    m_weave = {**m_paint, 'name': 'CARBON_TRIM', 'props': {**m_paint['props'], 'detailUVMultiplier': 8.0}}
    wmap = pac.weave_map(m_weave, src, fin_p)
    assert wmap is not None and wmap[1] == 8.0, wmap

    m_glass = {'name': 'MAT_WIN', 'shader': 'smGlass', 'blend': 0, 'alpha_tested': False,
               'props': {}, 'maps': {'txDiffuse': 'diff.png'}}
    spec_g, cls_g = pac.auto_spec(m_glass, stats, {})
    assert cls_g == 'glass' and spec_g['mode'] == 'BLEND', (cls_g, spec_g)

    m_tyre = {'name': 'MAT_RUBBER', 'shader': 'ksTyresFX', 'blend': 0, 'alpha_tested': False,
              'props': {}, 'maps': {'txDiffuse': 'diff.png'}}
    _, cls_t = pac.auto_spec(m_tyre, stats, {})
    assert cls_t == 'tyre', cls_t

    m_at = {'name': 'GRILLE', 'shader': 'stPerPixelAT', 'blend': 0, 'alpha_tested': False,
            'props': {}, 'maps': {'txDiffuse': 'at.png'}}
    spec_at, _ = pac.auto_spec(m_at, stats, {})
    assert spec_at['mode'] == 'MASK', spec_at

    # detect_windscreen with smGlass (material name does NOT match _GLASSISH)
    ws_pos = np.array([[-1.0, 0.5, 1.0], [1.0, 0.5, 1.0], [1.0, 1.5, 1.0], [-1.0, 1.5, 1.0]], np.float32)
    ws_nodes = [{
        'name': 'FRONT_PANE', 'kind': 2, 'parent': None, 'active': True, 'world': np.eye(4),
        'mesh': {'pos': ws_pos, 'nrm': np.tile([0.0, 0.0, -1.0], (4, 1)).astype(np.float32),
                 'uv': np.zeros((4, 2), np.float32), 'idx': np.array([0, 1, 2, 0, 2, 3], np.uint32),
                 'mat': 0, 'visible': True, 'renderable': True},
    }]
    ws_mats = [{'name': 'FRONT_PANE_MAT', 'shader': 'smGlass', 'blend': 1, 'alpha_tested': False, 'props': {}, 'maps': {}}]
    assert pac.detect_windscreen(ws_nodes, ws_mats, [0.0, 1.0, 0.0]) == 'FRONT_PANE_MAT'

    # detect_paint gives smCarPaint the multimap bonus and ignores ksTyresFX
    body_nodes = [
        {'name': 'BODY_MESH', 'kind': 2, 'parent': None, 'active': True, 'world': np.eye(4),
         'mesh': {'pos': ws_pos, 'nrm': np.tile([0.0, 1.0, 0.0], (4, 1)).astype(np.float32),
                  'uv': np.zeros((4, 2), np.float32), 'idx': np.array([0, 1, 2, 0, 2, 3], np.uint32),
                  'mat': 0, 'visible': True, 'renderable': True}},
        {'name': 'SPARE_TYRE', 'kind': 2, 'parent': None, 'active': True, 'world': np.eye(4),
         'mesh': {'pos': ws_pos * 2.0, 'nrm': np.tile([0.0, 1.0, 0.0], (4, 1)).astype(np.float32),
                  'uv': np.zeros((4, 2), np.float32), 'idx': np.array([0, 1, 2, 0, 2, 3], np.uint32),
                  'mat': 1, 'visible': True, 'renderable': True}},
    ]
    body_mats = [
        {'name': 'SHELL', 'shader': 'smCarPaint', 'blend': 0, 'alpha_tested': False, 'props': {}, 'maps': {}},
        {'name': 'SPARE', 'shader': 'ksTyresFX', 'blend': 0, 'alpha_tested': False, 'props': {}, 'maps': {}},
    ]
    best_paint, scores = pac.detect_paint(body_nodes, body_mats, {}, 1)
    assert best_paint == 'SHELL' and 'SPARE' not in scores, (best_paint, scores)
    body_mats_plain = [{**body_mats[0], 'shader': 'ksPerPixel'}, body_mats[1]]
    _, scores_plain = pac.detect_paint(body_nodes, body_mats_plain, {}, 1)
    assert abs(scores['SHELL'] - scores_plain['SHELL'] - 0.5) < 1e-6, (scores, scores_plain)

    # detect_tyres recognizes ksTyresFX by tyre shader even when material/node names are generic
    wheel_mats = [{'name': 'MAT_A', 'shader': 'ksTyresFX', 'blend': 0, 'alpha_tested': False, 'props': {}, 'maps': {}}]
    wheel_nodes = []
    for c, (cx, cz) in (('LF', (0.8, 1.3)), ('RF', (-0.8, 1.3)), ('LR', (0.8, -1.3)), ('RR', (-0.8, -1.3))):
        p_idx = len(wheel_nodes)
        wheel_nodes.append({'name': f'WHEEL_{c}', 'kind': 1, 'parent': None, 'active': True, 'world': np.eye(4), 'mesh': None})
        ang = np.linspace(0, 2 * np.pi, 8, endpoint=False)
        pts = np.array([[cx + dx, 0.33 + 0.33 * np.sin(a), cz + 0.33 * np.cos(a)]
                        for dx in (-0.12, 0.12) for a in ang], np.float32)
        wheel_nodes.append({'name': f'GEO_{c}', 'kind': 2, 'parent': p_idx, 'active': True, 'world': np.eye(4),
                            'mesh': {'pos': pts, 'nrm': np.zeros_like(pts), 'uv': np.zeros((len(pts), 2), np.float32),
                                     'idx': np.array([0, 1, 8], np.uint32), 'mat': 0, 'visible': True, 'renderable': True}})
    tyres_res = pac.detect_tyres(wheel_nodes, wheel_mats)
    assert all(how == 'tyre shader' for how in tyres_res['how'].values()), tyres_res['how']
    assert tyres_res['materials'] == ('MAT_A',), tyres_res['materials']


def _make_wheel_mesh(name, mat_idx, cx, cy, cz, r=0.33, hw=0.12):
    # Simple 8-vertex octagonal cylinder around X axis at (cx, cy, cz)
    ang = np.linspace(0, 2 * np.pi, 8, endpoint=False)
    pts = []
    for dx in (-hw, hw):
        for a in ang:
            pts.append([cx + dx, cy + r * np.sin(a), cz + r * np.cos(a)])
    pts = np.array(pts, np.float32)
    idx = []
    for k in range(8):
        kn = (k + 1) % 8
        idx += [k, kn, 8 + k, 8 + k, kn, 8 + kn]
    return _make_mesh_node(name, mat_idx, pts, idx=np.array(idx, np.uint16))


def test_ext_props_emissive_factor():
    """_ext_emissive_factor normalizes HDR ksEmissive values into [0, 1], omits zero/negative values, and port()
    writes emissiveFactor onto glTF materials without collapsing them into a palette."""
    assert pac._ext_emissive_factor({'ext_props': {'ksEmissive': (0.8, 0.2, 0.1)}}) == [0.8, 0.2, 0.1]
    assert pac._ext_emissive_factor({'ext_props': {'ksEmissive': (10.0, 2.0, 0.0)}}) == [1.0, 0.2, 0.0]
    assert pac._ext_emissive_factor({'ext_props': {'ksEmissive': [0.5]}}) == [0.5, 0.5, 0.5]
    assert pac._ext_emissive_factor({'ext_props': {'ksEmissive': (0.0, 0.0, 0.0)}}) is None
    assert pac._ext_emissive_factor({'ext_props': {'ksEmissive': (-1.0, 0.0, 0.0)}}) is None
    assert pac._ext_emissive_factor({}) is None

    # End-to-end port() check: flat-color emissive material keeps its emissiveFactor in the GLB
    tex = {'body.png': _png_bytes((180, 30, 30, 255)), 'tyre.png': _png_bytes((30, 30, 30, 255))}
    mats = [
        {'name': 'BODY', 'shader': 'smCarPaint', 'blend': 0, 'alpha_tested': False,
         'props': {'ksDiffuse': 0.4}, 'maps': {'txDiffuse': 'body.png'}},
        {'name': 'TYRE', 'shader': 'ksTyresFX', 'blend': 0, 'alpha_tested': False,
         'props': {'ksDiffuse': 0.4}, 'maps': {'txDiffuse': 'tyre.png'}},
        {'name': 'LED_STRIP', 'shader': 'ksPerPixel', 'blend': 0, 'alpha_tested': False,
         'props': {'ksDiffuse': 0.4}, 'maps': {}},
    ]
    body_tri = np.array([[-0.8, 0.4, -1.5], [0.8, 0.4, -1.5], [0.8, 0.4, 1.5], [-0.8, 0.4, 1.5]], np.float32)
    led_tri = np.array([[-0.2, 0.7, 1.5], [0.2, 0.7, 1.5], [0.2, 0.8, 1.5]], np.float32)
    wheels = [
        _make_transform_node('WHEEL_LF', [_make_wheel_mesh('TYRE_LF', 1, 0.8, 0.33, 1.3)]),
        _make_transform_node('WHEEL_RF', [_make_wheel_mesh('TYRE_RF', 1, -0.8, 0.33, 1.3)]),
        _make_transform_node('WHEEL_LR', [_make_wheel_mesh('TYRE_LR', 1, 0.8, 0.33, -1.3)]),
        _make_transform_node('WHEEL_RR', [_make_wheel_mesh('TYRE_RR', 1, -0.8, 0.33, -1.3)]),
    ]
    root = _make_transform_node('ROOT', [
        _make_mesh_node('BODY_GEO', 0, body_tri, idx=[0, 1, 2, 0, 2, 3]),
        _make_mesh_node('LED_GEO', 2, led_tri, idx=[0, 1, 2]),
        *wheels,
    ])
    with tempfile.TemporaryDirectory() as tmp:
        os.makedirs(os.path.join(tmp, 'data'))
        os.makedirs(os.path.join(tmp, 'skins', '00_default'))
        open(os.path.join(tmp, 'data', 'car.ini'), 'w').write('[GRAPHICS]\nDRIVEREYES=0.0,1.0,0.0\n')
        kn5_path = os.path.join(tmp, 'car.kn5')
        open(kn5_path, 'wb').write(_make_kn5(tex, mats, root))
        loaded = pac.read_kn5(kn5_path)
        loaded[1][2]['ext_props'] = {'ksEmissive': (10.0, 2.0, 0.0)}
        data = pac.read_car_data(tmp)
        preset = pac.auto_preset(tmp, loaded, data, 'car.kn5')
        preset['driver'] = False
        preset['rim_blur'] = False
        out_glb = os.path.join(tmp, 'out.glb')
        with contextlib.redirect_stdout(io.StringIO()):
            pac.port(tmp, out_glb, preset, '00_default', 'car.kn5', 256, 128, 128, 85, loaded=loaded)
        j = _read_glb_json(out_glb)
    led_gm = next((m for m in j['materials'] if 'LED_STRIP' in (m.get('extras') or {}).get('kn5', ())), None)
    assert led_gm is not None, j['materials']
    assert led_gm.get('emissiveFactor') == [1.0, 0.2, 0.0], led_gm


def test_ext_config_livery_reload_and_skin_shader_replacements():
    """apply_kn5_extensions reapplies ext:* textures and shader overrides on a reloaded KN5, and export_auto_skins
    exports ext:* liveries with per-skin shader replacements without mutating the shared materials list."""
    # Patterned diffuse & detail so multimap bakes `bake:BODY`
    def checker(c1, c2):
        def fn(size):
            arr = np.zeros((size[1], size[0], 4), np.uint8)
            arr[:, :size[0] // 2] = c1
            arr[:, size[0] // 2:] = c2
            return arr
        return fn

    base_diff = _png_bytes(checker((200, 40, 40, 128), (180, 30, 30, 128)), (8, 8))
    ext_det = _png_bytes(checker((240, 240, 240, 255), (80, 80, 80, 255)), (8, 8))
    skin1_diff = _png_bytes(checker((40, 80, 220, 128), (30, 60, 200, 128)), (8, 8))

    tex = {'body.png': base_diff, 'tyre.png': _png_bytes((30, 30, 30, 255))}
    mats = [
        {'name': 'BODY', 'shader': 'ksPerPixel', 'blend': 0, 'alpha_tested': False,
         'props': {'ksDiffuse': 0.4, 'useDetail': 1.0, 'detailUVMultiplier': 1.0},
         'maps': {'txDiffuse': 'body.png'}},
        {'name': 'TYRE', 'shader': 'ksTyres', 'blend': 0, 'alpha_tested': False,
         'props': {'ksDiffuse': 0.4}, 'maps': {'txDiffuse': 'tyre.png'}},
    ]
    body_tri = np.array([[-0.8, 0.4, -1.5], [0.8, 0.4, -1.5], [0.8, 0.4, 1.5], [-0.8, 0.4, 1.5]], np.float32)
    root = _make_transform_node('ROOT', [
        _make_mesh_node('BODY_GEO', 0, body_tri, idx=[0, 1, 2, 0, 2, 3]),
        _make_transform_node('WHEEL_LF', [_make_wheel_mesh('TYRE_LF', 1, 0.8, 0.33, 1.3)]),
        _make_transform_node('WHEEL_RF', [_make_wheel_mesh('TYRE_RF', 1, -0.8, 0.33, 1.3)]),
        _make_transform_node('WHEEL_LR', [_make_wheel_mesh('TYRE_LR', 1, 0.8, 0.33, -1.3)]),
        _make_transform_node('WHEEL_RR', [_make_wheel_mesh('TYRE_RR', 1, -0.8, 0.33, -1.3)]),
    ])
    with tempfile.TemporaryDirectory() as tmp:
        os.makedirs(os.path.join(tmp, 'data'))
        os.makedirs(os.path.join(tmp, 'extension'))
        os.makedirs(os.path.join(tmp, 'skins', '00_default'))
        os.makedirs(os.path.join(tmp, 'skins', '01_alt'))
        os.makedirs(os.path.join(tmp, 'skins', '02_prop_only'))
        open(os.path.join(tmp, 'data', 'car.ini'), 'w').write('[GRAPHICS]\nDRIVEREYES=0.0,1.0,0.0\n')
        open(os.path.join(tmp, 'extension', 'ext_detail.png'), 'wb').write(ext_det)
        open(os.path.join(tmp, 'extension', 'ext_config.ini'), 'w').write(
            '[SHADER_REPLACEMENT_0]\n'
            'MATERIALS = BODY\n'
            'SHADER = smCarPaint\n'
            'RESOURCE_0 = txDetail, ext_detail.png\n'
        )
        open(os.path.join(tmp, 'skins', '01_alt', 'body.png'), 'wb').write(skin1_diff)
        open(os.path.join(tmp, 'skins', '02_prop_only', 'ext_config.ini'), 'w').write(
            '[SHADER_REPLACEMENT_0]\n'
            'MATERIALS = BODY\n'
            'PROP_0 = detailUVMultiplier, 2\n'
        )
        kn5_path = os.path.join(tmp, 'car.kn5')
        open(kn5_path, 'wb').write(_make_kn5(tex, mats, root))

        # Reload raw KN5 and reapply extensions
        reloaded = pac.read_kn5(kn5_path)
        data = pac.read_car_data(tmp)
        pac.apply_kn5_extensions(tmp, 'car.kn5', data, *reloaded, skin=None, apply_shaders=True, verbose=False)
        textures, materials, _ = reloaded
        assert 'ext:ext_detail.png' in textures, list(textures.keys())
        body_mat = next(m for m in materials if m['name'] == 'BODY')
        assert body_mat['shader'] == 'smCarPaint', body_mat['shader']
        assert body_mat['maps']['txDetail'] == 'ext:ext_detail.png', body_mat['maps']

        orig_uvm = body_mat['props']['detailUVMultiplier']
        preset = {
            'auto': True,
            'paint': ('BODY',),
            'skin_textures': ('body.png',),
            'default_skin': '00_default',
        }
        skin_files = {'BODY': ('paint.jpg', 'bake:BODY')}
        skins_out = os.path.join(tmp, 'out_skins')
        with contextlib.redirect_stdout(io.StringIO()):
            listing = pac.export_auto_skins(tmp, preset, textures, materials, skin_files, skins_out, 128, 85, '00_default')

        # Shared materials dict must not have been mutated by 02_prop_only's ext_config.ini
        assert body_mat['props']['detailUVMultiplier'] == orig_uvm, body_mat['props']
        by_id = {e['id']: e for e in listing}
        assert 'paint.jpg' in by_id['01_alt']['files'], by_id
        assert 'paint.jpg' in by_id['02_prop_only']['files'], by_id
        assert os.path.isfile(os.path.join(skins_out, '01_alt', 'paint.jpg'))
        assert os.path.isfile(os.path.join(skins_out, '02_prop_only', 'paint.jpg'))


TESTS = [
    test_csp_shader_helpers,
    test_ext_props_emissive_factor,
    test_ext_config_livery_reload_and_skin_shader_replacements,
]

if __name__ == '__main__':
    failed = 0
    for t in TESTS:
        try:
            t()
            print('PASS', t.__name__)
        except AssertionError as e:
            failed += 1
            print('FAIL', t.__name__, e)
    print(f'{failed} failed' if failed else 'all passed')
    sys.exit(1 if failed else 0)
