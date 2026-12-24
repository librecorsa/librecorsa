"""
The lanes a free-roam map's traffic drives (src/lib/traffic/net.ts) from the city's OpenDRIVE file: the middle line of
every driving lane, the ways through each junction, the lanes a car can change to, the speed limits, the lights and
stop signs, which ways through a junction cross, and the marked parking spaces.

    python3 scripts/tracks/traffic_from_xodr.py <map.xodr> public/tracks/<id> --window <x0> <z0> <size>
    npx tsx scripts/tracks/traffic-ground.ts <id>

The window is streets_from_xodr.py's; run that and signals_from_xodr.py first. Written to a file of its own beside
track_data.json (traffic.json), in the track's own coordinates; traffic-ground.ts then puts it on the model's ground.
Streets the map's edge closes carry no traffic: only lanes from which every other one can be reached are kept.
"""
import argparse
import json
import math
import os
import xml.etree.ElementTree as ET
from collections import defaultdict

from streets_from_xodr import PAVED, Road, value

# How finely a lane is read, and how far its kept points may leave it, sideways and in height (m)
STEP_M = 0.5
FLAT_TOLERANCE_M = 0.02
HEIGHT_TOLERANCE_M = 0.02
# The map ends this far inside the streets' cut (city_walls.py EDGE_IN_M), and a car keeps this much from it (m)
EDGE_IN_M = 10
EDGE_ROOM_M = 8
# Two ways through a junction are in each other's way where their middle lines are closer than this (m): two cars' half
# widths (one of them a lorry) and a hand's breadth between them
APART_M = 2.6
# Straight on up to this turn (degrees)
STRAIGHT_DEG = 30
MPH = 0.44704
# A parking space this close to a crossing or a junction stays empty (m)
CROSSING_CLEAR_M = 5
JUNCTION_CLEAR_M = 7


def text(el, key):
    return float(el.get(key))


class Lanes(Road):
    """A road with what its lanes say of each other"""

    def __init__(self, el):
        super().__init__(el)
        self.el = el
        self.own = []
        for section in sorted(el.find('lanes').findall('laneSection'), key=lambda s: float(s.get('s'))):
            lanes = {}
            for side in ('left', 'right'):
                node = section.find(side)
                for n in [] if node is None else node.findall('lane'):
                    link = n.find('link')
                    ends = {}
                    for tag in ('predecessor', 'successor'):
                        e = link.find(tag) if link is not None else None
                        if e is not None:
                            ends[tag] = int(e.get('id'))
                    speed = n.find('speed')
                    lanes[int(n.get('id'))] = {
                        'type': n.get('type'),
                        'widths': sorted((float(w.get('sOffset')), *(float(w.get(k)) for k in 'abcd')) for w in n.findall('width')),
                        'ends': ends,
                        'speed': text(speed, 'max') * MPH if speed is not None and speed.get('unit') == 'mph' else None,
                        'change': {m.get('laneChange', 'none') for m in n.findall('roadMark')},
                    }
            self.own.append((float(section.get('s')), lanes))
        kind = el.find('type')
        limit = kind.find('speed') if kind is not None else None
        self.limit = text(limit, 'max') * MPH if limit is not None else 13.4

    def line(self, k, lane, reverse):
        """The middle of a lane of section k (glTF axes), in the way it is driven"""
        s0, lanes = self.own[k]
        s1 = self.own[k + 1][0] if k + 1 < len(self.own) else self.length
        n = max(1, math.ceil((s1 - s0) / STEP_M))
        sign = 1 if lane > 0 else -1
        out = []
        for i in range(n + 1):
            s = s0 + (s1 - s0) * i / n
            x, y, h = self.reference(s)
            t = 0.0
            for j in range(1, abs(lane) + 1):
                w = value(lanes[sign * j]['widths'], s - s0)
                t += w if j < abs(lane) else 0.5 * w
            t = value(self.offsets, s) + sign * t
            out.append((x - t * math.sin(h), value(self.elevation, s), -(y + t * math.cos(h))))
        return out[::-1] if reverse else out

    def room(self, k, lane, reverse):
        """How far it is from the middle of a lane to the kerbs left and right of it, at the narrowest (m)"""
        s0, lanes = self.own[k]
        s1 = self.own[k + 1][0] if k + 1 < len(self.own) else self.length
        least = [math.inf, math.inf]
        for i in range(9):
            s = s0 + (s1 - s0) * i / 8
            edges, middle = [0.0, 0.0], 0.0
            for sign in (1, -1):
                out = 0.0
                for j in range(1, 20):
                    if sign * j not in lanes:
                        break
                    w = value(lanes[sign * j]['widths'], s - s0)
                    if sign * j == lane:
                        middle = sign * (out + w / 2)
                    if lanes[sign * j]['type'] not in PAVED:
                        break
                    out += w
                edges[0 if sign > 0 else 1] = sign * out
            sides = [edges[0] - middle, middle - edges[1]]
            least = [min(a, b) for a, b in zip(least, sides[::-1] if reverse else sides)]
        return [round(v, 2) for v in least]

    def beside(self, s, t):
        x, y, h = self.reference(s)
        return (x - t * math.sin(h), value(self.elevation, s), -(y + t * math.cos(h))), h


