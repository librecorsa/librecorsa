"""Port an Assetto Corsa car (.kn5 + one skin) into LibreCorsa's ported-car GLB layout.

usage: python -P scripts/cars/port_ac_car.py <ac car folder> <out.glb> [--car liana] [--skin light_blue] [--kn5 x.kn5]

    uv run --python 3.14 --no-project --with numpy --with pillow python -P scripts/cars/port_ac_car.py \
      path/to/suzuki_liana public/cars/liana/model/liana.glb --skin light_blue
    uv run --python 3.14 --no-project --with numpy --with pillow python -P scripts/cars/port_ac_car.py \
      <unpacked MTRacing_496R.rar>/content/cars/mt_mtr_496r public/cars/mtr-496r/model/mtr-496r.glb

Each car has a preset (`PRESETS`): its material table, the nodes and materials it leaves out, the skin files that
override the kn5's, how its tyres and spinning parts are named, and its windscreen. `--car` picks one; by default the
car folder's name does, and a car with none gets an automatic one (`auto_preset`: found in the model, see there). The
reader, the hierarchy split, the multi-map paint bake and the camera reads are generic AC.
The car folder is read only. Its LODs (`<car>_B/C/D.kn5`), `collider.kn5`, damage and dirt textures are left out. The
blurred rims (`RIM_BLUR_*` nodes, or blur materials under a wheel) are kept as each wheel's `WHEEL_xx_RIMBLUR`, which
the game fades in by wheel speed (corner-rig.ts); `--no-rim-blur` leaves them out as before.

Output node layout (read by src/lib/ported-car-model.ts):
    CAR (extras: wheelCentres, tyreRadius, tyreHalfWidth, wheelbaseM, trackWidthM, steer, cameras, source)
      BODY              body, cabin, glass and lights, one mesh per material
        MIRROR_n        a mirror mirrors.ini names ([MIRROR_n] NAME=<kn5 mesh>), its glass in a material of its own
                        (extras: mirror {node, kn5}); CAR's extras list them as `mirrors`
      STEER             steering wheel pivot (AC's STEER_HR: local +Z down the column into the dash); a preset's
                        `steer_nodes` (a screen, shift lights) are child nodes of their own, named as in the kn5
      WHEEL_RF          hub pivot at the tyre's centre
        WHEEL_RF_RIM    wheel, hubcap, brake disc / drum (one primitive per material); a car whose discs sit beside the
                        wheel (`DISC_RF`, the preset's `spinning`) has them here too
        WHEEL_RF_TYRE   tyre, one primitive (the tyre deformation shader)
        WHEEL_RF_RIMBLUR the mod's blurred rim (its blur texture, blended), where it has one: shown at speed
      WHEEL_LF / WHEEL_RR / WHEEL_LR
      HUB_RF            what hangs off the corner's SUSP_RF (upright, calliper, a fixed hub fairing), at the tyre's
                        centre: steered and sprung with the wheel, not spinning (only where the kn5 has any)

Axes: AC's kn5 frame is already the rig's (+X left, +Y up, +Z forward, metres, right-handed, counter-clockwise
faces), so the only change is a shift: lowest tyre point to y = 0, X centred on the wheels.

Paint: the body's ksPerPixelMultiMap shader multiplies its diffuse by the skin's detail colour where the diffuse alpha
is 0 (`diffuse * (detail * (1 - a) + a)`, sampled in AC's gamma space); `bake_multimap` bakes that into one opaque
colour texture, so the paint carries the skin's colour and the badges (alpha 1) their own.
"""
import argparse
import configparser
import errno
import hashlib
import io
import json
import math
import mmap
import os
import re
import struct
import sys
import traceback

import numpy as np
from PIL import Image, ImageFile

# An optimised JPEG written to memory (TexturePool._add) is encoded into one buffer of max(MAXBLOCK, width x height)
# bytes below quality 95: a detailed normal map at quality 92 with full-resolution chroma needs more, and libjpeg fails
# with "Suspension not allowed here" / "broken data stream". A larger floor only grows the buffer: the bytes written
# are the same.
ImageFile.MAXBLOCK = max(ImageFile.MAXBLOCK, 64 << 20)

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import ac_ext_config  # noqa: E402
from port_sketchfab_gt3 import GlbWriter, make_steer_frame  # noqa: E402

CORNERS = ('RF', 'LF', 'RR', 'LR')

# ---------------------------------------------------------------------------------------------------------------------
# KN5 reader (a copy of scripts/tracks/port_ac_track.py's, recording each node's parent)
# ---------------------------------------------------------------------------------------------------------------------


class _Reader:
    def __init__(self, data):
        self.b = memoryview(data)
        self.o = 0

    def take(self, n):
        # Past the end, or backwards (a damaged length, which would read the same bytes round and round)
        if n < 0 or self.o + n > len(self.b):
            raise ValueError('it ends before what it says it holds')
        v = self.b[self.o:self.o + n]
        self.o += n
        return v

    def i32(self):
        return struct.unpack('<i', self.take(4))[0]

    def u8(self):
        return self.take(1)[0]

    def f32(self, n=1):
        v = np.frombuffer(self.take(4 * n), '<f4').astype(np.float64)
        return v[0] if n == 1 else v

    def str(self):
        return bytes(self.take(self.i32())).decode('utf-8', 'replace')


def _texture_record_at(b, o):
    """Whether a kn5 texture record (its flag, its name's length, the name, then the texture's size and its bytes, all
    in the file) plausibly starts at `o`"""
    if o + 8 > len(b):
        return False
    flag, n = struct.unpack_from('<ii', b, o)
    if flag not in (0, 1) or not 0 < n <= 1024 or o + 12 + n > len(b):
        return False
    name = bytes(b[o + 8:o + 8 + n])
    size = struct.unpack_from('<i', b, o + 8 + n)[0]
    return all(32 <= c < 127 or c >= 128 for c in name) and 0 < size <= len(b) - (o + 12 + n)


def _materials_at(b, o):
    """Whether the material section (its count, then the first material's name and its shader's) plausibly starts at
    `o`: where an empty texture record (above) is the section's last"""
    if o + 8 > len(b):
        return False
    n, k = struct.unpack_from('<ii', b, o)
    if n == 0:
        return True
    if not 0 < n < 100000 or not 0 < k <= 1024 or o + 12 + k > len(b):
        return False
    k2 = struct.unpack_from('<i', b, o + 8 + k)[0]
    return 0 < k2 <= 256 and o + 12 + k + k2 <= len(b)


class EncryptedKn5(ValueError):
    """A kn5 an extension has encrypted (`ext_encrypted_tail`): what it holds as a kn5 is a decoy, and the model
    itself can't be read"""

    def __init__(self, path):
        self.path = path
        super().__init__(f"refused: {os.path.basename(path)} is encrypted by an extension (its KN5 encryption, as "
                         "some mods are): read by anything but the extension it is a decoy, a shattered model in flat blue, "
                         "so it can't be converted. An unencrypted copy from the mod's author would convert")


# The blocks an extension's KN5 encryption appends after the model, each a length-prefixed name and its bytes:
# a mesh's real vertices (`ver.<mesh>.x`, `.i`, `.k`, `.f`), a texture's (`tex.<texture>.d`, ...), the key's
# (`met.user.a`, ...) and the data.acd it is tied to (`acd.checksum.e`). The kn5 before them is a decoy the extension draws
# over: every mesh's triangles joining the wrong vertices and every texture a 1 x 1 pure blue PNG (in the game without
# the extension, and to any other reader, the car is a shattered blue crystal)
_EXT_BLOCK = re.compile(rb'[a-z]{3}\.[\x20-\x7e]')


def ext_encrypted_tail(b, o):
    """Whether bytes `b` from `o`, where a kn5's node tree ends (and a plain kn5 does), start one of the blocks an
    extension's encryption appends (`_EXT_BLOCK`)"""
    if len(b) - o < 9:
        return False
    n = struct.unpack_from('<i', b, o)[0]
    return 2 < n <= 1024 and o + 8 + n <= len(b) and _EXT_BLOCK.match(bytes(b[o + 4:o + 4 + n])) is not None


