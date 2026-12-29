import { useEffect, useState } from 'react';
import type { Msg } from '../../shared/types';
import { create } from '../lib/store';
import { Avatar } from '../ui/face';
import type { Line } from '../ui/Thread';
import { g, useWho } from './state';
import type { Who } from '../../shared/types';

export interface Target {
  who?: string;
  msg?: number;
  r?: string;
  post?: string;
  /** 신고 화면에 보여 줄 이름 */
  name: string;
}
type Sheet =
  | { k: 'who'; id: string }
  | { k: 'table'; no: number }
  | { k: 'msg'; r: string; m: Msg }
  | { k: 'post' }
  | { k: 'me' }
  | { k: 'invite'; r: string }
  | { k: 'report'; on: Target };

/** 한 번에 하나만 뜨는 시트 */
export const ui = create<{ sheet: Sheet | null; reply: Record<string, Msg | undefined> }>({ sheet: null, reply: {} });
export const open = (sheet: Sheet) => ui.set({ sheet });
export const close = () => ui.set({ sheet: null });
export const openWho = (id: string) => open(id === g.get().me.id ? { k: 'me' } : { k: 'who', id });

/** 공통 연결 상태 알림 */
export function Net() {
  const net = g((s) => s.net);
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (net === 'on') return setShow(false);
    const t = setTimeout(() => setShow(true), 1500);
    return () => clearTimeout(t);
  }, [net]);
  return show ? (
    <div className="net">{net === 'off' ? '인터넷이 끊겼어요. 돌아오면 바로 이어져요' : '다시 연결하는 중이에요'}</div>
  ) : null;
}

export const presence = (on: boolean) => (on ? '접속 중' : '잠깐 자리 비움');

// 재실 중인 손님은 최신 프로필 사용
export const LiveAv = ({ who, size }: { who: Who; size?: number }) => <Avatar who={useWho(who)} size={size} />;

export function LiveName({ m }: { m: Line }) {
  if (!m.who)
    return (
      <>
        <strong>직원</strong> {m.staff ?? '카운터'}
      </>
    );
  return <WhoName who={m.who} />;
}
export function WhoName({ who }: { who: Who }) {
  const w = useWho(who);
  const mate = g((s) => s.me.t === w.t);
  return (
    <span className={mate ? 'mate' : undefined}>
      <strong>{w.t}번</strong> {w.nick}
    </span>
  );
}
