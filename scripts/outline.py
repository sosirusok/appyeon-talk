"""QR 인쇄용 글자 윤곽선 변환 (fontTools).

python scripts/outline.py GasoekOne-Regular.ttf
"""
import json
import pathlib
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
GASOEK = TTFont(sys.argv[1])
WANTED = TTFont(ROOT / 'node_modules/wanted-sans/fonts/ttf/WantedSans-Black.ttf')

# (글꼴, 문구, 자간) · 100 단위, 기준선 y=0
LINES = {
    'how1': (WANTED, '카메라로 찍으면', -2),
    'how2': (WANTED, '바로 채팅 입장', -2),
    'free': (WANTED, '앱 설치 없이, 가입 없이', -2),
}


def fmt(n):
    s = f'{n:.1f}'
    return s[:-2] if s.endswith('.0') else s


def outline(font, text, track):
    size = 100 / font['head'].unitsPerEm
    glyphs, cmap = font.getGlyphSet(), font.getBestCmap()
    x, out = 0.0, []
    for c in text:
        g = glyphs[cmap[ord(c)]]
        pen = SVGPathPen(glyphs, ntos=fmt)
        g.draw(TransformPen(pen, (size, 0, 0, -size, x, 0)))
        out.append(pen.getCommands())
        x += g.width * size + track
    return {'w': round(x - track, 1), 'd': ''.join(out)}


data = {
    'num': [outline(GASOEK, str(n), 0) for n in range(10)],
    **{k: outline(*v) for k, v in LINES.items()},
}
body = json.dumps(data, ensure_ascii=False, separators=(',', ':'))
(ROOT / 'src/admin/outline.ts').write_text(
    '// QR 인쇄용 윤곽선 (scripts/outline.py)\n'
    'export interface Outline {\n  w: number;\n  d: string;\n}\n'
    'const data = ' + body + ';\nexport default data;\n',
    encoding='utf-8',
)
print({k: (v['w'], len(v['d'])) for k, v in data.items() if isinstance(v, dict)})
