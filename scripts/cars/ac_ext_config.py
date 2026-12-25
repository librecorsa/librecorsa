"""Assetto Corsa car extension config parser, preprocessor, and GLB FX manifest builder.

Reads `extension/ext_config.ini`, `skins/<skin>/ext_config.ini`, and stock car data files
(`lights.ini`, `flames.ini`, `wing_animations.ini`, `animations/*.ksanim`) and produces:
  1. Model replacements (`[MODEL_REPLACEMENT_*]`) and synthesized `[EXTRA_SHAPE_*]` mesh nodes.
  2. Material/shader replacements (`[SHADER_REPLACEMENT_*]`, `[MATERIAL_ADJUSTMENT_*]`, paint/glass templates).
  3. Tyre compound mesh/texture overrides (`[TYRES_FX*]`).
  4. A JSON-serializable `extFx` dict matching `CarExtFx` (version: 1) in
     `src/lib/render/car-ext-fx-types.ts`, attached to the ported GLB's `CAR.extras.extFx`.
  5. Preserved GLB node/material lists and glTF 2.0 `animations` clips exported from `.ksanim` files.
"""

from __future__ import annotations

import configparser
import math
import os
import re
import struct
from dataclasses import dataclass, field
from typing import Any, Callable

import numpy as np

# ---------------------------------------------------------------------------------------------------------------------
# Built-in standard car extension templates, defaults, and emissive mixins
# ---------------------------------------------------------------------------------------------------------------------

BUILTIN_DEFAULTS: dict[str, str] = {
    'CarPaintMaterial': '',
    'CarPaintVersion': '6',
    'CarPaintExtra': '0',
    'CarPaintDiffuse': '1',
    'CarPaintSpecular': '1',
    'CarPaintFresnelC': '0.04',
    'CarPaintFresnelMax': '1.0',
    'CarPaintFlakes': '0.35',
    'GlassMaterial': '',
    'InteriorMaterial': '',
    'LicensePlateMaterial': '',
    'DigitalScreenMaterial': '',
}

# Built-in material / paint / glass / screen templates
BUILTIN_TEMPLATES: dict[str, dict[str, Any]] = {
    'Material_CarPaint': {
        '_fx_kind': 'carpaint_metallic',
        'MATERIALS': '$CarPaintMaterial',
        'FresnelC': '0.04',
        'FresnelMax': '1.0',
        'ClearCoatThickness': '0.9',
        'ClearCoatRoughness': '0.06',
        'FlakesK': '0.35',
        'FlakesScale': '1.0',
        'BrightnessAdjustment': '1.0',
        'SpecularBase': '0.8, 70',
    },
    'Material_CarPaint_Solid': {
        '_extends': 'Material_CarPaint',
        '_fx_kind': 'carpaint_solid',
        'FlakesK': '0.0',
        'ClearCoatThickness': '0.85',
        'ClearCoatRoughness': '0.06',
    },
    'Material_CarPaint_Metallic': {
        '_extends': 'Material_CarPaint',
        '_fx_kind': 'carpaint_metallic',
        'FlakesK': '0.55',
        'ClearCoatSpecular': 'COLORED',
        'ColoredSpecular': '0.35',
        'BrightnessAdjustment': '0.82',
    },
    'Material_CarPaint_Chrome': {
        '_extends': 'Material_CarPaint',
        '_fx_kind': 'carpaint_chrome',
        'FlakesK': '0.0',
        'FresnelC': '0.85',
        'FresnelMax': '1.0',
        'ClearCoatThickness': '0.95',
        'ClearCoatRoughness': '0.04',
        'ClearCoatSpecular': 'COLORED',
        'ColoredSpecular': '1.0',
        'BrightnessAdjustment': '0.25',
    },
    'Material_CarPaint_Pearl': {
        '_extends': 'Material_CarPaint',
        '_fx_kind': 'carpaint_pearl',
        'FlakesK': '0.45',
        'Iridescence': '0.65',
        'ClearCoatThickness': '0.92',
        'ClearCoatRoughness': '0.05',
        'ColoredSpecular': '0.4',
    },
    'Material_CarPaint_Matte': {
        '_extends': 'Material_CarPaint',
        '_fx_kind': 'carpaint_matte',
        'FlakesK': '0.1',
        'FresnelC': '0.02',
        'FresnelMax': '0.18',
        'ClearCoatThickness': '0.0',
        'ClearCoatRoughness': '0.55',
        'SpecularBase': '0.35, 18',
    },
    'Material_CarPaint_Chameleon': {
        '_extends': 'Material_CarPaint',
        '_fx_kind': 'carpaint_chameleon',
        'FlakesK': '0.5',
        'Iridescence': '0.9',
        'ClearCoatThickness': '0.92',
        'ClearCoatRoughness': '0.05',
        'ClearCoatSpecular': 'COLORED',
        'ColoredSpecular': '0.6',
    },
    'Material_CarPaint_Flakes': {
        '_extends': 'Material_CarPaint',
        '_fx_kind': 'carpaint_metallic',
        'FlakesK': '0.85',
        'FlakesScale': '1.5',
        'ClearCoatThickness': '0.9',
        'ClearCoatRoughness': '0.06',
        'ColoredSpecular': '0.45',
    },
    'Material_CarPaint_Rainbow': {
        '_extends': 'Material_CarPaint',
        '_fx_kind': 'carpaint_rainbow',
        'FlakesK': '0.5',
        'Iridescence': '1.0',
        'ClearCoatThickness': '0.92',
        'ClearCoatRoughness': '0.05',
        'ClearCoatSpecular': 'COLORED',
        'ColoredSpecular': '0.7',
    },
    'Material_Glass': {
        '_fx_kind': 'glass',
        'MATERIALS': '$GlassMaterial',
        'Opacity': '0.35',
        'ReflectionBoost': '0.35',
    },
    'Material_PhotoelasticGlass': {
        '_extends': 'Material_Glass',
        '_fx_kind': 'photoelastic_glass',
        'Iridescence': '0.45',
        'ReflectionBoost': '0.45',
    },
    'Material_InteriorPBR': {'_fx_kind': 'pbr_interior', 'MATERIALS': '$InteriorMaterial'},
    'Material_InteriorPBRDetail': {'_fx_kind': 'pbr_interior', 'MATERIALS': '$InteriorMaterial'},
    'Material_InteriorPBRTopLayer': {'_fx_kind': 'pbr_interior', 'MATERIALS': '$InteriorMaterial'},
    'Material_Carbon': {'_fx_kind': 'pbr_interior'},
    'Material_CarbonDetail': {'_fx_kind': 'pbr_interior'},
    'Material_Leather': {'_fx_kind': 'pbr_interior'},
    'Material_LeatherPBR': {'_fx_kind': 'pbr_interior'},
    'Material_Alcantara': {'_fx_kind': 'pbr_interior'},
    'Material_Fabric': {'_fx_kind': 'pbr_interior'},
    'Material_Plastic': {'_fx_kind': 'pbr_interior'},
    'Material_Metal': {'_fx_kind': 'pbr_interior'},
    'Material_DigitalScreen': {'_fx_kind': 'digital_screen', 'MATERIALS': '$DigitalScreenMaterial'},
    'Material_LicensePlate': {'_fx_kind': 'license_plate', 'MATERIALS': '$LicensePlateMaterial'},
    'gt3_exhaust_glow': {'_fx_kind': 'exhaust_heating'},
    'DisplayShape': {'_display_kind': 'custom'},
    'Navigator': {'_display_kind': 'navigator'},
    'Navigator_Simple': {'_display_kind': 'navigator'},
    'Navigator_Map': {'_display_kind': 'navigator'},
    'Navigator_Modern': {'_display_kind': 'navigator', 'Theme': 'modern'},
    'Navigator_Classic': {'_display_kind': 'navigator', 'Theme': 'classic'},
    'Navigator_AndroidAuto': {'_display_kind': 'android_auto', 'Theme': 'dark'},
}

# Built-in custom emissive mixins (`common/custom_emissive.ini`)
BUILTIN_EMISSIVE_MIXINS: dict[str, dict[str, Any]] = {
    'headlights': {'source': 'headlights', 'role': 'front', 'color': [1.0, 0.96, 0.88]},
    'lowbeams': {'source': 'low_beam', 'role': 'front', 'color': [1.0, 0.96, 0.88]},
    'highbeams': {'source': 'high_beam', 'role': 'front', 'color': [1.0, 0.98, 0.94]},
    'parkinglights': {'source': 'parking', 'role': 'front', 'color': [1.0, 0.92, 0.78]},
    'daytimerunninglights': {'source': 'always', 'role': 'front', 'color': [1.0, 0.98, 0.95]},
    'drl': {'source': 'always', 'role': 'front', 'color': [1.0, 0.98, 0.95]},
    'brakinglights': {'source': 'brake', 'role': 'brake', 'color': [1.0, 0.06, 0.02]},
    'brakelights': {'source': 'brake', 'role': 'brake', 'color': [1.0, 0.06, 0.02]},
    'reverselights': {'source': 'reverse', 'role': 'reverse', 'color': [1.0, 0.98, 0.92]},
    'turninglights': {'source': 'hazard', 'role': 'other', 'color': [1.0, 0.45, 0.0], 'blinkHz': 1.5},
    'turninglightsfront': {'source': 'hazard', 'role': 'other', 'color': [1.0, 0.45, 0.0], 'blinkHz': 1.5},
    'turninglightsrear': {'source': 'hazard', 'role': 'other', 'color': [1.0, 0.45, 0.0], 'blinkHz': 1.5},
    'turninglightsleft': {'source': 'turn_left', 'role': 'turn_left', 'color': [1.0, 0.45, 0.0], 'blinkHz': 1.5},
    'turninglightsright': {'source': 'turn_right', 'role': 'turn_right', 'color': [1.0, 0.45, 0.0], 'blinkHz': 1.5},
    'turninglightsfrontleft': {'source': 'turn_left', 'role': 'turn_left', 'color': [1.0, 0.45, 0.0], 'blinkHz': 1.5},
    'turninglightsfrontright': {'source': 'turn_right', 'role': 'turn_right', 'color': [1.0, 0.45, 0.0], 'blinkHz': 1.5},
    'turninglightsrearleft': {'source': 'turn_left', 'role': 'turn_left', 'color': [1.0, 0.45, 0.0], 'blinkHz': 1.5},
    'turninglightsrearright': {'source': 'turn_right', 'role': 'turn_right', 'color': [1.0, 0.45, 0.0], 'blinkHz': 1.5},
    'foglights': {'source': 'fog_front', 'role': 'front', 'color': [1.0, 0.95, 0.82]},
    'foglightsfront': {'source': 'fog_front', 'role': 'front', 'color': [1.0, 0.95, 0.82]},
    'foglightsrear': {'source': 'fog_rear', 'role': 'rear', 'color': [1.0, 0.05, 0.02]},
    'rainlight': {'source': 'rain_light', 'role': 'rear', 'color': [1.0, 0.04, 0.02], 'blinkHz': 4.0},
    'interiorlights': {'source': 'interior', 'role': 'interior', 'color': [1.0, 0.92, 0.8]},
    'licenseplatelights': {'source': 'license_plate', 'role': 'rear', 'color': [1.0, 0.96, 0.88]},
    'opendoorlight': {'source': 'open_door', 'role': 'interior', 'color': [1.0, 0.92, 0.78]},
    'dashhighlight': {'source': 'dash', 'role': 'interior', 'color': [1.0, 0.92, 0.82]},
    'dashindicator': {'source': 'dash', 'role': 'interior', 'color': [1.0, 0.75, 0.1]},
    'dashwarning': {'source': 'engine_stalled', 'role': 'interior', 'color': [1.0, 0.15, 0.05]},
    'dashwarningabs': {'source': 'abs', 'role': 'interior', 'color': [1.0, 0.65, 0.0]},
    'dashwarningtc': {'source': 'tc', 'role': 'interior', 'color': [1.0, 0.65, 0.0]},
    'dashwarningfuel': {'source': 'fuel_low', 'role': 'interior', 'color': [1.0, 0.55, 0.0]},
    'dashwarningwater': {'source': 'water_temp', 'role': 'interior', 'color': [1.0, 0.1, 0.05]},
    'dashwarningoil': {'source': 'oil_temp', 'role': 'interior', 'color': [1.0, 0.1, 0.05]},
    'dashwarningengine': {'source': 'engine_stalled', 'role': 'interior', 'color': [1.0, 0.6, 0.0]},
    'dashwarningpit': {'source': 'pit_limiter', 'role': 'interior', 'color': [0.1, 0.75, 1.0], 'blinkHz': 3.0},
    'emergencylights': {'source': 'extra_a', 'role': 'other', 'color': [0.1, 0.4, 1.0], 'blinkHz': 5.0},
    'multiitem': {'source': 'headlights', 'role': 'other', 'color': [1.0, 1.0, 1.0]},
}

NAMED_COLORS: dict[str, tuple[float, float, float]] = {
    'WHITE': (1.0, 1.0, 1.0),
    'WARM_WHITE': (1.0, 0.93, 0.82),
    'COOL_WHITE': (0.9, 0.96, 1.0),
    'XENON': (0.85, 0.93, 1.0),
    'HALOGEN': (1.0, 0.88, 0.70),
    'LED': (0.95, 0.98, 1.0),
    'RED': (1.0, 0.06, 0.02),
    'AMBER': (1.0, 0.48, 0.0),
    'ORANGE': (1.0, 0.42, 0.0),
    'YELLOW': (1.0, 0.88, 0.08),
    'GREEN': (0.08, 0.95, 0.25),
    'BLUE': (0.08, 0.45, 1.0),
    'CYAN': (0.08, 0.88, 1.0),
    'PURPLE': (0.75, 0.15, 1.0),
}

VALID_SIGNALS: frozenset[str] = frozenset({
    'headlights', 'low_beam', 'high_beam', 'parking', 'brake', 'reverse',
    'turn_left', 'turn_right', 'hazard', 'fog_front', 'fog_rear',
    'interior', 'dash', 'license_plate', 'open_door',
    'pit_limiter', 'abs', 'tc', 'drs', 'ers', 'kers',
    'rpm', 'speed', 'throttle', 'steer', 'turbo',
    'fuel_low', 'water_temp', 'oil_temp', 'engine_stalled', 'rain_light',
    'extra_a', 'extra_b', 'extra_c', 'extra_d', 'extra_e', 'extra_f', 'extra_g', 'extra_h',
    'always',
})


# ---------------------------------------------------------------------------------------------------------------------
# Value parsing helpers
# ---------------------------------------------------------------------------------------------------------------------


def _clean_num(tok: str) -> float | None:
    s = tok.strip().strip('()[]{}')
    if not s:
        return None
    m = re.match(r'[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?', s)
    if not m:
        return None
    try:
        v = float(m.group(0))
        return v if math.isfinite(v) else None
    except ValueError:
        return None


def _float(val: Any, default: float = 0.0) -> float:
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(float(val)) else default
    if not val:
        return default
    n = _clean_num(str(val).split(',', 1)[0])
    return default if n is None else n


def _int(val: Any, default: int = 0) -> int:
    return int(round(_float(val, float(default))))


def _bool(val: Any, default: bool = False) -> bool:
    if val is None or val == '':
        return default
    if isinstance(val, bool):
        return val
    s = str(val).strip().lower()
    if s in ('1', 'true', 'yes', 'on', 'enabled'):
        return True
    if s in ('0', 'false', 'no', 'off', 'disabled'):
        return False
    n = _clean_num(s)
    return default if n is None else (n != 0.0)


def _floats(val: Any) -> list[float]:
    if not val:
        return []
    if isinstance(val, (list, tuple)):
        out = []
        for x in val:
            n = _clean_num(str(x))
            if n is not None:
                out.append(n)
        return out
    text = str(val).strip().strip('()[]')
    parts = [p for p in re.split(r'[,\s]+', text) if p]
    out = []
    for p in parts:
        n = _clean_num(p)
        if n is not None:
            out.append(n)
    return out


def _vec3(val: Any, default: tuple[float, float, float] = (0.0, 0.0, 0.0)) -> list[float]:
    fs = _floats(val)
    if len(fs) >= 3:
        return [fs[0], fs[1], fs[2]]
    if len(fs) == 1:
        return [fs[0], fs[0], fs[0]]
    return [default[0], default[1], default[2]]


def _r3(v: Any, digits: int = 4) -> list[float]:
    return [round(float(v[0]), digits), round(float(v[1]), digits), round(float(v[2]), digits)]


def _pos_to_glb(pos: list[float] | tuple[float, float, float], shift: np.ndarray) -> list[float]:
    return _r3([pos[0] + float(shift[0]), pos[1] + float(shift[1]), pos[2] + float(shift[2])])


def _norm_dir(vec: list[float], fallback: tuple[float, float, float] = (0.0, 0.0, 1.0)) -> list[float]:
    n = math.sqrt(vec[0] ** 2 + vec[1] ** 2 + vec[2] ** 2)
    if n < 1e-6:
        return _r3(fallback)
    return _r3([vec[0] / n, vec[1] / n, vec[2] / n])


def _parse_color(val: Any, default: tuple[float, float, float] = (1.0, 1.0, 1.0),
                 is_lights_ini: bool = False) -> list[float]:
    if not val:
        return _r3(default)
    if isinstance(val, (list, tuple)) and len(val) >= 3:
        return _r3(val[:3])
    s = str(val).strip()
    upper = s.upper().replace(' ', '_')
    if upper in NAMED_COLORS:
        return _r3(NAMED_COLORS[upper])
    hex_m = re.fullmatch(r'#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})', s)
    if hex_m:
        h = hex_m.group(1)
        if len(h) == 3:
            h = ''.join(c * 2 for c in h)
        return _r3([int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0])
    fs = _floats(s)
    if not fs:
        return _r3(default)
    if len(fs) == 1:
        return _r3([fs[0], fs[0], fs[0]])
    if len(fs) == 2:
        return _r3([fs[0] * fs[1], fs[0] * fs[1], fs[0] * fs[1]])
    r, g, b = fs[0], fs[1], fs[2]
    if len(fs) >= 4:
        mult = fs[3]
        if max(r, g, b) > 1.0:
            return _r3([(r / 255.0) * mult, (g / 255.0) * mult, (b / 255.0) * mult])
        return _r3([r * mult, g * mult, b * mult])
    return _r3([r, g, b])


def _parse_blink_duty(pattern: str | None) -> float | None:
    if not pattern:
        return None
    s = str(pattern).strip().strip('"\'')
    if not s:
        return None
    if re.fullmatch(r'[01]+', s):
        return round(s.count('1') / len(s), 4)
    n = _clean_num(s)
    if n is not None and 0.0 < n <= 1.0:
        return round(n, 4)
    return None


def _split_list(val: str | None) -> list[str]:
    if not val:
        return []
    out, buf, depth = [], [], 0
    for ch in val:
        if ch in '{([':
            depth += 1
            buf.append(ch)
        elif ch in '})]':
            depth = max(0, depth - 1)
            buf.append(ch)
        elif ch == ',' and depth == 0:
            item = ''.join(buf).strip()
            if item:
                out.append(item)
            buf = []
        else:
            buf.append(ch)
    tail = ''.join(buf).strip()
    if tail:
        out.append(tail)
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Node & material query matcher (`match_filter`)
# ---------------------------------------------------------------------------------------------------------------------


def _wildcard_match(pattern: str, text: str, ignore_case: bool = False) -> bool:
    pat = pattern.strip().strip('"\'')
    if not pat or text is None:
        return False
    if ignore_case:
        pat_c, txt_c = pat.lower(), text.lower()
    else:
        pat_c, txt_c = pat, text
    if '?' not in pat_c and '*' not in pat_c:
        return pat_c == txt_c
    regex = '^' + re.sub(r'\\[\?\*]', '.*', re.escape(pat_c)) + '$'
    return re.match(regex, txt_c) is not None


def _tokenize_filter(expr: str) -> list[str]:
    tokens: list[str] = []
    i, n = 0, len(expr)
    while i < n:
        ch = expr[i]
        if ch.isspace():
            i += 1
            continue
        if ch in '{},&|!':
            tokens.append(ch)
            i += 1
            continue
        if ch in '"\'':
            q = ch
            i += 1
            start = i
            while i < n and expr[i] != q:
                i += 1
            tokens.append(expr[start:i])
            if i < n:
                i += 1
            continue
        start = i
        while i < n and expr[i] not in '{},&|!':
            i += 1
        tok = expr[start:i].strip()
        if tok:
            tokens.append(tok)
    return tokens


