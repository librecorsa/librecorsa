"""An alternate layout (v2/layouts.json) as geometry, in the WORKING frame (roads2d), for build3d.py and
track_data_post.py.

    import layout as LY;  lay = LY.load("westlong", N2D)
    lay.C (n, 2) the lap's centre every 1 m, closed, from the GP's control line (s 0 = the GP's) when the lap runs over it
    lay.S its arclength, lay.L the lap length (working m)
    lay.region   the paving that is this lap's track (its legs' roads between their joins, and the fillets there)
    lay.pit      the pit route centre (leaving the lap -> the pit lane -> its end), lay.pit_region its paving
    lay.turn_rows  [(number, s on lay.C)]: the GP's official corners on the lap, then the other legs' corners
    lay.sector_bounds  [0, b1, b2, L]

A leg runs along its road from where the previous leg joins it to where the next leg leaves it (each join found
from the other road's end, on the station whose heading agrees: the GP passes close to itself). Between two legs the
lap is blended over BLEND m either side (quintic: heading and curvature continuous), since a connector's centre starts
beside the GP's centre (its edge on the GP's edge), not on it."""

import json
from pathlib import Path
import numpy as np
from shapely import wkt
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union

V2 = Path(__file__).resolve().parent
SH = V2.parent
BLEND = 15.0  # m either side of a join
JOIN_PAD = 10.0  # the road a leg leaves stays track this far past the join (the blend runs over it)


def arclen(C):
    return __import__("glab").arc(C)


def at(C, S, s):
    return np.c_[np.interp(s, S, C[:, 0]), np.interp(s, S, C[:, 1])]


def resample(C, step=1.0, closed=False):
    if closed:
        C = np.r_[C, C[:1]]
    S = arclen(C)
    u = np.arange(0, S[-1], step)
    P = at(C, S, u)
    return P if closed else np.r_[P, C[-1:]]


def tangents(C):
    t = np.gradient(C, axis=0)
    return t / (np.linalg.norm(t, axis=1, keepdims=True) + 1e-12)


def project(C, q, d, closed):
    """arclength on road C of the station nearest q whose heading agrees with d (within 50 deg)"""
    T = tangents(C)
    ok = (T @ (d / np.linalg.norm(d))) > np.cos(np.radians(50))
    dist = np.linalg.norm(C - q, axis=1)
    dist[~ok] = np.inf
    i = int(np.argmin(dist))
    S = arclen(C)
    # refine on the segment
    j = min(i + 1, len(C) - 1)
    a, b = C[i], C[j]
    seg = b - a
    u = np.clip((q - a) @ seg / max(seg @ seg, 1e-9), 0, 1)
    return float(S[i] + u * (S[j] - S[i]))


def quintic(p0, d0, p1, d1, k1n=None, n=None):
    """quintic Hermite: positions, unit headings, zero curvature at both ends (a blend between two near-straight
    stretches) -> points"""
    ch = np.linalg.norm(p1 - p0) * 1.05
    n = n or max(8, int(ch) + 1)
    u = np.linspace(0, 1, n)[:, None]
    h0 = 1 - 10 * u**3 + 15 * u**4 - 6 * u**5
    h1 = u - 6 * u**3 + 8 * u**4 - 3 * u**5
    h3 = 10 * u**3 - 15 * u**4 + 6 * u**5
    h4 = -4 * u**3 + 7 * u**4 - 3 * u**5
    return h0 * p0 + h1 * d0 * ch + h3 * p1 + h4 * d1 * ch


