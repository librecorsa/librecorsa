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
import copy
import hashlib
import io
import json
import os
import re
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402
from scipy import ndimage  # noqa: E402
from scipy.spatial import cKDTree  # noqa: E402

import unpack_rf1_mas as mas  # noqa: E402

Image.MAX_IMAGE_PIXELS = None

DEFAULT_ROLES = [
    ('skip', r'^(RD|GRN|GREEN|YELLOW|YLO|CAUTIONLIGHT)GLOW\d*$'),
    ('pit', r'PITLANE|PIT_CONC|PITROAD'),
    ('kerb', r'KERB|CURB|RIPPLE|^RMBL|RUMBLE'),
    ('road', r'ROAD|ASPHALT|ASFALTO|TARMAC|TRACK|PISTA'),
    ('runoff', r'RUNOFF|PAVING|CONCRETE'),
    ('grass', r'GRASS|TURF'),
    ('gravel', r'SAND|GRAVEL'),
    ('paint', r''),
]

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
    """Parse an rFactor .scn file into (instances, search_paths, mas_files).
    instances: [{name, mesh, coll, hat, render, moveable}] for every MeshFile in each Instance block."""
    text = open(path, 'rb').read().decode('latin-1')
    text = re.sub(r'//[^\n]*', '', text)
    search_paths = [p.strip().strip('"') for p in re.findall(r'^\s*SearchPath\s*=\s*(.+?)\s*$', text, re.M | re.I)]
    mas_files = [m.strip().strip('"') for m in re.findall(r'^\s*MASFile\s*=\s*(.+?)\s*$', text, re.M | re.I)]
    out = []
    for name, body in re.findall(r'Instance\s*=\s*([^\s{]+)\s*\{([^{}]*)\}', text):
        meshes = re.findall(r'MeshFile\s*=\s*([^\s]+)([^\n]*)', body, re.I)
        if not meshes:
            continue
        inst_lines = '\n'.join(ln for ln in body.splitlines() if not re.search(r'MeshFile\s*=', ln, re.I))
        for mesh, tail in meshes:
            def flag(k, default=False):
                m_line = re.search(rf'\b{k}\s*=\s*(True|False)', tail, re.I)
                if m_line:
                    return m_line.group(1).lower() == 'true'
                m_inst = re.search(rf'\b{k}\s*=\s*(True|False)', inst_lines, re.I)
                if m_inst:
                    return m_inst.group(1).lower() == 'true'
                return default
            out.append({
                'name': name, 'mesh': mesh, 'coll': flag('CollTarget', False), 'hat': flag('HATTarget', False),
                'render': flag('Render', True), 'moveable': flag('Moveable', False),
            })
    return out, search_paths, mas_files


# --- GMT meshes ----------------------------------------------------------------------------------------------------

GMT_MAT_HEADER = 972
GMT_TEX_BASE = 172
GMT_TEX_ANIM_COUNT_OFF = 168


