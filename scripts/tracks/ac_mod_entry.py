"""
The settings of an Assetto Corsa circuit mod that has no entry in port_ac_track.py's AC_TRACKS, read from the mod
itself, so any circuit mod converts with no setup:

    python -P scripts/tracks/port_ac_track.py <id> --src <track folder> [--layout <name>] [--settings overrides.json]

What it reads (each value is printed with where it came from, and the guessed ones are marked):

- the layouts: folders holding `ai/fast_lane.ai` (the track folder itself for a mod with one layout)
- the models: the layout's `models_<layout>.ini` (or `models.ini`), the models placed where they were modelled;
  without one, `<folder>.kn5` as Assetto Corsa loads it, else every `.kn5` in the folder
- `ui/<layout>/ui_track.json` (or `ui/ui_track.json`): name, country, city, pitboxes, length, tags (street, hill
  climb, oval), author, version and URL
- `data/surfaces.ini`: the mod's own surface keys the porter's shared names miss, each read from its grip, whether it
  counts as track, its sound and its pit-lane flag (`physicsNodeOverrides`)
- a readme or licence file: the author, when ui_track.json has none

What it can't know is guessed: the altitude (0 m), a layout name for a mod with one layout, and a description when
the mod's is only its name. The licence isn't decided here: the credit's is "unknown", with the note that the circuit is
for personal use only, and the mod tool (scripts/mods/importers/ac-track.ts) reads the mod's statements and the
modder's settings with the one licence reader every importer uses (scripts/mods/lib/licences.ts) and credits the
package. A JSON file of overrides (`--settings`) is merged over the entry: any key AC_TRACKS takes, and `credit` key
by key.

Only the standard library: the mod tools and their checks read entries without the porter's packages.
"""
import configparser
import io
import json
import math
import os
import re
import struct
import unicodedata
import zipfile
import zlib

# The porter's own default (port_ac_track.build_from_sources): a mod that doesn't say how many pit boxes it has
DEFAULT_PITBOXES = 24
# The credit of a circuit read from a mod until the mod tool reads its licence (scripts/mods/lib/licences.ts, the same
# words)
PERSONAL_USE_NOTE = "For personal use only: the author's permission is needed to share it"
# Assetto Corsa's own pit crew, marshals and props, which mods borrow from the game, several with its logo: the
# hand-written entries leave them out one by one (`hideTextures`), an entry read from the mod leaves out all of them
AC_GAME_TEXTURES = r'^(ac_crew|props_pitlane|commissario\w*|marshal+\w*|sign_turn_kunosSim|DRIVER_Suit2|driver_face)\.dds$'
# Physics meshes a mod names for a barrier's collision box rather than by a surface key (Norisring's COLLISION, Le
# Mans's TWALLCOL, Borgloh's COLWALL): walls
COLLISION_NODES = r'^\d+_?(COLLISION|COL_?WALL|T?WALL_?COL)'
# The settings a hill climb needs that a closed circuit doesn't (Borgloh's and Goodwood's): a narrow country road, no
# kerbs where the mod has none, the line close to its edges
HILLCLIMB = {'laneMinWidthM': 3.0, 'minWidthM': 4.5, 'minHalfWidthM': 1.8, 'cornerKerbs': False, 'lineMarginM': 1.4}
# Country names as the game's region filter knows them (src/lib/track-registry.ts COUNTRY_REGION)
COUNTRIES = {
    'usa': 'United States', 'us': 'United States', 'u.s.a.': 'United States', 'u.s.a': 'United States',
    'u.s.': 'United States', 'united states of america': 'United States', 'america': 'United States',
    'uk': 'United Kingdom', 'u.k.': 'United Kingdom', 'gb': 'United Kingdom', 'great britain': 'United Kingdom',
    'britain': 'United Kingdom', 'uae': 'United Arab Emirates', 'korea': 'South Korea',
}
LAYOUT_FILE = os.path.join('ai', 'fast_lane.ai')
TEXT_FILE = re.compile(r'^(read[ _-]?me|licen[cs]e|copying|terms|credits?)\b.*\.(txt|md)$|^(licen[cs]e|copying)$', re.I)
AUTHOR_LINE = re.compile(
    r'^\s*(?:original\s+)?(?:authors?|created by|made by|track by|conversion(?: to ac)?(?: by)?|converted(?: to ac)? '
    r'by|ac conversion(?: by)?)\s*[:\-–]\s*(.+)$', re.I)
MADE_BY = re.compile(r'\b(?i:made|created|built|modell?ed)\b[^.\n]{0,30}?\b(?i:by)\s+([A-Z][\w.\'-]*(?: [A-Z][\w.\'-]*){0,3})')


class EntryError(SystemExit):
    """A mod the entry can't be read from, with a message a modder can act on"""


def read_ini(path):
    """An Assetto Corsa INI file as port_ac_track.parse_ac_ini reads it (a byte-order mark, a line before the first
    section), or an empty one"""
    cp = configparser.ConfigParser(strict=False, inline_comment_prefixes=(';', '//'), interpolation=None)
    cp.optionxform = str.upper
    if os.path.exists(path):
        with open(path, 'rb') as fh:
            txt = decode_text(fh.read())
        head = re.search(r'^\s*\[', txt, re.M)
        try:
            cp.read_string(txt[head.start():] if head else '')
        except configparser.Error:
            pass
    return cp


def decode_text(raw):
    """A mod's text file as text: UTF-8 (with or without a byte-order mark), UTF-16 by its mark, else Windows-1252,
    which is what most ui_track.json files that aren't UTF-8 are written in (their "Nürburgring" is mangled read as
    UTF-8)"""
    if raw[:2] in (b'\xff\xfe', b'\xfe\xff'):
        return raw.decode('utf-16', errors='replace')
    try:
        return raw.decode('utf-8-sig')
    except UnicodeDecodeError:
        return raw.decode('cp1252', errors='replace')


# A value a broken ui_track.json still plainly holds: "key": "text", "key": 123 or "key": ["a", "b"]
JSON_PAIR = re.compile(r'"(\w+)"\s*:\s*("(?:[^"\\]|\\.)*"|-?[\d.]+|\[[^\]]*\])', re.S)


def read_json(path):
    """A mod's JSON as Assetto Corsa and Content Manager take it: a byte-order mark, tabs and line breaks inside
    strings, trailing commas and // comments are all found in ui_track.json files, and files in UTF-16 or
    Windows-1252. A file that still isn't JSON (an unescaped quote, a missing comma) gives the values it plainly
    holds. None when it can't be read"""
    try:
        txt = decode_text(open(path, 'rb').read())
    except OSError:
        return None
    txt = re.sub(r'^\s*//.*$', '', txt, flags=re.M)
    txt = re.sub(r',(\s*[}\]])', r'\1', txt)
    try:
        v = json.loads(txt, strict=False)
    except ValueError:
        v = {}
        for key, raw in JSON_PAIR.findall(txt):
            try:
                v.setdefault(key, json.loads(raw, strict=False))
            except ValueError:
                continue
        return v or None
    return v if isinstance(v, dict) else None


def text(v, max_len=None):
    """A ui_track.json value as one line of plain text: its HTML (Content Manager's <br>) taken out"""
    if v is None:
        return ''
    if isinstance(v, (list, tuple)):
        v = ', '.join(str(x) for x in v)
    s = re.sub(r'<br\s*/?>', ' ', str(v), flags=re.I)
    s = re.sub(r'<[^>]+>', '', s)
    s = re.sub(r'\s+', ' ', s).strip()
    if max_len and len(s) > max_len:
        cut = s[:max_len]
        # at the end of a sentence, else a word
        end = max(cut.rfind('. '), cut.rfind('! '), cut.rfind('? '))
        s = cut[:end + 1] if end > max_len // 2 else cut[:cut.rfind(' ')].rstrip(',;:') + '…'
    return s


