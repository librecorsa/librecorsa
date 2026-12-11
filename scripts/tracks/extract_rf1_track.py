"""
An rFactor circuit (ISI's gMotor 2 engine: a scene file, GMT meshes and an AIW waypoint file) → the inputs of
build_blender_track.py: an uncompressed GLB of named surface meshes (Road, Kerb, Runoff, Gravel, Grass, Wall, PitLane)
with Track_Centreline, Track_Start and Track_PitLane and the circuit's scenery, and a settings JSON.

    uv run --python 3.14 --no-project --with-requirements scripts/tracks/requirements.txt \
        python -P scripts/tracks/extract_rf1_track.py valencia --src ~/Downloads/ValenciaF1 --out-dir <dir>
    uv run --python 3.14 --no-project --with-requirements scripts/tracks/requirements.txt \
        python -P scripts/tracks/build_blender_track.py valencia --glb <dir>/valencia.glb

The source folder is the mod's venue folder (GameData/Locations/<venue>/): the layout's own folder in it holds the
scene (<layout>.scn), the waypoints (<layout>.aiw) and the loose GMT meshes and textures. The venue's .mas archives
are not read: a mod built for release carries the same files loose (Valencia's are byte for byte the same), and the
sky they add is the game's own here. One that ships only its archive is unpacked first (unpack_rf1_mas.py).

What the files hold, as read here (every offset inside a GMT counts from its byte 4):
- the scene: `Instance=<name> { MeshFile=<gmt> CollTarget=… HATTarget=… Render=… }`. HATTarget meshes are what the
  tyres stand on, CollTarget ones what the car hits; Render=False ones are rFactor's own timing gates (xfinish,
  xsector*, xpitin/out) and invisible posts, left out.
- a GMT: at 0 the material table's offset, at 372 the vertex groups' count and offset. A group (132 bytes) gives its
  vertex format, the offsets of its vertex stream (position, normal, colour, specular: 32 bytes a vertex), its UV
  stream (four UV pairs, 32 bytes), its tangent stream (24 bytes, only when the format has bit 4), the vertex and index
  counts, the index offset (16-bit triangle list) and, at 56, its material. A material (972 bytes, then 172 per
  texture) has its name at 0, its flags at 64 (bit 0x20: alpha tested) and its texture count at 968; the first
  texture is the diffuse map.
- the waypoints: `wp_pos`, `wp_perp` (the road's sideways direction) and `wp_width` (left, right) per waypoint,
  `wp_branchID` (0 the lap, 1 the pit lane) and `WP_PTRS` (previous, next); the `[GRID]` section's car positions and
  the `[PITS]` section's stalls (`PitPos`, one a team; `GarPos` are the garage spots behind them).

rFactor is left-handed (x right, y up, z forward, front faces wound clockwise); glTF is right-handed, so every
position, normal and waypoint is mirrored in z and the triangles keep their order, which then faces the right way.

The surface each mesh is (RF1_TRACKS' `roles`, by the diffuse texture's name) applies to its gently sloped triangles
on a HATTarget mesh; the steep faces of a CollTarget or HATTarget mesh near the ground the cars drive on are walls.
Faces of the racing surface's texture along the pit lane's waypoints pave the pit lane. Paint on a HATTarget mesh
(team markings, painted strips) is drawn a little in front of the ground (`depthOffset`) and, beside the lap, driven
as run-off, since it is a piece of the ground rather than a coat over it. Everything else is scenery, merged by
texture.
"""
import argparse
import hashlib
import io
import json
import os
import re
import struct
import sys

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree

Image.MAX_IMAGE_PIXELS = None

# role → regular expression on the diffuse texture's name (upper case, without its extension); the first match wins
VALENCIA_ROLES = [
    ('skip', r'^(RD|GRN)GLOW\d*$'),                 # the start lights' lit lenses, drawn only when they are on
    ('pit', r'PITLANE'),
    ('kerb', r'RIPPLE|^RMBL'),
    # the racing surface, its grid, start line and plain stretches: whole pieces of road with their paint in the map
    ('road', r'^PISTA_VALENCIA(_PARRILLA|_META|_SOLALINEA)?$'),
    ('runoff', r'^ASFALTO'),
    ('grass', r'GRASS'),
    ('gravel', r'SAND|GRAVEL'),
    ('paint', r''),                                  # anything else lying on a HATTarget mesh: paint and decals
]

DAYTONA_ROLES = [
    # the caution and start lights' lit lenses, drawn only when they are on
    ('skip', r'^(RD|GRN|GREEN|YELLOW|YLO|CAUTIONLIGHT)GLOW\d*$'),
    ('pit', r'^PIT_CONC$|^PITLANE_CONC'),
    ('kerb', r'^KERB_SAW|^CURB\d|^DAYKERB|^RMBL'),
    # the oval's banked tarmac and its patches, the infield course's asphalt
    ('road', r'^ROAD_TARMAC|^ROAD_LIGHT$|^ROAD1$|^ROAD_ROUGH$'),
    # the paddock's roads and car parks, the bistro's brick and paving
    ('runoff', r'^ROADINFIELD$|^REDBRICK$|^PAVING$'),
    ('grass', r'GRASS'),
    ('gravel', r'SAND|GRAVEL'),
    ('paint', r''),
]