def simplified(points):
    """The fewest of the points that keep the line within the tolerances (Douglas-Peucker)"""
    keep, stack = {0, len(points) - 1}, [(0, len(points) - 1)]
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


def heading(a, b):
    return math.atan2(b[2] - a[2], b[0] - a[0])


def length_of(points):
    return sum(math.hypot(q[0] - p[0], q[2] - p[2]) for p, q in zip(points, points[1:]))


def spans(a, b):
    """Where on line a a car is in the way of one on line b: [from, to] of each stretch, and the same on b"""
    cell = 3.0
    grid = defaultdict(list)
    for j, q in enumerate(b):
        grid[(math.floor(q[0] / cell), math.floor(q[2] / cell))].append(j)
    found = []
    for i, p in enumerate(a):
        cx, cz = math.floor(p[0] / cell), math.floor(p[2] / cell)
        near = [j for dx in (-1, 0, 1) for dz in (-1, 0, 1) for j in grid.get((cx + dx, cz + dz), []) if math.hypot(b[j][0] - p[0], b[j][2] - p[2]) < APART_M]
        if near:
            if found and i == found[-1][1] + 1:
                found[-1][1] = i
                found[-1][2] = min(found[-1][2], *near)
                found[-1][3] = max(found[-1][3], *near)
            else:
                found.append([i, i, min(near), max(near)])
    return found


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('xodr')
    ap.add_argument('track')
    ap.add_argument('--window', nargs=3, type=float, required=True, metavar=('X0', 'Z0', 'SIZE'))
    args = ap.parse_args()
    x0, z0, size = args.window
    with open(os.path.join(args.track, 'track_data.json')) as f:
        track = json.load(f)
    move = track['metadata']['modelOffset']
    room = EDGE_IN_M + EDGE_ROOM_M
    inside = lambda p, m: x0 + m <= p[0] <= x0 + size - m and z0 + m <= p[2] <= z0 + size - m

    root = ET.parse(args.xodr).getroot()
    roads = {}
    for el in root.iterfind('road'):
        g = el.find('planView')[0]
        margin = float(el.get('length'))
        x, z = float(g.get('x')), -float(g.get('y'))
        if x0 - margin <= x <= x0 + size + margin and z0 - margin <= z <= z0 + size + margin:
            roads[el.get('id')] = Lanes(el)

    # ---- The lights: the map's own (signals_from_xodr.py), found again by where each stands
    lights = {}
    for road in roads.values():
        for s in road.el.iterfind('signals/signal'):
            name = s.get('name', '')
            if name.startswith('Signal_3Light'):
                (px, _, pz), _ = road.beside(text(s, 's'), text(s, 't'))
                at = (px + move[0], pz + move[2])
                near = min(track.get('signals', []), key=lambda q: math.hypot(q[0] - at[0], q[2] - at[1]), default=None)
                if near and math.hypot(near[0] - at[0], near[2] - at[1]) < 0.2:
                    lights[s.get('id')] = ('light', near[4], near[5], near[3])
            elif name == 'Sign_Stop':
                lights[s.get('id')] = ('stop',)

    # ---- Every driving lane, in the way it is driven
    lanes = {}
    for rid, road in roads.items():
        for k, (_, own) in enumerate(road.own):
            for lane, what in own.items():
                if what['type'] != 'driving':
                    continue
                reverse = lane > 0
                points = road.line(k, lane, reverse)
                if length_of(points) < 0.05 or not all(inside(p, room) for p in points):
                    continue
                lanes[(rid, k, lane)] = {'points': points, 'speed': what['speed'] or road.limit, 'junction': road.junction, 'next': [], 'reverse': reverse, 'change': what['change']}

    def end_key(rid, contact, lane):
        """The lane section at an end of a road"""
        return (rid, 0 if contact == 'start' else len(roads[rid].own) - 1, lane)

    def follow(rid, k, lane):
        """The lane a lane runs into inside its road or in the road it is joined to; None at a junction"""
        road = roads[rid]
        ahead = lane < 0
        link = road.own[k][1][lane]['ends'].get('successor' if ahead else 'predecessor')
        n = k + 1 if ahead else k - 1
        if 0 <= n < len(road.own):
            return (rid, n, link) if link is not None else None
        end = road.ends.get('successor' if ahead else 'predecessor')
        if end is None or end[0] == 'junction' or end[1] not in roads or link is None:
            return None
        return end_key(end[1], end[2], link)

    joins = defaultdict(set)
    for key in lanes:
        to = follow(*key)
        if to in lanes:
            joins[key].add(to)
        # A way through a junction names the lane it comes from
        rid, k, lane = key
        road = roads[rid]
        first = 0 if lane < 0 else len(road.own) - 1
        if road.junction != '-1' and k == first:
            link = road.own[k][1][lane]['ends'].get('predecessor' if lane < 0 else 'successor')
            end = road.ends.get('predecessor' if lane < 0 else 'successor')
            if end and end[0] == 'road' and end[1] in roads and link is not None:
                came = end_key(end[1], end[2], link)
                if came in lanes:
                    joins[came].add(key)

    # ---- Only what can be driven for ever: the largest set of lanes each of which leads to all the others, without a
    # change of lanes (a lane that ends would have to be left in time, which a queue beside it does not allow)
    beside = defaultdict(list)
    for (rid, k, lane), what in lanes.items():
        if what['junction'] != '-1':
            continue
        for other in (lane - 1, lane + 1):
            if other != 0 and other * lane > 0 and (rid, k, other) in lanes:
                beside[(rid, k, lane)].append((rid, k, other))
    order = {key: i for i, key in enumerate(sorted(lanes, key=lambda q: (int(q[0]), q[1], q[2])))}
    edges = {key: sorted(joins[key], key=order.get) for key in order}
    index, low, on, stack, groups, count = {}, {}, set(), [], [], 0
    for start in order:
        if start in index:
            continue
        work = [(start, iter(edges[start]))]
        index[start] = low[start] = count
        count += 1
        stack.append(start)
        on.add(start)
        while work:
            v, it = work[-1]
            for w in it:
                if w not in index:
                    index[w] = low[w] = count
                    count += 1
                    stack.append(w)
                    on.add(w)
                    work.append((w, iter(edges[w])))
                    break
                if w in on:
                    low[v] = min(low[v], index[w])
            else:
                work.pop()
                if work:
                    low[work[-1][0]] = min(low[work[-1][0]], low[v])
                if low[v] == index[v]:
                    group = []
                    while True:
                        w = stack.pop()
                        on.discard(w)
                        group.append(w)
                        if w == v:
                            break
                    groups.append(group)
    kept = sorted(max(groups, key=lambda g: sum(length_of(lanes[q]['points']) for q in g)), key=order.get)
    number = {key: i for i, key in enumerate(kept)}

    # ---- What each way through a junction does, and what it waits for
    ways = defaultdict(list)
    for key in kept:
        if lanes[key]['junction'] != '-1':
            ways[lanes[key]['junction']].append(key)
    control = {}
    for name, own in ways.items():
        for key in own:
            rid, _, lane = key
            found = None
            for s in roads[rid].el.iterfind('signals/*'):
                for v in s.findall('validity'):
                    a, b = sorted((int(v.get('fromLane')), int(v.get('toLane'))))
                    if a <= lane <= b and s.get('id') in lights:
                        found = lights[s.get('id')] if found is None or found[0] == 'stop' else found
            control[key] = found
    came = defaultdict(list)
    for key in kept:
        for to in joins[key]:
            if to in number:
                came[to].append(key)

    turn = {}
    for name, own in ways.items():
        for key in own:
            p = lanes[key]['points']
            d = math.degrees(heading(p[-2], p[-1]) - heading(p[0], p[1]))
            d = (d + 180) % 360 - 180
            # (x east, z south: a turn to the right is a growing angle)
            turn[key] = 0 if abs(d) <= STRAIGHT_DEG else 1 if d > 0 else -1

    def yields(a, b):
        """Whether a car on way a lets one on way b go first: 1 yes, 0 the other way round, 2 whoever is there first"""
        ca, cb = control[a], control[b]
        if ca and cb and ca[0] == 'light' and cb[0] == 'light':
            if ca[2] != cb[2]:
                return 2
            if came[a] and came[a] == came[b]:
                return 2
            # Both have green: the one turning left waits for what comes towards it
            left = (turn[a] == -1, turn[b] == -1)
            return 2 if left[0] == left[1] else 1 if left[0] else 0
        stop = (bool(ca and ca[0] == 'stop'), bool(cb and cb[0] == 'stop'))
        if stop[0] != stop[1]:
            return 1 if stop[0] else 0
        rank = [0 if turn[k] == 0 else 1 if turn[k] == 1 else 2 for k in (a, b)]
        if rank[0] != rank[1]:
            return 1 if rank[0] > rank[1] else 0
        # Neither goes before the other: the one from the right does
        pa, pb = lanes[a]['points'], lanes[b]['points']
        ha, hb = heading(pa[0], pa[1]), heading(pb[0], pb[1])
        right = math.sin(ha - hb)
        return 2 if abs(right) < 0.5 else 1 if right > 0 else 0

    crossings = defaultdict(list)
    for name, own in ways.items():
        for a in own:
            for b in own:
                # (each pair once: net.ts turns it round for the other)
                if number[a] >= number[b]:
                    continue
                pa, pb = lanes[a]['points'], lanes[b]['points']
                la, lb = length_of(pa), length_of(pb)
                same_from = bool(set(came[a]) & set(came[b]))
                same_to = bool(joins[a] & joins[b])
                for i0, i1, j0, j1 in spans(pa, pb):
                    a0, a1, b0, b1 = la * i0 / (len(pa) - 1), la * i1 / (len(pa) - 1), lb * j0 / (len(pb) - 1), lb * j1 / (len(pb) - 1)
                    kind = 2 if same_from and i0 == 0 and j0 == 0 else 1 if same_to and i1 == len(pa) - 1 and j1 == len(pb) - 1 else 0
                    crossings[a].append([number[b], *(round(v, 1) for v in (a0, a1, b0, b1)), kind, 2 if kind == 2 else yields(a, b)])

    # ---- The parking spaces the streets are marked with
    crossed = []
    for road in roads.values():
        for o in road.el.iterfind('objects/object'):
            if o.get('type') == 'crosswalk':
                (px, _, pz), _ = road.beside(text(o, 's'), text(o, 't'))
                crossed.append((px, pz, max(text(o, 'width'), text(o, 'length')) / 2))
    line_cells = defaultdict(list)
    for key, what in lanes.items():
        for p in what['points']:
            line_cells[(math.floor(p[0] / 4), math.floor(p[2] / 4))].append((p, what['junction'] != '-1'))
    rows, spaces, left_out = [], 0, defaultdict(int)
    for rid in sorted(roads, key=int):
        road = roads[rid]
        found = {1: [], -1: []}
        for o in road.el.iterfind('objects/object'):
            if o.get('type') != 'parking':
                continue
            s, t = text(o, 's'), text(o, 't')
            p, h = road.beside(s, t)
            wide, deep = max(text(o, 'width'), text(o, 'length')), min(text(o, 'width'), text(o, 'length'))
            if not inside(p, room):
                left_out['edge'] += 1
                continue
            if any(math.hypot(p[0] - x, p[2] - z) < r + wide / 2 + CROSSING_CLEAR_M - 2 for x, z, r in crossed if abs(p[0] - x) < 30 and abs(p[2] - z) < 30):
                left_out['crossing'] += 1
                continue
            cx, cz = math.floor(p[0] / 4), math.floor(p[2] / 4)
            near = [(math.hypot(q[0] - p[0], q[2] - p[2]), j) for dx in (-2, -1, 0, 1, 2) for dz in (-2, -1, 0, 1, 2) for q, j in line_cells.get((cx + dx, cz + dz), [])]
            if any(j and d < JUNCTION_CLEAR_M for d, j in near):
                left_out['junction'] += 1
                continue
            if any(d < 2.1 for d, _ in near):
                left_out['lane'] += 1
                continue
            # Which way a car stands in it: along the street, the way its side is driven
            side = -1 if t < 0 else 1
            across = (text(o, 'hdg') + (math.pi / 2 if text(o, 'width') > text(o, 'length') else 0)) % math.pi
            along = min(across, math.pi - across) < 0.3
            found[side].append((s, t, p, h, wide, along))
        for side, own in found.items():
            own.sort()
            for s, t, p, h, wide, along in own:
                if not along:
                    left_out['slanted'] += 1
                    continue
                way = h if side < 0 else h + math.pi
                spaces += 1
                rows.append([round(p[0] + move[0], 2), round(p[1] + move[1], 2), round(p[2] + move[2], 2), round(math.degrees(-way) % 360, 1), round(wide, 1)])

    # ---- The file
    out_lanes = []
    for key in kept:
        what = lanes[key]
        points = simplified(what['points'])
        cm = [[round((p[k] + move[k]) * 100) for k in range(3)] for p in points]
        flat = [*cm[0]]
        for p, q in zip(cm, cm[1:]):
            flat += [q[k] - p[k] for k in range(3)]
        row = {'p': flat, 'v': round(what['speed'], 1), 'n': sorted(number[t] for t in joins[key] if t in number)}
        if key in turn:
            row['j'] = 1
            if turn[key]:
                row['t'] = turn[key]
            c = control[key]
            if c:
                row['c'] = [c[1], c[2]] if c[0] == 'light' else 1
            if crossings[key]:
                row['x'] = crossings[key]
        else:
            rid, k, lane = key
            # The lanes beside it in its own direction: to its left, then to its right (lane numbers grow outwards)
            left, right = ((rid, k, lane - 1), (rid, k, lane + 1)) if lane > 0 else ((rid, k, lane + 1), (rid, k, lane - 1))
            if left in number and left[2] != 0:
                row['l'] = number[left]
            if right in number:
                row['r'] = number[right]
            row['w'] = roads[rid].room(k, lane, lanes[key]['reverse'])
            against = (rid, k, -1 if lane > 0 else 1)
            if abs(lane) == 1 and against in number:
                row['o'] = number[against]
        out_lanes.append(row)
    # Junctions by number, each way's own
    names = {name: i for i, name in enumerate(sorted(ways, key=int))}
    for key, row in zip(kept, out_lanes):
        if 'j' in row:
            row['j'] = names[lanes[key]['junction']]
    out = {'version': 1, 'lanes': out_lanes, 'parking': rows}
    path = os.path.join(args.track, 'traffic.json')
    with open(path, 'w') as f:
        json.dump(out, f, separators=(',', ':'))

    total = lambda keys: sum(length_of(lanes[q]['points']) for q in keys) / 1000
    streets = [q for q in kept if q not in turn]
    through = [q for q in kept if q in turn]
    print(f'{path}: {len(streets)} lanes ({total(streets):.1f} km), {len(through)} ways through {len(names)} junctions ({total(through):.1f} km) of {len(lanes)} lanes ({total(lanes):.1f} km) inside; {os.path.getsize(path) / 1024:.0f} KB')
    kinds = defaultdict(int)
    for q in through:
        c = control[q]
        kinds[c[0] if c else 'none'] += 1
    print('what they wait for:', dict(kinds), '; turns:', {n: sum(1 for q in through if turn[q] == t) for n, t in (('left', -1), ('straight', 0), ('right', 1))})
    wrong = [q for q in through if control[q] and control[q][0] == 'light' and abs((math.degrees(heading(lanes[q]['points'][0], lanes[q]['points'][1])) - control[q][3] + 180) % 360 - 180) > 45]
    print(f'{len(wrong)} ways whose light looks elsewhere')
    jumps = [(math.dist(lanes[a]['points'][-1], lanes[b]['points'][0]), a, b) for a in kept for b in joins[a] if b in number]
    print(f'largest gap between two joined lanes: {max(jumps)[0]:.3f} m')
    print(f'{spaces} parking spaces; left out: {dict(left_out)}')


if __name__ == '__main__':
    main()
