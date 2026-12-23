"""
Checks of the converters' helpers on small made-up inputs, so they run without any mod source or model:

    python -P scripts/tracks/selftest.py
"""
import contextlib
import io
import json
import math
import os
import struct
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import cv2  # noqa: E402
import numpy as np  # noqa: E402

import build_track as bt  # noqa: E402
import centreline as cl  # noqa: E402
import glbio  # noqa: E402
import glbwrite  # noqa: E402
from surface import Raster  # noqa: E402


class Glb:
    """A GLB put together by hand: arrays go into one buffer, each with its own view"""

    def __init__(self):
        self.j = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': []}], 'nodes': [], 'meshes': [],
                  'accessors': [], 'bufferViews': [], 'materials': []}
        self.bin = bytearray()

    def view(self, arr, target=None):
        while len(self.bin) % 4:
            self.bin += b'\0'
        v = {'buffer': 0, 'byteOffset': len(self.bin), 'byteLength': arr.nbytes}
        if target:
            v['target'] = target
        self.j['bufferViews'].append(v)
        self.bin += arr.tobytes()
        return len(self.j['bufferViews']) - 1

    def accessor(self, arr, typ, target=None):
        comp = {np.dtype(np.float32): 5126, np.dtype(np.uint32): 5125, np.dtype(np.uint16): 5123}[arr.dtype]
        a = {'bufferView': self.view(arr, target), 'componentType': comp, 'count': len(arr), 'type': typ}
        if typ == 'VEC3':
            a['min'] = arr.min(0).tolist()
            a['max'] = arr.max(0).tolist()
        self.j['accessors'].append(a)
        return len(self.j['accessors']) - 1

    def mesh(self, name, V, F, material):
        prim = {'attributes': {'POSITION': self.accessor(np.asarray(V, np.float32), 'VEC3', 34962)},
                'indices': self.accessor(np.asarray(F, np.uint32).reshape(-1), 'SCALAR', 34963), 'material': material}
        self.j['meshes'].append({'name': name, 'primitives': [prim]})
        self.j['nodes'].append({'name': name, 'mesh': len(self.j['meshes']) - 1})
        self.j['scenes'][0]['nodes'].append(len(self.j['nodes']) - 1)
        return prim

    def save(self, path):
        self.j['buffers'] = [{'byteLength': len(self.bin)}]
        js = json.dumps(self.j).encode()
        js += b' ' * ((4 - len(js) % 4) % 4)
        bn = bytes(self.bin) + b'\0' * ((4 - len(self.bin) % 4) % 4)
        with open(path, 'wb') as f:
            f.write(struct.pack('<III', 0x46546C67, 2, 28 + len(js) + len(bn)))
            f.write(struct.pack('<II', len(js), 0x4E4F534A) + js)
            f.write(struct.pack('<II', len(bn), 0x004E4942) + bn)


def oval_masks(apart):
    """A narrow oval's masks: straights `apart` m apart (the start one on z = 0), 12 m wide, and a road-only apron
    beside the start"""
    R = Raster(np.array([-200.0, -200.0]), np.array([200.0, 200.0]), 0.5)
    trace = R.zeros()
    rad = apart / 2
    pts = [[x, 0.0] for x in np.linspace(-100, 100, 201)]
    pts += [[100 + rad * np.sin(a), rad - rad * np.cos(a)] for a in np.linspace(0, np.pi, 60)[1:]]
    pts += [[x, apart] for x in np.linspace(100, -100, 201)[1:]]
    pts += [[-100 - rad * np.sin(a), rad + rad * np.cos(a)] for a in np.linspace(0, np.pi, 60)[1:-1]]
    cv2.polylines(trace, [np.round(R.to_px(np.array(pts))).astype(np.int32)], True, 255, 24)
    road = trace.copy()
    apron = np.round(R.to_px(np.array([[-30, -6], [30, -6], [30, -11], [-30, -11]]))).astype(np.int32)
    cv2.fillConvexPoly(road, apron, 255)
    return R, trace, road


def test_route_start_cut():
    """With no waypoints the road is cut across the start. The cut ends 3 m past the paving, also with `bridgeCost`
    (every cell finite), so the back straight 40 m away stays open and the lap is routed on the road"""
    for apart in (40.0, 120.0):
        R, trace, road = oval_masks(apart)
        for bridge in (None, 400):
            path = cl.route(R, trace, road, [0.0, 0.0], [10.0, 0.0], [], bridge_cost=bridge)
            on_road = (R.sample(road, path) > 0).mean()
            assert on_road > 0.99, f'straights {apart} m apart, bridgeCost {bridge}: {on_road:.0%} of the route on the road'


def stadium(r0, half, n=2000):
    """A stadium's centre line driven anticlockwise seen from above (left turns, the outside on the right): straights
    on z = -r0 and z = r0 from x = -half to half. Returns its points, their right vectors and the distance along it"""
    L1, La = 2 * half, np.pi * r0
    s = np.linspace(0, 2 * L1 + 2 * La, n, endpoint=False)
    P, T = np.empty((n, 2)), np.empty((n, 2))
    for i, v in enumerate(s):
        if v < L1:
            P[i], T[i] = (half - v, -r0), (-1, 0)
        elif v < L1 + La:
            a = (v - L1) / r0
            P[i], T[i] = (-half - r0 * np.sin(a), -r0 * np.cos(a)), (-np.cos(a), np.sin(a))
        elif v < 2 * L1 + La:
            P[i], T[i] = (-half + v - L1 - La, r0), (1, 0)
        else:
            a = (v - 2 * L1 - La) / r0
            P[i], T[i] = (half + r0 * np.sin(a), r0 * np.cos(a)), (np.cos(a), -np.sin(a))
    return P, np.stack([-T[:, 1], T[:, 0]], 1), s


def band(P, Rt, a, b, keep=None):
    """Quads round the loop P between two lines, each (offset to the right, height); `keep` the quads to make"""
    n = len(P)
    V = np.empty((2 * n, 3))
    for k, (o, y) in enumerate((a, b)):
        V[k::2] = np.column_stack([P[:, 0] + Rt[:, 0] * o, np.full(n, y), P[:, 1] + Rt[:, 1] * o])
    i = np.nonzero(np.ones(n, bool) if keep is None else keep)[0]
    j = (i + 1) % n
    return V, np.stack([2 * i, 2 * j, 2 * i + 1, 2 * i + 1, 2 * j, 2 * j + 1], 1)


def quad_tris(V, F):
    """band's quads as triangles (n, 3, 3), both halves of each: V[F] alone gives six corners a row, and TriSoup and
    the wall rays read only the first three"""
    return V[F].reshape(-1, 3, 3)


def test_wall_lane_oval():
    """build_track.py on an oval with `wallLaneWidthM`: 24 m paving, the outside wall flush with its edge and a 30 m
    hole in that wall. The lane is laid off the wall all round (across the hole too), and the model is scaled so the
    lane, the lap the circuit gets, matches `realLengthM`"""
    r0, half, real = 120.0, 200.0, 1680.0
    P, Rt, s = stadium(r0, half)
    hole = (s > 2 * half + np.pi * r0 + 150) & (s < 2 * half + np.pi * r0 + 180)
    g = Glb()
    g.j['materials'] = [{'name': name, 'pbrMetallicRoughness': {'baseColorFactor': rgb + [1.0]}}
                        for name, rgb in (('asphalt', [0.25] * 3), ('wall', [0.6] * 3), ('grass', [0.2, 0.5, 0.15]))]
    g.mesh('Road', *band(P, Rt, (-12.0, 0.0), (12.0, 0.0)), 0)
    g.mesh('Wall', *band(P, Rt, (12.0, 0.0), (12.0, 1.2), keep=~hole), 1)
    g.mesh('GrassIn', *band(P, Rt, (-40.0, -0.02), (-12.0, -0.02)), 2)
    g.mesh('GrassOut', *band(P, Rt, (12.0, -0.02), (40.0, -0.02)), 2)
    with tempfile.TemporaryDirectory() as tmp:
        g.save(os.path.join(tmp, 'oval.glb'))
        cfg = {'src': os.path.join(tmp, 'oval.glb'), 'trace': [0], 'start': [0.0, -r0], 'ahead': [-10.0, -r0],
               'realLengthM': real, 'wallLaneWidthM': 10.0, 'kerb': [], 'cornerKerbs': False, 'name': 'Oval',
               'layout': 'Oval', 'country': '', 'city': '',
               'credit': {'title': '', 'author': '', 'url': '', 'short': None, 'license': '', 'licenseUrl': ''}}
        with open(os.path.join(tmp, 'tracks.json'), 'w', encoding='utf-8') as f:
            json.dump({'oval': cfg}, f)
        # the build reads its settings next to itself and writes under the repository: both in the temporary folder
        saved = bt.HERE, bt.ROOT, sys.argv
        bt.HERE, bt.ROOT, sys.argv = tmp, tmp, ['build_track.py', 'oval', '--no-glb', '--no-line-opt']
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                bt.main()
        finally:
            bt.HERE, bt.ROOT, sys.argv = saved
        with open(os.path.join(tmp, 'public', 'tracks', 'oval', 'track_data.json'), encoding='utf-8') as f:
            d = json.load(f)
    m = d['metadata']
    assert abs(m['lengthMeters'] / real - 1) < 0.012, f"lap {m['lengthMeters']} m, official {real} m"
    # in the model's own units, the lane's distance from the stadium's spine stays within the wall raster's steps all
    # round the lap (a wall distance of 0 m across the hole put the lane over 4 m left there)
    xz = (np.array([q['p'] for q in d['samples']]) - np.array(m['modelOffset']))[:, [0, 2]] / m['modelScale']
    dist = np.hypot(np.maximum(np.abs(xz[:, 0]) - half, 0.0), xz[:, 1])
    assert dist.max() - dist.min() < 2.5, f'lane {dist.min() - r0:.1f}..{dist.max() - r0:.1f} m right of the centre line'


def read_accessor(j, b, ai):
    """An accessor's values, sparse ones applied"""
    a = j['accessors'][ai]
    n = glbio.NC[a['type']]
    out = glbio.acc(j, b, ai).copy() if 'bufferView' in a else np.zeros((a['count'], n), glbio.CT[a['componentType']])
    sp = a.get('sparse')
    if sp:
        def part(p, dt, k):
            bv = j['bufferViews'][p['bufferView']]
            o = bv.get('byteOffset', 0) + p.get('byteOffset', 0)
            return np.frombuffer(b, dt, sp['count'] * k, o).reshape(sp['count'], k)
        idx = part(sp['indices'], glbio.CT[sp['indices']['componentType']], 1)[:, 0]
        out[idx] = part(sp['values'], glbio.CT[a['componentType']], n)
    return out


def test_glb_sparse_accessors():
    """glbwrite.write_track_glb keeps a sparse accessor's indices and values with it (a morph target's, with and
    without a base view)"""
    g = Glb()
    V = np.array([[0, 0, 0], [10, 0, 0], [0, 0, 10], [10, 0, 10]], np.float32)
    prim = g.mesh('Ramp', V, [0, 1, 2, 2, 1, 3], 0)
    g.j['materials'] = [{'name': 'grey'}]
    targets = []
    for base in (None, np.full((4, 3), 0.25, np.float32)):
        ai = g.accessor(base, 'VEC3') if base is not None else None
        a = g.j['accessors'][ai] if ai is not None else {'componentType': 5126, 'count': 4, 'type': 'VEC3'}
        a['sparse'] = {'count': 2,
                       'indices': {'bufferView': g.view(np.array([1, 3], np.uint16)), 'componentType': 5123},
                       'values': {'bufferView': g.view(np.array([[0, 1, 0], [0, 2, 0]], np.float32))}}
        if ai is None:
            g.j['accessors'].append(a)
            ai = len(g.j['accessors']) - 1
        targets.append({'POSITION': ai})
    prim['targets'] = targets
    want = [[[0, 0, 0], [0, 1, 0], [0, 0, 0], [0, 2, 0]], [[.25] * 3, [0, 1, 0], [.25] * 3, [0, 2, 0]]]
    with tempfile.TemporaryDirectory() as tmp:
        g.save(os.path.join(tmp, 'in.glb'))
        j, b = glbio.load(os.path.join(tmp, 'in.glb'))
        glbwrite.write_track_glb(j, b, 1.0, np.zeros(3), [], os.path.join(tmp, 'out.glb'), log=lambda *a: None)
        j2, b2 = glbio.load(os.path.join(tmp, 'out.glb'))
    pr = next(m for m in j2['meshes'] if m.get('name') == 'Ramp')['primitives'][0]
    for k, tg in enumerate(pr['targets']):
        sp = j2['accessors'][tg['POSITION']]['sparse']
        for part in ('indices', 'values'):
            assert sp[part]['bufferView'] < len(j2['bufferViews']), f'target {k}: sparse {part} view out of range'
        got = read_accessor(j2, b2, tg['POSITION'])
        assert np.allclose(got, want[k]), f'target {k}: {got.tolist()}'


