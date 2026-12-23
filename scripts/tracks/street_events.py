"""
The speed traps and street sprints of a free-roam map (src/lib/street-events/data.ts), laid along the streets that
streets_from_xodr.py wrote. Run it again whenever the map's track_data.json is made anew: it replaces `streetEvents`.

    python3 scripts/tracks/street_events.py public/tracks/<id>

An event is given by points on the streets it uses, in the city's own axes (glTF: x east, z south, before the track's
`metadata.modelOffset`), so the same list fits any cut of the city. A sprint's route is the shortest way along the
streets through its points in their order, keeping to one-way streets; its points only say which way round. Writes
nothing, and says why, if an event does not fit the streets.
"""
import argparse
import heapq
import itertools
import json
import math
import os
import sys

# Each at a clear bit of kerb (no parking meter, lamp or tree where its signs stand), on a long run-up both ways
TRAPS = [
    ('midtown', 'Midtown', (2884.2, 1644.0)),
    ('market-street', 'Market Street', (3296.7, 2384.5)),
    ('north-avenue', 'North Avenue', (4025.8, 1020.7)),
    ('south-avenue', 'South Avenue', (3727.5, 2593.4)),
    ('high-street', 'High Street', (3388.7, 1296.6)),
    ('the-diagonal', 'The Diagonal', (3839.2, 1590.4)),
]

# From the first point to the last, by way of those between
SPRINTS = [
    # Five right-angle corners up the west side, one after the other
    ('west-stairs', 'West Stairs', [(2745.1, 2384.5), (2561.7, 2187.3), (2470.3, 2120.5), (2654.5, 1961.1)]),
    # The bends of the north-west street flat out, then two corners round the block
    ('the-esses', 'The Esses', [(2490.6, 1642.2), (2527.8, 1181.5), (2712.7, 1130.3)]),
    # The wide avenue into a narrow street, a long straight, and the curve down the hill
    ('uptown', 'Uptown', [(3188.3, 1050.1), (3496.8, 1166.4), (3695.1, 1297.0), (4023.0, 1472.5)]),
    # The long bend tightening on itself, a hairpin at its end
    ('the-crescent', 'The Crescent', [(3194.5, 1923.5), (3419.0, 1877.3), (3548.0, 1774.8), (3389.5, 2018.7)]),
    # Down to the south avenue and back up a narrow street
    ('eastside', 'Eastside', [(4160.8, 2016.2), (4039.6, 2482.3), (3858.1, 2293.9), (3846.1, 2157.2)]),
    # The short one: a diagonal, a hairpin where the streets make a point, one corner
    ('flatiron', 'Flatiron', [(2904.9, 2577.7), (2960.7, 2384.5), (2860.9, 2237.1)]),
]

# An event's point may be this far from the middle of a street (m)
NEAR_STREET_M = 4.0
# A line stays this far from a street's ends, so none is drawn in a junction (m)
CLEAR_OF_JUNCTION_M = 25.0
LENGTH_M = (400.0, 1500.0)
# The map ends a little inside the streets' bounds (city_walls.py): an event, and the road to pull up on after it, stays
# this far within them (m)
CLEAR_OF_EDGE_M = 40.0
# Where the way ahead bends less than this through a junction it is straight on, not a turn (degrees)
TURN_DEG = 25.0
# Points through a junction, and between two split times and the nearest junction (m)
JUNCTION_STEP_M = 2.5
SPLIT_CLEAR_M = 12.0


class Street:
    def __init__(self, i, raw):
        self.id = i
        self.a, self.b = raw['a'], raw['b']
        self.width = raw['widthM']
        self.lanes = raw['lanes']
        p = raw['points']
        self.pts = [tuple(p[k:k + 3]) for k in range(0, len(p), 3)]
        self.at = [0.0]
        for p, q in zip(self.pts, self.pts[1:]):
            self.at.append(self.at[-1] + math.hypot(q[0] - p[0], q[2] - p[2]))
        self.length = self.at[-1]

    def place(self, s):
        """The point `s` metres along, and the direction there"""
        i = 1
        while i < len(self.at) - 1 and self.at[i] < s:
            i += 1
        p, q = self.pts[i - 1], self.pts[i]
        length = self.at[i] - self.at[i - 1]
        t = (s - self.at[i - 1]) / length
        return tuple(a + t * (b - a) for a, b in zip(p, q)), ((q[0] - p[0]) / length, (q[2] - p[2]) / length)

    def between(self, s0, s1):
        """The line from s0 to s1, which may run against the street"""
        lo, hi = min(s0, s1), max(s0, s1)
        inner = [p for p, s in zip(self.pts, self.at) if lo + 0.5 < s < hi - 0.5]
        line = [self.place(lo)[0], *inner, self.place(hi)[0]]
        return line if s0 <= s1 else line[::-1]