def plain_name(s):
    """A layout's name as words: one written with "_" for its spaces ("DR_Hell_Tarmac") gets its spaces back"""
    return s.replace('_', ' ').strip() if s and ' ' not in s and '_' in s else s


def length_m(v):
    """ui_track.json's length in metres: "3.696 m", "4.169m", "2.411km", "5338", "13633 m". A number under 100 is in
    kilometres whatever its unit says (the mods write 4.169 km as "4.169m")"""
    m = re.search(r'\d+(?:[.,]\d+)?', str(v or ''))
    if not m:
        return None
    x = float(m.group(0).replace(',', '.'))
    if 'km' in str(v).lower() or x < 100:
        x *= 1000
    return round(x) if 100 <= x <= 100000 else None


def as_int(v):
    m = re.search(r'\d+', str(v or ''))
    return int(m.group(0)) if m else None


def humanise(folder):
    s = re.sub(r'[_]+', ' ', folder).strip()
    return s[:1].upper() + s[1:]


def layout_words(lay):
    """A layout's folder as words, for a layout whose ui_track.json gives no name: "layout_f1_2024" → "F1 2024" """
    return humanise(re.sub(r'^layout[_\- ]+', '', lay, flags=re.I) or lay)


# Files in a layout's ai/ that are an AI lane kept under another name: renamed out of Assetto Corsa's way
# (fast_lane.ai_off, _fast_lane.ai, fast_lane.ai.old) or an editor's backup. Not the lane's packed extras or archives
LANE_RENAMED = re.compile(r'fast_lane', re.I)
LANE_NOT = re.compile(r'payload|\.(7z|zip|rar|ini|txt|bin|json|png|jpg)$', re.I)


def lane_candidates(src, layout):
    """The files that may hold the layout's AI lane, the best first, as paths in the layout's folder: ai/fast_lane.ai,
    an extension's packed ai/fast_lane.aip, a lane kept under another name in ai/, and Content Manager's data/ideal_line.ai.
    Which of them is a usable lane (one that isn't empty and lies on the road) the porter decides as it builds"""
    base = os.path.join(src, layout) if layout else src
    out = []
    if os.path.isfile(os.path.join(base, LAYOUT_FILE)):
        out.append('ai/fast_lane.ai')
    ai_dir = os.path.join(base, 'ai')
    if os.path.isdir(ai_dir):
        rest = sorted((f for f in os.listdir(ai_dir) if LANE_RENAMED.search(f) and not LANE_NOT.search(f)
                       and f.lower() != 'fast_lane.ai' and os.path.isfile(os.path.join(ai_dir, f))),
                      key=lambda f: (f.lower() != 'fast_lane.aip', f.lower()))
        out += [f'ai/{f}' for f in rest]
    if os.path.isfile(os.path.join(base, 'data', 'ideal_line.ai')):
        out.append('data/ideal_line.ai')
    return out


def has_models(src):
    return any(f.lower().endswith('.kn5') or re.fullmatch(r'models.*\.ini', f, re.I)
               for f in os.listdir(src) if os.path.isfile(os.path.join(src, f)))


def layouts(src):
    """The mod's layouts: '' for the track folder itself, and its folders that are layouts. A folder is one when it
    holds an AI lane (`lane_candidates`), or when Assetto Corsa's own rule makes it one: ui/<folder>/ui_track.json and
    the folder with its data/ or ai/ (a free-roam layout may have no lane at all). The track folder is one when it holds
    its own lane, or, in a mod with no layout folders, its data/, ai/ or models"""
    subs = []
    for d in sorted(os.listdir(src), key=str.lower):
        p = os.path.join(src, d)
        if not os.path.isdir(p):
            continue
        if os.path.exists(os.path.join(p, LAYOUT_FILE)) or lane_candidates(src, d) or (
                os.path.isfile(os.path.join(src, 'ui', d, 'ui_track.json'))
                and (os.path.isdir(os.path.join(p, 'data')) or os.path.isdir(os.path.join(p, 'ai')))):
            subs.append(d)
    own = os.path.exists(os.path.join(src, LAYOUT_FILE))
    if own and subs and not os.path.isfile(os.path.join(src, 'ui', 'ui_track.json')) and any(
            os.path.isfile(os.path.join(src, 'ui', d, 'ui_track.json')) for d in subs):
        # Beside layout folders the game lists the track folder's own layout only by its ui/ui_track.json: a lane left
        # in the track folder without one is a leftover of the mod's single-layout version, whose models may no longer
        # all be there (Brno Circuit's road is in a model only its layout folder's models INI names)
        own = False
    if not own and subs:
        # A lane kept under another name in the track folder beside layout folders: a layout only when the game lists it
        own = bool(lane_candidates(src, '')) and os.path.isfile(os.path.join(src, 'ui', 'ui_track.json'))
    if not own and not subs:
        own = (bool(lane_candidates(src, '')) or os.path.isdir(os.path.join(src, 'data'))
               or os.path.isdir(os.path.join(src, 'ai'))) and has_models(src)
    return ([''] if own else []) + subs


def layout_key(lay, folder):
    """How a layout is named on the command line (`--layout`) and in the list of them: its folder, with any spaces as
    "_" ("south course" → south_course); the track folder's own layout by the track folder's name"""
    return re.sub(r'\s+', '_', lay.strip()) if lay else folder


def ui_file(src, layout):
    """The layout's ui_track.json: ui/<layout>/ for a layout in a folder of its own, else ui/"""
    for p in ([os.path.join(src, 'ui', layout, 'ui_track.json')] if layout else []) + [os.path.join(src, 'ui', 'ui_track.json')]:
        if os.path.exists(p):
            return p
    return None


def not_a_circuit(src):
    """Why a folder with no layout holds no circuit to convert, in words a player can act on"""
    folder = os.path.basename(os.path.normpath(src))
    files = [f for f in os.listdir(src)]
    link = next((f for f in files if re.match(r'track[ _-]?link.*\.txt$', f, re.I)), None)
    # Models in extension/ are an extension's objects (billboards, flags) for a circuit installed separately
    if not has_models(src) and not any(d.lower() != 'extension' and os.path.isdir(os.path.join(src, d))
                                       and has_models(os.path.join(src, d)) for d in files):
        kinds = []
        for d in [src] + [os.path.join(src, f) for f in files if os.path.isdir(os.path.join(src, f))]:
            if os.path.isdir(os.path.join(d, 'data')) and 'settings or cameras (data/)' not in kinds:
                kinds.append('settings or cameras (data/)')
            if os.path.isdir(os.path.join(d, 'extension')) and 'extension configs (extension/)' not in kinds:
                kinds.append('extension configs (extension/)')
        held = f'only {" and ".join(kinds)}' if kinds else 'no circuit files'
        return (f'"{folder}" is not a whole circuit: it has no 3D models (.kn5) and no AI lane (ai/fast_lane.ai), {held}. '
                'It is an add-on for a circuit installed separately' + (f' (its "{link}" says where to get it)' if link else '')
                + ': convert that circuit\'s own folder instead')
    return (f'{src}: no ai/fast_lane.ai in the track folder or a layout folder. Is this the track folder '
            '(the one holding the .kn5 models, data/ and ui/)? The converter needs the AI lane')