def match_filter(pattern: str, name: str, mat_name: str | None = None, shader: str | None = None,
                 ignore_case: bool = False) -> bool:
    """Match a node/material/shader against an extension config query filter.

    Supports exact match, `?` / `*` wildcards, `material:<pat>`, `shader:<pat>`, `mesh:<pat>`,
    comma/pipe OR groups `{ a, b }`, `&` AND, and `!` NOT.
    """
    if not pattern or not pattern.strip():
        return False
    tokens = _tokenize_filter(pattern)
    if not tokens:
        return False
    pos = [0]

    def peek() -> str | None:
        return tokens[pos[0]] if pos[0] < len(tokens) else None

    def take() -> str:
        t = tokens[pos[0]]
        pos[0] += 1
        return t

    def parse_or() -> bool:
        val = parse_and()
        while peek() in (',', '|'):
            take()
            if peek() in (None, '}'):
                break
            rhs = parse_and()
            val = val or rhs
        return val

    def parse_and() -> bool:
        val = parse_not()
        while peek() == '&':
            take()
            if peek() in (None, '}', ',', '|'):
                break
            rhs = parse_not()
            val = val and rhs
        return val

    def parse_not() -> bool:
        if peek() == '!':
            take()
            return not parse_not()
        return parse_atom()

    def parse_atom() -> bool:
        tok = peek()
        if tok is None:
            return False
        if tok == '{':
            take()
            val = parse_or()
            if peek() == '}':
                take()
            return val
        if tok in ('}', ',', '|', '&'):
            return False
        take()
        low = tok.lower()
        if low.startswith('material:'):
            return _wildcard_match(tok[9:], mat_name or '', ignore_case)
        if low.startswith('mat:'):
            return _wildcard_match(tok[4:], mat_name or '', ignore_case)
        if low.startswith('shader:'):
            return _wildcard_match(tok[7:], shader or '', ignore_case)
        if low.startswith('mesh:'):
            return _wildcard_match(tok[5:], name, ignore_case)
        if low.startswith('node:'):
            return _wildcard_match(tok[5:], name, ignore_case)
        return _wildcard_match(tok, name, ignore_case)

    return parse_or()


def _ancestors(nodes: list[dict[str, Any]], idx: int) -> list[str]:
    out: list[str] = []
    p = nodes[idx].get('parent')
    while p is not None and 0 <= p < len(nodes):
        out.append(nodes[p]['name'])
        p = nodes[p].get('parent')
    return out


def match_nodes(pattern: str, nodes: list[dict[str, Any]], materials: list[dict[str, Any]],
                include_ancestors: bool = True, meshes_only: bool = True) -> list[int]:
    """Return indices of KN5 nodes matching `pattern` (exact/wildcard/material:/shader:/groups)."""
    if not pattern or not pattern.strip():
        return []
    hits: list[int] = []
    for i, nd in enumerate(nodes):
        me = nd.get('mesh')
        if meshes_only and me is None:
            continue
        mat_name, shader = None, None
        if me is not None and 0 <= me['mat'] < len(materials):
            mat_name = materials[me['mat']]['name']
            shader = materials[me['mat']].get('shader')
        names = [nd['name'], *_ancestors(nodes, i)] if include_ancestors else [nd['name']]
        if any(match_filter(pattern, nm, mat_name=mat_name, shader=shader) for nm in names):
            hits.append(i)
    if hits:
        return hits
    # Case-insensitive fallback if exact case found nothing
    for i, nd in enumerate(nodes):
        me = nd.get('mesh')
        if meshes_only and me is None:
            continue
        mat_name, shader = None, None
        if me is not None and 0 <= me['mat'] < len(materials):
            mat_name = materials[me['mat']]['name']
            shader = materials[me['mat']].get('shader')
        names = [nd['name'], *_ancestors(nodes, i)] if include_ancestors else [nd['name']]
        if any(match_filter(pattern, nm, mat_name=mat_name, shader=shader, ignore_case=True) for nm in names):
            hits.append(i)
    return hits


def match_materials(pattern: str, materials: list[dict[str, Any]]) -> list[int]:
    """Return indices of KN5 materials matching `pattern`."""
    if not pattern or not pattern.strip():
        return []
    # Strip leading `material:` if user wrote `MATERIALS = material:foo`
    hits = [i for i, m in enumerate(materials)
            if match_filter(pattern, m['name'], mat_name=m['name'], shader=m.get('shader'))]
    if hits:
        return hits
    return [i for i, m in enumerate(materials)
            if match_filter(pattern, m['name'], mat_name=m['name'], shader=m.get('shader'), ignore_case=True)]


# ---------------------------------------------------------------------------------------------------------------------
# Full ext_config.ini loader & preprocessor
# ---------------------------------------------------------------------------------------------------------------------


@dataclass
class ExtSection:
    raw_name: str
    name: str
    upper: str
    items: list[tuple[str, str]]
    kv: dict[str, str]
    template: str | None = None
    mixins: list[tuple[str, dict[str, str]]] = field(default_factory=list)
    source_dir: str = ''
    is_skin: bool = False

    def get(self, key: str, default: str = '') -> str:
        return self.kv.get(key.upper(), default)

    def get_all(self, key: str) -> list[str]:
        ku = key.upper()
        return [v for k, v in self.items if k.upper() == ku]


@dataclass
class ExtConfig:
    sections: list[ExtSection] = field(default_factory=list)
    defaults: dict[str, str] = field(default_factory=dict)
    includes: list[str] = field(default_factory=list)
    source_files: list[str] = field(default_factory=list)


def _strip_comments(line: str) -> str:
    in_quote: str | None = None
    i, n = 0, len(line)
    while i < n:
        ch = line[i]
        if in_quote:
            if ch == in_quote:
                in_quote = None
            i += 1
            continue
        if ch in ('"', "'"):
            in_quote = ch
            i += 1
            continue
        if ch == ';':
            return line[:i]
        if ch == '/' and i + 1 < n and line[i + 1] == '/':
            if i > 0 and line[i - 1] == ':':
                i += 2
                continue
            return line[:i]
        i += 1
    return line


def _preprocess_lines(text: str) -> list[str]:
    text = text.removeprefix('\ufeff').removeprefix('\xef\xbb\xbf')
    raw_lines = text.splitlines()
    out: list[str] = []
    acc = ''
    for raw in raw_lines:
        cleaned = _strip_comments(raw).rstrip()
        if not cleaned and not acc:
            continue
        if cleaned.endswith('\\'):
            acc += cleaned[:-1].rstrip() + ' '
            continue
        line = (acc + cleaned).strip()
        acc = ''
        if line:
            out.append(line)
    if acc.strip():
        out.append(acc.strip())
    return out


def _parse_raw_sections(text: str) -> list[tuple[str, list[tuple[str, str]]]]:
    sections: list[tuple[str, list[tuple[str, str]]]] = []
    for line in _preprocess_lines(text):
        if line.startswith('[') and line.endswith(']'):
            header = line[1:-1].strip()
            sections.append((header, []))
        elif sections and '=' in line:
            k, v = line.split('=', 1)
            sections[-1][1].append((k.strip(), v.strip()))
    return sections


def _subst_vars(value: str, env: dict[str, str], depth: int = 0) -> str:
    if '$' not in value or depth > 6:
        return value
    env_ci = {k.lower(): v for k, v in env.items()}

    def repl_braced(m: re.Match[str]) -> str:
        inner = m.group(1).strip()
        # ${Var:or=default} or ${Var:default}
        if ':or=' in inner:
            var, default = inner.split(':or=', 1)
            val = env_ci.get(var.strip().lower(), '')
            return val if val != '' else default
        if ':' in inner:
            var, rest = inner.split(':', 1)
            var_l = var.strip().lower()
            if rest.strip().lower() == 'exists':
                return '1' if var_l in env_ci and env_ci[var_l] != '' else '0'
            val = env_ci.get(var_l, '')
            return val if val != '' else rest
        return env_ci.get(inner.lower(), '')

    out = re.sub(r'\$\{([^}]+)\}', repl_braced, value)

    def repl_bare(m: re.Match[str]) -> str:
        var = m.group(1)
        return env_ci.get(var.lower(), '')

    out = re.sub(r'\$([A-Za-z_][A-Za-z0-9_]*)', repl_bare, out)
    if out != value and '$' in out:
        return _subst_vars(out, env, depth + 1)
    return out


def _parse_mixin_call(val: str) -> tuple[str, dict[str, str]]:
    """Parse `@ = MixinName, Key1 = Val1, Key2 = Val2` into `(mixin_name, kwargs)`."""
    parts = _split_list(val)
    if not parts:
        return '', {}
    first = parts[0].strip()
    kwargs: dict[str, str] = {}
    if '=' in first:
        mixin_name = ''
        start_idx = 0
    else:
        mixin_name = first
        start_idx = 1
    for p in parts[start_idx:]:
        if '=' in p:
            k, v = p.split('=', 1)
            kwargs[k.strip()] = v.strip()
        elif not mixin_name:
            mixin_name = p.strip()
    return mixin_name, kwargs


_DRIVE_PREFIX_RE = re.compile(r'^[A-Za-z]:')


def _split_rel_parts(rel_path: str) -> list[str] | None:
    """Split a relative path string into its parts (``..`` steps kept), or None if it can't be a relative path.

    Rejects empty paths, null bytes, leading slashes/backslashes (including UNC paths) and Windows drive prefixes
    (e.g. ``C:``). ``..`` is not rejected here: where it leads is checked on the resolved path (`resolve_contained_file`).
    """
    if not rel_path or not isinstance(rel_path, str):
        return None
    if '\x00' in rel_path:
        return None
    raw = rel_path.strip().strip('"\'').strip()
    if not raw or '\x00' in raw:
        return None
    norm = raw.replace('\\', '/')
    parts = norm.split('/')
    if not parts or parts[0] == '' or _DRIVE_PREFIX_RE.match(parts[0]):
        return None
    cleaned = [p for p in parts if p not in ('', '.')]
    if not cleaned:
        return None
    return cleaned


def _clean_rel_parts(rel_path: str) -> list[str] | None:
    """`_split_rel_parts`, also rejecting any ``..`` step: for names that are never resolved on disk (zip members)."""
    parts = _split_rel_parts(rel_path)
    if not parts or '..' in parts:
        return None
    return parts


def _is_within_root(real_root: str, real_path: str, *, allow_equal: bool = False) -> bool:
    """Return True iff canonical ``real_path`` is contained within canonical ``real_root``."""
    try:
        common = os.path.commonpath([real_root, real_path])
    except ValueError:
        return False
    if common != real_root:
        return False
    return True if allow_equal else (real_path != real_root)


# The folders of the `extension/` at the top of a mod archive (or of the game folder, for a car in content/cars) that
# CSP configs include from and tyre textures (`cars\pack.zip::tread.dds`) are read from, in lookup order
ARCHIVE_EXTENSION_SUBDIRS: tuple[tuple[str, ...], ...] = (('config', 'cars'), ('config',), ('textures',))


def archive_extension_roots(car_dir: str | None) -> dict[str, str]:
    """``{'config/cars': …, 'config': …, 'textures': …}``: the `extension/` folders of the archive (or game folder) the car
    sits in, ``car_dir/../../../extension/…``, each a containment root of its own. One that is missing, or whose real
    path leads out of that archive folder (a link), is left out."""
    if not car_dir:
        return {}
    top = os.path.normpath(os.path.join(car_dir, '..', '..', '..'))
    real_top = os.path.realpath(top)
    roots: dict[str, str] = {}
    for sub in ARCHIVE_EXTENSION_SUBDIRS:
        root = os.path.join(top, 'extension', *sub)
        real = os.path.realpath(root)
        if os.path.isdir(real) and _is_within_root(real_top, real):
            roots['/'.join(sub)] = root
    return roots


def allowed_roots(car_dir: str | None) -> list[str]:
    """Every folder a file named by the car's configs may be read from: the car folder and its archive's `extension/`
    folders (`archive_extension_roots`)."""
    if not car_dir:
        return []
    return [car_dir, *archive_extension_roots(car_dir).values()]


def resolve_contained_file(roots: str | list[str] | tuple[str, ...] | None, rel_path: str,
                           base_dir: str | None = None) -> str | None:
    """Resolve ``rel_path`` relative to ``base_dir`` (default: the first root), then accept it only if it is a regular
    file whose canonical path lies strictly within one of ``roots`` (a folder or a list of them).

    ``..`` steps are fine as long as the resolved file stays inside one of the roots; absolute paths, drives, UNC paths
    and null bytes are refused. Returns the canonical file path, or ``None`` if invalid, missing, or outside every root.
    """
    root_list = [roots] if isinstance(roots, str) else [r for r in (roots or ()) if r]
    if not root_list:
        return None
    parts = _split_rel_parts(rel_path)
    if not parts:
        return None
    real_roots = [r for r in (os.path.realpath(d) for d in root_list) if os.path.isdir(r)]
    if not real_roots:
        return None
    real_base = os.path.realpath(base_dir if base_dir is not None else root_list[0])
    if not any(_is_within_root(r, real_base, allow_equal=True) for r in real_roots):
        return None
    real_candidate = os.path.realpath(os.path.join(real_base, *parts))
    if not any(_is_within_root(r, real_candidate) for r in real_roots):
        return None
    if not os.path.isfile(real_candidate):
        return None
    return real_candidate


def _resolve_include_path(inc: str, cur_dir: str, car_dir: str) -> str | None:
    if not _split_rel_parts(inc):
        return None
    ext_roots = archive_extension_roots(car_dir)
    roots = [car_dir, *ext_roots.values()]
    bases = [
        cur_dir,
        os.path.join(car_dir, 'extension'),
        os.path.join(car_dir, 'extension', 'config'),
        *(ext_roots[k] for k in ('config/cars', 'config') if k in ext_roots),
    ]
    for base in bases:
        found = resolve_contained_file(roots, inc, base_dir=base)
        if found:
            return found
    return None


def _match_template_name(header: str, templates: dict[str, dict[str, Any]]) -> str | None:
    h_low = header.lower()
    by_low = {k.lower(): k for k in templates}
    if h_low in by_low:
        return by_low[h_low]
    # Handle repeated template sections such as `Material_CarPaint_Metallic_...` or `Material_Glass_1`
    stripped = re.sub(r'(_\.\.\.|_\d+)$', '', h_low)
    if stripped in by_low:
        return by_low[stripped]
    # Longest prefix match on `_` boundary for `Material_InteriorPBR*`, `Navigator_*`, etc.
    for t_low in sorted(by_low, key=len, reverse=True):
        if h_low.startswith(t_low + '_'):
            return by_low[t_low]
    return None


def _resolve_template_props(tname: str, templates: dict[str, dict[str, Any]],
                            seen: set[str] | None = None) -> dict[str, Any]:
    if seen is None:
        seen = set()
    by_low = {k.lower(): k for k in templates}
    canon = by_low.get(tname.lower())
    if not canon or canon in seen:
        return {}
    seen.add(canon)
    tpl = templates[canon]
    base: dict[str, Any] = {}
    parent = tpl.get('_extends')
    if parent:
        base.update(_resolve_template_props(parent, templates, seen))
    for k, v in tpl.items():
        if k != '_extends':
            base[k] = v
    return base


def load_ext_config_files(paths: list[tuple[str, bool]], car_dir: str) -> ExtConfig:
    """Load and preprocess one or more `ext_config.ini` files (`[(path, is_skin), ...]`)."""
    cfg = ExtConfig(defaults=dict(BUILTIN_DEFAULTS))
    templates: dict[str, dict[str, Any]] = {k: dict(v) for k, v in BUILTIN_TEMPLATES.items()}
    user_mixins: dict[str, list[tuple[str, str]]] = {}
    counter = [0]

    def process_file(path: str, is_skin: bool, visited: set[str]) -> None:
        real = os.path.realpath(path)
        if real in visited or not os.path.isfile(path):
            return
        visited.add(real)
        cfg.source_files.append(path)
        cur_dir = os.path.dirname(path)
        try:
            text = open(path, 'rb').read().decode('utf-8-sig', 'replace')
        except OSError:
            return
        raw_sections = _parse_raw_sections(text)
        for header, raw_items in raw_sections:
            h_up = header.upper()
            # 1. [INCLUDE: ...]
            if h_up.startswith('INCLUDE:'):
                inc_list = _split_list(header.split(':', 1)[1])
                for k, v in raw_items:
                    cfg.defaults[k] = _subst_vars(v, cfg.defaults)
                for inc in inc_list:
                    cfg.includes.append(inc)
                    resolved = _resolve_include_path(inc, cur_dir, car_dir)
                    if resolved:
                        process_file(resolved, is_skin, visited)
                continue
            # 2. [DEFAULTS]
            if h_up == 'DEFAULTS':
                for k, v in raw_items:
                    cfg.defaults[k] = _subst_vars(v, cfg.defaults)
                continue
            # 3. [TEMPLATE: Name] or [TEMPLATE: Name EXTENDS Base]
            if h_up.startswith('TEMPLATE:'):
                spec = header.split(':', 1)[1].strip()
                m_ext = re.match(r'^(.+?)\s+EXTENDS\s+(.+)$', spec, re.I)
                if m_ext:
                    tname, base = m_ext.group(1).strip(), m_ext.group(2).strip()
                    tdict: dict[str, Any] = {'_extends': base}
                else:
                    tname = spec
                    tdict = {}
                # Preserve private built-in metadata (`_material_kind`, `_display_kind`, etc.) when overriding a built-in
                existing_key = next((k for k in templates if k.lower() == tname.lower()), None)
                if existing_key is not None:
                    for pk, pv in templates[existing_key].items():
                        if pk.startswith('_') and pk != '_extends':
                            tdict[pk] = pv
                for k, v in raw_items:
                    tdict[k] = v
                templates[existing_key or tname] = tdict
                continue
            # 4. [MIXIN: Name]
            if h_up.startswith('MIXIN:'):
                mname = header.split(':', 1)[1].strip()
                user_mixins[mname.lower()] = list(raw_items)
                continue

            # Regular or template-derived section
            tpl_name = _match_template_name(header, templates)
            sec_env = dict(cfg.defaults)
            tpl_props = _resolve_template_props(tpl_name, templates) if tpl_name else {}
            raw_keys_upper = {k.upper() for k, _ in raw_items}
            merged_items: list[tuple[str, str]] = []
            for k, v in tpl_props.items():
                if k.startswith('_'):
                    continue
                ku = k.upper()
                # Let explicit section keys override template defaults (except multi-value keys)
                if ku in raw_keys_upper and not ku.startswith(('PROP_', 'RESOURCE_')) and ku not in ('HIDE', '@'):
                    continue
                merged_items.append((k, str(v)))
            for k, v in raw_items:
                sec_env[k] = v
                merged_items.append((k, v))

            # Substitute variables in all key/values
            resolved_items: list[tuple[str, str]] = []
            mixins_in_sec: list[tuple[str, dict[str, str]]] = []
            for k, v in merged_items:
                rv = _subst_vars(v, sec_env)
                if k == '@' or k.upper() in ('@MIXIN', 'MIXIN'):
                    mname, margs = _parse_mixin_call(rv)
                    if mname:
                        # Expand user-defined mixin if present
                        if mname.lower() in user_mixins:
                            menv = {**sec_env, **margs}
                            for mk, mv in user_mixins[mname.lower()]:
                                resolved_items.append((mk, _subst_vars(mv, menv)))
                        mixins_in_sec.append((mname, margs))
                    continue
                resolved_items.append((k, rv))

            kv: dict[str, str] = {}
            for k, v in resolved_items:
                ku = k.upper()
                if ku in ('HIDE', 'MATERIALS', 'MESHES') and ku in kv and kv[ku] and v:
                    # Preserve template override when section explicitly specifies its own MATERIALS
                    if tpl_name and k in dict(raw_items):
                        kv[ku] = v
                    elif ku == 'HIDE':
                        kv[ku] = kv[ku] + ', ' + v
                    else:
                        kv[ku] = v
                else:
                    kv[ku] = v

            # Skip inactive sections (`ACTIVE = 0`)
            if 'ACTIVE' in kv and not _bool(kv['ACTIVE'], True):
                continue

            # Assign concrete unique name for `...` repeated sections
            if header.endswith('...'):
                counter[0] += 1
                concrete = f'{header[:-3]}{counter[0]}'
            else:
                concrete = header

            # Carry built-in template hints into kv under private keys
            for pk, pv in tpl_props.items():
                if pk.startswith('_'):
                    kv[pk.upper()] = str(pv)

            cfg.sections.append(ExtSection(
                raw_name=header,
                name=concrete,
                upper=concrete.upper(),
                items=resolved_items,
                kv=kv,
                template=tpl_name,
                mixins=mixins_in_sec,
                source_dir=cur_dir,
                is_skin=is_skin,
            ))

    for p, is_skin in paths:
        process_file(p, is_skin, set())
    return cfg


def load_car_ext_config(car_dir: str | None, skin: str | None = None) -> ExtConfig:
    """Load both `extension/ext_config.ini` and `skins/<skin>/ext_config.ini` if present."""
    if not car_dir:
        return ExtConfig(defaults=dict(BUILTIN_DEFAULTS))
    paths: list[tuple[str, bool]] = []
    base = resolve_contained_file(car_dir, 'extension/ext_config.ini')
    if base:
        paths.append((base, False))
    if skin:
        sp = resolve_contained_file(car_dir, f'skins/{skin}/ext_config.ini')
        if sp:
            paths.append((sp, True))
    return load_ext_config_files(paths, car_dir)


# ---------------------------------------------------------------------------------------------------------------------
# Model replacements (`[MODEL_REPLACEMENT_*]`) & extra shapes (`[EXTRA_SHAPE_*]`)
# ---------------------------------------------------------------------------------------------------------------------


def _euler_deg_matrix(rx: float, ry: float, rz: float) -> np.ndarray:
    ax, ay, az = math.radians(rx), math.radians(ry), math.radians(rz)
    cx, sx = math.cos(ax), math.sin(ax)
    cy, sy = math.cos(ay), math.sin(ay)
    cz, sz = math.cos(az), math.sin(az)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]], dtype=np.float64)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], dtype=np.float64)
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]], dtype=np.float64)
    M = np.eye(4, dtype=np.float64)
    M[:3, :3] = Ry @ Rx @ Rz
    return M