def on_street(streets, x, z):
    """The street a point is on, how far along it, and how far from its middle"""
    best = (math.inf, None, 0.0)
    for street in streets:
        for i, (p, q) in enumerate(zip(street.pts, street.pts[1:])):
            dx, dz = q[0] - p[0], q[2] - p[2]
            t = min(max(((x - p[0]) * dx + (z - p[2]) * dz) / (dx * dx + dz * dz), 0), 1)
            d = math.hypot(x - p[0] - t * dx, z - p[2] - t * dz)
            if d < best[0]:
                best = (d, street, street.at[i] + t * (street.at[i + 1] - street.at[i]))
    return best


def legs(at_junction, stops):
    """
    The shortest way through the stops (street, s): [(street, from s, to s)...], never turning round in a street and
    never against a one-way one
    """
    def allowed(street, along):
        return street.lanes[0 if along else 1] > 0

    # For each direction through the stop reached so far, the length and the legs of the best way there
    ways = {along: (0.0, []) for along in (True, False) if allowed(stops[0][0], along)}
    # Between two ways of the same length, the one found first
    order = itertools.count()
    for (s_from, at_from), (s_to, at_to) in zip(stops, stops[1:]):
        found = {}
        heap = []
        for along, (cost, path) in ways.items():
            heapq.heappush(heap, (cost, next(order), s_from, along, at_from, path))
        done = set()
        while heap and len(found) < 2:
            cost, _, street, along, at, path = heapq.heappop(heap)
            if street is s_to and (at_to > at if along else at_to < at):
                if along not in found:
                    found[along] = (cost + abs(at_to - at), [*path, (street, at, at_to)])
                continue
            if (street.id, along) in done:
                continue
            done.add((street.id, along))
            end = street.length if along else 0.0
            here = cost + abs(end - at)
            for nxt in at_junction.get(street.b if along else street.a, []):
                if nxt is street:
                    continue
                for way in (True, False):
                    if (nxt.a if way else nxt.b) != (street.b if along else street.a) or not allowed(nxt, way):
                        continue
                    p, q = street.pts[-1 if along else 0], nxt.pts[0 if way else -1]
                    gap = math.hypot(q[0] - p[0], q[2] - p[2])
                    heapq.heappush(heap, (here + gap, next(order), nxt, way, 0.0 if way else nxt.length, [*path, (street, at, end)]))
        ways = found
    if not ways:
        return None
    _, path = min(ways.values(), key=lambda w: w[0])
    # One leg per street, where a stop in the middle of one had cut it in two
    out = []
    for street, s0, s1 in path:
        if out and out[-1][0] is street and out[-1][2] == s0:
            out[-1] = (street, out[-1][1], s1)
        else:
            out.append((street, s0, s1))
    return out


