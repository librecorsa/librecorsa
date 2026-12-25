"""
The traffic lights of a free-roam map (src/lib/render/city-signals.ts) from the city's OpenDRIVE file. CARLA puts them
up when a town is run, so its scenery has none: each one stands on the kerb to the right of the lanes that wait there.

    python3 scripts/tracks/signals_from_xodr.py <map.xodr> public/tracks/<id> --window <x0> <z0> <size>

The window is streets_from_xodr.py's. Written into the map's track_data.json (`signals`): x, y, z of the foot, the
direction the waiting cars look (degrees, 0 = +x, 90 = +z), the junction's number, and which of its two turns to go.
"""
import argparse
import json
import math
import os
import xml.etree.ElementTree as ET

from streets_from_xodr import Road, value


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('xodr')
    ap.add_argument('track')
    ap.add_argument('--window', nargs=3, type=float, required=True, metavar=('X0', 'Z0', 'SIZE'))
    args = ap.parse_args()
    x0, z0, size = args.window
    path = os.path.join(args.track, 'track_data.json')
    with open(path) as f:
        track = json.load(f)
    move = track['metadata']['modelOffset']

    found = {}
    for el in ET.parse(args.xodr).getroot().iterfind('road'):
        lights = [s for s in el.iterfind('signals/signal') if s.get('name', '').startswith('Signal_3Light')]
        if not lights:
            continue
        road = Road(el)
        for light in lights:
            s, t = float(light.get('s')), float(light.get('t'))
            x, y, h = road.reference(s)
            px, pz = x - t * math.sin(h), -(y + t * math.cos(h))
            if not (x0 <= px <= x0 + size and z0 <= pz <= z0 + size):
                continue
            # On one of the junction's own roads, or at the end of a street that comes to it
            junction = el.get('junction', '-1')
            if junction == '-1':
                end = road.ends.get('predecessor' if s < road.length / 2 else 'successor')
                if end is None or end[0] != 'junction':
                    continue
                junction = end[1]
            look = h + float(light.get('hOffset'))
            found.setdefault(junction, []).append((px, value(road.elevation, s), pz, math.degrees(-look) % 360))

    out = []
    for i, name in enumerate(sorted(found, key=int)):
        first = found[name][0][3]
        for x, y, z, look in found[name]:
            # The streets that cross the first one have the other turn
            apart = abs((look - first + 90) % 180 - 90)
            out.append([round(x + move[0], 2), round(y + move[1], 2), round(z + move[2], 2), round(look, 1), i, 1 if apart > 45 else 0])
    track['signals'] = out
    with open(path, 'w') as f:
        json.dump(track, f, separators=(',', ':'))
    print(f"{path}: {len(out)} traffic lights at {len(found)} junctions, {len(json.dumps(out, separators=(',', ':'))) / 1024:.0f} KB")


if __name__ == '__main__':
    main()
