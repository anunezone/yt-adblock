#!/usr/bin/env python3
"""Gera os ícones da extensão e o AppIcon.iconset do app (requer Pillow)."""
import os
import sys

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, "extension", "icons")
ICONSET = os.path.join(ROOT, "build", "AppIcon.iconset")

S = 1024  # desenha grande e reduz


def master() -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # fundo: quadrado arredondado com degradê vermelho
    grad = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(grad)
    top, bottom = (255, 82, 70), (196, 22, 16)
    for y in range(S):
        t = y / (S - 1)
        gd.line([(0, y), (S, y)], fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,))
    mask = Image.new("L", (S, S), 0)
    m = int(S * 0.06)
    ImageDraw.Draw(mask).rounded_rectangle([m, m, S - m, S - m], radius=int(S * 0.22), fill=255)
    img.paste(grad, (0, 0), mask)

    # triângulo de play branco
    cx, cy = S * 0.52, S * 0.5
    r = S * 0.24
    d.polygon([(cx - r * 0.8, cy - r), (cx - r * 0.8, cy + r), (cx + r * 1.0, cy)], fill=(255, 255, 255, 255))

    # traço diagonal de "bloqueado": contorno vermelho + traço branco
    w = int(S * 0.085)
    a, b = (S * 0.22, S * 0.22), (S * 0.78, S * 0.78)
    d.line([a, b], fill=(176, 16, 12, 255), width=w + int(S * 0.06))
    d.line([a, b], fill=(255, 255, 255, 255), width=w)
    for p in (a, b):
        rr = w / 2
        d.ellipse([p[0] - rr, p[1] - rr, p[0] + rr, p[1] + rr], fill=(255, 255, 255, 255))
    return img


def save(img: Image.Image, size: int, path: str) -> None:
    img.resize((size, size), Image.LANCZOS).save(path)


def main() -> None:
    img = master()
    if "--iconset-only" not in sys.argv:
        os.makedirs(ICONS, exist_ok=True)
        for size in (48, 64, 96, 128, 256, 512):
            save(img, size, os.path.join(ICONS, f"icon-{size}.png"))
        for size in (16, 19, 32, 38):
            save(img, size, os.path.join(ICONS, f"toolbar-{size}.png"))

    if "--iconset" in sys.argv or "--iconset-only" in sys.argv:
        os.makedirs(ICONSET, exist_ok=True)
        for base in (16, 32, 128, 256, 512):
            save(img, base, os.path.join(ICONSET, f"icon_{base}x{base}.png"))
            save(img, base * 2, os.path.join(ICONSET, f"icon_{base}x{base}@2x.png"))


if __name__ == "__main__":
    main()
