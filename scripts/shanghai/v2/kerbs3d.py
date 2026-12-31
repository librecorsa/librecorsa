"""Kerb shapes for build3d.py, laid along the road's own edge (kerbs must follow the road neatly; one
width; nothing off the edge; the T14 tip wrapped cleanly).

Each kerb is a stretch of a road polygon's boundary (the GP for v2/kerbs.json; any road for v2/kerbs_extra.json),
offset outward with proper curve offsetting (shapely offset_curve, round joins: a bend tighter than the kerb is wide
closes up instead of folding), at one offset and one width per kerb:
  - offset: on the edge, always (the T6 apex kerb set inside the line floated on the asphalt);
  - no kerb where another road is less than 1 m behind it (a V between two roads, a junction mouth): it stops there
    with a 1.5 m wedge (kerbs at the run to T5 and the other layouts' tips "not human");
  - kind: "apex" on the inside of a bend tighter than R 400 (the raised kerb), else "exit" (the flat slab);
  - width: the read median (0.9-1.6 m); the apex kerbs that really bulge (T6, T10, T16) keep their smoothed profile;
  - ends: a measured taper is kept; an end still square in the read narrows over 3 m to a 20 % tip (onboard 2024);
  - kerbs on the same side less than 6 m apart are one kerb.
Returns [(id, inner (n, 2), outer (n, 2), arc (n,) metres along the kerb's middle, kind "apex" | "exit", block length m)] in the working frame."""

import numpy as np
from shapely.geometry import LineString, Point
from shapely.ops import substring, linemerge
from scipy.ndimage import gaussian_filter1d

BULGE = ("K08", "K18", "K32")
BLOCK = 2.5  # stripe length (m) where the imagery gives none: onboard 2024 + sharp satellite reads (2.5-2.95 m)


def _ring_stretch(poly, P0, P1):
    """the boundary of `poly` from near P0 to near P1 (the shorter way round), as a LineString P0 -> P1"""
    rings = []
    for p in getattr(poly, "geoms", [poly]):
        rings += [LineString(p.exterior.coords)] + [LineString(r.coords) for r in p.interiors]
    ring = min(rings, key=lambda r: r.distance(Point(P0)) + r.distance(Point(P1)))
    L = ring.length
    d0, d1 = ring.project(Point(P0)), ring.project(Point(P1))
    fwd, back = (d1 - d0) % L, (d0 - d1) % L

    def sub(a, n):  # n metres from a, across the ring's seam
        if a + n <= L:
            return substring(ring, a, a + n)
        p1, p2 = substring(ring, a, L), substring(ring, 0, a + n - L)
        return LineString(list(p1.coords) + list(p2.coords)[1:])

    return sub(d0, fwd) if fwd <= back else LineString(list(sub(d1, back).coords)[::-1])


def _longest(g):
    if g.geom_type == "LineString":
        return g
    m = linemerge(g) if g.geom_type == "MultiLineString" else g
    return m if m.geom_type == "LineString" else max(m.geoms, key=lambda x: x.length)


def _resample(line, n):
    return np.array([line.interpolate(t, normalized=True).coords[0] for t in np.linspace(0, 1, n)])


def merge_runs(runs, gap=6.0):
    out = []
    for r in sorted([r for r in runs if r.get("found", True) and "st" in r], key=lambda r: (r["side"], r["st"][0])):
        # join_next (kerbs.json): one kerb in reality across a longer gap (K20 + K21 before T11): the
        # offsets are interpolated across it below (the strip is built at the 1 m stations)
        if (
            out
            and out[-1]["side"] == r["side"]
            and not r.get("no_join")
            and (r["st"][0] <= out[-1]["st"][-1] + gap or out[-1].get("join_next"))
        ):
            m = out[-1]
            a, b = m["st"][-1], r["st"][0]
            if b - a > 1.5:
                fill = np.arange(a + 1.0, b - 0.5, 1.0)
                f = (fill - a) / (b - a)
                m["st"] = list(m["st"]) + list(fill)
                m["tin"] = list(m["tin"]) + list(m["tin"][-1] + (r["tin"][0] - m["tin"][-1]) * f)
                m["tout"] = list(m["tout"]) + list(m["tout"][-1] + (r["tout"][0] - m["tout"][-1]) * f)
            m["join_next"] = r.get("join_next", False)
            m = out[-1]
            keep = np.array(r["st"]) > m["st"][-1]
            m["st"] = list(m["st"]) + list(np.array(r["st"])[keep])
            m["tin"] = list(m["tin"]) + list(np.array(r["tin"])[keep])
            m["tout"] = list(m["tout"]) + list(np.array(r["tout"])[keep])
            m["id"] = m["id"] + "+" + r["id"]
        else:
            out.append(dict(r))
    return out


