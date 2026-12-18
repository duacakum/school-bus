"""Рисует PNG-иконки PWA (нужен Pillow): python tools/make_icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / "frontend" / "public" / "icons"
S = 1024


def draw(size: int, pad: float = 0.0) -> Image.Image:
    im = Image.new("RGB", (S, S), "#0a0a0a")
    d = ImageDraw.Draw(im)
    k, cx, cy = 1.0 - pad, S / 2, S / 2

    def P(*pts):
        return [(cx + (x - 512) * k, cy + (y - 512) * k) for x, y in pts]
    d.polygon(P((512, 500), (752, 620), (512, 740), (272, 620)), fill="#ff5c00")
    d.polygon(P((272, 620), (512, 740), (512, 820), (272, 700)), fill="#c24d00")
    d.polygon(P((512, 740), (752, 620), (752, 700), (512, 820)), fill="#8f3800")
    d.polygon(P((512, 240), (612, 290), (512, 340), (412, 290)), fill="#ffffff")
    d.polygon(P((412, 290), (512, 340), (512, 450), (412, 400)), fill="#ffb27a")
    d.polygon(P((512, 340), (612, 290), (612, 400), (512, 450)), fill="#ff6a00")
    return im.resize((size, size), Image.LANCZOS)


for name, size in (("icon-192.png", 192), ("icon-512.png", 512), ("apple-touch-icon.png", 180)):
    draw(size, 0.12).save(OUT / name)
print("ok")