def _replacement_transform(offset: tuple[float, float, float],
                           scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
                           rotation: tuple[float, float, float] = (0.0, 0.0, 0.0)) -> np.ndarray:
    T = np.eye(4, dtype=np.float64)
    T[:3, 3] = offset
    R = _euler_deg_matrix(*rotation) if any(abs(v) > 1e-6 for v in rotation) else np.eye(4, dtype=np.float64)
    S = np.eye(4, dtype=np.float64)
    S[0, 0], S[1, 1], S[2, 2] = scale
    return T @ R @ S


def _file_matches_kn5(file_spec: str, kn5_name: str) -> bool:
    base = os.path.basename(kn5_name)
    if not file_spec or not file_spec.strip():
        return False
    specs = _split_list(file_spec)
    for sp in specs:
        sp_clean = os.path.basename(sp.strip().replace('\\', '/'))
        if _wildcard_match(sp_clean, base, ignore_case=True):
            return True
    return False


def _parse_model_replacement_section(sec: ExtSection, car_dir: str, kn5_name: str,
                                     skin: str | None = None) -> dict[str, Any] | None:
    if not _file_matches_kn5(sec.get('FILE', ''), kn5_name):
        return None
    hide = [h.strip() for v in sec.get_all('HIDE') for h in _split_list(v) if h.strip()]
    remove_children = [r.strip() for v in sec.get_all('REMOVE_CHILDREN') for r in _split_list(v) if r.strip()]
    insert_path = None
    ins_name = sec.get('INSERT', '').strip()
    if ins_name:
        bases = []
        if skin:
            bases.append(os.path.join(car_dir, 'skins', skin))
        if sec.source_dir:
            bases.append(sec.source_dir)
        bases.append(os.path.join(car_dir, 'extension'))
        bases.append(car_dir)
        roots = allowed_roots(car_dir)
        insert_path = next(
            (p for b in bases if (p := resolve_contained_file(roots, ins_name, base_dir=b)) is not None),
            None,
        )
        # Never hide original meshes when the replacement KN5 they depend on is missing
        if insert_path is None:
            return None
    offset_v = _vec3(sec.get('OFFSET', '0,0,0'), (0.0, 0.0, 0.0))
    scale_raw = sec.get('SCALE', '')
    scale_v = _vec3(scale_raw, (1.0, 1.0, 1.0)) if scale_raw else [1.0, 1.0, 1.0]
    rot_v = _vec3(sec.get('ROTATION', '0,0,0'), (0.0, 0.0, 0.0))
    if sec.get('INSERT_IN', '').strip():
        where = ('in', sec.get('INSERT_IN').strip())
    elif sec.get('INSERT_AFTER', '').strip():
        where = ('after', sec.get('INSERT_AFTER').strip())
    else:
        where = ('in', '')
    if not hide and not remove_children and not insert_path:
        return None
    return {
        'hide': tuple(hide),
        'remove_children': tuple(remove_children),
        'insert': insert_path,
        'where': where,
        'offset': tuple(offset_v),
        'scale': tuple(scale_v),
        'rotation': tuple(rot_v),
    }


def apply_base_model_replacements(cfg: ExtConfig, car_dir: str, kn5_name: str,
                                  textures: dict[str, bytes], materials: list[dict[str, Any]],
                                  nodes: list[dict[str, Any]], read_kn5_fn: Callable[[str], Any],
                                  encrypted_err_cls: type[Exception]) -> dict[str, Any]:
    """Apply unconditional `[MODEL_REPLACEMENT_*]` from `extension/ext_config.ini` onto the base model."""
    summary: dict[str, Any] = {'hidden': 0, 'inserted': []}
    main_nodes = len(nodes)
    by_name = {m['name']: i for i, m in enumerate(materials)}

    for sec in cfg.sections:
        if sec.is_skin or not sec.upper.startswith('MODEL_REPLACEMENT'):
            continue
        spec = _parse_model_replacement_section(sec, car_dir, kn5_name, skin=None)
        if spec is None:
            continue
        for pat in spec['hide']:
            for idx in match_nodes(pat, nodes, materials, include_ancestors=True, meshes_only=True):
                if nodes[idx]['mesh']['visible']:
                    nodes[idx]['mesh']['visible'] = False
                    summary['hidden'] += 1
        for parent_pat in spec['remove_children']:
            for idx, nd in enumerate(nodes):
                if nd.get('mesh') is None:
                    continue
                if any(match_filter(parent_pat, anc) for anc in _ancestors(nodes, idx)):
                    if nd['mesh']['visible']:
                        nd['mesh']['visible'] = False
                        summary['hidden'] += 1
        if spec['insert']:
            try:
                tex, mats, ext_nodes = read_kn5_fn(spec['insert'])
            except encrypted_err_cls:
                continue
            where, at = spec['where']
            anchor = next((i for i in range(main_nodes) if nodes[i]['name'] == at), None) if at else None
            parent = nodes[anchor]['parent'] if anchor is not None and where == 'after' else anchor
            base_tx = (nodes[parent]['world'] if parent is not None else np.eye(4)).copy()
            ptx = base_tx @ _replacement_transform(spec['offset'], spec['scale'], spec['rotation'])
            tag = os.path.splitext(os.path.basename(spec['insert']))[0]
            rename: dict[str, str] = {}
            for k, v in tex.items():
                if k in textures and textures[k] != v:
                    rename[k] = f'{k}~{tag}'
                textures.setdefault(rename.get(k, k), v)
            remap: dict[int, int] = {}
            for i, m in enumerate(mats):
                m2 = {**m, 'maps': {s: rename.get(t, t) for s, t in m['maps'].items()}}
                own = by_name.get(m2['name'])
                if own is not None and materials[own]['maps'] == m2['maps'] and materials[own]['shader'] == m2['shader']:
                    remap[i] = own
                    continue
                if own is not None:
                    m2['name'] = f"{m2['name']}~{tag}"
                materials.append(m2)
                by_name[m2['name']] = len(materials) - 1
                remap[i] = len(materials) - 1
            first = len(nodes)
            for nd in ext_nodes:
                nd2 = dict(nd, world=ptx @ nd['world'])
                nd2['parent'] = parent if nd['parent'] is None else nd['parent'] + first
                if nd2['mesh'] is not None:
                    nd2['mesh'] = {**nd2['mesh'], 'mat': remap[nd2['mesh']['mat']]}
                nodes.append(nd2)
            summary['inserted'].append(os.path.basename(spec['insert']))
    return summary


def skin_model_replacements(car_dir: str, kn5_name: str, skin_folders_fn: Callable[[str], list[str]]) -> dict[str, Any]:
    """Parse per-skin `[MODEL_REPLACEMENT_*]` sections using the full preprocessor."""
    out: dict[str, Any] = {}
    for skin in skin_folders_fn(car_dir):
        path = resolve_contained_file(car_dir, f'skins/{skin}/ext_config.ini')
        if not path:
            continue
        cfg = load_ext_config_files([(path, True)], car_dir)
        hide: list[str] = []
        remove_children: list[str] = []
        inserts: list[tuple[Any, ...]] = []
        for sec in cfg.sections:
            if not sec.upper.startswith('MODEL_REPLACEMENT'):
                continue
            spec = _parse_model_replacement_section(sec, car_dir, kn5_name, skin=skin)
            if spec is None:
                continue
            hide.extend(spec['hide'])
            remove_children.extend(spec['remove_children'])
            if spec['insert']:
                inserts.append((spec['insert'], spec['where'], spec['offset'], spec['scale'], spec['rotation']))
        if hide or remove_children or inserts:
            out[skin] = (tuple(sorted(set(hide))), tuple(inserts), tuple(sorted(set(remove_children))))
    return out


def synthesize_extra_shapes(cfg: ExtConfig, car_dir: str, textures: dict[str, bytes],
                            materials: list[dict[str, Any]], nodes: list[dict[str, Any]],
                            ext_tex_fn: Callable[[str, str], bytes | None] | None = None) -> list[str]:
    """Synthesize `[EXTRA_SHAPE_*]` custom quads/triangles into KN5-like mesh nodes."""
    created: list[str] = []
    by_name = {m['name']: i for i, m in enumerate(materials)}

    for idx_sec, sec in enumerate(cfg.sections):
        if not sec.upper.startswith('EXTRA_SHAPE'):
            continue
        mesh_name = sec.get('MESH_NAME') or sec.get('NAME') or f'EXT_SHAPE_{idx_sec}'
        parent_name = sec.get('PARENT', '').strip()
        parent_idx = next((i for i, n in enumerate(nodes) if n['name'] == parent_name), None) if parent_name else None
        parent_world = nodes[parent_idx]['world'].copy() if parent_idx is not None else np.eye(4, dtype=np.float64)

        # Collect VERTICES_0, VERTICES_1, ... or VERTICES
        vert_keys = sorted(
            {k.upper() for k, _ in sec.items if re.fullmatch(r'VERTICES(_\d+)?', k.upper())},
            key=lambda s: int(s.split('_')[1]) if '_' in s else 0,
        )
        all_pos: list[np.ndarray] = []
        all_nrm: list[np.ndarray] = []
        all_uv: list[np.ndarray] = []
        all_tri: list[np.ndarray] = []
        v_off = 0
        for vk in vert_keys:
            raw_v = sec.get(vk, '')
            coords = _floats(raw_v)
            if len(coords) < 9:
                continue
            nv = len(coords) // 3
            pts = np.array(coords[:nv * 3], dtype=np.float32).reshape(nv, 3)
            uv_key = f'{vk}_UV'
            uv_raw = sec.get(uv_key) or sec.get(vk.replace('VERTICES', 'UV')) or ''
            uv_f = _floats(uv_raw)
            if len(uv_f) >= nv * 2:
                uvs = np.array(uv_f[:nv * 2], dtype=np.float32).reshape(nv, 2)
            elif nv == 4:
                uvs = np.array([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]], dtype=np.float32)
            else:
                uvs = np.zeros((nv, 2), dtype=np.float32)
            # Triangulate fan (supports triangle = 3 verts, quad = 4 verts, polygon >= 3)
            tris = np.array([[v_off, v_off + k, v_off + k + 1] for k in range(1, nv - 1)], dtype=np.uint32)
            # Compute face normal
            e1 = pts[1] - pts[0]
            e2 = pts[2] - pts[0]
            n = np.cross(e1, e2)
            n_len = float(np.linalg.norm(n))
            n_unit = (n / n_len) if n_len > 1e-8 else np.array([0.0, 1.0, 0.0], dtype=np.float32)
            nrms = np.tile(n_unit.astype(np.float32), (nv, 1))
            all_pos.append(pts)
            all_nrm.append(nrms)
            all_uv.append(uvs)
            all_tri.append(tris)
            v_off += nv

        if not all_pos:
            continue

        mat_name = sec.get('MATERIAL') or f'ext_shape_mat_{idx_sec}'
        if mat_name in by_name:
            mat_idx = by_name[mat_name]
        else:
            maps: dict[str, str] = {}
            tex_ref = sec.get('TEXTURE') or sec.get('TXDIFFUSE') or ''
            if tex_ref:
                raw_tex = _load_ext_texture(car_dir, sec.source_dir, tex_ref, ext_tex_fn)
                if raw_tex is not None:
                    tkey = f'ext_shape:{os.path.basename(tex_ref)}'
                    textures[tkey] = raw_tex
                    maps['txDiffuse'] = tkey
            em_col = _parse_color(sec.get('EMISSIVE') or sec.get('COLOR', ''), default=(0.0, 0.0, 0.0))
            props = {'ksAmbient': 0.5, 'ksDiffuse': 0.8, 'ksSpecular': 0.1, 'ksSpecularEXP': 20.0}
            shader = sec.get('SHADER') or 'ksPerPixel'
            mat_dict: dict[str, Any] = {
                'name': mat_name,
                'shader': shader,
                'blend': 1 if _bool(sec.get('IS_TRANSPARENT'), False) else 0,
                'alpha_tested': False,
                'props': props,
                'maps': maps,
            }
            if any(c > 0 for c in em_col):
                mat_dict['ext_props'] = {'ksEmissive': em_col}
            materials.append(mat_dict)
            mat_idx = len(materials) - 1
            by_name[mat_name] = mat_idx

        mesh = {
            'pos': np.vstack(all_pos).astype(np.float32),
            'nrm': np.vstack(all_nrm).astype(np.float32),
            'uv': np.vstack(all_uv).astype(np.float32),
            'idx': np.vstack(all_tri).ravel().astype(np.uint32),
            'mat': mat_idx,
            'visible': True,
            'transparent': bool(materials[mat_idx]['blend'] == 1),
            'renderable': True,
        }
        nodes.append({
            'name': mesh_name,
            'kind': 2,
            'active': True,
            'world': parent_world,
            'local': np.eye(4, dtype=np.float64),
            'mesh': mesh,
            'parent': parent_idx,
        })
        created.append(mesh_name)
    return created


# ---------------------------------------------------------------------------------------------------------------------
# Shader & material replacements + runtime ExtMaterialFxEntry builder
# ---------------------------------------------------------------------------------------------------------------------


def _load_ext_texture(car_dir: str | None, source_dir: str, ref: str,
                      ext_tex_fn: Callable[[str, str], bytes | None] | None = None) -> bytes | None:
    if not ref:
        return None
    roots = allowed_roots(car_dir) if car_dir else [source_dir] if source_dir else []
    if roots:
        bases: list[str] = []
        if source_dir:
            bases.append(source_dir)
        if car_dir:
            bases.append(os.path.join(car_dir, 'extension'))
            bases.append(car_dir)
        for base in bases:
            p = resolve_contained_file(roots, ref, base_dir=base)
            if p:
                try:
                    with open(p, 'rb') as f:
                        return f.read()
                except OSError:
                    pass
    if ext_tex_fn and car_dir:
        return ext_tex_fn(car_dir, ref)
    return None


def _parse_prop_line(val: str) -> tuple[str, list[float]] | None:
    if ',' not in val:
        return None
    name, _, rest = val.partition(',')
    name = name.strip()
    fs = _floats(rest)
    if not name or not fs:
        return None
    return name, fs


def _parse_resource_line(val: str) -> tuple[str, str] | None:
    if ',' not in val:
        return None
    slot, _, ref = val.partition(',')
    slot, ref = slot.strip(), ref.strip()
    if not slot or not ref:
        return None
    return slot, ref


def _extract_heating_params(props: dict[str, list[float]], sec: ExtSection) -> dict[str, Any] | None:
    pos_v = props.get('ev0_pos') or (_floats(sec.get('POSITION')) if sec.get('POSITION') else None)
    if not pos_v or len(pos_v) < 3:
        return None
    inner = (props.get('ev0_inner') or [_float(sec.get('INNER_RADIUS'), 0.08)])[0]
    thick_inv = (props.get('ev0_thicknessInv') or [_float(sec.get('THICKNESS_INV'), 8.0)])[0]
    tint = (props.get('ev0_tint') or [_float(sec.get('TINT'), 1.0)])[0]
    sym_x = (props.get('ev0_symmetryX') or [1.0 if _bool(sec.get('SYMMETRY_X'), False) else 0.0])[0]
    area_scale = props.get('ev0_areaScale')
    out: dict[str, Any] = {
        'position': [float(pos_v[0]), float(pos_v[1]), float(pos_v[2])],
        'innerRadiusM': round(float(inner), 4),
        'thicknessInv': round(float(thick_inv), 4),
        'tint': round(float(tint), 4),
        'mirrorX': bool(sym_x >= 0.5),
        'tempMinC': round(_float(sec.get('TEMP_MIN'), 420.0), 1),
        'tempMaxC': round(_float(sec.get('TEMP_MAX'), 950.0), 1),
    }
    if area_scale and len(area_scale) >= 3:
        out['areaScale'] = _r3(area_scale[:3])
    return out


