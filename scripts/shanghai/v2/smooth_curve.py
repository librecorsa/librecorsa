"""a smooth curve through hand-placed points, for the roads and the hand-drawn walls"""

import numpy as np

TOL = 0.5  # the curve may pass up to ~0.5 m from a point


def catmull(P, closed=True, n=12, corners=()):
    """centripetal Catmull-Rom through every point; sharp at the 'corners' indices"""
    P = np.asarray(P, float)
    m = len(P)
    out = []
    for i in range(m if closed else m - 1):
        p0, p1, p2, p3 = P[(i - 1) % m], P[i], P[(i + 1) % m], P[(i + 2) % m]
        if not closed:
            p0 = P[max(i - 1, 0)]
            p3 = P[min(i + 2, m - 1)]
        if i in corners:
            p0 = p1 - (p2 - p1) * 0.01
        if (i + 1) % m in corners:
            p3 = p2 + (p2 - p1) * 0.01
        t0 = 0
        t1 = t0 + max(np.linalg.norm(p1 - p0), 1e-6) ** 0.5
        t2 = t1 + max(np.linalg.norm(p2 - p1), 1e-6) ** 0.5
        t3 = t2 + max(np.linalg.norm(p3 - p2), 1e-6) ** 0.5
        k = max(2, int(np.linalg.norm(p2 - p1) / 0.5))
        for t in np.linspace(t1, t2, k, endpoint=False):
            A1 = (t1 - t) / (t1 - t0) * p0 + (t - t0) / (t1 - t0) * p1
            A2 = (t2 - t) / (t2 - t1) * p1 + (t - t1) / (t2 - t1) * p2
            A3 = (t3 - t) / (t3 - t2) * p2 + (t - t2) / (t3 - t2) * p3
            B1 = (t2 - t) / (t2 - t0) * A1 + (t - t0) / (t2 - t0) * A2
            B2 = (t3 - t) / (t3 - t1) * A2 + (t - t1) / (t3 - t1) * A3
            out.append((t2 - t) / (t2 - t1) * B1 + (t - t1) / (t2 - t1) * B2)
    if not closed:
        out.append(P[-1])
    return np.array(out)


def smooth_curve(P, closed=False, tol=TOL, step=0.5):
    """hand-drawn curve through/near points P (TUM m): parametric smoothing spline (periodic when closed)"""
    from scipy.interpolate import splprep, splev

    P = np.asarray(P, float)
    if closed:
        P = np.r_[P, P[:1]]
    seg = np.linalg.norm(np.diff(P, axis=0), axis=1)
    keep = np.r_[True, seg > 1e-6]
    P = P[keep]
    if len(P) < 4:
        return catmull(P[:-1] if closed else P, closed=closed)
    u = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    L = u[-1]
    tck, _ = splprep([P[:, 0], P[:, 1]], u=u, s=len(P) * tol * tol, per=1 if closed else 0, k=3)
    t = np.linspace(0, L, max(int(L / step), 8), endpoint=not closed)
    x, y = splev(t, tck)
    return np.stack([x, y], 1)