def test_turn_names_over_the_start_line():
    """apply_turn_names with a sections.ini section that runs over the start line (IN 0.95, OUT 0.06 of a 4 km lap):
    the corner 30 m past the line, in the middle of it, takes its name, and a corner half a lap away does not"""
    import port_ac_track as pat
    with tempfile.TemporaryDirectory() as tmp:
        with open(os.path.join(tmp, 'sections.ini'), 'w', encoding='utf-8') as f:
            f.write('[SECTION_0]\nIN=0.95\nOUT=0.06\nTEXT=Start Curve\n\n[SECTION_1]\nIN=0.20\nOUT=0.25\nTEXT=Hairpin\n')
        turns = [{'number': k + 1, 'sApprox': sa, 'name': f'Turn {k + 1}', 'complexName': f'Turn {k + 1}'}
                 for k, sa in enumerate((30, 900, 2010, 3900))]
        got = [t['name'] for t in pat.apply_turn_names(turns, tmp, 4000.0, {})]
    assert got == ['Start Curve', 'Hairpin', 'Turn 3', 'Start Curve'], got


def test_carry_previous_lines():
    """A build without the optimiser keeps the previous build's lines when the centreline has as many samples, and
    says it did, so they don't get the street hairpin margin again; otherwise it leaves the new data as it is"""
    import port_ac_track as pat

    def build(n, ro):
        return {'metadata': {}, 'samples': [{'ro': ro, 'v': 100.0} for _ in range(n)]}
    prev = build(4, 1.5)
    prev['metadata']['lapTime'] = 61.2
    for s in prev['samples']:
        s['roGt3'] = 0.5
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'track_data.json')
        with contextlib.redirect_stdout(io.StringIO()):
            missing = pat.carry_previous_lines(path, build(4, 0.0))
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(prev, f)
            other = build(5, 0.0)
            moved = pat.carry_previous_lines(path, other)
            same = build(4, 0.0)
            kept = pat.carry_previous_lines(path, same)
    assert not missing and not moved and kept, (missing, moved, kept)
    assert all(s['ro'] == 0.0 and 'roGt3' not in s for s in other['samples']) and 'lapTime' not in other['metadata']
    assert all(s['ro'] == 1.5 and s['roGt3'] == 0.5 for s in same['samples']) and same['metadata']['lapTime'] == 61.2


def test_road_profile_height():
    """The road keeps its crossfall out to its edge however low the ground beside it lies; past the edge it eases down
    to that ground; a column comes in smoothly as the road widens past it; inside the road the profile is plain
    interpolation between its columns"""
    import build_track as bt
    lat = np.array(bt.LAT)
    plane = list(-0.02 * lat)
    ditch = plane[:]
    ditch[7] = plane[7] - 1.0  # 8 m right: a ditch
    # inside the road's outermost column, plain interpolation
    for x in (-4.0, -1.0, 0.0, 2.0, 4.9):
        assert abs(bt.road_profile_height(ditch, 6.5, x) - float(np.interp(x, lat, ditch))) < 1e-12, x
    # the edge and the metres before it stay on the road's plane
    for x in (5.5, 6.0, 6.5):
        assert abs(bt.road_profile_height(ditch, 6.5, x) - (-0.02 * x)) < 1e-9, x
    # past the edge, down to the ditch at its column
    past = [bt.road_profile_height(ditch, 6.5, x) for x in (6.5, 7.0, 7.5, 8.0)]
    assert all(b < a for a, b in zip(past, past[1:])) and abs(past[-1] - ditch[7]) < 1e-9, past
    # widening past the ditch's column: no step at the edge, and once the column is 0.5 m inside it is road
    hws = np.arange(7.0, 9.0, 0.001)
    edge = np.array([bt.road_profile_height(ditch, h, h) for h in hws])
    assert np.abs(np.diff(edge)).max() < 0.005, np.abs(np.diff(edge)).max()
    h = 8.6
    assert abs(bt.road_profile_height(ditch, h, h) - (ditch[7] + (ditch[7] - ditch[6]) / 3.0 * (h - 8.0))) < 1e-9
    # a narrow road (a 4 m country lane) leans on its centre and 2.5 m columns only
    assert abs(bt.road_profile_height(ditch, 2.0, 2.0) - float(np.interp(2.0, lat, ditch))) < 1e-12


def test_subdivide_twisted_road():
    """A road strip whose crossfall grows 2 % a row: its quads twist, and the cut one keeps every small quad under the
    limit, lies on the bilinear patches (its edges the strip's own) and covers the same area, facing the same way"""
    n, ncol = 6, 7
    V = np.zeros((n, ncol, 3))
    for i in range(n):
        for c in range(ncol):
            lat = -10 + c * 20 / 6
            V[i, c] = (lat, 0.02 * i * lat, i * 5.0)
    P = V.reshape(-1, 3)
    F = []
    for i in range(n - 2):  # the last interval missing, as a skipped stretch leaves it
        for c in range(ncol - 1):
            v00, v01, v10, v11 = i * ncol + c, i * ncol + c + 1, (i + 1) * ncol + c, (i + 1) * ncol + c + 1
            F += [v00, v10, v01, v01, v10, v11]
    F = np.array(F, np.uint32)
    P2, F2 = bt.subdivide_twisted_road(P, F, ncol, 0.005)
    T0, T2 = P[F.reshape(-1, 3)], P2[F2.reshape(-1, 3)]
    assert np.abs(P2[:, 1] - 0.02 * (P2[:, 2] / 5) * P2[:, 0]).max() < 1e-9
    fn0 = np.cross(T0[:, 1] - T0[:, 0], T0[:, 2] - T0[:, 0])
    fn2 = np.cross(T2[:, 1] - T2[:, 0], T2[:, 2] - T2[:, 0])
    assert (fn0[:, 1] > 0).all() == (fn2[:, 1] > 0).all()
    area = lambda fn: 0.5 * np.linalg.norm(fn, axis=1).sum()
    assert abs(area(fn0) - area(fn2)) < 0.05, (area(fn0), area(fn2))
    # nothing drawn over the missing interval
    assert T2[:, :, 2].max() <= (n - 2) * 5.0 + 1e-9
    # each small quad (two triangles) twists less than the limit
    Q = T2.reshape(-1, 2, 3, 3)
    a, b, c, d = Q[:, 0, 0], Q[:, 0, 2], Q[:, 0, 1], Q[:, 1, 2]  # v00, v01, v10, v11
    assert np.abs(a[:, 1] - b[:, 1] - c[:, 1] + d[:, 1]).max() <= 0.005 + 1e-9


def test_upsample_rows():
    """A circle of radius 40 m sampled every ~5 m, heights a parabola along it: the cut rows lie on the circle (the
    chords between the samples sag 8 cm inside it), face across it, keep the samples where they were, and their heights
    follow the parabola closer than straight lines between the samples do"""
    R = 40.0
    n = int(2 * np.pi * R / 5)
    a = np.linspace(0, 2 * np.pi, n, endpoint=False)
    xz = np.stack([R * np.cos(a), R * np.sin(a)], 1)
    rgt = cl.rights(cl.tangents(xz))
    h = lambda ang: 0.5 * np.sin(ang) ** 2
    yprof = np.tile(h(a)[:, None], (1, 9))
    z2 = np.zeros((n, 2))
    out = bt.upsample_rows(4, xz, rgt, yprof, np.full(n, 12.0), np.zeros(n), np.zeros(n, bool), np.zeros(n, bool),
                           z2, z2, z2 + 10, np.zeros((n, 2), bool), np.zeros((n, 2), bool))
    xz_u, rgt_u, yprof_u = out[0], out[1], out[2]
    r = np.linalg.norm(xz_u, axis=1)
    assert np.abs(r - R).max() < 1e-3, np.abs(r - R).max()
    assert np.abs(np.einsum('ij,ij->i', rgt_u, xz_u / r[:, None])).min() > 0.9999
    assert np.einsum('ij,ij->i', rgt_u[::4], rgt).min() > 0.99
    assert np.allclose(xz_u[::4], xz) and np.allclose(yprof_u[::4], yprof)
    ang = np.arctan2(xz_u[:, 1], xz_u[:, 0])
    lin = np.repeat(yprof[:, 0], 4) + (np.roll(yprof[:, 0], -1) - yprof[:, 0]).repeat(4) * np.tile(np.arange(4) / 4, n)
    assert np.abs(yprof_u[:, 0] - h(ang)).max() < 0.3 * np.abs(lin - h(ang)).max()
    assert len(out[10]) == 4 * n and out[10].dtype == bool


def test_recentre_wide_road():
    """A 12 m stadium whose bottom straight widens asymmetrically to 24 m (bowing +12 m right): default `recentre`
    rejects the wide stretch as a merge apron, while `max_width_ratio=2.2, max_local_ratio=2.2` centres it between
    the wide edges; `refine_ac_width` with `max_w=26.0` tracks the 24 m width instead of clipping at 22 m"""
    import port_ac_track as pat
    from surface import TriSoup

    P, Rt, s = stadium(120.0, 200.0, n=600)
    # Widen the first straight smoothly from 12 m (-6..+6) to 24 m (-6..+18) over s in [100, 300]
    t = np.clip(np.minimum((s - 100.0) / 30.0, (300.0 - s) / 30.0), 0.0, 1.0)
    ramp = t * t * (3.0 - 2.0 * t)
    oL = np.full(len(P), -6.0)
    oR = 6.0 + 12.0 * ramp
    n = len(P)
    V = np.empty((2 * n, 3))
    V[0::2] = np.column_stack([P[:, 0] + Rt[:, 0] * oL, np.zeros(n), P[:, 1] + Rt[:, 1] * oL])
    V[1::2] = np.column_stack([P[:, 0] + Rt[:, 0] * oR, np.zeros(n), P[:, 1] + Rt[:, 1] * oR])
    i = np.arange(n)
    j = (i + 1) % n
    F = np.stack([2 * i, 2 * j, 2 * i + 1, 2 * i + 1, 2 * j, 2 * j + 1], 1).reshape(-1, 3)
    T = V[F]

    R, _, road = cl.build_masks(T, np.zeros(len(T), np.int32), [0], [])
    xz, L = cl.resample_closed(P, 5.0)
    ds = L / len(xz)
    # Default ratios reject the 24 m wide stretch (keeps line near the original spine, z ≈ -120)
    xz_def = cl.recentre(R, road, xz, ds, iters=2, max_shift=3.0, keep_radius=True)
    # Raised ratios accept the 24 m stretch and move the centreline +6 m right (z ≈ -126 on the bottom straight)
    xz_wide = cl.recentre(R, road, xz, ds, iters=3, max_shift=3.0, keep_radius=True,
                          max_width_ratio=2.2, max_local_ratio=2.2)
    mid_def = xz_def[(np.abs(xz_def[:, 0]) < 30.0) & (xz_def[:, 1] < 0)]
    mid_wide = xz_wide[(np.abs(xz_wide[:, 0]) < 30.0) & (xz_wide[:, 1] < 0)]
    # Default ratios reject everything past ~15.4 m so the centreline stalls 3+ m short of the wide stretch's centre
    assert mid_def[:, 1].mean() > -123.0, mid_def[:, 1].mean()
    assert abs(mid_wide[:, 1].mean() - (-126.0)) < 0.6, mid_wide[:, 1].mean()

    # refine_ac_width tracks the 24 m width when max_w=26.0 (instead of clipping at 22.0)
    soup = TriSoup(T, np.ones(len(T), np.int32), np.zeros((len(T), 3), np.uint8))
    rgt_w = cl.rights(cl.tangents(xz_wide))
    w_init = np.where((np.abs(xz_wide[:, 0]) < 80.0) & (xz_wide[:, 1] < 0), 23.0, 12.0)
    w_ref, _ = pat.refine_ac_width(soup, {1}, {2}, xz_wide, rgt_w, np.zeros(len(xz_wide)), np.zeros(len(xz_wide)),
                                   w_init, 8.5, 26.0, med_samples=3, smooth_sigma=0.8)
    wide_sel = (np.abs(xz_wide[:, 0]) < 30.0) & (xz_wide[:, 1] < 0)
    assert abs(w_ref[wide_sel].mean() - 24.0) < 0.6, w_ref[wide_sel].mean()


