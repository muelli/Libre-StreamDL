#!/usr/bin/env python3
# Copyright (C) 2026 Tobias Mueller
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Make AMO screenshots (1280x800 PNG) from the Chromium test screenshots.

    STREAMDL_SHOTS=$HOME/.cache/segmentum-shots tests/isolated.sh uv run tests/test_streamdl.py --only-shots
    scripts/store-screenshots.py $HOME/.cache/segmentum-shots

The test mode makes the scenes against local fixtures with neutral host names and titles. The popup files are
already enlarged 1.5 times, so this script only adds the background and the caption. Needs Pillow.
Firefox shows the same popup HTML and CSS."""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 800
SHOTS = [  # (output, input, caption, dark background)
    ("1-popup-streams.png", "popup-streams.png", "Found streams: choose quality and audio. DRM is marked.", False),
    ("2-popup-progress.png", "popup-progress-light.png", "A download with speed and time left", False),
    ("3-popup-dark.png", "popup-progress-dark.png", "Dark mode follows your system", True),
    ("4-popup-error.png", "popup-error.png", "A clear error message and a Retry button", False),
    ("5-options.png", "options.png", "Options: folder, file name, output format", False),
]


def font(size):
    for f in ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/TTF/DejaVuSans.ttf"):
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


def main(src: str) -> None:
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "store", "screenshots")
    os.makedirs(out, exist_ok=True)
    f = font(30)
    for name, inp, caption, dark in SHOTS:
        p = os.path.join(src, inp)
        if not os.path.exists(p):
            print("missing", p)
            continue
        shot = Image.open(p).convert("RGB")
        top, room = 90, H - 90 - 30
        scale = min(1.0, room / shot.height, (W - 80) / shot.width)
        if scale != 1.0:
            shot = shot.resize((round(shot.width * scale), round(shot.height * scale)), Image.LANCZOS)
        bg, fg = ((30, 33, 40), (235, 238, 243)) if dark else ((228, 232, 240), (30, 33, 40))
        img = Image.new("RGB", (W, H), bg)
        d = ImageDraw.Draw(img)
        tw = d.textlength(caption, font=f)
        d.text(((W - tw) / 2, 30), caption, fill=fg, font=f)
        x, y = (W - shot.width) // 2, top
        d.rectangle((x - 1, y - 1, x + shot.width, y + shot.height), outline=(150, 158, 175) if not dark else (80, 86, 100))
        img.paste(shot, (x, y))
        img.quantize(colors=256, method=Image.Quantize.MEDIANCUT).save(os.path.join(out, name), optimize=True)
        print(name, shot.size, os.path.getsize(os.path.join(out, name)))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/.cache/segmentum-shots"))
