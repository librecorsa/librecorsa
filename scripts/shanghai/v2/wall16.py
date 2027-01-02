"""The retaining wall between T16 and the main stand (qualifying 2024 from the air, satellite picture): weathered concrete, 1.8 m over the verge in front of it, the grass bank starts at its top; slim lamp posts at its foot,
the zigzag ramp from the promenade up to the stand's walkway with kerbs and rails, the low fence between the two lawns. The ground's own step under the wall is made in banks.py (mounds.json: ledge)."""

import io, json
from pathlib import Path
import numpy as np
import banks as BK

V2 = Path(__file__).resolve().parent
TH = 0.30


def tex_wall(W=768, H=192, seed=16):
    """six metres of cast wall over its full height: board joints every two metres, run-off streaks from the top, darker foot"""
    from PIL import Image
    from scipy.ndimage import gaussian_filter as G

    r = np.random.default_rng(seed)
    y = np.linspace(0, 1, H)[:, None]
    wrap = lambda a, s: G(a, s, mode="wrap")
    n = lambda s: (lambda a: (a - a.mean()) / a.std())(wrap(r.normal(size=(H, W)), s))
    st = wrap(np.repeat(r.normal(size=(1, W)), H, 0), (0, 2.2))
    st = (st - st.mean()) / st.std()
    st2 = wrap(np.repeat(r.normal(size=(1, W)), H, 0), (0, 9))
    st2 = (st2 - st2.mean()) / st2.std()
    L = (
        1
        + 0.045 * n((3, 3))
        + 0.05 * n((14, 22))
        + 0.075 * st * np.exp(-1.6 * y)
        + 0.07 * st2 * np.exp(-0.7 * y)
        - 0.16 * np.exp(-y / 0.05)
        - 0.10 * np.clip((y - 0.86) / 0.14, 0, 1) ** 1.5
    )
    for x in (0, W // 3, 2 * W // 3):
        d = np.abs((np.arange(W) - x + W / 2) % W - W / 2)
        L = L * (1 - 0.42 * np.exp(-((d / 1.3) ** 2)))[None] * (1 - 0.06 * np.exp(-((d / 9.0) ** 2)))[None]
    C = np.array([158, 153, 138]) * L[..., None] * (1 + np.stack([0.012 * st2, 0.004 * st2, -0.02 * st2], -1))
    b = io.BytesIO()
    Image.fromarray(np.clip(C, 0, 255).astype(np.uint8)).save(b, "PNG", optimize=True)
    return b.getvalue()


def materials(w, tx):
    return {
        "b16wall": w.material("Bld_Bank_Wall", (1, 1, 1), 0.95, tex=tx(tex_wall())),
        "b16post": w.material("Bld_Bank_Post", (0.62, 0.63, 0.62), 0.6),
    }


def bar(m, key, p, zp, q, zq, w, h):
    """a straight bar with a flat section between two points, its underside at zp / zq"""
    p, q = np.asarray(p, float), np.asarray(q, float)
    t = (q - p) / np.linalg.norm(q - p)
    n = np.array([-t[1], t[0]]) * w / 2
    a, b, c, d = p - n, p + n, q + n, q - n
    P = lambda x, z: (float(x[0]), float(x[1]), float(z))
    m._quad(key, P(a, zp + h), P(d, zq + h), P(c, zq + h), P(b, zp + h), tile=4.0)
    m._quad(key, P(b, zp), P(c, zq), P(d, zq), P(a, zp), tile=4.0)
    m._quad(key, P(a, zp), P(d, zq), P(d, zq + h), P(a, zp + h), tile=4.0)
    m._quad(key, P(c, zq), P(b, zp), P(b, zp + h), P(c, zq + h), tile=4.0)


def post(m, key, p, z0, z1, a=0.05):
    m.prism(key, [np.asarray(p) + (x, y) for x, y in ((-a, -a), (a, -a), (a, a), (-a, a))], z0, z1)


def wall(m, ground, local, base, T, posts):
    """T: foot (x, y), top height, height over the verge, unit normal into the bank, metres along"""
    P, zt, h, n, s = T
    A, B_ = local(P), local(P + n * TH)
    zt = zt - base + 0.06
    zf = zt - h - 0.45
    k = np.where(h > 0.26)[0]
    k = np.arange(k[0], k[-1] + 1)
    A, B_, zt, zf, s, h = A[k], B_[k], zt[k], zf[k], s[k], h[k]
    o = A - B_
    o /= np.linalg.norm(o, axis=1, keepdims=True)

    def sheet(key, U, V, uv, face):
        Q = np.stack([U, V], 1)
        c = np.cross(np.gradient(Q, axis=0), np.gradient(Q, axis=1))
        m.grid(key, Q, uv, flip=bool((c[:, 0] * face).sum() < 0))

    U = s / 6.0
    o3 = np.c_[o, 0 * s]
    sheet("b16wall", np.c_[A, zf], np.c_[A, zt], np.stack([np.c_[U, (h + 0.45) / 1.86], np.c_[U, 0 * s]], 1), o3)
    sheet("b16wall", np.c_[B_, zt - 0.5], np.c_[B_, zt], np.stack([np.c_[U, 0 * s + 0.27], np.c_[U, 0 * s]], 1), -o3)
    sheet("bconc", np.c_[A, zt], np.c_[B_, zt], np.stack([np.c_[U, 0 * s], np.c_[U, 0 * s + 0.05]], 1), np.c_[0 * o, 0 * s + 1])
    for e, f in ((0, -1), (-1, 1)):
        t = (A[1] - A[0]) if e == 0 else (A[-1] - A[-2])
        q = [(*A[e], zf[e]), (*B_[e], zf[e]), (*B_[e], zt[e]), (*A[e], zt[e])]
        c = np.cross(np.subtract(q[1], q[0]), np.subtract(q[3], q[0]))[:2] @ t * f
        m._quad("bconc", *(q if c > 0 else [q[1], q[0], q[3], q[2]]), tile=6.0)
    for u in posts:  # the slim lamp posts at the wall's foot, a small flat lamp on an arm over the verge
        i = int(np.argmin(np.abs(s - u)))
        c = A[i] + o[i] * 0.30
        z = ground(*c)
        post(m, "b16post", c, z - 0.3, z + 3.45, 0.055)
        t = np.array([-o[i][1], o[i][0]])
        bar(m, "b16post", c, z + 3.36, c + o[i] * 0.55, z + 3.42, 0.05, 0.05)
        m.prism("bsteel", [c + o[i] * a + t * b for a, b in ((0.45, -0.11), (0.85, -0.11), (0.85, 0.11), (0.45, 0.11))], z + 3.40, z + 3.48)
        post(m, "bconc", c, z - 0.2, z + 0.06, 0.16)


def zigzag(m, ground, local, base, Q, w=2.2):
    """a concrete ramp up a bank in turns: straight legs, a level landing at every turn, a kerb and a double rail along both sides. Q: x, y (true metres) at the foot, at every turn and at the top; the heights follow from the ground
    under it, so that no grass comes through and no gap opens at the sides"""
    import shapely
    from scipy.optimize import linprog

    Q = np.asarray(Q, float)
    P = local(Q[:, :2])
    n = len(P) - 1
    d = np.diff(P, axis=0)
    l = np.linalg.norm(d, axis=1)
    d /= l[:, None]
    o = np.c_[-d[:, 1], d[:, 0]]
    W = w / 2 + 0.14
    gz = lambda A: np.array([ground(*a) for a in A])
    D = np.zeros(n + 1)
    for j in range(1, n):
        th = np.arccos(np.clip(-d[j - 1] @ d[j], -1, 1))
        D[j] = min(W / np.tan(th / 2) + 0.05, 0.36 * min(l[j - 1], l[j]))
    a = np.array([P[i] + d[i] * D[i] for i in range(n)])
    b = np.array([P[i + 1] - d[i] * D[i + 1] for i in range(n)])
    land = {}
    for j in range(1, n):
        E_ = 0.9
        land[j] = shapely.geometry.polygon.orient(
            shapely.MultiPoint(
                [
                    q
                    for s in (-1, 1)
                    for q in (
                        b[j - 1] + o[j - 1] * s * W,
                        P[j] + d[j - 1] * E_ + o[j - 1] * s * W * 0.75,
                        a[j] + o[j] * s * W,
                        P[j] - d[j] * E_ + o[j] * s * W * 0.75,
                    )
                ]
            ).convex_hull
        )
    A, B_, low = [], [], {}
    for i in range(n):
        t = np.linspace(0, 1, 13)
        g = np.max([gz(a[i] + (b[i] - a[i]) * t[:, None] + o[i] * s) for s in (-W, 0.0, W)] - np.array([[0.1], [0.0], [0.1]]), 0)
        low[i] = min(float(gz(a[i] + (b[i] - a[i]) * t[:, None] + o[i] * s).min()) for s in (-W, W))
        g0 = gz(a[i] + (b[i] - a[i]) * t[:, None])
        g = np.where((i == 0) & (t < 0.2) | (i == n - 1) & (t > 0.7), g0, g)  # foot and top lie flush with the path
        for u, h in zip(t, g):
            r = np.zeros(n + 1)
            r[i], r[i + 1] = -(1 - u), -u
            A.append(r)
            B_.append(-(h + 0.05))
    for j, g in land.items():
        c = np.vstack([np.array(g.exterior.coords), [P[j]]])
        h = gz(c)
        r = np.zeros(n + 1)
        r[j] = -1
        A.append(r)
        B_.append(-(h.max() - 0.05))
        low[f"l{j}"] = float(h.min())
    e0, e1 = gz(P[[0, -1]])
    z = linprog(
        np.ones(n + 1),
        A_ub=np.array(A),
        b_ub=np.array(B_),
        bounds=[(e0 + 0.045, e0 + 0.10)] + [(None, None)] * (n - 1) + [(e1 + 0.045, e1 + 0.17)],
    ).x

    def side(p, q, zp, zq, out, h):  # a kerb along the edge, two rails on posts over it
        k = np.asarray(out) * 0.07
        p, q = p - k, q - k
        bar(m, "bconc", p, zp - h, q, zq - h, 0.14, h + 0.14)
        L_ = float(np.linalg.norm(q - p))
        c = max(1, int(round(L_ / 1.8)))
        for v in np.linspace(0, 1, c + 1):
            e = p + (q - p) * v
            zz = zp + (zq - zp) * v
            post(m, "bsteel", e, zz + 0.1, zz + 1.02, 0.02)
        for y in (0.55, 0.98):
            bar(m, "bsteel", p, zp + y, q, zq + y, 0.045, 0.045)

    for i in range(n):
        h = max(z[i], z[i + 1]) - low[i] + 0.35
        bar(m, "bconc", a[i], z[i] - h, b[i], z[i + 1] - h, w, h)
        [side(a[i] + o[i] * s * W, b[i] + o[i] * s * W, z[i], z[i + 1], o[i] * s, h) for s in (-1, 1)]
    for j, g in land.items():
        h = z[j] - low[f"l{j}"] + 0.35
        c = np.array(g.exterior.coords)
        m.prism("bconc", list(c[:-1]), z[j] - h, z[j])
        mouth = [(b[j - 1] - o[j - 1] * W, b[j - 1] + o[j - 1] * W), (a[j] - o[j] * W, a[j] + o[j] * W)]
        for p, q in zip(c, c[1:]):
            e = q - p
            L_ = float(np.linalg.norm(e))
            if L_ < 0.35 or any(
                min(max(np.linalg.norm(p - x), np.linalg.norm(q - y)), max(np.linalg.norm(p - y), np.linalg.norm(q - x))) < 0.2
                for x, y in mouth
            ):
                continue
            side(p, q, z[j], z[j], np.array([e[1], -e[0]]) / L_, h)
    return z + base


def hoard(m, ground, local, P, every=2.4, h=2.05):
    """white site hoarding: plain sheets between slim posts, a rail along the top"""
    P = np.asarray(P, float)
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    t = np.linspace(0, l[-1], int(l[-1] / every) + 1)
    q = local(np.stack([np.interp(t, l, P[:, j]) for j in (0, 1)], 1))
    z = np.array([ground(*p) for p in q])
    for p, zz in zip(q, z):
        post(m, "b16post", p, zz - 0.25, zz + h + 0.05, 0.045)
    for i in range(len(q) - 1):
        zz = max(z[i], z[i + 1])
        bar(m, "bplain", q[i], min(z[i], z[i + 1]) - 0.05, q[i + 1], min(z[i], z[i + 1]) - 0.05, 0.03, zz - min(z[i], z[i + 1]) + h)
        bar(m, "b16post", q[i], zz + h - 0.02, q[i + 1], zz + h - 0.02, 0.06, 0.05)


def fence(m, ground, local, P, every=2.5, h=1.15, rails=None):
    """a low post-and-rail fence over the ground as it lies"""
    P = np.asarray(P, float)
    l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    t = np.linspace(0, l[-1], int(l[-1] / every) + 1)
    q = local(np.stack([np.interp(t, l, P[:, j]) for j in (0, 1)], 1))
    z = np.array([ground(*p) for p in q])
    for p, zz in zip(q, z):
        post(m, "bbase", p, zz - 0.25, zz + h, 0.03)
    for i in range(len(q) - 1):
        [bar(m, "bbase", q[i], z[i] + k, q[i + 1], z[i + 1] + k, 0.045, 0.045) for k in (*(rails or (0.55,)), h - 0.08)]


def lamp14(m, ground, c, o, h=5.0):
    """a slim grey lamp post, one flat lamp on a short arm over the wall and the road"""
    z = ground(*c)
    post(m, "bconc", c, z - 0.3, z + 0.08, 0.17)
    m.prism("b16post", [c + 0.062 * np.array([np.cos(q), np.sin(q)]) for q in np.arange(6) * np.pi / 3], z, z + h)
    t = np.array([-o[1], o[0]])
    bar(m, "b16post", c, z + h - 0.10, c + o * 1.05, z + h + 0.02, 0.055, 0.055)
    m.prism("bsteel", [c + o * a + t * b for a, b in ((0.75, -0.13), (1.30, -0.13), (1.30, 0.13), (0.75, 0.13))], z + h, z + h + 0.09)


def build(m, ground, local, base):
    # the wall round T14's outside: the service road runs in a cutting in front of it, lamp posts on the lawn right behind it (race 2024 from the air, walk 860-905 s)
    K = next((b for b in BK.mounds() if b.get("ledge") and b["name"] == "T14"), None)
    if K:
        D = json.loads((V2 / "wall14.json").read_text())
        a, b = (np.array(D["line"][i], float) for i in (0, -1))
        T = BK.ledge(K)
        i, j = sorted(int(np.argmin(np.linalg.norm(T[0] - q, axis=1))) for q in (a, b))
        T = tuple(q[i : j + 1] - (q[i] if n == 4 else 0) for n, q in enumerate(T))
        wall(m, ground, local, base, T, ())
        A = local(T[0])
        N = local(T[0] + T[3]) - A
        for u in D["posts"]:
            k = int(np.argmin(np.abs(T[4] - u)))
            lamp14(m, ground, A[k] + N[k] * 0.95, -N[k])
        print("  T14 bank: wall", round(float(T[4][-1])), "m,", len(D["posts"]), "lamp posts")
    H = next((b for b in BK.mounds() if b.get("ledge") and b["name"] == "NW"), None)
    if H:  # the small terrace beside the curved stand's end, cut into the hill outside T1: a wall on two sides, a railing on top of it
        T = BK.ledge(H)
        wall(m, ground, local, base, T, ())
        A = local(T[0] + T[3] * 0.15)
        zt = T[1] - base + 0.06
        l = np.r_[0, np.cumsum(np.linalg.norm(np.diff(A, axis=0), axis=1))]
        t = np.linspace(0.1, l[-1] - 0.1, int(l[-1] / 2.4) + 1)
        k = int(np.argmin(np.abs(T[0][:, 0] - T[0][:, 0].max())))
        t = np.sort(np.r_[t[np.abs(t - l[k]) > 0.9], l[k]])
        q = np.stack([np.interp(t, l, A[:, j]) for j in (0, 1)], 1)
        z = np.interp(t, l, zt)
        [post(m, "bbase", p, zz - 0.05, zz + 1.08, 0.025) for p, zz in zip(q, z)]
        [bar(m, "bbase", q[i], z[i] + h, q[i + 1], z[i + 1] + h, 0.045, 0.045) for i in range(len(q) - 1) for h in (0.52, 1.02)]
        print("  terrace outside T1: wall", round(float(T[4][-1])), "m")
    if (V2 / "zigzag.json").exists():
        for q in json.loads((V2 / "zigzag.json").read_text())["ramps"]:
            print("  zigzag ramp, heights", np.round(zigzag(m, ground, local, base, q), 2).tolist())
    J = next((b for b in BK.mounds() if b.get("ledge") and b["name"] == "L"), None)
    if J is None:
        return
    D = json.loads((V2 / "wall16.json").read_text())
    wall(m, ground, local, base, BK.ledge(J), D["posts"])
    [fence(m, ground, local, P) for P in D["fence"]]
    [fence(m, ground, local, P, 2.8, 1.9, (0.25, 0.7, 1.15, 1.6)) for P in D["mesh"]]
    [hoard(m, ground, local, P) for P in D["hoard"]]
    print("  T16 bank: wall, fence")