RF1_TRACKS = {
    'daytona': {
        'folder': 'Daytona',
        'layout': 'Daytona',
        'roles': DAYTONA_ROLES,
        # the AI's pit path leaves the lap from the outside wall on the tri-oval and crosses the racing surface to the
        # pit lane: the faces within the lap's own road stay road (on_pit_lane)
        'pitOffLapRoad': True,
        # the oval's tarmac runs on past the course (the apron below the banking, the oval's own Turns 1 and 2 and
        # its straight past the Bus Stop) and the infield's light and orange paving lies beside it: faces of those
        # maps outside the lap's own road (the waypoints' widths) are paved run-off, not road (off_lap_runoff)
        'offLapRunoff': r'^ROAD_TARMAC|^ROAD_LIGHT$',
        'settings': {
            'name': 'Daytona International Speedway',
            'layout': 'Road course',
            'country': 'United States',
            'city': 'Daytona Beach',
            'type': 'permanent',
            'baseAltitudeM': 3,
            'pitboxes': 20,
            'description': "Daytona International Speedway's road course: the infield's hairpins, back onto the "
                           "banking for the long back straight and its Bus Stop chicane, then round the 31° banking "
                           "of Turns 3 and 4 and the tri-oval to the line.",
            'credit': {
                'title': 'Daytona',
                'author': 'joaozinfilipin373',
                'url': 'https://www.overtake.gg/downloads/daytona.81385/',
                'short': None,
                'license': 'Used with permission',
                'licenseUrl': 'https://www.overtake.gg/downloads/daytona.81385/',
            },
            # the physics surfaces from rows 1 m apart, heights curved through the 5 m samples (build_track.upsample_rows),
            # the road's own from the mod's road (below)
            'colliderRowsPerSample': 5,
            # the oval's turns are banked 31° (the tri-oval 18°): the road's crossfall may rise 0.7 m a metre (35°)
            # instead of 0.27
            'maxCrossfall': 0.7,
            # and the road is two planes there, the flat apron below the banking: the profile keeps up to 1.5 m of
            # departure from one fitted plane instead of 4 cm
            'roadResidualM': 1.5,
            # the outside wall stands square to the banking, leaning in over the road with it (raycast_walls_3d)
            'bankedWalls': True,
            # the profile's fixed points cut the creases between the apron, the transition strip and the banking by
            # up to 26 cm: the road's rows take the mod's own road heights, points on the creases (follow_mod_road_rows)
            'modRoadSurface': 'rows',
            # and smoothed along the lap: the banking's flat triangles turn its slope every metre or two, a buzz at
            # 270 km/h, and its dips and waves over 10-30 m are bumps there; held within 2 cm, the corners where
            # that bound holds it rounded over 3 m (smooth_along_lap)
            'modRoadSmooth': {'facetM': 1.5, 'waveM': 12.0, 'toleranceM': 0.02, 'roundM': 3.0},
            # the road's edge on the banking is the apron's crease: the run-off is the apron's own heights from it
            # (the banking's plane carried on past it dug a ditch 0.4 m deep)
            'scanRunoff': True,
            # the infield's other roads join the course before Turn 6 (and beside it): the width across them is
            # not the road's (build_blender_track.model_sources)
            'sideRoadWidths': True,
            # past the International Horseshoe a side road merges into the course from the left, a yellow kerb
            # (the gore) between them: drivers run out over the gore onto it, so the lap's left edge there is the
            # side road's far edge (paving_edges); the side road further off stays run-off
            'pavingEdges': [{'from': 1020, 'to': 1100, 'side': 'left'}],
            # the infield's side roads and the loops the road course doesn't use are the course's road map off the
            # lap: paved run-off, not the grass the bands called them (ground_kinds)
            'pavedOffLap': True,
            # and the ground the bands don't reach (inside the Horseshoe's inner loop, 23-40 m out) is the mod's own
            # (fill_ground)
            'fillGround': 35.0,
        },
    },
    'daytona_oval': {
        'folder': 'Daytona',
        'layout': 'DaytonaOval',
        'roles': DAYTONA_ROLES,
        # the AI's pit path leaves the lap in Turn 4 and crosses the banking to the apron (on_pit_lane)
        'pitOffLapRoad': True,
        # the lap is the banking, the tri-oval and the back straight: every road map off it is paved run-off (the
        # apron below the banking, the road course's infield roads, the Horseshoe and the Bus Stop) (off_lap_runoff)
        'offLapRunoff': r'^ROAD_TARMAC|^ROAD_LIGHT$|^ROAD1$|^ROAD_ROUGH$',
        'settings': {
            'name': 'Daytona International Speedway',
            'layout': 'Oval',
            'country': 'United States',
            'city': 'Daytona Beach',
            'type': 'oval',
            'baseAltitudeM': 3,
            'pitboxes': 20,
            'description': "Daytona International Speedway's tri-oval: the 31° banking of Turns 1 and 2, the long back "
                           "straight, the banking of Turns 3 and 4 and the 18° tri-oval past the pits to the line.",
            'credit': {
                'title': 'Daytona',
                'author': 'joaozinfilipin373',
                'url': 'https://www.overtake.gg/downloads/daytona.81385/',
                'short': None,
                'license': 'Used with permission',
                'licenseUrl': 'https://www.overtake.gg/downloads/daytona.81385/',
            },
            # the lap's inside edge is the double yellow line round the oval (drawn, not driven: YELLOWLINE), the line
            # itself track: a car with all four wheels below it, on the apron, is off. The AIW's widths put the edge
            # from 0.4 m below the line to 1.5 m above it (port_ac_track.edge_lines)
            'edgeLines': [{'material': '^YELLOWLINE$', 'side': 'left'}],
            # Turns 1 and 2 are one banked bend, as are Turns 3 and 4: each split where it has turned half its angle
            # (the tri-oval's dogleg, R 500-900 m, is no turn)
            'turnSplitAtM': [1080.0, 2930.0],
            # the road course's switches, for the same banking (see 'daytona')
            'colliderRowsPerSample': 5,
            'maxCrossfall': 0.7,
            'roadResidualM': 1.5,
            'bankedWalls': True,
            'modRoadSurface': 'rows',
            'modRoadSmooth': {'facetM': 1.5, 'waveM': 12.0, 'toleranceM': 0.02, 'roundM': 3.0},
            'scanRunoff': True,
            'pavedOffLap': True,
            'fillGround': 35.0,
            # the Bus Stop's rumble strips beside the back straight are the road course's: off the oval's lap they are
            # paved run-off, not kerb (build_ac_kerb_mesh), and the oval has no kerbs of its own (corner kerbs)
            'scanKerbs': False,
            'cornerKerbs': False,
        },
    },
    'valencia': {
        'folder': 'ValenciaF1',
        'layout': '2025',
        'roles': VALENCIA_ROLES,
        # the painted start line (the timing gate, xfinish, stands 120 m behind the pole)
        'startLineTexture': 'PISTA_VALENCIA_META',
        'settings': {
            'name': 'Valencia Street Circuit',
            'layout': 'Grand Prix layout',
            'country': 'Spain',
            'city': 'Valencia',
            'type': 'street',
            'baseAltitudeM': 5,
            'pitboxes': 20,
            'description': "Valencia Street Circuit — the European Grand Prix's harbour street circuit of 2008 to 2012, "
                           'over the swing bridge and round the America\'s Cup bases of the port.',
            'credit': {
                'title': 'Valencia Street Circuit Revival',
                'author': 'gonzaluigi',
                'url': 'https://www.overtake.gg/downloads/valencia-street-circuit-revival.60374/',
                'short': None,
                'license': 'Used with permission',
                'licenseUrl': 'https://www.overtake.gg/downloads/valencia-street-circuit-revival.60374/',
            },
        },
    },
}