def test_erp_texture_warnings():
    """decode_surface_pil logs a warning with format code and dimensions before returning None."""
    import extract_erp_track as erp

    # decode_surface_pil logs warning with format code and size before returning None
    hdr = struct.pack('<7I', 0, 0, 99, 256, 128, 0, 0)
    data = b'\x00' * 16
    tbuf = io.BytesIO(hdr + data)
    frags = [
        (b'hdr ', 0, len(hdr), 0, 0, len(hdr)),
        (b'dat ', len(hdr), len(data), 0, 0, len(data)),
    ]
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        im = erp.decode_surface_pil(tbuf, 0, frags)
    assert im is None
    msg = out.getvalue()
    assert 'fmt=99' in msg and '256x128' in msg, msg


def _write_synthetic_erp(path, resources):
    """Write a minimal uncompressed ERPK v3 archive from [(res_id, res_type, [frag_bytes, ...]), ...]."""
    info = bytearray()
    res_data = bytearray()
    info.extend(struct.pack('<II', len(resources), 0))
    for res_id, res_type, frag_blobs in resources:
        id_b = res_id.encode('utf-8') + b'\x00'
        rt_b = res_type.encode('utf-8').ljust(16, b'\x00')[:16]
        entry = bytearray()
        entry.extend(struct.pack('<H', len(id_b)))
        entry.extend(id_b)
        entry.extend(rt_b)
        entry.extend(struct.pack('<IB', 0, len(frag_blobs)))
        for fb in frag_blobs:
            foff = len(res_data)
            res_data.extend(fb)
            entry.extend(struct.pack('<4sQQIBQ', b'temp', foff, len(fb), 0, 0, len(fb)))
        entry.extend(b'\x00' * 16)  # hash
        info.extend(struct.pack('<I', len(entry)))
        info.extend(entry)

    info_off = 48
    res_off = info_off + len(info)
    header = b'ERPK' + struct.pack('<IQQQQQ', 3, 0, info_off, len(info), res_off, 0)
    with open(path, 'wb') as f:
        f.write(header)
        f.write(info)
        f.write(res_data)


def test_erp_profile_and_extraction():
    """Qiddiya defaults apply only to 'qiddiya'; non-Qiddiya tracks use neutral defaults, support --profile
    overrides, handle missing optional pit splines cleanly, preserve the mod-only prefix filter, and log
    skipped unsupported texture counts."""
    import extract_erp_track as erp

    q_prof = erp.load_profile('qiddiya')
    assert 'v12s_asphalt_d' in q_prof['surfaces']['road']
    assert 'v12s_roaddark_d' in q_prof['surfaces']['pit_lane']
    assert q_prof['settings']['name'] == 'Qiddiya Speed Park'

    n_prof = erp.load_profile('monza')
    assert n_prof['surfaces']['road'] == () and n_prof['surfaces']['pit_lane'] == ()
    assert n_prof['settings']['name'] == 'Monza'
    assert n_prof['settings']['country'] == ''
    assert 'nightLighting' not in n_prof['settings'] and 'turns_override' not in n_prof['settings']
    assert erp.classify_texture('v12s_asphalt_d.tif', surfaces=n_prof['surfaces']) == 'Scenery'

    # Build a minimal synthetic ERPK v3 archive for a non-Qiddiya track without pit_1
    spline_blob = (
        b'TrackSpaceSpline\x00name\x00custom_main\x00'
        b'position\x000.0, 0.0, 0.0\x00'
        b'position\x0010.0, 0.0, 0.0\x00'
        b'position\x0010.0, 0.0, 10.0\x00'
        b'position\x000.0, 0.0, 10.0\x00'
    )
    pos = np.array([[0, 0, 0], [5, 0, 0], [0, 0, 5]], dtype=np.float32).tobytes()
    ib_hdr = struct.pack('<II', 0, 2) + struct.pack('<I', 3)
    ib_dat = np.array([0, 1, 2], dtype=np.uint16).tobytes()
    bad_tex_hdr = struct.pack('<7I', 0, 0, 99, 64, 32, 0, 0)
    bad_tex_dat = b'\x00' * 16

    resources = [
        ('eaid://environment_package/tracks/monza/ai/monza_ai_track.trackspacespline', 'TrackSpaceSpline', [spline_blob]),
        ('eaid://environment_package/tracks/monza/materials/mnz_mat_road.material', 'GfxMaterialRes',
         [b'eaid://shader/road.shader\x00eaid://environment_package/tracks/monza/textures/monza_asphalt.tif\x00']),
        ('eaid://environment_package/tracks/monza/materials/base_mat_road.material', 'GfxMaterialRes',
         [b'eaid://shader/road.shader\x00eaid://environment_package/tracks/monza/textures/base_asphalt.tif\x00']),
        ('eaid://environment_package/tracks/monza/textures/monza_asphalt.tif.image', 'GfxSurfaceRes',
         [bad_tex_hdr, bad_tex_dat]),
        ('eaid://environment_package/tracks/monza/objects/road_chunk.emb', 'GfxMatBindRes',
         [b'eaid://environment_package/tracks/monza/materials/mnz_mat_road.material\x00']),
        ('eaid://environment_package/tracks/monza/objects/idf/road_chunk.idf?lod=all&vb=0', 'GfxVertexBuf',
         [b'\x00' * 16, pos]),
        ('eaid://environment_package/tracks/monza/objects/idf/road_chunk.idf?lod=all&ib=0', 'GfxIndexBuf',
         [ib_hdr, ib_dat]),
        ('eaid://environment_package/tracks/monza/objects/base_chunk.emb', 'GfxMatBindRes',
         [b'eaid://environment_package/tracks/monza/materials/base_mat_road.material\x00']),
        ('eaid://environment_package/tracks/monza/objects/idf/base_chunk.idf?lod=all&vb=0', 'GfxVertexBuf',
         [b'\x00' * 16, pos]),
        ('eaid://environment_package/tracks/monza/objects/idf/base_chunk.idf?lod=all&ib=0', 'GfxIndexBuf',
         [ib_hdr, ib_dat]),
    ]

    with tempfile.TemporaryDirectory() as tmp:
        erp_path = os.path.join(tmp, 'monza.erp')
        prof_path = os.path.join(tmp, 'monza_profile.json')
        out_glb = os.path.join(tmp, 'monza.glb')
        out_settings = os.path.join(tmp, 'monza.json')
        _write_synthetic_erp(erp_path, resources)
        with open(prof_path, 'w', encoding='utf-8') as pf:
            json.dump({
                'mat_prefix': 'mnz_mat_',
                'splines': {'main': 'custom_main', 'pit': None},
                'surfaces': {'road': ['monza_asphalt']},
                'settings': {
                    'name': 'Autodromo Nazionale Monza',
                    'country': 'Italy',
                    'city': 'Monza',
                },
            }, pf)

        saved_argv = sys.argv
        sys.argv = [
            'extract_erp_track.py',
            '--erp', erp_path,
            '--track', 'monza',
            '--profile', prof_path,
            '--out-glb', out_glb,
            '--out-settings', out_settings,
            '--no-simplify',
        ]
        out = io.StringIO()
        try:
            with contextlib.redirect_stdout(out):
                erp.main()
        finally:
            sys.argv = saved_argv

        log_text = out.getvalue()
        assert 'fmt=99' in log_text and '64x32' in log_text, log_text
        assert '1 unsupported skipped' in log_text, log_text

        with open(out_settings, encoding='utf-8') as sf:
            settings = json.load(sf)
        assert settings['name'] == 'Autodromo Nazionale Monza', settings
        assert settings['country'] == 'Italy' and settings['city'] == 'Monza', settings
        assert 'nightLighting' not in settings and 'turns_override' not in settings, settings

        j, _b = glbio.load(out_glb)
        mesh_names = {m['name'] for m in j['meshes']}
        assert 'Road_001_monza_asphalt' in mesh_names, mesh_names
        assert 'Track_Centreline' in mesh_names, mesh_names
        assert 'Track_PitLane' not in mesh_names, mesh_names
        assert not any('base_asphalt' in name for name in mesh_names), mesh_names


def _pack_kn5_str(s):
    b = s.encode('utf-8')
    return struct.pack('<i', len(b)) + b


def _make_minimal_kn5(textures_raw, mat_name='MAT_A', shader='ksPerPixel'):
    """Build a minimal valid KN5 v6 binary with arbitrary raw texture section bytes, 1 material, and 1 transform node."""
    buf = bytearray(b'sc6969')
    buf += struct.pack('<ii', 6, 0)  # version 6 + unknown int
    buf += textures_raw
    # 1 material: name, shader, blend=0, alpha_tested=0, int=0, 0 props, 0 maps
    buf += struct.pack('<i', 1)
    buf += _pack_kn5_str(mat_name) + _pack_kn5_str(shader)
    buf += struct.pack('<BBi', 0, 0, 0)
    buf += struct.pack('<ii', 0, 0)
    # 1 transform node (kind=1): name, 0 children, active=1, 4x4 identity float32 matrix
    buf += struct.pack('<i', 1) + _pack_kn5_str('ROOT') + struct.pack('<iB', 0, 1)
    buf += np.eye(4, dtype=np.float32).tobytes()
    return bytes(buf)


def test_read_kn5_full_empty_texture_record():
    """read_kn5_full skips a 4-byte zero texture record when followed by a valid texture record or material header."""
    import port_ac_track as pat
    from PIL import Image

    png_buf = io.BytesIO()
    Image.new('RGBA', (2, 2), (10, 20, 30, 255)).save(png_buf, 'PNG')
    png_bytes = png_buf.getvalue()

    # Case 1: count=2, first entry is 4 zero bytes, second is a valid texture record
    tex_sec_1 = (
        struct.pack('<i', 2)
        + b'\x00\x00\x00\x00'
        + struct.pack('<i', 1) + _pack_kn5_str('a.png') + struct.pack('<i', len(png_bytes)) + png_bytes
    )
    # Case 2: count=1, single entry is 4 zero bytes followed directly by material section
    tex_sec_2 = struct.pack('<i', 1) + b'\x00\x00\x00\x00'

    with tempfile.TemporaryDirectory() as tmp:
        p1 = os.path.join(tmp, 'empty_then_tex.kn5')
        p2 = os.path.join(tmp, 'empty_then_mat.kn5')
        open(p1, 'wb').write(_make_minimal_kn5(tex_sec_1))
        open(p2, 'wb').write(_make_minimal_kn5(tex_sec_2))

        t1, m1, n1 = pat.read_kn5_full(p1)
        assert list(t1.keys()) == ['a.png'] and t1['a.png'] == png_bytes, list(t1.keys())
        assert len(m1) == 1 and m1[0]['name'] == 'MAT_A' and len(n1) == 1

        t2, m2, n2 = pat.read_kn5_full(p2)
        assert t2 == {}, t2
        assert len(m2) == 1 and m2[0]['name'] == 'MAT_A' and len(n2) == 1


