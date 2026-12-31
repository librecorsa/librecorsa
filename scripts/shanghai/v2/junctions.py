"""Designed junctions for the side-road network (used by roads2d.py).

Where roads meet, each junction is shaped case by case like a real road junction, not a blanket
fillet. Three steps, all on centre lines before any polygon is made:
  1. continuations: two roads whose ends meet nearly in line (one road in reality, split in two) are blended over a
     few metres (cubic Hermite, matching position and heading; the width tapers from one to the other) - no kink,
     no step;
  2. snapping: a road end that lands on another road is cut or extended along its own heading so it ends exactly
     on that road's centre line - no gap, no overshoot;
  3. corners: round each junction the arms are sorted by heading and every corner between two neighbouring arms
     gets its own radius from its angle and the roads' class (acute nose small, square corner the class radius,
     obtuse flare large), filleted only inside that corner's wedge. The fillet belongs to the minor road (its surface).
Per-junction overrides in roads.json "junction_design": [{"at": [x, y], "corner": {"ARM_A|ARM_B": r}, "note": ""}],
arm names = road id, +/- for a road passing through (+ = its forward direction); "max_r": r caps every corner there."""

import numpy as np
from shapely.geometry import Point, Polygon, LineString
from shapely.ops import unary_union

RANK = {"public": 0, "paddock": 1, "road2": 1, "service": 2, "t1t3_loop": 3, "perimeter": 4}
RCLASS = {"public": 8.0, "paddock": 6.0, "road2": 6.0, "service": 5.0, "t1t3_loop": 5.0, "perimeter": 4.0}


def is_side(k):
    return k.startswith("SR_") or k == "S_ROAD2"


def cls(rd):
    return "road2" if rd["id"] == "S_ROAD2" else rd.get("class", "service")


def arclen(C):
    return __import__("glab").arc(C)


def at_s(C, s):
    S = arclen(C)
    return np.c_[np.interp(s, S, C[:, 0]), np.interp(s, S, C[:, 1])][0]


def unit(v):
    return v / (np.linalg.norm(v) + 1e-12)


def head(C, s, ds=2.0):
    S = arclen(C)
    a, b = at_s(C, max(s - ds, 0)), at_s(C, min(s + ds, S[-1]))
    return unit(b - a)


def cut(C, W, s0, s1):
    """the part of the road between arclengths s0 and s1 (exact end points)"""
    S = arclen(C)
    m = (S > s0 + 1e-6) & (S < s1 - 1e-6)
    P = np.r_[[at_s(C, s0)], C[m], [at_s(C, s1)]]
    Wn = np.r_[np.interp(s0, S, W), W[m], np.interp(s1, S, W)]
    return P, Wn


def poly_from(C, W):
    t = np.gradient(C, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True) + 1e-12
    r = np.stack([t[:, 1], -t[:, 0]], 1)
    return Polygon(np.r_[C - r * (W / 2)[:, None], (C + r * (W / 2)[:, None])[::-1]]).buffer(0)


def hermite(p0, t0, p1, t1, n):
    L = np.linalg.norm(p1 - p0)
    u = np.linspace(0, 1, n)[:, None]
    return (2 * u**3 - 3 * u**2 + 1) * p0 + (u**3 - 2 * u**2 + u) * t0 * L + (-2 * u**3 + 3 * u**2) * p1 + (u**3 - u**2) * t1 * L


def ends(geo, k):
    C = geo[k][0]
    return [
        ("start", C[0], unit(C[0] - at_s(C, min(3.0, arclen(C)[-1] / 2)))),
        ("end", C[-1], unit(C[-1] - at_s(C, max(arclen(C)[-1] - 3.0, arclen(C)[-1] / 2)))),
    ]