# A wall face: this steep (|normal · the ground's normal| below), its foot at most this high over the driven ground
# near it, and that ground this close (m); higher or further faces (bridge decks and sides, buildings beyond the
# walls) are scenery
WALL_MAX_NY = 0.55
WALL_FOOT_M = 1.0
WALL_NEAR_M = 40.0
# A drivable face slopes less than this (|normal y| above); steeper faces of a drivable mesh (kerb sides) are scenery
DRIVE_MIN_NY = 0.5
# A wall face is at least this tall (m): lower steps (kerb stones, the edges of paint) are not
WALL_MIN_HEIGHT_M = 0.15
DRIVABLE = ('road', 'kerb', 'runoff', 'pit', 'grass', 'gravel')
PAINT_DEPTH_OFFSET = -2
# Road-textured faces this close to the pit lane's path (m), and this much nearer it than the lap's middle, pave the
# pit lane
PIT_HALF_M = 7.0
# Paint within this distance of the lap's middle (m) lies on the road
PAINT_ON_LAP_M = 5.5
PIT_MARGIN_M = 2.0
# The pit lane's waypoints are smoothed over this many either side (a Gaussian's sigma) before the path through them:
# at Valencia it keeps the lane within 1.6 m of them, and the path into the pit box takes the pit entry's hairpin
# without an elbow
PIT_SMOOTH_WAYPOINTS = 1.5
# Textures this small, or this even, are flat colours (rFactor's BLANK_r_g_b maps)
FLAT_MAX_PX = 16
FLAT_MAX_STD = 3.0
TEX_EXTS = ('.dds', '.png', '.tga', '.jpg', '.jpeg', '.bmp')
PRINTABLE = re.compile(r'^[\x20-\x7e]+$')


def log(*a):
    print(*a, flush=True)


def cstr(b):
    return b.split(b'\0', 1)[0].decode('latin-1')


# --- the scene -----------------------------------------------------------------------------------------------------

def read_scn(path):
    """The scene's instances that name a mesh: [{name, mesh, coll, hat, render, moveable}]"""
    text = open(path, 'rb').read().decode('latin-1')
    text = re.sub(r'//[^\n]*', '', text)
    out = []
    for name, body in re.findall(r'Instance\s*=\s*([^\s{]+)\s*\{([^{}]*)', text):
        m = re.search(r'MeshFile\s*=\s*([^\s]+)', body)
        if not m:
            continue
        flag = lambda k: re.search(rf'{k}\s*=\s*True', body, re.I) is not None  # noqa: E731
        out.append({
            'name': name, 'mesh': m.group(1), 'coll': flag('CollTarget'), 'hat': flag('HATTarget'),
            'render': not re.search(r'Render\s*=\s*False', body, re.I), 'moveable': flag('Moveable'),
        })
    return out


# --- GMT meshes ----------------------------------------------------------------------------------------------------

def read_gmt(path):
    """A GMT's materials [{name, flags, textures}] and vertex groups [{material, pos, nrm, col, uv, idx}]"""
    b = open(path, 'rb').read()
    u32 = lambda o: struct.unpack_from('<I', b, o)[0]  # noqa: E731
    mat_off = u32(0) + 4
    mats = []
    r = mat_off + 4
    for _ in range(u32(mat_off)):
        n_tex = u32(r + 968)
        texs = [cstr(b[r + 972 + t * 172: r + 972 + t * 172 + 64]) for t in range(n_tex)]
        mats.append({'name': cstr(b[r:r + 64]), 'flags': u32(r + 64), 'textures': texs})
        r += 972 + n_tex * 172
    n_groups, groups_off = struct.unpack_from('<2I', b, 372)
    groups = []
    for g in range(n_groups):
        r = groups_off + 4 + g * 132
        fmt, vb, _, uvb, _, _, nv, _, ni, ib = struct.unpack_from('<10I', b, r)
        if not nv or not ni:
            continue
        V = np.frombuffer(b, dtype='<f4', count=nv * 8, offset=vb + 4).reshape(nv, 8)
        C = np.frombuffer(b, dtype='<u4', count=nv * 8, offset=vb + 4).reshape(nv, 8)[:, 6]
        UV = np.frombuffer(b, dtype='<f4', count=nv * 8, offset=uvb + 4).reshape(nv, 8)[:, :2]
        idx = np.frombuffer(b, dtype='<u2', count=ni, offset=ib + 4).astype(np.int64).reshape(-1, 3)
        if idx.max() >= nv:
            raise ValueError(f'{path}: group {g} indexes past its {nv} vertices')
        # mirrored in z: rFactor's left-handed frame to glTF's right-handed one
        pos = V[:, :3].astype(np.float64) * (1, 1, -1)
        nrm = V[:, 3:6].astype(np.float64) * (1, 1, -1)
        # colour: D3D's ARGB as bytes B, G, R, A
        col = np.stack([(C >> 16) & 255, (C >> 8) & 255, C & 255, C >> 24], 1).astype(np.uint8)
        groups.append({'material': u32(r + 56), 'format': fmt, 'pos': pos, 'nrm': nrm, 'col': col,
                       'uv': UV.astype(np.float32), 'idx': idx})
    return mats, groups


