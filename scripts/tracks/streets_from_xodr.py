"""
The streets of a free-roam map (src/lib/streets.ts) from the city's OpenDRIVE file: each street's centre line, paved
width and lanes per direction, where its right-hand lanes run, and the junctions they meet at, in the track's own
coordinates.

    python3 scripts/tracks/streets_from_xodr.py <map.xodr> public/tracks/<id> --window <x0> <z0> <size>

The window is the part of the city the map was cut from (glTF axes: x east, z = -y of OpenDRIVE), before the track's
`metadata.modelOffset` moves it. Streets are cut at its edge. Written into the map's track_data.json (`streets`).
"""
import argparse
import json
import math
import os
import xml.etree.ElementTree as ET

STEP_M = 2.0
# A street's line may leave the sampled one by this much, sideways and in height (m)
FLAT_TOLERANCE_M = 0.12
HEIGHT_TOLERANCE_M = 0.08
# Narrower than this is a path, not a street; shorter than this is what a cut at the window's edge leaves (m)
MIN_WIDTH_M = 4.5
MIN_LENGTH_M = 12.0
PAVED = {'driving', 'parking', 'shoulder', 'biking', 'bidirectional', 'entry', 'exit', 'onRamp', 'offRamp'}


def cubic(el):
    return (float(el.get('s', el.get('sOffset', 0))), *(float(el.get(k, 0)) for k in 'abcd'))


def value(recs, s):
    """A piecewise cubic, records sorted by their start, at s"""
    if not recs:
        return 0.0
    at = recs[0]
    for r in recs:
        if r[0] > s + 1e-9:
            break
        at = r
    d = s - at[0]
    return at[1] + d * (at[2] + d * (at[3] + d * at[4]))


class Road:
    def __init__(self, el):
        self.id = el.get('id')
        self.junction = el.get('junction', '-1')
        self.length = float(el.get('length'))
        self.geometry = []
        for g in el.find('planView'):
            shape = g[0]
            self.geometry.append((*(float(g.get(k)) for k in ('s', 'x', 'y', 'hdg', 'length')), shape.tag, dict(shape.attrib)))
        self.geometry.sort(key=lambda g: g[0])
        profile = el.find('elevationProfile')
        self.elevation = sorted(cubic(e) for e in profile.findall('elevation')) if profile is not None else []
        lanes = el.find('lanes')
        self.offsets = sorted(cubic(e) for e in lanes.findall('laneOffset'))
        self.sections = []
        for section in lanes.findall('laneSection'):
            sides = {}
            for side in ('left', 'right'):
                node = section.find(side)
                found = [] if node is None else [(abs(int(n.get('id'))), n.get('type'), sorted(cubic(w) for w in n.findall('width'))) for n in node.findall('lane')]
                sides[side] = sorted(found)
            self.sections.append((float(section.get('s')), sides))
        self.sections.sort(key=lambda s: s[0])
        self.ends = {}
        link = el.find('link')
        for tag in ('predecessor', 'successor'):
            n = link.find(tag) if link is not None else None
            if n is not None:
                self.ends[tag] = (n.get('elementType'), n.get('elementId'), n.get('contactPoint'))

    def reference(self, s):
        """The reference line at s: x, y and heading"""
        s = min(max(s, 0.0), self.length)
        at = self.geometry[0]
        for g in self.geometry:
            if g[0] > s + 1e-9:
                break
            at = g
        s0, x, y, h, length, kind, a = at
        u = s - s0
        if kind == 'line':
            return x + u * math.cos(h), y + u * math.sin(h), h
        if kind == 'arc':
            k = float(a['curvature'])
            if abs(k) < 1e-12:
                return x + u * math.cos(h), y + u * math.sin(h), h
            return x + (math.sin(h + k * u) - math.sin(h)) / k, y - (math.cos(h + k * u) - math.cos(h)) / k, h + k * u
        if kind == 'spiral':
            c0, c1 = float(a['curvStart']), float(a['curvEnd'])
            n = max(2, int(u / 0.25) + 1)
            dt = u / n
            for i in range(n):
                t = (i + 0.5) * dt
                th = h + c0 * t + 0.5 * (c1 - c0) / length * t * t
                x += math.cos(th) * dt
                y += math.sin(th) * dt
            return x, y, h + c0 * u + 0.5 * (c1 - c0) / length * u * u
        if kind == 'paramPoly3':
            p = u / length if a.get('pRange', 'normalized') == 'normalized' else u
            c = {k: float(v) for k, v in a.items() if k != 'pRange'}
            uu = c['aU'] + p * (c['bU'] + p * (c['cU'] + p * c['dU']))
            vv = c['aV'] + p * (c['bV'] + p * (c['cV'] + p * c['dV']))
            du = c['bU'] + p * (2 * c['cU'] + p * 3 * c['dU'])
            dv = c['bV'] + p * (2 * c['cV'] + p * 3 * c['dV'])
            return x + uu * math.cos(h) - vv * math.sin(h), y + uu * math.sin(h) + vv * math.cos(h), h + math.atan2(dv, du)
        raise ValueError(f'road {self.id}: {kind} is not read')

    def at(self, s):
        """
        The middle of the paved lanes at s (glTF axes), their width, and the driving lanes along and against s: how many,
        and how far the middle of the outermost is to the right of that middle, the way it is driven
        """
        x, y, h = self.reference(s)
        s0, sides = self.sections[0]
        for section in self.sections:
            if section[0] > s + 1e-9:
                break
            s0, sides = section
        middle = value(self.offsets, s)
        edges, lanes, outer = [], {'left': 0, 'right': 0}, {}
        for side, sign in (('left', 1), ('right', -1)):
            out = 0.0
            for _, kind, widths in sides[side]:
                inner, out = out, out + value(widths, s - s0)
                if kind in PAVED:
                    edges += [middle + sign * inner, middle + sign * out]
                    if kind == 'driving':
                        lanes[side] += 1
                        outer[side] = middle + sign * (inner + out) / 2
        if not edges:
            return None
        m = 0.5 * (max(edges) + min(edges))
        # Right-hand traffic: the right lanes run along s, the left ones against it
        along = (lanes['right'], m - outer.get('right', m))
        against = (lanes['left'], outer.get('left', m) - m)
        return (x - m * math.sin(h), value(self.elevation, s), -(y + m * math.cos(h))), max(edges) - min(edges), along, against