def read_gmt_bytes(b, name='<gmt>'):
    """Parse GMT bytes into materials [{name, flags, textures}] and vertex groups [{material, pos, nrm, col, uv, idx}]"""
    nbytes = len(b)
    if nbytes < 380:
        raise ValueError(f'{name}: too short to be a GMT ({nbytes} bytes)')

    def check(off, size, what):
        if off < 0 or size < 0 or off + size > nbytes:
            raise ValueError(f'{name}: {what} at offset {off} (+{size} bytes) runs past end of file ({nbytes} bytes)')

    u32 = lambda o: struct.unpack_from('<I', b, o)[0]  # noqa: E731
    mat_off = u32(0) + 4
    check(mat_off, 4, 'material table count')
    n_mats = u32(mat_off)
    mats = []
    r = mat_off + 4
    for mi in range(n_mats):
        check(r, GMT_MAT_HEADER, f'material {mi} header')
        n_tex = u32(r + 968)
        t_off = r + GMT_MAT_HEADER
        texs = []
        for ti in range(n_tex):
            check(t_off, GMT_TEX_BASE, f'material {mi} texture stage {ti}')
            texs.append(cstr(b[t_off:t_off + 64]))
            anim_count = u32(t_off + GMT_TEX_ANIM_COUNT_OFF)
            anim_bytes = anim_count * 4
            check(t_off + GMT_TEX_BASE, anim_bytes,
                  f'material {mi} texture stage {ti} animation data ({anim_count} frames)')
            t_off += GMT_TEX_BASE + anim_bytes
        mats.append({'name': cstr(b[r:r + 64]), 'flags': u32(r + 64), 'textures': texs})
        r = t_off
    n_groups, groups_off = struct.unpack_from('<2I', b, 372)
    check(groups_off + 4, n_groups * 132, 'vertex group table')
    groups = []
    for g in range(n_groups):
        r = groups_off + 4 + g * 132
        fmt, vb, _, uvb, _, _, nv, _, ni, ib = struct.unpack_from('<10I', b, r)
        if not nv or not ni:
            continue
        check(vb + 4, nv * 32, f'group {g} vertex buffer')
        check(uvb + 4, nv * 32, f'group {g} UV buffer')
        check(ib + 4, ni * 2, f'group {g} index buffer')
        V = np.frombuffer(b, dtype='<f4', count=nv * 8, offset=vb + 4).reshape(nv, 8)
        C = np.frombuffer(b, dtype='<u4', count=nv * 8, offset=vb + 4).reshape(nv, 8)[:, 6]
        UV = np.frombuffer(b, dtype='<f4', count=nv * 8, offset=uvb + 4).reshape(nv, 8)[:, :2]
        idx = np.frombuffer(b, dtype='<u2', count=ni, offset=ib + 4).astype(np.int64).reshape(-1, 3)
        if idx.max() >= nv:
            raise ValueError(f'{name}: group {g} indexes past its {nv} vertices')
        # mirrored in z: rFactor's left-handed frame to glTF's right-handed one
        pos = V[:, :3].astype(np.float64) * (1, 1, -1)
        nrm = V[:, 3:6].astype(np.float64) * (1, 1, -1)
        # colour: D3D's ARGB as bytes B, G, R, A
        col = np.stack([(C >> 16) & 255, (C >> 8) & 255, C & 255, C >> 24], 1).astype(np.uint8)
        groups.append({'material': u32(r + 56), 'format': fmt, 'pos': pos, 'nrm': nrm, 'col': col,
                       'uv': UV.astype(np.float32), 'idx': idx})
    return mats, groups


def read_gmt(path):
    """A GMT's materials [{name, flags, textures}] and vertex groups [{material, pos, nrm, col, uv, idx}]"""
    with open(path, 'rb') as f:
        return read_gmt_bytes(f.read(), os.path.basename(path))


# --- waypoints -----------------------------------------------------------------------------------------------------

def vec(s):
    return np.array([float(x) for x in s.split(',')])


def read_aiw(path):
    """The waypoints [{pos, perp, width, branch, prev, next}] (rFactor's frame), the grid's car positions and the
    teams' pit stalls (where a car stops for service, in team order)"""
    text = open(path, 'rb').read().decode('latin-1')
    m = re.search(r'^\[GRID\][^\n]*(.*?)(?=^\[|\Z)', text, re.M | re.S)
    grid = [vec(p) for p in re.findall(r'GridIndex=\d+\s*Pos=\(([^)]*)\)', m.group(1))] if m else []
    m = re.search(r'^\[PITS\][^\n]*(.*?)(?=^\[|\Z)', text, re.M | re.S)
    stalls = [vec(p) for p in re.findall(r'PitPos=\(([^)]*)\)', m.group(1))] if m else []
    wps = []
    required = ('wp_pos', 'wp_perp', 'wp_width', 'wp_branchID', 'WP_PTRS')
    for wi, chunk in enumerate(text.split('wp_pos=')[1:]):
        f = dict(re.findall(r'^(\w+)=\(([^)]*)\)', 'wp_pos=' + chunk, re.M))
        missing = [k for k in required if f.get(k) is None]
        if missing:
            raise ValueError(f'{path}: waypoint {wi} missing required key(s): {", ".join(missing)}')
        raw_ptrs = f.get('WP_PTRS', '')
        try:
            ptrs = [int(float(x)) for x in raw_ptrs.split(',')]
        except ValueError as e:
            raise ValueError(f'{path}: waypoint {wi} invalid WP_PTRS={raw_ptrs!r}') from e
        if len(ptrs) < 2:
            raise ValueError(f'{path}: waypoint {wi} WP_PTRS requires at least 2 entries, got {raw_ptrs!r}')
        try:
            pos = vec(f.get('wp_pos', ''))
            perp = vec(f.get('wp_perp', ''))
            width = vec(f.get('wp_width', ''))
            branch = int(float(f.get('wp_branchID', '')))
        except ValueError as e:
            raise ValueError(f'{path}: waypoint {wi} has malformed numeric field ({e})') from e
        if len(pos) < 3 or len(perp) < 3 or len(width) < 2:
            raise ValueError(f'{path}: waypoint {wi} has incomplete vector fields')
        wps.append({'pos': pos[:3], 'perp': perp[:3], 'width': width, 'branch': branch,
                    'prev': ptrs[0], 'next': ptrs[1]})
    return wps, grid, stalls