# --- waypoints -----------------------------------------------------------------------------------------------------

def vec(s):
    return np.array([float(x) for x in s.split(',')])


def read_aiw(path):
    """The waypoints [{pos, perp, width, branch, prev, next}] (rFactor's frame), the grid's car positions and the
    teams' pit stalls (where a car stops for service, in team order)"""
    text = open(path, 'rb').read().decode('latin-1')
    m = re.search(r'^\[GRID\](.*?)^\[', text, re.M | re.S)
    grid = [vec(p) for p in re.findall(r'GridIndex=\d+\s*Pos=\(([^)]*)\)', m.group(1))] if m else []
    m = re.search(r'^\[PITS\](.*?)^\[', text, re.M | re.S)
    stalls = [vec(p) for p in re.findall(r'PitPos=\(([^)]*)\)', m.group(1))] if m else []
    wps = []
    for chunk in text.split('wp_pos=')[1:]:
        f = dict(re.findall(r'^(\w+)=\(([^)]*)\)', 'wp_pos=' + chunk, re.M))
        ptrs = [int(float(x)) for x in f['WP_PTRS'].split(',')]
        wps.append({'pos': vec(f['wp_pos']), 'perp': vec(f['wp_perp']), 'width': vec(f['wp_width']),
                    'branch': int(f['wp_branchID']), 'prev': ptrs[0], 'next': ptrs[1]})
    return wps, grid, stalls


def spline(P, step=1.0):
    """A smooth path through the points (centripetal Catmull-Rom, ends kept), a point about every `step` metres: the
    pit lane's waypoints are 5 m apart, a corner of the lane round a hairpin otherwise"""
    P = np.asarray(P, dtype=np.float64)
    Q = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])
    out = [P[0]]
    for i in range(1, len(Q) - 2):
        p0, p1, p2, p3 = Q[i - 1], Q[i], Q[i + 1], Q[i + 2]
        t1 = np.linalg.norm(p1 - p0) ** 0.5
        t2 = t1 + np.linalg.norm(p2 - p1) ** 0.5
        t3 = t2 + np.linalg.norm(p3 - p2) ** 0.5
        n = max(1, int(np.ceil(np.linalg.norm(p2 - p1) / step)))
        for t in np.linspace(t1, t2, n + 1)[1:]:
            a1 = ((t1 - t) * p0 + t * p1) / t1
            a2 = ((t2 - t) * p1 + (t - t1) * p2) / (t2 - t1)
            a3 = ((t3 - t) * p2 + (t - t2) * p3) / (t3 - t2)
            b1 = ((t2 - t) * a1 + t * a2) / t2
            b2 = ((t3 - t) * a2 + (t - t1) * a3) / (t3 - t1)
            out.append(((t2 - t) * b1 + (t - t1) * b2) / (t2 - t1))
    return np.array(out)


def pit_path(P, sigma=PIT_SMOOTH_WAYPOINTS):
    """The pit lane's middle for the game: a smooth path through its waypoints smoothed a little first, the ends kept
    (the AI's waypoints jog by a metre or so, which the path into a pit box would show as an elbow)"""
    Q = ndimage.gaussian_filter1d(np.asarray(P, dtype=np.float64), sigma, axis=0, mode='nearest')
    Q[0], Q[-1] = P[0], P[-1]
    return spline(Q)


def chain(wps, branch):
    """The waypoints of one branch in driving order, and whether they close into a loop"""
    ids = {i for i, w in enumerate(wps) if w['branch'] == branch}
    firsts = [i for i in ids if wps[i]['prev'] not in ids]
    cur = firsts[0] if firsts else min(ids)
    order = [cur]
    while True:
        nxt = wps[cur]['next']
        if nxt not in ids or nxt == order[0] or len(order) > len(ids):
            break
        order.append(nxt)
        cur = nxt
    return order, not firsts


# --- textures ------------------------------------------------------------------------------------------------------

class Textures:
    """The layout folder's textures by name: rFactor looks a map up by its name without the extension"""

    def __init__(self, folder):
        self.by_stem = {}
        for f in sorted(os.listdir(folder)):
            stem, ext = os.path.splitext(f)
            if ext.lower() in TEX_EXTS:
                self.by_stem.setdefault(stem.lower(), []).append(os.path.join(folder, f))
        self.cache = {}

    def path(self, name):
        stem, ext = os.path.splitext(name)
        files = self.by_stem.get(stem.lower(), [])
        if not files:
            return None
        rank = lambda p: (os.path.splitext(p)[1].lower() != ext.lower(), TEX_EXTS.index(os.path.splitext(p)[1].lower()))  # noqa: E731
        return sorted(files, key=rank)[0]

    def load(self, name):
        """{key, png, alpha, flat_rgb} for a texture name, or None when the folder lacks it"""
        if name in self.cache:
            return self.cache[name]
        p = self.path(name)
        out = None
        if p:
            try:
                im = Image.open(p)
                im.load()
                im = im.convert('RGBA')
            except Exception as e:  # noqa: BLE001
                log(f'  {os.path.basename(p)}: unreadable ({e})')
                im = None
            if im is not None:
                a = np.asarray(im)
                rgb = a[..., :3].reshape(-1, 3).astype(np.float64)
                alpha = int(a[..., 3].min()) < 250
                flat = None
                if not alpha and (max(im.size) <= FLAT_MAX_PX or rgb.std(0).max() < FLAT_MAX_STD):
                    flat = [round(float(c) / 255.0, 4) for c in rgb.mean(0)]
                key = hashlib.sha1(a.tobytes() + repr(im.size).encode()).hexdigest()[:12]
                png = None
                if flat is None:
                    buf = io.BytesIO()
                    (im if alpha else im.convert('RGB')).save(buf, 'PNG', compress_level=1)
                    png = buf.getvalue()
                out = {'key': key, 'png': png, 'alpha': alpha, 'flat_rgb': flat, 'name': os.path.basename(p)}
        self.cache[name] = out
        return out


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