def through(p, d0, q, d1):
    """The line through a junction, from p running along d0 to q running along d1 (both ends left out)"""
    gap = math.hypot(q[0] - p[0], q[2] - p[2])
    k = gap * 0.4
    c0 = (p[0] + d0[0] * k, p[1], p[2] + d0[1] * k)
    c1 = (q[0] - d1[0] * k, q[1], q[2] - d1[1] * k)
    n = max(2, round(gap / JUNCTION_STEP_M))
    out = []
    for i in range(1, n):
        t = i / n
        w = ((1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3)
        out.append(tuple(sum(wi * v[axis] for wi, v in zip(w, (p, c0, c1, q))) for axis in range(3)))
    return out


def run_length(line):
    return sum(math.hypot(q[0] - p[0], q[2] - p[2]) for p, q in zip(line, line[1:]))


def gate(street, s, along):
    (x, y, z), (dx, dz) = street.place(s)
    sign = 1 if along else -1
    return {'x': round(x, 2), 'y': round(y, 2), 'z': round(z, 2), 'dirX': round(dx * sign, 4), 'dirZ': round(dz * sign, 4), 'widthM': street.width}


def sprint(at_junction, key, name, stops):
    path = legs(at_junction, stops)
    if not path:
        raise SystemExit(f'{key}: no way along the streets through its points')
    line, turns, clear = [], [], []
    before = None
    for street, s0, s1 in path:
        along = s1 > s0
        sign = 1 if along else -1
        d0, d1 = (tuple(sign * v for v in street.place(s)[1]) for s in (s0, s1))
        part = street.between(s0, s1)
        if before:
            at = run_length(line)
            bend = math.degrees(math.atan2(before[0] * d0[1] - before[1] * d0[0], before[0] * d0[0] + before[1] * d0[1]))
            # Clockwise seen from above (x east, z south) is to the right
            if abs(bend) >= TURN_DEG:
                turns.append([round(at, 1), round(bend)])
            line += through(line[-1], before, part[0], d0)
        start = run_length([*line, part[0]])
        line += part
        clear.append((start + SPLIT_CLEAR_M, run_length(line) - SPLIT_CLEAR_M))
        before = d1
    length = run_length(line)
    # The split times: at the quarters, moved out of a junction to the nearer street
    splits = []
    for k in (1, 2, 3):
        want = length * k / 4
        splits.append(round(min((min(max(want, lo), hi) for lo, hi in clear if hi > lo), key=lambda m: abs(m - want)), 1))
    if not LENGTH_M[0] <= length <= LENGTH_M[1]:
        raise SystemExit(f'{key}: {length:.0f} m long, not {LENGTH_M[0]:.0f}-{LENGTH_M[1]:.0f}')
    (first, s_start, to), (last, frm, s_finish) = path[0], path[-1]
    return {
        'id': key,
        'name': name,
        'lengthM': round(length, 1),
        'start': gate(first, s_start, to > s_start),
        'finish': gate(last, s_finish, s_finish > frm),
        'turns': turns,
        'splits': splits,
        'points': [round(v, 2) for p in line for v in p],
    }, [street.id for street, _, _ in path]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('track_dir')
    args = ap.parse_args()
    path = os.path.join(args.track_dir, 'track_data.json')
    with open(path) as f:
        data = json.load(f)
    if 'streets' not in data:
        raise SystemExit('The map has no streets yet: run streets_from_xodr.py first')
    streets = [Street(i, raw) for i, raw in enumerate(data['streets']['streets'])]
    at_junction = {}
    for street in streets:
        for j in {street.a, street.b} - {-1}:
            at_junction.setdefault(j, []).append(street)
    offset = data['metadata'].get('modelOffset', [0, 0, 0])

    def stop(key, point, line):
        x, z = point[0] + offset[0], point[1] + offset[2]
        d, street, s = on_street(streets, x, z)
        if d > NEAR_STREET_M:
            raise SystemExit(f'{key}: ({point[0]}, {point[1]}) is {d:.1f} m from the nearest street')
        if line and not CLEAR_OF_JUNCTION_M <= s <= street.length - CLEAR_OF_JUNCTION_M:
            raise SystemExit(f'{key}: its line is {min(s, street.length - s):.1f} m from the end of street {street.id}')
        return street, s

    x0, z0, x1, z1 = data['streets']['bounds']

    def inside(key, points):
        for x, z in points:
            room = min(x - x0, x1 - x, z - z0, z1 - z)
            if room < CLEAR_OF_EDGE_M:
                raise SystemExit(f'{key}: ({x:.0f}, {z:.0f}) is {room:.0f} m from the edge of the streets')

    sprints, used = [], {}
    for key, name, points in SPRINTS:
        stops = [stop(key, p, i in (0, len(points) - 1)) for i, p in enumerate(points)]
        made, ids = sprint(at_junction, key, name, stops)
        inside(key, zip(made['points'][::3], made['points'][2::3]))
        for i in ids:
            if i in used:
                raise SystemExit(f'{key} and {used[i]} both use street {i}')
            used[i] = key
        sprints.append(made)
        print(f'{name}: {made["lengthM"]:.0f} m, streets {ids}, turns {made["turns"]}, splits {made["splits"]}')
    traps = []
    for key, name, point in TRAPS:
        street, s = stop(key, point, True)
        if street.id in used:
            raise SystemExit(f'{key} and {used[street.id]} both use street {street.id}')
        used[street.id] = key
        traps.append({'id': key, 'name': name, **gate(street, s, True)})
        inside(key, [(traps[-1]['x'], traps[-1]['z'])])
        print(f'{name}: trap on street {street.id}, {street.width} m wide, {s:.0f} m along its {street.length:.0f}')

    data['streetEvents'] = {'version': 1, 'traps': traps, 'sprints': sprints}
    with open(path, 'w') as f:
        json.dump(data, f, separators=(',', ':'))
    print(f'{len(traps)} speed traps and {len(sprints)} sprints written to {path}')


if __name__ == '__main__':
    sys.exit(main())