def simplified(points):
    """The fewest of the points that keep the line within the tolerances (Douglas-Peucker)"""
    keep = {0, len(points) - 1}
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        worst, at = 1.0, None
        (ax, ay, az), (bx, by, bz) = points[a], points[b]
        dx, dz = bx - ax, bz - az
        length2 = dx * dx + dz * dz or 1e-9
        for i in range(a + 1, b):
            x, y, z = points[i]
            t = min(max(((x - ax) * dx + (z - az) * dz) / length2, 0.0), 1.0)
            off = max(math.hypot(x - ax - t * dx, z - az - t * dz) / FLAT_TOLERANCE_M, abs(y - ay - t * (by - ay)) / HEIGHT_TOLERANCE_M)
            if off > worst:
                worst, at = off, i
        if at is not None:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [points[i] for i in sorted(keep)]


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
    inside = lambda p: x0 <= p[0] <= x0 + size and z0 <= p[2] <= z0 + size

    roads = {}
    for el in ET.parse(args.xodr).getroot().iterfind('road'):
        g = el.find('planView')[0]
        # Far outside: not read at all (a road is at most a few hundred metres long)
        margin = float(el.get('length'))
        x, z = float(g.get('x')), -float(g.get('y'))
        if el.get('junction', '-1') == '-1' and x0 - margin <= x <= x0 + size + margin and z0 - margin <= z <= z0 + size + margin:
            roads[el.get('id')] = Road(el)

    # One street per run of roads between two junctions: the file cuts them where a lane begins or ends
    nodes, streets, used = {}, [], set()
    for first in sorted(roads, key=int):
        if first in used:
            continue
        used.add(first)
        ends, chain = [None, None], [(first, True)]
        for forward in (True, False):
            at, along = first, forward
            while True:
                link = roads[at].ends.get('successor' if along else 'predecessor')
                if link is None or link[0] == 'junction':
                    ends[0 if not forward else 1] = f'j{link[1]}' if link else None
                    break
                if link[1] not in roads or link[1] in used:
                    break
                at, along = link[1], link[2] == 'start'
                used.add(at)
                chain = chain + [(at, along)] if forward else [(at, not along)] + chain
        run = []
        for rid, along in chain:
            road = roads[rid]
            n = max(1, math.ceil(road.length / STEP_M))
            row = [road.at(road.length * i / n) for i in range(n + 1)]
            if not along:
                row = [None if q is None else (q[0], q[1], q[3], q[2]) for q in reversed(row)]
            run += row[1:] if run and row[0] and run[-1] and math.dist(row[0][0], run[-1][0]) < 0.5 else row
        # Cut at the window's edge: each part inside is a street, its cut end open
        parts, part = [], []
        for i, q in enumerate(run + [None]):
            if q is not None and inside(q[0]):
                part.append((i, q))
            elif part:
                parts.append(part)
                part = []
        for part in parts:
            points = [q[0] for _, q in part]
            length = sum(math.dist(a, b) for a, b in zip(points, points[1:]))
            widths = sorted(q[1] for _, q in part)
            middle = part[len(part) // 2][1]
            if length < MIN_LENGTH_M or widths[len(widths) // 2] < MIN_WIDTH_M:
                continue
            a = ends[0] if part[0][0] == 0 else None
            b = ends[1] if part[-1][0] == len(run) - 1 else None
            for name, p in ((a, points[0]), (b, points[-1])):
                if name:
                    nodes.setdefault(name, []).append(p)
            streets.append((a, b, widths[len(widths) // 2], middle[2], middle[3], points))

    index = {name: i for i, name in enumerate(nodes)}
    moved = lambda p: [round(p[k] + move[k], 2) for k in range(3)]
    out = {
        'version': 1,
        'bounds': [round(x0 + move[0], 1), round(z0 + move[2], 1), round(x0 + size + move[0], 1), round(z0 + size + move[2], 1)],
        'junctions': [moved([sum(p[k] for p in ps) / len(ps) for k in range(3)]) for ps in nodes.values()],
        'streets': [
            {'a': index.get(a, -1), 'b': index.get(b, -1), 'widthM': round(w, 1), 'lanes': [along[0], against[0]], 'laneM': [round(along[1], 2), round(against[1], 2)], 'points': [c for p in simplified(points) for c in moved(p)]}
            for a, b, w, along, against, points in streets
        ],
    }
    # (where the map's edge closes a street is city-physics.mjs's)
    if 'closed' in track.get('streets', {}):
        out['closed'] = track['streets']['closed']
    track['streets'] = out
    with open(path, 'w') as f:
        json.dump(track, f, separators=(',', ':'))
    total = sum(math.dist(p, q) for s in streets for p, q in zip(s[5], s[5][1:]))
    print(f"{path}: {len(out['streets'])} streets, {total / 1000:.1f} km, {len(out['junctions'])} junctions, {len(json.dumps(out, separators=(',', ':'))) / 1024:.0f} KB")


if __name__ == '__main__':
    main()
