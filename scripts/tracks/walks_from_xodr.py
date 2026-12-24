"""
The pavements a free-roam map's people walk (src/lib/people) from the city's OpenDRIVE file: the middle line of every
sidewalk lane and how wide it is, in the track's own coordinates.

    python3 scripts/tracks/walks_from_xodr.py <map.xodr> public/tracks/<id> --window <x0> <z0> <size>
    npx tsx scripts/tracks/walks-ground.ts <id>

The window is streets_from_xodr.py's. Written to a file of its own beside track_data.json (people.json); walks-ground.ts
then puts it on the model's ground, cuts out whatever stands in the way and names it in track_data.json.
"""
import argparse
import json
import math
import os
import xml.etree.ElementTree as ET

from streets_from_xodr import Road, value

# How finely a sidewalk is read (m)
STEP_M = 0.5
# Narrower is no pavement to walk on (m)
MIN_WIDTH_M = 1.0
# The map ends this far inside the streets' cut (city_walls.py EDGE_IN_M)
EDGE_IN_M = 12


def middles(road):
    """Every sidewalk lane of a road: [(x, y, z, width)] along its middle (glTF axes)"""
    for k, (s0, sides) in enumerate(road.sections):
        s1 = road.sections[k + 1][0] if k + 1 < len(road.sections) else road.length
        if s1 - s0 < 0.05:
            continue
        for side, sign in (('left', 1), ('right', -1)):
            inner = sides[side]
            for place, (number, kind, widths) in enumerate(inner):
                if kind != 'sidewalk':
                    continue
                n = max(1, math.ceil((s1 - s0) / STEP_M))
                out = []
                for i in range(n + 1):
                    s = s0 + (s1 - s0) * i / n
                    x, y, h = road.reference(s)
                    t = sum(value(w, s - s0) for _, _, w in inner[:place])
                    wide = value(widths, s - s0)
                    t = value(road.offsets, s) + sign * (t + wide / 2)
                    out.append((x - t * math.sin(h), value(road.elevation, s), -(y + t * math.cos(h)), wide))
                yield out


def crossing_ends(road, o):
    """Both ends of a marked crossing, across the street (glTF axes)"""
    s, t = float(o.get('s')), float(o.get('t'))
    x, y, h = road.reference(s)
    cx, cy = x - t * math.sin(h), y + t * math.cos(h)
    a = h + float(o.get('hdg'))
    half = max(float(o.get('length')), float(o.get('width'))) / 2
    return [(cx + d * half * math.cos(a), value(road.elevation, s), -(cy + d * half * math.sin(a))) for d in (1, -1)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('xodr')
    ap.add_argument('track')
    ap.add_argument('--window', nargs=3, type=float, required=True, metavar=('X0', 'Z0', 'SIZE'))
    args = ap.parse_args()
    x0, z0, size = args.window
    with open(os.path.join(args.track, 'track_data.json')) as f:
        move = json.load(f)['metadata']['modelOffset']
    inside = lambda p: x0 + EDGE_IN_M <= p[0] <= x0 + size - EDGE_IN_M and z0 + EDGE_IN_M <= p[2] <= z0 + size - EDGE_IN_M

    paths, crossings = [], []
    for el in ET.parse(args.xodr).getroot().iterfind('road'):
        g = el.find('planView')[0]
        margin = float(el.get('length'))
        x, z = float(g.get('x')), -float(g.get('y'))
        if not (x0 - margin <= x <= x0 + size + margin and z0 - margin <= z <= z0 + size + margin):
            continue
        road = Road(el)
        for o in el.iterfind('objects/object'):
            if o.get('type') != 'crosswalk':
                continue
            ends = crossing_ends(road, o)
            if all(inside(p) for p in ends):
                crossings.append([round(v + m, 2) for p in ends for v, m in zip(p, move)])
        for line in middles(road):
            run = []
            for p in line + [None]:
                if p is not None and p[3] >= MIN_WIDTH_M and inside(p):
                    run.append(p)
                    continue
                if len(run) > 1:
                    paths.append({
                        'j': 0 if road.junction == '-1' else 1,
                        'p': [round(v + m, 3) for q in run for v, m in zip(q[:3], move)],
                        'w': [round(q[3], 2) for q in run],
                    })
                run = []

    out = os.path.join(args.track, 'people.json')
    with open(out, 'w') as f:
        json.dump({'version': 1, 'sidewalks': paths, 'crossings': crossings}, f, separators=(',', ':'))
    total = sum(math.hypot(q['p'][i + 3] - q['p'][i], q['p'][i + 5] - q['p'][i + 2]) for q in paths for i in range(0, len(q['p']) - 3, 3))
    print(f"{out}: {len(paths)} stretches of sidewalk, {total / 1000:.1f} km ({sum(q['j'] for q in paths)} of them in junctions), {len(crossings)} marked crossings")


if __name__ == '__main__':
    main()