class Layout:
    def __init__(self, key, N2D):
        spec = json.loads((V2 / "layouts.json").read_text())["layouts"][key]
        self.key, self.spec = key, spec
        R = N2D["roads"]
        self.N2D = N2D
        roads = {}
        for lg in spec["legs"]:
            k = lg["road"]
            C = np.array(R[k]["centre"], float)
            W = np.array(R[k]["width"], float)
            if lg.get("reverse"):
                C, W = C[::-1], W[::-1]
            roads[len(roads)] = (k, C, W, k == "GP")
        legs = list(roads.values())
        m = len(legs)
        # joins: leg i -> leg i+1 at the next leg's start (projected on leg i) and leg i's end (projected on leg i+1)
        s_in, s_out = [0.0] * m, [None] * m

        def near(C, W, q):
            return float(np.min(np.linalg.norm(C - q, axis=1))) < float(np.max(W)) / 2 + 4.0

        for i in range(m):
            k, C, W, closed = legs[i]
            kn, Cn, Wn, cn = legs[(i + 1) % m]
            if closed:  # the GP (a closed road): leave where the next leg starts
                s_out[i] = project(C, Cn[0], Cn[min(5, len(Cn) - 1)] - Cn[0], True)
            elif not cn and near(C, W, Cn[0]) and np.linalg.norm(Cn[0] - C[-1]) > 8.0:
                # the next road leaves this one part way along (East 2: the inner link off the inner road)
                s_out[i] = project(C, Cn[0], Cn[min(5, len(Cn) - 1)] - Cn[0], False)
            else:
                s_out[i] = float(arclen(C)[-1])
            if cn:
                s_in[(i + 1) % m] = project(Cn, C[-1], C[-1] - C[-min(6, len(C))], True)
        pieces, P = [], []
        for i, (k, C, W, closed) in enumerate(legs):
            S = arclen(C)
            L = S[-1]
            a, b = s_in[i], s_out[i]
            if closed and b < a:
                b += L + (np.linalg.norm(C[0] - C[-1]))
            CC = np.r_[C, C, C] if closed else C
            SS = arclen(CC)
            u = np.arange(a + BLEND, b - BLEND, 1.0)
            seg = at(CC, SS, u)
            P.append((k, seg, a, b))
            # its paving: the road between the joins (+ JOIN_PAD into the junctions)
            ua = np.arange(max(a - JOIN_PAD, 0 if not closed else a - JOIN_PAD), b + JOIN_PAD, 1.0)
            if not closed:
                ua = np.clip(ua, 0, L)
            cen = at(CC, SS, ua % (SS[-1]) if closed else ua)
            ww = np.interp(ua % L if closed else ua, S, W) + 6.0
            t = tangents(cen)
            r = np.stack([t[:, 1], -t[:, 0]], 1)
            band = Polygon(np.r_[cen - r * (ww / 2)[:, None], (cen + r * (ww / 2)[:, None])[::-1]]).buffer(0)
            pieces.append(band.intersection(wkt.loads(R[k]["poly"])).buffer(0))
        # the lap: each leg's middle, blended into the next
        lap = []
        for i in range(m):
            k, seg, a, b = P[i]
            kn, segn, _, _ = P[(i + 1) % m]
            lap.append(seg)
            d0 = seg[-1] - seg[-2]
            d0 /= np.linalg.norm(d0)
            d1 = segn[1] - segn[0]
            d1 /= np.linalg.norm(d1)
            lap.append(quintic(seg[-1], d0, segn[0], d1)[1:-1])
        C = resample(np.concatenate(lap), 1.0, closed=True)
        # start at the GP's control line when the lap runs over it; else where the layout says (spec "start": metres along a road)
        G = np.array(R["GP"]["centre"], float)
        g0 = G[0]
        d = np.linalg.norm(C - g0, axis=1)
        i0 = int(np.argmin(d))
        if d[i0] < 5.0:
            C = np.r_[C[i0:], C[:i0]]
            self.on_control_line = True
        else:
            self.on_control_line = False
            if "start" in spec:
                st = spec["start"]
                A = np.array(R[st["road"]]["centre"], float)
                q = at(A, arclen(A), st["s"])[0]
                i0 = int(np.argmin(np.linalg.norm(C - q, axis=1)))
                C = np.r_[C[i0:], C[:i0]]
        self.C = C
        self.S = arclen(np.r_[C, C[:1]])[:-1]
        self.L = float(arclen(np.r_[C, C[:1]])[-1])
        net = wkt.loads(N2D["network"]).buffer(0)
        allp = unary_union([wkt.loads(v["poly"]) for v in R.values()]).buffer(0)
        own = unary_union(pieces).buffer(0)
        fill = net.difference(allp).intersection(own.buffer(10.0)).buffer(0)  # the junction fillets beside this lap's roads
        self.region = unary_union([own, fill]).buffer(0)
        self.legs = [(k, a, b) for k, _, a, b in P]
        # the blends follow the two roads' centres, not the paving: at West Long's rejoin the lap ran 3.9 m off the
        # middle (9.3 m of track to one side, 1.6 m to the other) and its racing lines left the road. Centred between this
        # lap's own track edges (rays across; the sideways shift smoothed over ~25 m, so a junction mouth's jump in width
        # does not kink the line, while every corner keeps its own shape), repeated until it settles.
        self.C = C = self._centre(C)
        self.S = arclen(np.r_[C, C[:1]])[:-1]
        self.L = float(arclen(np.r_[C, C[:1]])[-1])
        # pit route
        pr = spec.get("pit")
        if pr == "gp":  # the GP's own pit entry: the link before T16, then the pit lane
            LK = np.array(R["C_PITENTRY_LINK"]["centre"], float)
            PT = np.array(R["PIT"]["centre"], float)
            kp = int(np.argmin(np.linalg.norm(PT - LK[-1], axis=1)))
            self.pit_entry = lane = np.r_[LK, PT[kp + 1 :]]
            nr = tangents(lane)[:, ::-1] * [1, -1]
            band = Polygon(np.r_[lane - nr * 3.3, (lane + nr * 3.3)[::-1]]).buffer(0).intersection(net)
            self.pit_region = unary_union(
                [wkt.loads(R["PIT"]["poly"]), wkt.loads(R["C_PITENTRY_LINK"]["poly"]).difference(self.region), band.difference(self.region)]
            ).buffer(0)
        elif pr:
            lv, jn = pr["leave"], pr["join"]
            A = np.array(R[lv["road"]]["centre"], float)
            SA = arclen(A)
            B = np.array(R[jn["road"]]["centre"], float)
            SB = arclen(B)
            pa = at(A, SA, lv["s"])[0]
            da = at(A, SA, lv["s"] + 1)[0] - pa
            da /= np.linalg.norm(da)
            pb = at(B, SB, jn["s"])[0]
            db = at(B, SB, jn["s"] + 1)[0] - pb
            db /= np.linalg.norm(db)
            ia = int(np.searchsorted(SA, lv["s"]))
            ib = int(np.searchsorted(SB, jn["s"]))
            self.pit_entry = np.r_[
                A[max(ia - 40, 0) : ia], quintic(pa, da, pb, db)[:-1], B[ib:]
            ]  # the leaving road (40 m), the slip, the pit lane on
            lane = self.pit_entry
            nr = tangents(lane)[:, ::-1] * [1, -1]  # right-hand normal
            band = Polygon(np.r_[lane - nr * 3.3, (lane + nr * 3.3)[::-1]]).buffer(0).intersection(net)
            self.pit_region = unary_union(
                [wkt.loads(R[jn["road"]]["poly"]), band.difference(self.region)] + [wkt.loads(R[k]["poly"]) for k in pr.get("roads", [])]
            ).buffer(0)  # not over the lap's own road
        else:
            self.pit_entry = None
            self.pit_region = Polygon()

    def _centre(self, C, passes=14, reach=25.0, sigma=12.0):
        import shapely
        from scipy.ndimage import gaussian_filter1d

        ring = self.region.boundary
        for _ in range(passes):
            T = tangents(np.r_[C[-1:], C, C[:1]])[1:-1]
            Nl = np.stack([-T[:, 1], T[:, 0]], 1)

            def dist(sign):
                rays = shapely.linestrings(np.stack([C, C + sign * Nl * reach], 1))
                X = shapely.intersection(rays, ring)
                d = np.full(len(C), np.nan)
                for i, x in enumerate(X):
                    if x.is_empty:
                        continue
                    pts = shapely.get_coordinates(x)
                    d[i] = np.min(np.linalg.norm(pts - C[i], axis=1))
                return d

            dl, dr = dist(1.0), dist(-1.0)
            inside = shapely.contains_xy(self.region, C[:, 0], C[:, 1])
            sh = np.where(inside & np.isfinite(dl) & np.isfinite(dr), (dl - dr) / 2, 0.0)  # + = move left
            sh = gaussian_filter1d(sh, sigma, mode="wrap")
            C = resample(C + Nl * sh[:, None], 1.0, closed=True)
        self.centre_shift_max = float(np.max(np.abs(sh)))
        return C

    def gp_s_to_lap(self, s_gp):
        """the lap's s at the GP's working s (None where the lap is not on the GP there)"""
        G = np.array(self.N2D["roads"]["GP"]["centre"], float)
        SG = arclen(G)
        q = at(G, SG, s_gp % SG[-1])[0]
        dq = at(G, SG, (s_gp + 2) % SG[-1])[0] - q
        d = np.linalg.norm(self.C - q, axis=1)
        T = tangents(self.C)
        d[(T @ (dq / np.linalg.norm(dq))) < np.cos(np.radians(30))] = np.inf
        i = int(np.argmin(d))
        return float(self.S[i]) if d[i] < 2.0 else None

    def turn_rows(self, min_angle=20.0, k_min=1 / 150.0):
        """[(number, lap s)]: the GP's official corners that lie on the lap, then the corners of the other legs (curvature
        peaks tighter than R 150 m turning more than min_angle), numbered in lap order"""
        CO = json.loads((SH / "data/corners.json").read_text())
        G = np.array(self.N2D["roads"]["GP"]["centre"], float)
        LG = arclen(G)[-1]
        s_list = []
        for num, s_fia in CO["rows"]:
            sl = self.gp_s_to_lap(s_fia * LG / CO["lap_m"])
            if sl is not None:
                s_list.append(("GP", num, sl))
        T = tangents(np.r_[self.C[-3:], self.C, self.C[:3]])
        h = np.unwrap(np.arctan2(T[:, 1], T[:, 0]))
        k = np.gradient(h)[3:-3]
        from scipy.ndimage import gaussian_filter1d

        ks = gaussian_filter1d(k, 3.0, mode="wrap")
        on_gp = np.array([self._on_gp(i) for i in range(len(self.C))])
        i = 0
        n = len(ks)
        while i < n:
            if on_gp[i] or abs(ks[i]) < k_min:
                i += 1
                continue
            j = i
            sg = np.sign(ks[i])
            while j + 1 < n and np.sign(ks[j + 1]) == sg and abs(ks[j + 1]) > k_min / 3:
                j += 1
            ang = abs(float(np.degrees(np.sum(k[i : j + 1]))))
            if ang >= min_angle:
                s_list.append(("leg", None, float(self.S[i + int(np.argmax(np.abs(ks[i : j + 1])))])))
            i = j + 1
        s_list.sort(key=lambda r: r[2])
        return [(q + 1, s) for q, (_, _, s) in enumerate(s_list)], s_list

    def _on_gp(self, i):
        if not hasattr(self, "_gpp"):
            self._gpp = wkt.loads(self.N2D["roads"]["GP"]["poly"]).buffer(-2.0)
            self._others = unary_union([wkt.loads(self.N2D["roads"][k]["poly"]) for k, _, _ in self.legs if k != "GP"]).buffer(0)
        p = Point(*self.C[i])
        return self._gpp.contains(p) and not self._others.contains(p)

    def sector_bounds(self):
        """S1 ends where the GP's S1 ends (FIA 1,430 m) if the lap is still on the GP there, S2 where the first non-GP
        leg starts; else thirds"""
        G = np.array(self.N2D["roads"]["GP"]["centre"], float)
        LG = arclen(G)[-1]
        F = json.loads((SH / "data/fia_2026.json").read_text())
        s1 = self.gp_s_to_lap(F["sectors_m"][0] * LG / F["lap_m"])
        first_leg = next((a for k, a, b in self.legs if k != "GP"), None)
        b2 = None
        if first_leg is not None:
            k0 = next(k for k, a, b in self.legs if k != "GP")
            C0 = np.array(self.N2D["roads"][k0]["centre"], float)
            d = np.linalg.norm(self.C - C0[min(20, len(C0) - 1)], axis=1)
            b2 = float(self.S[int(np.argmin(d))]) - 20.0
        if s1 is None or b2 is None or not (0 < s1 < b2 < self.L):
            return [0.0, self.L / 3, 2 * self.L / 3, self.L]
        return [0.0, s1, b2, self.L]


