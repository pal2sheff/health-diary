"""Добавляет номер версии к адресам файлов приложения при публикации.

    python -m backend.stamp_build _site <версия>

Браузер хранит файлы с GitHub Pages до 10 минут. С номером версии в адресе (app.js?v=…)
после каждой публикации сразу берётся новая версия, а не старая копия.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

IMPORT = re.compile(r'''((?:from\s+|import\(\s*)["'])(\./[A-Za-z0-9_.\-]+\.js)(["'])''')


def stamp(site: Path, build: str) -> int:
    n = 0
    for f in (site / "js").glob("*.js"):  # vendor/ не трогаем
        s = f.read_text("utf-8")
        t = IMPORT.sub(lambda m: f"{m.group(1)}{m.group(2)}?v={build}{m.group(3)}", s)
        if t != s:
            f.write_text(t, "utf-8")
            n += 1
    idx = site / "index.html"
    html = idx.read_text("utf-8")
    for path in ("css/style.css", "js/config.js", "js/app.js"):
        html = html.replace(f'"{path}"', f'"{path}?v={build}"')
    idx.write_text(html, "utf-8")
    return n


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    print("Номер версии добавлен в файлов:", stamp(Path(sys.argv[1]), sys.argv[2][:10]))
