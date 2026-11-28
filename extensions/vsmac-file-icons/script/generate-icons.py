#!/usr/bin/env python3
"""Render the original file-icons/vscode glyphs to PNGs for the VS Mac addin.

The VS Code package is font-based (woff2 + fontCharacter). VS for Mac's pad
needs raster images, so this converts the fonts and renders every definition
referenced by fileNames/fileExtensions/languageIds at 2x. Colors are the
package's own fontColor values; nothing is recolored.
"""
import json, os, re, subprocess, sys
from pathlib import Path
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT.parent / "vscode-omnia-file-icons" / "icons"
OUT = ROOT / "Resources" / "icons"
OUT.mkdir(parents=True, exist_ok=True)

FONT_FILES = {
    "fi": "file-icons.woff2",
    "devicons": "devopicons.woff2",
    "fa": "fontawesome.woff2",
    "mf": "mfixx.woff2",
    "octicons": "octicons.woff2",
}
TTF = {}
for key, name in FONT_FILES.items():
    src = SRC / name
    dst = ROOT / "script" / (key + ".ttf")
    if not dst.exists():
        font = TTFont(str(src))
        font.flavor = None
        font.save(str(dst))
    TTF[key] = str(dst)

theme = json.load(open(SRC / "file-icons-icon-theme.json"))
defs = theme["iconDefinitions"]
used = set()
for section in ("fileExtensions", "fileNames", "languageIds"):
    for v in theme.get(section, {}).values():
        if isinstance(v, str):
            used.add(v)

def char_code(value):
    if not value:
        return None
    m = re.match(r"^\\([0-9a-fA-F]{1,6})$", value)
    if m:
        return int(m.group(1), 16)
    if len(value) == 1:
        return ord(value)
    return None

def color(value, default="#d4d4d4"):
    if not value:
        return default
    return value if re.match(r"^#[0-9a-fA-F]{3,8}$", value) else default

SIZE = 64
TARGET = 32
rendered = skipped = 0
for key in sorted(used):
    definition = defs.get(key)
    if not definition or "fontId" not in definition:
        skipped += 1
        continue
    code = char_code(definition.get("fontCharacter"))
    if code is None:
        skipped += 1
        continue
    try:
        font = ImageFont.truetype(TTF[definition["fontId"]], int(SIZE * 0.82))
    except Exception:
        skipped += 1
        continue
    image = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    text = chr(code)
    try:
        box = draw.textbbox((0, 0), text, font=font)
    except Exception:
        skipped += 1
        continue
    w, h = box[2] - box[0], box[3] - box[1]
    x = (SIZE - w) / 2 - box[0]
    y = (SIZE - h) / 2 - box[1]
    draw.text((x, y), text, font=font, fill=color(definition.get("fontColor")))
    image = image.resize((TARGET, TARGET), Image.LANCZOS)
    image.save(OUT / (key + ".png"))
    rendered += 1

# The pad resolves names/extensions to these definition keys.
mapping = {
    "fileNames": {k.lower(): v for k, v in theme.get("fileNames", {}).items()},
    "fileExtensions": {k.lower(): v for k, v in theme.get("fileExtensions", {}).items()},
}
(ROOT / "Resources" / "icon-map.json").write_text(json.dumps(mapping, separators=(",", ":")))
print(f"rendered {rendered}, skipped {skipped}, defs {len(used)}")