# --- GDB metadata --------------------------------------------------------------------------------------------------

def read_gdb(path):
    """Parse an rFactor <layout>.gdb file for default track metadata and pit speed limits."""
    text = open(path, 'rb').read().decode('latin-1')
    text = re.sub(r'//[^\n]*', '', text)
    raw = {}
    for k, v in re.findall(r'^\s*([A-Za-z][A-Za-z0-9_ ]*?)\s*=\s*(.+?)\s*$', text, re.M):
        key = re.sub(r'\s+', '', k).lower()
        raw.setdefault(key, v.strip())
    out = {}
    venue = raw.get('venuename')
    track = raw.get('trackname')
    event = raw.get('eventname') or raw.get('grandprixname')
    if venue and track and venue.lower() != track.lower():
        out['name'] = venue
        out['layout'] = track
    elif track or venue:
        out['name'] = track or venue
        if event:
            out['layout'] = event
    elif event:
        out['layout'] = event
    loc = raw.get('location')
    if loc:
        parts = [p.strip() for p in loc.split(',') if p.strip()]
        if len(parts) >= 2:
            out['city'] = parts[0]
            out['country'] = parts[-1]
        elif parts:
            out['city'] = parts[0]
    ttype = raw.get('tracktype', '').lower()
    if ttype:
        if 'oval' in ttype:
            out['type'] = 'oval'
        elif 'street' in ttype or 'temporary' in ttype:
            out['type'] = 'street'
        else:
            out['type'] = 'permanent'
    alt = raw.get('altitude')
    if alt:
        m = re.search(r'-?\d+(?:\.\d+)?', alt)
        if m:
            val = float(m.group(0))
            out['baseAltitudeM'] = int(val) if val.is_integer() else val
    for pit_key in ('racepitkph', 'normalpitkph'):
        pit_raw = raw.get(pit_key)
        if pit_raw:
            m = re.search(r'\d+(?:\.\d+)?', pit_raw)
            if m:
                val = float(m.group(0))
                out['pitSpeedLimitKmh'] = int(val) if val.is_integer() else val
                break
    return out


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
    if not ids:
        return [], False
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
    """Textures by name across loose search folders and MAS archives: rFactor looks a map up by stem."""

    def __init__(self, folders, archives=()):
        if isinstance(folders, (str, os.PathLike)):
            folders = [str(folders)]
        self.by_stem = {}
        for folder in folders:
            if not os.path.isdir(folder):
                continue
            for f in sorted(os.listdir(folder)):
                stem, ext = os.path.splitext(f)
                if ext.lower() in TEX_EXTS:
                    self.by_stem.setdefault(stem.lower(), []).append(('file', f, os.path.join(folder, f)))
        for arc in archives:
            for f in sorted(arc.names()):
                stem, ext = os.path.splitext(f)
                if ext.lower() in TEX_EXTS:
                    self.by_stem.setdefault(stem.lower(), []).append(('mas', f, arc))
        self.cache = {}

    def _entry(self, name):
        stem, ext = os.path.splitext(name)
        entries = self.by_stem.get(stem.lower(), [])
        if not entries:
            return None
        ext_l = ext.lower()
        def rank(item):
            kind, fname, _ = item
            fext = os.path.splitext(fname)[1].lower()
            return (fext != ext_l, 0 if kind == 'file' else 1, TEX_EXTS.index(fext))
        return sorted(entries, key=rank)[0]

    def path(self, name):
        item = self._entry(name)
        if item is None:
            return None
        kind, fname, src = item
        return src if kind == 'file' else f'{src.path}:{fname}'

    def load(self, name):
        """{key, png, alpha, flat_rgb} for a texture name, or None when absent"""
        if name in self.cache:
            return self.cache[name]
        item = self._entry(name)
        out = None
        if item is not None:
            kind, fname, src = item
            try:
                if kind == 'file':
                    im = Image.open(src)
                else:
                    im = Image.open(io.BytesIO(src.read(fname)))
                im.load()
                im = im.convert('RGBA')
            except Exception as e:  # noqa: BLE001
                log(f'  {fname}: unreadable ({e})')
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
                out = {'key': key, 'png': png, 'alpha': alpha, 'flat_rgb': flat, 'name': fname}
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