def stub_refusal(src):
    """Why a layout whose folder has no models of its own (an AI and settings update for a circuit installed separately,
    with a "Track Link.txt") can't be converted"""
    folder = os.path.basename(os.path.normpath(src))
    link = next((f for f in os.listdir(src) if re.match(r'track[ _-]?link.*\.txt$', f, re.I)), None)
    return (f'"{folder}" is not a whole circuit: it has no 3D models (.kn5), only the layout\'s AI lane and settings. '
            'It is an update for a circuit installed separately' + (f' (its "{link}" says where to get it)' if link else '')
            + ': convert that circuit\'s own folder instead')


def missing_refusal(src, ini, missing):
    """Why a layout whose models INI names models its folder hasn't got, its main one among them, can't be converted:
    an update for a circuit installed separately, or a copy that lost its models"""
    folder = os.path.basename(os.path.normpath(src))
    shown = ', '.join(os.path.basename(f) for f in missing[:3]) + (f' and {len(missing) - 3} more' if len(missing) > 3 else '')
    return (f'"{folder}" is not a whole circuit: the models its {ini} names ({shown}) are not in its folder. It is an '
            'update for a circuit installed separately, or a copy missing its models: install the whole circuit into '
            'this folder, then convert it')


def layout_names(src, found):
    return {lay: plain_name(text((read_json(ui_file(src, lay)) or {}).get('name'))) if ui_file(src, lay) else ''
            for lay in found}


def match_layout(src, found, names, layout):
    """The layout `--layout` names: its folder, its name in the list of layouts (`layout_key`), or its name in the
    game, in any case. None when the mod hasn't got it"""
    want = layout.strip().lower()
    folder = os.path.basename(os.path.normpath(src))
    for test in (lambda lay: lay.lower() == want,
                 lambda lay: layout_key(lay, folder).lower() == want,
                 lambda lay: bool(names[lay]) and names[lay].lower() == want):
        hit = [lay for lay in found if test(lay)]
        if hit:
            return hit[0]
    return None


def pick_layout(src, layout=None):
    """The layout to convert: the one named (`match_layout`), or the mod's only one"""
    found = layouts(src)
    if not found:
        raise EntryError(not_a_circuit(src))
    names = layout_names(src, found)
    if layout is not None:
        hit = match_layout(src, found, names, layout)
        if hit is None:
            raise EntryError(f'no layout "{layout}" in {src}. ' + layout_list(src, found, names))
        return hit, found, names
    if len(found) > 1:
        raise EntryError(f'{src} has {len(found)} layouts: pick one with --layout <name>. ' + layout_list(src, found, names))
    return found[0], found, names


def layout_list(src, found, names):
    """The layouts, one a line: the name `--layout` takes, then the layout's name in the game"""
    folder = os.path.basename(os.path.normpath(src))
    rows = [f"  {layout_key(lay, folder):28s}  {names[lay] or layout_words(lay or folder)}"
            + ('  (the track folder\'s own layout)' if not lay else '') for lay in found]
    return 'The layouts:\n' + '\n'.join(rows)


def track_path(base, name, *, allow_empty=False):
    """A path inside the track folder (`base`), normalised with '/' between its folders and no '.' steps. None for
    anything outside `base` (non-strings, NUL bytes, empty unless `allow_empty`, an absolute path, a Windows drive, a
    '..' step, or a link whose realpath leads out of it)."""
    if not isinstance(name, str) or '\x00' in name:
        return None
    raw = name.strip()
    if not raw:
        return '' if allow_empty else None
    parts = raw.replace('\\', '/').split('/')
    if parts[0] == '' or re.match(r'^[A-Za-z]:', parts[0]) or '..' in parts:
        return None
    parts = [p for p in parts if p not in ('', '.')]
    if not parts:
        return None
    root = os.path.realpath(base)
    target = os.path.realpath(os.path.join(root, *parts))
    try:
        if os.path.commonpath([root, target]) != root:
            return None
    except ValueError:
        return None
    return '/'.join(parts)


def resolve_track_path(base, name, label='path', *, allow_empty=False):
    """Resolves a track-relative path inside `base`, raising EntryError if it escapes the track folder."""
    rel = track_path(base, name, allow_empty=allow_empty)
    if rel is None:
        raise EntryError(f'{label}: {name!r} is outside the track folder')
    return os.path.join(base, rel) if rel else base


def model_path(src, name):
    """A model a models INI names (its FILE), as a path inside the track folder: '/' between its folders and no '.'
    steps. None for one outside the folder (an absolute path, a drive, a '..' step, or a link that leads out of it),
    which a mod has no reason to name and the converter never reads"""
    return track_path(src, name)


def on_disk(src, rel):
    """A path inside the track folder as the folder spells it, or None: Assetto Corsa runs on Windows, where a models
    INI's "Trees.KN5" opens trees.kn5, and some mods name their models in another case (93 in eight of the library's
    folders); on a disk that tells case apart the converter would miss them"""
    if os.path.exists(os.path.join(src, rel)):
        return rel if track_path(src, rel) is not None else None
    d, out = src, []
    for part in rel.split('/'):
        try:
            hit = next((n for n in sorted(os.listdir(d)) if n.lower() == part.lower()), None)
        except OSError:
            return None
        if hit is None:
            return None
        out.append(hit)
        d = os.path.join(d, hit)
    found = '/'.join(out)
    return found if track_path(src, found) is not None else None


def model_place(sec):
    """Where a models INI's MODEL_n puts its model: its POSITION (m) and ROTATION (degrees: heading, pitch, roll), each
    [x, y, z], 0 where a value isn't a number"""
    def vec(key):
        v = []
        for x in re.split(r'[,\s]+', sec.get(key, '0,0,0').strip())[:3]:
            try:
                v.append(float(x) if math.isfinite(float(x)) else 0.0)
            except ValueError:
                v.append(0.0)
        return (v + [0.0, 0.0, 0.0])[:3]
    return vec('POSITION'), vec('ROTATION')


