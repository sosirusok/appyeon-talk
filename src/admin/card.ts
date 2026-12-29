import { encode } from 'uqr';
import art, { type Outline } from './outline';

/** A6(105 × 148 mm), 좌표 단위 0.1 mm */
export const W = 1050;
export const H = 1480;

const INK = '#14141b';
const LAVENDER = '#b29aff';

const LOGO: [number, string][] = [
  [3, 'M9 2.5h9a6 6 0 0 1 0 12H9a6 6 0 0 1 0-12z M33 0v18 M33 9h10 M8 20v13.500h28V20 M8 26.700h28'],
  [54, 'M1 2.500h26 M8.500 2.500v12 M19.500 2.500v12 M1 14.500h26 M38 0v22 M29 5.500h9 M29 12.500h9 M8 21v12.500h33'],
  [123, 'M23 2.500H4v31h19 M4 18h17 M32 1v34 M23 18h9 M41.500 0v36'],
  [
    174,
    'M13 5h4a10.500 10.500 0 0 1 10.500 10.500v5a10.500 10.500 0 0 1-10.500 10.500h-4a10.500 10.500 0 0 1-10.500-10.500v-5a10.500 10.500 0 0 1 10.500-10.500z M39 0v36',
  ],
  [225, 'M8 0v12.500h28V0 M8 6.300h28 M0 17.800h44 M6 23.200h31.500v5.200H8.200v5.200H39'],
  [276, 'M37 2.500H8v11h29 M8 8h27 M22 13.500v6.500 M0 20.300h44 M7 26h29.500v10'],
];

const put = (o: Outline, x: number, y: number, size: number, fill: string, mid = false) =>
  `<path transform="translate(${(mid ? x - (o.w * size) / 200 : x).toFixed(1)} ${y}) scale(${size / 100})" fill="${fill}" d="${o.d}"/>`;

/** 여백 4모듈을 포함한 QR 경로. 같은 행의 인접 모듈 병합. */
function qr(text: string, x: number, y: number, size: number): string {
  const { data, size: n } = encode(text, { ecc: 'Q', border: 4 });
  const d: string[] = [];
  data.forEach((row, r) => {
    for (let c = 0; c < n; c++) {
      if (!row[c]) continue;
      const from = c;
      while (c < n && row[c]) c++;
      d.push(`M${from} ${r}h${c - from}v1h${from - c}z`);
    }
  });
  return `<path transform="translate(${x} ${y}) scale(${size / n})" shape-rendering="crispEdges" fill="${INK}" d="${d.join('')}"/>`;
}

// 인쇄용 벡터 로고와 글리프
const mark =
  '<g transform="translate(62 60) scale(1.22)">' +
  '<g transform="rotate(-10 50 50)"><path d="M50 17C5 17 6 63 23 71L17 85Q29 84 39 78C93 89 105 17 50 17Z" fill="#b79dff"/>' +
  '<path d="M35 43v4m23-4v4M38 56q9 10 19 0" fill="none" stroke="#16161e" stroke-width="6" stroke-linecap="round"/></g>' +
  '<path d="M80 5 Q81 20 96 21Q81 23 80 37Q78 23 64 21Q78 20 80 5" fill="#71efc8" stroke="#16161e" stroke-width="3"/></g>';

/** 인쇄 테마 공통 QR 배경 및 여백 */
export function card(no: number, url: string, light = false): string {
  const bg = light ? '#fff' : INK;
  const fg = light ? INK : '#fff';
  const accent = light ? '#604591' : LAVENDER;
  const rule = light ? '#c4c0cd' : '#42414f';
  const number = [...String(no).padStart(2, '0')].map((digit, i) => put(art.num[Number(digit)]!, 759 + 113 * i, 184, 157, accent)).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">` +
    `<rect width="${W}" height="${H}" fill="${bg}"/>${mark}` +
    `<g transform="translate(206 91) scale(1.38)" fill="none" stroke="${fg}" stroke-width="5.2">${LOGO.map(([x, d]) => `<path transform="translate(${x} 3)" d="${d}"/>`).join('')}</g>` +
    `${number}<path d="M72 232H978" stroke="${rule}" stroke-width="3"/>` +
    put(art.how1, W / 2, 370, 99, fg, true) +
    put(art.how2, W / 2, 489, 107, accent, true) +
    `<rect x="183" y="559" width="684" height="684" rx="56" fill="#fff" stroke="${light ? rule : 'none'}" stroke-width="3"/>` +
    qr(url, 200, 576, 650) +
    put(art.free, W / 2, 1377, 65, fg, true) +
    '</svg>'
  );
}

/** A6 카드 이미지. 너비 2100px 기준 508dpi. */
export async function png(svg: string, w = W * 2): Promise<Uint8Array> {
  const src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = w;
    c.height = Math.round((w * H) / W);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png'));
    c.width = c.height = 0;
    if (!blob) throw new Error('png');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(src);
  }
}

export function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const el = document.createElement('a');
  el.href = url;
  el.download = name;
  document.body.append(el);
  el.click();
  el.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