def _find_file_ci(folder, filename):
    if not os.path.isdir(folder):
        return None
    target = filename.lower()
    for f in os.listdir(folder):
        if f.lower() == target:
            return os.path.join(folder, f)
    return None


def _resolve_layout(src, layout):
    """Locate (layout_folder, layout_stem, scn_path) for an explicit or auto-detected layout."""
    if layout:
        cand_dir = os.path.join(src, layout)
        scn = _find_file_ci(cand_dir, layout + '.scn')
        if scn:
            return cand_dir, layout, scn
        scn = _find_file_ci(src, layout + '.scn')
        if scn:
            return src, layout, scn
        raise SystemExit(f'could not find {layout}.scn in {cand_dir} or {src}')
    direct = [f for f in sorted(os.listdir(src)) if f.lower().endswith('.scn')]
    if len(direct) == 1:
        stem = os.path.splitext(direct[0])[0]
        return src, stem, os.path.join(src, direct[0])
    found = []
    for entry in sorted(os.listdir(src)):
        sub = os.path.join(src, entry)
        if not os.path.isdir(sub):
            continue
        scn = _find_file_ci(sub, entry + '.scn')
        if scn:
            found.append((sub, entry, scn))
        else:
            scns = [f for f in sorted(os.listdir(sub)) if f.lower().endswith('.scn')]
            if len(scns) == 1:
                found.append((sub, os.path.splitext(scns[0])[0], os.path.join(sub, scns[0])))
    if len(found) == 1:
        return found[0]
    if not found:
        raise SystemExit(f'no .scn layout found under {src}; pass --layout <name>')
    names = ', '.join(x[1] for x in found)
    raise SystemExit(f'multiple layouts found under {src} ({names}); pass --layout <name>')


def _resolve_search_dirs(src, folder, search_paths):
    """Build ordered, deduplicated list of existing directories from folder, src, and SearchPath directives."""
    dirs = []
    seen = set()

    def add(d):
        if not os.path.isdir(d):
            return
        rp = os.path.realpath(d)
        if rp not in seen:
            seen.add(rp)
            dirs.append(d)

    add(folder)
    add(src)
    parent = os.path.dirname(os.path.abspath(src))
    for raw_sp in search_paths:
        sp = raw_sp.replace('\\', os.sep).strip()
        if not sp:
            continue
        for base in (folder, src, parent):
            add(os.path.normpath(os.path.join(base, sp)))
    return dirs


def _load_mas_archives(search_dirs, mas_files):
    """Locate and open MASFile archives across search_dirs; skip missing optional *SKY.mas with a log note."""
    archives = []
    seen = set()
    for mas_name in mas_files:
        norm = mas_name.replace('\\', os.sep).strip()
        base_name = os.path.basename(norm)
        found = None
        for d in search_dirs:
            cand = os.path.join(d, norm)
            if os.path.isfile(cand):
                found = cand
                break
            ci = _find_file_ci(d, base_name)
            if ci and os.path.isfile(ci):
                found = ci
                break
        if not found:
            if re.search(r'sky\.mas$', base_name, re.I):
                log(f'  skipping missing optional sky archive: {mas_name}')
            else:
                log(f'  archive not found (skipping): {mas_name}')
            continue
        rp = os.path.realpath(found)
        if rp in seen:
            continue
        seen.add(rp)
        try:
            arc = mas.MasArchive(found)
        except mas.MasError as e:
            raise SystemExit(f'failed to open MAS archive {found}: {e}') from e
        archives.append(arc)
        log(f'  loaded MAS archive {os.path.basename(found)} ({len(arc.names())} files)')
    return archives