def test_kn5_draw_distances():
    """A kn5's mesh carries the distances it is drawn between (lodIn, lodOut, after its material): read_kn5_full gives
    them, and drawn_near leaves out a mesh drawn only from afar (Spa's coarse terrain, its lodIn 680 m, cut through
    the road up close) and keeps one drawn from 0 m"""
    import port_ac_track as pat

    def mesh_node(name, lod_in, lod_out):
        v = np.zeros((3, 11), np.float32)
        v[1, 0], v[2, 2] = 1.0, 1.0
        return (struct.pack('<i', 2) + _pack_kn5_str(name) + struct.pack('<iB', 0, 1)
                + struct.pack('<BBB', 1, 1, 0) + struct.pack('<i', 3) + v.tobytes()
                + struct.pack('<i', 3) + np.array([0, 1, 2], '<u2').tobytes()
                + struct.pack('<ii', 0, 0) + struct.pack('<ff', lod_in, lod_out)
                + b'\0' * 16 + struct.pack('<B', 1))

    buf = bytearray(_make_minimal_kn5(struct.pack('<i', 0)))
    # the root gets two children, a mesh drawn near and one drawn only past 680 m
    root = _pack_kn5_str('ROOT') + struct.pack('<iB', 0, 1)
    at = bytes(buf).index(root)
    buf[at:at + len(root)] = _pack_kn5_str('ROOT') + struct.pack('<iB', 2, 1)
    buf += mesh_node('near', 0.0, 500.0) + mesh_node('far', 680.0, 1800.0)
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'lods.kn5')
        open(path, 'wb').write(bytes(buf))
        _, _, nodes = pat.read_kn5_full(path)
    meshes = {n['name']: n['mesh'] for n in nodes if n['mesh'] is not None}
    assert set(meshes) == {'near', 'far'}, [n['name'] for n in nodes]
    assert (meshes['near']['lod_in'], meshes['near']['lod_out']) == (0.0, 500.0)
    assert (meshes['far']['lod_in'], meshes['far']['lod_out']) == (680.0, 1800.0)
    assert pat.drawn_near(meshes['near']) and not pat.drawn_near(meshes['far'])
    assert pat.drawn_near({})


def _make_dds_header(w, h, pfflags, fourcc=b'\x00\x00\x00\x00', bitcount=0, masks=(0, 0, 0, 0)):
    hdr = bytearray(128)
    hdr[0:4] = b'DDS '
    struct.pack_into('<III', hdr, 4, 124, 0x1007, h)
    struct.pack_into('<I', hdr, 16, w)
    struct.pack_into('<II', hdr, 76, 32, pfflags)
    if isinstance(fourcc, int):
        struct.pack_into('<I', hdr, 84, fourcc)
    else:
        hdr[84:88] = fourcc
    struct.pack_into('<IIIII', hdr, 88, bitcount, *masks)
    return bytes(hdr)


def test_decode_dds_and_png_fallbacks():
    """decode_rgba, encode_webp_tex, and mod_texture_webp handle uncompressed RGB DDS, wide float DDS, DX10
    BGRA/BGRX DDS, and PNGs with corrupt ancillary chunks, while keeping mid-grey fallback for corrupt bytes."""
    import port_ac_track as pat
    from PIL import Image

    # 1. Uncompressed A8R8G8B8 DDS (2x2)
    dds_rgb_hdr = _make_dds_header(2, 2, 0x41, bitcount=32, masks=(0x00FF0000, 0x0000FF00, 0x000000FF, 0xFF000000))
    # Pixel in little-endian BGRA byte order for A8R8G8B8: R=200, G=100, B=50, A=128
    px_argb = struct.pack('<I', (128 << 24) | (200 << 16) | (100 << 8) | 50) * 4
    im_rgb = pat.decode_rgba(dds_rgb_hdr + px_argb)
    assert im_rgb.size == (2, 2) and im_rgb.getpixel((0, 0)) == (200, 100, 50, 128), im_rgb.getpixel((0, 0))

    # 2. Wide float DX10 DDS (DXGI format 2: R32G32B32A32_FLOAT)
    dds_dx10_hdr = _make_dds_header(2, 2, 0x4, fourcc=b'DX10') + struct.pack('<IIIII', 2, 3, 0, 1, 0)
    px_f32 = np.tile(np.array([1.0, 0.5, 0.0, 0.5], dtype='<f4'), (2, 2, 1)).tobytes()
    im_wide = pat.decode_rgba(dds_dx10_hdr + px_f32)
    assert im_wide.size == (2, 2) and im_wide.getpixel((0, 0))[0] == 255 and im_wide.getpixel((0, 0))[2] == 0

    # 3. DX10 BGRA (87) and BGRX (88)
    dds_bgra = _make_dds_header(2, 2, 0x4, fourcc=b'DX10') + struct.pack('<IIIII', 87, 3, 0, 1, 0) + bytes([10, 20, 30, 40]) * 4
    im_bgra = pat.decode_rgba(dds_bgra)
    assert im_bgra.getpixel((0, 0)) == (30, 20, 10, 40), im_bgra.getpixel((0, 0))
    dds_bgrx = _make_dds_header(2, 2, 0x4, fourcc=b'DX10') + struct.pack('<IIIII', 88, 3, 0, 1, 0) + bytes([10, 20, 30, 40]) * 4
    im_bgrx = pat.decode_rgba(dds_bgrx)
    assert im_bgrx.getpixel((0, 0)) == (30, 20, 10, 255), im_bgrx.getpixel((0, 0))

    # 4. PNG with corrupt iCCP chunk (bad zlib/CRC) rejected by Pillow, decoded by _decode_png_bare
    base_buf = io.BytesIO()
    Image.new('RGBA', (2, 2), (40, 80, 120, 255)).save(base_buf, 'PNG')
    raw_png = base_buf.getvalue()
    # Inject a corrupt iCCP chunk right after IHDR (8 + 25 = 33 bytes)
    bad_iccp_data = b'bad\x00\x00\x78\x9c\xff\xff\xff\xff'
    bad_iccp = struct.pack('>I4s', len(bad_iccp_data), b'iCCP') + bad_iccp_data + b'\x00\x00\x00\x00'
    corrupt_iccp_png = raw_png[:33] + bad_iccp + raw_png[33:]
    im_bare = pat.decode_rgba(corrupt_iccp_png)
    assert im_bare.size == (2, 2) and im_bare.getpixel((0, 0)) == (40, 80, 120, 255), im_bare.getpixel((0, 0))

    # 5. encode_webp_tex and mod_texture_webp succeed on fallback inputs
    for sample in (dds_rgb_hdr + px_argb, dds_dx10_hdr + px_f32, dds_bgra, corrupt_iccp_png):
        webp, problem = pat.mod_texture_webp(sample, True, 256)
        assert problem is None and len(webp) > 0, (problem, len(webp))

    # 6. Truly corrupt bytes still fail decode_rgba and produce 4x4 mid-grey WebP in mod_texture_webp
    raised = False
    try:
        pat.decode_rgba(b'definitely-not-an-image')
    except Exception:
        raised = True
    assert raised, 'expected decode_rgba to raise on corrupt bytes'
    grey_webp, problem = pat.mod_texture_webp(b'definitely-not-an-image', False, 256)
    assert problem is not None, 'expected problem string for corrupt texture'
    grey_im = Image.open(io.BytesIO(grey_webp)).convert('RGB')
    assert grey_im.size == (4, 4) and grey_im.getpixel((0, 0)) == (128, 128, 128), (grey_im.size, grey_im.getpixel((0, 0)))


def test_alpha_test_shader_regex():
    """_is_at_shader matches Kunos and CSP alpha-test shaders and excludes ksWater and ksPerPixelFlat."""
    import port_ac_track as pat

    for sh in ('ksPerPixelAT', 'ksPerPixelAT_NM', 'stPerPixelAT', 'nePerPixelAT_NM',
               'ksPerPixelMultiMap_AT', 'ksPerPixelMultiMap_AT_NMDetail'):
        assert pat._is_at_shader(sh), f'expected alpha-test match for {sh}'
    for sh in ('ksWater', 'ksPerPixelFlat', 'ksPerPixel', 'ksPerPixelMultiMap', 'smWaterSurface', ''):
        assert not pat._is_at_shader(sh), f'unexpected alpha-test match for {sh}'


def test_ac_mod_entry_ini_and_models():
    """ac_mod_entry reads CP1252 and lowercase-key INIs, resolves case-mismatched models INIs and folder KN5s, and
    keeps transformed-only placements when no untransformed model is listed"""
    import ac_mod_entry as ame

    with tempfile.TemporaryDirectory() as root:
        src = os.path.join(root, 'mytrack')
        os.makedirs(os.path.join(src, 'data'))
        with open(os.path.join(src, 'MyTrack.KN5'), 'wb') as f:
            f.write(b'sc6969')
        with open(os.path.join(src, 'Extra.KN5'), 'wb') as f:
            f.write(b'sc6969')

        # No models INI: <folder>.kn5 resolves case-insensitively via on_disk
        kn5, ini, _, placed = ame.models(src, '')
        assert kn5 == ['MyTrack.KN5'] and ini is None and placed == [], (kn5, ini, placed)

        # Case-mismatched MODELS_GP.INI with CP1252 comment and lowercase keys
        ini_bytes = '; Nürburgring\n[model_0]\nfile=mytrack.kn5\nposition=0,0,0\nrotation=0,0,0\n'.encode('cp1252')
        with open(os.path.join(src, 'MODELS_GP.INI'), 'wb') as f:
            f.write(ini_bytes)
        kn5, ini, _, placed = ame.models(src, 'gp')
        assert kn5 == ['MyTrack.KN5'] and ini == 'MODELS_GP.INI' and placed == [], (kn5, ini, placed)

        # Transformed-only placements: out is empty, placed is non-empty and must be returned
        placed_ini = '[MODEL_0]\nfile=extra.kn5\nposition=10,2,5\nrotation=0,90,0\n'.encode('cp1252')
        with open(os.path.join(src, 'MODELS_PLACED.INI'), 'wb') as f:
            f.write(placed_ini)
        kn5, ini, _, placed = ame.models(src, 'placed')
        assert kn5 == [] and ini == 'MODELS_PLACED.INI', (kn5, ini, placed)
        assert placed == [{'file': 'Extra.KN5', 'position': [10.0, 2.0, 5.0], 'rotation': [0.0, 90.0, 0.0]}], placed

        # CP1252 surfaces.ini with lowercase keys for surface_overrides and surface_keys
        surf_bytes = (
            '; Nürburgring surfaces\n'
            '[SURFACE_0]\nkey=shldr\nfriction=0.96\nis_valid_track=1\nis_pitlane=0\n'
            '[SURFACE_1]\nkey=pitbox\nfriction=0.95\nis_valid_track=1\nis_pitlane=1\n'
        ).encode('cp1252')
        with open(os.path.join(src, 'data', 'surfaces.ini'), 'wb') as f:
            f.write(surf_bytes)
        overrides, _, _ = ame.surface_overrides(os.path.join(src, 'data'), lambda _: None)
        by_key = {rx: kind for rx, kind in overrides}
        assert any('SHLDR' in rx and kind == 'road' for rx, kind in by_key.items()), overrides
        assert any('PITBOX' in rx and kind == 'pit' for rx, kind in by_key.items()), overrides
        keys = ame.surface_keys(os.path.join(src, 'data'))
        assert keys == [['SHLDR', True, False], ['PITBOX', True, True]], keys


def test_ac_mod_entry_zip_aip_lane():
    """lane_shape extracts .ai data from ZIP-wrapped .aip lanes and returns None on malformed ZIPs"""
    import zipfile
    import ac_mod_entry as ame

    n = 24
    raw_ai = bytearray(struct.pack('<4i', 7, n, 0, 0))
    for i in range(n):
        ang = 2 * np.pi * i / n
        raw_ai += struct.pack('<4fi', float(50 * np.cos(ang)), 0.0, float(50 * np.sin(ang)), float(i * 10), i)

    with tempfile.TemporaryDirectory() as src:
        ai_dir = os.path.join(src, 'ai')
        os.makedirs(ai_dir)
        aip = os.path.join(ai_dir, 'fast_lane.aip')
        with zipfile.ZipFile(aip, 'w') as z:
            z.writestr('fast_lane.ai', bytes(raw_ai))
        got = ame.lane_shape(src, '')
        assert got is not None and len(got[0]) == n and got[1] > 250.0, got

        # Valid ZIP with no .ai entry -> None
        with zipfile.ZipFile(aip, 'w') as z:
            z.writestr('readme.txt', b'no lane here')
        assert ame.lane_shape(src, '') is None

        # Malformed ZIP -> None
        with open(aip, 'wb') as f:
            f.write(b'PK\x03\x04corrupted_zip_payload')
        assert ame.lane_shape(src, '') is None


