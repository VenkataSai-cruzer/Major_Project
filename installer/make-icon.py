#!/usr/bin/env python3
"""Draw the SecureAssess icon (.ico) at installer build time.

Flat navy rounded square with a white shield check — the same mark as
installer/assets/secureassess.svg. Generated, not committed as a binary,
so the icon can never drift from its source drawing.

Usage: python installer/make-icon.py [output.ico]
Needs Pillow (pip install pillow) on the build machine only.
"""
import sys

from PIL import Image, ImageDraw

NAVY = (23, 54, 93, 255)      # #17365d, matches the app header
WHITE = (255, 255, 255, 255)
SIZES = [16, 24, 32, 48, 64, 128, 256]


def draw(size: int) -> Image.Image:
    # Draw at 4x and shrink for clean edges at small sizes.
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = s / 256.0  # unit from the SVG viewBox
    d.rounded_rectangle([8 * u, 8 * u, 248 * u, 248 * u], radius=44 * u, fill=NAVY)
    shield = [(128, 44), (196, 70), (196, 126), (128, 216), (60, 126), (60, 70)]
    d.line([(x * u, y * u) for x, y in shield] + [(128 * u, 44 * u)],
           fill=WHITE, width=max(2, int(14 * u)), joint="curve")
    # Shield bottom curve is approximated by the two lower edges; at icon
    # sizes this reads as a shield. The check carries the meaning.
    d.line([(94 * u, 128 * u), (118 * u, 152 * u), (164 * u, 102 * u)],
           fill=WHITE, width=max(2, int(16 * u)), joint="curve")
    return img.resize((size, size), Image.LANCZOS)


def main() -> int:
    out = sys.argv[1] if len(sys.argv) > 1 else "secureassess.ico"
    images = [draw(size) for size in SIZES]
    images[-1].save(out, format="ICO", sizes=[(s, s) for s in SIZES],
                    append_images=images[:-1])
    print(f"Icon written: {out} ({', '.join(str(s) for s in SIZES)} px)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