def build(tid, src, out_dir, layout=None, config_path=None):
    cfg = copy.deepcopy(RF1_TRACKS[tid]) if tid in RF1_TRACKS else {}
    if config_path:
        with open(config_path, encoding='utf-8') as f:
            user_cfg = json.load(f)
        user_settings = user_cfg.pop('settings', None)
        cfg.update(user_cfg)
        if user_settings:
            cfg.setdefault('settings', {}).update(user_settings)
    if layout:
        cfg['layout'] = layout
    folder, layout_name, scn_path = _resolve_layout(src, cfg.get('layout'))
    cfg['layout'] = layout_name

    raw_roles = cfg.get('roles')
    if not raw_roles:
        log(f'  warning: {tid} omits texture role rules; using default roles (unmatched faces fall back to paint)')
        raw_roles = DEFAULT_ROLES
    roles = [(r, re.compile(rx)) for r, rx in raw_roles]

    inst, search_paths, mas_files = read_scn(scn_path)
    search_dirs = _resolve_search_dirs(src, folder, search_paths)
    archives = _load_mas_archives(search_dirs, mas_files)

    files = {}
    for d in search_dirs:
        for f in sorted(os.listdir(d)):
            fp = os.path.join(d, f)
            if os.path.isfile(fp):
                files.setdefault(f.lower(), fp)

    tex = Textures(search_dirs, archives)
    log(f'{tid}: {len(inst)} meshes in the scene')

    # every face, with what it is
    parts = []      # (instance, material dict, group)
    missing_mesh, missing_tex = [], {}
    for it in inst:
        if not it['render']:
            continue
        mesh_key = it['mesh'].lower()
        p = files.get(mesh_key)
        if p:
            mats, groups = read_gmt(p)
        else:
            arc = next((a for a in archives if mesh_key in a), None)
            if arc is None:
                missing_mesh.append(it['mesh'])
                continue
            try:
                gmt_bytes = arc.read(it['mesh'])
            except mas.MasError as e:
                raise SystemExit(f'failed to read {it["mesh"]} from {arc.label}: {e}') from e
            mats, groups = read_gmt_bytes(gmt_bytes, f'{arc.label}:{it["mesh"]}')
        for g in groups:
            m = mats[g['material']] if g['material'] < len(mats) else {'name': '', 'flags': 0, 'textures': []}
            parts.append((it, m, g))
    if missing_mesh:
        log(f'  meshes not found in search paths or archives (left out): {", ".join(sorted(set(missing_mesh)))}')

    def diffuse(m):
        """The material's diffuse map: its first texture, or the first of its others available when the first is
        absent (Daytona's fences name the base game's FNCEA first, then their own OVAL_FENCE); '' for none.
        None if the texture name is non-printable (corrupt material)."""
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
        d = diffuse(m)
        role = role_of(d, roles) if d else 'paint'
        if not it['hat'] or role not in DRIVABLE:
            continue
        n, _ = face_normals(g['pos'], g['idx'])
        T = g['pos'][g['idx']][n[:, 1] > DRIVE_MIN_NY]
        drive_tris.append(T)
        if role == 'road':
            road_tris.append(T)
    if not drive_tris or not road_tris:
        raise SystemExit(f'{tid}: no drivable road triangles found; check texture role rules (--config) and HATTarget meshes')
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
    aiw_path = _find_file_ci(folder, layout_name + '.aiw') or os.path.join(folder, layout_name + '.aiw')
    wps, grid, stalls = read_aiw(aiw_path)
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
            log(f'  {it["mesh"]}: material {g["material"]} failed validation '
                f'(unprintable texture {m["textures"][0]!r}, {len(g["idx"])} faces skipped)')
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

    # the settings: GDB defaults, then preset/config overrides, then grid and pit boxes
    gdb_path = _find_file_ci(folder, layout_name + '.gdb')
    settings = read_gdb(gdb_path) if gdb_path else {}
    settings.update(json.loads(json.dumps(cfg.get('settings', {}))))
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
    ap.add_argument('id', help=f'track id (presets: {", ".join(sorted(RF1_TRACKS))}, or any custom id)')
    ap.add_argument('--src', required=True, help="the mod's venue folder (holding the layout folder)")
    ap.add_argument('--out-dir', required=True, help='where <id>.glb and <id>.json go')
    ap.add_argument('--layout', help='layout subfolder / stem of <layout>.scn and <layout>.aiw')
    ap.add_argument('--config', help='optional JSON config file overriding roles, layout, and settings')
    args = ap.parse_args()
    build(args.id, os.path.expanduser(args.src), os.path.expanduser(args.out_dir),
          layout=args.layout, config_path=os.path.expanduser(args.config) if args.config else None)


if __name__ == '__main__':
    sys.exit(main())