def test_optimise_lines_validation_and_no_shell():
    """optimise_lines validates track_id and edge_m (rejecting strings, booleans, non-finite and negative values)
    and invokes subprocess.Popen with an argument list and shell=False; load_settings rejects bad lineMarginM early"""
    import subprocess
    from unittest import mock
    import build_blender_track as bbt

    with tempfile.TemporaryDirectory() as tmp:
        canary = os.path.join(tmp, 'canary')
        for bad_edge in (f'0.5; touch {canary} #', '1.4', True, False, float('nan'), float('inf'), float('-inf'), -0.1, []):
            try:
                bt.optimise_lines('nonexistent_verify_track', bad_edge, light=True)
                raise AssertionError(f'expected ValueError for edge_m={bad_edge!r}')
            except ValueError:
                pass
        assert not os.path.exists(canary), 'canary file must not be created'

        for bad_id in ('bad;id', '../track', 'Upper', '', 123, None):
            try:
                bt.optimise_lines(bad_id, 1.4, light=True)
                raise AssertionError(f'expected ValueError for track_id={bad_id!r}')
            except ValueError:
                pass

        calls = []

        class FakeProc:
            stdout = iter(['Wrote line\n'])
            returncode = 0

            def wait(self):
                return 0

        def fake_popen(cmd, **kwargs):
            calls.append((cmd, kwargs))
            return FakeProc()

        with mock.patch.object(subprocess, 'Popen', side_effect=fake_popen):
            with contextlib.redirect_stdout(io.StringIO()):
                bt.optimise_lines('sample_track', 1.4, light=True)
                bt.optimise_lines('sample_track', None, light=False)

        assert len(calls) == 4, len(calls)
        for cmd, kwargs in calls:
            assert isinstance(cmd, list), f'expected list cmd, got {type(cmd)}'
            assert kwargs.get('shell') is False, f'expected shell=False, got {kwargs.get("shell")!r}'
        assert '--edge' in calls[0][0] and calls[0][0][calls[0][0].index('--edge') + 1] == '1.4', calls[0][0]
        assert '--edge' not in calls[2][0], calls[2][0]

        # load_settings rejects invalid lineMarginM and accepts valid numeric / null values
        good_path = os.path.join(tmp, 'good.json')
        with open(good_path, 'w', encoding='utf-8') as f:
            json.dump({'name': 'Test', 'lineMarginM': 1.4}, f)
        with contextlib.redirect_stdout(io.StringIO()):
            assert bbt.load_settings('test_track', good_path)['lineMarginM'] == 1.4

        for bad_edge in ('0.5; id', True, -1.0):
            bad_path = os.path.join(tmp, 'bad.json')
            with open(bad_path, 'w', encoding='utf-8') as f:
                json.dump({'name': 'Test', 'lineMarginM': bad_edge}, f)
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    bbt.load_settings('test_track', bad_path)
                raise AssertionError(f'expected SystemExit for lineMarginM={bad_edge!r}')
            except SystemExit:
                pass

        # ac_mod_entry.auto_entry rejects invalid lineMarginM in settings overrides
        import ac_mod_entry as ame
        mod_dir = os.path.join(tmp, 'ac_mod')
        os.makedirs(os.path.join(mod_dir, 'ai'))
        os.makedirs(os.path.join(mod_dir, 'ui'))
        with open(os.path.join(mod_dir, 'ai', 'fast_lane.ai'), 'wb') as f:
            f.write(b'\x00' * 16)
        with open(os.path.join(mod_dir, 'track.kn5'), 'wb') as f:
            f.write(b'sc6969')
        with open(os.path.join(mod_dir, 'ui', 'ui_track.json'), 'w', encoding='utf-8') as f:
            json.dump({'name': 'Test Ring'}, f)
        assert ame.auto_entry('test_ring', mod_dir, settings=good_path)['lineMarginM'] == 1.4
        try:
            ame.auto_entry('test_ring', mod_dir, settings=bad_path)
            raise AssertionError('expected EntryError for invalid lineMarginM')
        except ame.EntryError:
            pass


def test_physics_patch_path_containment():
    """port_ac_track.apply_physics_patch only opens relative paths canonically contained inside scripts/tracks/patches/
    and raises ValueError without leaking host paths for absolute paths, .. traversals, symlinks outside, and bad types"""
    import port_ac_track as pat

    with tempfile.TemporaryDirectory() as tmp:
        patches_dir = os.path.join(tmp, 'scripts', 'tracks', 'patches')
        os.makedirs(patches_dir, exist_ok=True)
        valid_patch = os.path.join(patches_dir, 'valid.json')
        with open(valid_patch, 'w', encoding='utf-8') as f:
            json.dump({'nodes': {}}, f)
        outside_file = os.path.join(tmp, 'outside.json')
        with open(outside_file, 'w', encoding='utf-8') as f:
            json.dump({'nodes': {}}, f)
        escape_link = os.path.join(patches_dir, 'escape.json')
        os.symlink(outside_file, escape_link)

        saved_root = pat.ROOT
        pat.ROOT = tmp
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                pat.apply_physics_patch([], 'scripts/tracks/patches/valid.json')

            bad_inputs = [
                '/etc/passwd',
                outside_file,
                valid_patch,
                '../outside.json',
                'scripts/tracks/patches/../../../outside.json',
                'scripts/tracks/patches/escape.json',
                'scripts/tracks/patches',
                '',
                None,
                123,
                ['scripts/tracks/patches/valid.json'],
            ]
            for bad in bad_inputs:
                try:
                    pat.apply_physics_patch([], bad)
                    raise AssertionError(f'expected ValueError for {bad!r}')
                except ValueError as exc:
                    assert tmp not in str(exc), f'error message leaked host path: {exc!r}'
        finally:
            pat.ROOT = saved_root


def test_ai_sides_where_road():
    """A 12 m stadium (-6..+6) whose bottom straight widens to 24 m (-6..+18), its lane 4 m left of the centre line
    with fast_lane.ai's side distances to the road's edges, and on the top straight a side 30 m long (past the road):
    the lane's own centre is used where its edges lie on the road (+6 m on the wide stretch, 0 elsewhere), and the
    filtered lane (here 4 m right of the lane, the 12 m road's centre) stands where they don't"""
    import port_ac_track as pat

    P, Rt, s = stadium(120.0, 200.0, n=2400)
    t = np.clip(np.minimum((s - 100.0) / 30.0, (300.0 - s) / 30.0), 0.0, 1.0)
    oR = 6.0 + 12.0 * t * t * (3.0 - 2.0 * t)
    V, F = band(P, Rt, (-6.0, 0.0), (0.0, 0.0))
    T = V[F]
    n = len(P)
    V2 = np.empty((2 * n, 3))
    V2[0::2] = np.column_stack([P[:, 0], np.zeros(n), P[:, 1]])
    V2[1::2] = np.column_stack([P[:, 0] + Rt[:, 0] * oR, np.zeros(n), P[:, 1] + Rt[:, 1] * oR])
    T = np.concatenate([T, V2[F]])
    R, _, road = cl.build_masks(T, np.zeros(len(T), np.int32), [0], [])
    lane = P - Rt * 4.0
    junk = (s > 2 * 400.0 + np.pi * 120.0 + 100) & (s < 2 * 400.0 + np.pi * 120.0 + 300)
    ai = {'xz': lane, 'rgt': Rt, 'left': np.full(n, 2.0), 'right': np.where(junk, 30.0, oR + 4.0),
          'shift': np.full(n, 4.0), 'width': np.full(n, 12.0), 'wrap': True}
    with contextlib.redirect_stdout(io.StringIO()):
        xz, w = pat.ai_sides_where_road(R, road, ai)
    off = np.einsum('ij,ij->i', xz - P, Rt)
    wide = (s > 150) & (s < 250)
    assert np.abs(off[wide] - 6.0).max() < 0.3, off[wide].min()
    assert np.abs(w[wide] - 24.0).max() < 0.6, w[wide].min()
    plain = (s > 400) & (s < 700)
    assert np.abs(off[plain]).max() < 0.3, np.abs(off[plain]).max()
    mid_junk = (s > 2 * 400.0 + np.pi * 120.0 + 130) & (s < 2 * 400.0 + np.pi * 120.0 + 270)
    assert np.abs(off[mid_junk]).max() < 0.05 and np.abs(w[mid_junk] - 12.0).max() < 0.05, off[mid_junk].max()


def test_walls_off_paving():
    """Barriers with none of the mod's walls near, put 25 m right of a 12 m road, stand on another road beside it
    (20..32 m right) along the bottom straight: they move to 1 m past that road; where a bend's limit (28 m) is
    nearer than its far edge they are left open; where one of the mod's walls stands across it (29 m) they stand
    at that wall. The left side's barriers, on no paving, stay"""
    import port_ac_track as pat
    from surface import TriSoup

    P, Rt, s = stadium(120.0, 200.0, n=1600)
    other = s < 400.0
    road = [band(P, Rt, (-6.0, 0.0), (6.0, 0.0)), band(P, Rt, (20.0, 0.0), (32.0, 0.0), keep=other)]
    T = np.concatenate([quad_tris(V, F) for V, F in road])
    soup = TriSoup(T, np.zeros(len(T), np.int32), np.zeros((len(T), 3), np.uint8))
    own = (s > 250.0) & (s < 300.0)
    Vw, Fw = band(P, Rt, (29.0, 0.0), (29.0, 1.5), keep=own)
    T_wall = quad_tris(Vw, Fw)
    sel = np.arange(0, len(P), 4)
    xz, rgt, s5 = P[sel], Rt[sel], s[sel]
    n = len(xz)
    wall = np.column_stack([np.full(n, 10.0), np.full(n, 25.0)])
    hit = np.zeros((n, 2), bool)
    opened = np.zeros((n, 2), bool)
    lim = np.full((n, 2), 1000.0)
    tight = (s5 > 100.0) & (s5 < 150.0)
    lim[tight, 1] = 28.0
    with contextlib.redirect_stdout(io.StringIO()):
        pat.walls_off_paving(wall, hit, opened, np.zeros((n, 2), bool), lim, 45.0, soup, {0}, T_wall, xz, rgt,
                             np.zeros(n), np.zeros(n), True)
    assert (wall[:, 0] == 10.0).all() and not opened[:, 0].any()
    beside = other[sel] & ~tight & ~own[sel] & (s5 > 5.0) & (s5 < 395.0)
    assert ((wall[beside, 1] > 32.4) & (wall[beside, 1] < 34.1)).all(), wall[beside, 1]
    assert not opened[beside, 1].any()
    assert opened[tight, 1].all()
    at_own = own[sel] & (s5 > 255.0) & (s5 < 295.0)
    assert (np.abs(wall[at_own, 1] - 29.0) < 0.2).all(), wall[at_own, 1]
    rest = ~other[sel] & (s5 > 405.0)
    assert (wall[rest, 1] == 25.0).all() and not opened[rest, 1].any()


def test_walls_off_paving_up_a_slope():
    """Grass beside a 12 m road climbing 6 m over the 34 m out to its edge (Spa's field inside the Bus Stop chicane,
    3.5 m above the road's camber carried out): barriers 25 m right, on that grass, move past its far edge when
    grass is a kind given, followed up the slope; with only the road given they stay"""
    import port_ac_track as pat
    from surface import TriSoup

    P, Rt, s = stadium(120.0, 200.0, n=1600)
    parts = [band(P, Rt, (-6.0, 0.0), (6.0, 0.0)), band(P, Rt, (6.0, 0.0), (40.0, 6.0), keep=s < 400.0)]
    T = np.concatenate([quad_tris(V, F) for V, F in parts])
    mats = np.concatenate([np.zeros(2 * len(parts[0][1]), np.int32), np.full(2 * len(parts[1][1]), 4, np.int32)])
    soup = TriSoup(T, mats, np.zeros((len(T), 3), np.uint8))
    sel = np.arange(0, len(P), 4)
    xz, rgt, s5 = P[sel], Rt[sel], s[sel]
    n = len(xz)
    along = (s5 > 5.0) & (s5 < 395.0)

    def run(kinds):
        wall = np.column_stack([np.full(n, 10.0), np.full(n, 25.0)])
        with contextlib.redirect_stdout(io.StringIO()):
            pat.walls_off_paving(wall, np.zeros((n, 2), bool), np.zeros((n, 2), bool), np.zeros((n, 2), bool),
                                 np.full((n, 2), 1000.0), 45.0, soup, kinds, np.zeros((0, 3, 3)), xz, rgt,
                                 np.zeros(n), np.zeros(n), True)
        return wall

    wall = run({0, 4})
    assert ((wall[along, 1] > 40.4) & (wall[along, 1] < 42.1)).all(), wall[along, 1]
    wall = run({0})
    assert (wall[along, 1] == 25.0).all(), wall[along, 1]


