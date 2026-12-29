# Gitumi
# Copyright (c) 2026 Gitumi contributors
# SPDX-License-Identifier: MIT

"""Rebuild local WOFF2 subsets from the source variable fonts in a supplied directory."""
from pathlib import Path
import hashlib
import sys
import re
from fontTools import subset
from fontTools.ttLib import TTFont

SOURCES = {
    "SC": "a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da",
    "TC": "864727d210d54f2537bbe23b3a839436c3992af72de9322af5270897246bd44f",
    "JP": "c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f",
}
src = Path(__file__).resolve().parents[1] / "web" / "src"
folder = src / "assets" / "fonts"
folder.mkdir(exist_ok=True)
text = "".join(f.read_text(encoding="utf-8") for f in sorted(src.rglob("*.ts*")))
glyphs = set(map(ord, re.findall(r"[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]", text)))
glyphs.update(map(ord, "年月日週午前後今天昨時間星期分秒中周日一二三四五六月火水木金土"))
for region, checksum in SOURCES.items():
    path = Path(sys.argv[1]) / (region + ".ttf")
    if hashlib.sha256(path.read_bytes()).hexdigest() != checksum:
        raise ValueError(f"{path} does not match the pinned Google Fonts source")
    font = TTFont(path, recalcTimestamp=False)
    options = subset.Options()
    options.name_IDs += [13, 14]
    tool = subset.Subsetter(options=options)
    tool.populate(unicodes=glyphs)
    tool.subset(font)
    font.flavor = "woff2"
    dest = folder / f"NotoSans{region}-UI.woff2"
    font.save(dest)
    print(f"{dest.name}: {len(font.getBestCmap())} characters, {dest.stat().st_size} bytes")
