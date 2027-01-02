"""Barrier kit placed on the barrier lines the drawn barriers of v2/out/barrier_lines.json (made by
v2/barriers.py), built from the kit (v2/kit_blender.py look-dev, v2/kit_modules.py game modules, v2/kit_tex.py
textures), as meshes for build3d.py to write (merged per material; build3d tiles them every 150 m).

    emit(w, height_fn) -> (meshes written, collider quads)        called by build3d.py

Types: wall_fence (1 m wall + debris fence + boards [+ banners on the fence]), wall (1 m wall + boards),
guardrail_fence (three-rail galvanised guardrail on posts, the debris fence right behind it, no boards),
tyre_wall (belt-wrapped tyre wall, rods, boards). Gates (5 m) where a service road crosses: a gap in the barrier
closed by a two-leaf mesh gate (its collider stays closed).
Frame: glTF metres (x east, y up, z = -north). A run's points are its ROAD FACE on the ground.
"""

import json
from pathlib import Path
import numpy as np
from PIL import Image

V2 = Path(__file__).resolve().parent
TEX = V2 / "parts/kit_tex"
MOD = V2 / "parts/kit_modules"
BRAND = V2 / "out/brand"
WALL_H, WALL_T, BAY, CH = 1.25, 0.30, 6.0, 0.025  # real proportions from the 2026 onboard
POST_SPACING, POST_Y, POST_D = (
    4.0,
    0.36,
    0.08,
)  # posts every 4 m (measured: pd_044, pd_058, pf_062); a run's own "posts" wins (back straight 8-10 m: pg_066-086)
FENCE_VERT, EXT_LEN, EXT_ANG = 3.55, 0.60, 45.0
FENCE_H0 = FENCE_VERT
FENCE_STD = 2.85  # H0: the post module as made; STD: what the lap's ordinary fences measure on 25 frames of the walk of 2024 and on eight race helicopter shots, 3.2-3.3 m to the bent tip
CABLES_Z = [1.50, 1.90, 2.30, 2.70, 3.10, 3.50]
MESH_Y = POST_Y - POST_D / 2 - 0.035
TYRE_H, TYRE_DEPTH = 1.20, 1.92
BOARD_L, BOARD_Z0, BOARD_Z1, BOARD_OFF = 4.0, 0.03, 1.22, 0.025  # 1.19 m boards (art at 4.0 : 1.19)
GATE_W = 5.0
GR_Z, GR_H, GR_FENCE = (0.17, 0.50, 0.83), 0.165, 0.50  # guardrail: rail centres (m), the fence line behind the rail face
UP = np.array([0.0, 1.0, 0.0])


class Acc:
    """triangles per material key: V, N, UV, F"""

    def __init__(s):
        s.d = {}

    def add(s, key, V, N, UV, F):
        V, N, UV = (np.asarray(a, float) for a in (V, N, UV))
        F = np.asarray(F, np.int64)
        L = s.d.setdefault(key, [[], [], [], [], 0])
        L[0].append(V)
        L[1].append(N)
        L[2].append(UV)
        L[3].append(F + L[4])
        L[4] += len(V)

    def quad(s, key, a, b, c, d, uv=((0, 1), (1, 1), (1, 0), (0, 0))):
        P = np.array([a, b, c, d], float)
        n = np.cross(P[1] - P[0], P[3] - P[0])
        n /= np.linalg.norm(n) + 1e-12
        s.add(key, P, np.repeat(n[None], 4, 0), uv, [[0, 1, 2], [0, 2, 3]])

    def arrays(s, key):
        L = s.d[key]
        return np.concatenate(L[0]), np.concatenate(L[3]), np.concatenate(L[2]), np.concatenate(L[1])


def frames(P, side):
    """unit tangent (horizontal), b = horizontal direction away from the track, s along the line"""
    T = np.gradient(P, axis=0)
    T[:, 1] = 0
    T /= np.linalg.norm(T, axis=1, keepdims=True)
    left = np.c_[T[:, 2], np.zeros(len(T)), -T[:, 0]]  # left of travel, in glTF axes
    b = left if side == "left" else -left  # a run left of the GP has the track on its right
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P[:, [0, 2]], axis=0), axis=1))]
    return T, b, s


def keep_mask(s, gates, widths=None):
    m = np.ones(len(s), bool)
    for g, w in zip(gates, widths or [GATE_W] * len(gates)):
        m &= np.abs(s - g) > w / 2
    return m


def runs_of(mask):
    """index ranges [i0, i1) where mask is True"""
    out, cur = [], None
    for i, v in enumerate(np.r_[mask, False]):
        if v and cur is None:
            cur = i
        if not v and cur is not None:
            if i - cur >= 2:
                out.append((cur, i))
            cur = None
    return out


_rows = lambda depth: max(1, round(depth / 0.60)) / 4  # tyre_tops.py: four rows of tyres in the picture


def sweep(acc, key, P, b, s, prof, u_tile, vfun, front=False, mid_a=None):
    """profile [(a into the barrier, z up)] along P; one strip per profile face; UV u = s / u_tile, v = vfun(j) for
    profile vertex j (each face k runs from vertex k to k + 1). front: an open sheet, every face looks at the track"""
    n = len(P)
    for k in range(len(prof) - 1):
        (a0, z0), (a1, z1) = prof[k], prof[k + 1]
        A = P + b * a0 + UP * z0
        B = P + b * a1 + UP * z1
        e = B - A
        T = np.gradient(P, axis=0)
        T /= np.linalg.norm(T, axis=1, keepdims=True) + 1e-12
        nrm = np.cross(e, T)
        nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12
        mid = (A + B) / 2 - P
        flip = (nrm * (mid - b * (sum(p[0] for p in prof) / len(prof) if mid_a is None else mid_a))).sum(1) < 0
        if front:
            flip = (nrm * b).sum(1) > 0
        nrm[flip] *= -1  # normals point out of the barrier's body
        V = np.r_[A, B]
        N_ = np.r_[nrm, nrm]
        UV = np.r_[np.c_[s / u_tile, np.full(n, vfun(k, 0))], np.c_[s / u_tile, np.full(n, vfun(k, 1))]]
        i = np.arange(n - 1)
        F = np.r_[np.c_[i, n + i, n + i + 1], np.c_[i, n + i + 1, i + 1]]
        # wind each triangle to face its normal
        tri = V[F]
        fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        bad = (fn * N_[F[:, 0]]).sum(1) < 0
        F[bad] = F[bad][:, [0, 2, 1]]
        acc.add(key, V, N_, UV, F)


def end_cap(acc, key, ring, out, uv):
    """a flat piece that closes a barrier's end: ring in order, facing `out` whichever way round it was given"""
    V = np.array(ring, float)
    n = len(V)
    c = np.cross(V[1] - V[0], V[2] - V[0])
    F = np.array([[0, i, i + 1] for i in range(1, n - 1)])
    F = F if float(c @ out) > 0 else F[:, ::-1]
    N = np.asarray(out, float) / (np.linalg.norm(out) + 1e-12)
    acc.add(key, V, np.repeat(N[None], n, 0), np.array(uv, float), F)


def place_module(acc, mod, keymap, P, T, b, s, at):
    """the module (local x along, y into the barrier, z up) at stations `at` (m along the line)"""
    for a in at:
        i = int(np.clip(np.searchsorted(s, a), 1, len(s) - 1))
        f = (a - s[i - 1]) / max(s[i] - s[i - 1], 1e-9)
        o = P[i - 1] * (1 - f) + P[i] * f
        t = T[i]
        bb = b[i]
        R = np.stack([t, bb, UP], 1)  # local (x, y, z) -> glTF
        m_ = np.linalg.det(R) < 0  # a mirrored frame turns every triangle inside out: wind them back
        for k, (V, N, UV, F, mat) in mod.items():
            acc.add(keymap[mat], V @ R.T + o, N @ R.T, UV * np.array([1, -1]) + np.array([0, 1]), F[:, ::-1] if m_ else F)


# (fence posts and tyre-wall washers were two thirds of the file) the parts nobody can see from the track are
# left out: the post's cable clamps (12 mm wire rings), base bolts and lower bracket (behind the wall), the rod's nut; the washer
# is its face only
def _seen(name, V, F):
    T = V[F]
    c = T.mean(1)
    if name == "fence_post":
        return (np.abs(c[:, 2] - 1.0) < 0.05) | ((T[..., 2].max(1) < 0.0165) & ((T[..., 2].min(1) < 0.012) | (T[..., 2].min(1) > 0.0145)))
    if name == "belt_rod":
        return np.abs(T[..., 1] + 0.007).max(1) < 0.0006
    return np.ones(len(F), bool)


def load_module(name, least=150, err=0.02):
    Z = np.load(MOD / f"{name}.npz")
    out = {}
    k = 0
    while f"{k}_V" in Z:
        V, N, U, F, m = (
            Z[f"{k}_V"].astype(float),
            Z[f"{k}_N"].astype(float),
            Z[f"{k}_UV"].astype(float),
            Z[f"{k}_F"].astype(np.int64),
            str(Z[f"{k}_mat"]),
        )
        if m == "Galvanised" and name in ("fence_post", "belt_rod"):
            F = F[_seen(name, V, F)]
            i, j = np.unique(F, return_inverse=True)
            V, N, U, F = V[i], N[i], U[i], j.reshape(-1, 3)
        # (under 30 MB) lean parts: the cable clamps on the posts and the foot plate go, a rounded TecPro block keeps its shape with a sixth of the triangles
        import thin as TH

        if (
            name == "tecpro_block" and least < 150
        ):  # the sleeved rows: one plain colour, boards over the whole face, so the shape alone counts
            _, i, j = np.unique(np.round(V, 3), axis=0, return_index=True, return_inverse=True)
            F = j.reshape(-1)[F]
            V = V[i]
            F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 0] != F[:, 2])]
            F = TH.simplify([(V, F, None, False, [(err, least, [], None)])])[0]
            F, V = TH.compact(F, V)
            n_ = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
            a_ = np.linalg.norm(n_, axis=1)
            F, n_ = F[a_ > 1e-9], n_[a_ > 1e-9]
            u_ = n_ / np.linalg.norm(n_, axis=1)[:, None]
            at = [[] for _ in V]
            [at[p].append(t) for t, f in enumerate(F) for p in f]
            N = np.array([sum(n_[q] for q in at[p] if u_[q] @ u_[t] > 0.72) for t, f in enumerate(F) for p in f])
            N /= np.linalg.norm(N, axis=1)[:, None]
            V = V[F.reshape(-1)]
            U = np.zeros((len(V), 2))
            F = np.arange(len(V)).reshape(-1, 3)
            V, N, U, F = TH.weld(V, N, U, F)  # smooth round the corners, crisp at the edges
            out[k] = (V, N, U, F, m)
            k += 1
            continue
        if name == "tecpro_block":
            V, N, U, F = TH.weld(V, N, U, F)
            F = TH.simplify([(V, F, np.c_[N, U], False, [(err, least, [0.02] * 3 + [0.05] * 2, None)])])[0]
            F, V, N, U = TH.compact(F, V, N, U)
        if name == "fence_post" and m == "Galvanised":
            k += 1
            continue
        if name == "fence_post":
            V = V * np.array([0.78, 1.0, 1.0])
            N, F = -N, F[:, ::-1]  # the module's faces looked inwards
        out[k] = (V, N, U, F, m)
        k += 1
    return out


def _straighter(P, b, s, tol=0.004):
    """the points a thin cable needs: the line within `tol` of the full one"""
    keep = np.zeros(len(P), bool)
    keep[[0, -1]] = True
    st = [(0, len(P) - 1)]
    while st:
        i, j = st.pop()
        if j - i < 2:
            continue
        d = P[j] - P[i]
        L = np.linalg.norm(d)
        f = np.clip((s[i + 1 : j] - s[i]) / max(s[j] - s[i], 1e-9), 0, 1)[:, None]
        e = np.linalg.norm(P[i + 1 : j] - (P[i] + f * d), axis=1) + 0.4 * np.linalg.norm(b[i + 1 : j] - (b[i] + f * (b[j] - b[i])), axis=1)
        k = int(e.argmax())
        if e[k] > tol or L > 25:
            k = k if e[k] > tol else (j - i) // 2 - 1
            keep[i + 1 + k] = True
            st += [(i, i + 1 + k), (i + 1 + k, j)]
    return P[keep], b[keep], s[keep]


LEAD = [None]


