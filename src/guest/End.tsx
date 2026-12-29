import type { ByeWhy } from '../../shared/types';
import { span } from '../lib/util';

import { Board, Front } from './Entry';
import { g } from './state';

const HEAD: Record<ByeWhy, [string, string]> = {
  staff: ['오늘의 테이블톡', '자리가 정리됐어요. 함께해 주셔서 고마워요.'],
  self: ['오늘의 테이블톡', '채팅에서 나왔어요. 함께해 주셔서 고마워요.'],
  replaced: ['오늘의 테이블톡', '새 손님이 앉으면서 자리가 넘어갔어요.'],
  idle: ['오늘의 테이블톡', '오래 비어 있어서 자리를 정리했어요.'],
  day: ['오늘 영업을 마쳤어요', '다음에 또 만나요.'],
  kick: ['직원이 내보냈어요', '궁금한 점은 카운터에 물어봐 주세요.'],
  ban: ['지금은 다시 들어올 수 없어요', '궁금한 점은 카운터에 물어봐 주세요.'],
  unknown: ['오늘의 테이블톡', '자리가 정리됐어요.'],
};
/** 퇴장 후 재입장 시 직원 확인 */
const STAFFED = '아직 자리에 계시면 테이블 QR을 찍어 주세요\n직원이 확인하고 이어 드려요';
const BACK: Partial<Record<ByeWhy, string>> = {
  self: '다시 들어오려면 테이블 QR을 찍어 주세요',
  staff: STAFFED,
  replaced: STAFFED,
  idle: STAFFED,
  unknown: '다시 들어오려면 테이블 QR을 찍어 주세요',
};
const two = (n: number) => String(n).padStart(2, '0');
const stamp = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** 당일 이용 내역. 강제 퇴장 제외. */
export function End() {
  const bye = g((s) => s.bye) ?? { why: 'unknown' as const };
  const [title, text] = HEAD[bye.why] ?? HEAD.unknown;
  const back = BACK[bye.why];
  const r = bye.receipt;
  const out = bye.why === 'kick' || bye.why === 'ban';
  if (out || !r)
    return (
      <Front sign={<Board big={out ? '퇴장' : '이용 종료'} />}>
        <div className="gate">
          <h1>{out ? title : text}</h1>
          <p>{out ? text : back}</p>
        </div>
      </Front>
    );
  // 입장 시각 기반 바코드
  const bars = [...String(r.at), ...String(r.at).slice(4)].flatMap((c, i) => [1 + (Number(c) % 3), 1 + ((Number(c) + i) % 3)]);
  const wide = bars.slice(0, -1).reduce((a, b) => a + b, 0);
  let x = 0;
  return (
    <main className="end">
      <h1 className="g">{title}</h1>
      <p>{text}</p>
      <div className="paper-wrap">
        <div className="paper">
          <h2>압구정편의점 부산서면점</h2>
          <p>부산진구 중앙대로680번가길 56</p>
          <hr />
          <dl>
            <dt>테이블</dt>
            <dd>
              {two(r.t)}번 ({r.nick})
            </dd>
            <dt>입장</dt>
            <dd>{stamp(r.at)}</dd>
          </dl>
          <hr />
          <dl>
            <dt>보낸 메시지</dt>
            <dd>{r.msgs}</dd>
            <dt>대화한 테이블</dt>
            <dd>{r.tables}</dd>
            <dt>짠</dt>
            <dd>{r.cheers}</dd>
          </dl>
          <hr />
          <p className="sum">
            <span>합계</span>
            <span>{span(r.mins)}</span>
          </p>
          <svg className="bar" viewBox={`0 0 ${wide} 20`} preserveAspectRatio="none" aria-hidden="true">
            {bars.map((w, i) => {
              const at = x;
              x += w;
              return i % 2 ? null : <rect key={i} x={at} width={w} height="20" />;
            })}
          </svg>
        </div>
      </div>
      {back && (
        <p className="again">
          <span>{back}</span>
        </p>
      )}
    </main>
  );
}