def apply_shader_replacements(cfg: ExtConfig, car_dir: str | None, textures: dict[str, bytes],
                              materials: list[dict[str, Any]], nodes: list[dict[str, Any]],
                              ext_tex_fn: Callable[[str, str], bytes | None] | None = None) -> list[dict[str, Any]]:
    """Apply `[SHADER_REPLACEMENT_*]`, `[MATERIAL_ADJUSTMENT_*]`, `[Material_*]`, and `[LOCAL_CUBEMAP_*]`
    to KN5 `materials` & `textures`, returning raw `ExtMaterialFxEntry` dicts (before GLB shift/remap)."""
    fx_by_mat: dict[str, dict[str, Any]] = {}

    def ensure_fx(mat_name: str, kind: str = 'custom') -> dict[str, Any]:
        entry = fx_by_mat.get(mat_name)
        if entry is None:
            entry = {'material': mat_name, 'kind': kind}
            fx_by_mat[mat_name] = entry
        elif entry['kind'] == 'custom' and kind != 'custom':
            entry['kind'] = kind
        return entry

    def target_mat_indices(sec: ExtSection) -> list[int]:
        idxs: list[int] = []
        seen: set[int] = set()
        for mpat in sec.get_all('MATERIALS'):
            for i in match_materials(mpat, materials):
                if i not in seen:
                    seen.add(i)
                    idxs.append(i)
        for npat in sec.get_all('MESHES'):
            for ni in match_nodes(npat, nodes, materials, include_ancestors=True, meshes_only=True):
                mi = nodes[ni]['mesh']['mat']
                if 0 <= mi < len(materials) and mi not in seen:
                    seen.add(mi)
                    idxs.append(mi)
        # Car paint template fallback to CarPaintMaterial default
        if not idxs and sec.kv.get('_FX_KIND', '').startswith('carpaint') and cfg.defaults.get('CarPaintMaterial'):
            for i in match_materials(cfg.defaults['CarPaintMaterial'], materials):
                if i not in seen:
                    seen.add(i)
                    idxs.append(i)
        return idxs

    for sec in cfg.sections:
        up = sec.upper
        is_shader_rep = up.startswith('SHADER_REPLACEMENT')
        is_mat_adj = up.startswith('MATERIAL_ADJUSTMENT')
        is_local_cube = up.startswith('LOCAL_CUBEMAP')
        fx_kind = sec.kv.get('_FX_KIND', '')
        is_tpl_mat = bool(fx_kind)

        if not (is_shader_rep or is_mat_adj or is_local_cube or is_tpl_mat):
            continue

        idxs = target_mat_indices(sec)
        if is_local_cube and not idxs:
            # Local cubemap without explicit materials boosts reflection on car paint/glass materials
            for m_name, entry in fx_by_mat.items():
                if entry['kind'].startswith('carpaint') or 'glass' in entry['kind']:
                    entry['reflectionBoost'] = max(float(entry.get('reflectionBoost', 0.0)), 0.35)
            continue
        if not idxs:
            continue

        # Parse PROP_* and RESOURCE_* lines
        props_vec: dict[str, list[float]] = {}
        resources: list[tuple[str, str]] = []
        for k, v in sec.items:
            ku = k.upper()
            if ku.startswith('PROP_'):
                parsed = _parse_prop_line(v)
                if parsed:
                    props_vec[parsed[0]] = parsed[1]
            elif ku.startswith('RESOURCE_'):
                parsed_r = _parse_resource_line(v)
                if parsed_r:
                    resources.append(parsed_r)

        shader_override = sec.get('SHADER', '').strip()
        blend_override = sec.get('BLEND_MODE', '').strip().upper()
        cull_override = sec.get('CULL_MODE', '').strip().upper()
        is_trans_str = sec.get('IS_TRANSPARENT', '').strip()
        emissive_str = sec.get('EMISSIVE', '').strip()

        # Detect exhaust heating from shader name or ev0_pos prop
        is_heating = (fx_kind == 'exhaust_heating'
                      or 'heating' in shader_override.lower()
                      or 'ev0_pos' in props_vec)

        for mi in idxs:
            m = materials[mi]
            mname = m['name']
            ext_props = m.setdefault('ext_props', {})

            if shader_override:
                m['shader'] = shader_override
            if blend_override:
                if blend_override in ('ALPHA_BLEND', '1', 'TRANSPARENT'):
                    m['blend'] = 1
                elif blend_override in ('ALPHA_TEST', '2'):
                    m['alpha_tested'] = True
                elif blend_override in ('OPAQUE', '0', 'NONE'):
                    m['blend'] = 0
            if is_trans_str:
                m['blend'] = 1 if _bool(is_trans_str, False) else 0
            if cull_override in ('OFF', 'NONE', '2', 'DOUBLE', 'DOUBLESIDED'):
                m['double_sided'] = True
            if emissive_str:
                ext_props['ksEmissive'] = _parse_color(emissive_str, default=(0.0, 0.0, 0.0))

            for pname, pvals in props_vec.items():
                m['props'] = {**m['props'], pname: float(pvals[0])}
                ext_props[pname] = pvals

            for slot, ref in resources:
                raw_tex = _load_ext_texture(car_dir, sec.source_dir, ref, ext_tex_fn)
                if raw_tex is not None:
                    tname = f'ext:{os.path.basename(ref.replace(chr(92), "/"))}'
                    textures[tname] = raw_tex
                    m['maps'] = {**m['maps'], slot: tname}

            if is_local_cube:
                entry = ensure_fx(mname)
                boost = _float(sec.get('INTENSITY') or sec.get('REFLECTION_MULT'), 0.4)
                entry['reflectionBoost'] = round(max(float(entry.get('reflectionBoost', 0.0)), boost), 3)
                continue

            # Car paint template or smCarPaint shader
            if fx_kind.startswith('carpaint') or shader_override.lower().startswith('smcarpaint'):
                kind = fx_kind or 'carpaint_metallic'
                entry = ensure_fx(mname, kind)
                entry['kind'] = kind
                fc = _float(sec.get('FRESNELC'), 0.04)
                fmax = _float(sec.get('FRESNELMAX'), 1.0)
                bright = _float(sec.get('BRIGHTNESSADJUSTMENT'), 1.0)
                spec_base = _floats(sec.get('SPECULARBASE', '0.8, 70'))
                base_exp = spec_base[1] if len(spec_base) >= 2 else 70.0
                colored = 'COLORED' in sec.get('CLEARCOATSPECULAR', '').upper() or _float(sec.get('COLOREDSPECULAR'), 0.0) > 0.25
                m['car_paint'] = {
                    'materials': [mname],
                    'fresnel_c': fc,
                    'fresnel_max': fmax,
                    'brightness': bright,
                    'base_exp': base_exp,
                    'colored': colored,
                }
                flakes = _float(sec.get('FLAKESK') or sec.get('FLAKES'), 0.0)
                if flakes > 0:
                    entry['flakes'] = round(min(1.0, flakes), 3)
                fscale = _float(sec.get('FLAKESSCALE'), 0.0)
                if fscale > 0:
                    entry['flakeScale'] = round(fscale, 3)
                cc = _float(sec.get('CLEARCOATTHICKNESS') or sec.get('CLEARCOAT'), -1.0)
                if cc >= 0:
                    entry['clearcoat'] = round(min(1.0, cc), 3)
                ccr = _float(sec.get('CLEARCOATROUGHNESS'), -1.0)
                if ccr >= 0:
                    entry['clearcoatRoughness'] = round(min(1.0, ccr), 3)
                colored_spec = _float(sec.get('COLOREDSPECULAR'), 1.0 if colored else 0.0)
                if colored_spec > 0:
                    entry['coloredSpecular'] = round(min(1.0, colored_spec), 3)
                irid = _float(sec.get('IRIDESCENCE'), 0.0)
                if irid > 0:
                    entry['iridescence'] = round(min(1.0, irid), 3)
                shift_raw = sec.get('CHAMELEONCOLOR') or sec.get('PEARLCOLOR') or sec.get('SHIFTCOLOR') or sec.get('COLOR_2')
                if shift_raw:
                    entry['shiftColor'] = _parse_color(shift_raw)

            elif fx_kind in ('glass', 'photoelastic_glass') or shader_override.lower().startswith('smglass'):
                kind = fx_kind or 'glass'
                entry = ensure_fx(mname, kind)
                entry['kind'] = kind
                if sec.get('TINT') or sec.get('COLOR'):
                    entry['tintColor'] = _parse_color(sec.get('TINT') or sec.get('COLOR'))
                op = _float(sec.get('OPACITY') or sec.get('ALPHA'), -1.0)
                if op >= 0:
                    entry['opacity'] = round(min(1.0, op), 3)
                irid = _float(sec.get('IRIDESCENCE'), 0.0)
                if irid > 0:
                    entry['iridescence'] = round(min(1.0, irid), 3)
                rb = _float(sec.get('REFLECTIONBOOST'), 0.0)
                if rb > 0:
                    entry['reflectionBoost'] = round(rb, 3)

            elif fx_kind in ('pbr_interior', 'digital_screen', 'license_plate'):
                ensure_fx(mname, fx_kind)

            if is_heating:
                heating = _extract_heating_params(props_vec, sec)
                if heating is not None:
                    entry = ensure_fx(mname, 'exhaust_heating')
                    entry['kind'] = 'exhaust_heating'
                    entry['heating'] = heating

            # Dynamic [MATERIAL_ADJUSTMENT_*] bound to a signal/condition
            if is_mat_adj:
                cond = sec.get('CONDITION') or sec.get('INPUT') or ''
                src = map_signal_source(cond, default='') if cond else ''
                if src:
                    entry = ensure_fx(mname)
                    adjs = entry.setdefault('adjustments', [])
                    lag_s = _float(sec.get('LAG'), 0.0)
                    for k_key, prop_name in (
                        ('KEY_0', None),
                        ('EMISSIVE', 'emissive'),
                        ('COLOR', 'color'),
                        ('OPACITY', 'opacity'),
                        ('ROUGHNESS', 'roughness'),
                        ('METALNESS', 'metalness'),
                    ):
                        if k_key == 'KEY_0':
                            # AC MATERIAL_ADJUSTMENT: KEY_0 = ksEmissive, VALUE_0 = 10, 0, 0, VALUE_0_OFF = 0, 0, 0
                            for idx_k in range(8):
                                kk = sec.get(f'KEY_{idx_k}', '').strip().lower()
                                vv = sec.get(f'VALUE_{idx_k}', '').strip()
                                if not kk or not vv:
                                    continue
                                mapped_p = _map_adjustment_prop(kk)
                                if not mapped_p:
                                    continue
                                v_off = sec.get(f'VALUE_{idx_k}_OFF', '').strip()
                                adj_item: dict[str, Any] = {
                                    'source': src,
                                    'property': mapped_p,
                                    'value': _parse_color(vv) if mapped_p in ('emissive', 'color') else round(_float(vv), 4),
                                }
                                if v_off:
                                    adj_item['offValue'] = (
                                        _parse_color(v_off) if mapped_p in ('emissive', 'color') else round(_float(v_off), 4)
                                    )
                                if lag_s > 0:
                                    adj_item['lagS'] = round(lag_s, 4)
                                adjs.append(adj_item)
                        elif prop_name and sec.get(k_key):
                            vv = sec.get(k_key)
                            v_off = sec.get(f'OFF_{k_key}') or sec.get(f'{k_key}_OFF') or ''
                            adj_item = {
                                'source': src,
                                'property': prop_name,
                                'value': _parse_color(vv) if prop_name in ('emissive', 'color') else round(_float(vv), 4),
                            }
                            if v_off:
                                adj_item['offValue'] = (
                                    _parse_color(v_off) if prop_name in ('emissive', 'color') else round(_float(v_off), 4)
                                )
                            if lag_s > 0:
                                adj_item['lagS'] = round(lag_s, 4)
                            adjs.append(adj_item)

    return list(fx_by_mat.values())


def _map_adjustment_prop(ac_prop: str) -> str | None:
    p = ac_prop.lower()
    if 'emissive' in p:
        return 'emissive'
    if 'alpha' in p or 'opacity' in p:
        return 'opacity'
    if 'rough' in p or 'specularexp' in p:
        return 'roughness'
    if 'metal' in p:
        return 'metalness'
    if 'diffuse' in p or 'color' in p or 'ambient' in p:
        return 'color'
    return None


# ---------------------------------------------------------------------------------------------------------------------
# Signal source mapping
# ---------------------------------------------------------------------------------------------------------------------


def map_signal_source(raw: str, default: str = 'headlights') -> str:
    """Map an AC extension section/input/condition name to a canonical `ExtSignalSource`."""
    if not raw:
        return default
    s = re.sub(r'[^a-z0-9_]+', '_', raw.strip().lower()).strip('_')
    if s in VALID_SIGNALS:
        return s
    # Strip common prefixes
    for pref in ('emissive_', 'light_', 'bind_to_', 'input_', 'condition_'):
        if s.startswith(pref):
            s = s[len(pref):]
    # Extra switches A..H
    m_ex = re.search(r'(?:^|_)extra_?([a-h])(?:_|$|\d)', s)
    if m_ex:
        return f'extra_{m_ex.group(1)}'
    # Tokenize on non-alphanumerics so substrings like SPOILER (oil), COCKPIT (pit),
    # HANDBRAKE (brake), or NUMBERS (ers) never false-match unrelated signals.
    toks = set(re.findall(r'[a-z0-9]+', s))
    toks_alpha = set(re.findall(r'[a-z]+', s))
    has = lambda *ws: bool(toks.intersection(ws) or toks_alpha.intersection(ws))  # noqa: E731

    if has('highbeam') or {'high', 'beam'}.issubset(toks_alpha):
        return 'high_beam'
    if has('lowbeam') or {'low', 'beam'}.issubset(toks_alpha):
        return 'low_beam'
    if has('headlight', 'headlights') or s in ('lights', 'light', 'front_light', 'front_lights', 'tail', 'taillight', 'taillights'):
        return 'headlights'
    if has('parking', 'parkinglight', 'parkinglights', 'sidelight', 'sidelights'):
        return 'parking'
    if has('drl', 'daytime', 'always', 'running') or s == '1':
        return 'always'
    if has('handbrake'):
        return 'other' if default == '' else default
    if has('brake', 'brakes', 'braking', 'brakelight', 'brakelights', 'stoplight', 'stoplights', 'stop'):
        return 'brake'
    if has('reverse', 'reversing', 'backup'):
        return 'reverse'
    if has('hazard', 'hazards'):
        return 'hazard'
    if has('turn', 'turnsignal', 'turnsignals', 'turning', 'blinker', 'blinkers', 'indicator', 'indicators') and (
        has('left', 'l') or s.endswith('_l')
    ):
        return 'turn_left'
    if has('turn', 'turnsignal', 'turnsignals', 'turning', 'blinker', 'blinkers', 'indicator', 'indicators') and (
        has('right', 'r') or s.endswith('_r')
    ):
        return 'turn_right'
    if has('turn', 'turnsignal', 'turnsignals', 'blinker', 'blinkers'):
        return 'hazard'
    if has('fog', 'foglight', 'foglights'):
        return 'fog_rear' if has('rear', 'back') else 'fog_front'
    if has('rain', 'rainlight', 'wet', 'wiper', 'wipers'):
        return 'rain_light'
    if has('license', 'licenseplate', 'licence', 'plate'):
        return 'license_plate'
    if has('door', 'doors', 'opendoor', 'opendoors'):
        return 'open_door'
    if has('dash', 'dashboard', 'instrument', 'instruments', 'gauge', 'gauges', 'cluster'):
        return 'dash'
    if has('interior', 'cabin', 'dome', 'ambient'):
        return 'interior'
    if has('pit', 'pitlimiter', 'limiter'):
        return 'pit_limiter'
    if has('abs'):
        return 'abs'
    if has('tc', 'traction'):
        return 'tc'
    if has('drs'):
        return 'drs'
    if has('kers'):
        return 'kers'
    if has('ers', 'mgu', 'mguk', 'hybrid'):
        return 'ers'
    if has('rpm', 'rpms', 'rev', 'revs', 'shift', 'shiftlight'):
        return 'rpm'
    if has('speed', 'speedkmh', 'kmh', 'mph'):
        return 'speed'
    if has('throttle', 'gas', 'pedal'):
        return 'throttle'
    if has('steer', 'steering'):
        return 'steer'
    if has('turbo', 'boost'):
        return 'turbo'
    if has('fuel'):
        return 'fuel_low'
    if has('water', 'watertemp', 'coolant'):
        return 'water_temp'
    if has('oil', 'oiltemp'):
        return 'oil_temp'
    if has('stall', 'stalled', 'battery') or 'engine_off' in s or 'check_engine' in s:
        return 'engine_stalled'
    return default


def _mean_node_z(node_indices: list[int], nodes: list[dict[str, Any]], shift: np.ndarray | None = None) -> float | None:
    zs = []
    sz = float(shift[2]) if shift is not None else 0.0
    for idx in node_indices:
        if 0 <= idx < len(nodes):
            me = nodes[idx].get('mesh')
            if me is not None and len(me['pos']):
                w = nodes[idx]['world']
                pts = me['pos'] @ w[:3, :3].T + w[:3, 3]
                zs.append(float(pts[:, 2].mean()) + sz)
            else:
                zs.append(float(nodes[idx]['world'][2, 3]) + sz)
    return float(np.mean(zs)) if zs else None


def _infer_emissive_role(source: str, name_hint: str = '', mean_z: float | None = None) -> str:
    if source == 'brake':
        return 'brake'
    if source == 'reverse':
        return 'reverse'
    if source == 'turn_left':
        return 'turn_left'
    if source == 'turn_right':
        return 'turn_right'
    if source in ('interior', 'dash', 'open_door'):
        return 'interior'
    if source in ('fog_rear', 'rain_light', 'license_plate'):
        return 'rear'
    if source in ('high_beam', 'low_beam', 'fog_front'):
        return 'front'
    toks = set(re.findall(r'[a-z]+', name_hint.lower()))
    if toks.intersection(('rear', 'tail', 'taillight', 'taillights', 'stop', 'brake', 'back')):
        return 'rear'
    if toks.intersection(('front', 'head', 'headlight', 'headlights', 'beam', 'drl')):
        return 'front'
    if toks.intersection(('int', 'interior', 'dash', 'cockpit', 'cabin', 'gauge')):
        return 'interior'
    if mean_z is not None:
        if mean_z < -0.25:
            return 'rear'
        if mean_z > 0.25:
            return 'front'
    return 'front' if source in ('headlights', 'parking') else 'other'


# ---------------------------------------------------------------------------------------------------------------------
# Tyres FX (`[TYRES_FX*]`)
# ---------------------------------------------------------------------------------------------------------------------


def _default_compound_short(data: dict[str, str]) -> str | None:
    lower = {k.lower(): v for k, v in data.items()}
    raw = lower.get('tyres.ini', '')
    if not raw:
        return None
    cp = configparser.ConfigParser(inline_comment_prefixes=(';',), strict=False, interpolation=None)
    cp.optionxform = str
    head = re.search(r'^\s*\[', raw, re.M)
    try:
        cp.read_string(raw[head.start():] if head else '')
    except configparser.ParsingError:
        pass
    idx = _int(cp['COMPOUND_DEFAULT'].get('INDEX', '0'), 0) if cp.has_section('COMPOUND_DEFAULT') else 0
    sec = 'FRONT' if idx == 0 else f'FRONT_{idx}'
    if not cp.has_section(sec):
        return None
    return cp[sec].get('SHORT_NAME', '').strip() or None


def parse_tyres_fx(cfg: ExtConfig, data: dict[str, str], nodes: list[dict[str, Any]],
                   materials: list[dict[str, Any]]) -> dict[str, Any]:
    """Extract `[TYRES_FX*]` compound meshes, custom textures, spikes, and visual FX metadata."""
    short = _default_compound_short(data)
    compound_meshes: dict[str, list[str]] = {}
    all_compound_set: set[str] = set()
    sets: list[tuple[set[str], set[str]]] = []
    tyres_fx: dict[str, Any] = {}
    spike_nodes: list[str] = []
    custom_textures: list[dict[str, str]] = []

    loose = lambda name: name.replace('_', '').lower()  # noqa: E731

    for sec in cfg.sections:
        up = sec.upper
        if up == 'TYRES_FX' or up.startswith('TYRES_FX_GENERAL'):
            if sec.get('DIRT_GAIN') or sec.get('DIRT_MULT'):
                tyres_fx['dirtGain'] = round(_float(sec.get('DIRT_GAIN') or sec.get('DIRT_MULT'), 0.65), 3)
            if sec.get('WEAR_GAIN') or sec.get('WEAR_MULT'):
                tyres_fx['wearGain'] = round(_float(sec.get('WEAR_GAIN') or sec.get('WEAR_MULT'), 0.5), 3)
            if sec.get('WET_SHEEN') or sec.get('WATER_REFLECTION'):
                tyres_fx['wetSheen'] = round(_float(sec.get('WET_SHEEN') or sec.get('WATER_REFLECTION'), 0.7), 3)
            if sec.get('PATTERN_STYLE') or sec.get('STYLE'):
                tyres_fx['patternStyle'] = (sec.get('PATTERN_STYLE') or sec.get('STYLE')).strip()
        elif up.startswith('TYRES_FX_CUSTOM_MESHES'):
            for k, v in sec.kv.items():
                m = re.fullmatch(r'TYRES_(\d+)', k)
                if m and f'TYRES_{m[1]}_MESHES' in sec.kv:
                    comps = {c.strip() for c in _split_list(v) if c.strip()}
                    meshes = {s.strip() for s in _split_list(sec.kv[f'TYRES_{m[1]}_MESHES']) if s.strip()}
                    if comps and meshes:
                        sets.append((comps, meshes))
        elif up.startswith('TYRES_FX_SPIKES'):
            for pat in sec.get_all('MESHES') or sec.get_all('NAME'):
                for ni in match_nodes(pat, nodes, materials, include_ancestors=True, meshes_only=True):
                    if nodes[ni]['name'] not in spike_nodes:
                        spike_nodes.append(nodes[ni]['name'])
        elif short and re.fullmatch(rf'TYRES_FX_CUSTOMTEXTURE_{re.escape(short)}(_\d+)?', up, re.I):
            mat_name = sec.get('MATERIAL', '').strip()
            if mat_name:
                custom_textures.append({
                    'material': mat_name,
                    'txDiffuse': sec.get('TXDIFFUSE', '').strip(),
                    'txNormal': sec.get('TXNORMAL', '').strip(),
                    'source_dir': sec.source_dir,
                })

    # Resolve compound mesh patterns to concrete KN5 mesh node names
    hidden_indices: set[int] = set()
    alt_compound_indices: set[int] = set()
    if sets:
        all_loose = {loose(m) for _, ms in sets for m in ms}
        keep_raw = next((ms for comps, ms in sets if short and short in comps), None)

        # Map each declared compound key -> concrete KN5 mesh names
        for comps, ms in sets:
            ms_loose = {loose(m) for m in ms}
            resolved_names: list[str] = []
            for i, n in enumerate(nodes):
                if n.get('mesh') is None:
                    continue
                if ms_loose.intersection(map(loose, [n['name'], *_ancestors(nodes, i)])):
                    if n['name'] not in resolved_names:
                        resolved_names.append(n['name'])
                    all_compound_set.add(n['name'])
            if resolved_names:
                for c in sorted(comps):
                    key = re.sub(r'[^a-z0-9_]+', '_', c.lower()).strip('_') or c.lower()
                    compound_meshes[key] = resolved_names

        # Only hide non-default compound meshes when the default compound actually matches a declared set
        if keep_raw is not None:
            keep_loose = {loose(m) for m in keep_raw}
            hide_loose = all_loose - keep_loose
            for i, n in enumerate(nodes):
                if n.get('mesh') is None:
                    continue
                if hide_loose.intersection(map(loose, [n['name'], *_ancestors(nodes, i)])):
                    hidden_indices.add(i)
                    alt_compound_indices.add(i)

    if compound_meshes:
        tyres_fx['compoundMeshes'] = compound_meshes
        tyres_fx['allCompoundMeshes'] = sorted(all_compound_set)
    if spike_nodes:
        tyres_fx['spikeNodes'] = spike_nodes

    return {
        'compound': short,
        'tyresFx': tyres_fx if tyres_fx else None,
        'hiddenIndices': hidden_indices,
        'altCompoundIndices': alt_compound_indices,
        'customTextures': custom_textures,
    }


# ---------------------------------------------------------------------------------------------------------------------
# Stock AC INI parsers (`data/lights.ini`, `data/flames.ini`, `data/wing_animations.ini`)
# ---------------------------------------------------------------------------------------------------------------------


def _read_ini_sections(text: str) -> list[tuple[str, dict[str, str]]]:
    out: list[tuple[str, dict[str, str]]] = []
    if not text:
        return out
    for header, items in _parse_raw_sections(text):
        kv = {k.upper(): v for k, v in items}
        out.append((header, kv))
    return out


def _parse_stock_lights_ini(data_lower: dict[str, str], nodes: list[dict[str, Any]],
                            materials: list[dict[str, Any]],
                            shift: np.ndarray | None = None) -> list[dict[str, Any]]:
    raw = data_lower.get('lights.ini', '')
    if not raw:
        return []
    out: list[dict[str, Any]] = []
    for idx, (sec_name, kv) in enumerate(_read_ini_sections(raw)):
        up = sec_name.upper()
        is_light = up.startswith('LIGHT_')
        is_brake = up.startswith('BRAKE_')
        if not (is_light or is_brake):
            continue
        name = kv.get('NAME', '').strip()
        if not name:
            continue
        matched = match_nodes(name, nodes, materials, include_ancestors=True, meshes_only=True)
        node_names = sorted({nodes[i]['name'] for i in matched}) if matched else [name]
        color = _parse_color(kv.get('COLOR', '10,10,10'), default=(10.0, 10.0, 10.0), is_lights_ini=True)
        off_color = _parse_color(kv['OFF_COLOR'], default=(0.0, 0.0, 0.0), is_lights_ini=True) if kv.get('OFF_COLOR') else None
        if is_brake:
            src = 'brake'
            role = 'brake'
        else:
            role_raw = kv.get('ROLE') or kv.get('FUNCTION') or ''
            src = map_signal_source(role_raw, default='headlights') if role_raw else 'headlights'
            role = _infer_emissive_role(src, name, mean_z=_mean_node_z(matched, nodes, shift))
        entry: dict[str, Any] = {
            'id': f'stock_{up.lower()}_{idx}',
            'source': src,
            'nodes': node_names,
            'materials': [],
            'color': color,
            'role': role,
        }
        if off_color and any(c > 0 for c in off_color):
            entry['offColor'] = off_color
        blink_t = _float(kv.get('FLASHING_BLINK_TIME'), 0.0)
        if blink_t > 0:
            entry['blinkHz'] = round(1.0 / (2.0 * blink_t), 3)
        out.append(entry)
    return out