def decoy_kn5(textures, nodes):
    """Whether a kn5 is the decoy an extension's encryption leaves, by its look alone (for an encrypter whose
    blocks `ext_encrypted_tail` doesn't find): every texture a 1 x 1 PNG, and its triangles at random to their vertices'
    normals (a face agrees with them about a quarter of the time; 0.8 and more for nearly every real model, and over a
    third for the oddest of 2000 checked)"""
    one_px = b'\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x01\0\0\0\x01'
    if len(textures) < 4 or not all(v[:24] == one_px for v in textures.values()):
        return False
    good = total = 0
    for nd in nodes:
        m = nd['mesh']
        if m is None or len(m['idx']) < 3:
            continue
        p, t = m['pos'], m['idx'][:len(m['idx']) // 3 * 3].reshape(-1, 3)
        if t.max() >= len(p):
            continue
        fn = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
        vn = m['nrm'][t].sum(1)
        dot = (fn * vn).sum(1)
        ok = np.abs(dot) > 0
        good += int((dot[ok] > 0.5 * np.linalg.norm(fn[ok], axis=1) * np.linalg.norm(vn[ok], axis=1)).sum())
        total += int(ok.sum())
    return total >= 1000 and good / total < 0.5


# A coordinate past this (m) is no part of a model: a damaged file's, or an exporter's overflow
WILD_M = 1e6


def sound_mesh(v, idx, floats):
    """A kn5 mesh's vertices and triangles without what a damaged file or a broken exporter leaves in them, and how many
    triangles that took: those naming a vertex the mesh hasn't, or one whose place is no number (or past WILD_M), which
    a graphics card draws as nothing or as a spike across the scene; and a normal or UV (the columns `floats`) that is
    no number made 0. A sound mesh comes back as it is"""
    n = len(v)
    wild = ~(np.abs(v[:, :3]) < WILD_M).all(1)
    odd = ~np.isfinite(v[:, floats])
    past = len(idx) > 0 and int(idx.max()) >= n
    if not past and not wild.any() and not odd.any():
        return v, idx, 0
    v = v.copy()
    tri = idx[:len(idx) // 3 * 3].reshape(-1, 3)
    ok = (tri < n).all(1)
    ok[ok] = ~wild[tri[ok]].any(1)
    v[:, floats] = np.where(odd, 0, v[:, floats])
    if wild.any():
        v[wild, :3] = 0 if wild.all() else v[~wild, :3][0]
    return v, tri[ok].reshape(-1), int((~ok).sum())


def read_kn5(path):
    """Textures {name: bytes}, materials [{name, shader, blend, alpha_tested, props, maps}] and nodes (depth-first) with
    `parent` (index or None), `active` (own flag and every ancestor's), `world` (4x4), `local` (4x4, a transform node's
    own) and `mesh`. A skinned mesh (a driver's suit) also has `bones` ([(node name, inverse bind 4x4)]), `joints` and
    `weights` (4 per vertex, the joints as indices into `bones`).

    The file is mapped, not read: what is kept (each texture's bytes, the meshes) is copied out of it, and the rest is
    never held, so a 700 MB model costs its textures' size in memory, not twice the file's.

    Raises EncryptedKn5 for a model an extension has encrypted (`ext_encrypted_tail`, `decoy_kn5`), whose kn5
    is a decoy"""
    if os.path.getsize(path) < 10:
        raise ValueError(f'{path}: not a kn5 file')
    with open(path, 'rb') as fh:
        mapped = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
    r = _Reader(mapped)
    if bytes(r.take(6)) != b'sc6969':
        raise ValueError(f'{path}: not a kn5 file')
    version = r.i32()
    if version > 5:
        r.i32()
    textures = {}
    for _ in range(r.i32()):
        # An empty record some exporters write first: four zero bytes, counted as one of the textures
        if not _texture_record_at(r.b, r.o) and r.b[r.o:r.o + 4] == bytes(4) and (
                _texture_record_at(r.b, r.o + 4) or _materials_at(r.b, r.o + 4)):
            r.take(4)
            continue
        r.i32()
        tname = r.str()
        textures[tname] = bytes(r.take(r.i32()))
    materials = []
    for _ in range(r.i32()):
        mname, shader = r.str(), r.str()
        blend, tested = r.u8(), bool(r.u8())
        r.i32()
        props = {}
        for _ in range(r.i32()):
            pname = r.str()
            props[pname] = float(r.f32())
            r.f32(9)
        maps = {}
        for _ in range(r.i32()):
            slot = r.str()
            r.i32()
            maps[slot] = r.str()
        materials.append({'name': mname, 'shader': shader, 'blend': blend, 'alpha_tested': tested, 'props': props,
                          'maps': maps})

    nodes = []
    lost = 0

    def parse_node(parent_mat, parent_active, parent):
        nonlocal lost
        kind = r.i32()
        name = r.str()
        nchild = r.i32()
        active = bool(r.u8()) and parent_active
        mat4 = parent_mat
        local = np.eye(4)
        mesh = None
        bones = None
        if kind == 1:
            local = r.f32(16).reshape(4, 4).T
            if not (np.abs(local) < WILD_M).all():
                local = np.eye(4)
            mat4 = parent_mat @ local
        elif kind in (2, 3):
            r.u8()  # cast shadows
            visible, transparent = bool(r.u8()), bool(r.u8())
            if kind == 3:  # skinned: bone names and inverse bind matrices
                bones = [(r.str(), r.f32(16).reshape(4, 4).T) for _ in range(r.i32())]
            n = r.i32()
            stride = 44 if kind == 2 else 76
            v = np.frombuffer(r.take(n * stride), '<f4').reshape(n, stride // 4).astype(np.float32)
            idx = np.frombuffer(r.take(r.i32() * 2), '<u2').copy()
            mat_idx = r.i32()
            r.i32()
            r.take(8)
            renderable = True
            if kind == 2:
                r.take(16)
                renderable = bool(r.u8())
            if not 0 <= mat_idx < len(materials):
                raise ValueError(f'the mesh {name} names a material the model has not')
            v, idx, gone = sound_mesh(v, idx, [3, 4, 5, 6, 7] + ([11, 12, 13, 14, 15, 16, 17, 18] if kind == 3 else []))
            lost += gone
            mesh = {'pos': v[:, 0:3], 'nrm': v[:, 3:6], 'uv': v[:, 6:8], 'idx': idx, 'mat': mat_idx,
                    'visible': visible, 'transparent': transparent, 'renderable': renderable}
            if bones is not None:
                # After the tangent: 4 weights, then 4 joints (as floats)
                mesh.update(bones=bones, weights=v[:, 11:15].copy(), joints=v[:, 15:19].copy())
        me = len(nodes)
        nodes.append({'name': name, 'kind': kind, 'active': active, 'world': mat4, 'local': local, 'mesh': mesh,
                      'parent': parent})
        for _ in range(nchild):
            parse_node(mat4, active, me)

    parse_node(np.eye(4), True, None)
    if lost:
        print(f"  {os.path.basename(path)}: {lost} damaged triangles (naming no vertex of their mesh, or one at no place), left out")
    if ext_encrypted_tail(r.b, r.o) or decoy_kn5(textures, nodes):
        raise EncryptedKn5(path)
    return textures, materials, nodes


def ancestors(nodes, i):
    out = []
    p = nodes[i]['parent']
    while p is not None:
        out.append(nodes[p]['name'])
        p = nodes[p]['parent']
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Car data (data/ folder, else data.acd: Assetto Corsa's per-folder key, as Content Manager unpacks it)
# ---------------------------------------------------------------------------------------------------------------------


def _i32(x):
    x &= 0xFFFFFFFF
    return x - (1 << 32) if x & 0x80000000 else x


def _cdiv(a, b):
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b >= 0) else -q


def acd_key(folder_name):
    s = [ord(c) for c in folder_name.lower()]
    n = len(s)
    k = [_i32(sum(s)), 0, 0, -125, 66, 101, 171, 171]
    for i in range(0, n - 1, 2):
        k[1] = _i32(_i32(s[i] * k[1]) - s[i + 1])
    for i in range(1, n - 3, 3):
        k[2] = _i32(-27 - s[i - 1] + _cdiv(_i32(s[i] * k[2]), s[i + 1] + 27))
    for i in range(1, n):
        k[3] = _i32(k[3] - s[i])
    for i in range(1, n - 4, 4):
        k[4] = _i32(_i32((s[i - 1] + 15) * _i32((s[i] + 15) * k[4])) + 22)
    for i in range(0, n - 2, 2):
        k[5] = _i32(k[5] - s[i])
    for i in range(0, n - 2, 2):
        k[6] = k[6] - _cdiv(k[6], s[i]) * s[i]
    for i in range(0, n - 1):
        k[7] = _i32(_cdiv(k[7], s[i]) + s[i + 1])
    return '-'.join(str(v & 0xFF) for v in k)


def read_car_data(car_dir):
    """{file name: text} of the car's data, from where the importer reads its physics (scripts/lib/mod-data.ts,
    `readCarDataWithReason`), as Assetto Corsa reads it: its data.acd when that reads (the game loads it even with a
    data folder beside it), else its data folder when that holds car.ini, else the data.acd's files, else whatever the
    data folder holds ({} when neither is there). A data folder of extension files beside a data.acd
    (a mod's proview_nodes.ini and script.lua) is not the car's data: read for it, the car lost its
    driver, mirrors and lights"""
    data_dir = os.path.join(car_dir, 'data')
    loose = {}
    if os.path.isdir(data_dir):
        # Its files: a folder in it (a mod's backup, extension data) is no file of the car's data
        loose = {f: open(os.path.join(data_dir, f), 'rb').read().decode('latin1') for f in os.listdir(data_dir)
                 if os.path.isfile(os.path.join(data_dir, f))}
    unpacked = any(f.lower() == 'car.ini' for f in loose)
    acd = os.path.join(car_dir, 'data.acd')
    if not os.path.isfile(acd):
        return loose
    packed = read_acd(acd, car_dir)
    if acd_reads(packed):
        return packed
    if unpacked:
        return loose
    # Written for the name the folder had before it was renamed
    for name in former_names(car_dir):
        theirs = read_acd(acd, name)
        if acd_reads(theirs):
            return theirs
    return packed


# One ending a copy or a second download adds to a folder's name, as mod-data.ts `COPY_ENDING`
COPY_ENDING = re.compile(r'(?:\(\d+\)|[\s_-](?:copy|kopie|copie|copia|kopya)(?:[\s_-]*\d+)?)$', re.I)


def without_copy_endings(name):
    """A folder's name without its copy endings, however many it has"""
    out = name.rstrip()
    while COPY_ENDING.search(out):
        out = COPY_ENDING.sub('', out).rstrip(' \t\r\n\f\v_-')
    return out


def former_names(car_dir):
    """The names a car's folder may have had, as mod-data.ts `formerNames` finds them: its own without a copy's ending,
    its sound bank's, the cars its sfx/GUIDs.txt lists, its models'"""
    now = os.path.basename(os.path.normpath(car_dir)).lower()
    out = []

    def add(name):
        n = name.strip().lower()
        if n and n != now and len(n) <= 120 and len(out) < 24 and n not in out:
            out.append(n)

    def files(d):
        return sorted(os.listdir(d)) if os.path.isdir(d) else []
    add(without_copy_endings(now))
    sfx = os.path.join(car_dir, 'sfx')
    for f in files(sfx):
        if re.search(r'\.bank$', f, re.I) and not re.search(r'^(?:guids|common|showroom)\b|\.strings\.bank$', f, re.I):
            add(re.sub(r'\.bank$', '', f, flags=re.I))
    guids = next((f for f in files(sfx) if f.lower() == 'guids.txt'), None)
    if guids:
        with open(os.path.join(sfx, guids), 'rb') as fh:
            for m in re.finditer(r'event:/cars/([^/\s]+)/', fh.read(1 << 20).decode('latin1'), re.I):
                add(m.group(1))
    for f in files(car_dir):
        if re.search(r'\.kn5$', f, re.I) and not re.match(r'collider', f, re.I):
            add(re.sub(r'(?:_lod_?[a-z0-9])?\.kn5$', '', f, flags=re.I))
    return out


def acd_reads(files):
    """Whether a decoded data.acd is the car's data, as mod-data.ts judges it: a car.ini with a section every one has some
    of (`readsAsCarIni`: a key a few digits off decodes to text that still looks like an INI), and no file locked by Content Manager's or an extension's protection (one encoded line in place of its values)"""
    lower = {k.lower(): v for k, v in files.items()}
    car = lower.get('car.ini')
    if car is None:
        return False
    car_clean = car.removeprefix('\ufeff').removeprefix('\xef\xbb\xbf')
    if not re.search(r'^[ \t]*\[(?:HEADER|BASIC|GRAPHICS|CONTROLS|FUEL|FUELTANK|RIDE|RULES|PIT_STOP)\][ \t]*(?:(?:;|//).*)?\r?$', car_clean, re.M | re.I):
        return False

    def sealed(text):
        text = text.removeprefix('\ufeff').removeprefix('\xef\xbb\xbf')
        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        return bool(lines) and all(re.match(r'^;\s*[\w$+/=-]{64,}$', ln) for ln in lines)

    if any(f in lower and sealed(lower[f]) for f in ('car.ini', 'engine.ini', 'drivetrain.ini', 'suspensions.ini', 'tyres.ini')):
        return False
    return not (any(k.startswith('cm_decrypt_key') for k in lower) and not re.search(r'^\s*\[BASIC\]', car_clean, re.M | re.I))


def read_acd(acd, car_dir):
    """A data.acd's files, decoded with the key Assetto Corsa makes from the car folder's name"""
    key = [ord(c) for c in acd_key(os.path.basename(os.path.normpath(car_dir)))]
    with open(acd, 'rb') as fh:
        d = fh.read()
    out, o = {}, 0
    while o < len(d):
        if o + 4 > len(d):
            return {}
        nl = struct.unpack_from('<i', d, o)[0]
        o += 4
        if nl < 0:  # versioned archives start with a header word
            if o + 4 > len(d):
                return {}
            o += 4
            continue
        if o + nl > len(d):
            return {}
        name = d[o:o + nl].decode('latin1')
        o += nl
        if o + 4 > len(d):
            return {}
        dl = struct.unpack_from('<i', d, o)[0]
        o += 4
        if dl < 0 or o + dl * 4 > len(d):
            return {}
        raw = np.frombuffer(d, np.uint8, dl * 4, o)[::4].astype(np.int32)
        o += dl * 4
        keys = np.resize(np.array(key, np.int32), dl)
        out[name] = ((raw - keys) & 0xFF).astype(np.uint8).tobytes().decode('latin1')
    return out


def ini(text):
    """An AC INI file as AC reads it: a byte-order mark (read as latin-1, or as text), lines before the first section
    and lines that are no `key=value` are let pass"""
    cp = configparser.ConfigParser(inline_comment_prefixes=(';',), strict=False, interpolation=None)
    cp.optionxform = str
    text = text.removeprefix('\ufeff').removeprefix('\xef\xbb\xbf')
    head = re.search(r'^\s*\[', text, re.M)
    try:
        cp.read_string(text[head.start():] if head else '')
    except configparser.ParsingError:
        # Raised once the file is read: every line it could read is in `cp`
        pass
    return cp


def _atof(v):
    """A number as C's atof reads it, which is how AC reads its INI values: the longest number at its start ("0.-0.028"
    is 0.0, "1.5f" 1.5), 0 when there is none"""
    try:
        return float(v)
    except ValueError:
        m = re.match(r'\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?', v)
        return float(m.group(0)) if m else 0.0


def vec3(s):
    return [_atof(v) for v in s.replace(' ', '').split(',')[:3]]


# ---------------------------------------------------------------------------------------------------------------------
# Materials. AC's ks* shaders mostly use flat 32 px colour textures and their reflection settings; glTF gets constant
# factors for those and real textures only where a map carries detail. The GLB names steer the rig's material clean-up
# (src/lib/render/ported-car-materials.ts classifies by name: *paint*/*body* -> paint, *glass*/*light* -> kept as
# authored, *tyre*/*rubber* -> rubber, *chrome*/*metal*/*steel*/*brake*/*hub* -> metal, *mirror* -> mirror).
# color: sRGB 0-255 (factor, or tint over the texture); tex: a texture key from `TexturePool.colour`; detail: the
# material's ksPerPixelMultiMap detail map (carbon weave) as its colour, its UVs scaled by its detailUVMultiplier;
# mode: OPAQUE / MASK (AC's alpha-tested shaders) / BLEND
# ---------------------------------------------------------------------------------------------------------------------

LIANA_MATERIALS = {
    # Exterior
    'body': dict(name='liana_body_paint', tex='bake:body', metal=0.0, rough=0.25),
    'caliper': dict(name='brake_caliper', tex='bake:body', metal=0.6, rough=0.5),
    'rotor': dict(name='brake_disc', tex='bake:body', metal=1.0, rough=0.35),
    'emblem': dict(name='emblem_chrome', tex='bake:body', metal=1.0, rough=0.2),
    'misc': dict(name='badge_chrome', tex='bake:body', metal=1.0, rough=0.2),
    'defrost_lines': dict(name='defrost_lines', tex='crop:nodamage_lod0.dds', metal=0.0, rough=0.4, mode='BLEND'),
    'black': dict(name='black_trim', color=(38, 38, 38), rough=0.6),
    'frame': dict(name='black_frame', color=(35, 35, 35), rough=0.55),
    'bumper_frame': dict(name='black_bumper_frame', color=(35, 35, 35), rough=0.6),
    'matte_colors': dict(name='matte_black', color=(30, 30, 30), rough=0.8),
    'plastic2': dict(name='black_plastic', color=(40, 40, 40), rough=0.5),
    'rubber_trim': dict(name='rubber_trim', color=(28, 28, 28), rough=0.85),
    'weatherstrip': dict(name='weatherstrip_rubber', color=(25, 25, 25), rough=0.9),
    'bottom': dict(name='underfloor_black', color=(20, 20, 20), rough=0.9),
    'undercarriage': dict(name='underfloor', color=(10, 10, 10), rough=0.9),
    'chrome': dict(name='chrome', color=(235, 235, 235), metal=1.0, rough=0.08),
    'chrome_2': dict(name='chrome_trim', color=(225, 225, 225), metal=1.0, rough=0.12, normal='lights_lod0_N.dds'),
    'mirrorMiddle': dict(name='mirror_face', color=(235, 235, 235), metal=1.0, rough=0.02),
    'black_glass': dict(name='black_glass', color=(12, 12, 12), rough=0.08),
    'window': dict(name='window_glass', color=(34, 52, 48), alpha=0.28, rough=0.05, mode='BLEND', double=True),
    'glass': dict(name='lens_glass', color=(240, 240, 240), alpha=0.12, rough=0.03, mode='BLEND', double=True),
    # Lamps keep their texture (lights_lod0.dds, alpha for the coloured lenses)
    'head_light': dict(name='head_light', tex='lights_lod0.dds', metal=0.5, rough=0.15, normal='lights_lod0_N.dds'),
    'tail_light_lod0': dict(name='tail_light', tex='lights_lod0.dds', rough=0.3, normal='lights_lod0_N.dds'),
    'reflector': dict(name='tail_light_reflector', tex='lights_lod0.dds', rough=0.25, normal='lights_lod0_N.dds'),
    'textured_reflector': dict(name='light_textured_reflector', tex='lights_lod0.dds', metal=0.3, rough=0.2,
                               normal='lights_lod0_N.dds'),
    'lights_glass': dict(name='reverse_light_glass', tex='lights_lod0.dds', rough=0.1),
    'reverse_light_lod0': dict(name='reverse_light', tex='lights_lod0.dds', rough=0.3),
    'detail_glass_amber': dict(name='light_glass_amber', tex='lights_lod0.dds', rough=0.05, mode='BLEND',
                               normal='lights_lod0_N.dds'),
    'detail_glass_red': dict(name='light_glass_red', tex='lights_lod0.dds', rough=0.05, mode='BLEND',
                             normal='lights_lod0_N.dds'),
    'detail_glass_clear': dict(name='light_glass_clear', tex='lights_lod0.dds', rough=0.05, mode='BLEND',
                               normal='lights_lod0_N.dds'),
    # Wheels
    'EXT_Tire': dict(name='tyre', tex='Gomma_unica_BASE.dds', rough=0.9, normal='Gomma_Base_NM.dds'),
    'rim': dict(name='hubcap', tex='wheel_lod0.dds', metal=0.0, rough=0.35),
    'outer_rim': dict(name='wheel_steel_outer', color=(45, 45, 45), metal=0.6, rough=0.45),
    'inner_rim': dict(name='wheel_steel_inner', color=(40, 40, 40), metal=0.6, rough=0.5),
    'wheel_black': dict(name='wheel_cover_black', color=(30, 30, 30), rough=0.6),
    'drum': dict(name='brake_drum', color=(60, 60, 60), metal=0.8, rough=0.55),
    'hub': dict(name='wheel_hub', color=(50, 50, 50), metal=0.8, rough=0.45),
    # Cabin
    'plastic': dict(name='interior_plastic', tex='bake:plastic', rough=0.6),
    'badge': dict(name='interior_decals', tex='interior_lod0.dds', rough=0.5, mode='BLEND'),
    'bump_plastic': dict(name='dash_grain_plastic', tex='plastic_classicgrain.dds', rough=0.65,
                         normal='Plastic_ClassicGrain_NRMII.dds'),
    'cloth': dict(name='seat_cloth', tex='common_cloth_grey_diffuse.dds', rough=0.95, normal='common_cloth_normals.dds'),
    'headliner': dict(name='headliner', tex='mean:interior_lod0.dds', rough=0.95),
    'leather': dict(name='leather_black', color=(30, 30, 30), rough=0.6),
    'metal': dict(name='interior_metal', color=(150, 150, 150), metal=1.0, rough=0.3),
    'mottled': dict(name='mottled_plastic', color=(45, 45, 45), rough=0.7),
    'reflector_cp': dict(name='interior_black_gloss', color=(40, 40, 40), rough=0.3),
    'rubber': dict(name='interior_rubber', color=(25, 25, 25), rough=0.9),
    'solid': dict(name='interior_black', color=(35, 35, 35), rough=0.6),
    'bump_leather': dict(name='steering_leather', tex='Leather_DIF.dds', rough=0.55, normal='Leather_DIF_NRM.dds'),
    'bump_plastic2': dict(name='steering_plastic', color=(90, 90, 90), rough=0.5, normal='PLASTICA_NRM.dds'),
    'Material #29': dict(name='digital_gauge_screen', color=(6, 6, 6), rough=0.2),
    'rpm': dict(name='gauge_tacho', tex='suz_liana_02_tach_static.png', rough=0.4, emissive=0.35),
    'Material #27': dict(name='gauge_fuel', tex='suz_liana_02_gas_static_a.png', rough=0.4, emissive=0.35),
    'rpm2': dict(name='gauge_black', color=(10, 10, 10), rough=0.4),
}

# The MTRacing 496R (munyuturbo). Its own bodywork is the MT_* materials; the tub, lamps, mirrors, cockpit, wheels and
# brakes keep the base car's material names (Material_CAR_*, Material_INT_*, INT_*, EXT_*)
MTR_496R_MATERIALS = {
    # Bodywork: the skin's paint (4096 px, its own AO baked in) under its multimap mask (the mirror housings and other
    # alpha-0 areas take the dark flake map's colour), carbon, trim and glass
    'MT_ext_carpaint': dict(name='mtr_body_paint', tex='bakemean:MT_ext_carpaint', metal=0.0, rough=0.25),
    'MT_carbon': dict(name='mtr_carbon', detail=True, color=(210, 210, 210), rough=0.3),
    'MT_ext_plastic': dict(name='black_trim', color=(30, 30, 30), rough=0.5),
    'MT_ext_rubber': dict(name='rubber_trim', color=(25, 25, 25), rough=0.85),
    'MT_metal': dict(name='trim_metal', color=(90, 90, 90), metal=1.0, rough=0.2),
    'MT_Exhaust': dict(name='exhaust_metal', color=(70, 70, 70), metal=1.0, rough=0.3),
    'MT_Exhaust_in': dict(name='exhaust_inner_black', color=(6, 6, 6), rough=0.9),
    'MT_black': dict(name='matte_black', color=(6, 6, 6), rough=0.9),
    'MT_ext_window': dict(name='window_glass', color=(34, 42, 46), alpha=0.3, rough=0.05, mode='BLEND', double=True),
    'MT_headlight_glass': dict(name='lens_glass', color=(240, 240, 240), alpha=0.12, rough=0.03, mode='BLEND',
                               double=True),
    'headlight_reflector': dict(name='headlight_chrome', color=(225, 225, 225), metal=1.0, rough=0.1),
    'MT_door_decals': dict(name='door_decals', tex='mt_door_decals.dds', rough=0.4, mode='MASK'),
    'MT_ext_hachimaki': dict(name='sunstrip_decal', tex='mt_hachimaki.dds', rough=0.3),
    'MT_int_hachimaki': dict(name='sunstrip_inner_decal', tex='mt_hachimaki.dds', rough=0.5, mode='BLEND'),
    'MT_net': dict(name='grille_mesh', tex='GRID.dds', rough=0.6, mode='MASK', double=True),
    'MT_radiator': dict(name='radiator', tex='Radiator_D.dds', rough=0.6),
    'MT_suspention_arm_metal': dict(name='suspension_arm_metal', tex='Suspention_Texture.dds', metal=0.5, rough=0.4),
    'LMH_lifting_hook_red_plastic': dict(name='lifting_hook_red', tex='Suspention_Texture.dds', rough=0.5),
    'MT_rear_suspention_decal': dict(name='rear_suspension_decal', tex='MT_Rear_Suspention_Decal.dds', rough=0.5,
                                     mode='MASK'),
    'MT_int_plastic': dict(name='mtr_interior_plastic', color=(36, 36, 36), rough=0.6),
    'Badge': dict(name='fuel_filler_badge', tex='Badge.dds', rough=0.5),
    # The base car's tub, lamps and mirrors
    'Material_CAR_transp': dict(name='lamp_glass', color=(230, 240, 240), alpha=0.15, rough=0.03, mode='BLEND',
                                double=True),
    'Material_CAR_lights': dict(name='tail_light', tex='lights_D_rear2.dds', rough=0.3),
    'Material_CAR_mirror': dict(name='mirror_face', color=(235, 235, 235), metal=1.0, rough=0.02),
    'Material_CAR_skin_body': dict(name='chassis_panels', tex='skin_D_orange_trasp.dds', rough=0.4),
    'Material_CAR_plastic': dict(name='chassis_plastic', tex='skin_D.dds', rough=0.5),
    'Material_CAR_gloss': dict(name='chassis_gloss', tex='skin_D.dds', rough=0.2),
    'Material_CAR__body_carbon': dict(name='tub_carbon', detail=True, color=(210, 210, 210), rough=0.35),
    'Material_CAR_mechanics': dict(name='chassis_mechanics', tex='mechanics.dds', rough=0.5, mode='MASK'),
    # Wheels and brakes
    'EXT_Tyre': dict(name='tyre', tex='tyre_d.dds', rough=0.9, normal='tyre_nm.dds'),
    'EXT_Rim': dict(name='rim_alloy', tex='Rim_D.dds', metal=0.6, rough=0.35),
    'EXT_Brake_disc': dict(name='brake_disc', tex='Brake_Disc_DIF.dds', metal=0.8, rough=0.45),
    'EXT_BrakeCaliper': dict(name='brake_caliper', tex='bake:EXT_BrakeCaliper', metal=0.4, rough=0.45),
    'EXT_Mechanics': dict(name='hub_mechanics', tex='EXT_Mechanics.dds', metal=0.5, rough=0.45),
    'EXT_Mechanics_multipmap_AT': dict(name='hub_mechanics_detail', tex='EXT_Mechanics.dds', metal=0.5, rough=0.45,
                                       mode='MASK'),
    # Cockpit
    'Material_INT_chrome': dict(name='interior_chrome', color=(120, 120, 120), metal=1.0, rough=0.2),
    'Material_INT_belt': dict(name='seat_belt', tex='Cockpit_Belt.dds', rough=0.9),
    'Material_INT_plastic_COLORS': dict(name='interior_colours', tex='COLORS_palette.dds', rough=0.5),
    'Material_INT_plastic_black_seats': dict(name='seat_black', color=(20, 20, 20), rough=0.7),
    'Material_INT_skin': dict(name='interior_carbon', detail=True, color=(210, 210, 210), rough=0.35),
    'INT_DETAILS_METAL_NM': dict(name='interior_metal_details', tex='INT_Details.dds', metal=0.6, rough=0.4),
    'INT_DETAILS_PLASTIC_NM': dict(name='interior_plastic_details', tex='INT_Details.dds', rough=0.5),
    'INT_DETAILS_ALU_NM': dict(name='interior_alu', tex='INT_Details.dds', metal=1.0, rough=0.3),
    'INT_DETAILS_METAL_AT_NM': dict(name='interior_metal_details_cut', tex='INT_Details.dds', metal=0.6, rough=0.4,
                                    mode='MASK'),
    'INT_DETAILS_CHROME_NM': dict(name='interior_chrome_details', tex='INT_Details.dds', metal=1.0, rough=0.2),
    'INT_Decals_logos_FLAT': dict(name='interior_decals', tex='INT_Decals.dds', rough=0.5, mode='MASK'),
    'INT_LED': dict(name='dash_led', tex='INT_LED.dds', rough=0.3, mode='MASK'),
    'INT_LEDS': dict(name='wheel_leds', tex='INT_LED_sq.dds', rough=0.3),
    'INT_LEDS_LIMITER': dict(name='wheel_limiter_leds', tex='INT_LED_sq.dds', rough=0.3),
    'INT_LCD': dict(name='wheel_lcd', tex='LCD.dds', rough=0.2, emissive=0.35),
    # The wheel's screen on its own: the game draws its live display over it (src/lib/render/steering-display.ts)
    'INT_LCD@GEO_LCD': dict(name='INT_DISPLAY', color=(8, 8, 10), rough=0.25),
    'INT_CARBON_STEER': dict(name='steering_carbon', detail=True, color=(210, 210, 210), rough=0.35),
    'INT_OCC_PLASTIC_Black': dict(name='steering_plastic', color=(40, 40, 40), rough=0.6),
    'INT_OCC_RUBBER_Rollbar': dict(name='steering_rubber_grip', color=(28, 28, 28), rough=0.9),
    'INT_OCC_CARBON_base': dict(name='cockpit_carbon', detail=True, color=(210, 210, 210), rough=0.4),
}

# Per car: its material table; the materials and nodes it leaves out; the skin files that override the kn5's; the name
# its tyre meshes start with; the nodes beside a wheel that spin with it (`<prefix><corner>`); its windscreen
# material(s), which place the dash camera
PRESETS = {
    'liana': dict(
        title='Suzuki Liana',
        materials=LIANA_MATERIALS,
        # The blurred rims (inactive in AC, shown above 30 km/h), the 32 shift-light quads
        skip_materials={'blur_rim', 'blur_lip', 'motec_trasp_fx'},
        skip_node_prefixes=('LED_',),
        skip_nodes=(),
        # The body's ksPerPixelMultiMap detail map
        skin_files=('MAT_plancia.dds',),
        default_skin='light_blue',
        steer_nodes=(),
        skin_maps={},
        tyre_prefix='object__90',
        spinning=(),
        windscreen=('window',),
    ),
    'mtr-496r': dict(
        title='MTRacing 496R',
        materials=MTR_496R_MATERIALS,
        # The windscreen's inner face (a near-clear second layer) and the blur rims; the belts drawn fastened round a
        # driver the car doesn't carry (CINTURE_OFF, the belts lying on the seat, stays)
        skip_materials={'MT_int_window', 'EXT_Rim_Blur', 'EXT_Rim_Blur_Alfa', 'DAMAGE_GLASS'},
        skip_node_prefixes=(),
        skip_nodes=('CINTURE_ON',),
        skin_files=('skin.dds', 'skin_MAP.dds', 'mt_door_decals.dds', 'mt_hachimaki.dds'),
        default_skin='04_mtrgreen_metallic',
        # The wheel's screen and its shift lights (digital_instruments.ini's RPM_* LEDs) as nodes of their own, so the
        # game can draw the screen and light each LED
        steer_nodes=('GEO_LCD', 'RPM_'),
        # What a livery changes, as files beside the model (`--skins-out`): kn5 material -> (file, how it is made). The
        # game swaps these onto the GLB materials of the same names (extras.skinMaps) for the skin a player picks
        skin_maps={
            'MT_ext_carpaint': ('paint.jpg', 'bakemean'),
            'MT_door_decals': ('decals.png', 'diffuse'),
            'MT_ext_hachimaki': ('sunstrip.png', 'diffuse'),
            'MT_int_hachimaki': ('sunstrip.png', 'diffuse'),
        },
        tyre_prefix='g_Tyre_',
        spinning=('DISC_',),
        windscreen=('MT_ext_window',),
    ),
    # gregsediting's (Greg_ST's) JGTC and JTCC Nissans. `auto`: every material comes from its AC shader values (`auto_spec`), so the
    # preset names only the paint, the tyres, what is left out and what a livery replaces
    'nissan-r33-jgtc': dict(
        title='Nissan Skyline GT-R BCNR33 JGTC',
        auto=True,
        materials={},
        paint=('body_paint',),
        skip_materials=set(),
        skip_node_prefixes=(),
        skip_nodes=('COCKPIT_LR',),
        default_skin='23_pennzoil',
        steer_nodes=(),
        tyre_materials=('EXT_Front_Tyres', 'EXT_Rear_Tyres'),
        tyre_prefix=None,
        spinning=(),
        windscreen=('Glass_Windsceen_EX',),
        skin_textures=('car_paint.dds', 'EXT_Banner.dds', 'rim_color.dds', 'calipers_color.dds'),
    ),
    'nissan-r32-jtcc': dict(
        title='Nissan Skyline GT-R R32 JTCC',
        auto=True,
        materials={},
        paint=('body',),
        skip_materials=set(),
        skip_node_prefixes=(),
        # The belts drawn fastened round a driver the car doesn't carry
        skip_nodes=('COCKPIT_LR', 'CINTURE_ON'),
        default_skin='12_calsonic_skyline',
        steer_nodes=(),
        tyre_materials=('EXT_Tyre',),
        tyre_prefix=None,
        spinning=(),
        windscreen=('Glass_OUT',),
        # The paint, window stickers and wheels, and the cockpit's team colours and dash decals
        skin_textures=('EXT_Skin_Colour.dds', 'window_sticker.dds', 'wheel_detail_color.dds', 'rim.dds',
                       'dashboard_decals.dds', 'steer_center.dds', 'rollcage_color.dds', 'interior_metal_color.dds'),
    ),
    # Pfalzdriver's Scirocco and M1 Procar
    'vw-scirocco-gtx': dict(
        title='Volkswagen Scirocco GTX 16V',
        auto=True,
        materials={},
        paint=('carpaint',),
        # The broken-glass layers AC shows only once a window is smashed
        skip_materials={'DAMAGE_GLASS'},
        skip_node_prefixes=(),
        skip_nodes=('COCKPIT_LR',),
        default_skin='Mars Red',
        steer_nodes=(),
        tyre_materials=('WHEEL_TYRE',),
        tyre_prefix=None,
        spinning=(),
        windscreen=('Ext_Glass',),
        # The paint colour is the body's detail map; the plates, glass tint, bumper, grille and lamp colours vary too
        skin_textures=('metal_detail.dds', 'Plate_D.dds', 'ext_glass.dds', 'bumper_color.dds', 'grille_color.dds',
                       '1aoplastic1.dds', 'amber_tail.dds'),
    ),
    'bmw-m1-procar': dict(
        title='BMW M1 Procar',
        auto=True,
        materials={},
        paint=('bmw_m1_paint_bodywork2__Bodywork_',),
        # The broken-glass layers AC shows only once a window is smashed (the front indicators' glass among them)
        skip_materials={'DAMAGE_GLASS', 'DAMAGE_GLASS.001'},
        skip_node_prefixes=(),
        # The belts drawn fastened round a driver the car doesn't carry
        skip_nodes=('COCKPIT_LR', 'CINTURE_ON'),
        default_skin='1979_Procar_Piquet_6',
        steer_nodes=(),
        tyre_materials=('bmw_m1_tyre_Tyres',),
        tyre_prefix=None,
        spinning=(),
        windscreen=('EXT_GLASS',),
        # The paint, sun strip, roll cage, steering wheel and tyre lettering
        skin_textures=('car_paint_MAP.dds', 'metal_detail.dds', 'glass_up.dds', 'rollcage.dds', 'steer_m1.dds',
                       'TYRE_d_2.dds'),
        # A skin folder whose name lost its umlaut in the mod's archive
        skin_ids={'1980_Procar_M�ller_66': '1980_procar_mueller_66'},
    ),
    'porsche-934-rsr': dict(
        title='Porsche 934 Turbo RSR',
        auto=True,
        materials={},
        paint=('EXT_CARPAINT',),
        # The broken-glass layers AC shows only once a window is smashed
        skip_materials={'DAMAGE_GLASS'},
        skip_node_prefixes=(),
        # The belts drawn fastened round a driver the car doesn't carry
        skip_nodes=('COCKPIT_LR', 'CINTURE_ON'),
        default_skin='DRM 200 Miles Nuernberg 6',
        steer_nodes=(),
        tyre_materials=('TIRES',),
        tyre_prefix=None,
        spinning=(),
        windscreen=('EXT_GLASS_FRONT',),
        # The paint, the window banners, and (a few skins') roll cage and belts
        skin_textures=('ext_skin.dds', 'ext_glass.dds', 'int_glass.dds', 'rollcage.dds', 'cinture.dds'),
    ),
    # NPanic's Chaparral 2D, 1966 (327) and 1967 (427). Their liveries change parts as well as paint: a part (`parts`:
    # kn5 node -> part, or an `extension/` kn5 the mod inserts, `extra_kn5`) is a node of its own, shown only for the
    # liveries of its variants (`part_variants`; a livery's variant is `skin_variants`, else 'base')
    'chaparral-2d': dict(
        title='Chaparral 2D (1966)',
        auto=True,
        materials={},
        paint=('EXT_Main_Body',),
        # The windscreen's inner face (a second, near-clear layer over the outer glass)
        skip_materials={'INT_Window'},
        skip_node_prefixes=(),
        # The gurney extension and the centre lamps' covers as the mod's default setup has them: off (the kn5 has the
        # extension fitted, and the covers tucked away)
        skip_nodes=('COCKPIT_LR', 'EXT_Gurney_Animation', 'EXT_Mainlights_Cover_Animation'),
        default_skin='7_nurb_1000_1966',
        steer_nodes=(),
        tyre_materials=('EXT_Tire',),
        tyre_prefix=None,
        spinning=('DISC_',),
        windscreen=('EXT_Window',),
        # The paint, the number plate and (one Sebring car's) gauge labels
        skin_textures=('EXT_Body.dds', 'EXT_Licence_Plate.dds', 'INT_Labels_Gauges.dds'),
        # The Sebring and Daytona cars (the skins' ext_config.ini MODEL_REPLACEMENT) wear the Sebring scoop and fixed
        # light covers, and no roof mirror or number plate
        parts={'EXT_Scoop': 'scoop', 'EXT_Mirror_Roof': 'roof_mirror', 'EXT_License_Plate': 'plate'},
        extra_kn5=(('EXT_Scoop_Sebring.kn5', 'scoop_sebring'), ('EXT_Mirror_Roof_Off.kn5', 'roof_mirror_off'),
                   ('EXT_Fixed_Lightcover.kn5', 'light_covers_fixed')),
        part_variants={'scoop': ('base',), 'roof_mirror': ('base',), 'plate': ('base',),
                       'scoop_sebring': ('sebring',), 'roof_mirror_off': ('sebring',),
                       'light_covers_fixed': ('sebring',)},
        skin_variants={'11_sebring_1966': 'sebring', '12_sebring_1966': 'sebring', '65_daytona_1966': 'sebring'},
    ),
    'chaparral-2d-67': dict(
        title='Chaparral 2D (1967)',
        auto=True,
        materials={},
        paint=('EXT_Main_Body',),
        skip_materials={'INT_Window'},
        skip_node_prefixes=(),
        # The centre lamps' covers, tucked away in the kn5 (the default setup's covers off)
        skip_nodes=('COCKPIT_LR', 'EXT_Mainlights_Cover_Animation'),
        default_skin='14_daytona_1967',
        steer_nodes=(),
        tyre_materials=('EXT_Tire',),
        tyre_prefix=None,
        spinning=('DISC_',),
        windscreen=('EXT_Window',),
        skin_textures=('EXT_Body.dds', 'EXT_Licence_Plate.dds', 'INT_Labels_Gauges.dds'),
        # Daytona's raised gurney spoiler; Sebring's big spoiler and front canards (the mod's two setup aero kits)
        parts={'EXT_Daytona_Wing': 'daytona_wing', 'EXT_Sebring_Wing': 'sebring_wing', 'EXT_Canards': 'canards'},
        extra_kn5=(),
        part_variants={'daytona_wing': ('base',), 'sebring_wing': ('sebring',), 'canards': ('sebring',)},
        # The Sebring kit sits scaled down inside the body at rest; the setup's aero 50 (the last frame) fits it
        part_poses={'EXT_Sebring_Wing': ('rear_aero.ksanim', 100), 'EXT_Canards': ('canards.ksanim', 100)},
        skin_variants={'5_sebring_1967': 'sebring'},
    ),
}
# What an automatic preset can't find in a car's data, by car folder: shift lights a script drives rather than
# digital_instruments.ini (`rev_leds`, as read_rev_leds gives them, on the body nodes `led_nodes`)
AUTO_EXTRAS = {
    # vityaz's BMW M6 GT3: the dash's eight lights as its extension/Display/leds.lua lights them, all flashing at 4 Hz
    # from 6500 rpm
    'bm_bmw_m6_gt3': dict(
        led_nodes=tuple(f'LED_RPM_{i}' for i in range(8)),
        rev_leds={'leds': [{'node': f'LED_RPM_{i}', 'rpm': 4900 + 200 * i,
                            'color': [0.0, 1.0, 0.0] if i < 4 else [1.0, 1.0, 0.0] if i < 6 else [1.0, 0.0, 0.0]}
                           for i in range(8)],
                  'blinkRpm': 6500, 'blinkHz': 4},
    ),
    # iballobar13's Mazda MX-5 NE GT4: the rear wing (and its moving bolts) at the setup's default angle, 40 of 0-70,
    # where the kn5 has it at 0 (setup.ini WING_2, aero.ini WING_2 ANGLE, wing_animations.ini ANIMATION_0). Its txMaps
    # alphas are UV coverage, 0 or 1 and nothing between, as on the Copa Montana and the JS P4: read as chrome they
    # baked the body's 16 px paint at 1292x2048 and turned parts of the seat, belts and interior trim to chrome
    'ib13_mazda_mx5_ne_gt4': dict(
        part_poses={'REAR_WING': ('Rear_Wing.ksanim', 57), 'GEO_Bolts_RW_Move': ('Rear_Wing.ksanim', 57)},
        maps_alpha_coverage=True,
    ),
    'ib13_copa_montana': dict(maps_alpha_coverage=True),
    # Pessio Garage's Euro NASCAR: four bodies on one chassis, each a folder of its own whose liveries go into one
    # entry's skins folder (`euronascar`), so each livery's id names its body
    **{folder: dict(skin_ids={n: f'{body}-{n}' for n in numbers})
       for folder, body, numbers in (('pg_euronascar', 'chevrolet', ('48', '54', '8', '88', '89')),
                                     ('pg_euronascarford', 'ford', ('18', '23', '4', '56', '64', '69')),
                                     ('pg_euronascarfj', 'fj', ('2', '3', '5')),
                                     ('pg_euronascarshadow', 'shadow', ('17', '42')))},
    'ib13_ligier_jsp4': dict(maps_alpha_coverage=True),
    # iballobar13's Audi R8 Hypercar in the High Downforce kit its physics runs (setup.ini WING_0 at 0, aero.ini
    # MAP_0): the rear element at its default 42 of 0-60 (aero.ini WING_5 ANGLE, wing_animations.ini ANIMATION_2),
    # where the kn5 has it at 0. The Low Drag kit's wing and the brake-duct blanks its kit and duct animations show only
    # away from their defaults (scale 0 at frame 0) are left out; the kn5 has them all in place. The front element has no
    # animation bound and stays as the kn5 has it
    'audi_r8_hit': dict(
        part_poses={'GEO_REGULAR_REAR_WING_ADJ': ('rear_element.ksanim', 69),
                    'GEO_REGULAR_DRS_MECH_MOVILE': ('rear_element.ksanim', 69)},
        skip_nodes=('COCKPIT_LR', 'CINTURE_ON', 'GEO_LM_REAR_WING',
                    'GEO_DUCTS_B_FL', 'GEO_DUCTS_B_RF', 'GEO_DUCTS_B_LR', 'GEO_DUCTS_B_RR'),
        maps_alpha_coverage=True,
    ),
    # Yezhrod's Aston Martin V8 Vantage GTE in its 2017 #97 livery. The extension's inner windscreen layer
    # (window_int.kn5, inserted as LOD_A_GLASS_INTERIOR) is only a scratched film on the inside of the glass the main kn5
    # already draws, so it is left out with the low-detail cockpit and the belts-on node
    'Yzd_Aston_Martin_V8_Vantage_GTE': dict(
        default_skin='97_AMR_2017',
        skip_nodes=('COCKPIT_LR', 'CINTURE_ON', 'LOD_A_GLASS_INTERIOR'),
    ),
    # Yezhrod's Nissan GT-R NISMO GT1: the two Sumo Power liveries bring a txMaps of their own (Car_Body_Map.dds, 512
    # px) whose alpha comes in three steps, 0.15, 0.5 and 0.76, lowest over the black rear. It marks no chrome: the
    # mod's previews show that rear black. Read as chrome it baked the rear pale lilac, the reflection mask in the
    # black's hue. The kn5's own specular maps (the cockpit's, the small parts') still mark their metal
    'Yzd_Nissan_GTR_R35_GT1': dict(maps_alpha_no_metal=('Car_Body_Map.dds',)),
    # iballobar13's CAT04: the CAT01 livery recolours the flat-coloured hubs (Orange_Metal.dds) and rims
    # (Rim_Detail.dds) as well as the bodywork. Its Skin_MAP's alpha is 1 on the UV islands and 0 off them, which
    # marks no chrome
    'etseibmotorsport_cat04': dict(skin_flats=True, maps_alpha_coverage=True),
    # PedroW.C's Global Mazda MX-5 Cup: the number plate (EXT_PLATE) is left out with the broken glass; a cup car
    # races without one
    'ks_mazda_mx5_cup_pwc': dict(skip_materials={'DAMAGE_GLASS', 'EXT_PLATE'}),
    # David125_ITA's Legends '34 Ford coupe: an engine of some 150 000 triangles behind the bonnet and grille, and a
    # rear lamp of 81 lenses, each a few mm across, in 69 000
    'legends_cars_2026': dict(default_skin='82_Kumpula', paint=('maali',),
                              # The bumpers' own detail tile bakes to within a grey level of the body's paint
                              shares_paint=('maali_metalli',),
                              simplify_nodes={'CP3_ENGINE_ROOT': 0.016, 'FOG_LED_ASSEMBLY': 0.004}),
    # Yezhrod's Oreca 07 (2022): the one livery folder whose name is not ASCII keeps its umlaut in its id
    'yzd_oreca_07_2022': dict(skin_ids={'2022 #21 M\u00fchlner Motorsport ELMS': '2022_21_muehlner_motorsport_elms'}),
    # Virtua Simulazioni's McLaren MP4-13: the display plaque and the shadow it casts, on the ground beside the car, sit
    # under the belts-off node and are left out (with the automatic preset's own two)
    'vsf1_mclaren-mp413': dict(
        skip_nodes=('COCKPIT_LR', 'CINTURE_ON', 'CINTURE_OFF_SUB5', 'CINTURE_OFF_SUB6', 'CINTURE_OFF_SUB7', 'CINTURE_OFF_SUB8'),
    ),
    # A3DR's Lamborghini Diablo SE30 Jota: its rear number plate (the License node) is left out; every livery's plate
    # carries a stock registration
    'a3dr_lambo_diablo_se30_jota': dict(skip_nodes=('COCKPIT_LR', 'CINTURE_ON', 'License')),
}
# The car folders the presets were written for
PRESET_BY_FOLDER = {'suzuki_liana': 'liana', 'mt_mtr_496r': 'mtr-496r',
                    'nissan_skyline_bcnr33_jgtc': 'nissan-r33-jgtc', 'nissan_r32_jtcc': 'nissan-r32-jtcc',
                    'pfa_vw_scirocco_53b': 'vw-scirocco-gtx', 'pddw_bmw_procar_m1': 'bmw-m1-procar',
                    'pfa_porsche_934t_rsr_rr': 'porsche-934-rsr',
                    'wsc_legends_chaparral_2d_66': 'chaparral-2d', 'wsc_legends_chaparral_2d_67': 'chaparral-2d-67'}


def skin_id(preset, folder):
    """A skin folder's name as the livery's id, which is also its folder in URLs and on the asset host: lower case, each
    run of anything but letters, digits and '-' as one '_' (a preset's `skin_ids` names the odd one out). A name with
    none of those (all of it in another script) is `skin_` and a hash of the name, so it is never empty"""
    if folder in preset.get('skin_ids', {}):
        return preset['skin_ids'][folder]
    sid = re.sub(r'[^a-z0-9-]+', '_', folder.lower()).strip('_')
    return sid or 'skin_' + hashlib.sha1(folder.encode('utf-8')).hexdigest()[:8]


def unique_skin_ids(preset, folders):
    """{folder: id} for the skin folders: `skin_id`, with `_2`, `_3`… after an id an earlier folder has, so no two
    liveries share a folder ("Red car" and "red_car")"""
    out, used = {}, set()
    for folder in folders:
        sid = base = skin_id(preset, folder)
        n = 2
        while sid in used:
            sid, n = f'{base}_{n}', n + 1
        used.add(sid)
        out[folder] = sid
    return out


def srgb_to_linear(c):
    c = np.asarray(c, np.float64) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


# DX10 DDS formats Pillow doesn't decode, as one it does with the same bytes: sRGB and typeless variants of BC1/2/3/7 and
# 8-bit RGBA (the colour space is AC's business, not the decoder's)
_DXGI_SAME_BYTES = {72: 71, 73: 71, 75: 74, 76: 74, 78: 77, 79: 77, 99: 98, 27: 28, 29: 28}
# Textures that couldn't be read at all, drawn flat grey instead: what went wrong, for the warning at the end
UNREADABLE = []


# Uncompressed DDS formats of 16 and 32 bits a channel, floating point or not, that Pillow doesn't read: by their D3DFMT
# number (a legacy header's FourCC) and their DXGI number (a DX10 header's): (numpy type of a channel, channels in the
# file, which of them are R, G, B, A (-1: none)). An HDR value is clamped to 0..1, as an 8-bit texture holds it
_DDS_WIDE_D3D = {
    36: ('<u2', 4, (0, 1, 2, 3)),    # A16B16G16R16
    111: ('<f2', 1, (0, 0, 0, -1)),  # R16F
    112: ('<f2', 2, (0, 1, -1, -1)),  # G16R16F
    113: ('<f2', 4, (0, 1, 2, 3)),   # A16B16G16R16F
    114: ('<f4', 1, (0, 0, 0, -1)),  # R32F
    115: ('<f4', 2, (0, 1, -1, -1)),  # G32R32F
    116: ('<f4', 4, (0, 1, 2, 3)),   # A32B32G32R32F
}
_DDS_WIDE_DXGI = {
    2: ('<f4', 4, (0, 1, 2, 3)),     # R32G32B32A32_FLOAT
    6: ('<f4', 3, (0, 1, 2, -1)),    # R32G32B32_FLOAT
    10: ('<f2', 4, (0, 1, 2, 3)),    # R16G16B16A16_FLOAT
    11: ('<u2', 4, (0, 1, 2, 3)),    # R16G16B16A16_UNORM
    16: ('<f4', 2, (0, 1, -1, -1)),  # R32G32_FLOAT
    34: ('<f2', 2, (0, 1, -1, -1)),  # R16G16_FLOAT
    35: ('<u2', 2, (0, 1, -1, -1)),  # R16G16_UNORM
    41: ('<f4', 1, (0, 0, 0, -1)),   # R32_FLOAT
    54: ('<f2', 1, (0, 0, 0, -1)),   # R16_FLOAT
    56: ('<u2', 1, (0, 0, 0, -1)),   # R16_UNORM
}


def _decode_dds_wide(raw):
    """A DDS of 16 or 32 bits a channel (`_DDS_WIDE_D3D`, `_DDS_WIDE_DXGI`) as 8-bit RGBA (its largest image), else
    None. A channel the format lacks is 0 (G, B) or opaque (A); a one-channel map is grey"""
    if raw[:4] != b'DDS ' or len(raw) < 128:
        return None
    pfflags, fourcc = struct.unpack_from('<II', raw, 80)
    if not pfflags & 0x4:  # DDPF_FOURCC
        return None
    if raw[84:88] == b'DX10':
        if len(raw) < 148:
            return None
        spec, start = _DDS_WIDE_DXGI.get(struct.unpack_from('<I', raw, 128)[0]), 148
    else:
        spec, start = _DDS_WIDE_D3D.get(fourcc), 128
    if spec is None:
        return None
    kind, nch, order = spec
    h, w = struct.unpack_from('<II', raw, 12)
    size = np.dtype(kind).itemsize
    if not w or not h or len(raw) < start + w * h * nch * size:
        return None
    px = np.frombuffer(raw, kind, w * h * nch, start).reshape(h, w, nch)
    out = np.zeros((h, w, 4), np.uint8)
    out[..., 3] = 255
    # A row at a time would be slow; a few million values at a time keeps the float copy small
    rows = max(1, (1 << 22) // max(1, w * nch))
    for y in range(0, h, rows):
        part = px[y:y + rows].astype(np.float32)
        if kind == '<u2':
            part /= 65535.0
        part = np.nan_to_num(part, nan=0.0, posinf=1.0, neginf=0.0)
        part = (np.clip(part, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
        for c, src in enumerate(order):
            if src >= 0:
                out[y:y + rows, :, c] = part[..., src]
    return Image.fromarray(out, 'RGBA')


def _decode_dds_fallback(raw):
    """A DDS Pillow can't open: a DX10 one in a format of the same bytes as one it reads, 8-bit BGRA / BGRX, or one of
    16 or 32 bits a channel (`_decode_dds_wide`) (its largest image); None for any other"""
    wide = _decode_dds_wide(raw)
    if wide is not None:
        return wide
    if raw[:4] != b'DDS ' or len(raw) < 148 or raw[84:88] != b'DX10':
        return None
    fmt = struct.unpack_from('<I', raw, 128)[0]
    if fmt in _DXGI_SAME_BYTES:
        im = Image.open(io.BytesIO(raw[:128] + struct.pack('<I', _DXGI_SAME_BYTES[fmt]) + raw[132:]))
        im.load()
        return im
    if fmt in (87, 88, 90, 91, 92, 93):
        h, w = struct.unpack_from('<II', raw, 12)
        px = np.frombuffer(raw, np.uint8, w * h * 4, 148).reshape(h, w, 4)[..., [2, 1, 0, 3]].copy()
        if fmt in (88, 92, 93):
            px[..., 3] = 255
        return Image.fromarray(px, 'RGBA')
    return None


def _decode_dds_rgb(raw):
    """An uncompressed DDS (its pixels laid out by channel masks: A8R8G8B8, X8R8G8B8, R5G6B5 ...) decoded with numpy,
    exactly as Pillow decodes it (each channel's bits over their largest value, times 255, truncated), or None for any
    other file. Pillow 13 reads such a file a pixel at a time in Python: minutes for one 4096 x 4096 texture, and a
    model that names a few of them took half an hour to port"""
    if raw[:4] != b'DDS ' or len(raw) < 128 or struct.unpack_from('<I', raw, 4)[0] != 124:
        return None
    pfflags, _, bitcount = struct.unpack_from('<III', raw, 80)
    if not pfflags & 0x40:  # DDPF_RGB
        return None
    h, w = struct.unpack_from('<II', raw, 12)
    masks = struct.unpack_from(f'<{4 if pfflags & 0x1 else 3}I', raw, 92)  # DDPF_ALPHAPIXELS: an alpha mask too
    nbytes = bitcount // 8
    if nbytes not in (1, 2, 3, 4) or not w or not h or len(raw) < 128 + w * h * nbytes:
        return None
    px = np.frombuffer(raw, np.uint8, w * h * nbytes, 128).reshape(-1, nbytes)
    shifts = []
    for mask in masks:
        shift = 0
        if mask:
            while mask >> (shift + 1) << (shift + 1) == mask:
                shift += 1
        shifts.append(shift)
    out = np.zeros((len(px), len(masks)), np.uint8)
    # A million pixels at a time: the whole of a 4096 x 4096 texture's working arrays would be a few hundred MB more
    # than the picture, while the importer may be running beside other conversions
    for start in range(0, len(px), 1 << 20):
        part = px[start : start + (1 << 20)]
        value = np.zeros(len(part), np.uint32)
        for i in range(nbytes):
            value |= part[:, i].astype(np.uint32) << np.uint32(8 * i)
        for c, (mask, shift) in enumerate(zip(masks, shifts)):
            top = mask >> shift
            if top:
                out[start : start + len(part), c] = (((value & np.uint32(mask)) >> np.uint32(shift)).astype(np.float64) / top * 255).astype(np.uint8)
    return Image.fromarray(out.reshape(h, w, len(masks)), 'RGBA' if len(masks) == 4 else 'RGB')


def _decode_png_bare(raw):
    """A PNG Pillow rejects over a chunk the picture doesn't need, read without its ancillary chunks but the
    transparency (tRNS): a colour profile (iCCP) whose checksum an editor left wrong (jtcc_toyota_ae86's glass2.png,
    accr_alfa_8c_competizione's fabric maps), which the game doesn't read. None for any other file"""
    if raw[:8] != b'\x89PNG\r\n\x1a\n':
        return None
    keep, p = [raw[:8]], 8
    while p + 12 <= len(raw):
        ln, typ = struct.unpack_from('>I4s', raw, p)
        if typ[:1].isupper() or typ == b'tRNS':
            keep.append(raw[p : p + 12 + ln])
        p += 12 + ln
        if typ == b'IEND':
            break
    im = Image.open(io.BytesIO(b''.join(keep)))
    im.load()
    return im


def fill_missing_textures(textures, materials):
    """The textures a model names and hasn't: its colour map (txDiffuse) stands in flat grey, named in the report's
    warning as one that can't be read is (`UNREADABLE`), where a skin's file of that name still replaces it; any other
    map goes unused. A name in another case than the texture's is the texture's"""
    lower = {t.lower(): t for t in textures}
    buf = io.BytesIO()
    Image.new('RGBA', (4, 4), (128, 128, 128, 255)).save(buf, 'PNG')
    for m in materials:
        for slot, name in list(m['maps'].items()):
            if name in textures:
                continue
            own = lower.get(name.lower()) if name else None
            if own is not None:
                m['maps'][slot] = own
            elif slot == 'txDiffuse' and name:
                textures[name] = buf.getvalue()
                lower[name.lower()] = name
                UNREADABLE.append(f'{name} is not in the model')
            else:
                del m['maps'][slot]


def decode(raw):
    try:
        im = _decode_dds_rgb(raw)
        if im is None:
            im = Image.open(io.BytesIO(raw))
            im.load()
    except MemoryError:
        # Not the texture's fault: the port is tried again with memory to spare (`run_with_memory`)
        raise
    except Exception as err:
        # A texture the model names but no reader takes (an unusual DDS format, a truncated file): the car is still
        # ported, the texture drawn flat grey and named in a warning
        try:
            im = _decode_dds_fallback(raw)
            if im is None:
                im = _decode_png_bare(raw)
        except MemoryError:
            raise
        except Exception:
            im = None
        if im is None:
            # (Pillow's message names the in-memory file it was handed, an address that says nothing)
            UNREADABLE.append(re.sub(r' <_io\.BytesIO object at 0x[0-9A-Fa-f]+>', '', f'{type(err).__name__}: {err}'))
            im = Image.new('RGBA', (4, 4), (128, 128, 128, 255))
    return im.convert('RGBA')


def normal_image(raw):
    """Normal map file `raw` as RGB. A two-channel one (BC5 / ATI2, R8G8: X and Y alone, read with B 0 all over, as the
    GPU samples it) gets its Z rebuilt, as the game's extension does: B 0 is a normal pointing into the surface, which
    drew the part as a dark, faceted mirror"""
    im = decode(raw).convert('RGB')
    px = np.asarray(im)
    if px[..., 2].max() > 0 or px[..., :2].max() == 0:
        return im
    out = px.copy()
    for y0, y1 in _bands(*px.shape[:2]):
        xy = px[y0:y1, :, :2].astype(np.float32) / 127.5 - 1.0
        z = np.sqrt(np.clip(1.0 - (xy * xy).sum(-1), 0.0, 1.0))
        out[y0:y1, :, 2] = np.clip((z * 0.5 + 0.5) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return Image.fromarray(out, 'RGB')


def resize_straight(im, size, resample=Image.LANCZOS):
    """`im` resized with its colour and alpha filtered apart. Pillow filters RGBA premultiplied, which blacks out the
    colour wherever the alpha is 0, and a multimap's alpha is a mask (a paint atlas can be 0 all over), not coverage"""
    if im.mode != 'RGBA':
        return im.resize(size, resample)
    rgb = im.convert('RGB').resize(size, resample)
    rgb.putalpha(im.getchannel('A').resize(size, resample))
    return rgb


# Pixels worked on at once by the bakes below: a band of rows this many pixels large, so that a 4096 x 4096 bake's
# floating-point copies stay a few tens of MB instead of a GB (the importer may run beside other conversions)
BAND_PIXELS = 1 << 20


def _bands(height, width):
    rows = max(1, BAND_PIXELS // max(1, width))
    return [(y, min(height, y + rows)) for y in range(0, height, rows)]


def channel_stats(px, channels=3):
    """Per-channel mean and standard deviation (0..1) of 8-bit pixels `px` (H x W x C), a band at a time"""
    s, s2, n = np.zeros(channels), np.zeros(channels), 0
    for y0, y1 in _bands(px.shape[0], px.shape[1]):
        part = px[y0:y1, :, :channels].reshape(-1, channels).astype(np.float64) / 255.0
        s += part.sum(0)
        s2 += (part * part).sum(0)
        n += len(part)
    mean = s / max(1, n)
    return mean, np.sqrt(np.maximum(0.0, s2 / max(1, n) - mean * mean))


def bake_multimap(diffuse, detail, uv_mult, flat=False):
    """AC's ksPerPixelMultiMap colour: diffuse * (detail * (1 - diffuse.a) + diffuse.a), in gamma space, as an opaque
    RGB image at the larger of the two sizes (the detail tiled `uv_mult` times; a flat detail, or any with `flat`, is
    its mean colour). Worked a band of rows at a time (`BAND_PIXELS`)"""
    t8 = np.asarray(detail)
    mean, std = channel_stats(t8)
    flat = flat or std.max() < 2 / 255
    det8 = None
    if flat:
        size = diffuse.size
        det_mean = mean.astype(np.float32)
    else:
        reps = max(1, int(round(uv_mult)))
        size = (max(diffuse.size[0], detail.size[0] * reps), max(diffuse.size[1], detail.size[1] * reps))
        tiled = Image.fromarray(np.tile(t8, (reps, reps, 1)), 'RGBA')
        det8 = np.asarray(resize_straight(tiled, size, Image.BICUBIC))
        del tiled
        if diffuse.size != size:
            diffuse = resize_straight(diffuse, size, Image.BICUBIC)
    d8 = np.asarray(diffuse)
    out = np.empty((size[1], size[0], 3), np.uint8)
    for y0, y1 in _bands(size[1], size[0]):
        d = d8[y0:y1].astype(np.float32) / 255.0
        det = det_mean if det8 is None else det8[y0:y1, :, :3].astype(np.float32) / 255.0
        a = d[..., 3:4]
        rgb = d[..., :3] * (det * (1.0 - a) + a)
        out[y0:y1] = np.clip(rgb * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return Image.fromarray(out, 'RGB')


def diffuse_dimming(props):
    """How much a material's ksDiffuse / ksAmbient dim its colour against AC's usual ~0.4 (a modder darkens a grey map
    so instead of painting it black), 0.05..1"""
    return float(np.clip(max(props.get('ksDiffuse', 0.4), props.get('ksAmbient', 0.4)) / 0.4, 0.05, 1.0))


# A txMaps alpha varying this much carries a mask (`metal_mask`)
METAL_MASK_STD = 0.05
# A diffuse under this many pixels across is a placeholder (`baked_image`)
PLACEHOLDER_PX = 64
# A coverage mask is 0 or 1: past this share of its pixels between 0.05 and 0.95 (island edges come to a few %), an
# alpha is graded and still marks chrome under `maps_alpha_coverage`
COVERAGE_GRADED_SHARE = 0.10


def metal_mask(m, src, size=None):
    """The metal a multimap's txMaps alpha marks (1 - alpha, 0..1), at `size`, or None when it marks none. Most mods'
    txMaps carry an alpha of 1 all over; a modder who paints one in (the F1 2007 McLaren's skins: about 0.27 on the
    chrome silver, 0.95 on the red and black) marks chrome with its low values: in the mod's renders those pixels
    mirror their surroundings tinted by their own colour, as a metal does (inferred from the renders). A flat alpha,
    1, or a 0 the exporter never wrote, marks nothing. Nor does one a car's `maps_alpha_coverage` names a coverage mask
    (mark_maps_alpha_coverage): 1 on the UV islands and 0 between them, which a small bake would smear onto the body. A
    graded alpha on such a car is still read as chrome (the Copa Montana's grille badge, whose txMaps is its icon at
    0.55: its gold). Nor does the alpha of a txMaps a car's `maps_alpha_no_metal` names, graded or not"""
    t = m['maps'].get('txMaps')
    if 'MultiMap' not in m['shader'] or t not in src or m.get('maps_alpha_no_metal'):
        return None
    a = decode(src[t]).getchannel('A')
    if m.get('maps_alpha_coverage'):
        full = np.asarray(a, np.float32) / 255.0
        if np.mean((full > 0.05) & (full < 0.95)) < COVERAGE_GRADED_SHARE:
            return None
    if size is not None and a.size != tuple(size):
        a = a.resize(tuple(size), Image.BILINEAR)
    a = np.asarray(a, np.float32) / 255.0
    if a.std() < METAL_MASK_STD:
        return None
    return 1.0 - a


def mark_maps_alpha_coverage(materials, preset):
    """With `maps_alpha_coverage` (a car's AUTO_EXTRAS), every material's txMaps alpha that is 0 or 1 is read as where
    the exporter drew the UV islands, not as chrome (metal_mask); the materials on a txMaps `maps_alpha_no_metal` names
    (any case) read none from its alpha"""
    no_metal = {t.lower() for t in preset.get('maps_alpha_no_metal', ())}
    for m in materials:
        if preset.get('maps_alpha_coverage'):
            m['maps_alpha_coverage'] = True
        if (m['maps'].get('txMaps') or '').lower() in no_metal:
            m['maps_alpha_no_metal'] = True


def baked_image(key, src, mats, limit):
    """The colour map of 'bake:<kn5 material>' / 'bakemean:<kn5 material>' from textures `src`: its diffuse times its
    detail as AC's multimap shades them ('bakemean:': the detail as its mean colour, for a fine pattern such as paint
    flake tiled past any bake size; the diffuse comes down to `limit` first). Where its txMaps marks chrome
    (`metal_mask`), the colour is the chrome's reflectance: as bright as txMaps' reflection mask (B) lets AC's
    reflection shine there, in the pixel's own hue, and not dimmed by ksDiffuse, which dims diffuse light and a metal
    has none (the material's colour factor still dims the rest, so those pixels are brightened by as much)"""
    m = mats[key.split(':', 1)[1]]
    diffuse = decode(src[m['maps']['txDiffuse']])
    detail = decode(src[m['maps']['txDetail']])
    mean = key.startswith('bakemean:')
    if mean and max(diffuse.size) > limit:
        k = limit / max(diffuse.size)
        diffuse = resize_straight(diffuse, (round(diffuse.width * k), round(diffuse.height * k)))
    elif mean and max(diffuse.size) < PLACEHOLDER_PX and m['maps'].get('txMaps') in src \
            and metal_mask(m, src) is not None:
        # A placeholder diffuse (a skin that shows the detail alone: a bare carbon skin's 16 px of white with no alpha)
        # is baked at its txMaps' size, up to `limit`: at its own size the metal mask's edges smear over all of it. With
        # no mask (a flat alpha, or a car's `maps_alpha_coverage`) the bake is one colour, and stays small
        size = decode(src[m['maps']['txMaps']]).size
        k = min(1.0, limit / max(size))
        diffuse = resize_straight(diffuse, (round(size[0] * k), round(size[1] * k)), Image.BICUBIC)
    im = bake_multimap(diffuse, detail, m['props'].get('detailUVMultiplier', 1.0), flat=mean)
    metal = metal_mask(m, src, im.size)
    if metal is None:
        return im
    rgb8 = np.asarray(im)
    refl8 = np.asarray(decode(src[m['maps']['txMaps']]).getchannel('B').resize(im.size, Image.BILINEAR))
    bright = (1.0 / diffuse_dimming(m['props'])) ** (1 / 2.2)
    out = np.empty_like(rgb8)
    for y0, y1 in _bands(*rgb8.shape[:2]):
        rgb = rgb8[y0:y1].astype(np.float32) / 255.0
        top = rgb.max(-1, keepdims=True)
        hue = np.where(top > 0.05, rgb / np.maximum(top, 1e-3), 1.0)
        chrome = hue * (refl8[y0:y1].astype(np.float32) / 255.0)[..., None] * bright
        mt = metal[y0:y1, :, None]
        out[y0:y1] = np.clip((rgb * (1.0 - mt) + chrome * mt) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return Image.fromarray(out, 'RGB')


def skin_overrides(car_dir, skin, textures, names=None):
    """{kn5 texture name: bytes} of the files in a skin's folder that replace the kn5's textures (AC matches the names
    regardless of case); `names` (lower case) limits them"""
    sdir = os.path.join(car_dir, 'skins', skin or '')
    if not skin or not os.path.isdir(sdir):
        return {}
    lower = {t.lower(): t for t in textures}
    out = {}
    for f in sorted(os.listdir(sdir)):
        k = f.lower()
        if k in lower and (names is None or k in names):
            raw = open(os.path.join(sdir, f), 'rb').read()
            # An empty file (a skin pack's placeholder) replaces nothing: AC draws the model's own texture there
            if raw:
                out[lower[k]] = raw
    return out


class TexturePool:
    """Encodes each output texture once: JPEG when opaque, PNG when its alpha matters, capped in size"""

    def __init__(self, writer, kn5_tex, skin_tex, kn5_mats, max_tex, small_tex, normal_tex, jpeg_quality, alpha_keys):
        self.w = writer
        # Textures some blended material reads the alpha of (encoded once, so decided up front)
        self.alpha_keys = alpha_keys
        self.src = {**kn5_tex, **skin_tex}
        self.mats = {m['name']: m for m in kn5_mats}
        self.max_tex, self.small_tex, self.normal_tex = max_tex, small_tex, normal_tex
        self.q = jpeg_quality
        self.cache = {}
        self.stats = []
        self.writer_sampler()

    def writer_sampler(self):
        self.w.j['samplers'] = [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}]

    def _add(self, key, im, cap, alpha, normal=False):
        if max(im.size) > cap:
            k = cap / max(im.size)
            # An opaque map's alpha goes unused (and may be a mask of 0s, which a premultiplied filter would black out)
            im = (im if alpha else im.convert('RGB')).resize((max(1, round(im.width * k)), max(1, round(im.height * k))),
                                                            Image.LANCZOS)
        buf = io.BytesIO()
        if alpha:
            im.convert('RGBA').save(buf, format='PNG', optimize=True)
            mime = 'image/png'
        else:
            im.convert('RGB').save(buf, format='JPEG', quality=self.q if not normal else max(self.q, 92),
                                   optimize=True, subsampling=0 if normal else 2)
            mime = 'image/jpeg'
        bv = self.w.add_view(buf.getvalue())
        self.w.j['images'].append({'name': key, 'bufferView': bv, 'mimeType': mime})
        self.w.j['textures'].append({'sampler': 0, 'source': len(self.w.j['images']) - 1})
        self.stats.append((key, im.size, mime, len(buf.getvalue())))
        idx = len(self.w.j['textures']) - 1
        self.cache[key] = idx
        return idx

    def colour(self, key, alpha=False, cap=None):
        """Texture index for a colour map key: '<texture name>', 'bake:<kn5 material>', 'crop:<texture>' (handled by
        the caller, which passes the cropped image through `image`)"""
        if key in self.cache:
            return self.cache[key]
        if key.startswith(('bake:', 'bakemean:')):
            limit = cap or self.max_tex
            return self._add(key, baked_image(key, self.src, self.mats, limit), limit, False)
        im = decode(self.src[key])
        has_alpha = (alpha or key in self.alpha_keys) and np.asarray(im)[..., 3].min() < 255
        # A tyre atlas is made at the size it is drawn at (`tile_tyre_textures`)
        return self._add(key, im, max(im.size) if key.startswith('atlas:') else cap or self.small_tex, has_alpha)

    def image(self, key, im, alpha):
        if key in self.cache:
            return self.cache[key]
        return self._add(key, im, self.small_tex, alpha)

    def normal(self, name):
        key = f'normal:{name}'
        if key in self.cache:
            return self.cache[key]
        # A merged tyre normal map holds a band per map (`merge_tyre_textures`): twice the cap keeps each one's size
        cap = self.normal_tex * (2 if name.startswith('merged:') else 1)
        im = normal_image(self.src[name])
        return self._add(key, im, max(im.size) if name.startswith('atlas:') else cap, False, normal=True)

    def mean_colour(self, name):
        return channel_stats(np.asarray(decode(self.src[name])))[0] * 255.0

    def data_map(self, key, im, alpha=False):
        """A map of values rather than colours (a finish map), encoded once as a normal map is (no chroma subsampling),
        or as PNG with `alpha`"""
        if key in self.cache:
            return self.cache[key]
        return self._add(key, im, FINISH_MAP_SIZE, alpha, normal=True)


# ---------------------------------------------------------------------------------------------------------------------
# Materials from AC's shader values (`auto` presets). AC lights a material as `diffuse map * (ksAmbient * ambient +
# ksDiffuse * N.L)` with a Blinn-Phong highlight of exponent ksSpecularEXP and a reflection of strength fresnelC rising
# to fresnelMaxLevel; modders darken a grey map with a low ksDiffuse instead of painting it black. So: the base colour is
# the diffuse (times its multimap detail, as `bake_multimap`), dimmed by ksDiffuse against AC's usual ~0.4 (on the parts
# finished from their AC values, by that ratio's 2.2th power: AC lights in gamma space); roughness
# follows the highlight's exponent; a material is metal when it reflects strongly head on, or reflects strongly at
# grazing angles and is named or textured as metal. The GLB name is its class plus a number, because the game's
# material clean-up (src/lib/render/ported-car-materials.ts) classes materials by name and the kn5 names mislead it
# ('carPaint' on an interior part, 'Body_plasitcs1' on a plastic one); the kn5 names are kept in the material's extras.
# ---------------------------------------------------------------------------------------------------------------------

# Palette textures: cell size (px) and cells to a row
PALETTE_CELL = 8
PALETTE_COLS = 16
# Roughness steps a palette material is snapped to
_ROUGH_BUCKETS = (0.2, 0.35, 0.5, 0.65, 0.8, 0.95)
_AT_SHADER = re.compile(r'(?:ksPerPixel|_)AT(?:_|$)')
# A damage shader's dents normal map by its name: damage_nm, dmg_nm, body_dmg_n, damamge_nm (a misspelling 2 cars ship)
_DENTS = re.compile(r'dmg|dama?m?ge', re.I)
_METALISH = re.compile(r'chrome|metal|alu|steel|titan|rim|hub|exhaust|bolt|screw|disc|disk|brake|calip|iron|gold|bronze',
                       re.I)
_GLASSISH = re.compile(r'glass|gls|window|windscreen|windsceen|windshield', re.I)
_LIGHTISH = re.compile(r'light|lamp|bulb|reflector|lens|(^|_)leds?(_|$)', re.I)
_SCREENISH = re.compile(r'display|digit|gauge|lcd|screen|motec|meter', re.I)
_DECALISH = re.compile(r'decal|sticker|banner|symbol|logo|badge|tags?(_|$)|number|livery', re.I)


class TexStats:
    """Whether each texture is one flat colour, and its mean colour and alpha (sRGB 0-255)"""

    def __init__(self, src):
        self.src = src
        self.cache = {}

    def __call__(self, name):
        if name not in self.cache:
            if name not in self.src:
                self.cache[name] = None
            else:
                a = np.asarray(decode(self.src[name]))
                mean, std = channel_stats(a, 4)
                self.cache[name] = dict(flat=bool(std[:3].max() * 255.0 < 3.0), mean=(mean[:3] * 255.0).astype(np.float32),
                                        alpha=float(mean[3] * 255.0), amin=float(a[..., 3].min()))
        return self.cache[name]


def multimap_bake_key(m, stats):
    """The colour-map key of a ksPerPixelMultiMap material `m` whose diffuse carries a pattern: 'bake:' when its detail is
    drawn once over the diffuse's own UVs (detailUVMultiplier 1, not one flat colour: a livery, its numbers and
    sponsors), else 'bakemean:' (a fine tiled pattern, carbon weave or paint flake, as its mean colour)"""
    det = m['maps'].get('txDetail')
    t = stats(det) if det else None
    uvm = m['props'].get('detailUVMultiplier', 1.0) or 1.0
    return ('bake:' if abs(uvm - 1.0) < 1e-3 and t is not None and not t['flat'] else 'bakemean:') + m['name']


def auto_spec(m, stats, preset, by_name=None):
    """The spec (as the MATERIALS tables write them) of kn5 material `m`, from its shader and values, plus its class"""
    name, shader, props, maps = m['name'], m['shader'], m['props'], m['maps']
    diff = maps.get('txDiffuse')
    det = maps.get('txDetail') if 'MultiMap' in shader and props.get('useDetail', 0) >= 0.5 else None
    d = stats(diff) if diff else None
    t = stats(det) if det else None
    words = ' '.join(x for x in (name, diff or '', det or '') if x)
    exp_ = max(0.0, props.get('ksSpecularEXP', 20.0))
    rough = float(np.clip((2.0 / (exp_ + 2.0)) ** 0.25, 0.08, 0.95))
    fc, fmax = props.get('fresnelC', 0.0), props.get('fresnelMaxLevel', 0.0)
    metal = 1.0 if fc >= 0.5 or (fmax >= 0.35 and _METALISH.search(words)) else 0.0
    scale = diffuse_dimming(props)
    blend = m['blend'] == 1
    glass = shader == 'ksWindscreen' or (blend and bool(_GLASSISH.search(words)))
    spec = dict(rough=round(rough, 2), metal=metal)

    colour, tex, alpha = None, None, 1.0
    if d is None:
        colour = np.array([128.0, 128.0, 128.0])
    elif t is not None:
        a = d['alpha'] / 255.0
        if d['flat'] and t['flat']:
            colour = d['mean'] * (t['mean'] / 255.0 * (1.0 - a) + a)
        elif d['flat']:
            if a < 0.5:
                # A flat diffuse over a patterned detail (carbon weave, brushed metal): the detail, tinted
                spec['detail'] = True
                colour = d['mean'] * (1.0 - a) + 255.0 * a
            else:
                colour = d['mean']
        else:
            # The detail tiled on the diffuse's own UVs bakes as it is; one tiled finer, as its mean colour
            tex = multimap_bake_key(m, stats)
    elif d['flat']:
        colour = d['mean']
        alpha = d['alpha'] / 255.0
    else:
        tex = diff
    # A map a livery replaces. `skin_flats` (a car whose liveries recolour plain parts, as the CAT04's CAT01 livery turns
    # its orange hubs black and its rims white): a flat map kept as a small texture, baked as AC shades it, so the
    # livery's own file can swap it; otherwise it would be one colour in the model, which no livery file reaches
    if preset.get('skin_flats'):
        if tex is None and d is not None and not glass:
            skins = {n.lower() for n in preset.get('skin_textures', ())}
            if t is not None and ((diff or '').lower() in skins or (det or '').lower() in skins):
                tex, colour = 'bakemean:' + name, None
                spec.pop('detail', None)
            elif (diff or '').lower() in skins:
                tex, colour = diff, None
    elif tex is None and diff and diff.lower() in {n.lower() for n in preset.get('skin_textures', ())} \
            and name not in preset.get('paint', ()):
        # Any other car: a map a livery replaces stays a map where the default skin's is one flat colour (iballobar13's
        # rear wing, carbon until a livery paints it, and race numbers the default skin leaves clear): each livery's file
        # goes in its place
        spec.pop('detail', None)
        tex = multimap_bake_key(m, stats) if t is not None else diff
        colour, alpha = None, 1.0

    if glass:
        mode = 'BLEND'
        if tex is None:
            alpha = min(alpha, 0.6)
    elif blend:
        mode = 'BLEND'
    elif (m['alpha_tested'] or _AT_SHADER.search(shader)) and d is not None and d['amin'] < 128:
        mode = 'MASK'
    else:
        mode = 'OPAQUE'
        alpha = 1.0
    if tex is None:
        alpha = float(alpha)
    spec['mode'] = mode
    spec['alpha'] = round(alpha, 3)
    if tex:
        spec['tex'] = tex
    spec['color'] = tuple(int(round(float(c))) for c in np.clip(colour if colour is not None else (255, 255, 255), 0, 255))
    spec['scale'] = round(scale, 2)
    # (the plain ratio, for a material the porter finishes from its AC values: `port` dims those by its 2.2th power)
    spec['dim'] = round(scale, 3)
    nrm = maps.get('txNormal')
    # A damage shader's normal map is its dents (AC fades it in with the damage): the undamaged car has none. Named
    # damage_nm, or dmg_nm as Kunos's own Giulia, Quattroporte and Cayenne have it (`_DENTS`)
    if nrm and 'damage' in shader.lower() and _DENTS.search(nrm):
        nrm = None
    if nrm and shader != 'ksWindscreen':
        n = stats(nrm)
        if n is not None and not n['flat']:
            spec['normal'] = nrm

    paint_of = next((p for p in preset.get('paint', ()) if p != name and diff and
                     (by_name.get(p) or {}).get('maps', {}).get('txDiffuse') == diff), None) if by_name else None
    # A multimap whose own detail is another texture than the paint's takes its colour from that detail, not from the
    # paint's: the Zonda C12R's accents (#0044CC) and carbon draw on the paint's AO atlas with details of their own, and
    # in the paint's bake (#001133) they were near black
    if paint_of and det and name not in preset.get('shares_paint', ()):
        pm = by_name[paint_of]
        own_det = pm['maps'].get('txDetail') if 'MultiMap' in pm['shader'] and pm['props'].get('useDetail', 0) >= 0.5 else None
        if own_det and det.lower() != own_det.lower():
            paint_of = None
    if paint_of and not glass:
        # Another part drawn from the paint's own atlas (a banner, a weatherstrip, a wishbone): the paint's texture, so a
        # livery changes one file for both. The atlas's alpha is the multimap mask, not transparency
        paint_det = (by_name[paint_of]['maps'].get('txDetail') if 'MultiMap' in by_name[paint_of]['shader'] else None)
        spec.pop('detail', None)
        spec.update(tex=multimap_bake_key(by_name[paint_of], stats) if paint_det else diff, color=(255, 255, 255),
                    mode='OPAQUE', alpha=1.0)
    if name in preset.get('paint', ()):
        cls = 'paint'
        # The livery bakes at the paint's size cap: a livery drawn 1:1 as it is, a tiled detail (flake) as its mean colour
        spec['tex'] = multimap_bake_key(m, stats) if det else diff
        spec.pop('detail', None)
        spec.update(color=(255, 255, 255), scale=1.0, mode='OPAQUE', alpha=1.0)
    elif shader == 'ksTyres' or name in preset.get('tyre_class', ()):
        # AC's tyre shader, or a tyre an automatic preset found by its name or shape
        cls = 'tyre'
    elif glass:
        cls = 'glass'
    elif _SCREENISH.search(name):
        cls = 'lcd'
    elif _LIGHTISH.search(name):
        cls = 'light'
    elif 'mirror' in name.lower() and fc >= 0.5:
        cls = 'mirror'
    elif 'carbon' in words.lower():
        cls = 'carbon'
    elif _DECALISH.search(words):
        cls = 'decal'
    elif metal:
        cls = 'metal'
    else:
        cls = 'part'
    # A flat colour with no map of any kind: drawn from the class's palette texture (`port`), so such parts share one
    # material per class and finish instead of one each
    if 'tex' not in spec and not spec.get('detail') and 'normal' not in spec and spec['mode'] == 'OPAQUE':
        spec['palette'] = True
    # Finishes in steps, so near-identical kn5 materials come out as one
    spec['rough'] = min(_ROUGH_BUCKETS, key=lambda r: abs(r - spec['rough']))
    if 'tex' in spec or spec.get('detail'):
        spec['scale'] = round(spec['scale'] * 10) / 10
    return spec, cls


# ---------------------------------------------------------------------------------------------------------------------
# Finishes from AC's shader values (an automatic preset's materials). AC draws a material as its diffuse lit through
# ksAmbient / ksDiffuse, a highlight of ksSpecular and ksSpecularEXP, and a reflection of its surroundings rising from
# fresnelC head on to fresnelMaxLevel at grazing angles; a multimap masks those per pixel with its txMaps (R specular,
# G gloss, B reflection) and, where its detail is drawn, the detail's alpha, read here as a reflection mask too (it
# follows what reflects in the mods' renders: the McLaren's chrome bright, a livery's panel gaps and matte stickers
# dark, a carbon weave's tows; inferred from those, not from the shader's code). glTF gets the same: roughness from the highlight, KHR_materials_specular for the reflection
# head on (its colour factor over a dielectric's 0.04) and at grazing angles (its factor), and a polished coat's sharp
# reflections as KHR_materials_clearcoat; a map holds what varies per pixel (R clearcoat, G roughness, B metalness), and
# a tiled detail's weave stays a repeating roughness map. extras.acFinish marks the material, so the game keeps the
# finish as made (src/lib/render/ported-car-materials.ts) instead of finishing it by its name.
# ---------------------------------------------------------------------------------------------------------------------

# The classes whose finish comes from the AC values (glass, lights, screens, tyres and mirrors keep the game's own)
FINISH_CLASSES = ('paint', 'part', 'carbon', 'decal', 'metal')
# A coat polished to mirror its surroundings: AC's reflection reaching this far at grazing angles, under a highlight at
# least this tight
LACQUER_FRESNEL = 0.3
LACQUER_EXP = 100.0
# The detail alpha of a full coat (a multimap livery's paint carries about this; less is a thinner one)
FULL_COAT_ALPHA = 0.25
FINISH_MAP_SIZE = 1024
CLEARCOAT_ROUGHNESS = 0.06
# Chrome under such a coat (`metal_mask`)
CHROME_ROUGHNESS = 0.12


def skin_shader_replacements(car_dir, skin):
    """{kn5 material: {property: value}} a skin's ext_config.ini sets for its materials ([SHADER_REPLACEMENT_...]:
    MATERIALS = a, b and its PROP_... = name, value lines, which repeat their key); {} without one"""
    path = os.path.join(car_dir or '', 'skins', skin or '', 'ext_config.ini')
    if not car_dir or not skin or not os.path.isfile(path):
        return {}
    cfg = ac_ext_config.load_ext_config_files([(path, True)], car_dir)
    out = {}
    for sec in cfg.sections:
        if not sec.upper.startswith(('SHADER_REPLACEMENT', 'MATERIAL_ADJUSTMENT')):
            continue
        mats = [m for v in sec.get_all('MATERIALS') for m in ac_ext_config._split_list(v) if m]
        props = {}
        for k, v in sec.items:
            if k.upper().startswith('PROP_'):
                parsed = ac_ext_config._parse_prop_line(v)
                if parsed:
                    props[parsed[0]] = float(parsed[1][0])
        if mats and props:
            for mat in mats:
                out.setdefault(mat, {}).update(props)
    return out


def apply_skin_shader_replacements(car_dir, skin, materials):
    """Sets a skin's material properties (`skin_shader_replacements`) on `materials`; returns what it set"""
    rep = skin_shader_replacements(car_dir, skin)
    for m in materials:
        for pat, props in rep.items():
            if ac_ext_config.match_filter(pat, m['name'], mat_name=m['name'], shader=m.get('shader')):
                m['props'] = {**m['props'], **props}
    return rep


def ac_finish(m, cls, spec):
    """The glTF finish of kn5 material `m` (its class and `auto_spec`) from its AC values, or None for a class the
    game finishes itself: {rough, metal, specular (F90), specular_color (F0 over 0.04), clearcoat, lacquer, ...}. A
    paint the mod's extension config makes metallic (`m['car_paint']`, `ext_car_paint`) takes that paint's values"""
    if cls not in FINISH_CLASSES:
        return None
    p = m['props']
    exp_ = max(0.0, p.get('ksSpecularEXP', 20.0))
    fc, fmax = max(0.0, p.get('fresnelC', 0.0)), max(0.0, p.get('fresnelMaxLevel', 0.0))
    metal = float(spec.get('metal', 0.0))
    paint = m.get('car_paint')
    if paint and paint['colored']:
        # A coat whose specular is COLORED reflects in the paint's own colour: the share of the paint's light
        # BrightnessAdjustment takes from the diffuse comes back as that reflection, drawn as a metal's. glTF's
        # clearcoat reflects white, so the paint's FresnelMax 1 is not one: the white coat over it is the material's
        # own (fresnelC to fresnelMaxLevel under its own highlight, as on every other team's paint)
        metal = max(metal, float(np.clip(1.0 - paint['brightness'], 0.0, 1.0)))
    elif paint:
        # A coat whose reflection rises from FresnelC to FresnelMax, over flakes whose highlight is SpecularBase's
        fc, fmax, exp_ = paint['fresnel_c'], paint['fresnel_max'], paint['base_exp']
    fmax = max(fmax, fc)
    lacquer = bool(paint) or (fmax >= LACQUER_FRESNEL and exp_ >= LACQUER_EXP)
    f0 = float(np.clip(fc, 0.004, 1.0))
    # A polished coat: its sharp reflection (the clearcoat, 4 % head on) rises to fresnelMaxLevel at grazing angles, over
    # a base reflecting fresnelC all round. Any other surface: one reflection from fresnelC head on to fresnelMaxLevel
    f90 = f0 if lacquer else float(np.clip(fmax, f0, 1.0))
    return dict(
        rough=round(float(np.clip((2.0 / (exp_ + 2.0)) ** 0.25, 0.08, 0.95)), 3),
        exp=exp_,
        metal=metal,
        specular=round(f90, 3),
        specular_color=round(f0 / (0.04 * f90), 3),
        clearcoat=round(min(1.0, fmax), 3) if lacquer else 0.0,
        lacquer=lacquer,
    )


def ext_car_paint(car_dir):
    """The metallic car paint the mod's extension config gives some of its materials, or None: the materials its
    [INCLUDE: common/materials_carpaint.ini] section names (CarPaintMaterial) and its [Material_CarPaint*] values
    {materials, fresnel_c, fresnel_max, brightness, base_exp, colored}"""
    if not car_dir:
        return None
    cfg = ac_ext_config.load_car_ext_config(car_dir)
    default_names = [s.strip() for s in cfg.defaults.get('CarPaintMaterial', '').split(',') if s.strip()]
    block = next((s for s in cfg.sections if s.kv.get('_FX_KIND', '').startswith('carpaint')), None)
    if block is None:
        return None
    names = [s.strip() for s in ac_ext_config._split_list(block.get('MATERIALS')) if s.strip()] or default_names
    if not names:
        return None
    spec_base = ac_ext_config._floats(block.get('SPECULARBASE', '0.8, 70'))
    base_exp = spec_base[1] if len(spec_base) >= 2 else 70.0
    return dict(
        materials=names,
        fresnel_c=ac_ext_config._float(block.get('FRESNELC'), 0.04),
        fresnel_max=ac_ext_config._float(block.get('FRESNELMAX'), 1.0),
        brightness=ac_ext_config._float(block.get('BRIGHTNESSADJUSTMENT'), 1.0),
        base_exp=base_exp,
        colored='COLORED' in block.get('CLEARCOATSPECULAR', '').upper(),
    )


def stores_alpha(raw):
    """Whether texture file `raw` stores an alpha channel: a DXT1 / BC1 DDS stores none (bar its 1-bit cut-outs), nor
    does an uncompressed DDS without alpha pixels or an RGB image"""
    if raw[:4] == b'DDS ':
        fourcc = raw[84:88]
        if fourcc == b'DXT1' or (fourcc == b'DX10' and struct.unpack_from('<I', raw, 128)[0] in (70, 71, 72)):
            return int(np.asarray(decode(raw).getchannel('A')).min()) < 255
        if fourcc == b'\0\0\0\0':
            return bool(struct.unpack_from('<I', raw, 80)[0] & 0x1)
        return True
    try:
        return 'A' in Image.open(io.BytesIO(raw)).getbands()
    except Exception:
        # Unreadable: decode() draws it opaque grey
        return False


def detail_drawn_once(m, src):
    """Whether multimap `m` draws its detail once over its own UVs (detailUVMultiplier 1): a livery, not a weave"""
    uvm = m['props'].get('detailUVMultiplier', 1.0) or 1.0
    return ('MultiMap' in m['shader'] and m['props'].get('useDetail', 0) >= 0.5 and m['maps'].get('txDetail') in src
            and abs(uvm - 1.0) < 1e-3)


def finish_map(m, src, fin):
    """The per-pixel finish of a multimap drawn once over its UVs (R clearcoat, G roughness, B metalness, at most
    FINISH_MAP_SIZE) and the mean of its reflection mask, or (None, 1) when nothing in it varies: the reflection masked
    by txMaps' B and the detail's alpha where the detail is drawn (the coat full at FULL_COAT_ALPHA), the highlight's
    exponent by txMaps' G"""
    maps, props = m['maps'], m['props']
    if 'MultiMap' not in m['shader'] or maps.get('txDiffuse') not in src:
        return None, 1.0
    diffuse = decode(src[maps['txDiffuse']])
    side = min(FINISH_MAP_SIZE, max(diffuse.size))
    size = (side, side)
    ad = np.asarray(diffuse.getchannel('A').resize(size, Image.BILINEAR), np.float32) / 255.0
    refl = np.ones(size[::-1], np.float32)
    coat = np.ones(size[::-1], np.float32)
    gloss = np.ones(size[::-1], np.float32)
    if detail_drawn_once(m, src):
        det = decode(src[maps['txDetail']])
        # A picture stored as a detail with no alpha channel (DXT1) carries no mask, and reads as 1 all over. On a part
        # without a coat its brightness stands in: the mod's renders show such a part (the F1 2007 McLaren's wishbones)
        # as dark as its siblings whose details mask theirs at 0.12-0.23. A coat keeps its full reflection, and so does
        # a detail of one flat colour (a black.dds making a part glossy black, as the 934's exhaust)
        bare = (not fin['lacquer'] and not stores_alpha(src[maps['txDetail']])
                and np.asarray(det.convert('RGB'), np.float32).reshape(-1, 3).std(0).max() >= 3.0)
        at = np.asarray((det.convert('L') if bare else det.getchannel('A')).resize(size, Image.BILINEAR), np.float32) / 255.0
        refl *= at * (1.0 - ad) + ad
        coat *= np.clip(refl / FULL_COAT_ALPHA, 0.0, 1.0)
    if maps.get('txMaps') in src:
        mp = np.asarray(decode(src[maps['txMaps']]).convert('RGB').resize(size, Image.BILINEAR), np.float32) / 255.0
        refl *= mp[..., 2]
        coat *= mp[..., 2]
        gloss = np.maximum(mp[..., 1], 1e-3)
    used = np.asarray(diffuse.convert('L').resize(size, Image.BILINEAR), np.float32) > 8
    mean = float(refl[used].mean()) if used.any() else 1.0
    rough = np.clip((2.0 / (fin['exp'] * gloss + 2.0)) ** 0.25, 0.08, 0.95)
    cc = fin['clearcoat'] * coat
    metal = np.full(size[::-1], fin['metal'], np.float32)
    marked = metal_mask(m, src, size)
    if marked is not None:
        metal = np.maximum(metal, marked)
        if fin['lacquer']:
            # Chrome under a polished coat is polished too: it mirrors as sharply as the coat does
            rough = rough * (1.0 - marked) + CHROME_ROUGHNESS * marked
    if cc.std() < 0.01 and rough.std() < 0.01 and metal.std() < 0.01:
        return None, mean
    rgb = np.stack([cc, rough, metal], -1)
    return Image.fromarray(np.clip(rgb * 255.0 + 0.5, 0, 255).astype(np.uint8), 'RGB'), mean


def weave_map(m, src, fin):
    """A tiled detail's weave (carbon: its alpha the tows' sheen) as a repeating map, and its repeat count, or None:
    G roughness, B metalness, A the reflection's strength (KHR_materials_specular reads A), the glossy tows at the
    material's own roughness and the ones between rougher and duller"""
    maps, props = m['maps'], m['props']
    uvm = props.get('detailUVMultiplier', 1.0) or 1.0
    if ('MultiMap' not in m['shader'] or props.get('useDetail', 0) < 0.5 or maps.get('txDetail') not in src
            or abs(uvm - 1.0) < 1e-3):
        return None
    det = decode(src[maps['txDetail']])
    a = np.asarray(det.getchannel('A'), np.float32) / 255.0
    if a.std() < 0.05:
        return None
    rough = np.clip(fin['rough'] * (1.5 - 0.5 * a), 0.08, 0.95)
    rgba = np.stack([np.zeros_like(a), rough, np.full_like(a, fin['metal']), a], -1)
    return Image.fromarray(np.clip(rgba * 255.0 + 0.5, 0, 255).astype(np.uint8), 'RGBA'), float(uvm)


def reflection_occlusion(m, src):
    """The mean of a multimap's txMaps B (its reflection mask, an AO bake here) over the texels it covers, or 1"""
    t = m['maps'].get('txMaps')
    if t not in src:
        return 1.0
    b = np.asarray(decode(src[t]).getchannel('B'), np.float32) / 255.0
    used = b > 0.02
    return float(b[used].mean()) if used.any() else 1.0


def apply_ac_finish(gm, m, cls, spec, pool, writer):
    """Writes `ac_finish` of kn5 material `m` onto glTF material `gm` (its maps through `pool`); returns the finish"""
    fin = ac_finish(m, cls, spec)
    if fin is None:
        return None
    used = writer.j.setdefault('extensionsUsed', [])

    def uses(ext):
        if ext not in used:
            used.append(ext)

    pbr = gm['pbrMetallicRoughness']
    pbr['metallicFactor'], pbr['roughnessFactor'] = fin['metal'], fin['rough']
    p = m['props']
    if cls == 'paint':
        # The paint dimmed by its own ksDiffuse / ksAmbient: by the plain ratio, which matched the McLaren's and the
        # Ferrari's paint to the mod's renders (`auto_spec` dims every other material by its 2.2th power)
        k = diffuse_dimming(p)
        pbr['baseColorFactor'] = [round(c * k, 4) for c in pbr['baseColorFactor'][:3]] + pbr['baseColorFactor'][3:]
    gm.setdefault('extensions', {})['KHR_materials_specular'] = {
        'specularFactor': fin['specular'], 'specularColorFactor': [fin['specular_color']] * 3}
    uses('KHR_materials_specular')
    # A tiled detail's weave, else a 1:1 multimap's per-pixel map
    weave = weave_map(m, pool.src, fin)
    fmap, refl_mean = (None, 1.0) if weave is not None else finish_map(m, pool.src, fin)
    if fmap is not None:
        # The base reflection (fresnelC all round under a coat) dimmed as AC's mask dims it on average
        gm['extensions']['KHR_materials_specular']['specularFactor'] = round(fin['specular'] * refl_mean, 3)
        ti = pool.data_map(f"finish:{m['name']}", fmap)
        pbr['metallicRoughnessTexture'] = {'index': ti}
        pbr['metallicFactor'] = pbr['roughnessFactor'] = 1.0
    elif weave is not None:
        im, reps = weave
        # (the map carries the material's own roughness and metalness: materials sharing a weave share it only when those match)
        ti = pool.data_map(f"weave:{m['maps']['txDetail']}:{fin['rough']}:{fin['metal']}", im, alpha=True)
        tiled = {'index': ti, 'extensions': {'KHR_texture_transform': {'scale': [reps, reps]}}}
        pbr['metallicRoughnessTexture'] = tiled
        pbr['metallicFactor'] = pbr['roughnessFactor'] = 1.0
        # The weave's alpha masks the reflection, and the material's txMaps B dims it where the bodywork shades it
        spec_ext = gm['extensions']['KHR_materials_specular']
        spec_ext['specularTexture'] = json.loads(json.dumps(tiled))
        spec_ext['specularFactor'] = round(fin['specular'] * reflection_occlusion(m, pool.src), 3)
        uses('KHR_texture_transform')
    elif not fin['lacquer']:
        # One reflection all over: dimmed as the material's mask dims it on average (its txMaps B, and where a detail is
        # drawn once over it, the detail's alpha: a black carbon wishbone's 0.02-0.2 keeps it from reading silver)
        occlusion = refl_mean if detail_drawn_once(m, pool.src) else reflection_occlusion(m, pool.src)
        gm['extensions']['KHR_materials_specular']['specularFactor'] = round(fin['specular'] * occlusion, 3)
    if fin['clearcoat'] > 0:
        coat = {'clearcoatFactor': 1.0 if fmap is not None else round(fin['clearcoat'] * reflection_occlusion(m, pool.src), 3),
                'clearcoatRoughnessFactor': CLEARCOAT_ROUGHNESS}
        if fmap is not None:
            coat['clearcoatTexture'] = {'index': pbr['metallicRoughnessTexture']['index']}
        gm['extensions']['KHR_materials_clearcoat'] = coat
        uses('KHR_materials_clearcoat')
    gm['extras'] = {**gm.get('extras', {}), 'acFinish': {
        k: round(float(p[k]), 3) for k in ('ksAmbient', 'ksDiffuse', 'ksSpecular', 'ksSpecularEXP', 'fresnelC',
                                           'fresnelMaxLevel') if k in p}}
    return fin


# ---------------------------------------------------------------------------------------------------------------------
# Port
# ---------------------------------------------------------------------------------------------------------------------


def read_rev_leds(data, nodes):
    """The shift lights digital_instruments.ini drives, among `nodes`: {leds: [{node, rpm, color}], blinkRpm, blinkHz}.
    [LED_n] gives a node, its switch-on rpm and its EMISSIVE colour (normalised to its brightest channel); an
    [RPM_SERIE_n] lights PREFIX<START_INDEX>..<END_INDEX> from RPM_START to RPM_END, in red (it gives no colour)."""
    if 'digital_instruments.ini' not in data:
        return None
    cp = ini(data['digital_instruments.ini'])
    leds, blink = [], None

    def colour(sec):
        # A value may end in a `//` comment (`EMISSIVE=125,0,0  //133,255,128`)
        rgb = vec3(sec.get('EMISSIVE', '1,0,0').split('//')[0])
        top = max(rgb) or 1.0
        return [round(c / top, 3) for c in rgb]

    for name in cp.sections():
        sec = cp[name]
        # Numbers as AC reads them (`_atof`): a value may run on into a comment (`RPM_START=5250; 5750`)
        if name.startswith('LED_') and sec.get('OBJECT_NAME') in nodes and _atof(sec.get('RPM_SWITCH', '0')) > 0:
            leds.append({'node': sec['OBJECT_NAME'], 'rpm': _atof(sec['RPM_SWITCH']), 'color': colour(sec)})
        elif name.startswith('RPM_SERIE_'):
            a, b = int(_atof(sec.get('START_INDEX', '0'))), int(_atof(sec.get('END_INDEX', '0')))
            r0, r1 = _atof(sec.get('RPM_START', '0')), _atof(sec.get('RPM_END', '0'))
            for k in range(a, b + 1):
                node = f"{sec.get('PREFIX', '')}{k}"
                if node in nodes:
                    leds.append({'node': node, 'rpm': r0 + (r1 - r0) * (k - a) / max(1, b - a), 'color': [1.0, 0.0, 0.0]})
        else:
            continue
        if 'BLINK_SWITCH' in sec and blink is None:
            blink = (_atof(sec['BLINK_SWITCH']), _atof(sec.get('BLINK_HZ', '5')))
    if not leds:
        return None
    out = {'leds': sorted(leds, key=lambda l: (l['rpm'], l['node']))}
    if blink:
        out['blinkRpm'], out['blinkHz'] = blink
    return out


def paint_swatch(path):
    """The two main colours of a skin's baked paint (`paint.jpg`, or the image itself), as #rrggbb: its atlas's black
    background and the darkest AO left out, quantised to 1/16 steps; the second must differ from the first"""
    im = path if isinstance(path, Image.Image) else Image.open(path)
    px = np.asarray(im.convert('RGB').resize((256, 256)), np.int32).reshape(-1, 3)
    px = px[px.max(1) > 14] // 16 * 16 + 8
    if not len(px):
        return ['#101010', '#101010']
    keys, counts = np.unique(px, axis=0, return_counts=True)
    order = np.argsort(-counts)
    first = keys[order[0]]
    second = next((keys[i] for i in order[1:] if np.abs(keys[i] - first).sum() > 96), first)
    return ['#%02x%02x%02x' % tuple(int(v) for v in c) for c in (first, second)]


def export_skins(car_dir, preset, textures, materials, out_dir, max_tex, small_tex, jpeg_quality, only=None):
    """Every skin's livery files (`preset['skin_maps']`) into <out_dir>/<skin>/, and skins.json listing them. `only`:
    the skin folders to export (by folder name or id), as `export_auto_skins` takes them"""
    by_name = {m['name']: m for m in materials}
    skins_dir = os.path.join(car_dir, 'skins')
    listing = []
    for skin in sorted(os.listdir(skins_dir)):
        sdir = os.path.join(skins_dir, skin)
        if not os.path.isdir(sdir) or (only is not None and skin not in only and skin_id(preset, skin) not in only):
            continue
        src = dict(textures)
        for f in preset['skin_files']:
            if os.path.isfile(os.path.join(sdir, f)):
                src[f] = open(os.path.join(sdir, f), 'rb').read()
        os.makedirs(os.path.join(out_dir, skin), exist_ok=True)
        done = set()
        for mat, (fname, how) in preset['skin_maps'].items():
            if fname in done:
                continue
            done.add(fname)
            m = by_name[mat]
            diffuse = decode(src[m['maps']['txDiffuse']])
            if how == 'bakemean':
                if max(diffuse.size) > max_tex:
                    k = max_tex / max(diffuse.size)
                    diffuse = resize_straight(diffuse, (round(diffuse.width * k), round(diffuse.height * k)))
                im = bake_multimap(diffuse, decode(src[m['maps']['txDetail']]), 1.0, flat=True)
            else:
                im = diffuse
                if max(im.size) > small_tex:
                    k = small_tex / max(im.size)
                    im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
            out = os.path.join(out_dir, skin, fname)
            if fname.endswith('.png'):
                im.convert('RGBA').save(out, format='PNG', optimize=True)
            else:
                im.convert('RGB').save(out, format='JPEG', quality=jpeg_quality, optimize=True)
        ui = {}
        if os.path.isfile(os.path.join(sdir, 'ui_skin.json')):
            try:
                ui = json.loads(open(os.path.join(sdir, 'ui_skin.json'), 'rb').read().decode('utf-8', 'replace'))
            except ValueError:
                ui = {}
        listing.append({'id': skin, 'name': ui.get('skinname', ''), 'number': ui.get('number', ''),
                        'swatch': paint_swatch(os.path.join(out_dir, skin, 'paint.jpg'))})
    with open(os.path.join(out_dir, 'skins.json'), 'w') as fh:
        json.dump(listing, fh, indent=1)
    print(f'  {len(listing)} skins -> {out_dir}')
    return listing


def export_auto_skins(car_dir, preset, textures, materials, skin_files, out_dir, max_tex, jpeg_quality, default_skin,
                      only=None, max_skins=None, left_out=None):
    """Every skin's livery files (an `auto` preset's: each colour map made from a texture a livery replaces) into
    <out_dir>/<skin>/, and skins.json listing them (its name, number, two main colours from its paint, and `files`).
    A skin gets only the files whose textures differ from the default skin's, the one the GLB is painted in: the rest
    stay as the model has them (CarSkin.files). The default skin is listed first. `only`: the skin folders to export
    (by folder name or id), the default skin always among them. `max_skins`: at most that many skins that change what
    the model shows (the default skin among them); the folders past it go in `left_out`, a list, unbaked."""
    by_name = {m['name']: m for m in materials}
    names = {n.lower() for n in preset.get('skin_textures', ())}
    files = sorted({(f, key) for f, key in skin_files.values()})
    paint_file = next((f for f, key in files if key.split(':', 1)[-1] in preset['paint'] or
                       any(key == (by_name[p]['maps'].get('txDiffuse') or '') for p in preset['paint'])), None)
    if paint_file is None:
        # An automatic preset whose paint no skin repaints: each livery's colours from its first file
        paint_file = files[0][0]

    def sources(key):
        if key == TYRE_ATLAS:
            return [b['diffuse'] for b in preset['tyre_atlas']['bands']]
        if key.startswith(('bake:', 'bakemean:')):
            maps = by_name[key.split(':', 1)[1]]['maps']
            # (txMaps too: where it marks metal, the bake brightens it, `baked_image`)
            return [maps[s] for s in ('txDiffuse', 'txDetail', 'txMaps') if maps.get(s) in src]
        return [key]

    def image(key, src):
        if key == TYRE_ATLAS:
            return decode(tyre_atlas_textures(preset['tyre_atlas'], src, normals=False)[key])
        im = baked_image(key, src, by_name, max_tex) if key.startswith(('bake:', 'bakemean:')) else decode(src[key])
        if max(im.size) > max_tex:
            k = max_tex / max(im.size)
            im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
        return im

    base = {**textures, **skin_overrides(car_dir, default_skin, textures, names)}
    skins = sorted(d for d in os.listdir(os.path.join(car_dir, 'skins')) if os.path.isdir(os.path.join(car_dir, 'skins', d)))
    ids = unique_skin_ids(preset, skins)
    if only is not None:
        skins = [d for d in skins if d == default_skin or d in only or ids[d] in only]
    skins.sort(key=lambda d: d != default_skin)
    listing = []
    written = 0
    shown = 0
    for skin in skins:
        src = {**textures, **skin_overrides(car_dir, skin, textures, names)}
        sid = ids[skin]
        own = []
        shows = preset.get('variant_files', {}).get(preset.get('skin_variants', {}).get(skin, 'base'))
        changed = [(fname, key) for fname, key in files
                   if not (all(src[n] == base[n] for n in sources(key)) or (shows is not None and fname not in shows))]
        if max_skins is not None and skin != default_skin and changed and shown >= max_skins:
            if left_out is not None:
                left_out.append(skin)
            continue
        shown += bool(changed) or skin == default_skin
        os.makedirs(os.path.join(out_dir, sid), exist_ok=True)
        for fname, key in changed:
            im = image(key, src)
            out = os.path.join(out_dir, sid, fname)
            if fname.endswith('.png'):
                im.convert('RGBA').save(out, format='PNG', optimize=True)
            else:
                im.convert('RGB').save(out, format='JPEG', quality=jpeg_quality, optimize=True)
            own.append(fname)
            written += 1
        paint = image(next(k for f, k in files if f == paint_file), src)
        ui = read_loose_json(os.path.join(car_dir, 'skins', skin, 'ui_skin.json'))
        entry = {'id': sid, 'name': str(ui.get('skinname', '')).strip(), 'number': str(ui.get('number', '')),
                 'swatch': paint_swatch(paint), 'files': own}
        if preset.get('generated'):
            # The skin's own folder, for its preview picture (scripts/mods/importers/ac-car.ts)
            entry['folder'] = skin
        if skin in preset.get('skin_variants', {}):
            entry['variant'] = preset['skin_variants'][skin]
        listing.append(entry)
    with open(os.path.join(out_dir, 'skins.json'), 'w', encoding='utf-8') as fh:
        json.dump(listing, fh, indent=1, ensure_ascii=False)
    print(f'  {len(listing)} skins, {written} livery files -> {out_dir}')
    return listing


def world_mesh(node):
    me = node['mesh']
    w = node['world']
    R, t = w[:3, :3], w[:3, 3]
    pos = me['pos'].astype(np.float64) @ R.T + t
    nrm = me['nrm'].astype(np.float64) @ np.linalg.inv(R)
    tris = me['idx'].reshape(-1, 3).astype(np.uint32)
    if np.linalg.det(R) < 0:
        tris = tris[:, ::-1]
    return pos, nrm, me['uv'].astype(np.float32).copy(), tris


def cluster_mesh(pos, nrm, uv, tris, cell):
    """The mesh with its vertices merged within `cell`-metre cubes (those facing different ways kept apart, so a sheet's
    two sides and a box's edges survive) and the triangles that collapse or repeat dropped: a preset's `simplify_nodes`,
    for parts far finer than the game can show"""
    face = np.argmax(np.abs(nrm), 1) * 2 + (nrm[np.arange(len(nrm)), np.argmax(np.abs(nrm), 1)] < 0)
    key = np.column_stack([np.floor(pos / cell).astype(np.int64), face])
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    count = np.bincount(inv)[:, None]
    mean_pos, mean_nrm = np.zeros((len(first), 3)), np.zeros((len(first), 3))
    np.add.at(mean_pos, inv, pos)
    np.add.at(mean_nrm, inv, nrm)
    mean_pos /= count
    mean_nrm /= np.maximum(np.linalg.norm(mean_nrm, axis=1), 1e-12)[:, None]
    t = inv[tris]
    t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
    _, keep = np.unique(np.sort(t, 1), axis=0, return_index=True)
    t = t[np.sort(keep)]
    used, t = np.unique(t, return_inverse=True)
    return mean_pos[used], mean_nrm[used], uv[first][used], t.reshape(-1, 3).astype(np.uint32)


def merge(parts):
    pos, nrm, uv, tris, off = [], [], [], [], 0
    for p, n, u, t in parts:
        pos.append(p)
        nrm.append(n)
        uv.append(u)
        tris.append(t + off)
        off += len(p)
    return np.vstack(pos), np.vstack(nrm), np.vstack(uv), np.vstack(tris)


def uv_region(uv):
    """Integer tile offset and [u0, v0, u1, v1] bounds of a UV set that stays inside one texture repeat"""
    tile = np.floor(uv.min(0))
    lo, hi = uv.min(0) - tile, uv.max(0) - tile
    assert (hi <= 1.0 + 1e-4).all(), 'UVs span more than one repeat'
    return tile, np.r_[lo, hi]


def classify(nodes, i, preset, mat):
    """('skip'|'body'|'steer'|'tyre'|'rim'|'hub', corner) of node `i`, whose mesh has kn5 material `mat`. A hub part
    hangs off a corner's SUSP_xx (an upright, a calliper, a fixed hub fairing): it steers and rides with the wheel but
    doesn't spin"""
    n = nodes[i]
    anc = ancestors(nodes, i)
    # The blurred rims: kept as their corner's RIMBLUR (unless the preset leaves them out)
    blur = next((a for a in [n['name'], *anc] if a.startswith('RIM_BLUR_')), None)
    if blur is not None:
        c = blur[len('RIM_BLUR_'):].split('.')[0]
        return ('blur', c) if preset.get('rim_blur', True) and c in CORNERS else ('skip', None)
    if (n['name'].startswith(preset['skip_node_prefixes'])
            or n['name'] in preset['skip_nodes'] or any(a in preset['skip_nodes'] for a in anc)):
        return 'skip', None
    for a in anc:
        if a.startswith('WHEEL_') and a[6:] in CORNERS:
            # A blur material on the wheel itself (no RIM_BLUR node): that corner's blurred rim
            if _BLUR.search(mat) and preset.get('rim_blur', True):
                return 'blur', a[6:]
            # An automatic preset names the tyre meshes it found (`detect_tyres`)
            if preset.get('tyre_nodes') is not None:
                return ('tyre' if i in preset['tyre_nodes'] else 'rim'), a[6:]
            if preset.get('tyre_materials'):
                return ('tyre' if mat in preset['tyre_materials'] else 'rim'), a[6:]
            return ('tyre' if n['name'].startswith(preset['tyre_prefix']) else 'rim'), a[6:]
        for prefix in preset['spinning']:
            if a.startswith(prefix) and a[len(prefix):] in CORNERS:
                return 'rim', a[len(prefix):]
        if a.startswith('SUSP_') and a[5:] in CORNERS:
            return 'hub', a[5:]
        if a.startswith('STEER_HR'):
            return 'steer', None
    return 'body', None


def read_ksanim(path):
    """{node name: [4x4 local matrix per frame]} of an AC .ksanim (version 1: matrices; 2: rotation quaternion x, y, z,
    w, translation and scale per frame)"""
    b = open(path, 'rb').read()
    o = 0

    def i32():
        nonlocal o
        o += 4
        return struct.unpack_from('<i', b, o - 4)[0]

    version, out = i32(), {}
    for _ in range(i32()):
        n = i32()
        name = b[o:o + n].decode('latin1')
        o += n
        count = i32()
        if version == 1:
            fr = np.frombuffer(b, '<f4', count * 16, o).astype(np.float64).reshape(count, 4, 4)
            o += count * 64
            out[name] = [m.T for m in fr]
            continue
        fr = np.frombuffer(b, '<f4', count * 10, o).astype(np.float64).reshape(count, 10)
        o += count * 40
        mats = []
        for x, y, z, w, tx, ty, tz, sx, sy, sz in fr:
            r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                          [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                          [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
            m = np.eye(4)
            m[:3, :3] = r * np.array([sx, sy, sz])
            m[:3, 3] = (tx, ty, tz)
            mats.append(m)
        out[name] = mats
    return out


def ancestor_ids(nodes, i):
    out = []
    p = nodes[i]['parent']
    while p is not None:
        out.append(p)
        p = nodes[p]['parent']
    return out


def pose_nodes(car_dir, preset, nodes):
    """Put the preset's `part_poses` nodes ({node: (ksanim file, frame)}) where that frame of the mod's animation has
    them (a part the setup scales out of sight at rest, such as an aero kit), their subtrees with them"""
    for name, (fname, frame) in preset.get('part_poses', {}).items():
        local = read_ksanim(os.path.join(car_dir, 'animations', fname))[name][frame]
        i = next(k for k, n in enumerate(nodes) if n['name'] == name and n['kind'] == 1)
        parent = nodes[i]['parent']
        world = (nodes[parent]['world'] if parent is not None else np.eye(4)) @ local
        delta = world @ np.linalg.inv(nodes[i]['world'])
        for k in range(len(nodes)):
            if k == i or i in ancestor_ids(nodes, k):
                nodes[k]['world'] = delta @ nodes[k]['world']


def add_extension_parts(car_dir, preset, textures, materials, nodes):
    """Append the preset's `extra_kn5` (the mod's `extension/` kn5s, in the car's frame) to `nodes`, and return
    {node index: part} for every mesh in a part (`parts` names kn5 nodes whose subtrees are one). An extension material
    with the car's own name and maps is the car's; one that differs is added as `<name>~<file stem>`, and its textures
    only where the car has none of that name"""
    part_of = {}
    by_name = {m['name']: i for i, m in enumerate(materials)}
    for fname, part in preset.get('extra_kn5', ()):
        tex, mats, ext_nodes = read_kn5(os.path.join(car_dir, 'extension', fname))
        for k, v in tex.items():
            textures.setdefault(k, v)
        remap = {}
        for i, m in enumerate(mats):
            own = by_name.get(m['name'])
            if own is not None and materials[own]['maps'] == m['maps']:
                remap[i] = own
            else:
                materials.append({**m, 'name': f"{m['name']}~{fname.rsplit('.', 1)[0]}"})
                remap[i] = len(materials) - 1
        base = len(nodes)
        for n in ext_nodes:
            n = dict(n)
            if n['parent'] is not None:
                n['parent'] += base
            if n['mesh'] is not None:
                n['mesh'] = {**n['mesh'], 'mat': remap[n['mesh']['mat']]}
                part_of[len(nodes)] = part
            nodes.append(n)
    parts = preset.get('parts', {})
    for i, n in enumerate(nodes):
        if n['mesh'] is None or i in part_of:
            continue
        for name in [n['name'], *ancestors(nodes, i)]:
            if name in parts:
                part_of[i] = parts[name]
                break
    return part_of


# ---------------------------------------------------------------------------------------------------------------------
# A livery's own body (an automatic preset's car). A skin's ext_config.ini may swap part of the model for its season
# ([MODEL_REPLACEMENT_n] on the main kn5: HIDE these nodes, INSERT this kn5 from the skin's folder under INSERT_IN, at
# OFFSET). The skins that swap alike share a variant (named by the word their folder names end in, as `_early`); the
# hidden nodes become a part shown for the other liveries and the inserted model one shown for that variant's
# (`parts`, CarSkin.variant). A mirror mirrors.ini names stays the main model's live mirror (MIRROR_n), shown for the
# liveries that keep its body; an inserted model's own mirror glass is part of that model.
# ---------------------------------------------------------------------------------------------------------------------

def node_name_matches(pattern, name, mat_name=None, shader=None):
    """A node name against an ext_config.ini filter: exact match, `?` / `*` wildcards, `material:<pat>`, or
    filter groups `{ a, b }` / `&` / `!`."""
    return ac_ext_config.match_filter(pattern, name, mat_name=mat_name, shader=shader)


def skin_model_replacements(car_dir, kn5_name):
    """{skin folder: (hidden node patterns, ((inserted kn5 path, (where, node name), OFFSET, SCALE, ROTATION), ...),
    remove_children_patterns)} for the skins whose ext_config.ini swaps part of the main model (`kn5_name`)."""
    return ac_ext_config.skin_model_replacements(car_dir, kn5_name, skin_folders)


def add_model_replacements(car_dir, kn5_name, textures, materials, nodes, mirror_names=()):
    """Appends each variant's inserted model to `nodes` (its materials and textures to the car's, a clashing name
    as `<name>~<variant>`) and returns {part_nodes: {node index: part}, part_variants, skin_variants, mirror_variants:
    {mirrors.ini mesh name: the variants that keep it}} for the preset, or {} when no skin swaps anything"""
    swaps = skin_model_replacements(car_dir, kn5_name)
    if not swaps:
        return {}
    groups = {}
    for skin, (hide, inserts, rem_children) in sorted(swaps.items()):
        key = tuple(
            (hashlib.sha1(open(ins[0], 'rb').read()).hexdigest(), ins[1], ins[2], ins[3], ins[4])
            for ins in inserts
        )
        groups.setdefault((hide, rem_children, key), []).append((skin, inserts))
    by_name = {m['name']: i for i, m in enumerate(materials)}
    main_nodes = len(nodes)
    part_nodes, part_variants, skin_variants = {}, {}, {}
    hidden_by = {}  # hidden node/material pattern -> variants hiding it
    removed_parent_by = {}  # REMOVE_CHILDREN parent pattern -> variants hiding its children
    used_names = {'base'}
    for (hide, rem_children, _), members in groups.items():
        inserts, loaded = members[0][1], []
        try:
            loaded = [read_kn5(ins[0]) for ins in inserts]
        except EncryptedKn5 as err:
            # Its model can't be read: those liveries wear the main model, as the rest do
            print(f"  {', '.join(s for s, _ in members)}: a model its ext_config.ini puts in "
                  f"({', '.join(os.path.basename(ins[0]) for ins in inserts)}) is encrypted by an extension, so the "
                  f"main model's is kept", file=sys.stderr)
            continue
        words = {re.split(r'[_\s-]+', s.lower())[-1] for s, _ in members}
        variant = (words.pop() if len(words) == 1 else
                   os.path.splitext(os.path.basename(inserts[0][0]))[0].lower() if inserts else
                   re.split(r'[_\s-]+', members[0][0].lower())[-1])
        base_name, n = variant, 2
        while variant in used_names:
            variant, n = f'{base_name}_{n}', n + 1
        used_names.add(variant)
        for skin, _ in members:
            skin_variants[skin] = variant
        for h in hide:
            hidden_by.setdefault(h, []).append(variant)
        for rc in rem_children:
            removed_parent_by.setdefault(rc, []).append(variant)
        part = f'{variant}_model'
        if inserts:
            part_variants[part] = (variant,)
        for (path, (where, at), offset, scale, rotation), (tex, mats, ext_nodes) in zip(inserts, loaded):
            anchor = next((i for i in range(main_nodes) if nodes[i]['name'] == at), None) if at else None
            parent = nodes[anchor]['parent'] if anchor is not None and where == 'after' else anchor
            base_tx = (nodes[parent]['world'] if parent is not None else np.eye(4)).copy()
            ptx = base_tx @ ac_ext_config._replacement_transform(offset, scale, rotation)
            rename = {}
            for k, v in tex.items():
                if k in textures and textures[k] != v:
                    rename[k] = f'{k}~{variant}'
                textures.setdefault(rename.get(k, k), v)
            remap = {}
            for i, m in enumerate(mats):
                m = {**m, 'maps': {s: rename.get(t, t) for s, t in m['maps'].items()}}
                own = by_name.get(m['name'])
                if own is not None and materials[own]['maps'] == m['maps'] and materials[own]['shader'] == m['shader']:
                    remap[i] = own
                    continue
                if own is not None:
                    m['name'] = f"{m['name']}~{variant}"
                materials.append(m)
                by_name[m['name']] = len(materials) - 1
                remap[i] = len(materials) - 1
            first = len(nodes)
            for nd in ext_nodes:
                nd = dict(nd, world=ptx @ nd['world'])
                nd['parent'] = parent if nd['parent'] is None else nd['parent'] + first
                if nd['mesh'] is not None:
                    nd['mesh'] = {**nd['mesh'], 'mat': remap[nd['mesh']['mat']]}
                    part_nodes[len(nodes)] = part
                nodes.append(nd)
    # The main model's hidden nodes: a part for the liveries that keep them; a hidden mirror stays the live mirror,
    # shown for those liveries alone (`mirror_variants`)
    variants = sorted(set(skin_variants.values()))
    mirror_variants = {}
    for i, nd in enumerate(nodes):
        if nd['mesh'] is None or i in part_nodes:
            continue
        anc = ancestors(nodes, i)
        names = [nd['name'], *anc]
        mi = nd['mesh']['mat']
        mat_name = materials[mi]['name'] if 0 <= mi < len(materials) else None
        shader = materials[mi].get('shader') if 0 <= mi < len(materials) else None
        h = next((h for name in names for h in hidden_by
                  if node_name_matches(h, name, mat_name=mat_name, shader=shader)), None)
        if h is not None:
            hiding_vars = hidden_by[h]
            part_key = h
        else:
            rc = next((rc for name in anc for rc in removed_parent_by if node_name_matches(rc, name)), None)
            if rc is None:
                continue
            hiding_vars = removed_parent_by[rc]
            part_key = rc
        keep = ('base', *[v for v in variants if v not in hiding_vars])
        if nd['name'] in mirror_names or (len(names) > 1 and names[1] in mirror_names):
            mirror_variants[nd['name'] if nd['name'] in mirror_names else names[1]] = keep
            continue
        slug = re.sub(r'[^a-z0-9_]+', '_', part_key.lower()).strip('_') or 'part'
        part = f'{slug}_main'
        part_nodes[i] = part
        part_variants[part] = keep
    return {'part_nodes': part_nodes, 'part_variants': part_variants, 'skin_variants': skin_variants,
            'mirror_variants': mirror_variants}


# ---------------------------------------------------------------------------------------------------------------------
# The tyres as a mod's extension config draws them (an automatic preset's car). Its extension/ext_config.ini may give
# each set of compounds tyre meshes of their own ([TYRES_FX_CUSTOM_MESHES_...]: a grooved dry tyre and a slick, both in
# the kn5 at once) and textures of their own ([TYRES_FX_CUSTOMTEXTURE_<compound>]: from a zip under the game's
# extension/textures). The car is drawn as that config draws it on the data's default compound: that compound's meshes, the
# others hidden, in its textures. A tyre whose tread and sidewall are kn5 materials with textures of their own then
# becomes one material over a texture of both, since the rig draws a tyre as one primitive.
# ---------------------------------------------------------------------------------------------------------------------

def ext_config_sections(car_dir):
    """The mod's extension/ext_config.ini as [(section, {KEY: value})], in order and with repeated sections kept (the
    game numbers `..._...` sections itself); [] without one"""
    path = os.path.join(car_dir, 'extension', 'ext_config.ini')
    if not os.path.isfile(path):
        return []
    out = []
    for line in open(path, 'rb').read().decode('latin1').splitlines():
        line = line.split(';', 1)[0].strip()
        if line.startswith('[') and line.endswith(']'):
            out.append((line[1:-1].strip(), {}))
        elif out and '=' in line:
            k, v = line.split('=', 1)
            out[-1][1][k.strip().upper()] = v.strip()
    return out


def default_compound(data):
    """The short name of the data's default tyre compound (tyres.ini COMPOUND_DEFAULT), or None"""
    cp = ini(data.get('tyres.ini', ''))
    idx = int(_atof(cp['COMPOUND_DEFAULT'].get('INDEX', '0'))) if cp.has_section('COMPOUND_DEFAULT') else 0
    sec = 'FRONT' if idx == 0 else f'FRONT_{idx}'
    if not cp.has_section(sec):
        return None
    return cp[sec].get('SHORT_NAME', '').strip() or None


def extension_texture(car_dir, ref):
    """The bytes of an extension texture reference (`cars\\pack.zip::file.dds`, or a loose file) under the game's (or the
    mod archive's) extension/textures, `car_dir/../../../extension/textures`, else under `car_dir/extension/textures` or
    `car_dir/extension`, or None. The file must resolve inside the car folder or one of the archive's extension folders
    (`ac_ext_config.allowed_roots`)"""
    import zipfile
    if not ref or not isinstance(ref, str) or '\x00' in ref:
        return None
    raw = ref.strip().strip('"\'').strip()
    if not raw or '\x00' in raw:
        return None
    path_part, sep, member = raw.partition('::')
    if sep:
        member_parts = ac_ext_config._clean_rel_parts(member)
        if not member_parts:
            return None
        member_norm = '/'.join(member_parts).lower()
    else:
        member_norm = None

    if not car_dir:
        return None
    ext_roots = ac_ext_config.archive_extension_roots(car_dir)
    roots = [car_dir, *ext_roots.values()]
    archive_tex = ext_roots.get('textures')
    bases = [
        *([archive_tex] if archive_tex else []),
        os.path.join(car_dir, 'extension', 'textures'),
        os.path.join(car_dir, 'extension'),
    ]
    full = None
    for base_dir in bases:
        full = ac_ext_config.resolve_contained_file(roots, path_part, base_dir=base_dir)
        if full:
            break
    if not full:
        return None
    if not sep:
        try:
            with open(full, 'rb') as f:
                return f.read()
        except OSError:
            return None
    try:
        with zipfile.ZipFile(full) as z:
            for n in z.namelist():
                n_parts = ac_ext_config._clean_rel_parts(n)
                if n_parts and '/'.join(n_parts).lower() == member_norm:
                    return z.read(n)
    except (OSError, zipfile.BadZipFile):
        return None
    return None


def apply_extension_tyres(car_dir, data, textures, materials, nodes, cfg=None):
    """Hide the tyre meshes the extension config shows only for compounds other than the default one, and give the default compound's
    tyre materials the config's textures for it. Returns what it did (including `tyresFx` and `altCompoundIndices`)"""
    ext_cfg = cfg if cfg is not None else ac_ext_config.load_car_ext_config(car_dir)
    info = ac_ext_config.parse_tyres_fx(ext_cfg, data, nodes, materials)
    done = {
        'compound': info['compound'],
        'hidden': [],
        'textures': {},
        'tyresFx': info['tyresFx'],
        'altCompoundIndices': info['altCompoundIndices'],
    }
    for i in sorted(info['hiddenIndices']):
        if nodes[i]['mesh'] is not None:
            nodes[i]['mesh']['visible'] = False
            done['hidden'].append(nodes[i]['name'])
    by_name = {m['name']: m for m in materials}
    for item in info['customTextures']:
        mat = by_name.get(item['material'])
        if mat is None:
            continue
        for slot in ('txDiffuse', 'txNormal'):
            ref = item.get(slot)
            if not ref:
                continue
            raw = ac_ext_config._load_ext_texture(car_dir, item.get('source_dir', ''), ref, extension_texture)
            if raw is None:
                continue
            tex_name = 'ext:' + ref.replace('\\', '/').rsplit(':', 1)[-1]
            textures[tex_name] = raw
            mat['maps'] = {**mat['maps'], slot: tex_name}
            done['textures'][f"{item['material']}.{slot}"] = tex_name
    return done


def merge_tyre_textures(textures, materials, nodes, car_dir=None, max_tex=2048, small_tex=1024, normal_tex=512):
    """A tyre drawn in several kn5 materials with textures of their own (a tread and a sidewall) as one material over
    one texture of them all: each material's maps in a band of its own, top to bottom, and its meshes' UVs moved into
    that band. A tread that repeats round the tyre (UVs running past one tile along U) has its repeats drawn into its
    band (`tile_tyre_textures`); only UVs that run past one tile down V are left as they are. Returns the merged
    material's name, or None"""
    tyre = detect_tyres(nodes, materials)
    mats = list(dict.fromkeys(nodes[i]['mesh']['mat'] for i in tyre['nodes']))
    diffuse = [materials[m]['maps'].get('txDiffuse') for m in mats]
    if len(mats) < 2 or len(set(diffuse)) < 2 or not all(d in textures for d in diffuse):
        return None
    tiles, repeats = {}, False
    for i in tyre['nodes']:
        uv = nodes[i]['mesh']['uv']
        u0, u1, v0, v1 = uv[:, 0].min(), uv[:, 0].max(), uv[:, 1].min(), uv[:, 1].max()
        tile = math.floor(v0 + 1e-3)
        if v1 > tile + 1 + 1e-3:
            return None
        repeats = repeats or u0 < -1e-3 or u1 > 1 + 1e-3
        tiles[i] = tile
    if repeats:
        # (`detect_tyres`'s first material names the atlas, as it would name the tyre drawn without one)
        mats.sort(key=lambda m: tyre['materials'].index(materials[m]['name']))
        return tile_tyre_textures(textures, materials, nodes, tyre, mats, tiles, car_dir, max_tex, small_tex, normal_tex)
    k = len(mats)
    side = 1024

    def band_image(slot, fill):
        img = Image.new('RGBA', (side, side * k), fill)
        for b, m in enumerate(mats):
            name = materials[m]['maps'].get(slot)
            if name in textures:
                im = (normal_image if slot == 'txNormal' else decode)(textures[name]).resize((side, side), Image.LANCZOS)
                img.paste(im, (0, b * side))
        buf = io.BytesIO()
        img.save(buf, format='PNG')
        return buf.getvalue()

    textures['merged:tyre.png'] = band_image('txDiffuse', (0, 0, 0, 255))
    maps = {'txDiffuse': 'merged:tyre.png'}
    if any(materials[m]['maps'].get('txNormal') in textures for m in mats):
        textures['merged:tyre_nm.png'] = band_image('txNormal', (128, 128, 255, 255))
        maps['txNormal'] = 'merged:tyre_nm.png'
    first = materials[mats[0]]
    materials.append({**first, 'name': 'tyre_merged', 'maps': maps})
    merged = len(materials) - 1
    for i in tyre['nodes']:
        me = nodes[i]['mesh']
        b = mats.index(me['mat'])
        uv = me['uv'].astype(np.float32).copy()
        # v runs down the image from the tile's top; the band holds it at 1/k of the height, half a texel in
        uv[:, 1] = tiles[i] + (b + np.clip(uv[:, 1] - tiles[i], 0.5 / side, 1 - 0.5 / side)) / k
        nodes[i]['mesh'] = {**me, 'uv': uv, 'mat': merged}
    return 'tyre_merged'


# A tyre atlas's textures (`tile_tyre_textures`): its colour map (and the name its livery file takes) and normal map
TYRE_ATLAS = 'atlas:tyre_atlas.png'
TYRE_ATLAS_NM = 'atlas:tyre_atlas_nm.png'
# Repeats of a tread round the tyre past which its band would hold too little of each
TYRE_MAX_REPEATS = 32


def uv_densities(meshes):
    """(U, V) per metre across the triangles of `meshes` [(positions, uvs, triangles)]: the median of each one's
    gradient"""
    grads = ([], [])
    for pos, uv, tris in meshes:
        e1, e2 = pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]]
        g11, g12, g22 = (e1 * e1).sum(1), (e1 * e2).sum(1), (e2 * e2).sum(1)
        det = g11 * g22 - g12 * g12
        ok = det > 1e-9 * g11 * g22
        for k in (0, 1):
            a, b = (uv[tris[ok, j], k].astype(np.float64) - uv[tris[ok, 0], k] for j in (1, 2))
            grads[k].append(np.sqrt(np.maximum(g22[ok] * a * a - 2 * g12[ok] * a * b + g11[ok] * b * b, 0) / det[ok]))
    return tuple(float(np.median(np.concatenate(g))) for g in grads)


def tile_tyre_textures(textures, materials, nodes, tyre, mats, tiles, car_dir, max_tex, small_tex, normal_tex):
    """`merge_tyre_textures` for a tyre whose tread repeats round it. The sampler can't repeat one band of a shared
    picture, so the picture holds the repeats: each material's band is as wide as the whole picture, a repeating one
    drawn over all the repeats its meshes' U runs over, and U is scaled to 0..1 across it. The first material takes the
    atlas as its maps (keeping its name), the others are drawn by nothing; how the atlas is made goes on it
    (`tyre_atlas`), for a livery's own (`tyre_atlas_textures`). Returns its name, or None"""
    # Nothing but the tyres may draw these materials: the first one's maps are replaced
    if any(n['mesh'] is not None and i not in tyre['nodes'] and n['mesh']['mat'] in mats for i, n in enumerate(nodes)):
        return None
    ranges = {}  # material -> (U0, U1), each mesh's U brought to start in the first tile
    shifts = {}
    for i in tyre['nodes']:
        me = nodes[i]['mesh']
        shifts[i] = math.floor(float(me['uv'][:, 0].min()) + 1e-3)
        u0, u1 = float(me['uv'][:, 0].min()) - shifts[i], float(me['uv'][:, 0].max()) - shifts[i]
        a, b = ranges.get(me['mat'], (u0, u1))
        ranges[me['mat']] = (min(a, u0), max(b, u1))
    spans = {}
    for m, (u0, u1) in ranges.items():
        if u0 >= -1e-3 and u1 <= 1 + 1e-3:
            spans[m] = None
            continue
        span = u1 - u0
        spans[m] = round(span) if abs(span - round(span)) < 1e-2 else span
        if spans[m] > TYRE_MAX_REPEATS:
            return None

    # Each band's native size: the largest of the kn5's texture and every skin's
    sizes, skinned = {}, False
    for m in mats:
        name = materials[m]['maps']['txDiffuse']
        found = [decode(textures[name]).size]
        for skin in skin_folders(car_dir) if car_dir else ():
            found += [decode(raw).size for raw in skin_overrides(car_dir, skin, textures, {name.lower()}).values()]
        skinned = skinned or len(found) > 1
        sizes[m] = (max(w for w, _ in found), max(h for _, h in found))
    # As wide as the sidewall (the band that doesn't repeat) would be on its own: a livery's parts at the paint's cap
    cap = max_tex if skinned else small_tex
    width = min(cap, max((sizes[m][0] for m in mats if spans[m] is None), default=small_tex))
    rows = {m: min(sizes[m][1], width) for m in mats if spans[m] is None}
    # A tread needs far fewer rows than a sidewall: an eighth of the sidewall's, 256 at least
    most = max(256, max(rows.values(), default=0) // 8)
    rows.update({m: min(sizes[m][1], most, width) for m in mats if spans[m] is not None})
    height = sum(rows.values())

    bands = []
    for m in mats:
        maps = materials[m]['maps']
        meshes = [world_mesh(nodes[i]) for i in tyre['nodes'] if nodes[i]['mesh']['mat'] == m]
        a, b = uv_densities([(pos, uv, tris) for pos, _, uv, tris in meshes])
        # three.js scales a normal map's X and Y by its U's and V's density over the larger of the two, and the atlas
        # changes both: the normals are bent so each axis keeps the strength it had on the material's own UVs
        a1, b1 = a / (spans[m] or 1), b * rows[m] / height
        bend = (a / max(a, b) / (a1 / max(a1, b1)), b / max(a, b) / (b1 / max(a1, b1))) if a > 0 and b > 0 else (1.0, 1.0)
        bands.append({'diffuse': maps['txDiffuse'], 'normal': maps.get('txNormal') if maps.get('txNormal') in textures else None,
                      'rows': rows[m], 'u0': ranges[m][0] if spans[m] else 0.0, 'span': spans[m], 'bend': bend})
    recipe = {'width': width, 'normal_width': min(normal_tex, width), 'bands': bands,
              'gone': [materials[m]['name'] for m in mats[1:]]}
    textures.update(tyre_atlas_textures(recipe, textures))

    first = materials[mats[0]]
    maps = {'txDiffuse': TYRE_ATLAS, **({'txNormal': TYRE_ATLAS_NM} if TYRE_ATLAS_NM in textures else {})}
    materials[mats[0]] = {**first, 'maps': maps, 'tyre_atlas': recipe}
    top = 0
    into = {}
    for m, band in zip(mats, bands):
        into[m] = (top, band)
        top += band['rows']
    for i in tyre['nodes']:
        me = nodes[i]['mesh']
        top, band = into[me['mat']]
        uv = me['uv'].astype(np.float64)
        if band['span']:
            uv[:, 0] = (uv[:, 0] - shifts[i] - band['u0']) / band['span']
        # v runs down the image from the tile's top; the band holds it at its rows of the height, half a texel in
        half = 0.5 / band['rows']
        uv[:, 1] = tiles[i] + (top + np.clip(uv[:, 1] - tiles[i], half, 1 - half) * band['rows']) / height
        nodes[i]['mesh'] = {**me, 'uv': uv.astype(np.float32), 'mat': mats[0]}
    return first['name']


def tyre_atlas_textures(recipe, src, normals=True):
    """A tyre atlas (`tile_tyre_textures`) made from textures `src`: {key: PNG bytes}, its colour map and, with
    `normals` and where a band has one, its normal map"""
    height = sum(b['rows'] for b in recipe['bands'])

    def fitted(im, band, width):
        if not band['span']:
            return im.resize((width, band['rows']), Image.LANCZOS)
        # The repeats the meshes' U runs over, laid side by side, one more at each end for the filter
        w, h = im.size
        start = band['u0'] - math.floor(band['u0'])
        count = int(math.ceil(start + band['span'])) + 2
        strip = Image.new('RGB', (w * count, h))
        for k in range(count):
            strip.paste(im, (k * w, 0))
        x0 = (1 + start) * w
        return strip.resize((width, band['rows']), Image.LANCZOS, box=(x0, 0, x0 + band['span'] * w, h))

    def bent(im, bend):
        if all(abs(k - 1) < 0.02 for k in bend):
            return im
        n = np.asarray(im, np.float32) / 127.5 - 1.0
        n[..., 0] *= bend[0]
        n[..., 1] *= bend[1]
        n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
        return Image.fromarray(np.clip((n + 1) * 127.5 + 0.5, 0, 255).astype(np.uint8), 'RGB')

    def png(width, band_image, fill):
        atlas = Image.new('RGB', (width, height), fill)
        top = 0
        for band in recipe['bands']:
            im = band_image(band, width)
            if im is not None:
                atlas.paste(im, (0, top))
            top += band['rows']
        buf = io.BytesIO()
        atlas.save(buf, format='PNG')
        return buf.getvalue()

    # (colour alone, never premultiplied: AC's tyre alpha is a mask)
    out = {TYRE_ATLAS: png(recipe['width'], lambda b, w: fitted(decode(src[b['diffuse']]).convert('RGB'), b, w), (0, 0, 0))}
    if normals and any(b['normal'] for b in recipe['bands']):
        out[TYRE_ATLAS_NM] = png(recipe['normal_width'],
                                 lambda b, w: bent(fitted(normal_image(src[b['normal']]), b, w), b['bend']) if b['normal'] else None,
                                 (128, 128, 255))
    return out


def item_surface_depth(nodes, materials, world, position, reach=0.015):
    """How far behind an item's POSITION (along its node's +Z, away from the driver) the screen it is drawn on lies:
    the nearest opaque, drawn mesh surface within `reach` m, or None. A screen often sits a few millimetres behind
    its node's plane, and a text drawn on the plane would float in front of it, sliding off its cell seen from above"""
    origin = (world @ np.r_[np.asarray(position, float), 1.0])[:3]
    axis = world[:3, 2] / np.linalg.norm(world[:3, 2])
    best = None
    for i in visible_meshes(nodes):
        m = materials[nodes[i]['mesh']['mat']]
        if m['blend'] == 1:
            continue
        pos, _, _, tris = world_mesh(nodes[i])
        if not len(tris) or np.linalg.norm(pos - origin, axis=1).min() > 0.08:
            continue
        v0, v1, v2 = pos[tris[:, 0]], pos[tris[:, 1]], pos[tris[:, 2]]
        e1, e2 = v1 - v0, v2 - v0
        pv = np.cross(axis, e2)
        det = (e1 * pv).sum(1)
        ok = np.abs(det) > 1e-12
        inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
        tv = origin - v0
        u = (tv * pv).sum(1) * inv
        qv = np.cross(tv, e1)
        v = (qv @ axis) * inv
        t = (e2 * qv).sum(1) * inv
        hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > -0.002) & (t < reach)
        if hit.any():
            d = float(t[hit].min())
            best = d if best is None else min(best, d)
    return best


# A digital_instruments.ini text under this height (m) is hidden (`read_digital_items`)
MIN_ITEM_SIZE = 0.002
# A text's box as wide as this many heights (three or four digits), for finding the screen under it
ITEM_BOX_WIDTH = 2.0


def read_digital_items(data, nodes, frames, materials=None):
    """The texts digital_instruments.ini draws ([ITEM_n]: a gear, speed, rpm, fuel, lap time ... on a node's plane), as
    the rig's `digitalItems` extras: each with its parent node's frame in the node the rig puts it on (`frames`: kn5
    node name -> (rig node, 4x4 in that node's axes)), its place, size, colour and format. AC draws each from its
    POSITION along the node's -X (the driver's right), its baseline there, SIZE high. With `materials`, each also gets
    `depth`: how far behind its POSITION its screen's surface lies (`item_surface_depth`)"""
    if 'digital_instruments.ini' not in data:
        return []
    cp = ini(data['digital_instruments.ini'])
    items = []
    for name in sorted((s for s in cp.sections() if s.startswith('ITEM_')), key=lambda s: int(s[5:]) if s[5:].isdigit() else 0):
        # Values without their `//` comments
        sec = {k.upper(): v.split('//')[0].strip() for k, v in cp[name].items()}
        parent = sec.get('PARENT', '').strip()
        if parent not in frames or not sec.get('TYPE'):
            continue
        attach, frame = frames[parent]
        # Read as AC reads them, the longest number at each one's start ("255.0.0", a slip for "255,0,0", is 255)
        rgba = [_atof(x) for x in sec.get('COLOR', '255,255,255,255').split(',')[:4] if x.strip()]
        rgba = (rgba + [255.0] * 4)[:4]
        item = {
            'attach': attach,
            'frame': [round(float(v), 6) for v in np.asarray(frame).T.reshape(-1)],
            'type': sec['TYPE'].strip().upper(),
            'position': [round(float(v), 5) for v in vec3(sec.get('POSITION', '0,0,0'))],
            'size': _atof(sec.get('SIZE', '0.01')),
            'color': [round(c / 255, 4) for c in rgba],
            'intensity': _atof(sec.get('INTENSITY', '1')),
            'font': sec.get('FONT', '').strip(),
            'align': sec.get('ALIGN', 'LEFT').strip().upper(),
        }
        for key, field in (('TEXT', 'text'), ('PREFIX', 'prefix'), ('POSTFIX', 'postfix'), ('UNITS', 'units')):
            if sec.get(key, '').strip():
                item[field] = sec[key].strip()
        if sec.get('DECIMALS', '').strip():
            item['decimals'] = int(_atof(sec['DECIMALS']))
        if item['size'] < MIN_ITEM_SIZE:
            # A text a modder shrank out of sight (the BMW's 0.9 mm rpm): AC draws a speck of it, so none here
            continue
        pnode = next((n for n in nodes if n['name'] == parent and n['kind'] == 1), None)
        if materials is not None and pnode is not None:
            # The nearest surface under the text's whole box, not only at its POSITION: the BMW's fuel and speed sank to
            # their screen 0.9-1.05 mm behind POSITION, behind the plate 0.2-0.35 mm deep under the rest of their box,
            # and were lost from the cockpit view
            s_ = item['size']
            w = ITEM_BOX_WIDTH * s_
            xs = {'LEFT': (0.0, -w / 2, -w), 'RIGHT': (0.0, w / 2, w)}.get(item['align'], (-w / 2, 0.0, w / 2))
            px, py, pz = item['position']
            found = [d for x in xs for y in (0.3 * s_, 0.8 * s_)
                     if (d := item_surface_depth(nodes, materials, pnode['world'], (px + x, py + y, pz))) is not None]
            if found:
                item['depth'] = round(min(found), 5)
        items.append(item)
    return items


# ---------------------------------------------------------------------------------------------------------------------
# Automatic presets: a car with no preset of its own. AC cars keep a few conventions the rig relies on (the WHEEL_xx
# hubs, STEER_HR, car.ini's DRIVEREYES); the rest of a preset is found in the model. The tyres are the meshes under each
# WHEEL_xx that AC's tyre shader draws or that are named as tyres, else the outermost ring round the hub; the paint is
# the body material named as paint, covering the most of the body and repainted by the most skins; the windscreen is the
# glass in front of the driver's eyes. The materials come from their shader values (`auto`), and every texture a skin
# replaces is a livery file. ui/ui_car.json names the car.
# ---------------------------------------------------------------------------------------------------------------------

# The low-detail cockpit AC swaps in at a distance, and the belts drawn fastened round a driver the car doesn't carry
AUTO_SKIP_NODES = ('COCKPIT_LR', 'CINTURE_ON')
_TYRE_WORD = re.compile(r'tyre|tire|gomma|pneu|reifen|rubber', re.I)
_NOT_TYRE = re.compile(r'rim|blur|brake|disc|disk|calip|hub|nut|bolt|valve|spoke|lug', re.I)
_PAINT_WORD = re.compile(r'paint|livery', re.I)
_BODY_WORD = re.compile(r'body|skin|ext_?main|exterior|shell|carroz', re.I)
_NOT_PAINT = re.compile(r'glass|window|light|lamp|lens|tyre|tire|rim|brake|disc|chrome|mirror|interior|(^|_)int_|cockpit|'
                        r'seat|dash|carbon|decal|logo|number|badge|plate|grill|black|rubber|exhaust|engine|shadow|wheel',
                        re.I)
_BROKEN_GLASS = re.compile(r'damage.?glass|glass.?damage|broken.?glass', re.I)
_BLUR = re.compile(r'blur', re.I)


_JSON_STRING_OR_COMMENT = re.compile(r'"(?:[^"\\]|\\.)*"|//[^\r\n]*')


def _decode_mod_text(raw):
    """Decode mod text bytes: UTF-16 by BOM, UTF-8 (with or without BOM), else Windows-1252"""
    if raw[:2] in (b'\xff\xfe', b'\xfe\xff'):
        return raw.decode('utf-16', errors='replace')
    try:
        return raw.decode('utf-8-sig')
    except UnicodeDecodeError:
        return raw.decode('cp1252', errors='replace')


def _strip_json_comments(text):
    """Strip // line comments outside double-quoted JSON strings (preserving URLs like https://...)"""
    return _JSON_STRING_OR_COMMENT.sub(lambda m: m.group(0) if m.group(0).startswith('"') else '', text)


def read_loose_json(path):
    """A JSON file as mods write them: a byte-order mark, UTF-16/CP1252 encoding, // comments, raw line breaks in
    strings and trailing commas are let pass ({} when it still can't be read)"""
    if not os.path.isfile(path):
        return {}
    with open(path, 'rb') as fh:
        text = _decode_mod_text(fh.read()).removeprefix('\ufeff')
    no_comments = _strip_json_comments(text)
    for attempt in (text, no_comments, re.sub(r',\s*([}\]])', r'\1', no_comments)):
        try:
            out = json.loads(attempt, strict=False)
            return out if isinstance(out, dict) else {}
        except ValueError:
            continue
    return {}


def car_model_path(car_dir, name):
    """A model the car's data names (lods.ini's FILE), as a path inside the car folder with '/' between its folders, or
    None: not a .kn5, an absolute path, a drive, a '..' step, a link that leads out of the folder, or no such file
    (scripts/cars/ac-car-info.ts `carModelPath` reads it the same way)"""
    raw = name.strip()
    parts = raw.replace('\\', '/').split('/')
    if not raw.lower().endswith('.kn5') or parts[0] == '' or re.match(r'^[A-Za-z]:', parts[0]) or '..' in parts:
        return None
    parts = [p for p in parts if p not in ('', '.')]
    root = os.path.realpath(car_dir)
    full = os.path.join(root, *parts)
    if not parts or not os.path.isfile(full) or not os.path.realpath(full).startswith(root + os.sep):
        return None
    return '/'.join(parts)


def lod0_elsewhere(car_dir, name):
    """Where lods.ini's LOD_0 leads when it is no model inside the car folder (`car_model_path`): a neighbouring car's
    folder ("../vsfr-formularenault35_2014_mdf/vsfr-formularenault35_2014.kn5": a car's variants sharing one model), as
    (that folder, the path from the car folder with '/' between its folders, whether the file is there); else why it
    isn't the model, as a sentence. Only the car's own folder and those beside it are read: never a path out of the
    folder holding the cars (an absolute one, a drive, '..' past it, a link out of it). As
    scripts/mods/importers/ac-car.ts `lod0Elsewhere` reads it"""
    raw = name.strip()
    parts = raw.replace('\\', '/').split('/')
    outside = f"lods.ini names {raw} for its model, outside the folder that holds the cars, where nothing is read"
    if not raw.lower().endswith('.kn5'):
        return f"lods.ini names {raw} for its model, which isn't a model (.kn5)"
    if parts[0] == '' or re.match(r'^[A-Za-z]:', parts[0]):
        return outside
    rel = [p for p in parts if p not in ('', '.')]
    root = os.path.realpath(car_dir)
    cars = os.path.dirname(root)
    full = os.path.normpath(os.path.join(root, *rel))
    into = os.path.relpath(full, cars).split(os.sep)
    if into[0] == '..' or len(into) < 2 or not into[0]:
        return outside
    if into[0] == os.path.basename(root):
        # In the car's own folder: a link out of it, or not there
        return outside if os.path.exists(full) else f"lods.ini names {raw} for its model, and the folder doesn't have it"
    if not os.path.isfile(full):
        return into[0], '/'.join(rel), False
    if not os.path.realpath(full).startswith(cars + os.sep):
        return outside
    return into[0], '/'.join(rel), True


def find_kn5(car_dir, data=None):
    """The car's main model: <folder name>.kn5, else the file lods.ini names for LOD_0 when it is a model inside the
    folder (`car_model_path`) or a neighbouring car's (`lod0_elsewhere`), else the largest kn5 in the folder that is
    neither its collider nor a lower LOD (nor a link out of the folder), with a warning when LOD_0 names a model that
    isn't there (an incomplete install) or isn't read. Its lines go to stderr, so --detect's output stays JSON"""
    folder = os.path.basename(os.path.normpath(car_dir))
    if os.path.isfile(os.path.join(car_dir, f'{folder}.kn5')):
        return f'{folder}.kn5'
    data = read_car_data(car_dir) if data is None else data
    lods = next((v for k, v in data.items() if k.lower() == 'lods.ini'), None)
    named = None
    if lods:
        cp = ini(lods)
        sec = next((s for s in cp.sections() if s.upper() == 'LOD_0'), None)
        named = cp[sec].get('FILE', '').strip() if sec else None
        name = car_model_path(car_dir, named) if named else None
        if name:
            return name
    there = lod0_elsewhere(car_dir, named) if named else None
    if isinstance(there, tuple) and there[2]:
        print(f"  its model is in the neighbouring car {there[0]}'s folder, as lods.ini names it ({there[1]})",
              file=sys.stderr)
        return there[1]
    why = (f"its model is kept in the neighbouring car {there[0]}'s folder (lods.ini names {named}), and that isn't "
           "installed" if isinstance(there, tuple) else there)
    lower = re.compile(r'(^collider|_lod_?[b-z]|_[b-z])\.kn5$', re.I)
    found = [f for f in os.listdir(car_dir) if f.lower().endswith('.kn5') and not lower.search(f) and car_model_path(car_dir, f)]
    if not found:
        if isinstance(there, tuple):
            raise SystemExit(f'{why}: install {there[0]} beside it, then convert this car again')
        if why:
            raise SystemExit(f'{why}, nor any other model: the mod looks incomplete, so install it again with its .kn5 '
                             'files')
        raise SystemExit(f'{car_dir}: no .kn5 model in the folder')
    best = max(found, key=lambda f: os.path.getsize(os.path.join(car_dir, f)))
    if why:
        print(f'warning: {why}, so the body is made from {best}, the largest model in the folder', file=sys.stderr)
    return best


def skin_folders(car_dir):
    sdir = os.path.join(car_dir, 'skins')
    return sorted(d for d in os.listdir(sdir) if os.path.isdir(os.path.join(sdir, d))) if os.path.isdir(sdir) else []


def skin_override_counts(car_dir, textures):
    """{kn5 texture name (lower case): how many skins replace it}"""
    lower = {t.lower() for t in textures}
    counts = {}
    for skin in skin_folders(car_dir):
        for f in os.listdir(os.path.join(car_dir, 'skins', skin)):
            if f.lower() in lower:
                counts[f.lower()] = counts.get(f.lower(), 0) + 1
    return counts


def visible_meshes(nodes):
    """Indices of the nodes with a mesh AC draws"""
    return [i for i, n in enumerate(nodes)
            if n['mesh'] is not None and n['active'] and n['mesh']['visible'] and n['mesh']['renderable']]


def wheel_corner(nodes, i):
    """The corner of the nearest WHEEL_xx above node `i` (as `classify` reads it), or None"""
    for a in ancestors(nodes, i):
        if a.startswith('WHEEL_') and a[6:] in CORNERS:
            return a[6:]
    return None


def _mesh_part(mesh, tris):
    """`mesh` drawing only the triangles `tris` (rows of its index triples), with only the vertices they use"""
    used, idx = np.unique(tris.reshape(-1), return_inverse=True)
    n = len(mesh['pos'])
    out = {k: (v[used] if isinstance(v, np.ndarray) and k != 'idx' and len(v) == n else v) for k, v in mesh.items()}
    out['idx'] = idx.reshape(-1).astype(mesh['idx'].dtype)
    return out


def split_tyre_ring(nodes, i, centre, outer):
    """A tyre modelled in one mesh with its rim (node `i`; the Dodge Challenger Demon's wheels, one mesh in one material
    each), parted from it: the mesh's connected pieces (vertices at one place joined) that are rings at the wheel's
    outer edge (reaching within 3 % of `outer` about `centre`, their hole at least 40 % of their radius) moved to a node
    of their own beside it, `ring_of` naming the mesh. Returns that node's index in a list, or [] when the mesh has no
    such piece, or nothing else"""
    n = nodes[i]
    me = n['mesh']
    tris = me['idx'].reshape(-1, 3)
    pos = world_mesh(n)[0]
    _, weld = np.unique(np.round(pos, 5), axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    parent = list(range(int(weld.max()) + 1))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b, c in weld[tris].tolist():
        ra = find(a)
        for v in (b, c):
            rv = find(v)
            if rv != ra:
                parent[rv] = ra
    _, piece = np.unique(np.array([find(w) for w in weld.tolist()]), return_inverse=True)
    piece = piece.reshape(-1)
    r = np.hypot(pos[:, 1] - centre[1], pos[:, 2] - centre[2])
    rmax = np.full(piece.max() + 1, -np.inf)
    rmin = np.full(piece.max() + 1, np.inf)
    np.maximum.at(rmax, piece, r)
    np.minimum.at(rmin, piece, r)
    ring = ((rmax >= 0.97 * outer) & (rmin >= 0.4 * rmax))[piece]
    in_ring = ring[tris].all(1)
    if not in_ring.any() or in_ring.all():
        return []
    nodes.append({**n, 'name': f"{n['name']}_ring", 'mesh': _mesh_part(me, tris[in_ring]), 'ring_of': n['name']})
    n['mesh'] = _mesh_part(me, tris[~in_ring])
    return [len(nodes) - 1]


def detect_tyres(nodes, materials):
    """The tyre meshes under each WHEEL_xx: {'nodes': their indices, 'materials': their kn5 materials (the first names
    the merged tyre: AC's tyre shader first, then the most vertices), 'how': {corner: how it was found}, 'shared': the
    materials a tyre shares with its rim}. A tyre is drawn by AC's tyre shader or named as one (its material, else its
    node), and reaches the wheel's outer edge; failing those, it is the outermost ring round the hub: the meshes
    reaching within 3 % of the wheel's largest radius, about the spin axis (X), whose own hole is at least 40 % of their
    radius; failing that too, such a ring inside a mesh that is tyre and rim in one, parted from it (`split_tyre_ring`,
    which adds its node to `nodes`); and last, a tyre closed behind its rim: the one mesh at the outer edge, every
    other well inside it"""
    found, how, shared = [], {}, set()

    def with_rim(tyre, meshes):
        # A tyre parted from its rim's mesh: the materials it still shares with the rim
        if any('ring_of' in nodes[i] for i in tyre):
            mats = {nodes[i]['mesh']['mat'] for i in tyre}
            shared.update(materials[nodes[i]['mesh']['mat']]['name'] for i in meshes
                          if i not in tyre and nodes[i]['mesh']['mat'] in mats)

    for c in CORNERS:
        meshes = [i for i in visible_meshes(nodes) if wheel_corner(nodes, i) == c
                  and not any(a.startswith('RIM_BLUR_') for a in ancestors(nodes, i))
                  and not nodes[i]['name'].startswith('RIM_BLUR_')
                  and not _BLUR.search(materials[nodes[i]['mesh']['mat']]['name'])]
        if not meshes:
            # Four empty WHEEL_ nodes, the wheels drawn in the body: the game drives it all the same, with wheels that
            # never turn (meme_the_damn_train's bogies)
            named = {n['name'] for n in nodes if n['kind'] == 1}
            if all(f'WHEEL_{k}' in named for k in CORNERS) and not any(wheel_corner(nodes, i) for i in visible_meshes(nodes)):
                raise SystemExit('nothing is drawn under any of its WHEEL_ nodes: its wheels are modelled into the body, '
                                 'where they never turn, and the converter needs a wheel of its own at each corner')
            raise SystemExit(f'nothing drawn under WHEEL_{c}: not an Assetto Corsa car model laid out for the game')
        pts = {i: world_mesh(nodes[i])[0] for i in meshes}
        allp = np.vstack(list(pts.values()))
        centre = 0.5 * (allp.min(0) + allp.max(0))
        radii = {}
        for i, p in pts.items():
            r = np.hypot(p[:, 1] - centre[1], p[:, 2] - centre[2])
            radii[i] = (float(r.min()), float(r.max()))
        outer = max(r[1] for r in radii.values())

        def named(i):
            m = materials[nodes[i]['mesh']['mat']]
            if m['shader'] == 'ksTyres':
                return 'tyre shader'
            if _TYRE_WORD.search(m['name']) and not _NOT_TYRE.search(m['name']):
                return 'material name'
            if _TYRE_WORD.search(nodes[i]['name']) and not _NOT_TYRE.search(nodes[i]['name']):
                return 'node name'
            return None

        by_name = [i for i in meshes if named(i) and radii[i][1] >= 0.9 * outer]
        if by_name:
            found += by_name
            how[c] = named(by_name[0])
            with_rim(by_name, meshes)
            continue
        ring = [i for i in meshes if radii[i][1] >= 0.97 * outer and radii[i][0] >= 0.4 * radii[i][1]]
        if not ring:
            ring = [j for i in meshes if radii[i][1] >= 0.97 * outer for j in split_tyre_ring(nodes, i, centre, outer)]
        closed = False
        if not ring:
            # A tyre modelled closed behind the rim (a disc across its inner side: traffic_mnba_bus_1): the one mesh at
            # the wheel's outer edge, when every other mesh lies well inside it (the rim)
            edge = [i for i in meshes if radii[i][1] >= 0.97 * outer]
            if len(edge) == 1 and len(meshes) > 1 and all(radii[i][1] <= 0.85 * outer for i in meshes if i != edge[0]):
                ring, closed = edge, True
        if not ring:
            raise SystemExit(f'no tyre under WHEEL_{c}: no mesh is named as a tyre, and none is a ring at the wheel\'s '
                             f'outer edge, nor has one inside it')
        found += ring
        how[c] = ('outermost mesh, closed behind the rim' if closed else
                  'outermost ring of a mesh with the rim' if any('ring_of' in nodes[i] for i in ring) else 'outermost ring')
        with_rim(ring, meshes)
    verts = {}
    for i in found:
        name = materials[nodes[i]['mesh']['mat']]['name']
        verts[name] = verts.get(name, 0) + len(nodes[i]['mesh']['pos'])
    by_mat = {m['name']: m for m in materials}
    order = sorted(verts, key=lambda n: (by_mat[n]['shader'] != 'ksTyres', -verts[n], n))
    return {'nodes': set(found), 'materials': tuple(order), 'how': how, 'shared': shared}


def detect_paint(nodes, materials, overrides, n_skins):
    """The body's paint material and every candidate's score: the share of the body it covers (against the largest),
    the share of the skins that repaint one of its maps, a paint's name, and a part's name against it"""
    by_name = {m['name']: m for m in materials}
    area = {}
    for i in visible_meshes(nodes):
        if wheel_corner(nodes, i) or any(a.startswith('STEER_HR') for a in ancestors(nodes, i)):
            continue
        m = materials[nodes[i]['mesh']['mat']]
        if m['blend'] == 1 or m['shader'] == 'ksTyres':
            continue
        pos, _, _, tris = world_mesh(nodes[i])
        if not len(tris):
            continue
        e1, e2 = pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]]
        area[m['name']] = area.get(m['name'], 0.0) + float(0.5 * np.linalg.norm(np.cross(e1, e2), axis=1).sum())
    if not area:
        return None, {}
    top = max(area.values()) or 1.0
    scores = {}
    for name, a in area.items():
        maps = [by_name[name]['maps'].get(s) for s in ('txDiffuse', 'txDetail')]
        repainted = max((overrides.get(t.lower(), 0) for t in maps if t), default=0) / max(1, n_skins)
        s = 3.0 * a / top + 3.0 * repainted
        if _PAINT_WORD.search(name):
            s += 3.0
        elif _BODY_WORD.search(name):
            s += 1.0
        if _NOT_PAINT.search(name) and not _PAINT_WORD.search(name):
            s -= 2.0
        if 'MultiMap' in by_name[name]['shader']:
            s += 0.5
        scores[name] = round(s, 3)
    return max(scores, key=lambda n: (scores[n], area[n])), scores


_OUTER_GLASS = re.compile(r'ext|out|wind|front|screen|_ex($|_)', re.I)
_INNER_GLASS = re.compile(r'(^|[_\s])int|interior|inner|inside|_in($|_)|gauge|dash|instrument|lcd|display|visor|helmet',
                          re.I)


def _ray_hits(origin, dirs, pos, tris):
    """Which of the rays from `origin` along `dirs` (n x 3) cross any of the triangles, 30 cm to 3 m out"""
    v0, v1, v2 = pos[tris[:, 0]], pos[tris[:, 1]], pos[tris[:, 2]]
    e1, e2 = v1 - v0, v2 - v0
    hits = np.zeros(len(dirs), bool)
    for k, d in enumerate(dirs):
        pv = np.cross(d, e2)
        det = (e1 * pv).sum(1)
        ok = np.abs(det) > 1e-9
        inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
        tv = origin - v0
        u = (tv * pv).sum(1) * inv
        qv = np.cross(tv, e1)
        v = (qv @ d) * inv
        t = (e2 * qv).sum(1) * inv
        hits[k] = bool((ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 0.3) & (t < 3.0)).any())
    return hits


def detect_windscreen(nodes, materials, eyes):
    """The glass in front of the driver's eyes (the dash camera is fitted to it), or None: of the glass materials (by
    name, or AC's windscreen shader), the one the most sight lines from the eyes pass through (40 deg either side,
    8 deg down to 12 up), an outer layer's name counting for more and an inner layer's or a gauge's for less"""
    dirs = np.array([[math.sin(math.radians(y)) * math.cos(math.radians(p)), math.sin(math.radians(p)),
                      math.cos(math.radians(y)) * math.cos(math.radians(p))]
                     for y in range(-40, 41, 5) for p in range(-8, 13, 4)])
    meshes = {}
    for i in visible_meshes(nodes):
        if wheel_corner(nodes, i):
            continue
        m = materials[nodes[i]['mesh']['mat']]
        if _BROKEN_GLASS.search(m['name']) or not (m['shader'] == 'ksWindscreen' or _GLASSISH.search(m['name'])):
            continue
        pos, _, _, tris = world_mesh(nodes[i])
        if len(tris):
            meshes.setdefault(m['name'], []).append((pos, tris))
    score = {}
    for name, parts in meshes.items():
        hit = np.zeros(len(dirs), bool)
        for pos, tris in parts:
            hit |= _ray_hits(np.asarray(eyes, float), dirs, pos, tris)
        weight = (1.5 if _OUTER_GLASS.search(name) else 1.0) * (0.25 if _INNER_GLASS.search(name) else 1.0)
        score[name] = weight * int(hit.sum())
    best = max(score, key=lambda n: (score[n], n), default=None)
    return best if best is not None and score[best] >= 2 else None


def ini_driver_eyes(data):
    """car.ini's [GRAPHICS] DRIVEREYES (the kn5's frame), whatever the file's case; None when it has none"""
    car_ini = next((v for k, v in data.items() if k.lower() == 'car.ini'), None)
    if car_ini:
        cp = ini(car_ini)
        if cp.has_section('GRAPHICS') and cp['GRAPHICS'].get('DRIVEREYES'):
            try:
                eyes = vec3(cp['GRAPHICS']['DRIVEREYES'])
            except ValueError:
                return None
            if len(eyes) == 3 and all(math.isfinite(v) for v in eyes):
                return np.array(eyes)
    return None


def driver_eyes(nodes, data):
    """car.ini's DRIVEREYES (the kn5's frame), else 27 cm over and 47 cm behind STEER_HR; None without either"""
    eyes = ini_driver_eyes(data)
    if eyes is not None:
        return eyes
    steer = next((n for n in nodes if n['name'] == 'STEER_HR' and n['kind'] == 1), None)
    return steer['world'][:3, 3] + [0, 0.27, -0.47] if steer is not None else None


# The glass of a mirror mirrors.ini names: reflective while the game's live mirror is off (an opponent, a far view)
MIRROR_GLASS = dict(name='mirror_face', color=(235, 235, 235), metal=1.0, rough=0.02)


def read_mirrors(data):
    """mirrors.ini's [MIRROR_n] sections, in order: [(section, NAME)], the NAME a kn5 node's; [] without the file"""
    text = next((v for k, v in data.items() if k.lower() == 'mirrors.ini'), None)
    if not text:
        return []
    cp = ini(text)
    found = []
    for s in cp.sections():
        m = re.fullmatch(r'MIRROR_(\d+)', s.strip(), re.I)
        name = cp[s].get('NAME', '').strip()
        if m and name:
            found.append((int(m.group(1)), f'MIRROR_{m.group(1)}', name))
    return [(section, name) for _, section, name in sorted(found)]


def mirror_meshes(nodes, mirrors):
    """{index of a mesh node: its mirrors.ini section}: the mesh named exactly as the section's NAME (the kn5 has a
    transform and a mesh of that name), else the meshes under a node of that name. Exact names only: a bare
    `hon_body_a` must not take in the rest of `hon_body_a.*`"""
    out = {}
    for section, name in mirrors:
        own = [i for i, n in enumerate(nodes) if n['mesh'] is not None and n['name'] == name]
        if not own:
            own = [i for i, n in enumerate(nodes) if n['mesh'] is not None and name in ancestors(nodes, i)]
        for i in own:
            out.setdefault(i, section)
    return out


def auto_preset(car_dir, loaded, data, kn5_name, title=None, overrides=None, n_skins=None):
    """A preset for a car with none (see above), with `detected`: what was found and how. `overrides` and `n_skins`
    (the skins' replaced textures) default to the car folder's skins"""
    textures, materials, nodes = loaded
    skins = skin_folders(car_dir) if car_dir else []
    if overrides is None:
        overrides = skin_override_counts(car_dir, textures)
    n_skins = len(skins) if n_skins is None else n_skins
    tyres = detect_tyres(nodes, materials)
    paint, paint_scores = detect_paint(nodes, materials, overrides, n_skins)
    eyes = driver_eyes(nodes, data)
    windscreen = detect_windscreen(nodes, materials, eyes) if eyes is not None else None
    names = {n['name'] for n in nodes}
    spinning = ('DISC_',) if all(f'DISC_{c}' in names for c in CORNERS) else ()
    # The wheel's shift lights (digital_instruments.ini) as nodes of their own, so the game can light each
    leds = tuple(sorted({led['node'] for led in (read_rev_leds(data, names) or {}).get('leds', [])}))
    skip_materials = {m['name'] for m in materials if _BROKEN_GLASS.search(m['name']) or _BLUR.search(m['name'])}
    by_lower = {t.lower(): t for t in textures}
    skin_textures = tuple(sorted(by_lower.get(t, t) for t in overrides))
    preset = dict(
        title=title or os.path.basename(os.path.normpath(car_dir or 'car')),
        kn5=kn5_name,
        auto=True,
        materials={},
        paint=(paint,) if paint else (),
        skip_materials=skip_materials,
        skip_node_prefixes=('RIM_BLUR_',),
        skip_nodes=AUTO_SKIP_NODES,
        default_skin=skins[0] if skins else None,
        steer_nodes=leds,
        # The same lights where they are on the body (a dash's), each a BODY node of its own
        led_nodes=leds,
        tyre_nodes=tyres['nodes'],
        tyre_materials=tyres['materials'],
        # Less a material the rim is drawn in too (a tyre in one mesh with it): its AC values' finish, as the rim's
        tyre_class=set(tyres['materials']) - tyres['shared'],
        tyre_prefix=None,
        spinning=spinning,
        windscreen=(windscreen,) if windscreen else (),
        skin_textures=skin_textures,
        generated=True,
    )
    preset['detected'] = {
        'tyres': tyres['how'],
        'tyreMaterials': list(tyres['materials']),
        'tyreNodes': sorted({nodes[i]['name'] for i in tyres['nodes']}),
        'paint': paint,
        'paintScores': dict(sorted(paint_scores.items(), key=lambda kv: -kv[1])[:5]),
        'windscreen': windscreen,
        'spinning': list(spinning),
        'skipMaterials': sorted(skip_materials),
        'skinTextures': list(skin_textures),
        'defaultSkin': preset['default_skin'],
        'skins': len(skins),
    }
    return preset


# A single-seater's T-cam: how far over the top of its airbox (the camera pod there), and the stretch behind the
# driver's eyes searched for it
TCAM_OVER_HOOP = 0.05
TCAM_HOOP_BEHIND = (0.1, 0.8)


def open_cockpit_hoop(solid, eyes, bin_m=0.02):
    """The top of an open cockpit's roll hoop / airbox (x, y, z): the highest of the body points within 15 cm of the
    centre line, between 10 and 80 cm behind the driver's eyes, or None. Heights are taken per 2 cm along the car and a
    height counts only where the next stretch reaches it too, so a thin spike (an aerial, a pitot) is not the hoop"""
    z0, z1 = eyes[2] - TCAM_HOOP_BEHIND[1], eyes[2] + TCAM_HOOP_BEHIND[0]
    pts = solid[(np.abs(solid[:, 0]) < 0.15) & (solid[:, 2] > z0) & (solid[:, 2] < z1)]
    if not len(pts):
        return None
    k = np.floor((pts[:, 2] - z0) / bin_m).astype(int)
    tops = np.full(k.max() + 1, -np.inf)
    np.maximum.at(tops, k, pts[:, 1])
    held = np.array([min(tops[i], max(tops[i - 1] if i > 0 else -np.inf, tops[i + 1] if i + 1 < len(tops) else -np.inf))
                     for i in range(len(tops))])
    i = int(np.argmax(held))
    if not np.isfinite(held[i]) or held[i] < eyes[1] + 0.15:
        return None
    sel = pts[(k >= i - 1) & (k <= i + 1)]
    top = sel[sel[:, 1] <= held[i] + 1e-6]
    return np.array([0.0, float(held[i]), float(top[top[:, 1].argmax(), 2])])


def synthetic_model(spec):
    """Materials and nodes (as `read_kn5` gives them) of a model described in JSON, for testing the detection without a
    car: nodes [{name, parent, t: [x, y, z] (a transform), or mat + shape: ring (r, r0, w) / disc (r, w) / box (size)}]"""
    materials = [{'name': m['name'], 'shader': m.get('shader', 'ksPerPixel'), 'blend': m.get('blend', 0),
                  'alpha_tested': False, 'props': m.get('props', {}), 'maps': m.get('maps', {})}
                 for m in spec['materials']]
    nodes = []
    seg = 24
    ang = np.linspace(0, 2 * np.pi, seg, endpoint=False)
    for n in spec['nodes']:
        parent = n.get('parent')
        world = (nodes[parent]['world'] if parent is not None else np.eye(4)).copy()
        mesh = None
        if 'mat' in n:
            shape, w = n.get('shape', 'box'), n.get('w', 0.25)
            if shape in ('ring', 'disc'):
                r, r0 = n['r'], (n.get('r0', 0.65 * n['r']) if shape == 'ring' else 0.0)
                pos = [[x, rr * math.sin(a), rr * math.cos(a)] for x in (-w / 2, w / 2) for rr in (r0, r) for a in ang]
                tris = []
                for k in range(seg):
                    q = (k + 1) % seg
                    for b0, b1 in ((seg, 3 * seg), (0, seg), (2 * seg, 3 * seg)):
                        tris += [(b0 + k, b0 + q, b1 + k), (b1 + k, b0 + q, b1 + q)]
            else:
                sx, sy, sz = n.get('size', (1, 1, 1))
                pos = [[x * sx / 2, y * sy / 2, z * sz / 2] for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
                tris = [(0, 1, 3), (0, 3, 2), (4, 6, 7), (4, 7, 5), (0, 4, 5), (0, 5, 1), (2, 3, 7), (2, 7, 6),
                        (0, 2, 6), (0, 6, 4), (1, 5, 7), (1, 7, 3)]
            pos = np.asarray(pos, np.float32) + np.asarray(n.get('at', (0, 0, 0)), np.float32)
            mesh = {'pos': pos, 'nrm': np.zeros_like(pos), 'uv': np.zeros((len(pos), 2), np.float32),
                    'idx': np.asarray(tris, np.uint16).reshape(-1), 'mat': n['mat'], 'visible': True,
                    'transparent': False, 'renderable': True}
        else:
            world[:3, 3] += n.get('t', (0, 0, 0))
        nodes.append({'name': n['name'], 'kind': 2 if mesh else 1, 'active': n.get('active', True), 'world': world,
                      'mesh': mesh, 'parent': parent})
    return materials, nodes


def port(car_dir, out_path, preset, skin, kn5_name, max_tex, small_tex, normal_tex, jpeg_quality, loaded=None,
         ext_state=None):
    MATERIALS = preset['materials']
    kn5_path = os.path.join(car_dir, kn5_name or preset.get('kn5') or f'{os.path.basename(os.path.normpath(car_dir))}.kn5')
    textures, materials, nodes = loaded if loaded is not None else read_kn5(kn5_path)
    data = read_car_data(car_dir)
    pose_nodes(car_dir, preset, nodes)
    part_of = add_extension_parts(car_dir, preset, textures, materials, nodes)
    # A livery's own body (`add_model_replacements`, by node index)
    part_of.update(preset.get('part_nodes', {}))
    part_variants = preset.get('part_variants', {})
    auto = bool(preset.get('auto'))
    if ext_state is None:
        ext_cfg = ac_ext_config.load_car_ext_config(car_dir, skin)
        if car_dir and ext_cfg.sections:
            ac_ext_config.apply_base_model_replacements(
                ext_cfg, car_dir, os.path.basename(kn5_path), textures, materials, nodes, read_kn5, EncryptedKn5
            )
            ac_ext_config.synthesize_extra_shapes(ext_cfg, car_dir, textures, materials, nodes, extension_texture)
        ext_tyres_info = apply_extension_tyres(car_dir, data, textures, materials, nodes, cfg=ext_cfg) if car_dir else {
            'compound': None, 'hidden': [], 'textures': {}, 'tyresFx': None, 'altCompoundIndices': set()
        }
        ext_material_fx = ac_ext_config.apply_shader_replacements(
            ext_cfg, car_dir, textures, materials, nodes, extension_texture
        ) if ext_cfg.sections else []
    else:
        ext_cfg = ext_state['cfg']
        ext_material_fx = ext_state['material_fx']
        ext_tyres_info = ext_state['tyres_info']
    by_name = {m['name']: m for m in materials}
    if auto and preset.get('generated'):
        # The metallic paint the mod's extension config gives its paints (`ext_car_paint`), read by `ac_finish`
        car_paint = ext_car_paint(car_dir) if car_dir else None
        for m in materials:
            if car_paint and 'car_paint' not in m and m['name'] in car_paint['materials']:
                m['car_paint'] = car_paint
    skin_tex = {}
    if auto:
        skin_tex = skin_overrides(car_dir, skin, textures)
        if preset.get('tyre_atlas'):
            skin_tex.update(tyre_atlas_textures(preset['tyre_atlas'], {**textures, **skin_tex}))
    elif skin:
        for f in preset['skin_files']:
            p = os.path.join(car_dir, 'skins', skin, f)
            if os.path.isfile(p):
                skin_tex[f] = open(p, 'rb').read()
    stats = TexStats({**textures, **skin_tex})
    specs = {}
    # The meshes mirrors.ini names (`mirror_meshes`): MIRROR_n nodes of their own in a material of their own
    mirror_at = mirror_meshes(nodes, read_mirrors(data))
    mirror_section = {}  # id(part) -> its mirrors.ini section (or '<section>_<part>' for a livery's own body's)
    mirror_part = {}  # '<section>_<part>' -> the part whose mirror it is

    def spec_of(key):
        """The material spec of kn5 material `key` ('material@node' for a node's own entry)"""
        if key not in specs:
            base = key.split('@')[0]
            if base in blur_materials:
                # A blurred rim's layer: its own texture as a plain dielectric, blended (with its alpha, double-sided)
                # where the mod blends it (the blurred spokes) and opaque where it doesn't (the base and lip under them)
                src = by_name[base]
                blend = src['blend'] == 1
                specs[key] = (dict(name=f'rimblur_{base}', tex=src['maps'].get('txDiffuse'), rough=0.45, metal=0.0,
                                   mode='BLEND' if blend else 'OPAQUE', double=blend), None)
            elif '@' in key and key.split('@', 1)[1] in mirror_section.values():
                # A mirror's glass ('material@MIRROR_n'): its own material, shared with nothing else
                specs[key] = (MIRROR_GLASS, None)
            elif key in MATERIALS:
                specs[key] = (MATERIALS[key], None)
            elif auto:
                specs[key] = auto_spec(by_name[base], stats, preset, by_name)
            else:
                # Unknown material: its diffuse texture as a plain dielectric
                src = by_name[base]
                specs[key] = (dict(name=key, tex=src['maps'].get('txDiffuse'), rough=0.5,
                                   mode='BLEND' if src['blend'] == 1 else 'OPAQUE'), None)
        return specs[key][0]

    # The textures a livery replaces (`auto` presets): a colour map made from one of them goes at the paint's size cap
    # and becomes a livery file of its own
    skin_names = {n.lower() for n in preset.get('skin_textures', ())}

    def skinnable(tex):
        if not tex or not skin_names:
            return False
        if tex == TYRE_ATLAS:
            return any(b['diffuse'].lower() in skin_names for b in preset['tyre_atlas']['bands'])
        if tex.startswith(('bake:', 'bakemean:')):
            maps = by_name[tex.split(':', 1)[1]]['maps']
            return any((maps.get(s) or '').lower() in skin_names for s in ('txDiffuse', 'txDetail'))
        return tex.lower() in skin_names

    # Visible meshes, by part
    parts = []  # (kind, corner, kn5 material, pos, nrm, uv, tris, kn5 node name, livery part)
    rim_swap = {}  # corner -> kn5 materials of the rim parts under its RIM_xx node
    part_kn5_idx = {}  # id(part) -> index in `nodes`
    alt_compound_indices = set(ext_tyres_info.get('altCompoundIndices') or ())
    alt_compound_parts = []  # alternate tyre compound meshes kept as switchable child nodes under WHEEL_xx
    dropped = {}
    for i, n in enumerate(nodes):
        me = n['mesh']
        if me is None:
            continue
        mat = materials[me['mat']]['name']
        kind, corner = classify(nodes, i, preset, mat)
        if i in alt_compound_indices and n['active'] and me['renderable'] and mat not in preset['skip_materials']:
            alt_corner = corner or wheel_corner(nodes, i)
            if alt_corner in CORNERS:
                alt_compound_parts.append(['alt_tyre', alt_corner, mat, *world_mesh(n), n['name'], None])
                continue
        # (a blurred rim is inactive in the kn5, hidden until the car is at speed, and its materials may be on the
        # preset's skip list from before they were kept)
        if kind == 'blur':
            if not me['renderable']:
                kind = 'skip'
        elif not (n['active'] and me['visible'] and me['renderable']) or mat in preset['skip_materials']:
            kind = 'skip'
        if kind == 'skip':
            dropped[mat] = dropped.get(mat, 0) + 1
            continue
        part = part_of.get(i) if kind == 'body' else None
        mesh = world_mesh(n)
        cells = preset.get('simplify_nodes')
        if cells:
            cell = next((cells[a] for a in (n['name'], *ancestors(nodes, i)) if a in cells), None)
            if cell:
                mesh = cluster_mesh(*mesh, cell)
                if not len(mesh[3]):
                    continue
        entry_part = [kind, corner, mat, *mesh, n['name'], part]
        parts.append(entry_part)
        part_kn5_idx[id(entry_part)] = i
        if kind == 'rim' and f'RIM_{corner}' in [n['name'], *ancestors(nodes, i)]:
            # The mod swaps this rim (its RIM_xx node) for the blurred one at speed; the wheel's other parts stay
            rim_swap.setdefault(corner, set()).add(mat)
        if kind == 'body' and i in mirror_at:
            # A livery's own body's mirror (`add_model_replacements`: the mesh of the NAME mirrors.ini gives, in that
            # body): a MIRROR node of its own, shown for that body's liveries
            mirror_section[id(entry_part)] = mirror_at[i] if part is None else f'{mirror_at[i]}_{part}'
            if part is not None:
                mirror_part[f'{mirror_at[i]}_{part}'] = part

    # Materials only the blurred rims use become blended blur materials; one the solid parts use too keeps its own
    blur_materials = {p[2] for p in parts if p[0] == 'blur'} - {p[2] for p in parts if p[0] != 'blur'}
    if any(p[0] == 'blur' for p in parts):
        print(f"  blurred rims kept: {sorted({p[2] for p in parts if p[0] == 'blur'})} on "
              f"{sorted({p[1] for p in parts if p[0] == 'blur'})} (blended: {sorted(blur_materials)})")

    # Shift: lowest tyre point to y = 0, X centred on the four tyres
    tyres = [p for p in parts if p[0] == 'tyre']
    assert sorted({p[1] for p in tyres}) == sorted(CORNERS), 'expected one tyre under each WHEEL_xx'
    centres0 = {c: np.mean([0.5 * (p[3].min(0) + p[3].max(0)) for p in tyres if p[1] == c], 0) for c in CORNERS}
    shift = np.array([-np.mean([centres0[c][0] for c in CORNERS]), -min(p[3][:, 1].min() for p in tyres), 0.0])
    for p in parts:
        p[3] = p[3] + shift
    for p in alt_compound_parts:
        p[3] = p[3] + shift

    # Wheel centres: tyre bounding-box centres, mirrored exactly per axle
    wheel_centres, tyre_radius, tyre_half_width = {}, {}, {}
    measured = {}
    for c in CORNERS:
        t_pos = np.vstack([p[3] for p in tyres if p[1] == c])
        centre = 0.5 * (t_pos.min(0) + t_pos.max(0))
        measured[c] = centre
        tyre_radius[c] = float(np.hypot(t_pos[:, 1] - centre[1], t_pos[:, 2] - centre[2]).max())
        tyre_half_width[c] = float(0.5 * (t_pos[:, 0].max() - t_pos[:, 0].min()))
    for axle in ('F', 'R'):
        lc, rc = measured['L' + axle], measured['R' + axle]
        x = 0.5 * (lc[0] - rc[0])
        y, z = 0.5 * (lc[1] + rc[1]), 0.5 * (lc[2] + rc[2])
        wheel_centres['WHEEL_L' + axle] = [round(float(x), 5), round(float(y), 5), round(float(z), 5)]
        wheel_centres['WHEEL_R' + axle] = [round(float(-x), 5), round(float(y), 5), round(float(z), 5)]
        r = 0.5 * (tyre_radius['L' + axle] + tyre_radius['R' + axle])
        hw = 0.5 * (tyre_half_width['L' + axle] + tyre_half_width['R' + axle])
        for side in 'LR':
            tyre_radius[side + axle] = round(float(r), 5)
            tyre_half_width[side + axle] = round(float(hw), 5)

    # Steering wheel frame: AC's STEER_HR (local Z down the column into the dash, as the rig turns it)
    steer_node = next((n for n in nodes if n['name'] == 'STEER_HR' and n['kind'] == 1), None)
    if steer_node is not None:
        pivot = steer_node['world'][:3, 3] + shift
        column = steer_node['world'][:3, 2] / np.linalg.norm(steer_node['world'][:3, 2])
        if column[2] < 0:
            column = -column
    else:
        # A model without STEER_HR (an automatic preset's car): a column 20 deg down into the dash, where the driver's
        # eyes put the wheel (the cameras' rule below, the other way round)
        eyes0 = driver_eyes(nodes, data)
        if eyes0 is None:
            raise SystemExit('the model has no STEER_HR and car.ini no DRIVEREYES: nothing places the cockpit')
        pivot = eyes0 + shift + [0, -0.27, 0.47]
        column = np.array([0.0, -math.sin(math.radians(20)), math.cos(math.radians(20))])
    M_steer = make_steer_frame(pivot, column)
    to_steer = np.linalg.inv(M_steer)

    # Extension FX manifest & `.ksanim` clip plan (wipers, active wings, extra animations):
    # only built for automatic ports (or presets that explicitly opt in) so hand-authored presets keep their own rigs.
    if auto or preset.get('ext_fx'):
        ext_fx, ext_clip_paths = ac_ext_config.build_ext_fx(
            ext_cfg, data, nodes, materials, shift, to_steer=to_steer, car_dir=car_dir,
            material_fx=ext_material_fx, tyres_fx=ext_tyres_info.get('tyresFx'),
        )
        ext_anim_plan = ac_ext_config.plan_ksanim_clips(ext_clip_paths, nodes)
        if ext_fx is not None and ext_anim_plan.get('animatedNodes'):
            # By name, as the manifest's other node lists (the plan holds the kn5's node indices)
            ext_fx['animatedNodes'] = sorted({nodes[i]['name'] for i in ext_anim_plan['animatedNodes']})
    else:
        ext_fx, ext_clip_paths = None, {}
        ext_anim_plan = {'clips': {}, 'roots': [], 'animatedNodes': set(), 'animatedMeshes': set()}
    ext_anim_meshes = ext_anim_plan['animatedMeshes']
    ext_preserved_nodes = ac_ext_config.preserved_node_names(ext_fx)
    ext_preserved_mats = ac_ext_config.preserved_material_names(ext_fx)
    # A screen the game draws on keeps its own material and UVs: on the palette its flat colour is one texel, and the
    # page drawn over it shows as one colour
    for d in (ext_fx or {}).get('displays', ()):
        drawn = set(d.get('nodes', ()))
        ext_preserved_mats |= {materials[n['mesh']['mat']]['name'] for n in nodes
                               if n['name'] in drawn and n['mesh'] is not None}
    ext_pivot_nodes = set()
    if ext_fx:
        for a in ext_fx.get('animations', ()):
            if a.get('procedural') and a['procedural'].get('node'):
                ext_pivot_nodes.add(a['procedural']['node'])
        for nd_cfg in (ext_fx.get('instruments') or {}).get('needles', ()):
            if nd_cfg.get('node'):
                ext_pivot_nodes.add(nd_cfg['node'])
    static_parts = [p for p in parts if part_kn5_idx.get(id(p)) not in ext_anim_meshes]
    steer_parts = [p for p in static_parts if p[0] == 'steer']
    steer_tilt_err = 0.0
    if steer_parts:
        rim_pts = np.vstack([p[3] for p in steer_parts])
        normal_axis = np.linalg.svd(rim_pts - rim_pts.mean(0), full_matrices=False)[2][2]
        steer_tilt_err = math.degrees(math.acos(min(1.0, abs(float(normal_axis @ column)))))

    writer = GlbWriter(use_quantization=False)
    writer.j['asset']['generator'] = 'scripts/cars/port_ac_car.py'
    # A mirror's kn5 material is drawn only as the mirror's own (`spec_of`)
    used = {p[2] for p in parts if id(p) not in mirror_section} | {p[2] for p in alt_compound_parts}
    alpha_keys = {s['tex'] for s in MATERIALS.values() if s.get('mode', 'OPAQUE') != 'OPAQUE' and s.get('tex')}
    alpha_keys |= {spec_of(k)['tex'] for k in used if spec_of(k).get('tex') and spec_of(k).get('mode', 'OPAQUE') != 'OPAQUE'}
    pool = TexturePool(writer, textures, skin_tex, materials, max_tex, small_tex, normal_tex, jpeg_quality, alpha_keys)

    # Materials: one glTF material per kn5 material in use; an `auto` preset's kn5 materials that come out the same
    # share one (named by its class and a number, its kn5 names in its extras)
    mat_index = {}
    uv_remap = {}
    shared = {}
    skin_files = {}  # glTF material name -> livery file (`auto` presets)
    # Palette materials (`auto_spec`'s flat colours): (class, metal, roughness) -> material; each colour's cell
    palettes = {}
    palette_cells = {}  # (class, metal, roughness) -> [colour, ...]
    palette_uv = {}  # kn5 material -> (palette key, cell index)

    def palette_cell(pkey, rgb):
        cells = palette_cells.setdefault(pkey, [])
        if rgb not in cells:
            cells.append(rgb)
        return pkey, cells.index(rgb)

    def material_for(kn5_name):
        if kn5_name in mat_index:
            return mat_index[kn5_name]
        # 'material@node': a node with a material entry of its own (the kn5 material's maps)
        src = by_name[kn5_name.split('@')[0]]
        spec = spec_of(kn5_name)
        cls = specs[kn5_name][1]
        mode = spec.get('mode', 'OPAQUE')
        # Whether its finish comes from its AC values (`apply_ac_finish`)
        acf = auto and bool(preset.get('generated') or preset.get('ac_finish')) and not spec.get('palette')
        pbr = {'metallicFactor': float(spec.get('metal', 0.0)), 'roughnessFactor': float(spec.get('rough', 0.5))}
        colour = [1.0, 1.0, 1.0]
        alpha = float(spec.get('alpha', 1.0))
        tex = src['maps']['txDetail'] if spec.get('detail') else spec.get('tex')
        if tex and tex.startswith('mean:'):
            colour = srgb_to_linear(pool.mean_colour(tex[5:])).tolist()
            tex = None
        elif spec.get('color') is not None:
            colour = srgb_to_linear(spec['color']).tolist()
        scale = float(spec.get('scale', 1.0))
        if (acf and cls in FINISH_CLASSES and cls != 'paint' and spec.get('dim') is not None and not spec.get('metal')
                and not skinnable(src['maps'].get('txDetail') if spec.get('detail') else spec.get('tex'))):
            # A part finished from its AC values: AC lights in gamma space, so its dimming of the gamma-space colour is
            # the ratio's 2.2th power on the linear one (a wheel at ksDiffuse 0.2 is a dark grey, not a light one). The
            # rest keep the plain ratio they were matched with: a livery's parts (as its paint), metals (whose colour
            # is their reflection, which ksDiffuse does not dim), tyres, glass, lights, screens and the driver
            scale = round(spec['dim'] ** 2.2, 2)
        colour = [c * scale for c in colour]
        if tex:
            if tex.startswith('crop:'):
                # A small region of a large atlas, cut out with its alpha (the rear window's defrost lines)
                uvs = np.vstack([p[5] for p in parts if p[2] == kn5_name])
                tile, (u0, v0, u1, v1) = uv_region(uvs)
                im = decode(textures[tex[5:]])
                W, H = im.size
                box = (max(0, int(u0 * W) - 2), max(0, int(v0 * H) - 2), min(W, int(math.ceil(u1 * W)) + 2),
                       min(H, int(math.ceil(v1 * H)) + 2))
                crop = im.crop(box)
                uv_remap[kn5_name] = (tile, box, (W, H))
                ti = pool.image(f'{tex[5:]}#{kn5_name}', crop, alpha=True)
            else:
                # A merged tyre texture holds a band per texture: the paint's cap keeps each band at the others' size
                big = tex.startswith(('bake:body', 'bakemean:', 'merged:')) or skinnable(tex)
                ti = pool.colour(tex, alpha=(mode != 'OPAQUE'), cap=max_tex if big else None)
            pbr['baseColorTexture'] = {'index': ti}
        pbr['baseColorFactor'] = [round(float(v), 4) if auto else float(v) for v in colour] + [alpha]
        gm = {'name': spec.get('name', kn5_name), 'pbrMetallicRoughness': pbr}
        if spec.get('normal'):
            gm['normalTexture'] = {'index': pool.normal(spec['normal'])}
        if spec.get('emissive') and 'baseColorTexture' in pbr:
            gm['emissiveTexture'] = {'index': pbr['baseColorTexture']['index']}
            gm['emissiveFactor'] = [float(spec['emissive'])] * 3
        if mode != 'OPAQUE':
            gm['alphaMode'] = mode
        if spec.get('double') or src.get('double_sided'):
            gm['doubleSided'] = True
        if acf:
            # The finish from the AC material's own values (`apply_ac_finish`)
            apply_ac_finish(gm, src, cls, spec, pool, writer)
        ext_keep_mat = kn5_name in ext_preserved_mats or kn5_name.split('@')[0] in ext_preserved_mats
        if spec.get('palette') and not ext_keep_mat:
            # One material per class and finish; its colour comes from the palette (UVs at the colour's cell)
            pkey = (cls, float(spec.get('metal', 0.0)), float(spec['rough']))
            linear = np.array(colour[:3])
            srgb = np.where(linear <= 0.0031308, linear * 12.92, 1.055 * np.power(np.maximum(linear, 0), 1 / 2.4) - 0.055)
            cell = palette_cell(pkey, tuple(int(round(float(c) * 255)) for c in np.clip(srgb, 0, 1)))
            palette_uv[kn5_name] = cell
            if pkey in palettes:
                mi = palettes[pkey]
                writer.j['materials'][mi]['extras']['kn5'].append(kn5_name)
                mat_index[kn5_name] = mi
                return mi
            gm = {'name': f'{cls}_{len(shared):03d}', 'pbrMetallicRoughness': {
                'baseColorFactor': [1.0, 1.0, 1.0, 1.0], 'metallicFactor': pbr['metallicFactor'],
                'roughnessFactor': pbr['roughnessFactor']}, 'extras': {'kn5': [kn5_name], 'palette': True}}
            shared[('palette', pkey)] = len(writer.j['materials'])
            palettes[pkey] = len(writer.j['materials'])
            writer.j['materials'].append(gm)
            mat_index[kn5_name] = palettes[pkey]
            return palettes[pkey]
        if cls is not None:
            key = json.dumps([cls, kn5_name if ext_keep_mat else '', {k: v for k, v in gm.items() if k != 'name'}],
                             sort_keys=True)
            if key in shared:
                mi = shared[key]
                writer.j['materials'][mi]['extras']['kn5'].append(kn5_name)
                mat_index[kn5_name] = mi
                return mi
            gm['name'] = f'{cls}_{len(shared):03d}'
            gm['extras'] = {**gm.get('extras', {}), 'kn5': [kn5_name]}
            if tex and skinnable(tex):
                stem = re.sub(r'[^A-Za-z0-9]+', '_', tex.split(':', 1)[-1].rsplit('.', 1)[0]).strip('_').lower()
                skin_files[gm['name']] = (f'{stem}.png' if mode != 'OPAQUE' else f'{stem}.jpg', tex)
            shared[key] = len(writer.j['materials'])
        writer.j['materials'].append(gm)
        mat_index[kn5_name] = len(writer.j['materials']) - 1
        return mat_index[kn5_name]

    def uv_of(uv, kn5_name):
        if kn5_name in palette_uv:
            # Every vertex at its colour's cell centre (the palette is written once all colours are known)
            pkey, i = palette_uv[kn5_name]
            n = len(palette_cells[pkey])
            cols = min(n, PALETTE_COLS)
            rows = (n + PALETTE_COLS - 1) // PALETTE_COLS
            u, v = (i % PALETTE_COLS + 0.5) / cols, (i // PALETTE_COLS + 0.5) / rows
            return np.tile(np.array([[u, v]], np.float32), (len(uv), 1))
        if spec_of(kn5_name).get('detail'):
            # The detail map tiles detailUVMultiplier times across the material's UVs (the sampler repeats)
            src = by_name[kn5_name.split('@')[0]]
            uv = uv * np.float32(src['props'].get('detailUVMultiplier', 1.0) or 1.0)
        if kn5_name in uv_remap:
            tile, box, (W, H) = uv_remap[kn5_name]
            uv = uv - tile.astype(np.float32)
            uv = np.c_[(uv[:, 0] * W - box[0]) / (box[2] - box[0]), (uv[:, 1] * H - box[1]) / (box[3] - box[1])]
        return uv.astype(np.float32)

    def prims(group, to_local=None, origin=None, key=lambda p: p[2], order=None):
        """One primitive per glTF material over `group` (parts), moved into a local frame. A preset with its own
        material table keeps one per kn5 material, in `order` of their names (default alphabetical)"""
        out = []
        groups = {}
        if auto:
            for p in group:
                groups.setdefault(material_for(key(p)), []).append(p)
            items = [groups[mi] for mi in sorted(groups)]
        else:
            for p in group:
                groups.setdefault(key(p), []).append(p)
            items = [groups[k] for k in sorted(groups, key=order)]
        for ps in items:
            mi = material_for(key(ps[0]))
            pos, nrm, uv, tris = merge([(p[3], p[4], uv_of(p[5], key(p)), p[6]) for p in ps])
            if origin is not None:
                pos = pos - origin
            if to_local is not None:
                pos = pos @ to_local[:3, :3].T + to_local[:3, 3]
                nrm = nrm @ M_steer[:3, :3]
            out.append((mi, writer.add_primitive(pos, nrm, uv, tris, mi)))
        return out

    def node_label(mi):
        return writer.j['materials'][mi]['name']

    # Every material first, so each palette knows all its colours before any UVs point into it
    order0 = {m['name']: i for i, m in enumerate(materials)}
    if auto:
        # (a tread's material in a tyre atlas keeps its number, so no other material's name moves)
        gone = set((preset.get('tyre_atlas') or {}).get('gone', ())) - used
        for k in sorted(used | gone, key=lambda k: order0[k]):
            if k in gone:
                shared[('gone', k)] = None
            else:
                material_for(k)

    # Wheels: hub pivots at the (mirrored) tyre centres; rim parts one primitive per material. A tyre in several kn5
    # materials (`tyre_materials`: tread and sidewall) is one primitive in the first's
    wheel_nodes = []
    hub_nodes = []
    kn5_tyre_to_glb = {}
    for c in CORNERS:
        centre = np.array(wheel_centres[f'WHEEL_{c}'])
        corner_tyres = [p for p in tyres if p[1] == c]
        for p in corner_tyres:
            kn5_tyre_to_glb[p[7]] = f'WHEEL_{c}_TYRE'
        tyre_mats = {p[2] for p in corner_tyres}
        if preset.get('tyre_materials'):
            first = next(m for m in preset['tyre_materials'] if m in tyre_mats)
            corner_tyres = [[*p[:2], first, *p[3:]] for p in corner_tyres]
        else:
            assert len(tyre_mats) == 1, f'{c} tyre uses several materials: {tyre_mats}'
        (_, tyre_prim), = prims(corner_tyres, origin=centre)
        tyre_node = writer.add_mesh_node(f'WHEEL_{c}_TYRE', [tyre_prim])
        corner_rims = [p for p in static_parts if p[0] == 'rim' and p[1] == c]
        merged_rims = [p for p in corner_rims if p[7] not in ext_preserved_nodes]
        own_rims = sorted({p[7] for p in corner_rims if p[7] in ext_preserved_nodes})
        rim_prims = [pi for _, pi in prims(merged_rims, origin=centre)]
        rim_node = writer.add_mesh_node(f'WHEEL_{c}_RIM', rim_prims) if rim_prims else writer.add_node(f'WHEEL_{c}_RIM')
        w_kids = [rim_node, tyre_node]
        for rname in own_rims:
            r_out = prims([p for p in corner_rims if p[7] == rname], origin=centre)
            w_kids.append(writer.add_mesh_node(rname, [pi for _, pi in r_out]))
        # The blurred rim, spinning with the wheel (the game shows it at speed)
        blur_prims = [pi for _, pi in prims([p for p in static_parts if p[0] == 'blur' and p[1] == c], origin=centre)]
        if blur_prims:
            blur_node = writer.add_mesh_node(f'WHEEL_{c}_RIMBLUR', blur_prims)
            # The rim materials it stands in for (the parts under the mod's RIM_xx): the game hides those at speed
            hides = sorted({node_label(material_for(m)) for m in rim_swap.get(c, ())})
            if hides:
                writer.j['nodes'][blur_node]['extras'] = {'hides': hides}
            w_kids.append(blur_node)
        # Alternate compound tyre meshes (`[TYRES_FX_CUSTOM_MESHES*]`) exported as switchable child nodes (hidden initially)
        corner_alt = [p for p in alt_compound_parts if p[1] == c]
        for aname in sorted({p[7] for p in corner_alt}):
            a_out = prims([p for p in corner_alt if p[7] == aname], origin=centre)
            anode = writer.add_mesh_node(aname, [pi for _, pi in a_out])
            a_extras = {'extHidden': True}
            if re.search(r'[\s.:[\]/\\]', aname):
                a_extras['rawName'] = aname
            writer.j['nodes'][anode]['extras'] = a_extras
            w_kids.append(anode)
        wheel_nodes.append(writer.add_node(f'WHEEL_{c}', children=w_kids, translation=centre))
        # The corner's hub parts (under SUSP_xx): steered and sprung with the wheel, not spinning
        corner_hubs = [p for p in static_parts if p[0] == 'hub' and p[1] == c]
        own_hubs = sorted({p[7] for p in corner_hubs if p[7] in ext_preserved_nodes})
        if own_hubs:
            hub_kids = []
            merged_hub_prims = [pi for _, pi in prims([p for p in corner_hubs if p[7] not in ext_preserved_nodes], origin=centre)]
            if merged_hub_prims:
                hub_kids.append(writer.add_mesh_node(f'HUB_{c}_MAIN', merged_hub_prims))
            for hname in own_hubs:
                h_out = prims([p for p in corner_hubs if p[7] == hname], origin=centre)
                hub_kids.append(writer.add_mesh_node(hname, [pi for _, pi in h_out]))
            hub_nodes.append(writer.add_node(f'HUB_{c}', children=hub_kids, translation=centre))
        else:
            hub_prims = [pi for _, pi in prims(corner_hubs, origin=centre)]
            if hub_prims:
                hub_nodes.append(writer.add_mesh_node(f'HUB_{c}', hub_prims, translation=centre))

    # Steering wheel, in the STEER frame
    steer_kids = []
    own_node = lambda p: (bool(preset['steer_nodes']) and p[7].startswith(preset['steer_nodes'])) or (p[7] in ext_preserved_nodes)  # noqa: E731
    for mi, pi in prims([p for p in steer_parts if not own_node(p)], to_local=to_steer):
        steer_kids.append(writer.add_mesh_node(f'STEER_{node_label(mi)}', [pi]))
    own_steer = sorted({p[7] for p in steer_parts if own_node(p)})
    for name in own_steer:
        node_key = lambda p, name=name: f'{p[2]}@{name}' if f'{p[2]}@{name}' in MATERIALS else p[2]  # noqa: E731
        out = prims([p for p in steer_parts if p[7] == name], to_local=to_steer, key=node_key)
        steer_kids.append(writer.add_mesh_node(name, [pi for _, pi in out]))

    # Body: one mesh per material (a wheel's callipers and uprights are its HUB_xx)
    body_parts = [p for p in static_parts if p[0] == 'body']
    order = {m['name']: i for i, m in enumerate(materials)}
    body_parts.sort(key=lambda p: order[p[2]])
    led_nodes = set(preset.get('led_nodes', ()))
    body_own_nodes = led_nodes | ext_preserved_nodes
    is_mirror = lambda p: id(p) in mirror_section  # noqa: E731
    body_kids = [writer.add_mesh_node(f'BODY_{node_label(mi)}', [pi])
                 for mi, pi in prims([p for p in body_parts if p[8] is None and p[7] not in body_own_nodes and not is_mirror(p)],
                                     order=lambda k: order[k])]
    # Shift lights and extension-FX targeted nodes on the body: preserved as named child nodes
    body_leds = sorted({p[7] for p in body_parts if p[8] is None and p[7] in led_nodes and not is_mirror(p)})
    body_own = sorted({p[7] for p in body_parts if p[8] is None and p[7] in body_own_nodes and not is_mirror(p)})
    for name in body_own:
        grp = [p for p in body_parts if p[8] is None and p[7] == name and not is_mirror(p)]
        piv = None
        if name in ext_pivot_nodes and grp:
            kn5_i = part_kn5_idx.get(id(grp[0]))
            if kn5_i is not None:
                piv = nodes[kn5_i]['world'][:3, 3] + shift
        out = prims(grp, origin=piv, order=lambda k: order[k])
        bnode = writer.add_mesh_node(name, [pi for _, pi in out], translation=piv)
        if re.search(r'[\s.:[\]/\\]', name):
            writer.j['nodes'][bnode]['extras'] = {'rawName': name}
        body_kids.append(bnode)
    # The mirrors (mirrors.ini): MIRROR_n, the glass of every mesh its NAME gives in one material of its own, the
    # section in the node's extras, for the game's live mirrors to find
    mirrors = []
    for section in sorted(set(mirror_section.values()), key=lambda s: (int(s.split('_')[1]), s)):
        group = [p for p in body_parts if mirror_section.get(id(p)) == section]
        out = prims(group, key=lambda p, section=section: f'{p[2]}@{section}')
        node = writer.add_mesh_node(section, [pi for _, pi in out])
        entry = {'node': section, 'kn5': sorted({p[7] for p in group})}
        writer.j['nodes'][node]['extras'] = {'mirror': entry}
        body_kids.append(node)
        mirrors.append(entry)
    # A livery's parts (`parts`, `extra_kn5`): PART_<name>, one mesh per material, shown for its variants' liveries
    variant_nodes = {}
    for part in sorted({p[8] for p in body_parts if p[8] is not None}):
        part_grp = [p for p in body_parts if p[8] == part and not is_mirror(p)]
        out = prims([p for p in part_grp if p[7] not in ext_preserved_nodes], order=lambda k: order[k])
        kids = [writer.add_mesh_node(f'PART_{part}_{node_label(mi)}', [pi]) for mi, pi in out]
        for pname in sorted({p[7] for p in part_grp if p[7] in ext_preserved_nodes}):
            p_out = prims([p for p in part_grp if p[7] == pname], order=lambda k: order[k])
            kids.append(writer.add_mesh_node(pname, [pi for _, pi in p_out]))
        body_kids.append(writer.add_node(f'PART_{part}', children=kids))
        variant_nodes[f'PART_{part}'] = list(part_variants.get(part, ('base',)))
    # `.ksanim` animated subtrees (wipers, active wings, extra animations) and their glTF AnimationClips
    ext_exported_clips = ac_ext_config.export_ksanim_clips(
        writer, nodes, materials, ext_anim_plan, ext_fx, material_for, uv_of,
        shift, to_steer, body_kids, steer_kids, skip_materials=preset['skip_materials'],
    )
    # A live mirror a livery's own body replaces (`add_model_replacements`): shown for the liveries that keep it
    for entry in mirrors:
        if entry['node'] in mirror_part:
            # (a livery's own body's mirror: shown with that body)
            variant_nodes[entry['node']] = list(part_variants.get(mirror_part[entry['node']], ('base',)))
            continue
        keep = sorted({v for k in entry['kn5'] for v in preset.get('mirror_variants', {}).get(k, ())})
        if keep:
            variant_nodes[entry['node']] = keep
    body_node = writer.add_node('BODY', children=body_kids)
    if variant_nodes and skin_files:
        # The livery files each variant's liveries show (a file only a hidden part wears is no livery's)
        seen = {}  # glTF material name -> the variants that show it (None: every one)
        for p in body_parts + [q for q in parts if q[0] != 'body']:
            mi = mat_index.get(p[2])
            if mi is None or id(p) in mirror_section:
                continue
            name = writer.j['materials'][mi]['name']
            vis = part_variants.get(p[8], ('base',)) if p[8] is not None else None
            seen[name] = None if vis is None or seen.get(name, ()) is None else {*seen.get(name, ()), *vis}
        everyone = {'base', *preset.get('skin_variants', {}).values()}
        # (a file whose material no part holds, none hides)
        preset['variant_files'] = {v: sorted({f for n, (f, _) in skin_files.items() if seen.get(n) is None or v in seen[n]})
                                   for v in everyone}
    # The cameras read the body as the first livery wears it
    body_parts = [p for p in body_parts if p[8] is None or 'base' in part_variants.get(p[8], ('base',))]

    # The palettes: PALETTE_CELL px per colour, PALETTE_COLS to a row, sampled without filtering
    if palettes:
        writer.j['samplers'].append({'magFilter': 9728, 'minFilter': 9728, 'wrapS': 33071, 'wrapT': 33071})
        nearest = len(writer.j['samplers']) - 1
        for pkey, mi in palettes.items():
            cells = palette_cells[pkey]
            cols, rows = min(len(cells), PALETTE_COLS), (len(cells) + PALETTE_COLS - 1) // PALETTE_COLS
            im = Image.new('RGB', (cols * PALETTE_CELL, rows * PALETTE_CELL))
            for i, rgb in enumerate(cells):
                x, y = (i % PALETTE_COLS) * PALETTE_CELL, (i // PALETTE_COLS) * PALETTE_CELL
                im.paste(rgb, (x, y, x + PALETTE_CELL, y + PALETTE_CELL))
            buf = io.BytesIO()
            im.save(buf, format='PNG', optimize=True)
            writer.j['images'].append({'name': f'palette:{pkey[0]}:{pkey[1]}:{pkey[2]}', 'bufferView': writer.add_view(buf.getvalue()),
                                       'mimeType': 'image/png'})
            writer.j['textures'].append({'sampler': nearest, 'source': len(writer.j['images']) - 1})
            writer.j['materials'][mi]['pbrMetallicRoughness']['baseColorTexture'] = {'index': len(writer.j['textures']) - 1}
        print(f'  palettes: {len(palettes)} materials for {sum(len(c) for c in palette_cells.values())} colours, '
              f'{len(palette_uv)} kn5 materials')
    steer_out = writer.add_node('STEER', children=steer_kids, matrix=M_steer)
    # The driver driver3d.ini seats in the car, where the mod ships its model (scripts/cars/ac_driver.py)
    driver = None
    if preset.get('driver', True):
        import ac_driver
        driver = ac_driver.add_driver(sys.modules[__name__], writer, pool, car_dir, data, shift, M_steer, skin)

    # Cameras. The driver's eyes from car.ini (DRIVEREYES is in the kn5's frame: 27 cm over and 47 cm behind the
    # steering wheel); the others from the geometry (car.ini's bonnet / bumper positions land inside the dash and the
    # engine bay)
    ini_eyes = ini_driver_eyes(data)
    eyes = ini_eyes + shift if ini_eyes is not None else pivot + [0, 0.27, -0.47]
    solid = np.vstack([p[3] for p in body_parts if spec_of(p[2]).get('mode', 'OPAQUE') == 'OPAQUE'])
    windscreen = [p[3] for p in body_parts if p[2] in preset['windscreen']]
    glass = np.vstack(windscreen) if windscreen else np.zeros((0, 3))

    def top_y(x, z, below, half=0.06, fallback=None):
        m = (np.abs(solid[:, 0] - x) < half) & (np.abs(solid[:, 2] - z) < half) & (solid[:, 1] < below)
        # Nothing there (an open cockpit, an automatic preset's guess): the caller's fallback
        if not m.any() and fallback is not None:
            return fallback
        return float(solid[m, 1].max())

    # dash: over the instrument binnacle, 8 cm under the windscreen (a straight fit through its glass in front of the
    # driver) and clear of the dash top
    dash_z = float(pivot[2] + 0.30)
    near = glass[(np.abs(glass[:, 0] - eyes[0]) < 0.15) & (glass[:, 1] > eyes[1] - 0.4) & (glass[:, 2] > 0.2)]
    if len(near) >= 3:
        slope, icpt = np.polyfit(near[:, 2], near[:, 1], 1)
        glass_y = float(slope * dash_z + icpt)
        # (nothing solid under the glass there, a car whose dash is all see-through: 8 cm under the glass)
        dash_y = max(glass_y - 0.08, top_y(eyes[0], dash_z, glass_y, fallback=glass_y - 0.13) + 0.05)
    else:
        # No windscreen in front of the driver (an open car, or none found): over the dash top, under the eyes
        dash_y = max(top_y(eyes[0], dash_z, float(eyes[1]), fallback=float(eyes[1]) - 0.2) + 0.05, float(eyes[1]) - 0.15)
    # bumper: centre line, just above the front bumper's top, at its nose
    front = solid[(np.abs(solid[:, 0]) < 0.15) & (solid[:, 1] > 0.3) & (solid[:, 1] < 0.9)]
    nose_z = float(front[:, 2].max()) if len(front) else float(solid[:, 2].max())
    bumper_y = top_y(0.0, nose_z - 0.08, 1.0, half=0.1, fallback=0.5) + 0.06
    # tcam: over the roof above the driver's head, as high over it as the GT3 ports' (cameras.ini's roof camera,
    # 12 cm over it at -15.5 deg, filled half the frame with roof)
    over = (np.abs(solid[:, 0]) < 0.2) & (np.abs(solid[:, 2] - eyes[2]) < 0.2)
    roof_y = float(solid[over, 1].max()) if over.any() else float(eyes[1]) + 0.1
    tcam_pos, tcam_pitch = [0.0, roof_y + 0.22, float(eyes[2] - 0.13)], -8.0
    # (a roof: anything right over the eyes)
    roofed = ((np.abs(solid[:, 0]) < 0.2) & (np.abs(solid[:, 2] - eyes[2]) < 0.08) & (solid[:, 1] > eyes[1] + 0.05)).any()
    hoop = None if roofed else open_cockpit_hoop(solid, eyes)
    if hoop is not None:
        # An open cockpit (nothing over the driver's head): on the airbox behind it, where a single-seater's T-cam is
        tcam_pos = [0.0, hoop[1] + TCAM_OVER_HOOP, hoop[2]]
    r3 = lambda v: [round(float(x), 3) for x in v]  # noqa: E731
    cameras = {
        'cockpit': {'pos': r3(eyes), 'pitchDeg': -2.0, 'fov': 60},
        'tcam': {'pos': r3(tcam_pos), 'pitchDeg': round(tcam_pitch, 1), 'fov': 60},
        'dash': {'pos': r3([eyes[0], dash_y, dash_z]), 'pitchDeg': -4.0, 'fov': 60},
        'bumper': {'pos': r3([0.0, bumper_y, nose_z - 0.05]), 'pitchDeg': -2.0, 'fov': 60},
        'nearChase': {'pos': [0.0, 2.1, -5.3], 'pitchDeg': -10, 'fov': 60},
        'farChase': {'pos': [0.0, 2.6, -7.3], 'pitchDeg': -10, 'fov': 60},
    }

    rev_leds = preset.get('rev_leds') or read_rev_leds(data, set(own_steer) | set(body_leds))
    # digital_instruments.ini's texts, on the nodes they are drawn on: the wheel's (STEER) or the body's
    item_parents = set()
    if 'digital_instruments.ini' in data:
        dcp = ini(data['digital_instruments.ini'])
        item_parents = {dcp[s].get('PARENT', '').strip() for s in dcp.sections() if s.startswith('ITEM_')}
    to_model = np.eye(4)
    to_model[:3, 3] = shift
    item_frames = {}
    for i, n in enumerate(nodes):
        if n['name'] in item_parents and n['name'] not in item_frames:
            world = to_model @ n['world']
            item_frames[n['name']] = ('STEER', to_steer @ world) if 'STEER_HR' in ancestors(nodes, i) else ('BODY', world)
    digital_items = read_digital_items(data, nodes, item_frames, materials)

    if ext_fx is not None:
        kn5_to_gltf = {k: writer.j['materials'][mi]['name'] for k, mi in mat_index.items()}
        ac_ext_config.remap_material_names(ext_fx, kn5_to_gltf)
        ac_ext_config.remap_tyre_node_names(ext_fx, kn5_tyre_to_glb)

    lf, rf, lr, rr = (wheel_centres[f'WHEEL_{c}'] for c in ('LF', 'RF', 'LR', 'RR'))
    extras = {
        'wheelCentres': wheel_centres,
        'tyreRadius': tyre_radius,
        'tyreHalfWidth': tyre_half_width,
        'wheelbaseM': round(lf[2] - lr[2], 5),
        'trackWidthM': {'front': round(lf[0] - rf[0], 5), 'rear': round(lr[0] - rr[0], 5)},
        'steer': {'pivot': r3(pivot), 'columnAxis': [round(float(v), 5) for v in column]},
        'cameras': cameras,
        **({'revLeds': rev_leds} if rev_leds else {}),
        **({'digitalItems': digital_items} if digital_items else {}),
        **({'mirrors': mirrors} if mirrors else {}),
        **({'skinMaps': {MATERIALS[m]['name']: f for m, (f, _) in preset['skin_maps'].items()}}
           if preset.get('skin_maps') else {}),
        **({'skinMaps': {name: f for name, (f, _) in sorted(skin_files.items())}} if skin_files else {}),
        # PART_<name> -> the variants whose liveries show it (CarSkin.variant, 'base' when a livery names none)
        **({'partVariants': variant_nodes} if variant_nodes else {}),
        **({'extFx': ext_fx} if ext_fx else {}),
        'source': {
            'title': preset['title'],
            'kn5': os.path.basename(kn5_path),
            'skin': skin,
            'converted': 'scripts/cars/port_ac_car.py',
        },
    }
    if driver is not None:
        # Its helmet, suit and gloves are the livery's
        extras['skinMaps'] = {**extras.get('skinMaps', {}), **driver[1]}
    car_root = writer.add_node('CAR', children=[body_node, steer_out, *wheel_nodes, *hub_nodes,
                                                *([driver[0]] if driver is not None else [])], extras=extras)
    # Not 'CAR' (GlbWriter's default): three's GLTFLoader names the scene first, so the root node would load as
    # CAR_1 and the rig's getObjectByName('CAR') would find the scene, without the extras
    writer.j['scenes'][0] = {'name': 'Scene', 'nodes': [car_root]}
    writer.j['asset']['extras'] = extras['source']
    writer.save(out_path)

    nverts = sum(len(p[3]) for p in parts)
    ntris = sum(len(p[6]) for p in parts)
    print(f'wrote {out_path} ({os.path.getsize(out_path) / 1e6:.2f} MB)')
    print(f'  rev LEDs: {json.dumps(rev_leds)}')
    print(f'  mirrors: {json.dumps(mirrors)}')
    print(f'  {len(parts)} kn5 meshes -> {len(body_kids)} body meshes, {len(steer_kids)} steer, 4 wheels; '
          f'{nverts} vertices, {ntris} triangles; {len(writer.j["materials"])} materials')
    print(f'  dropped meshes by material: {dropped}')
    print(f'  shift {np.round(shift, 5).tolist()}')
    print('  wheelCentres:', wheel_centres)
    print('  tyreRadius:', tyre_radius, ' tyreHalfWidth:', tyre_half_width)
    print(f'  wheelbase {extras["wheelbaseM"]:.4f} m, track F {extras["trackWidthM"]["front"]:.4f} '
          f'R {extras["trackWidthM"]["rear"]:.4f}; steering wheel plane vs STEER_HR column {steer_tilt_err:.2f} deg')
    print('  cameras:', json.dumps(cameras))
    tex_bytes = sum(s[3] for s in pool.stats)
    print(f'  textures: {len(pool.stats)}, {tex_bytes / 1e6:.2f} MB')
    for key, size, mime, nbytes in pool.stats:
        print(f'    {key:44s} {size[0]:5d}x{size[1]:<5d} {mime:10s} {nbytes / 1e3:8.1f} kB')
    if skin_files:
        print('  livery files:', {n: f for n, (f, _) in skin_files.items()})
    if ext_fx:
        fx_keys = [k for k in ext_fx if k != 'version']
        print(f'  extFx: {fx_keys}; clips: {ext_exported_clips}')
    return extras, skin_files


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('car_dir', nargs='?', help='the AC car folder (content/cars/<id>)')
    ap.add_argument('out', nargs='?', help='output .glb')
    ap.add_argument('--car', default=None, choices=sorted(PRESETS) + ['auto'],
                    help="car preset (default: by the folder name; a folder with none, or 'auto', gets an automatic one)")
    ap.add_argument('--skin', default=None, help="skin folder whose maps override the kn5 (default: the preset's)")
    ap.add_argument('--kn5', default=None,
                    help='kn5 file in the car folder (default <folder name>.kn5; an automatic preset finds the model)')
    ap.add_argument('--max-tex', type=int, default=2048, help='paint texture size cap (px)')
    ap.add_argument('--small-tex', type=int, default=1024, help='other colour textures size cap (px)')
    ap.add_argument('--normal-tex', type=int, default=512, help='normal map size cap (px)')
    ap.add_argument('--jpeg-quality', type=int, default=88)
    ap.add_argument('--skins-out', default=None,
                    help="also write every skin's livery files (the preset's skin_maps) into this folder")
    ap.add_argument('--skins-only', default=None,
                    help="with --skins-out: the skin folders to export, comma-separated")
    ap.add_argument('--no-rim-blur', action='store_true',
                    help="leave out the blurred rims (RIM_BLUR_*), as ports made before they were kept")
    ap.add_argument('--max-skins', type=int, default=None,
                    help="with --skins-out and an automatic preset: export at most this many skins that change what "
                         "the model shows, the default skin among them (the rest are listed in the report as left out)")
    ap.add_argument('--no-driver', action='store_true',
                    help="leave out the driver driver3d.ini names, even where the mod ships its model")
    ap.add_argument('--report', default=None,
                    help='also write what was made as JSON: the preset (and what an automatic one found), the rig '
                         'measurements and the skins')
    ap.add_argument('--detect', default=None, metavar='MODEL.json|CAR',
                    help="run an automatic preset's detection on a model described in JSON (`synthetic_model`), or on a "
                         "car folder (beside its own preset's choices, when it has one), and print what it finds")
    a = ap.parse_args()
    if a.detect and os.path.isdir(a.detect):
        data = read_car_data(a.detect)
        kn5_name = a.kn5 or find_kn5(a.detect, data)
        preset = auto_preset(a.detect, read_kn5(os.path.join(a.detect, kn5_name)), data, kn5_name)
        own = PRESETS.get(a.car or PRESET_BY_FOLDER.get(os.path.basename(os.path.normpath(a.detect)), ''))
        out = {'kn5': kn5_name, 'detected': preset['detected']}
        if own:
            out['preset'] = {'paint': list(own.get('paint', ())), 'windscreen': list(own['windscreen']),
                             'tyreMaterials': list(own.get('tyre_materials') or ()), 'tyrePrefix': own.get('tyre_prefix'),
                             # A material table's paint: the kn5 materials it names as paint
                             'paintByTable': sorted(k for k, v in own['materials'].items() if 'paint' in v.get('name', ''))}
        print(json.dumps(out, indent=1))
        return
    if a.detect:
        spec = json.load(open(a.detect))
        materials, nodes = synthetic_model(spec)
        data = {'car.ini': f"[GRAPHICS]\nDRIVEREYES={','.join(str(v) for v in spec['eyes'])}\n"} if 'eyes' in spec else {}
        overrides = {k.lower(): v for k, v in spec.get('overrides', {}).items()}
        preset = auto_preset(None, ({}, materials, nodes), data, None, overrides=overrides, n_skins=spec.get('skins', 0))
        print(json.dumps(preset['detected'], indent=1))
        return
    if not (a.car_dir and a.out):
        ap.error('name the car folder and the output .glb')
    car = a.car or PRESET_BY_FOLDER.get(os.path.basename(os.path.normpath(a.car_dir)))
    loaded = None
    ext_state = None
    if car is None or car == 'auto':
        data = read_car_data(a.car_dir)
        kn5_name = a.kn5 or find_kn5(a.car_dir, data)
        loaded = read_kn5(os.path.join(a.car_dir, kn5_name))
        base_cfg = ac_ext_config.load_car_ext_config(a.car_dir, skin=None)
        if base_cfg.sections:
            base_rep = ac_ext_config.apply_base_model_replacements(
                base_cfg, a.car_dir, os.path.basename(kn5_name), *loaded, read_kn5, EncryptedKn5
            )
            extra_shapes = ac_ext_config.synthesize_extra_shapes(base_cfg, a.car_dir, *loaded, extension_texture)
            if base_rep['hidden'] or base_rep['inserted'] or extra_shapes:
                print(f"  extension model replacements: {base_rep['hidden']} hidden, inserted {base_rep['inserted']}, "
                      f"extra shapes {extra_shapes}")
        # The tyres as the mod's extension config draws them on the default compound, in one material
        ext = apply_extension_tyres(a.car_dir, data, *loaded, cfg=base_cfg)
        merged = merge_tyre_textures(*loaded, car_dir=a.car_dir, max_tex=a.max_tex, small_tex=a.small_tex,
                                     normal_tex=a.normal_tex)
        if ext['hidden'] or ext['textures'] or merged:
            print(f"  extension tyres ({ext['compound']}): {len(ext['hidden'])} meshes hidden, textures {ext['textures']}, "
                  f"merged {merged}")
        ui = read_loose_json(os.path.join(a.car_dir, 'ui', 'ui_car.json'))
        title = str(ui.get('name') or '').strip() or None
        preset = auto_preset(a.car_dir, loaded, data, kn5_name, title=title)
        preset.update(AUTO_EXTRAS.get(os.path.basename(os.path.normpath(a.car_dir)), {}))
        atlas = next((m['tyre_atlas'] for m in loaded[1] if m.get('tyre_atlas')), None)
        if atlas:
            preset['tyre_atlas'] = atlas
        mark_maps_alpha_coverage(loaded[1], preset)
        # Material/shader replacements from both extension/ext_config.ini and the selected skin's ext_config.ini
        target_skin = a.skin or preset['default_skin']
        full_cfg = ac_ext_config.load_car_ext_config(a.car_dir, target_skin)
        ext_material_fx = ac_ext_config.apply_shader_replacements(
            full_cfg, a.car_dir, *loaded, extension_texture
        ) if full_cfg.sections else []
        if ext_material_fx:
            print(f'  extension material FX: {len(ext_material_fx)} materials')
        ext_state = {'cfg': full_cfg, 'material_fx': ext_material_fx, 'tyres_info': ext}
        # The skins that bring a body of their own
        mirror_names = {n for _, n in read_mirrors(data)}
        # (the model by its file name, as the skins' configs name it and the skins' pass below gives it: a model in a
        # neighbouring car's folder is "../<car>/<model>.kn5" here)
        swap = add_model_replacements(a.car_dir, os.path.basename(kn5_name), *loaded, mirror_names=mirror_names)
        if swap:
            preset.update(swap)
            # The textures the skins replace, the inserted models' among them
            by_lower = {t.lower(): t for t in loaded[0]}
            preset['skin_textures'] = tuple(sorted(by_lower.get(t, t) for t in skin_override_counts(a.car_dir, loaded[0])))
            print(f"  liveries' own bodies: {swap['skin_variants']}, parts {swap['part_variants']}")
        fill_missing_textures(*loaded[:2])
        car = 'auto'
        print(f'automatic preset for {a.car_dir} ({kn5_name}):')
        print('  ' + json.dumps(preset['detected']))
    else:
        preset = PRESETS[car]
    if a.no_driver:
        preset = {**preset, 'driver': False}
    if a.no_rim_blur:
        preset = {**preset, 'rim_blur': False}
    listing = None
    skins_left_out = []
    with np.errstate(all='ignore'):
        extras, skin_files = port(a.car_dir, a.out, preset, a.skin or preset['default_skin'], a.kn5, a.max_tex,
                                  a.small_tex, a.normal_tex, a.jpeg_quality, loaded=loaded, ext_state=ext_state)
        if a.skins_out:
            kn5 = os.path.join(a.car_dir, a.kn5 or preset.get('kn5') or
                               f'{os.path.basename(os.path.normpath(a.car_dir))}.kn5')
            # The model read afresh for the skins: the first copy let go before, so a large one isn't held twice
            loaded = None
            textures, materials, kn5_nodes = read_kn5(kn5)
            mark_maps_alpha_coverage(materials, preset)
            if preset.get('part_nodes'):
                add_model_replacements(a.car_dir, os.path.basename(kn5), textures, materials, kn5_nodes,
                                       mirror_names={n for _, n in read_mirrors(read_car_data(a.car_dir))})
            if preset.get('auto'):
                fill_missing_textures(textures, materials)
                if not skin_files and preset.get('generated'):
                    # Nothing a skin repaints: the model's own paint is the one livery
                    listing = []
                    print('  no livery files: the skins repaint nothing the model shows')
                elif not skin_files and a.report:
                    listing = []
                elif not skin_files:
                    ap.error(f'{car} has no livery files to export')
                else:
                    only = set(a.skins_only.split(',')) if a.skins_only else None
                    listing = export_auto_skins(a.car_dir, preset, textures, materials, skin_files, a.skins_out,
                                                a.max_tex, a.jpeg_quality, a.skin or preset['default_skin'], only,
                                                a.max_skins, skins_left_out)
                    if skins_left_out:
                        # The driver's liveries for the skins exported only
                        only = {d for d in os.listdir(os.path.join(a.car_dir, 'skins'))
                                if (only is None or d in only) and d not in skins_left_out}
                    if preset.get('driver', True):
                        # Each livery's driver: its helmet, and its suit and gloves where they differ
                        import ac_driver
                        folders = sorted(d for d in os.listdir(os.path.join(a.car_dir, 'skins'))
                                         if os.path.isdir(os.path.join(a.car_dir, 'skins', d)))
                        ids = unique_skin_ids(preset, folders)
                        own = ac_driver.export_driver_skins(sys.modules[__name__], a.car_dir, a.skins_out, ids,
                                                            a.skin or preset['default_skin'], a.jpeg_quality, only)
                        folder_of = {sid: f for f, sid in ids.items()}
                        for entry in listing:
                            entry['files'] = entry['files'] + own.get(folder_of.get(entry['id']), [])
                        with open(os.path.join(a.skins_out, 'skins.json'), 'w', encoding='utf-8') as fh:
                            json.dump(listing, fh, indent=1, ensure_ascii=False)
                        print(f"  driver livery files: {sum(len(v) for v in own.values())}")
            elif not preset['skin_maps'] and a.report:
                # The importer's run: the model's own paint is the one livery
                listing = []
            else:
                if not preset['skin_maps']:
                    ap.error(f'{car} has no skin_maps to export')
                listing = export_skins(a.car_dir, preset, textures, materials, a.skins_out, a.max_tex, a.small_tex,
                                       a.jpeg_quality, set(a.skins_only.split(',')) if a.skins_only else None)
    if a.report:
        def plain(v):
            return sorted(v) if isinstance(v, (set, frozenset)) else list(v) if isinstance(v, tuple) else v

        kept = ('title', 'kn5', 'paint', 'windscreen', 'spinning', 'default_skin', 'skin_textures', 'generated')
        report = {'car': car, 'preset': {k: plain(preset[k]) for k in kept if k in preset},
                  'detected': preset.get('detected'), 'skin': a.skin or preset['default_skin'], 'extras': extras,
                  'skins': listing, 'skinsLeftOut': skins_left_out, 'unreadableTextures': UNREADABLE,
                  # The texture caps were halved to fit in memory (`run_with_memory`)
                  'reducedTextures': bool(REDUCED)}
        with open(a.report, 'w', encoding='utf-8') as fh:
            json.dump(report, fh, indent=1, ensure_ascii=False)


def failure_sentence(err):
    """What stopped the port, in one sentence for the importer's log (the traceback above it is for a bug report)"""
    frames = {f.name for f in traceback.extract_tb(err.__traceback__)}
    if isinstance(err, (SystemExit, EncryptedKn5)):
        # The porter's own refusals, already a sentence
        return str(err.code if isinstance(err, SystemExit) else err)
    if isinstance(err, MemoryError):
        return ('the model is too large to convert with the memory this computer has free' +
                (', even with its textures at half size' if REDUCED else ''))
    if isinstance(err, OSError) and err.errno == errno.ENOSPC:
        return 'the disk is full: free some space, then convert it again'
    if isinstance(err, (FileNotFoundError, PermissionError)):
        return f'a file of the car couldn\'t be opened ({err.filename or err})'
    if frames & {'read_kn5', 'parse_node', '_Reader'} or isinstance(err, struct.error):
        read = [f for f, _ in traceback.walk_tb(err.__traceback__) if f.f_code.co_name == 'read_kn5']
        name = os.path.basename(str(read[-1].f_locals.get('path', ''))) if read else ''
        return (f'its model file {name or "(.kn5)"} is damaged or written in a way this converter can\'t read '
                f'({err}): if its download may have been cut short, get the mod again')
    return f"something in it isn't as this converter expects ({type(err).__name__}: {err})"


# What a port that runs out of memory tries next: the same again once whatever else was running has let go of some, then
# with every texture cap halved (the paint 1024 px, the rest 512, normal maps 256)
MEMORY_RETRIES = ((), ('--max-tex', '1024', '--small-tex', '512', '--normal-tex', '256'))
# Seconds to wait before each retry
MEMORY_WAIT_S = (15, 30)
# Set when the textures were made at the halved caps: the report says so
REDUCED = []


def run_with_memory():
    """main(), tried again when memory runs out (MEMORY_RETRIES): a car this machine can't convert while other
    conversions hold its memory converts once they let go, or at a smaller texture size. The last MemoryError is
    raised"""
    import gc
    import time
    for attempt in range(len(MEMORY_RETRIES) + 1):
        try:
            main()
            return
        except MemoryError as err:
            if attempt == len(MEMORY_RETRIES):
                raise
            why = str(err) or 'MemoryError'
        # Out of the except block: the traceback, and the arrays its frames held, are gone
        gc.collect()
        UNREADABLE.clear()
        extra = MEMORY_RETRIES[attempt]
        print(f"  memory ran out ({why}): trying again in {MEMORY_WAIT_S[attempt]} s"
              + (" with the textures at half size" if extra else ''), file=sys.stderr)
        time.sleep(MEMORY_WAIT_S[attempt])
        if extra:
            sys.argv += list(extra)
            REDUCED.append(' '.join(extra))


if __name__ == '__main__':
    failure = None
    if '--failure' in sys.argv:
        i = sys.argv.index('--failure')
        failure = sys.argv[i + 1] if i + 1 < len(sys.argv) else None
        del sys.argv[i:i + 2]
    try:
        run_with_memory()
    except (Exception, SystemExit) as err:
        if isinstance(err, SystemExit) and not isinstance(err.code, str):
            if err.code not in (None, 0) and failure is None:
                # argparse's own exit, its usage and error above
                print("failed: the command line wasn't understood: the usage above says what it takes", file=sys.stderr)
            raise
        if not isinstance(err, (SystemExit, EncryptedKn5)):
            # A refusal is no bug: its sentence alone
            traceback.print_exc()
        why = failure_sentence(err)
        if failure is None:
            # The last word of a run on its own, the line the launcher shows (the importer, which passes --failure, says
            # its own)
            print(f'failed: {why}', file=sys.stderr)
            sys.exit(1)
        print(f'  the body couldn\'t be converted: {why}', file=sys.stderr)
        with open(failure, 'w', encoding='utf-8') as fh:
            fh.write(why)
        sys.exit(1)