def models(src, layout):
    """The KN5 models Assetto Corsa loads for the layout, notes on those left out, and the ones it moves. From
    models_<layout>.ini (or models.ini): every MODEL_n, those drawn where they were modelled in the list, those the INI
    moves or turns (a helicopter in the sky, a marshal by the track) among the placements, [{file, position, rotation}],
    each as often as the INI places it. No DYNAMIC_OBJECT_n (balloons and planes AC moves about), none from extension/
    (animated extension objects) and none outside the track folder (`model_path`). Without an INI, <folder>.kn5 as
    Assetto Corsa loads it, else every .kn5 in the folder. Returns (models, ini, notes, placements)"""
    notes = []
    missing = []
    placed = []
    ini = None
    for name in ([f'models_{layout}.ini'] if layout else []) + ['models.ini']:
        hit = on_disk(src, name)
        if hit and os.path.isfile(os.path.join(src, hit)):
            ini = hit
            break
    if ini:
        cp = read_ini(os.path.join(src, ini))
        out = []
        for sec in cp.sections():
            f = cp[sec].get('FILE', '').strip()
            if not f.lower().endswith('.kn5'):
                continue
            sec_upper = sec.upper()
            if sec_upper.startswith('DYNAMIC_OBJECT_'):
                if f'{f}: a moving object, left out' not in notes:
                    notes.append(f'{f}: a moving object, left out')
                continue
            if not sec_upper.startswith('MODEL_'):
                continue
            inside = model_path(src, f)
            if inside is None:
                notes.append(f'{f}: outside the track folder, left out')
                continue
            f = on_disk(src, inside) or inside
            if not os.path.exists(os.path.join(src, f)):
                notes.append(f'{f}: named in {ini} but not in the folder')
                missing.append(f)
                continue
            # Extension animated objects (helicopters, drones, flag marshals)
            if re.match(r'extension/', f, re.I):
                notes.append(f'{f}: animated extension object, left out')
                continue
            pos, rot = model_place(cp[sec])
            if any(abs(x) > 1e-6 for x in pos + rot):
                # One a paid mod has encrypted can't be read: left out, as before models were placed, rather than
                # refusing a circuit for a helicopter in its sky
                if encrypted_model(src, [f]):
                    note = f'{f}: placed by {ini}, but encrypted (some paid mods are): left out'
                    if note not in notes:
                        notes.append(note)
                elif {'file': f, 'position': pos, 'rotation': rot} not in placed:
                    placed.append({'file': f, 'position': pos, 'rotation': rot})
                continue
            if f not in out:
                out.append(f)
        # The circuit's own models missing: only a layout's extension objects (billboards) left, or the model
        # named after the track folder gone with most of the others, a few add-ons (marshals, cones) left. No road
        main = os.path.basename(os.path.normpath(src)).lower() + '.kn5'
        if missing and ((out and all(re.search(r'(^|/)extension/', f, re.I) for f in out))
                        or (any(os.path.basename(f).lower() == main for f in missing) and len(missing) > len(out) + len(placed))):
            raise EntryError(missing_refusal(src, ini, missing))
        if out or placed:
            return out, ini, notes, placed
        notes.append(f'{ini} names no model the converter can use')
    own = on_disk(src, os.path.basename(os.path.normpath(src)) + '.kn5')
    if own and os.path.isfile(os.path.join(src, own)):
        return [own], None, notes, []
    every = sorted((f for f in os.listdir(src) if f.lower().endswith('.kn5')), key=str.lower)
    if not every:
        raise EntryError(missing_refusal(src, ini, missing) if missing else stub_refusal(src))
    return every, None, notes, []


# A circuit's country or city when the mod doesn't say
UNKNOWN_PLACE = 'Unknown'
# The base game's own circuits, by folder: Kunos's original release (its packs' circuits all start with "ks_")
KUNOS_TRACKS = {'drift', 'imola', 'magione', 'monza', 'mugello', 'spa', 'trento-bondone'}


def kunos_folder(src):
    """Why a track folder is one of Kunos's own circuits by its name ("ks_…", or one of the base game's), or None"""
    folder = os.path.basename(os.path.normpath(src)).lower()
    if folder.startswith('ks_'):
        return f'"{folder}" is one of Kunos\'s own circuits (a "ks_" circuit from the game or its packs)'
    if folder in KUNOS_TRACKS:
        return f'"{folder}" is one of the base game\'s own circuits'
    return None


def kunos_circuit(src, ui, kn5_files):
    """Why a circuit is Kunos's own, or made of it, or None: its folder (`kunos_folder`), a model named "ks_…" in the
    folder or among the layout's, or a ui_track.json whose author or link names Kunos. Kunos's circuits convert from the
    player's own copy of Assetto Corsa, for that player alone: the credit is personal use whatever the settings say"""
    why = kunos_folder(src)
    if why:
        return why
    names = [f for f in sorted(os.listdir(src)) if f.lower().endswith('.kn5')] + list(kn5_files)
    own = next((f for f in names if os.path.basename(f).lower().startswith('ks_')), None)
    if own:
        return f'its model "{own}" is one of Kunos\'s own'
    if re.search(r'kunos|assettocorsa\.net', f"{text(ui.get('author'))} {text(ui.get('url'))}", re.I):
        return 'its ui_track.json names Kunos Simulazioni as the author'
    return None


def empty_model(path):
    """Whether a model is what an interrupted download or a full disk leaves: no bytes, or zeros where it starts"""
    with open(path, 'rb') as fh:
        head = fh.read(6)
    return len(head) < 6 or not any(head)


def encrypted_model(src, kn5_files):
    """Why the layout can't be read: an encrypted model among the ones it loads (some paid mods'), or None. One that an
    extension encrypted starts as a plain kn5 does, but is a decoy (`ext_encrypted_kn5`)"""
    for f in kn5_files:
        path = os.path.join(src, f)
        with open(path, 'rb') as fh:
            if fh.read(6) != b'sc6969':
                return f'its model "{f}" is encrypted (some paid mods are): it can\'t be read'
        if ext_encrypted_kn5(path):
            return (f'its model "{f}" is encrypted by an extension (some paid mods are): read by anything but '
                    'the extension it is a decoy, a shattered model in flat blue, so it can\'t be read')
    return None


_EXT_BLOCK = re.compile(rb'[a-z]{3}\.[\x20-\x7e]')


class _PastTheEnd(Exception):
    pass


def ext_encrypted_kn5(path):
    """Whether the kn5 at `path` is one an extension's KN5 encryption made: after its node tree, where a plain
    kn5 ends, come the named blocks holding the real model (`ver.<mesh>.x`, `tex.<texture>.d`, `met.user.a`,
    `acd.checksum.e`), and the kn5 before them is a decoy. Walked by seeking, reading only the records' heads (as
    scripts/cars/ac-car-info.ts `kn5Tail` does); a file the walk can't follow is not called encrypted"""
    size = os.path.getsize(path)
    with open(path, 'rb') as fh:
        pos = [6]

        def read(n):
            if n < 0 or pos[0] + n > size:
                raise _PastTheEnd
            fh.seek(pos[0])
            pos[0] += n
            return fh.read(n)

        def i32():
            return struct.unpack('<i', read(4))[0]

        def skip(n):
            if n < 0 or pos[0] + n > size:
                raise _PastTheEnd
            pos[0] += n

        def int_at(at):
            fh.seek(at)
            b = fh.read(4)
            return struct.unpack('<i', b)[0] if len(b) == 4 else -1

        # As scripts/cars/port_ac_car.py `_texture_record_at` and `_materials_at`
        def record_at(at):
            if at + 12 > size:
                return False
            flag, n = int_at(at), int_at(at + 4)
            if flag not in (0, 1) or not 0 < n <= 1024 or at + 12 + n > size:
                return False
            return 0 < int_at(at + 8 + n) <= size - (at + 12 + n)

        def materials_at(at):
            if at + 8 > size:
                return False
            n, k = int_at(at), int_at(at + 4)
            if n == 0:
                return True
            if not 0 < n < 100000 or not 0 < k <= 1024 or at + 12 + k > size:
                return False
            k2 = int_at(at + 8 + k)
            return 0 < k2 <= 256 and at + 12 + k + k2 <= size

        def node():
            kind = i32()
            skip(i32())
            children = i32()
            skip(1)
            if kind == 1:
                skip(64)
            elif kind in (2, 3):
                skip(3)
                if kind == 3:
                    for _ in range(i32()):
                        skip(i32())
                        skip(64)
                skip(i32() * (44 if kind == 2 else 76))
                skip(i32() * 2)
                skip(16)
                if kind == 2:
                    skip(17)
            else:
                raise _PastTheEnd
            for _ in range(children):
                node()

        try:
            if i32() > 5:
                i32()
            for _ in range(i32()):
                # An empty record some exporters write first: four zero bytes, counted as one of the textures
                o = pos[0]
                if not record_at(o) and int_at(o) == 0 and (record_at(o + 4) or materials_at(o + 4)):
                    skip(4)
                    continue
                i32()
                skip(i32())
                skip(i32())
            for _ in range(i32()):
                skip(i32())
                skip(i32())
                skip(6)
                for _ in range(i32()):
                    skip(i32())
                    skip(40)
                for _ in range(i32()):
                    skip(i32())
                    skip(4)
                    skip(i32())
            node()
            if size - pos[0] < 9:
                return False
            n = i32()
            if not 2 < n <= 1024 or pos[0] + n > size:
                return False
            return _EXT_BLOCK.match(read(n)) is not None
        except (_PastTheEnd, RecursionError, struct.error):
            return False