def design(R, geo, log=print):
    """R: roads.json; geo: {id: (C, W, poly)} (modified in place). Returns (fillets, junctions, handled_end_keys)."""
    RD = {r["id"]: r for r in R["roads"]}
    side = [k for k in geo if is_side(k) and not RD[k].get("closed") and not RD[k].get("outline")]
    sq = lambda k, e: bool(RD[k].get("no_auto_junction") and RD[k]["no_auto_junction"][0 if e == "start" else 1])
    # 1. continuations ------------------------------------------------------------------------------------------
    done = set()
    cand = []
    for i, a in enumerate(side):
        for b in side[i + 1 :]:
            for ea, pa, da in ends(geo, a):
                for eb, pb, db in ends(geo, b):
                    if np.linalg.norm(pa - pb) > 3.5 or sq(a, ea) or sq(b, eb):
                        continue
                    dev = np.degrees(np.arccos(np.clip(-da @ db, -1, 1)))  # 0 = perfectly in line
                    m = (pa + pb) / 2
                    third = any(o not in (a, b) and geo[o][2].distance(Point(m)) < 2.0 for o in geo if o != "GP")
                    if dev <= 30 or (not third and dev <= 100):
                        cand.append((dev, a, ea, b, eb, third))
    for dev, a, ea, b, eb, third in sorted(cand):
        if (a, ea) in done or (b, eb) in done:
            continue
        CA, WA, _ = geo[a]
        CB, WB, _ = geo[b]
        if ea == "start":
            CA, WA = CA[::-1], WA[::-1]  # orient: A ends at the point, B starts there
        if eb == "end":
            CB, WB = CB[::-1], WB[::-1]
        LA, LB = arclen(CA)[-1], arclen(CB)[-1]
        gap = np.linalg.norm(CA[-1] - CB[0])
        if dev < 0.5 and gap < 0.05 and abs(WA[-1] - WB[0]) < 0.05:
            done |= {(a, ea), (b, eb)}
            continue
        if dev <= 30:
            bl = min(8.0, 0.3 * LA, 0.3 * LB)  # in line: a short blend
        else:  # a bend: radius about twice the class corner radius
            Rb = 2 * max(RCLASS.get(cls(RD[a]), 5), RCLASS.get(cls(RD[b]), 5))
            bl = min(Rb * np.tan(np.radians(dev) / 2) * 1.3 + 2, 0.4 * LA, 0.4 * LB)
        p0, t0 = at_s(CA, LA - bl), head(CA, LA - bl)
        p1, t1 = at_s(CB, bl), head(CB, bl)
        n = int(np.linalg.norm(p1 - p0) * 1.5 / 0.5) + 4
        H = hermite(p0, t0, p1, t1, n)
        A2, WA2 = cut(CA, WA, 0, LA - bl)
        B2, WB2 = cut(CB, WB, bl, LB)
        ext = at_s(CB, min(bl + 0.3, LB))  # A runs 0.3 m into B: no crack
        CA = np.r_[A2, H[1:], [ext]]
        WA = np.r_[WA2, np.linspace(WA2[-1], WB2[0], n)[1:], WB2[0]]
        CB, WB = B2, WB2
        if ea == "start":
            CA, WA = CA[::-1], WA[::-1]
        if eb == "end":
            CB, WB = CB[::-1], WB[::-1]
        geo[a] = (CA, WA, poly_from(CA, WA))
        geo[b] = (CB, WB, poly_from(CB, WB))
        done |= {(a, ea), (b, eb)}
        log(
            f"  {'continuation' if dev <= 30 else 'bend'} {a}.{ea} -> {b}.{eb}: {dev:.1f} deg, gap {gap:.1f} m, width {WA2[-1]:.1f} -> {WB2[0]:.1f}, blended over {2 * bl:.0f} m"
        )
    # 2. snapping -----------------------------------------------------------------------------------------------
    hits = []  # (point, road, end) after snapping
    for k in side:
        for e, p, d in ends(geo, k):
            if (k, e) in done or sq(k, e):
                continue
            hosts = [h for h in side if h != k and geo[h][2].distance(Point(p)) < 6.0]  # plan ends that stop a few metres short
            if not hosts:
                continue
            best = None
            for h in hosts:
                Lh = LineString(geo[h][0])
                X = LineString([p - d * 12, p + d * 12]).intersection(Lh)
                pts = [np.array(g.coords[0]) for g in getattr(X, "geoms", [X]) if not g.is_empty and g.geom_type == "Point"]
                if not pts:
                    continue
                q = min(pts, key=lambda q: np.linalg.norm(q - p))
                sh = Lh.project(Point(q))
                if sh < 2.0 or sh > Lh.length - 2.0:
                    continue  # the host also ends here: a multi-end junction, leave it
                t = float((q - p) @ d)
                if best is None or abs(t) < abs(best[2]):
                    best = (h, q, t)
            if best is None:
                continue
            h, q, t = best
            C, W, _ = geo[k]
            if e == "start":
                C, W = C[::-1], W[::-1]
            L = arclen(C)[-1]
            if t >= 0:
                C = np.r_[C, [q]]
                W = np.r_[W, W[-1]]
            else:
                C, W = cut(C, W, 0, L + t)
                C[-1] = q
            if e == "start":
                C, W = C[::-1], W[::-1]
            th = head(geo[h][0], LineString(geo[h][0]).project(Point(q)))
            nh = np.array([-th[1], th[0]])
            nh = nh * np.sign(nh @ d)
            beyond = (
                Polygon([q + th * 60, q + th * 60 + nh * 60, q - th * 60 + nh * 60, q - th * 60])
                .intersection(Point(q).buffer(W.max() * 2 + 2))
                .difference(geo[h][2])
            )
            geo[k] = (C, W, poly_from(C, W).difference(beyond).buffer(0))
            hits.append((q, k, e, h))  # the end's corners never poke out past the host
            if abs(t) > 0.05:
                log(f"  snap {k}.{e} onto {h}: {'extended' if t > 0 else 'cut back'} {abs(t):.1f} m")
    # 3. corners ------------------------------------------------------------------------------------------------
    snapped = {(k, e) for q, k, e, h in hits}
    pts = [(q, k, e) for q, k, e, h in hits]
    for k in side:  # ends that meet other ends (no road passes through)
        for e, p, d in ends(geo, k):
            if (k, e) in done or (k, e) in snapped or sq(k, e):
                continue
            if any(o != k and geo[o][2].distance(Point(p)) < 1.0 for o in side):
                pts.append((p, k, e))
    J = []
    for q, k, e in pts:
        for j in J:
            if np.linalg.norm(j["p"] - q) < 2.0:
                j["ends"].append((k, e))
                break
        else:
            J.append({"p": np.array(q, float), "ends": [(k, e)]})
    over = R.get("junction_design", [])
    fillets = []
    out = []
    for j in J:
        P = j["p"]
        arms = []
        for k, e in j["ends"]:
            C = geo[k][0]
            L = arclen(C)[-1]
            s = 0.0 if e == "start" else L
            s2 = min(6.0, L / 2) if e == "start" else max(L - 6.0, L / 2)
            line = cut(C, geo[k][1], 0, min(40.0, L))[0] if e == "start" else cut(C, geo[k][1], max(L - 40.0, 0), L)[0][::-1]
            arms.append((k, unit(at_s(C, s2) - P), float(np.interp(s, arclen(C), geo[k][1])), line))
        names = {a[0] for a in arms}
        for h in side:  # roads passing through the junction point
            if h in names or geo[h][2].distance(Point(P)) > 0.5:
                continue
            C = geo[h][0]
            Lh = LineString(C)
            sh = Lh.project(Point(P))
            if Lh.distance(Point(P)) > 1.0 or sh < 2.0 or sh > Lh.length - 2.0:
                continue
            w = float(np.interp(sh, arclen(C), geo[h][1]))
            arms += [
                (h + "+", unit(at_s(C, min(sh + 6, Lh.length)) - P), w, cut(C, geo[h][1], sh, min(sh + 40, Lh.length))[0]),
                (h + "-", unit(at_s(C, max(sh - 6, 0)) - P), w, cut(C, geo[h][1], max(sh - 40, 0), sh)[0][::-1]),
            ]
        if len(arms) < 2:
            continue
        arms.sort(key=lambda a: np.arctan2(a[1][1], a[1][0]))
        ov = next((o for o in over if np.linalg.norm(np.array(o["at"]) - P) < 4.0), {})
        rid = lambda nm: nm.rstrip("+-")
        corners = []
        for i in range(len(arms)):
            A, B = arms[i], arms[(i + 1) % len(arms)]
            a0 = np.arctan2(A[1][1], A[1][0])
            phi = (np.arctan2(B[1][1], B[1][0]) - a0) % (2 * np.pi)
            deg = np.degrees(phi)
            ra, rb = RD[rid(A[0])], RD[rid(B[0])]
            minor = max((ra, rb), key=lambda r: RANK.get(cls(r), 2))
            Rc = min(RCLASS.get(cls(ra), 5), RCLASS.get(cls(rb), 5))
            if deg >= 165 or len(arms) == 2 and deg > 180 or rid(A[0]) == rid(B[0]):
                r = 0.0  # never fill a through road's own bend
            elif deg <= 75:
                r = 2.5
            elif deg <= 110:
                r = Rc
            elif deg <= 140:
                r = min(2 * Rc, 12.0)
            else:
                r = Rc  # nearly in line: a gentle flare only
            key = f"{A[0]}|{B[0]}"
            r = float(ov.get("corner", {}).get(key, min(r, ov.get("max_r", r))))
            corners.append((key, round(deg), r))
            if r <= 0:
                continue
            a_, b_ = A[2] / 2, B[2] / 2
            dv = np.sqrt(a_**2 + b_**2 + 2 * a_ * b_ * np.cos(phi)) / max(np.sin(phi), 0.2)  # P to where the two edges cross
            Rd = min(dv + r / np.tan(phi / 2) + r + 2.0, 45.0)
            bis = np.array(
                [np.cos(a0 + phi / 2), np.sin(a0 + phi / 2)]
            )  # the corner between the two arms' actual centre lines (they may curve)
            wedge = Polygon(
                [tuple(P)] + [tuple(q) for q in A[3]] + [tuple((A[3][-1] + B[3][-1]) / 2 + bis * Rd)] + [tuple(q) for q in B[3][::-1]]
            ).buffer(0)
            local = unary_union([geo[rid(A[0])][2], geo[rid(B[0])][2]]).intersection(Point(P).buffer(Rd + 3 * r + 2))
            f = (
                local.buffer(r, quad_segs=16)
                .buffer(-r, quad_segs=16)
                .intersection(wedge)
                .intersection(Point(P).buffer(dv + 2.0 * r / np.tan(phi / 2) + 3.0))
                .difference(local)
                .buffer(0)
            )
            if f.area > 0.01:
                fillets.append({"owner": minor["id"], "poly": f, "at": P.tolist()})
        out.append({"at": P.round(2).tolist(), "corners": corners, "note": ov.get("note", "")})
    handled = {(k, e) for k, e in done} | {(k, e) for j in J for k, e in j["ends"]}
    snaps = [[k, e, h] for q, k, e, h in hits]
    return fillets, out, handled, snaps


