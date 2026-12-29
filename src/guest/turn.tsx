import { useEffect, useRef } from 'react';
import type { Party, Turn } from '../../shared/types';
import { useAwake } from '../lib/awake';
import { ApiError, insist, once, shaky } from '../lib/net';
import { ago, clock, now, useTick } from '../lib/util';
import { why } from '../lib/words';
import { Avatar } from '../ui/face';
import { Btn } from '../ui/kit';

/** 입장 대기 */
export type Wait = Extract<Turn, { wait: unknown }>['wait'];

/** 요청 티켓으로 처리 상태 조회 */
export function useTicket(wait: Wait | null, again: (w: Wait) => Promise<void>, fail: (e: unknown) => void) {
  const f = useRef({ wait, again, fail });
  f.current = { wait, again, fail };
  useAwake(!!wait);
  useEffect(() => {
    if (!wait) return;
    let live = true;
    let busy = false;
    const ask = () => {
      const w = f.current.wait;
      if (busy || !live || !w) return;
      busy = true;
      f.current
        .again(w)
        .catch((e: unknown) => {
          if (live && !shaky(e)) f.current.fail(e);
        })
        .finally(() => (busy = false));
    };
    const t = setInterval(ask, 1800);
    // 화면 복귀 시 즉시 조회
    const look = () => document.visibilityState === 'visible' && ask();
    document.addEventListener('visibilitychange', look);
    return () => {
      live = false;
      clearInterval(t);
      document.removeEventListener('visibilitychange', look);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wait?.ticket]);
}

/** 기존 팀의 오퇴장 방지를 위한 취소 요청 재시도 */
export const giveUp = (w: Wait) => void insist(() => once('unjoin', { ticket: w.ticket }), 40).catch(() => {});

/** 기한 만료 또는 팀 교체로 무효화된 티켓 */
export const lapsed = (e: unknown) =>
  e instanceof ApiError && e.code === 'missing' ? '기다리던 시간이 지났어요. 다시 눌러 주세요' : why(e);

/** 직원 처리 단계는 카운트다운 제외 */
export function useLeft(w: Wait | null) {
  const timed = !!w && w.state !== 'staff';
  useTick(250, timed);
  return timed ? Math.max(0, Math.ceil((w.until - now()) / 1000)) : null;
}

export function waitWords(no: number, w: Wait): [string, string] {
  if (w.kind === 'back')
    return w.mode === 'with' && !w.kick
      ? ['일행인지 물어보고 있어요', `${no}번에 계신 분이나 직원이 확인하면 바로 들어가요.`]
      : ['직원이 확인하고 있어요', `${w.kick ? '' : '조금 전에 정리된 자리예요. '}직원이 확인하면 바로 들어가요.`];
  if (w.state === 'asking') return ['이전 손님의 퇴장을 확인 중이에요', '응답이 없으면 자동으로 입장돼요.'];
  if (w.state === 'claim')
    return ['테이블을 다시 확인하고 있어요', '이전 손님에게 QR 확인을 요청했어요. 응답이 없으면 자동으로 입장돼요.'];
  return ['직원이 확인하고 있어요', `${no}번 테이블에 다른 입장 기록이 있어요. 직원이 확인하면 바로 입장돼요.`];
}

export const STAY = {
  new: ['다른 분이 이용 중인 테이블이에요', '테이블 번호가 맞는지 확인한 뒤 직원에게 알려 주세요.'],
  back: ['지금은 다시 들어올 수 없어요', '아직 자리에 계시면 직원에게 말씀해 주세요.'],
} as const;

/** 현재 테이블 이용자 목록 */
export function Sitting({ p, tone, answer }: { p: Party; tone: 'white' | 'line'; answer: (mode: 'with' | 'new') => void }) {
  // 한 줄 표시
  const some = p.who.length > 5 ? 4 : 5;
  return (
    <>
      <ul>
        {p.who.slice(0, some).map((w) => (
          <li key={w.id}>
            <Avatar who={w} size={50} />
            <span>{w.nick}</span>
          </li>
        ))}
        {p.who.length > some && <li className="more">+{p.who.length - some}</li>}
      </ul>
      <p className="since">
        {clock(p.at)}에 앉았어요. {now() - p.seen < 90_000 ? '지금도 채팅을 보고 있어요' : `채팅은 ${ago(p.seen)}까지 봤어요`}
      </p>
      <Btn big tone={tone} onClick={() => answer('with')}>
        네, 일행이에요
      </Btn>
      <Btn big tone={tone} onClick={() => answer('new')}>
        아니요, 새로 왔어요
      </Btn>
    </>
  );
}