def test_centre_on_confirmed_road():
    """A 24 m road round a stadium with 15 m hairpins (inside edge 3 m from the turn's centre), its lane's centre 4 m
    off the road's middle toward the inside on the hairpins and 1 m on the straights, the lane's sides as wide as the
    road: the hairpins' samples move to the road's middle, the straights' stay (no tight bend there). A junction's paving
    on a hairpin's outside, part of it in the lane's sides, keeps that hairpin out"""
    import port_ac_track as pat

    r0, half = 15.0, 150.0
    P, Rt, s = stadium(r0, half, n=4000)
    L1, La = 2 * half, np.pi * r0
    arc = ((s > L1) & (s < L1 + La)) | (s > 2 * L1 + La)
    # the lane's offset from the road's middle: -4 m (inside) round the hairpins, +1 m on the straights, eased between
    # over 25 m before and after each hairpin
    total = 2 * L1 + 2 * La
    into = np.minimum.reduce([np.abs(s - c) for c in (L1, L1 + La, 2 * L1 + La, total, 0.0)])
    t = np.where(arc, 1.0, np.clip(1.0 - into / 25.0, 0.0, 1.0))
    off_lane = 1.0 - 5.0 * t * t * (3.0 - 2.0 * t)
    V, F = band(P, Rt, (-12.0, 0.0), (12.0, 0.0))
    T = V[F]

    def run(T, sides_left):
        R, _, road = cl.build_masks(T, np.zeros(len(T), np.int32), [0], [])
        off = off_lane  # the stadium's right is the turns' outside: the lane sits left, inside, on them
        lane = P + Rt * off[:, None]
        ai = {'xz': lane, 'rgt': Rt, 'left': sides_left + off, 'right': 12.0 - off, 'shift': np.zeros(len(P)),
              'width': np.full(len(P), 24.0), 'wrap': True}
        xz, _ = cl.resample_closed(lane, 5.0)
        out = pat.centre_on_confirmed_road(R, road, xz, ai)
        j = np.argmin(np.linalg.norm(P[None, :, :] - out[:, None, :], axis=2), axis=1)
        return out, np.einsum('ij,ij->i', out - P[j], Rt[j]), s[j]

    _, d, sj = run(T, np.full(len(P), 12.0))
    mid_arc = ((sj > L1 + 0.3 * La) & (sj < L1 + 0.7 * La)) | ((sj > 2 * L1 + 1.3 * La) & (sj < 2 * L1 + 1.7 * La))
    assert np.abs(d[mid_arc]).max() < 0.8, np.abs(d[mid_arc]).max()
    straight = ((sj > 0.2 * L1) & (sj < 0.8 * L1)) | ((sj > L1 + La + 0.2 * L1) & (sj < L1 + La + 0.8 * L1))
    assert np.abs(off_lane[arc] + 4.0).max() < 1e-9
    assert np.abs(d[straight] - 1.0).max() < 0.05, d[straight]

    # a junction's paving, 15 m wide, on the outside of the first hairpin and 20 m either side of it, the lane's sides
    # taking in only the hairpin's middle (as at Monza 1966's junior layout turning off): that hairpin is not
    # confirmed, the other is
    pad = (s > L1 - 20.0) & (s < L1 + La + 20.0)
    taken = (s > L1 + La / 3) & (s < L1 + 2 * La / 3)
    Vp, Fp = band(P, Rt, (12.0, 0.0), (27.0, 0.0), keep=pad)
    R, _, road = cl.build_masks(np.concatenate([T, Vp[Fp]]), np.zeros(len(T) + len(Fp), np.int32), [0], [])
    lane = P + Rt * off_lane[:, None]
    ai = {'xz': lane, 'rgt': Rt, 'left': 12.0 + off_lane, 'right': np.where(taken, 27.0, 12.0) - off_lane,
          'shift': np.zeros(len(P)), 'width': np.full(len(P), 24.0), 'wrap': True}
    xz, _ = cl.resample_closed(lane, 5.0)
    ok, _ = pat.lane_confirmed_road(R, road, xz, cl.rights(cl.tangents(xz)), ai)
    sj = s[np.argmin(np.linalg.norm(P[None, :, :] - xz[:, None, :], axis=2), axis=1)]
    assert not ok[(sj > L1) & (sj < L1 + La)].any(), sj[ok & (sj > L1) & (sj < L1 + La)]
    assert ok[(sj > 2 * L1 + 1.3 * La) & (sj < 2 * L1 + 1.7 * La)].all()


def test_wall_standing_on_its_lip():
    """Flat ground, a wall 7.6 m right whose upright face stands 1.7 m up on a steep lip of its own mesh (ny 0.66,
    left out of the rays: the top of Monza 1966's banking). Standing on the lip it is met; alone, on a lip ending
    0.5 m under its foot, or with the lip 2 m in front of it, it seems to float and is not"""
    import port_ac_track as pat

    xz = np.array([[0.0, 0.0], [5.0, 0.0], [10.0, 0.0]])
    rgt = np.array([[0.0, 1.0]] * 3)
    yc, bank = np.zeros(3), np.zeros(3)
    yprof = np.zeros((3, 9))

    def face(z0, y0, z1, y1):
        a, b, c, d = (-10.0, y0, z0), (20.0, y0, z0), (20.0, y1, z1), (-10.0, y1, z1)
        return np.array([[a, b, c], [a, c, d]])

    barrier = face(7.6, 1.7, 7.6, 4.7)
    lip = face(6.0, -0.1, 7.6, 1.7)
    short = face(6.0, -0.1, 7.6, 1.2)
    early = face(4.0, -0.1, 5.6, 1.7)
    ray = lambda T: pat.raycast_walls_3d(T, xz, rgt, yc, bank, 45.0, min_d=0.8, yprof=yprof)[:, 1]
    assert np.allclose(ray(np.concatenate([lip, barrier])), 7.6), ray(np.concatenate([lip, barrier]))
    assert np.all(ray(barrier) == 45.0)
    assert np.all(ray(np.concatenate([short, barrier])) == 45.0)
    assert np.all(ray(np.concatenate([early, barrier])) == 45.0)

def test_wall_standing_on_rising_runoff():
    """Flat road, the profile flat across its 12 m, then a paved run-off rising 1 in 10 (Spa's Bus Stop). A barrier
    30 m right standing on it (its foot 1.8 m up, where the bank's line carried on says 0) is met only with the mod's
    ground given; one floating 1.5 m over that ground is not, nor a parapet 30 m out standing on a bridge's deck 5 m
    up (more than 4 m over the guess)"""
    import port_ac_track as pat
    from surface import TriSoup

    xz = np.array([[0.0, 0.0], [5.0, 0.0], [10.0, 0.0]])
    rgt = np.array([[0.0, 1.0]] * 3)
    yc, bank, yprof = np.zeros(3), np.zeros(3), np.zeros((3, 9))
    rise = lambda z: 0.1 * (z - 12.0)

    def quad(z0, y0, z1, y1):
        a, b, c, d = (-10.0, y0, z0), (20.0, y0, z0), (20.0, y1, z1), (-10.0, y1, z1)
        return np.array([[a, b, c], [a, c, d]])

    ground = np.concatenate([quad(-12.0, 0.0, 12.0, 0.0), quad(12.0, 0.0, 40.0, rise(40.0))])
    deck = quad(26.0, 5.0, 34.0, 5.0)
    soup = TriSoup(np.concatenate([ground, deck]), np.zeros(6, np.int32), np.zeros((6, 3), np.uint8))
    ray = lambda T, sp=soup: pat.raycast_walls_3d(T, xz, rgt, yc, bank, 45.0, min_d=0.8, yprof=yprof, soup=sp)[:, 1]
    standing = quad(30.0, rise(30.0), 30.0, rise(30.0) + 1.0)
    assert np.allclose(ray(standing), 30.0), ray(standing)
    assert np.all(ray(standing, None) == 45.0)
    assert np.all(ray(quad(30.0, rise(30.0) + 1.5, 30.0, rise(30.0) + 2.5)) == 45.0)
    assert np.all(ray(quad(30.0, 5.0, 30.0, 6.0)) == 45.0)

def test_walls_past_cap():
    """A 12 m road round a stadium with run-off on its right along the bottom straight, out to 70 m for s < 250 and to
    30 m from there to 400; one of the mod's walls 55 m right for 100 < s < 350, past the 45 m cap. Rays that missed
    within the cap: over the wide run-off they meet that wall and take it (counted as hits); over the narrow one the
    ground ends before it, over ground of a kind not given (another stretch, the same wall) it isn't ground a car
    reaches, and with no wall within 75 m: they stay"""
    import port_ac_track as pat
    from surface import TriSoup

    P, Rt, s = stadium(120.0, 200.0, n=1600)
    wide, narrow = s < 250.0, (s >= 250.0) & (s < 400.0)
    other = (s > 500.0) & (s < 700.0)
    parts = [band(P, Rt, (-6.0, 0.0), (6.0, 0.0)), band(P, Rt, (6.0, 0.0), (70.0, 0.0), keep=wide),
             band(P, Rt, (6.0, 0.0), (30.0, 0.0), keep=narrow)]
    T = np.concatenate([quad_tris(V, F) for V, F in parts])
    # and ground of a kind not given, out to 70 m along another stretch with a wall 55 m out: the ray stays there too
    Vo, Fo = band(P, Rt, (6.0, 0.0), (70.0, 0.0), keep=other)
    mats = np.concatenate([np.zeros(len(T), np.int32), np.full(2 * len(Fo), 4, np.int32)])
    T = np.concatenate([T, quad_tris(Vo, Fo)])
    soup = TriSoup(T, mats, np.zeros((len(T), 3), np.uint8))
    own = ((s > 100.0) & (s < 350.0)) | other
    Vw, Fw = band(P, Rt, (55.0, 0.0), (55.0, 1.5), keep=own)
    sel = np.arange(0, len(P), 4)
    xz, rgt, s5 = P[sel], Rt[sel], s[sel]
    n = len(xz)
    wall = np.column_stack([np.full(n, 10.0), np.full(n, 45.0)])
    found = pat.walls_past_cap(wall, 45.0, quad_tris(Vw, Fw), soup, {0}, xz, rgt, np.zeros(n), np.zeros(n),
                              np.full(n, 12.0))
    take = (s5 > 105.0) & (s5 < 245.0)
    assert found[take, 1].all() and (np.abs(wall[take, 1] - 55.0) < 0.3).all(), wall[take, 1]
    stay = ((s5 > 255.0) & (s5 < 345.0)) | ((s5 > 5.0) & (s5 < 95.0)) | ((s5 > 505.0) & (s5 < 695.0))
    assert not found[stay, 1].any() and (wall[stay, 1] == 45.0).all()
    assert not found[:, 0].any() and (wall[:, 0] == 10.0).all()