def surface_kind(key, sec):
    """What one of the mod's surfaces.ini keys is to the game, from its own values: 'pit', 'kerb', 'gravel', 'grass',
    'wall', 'road' or 'runoff'"""
    def num(k, d):
        try:
            return float(re.split(r'[\s;]', sec.get(k, str(d)).strip())[0])
        except (ValueError, IndexError):
            return d
    wav = sec.get('WAV', '').strip().lower()
    valid = num('IS_VALID_TRACK', 1) >= 1
    fr = num('FRICTION', 1.0)
    if num('IS_PITLANE', 0) >= 1:
        return 'pit'
    if re.search(r'KERB|CURB|RUMBLE|CUBE|CORDOL|VIBREUR', key) or (valid and 'kerb' in wav):
        return 'kerb'
    if re.search(r'SAND|GRAVEL', key) or 'sand' in wav or num('DAMPING', 0) >= 0.05:
        return 'gravel'
    if re.search(r'GRASS|ROCK|DIRT|FOREST|TERRAIN|MUD|SOIL', key) or 'grass' in wav:
        return 'grass'
    if re.search(r'WALL|FENCE|BARRIER|ARMCO', key):
        return 'wall'
    # Astroturf and dirt crossings sound as what they are: driven as run-off whatever their grip
    if 'extraturf' in wav or 'dirt' in wav:
        return 'runoff'
    if valid and fr >= 0.9:
        return 'road'
    # Paved ground off the lap (OFFTRACK, RESTRICTED), or a low-grip surface that still counts as track
    if fr >= 0.8 or valid:
        return 'runoff'
    return 'grass'


def surface_overrides(data_dir, classify):
    """`physicsNodeOverrides` for the mod's own surface keys: each key `classify` (the porter's shared names, which read
    a physics mesh named `1<KEY>...`) doesn't know, as its surfaces.ini values say. A key the shared names call a kerb
    but whose values say otherwise (astroturf painted past the kerbs, CARPET) is read the mod's way, before the shared
    names. Returns (overrides, read them first, notes)"""
    cp = read_ini(os.path.join(data_dir, 'surfaces.ini'))
    found = []
    first = False
    notes = []
    for sec in cp.sections():
        key = cp[sec].get('KEY', '').strip().upper()
        if not key or not re.fullmatch(r'[\w\-.]+', key):
            continue
        shared = classify('1' + key)
        own = surface_kind(key, cp[sec])
        why = (f"FRICTION {cp[sec].get('FRICTION', '1').split(';')[0].strip()}, "
               f"IS_VALID_TRACK {cp[sec].get('IS_VALID_TRACK', '1').split(';')[0].strip()}")
        if shared is None:
            found.append((key, own))
            notes.append(f'{key} → {own} ({why})')
        elif shared == 'kerb' and own != 'kerb':
            found.append((key, own))
            first = True
            notes.append(f'{key} → {own}, not kerb ({why})')
    # Longer keys first, so CONCRETE_OFF is matched before CONCRETE
    found.sort(key=lambda kv: -len(kv[0]))
    overrides = [[rf'^\d+_?{re.escape(k)}', c] for k, c in found]
    overrides.append([COLLISION_NODES, 'wall'])
    return overrides, first, notes


def surface_keys(data_dir):
    """The mod's surface keys (data/surfaces.ini), each as [key, whether it counts as track, whether it is the pit lane]:
    the surfaces a course may run on when its grip reads as run-off's (a wet layout) or its name as grass (a
    rallycross's dirt), for the porter to drive as road where the layout's own AI lane runs on them"""
    cp = read_ini(os.path.join(data_dir, 'surfaces.ini'))
    out = []
    for sec in cp.sections():
        key = cp[sec].get('KEY', '').strip().upper()
        if not key or not re.fullmatch(r'[\w\-.]+', key):
            continue
        flags = []
        for k, d in (('IS_VALID_TRACK', '1'), ('IS_PITLANE', '0')):
            try:
                flags.append(float(re.split(r'[\s;]', cp[sec].get(k, d).strip() or d)[0]) >= 1)
            except ValueError:
                flags.append(d == '1')
        out.append([key] + flags)
    return out


def text_files(src, layout):
    out = []
    for d in [src] + ([os.path.join(src, layout)] if layout else []):
        for f in sorted(os.listdir(d)):
            if TEXT_FILE.match(f) and os.path.isfile(os.path.join(d, f)) and os.path.getsize(os.path.join(d, f)) < 512_000:
                out.append(os.path.join(d, f))
    return out


def read_text(path):
    raw = open(path, 'rb').read()
    for enc in ('utf-8-sig', 'utf-16') if raw[:2] in (b'\xff\xfe', b'\xfe\xff') else ('utf-8-sig', 'cp1252'):
        try:
            return raw.decode(enc).replace('\r', '')
        except UnicodeDecodeError:
            continue
    return raw.decode('latin-1').replace('\r', '')


def readme_facts(paths):
    """From a mod's readme and licence files: the authors named on their own lines or as "made by …" (its licence and
    terms are the mod tool's to read)"""
    authors = []
    for p in paths:
        lines = read_text(p).split('\n')
        for i, line in enumerate(lines[:400]):
            s = line.strip()
            if not s:
                continue
            if i < 80:
                m = AUTHOR_LINE.match(s)
                names = [m.group(1)] if m else [mm.group(1) for mm in MADE_BY.finditer(s)]
                for n in names:
                    # The name alone: not its role, a note in brackets or what follows a comma
                    n = re.split(r'\s{2,}|\t|\s*[(\[,;]|\s[-–]\s', n.strip())[0].strip(' .:-')
                    if 2 <= len(n) <= 60 and n.lower() not in (a.lower() for a in authors):
                        authors.append(n)
    return authors


def hillclimb_markers(src):
    """The model holding a hill climb's start and finish gates (AC_AB_START_* / AC_AB_FINISH_*): AC.kn5 in most, else
    the smallest that has them"""
    cands = sorted((f for f in os.listdir(src) if f.lower().endswith('.kn5')),
                   key=lambda f: (f.lower() != 'ac.kn5', os.path.getsize(os.path.join(src, f))))
    for f in cands:
        if os.path.getsize(os.path.join(src, f)) > 200_000_000:
            continue
        data = open(os.path.join(src, f), 'rb').read()
        if b'AC_AB_START' in data and b'AC_AB_FINISH' in data:
            return f
    return None


def circuit_type(ui):
    words = ' '.join([text(ui.get('tags')), text(ui.get('run'))]).lower()
    if re.search(r'hill ?climb|\ba2b\b|point[- ]to[- ]point', words):
        return 'hillclimb'
    if re.search(r'\bstreet', words):
        return 'street'
    if re.search(r'\boval\b', words):
        return 'oval'
    return None


def common_prefix(names):
    """The words every layout's name starts with ("VIR" of "VIR Full Course" and "VIR North Course")"""
    split = [n.split() for n in names if n]
    if len(split) < 2:
        return ''
    out = []
    for words in zip(*split):
        if len({w.lower() for w in words}) != 1:
            break
        out.append(words[0])
    return ' '.join(out).strip(' -–:|/')