def surfaces(N, RD, wk):
    """Disjoint surface layers (working frame) from roads2d.json N: race road, pit, run-off (connectors, aprons and
    fillets at race roads), side concrete, side asphalt. Every road keeps its own polygon (higher class first: a public
    road keeps its asphalt across a junction), each designed fillet takes its minor road's surface, a road whose
    surface changes along it ([[t, surface], ...]) is split there. wk = shapely.wkt."""
    import shapely

    P = {k: wk.loads(v["poly"]) for k, v in N["roads"].items()}
    net = wk.loads(N["network"]).buffer(0)
    U = lambda g: unary_union(g).buffer(0) if g else Polygon()
    road = P["GP"]
    pit = (U([P[k] for k in ("PIT", "APRON_PIT_WORKING", "APRON_PIT_EXIT") if k in P]) & net).difference(road).buffer(0)
    conn = [k for k in P if k.startswith(("C_", "APRON_")) and k not in ("APRON_PIT_WORKING", "APRON_PIT_EXIT")]
    taken = U([road, pit])
    runoff = U([P[k] for k in conn]).difference(taken).buffer(0)
    taken = U([taken, runoff])
    lay = {"concrete": [], "asphalt": []}

    def surf_pieces(k):
        sf = RD[k].get("surface", "concrete")
        if isinstance(sf, str):
            return [(sf if sf == "concrete" else "asphalt", P[k])]
        C = np.array(N["roads"][k]["centre"])
        W = np.array(N["roads"][k]["width"])
        L = arclen(C)[-1]
        out = []
        for i, (t0, s_) in enumerate(sf):
            t1 = sf[i + 1][0] if i + 1 < len(sf) else 1.0
            c, w = cut(C, W, t0 * L, t1 * L)
            out.append((s_ if s_ == "concrete" else "asphalt", poly_from(c, w).buffer(0.02 if i + 1 < len(sf) else 0).intersection(P[k])))
        return out

    side = sorted([k for k in P if is_side(k)], key=lambda k: RANK.get(cls(RD[k]), 2))
    hosts = {}
    for k, e, h in N.get("snaps", []):
        hosts.setdefault(k, []).append(h)
    for k in side:  # the road a side road ends on keeps its surface across the junction
        for s_, g in surf_pieces(k):
            g = g.intersection(net).difference(taken).difference(U([P[h] for h in hosts.get(k, []) if h in P])).buffer(0)
            lay[s_].append(g)
            taken = U([taken, g])
    for f in sorted(N.get("fillets", []), key=lambda f: -RANK.get(cls(RD[f["owner"]]), 2)):
        g = wk.loads(f["poly"]).intersection(net).difference(taken).buffer(0)
        if g.is_empty:
            continue
        sf = RD[f["owner"]].get("surface", "concrete")
        if not isinstance(sf, str):  # a road whose surface changes: the piece nearest the fillet
            pcs = surf_pieces(f["owner"])
            sf = min(pcs, key=lambda x: x[1].distance(g))[0]
        lay["concrete" if sf == "concrete" else "asphalt"].append(g)
        taken = U([taken, g])
    cb = (U([P[k] for k in conn]).buffer(2.0) & net).difference(taken).buffer(0)
    runoff = U([runoff, cb])
    taken = U([taken, cb])
    rest = net.difference(taken).buffer(0)  # fillets of the older junction rule: the side road they touch, else run-off
    for g in shapely.get_parts(rest):
        if g.area < 1e-4:
            continue
        near = [k for k in side if P[k].distance(g) < 0.05]
        race = any(P[k].distance(g) < 0.05 for k in P if not is_side(k))
        if near and not race:
            k = max(near, key=lambda k: RANK.get(cls(RD[k]), 2))
            pcs = surf_pieces(k)
            s_ = min(pcs, key=lambda x: x[1].distance(g))[0]
            lay[s_].append(g)
        else:
            runoff = U([runoff, g])

    def fill(g, amin=0.5):  # numerical slivers left between pieces: no real hole is that small
        return U(
            [
                Polygon(p.exterior, [r for r in p.interiors if Polygon(r).area >= amin])
                for p in shapely.get_parts(g)
                if p.geom_type == "Polygon"
            ]
        )

    side_c = fill(U(lay["concrete"]))
    side_a = fill(U(lay["asphalt"])).difference(side_c).buffer(0)
    runoff = fill(runoff).difference(U([side_c, side_a])).buffer(0)
    return {"road": road, "pit": pit, "runoff": runoff, "side_c": side_c, "side_a": side_a}
