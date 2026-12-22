"""
Contact sheets from studio.py's pictures (needs Pillow: `uv run --with pillow python3 sheet.py ...`).

  sheet.py OUT.jpg --cols 2 --width 1000 a.jpg b.jpg ...          any pictures in a grid, each with its file name
  sheet.py OUT.jpg --old DIR --new DIR --look clay --width 1000   the eight fixed views, old on the left, new on the right
                                                                  (--tags "round 1,round 2" names the two sides)
  sheet.py OUT.jpg --columns "one=DIR,two=DIR" --rows clay_front,material_front34       a named column for each folder
"""
import argparse
import os

from PIL import Image, ImageDraw, ImageFont

VIEWS = ["front34", "front", "side", "rear34", "rear", "top", "wheel", "nose"]


def font(size):
    for p in ("/System/Library/Fonts/Helvetica.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("images", nargs="*")
    ap.add_argument("--cols", type=int, default=2)
    ap.add_argument("--width", type=int, default=1000)
    ap.add_argument("--old")
    ap.add_argument("--new")
    ap.add_argument("--look", default="clay")
    ap.add_argument("--tags", default="old,new")
    ap.add_argument("--views", default=",".join(VIEWS))
    ap.add_argument("--columns")
    ap.add_argument("--rows")
    a = ap.parse_args()
    items = [(p, os.path.basename(p).rsplit(".", 1)[0]) for p in a.images]
    if a.old:
        a.cols = 2
        for v in a.views.split(","):
            for d, tag in zip((a.old, a.new), a.tags.split(",")):
                items.append((os.path.join(d, f"{a.look}_{v}.jpg"), f"{tag}  {v}"))
    if a.columns:
        columns = [c.split("=") for c in a.columns.split(",")]
        a.cols = len(columns)
        items = [(os.path.join(d, f"{row}.jpg"), f"{tag}   {row.replace('_', ' ')}") for row in a.rows.split(",") for tag, d in columns]
    pics = []
    for p, label in items:
        im = Image.open(p).convert("RGB")
        im = im.resize((a.width, round(im.height * a.width / im.width)), Image.LANCZOS)
        d = ImageDraw.Draw(im)
        f = font(max(12, a.width // 45))
        d.text((9, 7), label, fill=(0, 0, 0), font=f)
        d.text((8, 6), label, fill=(255, 255, 255), font=f)
        pics.append(im)
    rows = [pics[i:i + a.cols] for i in range(0, len(pics), a.cols)]
    H = sum(max(p.height for p in r) for r in rows) + 4 * (len(rows) - 1)
    S = Image.new("RGB", (a.cols * a.width + 4 * (a.cols - 1), H), (20, 20, 20))
    y = 0
    for r in rows:
        for i, p in enumerate(r):
            S.paste(p, (i * (a.width + 4), y))
        y += max(p.height for p in r) + 4
    S.save(a.out, quality=88)
    print(a.out, S.size)


if __name__ == "__main__":
    main()