def load(key, N2D):
    return Layout(key, N2D)


if __name__ == "__main__":
    import sys

    N2D = json.loads((V2 / "out/roads2d.json").read_text())
    lay = load(sys.argv[1] if len(sys.argv) > 1 else "westlong", N2D)
    print(f"{lay.key}: lap {lay.L:.0f} m working (ref {lay.spec.get('ref_length_m')}), starts on the control line: {lay.on_control_line}")
    print("legs:", [(k, round(a, 1), round(b, 1)) for k, a, b in lay.legs])
    rows, src = lay.turn_rows()
    print(
        f"turns: {len(rows)} (ref {lay.spec.get('ref_turns')}):",
        [(n, round(s), r[0] + (str(r[1]) if r[1] else "")) for (n, s), r in zip(rows, src)],
    )
    print("sectors:", [round(b) for b in lay.sector_bounds()])
    print(
        f"region {lay.region.area:.0f} m2, pit route {0 if lay.pit_entry is None else round(arclen(lay.pit_entry)[-1])} m, pit region {lay.pit_region.area:.0f} m2"
    )
    C = lay.C
    T = tangents(np.r_[C[-2:], C, C[:2]])
    h = np.unwrap(np.arctan2(T[:, 1], T[:, 0]))
    kk = np.abs(np.gradient(np.gradient(h)))[2:-2]
    print(f"smoothness: max |dk/ds| {kk.max():.4f} at s {lay.S[int(np.argmax(kk))]:.0f}")
