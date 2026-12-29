/** 서버·클라이언트 공통 입력 규칙 */

export const TABLES = 33;

/** 성별 수정 기한(분) */
export const FIX_SEX = 10;
/** 재실 응답 후 QR 재확인 기한(초) */
export const PROOF = 60;
export const MAX = {
  nick: 8,
  msg: 300,
  line: 24,
  title: 34,
  notice: 80,
  party: 12,
  room: 8,
  people: 20,
  photo: 220_000,
} as const;

/** 비표시 문자, 방향 제어 문자, 과도한 결합 문자 제거. 이모지 조합 유지. */
export function clean(raw: string, max: number, lines = false): string {
  let s = raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, ' ')
    .replace(/[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200C\u200E\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0]/g, '')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1');
  s = lines
    ? s
        .split('\n')
        .map((l) => l.replace(/\s+$/u, ''))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
    : s.replace(/\s+/gu, ' ');
  return [...s.trim()].slice(0, max).join('').trim();
}

const RESERVED = /직원|사장|매니저|관리자|운영자|스태프|스탭|알바|카운터|압편|admin|staff|manager/i;

export function badNick(nick: string): 'short' | 'reserved' | null {
  if (!/[\p{L}\p{N}\p{Emoji_Presentation}]/u.test(nick)) return 'short';
  if (RESERVED.test(nick.replace(/[\s._-]/g, ''))) return 'reserved';
  return null;
}

// 일상 표현과 겹치는 단어는 매장별 금칙어로 관리
const SWEAR = [
  '[시씨씹쉬][0-9~!@#^&*._-]{0,3}[발빨벌팔]',
  'ㅅ[0-9~!@#^&*._-]{0,2}ㅂ',
  'ㅆ[0-9~!@#^&*._-]{0,2}ㅂ',
  '[병븅빙][0-9~!@#^&*._-]{0,3}신',
  'ㅂ[0-9~!@#^&*._-]{0,2}ㅅ',
  '개[0-9~!@#^&*._-]{0,2}[새세][끼키]',
  '지[0-9~!@#^&*._-]{0,2}랄',
  'ㅈ[0-9~!@#^&*._-]{0,2}ㄹ',
  '좆|존나|졸라',
  '니[ ]?[애에]미|느금마?',
  '창[녀년]|걸레[년놈]|[쌍썅]년|미친[년놈]',
  '섹[0-9~!@#^&*._-]{0,2}스',
  '강간|조건만남|원나잇',
];
const SAFE = /시발(점|역)|병신년|지랄탄/g;

export function mask(text: string, extra: string[], on: boolean): string {
  const list = [...(on ? SWEAR : []), ...extra.map((w) => w.trim()).filter(Boolean).map(escape)];
  if (!list.length) return text;
  const keep: string[] = [];
  const held = on ? text.replace(SAFE, (m) => `\u0001${keep.push(m) - 1}\u0002`) : text;
  const out = held.replace(new RegExp(list.join('|'), 'giu'), (m) => '*'.repeat([...m].length));
  return out.replace(/\u0001(\d+)\u0002/g, (_, i: string) => keep[Number(i)] ?? '');
}

export function hasSwear(text: string, extra: string[], on: boolean): boolean {
  return mask(text, extra, on) !== text;
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 전체 채팅 전화번호 마스킹 */
export function maskPhone(text: string): string {
  return text.replace(/(01[016789])([-. ]?)\d{3,4}([-. ]?)\d{4}(?!\d)/g, '$1-****-****');
}

export const label = (t: number, nick: string) => `${t}테이블(${nick})`;
export const two = (n: number) => String(n).padStart(2, '0');

type Want = 'm' | 'f' | 'any';
/** 모집글 기본 제목 접미사 */
export const SEEK: Record<Want, string> = { any: '(성별 무관)', m: '(남자 테이블)', f: '(여자 테이블)' };
/** 테이블 인원 및 모집 대상별 기본 제목 */
export function makeTitle(m: number, f: number, want: Want): string {
  const us = m && f ? `혼성 ${m + f}명` : m ? `남자 ${m}명` : `여자 ${f}명`;
  return `저희는 ${us}이에요. 같이 얘기해요! ${SEEK[want]}`;
}

export const WHY = ['욕설·비방', '성적인 말', '불쾌한 사진', '도배·광고', '손님이 아닌 것 같음', '기타'] as const;
export const CALLS = ['물 주세요', '주문할게요', '계산할게요', '테이블 치워 주세요', '불편한 일이 있어요'] as const;
