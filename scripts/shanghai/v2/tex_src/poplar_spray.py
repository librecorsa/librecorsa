"""Draws the poplar's part of tree_atlas.png (right half of its bottom strip): a long upswept spray of young leaves and a band of pale bark.   python poplar_spray.py"""
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
F = Path(__file__).resolve().parent / "tree_atlas.png"; K = 4; W, H = 512, 192; r = np.random.default_rng(12)
im = Image.new("RGBA", (W * K, H * K), (138, 152, 88, 0)); d = ImageDraw.Draw(im); wood = (122, 112, 90, 255)
def leaf(x, y, a, s, sh):
    c = np.array([150, 170, 96]) * sh * r.uniform(.86, 1.12) + r.normal(0, 5, 3); c = tuple(int(v) for v in np.clip(c, 20, 235)) + (255,)
    q = [(-.5, 0), (-.28, .34), (.05, .38), (.55, 0), (.05, -.38), (-.28, -.34)]; ca, sa = np.cos(a), np.sin(a); fl = r.uniform(.45, 1.0); d.polygon([(x + s * (u * ca - v * fl * sa), y + s * (u * sa + v * fl * ca)) for u, v in q], fill=c)
def twig(x, y, a, l, w, dens, dep=0):
    n = max(3, int(l / (9 * K))); L = []
    for i in range(n):
        x2, y2 = x + np.cos(a) * l / n, y + np.sin(a) * l / n; d.line([(x, y), (x2, y2)], fill=wood, width=max(1, int(w * (1 - .7 * i / n)))); a += r.normal(0, .035) - .10 * a / n; x, y = x2, y2; L.append((x, y, a, i / n))
    for x, y, a, t in L:
        for _ in range(r.poisson(dens)): o = r.normal(0, 4.2 * K, 2); leaf(x + o[0], y + o[1], a + r.normal(0, .9), r.uniform(8.5, 14.5) * K, .80 + .28 * r.random() + .06 * (1 if o[1] < 0 else -1))
    return L
cy = H * K / 2; M = twig(6 * K, cy, 0.0, 486 * K, 5.0 * K, 1.1)
for x, y, a, t in M[2:-2]:
    for sg in (-1, 1):
        if r.random() < .80: l = (30 + 92 * np.sin(np.pi * min(1, .16 + t * .92)) ** .8) * K * r.uniform(.55, 1.0); L2 = twig(x, y, a + sg * r.uniform(.42, .80), l, 2.2 * K, 1.55)
im = im.resize((W, H), Image.LANCZOS); A = np.array(im).astype(float); al = A[..., 3:] / 255; rgb = np.where(al > .02, A[..., :3], 0)
for _ in range(24):                                                                      # the leaves' colour runs out under the clear part, so the small copies have no dark rim
    k = rgb.sum(-1, keepdims=True) > 0; s = sum(np.roll(rgb * k, q, (0, 1)) for q in ((1, 0), (-1, 0), (0, 1), (0, -1))); n = sum(np.roll(k * 1., q, (0, 1)) for q in ((1, 0), (-1, 0), (0, 1), (0, -1))); rgb = np.where(k, rgb, np.where(n > 0, s / np.maximum(n, 1), 0))
rgb = np.where(rgb.sum(-1, keepdims=True) > 0, rgb, (138, 152, 88)); A = np.concatenate([rgb, al * 255], -1)
T = np.array(Image.open(F).convert("RGBA")); T[1024:1024 + H, 512:] = np.clip(A, 0, 255).astype(np.uint8)
B = T[1024:1280, :512, :3].astype(float); g = B.mean(-1, keepdims=True); b = np.clip(148 + (g - g.mean()) * .75 + np.array([4, 2, -14]), 60, 215)[100:164]; T[1216:1280, 512:, :3] = b.astype(np.uint8); T[1216:1280, 512:, 3] = 255
Image.fromarray(T).save(F, optimize=True); print("spray: leaves cover %.2f of it" % (al > .42).mean())