def folded(s):
    """Letters and digits alone, lower case, accents taken off: how a name is held against a folder's"""
    s = unicodedata.normalize('NFKD', s)
    return re.sub(r'[^a-z0-9]', '', ''.join(c for c in s if not unicodedata.combining(c)).lower())


def folder_words(folder):
    """A track folder's name as words: "g333_sachsenring_2022" → g, 333, sachsenring, 2022"""
    return [w for w in re.split(r'[^a-z0-9]+|(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])', folded_spaced(folder)) if w]


def folded_spaced(s):
    s = unicodedata.normalize('NFKD', s)
    return ''.join(c for c in s if not unicodedata.combining(c)).lower()


def venue_name(folder, found, names):
    """The circuit's name in the game for a mod with several layouts: the same for every layout, so that the game shows
    them on one card. The words every layout's name starts with ("VIR"); else the words of a layout's name that are the
    track folder's ("Nürburgring" of fn_nurburgring, "Le Mans" of sx_lemans), those most layouts' names hold first;
    else the folder's name"""
    given = [names[x] for x in found if names[x]]
    shared = common_prefix(given)
    if len(shared) >= 3:
        return shared
    words = folder_words(folder)
    joins = {''.join(words[i:j]) for i in range(len(words)) for j in range(i + 1, len(words) + 1)}
    best = None
    for name in given:
        ws = name.split()
        for i in range(len(ws)):
            for j in range(i + 1, len(ws) + 1):
                span = ' '.join(ws[i:j]).strip(' -–:|/(),')
                key = folded(span)
                if len(key) < 3 or key not in joins or key.isdigit():
                    continue
                count = sum(1 for n in given if key in folded(n))
                score = (count, len(key))
                if best is None or score > best[0]:
                    best = (score, span)
    if best:
        return best[1]
    return humanise(folder)


def layout_label(lay, own, venue, folder):
    """A layout's name under the circuit's (`venue_name`): the rest of its own name ("North Course" of "VIR North
    Course"), its whole name when it doesn't start with the circuit's, else its folder's words"""
    if own:
        if folded(own).startswith(folded(venue)) and own.lower().startswith(venue.lower()):
            rest = own[len(venue):].strip(' -–:|/,')
            if rest.startswith('(') and rest.endswith(')') and rest.count('(') == 1:
                rest = rest[1:-1].strip()
            if rest:
                return rest
        elif folded(own) != folded(venue):
            return own
    return layout_words(lay) if lay else 'Full circuit'


def layout_labels(folder, found, names, venue):
    """Every layout's name under the circuit's, none the same: a name two layouts share gets the folder's words of the
    second ("Grand Prix 2020 (F1 2024)")"""
    out = {}
    seen = set()
    for lay in found:
        label = layout_label(lay, names[lay], venue, folder)
        if label.lower() in seen:
            label = f'{label} ({layout_words(lay) if lay else "track folder"})'
        seen.add(label.lower())
        out[lay] = label
    return out


def track_folder(src, layout=None):
    """The track folder a player's folder holds, and the layout it names: the folder itself; else the one folder in it
    that is a track folder (an archive unpacked into a folder of its own, or with content/tracks/<circuit> in it); else,
    for a layout's own folder (its ai/ and data/ without models), the track folder holding it and that layout"""
    if has_models(src) or layouts(src):
        return src, layout
    inner = os.path.join(src, 'content', 'tracks')
    for root in (inner, src):
        if os.path.isdir(root):
            # Not extension/: an extension's objects for a circuit installed separately (not_a_circuit says so)
            subs = [os.path.join(root, d) for d in os.listdir(root)
                    if os.path.isdir(os.path.join(root, d)) and d.lower() != 'extension']
            cands = [d for d in subs if has_models(d)]
            if len(cands) == 1:
                return cands[0], layout
    parent = os.path.dirname(os.path.normpath(src))
    lay = os.path.basename(os.path.normpath(src))
    if (layout is None and parent and parent != src and os.path.isdir(parent) and has_models(parent)
            and (os.path.isdir(os.path.join(src, 'ai')) or os.path.isdir(os.path.join(src, 'data')))
            and lay in layouts(parent)):
        return parent, lay
    return src, layout


def deep_merge(base, over):
    out = dict(base)
    for k, v in over.items():
        out[k] = deep_merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def validate_settings_paths(src, cfg):
    """Validates every track-relative path field in `cfg` (including `--settings` overrides) against `src`."""
    if 'layout_dir' in cfg:
        resolve_track_path(src, cfg['layout_dir'], 'layout_dir', allow_empty=True)
    for key in ('models_ini', 'driftingObjects', 'markersKn5', 'skinDir'):
        val = cfg.get(key)
        if val is not None and val is not False:
            resolve_track_path(src, val, key)
    kn5_files = cfg.get('kn5_files')
    if kn5_files is not None:
        if not isinstance(kn5_files, list):
            raise EntryError('kn5_files: must be a list of paths inside the track folder')
        for f in kn5_files:
            resolve_track_path(src, f, 'kn5_files')
    placements = cfg.get('kn5Placements')
    if placements is not None:
        if not isinstance(placements, list):
            raise EntryError('kn5Placements: must be a list of placement objects')
        for pl in placements:
            if not isinstance(pl, dict):
                raise EntryError(f'kn5Placements: invalid entry {pl!r}')
            resolve_track_path(src, pl.get('file'), 'kn5Placements')
    extra_models = cfg.get('extraModels')
    if extra_models is not None:
        if not isinstance(extra_models, list):
            raise EntryError('extraModels: must be a list of model objects')
        for spec in extra_models:
            if not isinstance(spec, dict):
                raise EntryError(f'extraModels: invalid entry {spec!r}')
            resolve_track_path(src, spec.get('kn5'), 'extraModels')
    emissive = cfg.get('nightEmissiveMaterials')
    if isinstance(emissive, (list, tuple)):
        for rule in emissive:
            spec = rule if isinstance(rule, dict) else (
                rule[1] if isinstance(rule, (list, tuple)) and len(rule) == 2 and isinstance(rule[1], dict) else None
            )
            if spec and 'emissiveMap' in spec:
                emap = spec['emissiveMap']
                if emap not in (None, False, '', 'diffuse', 'txEmissive'):
                    resolve_track_path(src, emap, 'nightEmissiveMaterials.emissiveMap')


