#!/usr/bin/env python3
# Copyright (C) 2026 Tobias Mueller
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Compose AMO screenshots (1280x800 PNG) from the raw popup/options screenshots the Chromium test writes.

    STREAMDL_SHOTS=$HOME/.cache/streamdl-shots tests/test_streamdl.py      # writes popup-*.png, options.png
    scripts/store-screenshots.py $HOME/.cache/streamdl-shots              # -> store/screenshots/*.png

Needs Pillow. The popup is drawn the same way in Firefox (same HTML/CSS)."""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 800
SHOTS = [  # (output, input, caption, dark background)
    ("1-popup-streams.png", "popup-all-light.png", "Found streams with quality and audio choice; DRM is only marked", False),
    ("2-popup-progress.png", "popup-progress-light.png", "Progress in bytes and time, pause and cancel", False),
    ("3-popup-dark.png", "popup-progress-dark.png", "Follows the system's dark mode", True),
    ("4-popup-error.png", "popup-error.png", "Errors with the cause and a Retry button", False),
    ("5-options.png", "options.png", "Options: folder, file name template, parallel downloads", False),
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
        if inp.startswith("popup"):
            # the popup is 460 px wide at the left of a page-sized screenshot: cut it out, down to its last content row
            # (at most what fits at 1.5x), then enlarge it
            bgc = shot.getpixel((shot.width - 5, shot.height - 5))
            px = shot.load()
            bottom = max((y for y in range(min(shot.height, int(room / 1.5))) for x in range(0, 472, 4) if px[x, y] != bgc), default=shot.height)
            shot = shot.crop((0, 0, 472, bottom + 10))
            scale = min(1.5, room / shot.height)
        else:
            scale = min(1.0 if shot.height <= room else room / shot.height, (W - 80) / shot.width)
        if scale != 1.0:
            shot = shot.resize((round(shot.width * scale), round(shot.height * scale)), Image.LANCZOS)
        bg, fg = ((30, 33, 40), (235, 238, 243)) if dark else ((228, 232, 240), (30, 33, 40))
        img = Image.new("RGB", (W, H), bg)
        d = ImageDraw.Draw(img)
        tw = d.textlength(caption, font=f)
        d.text(((W - tw) / 2, 30), caption, fill=fg, font=f)
        img.paste(shot, ((W - shot.width) // 2, top))
        img.quantize(colors=256, method=Image.Quantize.MEDIANCUT).save(os.path.join(out, name), optimize=True)
        print(name, shot.size, os.path.getsize(os.path.join(out, name)))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/.cache/streamdl-shots"))