def test_walls_past_cap_not_across_the_lap():
    """A 12 m road round a stadium whose straights are 40 m apart, grass on the infield between them and 6 m beyond
    the road all round, a wall of the mod's 9 m right of the road all round. From the bottom straight, the left ray
    misses within the 45 m cap; 30 m farther it crosses the infield, the lap's own top straight, and meets that
    straight's wall 49 m out, over ground all the way: it isn't taken (it is with the lap check off). Nor by the
    collider's rows (walls_round_corners)"""
    import port_ac_track as pat
    from surface import TriSoup

    r0, half = 20.0, 150.0
    P, Rt, s = stadium(r0, half, n=1600)
    straight = (s > 5.0) & (s < 2 * half - 5.0)
    parts = [band(P, Rt, (-6.0, 0.0), (6.0, 0.0)), band(P, Rt, (6.0, 0.0), (12.0, 0.0)),
             band(P, Rt, (-34.0, 0.0), (-6.0, 0.0), keep=straight)]
    mats = np.concatenate([np.zeros(2 * len(parts[0][1]), np.int32),
                           np.full(2 * (len(parts[1][1]) + len(parts[2][1])), 4, np.int32)])
    T = np.concatenate([quad_tris(V, F) for V, F in parts])
    soup = TriSoup(T, mats, np.zeros((len(T), 3), np.uint8))
    Vw, Fw = band(P, Rt, (9.0, 0.0), (9.0, 1.5))
    sel = np.arange(0, len(P), 4)
    xz, rgt, s5 = P[sel], Rt[sel], s[sel]
    n = len(xz)
    mid = (s5 > 50.0) & (s5 < 2 * half - 50.0)

    def run(width):
        wall = np.column_stack([np.full(n, 45.0), np.full(n, 9.0)])
        found = pat.walls_past_cap(wall, 45.0, quad_tris(Vw, Fw), soup, {0, 4}, xz, rgt, np.zeros(n), np.zeros(n), width)
        return wall, found

    wall, found = run(np.full(n, 12.0))
    assert not found[mid, 0].any() and (wall[mid, 0] == 45.0).all(), wall[mid, 0]
    # with no road to find (widths of 0 and less), the same rays take the far wall: the case is the lap check's
    wall, found = run(np.full(n, -2.0))
    assert found[mid, 0].all() and (np.abs(wall[mid, 0] - 49.0) < 0.3).all(), wall[mid, 0]
    # the collider's rows (4 to a sample), their samples' left walls met 45 m out: rows' own rays find the same
    # wall 49 m out, within 5 m of those, and don't take it across the lap either (do with no road to find)
    k = 4
    mid_r = (s > 50.0) & (s < 2 * half - 50.0)

    def rows(width):
        wall = np.column_stack([np.full(len(P), 45.0), np.full(len(P), 9.0)])
        none = np.zeros((len(P), 2), bool)
        pat.walls_round_corners(k, P, Rt, np.zeros(len(P)), width, wall, none, none, np.zeros(n),
                                np.column_stack([np.full(n, 45.0), np.full(n, 9.0)]), np.ones((n, 2), bool), soup,
                                {0, 4}, quad_tris(Vw, Fw))
        return wall

    wall = rows(np.full(len(P), 12.0))
    assert (wall[mid_r, 0] == 45.0).all(), wall[mid_r, 0]
    wall = rows(np.full(len(P), -2.0))
    assert (np.abs(wall[mid_r, 0] - 49.0) < 0.3).all(), wall[mid_r, 0]


def test_found_within_bends():
    """Walls found past the cap (walls_past_cap) beyond a bend's inside limit stop being hits; within it, or not
    found that way, they stay as they were"""
    import port_ac_track as pat

    wall = np.array([58.0, 58.0, 30.0, 58.0, 20.0])
    hit = np.array([True, True, True, True, True])
    found = np.array([True, True, True, False, False])
    lim = np.array([20.0, 57.5, 20.0, 20.0, 18.0])
    beyond = pat.found_within_bends(wall, hit, found, lim)
    assert beyond.tolist() == [True, False, True, False, False], beyond
    assert hit.tolist() == [False, True, False, True, True] and found.tolist() == [False, True, False, False, False]
    assert wall.tolist() == [58.0, 58.0, 30.0, 58.0, 20.0]


def test_banked_turn_limits():
    """400 samples 5 m apart of a 10 m road falling 0.05 a metre across, but for 300 m banked at 0.45 with a bowl 0.2
    m deep across it, and 25 m banked at 0.4 (too short for a banked turn), and for 300 m an embankment rising 8 m
    beside the road on the left (not the road's own crossfall). The 300 m keep their banking and bowl: their
    crossfall limit past 0.45 and their residual past the bowl's depth; everywhere else, the short stretch and the
    embankment too, the limits given stay. A road with no banked turn gets the limits given back as they were"""
    import port_ac_track as pat

    n, ds = 400, 5.0
    lat = np.array(bt.LAT)
    width = np.full(n, 10.0)
    slope = np.full(n, 0.05)
    bowl = np.zeros(n)
    slope[100:160] = 0.45
    bowl[100:160] = 0.2
    slope[300:305] = 0.4
    yprof = -slope[:, None] * lat[None, :] + bowl[:, None] * ((lat[None, :] / 5.0) ** 2 - 0.5)
    yprof[200:260, 0] += 8.0
    yprof[200:260, 1] += 4.0
    fall, res = pat.banked_turn_limits(yprof, width, ds, 0.27, 0.04)
    assert np.all(fall[105:155] >= 0.45) and np.all(fall[105:155] <= pat.BANKED_TURN_MAX_FALL), fall[105:155]
    assert np.all(res[105:155] >= 0.1), res[105:155]
    assert np.all(fall[:90] == 0.27) and np.all(fall[170:] == 0.27), (fall[:90].max(), fall[170:].max())
    assert np.all(res[:90] == 0.04) and np.all(res[170:] == 0.04)
    flat = -0.05 * np.ones((n, 1)) * lat[None, :]
    assert pat.banked_turn_limits(flat, width, ds, 0.27, 0.04) == (0.27, 0.04)


def test_wall_rays_on_a_banked_profile():
    """Three samples along x, the road banked down to the right and the ground flat 1.2 m below the centre from 5 m
    right on (an apron at a banking's foot). A wall 9 m right standing a metre tall on that apron: past the cap
    (bank 0.4) the ray judges it on the profile and meets it, where on the bank's line carried on (2 m under the
    apron there) it seemed to float, as it still does without the profile. Within the cap (bank 0.2) the profile is
    the ground too: a wall 0.4 m tall standing on the bank's line, buried under the apron, is met only without the
    profile. On the left, up the banking, a wall standing on the profile 9 m out is met by the profile's height on
    that side; so is a lip 0.4 m tall on the rim 12.4 m out, just past the profile's end, with the bank within the cap
    (the test course's bowl, steepening to its rim: on the bank's line the lip stood 2.4 m over the ground); and
    20 m out, the bank's slope carries the profile's end on: a wall standing on that line is met, one standing on
    the profile's end held flat is not, nor one 11 m out buried under the profile"""
    import port_ac_track as pat

    xz = np.array([[0.0, 0.0], [5.0, 0.0], [10.0, 0.0]])
    rgt = np.array([[0.0, 1.0]] * 3)
    yc = np.zeros(3)
    yprof = np.tile(np.array([4.8, 3.2, 2.0, 1.0, 0.0, -1.0, -1.2, -1.2, -1.2]), (3, 1))

    def quad(y0, y1):
        a, b, c, d = (-10.0, y0, 9.0), (20.0, y0, 9.0), (20.0, y1, 9.0), (-10.0, y1, 9.0)
        return np.array([[a, b, c], [a, c, d]])

    apron, low = quad(-1.2, -0.2), quad(-2.0, -1.6)
    top = quad(3.6, 4.6)
    top[:, :, 2] = -9.0
    steep, gentle = np.full(3, 0.4), np.full(3, 0.2)
    assert np.all(pat.raycast_walls_3d(apron, xz, rgt, yc, steep, 45.0, min_d=0.8)[:, 1] == 45.0)
    got = pat.raycast_walls_3d(apron, xz, rgt, yc, steep, 45.0, min_d=0.8, yprof=yprof)
    assert np.allclose(got[:, 1], 9.0), got
    got = pat.raycast_walls_3d(apron, xz, rgt, yc, gentle, 45.0, min_d=0.8, yprof=yprof)
    assert np.allclose(got[:, 1], 9.0), got
    got = pat.raycast_walls_3d(low, xz, rgt, yc, gentle, 45.0, min_d=0.8)
    assert np.allclose(got[:, 1], 9.0), got
    got = pat.raycast_walls_3d(low, xz, rgt, yc, gentle, 45.0, min_d=0.8, yprof=yprof)
    assert np.all(got[:, 1] == 45.0), got
    got = pat.raycast_walls_3d(low, xz, rgt, yc, np.array([0.4, 0.2, 0.2]), 45.0, min_d=0.8, yprof=yprof)
    assert np.all(got[:, 1] == 45.0), got
    got = pat.raycast_walls_3d(top, xz, rgt, yc, steep, 45.0, min_d=0.8, yprof=yprof)
    assert np.allclose(got[:, 0], 9.0), got

    def left(z, y0, y1):
        q = quad(y0, y1)
        q[:, :, 2] = -z
        return q

    lip = left(12.4, 4.9, 5.3)
    assert np.all(pat.raycast_walls_3d(lip, xz, rgt, yc, gentle, 45.0, min_d=0.8)[:, 0] == 45.0)
    got = pat.raycast_walls_3d(lip, xz, rgt, yc, gentle, 45.0, min_d=0.8, yprof=yprof)
    assert np.allclose(got[:, 0], 12.4), got
    carried = 4.8 + math.sin(0.2) * 8.0
    got = pat.raycast_walls_3d(left(20.0, carried, carried + 1.0), xz, rgt, yc, gentle, 45.0, min_d=0.8, yprof=yprof)
    assert np.allclose(got[:, 0], 20.0), got
    got = pat.raycast_walls_3d(left(20.0, 4.8 - 0.2, 4.8 + 0.4), xz, rgt, yc, gentle, 45.0, min_d=0.8, yprof=yprof)
    assert np.all(got[:, 0] == 45.0), got
    got = pat.raycast_walls_3d(left(11.0, 3.6, 4.2), xz, rgt, yc, gentle, 45.0, min_d=0.8, yprof=yprof)
    assert np.all(got[:, 0] == 45.0), got


def test_width_up_a_curved_bowl():
    """A straight road whose cross section curves up like a bowl's (0.2 m/m at its middle, steepening 0.024 m/m every
    metre out): AC's road from 11 m left to 12 m right, grass beyond, the importer's first width 18 m. On the
    sample's plane alone the road is lost where it rises 0.9 m over the plane (8.7 m out), and the edges stay near
    9 m; looked for on the cross profile as well, both edges move out to the road's (the right one as far as a pass
    moves it, 3 m), as on the test course's banking, whose outer lane was left out of the road"""
    import port_ac_track as pat
    from surface import TriSoup

    def y(lat):
        return 0.2 * lat + 0.012 * lat * lat

    lats = np.arange(-20.0, 20.01, 0.5)
    T, mats = [], []
    for a, b in zip(lats[:-1], lats[1:]):
        p = [(-20.0, y(a), a), (120.0, y(a), a), (120.0, y(b), b), (-20.0, y(b), b)]
        T += [[p[0], p[1], p[2]], [p[0], p[2], p[3]]]
        mats += [0 if -11.0 <= a and b <= 12.0 else 1] * 2
    soup = TriSoup(np.array(T), np.array(mats, np.int32), np.zeros((len(T), 3), np.uint8))
    n = 20
    xz = np.column_stack([np.arange(n) * 5.0, np.zeros(n)])
    rgt = np.array([[0.0, 1.0]] * n)
    yc = np.zeros(n)
    bank = np.full(n, math.asin(-0.2))
    width = np.full(n, 18.0)
    yprof = np.tile([y(v) for v in bt.LAT], (n, 1))
    _, plain = pat.refine_ac_width(soup, {0}, set(), xz, rgt, yc, bank, width, 8.5, 30.0)
    assert np.all(np.abs(plain) < 0.5), plain
    _, shift = pat.refine_ac_width(soup, {0}, set(), xz, rgt, yc, bank, width, 8.5, 30.0, yprof=yprof)
    assert np.allclose(shift[:, 0], 2.0, atol=0.3), shift[:, 0]
    assert np.allclose(shift[:, 1], 3.0, atol=0.05), shift[:, 1]