def _parse_stock_flames_ini(data_lower: dict[str, str], shift: np.ndarray) -> list[dict[str, Any]]:
    raw = data_lower.get('flames.ini', '')
    if not raw:
        return []
    out: list[dict[str, Any]] = []
    for sec_name, kv in _read_ini_sections(raw):
        if not sec_name.upper().startswith('FLAME_'):
            continue
        pos = _vec3(kv.get('POSITION', ''))
        if not kv.get('POSITION'):
            continue
        direction = _norm_dir(_vec3(kv.get('DIRECTION', '0,0,-1'), (0.0, 0.0, -1.0)), (0.0, 0.0, -1.0))
        size = _float(kv.get('VSIZE') or kv.get('SIZE') or kv.get('HSIZE'), 0.18)
        out.append({
            'position': _pos_to_glb(pos, shift),
            'direction': direction,
            'sizeM': round(max(0.03, size), 4),
            'color': [1.0, 0.48, 0.12],
        })
    return out


def _parse_aero_dynamic_controllers(data_lower: dict[str, str]) -> dict[int, dict[str, Any]]:
    """Map wing index -> aero.ini `[DYNAMIC_CONTROLLER_n]` input signal and input range."""
    raw = data_lower.get('aero.ini', '')
    if not raw:
        return {}
    by_wing: dict[int, dict[str, Any]] = {}
    for sec_name, kv in _read_ini_sections(raw):
        if not sec_name.upper().startswith('DYNAMIC_CONTROLLER_'):
            continue
        wing_i = _int(kv.get('WING'), -1)
        if wing_i < 0:
            continue
        inp = (kv.get('INPUT') or '').strip().upper()
        if inp == 'BRAKE':
            src = 'brake'
            lo, hi = 0.05, 0.85
        elif inp in ('GAS', 'THROTTLE'):
            src = 'throttle'
            lo, hi = 0.05, 1.0
        elif inp == 'DRS':
            src = 'drs'
            lo, hi = 0.0, 1.0
        elif inp in ('SPEED_KMH', 'SPEED'):
            src = 'speed'
            lo, hi = 80.0, 220.0
        else:
            continue
        # Extract input domain from inline LUT `(|x0=y0|x1=y1|)` or referenced `.lut` file when available
        lut_raw = (kv.get('LUT') or '').strip()
        xs: list[float] = []
        if lut_raw.startswith('(') and '=' in lut_raw:
            for pair in lut_raw.strip('()|').split('|'):
                if '=' in pair:
                    xs.append(_float(pair.split('=', 1)[0], math.nan))
        elif lut_raw and lut_raw.lower() in data_lower:
            for line in data_lower[lut_raw.lower()].splitlines():
                line = line.split(';', 1)[0].strip()
                if '|' in line:
                    xs.append(_float(line.split('|', 1)[0], math.nan))
        xs = [x for x in xs if math.isfinite(x)]
        if len(xs) >= 2 and max(xs) > min(xs):
            lo, hi = min(xs), max(xs)
        by_wing.setdefault(wing_i, {'source': src, 'minInput': lo, 'maxInput': hi})
    return by_wing


def _parse_stock_wing_animations(data_lower: dict[str, str], car_dir: str | None) -> list[tuple[dict[str, Any], str | None]]:
    raw = data_lower.get('wing_animations.ini', '')
    if not raw:
        return []
    dyn_by_wing = _parse_aero_dynamic_controllers(data_lower)
    drs_wings: set[int] = set()
    if data_lower.get('drs.ini'):
        for sec_name, kv in _read_ini_sections(data_lower['drs.ini']):
            if sec_name.upper().startswith('WING_'):
                wi = _int(kv.get('WING'), -1)
                if wi >= 0:
                    drs_wings.add(wi)
    out: list[tuple[dict[str, Any], str | None]] = []
    for idx, (sec_name, kv) in enumerate(_read_ini_sections(raw)):
        if not sec_name.upper().startswith('ANIMATION_'):
            continue
        fname = kv.get('FILE', '').strip()
        ksanim_path = _find_ksanim(car_dir, fname) if fname else None
        clip_name = f'ext_wing_{idx}' if ksanim_path else None
        wing_i = _int(kv.get('WING'), -1)
        explicit_inp = (kv.get('INPUT') or kv.get('TYPE') or '').strip().upper()
        if wing_i >= 0 and wing_i in dyn_by_wing:
            ctrl = dyn_by_wing[wing_i]
            src = ctrl['source']
            min_v = ctrl['minInput']
            max_v = ctrl['maxInput']
        elif wing_i >= 0 and wing_i in drs_wings:
            src = 'drs'
            min_v, max_v = 0.0, 1.0
        elif explicit_inp:
            if 'DRS' in explicit_inp:
                src = 'drs'
            elif 'BRAKE' in explicit_inp:
                src = 'brake'
            elif 'GAS' in explicit_inp or 'THROTTLE' in explicit_inp:
                src = 'throttle'
            else:
                src = 'speed'
            min_v = _float(kv.get('MIN'), 80.0 if src == 'speed' else 0.0)
            max_v = _float(kv.get('MAX'), 200.0 if src == 'speed' else 1.0)
        elif wing_i >= 0:
            # WING=<n> with no dynamic controller or DRS entry is a static setup-angle animation, not speed-driven
            continue
        else:
            # Direct MIN/MAX without a WING index (explicit speed-driven wing animation)
            src = 'speed'
            min_v = _float(kv.get('MIN'), 80.0)
            max_v = _float(kv.get('MAX'), 200.0)
        speed_rate = _float(kv.get('SPEED'), 2.0)
        dur = round(1.0 / max(0.2, speed_rate), 3) if speed_rate > 0 else 0.5
        entry: dict[str, Any] = {
            'id': f'wing_{idx}',
            'kind': 'wing',
            'source': src,
            'durationS': dur,
            'minInput': round(min_v, 3),
            'maxInput': round(max_v, 3),
        }
        if _bool(kv.get('INVERTED'), False):
            entry['invert'] = True
        if clip_name:
            entry['clipName'] = clip_name
        out.append((entry, ksanim_path))
    return out


def _find_ksanim(car_dir: str | None, fname: str) -> str | None:
    parts = _split_rel_parts(fname)
    if not car_dir or not parts:
        return None
    roots = allowed_roots(car_dir)
    for base in (
        os.path.join(car_dir, 'animations'),
        os.path.join(car_dir, 'extension'),
        car_dir,
    ):
        found = resolve_contained_file(roots, fname, base_dir=base)
        if found:
            return found
    # Case-insensitive search in animations/
    anim_dir = os.path.join(car_dir, 'animations')
    real_root = os.path.realpath(car_dir)
    real_anim = os.path.realpath(anim_dir)
    if os.path.isdir(real_anim) and _is_within_root(real_root, real_anim, allow_equal=False):
        base_low = parts[-1].lower()
        for f in os.listdir(real_anim):
            if f.lower() == base_low:
                found = resolve_contained_file(car_dir, f, base_dir=real_anim)
                if found:
                    return found
    return None


# ---------------------------------------------------------------------------------------------------------------------
# Complete `CarExtFx` (version: 1) builder
# ---------------------------------------------------------------------------------------------------------------------


def _auto_detect_brake_discs(nodes: list[dict[str, Any]]) -> tuple[list[str], list[str]]:
    front: list[str] = []
    rear: list[str] = []
    for i, nd in enumerate(nodes):
        if nd.get('mesh') is None:
            continue
        names = [nd['name'], *_ancestors(nodes, i)]
        joined = ' '.join(names).upper()
        if not ('DISC' in joined or 'ROTOR' in joined):
            continue
        if any(k in joined for k in ('DISC_LF', 'DISC_RF', 'WHEEL_LF', 'WHEEL_RF', '_LF', '_RF', 'FRONT')):
            if nd['name'] not in front:
                front.append(nd['name'])
        elif any(k in joined for k in ('DISC_LR', 'DISC_RR', 'WHEEL_LR', 'WHEEL_RR', '_LR', '_RR', 'REAR')):
            if nd['name'] not in rear:
                rear.append(nd['name'])
    return front, rear


def _auto_detect_windscreen_glass(nodes: list[dict[str, Any]], materials: list[dict[str, Any]]) -> tuple[list[str], list[str]]:
    gnodes: list[str] = []
    gmats: list[str] = []
    for nd in nodes:
        me = nd.get('mesh')
        if me is None:
            continue
        mname = materials[me['mat']]['name'] if 0 <= me['mat'] < len(materials) else ''
        comb = f"{nd['name']} {mname}".lower()
        if 'windscreen' in comb or 'windshield' in comb or 'front_glass' in comb:
            if nd['name'] not in gnodes:
                gnodes.append(nd['name'])
            if mname and mname not in gmats:
                gmats.append(mname)
    return gnodes, gmats


def build_ext_fx(
    cfg: ExtConfig,
    data: dict[str, str],
    nodes: list[dict[str, Any]],
    materials: list[dict[str, Any]],
    shift: np.ndarray,
    to_steer: np.ndarray | None = None,
    car_dir: str | None = None,
    material_fx: list[dict[str, Any]] | None = None,
    tyres_fx: dict[str, Any] | None = None,
) -> tuple[dict[str, Any] | None, dict[str, str]]:
    """Build the complete `CarExtFx` (version: 1) dict and `{clipName: ksanimPath}` map.

    Returns `(None, {})` when no extension FX data is present so vanilla cars stay lean.
    """
    data_lower = {k.lower(): v for k, v in (data or {}).items()}
    clip_paths: dict[str, str] = {}

    emissives: list[dict[str, Any]] = []
    lights: list[dict[str, Any]] = []
    led_panels: list[dict[str, Any]] = []
    refracting: list[dict[str, Any]] = []
    adaptive_emissive: dict[str, Any] | None = None
    self_lighting: dict[str, Any] | None = None
    brake_discs: dict[str, Any] = {}
    animations: list[dict[str, Any]] = []
    windscreen: dict[str, Any] = {'glassNodes': [], 'glassMaterials': [], 'wiperNodes': []}
    windscreen_touched = False
    physics_mesh_fx: list[dict[str, Any]] = []
    exhaust_flames: list[dict[str, Any]] = []
    particles: list[dict[str, Any]] = []
    odometers: list[dict[str, Any]] = []
    instruments: dict[str, Any] = {}
    displays: list[dict[str, Any]] = []
    mirrors: list[dict[str, Any]] = []
    extra_switches: list[dict[str, Any]] = []
    audio: dict[str, Any] = {}

    # 1. Transform heating positions on materialFx into GLB rig space
    mat_fx_out: list[dict[str, Any]] = []
    for entry in (material_fx or []):
        e2 = dict(entry)
        if 'heating' in e2:
            h = dict(e2['heating'])
            h['position'] = _pos_to_glb(h['position'], shift)
            e2['heating'] = h
        mat_fx_out.append(e2)

    # 2. Walk every preprocessed section of ext_config.ini (base + skin)
    for sec_i, sec in enumerate(cfg.sections):
        up = sec.upper

        # ---- Emissives: [EMISSIVE_*], [CUSTOM_EMISSIVE*], & [CustomEmissive*] ----
        if (up.startswith('EMISSIVE_') or up in ('CUSTOM_EMISSIVE', 'CUSTOMEMISSIVE')
                or up.startswith(('CUSTOM_EMISSIVE_', 'CUSTOMEMISSIVE_'))):
            _collect_emissive_section(sec, sec_i, nodes, materials, emissives, shift=shift)
            continue

        # ---- LED Panels: [LIGHT_LED_PANEL_*] ----
        if up.startswith('LIGHT_LED_PANEL'):
            n_hits = _resolve_node_names(sec, ('MESHES', 'NAME'), nodes, materials)
            m_hits = _resolve_mat_names(sec, ('MATERIALS',), materials)
            if n_hits or m_hits:
                mode_raw = sec.get('MODE', 'position').strip().lower()
                mode = mode_raw if mode_raw in ('position', 'class', 'flag', 'flash') else 'position'
                entry = {
                    'id': f'led_panel_{sec_i}',
                    'nodes': n_hits,
                    'materials': m_hits,
                    'color': _parse_color(sec.get('COLOR', '1,0.1,0.05')),
                    'mode': mode,
                }
                if sec.get('INTENSITY'):
                    entry['intensity'] = round(_float(sec.get('INTENSITY'), 1.0), 3)
                led_panels.append(entry)
            continue

        # ---- Dynamic Lights: [LIGHT_*] ----
        if up.startswith('LIGHT_'):
            _collect_light_section(sec, sec_i, shift, lights)
            continue

        # ---- Refracting Headlights: [REFRACTING_HEADLIGHT_*] ----
        if up.startswith('REFRACTING_HEADLIGHT'):
            surf_n = _resolve_node_names(sec, ('SURFACE', 'SURFACE_MESHES'), nodes, materials)
            surf_m = _resolve_mat_names(sec, ('SURFACE_MATERIALS',), materials)
            in_n = _resolve_node_names(sec, ('INSIDE', 'INSIDE_MESHES'), nodes, materials)
            in_m = _resolve_mat_names(sec, ('INSIDE_MATERIALS',), materials)
            entry = {
                'id': f'refract_{sec_i}',
                'surfaceNodes': surf_n,
                'surfaceMaterials': surf_m,
                'insideNodes': in_n,
                'insideMaterials': in_m,
            }
            if sec.get('ABSORPTION_POS') or sec.get('POSITION'):
                pos = _vec3(sec.get('POSITION') or sec.get('ABSORPTION_POS'))
                entry['position'] = _pos_to_glb(pos, shift)
            if sec.get('DIRECTION'):
                entry['direction'] = _norm_dir(_vec3(sec.get('DIRECTION'), (0.0, 0.0, 1.0)))
            if sec.get('MIRROR') or sec.get('SYMMETRY'):
                entry['mirrorX'] = _bool(sec.get('MIRROR') or sec.get('SYMMETRY'), True)
            if sec.get('COLOR'):
                entry['color'] = _parse_color(sec.get('COLOR'))
            if sec.get('INTENSITY'):
                entry['intensity'] = round(_float(sec.get('INTENSITY'), 1.0), 3)
            refracting.append(entry)
            continue

        # ---- Adaptive Emissive & Self Lighting ----
        if up == 'ADAPTIVE_EMISSIVE':
            adaptive_emissive = {
                'intensity': round(_float(sec.get('INTENSITY') or sec.get('MULT'), 1.0), 3),
                'headlightsDimming': round(_float(sec.get('HEADLIGHTS_DIMMING') or sec.get('DIMMING'), 0.5), 3),
            }
            continue
        if up == 'SELF_LIGHTING':
            sl: dict[str, Any] = {
                'enabled': _bool(sec.get('ENABLED') or sec.get('ACTIVE'), True),
                'color': _parse_color(sec.get('COLOR', '1,0.95,0.88')),
                'intensity': round(_float(sec.get('INTENSITY'), 0.6), 3),
            }
            if sec.get('POSITION'):
                sl['position'] = _pos_to_glb(_vec3(sec.get('POSITION')), shift)
            if sec.get('RANGE'):
                sl['rangeM'] = round(_float(sec.get('RANGE'), 1.5), 3)
            self_lighting = sl
            continue

        # ---- Brake Disc FX ----
        if up in ('BRAKEDISC_FX', 'BRAKEDISC_FX_FRONT', 'BRAKEDISC_FX_REAR'):
            _collect_brakedisc_section(sec, nodes, materials, brake_discs)
            continue

        # ---- Wipers & Windscreen FX ----
        if up.startswith('ANIMATED_WIPER') or up == 'BENDING_WIPER' or up == 'WINDSCREEN_FX':
            windscreen_touched = True
            _collect_windscreen_section(sec, sec_i, car_dir, nodes, materials, windscreen, animations, clip_paths)
            continue

        # ---- Generic / Extra Animations ----
        if up.startswith('ANIMATION_') or up.startswith('EXTRA_ANIMATION'):
            _collect_animation_section(sec, sec_i, car_dir, nodes, materials, animations, clip_paths)
            continue

        # ---- Shaking / Deforming / Seatbelt Physics Mesh FX ----
        if up.startswith(('SHAKING_EXHAUST', 'SHAKING_BONNET', 'SHAKING_BUMPER',
                          'DEFORMING_HOOD', 'DEFORMING_REAR', 'CAR_BEND_SEATBELTS')):
            _collect_physics_mesh_fx(sec, sec_i, nodes, materials, physics_mesh_fx)
            continue

        # ---- Exhaust Flames & Particles ----
        if up.startswith(('EXHAUST_FLAMES', 'PARTICLES_FX_EXHAUST_FLAMES')):
            _collect_exhaust_flame_section(sec, shift, exhaust_flames)
            continue
        if up.startswith(('PARTICLES_FX_EXHAUST', 'PARTICLES_FX_BRAKES', 'PARTICLES_FX_ENGINE')):
            _collect_particle_section(sec, shift, particles)
            continue

        # ---- Odometers ----
        if up in ('ODOMETER_MAIN', 'ODOMETER_TRIP'):
            _collect_odometer_section(sec, nodes, materials, shift, to_steer, odometers)
            continue

        # ---- Dashboard Indicators & Car Instruments ----
        if up.startswith('DASHBOARD_INDICATORS') or up == 'CAR_INSTRUMENTS' or up.startswith('INSTRUMENT_'):
            _collect_instruments_section(sec, sec_i, nodes, materials, instruments)
            continue

        # ---- Scriptable / Navigator Displays ----
        if up.startswith('SCRIPTABLE_DISPLAY') or up.startswith('NAVIGATOR') or sec.kv.get('_DISPLAY_KIND'):
            _collect_display_section(sec, sec_i, nodes, materials, displays)
            continue

        # ---- Real / Smart Mirrors ----
        if up.startswith('REAL_MIRROR') or up == 'SMART_MIRROR':
            _collect_mirror_section(sec, nodes, materials, mirrors)
            continue

        # ---- Extra Switches ----
        if up == 'EXTRA_SWITCHES':
            _collect_extra_switches(sec, extra_switches)
            continue

        # ---- Audio Tweaks ----
        if up.startswith('AUDIO_EVENT') or up == 'AUDIO_TWEAKS':
            _collect_audio_section(sec, audio)
            continue

    # 3. Stock data/lights.ini (merge without duplicating nodes already driven for the same source)
    existing_em = {(e['source'], tuple(e['nodes'])) for e in emissives}
    for st in _parse_stock_lights_ini(data_lower, nodes, materials, shift=shift):
        if (st['source'], tuple(st['nodes'])) not in existing_em:
            emissives.append(st)

    # 4. Stock data/flames.ini
    if not exhaust_flames:
        exhaust_flames.extend(_parse_stock_flames_ini(data_lower, shift))

    # 5. Stock data/wing_animations.ini
    for entry, kpath in _parse_stock_wing_animations(data_lower, car_dir):
        if kpath and entry.get('clipName'):
            clip_paths[entry['clipName']] = kpath
        animations.append(entry)

    # 6. Auto-discover animations/car_wiper*.ksanim & animations/car_lights.ksanim
    if car_dir:
        anim_dir = os.path.join(car_dir, 'animations')
        real_root = os.path.realpath(car_dir)
        real_anim = os.path.realpath(anim_dir)
        if os.path.isdir(real_anim) and _is_within_root(real_root, real_anim, allow_equal=False):
            anim_files = sorted(
                f for f in os.listdir(real_anim)
                if f.lower().endswith('.ksanim') and resolve_contained_file(car_dir, f, base_dir=real_anim)
            )
            has_wiper_clip = any(a['kind'] == 'wiper' and a.get('clipName') for a in animations)
            if not has_wiper_clip:
                wiper_files = [f for f in anim_files if 'wiper' in f.lower()]
                for wi, wf in enumerate(wiper_files):
                    resolved_wf = resolve_contained_file(car_dir, wf, base_dir=real_anim)
                    if not resolved_wf:
                        continue
                    cname = 'ext_wiper' if wi == 0 else f'ext_wiper_{wi}'
                    clip_paths[cname] = resolved_wf
                    animations.append({
                        'id': cname,
                        'kind': 'wiper',
                        'clipName': cname,
                        'source': 'rain_light',
                        'durationS': 1.2,
                        'loop': True,
                    })
                    windscreen['has3dWiperClip'] = True
                    windscreen_touched = True
            has_popup = any(a['kind'] == 'headlight_popup' for a in animations)
            if not has_popup:
                light_anim = next((f for f in anim_files if f.lower() == 'car_lights.ksanim'), None)
                resolved_la = resolve_contained_file(car_dir, light_anim, base_dir=real_anim) if light_anim else None
                if resolved_la:
                    cname = 'ext_anim_lights'
                    clip_paths[cname] = resolved_la
                    animations.append({
                        'id': cname,
                        'kind': 'headlight_popup',
                        'clipName': cname,
                        'source': 'headlights',
                        'durationS': 0.8,
                        'loop': False,
                    })

    # 7. Pop-up headlamps the extension config declares ([LIGHT_HEADLIGHTS] POPUP_ENABLED=1), raised by the headlights'
    # own animation (data/lights.ini LIGHT_ANIMATION_n, over its TIME). Only such a car: elsewhere a lights.ini
    # animation can be a cockpit switch
    popup_declared = any(sec.upper == 'LIGHT_HEADLIGHTS' and _bool(sec.get('POPUP_ENABLED'), False)
                         for sec in cfg.sections)
    if popup_declared and not any(a['kind'] == 'headlight_popup' for a in animations):
        for sec_name, kv in _read_ini_sections(data_lower.get('lights.ini', '')):
            if not sec_name.upper().startswith('LIGHT_ANIMATION_'):
                continue
            fname = kv.get('FILE', '').strip()
            kpath = _find_ksanim(car_dir, fname) if fname else None
            if not kpath:
                continue
            cname = f'ext_lights_{len(clip_paths)}'
            clip_paths[cname] = kpath
            animations.append({
                'id': cname,
                'kind': 'headlight_popup',
                'clipName': cname,
                'source': 'headlights',
                'durationS': round(max(0.1, _float(kv.get('TIME'), 0.8)), 3),
                'loop': False,
            })

    # Finalize windscreen auto-detection when touched
    if windscreen_touched:
        if not windscreen['glassNodes'] and not windscreen['glassMaterials']:
            gn, gm = _auto_detect_windscreen_glass(nodes, materials)
            windscreen['glassNodes'] = gn
            windscreen['glassMaterials'] = gm

    # Assemble final CarExtFx payload (omit empty fields; return None if completely empty)
    ext_fx: dict[str, Any] = {'version': 1}
    if emissives:
        ext_fx['emissives'] = emissives
    if lights:
        ext_fx['lights'] = lights
    if led_panels:
        ext_fx['ledPanels'] = led_panels
    if refracting:
        ext_fx['refractingHeadlights'] = refracting
    if adaptive_emissive:
        ext_fx['adaptiveEmissive'] = adaptive_emissive
    if self_lighting:
        ext_fx['selfLighting'] = self_lighting
    if mat_fx_out:
        ext_fx['materialFx'] = mat_fx_out
    if brake_discs:
        ext_fx['brakeDiscs'] = brake_discs
    if tyres_fx:
        ext_fx['tyresFx'] = tyres_fx
    if animations:
        ext_fx['animations'] = animations
    if windscreen_touched:
        ext_fx['windscreen'] = windscreen
    if physics_mesh_fx:
        ext_fx['physicsMeshFx'] = physics_mesh_fx
    if exhaust_flames:
        ext_fx['exhaustFlames'] = exhaust_flames
    if particles:
        ext_fx['particles'] = particles
    if odometers:
        ext_fx['odometers'] = odometers
    if instruments:
        ext_fx['instruments'] = instruments
    if displays:
        ext_fx['displays'] = displays
    if mirrors:
        ext_fx['mirrors'] = mirrors
    if extra_switches:
        ext_fx['extraSwitches'] = extra_switches
    if audio:
        ext_fx['audio'] = audio

    if len(ext_fx) == 1:
        return None, {}
    return ext_fx, clip_paths