def auto_entry(tid, src, layout=None, settings=None, classify=lambda name: None):
    """The AC_TRACKS entry of the mod in `src` (its track folder), read from the mod, with the overrides in `settings`
    (a JSON file) merged over it. `classify` is the porter's shared surface names (port_ac_track.classify_physics_node).
    The entry's `_auto` holds what the porter doesn't read: where each value came from, the layouts, the models"""
    src = os.path.abspath(os.path.expanduser(src))
    if not os.path.isdir(src):
        raise EntryError(f'{src}: not a folder')
    src, layout = track_folder(src, layout)
    lay, found, ui_names = pick_layout(src, layout)
    folder = os.path.basename(os.path.normpath(src))
    layout_path = os.path.join(src, lay) if lay else src
    ui_path = ui_file(src, lay)
    ui = (read_json(ui_path) if ui_path else None) or {}
    ui_rel = os.path.relpath(ui_path, src) if ui_path else None
    facts = []

    def note(key, value, where):
        facts.append({'key': key, 'value': value, 'from': where})
        return value

    def from_ui(key, field, fallback, why, conv=text):
        v = conv(ui.get(field)) if ui.get(field) not in (None, '') else None
        if v:
            return note(key, v, ui_rel)
        return note(key, fallback, f'guessed: {why}')

    cfg = {'folder': folder, 'layout_dir': lay}
    kn5, ini, model_notes, placed = models(src, lay)
    empty = next((f for f in kn5 if empty_model(os.path.join(src, f))), None)
    if empty:
        raise EntryError(f'its model "{empty}" is an empty file: the mod\'s download or its unpacking was cut short, so get it again')
    locked = encrypted_model(src, kn5)
    if locked:
        raise EntryError(f'refused: {locked}. An encrypted model can\'t be converted.')
    kunos = kunos_circuit(src, ui, kn5)
    cfg['models_ini'] = None
    cfg['kn5_files'] = note('kn5_files', kn5, ini or ('the folder\'s own model' if len(kn5) == 1 and kn5[0].lower() == folder.lower() + '.kn5' else 'every model in the folder'))
    # The models the INI moves or turns, drawn (and driven, where they are physics surfaces) where the game puts them
    if placed:
        cfg['kn5Placements'] = placed

    # The name: a mod with several layouts gives every layout one name (`venue_name`), so that the game shows them on
    # one card, and each its own layout name under it
    own_name = text(ui.get('name'), 80)
    if len(found) > 1:
        venue = venue_name(folder, found, ui_names)
        label = layout_labels(folder, found, ui_names, venue)[lay]
        given = plain_name(own_name)
        cfg['name'] = note('name', venue, f'{ui_rel}, the name of the circuit every layout shares' if ui_rel
                           else 'guessed: the track folder\'s name')
        cfg['layout'] = (note('layout', label, ui_rel) if given and label in given
                         else note('layout', label, 'guessed: the layout\'s folder'))
    else:
        cfg['name'] = (note('name', own_name, ui_rel) if own_name
                       else note('name', humanise(folder), 'guessed: the track folder\'s name'))
        cfg['layout'] = note('layout', 'Full circuit', 'guessed: the mod has one layout')

    def place(field):
        v = text(ui.get(field), 60)
        return COUNTRIES.get(v.lower(), v) if field == 'country' else v

    # A package's circuit must name both (mod-manifest.ts): "Unknown" when the mod doesn't, rather than a refusal at the
    # end of a build of several minutes. A mod's layouts share the place most of them give (the game groups a mod's
    # layouts by name and country)
    for field in ('country', 'city'):
        v = place(field)
        if len(found) > 1:
            said = [x for x in (COUNTRIES.get(t.lower(), t) if field == 'country' else t
                                for t in (text((read_json(ui_file(src, o)) or {}).get(field), 60)
                                          for o in found if ui_file(src, o))) if x]
            common = max(said, key=said.count) if said else ''
            if common and common != v:
                cfg[field] = note(field, common, 'the layouts\' ui_track.json (the place most of them give)')
                continue
        cfg[field] = (note(field, v, ui_rel) if v else note(field, UNKNOWN_PLACE, 'guessed: the mod doesn\'t say'))
    cfg['baseAltitudeM'] = note('baseAltitudeM', 0, 'guessed: the mod doesn\'t say (it sets the air density)')
    cfg['pitboxes'] = from_ui('pitboxes', 'pitboxes', DEFAULT_PITBOXES, 'the mod doesn\'t say', as_int)

    kind = circuit_type(ui)
    if kind:
        cfg['type'] = note('type', kind, f'{ui_rel} (tags)')
    if kind == 'hillclimb':
        markers = hillclimb_markers(src)
        cfg['pointToPoint'] = True
        if markers:
            cfg['markersKn5'] = note('markersKn5', markers, 'the model holding AC_AB_START and AC_AB_FINISH')
        else:
            # No gates to run between: the porter runs from the AI lane's start to its end, or, when the lane closes
            # on itself, builds a closed circuit (port_ac_track.mod_lane_course)
            note('pointToPoint', True, 'guessed: no model holds the start and finish gates (AC_AB_START, '
                 'AC_AB_FINISH), so the AI lane\'s ends, or a closed circuit if it is a loop')
        for k, v in HILLCLIMB.items():
            cfg[k] = note(k, v, 'guessed: as the hill climbs the game has')

    overrides, first, surface_notes = surface_overrides(os.path.join(layout_path, 'data'), classify)
    cfg['physicsNodeOverrides'] = overrides
    if first:
        cfg['physicsOverridesFirst'] = True
    note('physicsNodeOverrides', surface_notes or ['the shared surface names'], os.path.join(lay, 'data', 'surfaces.ini') if lay else 'data/surfaces.ini')
    cfg['hideTextures'] = note('hideTextures', AC_GAME_TEXTURES, "guessed: Assetto Corsa's own crew, marshals and props")
    cfg['modelledKerbs'] = note('modelledKerbs', True, "guessed: keep the mod's own kerb shapes")

    # The credit: ui_track.json's author, else the readme's. The licence is the mod tool's to decide (see above): until
    # it does, the circuit is for personal use only
    authors = readme_facts(text_files(src, lay))
    author = text(ui.get('author'), 80)
    if author:
        note('credit.author', author, ui_rel)
    elif authors:
        author = note('credit.author', text(', '.join(authors), 80), 'guessed: the readme')
    elif kunos:
        author = note('credit.author', 'Kunos Simulazioni', f'guessed: {kunos}')
    else:
        author = note('credit.author', 'Unknown', 'guessed: the mod doesn\'t say')
    url = text(ui.get('url')) or None
    if url and not re.match(r'^https?://', url):
        url = None
    version = text(ui.get('version'), 32) or None
    cfg['credit'] = {
        'title': text(ui.get('name'), 80) or cfg['name'],
        'author': author,
        'url': note('credit.url', url, ui_rel) if url else None,
        'short': None,
        'license': 'unknown',
        'licenseUrl': None,
        'note': PERSONAL_USE_NOTE,
    }
    if version:
        note('version', version, ui_rel)

    desc = text(ui.get('description'), 600)
    if len(desc.split()) >= 6 and desc.lower() != own_name.lower():
        cfg['description'] = note('description', desc, ui_rel)
    else:
        where = ', '.join(x for x in (cfg['city'], cfg['country']) if x and x != UNKNOWN_PLACE)
        by = f"{author}'s" if author != 'Unknown' else 'an'
        cfg['description'] = note('description', f"{cfg['name']}, {cfg['layout']}{f' ({where})' if where else ''}, "
                                                 f'converted from {by} Assetto Corsa mod.', 'guessed: the mod\'s is only its name')

    # A modder's overrides, merged over all of it
    overrides_json = {}
    if settings:
        try:
            overrides_json = json.load(open(settings, encoding='utf-8'))
        except (OSError, ValueError) as e:
            raise EntryError(f'{settings}: {e}')
        if not isinstance(overrides_json, dict):
            raise EntryError(f'{settings}: not a JSON object of settings')
        cfg = deep_merge(cfg, {k: v for k, v in overrides_json.items() if not k.startswith('_')})
    if cfg.get('lineMarginM') is not None:
        lm = cfg['lineMarginM']
        if isinstance(lm, bool) or not isinstance(lm, (int, float)) or not math.isfinite(lm) or lm < 0:
            prefix = f'{settings}: ' if settings else ''
            raise EntryError(f'{prefix}lineMarginM must be a finite non-negative number, got {lm!r}')
    validate_settings_paths(src, cfg)
    own_credit = overrides_json.get('credit') if isinstance(overrides_json.get('credit'), dict) else {}

    cfg['base_dir'] = src
    cfg['_auto'] = {
        'id': tid,
        'src': src,
        'layouts': found,
        'facts': facts,
        # What the modder's settings set, by key (`credit.<key>` for the credit's)
        'overridden': sorted([k for k in overrides_json if not k.startswith('_') and k != 'credit']
                             + [f'credit.{k}' for k in own_credit]),
        'models': model_notes,
        # The models the INI moves or turns (`kn5Placements`), one note a file: "<file>: placed by <ini> (<n> times)"
        'placed': [f'{f}: placed by {ini}' + (f' ({n} times)' if n > 1 else '')
                   for f, n in ((f, sum(p['file'] == f for p in placed)) for f in dict.fromkeys(p['file'] for p in placed))],
        'uiLengthM': length_m(ui.get('length')),
        # Why the circuit is Kunos's own (`kunos_circuit`): converted for the player's own use only
        'kunos': kunos,
        'version': version,
        # The files that may hold the layout's AI lane, the best first (`lane_candidates`), in its folder; then the other
        # layouts', in the track folder, for a layout with none the porter can use
        'lanes': lane_candidates(src, lay),
        'otherLanes': [f'{o}/{c}' if o else c for o in found if o != lay for c in lane_candidates(src, o)],
        'layoutKey': layout_key(lay, folder),
        'surfaceKeys': surface_keys(os.path.join(layout_path, 'data')),
    }
    return cfg