# --- classifying ---------------------------------------------------------------------------------------------------

def role_of(tex_name, roles):
    stem = os.path.splitext(tex_name)[0].upper()
    for role, rx in roles:
        if re.search(rx, stem):
            return role
    return 'paint'


def face_normals(pos, idx):
    n = np.cross(pos[idx[:, 1]] - pos[idx[:, 0]], pos[idx[:, 2]] - pos[idx[:, 0]])
    ln = np.linalg.norm(n, axis=1)
    return n / np.maximum(ln, 1e-12)[:, None], ln


# --- the GLB -------------------------------------------------------------------------------------------------------

class GlbOut:
    def __init__(self):
        self.bin = bytearray()
        self.j = {'asset': {'version': '2.0', 'generator': 'LibreCorsa extract_rf1_track.py'}, 'scene': 0,
                  'scenes': [{'nodes': []}], 'nodes': [], 'meshes': [], 'materials': [], 'textures': [],
                  'images': [], 'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
                  'accessors': [], 'bufferViews': [], 'buffers': [{'byteLength': 0}]}
        self.tex_index = {}

    def view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        bv = {'buffer': 0, 'byteOffset': len(self.bin), 'byteLength': len(data)}
        if target:
            bv['target'] = target
        self.bin.extend(data)
        self.j['bufferViews'].append(bv)
        return len(self.j['bufferViews']) - 1

    def accessor(self, arr, comp, typ, target=None, minmax=False, normalized=False):
        acc = {'bufferView': self.view(np.ascontiguousarray(arr).tobytes(), target), 'componentType': comp,
               'count': int(len(arr)), 'type': typ}
        if normalized:
            acc['normalized'] = True
        if minmax:
            acc['min'] = [float(x) for x in arr.min(0)]
            acc['max'] = [float(x) for x in arr.max(0)]
        self.j['accessors'].append(acc)
        return len(self.j['accessors']) - 1

    def texture(self, tex):
        if tex['key'] not in self.tex_index:
            self.j['images'].append({'bufferView': self.view(tex['png']), 'mimeType': 'image/png',
                                     'name': os.path.splitext(tex['name'])[0]})
            self.j['textures'].append({'sampler': 0, 'source': len(self.j['images']) - 1})
            self.tex_index[tex['key']] = len(self.j['textures']) - 1
        return self.tex_index[tex['key']]

    def material(self, mat):
        self.j['materials'].append(mat)
        return len(self.j['materials']) - 1

    def node(self, name, mesh=None, matrix=None):
        n = {'name': name}
        if mesh is not None:
            n['mesh'] = mesh
        if matrix is not None:
            n['matrix'] = matrix
        self.j['nodes'].append(n)
        self.j['scenes'][0]['nodes'].append(len(self.j['nodes']) - 1)

    def mesh(self, name, pos, nrm, uv, col, idx, material):
        attrs = {'POSITION': self.accessor(pos.astype(np.float32), 5126, 'VEC3', 34962, minmax=True),
                 'NORMAL': self.accessor(nrm.astype(np.float32), 5126, 'VEC3', 34962),
                 'TEXCOORD_0': self.accessor(uv.astype(np.float32), 5126, 'VEC2', 34962)}
        if col is not None:
            attrs['COLOR_0'] = self.accessor(col, 5121, 'VEC4', 34962, normalized=True)
        prim = {'attributes': attrs, 'indices': self.accessor(idx.astype(np.uint32).reshape(-1), 5125, 'SCALAR', 34963),
                'material': material, 'mode': 4}
        self.j['meshes'].append({'name': name, 'primitives': [prim]})
        self.node(name, len(self.j['meshes']) - 1)

    def line(self, name, pts, closed):
        n = len(pts)
        e = np.array([[i, i + 1] for i in range(n - 1)] + ([[n - 1, 0]] if closed else []), np.uint32)
        prim = {'attributes': {'POSITION': self.accessor(pts.astype(np.float32), 5126, 'VEC3', 34962, minmax=True)},
                'indices': self.accessor(e.reshape(-1), 5125, 'SCALAR', 34963), 'mode': 1}
        self.j['meshes'].append({'name': name, 'primitives': [prim]})
        self.node(name, len(self.j['meshes']) - 1)

    def write(self, path):
        while len(self.bin) % 4:
            self.bin.append(0)
        self.j['buffers'][0]['byteLength'] = len(self.bin)
        js = json.dumps(self.j, separators=(',', ':')).encode()
        js += b' ' * ((4 - len(js) % 4) % 4)
        with open(path, 'wb') as f:
            f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(self.bin)))
            f.write(struct.pack('<II', len(js), 0x4E4F534A) + js)
            f.write(struct.pack('<II', len(self.bin), 0x004E4942) + bytes(self.bin))


# --- the circuit ---------------------------------------------------------------------------------------------------

def centre_line(wps, order, road_hit):
    """The lap's waypoints moved to the middle of the road (a waypoint stands on the AI's path, its widths measured
    from there), in glTF's frame. The side `wp_perp` points to is read off the road mesh: the candidate that stands
    on the road more often wins."""
    P = np.array([wps[i]['pos'] for i in order])
    D = np.array([wps[i]['perp'] for i in order])
    half = np.array([(wps[i]['width'][1] - wps[i]['width'][0]) / 2.0 for i in order])
    best = None
    for sign in (1.0, -1.0):
        C = (P + sign * D * half[:, None]) * (1, 1, -1)
        hits = sum(road_hit(c) for c in C[::4])
        log(f'  centreline with wp_perp x {sign:+.0f}: {hits}/{len(C[::4])} samples on the road')
        if best is None or hits > best[0]:
            best = (hits, C)
    return best[1]