def test_leaning_wall_on_a_bowls_profile():
    """The test course's inner wall: a slope rising 2.3 m over 1 m from a kerb 12.25 m left of a bowl's centre (a face
    leaning, bt.wall_lean), the kerb on the profile's level, the bank's line (0.24) 1.5 m under it there. Met on the
    profile, at its foot; on the bank's line its foot seemed over a car's height and it was missed"""
    import port_ac_track as pat

    xz = np.array([[0.0, 0.0], [5.0, 0.0], [10.0, 0.0]])
    rgt = np.array([[0.0, 1.0]] * 3)
    yc = np.full(3, 1.4)
    bank = np.full(3, -0.24)
    yprof = np.tile([0.0, 0.14, 0.44, 0.85, 1.4, 2.06, 2.89, 4.08, 6.07], (3, 1))
    a, b, c, d = (-10.0, 0.0, -12.25), (20.0, 0.0, -12.25), (20.0, 2.3, -13.25), (-10.0, 2.3, -13.25)
    slope = np.array([[a, b, c], [a, c, d]])
    assert bt.wall_lean(slope).all()
    assert np.all(pat.raycast_walls_3d(slope, xz, rgt, yc, bank, 45.0, min_d=0.8)[:, 0] == 45.0)
    got = pat.raycast_walls_3d(slope, xz, rgt, yc, bank, 45.0, min_d=0.8, yprof=yprof)
    assert np.allclose(got[:, 0], 12.25, atol=0.1), got


def test_bands_short_of_other_road():
    """A flat stadium whose straights lie 60 m apart, 10 m wide, every row's barrier 48 m out on the inside (the
    infield) and 20 m out on the outside. Grass reaches 12 m behind a barrier: from the inside, 60 m, over the other
    straight's road. Each band now stops half way to it (29.5 m: from its edge at 5 m to where the other road's
    collider starts, 54 m), and no face of any band lies over either straight's road; the infield is still covered
    to within a few metres of the middle, and the outside's grass keeps its reach. So too with a run-off 52 m wide on
    the inside, or gravel as wide"""
    from surface import TriSoup

    P, Rt, s = stadium(30.0, 200.0, n=1100)
    n = len(P)
    T = quad_tris(*band(P, Rt, (-70.0, 0.0), (70.0, 0.0)))
    soup = TriSoup(T, np.zeros(len(T), np.int32), np.zeros((len(T), 3), np.uint8))
    z2 = np.zeros((n, 2))
    wall = np.column_stack([np.full(n, 48.0), np.full(n, 20.0)])
    lim = bt.other_road_limits(P, Rt, np.full(n, 5.0), 61.0)
    straight = np.abs(P[:, 0]) < 150
    assert np.allclose(lim[straight, 0], 29.5), lim[straight, 0]
    assert np.all(np.isinf(lim[:, 1])), lim[:, 1]
    wide = np.column_stack([np.full(n, 52.0), np.zeros(n)])
    for run, grav, kind in ((z2, z2, 'Track_Surface_Grass'), (wide, z2, 'Track_Surface_Runoff'),
                            (z2, wide, 'Track_Surface_Gravel')):
        out = bt.collider_meshes(soup, {0}, set(), P, Rt, np.zeros((n, 9)), np.full(n, 10.0), np.zeros(n),
                                 np.zeros(n, bool), np.zeros(n, bool), run, grav, wall, np.zeros(3))
        bands = {name: P_[F.reshape(-1, 3)].mean(1) for name, P_, F, _ in out
                 if name in ('Track_Surface_Grass', 'Track_Surface_Runoff', 'Track_Surface_Gravel') and len(F)}
        assert kind in bands, (kind, [o[0] for o in out])
        corners = np.concatenate([P_[F] for name, P_, F, _ in out
                                  if name in ('Track_Surface_Grass', 'Track_Surface_Runoff', 'Track_Surface_Gravel')])
        corners = corners[np.abs(corners[:, 0]) < 150]
        over = corners[(np.abs(corners[:, 2]) > 25.2) & (np.abs(corners[:, 2]) < 34.8)]
        assert len(over) == 0, (kind, over[:5])
        c = np.concatenate(list(bands.values()))
        mid = c[np.abs(c[:, 0]) < 150]
        own = bands[kind][np.abs(bands[kind][:, 0]) < 150]
        assert np.any(np.abs(own[:, 2]) < 8.0), (kind, np.abs(own[:, 2]).min())
        assert np.abs(mid[:, 2]).max() > 60.0, np.abs(mid[:, 2]).max()


def test_runoff_up_a_banking():
    """A straight 10 m wide whose ground curves up on the left as a banking does to its top (0.3 in 1 at the centre,
    steepening by 0.08 a metre), run-off from the road's edge to 9 m out. On rows whose road is the scan's own
    (scan_road) the run-off lies on the ground; on others it eases off the road's plane carried on (edge_blend), which
    the curving ground leaves more than 15 cm under it. With scan_road rows on the first half only, the run-off fades
    from one to the other along the lap, changing by no more than 6 cm a metre, and is eased again 10 m past them"""
    from surface import TriSoup

    n = 60
    P = np.column_stack([np.linspace(0.0, 59.0, n), np.zeros(n)])
    Rt = np.tile([0.0, 1.0], (n, 1))
    ground = lambda lat: np.where(np.asarray(lat) < 0.0, -0.3 * np.asarray(lat) + 0.04 * np.asarray(lat) ** 2, 0.0)
    cuts = np.arange(-14.0, 15.0, 0.5)
    T = np.concatenate([quad_tris(*band(P, Rt, (a, float(ground(a))), (b, float(ground(b)))))
                        for a, b in zip(cuts[:-1], cuts[1:])])
    soup = TriSoup(T, np.zeros(len(T), np.int32), np.zeros((len(T), 3), np.uint8))
    yprof = np.tile(ground(bt.LAT), (n, 1))
    run = np.column_stack([np.full(n, 4.0), np.zeros(n)])
    wall = np.column_stack([np.full(n, 10.0), np.full(n, 20.0)])
    z = np.zeros(n, bool)

    def corners(scan):
        out = bt.collider_meshes(soup, {0}, set(), P, Rt, yprof, np.full(n, 10.0), np.full(n, math.atan(0.3)), z, z,
                                 run, np.zeros((n, 2)), wall, np.zeros(3), edge_blend_m=(1.0, 4.0), scan_road=scan)
        V = np.concatenate([P_[F.reshape(-1)] for name, P_, F, _ in out if name == 'Track_Surface_Runoff'])
        V = V[(V[:, 2] < -5.2) & (V[:, 0] > 2.0) & (V[:, 0] < 57.0)]
        assert len(V), 'no run-off on the left'
        return V

    def runoff(scan):
        V = corners(np.full(n, scan))
        return V[:, 1] - ground(V[:, 2])

    off = runoff(True)
    assert np.abs(off).max() < 0.05, np.abs(off).max()
    assert runoff(False).min() < -0.15, runoff(False).min()
    def far_edge(scan):
        V = corners(scan)
        far = V[np.abs(V[:, 2] - V[:, 2].min()) < 1e-6]
        return far[np.argsort(far[:, 0])]

    eased = far_edge(np.zeros(n, bool))
    far = far_edge(np.arange(n) < 30)
    rise = np.abs(np.diff(far[:, 1])) / np.maximum(np.diff(far[:, 0]), 1e-9)
    assert rise.max() < 0.06, rise.max()
    past = (far[:, 0] > 41.0) & (far[:, 0] < 48.0)
    assert np.allclose(far[past, 1], eased[past, 1], atol=0.01), (far[past, 1], eased[past, 1])

def test_walls_round_corners():
    """Collider rows a metre apart (5 to a sample) along a stadium, all its samples' walls met 20 m right, the mod's
    wall there with four gaps a few metres long: behind one a bay to 24 m, behind another one 60 m out, a third with
    a wall 17 m out in front of it, a fourth with one 4 m out (on the 12 m road). The rows there move out to 24 m,
    stay (60 m is past their samples' 20 m and 5 m more: a ray slipping past a barrier's end), move in to 17 m, and
    stay (never onto the road). The rest stay at 20 m"""
    import port_ac_track as pat
    from surface import TriSoup

    P, Rt, s = stadium(120.0, 200.0, n=1550)
    k = 5
    parts = [band(P, Rt, (-6.0, 0.0), (6.0, 0.0)), band(P, Rt, (6.0, 0.0), (70.0, 0.0))]
    T = np.concatenate([quad_tris(V, F) for V, F in parts])
    soup = TriSoup(T, np.zeros(len(T), np.int32), np.zeros((len(T), 3), np.uint8))
    gaps = {'bay': (100.0, 104.0), 'far': (200.0, 204.0), 'near': (300.0, 304.0), 'road': (350.0, 354.0)}
    in_gap = np.zeros(len(P), bool)
    for a, b in gaps.values():
        in_gap |= (s > a - 0.6) & (s < b + 0.6)
    walls = [band(P, Rt, (20.0, 0.0), (20.0, 1.5), keep=~in_gap)]
    for name, at in (('bay', 24.0), ('far', 60.0), ('near', 17.0), ('road', 4.0)):
        a, b = gaps[name]
        walls.append(band(P, Rt, (at, 0.0), (at, 1.5), keep=(s > a - 1.5) & (s < b + 1.5)))
    T_wall = np.concatenate([quad_tris(V, F) for V, F in walls])
    n_rows = len(P)
    n = n_rows // k
    wall = np.column_stack([np.full(n_rows, 10.0), np.full(n_rows, 20.0)])
    wall_s = np.column_stack([np.full(n, 10.0), np.full(n, 20.0)])
    hit = np.ones((n, 2), bool)
    none = np.zeros((n_rows, 2), bool)
    pat.walls_round_corners(k, P, Rt, np.zeros(n_rows), np.full(n_rows, 12.0), wall, none, none, np.zeros(n),
                            wall_s, hit, soup, {0}, T_wall)
    mid = {name: (s > a + 0.5) & (s < b - 0.5) for name, (a, b) in gaps.items()}
    assert (np.abs(wall[mid['bay'], 1] - 24.0) < 0.3).all(), wall[mid['bay'], 1]
    assert (wall[mid['far'], 1] == 20.0).all(), wall[mid['far'], 1]
    assert (np.abs(wall[mid['near'], 1] - 17.0) < 0.3).all(), wall[mid['near'], 1]
    assert (wall[mid['road'], 1] == 20.0).all(), wall[mid['road'], 1]
    away = ~in_gap & np.all([np.abs(s - c) > 3.0 for ab in gaps.values() for c in ab], axis=0)
    assert (np.abs(wall[away, 1] - 20.0) < 0.3).all(), wall[away, 1][np.abs(wall[away, 1] - 20.0) >= 0.3]
    # with the samples' bounds wide enough to take it (25 m), the wall 4 m out still isn't taken: it's on the road
    wall = np.column_stack([np.full(n_rows, 10.0), np.full(n_rows, 20.0)])
    pat.walls_round_corners(k, P, Rt, np.zeros(n_rows), np.full(n_rows, 12.0), wall, none, none, np.zeros(n),
                            wall_s, hit, soup, {0}, T_wall, spread_m=25.0)
    assert (wall[mid['road'], 1] == 20.0).all(), wall[mid['road'], 1]


TESTS = [test_route_start_cut, test_wall_lane_oval, test_glb_sparse_accessors, test_turn_names_over_the_start_line,
         test_carry_previous_lines, test_road_profile_height, test_subdivide_twisted_road, test_upsample_rows,
         test_recentre_wide_road, test_ac_mod_entry_ini_and_models, test_ac_mod_entry_zip_aip_lane,
         test_optimise_lines_validation_and_no_shell, test_physics_patch_path_containment,
         test_read_kn5_full_empty_texture_record, test_decode_dds_and_png_fallbacks, test_alpha_test_shader_regex,
         test_erp_texture_warnings, test_erp_profile_and_extraction, test_ai_sides_where_road, test_walls_off_paving,
         test_centre_on_confirmed_road, test_walls_past_cap, test_walls_past_cap_not_across_the_lap, test_found_within_bends, test_banked_turn_limits,
         test_wall_rays_on_a_banked_profile, test_wall_standing_on_its_lip, test_wall_standing_on_rising_runoff, test_width_up_a_curved_bowl,
         test_leaning_wall_on_a_bowls_profile, test_bands_short_of_other_road, test_runoff_up_a_banking, test_walls_round_corners,
         test_kn5_draw_distances, test_walls_off_paving_up_a_slope]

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