def boards(acc, P, b, s, designs, z0, z1, off, prefix, L=None):
    """boards end to end on the face, `off` m in front of it, each a strip that bends with the line (printed PVC follows
    the wall; straight chords cut behind it on tight bends); the picture faces the track and reads left to right"""
    if not designs:
        return  # a run with no boards (e.g. the back wall of a tyre_wall_fence)
    if (
        LEAD[0] and prefix == "board" and designs[0].startswith("theme_") and s[-1] - s[0] > LEAD[0] + 3
    ):  # a plain green piece where the wall begins (walk 242 s at T6, sprint 2024 from the air at T6's exit)
        q, LEAD[0] = s[0] + LEAD[0], None
        at_ = lambda A: np.array([[np.interp(q, s, A[:, j]) for j in range(3)]])
        i = int(np.searchsorted(s, q))
        Pq, bq = at_(P), at_(b)
        bq /= np.linalg.norm(bq)
        boards(acc, np.r_[P[:i], Pq], np.r_[b[:i], bq], np.r_[s[:i], q], ["plain_green"], z0, z1, off, prefix, L=q - s[0])
        P, b, s = np.r_[Pq, P[i:]], np.r_[bq, b[i:]], np.r_[q, s[i:]]
    if designs[0].startswith("theme_"):
        return theme_boards(acc, P, b, s, designs[0][6:], z0, z1, off, prefix)
    BOARD_L = L or globals()["BOARD_L"]
    # (rows 'disjointed') each board spans exactly [a, a + L - 2 cm], sampled every 0.25 m along the
    # line (it snapped to the line's 1 m points before: gaps up to 1 m between boards, a shifted board here and there)
    # (bare concrete up to 4 m at run ends) a whole number of boards fills the run end to end,
    # each stretched or squeezed a little (<= ~12 %) so no bare piece is left at either end
    span = s[-1] - s[0] - 0.10
    if span < 1.0:
        return
    nb = max(int(round(span / BOARD_L)), 1)
    BOARD_L = span / nb
    nL = max(int(np.ceil(BOARD_L / 0.25)), 2)
    a, k, dk, L1 = s[0] + 0.05, 0, 0, BOARD_L
    while k < nb:
        des = designs[dk % len(designs)]
        dk += 1
        un = 1
        if L is None and prefix == "board" and z1 - z0 > 1.0 and des.startswith("wordmark_") and k + 2 <= nb:
            des, un = "wide_" + des[9:], 2  # big letters over two boards
        BOARD_L = L1 * un
        nL = max(int(np.ceil(BOARD_L / 0.25)), 2)
        ss = np.linspace(a, a + BOARD_L - 0.02, nL + 1)
        Pq = np.stack([np.interp(ss, s, P[:, j]) for j in range(3)], 1)
        bq = np.stack([np.interp(ss, s, b[:, j]) for j in range(3)], 1)
        bq /= np.linalg.norm(bq, axis=1, keepdims=True)
        Q = Pq - bq * off
        u = (ss - ss[0]) / (ss[-1] - ss[0])
        if (Q[-1] - Q[0]) @ np.cross(bq[0], UP) < 0:
            u = 1 - u  # u runs to the viewer's right (seen from the track)
        n = len(Q)
        V = np.r_[Q + UP * z0, Q + UP * z1]
        N = np.r_[-bq, -bq]
        UV = np.r_[np.c_[u, np.ones(n)], np.c_[u, np.zeros(n)]]
        i = np.arange(n - 1)
        F = np.r_[np.c_[i, i + 1, n + i + 1], np.c_[i, n + i + 1, n + i]]
        tri = V[F]
        fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        bad = (fn * N[F[:, 0]]).sum(1) < 0
        F[bad] = F[bad][:, [0, 2, 1]]
        acc.add(f"{prefix}_{des}", V, N, UV, F)
        if prefix == "board" and z0 < 0.2:
            # dirt and tyre rubber at the foot (0.6 m), a see-through strip 16 mm in front of the board,
            # u running on along the line (8 m texture) so the streaks never repeat board to board
            Qg = Pq - bq * (off + 0.016)
            ug = ss / 8.0 + 0.37 * k
            Vg = np.r_[Qg + UP * z0, Qg + UP * (z0 + 0.6)]
            UVg = np.r_[np.c_[ug, np.ones(n)], np.c_[ug, np.zeros(n)]]
            acc.add("grime", Vg, N, UVg, F)
        a += BOARD_L
        k += un


def theme_boards(acc, P, b, s, name, z0, z1, off, prefix):
    """(board_themes.py) one design along the whole wall, its repeats at their own length and spacing (at most
    ~12 % drawn out or in to fill the run); a run too short for one carries plain cloth with the badge; what is left over
    at the two ends is plain cloth"""
    import board_themes as BT

    k_ = (z1 - z0) / 1.19
    span = s[-1] - s[0] - 0.06
    if span < 0.5:
        return
    L = BT.THEMES[name][0] * k_
    if span < 0.88 * L and f"{name}-b" in BT.THEMES:
        name += "-b"
        L = BT.THEMES[name][0] * k_
    n = max(1, int(round(span / L)))
    if not 0.88 <= span / (n * L) <= 1.13:
        n = max(1, int(span / L))
    w_ = span / n if 0.88 <= span / (n * L) <= 1.13 else min(L, span)
    m_ = (span - n * w_) / 2
    a = s[0] + 0.03
    parts = []
    if m_ > 0.02:
        parts.append((a, a + m_, True))
    parts += [(a + m_ + k * w_, a + m_ + (k + 1) * w_, False) for k in range(n)]
    if m_ > 0.02:
        parts.append((a + m_ + n * w_, a + span, True))
    for k, (p, q, plain) in enumerate(parts):
        inner = s[(s > p + 0.15) & (s < q - 0.15)]
        ss = np.r_[p, inner, q]  # the wall line's own points: bends with it, no more triangles than it needs
        Pq = np.stack([np.interp(ss, s, P[:, j]) for j in range(3)], 1)
        bq = np.stack([np.interp(ss, s, b[:, j]) for j in range(3)], 1)
        bq /= np.linalg.norm(bq, axis=1, keepdims=True)
        Pk, bk_, sk = _straighter(Pq, bq, ss)
        Q = Pk - bk_ * off
        u = (sk - p) / (q - p)
        r_ = (Q[-1] - Q[0]) @ np.cross(bk_[0], UP) < 0
        if r_:
            u = 1 - u
        if plain:
            u = np.full(len(u), 0.012 if (p == parts[0][0]) != r_ else 0.988)
        nn = len(Q)
        V = np.r_[Q + UP * z0, Q + UP * z1]
        N = np.r_[-bk_, -bk_]
        UV = np.r_[np.c_[u, np.ones(nn)], np.c_[u, np.zeros(nn)]]
        i = np.arange(nn - 1)
        F = np.r_[np.c_[i, i + 1, nn + i + 1], np.c_[i, nn + i + 1, nn + i]]
        tri = V[F]
        fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        bad = (fn * N[F[:, 0]]).sum(1) < 0
        F[bad] = F[bad][:, [0, 2, 1]]
        acc.add(f"{prefix}_theme_{name}", V, N, UV, F)
        if prefix == "board" and z0 < 0.2:
            Qg = Pk - bk_ * (off + 0.016)
            ug = sk / 8.0
            acc.add("grime", np.r_[Qg + UP * z0, Qg + UP * (z0 + 0.6)], N, np.r_[np.c_[ug, np.ones(nn)], np.c_[ug, np.zeros(nn)]], F.copy())


def tall_boards(acc, P, b, s, r, z0, off):
    """one tall printed face from the ground to r["tall"] m (the blue wall T2-T4, the white one at T10: pd_053-057, pf_033-037), the art
    scaled up with it; its back is plain, seen from behind above the wall"""
    k = r["tall"]
    boards(acc, P, b, s, r["boards"], z0, k, off, "board", L=4.0 * (k - z0) / 1.19)
    import board_themes as BT

    k_, c = r["boards"][0].rsplit("_", 1)
    c = BT.THEMES[c][1] if k_ == "theme" and c in BT.THEMES else c
    boards(acc, P, -b, s, [f"plain_{c}"], 1.0, k, -off + 0.012, "board", L=4.0)


def _spans(P, b, s, spans):
    """the pieces of a line between two lengths along it (metres; a negative one counts from its end)"""
    for u0, u1 in spans or [(0, None)]:
        a = s[0] + u0 if u0 >= 0 else s[-1] + u0
        c = s[-1] if u1 is None else s[0] + u1 if u1 > 0 else s[-1] + u1
        if c - a < 1.0:
            continue
        q = np.r_[a, s[(s > a + 0.02) & (s < c - 0.02)], c]
        yield tuple(np.stack([np.interp(q, s, V[:, j]) for j in range(3)], 1) for V in (P, b)) + (q,)


def _under(z):
    """a row of boards hung on a fence never stands out above it: it comes down as a whole"""
    return z if not z or z[1] <= FENCE_VERT - 0.02 else (z[0] - (z[1] - FENCE_VERT + 0.02), FENCE_VERT - 0.02)


def upper_row(acc, P, b, s, designs, z=None):
    """the second row of boards: as tall as the first, standing right on it in the same face (pd_024-043, pe_047, pe_060, pf_010);
    its back is plain"""
    z0, z1 = z or (0.88, 2.24)
    boards(
        acc, P, b, s, designs, z0, z1, BOARD_OFF + 0.015, "banner", L=4.57
    )  # (measured at T1 in twelve pictures) taller than the first row, whose top 0.3 m it hides
    boards(acc, P, -b, s, ["plain_carbon"], z0, z1, 0.012 - BOARD_OFF, "banner")


def _tube(a, c, r):
    """a square steel tube from a to c in any direction, upright ones too"""
    e = c - a
    e /= np.linalg.norm(e)
    n1 = np.cross(e, UP) if abs(e[1]) < 0.95 else np.cross(e, np.array([1.0, 0.0, 0.0]))
    n1 /= np.linalg.norm(n1)
    n2 = np.cross(n1, e)
    V, N, UV, F = [], [], [], []
    ring = [(n1 + n2) * r, (n2 - n1) * r, (-n1 - n2) * r, (n1 - n2) * r]
    for k in range(4):
        d0, d1 = ring[k], ring[(k + 1) % 4]
        nn = d0 + d1
        nn /= np.linalg.norm(nn)
        q = [a + d0, c + d0, c + d1, a + d1]
        base = len(V)
        if np.cross(q[1] - q[0], q[2] - q[0]) @ nn < 0:
            q = q[::-1]
        V += q
        N += [nn] * 4
        UV += [(0, 0), (1, 0), (1, 1), (0, 1)]
        F += [[base, base + 1, base + 2], [base, base + 2, base + 3]]
    return np.array(V), np.array(N), np.array(UV, float), np.array(F)