def build(tid, src, out_dir):
    cfg = RF1_TRACKS[tid]
    folder = os.path.join(src, cfg['layout'])
    roles = [(r, re.compile(rx)) for r, rx in cfg['roles']]
    files = {f.lower(): os.path.join(folder, f) for f in os.listdir(folder)}
    tex = Textures(folder)
    inst = read_scn(os.path.join(folder, cfg['layout'] + '.scn'))
    log(f'{tid}: {len(inst)} meshes in the scene')

    # every face, with what it is
    parts = []      # (instance, material dict, group)
    missing_mesh, missing_tex = [], {}
    for it in inst:
        if not it['render']:
            continue
        p = files.get(it['mesh'].lower())
        if not p:
            missing_mesh.append(it['mesh'])
            continue
        mats, groups = read_gmt(p)
        for g in groups:
            m = mats[g['material']] if g['material'] < len(mats) else {'name': '', 'flags': 0, 'textures': []}
            parts.append((it, m, g))
    if missing_mesh:
        log(f'  meshes the folder lacks (left out): {", ".join(sorted(set(missing_mesh)))}')

    def diffuse(m):
        """The material's diffuse map: its first texture, or the first of its others the folder has when the folder
        lacks that one (Daytona's fences name the base game's FNCEA first, then their own OVAL_FENCE); '' for none.
        None for a material misread: the animated materials of lights (flags 0x689…) are longer records than this
        reader knows, and the materials after them in that GMT come out as noise"""
        names = m['textures']
        if not names:
            return ''
        if not PRINTABLE.match(names[0]):
            return None
        if tex.path(names[0]) is None:
            for t in names[1:]:
                if PRINTABLE.match(t) and tex.path(t) is not None:
                    return t
        return names[0]

    # the driven ground: drivable faces of HATTarget meshes, their centroids and normals for the walls' ground
    drive_tris, road_tris = [], []
    for it, m, g in parts:
        role = role_of(diffuse(m), roles) if diffuse(m) else 'paint'
        if not it['hat'] or role not in DRIVABLE:
            continue
        n, _ = face_normals(g['pos'], g['idx'])
        T = g['pos'][g['idx']][n[:, 1] > DRIVE_MIN_NY]
        drive_tris.append(T)
        if role == 'road':
            road_tris.append(T)
    drive_tris = np.concatenate(drive_tris)
    road_tris = np.concatenate(road_tris)
    ground = cKDTree(drive_tris.mean(1)[:, [0, 2]])
    ground_y = drive_tris.mean(1)[:, 1]
    ground_n = np.cross(drive_tris[:, 1] - drive_tris[:, 0], drive_tris[:, 2] - drive_tris[:, 0])
    ground_n /= np.maximum(np.linalg.norm(ground_n, axis=1, keepdims=True), 1e-12)
    rc = road_tris.mean(1)[:, [0, 2]]
    road_tree = cKDTree(rc)

    def road_hit(c):
        for k in road_tree.query_ball_point(c[[0, 2]], 12.0):
            a, b, d = road_tris[k][:, [0, 2]]
            v0, v1, v2 = d - a, b - a, c[[0, 2]] - a
            den = v0[0] * v1[1] - v1[0] * v0[1]
            if abs(den) < 1e-12:
                continue
            u = (v2[0] * v1[1] - v1[0] * v2[1]) / den
            v = (v0[0] * v2[1] - v2[0] * v0[1]) / den
            if u >= -1e-6 and v >= -1e-6 and u + v <= 1 + 1e-6:
                return True
        return False

    # the lap and the pit lane from the waypoints
    wps, grid, stalls = read_aiw(os.path.join(folder, cfg['layout'] + '.aiw'))
    lap, closed = chain(wps, 0)
    if not closed:
        raise SystemExit('the waypoints of branch 0 do not close into a lap')
    C = centre_line(wps, lap, road_hit)
    seg = np.linalg.norm(np.diff(np.vstack([C, C[:1]])[:, [0, 2]], axis=0), axis=1)
    log(f'  lap: {len(C)} waypoints, {seg.sum():.0f} m')
    pit, pit_closed = chain(wps, 1)
    PP = None
    if len(pit) >= 4 and not pit_closed:
        PP = np.array([wps[i]['pos'] for i in pit]) * (1, 1, -1)
        log(f'  pit lane: {len(pit)} waypoints, '
            f'{np.linalg.norm(np.diff(PP[:, [0, 2]], axis=0), axis=1).sum():.0f} m')

    def dense(P, closed_loop):
        Q = np.vstack([P, P[:1]]) if closed_loop else P
        out = [Q[0][[0, 2]]]
        for a, b in zip(Q[:-1], Q[1:]):
            k = max(1, int(np.linalg.norm(b[[0, 2]] - a[[0, 2]]) / 0.5))
            out += [a[[0, 2]] + (b[[0, 2]] - a[[0, 2]]) * t for t in np.arange(1, k + 1) / k]
        return cKDTree(np.array(out))
    lap_tree = dense(C, True)
    pit_tree = dense(PP, False) if PP is not None else None

    # the lap's own road, half its waypoints' widths either side of its middle (settings pitOffLapRoad, offLapRunoff)
    lap_half = np.array([(wps[i]['width'][0] + wps[i]['width'][1]) / 2.0 for i in lap])
    lap_wp_tree = cKDTree(C[:, [0, 2]])

    def on_pit_lane(T):
        """Faces of the road's own texture that pave the pit lane: clearly nearer its path than the lap's middle
        (the mod draws most of its pit lane with the racing surface's map). With pitOffLapRoad, not the faces within
        the lap's own road: a pit path that leaves the lap from the far side of the road crosses it"""
        if pit_tree is None:
            return np.zeros(len(T), bool)
        c = T.mean(1)[:, [0, 2]]
        d_pit, _ = pit_tree.query(c)
        d_lap, _ = lap_tree.query(c)
        pit = (d_pit < PIT_HALF_M) & (d_pit < d_lap - PIT_MARGIN_M)
        if cfg.get('pitOffLapRoad'):
            pit &= ~on_lap_road(c)
        return pit

    def on_lap_road(c):
        """Points (x, z) within the lap's own road: half its nearest waypoint's widths from its middle"""
        d_lap, _ = lap_tree.query(c)
        _, k = lap_wp_tree.query(c)
        return d_lap < lap_half[k]

    off_lap_rx = re.compile(cfg['offLapRunoff']) if cfg.get('offLapRunoff') else None
    off_lap = {}

    def off_lap_runoff(name, T):
        """settings offLapRunoff (a regex of map names): faces of those maps outside the lap's own road are paved
        run-off. An oval's tarmac goes on past a road course that uses part of it (the flat apron below the banking
        is the same map as the banking), and the road built from it took in the apron: the racing line ran there"""
        if off_lap_rx is None or not off_lap_rx.search(os.path.splitext(name)[0].upper()):
            return np.zeros(len(T), bool)
        out = ~on_lap_road(T.mean(1)[:, [0, 2]])
        if out.any():
            off_lap[name] = off_lap.get(name, 0) + int(out.sum())
        return out

    # meshes by (role, texture key): faces gathered then written once each
    buckets = {}
    stats = {}

    def add(role, m, g, sel):
        if not sel.any():
            return
        t = tex.load(diffuse(m)) if diffuse(m) else None
        if diffuse(m) and t is None:
            missing_tex[diffuse(m)] = missing_tex.get(diffuse(m), 0) + int(sel.sum())
        tkey = t['key'] if t else 'none'
        alpha = bool(t and t['alpha'] and (m['flags'] & 0x20))
        two_sided = bool(m['flags'] & 0x800)
        key = (role, tkey, alpha, two_sided)
        b = buckets.setdefault(key, {'tex': t, 'name': diffuse(m), 'parts': []})
        idx = g['idx'][sel]
        used = np.unique(idx)
        remap = np.full(len(g['pos']), -1, np.int64)
        remap[used] = np.arange(len(used))
        b['parts'].append((g['pos'][used], g['nrm'][used], g['uv'][used], g['col'][used], remap[idx]))
        stats[role] = stats.get(role, 0) + int(sel.sum())

    misread = 0
    for it, m, g in parts:
        d = diffuse(m)
        if d is None:
            misread += len(g['idx'])
            continue
        role = role_of(d, roles) if d else 'paint'
        if role == 'skip':
            continue
        n, area = face_normals(g['pos'], g['idx'])
        keep = area > 1e-9
        flat = np.abs(n[:, 1]) > DRIVE_MIN_NY
        rest = keep.copy()
        drivable = it['hat'] and role in DRIVABLE
        if drivable:
            sel = keep & flat & (n[:, 1] > 0)
            if role == 'road':
                pit_sel = sel & on_pit_lane(g['pos'][g['idx']])
                add('pit', m, g, pit_sel)
                sel &= ~pit_sel
                run_sel = sel & off_lap_runoff(d, g['pos'][g['idx']])
                add('runoff', m, g, run_sel)
                sel &= ~run_sel
            add(role, m, g, sel)
            rest &= ~(sel | (keep & flat & (n[:, 1] > 0)))
        # walls: what the car hits (a drivable mesh's own sides are kerb and paving edges; signs that fall over are not)
        elif (it['coll'] or it['hat']) and not it['moveable']:
            T = g['pos'][g['idx']]
            foot = T[:, :, 1].min(1)
            dist, k = ground.query(T.mean(1)[:, [0, 2]])
            # steep against the ground it stands on: a barrier at the top of a banking leans with it (Daytona's 31°
            # turns, |normal y| 0.58), and on level ground this is |normal y|
            steep = np.abs(np.einsum('ij,ij->i', n, ground_n[k])) < WALL_MAX_NY
            wall = rest & steep & (dist < WALL_NEAR_M) & (foot < ground_y[k] + WALL_FOOT_M) \
                & (np.ptp(T[:, :, 1], axis=1) > WALL_MIN_HEIGHT_M)
            add('wall', m, g, wall)
            rest &= ~wall
        if it['hat'] and not drivable:
            # paint lying on the ground beside the lap is driven as run-off (a piece of it, not a coat over it: the
            # ground has a hole under it); on the lap the road's own collider is under it
            T = g['pos'][g['idx']]
            d_lap, _ = lap_tree.query(T.mean(1)[:, [0, 2]])
            ground_paint = rest & flat & (n[:, 1] > 0) & (d_lap >= PAINT_ON_LAP_M)
            add('paintrunoff', m, g, ground_paint)
            rest &= ~ground_paint
        add('paint' if it['hat'] else 'scenery', m, g, rest)
    if missing_tex:
        log(f'  textures the folder lacks (drawn grey): {missing_tex}')
    if misread:
        log(f'  faces of materials misread (left out): {misread}')
    if off_lap:
        log('  road faces outside the lap\'s own road, made run-off (offLapRunoff): '
            + ', '.join(f'{k} {v}' for k, v in sorted(off_lap.items())))
    log('  faces: ' + ', '.join(f'{k} {v}' for k, v in sorted(stats.items())))

    glb = GlbOut()
    names = {'road': 'Road', 'kerb': 'Kerb', 'runoff': 'Runoff', 'pit': 'PitLane', 'grass': 'Grass',
             'gravel': 'Gravel', 'wall': 'Wall', 'paint': 'Paint', 'paintrunoff': 'Runoff', 'scenery': 'Scenery'}
    painted = ('paint', 'paintrunoff', 'kerb')
    mat_cache = {}
    for i, ((role, tkey, alpha, two_sided), b) in enumerate(sorted(buckets.items(), key=lambda kv: (kv[0][0], kv[1]['name']))):
        t = b['tex']
        mkey = (tkey, alpha, two_sided, role in painted)
        if mkey not in mat_cache:
            pbr = {'metallicFactor': 0.0, 'roughnessFactor': 0.85}
            if t is None:
                pbr['baseColorFactor'] = [0.45, 0.45, 0.47, 1.0]
            elif t['flat_rgb'] is not None:
                pbr['baseColorFactor'] = [srgb_to_linear(c) for c in t['flat_rgb']] + [1.0]
            else:
                pbr['baseColorTexture'] = {'index': glb.texture(t)}
            mat = {'name': re.sub(r'[^A-Za-z0-9_]+', '_', os.path.splitext(b['name'])[0]) or 'untextured',
                   'pbrMetallicRoughness': pbr}
            if alpha:
                mat.update({'alphaMode': 'MASK', 'alphaCutoff': 0.5, 'doubleSided': True})
            elif two_sided:
                mat['doubleSided'] = True
            if role in painted:
                mat['extras'] = {'depthOffset': PAINT_DEPTH_OFFSET}
            mat_cache[mkey] = glb.material(mat)
        pos = np.concatenate([p[0] for p in b['parts']])
        nrm = np.concatenate([p[1] for p in b['parts']])
        uv = np.concatenate([p[2] for p in b['parts']])
        col = np.concatenate([p[3] for p in b['parts']])
        off, idx = 0, []
        for p in b['parts']:
            idx.append(p[4] + off)
            off += len(p[0])
        idx = np.concatenate(idx)
        ln = np.linalg.norm(nrm, axis=1, keepdims=True)
        nrm = np.where(ln > 1e-6, nrm / np.maximum(ln, 1e-12), [0.0, 1.0, 0.0])
        # vertex colours only where the mod lit or tinted its vertices
        col = col if (col != 255).any() else None
        stem = re.sub(r'[^A-Za-z0-9]+', '_', os.path.splitext(b['name'])[0]).strip('_').lower() or 'untextured'
        glb.mesh(f"{names[role]}_{i:03d}_{stem}", pos, nrm, uv, col, idx, mat_cache[mkey])

    # the lap, the pit lane and the start
    glb.line('Track_Centreline', C, True)
    if PP is not None:
        glb.line('Track_PitLane', pit_path(PP), False)

    # the start line: the painted line (`startLineTexture`) on the lap, else the first waypoint
    start = C[0]
    line_tex = cfg.get('startLineTexture')
    if line_tex:
        pts = [g['pos'][np.unique(g['idx'])] for it, m, g in parts
               if it['hat'] and os.path.splitext(diffuse(m) or '')[0].upper() == line_tex]
        if pts:
            start = np.concatenate(pts).mean(0)
    k = int(np.argmin(np.linalg.norm(C[:, [0, 2]] - start[[0, 2]], axis=1)))
    start = C[k]
    fwd = C[(k + 2) % len(C)] - C[k - 2]
    fwd[1] = 0.0
    fwd /= np.linalg.norm(fwd)
    up = np.array([0.0, 1.0, 0.0])
    right = np.cross(fwd, up)
    glb.node('Track_Start', matrix=[*right, 0.0, *fwd, 0.0, *up, 0.0, *start, 1.0])
    log(f'  start line at ({start[0]:.1f}, {start[2]:.1f}), lap waypoint {k}')

    os.makedirs(out_dir, exist_ok=True)
    out_glb = os.path.join(out_dir, f'{tid}.glb')
    glb.write(out_glb)
    log(f'  wrote {out_glb}: {len(glb.j["meshes"])} meshes, {len(glb.j["materials"])} materials, '
        f'{len(glb.j["images"])} images, {os.path.getsize(out_glb) / 1e6:.1f} MB')

    # the settings: the grid where the mod puts it, as painted boxes round each car
    settings = json.loads(json.dumps(cfg['settings']))
    boxes = []
    for p in grid:
        q = p * (1, 1, -1)
        j = int(np.argmin(np.linalg.norm(C[:, [0, 2]] - q[[0, 2]], axis=1)))
        f = C[(j + 2) % len(C)] - C[j - 2]
        f[1] = 0.0
        f /= np.linalg.norm(f)
        r = np.cross(f, up)
        # painted_grid stands the car 2 m behind its box's front line
        front, back = q + f * 2.0, q - f * 3.0
        boxes.append([[round(float(v), 3) for v in pt] for pt in (front - r, front + r, back + r, back - r)])
    if boxes:
        settings['gridBoxes'] = boxes
    # the pit boxes: the teams' stalls, which team-mates share
    if stalls:
        settings['pitBoxes'] = [[round(float(v), 3) for v in p * (1, 1, -1)] for p in stalls]
    out_json = os.path.join(out_dir, f'{tid}.json')
    with open(out_json, 'w', encoding='utf-8') as f:
        json.dump(settings, f, indent=2, ensure_ascii=False)
        f.write('\n')
    log(f'  wrote {out_json} ({len(boxes)} grid boxes, {len(stalls)} pit boxes)')


def main():
    ap = argparse.ArgumentParser(description=__doc__.strip().split('\n')[0])
    ap.add_argument('id', choices=sorted(RF1_TRACKS))
    ap.add_argument('--src', required=True, help="the mod's venue folder (holding the layout folder)")
    ap.add_argument('--out-dir', required=True, help='where <id>.glb and <id>.json go')
    args = ap.parse_args()
    build(args.id, os.path.expanduser(args.src), os.path.expanduser(args.out_dir))


if __name__ == '__main__':
    sys.exit(main())
