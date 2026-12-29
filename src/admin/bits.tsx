import { useSyncExternalStore, type ReactNode } from 'react';
import type { Msg, Who } from '../../shared/types';
import { Avatar } from '../ui/face';
import type { Line } from '../ui/Thread';
import { a } from './state';

const mq = matchMedia('(min-width: 900px)');
export const useWide = () =>
  useSyncExternalStore(
    (f) => {
      mq.addEventListener('change', f);
      return () => mq.removeEventListener('change', f);
    },
    () => mq.matches,
  );

export const useWho = (w: Who): Who => a((s) => s.members[w.id] ?? w);
export const LiveAv = ({ who, size }: { who: Who; size?: number }) => <Avatar who={useWho(who)} size={size} />;
export function LiveName({ m }: { m: Line }) {
  if (!m.who)
    return (
      <>
        직원<i>({m.staff ?? '카운터'})</i>
      </>
    );
  return <Named who={m.who} />;
}
export function Named({ who }: { who: Who }) {
  const w = useWho(who);
  return (
    <span>
      {w.t}테이블<i>({w.nick})</i>
    </span>
  );
}
export const pickWho = (id: string) => a.set({ who: id });
export const pickMsg = (m: Msg) => a.set({ msg: m });

export const Head = ({ t, children }: { t: string; children?: ReactNode }) => (
  <header className="ahead">
    <h1>{t}</h1>
    {children}
  </header>
);