# ---------------------------------------------------------------------------------------------------------------------
# Section collectors
# ---------------------------------------------------------------------------------------------------------------------


def _resolve_node_names(sec: ExtSection, keys: tuple[str, ...], nodes: list[dict[str, Any]],
                        materials: list[dict[str, Any]]) -> list[str]:
    out: list[str] = []
    for k in keys:
        for val in sec.get_all(k):
            for ni in match_nodes(val, nodes, materials, include_ancestors=True, meshes_only=True):
                nm = nodes[ni]['name']
                if nm not in out:
                    out.append(nm)
    return out


def _resolve_mat_names(sec: ExtSection, keys: tuple[str, ...], materials: list[dict[str, Any]]) -> list[str]:
    out: list[str] = []
    for k in keys:
        for val in sec.get_all(k):
            for mi in match_materials(val, materials):
                nm = materials[mi]['name']
                if nm not in out:
                    out.append(nm)
    return out


def _collect_emissive_section(sec: ExtSection, sec_i: int, nodes: list[dict[str, Any]],
                              materials: list[dict[str, Any]], out: list[dict[str, Any]],
                              shift: np.ndarray | None = None) -> None:
    base_nodes = _resolve_node_names(sec, ('NAME', 'MESHES', 'MESH'), nodes, materials)
    base_mats = _resolve_mat_names(sec, ('MATERIALS', 'MATERIAL'), materials)
    node_idx_by_name = {n['name']: i for i, n in enumerate(nodes) if n.get('mesh') is not None}

    def z_of(nlist: list[str]) -> float | None:
        idxs = [node_idx_by_name[nm] for nm in nlist if nm in node_idx_by_name]
        return _mean_node_z(idxs, nodes, shift)

    # Expand custom emissive mixins (`@ = Headlights, ...`, `@ = BrakingLights, ...`, etc.)
    if sec.mixins:
        for mi, (mname, margs) in enumerate(sec.mixins):
            m_info = BUILTIN_EMISSIVE_MIXINS.get(re.sub(r'[^a-z0-9]+', '', mname.lower()))
            m_ci = {k.lower(): v for k, v in margs.items()}
            n_list = list(base_nodes)
            if m_ci.get('meshes') or m_ci.get('name'):
                for ni in match_nodes(m_ci.get('meshes') or m_ci.get('name', ''), nodes, materials):
                    if nodes[ni]['name'] not in n_list:
                        n_list.append(nodes[ni]['name'])
            if not n_list and not base_mats:
                continue
            mz = z_of(n_list)
            if m_info is None:
                src = map_signal_source(margs.get('Input') or margs.get('INPUT') or mname, default='headlights')
                m_info = {'source': src, 'role': _infer_emissive_role(src, mname, mean_z=mz), 'color': [1.0, 1.0, 1.0]}
            overridden_src = m_ci.get('input') or m_ci.get('role') or ''
            src = map_signal_source(overridden_src, default=m_info['source']) if overridden_src else m_info['source']
            role = _infer_emissive_role(src, mname, mean_z=mz) if overridden_src else m_info.get('role', _infer_emissive_role(src, sec.name, mean_z=mz))
            color = _parse_color(m_ci.get('color') or sec.get('COLOR') or '', default=tuple(m_info['color']))
            entry: dict[str, Any] = {
                'id': f'{sec.name.lower()}_{sec_i}_{mi}',
                'source': src,
                'nodes': n_list,
                'materials': list(base_mats),
                'color': color,
                'role': role,
            }
            if m_ci.get('intensity'):
                entry['intensity'] = round(_float(m_ci['intensity'], 1.0), 3)
            bhz = _float(m_ci.get('blinkingfrequency') or m_ci.get('blink_frequency_hz') or sec.get('BLINK_FREQUENCY_HZ'),
                         float(m_info.get('blinkHz', 0.0)))
            if bhz > 0:
                entry['blinkHz'] = round(bhz, 3)
            out.append(entry)
        return

    if not base_nodes and not base_mats:
        # Preserve raw NAME/MATERIALS if non-empty (e.g. deferred node)
        raw_n = [s for v in sec.get_all('NAME') + sec.get_all('MESHES') for s in _split_list(v) if s and not s.startswith('material:')]
        raw_m = [s for v in sec.get_all('MATERIALS') for s in _split_list(v) if s]
        if not raw_n and not raw_m:
            return
        base_nodes, base_mats = raw_n, raw_m

    explicit_inp = sec.get('INPUT') or sec.get('CONDITION') or ''
    src = map_signal_source(explicit_inp, default='') if explicit_inp else ''
    if not src:
        src = map_signal_source(sec.upper, default='headlights')
    role = _infer_emissive_role(src, f'{sec.name} {" ".join(base_nodes)}', mean_z=z_of(base_nodes))
    color = _parse_color(sec.get('COLOR', ''), default=(1.0, 0.96, 0.88))
    entry = {
        'id': f'{sec.name.lower()}_{sec_i}',
        'source': src,
        'nodes': base_nodes,
        'materials': base_mats,
        'color': color,
        'role': role,
    }
    if sec.get('OFF_COLOR'):
        entry['offColor'] = _parse_color(sec.get('OFF_COLOR'), default=(0.0, 0.0, 0.0))
    if sec.get('INTENSITY'):
        entry['intensity'] = round(_float(sec.get('INTENSITY'), 1.0), 3)
    lag_base = _float(sec.get('LAG'), 0.0)
    lag_up = _float(sec.get('LAG_UP'), lag_base)
    lag_down = _float(sec.get('LAG_DOWN'), lag_base)
    if lag_up > 0:
        entry['lagUpS'] = round(lag_up, 4)
    if lag_down > 0:
        entry['lagDownS'] = round(lag_down, 4)
    default_blink = 1.5 if src in ('turn_left', 'turn_right', 'hazard') else 0.0
    bhz = _float(sec.get('BLINK_FREQUENCY_HZ') or sec.get('BLINKING_FREQUENCY') or sec.get('BLINK_HZ'), default_blink)
    if bhz > 0:
        entry['blinkHz'] = round(bhz, 3)
    duty = _parse_blink_duty(sec.get('BLINKING_PATTERN') or sec.get('BLINK_DUTY'))
    if duty is not None:
        entry['blinkDuty'] = duty
    boff = _float(sec.get('BLINKING_OFFSET') or sec.get('BLINK_OFFSET'), 0.0)
    if abs(boff) > 1e-6:
        entry['blinkOffsetS'] = round(boff, 4)
    if sec.get('INPUT_THRESHOLD') or sec.get('THRESHOLD'):
        entry['inputThreshold'] = round(_float(sec.get('INPUT_THRESHOLD') or sec.get('THRESHOLD')), 4)
    if sec.get('INPUT_MAX') or sec.get('MAX_INPUT'):
        entry['inputMax'] = round(_float(sec.get('INPUT_MAX') or sec.get('MAX_INPUT')), 4)
    if sec.get('INVERT') or sec.get('INVERTED'):
        if _bool(sec.get('INVERT') or sec.get('INVERTED'), False):
            entry['invert'] = True
    if sec.get('ADAPTIVE_EMISSIVE'):
        entry['adaptive'] = _bool(sec.get('ADAPTIVE_EMISSIVE'), True)
    if _bool(sec.get('ONLY_WITH_HEADLIGHTS') or sec.get('REQUIRE_HEADLIGHTS') or sec.get('ACT_AS_HEADLIGHTS'), False):
        entry['requireHeadlights'] = True
    out.append(entry)


def _collect_light_section(sec: ExtSection, sec_i: int, shift: np.ndarray, out: list[dict[str, Any]]) -> None:
    up = sec.upper
    if up.startswith('LIGHT_POLLUTION'):
        return
    if up.startswith('LIGHT_HEADLIGHTS') or up.startswith('LIGHT_FRONT'):
        kind, src = 'headlight', 'headlights'
    elif up.startswith('LIGHT_BRAKEDISCS'):
        kind, src = 'brakedisc', 'brake'
    elif up.startswith('LIGHT_BRAKE'):
        kind, src = 'brake', 'brake'
    elif up.startswith('LIGHT_REVERSE'):
        kind, src = 'reverse', 'reverse'
    elif up.startswith('LIGHT_TURNSIGNAL_LEFT'):
        kind, src = 'turn_left', 'turn_left'
    elif up.startswith('LIGHT_TURNSIGNAL_RIGHT'):
        kind, src = 'turn_right', 'turn_right'
    elif up.startswith('LIGHT_CORNERINGLAMP_LEFT'):
        kind, src = 'cornering_left', 'headlights'
    elif up.startswith('LIGHT_CORNERINGLAMP_RIGHT'):
        kind, src = 'cornering_right', 'headlights'
    elif up.startswith('LIGHT_LICENSEPLATE'):
        kind, src = 'license_plate', 'license_plate'
    elif up.startswith('LIGHT_FLAMES'):
        kind, src = 'flame', 'always'
    elif up.startswith('LIGHT_INTERIOR'):
        kind, src = 'interior', 'interior'
    else:
        kind = 'extra'
        cond = sec.get('CONDITION') or sec.get('INPUT') or sec.get('BIND_TO') or ''
        if _bool(sec.get('BIND_TO_HEADLIGHTS'), False):
            src = 'headlights'
        elif _bool(sec.get('BIND_TO_BRAKES'), False):
            src = 'brake'
        elif _bool(sec.get('BIND_TO_EXTRA_A'), False):
            src = 'extra_a'
        elif _bool(sec.get('BIND_TO_EXTRA_B'), False):
            src = 'extra_b'
        else:
            src = map_signal_source(cond or up, default='headlights')

    pos_raw = _vec3(sec.get('POSITION', '0,0.6,0'), (0.0, 0.6, 0.0))
    mirror_raw = sec.get('MIRROR', '').strip()
    mirror_x = False
    if mirror_raw:
        m_val = _clean_num(mirror_raw)
        if m_val is not None and abs(m_val) > 1e-4:
            mirror_x = True
            if abs(pos_raw[0]) < 1e-4 and abs(m_val) < 2.5:
                pos_raw[0] = abs(m_val)
        elif _bool(mirror_raw, False):
            mirror_x = True

    color = _parse_color(sec.get('COLOR', '1,1,1'))
    intensity = _float(sec.get('INTENSITY'), 0.0)
    if intensity <= 0.0:
        peak = max(color)
        if peak > 1.0:
            intensity = peak
            color = _r3([c / peak for c in color])
        else:
            intensity = 1.0
    range_m = _float(sec.get('RANGE'), 45.0 if kind == 'headlight' else 4.0)

    entry: dict[str, Any] = {
        'id': f'{sec.name.lower()}_{sec_i}',
        'kind': kind,
        'source': src,
        'position': _pos_to_glb(pos_raw, shift),
        'color': color,
        'intensity': round(intensity, 3),
        'rangeM': round(max(0.2, range_m), 3),
    }
    if sec.get('DIRECTION'):
        entry['direction'] = _norm_dir(_vec3(sec.get('DIRECTION'), (0.0, 0.0, 1.0)))
    if mirror_x:
        entry['mirrorX'] = True
    if sec.get('SPOT'):
        entry['spotDeg'] = round(_float(sec.get('SPOT'), 60.0), 2)
    if sec.get('SPOT_SHARPNESS'):
        entry['spotSharpness'] = round(_float(sec.get('SPOT_SHARPNESS'), 0.5), 3)
    # (a specular multiplier is no flare size: taken for one, three cars' cabin lights came out 2.2-4 m across)
    if sec.get('FLARE_SIZE'):
        entry['flareSizeM'] = round(_float(sec.get('FLARE_SIZE'), 0.08), 4)
    bhz = _float(sec.get('BLINK_FREQUENCY_HZ') or sec.get('BLINKING_FREQUENCY'),
                 1.5 if kind in ('turn_left', 'turn_right') else 0.0)
    if bhz > 0:
        entry['blinkHz'] = round(bhz, 3)
    boff = _float(sec.get('BLINKING_OFFSET'), 0.0)
    if abs(boff) > 1e-6:
        entry['blinkOffsetS'] = round(boff, 4)
    lag_base = _float(sec.get('LAG'), 0.0)
    lag_up = _float(sec.get('LAG_UP'), lag_base)
    lag_down = _float(sec.get('LAG_DOWN'), lag_base)
    if lag_up > 0:
        entry['lagUpS'] = round(lag_up, 4)
    if lag_down > 0:
        entry['lagDownS'] = round(lag_down, 4)
    out.append(entry)


def _collect_brakedisc_section(sec: ExtSection, nodes: list[dict[str, Any]],
                               materials: list[dict[str, Any]], brake_discs: dict[str, Any]) -> None:
    up = sec.upper
    ceramic = _bool(sec.get('CERAMIC'), False) or 'CARBON' in sec.get('DISC_MATERIAL', '').upper()
    glow_min = _float(sec.get('GLOW_MIN_TEMP') or sec.get('TEMP_MIN'), 350.0)
    glow_max = _float(sec.get('GLOW_MAX_TEMP') or sec.get('TEMP_MAX'), 850.0)
    glow_mult = _float(sec.get('GLOW_MULT') or sec.get('ALPHA_MAX'), 5.0)
    light_int = _float(sec.get('RIM_GLOW_INTENSITY') or sec.get('LIGHT_INTENSITY'), 0.0)
    wear_scale = _float(sec.get('WEAR_SCALE') or sec.get('WEAR_MULT'), 0.0)

    def make_axle(node_list: list[str], mat_list: list[str]) -> dict[str, Any]:
        ax: dict[str, Any] = {
            'nodes': node_list,
            'materials': mat_list,
            'glowMinTempC': round(glow_min, 1),
            'glowMaxTempC': round(glow_max, 1),
            'glowMult': round(glow_mult, 3),
        }
        if ceramic:
            ax['ceramic'] = True
        if light_int > 0:
            ax['lightIntensity'] = round(light_int, 3)
        if wear_scale > 0:
            ax['wearScale'] = round(min(1.0, wear_scale), 3)
        return ax

    if up == 'BRAKEDISC_FX_FRONT':
        n_f = _resolve_node_names(sec, ('MESHES', 'DISC_MESHES', 'NAME'), nodes, materials)
        m_f = _resolve_mat_names(sec, ('MATERIALS', 'DISC_MATERIALS'), materials)
        if not n_f and not m_f:
            n_f, _ = _auto_detect_brake_discs(nodes)
        if n_f or m_f:
            brake_discs['front'] = make_axle(n_f, m_f)
    elif up == 'BRAKEDISC_FX_REAR':
        n_r = _resolve_node_names(sec, ('MESHES', 'DISC_MESHES', 'NAME'), nodes, materials)
        m_r = _resolve_mat_names(sec, ('MATERIALS', 'DISC_MATERIALS'), materials)
        if not n_r and not m_r:
            _, n_r = _auto_detect_brake_discs(nodes)
        if n_r or m_r:
            brake_discs['rear'] = make_axle(n_r, m_r)
    else:
        n_f = _resolve_node_names(sec, ('FRONT_MESHES', 'MESHES_FRONT'), nodes, materials)
        n_r = _resolve_node_names(sec, ('REAR_MESHES', 'MESHES_REAR'), nodes, materials)
        m_f = _resolve_mat_names(sec, ('FRONT_MATERIALS', 'MATERIALS_FRONT'), materials)
        m_r = _resolve_mat_names(sec, ('REAR_MATERIALS', 'MATERIALS_REAR'), materials)
        if not (n_f or n_r or m_f or m_r):
            gen_n = _resolve_node_names(sec, ('MESHES', 'NAME'), nodes, materials)
            gen_m = _resolve_mat_names(sec, ('MATERIALS',), materials)
            if gen_n or gen_m:
                n_f = [n for n in gen_n if any(t in n.upper() for t in ('LF', 'RF', 'FRONT'))] or gen_n
                n_r = [n for n in gen_n if any(t in n.upper() for t in ('LR', 'RR', 'REAR'))] or gen_n
                m_f = m_r = gen_m
            else:
                n_f, n_r = _auto_detect_brake_discs(nodes)
        if n_f or m_f:
            brake_discs['front'] = make_axle(n_f, m_f)
        if n_r or m_r:
            brake_discs['rear'] = make_axle(n_r, m_r)


def _collect_windscreen_section(sec: ExtSection, sec_i: int, car_dir: str | None,
                                nodes: list[dict[str, Any]], materials: list[dict[str, Any]],
                                windscreen: dict[str, Any], animations: list[dict[str, Any]],
                                clip_paths: dict[str, str]) -> None:
    up = sec.upper
    if up == 'WINDSCREEN_FX':
        for nm in _resolve_node_names(sec, ('MESHES', 'GLASS_MESHES', 'NAME'), nodes, materials):
            if nm not in windscreen['glassNodes']:
                windscreen['glassNodes'].append(nm)
        for mm in _resolve_mat_names(sec, ('MATERIALS', 'GLASS_MATERIALS'), materials):
            if mm not in windscreen['glassMaterials']:
                windscreen['glassMaterials'].append(mm)
        if sec.get('REFLECTION_MULT'):
            windscreen['reflectionMult'] = round(_float(sec.get('REFLECTION_MULT'), 1.0), 3)
        if sec.get('DIRT_MULT'):
            windscreen['dirtMult'] = round(_float(sec.get('DIRT_MULT'), 1.0), 3)
        if sec.get('BLADE_COUNT'):
            windscreen['bladeCount'] = _int(sec.get('BLADE_COUNT'), 2)
        return
    if up == 'BENDING_WIPER':
        for nm in _resolve_node_names(sec, ('MESHES', 'NAME'), nodes, materials):
            if nm not in windscreen['wiperNodes']:
                windscreen['wiperNodes'].append(nm)
        windscreen['bendAmount'] = round(_float(sec.get('BEND_AMOUNT') or sec.get('STIFFNESS') or sec.get('AMOUNT'), 0.25), 3)
        return
    # [ANIMATED_WIPER_*]
    wnodes = _resolve_node_names(sec, ('MESHES', 'NAME', 'WIPER_MESHES'), nodes, materials)
    for nm in wnodes:
        if nm not in windscreen['wiperNodes']:
            windscreen['wiperNodes'].append(nm)
    fname = sec.get('FILE') or sec.get('ANIMATION') or ''
    kpath = _find_ksanim(car_dir, fname) if fname else None
    cname = 'ext_wiper' if 'ext_wiper' not in clip_paths else f'ext_wiper_{sec_i}'
    entry: dict[str, Any] = {
        'id': cname,
        'kind': 'wiper',
        'source': 'rain_light',
        'durationS': round(_float(sec.get('TIME') or sec.get('DURATION'), 1.2), 3),
        'loop': True,
    }
    if kpath:
        clip_paths[cname] = kpath
        entry['clipName'] = cname
        windscreen['has3dWiperClip'] = True
    elif wnodes:
        axis = _norm_dir(_vec3(sec.get('AXIS', '0,0,1'), (0.0, 0.0, 1.0)), (0.0, 0.0, 1.0))
        entry['procedural'] = {
            'node': wnodes[0],
            'axis': axis,
            'angleDeg': round(_float(sec.get('ANGLE') or sec.get('SWEEP_DEG'), 95.0), 2),
        }
    if sec.get('BEND') or sec.get('BEND_AMOUNT'):
        entry['wiperBend'] = round(_float(sec.get('BEND') or sec.get('BEND_AMOUNT'), 0.2), 3)
    animations.append(entry)