def lane_shape(src, lay):
    """The layout's AI lane (its first candidate) as about 512 (x, z) points and its length, or None when it has none
    that reads as a lane"""
    lanes = lane_candidates(src, lay)
    if not lanes:
        return None
    path = os.path.join(src, lay, lanes[0]) if lay else os.path.join(src, lanes[0])
    try:
        with open(path, 'rb') as fh:
            data = fh.read()
        if data[:2] == b'PK':
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                name = next((n for n in z.namelist() if n.lower().endswith('.ai')), None)
                if name is None:
                    return None
                data = z.read(name)
        _, n, _, _ = struct.unpack_from('<4i', data, 0)
        if n < 20 or len(data) < 16 + n * 20:
            return None
        step = max(1, n // 512)
        pts = [struct.unpack_from('<3f', data, 16 + i * 20) for i in range(0, n, step)]
    except (OSError, struct.error, zipfile.BadZipFile, zlib.error, RuntimeError, EOFError):
        return None
    xz = [(p[0], p[2]) for p in pts]
    if not all(math.isfinite(v) for p in xz for v in p):
        return None
    length = sum(math.dist(a, b) for a, b in zip(xz, xz[1:]))
    return xz, length


def same_lane(a, b, tol_m=2.0):
    """Whether two lanes (`lane_shape`) run the same road the same way round: lengths within 1 %, and every few points
    of one within `tol_m` of the other and heading the same way (a reverse layout is a circuit of its own)"""
    (pa, la), (pb, lb) = a, b
    if abs(la - lb) > 0.01 * max(la, lb) or len(pa) < 3 or len(pb) < 3:
        return False
    for i in range(0, len(pa) - 1, 4):
        p = pa[i]
        j = min(range(len(pb)), key=lambda k: math.dist(p, pb[k]))
        if math.dist(p, pb[j]) > tol_m:
            return False
        j1 = min(j + 1, len(pb) - 1)
        j0 = j1 - 1
        da = (pa[i + 1][0] - p[0], pa[i + 1][1] - p[1])
        db = (pb[j1][0] - pb[j0][0], pb[j1][1] - pb[j0][1])
        if da[0] * db[0] + da[1] * db[1] < 0:
            return False
    return True


def lane_signature(src, lay, kn5):
    """What makes two layouts the same circuit: an AI lane on the same road (`same_lane`), drawn with the same models:
    a wet copy or a "rare" copy of a layout, whose lane differs only in its speeds"""
    shape = lane_shape(src, lay)
    return None if shape is None else (tuple(sorted(f.lower() for f in kn5)), shape)


def all_entries(tid, src, layout=None, settings=None, classify=lambda name: None):
    """Every layout's entry of the mod in `src` (`--entries-only`), or the one `layout` names: each `{"layout": folder,
    "key": its name in the list (`layout_key`), "entry": …}`, or `"error"` for a layout that can't be read, or
    `"sameAs"` for one that is another layout again (`lane_signature`: a wet or a "rare" copy), which isn't converted
    twice. A refusal (an encrypted model) refuses the whole mod. Returns {"src", "layouts": the
    layouts' keys, folders and names, "entries"}"""
    src = os.path.abspath(os.path.expanduser(src))
    if not os.path.isdir(src):
        raise EntryError(f'{src}: not a folder')
    src, layout = track_folder(src, layout)
    found = layouts(src)
    if not found:
        raise EntryError(not_a_circuit(src))
    names = layout_names(src, found)
    folder = os.path.basename(os.path.normpath(src))
    if layout is not None:
        hit = match_layout(src, found, names, layout)
        if hit is None:
            raise EntryError(f'no layout "{layout}" in {src}. ' + layout_list(src, found, names))
        wanted = [hit]
    else:
        wanted = found
    out = []
    seen = {}
    for lay in wanted:
        row = {'layout': lay, 'key': layout_key(lay, folder)}
        try:
            cfg = auto_entry(tid, src, lay, settings, classify)
        except EntryError as e:
            if str(e).startswith('refused: '):
                raise
            row['error'] = str(e)
            out.append(row)
            continue
        sig = lane_signature(src, lay, cfg['kn5_files']) if layout is None else None
        twin = next((other for other, (kn5, shape) in seen.items()
                     if sig is not None and kn5 == sig[0] and same_lane(shape, sig[1])), None)
        if twin is not None:
            row['sameAs'] = twin
        else:
            if sig is not None:
                seen[lay] = sig
            row['entry'] = cfg
        out.append(row)
    return {
        'src': src,
        'layouts': [{'layout': lay, 'key': layout_key(lay, folder), 'name': names[lay]} for lay in found],
        'entries': out,
    }


def report(cfg, log=print):
    """Prints the entry read from the mod: each value with where it came from, the guessed ones marked"""
    a = cfg['_auto']
    over = list(a['overridden'])

    def value(key):
        v = cfg
        for part in key.split('.'):
            v = v.get(part) if isinstance(v, dict) else None
        return v

    def row(mark, key, v, where):
        shown = '; '.join(map(str, v)) if isinstance(v, list) else str(v)
        if len(shown) > 60:
            shown = shown[:57] + '...'
        log(f'    {mark:8s} {key:22s} {shown:60s} {where}')

    log(f"  the circuit's settings, read from the mod ({a['src']}):")
    for f in a['facts']:
        if f['key'] in over:
            continue
        guessed = f['from'].startswith('guessed: ')
        if f['key'] == 'physicsNodeOverrides':
            row('read', 'surfaces', '', f['from'])
            for n in f['value']:
                log(f'{"":34s}{n}')
            continue
        row('GUESSED' if guessed else 'read', f['key'], f['value'], f['from'].removeprefix('guessed: '))
    for key in over:
        row('yours', key, value(key), 'your settings')
    for n in a['models']:
        log(f'    models: {n}')
    for n in a.get('placed', ()):
        log(f'    models: {n}')
    log('    (override any of these: --settings <file.json>, e.g. {"baseAltitudeM": 120, "credit": {"license": "…"}})')