def build(gp_centre, gp_poly, runs, extra=None, roads=None, centres=None):
    C = np.asarray(gp_centre)
    S = __import__("glab").arc(C)
    t = np.gradient(C, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    nL = np.stack([-t[:, 1], t[:, 0]], 1)

    def edge_pt(s, side):
        c = np.array([np.interp(s, S, C[:, 0]), np.interp(s, S, C[:, 1])])
        n = np.array([np.interp(s, S, nL[:, 0]), np.interp(s, S, nL[:, 1])]) * (
            1 if side == "L" else -1
        )  # between the stations too: a kerb starts where it was measured
        X = LineString([c, c + n * 30]).intersection(gp_poly.boundary)
        pts = [np.array(g.coords[0]) for g in getattr(X, "geoms", [X]) if not g.is_empty and g.geom_type == "Point"]
        return min(pts, key=lambda q: np.linalg.norm(q - c)) if pts else c + n * 7

    jobs = []
    for r in merge_runs(runs):
        st = np.array(r["st"])
        tin_r, tout_r = np.array(r["tin"]), np.array(r["tout"])
        jobs.append(
            (
                r["id"],
                gp_poly,
                edge_pt(st[0], r["side"]),
                edge_pt(st[-1], r["side"]),
                st,
                tin_r,
                tout_r,
                "GP",
                r["side"],
                float(r.get("block", BLOCK)),
                r,
            )
        )
    for r in extra or []:  # kerbs on the layout roads (v2/kerbs_extra.json)
        Cc = np.asarray(centres[r["road"]])
        Sc = __import__("glab").arc(Cc)
        tc = np.gradient(Cc, axis=0)
        tc /= np.linalg.norm(tc, axis=1, keepdims=True)
        nc = np.stack([-tc[:, 1], tc[:, 0]], 1) * (1 if r["side"] == "L" else -1)

        def ept(a):
            i = int(np.argmin(np.abs(Sc - a)))
            X = LineString([Cc[i], Cc[i] + nc[i] * 30]).intersection(roads[r["road"]].boundary)
            pts = [np.array(g.coords[0]) for g in getattr(X, "geoms", [X]) if not g.is_empty and g.geom_type == "Point"]
            return min(pts, key=lambda q: np.linalg.norm(q - Cc[i])) if pts else Cc[i]

        w = float(r.get("width", 1.1))
        st = np.linspace(r["a"], r["b"], 40)
        jobs.append(
            (
                r["id"],
                roads[r["road"]],
                ept(r["a"]),
                ept(r["b"]),
                st,
                np.zeros(40),
                np.full(40, w),
                r["road"],
                r["side"],
                float(r.get("block", BLOCK)),
                r,
            )
        )
    out = []
    for kid, poly, P0, P1, st, tin_r, tout_r, host, side, blk, run in jobs:
        edge = _ring_stretch(poly, P0, P1)
        if edge.length < 2:
            continue
        c = np.array(edge.interpolate(0.5, normalized=True).coords[0])
        a_ = np.array(edge.interpolate(0.5 - 0.5 / edge.length, normalized=True).coords[0])
        d = c - a_
        d /= np.linalg.norm(d) + 1e-12
        left = np.array([-d[1], d[0]])
        sgn = -1.0 if poly.contains(Point(*(c + left * 0.3))) else 1.0  # offset_curve: + = left; we go outward
        off = 0.0  # every kerb hugs the edge
        wraw = tout_r - tin_r
        wmed = float(np.clip(np.median(wraw), 0.9, 1.6))
        wprof = gaussian_filter1d(wraw, 40, mode="nearest") if any(b in kid for b in BULGE) and len(wraw) > 3 else np.full(len(st), wmed)
        if run.get("wp"):
            wprof = np.interp(st, *np.array(run["wp"], float).T)
            wmed = float(np.median(wprof))  # a width read by eye along the kerb
        wmax = float(wprof.max())
        inner = edge if abs(off) < 1e-3 else _longest(edge.offset_curve(sgn * off, quad_segs=16, join_style="round"))
        outer = _longest(edge.offset_curve(sgn * (off + wmax), quad_segs=16, join_style="round"))
        n = max(3, int(round(edge.length / run.get("step", 1.0))) + 1)  # ("step": finer where the kerb's width jumps, K35)
        I = _resample(inner, n)
        # a kerb round a tight tip (T14, T10, the ends at T2 and T15) at 1 m steps is a polygon that cuts across the white line's
        # curve: four times as many stations there (ph_026)
        _d = np.diff(I, axis=0)
        _turn = np.abs(np.diff(np.unwrap(np.arctan2(_d[:, 1], _d[:, 0]))))
        tight = len(_turn) > 2 and np.degrees(_turn.max()) > 8.0
        if tight:
            n = 4 * (n - 1) + 1
            I = _resample(inner, n)
        # stripes square to the kerb: each outer point is straight out from its inner point along the
        # inner edge's normal, snapped onto the outer offset curve; parameters kept in order where the normals converge
        tI = np.gradient(I, axis=0)
        tI /= np.linalg.norm(tI, axis=1, keepdims=True) + 1e-12
        if tight:
            tI = gaussian_filter1d(tI, 2.0, axis=0, mode="nearest")
            tI /= np.linalg.norm(tI, axis=1, keepdims=True) + 1e-12
        nI = np.stack([-tI[:, 1], tI[:, 0]], 1)
        mid_I = I[len(I) // 2]
        probe = mid_I + nI[len(I) // 2] * wmax
        if np.linalg.norm(probe - np.array(outer.interpolate(outer.project(Point(*probe))).coords[0])) > 0.5 * wmax:
            nI = -nI
        pr = np.array([outer.project(Point(*(q + nn * wmax))) for q, nn in zip(I, nI)])
        if pr[-1] < pr[0]:
            pr = outer.length - pr
            outer = LineString(list(outer.coords)[::-1])
        pr = np.maximum.accumulate(pr)
        if tight:
            e_ = pr[[0, -1]].copy()
            pr = gaussian_filter1d(pr, 3.0, mode="nearest")
            pr[[0, -1]] = e_
            pr = np.maximum.accumulate(pr)  # even blocks where the normals meet
        O = np.array([outer.interpolate(v).coords[0] for v in pr])
        u = np.linspace(0, 1, n)
        s_u = st[0] + u * (st[-1] - st[0])
        wf = np.interp(s_u, st, wprof) / wmax
        # ends: keep a measured taper, else a 3 m wedge to 20 %
        dist0, dist1 = u * edge.length, (1 - u) * edge.length
        wread = np.interp(s_u, st, wraw)
        for dd, end in ((dist0, 0), (dist1, -1)):
            if ("start", "end")[end] in run.get("blunt", ()):
                continue  # a kerb that stops square on the footage
            near = dd < 1.5
            if wread[near].mean() >= 0.8 * np.median(wraw):
                wf = wf * np.clip(0.2 + 0.8 * dd / 3.0, 0.2, 1.0)
            else:
                wf = wf * np.clip(np.interp(s_u, st, wraw) / max(wmed, 1e-3), 0.2, 1.0) ** (dd < 6)
        O = I + (O - I) * wf[:, None]
        if tight:
            e_ = O[[0, -1]].copy()
            O = gaussian_filter1d(O, 4.0, axis=0, mode="nearest")
            O[[0, -1]] = e_  # the back edge folds to a point where the tip is tighter than the kerb is wide
        if run.get("off"):  # a kerb set back from the white line (K20, pf_063)
            o_ = np.interp(s_u, *np.array(run["off"], float).T)[:, None] * (nI / np.linalg.norm(nI, axis=1, keepdims=True))
            I, O = I + o_, O + o_
        kind = "exit" if kid in ("K17",) else _kind(host, side, (I + O) / 2, centres, C)  # K17: the flat slab on the race footage (pf_037)
        # no kerb where another road leaves no room behind it (a V between two roads, a junction mouth)
        # (the T16 inside kerb was cut by the pit entry link, which LIES ON the GP there) only the part
        # of another road OUTSIDE this kerb's own road counts: a road lying on it is no mouth
        others = []
        for k, g in (roads or {}).items():
            if k in (host,) or k in run.get("ignore_roads", ()) or g.distance(LineString(O)) >= 3.0:
                continue
            g_out = g.difference(poly.buffer(0.1)).buffer(-0.05).buffer(0.05)
            if not g_out.is_empty and g_out.distance(LineString(O)) < 3.0:
                others.append(g_out)
        if others:
            from shapely.ops import unary_union

            near = unary_union(others)
            _nr = float(run.get("near", 1.0))
            free = np.array(
                [near.distance(Point(*o)) >= _nr and near.distance(Point(*i_)) >= min(0.3, _nr) for i_, o in zip(I, O)]
            )  # ("near": a kerb that runs right up to a road mouth on the footage)
        else:
            free = np.ones(len(I), bool)
        for a_, b_ in _runs(free):
            if b_ - a_ < 4:
                continue
            Ii, Oo = I[a_ : b_ + 1].copy(), O[a_ : b_ + 1].copy()
            seg = np.r_[0, np.cumsum(np.linalg.norm(np.diff((Ii + Oo) / 2, axis=0), axis=1))]
            tap = np.ones(len(Ii))
            if a_ > 0:
                tap *= np.clip(0.2 + 0.8 * seg / 1.5, 0.2, 1)  # cut here: a short wedge
            if b_ < len(I) - 1:
                tap *= np.clip(0.2 + 0.8 * (seg[-1] - seg) / 1.5, 0.2, 1)
            Oo = Ii + (Oo - Ii) * tap[:, None]
            mid = (Ii + Oo) / 2
            arc = np.r_[0, np.cumsum(np.linalg.norm(np.diff(mid, axis=0), axis=1))]
            out.append((kid if (a_ == 0 and b_ == len(I) - 1) else f"{kid}.{a_}", Ii, Oo, arc, kind, blk))
    return out


def phase(run, blk, length):
    """(block length, offset into the red + white pair) so that a kerb starts / ends on a whole block of the colour the
    footage shows: run["start_col"] / run["end_col"] = "red" | "white" """
    a, b = run.get("start_col"), run.get("end_col")
    p0 = {"red": 0.0, "white": 1.0}.get(a, None)
    if a and b:
        n = max(1, round(length / blk))
        want = 1 if a == b else 0  # same colour at both ends: an odd number of blocks
        if n % 2 != want:
            n += 1 if length / blk > n else -1
        blk = length / max(n, 1)
        return blk, p0 * blk
    if b:
        end = 1.0 if b == "red" else 2.0
        return blk, (end * blk - length) % (2 * blk)
    return blk, (p0 or 0.0) * blk


def _runs(m):
    out, i = [], 0
    while i < len(m):
        if not m[i]:
            i += 1
            continue
        j = i
        while j + 1 < len(m) and m[j + 1]:
            j += 1
        out.append((i, j))
        i = j + 1
    return out


def _kind(host, side, mid, centres, gpC):
    """apex (inside of a bend tighter than R 400: the raised, ribbed kerb) or exit (outside / straights: the flat slab)"""
    C = np.asarray(gpC if host == "GP" or not centres else centres[host])
    m = mid[len(mid) // 2]
    i = int(np.argmin(np.linalg.norm(C - m, axis=1)))
    a, b = max(i - 8, 0), min(i + 8, len(C) - 1)
    if b - a < 4:
        return "exit"
    d1, d2 = C[i] - C[a], C[b] - C[i]
    turn = np.arctan2(d1[0] * d2[1] - d1[1] * d2[0], d1 @ d2)
    k = turn / max(np.linalg.norm(C[b] - C[a]) / 2, 1e-3)  # + = left
    return "apex" if (k > 1 / 400 and side == "L") or (k < -1 / 400 and side == "R") else "exit"