def _collect_animation_section(sec: ExtSection, sec_i: int, car_dir: str | None,
                               nodes: list[dict[str, Any]], materials: list[dict[str, Any]],
                               animations: list[dict[str, Any]], clip_paths: dict[str, str]) -> None:
    fname = sec.get('FILE', '').strip()
    kpath = _find_ksanim(car_dir, fname) if fname else None
    cname = f'ext_anim_{sec_i}' if kpath else None
    inp = sec.get('INPUT') or sec.get('CONDITION') or sec.name
    src = map_signal_source(inp, default='extra_a')
    low_hint = f'{sec.name} {fname} {inp}'.lower()
    if 'wiper' in low_hint:
        kind = 'wiper'
    elif 'wing' in low_hint or 'spoiler' in low_hint or 'drs' in low_hint:
        kind = 'wing'
    elif 'headlight' in low_hint or 'popup' in low_hint or 'light' in low_hint:
        kind = 'headlight_popup'
    elif 'door' in low_hint:
        kind = 'door'
    elif 'hood' in low_hint or 'bonnet' in low_hint:
        kind = 'hood'
    elif 'boot' in low_hint or 'trunk' in low_hint:
        kind = 'boot'
    elif src.startswith('extra_'):
        kind = 'extra'
    else:
        kind = 'generic'

    entry: dict[str, Any] = {
        'id': f'anim_{sec_i}',
        'kind': kind,
        'source': src,
        'durationS': round(_float(sec.get('TIME') or sec.get('DURATION'), 1.0), 3),
    }
    if cname and kpath:
        clip_paths[cname] = kpath
        entry['clipName'] = cname
    if _bool(sec.get('LOOP') or sec.get('LOOP_KEEP_DIGITAL'), False):
        entry['loop'] = True
    if sec.get('INPUT_MIN') or sec.get('MIN'):
        entry['minInput'] = round(_float(sec.get('INPUT_MIN') or sec.get('MIN')), 3)
    if sec.get('INPUT_MAX') or sec.get('MAX'):
        entry['maxInput'] = round(_float(sec.get('INPUT_MAX') or sec.get('MAX')), 3)
    if not kpath:
        pnodes = _resolve_node_names(sec, ('NODE', 'MESH', 'MESHES', 'NAME'), nodes, materials)
        if pnodes:
            proc: dict[str, Any] = {
                'node': pnodes[0],
                'axis': _norm_dir(_vec3(sec.get('AXIS', '1,0,0'), (1.0, 0.0, 0.0)), (1.0, 0.0, 0.0)),
                'angleDeg': round(_float(sec.get('ANGLE') or sec.get('ROTATION'), 30.0), 2),
            }
            if sec.get('TRANSLATE') or sec.get('OFFSET'):
                proc['translate'] = _r3(_vec3(sec.get('TRANSLATE') or sec.get('OFFSET')))
            entry['procedural'] = proc
        else:
            return
    animations.append(entry)


# No part shakes by more than this (car-ext-animations.ts has the same limit)
_MAX_MESH_FX_AMPLITUDE_M = 0.02


def _collect_physics_mesh_fx(sec: ExtSection, sec_i: int, nodes: list[dict[str, Any]],
                             materials: list[dict[str, Any]], out: list[dict[str, Any]]) -> None:
    up = sec.upper
    if up.startswith('SHAKING_EXHAUST'):
        kind, def_amp, def_hz, def_axis = 'shaking_exhaust', 0.004, 28.0, (0.0, 1.0, 0.0)
    elif up.startswith('SHAKING_BONNET'):
        kind, def_amp, def_hz, def_axis = 'shaking_bonnet', 0.003, 14.0, (0.0, 1.0, 0.0)
    elif up.startswith('SHAKING_BUMPER'):
        kind, def_amp, def_hz, def_axis = 'shaking_bumper', 0.003, 16.0, (0.0, 1.0, 0.0)
    elif up.startswith('DEFORMING_HOOD'):
        kind, def_amp, def_hz, def_axis = 'deforming_hood', 0.005, 10.0, (0.0, 1.0, 0.0)
    elif up.startswith('DEFORMING_REAR'):
        kind, def_amp, def_hz, def_axis = 'deforming_rear', 0.004, 12.0, (0.0, 1.0, 0.0)
    else:
        kind, def_amp, def_hz, def_axis = 'seatbelt', 0.006, 6.0, (0.0, 0.0, 1.0)
    nnodes = _resolve_node_names(sec, ('MESHES', 'NAME', 'NODES'), nodes, materials)
    if not nnodes:
        return
    # POINT_0_RADIUS is how far round a point the vertices move, not how far they move
    amp = _float(sec.get('AMPLITUDE'), def_amp)
    if not 0.0 < amp <= _MAX_MESH_FX_AMPLITUDE_M:
        amp = def_amp
    entry: dict[str, Any] = {
        'id': f'{kind}_{sec_i}',
        'kind': kind,
        'nodes': nnodes,
        'amplitudeM': round(amp, 5),
        'frequencyHz': round(_float(sec.get('FREQUENCY') or sec.get('FREQ'), def_hz), 2),
        'axis': _norm_dir(_vec3(sec.get('AXIS', ''), def_axis), def_axis),
    }
    if sec.get('SPEED_SCALE') or sec.get('SPEED_MULT'):
        entry['speedScale'] = round(_float(sec.get('SPEED_SCALE') or sec.get('SPEED_MULT'), 1.0), 3)
    if sec.get('RPM_SCALE') or sec.get('RPM_MULT'):
        entry['rpmScale'] = round(_float(sec.get('RPM_SCALE') or sec.get('RPM_MULT'), 1.0), 3)
    out.append(entry)


def _collect_exhaust_flame_section(sec: ExtSection, shift: np.ndarray, out: list[dict[str, Any]]) -> None:
    # Support single POSITION or numbered POSITION_0, POSITION_1...
    pos_keys = sorted(
        {k for k in sec.kv if re.fullmatch(r'POSITION(_\d+)?', k)},
        key=lambda s: int(s.split('_')[1]) if '_' in s else -1,
    )
    if not pos_keys:
        return
    for pk in pos_keys:
        suf = pk[8:]  # '' or '_0'
        pos = _vec3(sec.kv[pk])
        direction = _norm_dir(_vec3(sec.kv.get(f'DIRECTION{suf}') or sec.get('DIRECTION', '0,0,-1'), (0.0, 0.0, -1.0)),
                              (0.0, 0.0, -1.0))
        entry: dict[str, Any] = {
            'position': _pos_to_glb(pos, shift),
            'direction': direction,
            'sizeM': round(_float(sec.kv.get(f'SIZE{suf}') or sec.get('SIZE') or sec.get('VSIZE'), 0.18), 4),
            'color': _parse_color(sec.get('COLOR', '1,0.5,0.12')),
        }
        if sec.get('MIN_RPM'):
            entry['minRpm'] = round(_float(sec.get('MIN_RPM'), 4500.0), 1)
        if sec.get('LIGHT_INTENSITY') or sec.get('INTENSITY'):
            entry['lightIntensity'] = round(_float(sec.get('LIGHT_INTENSITY') or sec.get('INTENSITY'), 1.0), 3)
        out.append(entry)


def _collect_particle_section(sec: ExtSection, shift: np.ndarray, out: list[dict[str, Any]]) -> None:
    up = sec.upper
    if up.startswith('PARTICLES_FX_BRAKES'):
        kind = 'brake_sparks' if _bool(sec.get('SPARKS'), False) else 'brake_dust'
    elif up.startswith('PARTICLES_FX_ENGINE'):
        kind = 'engine_smoke'
    else:
        kind = 'exhaust_smoke'
    pos_keys = sorted(
        {k for k in sec.kv if re.fullmatch(r'POSITION(_\d+)?', k)},
        key=lambda s: int(s.split('_')[1]) if '_' in s else -1,
    )
    if not pos_keys:
        return
    for idx_k, pk in enumerate(pos_keys):
        suf = pk[8:]
        pos = _vec3(sec.kv[pk])
        direction = _norm_dir(_vec3(sec.kv.get(f'DIRECTION{suf}') or sec.get('DIRECTION', '0,0,-1'), (0.0, 0.0, -1.0)),
                              (0.0, 0.0, -1.0))
        entry: dict[str, Any] = {
            'kind': kind,
            'position': _pos_to_glb(pos, shift),
            'direction': direction,
        }
        if sec.get('COLOR'):
            entry['color'] = _parse_color(sec.get('COLOR'))
        if sec.get('INTENSITY'):
            entry['intensity'] = round(_float(sec.get('INTENSITY'), 1.0), 3)
        if sec.get('SIZE'):
            entry['sizeM'] = round(_float(sec.get('SIZE'), 0.12), 4)
        if kind in ('brake_dust', 'brake_sparks'):
            inferred_corner = (0 if pos[0] >= 0 else 1) if pos[2] >= 0 else (2 if pos[0] >= 0 else 3)
            corner = _int(sec.get('CORNER'), inferred_corner)
            if corner in (0, 1, 2, 3):
                entry['corner'] = corner
        out.append(entry)


def _collect_odometer_section(sec: ExtSection, nodes: list[dict[str, Any]], materials: list[dict[str, Any]],
                              shift: np.ndarray, to_steer: np.ndarray | None, out: list[dict[str, Any]]) -> None:
    kind = 'main' if sec.upper == 'ODOMETER_MAIN' else 'trip'
    parent_name = (sec.get('PARENT') or sec.get('MESH') or sec.get('NAME') or '').strip()
    attach = 'BODY'
    node_name = None
    if parent_name:
        matched = match_nodes(parent_name, nodes, materials, include_ancestors=False, meshes_only=False)
        if matched:
            idx = matched[0]
            node_name = nodes[idx]['name']
            if 'STEER_HR' in [nodes[idx]['name'], *_ancestors(nodes, idx)]:
                attach = 'STEER'
        else:
            node_name = parent_name
    entry: dict[str, Any] = {'kind': kind, 'attach': attach}
    if node_name:
        entry['node'] = node_name
    if sec.get('POSITION'):
        pos_w = np.array(_pos_to_glb(_vec3(sec.get('POSITION')), shift), dtype=np.float64)
        if attach == 'STEER' and to_steer is not None:
            pos_w = to_steer[:3, :3] @ pos_w + to_steer[:3, 3]
        entry['position'] = _r3(pos_w)
    if sec.get('SIZE'):
        entry['sizeM'] = round(_float(sec.get('SIZE'), 0.015), 4)
    if sec.get('COLOR'):
        entry['color'] = _parse_color(sec.get('COLOR'))
    if sec.get('DIGITS') or sec.get('LENGTH'):
        entry['digits'] = _int(sec.get('DIGITS') or sec.get('LENGTH'), 6 if kind == 'main' else 4)
    units_raw = sec.get('UNITS', '').strip().lower()
    if units_raw in ('mi', 'miles', 'mph'):
        entry['units'] = 'mi'
    elif units_raw in ('km', 'kmh'):
        entry['units'] = 'km'
    if sec.get('INITIAL_KM') or sec.get('START_VALUE'):
        entry['initialKm'] = round(_float(sec.get('INITIAL_KM') or sec.get('START_VALUE'), 0.0), 1)
    out.append(entry)


def _collect_instruments_section(sec: ExtSection, sec_i: int, nodes: list[dict[str, Any]],
                                 materials: list[dict[str, Any]], instruments: dict[str, Any]) -> None:
    up = sec.upper
    if up == 'CAR_INSTRUMENTS':
        if sec.get('USE_DRIVESHAFT_SPEEDO') or sec.get('DRIVESHAFT_SPEEDOMETER'):
            instruments['useDriveshaftSpeedo'] = _bool(
                sec.get('USE_DRIVESHAFT_SPEEDO') or sec.get('DRIVESHAFT_SPEEDOMETER'), True)
        if sec.get('USE_IMPULSE_TACHO') or sec.get('IMPULSE_TACHOMETER'):
            instruments['useImpulseTacho'] = _bool(
                sec.get('USE_IMPULSE_TACHO') or sec.get('IMPULSE_TACHOMETER'), True)
        return
    if up.startswith('INSTRUMENT_'):
        kind_raw = sec.get('KIND') or sec.get('INPUT') or up[11:]
        kl = kind_raw.lower()
        nkind = next((k for k in ('speed', 'rpm', 'fuel', 'water_temp', 'oil_temp', 'turbo', 'gear') if k in kl), 'rpm')
        nnodes = _resolve_node_names(sec, ('NODE', 'NAME', 'MESH'), nodes, materials)
        if nnodes:
            instruments.setdefault('needles', []).append({
                'kind': nkind,
                'node': nnodes[0],
                'axis': _norm_dir(_vec3(sec.get('AXIS', '0,0,1'), (0.0, 0.0, 1.0)), (0.0, 0.0, 1.0)),
                'minValue': round(_float(sec.get('MIN_VALUE') or sec.get('MIN'), 0.0), 3),
                'maxValue': round(_float(sec.get('MAX_VALUE') or sec.get('MAX'), 8000.0 if nkind == 'rpm' else 300.0), 3),
                'minAngleDeg': round(_float(sec.get('MIN_ANGLE') or sec.get('ZERO'), 0.0), 2),
                'maxAngleDeg': round(_float(sec.get('MAX_ANGLE') or sec.get('STEP'), 240.0), 2),
            })
        return
    # [DASHBOARD_INDICATORS]
    indicators = instruments.setdefault('indicators', [])
    for k, v in sec.items:
        ku = k.upper()
        if ku in ('ACTIVE', 'MATERIALS', 'MESHES'):
            continue
        src = map_signal_source(ku, default='')
        if not src:
            continue
        matched = match_nodes(v, nodes, materials, include_ancestors=True, meshes_only=True)
        node_nm = nodes[matched[0]]['name'] if matched else v.strip()
        ind: dict[str, Any] = {
            'id': f'ind_{sec_i}_{ku.lower()}',
            'source': src,
            'node': node_nm,
            'color': _parse_color(sec.get(f'{ku}_COLOR') or sec.get('COLOR', '1,0.6,0.05')),
        }
        indicators.append(ind)


def _collect_display_section(sec: ExtSection, sec_i: int, nodes: list[dict[str, Any]],
                             materials: list[dict[str, Any]], out: list[dict[str, Any]]) -> None:
    up = sec.upper
    dn = _resolve_node_names(sec, ('MESHES', 'MESH', 'NAME'), nodes, materials)
    dm = _resolve_mat_names(sec, ('MATERIALS', 'MATERIAL'), materials)
    if not dn and not dm:
        raw_n = _split_list(sec.get('MESHES') or sec.get('MESH') or sec.get('NAME'))
        raw_m = _split_list(sec.get('MATERIALS') or sec.get('MATERIAL'))
        if not raw_n and not raw_m:
            return
        dn, dm = raw_n, raw_m
    res_f = _floats(sec.get('RESOLUTION', '512, 256'))
    res = [max(64, int(res_f[0])), max(64, int(res_f[1]))] if len(res_f) >= 2 else [512, 256]
    script_hint = f"{sec.name} {sec.get('SCRIPT', '')} {sec.get('TITLE', '')}".lower()
    kind = sec.kv.get('_DISPLAY_KIND', '')
    if not kind:
        if 'android' in script_hint or 'carplay' in script_hint:
            kind = 'android_auto'
        elif 'nav' in script_hint or 'gps' in script_hint or 'map' in script_hint:
            kind = 'navigator'
        elif 'mirror' in script_hint or 'camera' in script_hint or 'rearview' in script_hint:
            kind = 'mirror_camera'
        elif 'clock' in script_hint:
            kind = 'clock'
        elif 'telemetr' in script_hint:
            kind = 'telemetry'
        elif 'race' in script_hint or 'dash' in script_hint or 'motec' in script_hint or 'cosworth' in script_hint:
            kind = 'race_dash'
        else:
            kind = 'custom'
    entry: dict[str, Any] = {
        'id': f'display_{sec_i}',
        'kind': kind,
        'nodes': dn,
        'materials': dm,
        'resolution': res,
    }
    theme_raw = sec.get('THEME', '').strip().lower()
    if theme_raw in ('dark', 'light', 'modern', 'racing', 'classic'):
        entry['theme'] = theme_raw
    if sec.get('TITLE'):
        entry['title'] = sec.get('TITLE').strip()
    out.append(entry)


def _collect_mirror_section(sec: ExtSection, nodes: list[dict[str, Any]], materials: list[dict[str, Any]],
                            out: list[dict[str, Any]]) -> None:
    m = re.search(r'(\d+)$', sec.upper)
    idx = int(m.group(1)) if m else len(out)
    entry: dict[str, Any] = {'index': idx}
    nn = _resolve_node_names(sec, ('NAME', 'MESH', 'MESHES'), nodes, materials)
    if nn:
        entry['node'] = nn[0]
    if sec.get('FOV'):
        entry['fovDeg'] = round(_float(sec.get('FOV'), 20.0), 2)
    if sec.get('ASPECT_MULT') or sec.get('ASPECT'):
        entry['aspect'] = round(_float(sec.get('ASPECT_MULT') or sec.get('ASPECT'), 1.0), 3)
    flip = sec.get('FLIP', '').strip().upper()
    if flip in ('X', 'HORIZONTAL', 'BOTH', 'XY'):
        entry['flipX'] = True
    if flip in ('Y', 'VERTICAL', 'BOTH', 'XY'):
        entry['flipY'] = True
    if _bool(sec.get('IS_MONITOR') or sec.get('MONITOR'), False):
        entry['isMonitor'] = True
    if sec.get('TILT'):
        tv = _floats(sec.get('TILT'))
        if len(tv) >= 2:
            entry['tiltDeg'] = [round(tv[0], 2), round(tv[1], 2)]
    out.append(entry)


def _collect_extra_switches(sec: ExtSection, out: list[dict[str, Any]]) -> None:
    existing = {s['slot'] for s in out}
    for slot in ('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'):
        u = slot.upper()
        name = (sec.get(f'SWITCH_{u}') or sec.get(f'EXTRA_{u}') or '').strip()
        if not name or slot in existing:
            continue
        flags = (sec.get(f'SWITCH_{u}_FLAGS') or sec.get(f'EXTRA_{u}_FLAGS') or '').upper()
        default_on = _bool(
            sec.get(f'SWITCH_{u}_DEFAULT') or sec.get(f'SWITCH_{u}_DEFAULT_STATE')
            or sec.get(f'EXTRA_{u}_DEFAULT') or sec.get(f'EXTRA_{u}_DEFAULT_STATE'),
            'DEFAULT_ON' in flags or 'ENABLED' in flags,
        )
        hold_mode = _bool(
            sec.get(f'SWITCH_{u}_HOLD') or sec.get(f'EXTRA_{u}_HOLD'),
            'HOLD_MODE' in flags or 'HOLD' in flags,
        )
        sw: dict[str, Any] = {'slot': slot, 'name': name, 'defaultOn': default_on}
        if hold_mode:
            sw['holdMode'] = True
        out.append(sw)
        existing.add(slot)


def _collect_audio_section(sec: ExtSection, audio: dict[str, Any]) -> None:
    if sec.get('EXTERIOR_GAIN') or sec.get('EXT_GAIN'):
        audio['exteriorGain'] = round(_float(sec.get('EXTERIOR_GAIN') or sec.get('EXT_GAIN'), 1.0), 3)
    if sec.get('INTERIOR_GAIN') or sec.get('INT_GAIN'):
        audio['interiorGain'] = round(_float(sec.get('INTERIOR_GAIN') or sec.get('INT_GAIN'), 1.0), 3)
    if sec.get('PITCH_MULT') or sec.get('PITCH'):
        audio['pitchMult'] = round(_float(sec.get('PITCH_MULT') or sec.get('PITCH'), 1.0), 3)
    if sec.get('BACKFIRE_GAIN'):
        audio['backfireGain'] = round(_float(sec.get('BACKFIRE_GAIN'), 1.0), 3)
    if sec.get('TURBO_FLUTTER_GAIN') or sec.get('TURBO_GAIN'):
        audio['turboFlutterGain'] = round(_float(sec.get('TURBO_FLUTTER_GAIN') or sec.get('TURBO_GAIN'), 1.0), 3)
    if sec.get('GEAR_WHINE_GAIN') or sec.get('TRANSMISSION_GAIN'):
        audio['gearWhineGain'] = round(_float(sec.get('GEAR_WHINE_GAIN') or sec.get('TRANSMISSION_GAIN'), 1.0), 3)


# ---------------------------------------------------------------------------------------------------------------------
# Preserved node/material sets & GLB material name remapping
# ---------------------------------------------------------------------------------------------------------------------