def panel_fence(acc, P, b, s, wh, W=2.45, pitch=3.05, z1=2.28, arm=(0.42, 0.32)):
    """the pit wall's fence (track walk 2024, 0-22 s and 1062-1077 s): welded steel panels standing on the wall one by one, 2.45 m wide
    with a gap between them; each has two posts whose top arm leans over the track, a bar along the arms' tips, one at the bend, one near
    the foot, and coarse square mesh; now and then a black loudspeaker on the wall"""
    at = lambda x, y, z: (
        np.array([np.interp(x, s, P[:, j]) for j in range(3)]) + np.array([np.interp(x, s, b[:, j]) for j in range(3)]) * y + UP * z
    )
    n = max(1, int((s[-1] - s[0] - 0.2) / pitch))
    a0 = s[0] + (s[-1] - s[0] - n * pitch) / 2 + (pitch - W) / 2
    y0 = 0.16
    y1 = y0 - arm[0]
    z2 = z1 + arm[1]
    for k in range(n):
        x0, x1 = a0 + k * pitch, a0 + k * pitch + W
        for x in (x0, x1):
            acc.add("fsteel", *_tube(at(x, y0, wh - 0.02), at(x, y0, z1), 0.034))
            acc.add("fsteel", *_tube(at(x, y0, z1 - 0.01), at(x, y1, z2), 0.030))
        acc.add("fsteel", *_tube(at(x0 - 0.03, y1, z2), at(x1 + 0.03, y1, z2), 0.030))
        for z in (wh + 0.10, z1):
            acc.add("fsteel", *_tube(at(x0, y0, z), at(x1, y0, z), 0.018))
        for (ya, za), (yb, zb) in (((y0, wh + 0.02), (y0, z1)), ((y0, z1), (y1, z2))):
            h = float(np.hypot(yb - ya, zb - za))
            acc.quad(
                "fgrid",
                at(x0, ya, za),
                at(x1, ya, za),
                at(x1, yb, zb),
                at(x0, yb, zb),
                ((0, 0), (W / 0.44, 0), (W / 0.44, h / 0.44), (0, h / 0.44)),
            )
        if k % 4 == 1:
            c = at((x0 + x1) / 2 + 0.5, 0.02, wh)
            d = at((x0 + x1) / 2 + 1.0, 0.02, wh) - c
            d /= np.linalg.norm(d)
            bb = np.cross(d, UP)
            acc.add("fspeak", *_box(c + UP * 0.02, bb, 0.36, 0.42))
            q = [c + UP * 0.44 + d * i_ * 0.18 + bb * j_ * 0.18 for i_, j_ in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
            acc.quad("fspeak", *(q if np.cross(q[1] - q[0], q[2] - q[0]) @ UP > 0 else q[::-1]))


def sleeves(acc, P, b, s, r):
    """one orange block's sleeve on the wall's or rail's face where the footage shows a single one inside a run
    (T3 link, T13 rail, T14 braking zone): r["sleeves"] = [[x, z, length]] (glTF ground position of its middle)"""
    rail = r["type"].startswith("guardrail")
    z0, z1, off = (0.02, 0.98, 0.10) if rail else (0.06, min(1.19, r.get("wall_h", WALL_H) + 0.02), 0.10)
    key = "board_plain_tecpro"
    for x, z, L in r["sleeves"]:
        c = s[int(np.argmin(np.hypot(P[:, 0] - x, P[:, 2] - z)))]
        a0 = float(np.clip(c - L / 2, s[0], max(s[-1] - L, s[0])))
        ss = np.linspace(a0, min(a0 + L, s[-1]), 9)
        Q = np.stack([np.interp(ss, s, P[:, j]) for j in range(3)], 1)
        B = np.stack([np.interp(ss, s, b[:, j]) for j in range(3)], 1)
        B /= np.linalg.norm(B, axis=1, keepdims=True)
        bk = 0.16 if rail else 0.10
        boards(acc, Q, B, ss - ss[0], ["plain_tecpro"], z0, z1, off, "board", L=L)
        if rail:
            boards(acc, Q + B * bk, -B, ss - ss[0], ["plain_tecpro"], z0, z1, 0.0, "board", L=L)
        F_, K_ = Q - B * off, Q + B * bk
        for i, j in zip(range(8), range(1, 9)):
            end_cap(acc, key, [F_[i] + UP * z1, F_[j] + UP * z1, K_[j] + UP * z1, K_[i] + UP * z1], UP, ((0, 1), (1, 1), (1, 0), (0, 0)))
        for i in (0, 8):
            acc.quad(key, F_[i] + UP * z0, K_[i] + UP * z0, K_[i] + UP * z1, F_[i] + UP * z1)
            acc.quad(key, K_[i] + UP * z0, F_[i] + UP * z0, F_[i] + UP * z1, K_[i] + UP * z1)


WIRES = [
    1.21 + 0.175 * k for k in range(13)
]  # the walk of 2024 (746-830 s): what one sees of the fences is sixteen dark level wires a hand apart, on every fence of the lap


def strands(acc, key, q, prof, low=()):
    """the fence's level wires, each one flat dark band (it is a pixel wide from a car): up the posts, two more along the bent top"""
    c = POST_Y - POST_D / 2 - 0.012
    (y0, z0), (y1, z1) = prof[-2], prof[-1]
    for y, z in [
        (c, z) for z in (*low, *[w for w in WIRES if w < FENCE_VERT - 0.12], *np.arange(WIRES[-1] + 0.175, FENCE_VERT - 0.12, 0.175))
    ] + [(y0 + (y1 - y0) * f, z0 + (z1 - z0) * f) for f in (0.15, 0.58, 1.0)]:
        sweep(acc, key, *q, [(y, z - 0.008), (y, z + 0.008)], 1.0, lambda k, e: 0.5)


def post_places(r, sp, ps, first, last):
    """where the posts of a fence stand along it. post0: metres to the first one, for a wall in several pieces whose posts keep one even step across the joints; such a piece has no post of its own where the next one carries on"""
    if r.get("post0") is not None:
        at = np.arange(r["post0"], sp[-1] - sp[0], ps) + sp[0]
        on, into = r.get("runs_on") and first, r.get("runs_into") and last
        return np.r_[
            [] if on else [sp[0] + 0.08],
            at[(at > sp[0] + (0.0 if on else 1.0)) & (at < sp[-1] - (0.0 if into else 1.0))],
            [] if into else [sp[-1] - 0.08],
        ]
    at = np.arange(ps / 2, sp[-1] - sp[0], ps) + sp[0]
    return np.r_[[] if r.get("runs_on") and first else [sp[0] + 0.08], at[(at > sp[0] + 1.0) & (at < sp[-1] - 1.0)], sp[-1] - 0.08]


def fence_stays(acc, key, r, P, T, b, whole=(True, True), foot=None):
    """(walk 738, 786 s) where a fence ends free, its last post is held by two slanted struts: one along the fence, one from behind"""
    top = min(2.75, FENCE_VERT - 0.15)
    for i, sg, ok in ((0, 1, whole[0]), (-1, -1, whole[1])):
        if not (ok and r.get("free", (False, False))[i]):
            continue
        o = P[i] + T[i] * sg * 0.08 + b[i] * (POST_Y + 0.02)
        t = T[i] * sg
        for q, z, h in ((t * 1.75 + b[i] * (0.28 if foot else 0.10), top, 0.0), (b[i] * 1.45 + t * 0.35, top, 0.0)):
            acc.add(key, *_rail(o + UP * z, o + q + UP * (h - 0.05), 0.048))
            acc.add(key, *_box(o + q + UP * (h - 0.10), b[i], 0.20, 0.13))


def fence_guys(acc, key, P, T, b, s, at, where):
    """(walk 746-822 s) one post in the middle of a long fence is held by four thin guy wires, two each way along the fence, down to a small block behind the wall"""
    for w in where:
        x = at[int(np.argmin(np.abs(at - w)))]
        i = min(max(int(np.searchsorted(s, x)), 0), len(s) - 1)
        o = P[i] + b[i] * (POST_Y + 0.06)
        for d in (-2.3, -1.3, 1.3, 2.3):
            f = o + T[i] * d + b[i] * 0.55
            acc.add(key, *_rail(o + UP * (FENCE_VERT - 0.12), f, 0.009))
            acc.add("wall", *_box(f - UP * 0.10, b[i], 0.24, 0.16))


def strips(acc, P, b, s, seed):
    """(walk 746-830 s) three flat dark bands on the concrete wall's face, its pale top left bare; the narrow gaps between them are dark for a while, then the concrete shows through"""
    q = _straighter(P, b, s, 0.006)
    r = np.random.default_rng(seed)
    zz = ((0.04, 0.335), (0.365, 0.655), (0.685, 0.965))
    d = 0.045
    for z0, z1 in zz:
        sweep(acc, "band_dark", *q, [(0.0, z0), (-d, z0 + 0.012), (-d, z1 - 0.012), (0.0, z1)], 4.0, lambda k, e: 0.5)
    for (_, a), (c, _) in zip(zz, zz[1:]):
        x = s[0]
        while x < s[-1] - 0.5:
            e = min(x + r.uniform(1.2, 6.0), s[-1])
            ss = np.linspace(x, e, 5)
            Q = np.stack([np.interp(ss, s, P[:, j]) for j in range(3)], 1)
            B = np.stack([np.interp(ss, s, b[:, j]) for j in range(3)], 1)
            sweep(acc, "band_dark", Q, B, ss, [(-0.012, a - 0.01), (-0.012, c + 0.01)], 4.0, lambda k, e_: 0.5, front=True)
            x = e + r.uniform(0.3, 1.5)
    T = np.gradient(P, axis=0)
    for i, sg in ((0, -1), (-1, 1)):
        for z0, z1 in zz:
            o, bb = P[i], b[i]
            end_cap(
                acc,
                "band_dark",
                [o + UP * z0, o - bb * d + UP * z0, o - bb * d + UP * z1, o + UP * z1],
                T[i] * sg,
                ((0, 0), (1, 0), (1, 1), (0, 1)),
            )


def fence_line(acc, r, mods, P, T, b, s):
    """a debris fence on its own posts, from the ground up: chain-link, cables, a dark cloth tied to its foot (cloth = its height), a row of boards hung on it"""
    fp_, wr_ = {"dark": ("fpost_dark", "wire_dark"), "galv": ("fpost_galv", "wire")}.get(r.get("fence"), ("fpost", "wire"))
    ps = r.get("posts", POST_SPACING)
    n = max(1, int(round((s[-1] - s[0] - 0.16) / ps)))
    at = np.linspace(s[0] + 0.08, s[-1] - 0.08, n + 1)
    at = at[1:] if r.get("runs_on") else at
    fence_stays(acc, fp_, r, P, T, b)
    place_module(acc, mods["fence_post"], {"Post_Coated": fp_, "Galvanised": fp_}, P, T, b, s, at)
    th = np.radians(EXT_ANG)
    r_ = 0.25
    prof = [(MESH_Y, 0.04), (MESH_Y, FENCE_VERT - 0.10)]
    for k in range(1, 5):
        a = th * k / 4
        prof.append((MESH_Y - r_ * (1 - np.cos(a)), FENCE_VERT - 0.10 + r_ * np.sin(a)))
    prof.append((prof[-1][0] - np.sin(th) * (EXT_LEN - 0.2), prof[-1][1] + np.cos(th) * (EXT_LEN - 0.2)))
    per = np.r_[0, np.cumsum(np.hypot(np.diff([p[0] for p in prof]), np.diff([p[1] for p in prof])))]
    q = _straighter(P, b, s, 0.012)
    sweep(acc, "mesh", *q, prof, 1.0, lambda k, e, per=per: per[k + e])
    strands(acc, wr_, q, prof, (0.12, 0.34, 0.56, 0.78, 1.0))
    Q = P + b * (MESH_Y - 0.03)
    if r.get("cloth"):
        boards(acc, Q, b, s, ["plain_carbon"], 0.06, r["cloth"], 0.0, "banner", L=9.0)
        boards(acc, Q, -b, s, ["plain_carbon"], 0.06, r["cloth"], 0.012, "banner", L=9.0)
    if r.get("banners"):
        z0, z1 = _under(r.get("upper") or (1.20, 2.42))
        boards(acc, Q, b, s, r["banners"], z0, z1, 0.03, "banner", L=4.57)
        boards(acc, Q, -b, s, ["plain_carbon"], z0, z1, -0.016, "banner")


def _taller(mod, h):
    """the fence post made for a fence `h` m high (its bent top on the same bend, the straight part longer)"""
    out = {}
    for k, (V, N, U, F, m) in mod.items():
        V = V.copy()
        V[:, 2] += (h - FENCE_H0) * np.clip((V[:, 2] - 1.0) / 2.0, 0, 1)
        out[k] = (V, N, U, F, m)
    return out


def emit_run(acc, r, mods, colliders):
    """one run; fence_h: its fence is higher than the usual one (the back straight's second half and T14: 4.85 m to the bend, walk 726-870 s, race 2024 from the air)"""
    global FENCE_VERT
    h = r.get("fence_h") or FENCE_STD
    if FENCE_VERT == h:
        return _emit_run(acc, r, mods, colliders)
    FENCE_VERT = h
    try:
        return _emit_run(acc, r, {**mods, "fence_post": _taller(mods["fence_post"], h)}, colliders)
    finally:
        FENCE_VERT = FENCE_H0


def _emit_run(acc, r, mods, colliders):
    P = np.array(r["pts"], float)
    T, b, s = frames(P, r["side"])
    keep = keep_mask(s, r["gates"], r.get("gate_w"))
    typ = r["type"]
    WH = r.get("wall_h", WALL_H)  # a run's own wall height (the walls of the main straight and T1: 1.05 m, measured in the 2024 walk)
    if r.get("lead"):
        LEAD[0] = r["lead"]
    if r.get("sleeves"):
        sleeves(acc, P, b, s, r)
    if r.get("top_rail"):  # a thin white rail along the wall's top (pole lap s 310-500: the bright line on both walls)
        for i in range(len(P) - 1):
            if keep[i] and keep[i + 1]:
                acc.add(
                    "marshal_pit_white", *_rail(P[i] + UP * (WH + 0.03) + b[i] * 0.02, P[i + 1] + UP * (WH + 0.03) + b[i + 1] * 0.02, 0.035)
                )
    for x0, z0, x1, z1, hs, rad, mat in (
        r.get("slats") or []
    ):  # rails on the wall's face over one piece of it: the pale slatted panel and the low rail at T1's stand (pole lap s 410-450)
        i0, i1 = sorted(int(np.argmin(np.hypot(P[:, 0] - x, P[:, 2] - z))) for x, z in ((x0, z0), (x1, z1)))
        for i in range(i0, i1):
            for h in hs:
                acc.add(
                    mat,
                    *_rail(P[i] + UP * h - b[i] * (BOARD_OFF + 0.02 + rad), P[i + 1] + UP * h - b[i + 1] * (BOARD_OFF + 0.02 + rad), rad),
                )
    if r.get("start_cap") and not any(c.get("s") == 0.0 for c in r.get("caps", [])):  # footage: an orange TecPro at the start
        r = {**r, "caps": list(r.get("caps", [])) + [{"s": 0.0, "dir": -1, "mode": "extend"}]}
    if r.get("joint_start"):
        # (the 3-block stack stretched back over the neighbouring run's end, sideways / behind it) where a
        # run carries on from another on the same line (the board type changes), ONE orange block stands in the line at
        # the change, its face flush with the boards (2026 pole A043, A049)
        r = {**r, "caps": [c for c in r.get("caps", []) if c.get("s") != 0.0] + [{"s": 0.0, "dir": 1, "mode": "joint"}]}
    if typ == "tyre_wall_fence":
        # Shanghai's T1 outside: a tyre wall at the measured face (lower row of boards on it), the wall + debris
        # fence on its back edge (the banner row): two runs, one behind the other
        dd = r.get("tyre_depth", TYRE_DEPTH) + r.get("gap", 0.6)  # slim sleeved rows: tyre_depth / gap per run
        if r.get("wall_on_line"):
            # (the wall stepped 1.05 m back where the wall before it changed to
            # this run) the line is the WALL's, continuous with its neighbours; the sleeved row stands in front of it
            row, back = P - b * dd, P
        else:
            row, back = P, P + b * dd
        hang = (
            r.get("hang") == "fence"
        )  # (helicopter shots and pole lap of 2024) the second row hangs on the fence behind the tyres, not on their face
        if r.get("cover"):
            colliders.extend(cover_row(acc, r, row, b, s, back))
            emit_run(acc, {**r, "type": "none", "pts": row.tolist(), "boards": [], "banners": []}, mods, colliders)
        else:
            emit_run(
                acc,
                {**r, "type": "tyre_wall", "pts": row.tolist(), "banners": [], "two": bool(r.get("banners")) and not hang},
                mods,
                colliders,
            )
        emit_run(
            acc,
            {
                **r,
                "type": "guardrail_fence" if r.get("rear") == "rail" else "wall_fence",
                "pts": back.tolist(),
                "boards": [],
                "banners": r.get("banners", []) if hang else [],
                "caps": [],
                "start_cap": False,
                "joint_start": False,
                "back": [False] * len(back),
            },
            mods,
            colliders,
        )
        if hang:
            return
        if r.get("banners"):
            _, br, sr = frames(row, r["side"])
            for i0, i1 in runs_of(keep):
                upper_row(acc, row[i0:i1], br[i0:i1], sr[i0:i1], r["banners"], r.get("upper"))
        return
    if typ == "wall_fence" and r.get("fence_gap"):
        # (helicopter shots of 2024) the fence stands on its own posts `fence_gap` m behind the wall, the second row of boards hangs on it
        emit_run(acc, {**r, "type": "wall", "banners": [], "fence_gap": None}, mods, colliders)
        emit_run(
            acc,
            {
                **r,
                "type": "fence",
                "pts": (P + b * r["fence_gap"]).tolist(),
                "boards": [],
                "caps": [],
                "start_cap": False,
                "joint_start": False,
                "sleeves": None,
                "fence_gap": None,
            },
            mods,
            colliders,
        )
        return
    if typ == "fence":
        fence_line(acc, r, mods, P, T, b, s)
        colliders.append(P)
        return
    if typ == "cover_row":
        colliders.extend(cover_row(acc, r, P, b, s, np.array(r["against"], float), r.get("back_open", 0.0)))
        return
    if typ == "tecpro_run":
        # race-week TecPro in a printed sleeve (navy): nested blocks along the line, boards on their face
        import board_themes as BT

        n_ = max(1, int(round((s[-1] - s[0]) / 1.2)))
        st_ = (s[-1] - s[0]) / n_
        at = s[0] + st_ * (np.arange(n_) + 0.5)  # blocks spread evenly over the whole line
        place_module(
            acc,
            mods["tecpro_lean"],
            {"TecPro_Orange": f"tecprob_{r['boards'][0][6:]}" if r["boards"] and r["boards"][0][6:] in BT.BACK else "tecpro_navy"},
            P,
            T,
            b,
            s,
            at,
        )  # the sleeve has its boards' colour on every side
        boards(acc, P, b, s, r["boards"], 0.12, 1.10, 0.035, "board")
        colliders.append(P)
        return
    for i0, i1 in runs_of(keep):
        Pp, bp, sp = P[i0:i1], b[i0:i1], s[i0:i1]
        if typ in ("wall", "wall_fence"):
            prof = [(0.0, -0.05), (0.0, WH - CH), (CH, WH), (WALL_T - CH, WH), (WALL_T, WH - CH), (WALL_T, -0.05)]
            wk = {"old": "wall_old", "dark": "wall_dark", "grey": "wall_grey"}.get(r.get("wall_c"))
            if wk:  # (P62 / P66) old concrete: the top is bleached by the sun, the sides are darker
                L_ = _straighter(Pp, bp, sp, 0.006)
                for q in (prof[:2], prof[4:]):
                    sweep(acc, wk, *L_, q, 4.0, lambda k, e, q=q: 1 - max(q[k + e][1], 0) / WH, mid_a=WALL_T / 2)
                sweep(acc, wk + "_top", *L_, prof[1:5], 4.0, lambda k, e: 0.10 + 0.05 * (k + e), mid_a=WALL_T / 2)
            else:
                sweep(
                    acc,
                    "wall",
                    *_straighter(Pp, bp, sp, 0.006),
                    prof,
                    4.0,
                    lambda k, e, prof=prof: 0.015 if k in (1, 2, 3) else 1 - max(prof[k + e][1], 0) / WH,
                )
            for i, sg in ((0, -1), (-1, 1)):  # the wall's own ends: they were open, one looked into a hollow wall
                o, bb = Pp[i], bp[i]
                end_cap(
                    acc,
                    wk or "wall",
                    [
                        o + UP * -0.05,
                        o + bb * WALL_T + UP * -0.05,
                        o + bb * WALL_T + UP * (WH - CH),
                        o + bb * (WALL_T - CH) + UP * WH,
                        o + bb * CH + UP * WH,
                        o + UP * (WH - CH),
                    ],
                    T[i0 if i == 0 else i1 - 1] * sg,
                    ((0, 1), (WALL_T / 4, 1), (WALL_T / 4, 0.03), (WALL_T / 4 - 0.01, 0.015), (0.01, 0.015), (0, 0.03)),
                )
            for j in np.arange(np.ceil(sp[0] / BAY) * BAY, sp[-1], BAY):  # sealant joints on the face and the top
                i = np.searchsorted(sp, j)
                i = min(max(i, 1), len(sp) - 1)
                o = Pp[i] - bp[i] * 0.003
                t = T[i0 + i]
                acc.quad("sealant", o - t * 0.008, o + t * 0.008, o + t * 0.008 + UP * (WH - 0.02), o - t * 0.008 + UP * (WH - 0.02))
                o2 = Pp[i] + UP * (WH + 0.008)
                acc.quad(
                    "sealant",
                    o2 - t * 0.008,
                    o2 + t * 0.008,
                    o2 + t * 0.008 + bp[i] * (WALL_T - 0.03),
                    o2 - t * 0.008 + bp[i] * (WALL_T - 0.03),
                )
                if j + 1.6 < sp[-1]:  # drain slot at the foot of each bay
                    k2 = min(np.searchsorted(sp, j + 1.6), len(sp) - 1)
                    o3 = Pp[k2] - bp[k2] * 0.003
                    t2 = T[i0 + k2]
                    acc.quad("sealant", o3 - t2 * 0.11, o3 + t2 * 0.11, o3 + t2 * 0.11 + UP * 0.10, o3 - t2 * 0.11 + UP * 0.10)
            if r.get("strips"):
                strips(acc, Pp, bp, sp, len(r["id"]) + int(sp[-1]))
            elif r.get("tall") and r["boards"]:
                tall_boards(acc, Pp, bp, sp, r, BOARD_Z0, BOARD_OFF)
            else:
                two = (r.get("two") or r.get("banners")) and not r.get("upper")
                boards(
                    acc,
                    Pp,
                    bp,
                    sp,
                    r["boards"],
                    BOARD_Z0,
                    0.875 if two else min(WH - 0.03, (r.get("upper") or [9])[0] + 0.03),
                    BOARD_OFF,
                    "board",
                    L=2.86 if two else None,
                )  # an upper row that starts at 1.18 m stands on a full first row, no concrete between them; under a second row the first is lower: 0.86 m of it shows
            bkf = np.asarray(r.get("back", [False] * len(P)), bool)[i0:i1]  # a racing road behind it too (40 m): clad the back face
            for j0, j1 in runs_of(bkf):
                if sp[j1 - 1] - sp[j0] < BOARD_L + 0.6:
                    continue
                boards(acc, Pp[j0:j1] + bp[j0:j1] * WALL_T, -bp[j0:j1], sp[j0:j1], r["boards"], BOARD_Z0, WH - 0.03, BOARD_OFF, "board")
            if typ == "wall_fence" and r.get("fence") == "panel":
                panel_fence(acc, Pp, bp, sp, WH)
            elif (
                typ == "wall_fence" and r.get("low_posts")
            ):  # (T1-T2 from the air 2024) no tall fence: the second row of boards stands on short pale posts, one every `low_posts` m; without a second row the wall is bare
                if r.get("banners"):
                    z1 = (r.get("upper") or (0, 2.24))[1]
                    for Pq, bq, sq in _spans(Pp, bp, sp, r.get("upper_span")):
                        n_ = max(1, int(round((sq[-1] - sq[0] - 0.2) / r["low_posts"])))
                        for x in np.linspace(sq[0] + 0.1, sq[-1] - 0.1, n_ + 1):
                            i = min(max(int(np.searchsorted(sq, x)), 0), len(sq) - 1)
                            acc.add("galv", *_box(Pq[i] + bq[i] * 0.07 + UP * (WH - 0.02), bq[i], 0.12, z1 - WH + 0.05))
                        upper_row(acc, Pq, bq, sq, r["banners"], r.get("upper"))
            elif typ == "wall_fence":
                fp_, wr_ = {"dark": ("fpost_dark", "wire_dark"), "galv": ("fpost_galv", "wire")}.get(r.get("fence"), ("fpost", "wire"))
                ps = r.get("posts", POST_SPACING)
                at = post_places(r, sp, ps, i0 == 0, i1 == len(P))  # end posts where the fence stops (gates, ends)
                place_module(acc, mods["fence_post"], {"Post_Coated": fp_, "Galvanised": fp_}, Pp, T[i0:i1], bp, sp, at)
                fence_stays(acc, fp_, r, Pp, T[i0:i1], bp, (i0 == 0, i1 == len(P)), True)
                if r.get("guys"):
                    fence_guys(acc, "wire_dark", Pp, T[i0:i1], bp, sp, at, r["guys"])
                th = np.radians(EXT_ANG)
                r_ = 0.25
                prof = [(MESH_Y, WH), (MESH_Y, FENCE_VERT - 0.10)]
                for k in range(1, 5):
                    a = th * k / 4
                    prof.append((MESH_Y - r_ * (1 - np.cos(a)), FENCE_VERT - 0.10 + r_ * np.sin(a)))
                prof.append((prof[-1][0] - np.sin(th) * (EXT_LEN - 0.2), prof[-1][1] + np.cos(th) * (EXT_LEN - 0.2)))
                per = np.r_[0, np.cumsum(np.hypot(np.diff([p[0] for p in prof]), np.diff([p[1] for p in prof])))]
                sweep(
                    acc, "mesh", *_straighter(Pp, bp, sp, 0.012), prof, 1.0, lambda k, e, per=per: per[k + e]
                )  # v: metres round the profile (1 m tile)
                strands(acc, wr_, _straighter(Pp, bp, sp, 0.015), prof)
                if r.get("banners"):
                    # (the chord-per-bay banners dipped behind the curved mesh and read as dashes; the 2026 pole
                    # onboard v010/v013 shows one unbroken row) vinyl banners end to end, each a strip bending with the fence
                    for q in _spans(Pp, bp, sp, r.get("upper_span")):
                        upper_row(acc, *q, r["banners"], _under(r.get("upper")))
        elif typ in ("guardrail_fence", "guardrail"):
            # the back straight's spectator side (2026 pole onboard pg_073, ph_001): three galvanised W-beam rails
            # (0.31 m each, one above the other) on C-posts every 2 m, the debris fence on its own posts 0.5 m behind
            zs, rk = (
                GR_Z,
                r.get("rail") or ("rail_dark" if typ == "guardrail" else "rail"),
            )  # three broad beams from the grass up, ~1 m, thin dark gaps (pg_040, pg_066, pg_086)
            for zc in zs:
                prof = [
                    (0.06, zc - GR_H),
                    (0.0, zc - 0.118),
                    (0.0, zc - 0.068),
                    (0.042, zc - 0.02),
                    (0.042, zc + 0.02),
                    (0.0, zc + 0.068),
                    (0.0, zc + 0.118),
                    (0.06, zc + GR_H),
                ]  # the beams meet: one closed wall from both sides (sprint 2024 from the air, T6)
                sweep(acc, rk, *_straighter(Pp, bp, sp, 0.006), prof, 4.0, lambda k, e: 0.5, front=True)
            sweep(
                acc,
                "rail_lip",
                *_straighter(Pp, bp, sp, 0.006),
                [(0.055, zs[-1] + GR_H), (0.12, zs[-1] + GR_H)],
                4.0,
                lambda k, e: 0.5,
                mid_a=0.09,
            )  # its pale top edge
            for j in np.arange(sp[0] + 1.0, sp[-1] - 0.5, r.get("rail_ps", 2.0)):
                i = min(max(int(np.searchsorted(sp, j)), 0), len(sp) - 1)
                acc.add(rk, *_box(Pp[i] + bp[i] * 0.22, bp[i], 0.10, zs[-1] + 0.12))
            if r["boards"]:
                boards(acc, Pp, bp, sp, r["boards"], BOARD_Z0, 1.10, 0.02, "board")
                r.get("bare_back") or boards(acc, Pp, -bp, sp, ["plain_carbon"], BOARD_Z0, 1.10, -0.005, "banner")  # and their backs
            if typ == "guardrail":
                continue  # bare rails, no debris fence (inside T12-T13)
            Pf = Pp + bp * (
                r.get("apart") or GR_FENCE
            )  # apart: the posts stand in the grass, well behind the rail (sprint 2024 from the air)
            ps = r.get("posts", POST_SPACING)
            at = post_places(r, sp, ps, i0 == 0, i1 == len(P))
            fp_, wr_ = {"dark": ("fpost_dark", "wire_dark"), "galv": ("fpost_galv", "wire")}.get(r.get("fence"), ("fpost", "wire"))
            place_module(acc, mods["fence_post"], {"Post_Coated": fp_, "Galvanised": fp_}, Pf, T[i0:i1], bp, sp, at)
            th = np.radians(EXT_ANG)
            r_ = 0.25
            prof = [(MESH_Y, 0.02), (MESH_Y, FENCE_VERT - 0.10)]
            for k in range(1, 5):
                a = th * k / 4
                prof.append((MESH_Y - r_ * (1 - np.cos(a)), FENCE_VERT - 0.10 + r_ * np.sin(a)))
            prof.append((prof[-1][0] - np.sin(th) * (EXT_LEN - 0.2), prof[-1][1] + np.cos(th) * (EXT_LEN - 0.2)))
            per = np.r_[0, np.cumsum(np.hypot(np.diff([p[0] for p in prof]), np.diff([p[1] for p in prof])))]
            sweep(acc, "mesh", *_straighter(Pf, bp, sp, 0.012), prof, 1.0, lambda k, e, per=per: per[k + e])
            strands(acc, wr_, _straighter(Pf, bp, sp, 0.015), prof)
            if r.get("banners"):  # the second row on the fence that stands on rails (T8 outside, sprint 2024 from the air)
                for q in _spans(Pf, bp, sp, r.get("upper_span")):
                    upper_row(acc, *q, r["banners"], _under(r.get("upper")))
        elif typ == "tyre_wall":
            td = r.get("tyre_depth", TYRE_DEPTH)
            th_ = TYRE_H + r.get("lift", 0.0)
            prof = [(0.0, -0.05), (0.0, th_), (td, th_), (td, -0.05)]  # lift: two rows that share a corner do not lie in one plane
            # the belt wraps the face only: the top shows the tyres, the back the stacked treads
            bkey = {"black": "belt_black"}.get(r.get("belt"), "belt_green")
            tc = {"black": "", "mint": "_mint"}.get(
                r.get("tyre_c"), "_green"
            )  # 2024: the tyres of every wall round the lap painted green (helicopter shots of T1, T8-T13)
            _q = _straighter(Pp, bp, sp, 0.008)
            sweep(acc, bkey, *_q, prof[:2], 1.2, lambda k, e, prof=prof: 1 - max(prof[k + e][1], 0) / TYRE_H, mid_a=td / 2)
            sweep(acc, "tyre_top" + tc, *_q, prof[1:3], 1.86, lambda k, e: e * _rows(td))
            sweep(acc, "tyre_stack" + tc, *_q, prof[2:], 1.89, lambda k, e: float(e), mid_a=td / 2)
            for i, sg in ((0, -1), (-1, 1)):  # end caps: the last stack's treads
                o, bb = Pp[i], bp[i]
                c = [o + UP * -0.05, o + bb * td + UP * -0.05, o + bb * td + UP * TYRE_H, o + UP * TYRE_H]
                end_cap(acc, "tyre_stack" + tc, c, T[i0 + i if i == 0 else i1 - 1] * sg, ((0, 1), (td / 1.89, 1), (td / 1.89, 0), (0, 0)))
            at = np.arange(sp[0] + 0.3, sp[-1] - 0.2, 0.63)
            for zz in (0.30, 0.80):
                place_module(acc, mods["belt_rod"], {"Galvanised": "galv"}, Pp + UP * zz, T[i0:i1], bp, sp, at)
            if r.get("tall") and r["boards"]:
                tall_boards(acc, Pp, bp, sp, r, 0.05, 0.02)
            else:
                two = r.get("two") or r.get("banners")
                boards(acc, Pp, bp, sp, r["boards"], 0.05, 0.875 if two else 1.17, 0.02, "board", L=2.78 if two else None)
            if r.get("banners"):
                upper_row(
                    acc, Pp, bp, sp, r["banners"], r.get("upper")
                )  # the second row on a plain tyre wall (T8: pe_094-pf_012) was dropped
    # gates: two mesh leaves across each gap, at the face line, with posts
    for g, gw in zip(r["gates"], r.get("gate_w") or [GATE_W] * len(r["gates"])):
        if g - gw / 2 < s[0] or g + gw / 2 > s[-1]:
            continue
        hgt = FENCE_VERT if typ in ("wall_fence", "guardrail_fence") else 1.1  # a fence gate is fence height (no gap over it)
        i0, i1 = np.searchsorted(s, g - gw / 2), np.searchsorted(s, g + gw / 2)
        p, q = P[i0], P[min(i1, len(P) - 1)]
        for e in (p, q):
            acc.add("galv", *_box(e + UP * 0, b[i0], 0.12, hgt + 0.1))
        m = (p + q) / 2
        for a, c in ((p, m), (m, q)):
            acc.quad(
                "mesh",
                a + UP * 0.05,
                c + UP * 0.05,
                c + UP * hgt,
                a + UP * hgt,
                ((0, 0), (np.linalg.norm(c - a), 0), (np.linalg.norm(c - a), hgt), (0, hgt)),
            )
            for z in (0.05, hgt):  # the leaf's frame: top and bottom rails
                acc.add("galv", *_rail(a + UP * z, c + UP * z, 0.025))
    colliders.append(P)  # the whole line, gates closed
    # TecPro at exposed ends (barriers.py 'caps'): 3 nested blocks, nose towards the oncoming cars
    TP_L, TP_T, TP_PITCH = 1.50, 0.60, 1.20
    for cp in r.get("caps", []):
        j = int(np.clip(np.searchsorted(s, cp["s"]), 0, len(P) - 1))
        q = P[j]
        u = T[j] * cp["dir"]
        bb = b[j]
        Rm = np.stack([u, bb, UP], 1)
        line = []
        if cp["mode"] == "wrap":
            colliders.append(
                wrap_end(
                    acc,
                    q,
                    u,
                    bb,
                    cp.get("len", 2.2),
                    *((r.get("tyre_depth", TYRE_DEPTH) + 0.06, TYRE_H + 0.02, 0.04) if typ in ("tyre_wall", "none") else ()),
                )
            )
            continue
        if cp["mode"] == "wedge":
            colliders.append(wedge_end(acc, q, u, bb, cp.get("len", 5.5), H=WH))
            continue
        if r.get("cap_look") == "slots" and cp["mode"] in ("joint", "extend"):
            colliders.append(slot_end(acc, q + u * 0.02, u, bb))
            continue
        if cp["mode"] == "extend" and typ in ("tyre_wall", "none"):  # the last tyres of the row in an orange cloth
            td, th_ = r.get("tyre_depth", TYRE_DEPTH), TYRE_H + r.get("lift", 0.0)
            tc = {"black": "", "mint": "_mint"}.get(r.get("tyre_c"), "_green")
            Lc = cp.get("len", 1.5)
            s2 = float(s[j]) + cp["dir"] * np.linspace(0.0, Lc, 7)
            P2 = np.array([q + u * abs(x - float(s[j])) for x in s2])
            b2 = np.repeat(bb[None], 7, 0)
            sweep(acc, "tyre_top" + tc, P2, b2, s2, [(0.03, th_), (td, th_)], 1.86, lambda k, e: e * _rows(td), mid_a=td / 2)
            sweep(acc, "tyre_stack" + tc, P2, b2, s2, [(td, th_), (td, -0.05)], 1.89, lambda k, e: float(e), mid_a=td / 2)
            colliders.append(cloth_end(acc, q, u, bb, Lc, td, th_))
            continue
        for k in range(1 if cp["mode"] == "joint" else cp.get("n", 1)):  # one block, two where the footage shows a bigger one
            if cp["mode"] == "joint":
                o = q + u * (TP_L / 2 + 0.02) - bb * (TP_T / 2 - 0.05)  # in the line, just past the joint
            elif cp["mode"] == "extend":
                o = (
                    q + u * (TP_T / 2 + 0.03 + k * 0.63) + bb * (TP_L / 2 - 0.08)
                )  # across the wall's end, its narrow side to the track (sprint and race 2024 from the air: T8, T14)
            else:
                o = q - u * (TP_L / 2 - 0.30 + k * TP_PITCH) - bb * TP_T  # in front of the wall, up to the edge
            for kk, (V, Nn, UV, F, mat) in mods["tecpro_block"].items():
                if cp["mode"] == "extend":
                    Rm = np.stack([bb, -u, UP], 1)
                acc.add(
                    "tecpro_amber" if r.get("cap_c") == "amber" else "tecpro",
                    V @ Rm.T + o,
                    Nn @ Rm.T,
                    UV * np.array([1, -1]) + np.array([0, 1]),
                    F[:, ::-1] if np.linalg.det(Rm) < 0 else F,
                )
            line += [o - u * 0.3, o + u * 0.15] if cp["mode"] == "extend" else [o - u * TP_L / 2, o + u * (TP_L / 2 - 0.3)]
        colliders.append(np.array(line))


def cover_row(acc, r, P, b, s, B, hang=0.0, H=1.17, step=0.5):
    """a row of tyres under green tarpaulins (qualifying 2024 from the air): boards on its face, the loose cloth over the top as far as the wall behind it (B: a line along that wall), hanging to the ground
    where nothing stands behind (`hang` metres from the start, or all of it for True) and over the open ends"""
    from scipy.ndimage import gaussian_filter as G

    d = np.linspace(s[0], s[-1], max(int((s[-1] - s[0]) / step), 2) + 1)
    at = lambda X: np.stack([np.interp(d, s, X[:, j]) for j in range(3)], 1)
    F_ = at(P)
    n = len(d)
    lb = np.r_[0, np.cumsum(np.linalg.norm(np.diff(B, axis=0), axis=1))]
    t = np.linspace(0, lb[-1], int(lb[-1] / 0.1) + 2)
    Bf = np.stack([np.interp(t, lb, B[:, j]) for j in range(3)], 1)
    K_ = Bf[[int(np.argmin(np.hypot(*(Bf[:, [0, 2]] - q[[0, 2]]).T))) for q in F_]]
    w = np.linalg.norm((K_ - F_)[:, [0, 2]], axis=1)
    c = np.array([0.0, 0.035, 0.16, 0.34, 0.52, 0.70, 0.86, 1.0])
    rng = np.random.default_rng(int(1000 * abs(P[0, 0])) % 9973)
    g = G(rng.normal(size=(n, 24)), (1.3, 2.6))
    g2 = G(rng.normal(size=(n, 24)), (5.0, 5.0))
    g = (g / g.std() * 0.022 + g2 / g2.std() * 0.020)[:, np.linspace(2, 21, len(c)).astype(int)]
    fade = np.array([0.0, 0.35, 1, 1, 1, 1, 0.8, 0.3]) * np.clip(w / 1.2, 0, 1)[:, None]
    z = H + g * fade
    z[:, 0] = H - 0.045
    Q = F_[:, None] + (K_ - F_)[:, None] * c[None, :, None]
    Q[..., 1] += z
    UV = np.stack([np.repeat(d[:, None] / 3.0, len(c), 1), w[:, None] * c[None] / 3.0], -1)

    def sheet(X, uv, out):
        a, m = X.shape[:2]
        e0, e1 = np.gradient(X, axis=0), np.gradient(X, axis=1)
        N = np.cross(e0, e1)
        N /= np.linalg.norm(N, axis=2, keepdims=True) + 1e-9
        sg = -1.0 if (N * out).sum() < 0 else 1.0
        i, j = np.meshgrid(np.arange(a - 1), np.arange(m - 1), indexing="ij")
        k = (i * m + j).ravel()
        T = np.r_[np.c_[k, k + m, k + m + 1], np.c_[k, k + m + 1, k + 1]]
        acc.add("tarp", X.reshape(-1, 3), (N * sg).reshape(-1, 3), uv.reshape(-1, 2), T if sg > 0 else T[:, ::-1])

    def hung(X, Z, u, out, b=1.0):  # a cloth hanging straight down from a line at the heights Z
        h = np.array([1.0, 0.5, 0.0])
        Y = np.repeat(X[:, None], 3, 1).copy()
        Y[..., 1] = X[:, None, 1] + (Z[:, None] + 0.05) * h - 0.05
        Y += np.asarray(out)[:, None] * (b * np.array([0, 0.02, 0.05]) * (1 + np.sin(u * 7.0)[:, None]))[..., None]
        sheet(Y, np.stack([np.repeat(u[:, None] / 3.0, 3, 1), 1 - Y[..., 1] / 3.0 + X[:, None, 1] / 3.0], -1), np.asarray(out)[:, None])

    ob = np.stack([np.interp(d, s, b[:, j]) for j in range(3)], 1)
    sheet(Q, UV, UP)
    hung(F_, z[:, 0], d, -ob, 0.0)
    h_ = n if hang is True else int(np.searchsorted(d - d[0], hang)) + 1
    if h_ > 2:
        hung(K_[:h_], z[:h_, -1], d[:h_], ob[:h_])
    for i, sg in ((0, -1), (-1, 1)):
        if w[i] > 0.3:
            t_ = (F_[1] - F_[0]) if i == 0 else (F_[-1] - F_[-2])
            t_ = t_ / np.linalg.norm(t_) * sg
            hung(Q[i] - UP * z[i][:, None], z[i], w[i] * c, np.repeat(t_[None], len(c), 0))
    cuts = [s[0]] + [v for u, g_ in r.get("breaks", []) for v in (s[0] + u - g_ / 2, s[0] + u + g_ / 2)] + [s[-1]]
    for a, e in zip(cuts[::2], cuts[1::2]):  # the boards, broken where the green shows between them
        q = np.r_[a, s[(s > a + 0.02) & (s < e - 0.02)], e]
        I_ = lambda X: np.stack([np.interp(q, s, X[:, j]) for j in range(3)], 1)
        boards(acc, I_(P), I_(b), q, r["boards"], 0.05, 1.12, 0.035, "board")
    return [P] + ([np.array([F_[0], K_[0]])] if w[0] > 0.3 else []) + ([K_[:h_]] if h_ > 2 else [])


def slot_end(acc, q, u, bb, L_=1.12, W_=0.72, H=1.06, off=0.05):
    """the orange block at a wall's end before Turn 1: three rows one on the other, each with a long dark slot in its face that is open towards the wall (pole lap s 380, 540, 550); a little lower than the boards"""
    h = H / 3
    gap = 0.022
    P = lambda x, y, z: q + u * x + bb * (y - off) + UP * z

    def quad(key, a, b_, c, d, out):
        acc.quad(key, *((a, b_, c, d) if float(np.cross(b_ - a, d - a) @ out) > 0 else (b_, a, d, c)))

    def rect(key, x0, x1, z0, z1, y, out):
        quad(key, P(x0, y, z0), P(x1, y, z0), P(x1, y, z1), P(x0, y, z1), out)

    for k in range(3):
        z0, z1 = k * h + (gap if k else 0.0), (k + 1) * h
        s0, s1 = z0 + 0.115, z1 - 0.075
        x0, x1, c_, r_ = 0.04, 0.68, 0.05, 0.085  # the slot, the chamfer of the free end, how deep the slot is
        for y, yi, out in ((0.0, r_, -bb), (W_, W_ - r_, bb)):
            rect("tecpro", 0.0, L_ - c_, z0, s0, y, out)
            rect("tecpro", 0.0, L_ - c_, s1, z1, y, out)
            rect("tecpro", 0.0, x0, s0, s1, y, out)
            rect("tecpro", x1, L_ - c_, s0, s1, y, out)
            rect("tecpro_slot", x0, x1, s0, s1, yi, out)
            quad("tecpro", P(x0, y, s0), P(x1, y, s0), P(x1, yi, s0), P(x0, yi, s0), UP)
            quad("tecpro_slot", P(x0, y, s1), P(x1, y, s1), P(x1, yi, s1), P(x0, yi, s1), -UP)
            quad("tecpro_slot", P(x1, y, s0), P(x1, yi, s0), P(x1, yi, s1), P(x1, y, s1), -u)
            quad("tecpro_slot", P(x0, y, s0), P(x0, yi, s0), P(x0, yi, s1), P(x0, y, s1), u)
            ye = y + (c_ if y == 0.0 else -c_)
            quad("tecpro", P(L_ - c_, y, z0), P(L_, ye, z0), P(L_, ye, z1), P(L_ - c_, y, z1), out + u)
        quad("tecpro", P(L_, c_, z0), P(L_, W_ - c_, z0), P(L_, W_ - c_, z1), P(L_, c_, z1), u)
        quad("tecpro", P(0, 0, z0), P(0, W_, z0), P(0, W_, z1), P(0, 0, z1), -u)
        if k:
            quad(
                "tecpro_slot",
                P(0.02, 0.02, z0 - gap / 2),
                P(L_ - 0.03, 0.02, z0 - gap / 2),
                P(L_ - 0.03, W_ - 0.02, z0 - gap / 2),
                P(0.02, W_ - 0.02, z0 - gap / 2),
                UP,
            )
        quad("tecpro", P(0, 0, z1), P(L_ - c_, 0, z1), P(L_ - c_, W_, z1), P(0, W_, z1), UP)
        quad("tecpro", P(L_ - c_, 0, z1), P(L_, c_, z1), P(L_, W_ - c_, z1), P(L_ - c_, W_, z1), UP)
    return np.array([q - bb * off, q + u * L_ - bb * off])


def wrap_end(acc, q, u, bb, L_, W_=0.95, H=1.10, off=0.05, r_=0.24, n=6):
    """a wall's end as it stands in race week: a bundle of tyres in one smooth orange cover with four straps (track tour 2026 8:48; pole lap s 5410-5420), its face flush with the boards,
    round corners at the free end; q = the wall's end, u = on along the line, bb = away from the track"""
    ring = [(0.0, -off)]
    ring += [(L_ - r_ + r_ * np.sin(a), -off + r_ - r_ * np.cos(a)) for a in np.linspace(0, np.pi / 2, n)]
    ring += [(L_ - r_ + r_ * np.cos(a), W_ - off - r_ + r_ * np.sin(a)) for a in np.linspace(0, np.pi / 2, n)]
    ring += [(0.0, W_ - off)]
    R = np.array(ring)
    d = np.gradient(R, axis=0)
    d /= np.linalg.norm(d, axis=1, keepdims=True) + 1e-9
    nn = np.stack([d[:, 1], -d[:, 0]], 1)
    nn[0], nn[1], nn[-1], nn[-2] = (0, -1), (0, -1), (0, 1), (0, 1)
    c = np.r_[0, np.cumsum(np.linalg.norm(np.diff(R, axis=0), axis=1))]
    z = [0.03, 0.06]
    z += [0.06 + (H - 0.14) * k / 12 for k in range(1, 13)]
    z += [H - 0.03, H]
    ins = [0.03, 0.0] + [0.0, 0.0, 0.018] * 4 + [0.03, 0.10]
    ins[13] = 0.0
    V = np.array([[q + u * (x - nn_[0] * i_) + bb * (y - nn_[1] * i_) + UP * h for (x, y), nn_ in zip(R, nn)] for h, i_ in zip(z, ins)])
    m_, k_ = V.shape[:2]
    dz = np.gradient(np.array(ins)) / np.gradient(np.array(z))
    N = np.array([[u * nn_[0] + bb * nn_[1] + UP * float(np.clip(g, -0.6, 2.0)) for nn_ in nn] for g in dz])
    N /= np.linalg.norm(N, axis=2, keepdims=True)
    i = np.arange(m_ * k_).reshape(m_, k_)
    a, b_, e, f = i[:-1, :-1].ravel(), i[:-1, 1:].ravel(), i[1:, 1:].ravel(), i[1:, :-1].ravel()
    F = np.r_[np.c_[a, b_, e], np.c_[a, e, f]]
    v = V.reshape(-1, 3)
    g = np.cross(v[F[:, 1]] - v[F[:, 0]], v[F[:, 2]] - v[F[:, 0]])
    F = F[:, ::-1] if (g * N.reshape(-1, 3)[F].mean(1)).sum() < 0 else F
    uv = np.stack(np.broadcast_arrays(c[None] / 2.0, np.array(z)[:, None] / 2.0), -1).reshape(-1, 2)
    acc.add("wrap", v, N.reshape(-1, 3), uv, F)
    top = V[-1]
    o = top.mean(0)
    k = len(top)
    T_ = np.r_[top, o[None]]
    F = np.array([[j, (j + 1) % k, k] for j in range(k)])
    g = np.cross(T_[F[:, 1]] - T_[F[:, 0]], T_[F[:, 2]] - T_[F[:, 0]])
    F = F[:, ::-1] if g[:, 1].sum() < 0 else F
    acc.add("wrap", T_, np.repeat(UP[None], k + 1, 0), np.zeros((k + 1, 2)), F)
    bk = [q + bb * (W_ - off), q - bb * off]
    lo, hi = [p + UP * 0.03 for p in bk], [p + UP * H for p in bk]
    acc.quad("wrap", lo[0], lo[1], hi[1], hi[0])
    for h in (0.33, 0.58, 0.83):  # the straps' pale ends on the face
        for x in (0.10, L_ - r_ - 0.12):
            p = q + u * x - bb * (off + 0.006) + UP * h
            s_ = u * 0.075
            w = UP * 0.012
            Q_ = (p - s_ - w, p + s_ - w, p + s_ + w, p - s_ + w)
            Q_ = Q_ if float(np.cross(Q_[1] - Q_[0], Q_[3] - Q_[0]) @ -bb) > 0 else (Q_[1], Q_[0], Q_[3], Q_[2])
            acc.quad("wrap_tie", *Q_)
    return np.array([q, q + u * (L_ - 0.1)])


def cloth_end(acc, q, u, bb, L_, W_, H, off=0.035, r_=0.16):
    """the end of a tyre row (sprint and race 2024 from the air, T6 to T16): an orange cloth round the last metre and a half, on the face and the open end, tied over the top edge; the green tyres show on top.
    q = where the plain row stops, u = on along the line, bb = away from the track"""
    ring = (
        [(x, -off) for x in np.linspace(0.0, L_ - r_, 9)]
        + [(L_ - r_ + r_ * np.sin(a), -off + r_ - r_ * np.cos(a)) for a in np.linspace(0, np.pi / 2, 5)[1:]]
        + [(L_, y) for y in np.linspace(r_ - off, W_ - 0.10, 9)[1:]]
        + [(L_ - 0.05, W_ + 0.02), (L_ - 0.22, W_ + off)]
    )
    R = np.array(ring)
    d = np.gradient(R, axis=0)
    d /= np.linalg.norm(d, axis=1, keepdims=True) + 1e-9
    nn = np.stack([d[:, 1], -d[:, 0]], 1)
    c = np.r_[0, np.cumsum(np.linalg.norm(np.diff(R, axis=0), axis=1))]
    z = np.r_[0.02, np.linspace(0.12, H - 0.10, 6), H - 0.02, H + 0.025, H + 0.03]
    k = len(z)
    ins = np.r_[-0.01, np.zeros(6), 0.012, 0.05, 0.15]
    rng = np.random.default_rng(int(abs(q[0]) * 977 + abs(q[2]) * 131) % 99991)
    f = np.stack(
        [
            np.interp(c, np.linspace(0, c[-1], 13), rng.normal(size=13)) * 0.010
            + np.interp(c, np.linspace(0, c[-1], 31), rng.normal(size=31)) * 0.007
            for _ in range(3)
        ]
    )
    w = np.stack([np.interp(np.arange(k), (0, k / 2, k - 1), f[:, i]) for i in range(len(c))], 1)
    w[-1] *= 2.5  # the cloth's folds
    V = (
        q
        + u * (R[None, :, 0] - nn[None, :, 0] * ins[:, None] + nn[None, :, 0] * w)[..., None]
        + bb * (R[None, :, 1] - nn[None, :, 1] * ins[:, None] + nn[None, :, 1] * w)[..., None]
        + UP * z[:, None, None]
    )
    e0, e1 = np.gradient(V, axis=0), np.gradient(V, axis=1)
    N = np.cross(e0, e1)
    N /= np.linalg.norm(N, axis=2, keepdims=True) + 1e-9
    out = u * nn[:, :1] + bb * nn[:, 1:]
    N *= -1.0 if (N[1:6] * out[None]).sum() < 0 else 1.0
    i = np.arange(k * len(R)).reshape(k, -1)
    a, b_, e, g = i[:-1, :-1].ravel(), i[:-1, 1:].ravel(), i[1:, 1:].ravel(), i[1:, :-1].ravel()
    F = np.r_[np.c_[a, b_, e], np.c_[a, e, g]]
    v = V.reshape(-1, 3)
    t = np.cross(v[F[:, 1]] - v[F[:, 0]], v[F[:, 2]] - v[F[:, 0]])
    F = F[:, ::-1] if (t * N.reshape(-1, 3)[F].mean(1)).sum() < 0 else F
    acc.add("wrap", v, N.reshape(-1, 3), np.stack(np.broadcast_arrays(c[None] / 2.0, z[:, None] / 2.0), -1).reshape(-1, 2), F)
    return np.array([q, q + u * (L_ - 0.05)])


def wedge_end(acc, q, u, bb, L_, W_=0.44, H=WALL_H, off=0.05):
    """the pit wall's end past the pit exit: one smooth red ramp that falls to the ground (track walk 24-27 s)"""
    x = np.linspace(0.0, 1.0, 13)
    z = 0.05 + (H - 0.05) * (1 - x)
    F_ = [q + u * (a * L_) - bb * off for a in x]
    K_ = [q + u * (a * L_) + bb * (W_ - off) for a in x]

    def quad(a, b_, c, d, out):
        acc.quad("wedge", *((a, b_, c, d) if float(np.cross(b_ - a, d - a) @ out) > 0 else (b_, a, d, c)))

    for i in range(12):
        quad(F_[i], F_[i + 1], F_[i + 1] + UP * z[i + 1], F_[i] + UP * z[i], -bb)
        quad(K_[i], K_[i + 1], K_[i + 1] + UP * z[i + 1], K_[i] + UP * z[i], bb)
        quad(F_[i] + UP * z[i], F_[i + 1] + UP * z[i + 1], K_[i + 1] + UP * z[i + 1], K_[i] + UP * z[i], UP)
    quad(F_[-1], K_[-1], K_[-1] + UP * z[-1], F_[-1] + UP * z[-1], u)
    quad(F_[0], K_[0], K_[0] + UP * H, F_[0] + UP * H, -u)
    return np.array([q, q + u * (L_ * 0.8)])


def _box(o, b, w, h):
    t = np.cross(UP, b)
    hw = w / 2
    ring = [o - t * hw - b * hw, o + t * hw - b * hw, o + t * hw + b * hw, o - t * hw + b * hw]
    V, N, UV, F = [], [], [], []
    if np.cross(ring[1] - ring[0], ring[2] - ring[1]) @ UP < 0:
        ring = ring[::-1]
    for k in range(4):  # the faces look outwards (they were inside out)
        a, c = ring[(k + 1) % 4], ring[k]
        n = np.cross(c - a, UP)
        n /= np.linalg.norm(n)
        a, c, n = (a, c, n) if n @ ((a + c) / 2 - o) > 0 else (c, a, -n)
        base = len(V)
        V += [a, c, c + UP * h, a + UP * h]
        N += [n] * 4
        UV += [(0, 0), (1, 0), (1, 1), (0, 1)]
        F += [[base, base + 1, base + 2], [base, base + 2, base + 3]]
    return np.array(V), np.array(N), np.array(UV, float), np.array(F)


def _rail(a, c, r):
    e = c - a
    e /= np.linalg.norm(e)
    n1 = np.cross(e, UP)
    V, N, UV, F = [], [], [], []
    for k, (d0, d1) in enumerate(((UP, n1), (n1, -UP), (-UP, -n1), (-n1, UP))):
        base = len(V)
        V += [a + d0 * r, c + d0 * r, c + d1 * r, a + d1 * r]
        nn = d0 + d1
        nn /= np.linalg.norm(nn)
        N += [nn] * 4
        UV += [(0, 0), (1, 0), (1, 1), (0, 1)]
        F += [[base, base + 2, base + 1], [base, base + 3, base + 2]]
    return np.array(V), np.array(N), np.array(UV, float), np.array(F)


def _png(path, size=None):
    # the packed texture is kept until its source image changes
    st = Path(path).stat()
    kept = V2 / "out/png_cache" / f"{Path(path).stem}_{size[0] if size else 0}x{size[1] if size else 0}_{st.st_size}_{st.st_mtime_ns}.png"
    if kept.exists():
        return kept.read_bytes()
    im = Image.open(path)
    if size:
        im = im.convert("RGBA" if im.mode in ("RGBA", "LA") else "RGB").resize(size, Image.LANCZOS)
    import io

    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    kept.parent.mkdir(parents=True, exist_ok=True)
    for f in kept.parent.glob(f"{Path(path).stem}_{size[0] if size else 0}x{size[1] if size else 0}_*.png"):
        f.unlink()
    kept.write_bytes(buf.getvalue())
    return buf.getvalue()


def site_nets(acc):
    """the chain-link of the low fences that stand with the buildings (foot of the bank outside T5 to T8, the yard's rim inside T8): drawn here because this file can leave its shadow out; as part of the buildings it cast a solid band"""
    import bankside, yard_tip, frame as FR

    class B:
        local = staticmethod(lambda p: np.asarray(p, float))
        ground = staticmethod(lambda x, y: float(FR.height(np.array([[x, y]], float))[0]))

    class M_:
        nets = True

        def prism(s, *a, **k):
            pass

        def grid(s, k, P, uv, flip=False):
            if k != "bfmesh":
                return
            n = len(P)
            V = np.asarray(P, float).reshape(-1, 3)
            V = np.c_[V[:, 0], V[:, 2], -V[:, 1]]
            t = np.gradient(np.asarray(P, float)[:, 0, :2], axis=0)
            t /= np.linalg.norm(t, axis=1, keepdims=True)
            N = np.repeat(np.c_[-t[:, 1], 0 * t[:, 0], -t[:, 0]], 2, axis=0)
            i = np.arange(n - 1) * 2
            acc.add("mesh", V, N, np.asarray(uv, float).reshape(-1, 2), np.r_[np.c_[i, i + 2, i + 3], np.c_[i, i + 3, i + 1]])

    bankside.foot_fence(B, M_())
    [yard_tip.mesh_fence(B, M_(), *f) for f in yard_tip.FENCES]
    __import__("station").mesh_fence(B, M_())


def emit(w):
    """build every run, write the meshes through build3d's writer `w`; returns the collider polylines"""
    lines = json.loads((V2 / "out/barrier_lines.json").read_text())
    mods = {k: load_module(k) for k in ("fence_post", "belt_rod", "tecpro_block")}
    mods["tecpro_lean"] = load_module("tecpro_block", 140, 0.02)  # the sleeved rows: boards cover their whole face, only top and back show
    acc, colliders = Acc(), []
    import board_themes as BT, brand_kit as BK

    BK.render([(str(BRAND / f"lc_theme_{k}.png"), BT.art(k, BK.badge, BK.DEFS)) for k in BT.THEMES if k not in ("wing", "mural")])
    fenced = [(r["id"], np.array(r["pts"], float)[:, [0, 2]]) for r in lines if "fence" in r["type"]]
    for r in lines:
        if "fence" in r["type"]:
            r["free"] = tuple(
                all(np.linalg.norm(q - np.array(r["pts"], float)[i][[0, 2]], axis=1).min() > 1.6 for k_, q in fenced if k_ != r["id"])
                or bool((r.get("brace") or (0, 0))[i])
                for i in (0, -1)
            )
            r["free"] = tuple(
                f_ and (r.get("brace") or (0, 0))[i] != -1 for i, f_ in zip((0, -1), r["free"])
            )  # brace: 1 = struts there although another fence stands near, -1 = none
        for k in ("boards", "banners"):
            if r.get(k):
                r[k] = BT.of(r["id"], r[k])
        emit_run(acc, r, mods, colliders)
    import marshal_posts

    marshal_posts.emit(acc)  # the FIA posts: the game's marshals + flag panels stand there
    import braking_boards

    braking_boards.emit(acc)  # braking-distance boards, placed by hand from the onboards
    import gantries

    gantries.emit(acc)  # overhead gantries, free-standing panels
    import pitwall

    pitwall.emit(acc)  # the walkway and the team stands behind the pit wall
    tex = lambda p, sz=None, repeat=False: w.texture(_png(p, sz), repeat=repeat)
    wc_, wn_ = tex(TEX / "wall_low.png"), tex(TEX / "wall_low_normal.png")
    M = {
        "wall": w.material("Kit_Wall_Concrete", (0.86, 0.86, 0.86), 0.88, tex=wc_, normal=wn_),
        "wall_old": w.material(
            "Kit_Wall_Concrete_Old", (0.36, 0.330, 0.275), 0.93, tex=wc_, normal=wn_
        ),  # the walls inside the back straight: old stained concrete (walk 740-830)
        "wall_dark": w.material("Kit_Wall_Concrete_Dark", (0.125, 0.123, 0.106), 0.95, tex=wc_, normal=wn_),
        "wall_dark_top": w.material(
            "Kit_Wall_Concrete_DarkTop", (0.20, 0.196, 0.172), 0.95, tex=wc_, normal=wn_
        ),  # the walls behind the tyres at T5-T6, seen from the bank: black with weather
        "wall_grey": w.material("Kit_Wall_Concrete_Grey", (0.255, 0.240, 0.205), 0.95, tex=wc_, normal=wn_),
        "wall_grey_top": w.material(
            "Kit_Wall_Concrete_GreyTop", (0.33, 0.315, 0.27), 0.95, tex=wc_, normal=wn_
        ),  # behind the deep tyre rows from T5 to T6 (sprint 2024 from the air)
        "wall_old_top": w.material("Kit_Wall_Concrete_OldTop", (0.56, 0.525, 0.445), 0.93, tex=wc_, normal=wn_),
        "sealant": w.material("Kit_Sealant", (0.035, 0.035, 0.04), 0.85),
        "post": w.material("Kit_Post_Coated", (0.13, 0.135, 0.14), 0.7, metal=0.2),
        # (rails, cables and posts in mirror-like galvanised steel picked up the sky as blue dashes) dull
        # the fences' own posts and cables: mid grey (pg_054-070), and they cast no shadow: the shadow map cannot hold
        # anything that thin and drew rows of dots on the grass
        "fpost": w.material("Kit_Fence_Post", (0.128, 0.125, 0.115), 0.85, metal=0.0),
        "wire": w.material("Kit_Fence_Cable", (0.085, 0.084, 0.078), 0.88, metal=0.0, double=True),
        "fpost_galv": w.material(
            "Kit_Fence_Post_Galv", (0.36, 0.355, 0.34), 0.6, metal=0.35
        ),  # the bare zinc posts along the T15 stand (walk 916-956 s)
        "fpost_dark": w.material("Kit_Fence_Post_Dark", (0.150, 0.138, 0.118), 0.85, metal=0.0),
        "wire_dark": w.material("Kit_Fence_Cable_Dark", (0.066, 0.063, 0.056), 0.88, metal=0.0, double=True),
        "fsteel": w.material("Kit_Fence_Steel", (0.27, 0.275, 0.28), 0.55, metal=0.2),
        "fspeak": w.material("Kit_Speaker", (0.018, 0.018, 0.02), 0.8),
        "fgrid": w.material(
            "Kit_Fence_Grid", (0.42, 0.43, 0.44), 0.7, tex=tex(TEX / "weldgrid.png", repeat=True), metal=0.0, alpha="BLEND", double=True
        ),
        "galv": w.material("Kit_Galvanised", (0.50, 0.51, 0.52), 0.62, metal=0.35),
        "band_dark": w.material("Kit_Wall_Band_Dark", (0.082, 0.087, 0.097), 0.86, metal=0.0),
        "rail_dark": w.material("Kit_Guardrail_Dark", (0.122, 0.119, 0.112), 0.78, metal=0.0, double=True),
        "rail_old": w.material(
            "Kit_Guardrail_Old", (0.205, 0.192, 0.168), 0.78, metal=0.0, double=True
        ),  # weathered rails at T10 and T11 (sprint 2024 from the air)
        "rail": w.material("Kit_Guardrail", (0.46, 0.45, 0.42), 0.70, metal=0.15, double=True),
        "rail_lip": w.material("Kit_Guardrail_Lip", (0.40, 0.395, 0.36), 0.75, metal=0.0, double=True),
        # (the blended mesh read as an opaque light veil, a white wall at distance; footage: nearly invisible
        # beyond ~20 m) cut-out wires: crisp close up, gone with the mip levels at distance, as the real fence
        "mesh": w.material(
            "Kit_ChainLink", (0.095, 0.095, 0.085), 0.9, tex=tex(TEX / "chainlink.png", repeat=True), metal=0.0, alpha="BLEND", double=True
        ),  # (tested in the game renderer: MASK 0.45 vanished past a few m, 0.15 shimmered; BLEND = the faint veil of the onboard)
        "grime": w.material("Kit_Grime", (1, 1, 1), 0.8, tex=tex(TEX / "grime.png"), metal=0.0, alpha="BLEND"),
        "belt": w.material("Kit_Belt", (0.78, 0.86, 1.0), 0.72, tex=tex(TEX / "belt.png")),
        "belt_green": w.material("Kit_Belt_Green", (0.30, 0.72, 0.42), 0.72, tex=tex(TEX / "belt.png")),  # T2 tip (2026: green belts)
        "belt_black": w.material("Kit_Belt_Black", (0.16, 0.16, 0.17), 0.75, tex=tex(TEX / "belt.png")),
        "tyre_top": w.material("Kit_TyreTop", (1, 1, 1), 0.88, tex=tex(TEX / "tyre_top.png", repeat=True)),
        "tyre_stack": w.material("Kit_TyreStack", (1, 1, 1), 0.86, tex=tex(TEX / "tyre_stack.png")),
        "tarp": w.material("Kit_Tarpaulin_Green", (0.72, 0.72, 0.70), 0.62, tex=tex(TEX / "tarp_green.png", repeat=True)),
        "tyre_top_mint": w.material("Kit_TyreTop_Mint", (1, 1, 1), 0.8, tex=tex(TEX / "tyre_top_mint.png", repeat=True)),
        "tyre_stack_mint": w.material(
            "Kit_TyreStack_Mint", (0.55, 0.42, 0.50), 0.8, tex=tex(TEX / "tyre_stack_mint.png")
        ),  # paler paint on the tyres of T14 and T15 (race 2024 from the air)
        "tyre_top_green": w.material("Kit_TyreTop_Green", (1, 1, 1), 0.8, tex=tex(TEX / "tyre_top_green.png", repeat=True)),
        "tyre_stack_green": w.material(
            "Kit_TyreStack_Green", (0.55, 0.42, 0.50), 0.8, tex=tex(TEX / "tyre_stack_green.png")
        ),  # the sleeved low barrier
        "tecpro_navy": w.material("Kit_TecPro_Navy", (0.09, 0.13, 0.33), 0.75),
        "tecpro_amber": w.material(
            "Kit_TecPro_Amber", (1, 1, 1), 0.75, tex=tex(TEX / "tecpro_amber.png")
        ),  # T11 and the back straight (pg_003, pg_082)
        "wrap": w.material("Kit_Wall_End_Cover", (0.62, 0.115, 0.022), 0.62),
        "wedge": w.material("Kit_Wall_End_Ramp", (0.62, 0.045, 0.030), 0.6),
        "wrap_tie": w.material("Kit_Wall_End_Tie", (0.62, 0.60, 0.56), 0.7),
        "tecpro_slot": w.material("Kit_TecPro_Slot", (0.20, 0.045, 0.008), 0.8),
        "tecpro": w.material("Kit_TecPro_Orange", (0.94, 0.74, 1.0), 0.75, tex=tex(TEX / "tecpro_orange.png")),
        # marshal posts: the names carry "Marshal_Post" (the game's POST_RE finds the posts by material name)
        "marshal_pit_deck": w.material("Kit_Pit_Deck", (0.36, 0.355, 0.34), 0.9),
        "marshal_pit_body": w.material("Kit_Pit_Body", (0.028, 0.030, 0.034), 0.55, metal=0.2),
        "marshal_pit_screen": w.material("Kit_Pit_Screen", (0.012, 0.016, 0.024), 0.18),
        "marshal_pit_lamp": w.material("Kit_Pit_Lamp", (0.05, 0.85, 0.25), 0.4),
        "marshal_pit_green": w.material("Kit_Pit_Green", (0.02, 0.20, 0.09), 0.5),
        "marshal_pit_white": w.material("Kit_Pit_White", (0.62, 0.63, 0.64), 0.5),
        "marshal_pit_grey": w.material("Kit_Pit_Grey", (0.16, 0.17, 0.18), 0.5),
        "marshal_post": w.material("Marshal_Post_Pole", (0.12, 0.12, 0.13), 0.6, metal=0.5),
        # the post's digital flag panel: the game lights a circuit's own panels (flag-panels.ts LIGHT_RE "FIADigiFlag")
        # and then plants no panels of its own on poles (which stood in the run-off)
        "marshal_light": w.material("FIADigiFlag", (0.03, 0.03, 0.035), 0.3),
    }  # Shanghai's blue-grey belts
    _gc = sorted({key.split("_", 1)[1] for key in acc.d if key.startswith("gantry_") and key not in ("gantry_foot", "gantry_leg")})
    for c in _gc:
        px_ = {"led": (3072, 256), "startback": (2304, 144), "greenwide": (3072, 138)}.get(c) or (
            int(BT.PX_H * BT.THEMES[c][0] / 1.19),
            BT.PX_H,
        )
        rgb = [int(BT.BACK[c][i : i + 2], 16) / 255 for i in (1, 3, 5)]
        rgb = tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in rgb)
        M[f"gantry_{c}"] = w.material(f"Kit_Gantry_{c}", (1, 1, 1), 0.85, tex=tex(BRAND / f"lc_theme_{c}.png", px_, repeat=True))
        M[f"gantryp_{c}"] = w.material(f"Kit_Gantry_Plain_{c}", rgb, 0.85)
    for key in [k for k in acc.d if k.startswith("gantryq_")]:  # the grass boards' bodies in their own colour (the picture's edge)
        im_ = np.asarray(Image.open(BRAND / f"lc_theme_{key[8:]}-p.png").convert("RGB"), float)
        c_ = np.median(np.r_[im_[1], im_[-2]], 0) / 255
        M[key] = w.material(
            f"Kit_Panel_{key[8:].title()}", tuple(float(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4) for v in c_), 0.8
        )
    for key in [k for k in acc.d if k.startswith("tecprob_")]:
        M[key] = w.material(
            f"Kit_TecPro_{key[8:].title()}",
            tuple(
                (v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4)
                for v in (int(BT.BACK[key[8:]][i : i + 2], 16) / 255 for i in (1, 3, 5))
            ),
            0.75,
        )
    if "gantryp_truss" in acc.d:
        M["gantryp_truss"] = w.material(
            "Kit_Gantry_Bare", (0.225, 0.245, 0.255), 0.65
        )  # the bare galvanised back of the back straight gantry at s 4046 (pf_032-038)
    if "gantryp_dark" in acc.d:
        M["gantryp_dark"] = w.material(
            "Kit_Gantry_Inside", (0.022, 0.024, 0.028), 0.95
        )  # the cloths' backs, black (practice 2024 from the air)
    if "gantryp_grey" in acc.d:
        M["gantryp_grey"] = w.material("Kit_Panel_Grey", (0.20, 0.225, 0.24), 0.85)  # the bare grey box after T7 (pe_089, pf_003)
    M["StartLights_0"] = w.material("Kit_Start_Panel", (0.02, 0.05, 0.03), 0.7)
    M["gantry_leg"] = w.material("Kit_Gantry_Leg", (0.075, 0.095, 0.125), 0.6, metal=0.2)
    M["gantry_foot"] = w.material("Kit_Gantry_Foot", (0.45, 0.45, 0.43), 0.9)
    M["brk_panel"] = w.material("Kit_Panel_Body", (0.55, 0.56, 0.58), 0.8)
    M["brk_steel"] = w.material("Kit_Rail_Steel", (0.52, 0.56, 0.56), 0.55)  # galvanised beams, dull
    M["brk_foam"] = w.material(
        "Kit_BrakeBoard_Foam", (0.86, 0.87, 0.86), 0.7
    )  # the boards are white foam blocks standing on the grass (pf_056, ph_047)
    M["brk_yellow"] = w.material("Kit_BrakeBoard_Yellow", (0.86, 0.55, 0.012), 0.7)
    M["brk_stand"] = w.material("Kit_BrakeBoard_Stand", (0.02, 0.021, 0.023), 0.6, metal=0.2)
    for key in acc.d:
        if key.startswith("brk_brake_") and key not in M:
            M[key] = w.material(f"Kit_{key}", (1, 1, 1), 0.55, tex=tex(TEX / f"{key[4:]}.png", (256, 512) if "_up" in key else (1024, 585)))
    # powder-coated posts, sealant and PVC TecPro covers are matte in footage: 0.75-0.85
    for key in acc.d:
        if key.startswith(("board_", "banner_")) and key not in M:
            if "_theme_" in key:
                t_ = key.split("_theme_")[1]
                M[key] = w.material(
                    f"Kit_{key}",
                    (1, 1, 1),
                    0.9,
                    tex=tex(
                        BRAND / f"lc_theme_{t_}.png",
                        (min(2048, int(BT.PX_H * BT.THEMES[t_][0] / 1.19)), 192 if t_ in ("burgundy", "burgundyw") else BT.PX_H),
                    ),
                )
                continue
            M[key] = w.material(
                f"Kit_{key}",
                (1, 1, 1),
                0.9,
                tex=tex(
                    BRAND / f"lc_{key.split('_', 1)[1]}.png", (64, 32) if "_plain_" in key else (2048 if "_wide_" in key else 1024, 305)
                ),
            )  # matte print (gloss caught the sky: pastel)
    site_nets(acc)
    tris = 0
    for key in sorted(acc.d):
        V, F, UV, N = acc.arrays(key)
        V, N, UV, F = __import__("thin").weld(V, N, UV, F, 3)
        w.tri_mesh(
            f"Prop_{key}" if key.startswith(("marshal_", "brk_", "gantry", "StartLights")) else f"Barrier_{key}",
            V,
            F,
            UV,
            M[key],
            N=N,
            cast=key not in ("mesh", "grime", "wire", "fpost", "wire_dark", "fpost_dark", "fpost_galv", "fgrid"),
        )  # the game casts only Prop_/Env_/Track_ names unless extras say so; tris += len(F)
    print(f"  barrier kit: {len(lines)} runs, {tris} triangles, {len(acc.d)} materials")
    return colliders