def preserved_node_names(ext_fx: dict[str, Any] | None) -> set[str]:
    """Return all KN5 node names that must stay unmerged as named GLB nodes for runtime `extFx`."""
    if not ext_fx:
        return set()
    keep: set[str] = set()
    for e in ext_fx.get('emissives', ()):
        keep.update(e.get('nodes', ()))
    for p in ext_fx.get('ledPanels', ()):
        keep.update(p.get('nodes', ()))
    for r in ext_fx.get('refractingHeadlights', ()):
        keep.update(r.get('surfaceNodes', ()))
        keep.update(r.get('insideNodes', ()))
    bd = ext_fx.get('brakeDiscs') or {}
    for axle in ('front', 'rear'):
        if axle in bd:
            keep.update(bd[axle].get('nodes', ()))
    tfx = ext_fx.get('tyresFx') or {}
    keep.update(tfx.get('allCompoundMeshes', ()))
    keep.update(tfx.get('spikeNodes', ()))
    for a in ext_fx.get('animations', ()):
        proc = a.get('procedural')
        if proc and proc.get('node'):
            keep.add(proc['node'])
    ws = ext_fx.get('windscreen') or {}
    keep.update(ws.get('glassNodes', ()))
    keep.update(ws.get('wiperNodes', ()))
    for pm in ext_fx.get('physicsMeshFx', ()):
        keep.update(pm.get('nodes', ()))
    for od in ext_fx.get('odometers', ()):
        if od.get('node'):
            keep.add(od['node'])
    inst = ext_fx.get('instruments') or {}
    for nd in inst.get('needles', ()):
        if nd.get('node'):
            keep.add(nd['node'])
    for ind in inst.get('indicators', ()):
        if ind.get('node'):
            keep.add(ind['node'])
    for dp in ext_fx.get('displays', ()):
        keep.update(dp.get('nodes', ()))
    for mr in ext_fx.get('mirrors', ()):
        if mr.get('node'):
            keep.add(mr['node'])
    return {n for n in keep if n}


def preserved_material_names(ext_fx: dict[str, Any] | None) -> set[str]:
    """Return all KN5 material names targeted by runtime `extFx` so they stay unshared and off flat palettes."""
    if not ext_fx:
        return set()
    keep: set[str] = set()
    for e in ext_fx.get('emissives', ()):
        keep.update(e.get('materials', ()))
    for p in ext_fx.get('ledPanels', ()):
        keep.update(p.get('materials', ()))
    for r in ext_fx.get('refractingHeadlights', ()):
        keep.update(r.get('surfaceMaterials', ()))
        keep.update(r.get('insideMaterials', ()))
    for mf in ext_fx.get('materialFx', ()):
        if mf.get('material'):
            keep.add(mf['material'])
    bd = ext_fx.get('brakeDiscs') or {}
    for axle in ('front', 'rear'):
        if axle in bd:
            keep.update(bd[axle].get('materials', ()))
    ws = ext_fx.get('windscreen') or {}
    keep.update(ws.get('glassMaterials', ()))
    inst = ext_fx.get('instruments') or {}
    for ind in inst.get('indicators', ()):
        if ind.get('material'):
            keep.add(ind['material'])
    for dp in ext_fx.get('displays', ()):
        keep.update(dp.get('materials', ()))
    return {m for m in keep if m}


def remap_material_names(ext_fx: dict[str, Any] | None, kn5_to_gltf: dict[str, str]) -> None:
    """Translate KN5 material names inside `ext_fx` in-place to their emitted GLB material names."""
    if not ext_fx or not kn5_to_gltf:
        return

    def remap_list(lst: list[str]) -> list[str]:
        out: list[str] = []
        for m in lst:
            gm = kn5_to_gltf.get(m, m)
            if gm not in out:
                out.append(gm)
        return out

    for e in ext_fx.get('emissives', ()):
        if e.get('materials'):
            e['materials'] = remap_list(e['materials'])
    for p in ext_fx.get('ledPanels', ()):
        if p.get('materials'):
            p['materials'] = remap_list(p['materials'])
    for r in ext_fx.get('refractingHeadlights', ()):
        if r.get('surfaceMaterials'):
            r['surfaceMaterials'] = remap_list(r['surfaceMaterials'])
        if r.get('insideMaterials'):
            r['insideMaterials'] = remap_list(r['insideMaterials'])
    if ext_fx.get('materialFx'):
        merged: dict[str, dict[str, Any]] = {}
        for mf in ext_fx['materialFx']:
            gm = kn5_to_gltf.get(mf['material'], mf['material'])
            mf2 = {**mf, 'material': gm}
            if gm not in merged:
                merged[gm] = mf2
            else:
                # Merge adjustments if two KN5 materials mapped to the same GLB material
                if mf2.get('adjustments'):
                    merged[gm].setdefault('adjustments', []).extend(mf2['adjustments'])
                for k, v in mf2.items():
                    if k not in ('material', 'adjustments') and k not in merged[gm]:
                        merged[gm][k] = v
        ext_fx['materialFx'] = list(merged.values())
    bd = ext_fx.get('brakeDiscs') or {}
    for axle in ('front', 'rear'):
        if axle in bd and bd[axle].get('materials'):
            bd[axle]['materials'] = remap_list(bd[axle]['materials'])
    ws = ext_fx.get('windscreen') or {}
    if ws.get('glassMaterials'):
        ws['glassMaterials'] = remap_list(ws['glassMaterials'])
    inst = ext_fx.get('instruments') or {}
    for ind in inst.get('indicators', ()):
        if ind.get('material'):
            ind['material'] = kn5_to_gltf.get(ind['material'], ind['material'])
    for dp in ext_fx.get('displays', ()):
        if dp.get('materials'):
            dp['materials'] = remap_list(dp['materials'])


def remap_tyre_node_names(ext_fx: dict[str, Any] | None, kn5_to_glb: dict[str, str]) -> None:
    """Translate merged default-compound tyre KN5 names to their GLB `WHEEL_xx_TYRE` node names."""
    if not ext_fx or not kn5_to_glb:
        return
    tfx = ext_fx.get('tyresFx')
    if not tfx:
        return
    if tfx.get('compoundMeshes'):
        for comp, names in list(tfx['compoundMeshes'].items()):
            mapped: list[str] = []
            for nm in names:
                gn = kn5_to_glb.get(nm, nm)
                if gn not in mapped:
                    mapped.append(gn)
            tfx['compoundMeshes'][comp] = mapped
    if tfx.get('allCompoundMeshes'):
        mapped_all: list[str] = []
        for nm in tfx['allCompoundMeshes']:
            gn = kn5_to_glb.get(nm, nm)
            if gn not in mapped_all:
                mapped_all.append(gn)
        tfx['allCompoundMeshes'] = mapped_all


def _safe_inv(mat: np.ndarray) -> np.ndarray:
    try:
        if abs(float(np.linalg.det(mat))) > 1e-10:
            return np.linalg.inv(mat)
    except np.linalg.LinAlgError:
        pass
    return np.linalg.pinv(mat)


# ---------------------------------------------------------------------------------------------------------------------
# `.ksanim` reader & glTF 2.0 AnimationClip exporter for wipers, wings, and extra animations
# ---------------------------------------------------------------------------------------------------------------------


def _quat_of(R: np.ndarray) -> np.ndarray:
    m = R
    tr = float(m[0, 0] + m[1, 1] + m[2, 2])
    if tr > 0.0:
        s = math.sqrt(tr + 1.0) * 2.0
        q = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, 0.25 * s]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(max(1e-12, 1.0 + m[0, 0] - m[1, 1] - m[2, 2])) * 2.0
        q = [0.25 * s, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s]
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(max(1e-12, 1.0 + m[1, 1] - m[0, 0] - m[2, 2])) * 2.0
        q = [(m[0, 1] + m[1, 0]) / s, 0.25 * s, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s]
    else:
        s = math.sqrt(max(1e-12, 1.0 + m[2, 2] - m[0, 0] - m[1, 1])) * 2.0
        q = [(m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, 0.25 * s, (m[1, 0] - m[0, 1]) / s]
    qa = np.array(q, dtype=np.float64)
    nrm = float(np.linalg.norm(qa))
    return qa / nrm if nrm > 1e-12 else np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64)


def _trs_of(m: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    s = np.linalg.norm(m[:3, :3], axis=0)
    s_safe = np.where(s > 1e-9, s, 1.0)
    R = m[:3, :3] / s_safe
    if float(np.linalg.det(R)) < 0.0:
        s[0] = -s[0]
        R[:, 0] = -R[:, 0]
    return _quat_of(R), m[:3, 3].copy(), s


def read_ksanim_matrices(path: str) -> dict[str, list[np.ndarray]]:
    """Read an AC `.ksanim` (v1 or v2) into `{node_name: [4x4 local matrix, ...]}`."""
    b = open(path, 'rb').read()
    o = 0

    def i32() -> int:
        nonlocal o
        o += 4
        return struct.unpack_from('<i', b, o - 4)[0]

    version = i32()
    num_tracks = i32()
    out: dict[str, list[np.ndarray]] = {}
    for _ in range(num_tracks):
        nlen = i32()
        name = b[o:o + nlen].decode('latin1', 'replace')
        o += nlen
        count = i32()
        if version == 1:
            fr = np.frombuffer(b, '<f4', count * 16, o).astype(np.float64).reshape(count, 4, 4)
            o += count * 64
            out[name] = [m.T.copy() for m in fr]
        else:
            fr = np.frombuffer(b, '<f4', count * 10, o).astype(np.float64).reshape(count, 10)
            o += count * 40
            mats = []
            for x, y, z, w, tx, ty, tz, sx, sy, sz in fr:
                qlen = math.sqrt(x * x + y * y + z * z + w * w)
                if qlen > 1e-12:
                    x, y, z, w = x / qlen, y / qlen, z / qlen, w / qlen
                R = np.array([
                    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
                ], dtype=np.float64)
                m = np.eye(4, dtype=np.float64)
                m[:3, :3] = R * np.array([sx, sy, sz], dtype=np.float64)
                m[:3, 3] = (tx, ty, tz)
                mats.append(m)
            out[name] = mats
    return out


def plan_ksanim_clips(clip_paths: dict[str, str], nodes: list[dict[str, Any]]) -> dict[str, Any]:
    """Read `.ksanim` clips and identify animated KN5 node indices and their descendant mesh indices."""
    clips: dict[str, dict[str, list[np.ndarray]]] = {}
    animated_node_indices: set[int] = set()
    by_name: dict[str, list[int]] = {}
    for i, nd in enumerate(nodes):
        by_name.setdefault(nd['name'], []).append(i)

    for cname, path in clip_paths.items():
        try:
            tracks = read_ksanim_matrices(path)
        except Exception:
            continue
        matched_tracks: dict[str, list[np.ndarray]] = {}
        # Prefer transform node (kind == 1) when both dummy & mesh share a name
        node_of = {tname: next((idx for idx in by_name[tname] if nodes[idx].get('kind') == 1), by_name[tname][0])
                   for tname, mats in tracks.items() if mats and tname in by_name}
        held = {tname for tname in node_of
                if all(np.abs(np.asarray(m) - np.asarray(tracks[tname][0])).max() < 1e-6 for m in tracks[tname][1:])}
        moving = {node_of[t] for t in node_of if t not in held}

        def above_moving(idx: int) -> bool:
            for m in moving:
                cur = nodes[m].get('parent')
                while cur is not None:
                    if cur == idx:
                        return True
                    cur = nodes[cur].get('parent')
            return False

        for tname, chosen in node_of.items():
            # A parent of a node the clip moves, held in one transform through the whole clip, isn't animated: exporters
            # write the moving node's parents along with it (iballobar13's pedal and wing clips carry the car's root
            # node and COCKPIT_HR), and taking those as animated would move every mesh under them out of the static body
            if tname in held and above_moving(chosen):
                continue
            # A track that holds its node at its rest transform through the whole clip moves nothing either: the same
            # ancestors, written by other exporters at rest (iballobar13's Copa Montana, Ligier JS P4 and CAT04, whose
            # pedal clips key the car's root and its chassis)
            rest = nodes[chosen].get('local')
            if rest is not None and (all(np.allclose(m, rest, atol=1e-6) for m in tracks[tname])
                                     or (tname in held and np.allclose(tracks[tname][0], rest, atol=1e-5))):
                continue
            animated_node_indices.add(chosen)
            matched_tracks[tname] = tracks[tname]
        if matched_tracks:
            clips[cname] = matched_tracks

    # Find every mesh node that is an animated node or descends from one
    animated_mesh_indices: set[int] = set()
    mesh_to_anim_ancestor: dict[int, int] = {}
    if animated_node_indices:
        for i, nd in enumerate(nodes):
            if nd.get('mesh') is None:
                continue
            cur: int | None = i
            while cur is not None:
                if cur in animated_node_indices:
                    animated_mesh_indices.add(i)
                    mesh_to_anim_ancestor[i] = cur
                    break
                cur = nodes[cur].get('parent')

    return {
        'clips': clips,
        'animatedNodes': animated_node_indices,
        'animatedMeshes': animated_mesh_indices,
        'meshToAnimAncestor': mesh_to_anim_ancestor,
    }


def export_ksanim_clips(
    writer: Any,
    nodes: list[dict[str, Any]],
    materials: list[dict[str, Any]],
    plan: dict[str, Any],
    ext_fx: dict[str, Any] | None,
    material_for_fn: Callable[[str], int],
    uv_of_fn: Callable[[np.ndarray, str], np.ndarray],
    shift: np.ndarray,
    to_steer: np.ndarray,
    body_kids: list[int],
    steer_kids: list[int],
    skip_materials: set[str] | frozenset[str] = frozenset(),
) -> list[str]:
    """Emit hierarchical glTF nodes for `.ksanim` animated subtrees and append glTF `animations` clips.

    Returns the list of exported clip names.
    """
    clips: dict[str, dict[str, list[np.ndarray]]] = plan.get('clips') or {}
    anim_nodes: set[int] = plan.get('animatedNodes') or set()
    mesh_to_anc: dict[int, int] = plan.get('meshToAnimAncestor') or {}
    if not clips or not anim_nodes:
        return []

    to_model = np.eye(4, dtype=np.float64)
    to_model[:3, 3] = shift

    # Build parent -> children map among animated KN5 nodes
    anim_parent: dict[int, int | None] = {}
    anim_children: dict[int, list[int]] = {i: [] for i in anim_nodes}
    for i in sorted(anim_nodes):
        cur = nodes[i].get('parent')
        found: int | None = None
        while cur is not None:
            if cur in anim_nodes:
                found = cur
                break
            cur = nodes[cur].get('parent')
        anim_parent[i] = found
        if found is not None:
            anim_children[found].append(i)

    # Group visible meshes by their nearest animated ancestor
    meshes_under: dict[int, list[int]] = {i: [] for i in anim_nodes}
    for m_idx, a_idx in mesh_to_anc.items():
        nd = nodes[m_idx]
        me = nd.get('mesh')
        if me is None or not (nd.get('active', True) and me.get('visible', True) and me.get('renderable', True)):
            continue
        mname = materials[me['mat']]['name']
        if mname in skip_materials:
            continue
        meshes_under[a_idx].append(m_idx)

    # Precompute static prefix transform for each animated node relative to its parent in glTF
    prefix_tx: dict[int, np.ndarray] = {}
    is_steer_node: dict[int, bool] = {}
    for i in sorted(anim_nodes):
        p_kn5 = nodes[i].get('parent')
        p_world = nodes[p_kn5]['world'] if p_kn5 is not None else np.eye(4, dtype=np.float64)
        ap = anim_parent[i]
        if ap is None:
            in_steer = 'STEER_HR' in _ancestors(nodes, i)
            is_steer_node[i] = in_steer
            base = (to_steer @ to_model) if in_steer else to_model
            prefix_tx[i] = base @ p_world
        else:
            is_steer_node[i] = is_steer_node.get(ap, False)
            prefix_tx[i] = _safe_inv(nodes[ap]['world']) @ p_world

    # Emit glTF nodes recursively for animated subtrees
    gl_idx_of: dict[int, int] = {}

    def build_subtree(a_idx: int) -> int:
        nd = nodes[a_idx]
        local_mat = nd.get('local')
        if local_mat is None:
            p_kn5 = nd.get('parent')
            p_world = nodes[p_kn5]['world'] if p_kn5 is not None else np.eye(4, dtype=np.float64)
            local_mat = _safe_inv(p_world) @ nd['world']
        rest_local = prefix_tx[a_idx] @ local_mat
        q, t, s = _trs_of(rest_local)
        child_gl: list[int] = [build_subtree(c) for c in anim_children[a_idx]]

        # Attach meshes under this animated node in `a_idx`'s local frame
        inv_a = _safe_inv(nd['world'])
        for m_idx in meshes_under[a_idx]:
            m_nd = nodes[m_idx]
            me = m_nd['mesh']
            kn5_mat = materials[me['mat']]['name']
            mi = material_for_fn(kn5_mat)
            M = inv_a @ m_nd['world']
            R = M[:3, :3]
            pos = me['pos'].astype(np.float64) @ R.T + M[:3, 3]
            nrm = me['nrm'].astype(np.float64) @ _safe_inv(R)
            tris = me['idx'].reshape(-1, 3).astype(np.uint32)
            if float(np.linalg.det(R)) < 0.0:
                tris = tris[:, ::-1]
            uv = uv_of_fn(me['uv'], kn5_mat)
            prim = writer.add_primitive(pos, nrm, uv, tris, mi)
            if m_idx == a_idx and not child_gl:
                # Attach mesh directly onto the animated node itself
                mesh_id = len(writer.j['meshes'])
                writer.j['meshes'].append({'name': nd['name'], 'primitives': [prim]})
                gnode = {
                    'name': nd['name'],
                    'mesh': mesh_id,
                    'translation': [float(v) for v in t],
                    'rotation': [float(v) for v in q],
                    'scale': [float(v) for v in s],
                }
                writer.j['nodes'].append(gnode)
                gl_idx_of[a_idx] = len(writer.j['nodes']) - 1
                return gl_idx_of[a_idx]
            child_gl.append(writer.add_mesh_node(m_nd['name'], [prim]))

        gnode = {
            'name': nd['name'],
            'translation': [float(v) for v in t],
            'rotation': [float(v) for v in q],
            'scale': [float(v) for v in s],
        }
        if child_gl:
            gnode['children'] = child_gl
        writer.j['nodes'].append(gnode)
        gl_idx_of[a_idx] = len(writer.j['nodes']) - 1
        return gl_idx_of[a_idx]

    for i in sorted(anim_nodes):
        if anim_parent[i] is None:
            gidx = build_subtree(i)
            if is_steer_node[i]:
                steer_kids.append(gidx)
            else:
                body_kids.append(gidx)

    # Name -> animated KN5 index lookup
    name_to_anim = {nodes[i]['name']: i for i in anim_nodes}

    # Build glTF AnimationClips
    exported_clips: list[str] = []
    gl_anims: list[dict[str, Any]] = []
    for cname, tracks in clips.items():
        samplers: list[dict[str, Any]] = []
        channels: list[dict[str, Any]] = []
        for tname, mats in tracks.items():
            a_idx = name_to_anim.get(tname)
            if a_idx is None or a_idx not in gl_idx_of or len(mats) < 2:
                continue
            g_node = gl_idx_of[a_idx]
            pref = prefix_tx[a_idx]
            qs, ts, ss = [], [], []
            for m_f in mats:
                q, t, s = _trs_of(pref @ m_f)
                if qs and float(np.dot(q, qs[-1])) < 0.0:
                    q = -q
                qs.append(q)
                ts.append(t)
                ss.append(s)
            q_arr = np.array(qs, dtype=np.float32)
            t_arr = np.array(ts, dtype=np.float32)
            s_arr = np.array(ss, dtype=np.float32)
            times = np.linspace(0.0, 1.0, len(mats), dtype=np.float32)
            outs: list[tuple[str, np.ndarray]] = []
            if float(np.abs(q_arr - q_arr[0]).max()) > 1e-5:
                outs.append(('rotation', q_arr))
            if float(np.abs(t_arr - t_arr[0]).max()) > 1e-5:
                outs.append(('translation', t_arr))
            if float(np.abs(s_arr - s_arr[0]).max()) > 1e-5:
                outs.append(('scale', s_arr))
            if not outs:
                outs.append(('rotation', q_arr))
            t_acc = writer.add_accessor(times.reshape(-1, 1), 'SCALAR', 5126, with_bounds=True)
            for path, arr in outs:
                acc = writer.add_accessor(np.ascontiguousarray(arr), 'VEC4' if path == 'rotation' else 'VEC3', 5126)
                samplers.append({'input': t_acc, 'output': acc, 'interpolation': 'LINEAR'})
                channels.append({'sampler': len(samplers) - 1, 'target': {'node': g_node, 'path': path}})
        if channels:
            gl_anims.append({'name': cname, 'samplers': samplers, 'channels': channels})
            exported_clips.append(cname)

    if gl_anims:
        writer.j.setdefault('animations', []).extend(gl_anims)

    # Clear clipName on any animation whose clip had no matching nodes
    exported_set = set(exported_clips)
    if ext_fx and ext_fx.get('animations'):
        for a in ext_fx['animations']:
            cn = a.get('clipName')
            if cn and cn not in exported_set:
                del a['clipName']
        if ext_fx.get('windscreen') and ext_fx['windscreen'].get('has3dWiperClip'):
            if not any(a.get('kind') == 'wiper' and a.get('clipName') in exported_set for a in ext_fx['animations']):
                ext_fx['windscreen']['has3dWiperClip'] = False

    return exported_clips
