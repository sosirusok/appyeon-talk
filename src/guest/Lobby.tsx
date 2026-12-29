import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { label } from '../../shared/rules';
import type { Msg } from '../../shared/types';
import { clock, now, save, useTick } from '../lib/util';
import { Pips } from '../ui/brand';
import { Btn, toast } from '../ui/kit';
import { arrange, Bubble, CheersLine, EnterLine, jumpTo, Scroller, type Item, type Line } from '../ui/Thread';
import { Composer } from '../ui/Composer';
import { countOf, discard, fresh, g, load, muted, needScan, partyOf, reading, retry, say, seenLobby, type Local } from './state';
import { LiveAv, LiveName, open, openWho, ui } from './ui';

const NONE: Local[] = [];
const cheerName = (m: Line) => {
  if (!m.who) return '직원';
  const w = fresh(m.who);
  return label(w.t, w.nick);
};
export const key = (it: Item) => (it.t === 'cheers' ? `c${it.list[0]!.cid ?? it.list[0]!.id}` : (it.m.cid ?? it.m.id));

export function Lobby() {
  const log = g((s) => s.logs.lobby);
  const box = g((s) => s.outbox.lobby ?? NONE);
  const blocks = g((s) => s.blocks);
  const me = g((s) => s.me.id);
  const reply = ui((s) => s.reply.lobby);
  const slow = g((s) => s.conf.slow);
  const born = useRef(now()).current;

  const list = useMemo<Line[]>(() => {
    const all: Line[] = [...(log?.list ?? []), ...box];
    return blocks.length ? all.filter((m) => !m.who || !blocks.includes(m.who.id)) : all;
  }, [log, box, blocks]);
  const items = useMemo(() => arrange(list), [list]);
  const last = list.at(-1);
  const held = g((s) => s.held);
  const spoke = useMemo(
    () =>
      slow
        ? list.findLast(
            (m) => m.who?.id === me && (m.k === 'text' || m.k === 'cheers') && (m.id > 0 || (m as Local).state === 'sending'),
          )
        : undefined,
    [list, me, slow],
  );

  const lock = useLock(true);
  const cheers = () => say('lobby', '', { k: 'cheers' });

  // 개인 대화 최초 안내
  const [tip, setTip] = useState(() => !save.get<boolean>('tip'));
  const learned = useCallback(() => {
    save.set('tip', true);
    setTip(false);
  }, []);
  const who = useCallback(
    (id: string) => {
      learned();
      openWho(id);
    },
    [learned],
  );

  const hold = useCallback((m: Line) => open({ k: 'msg', r: 'lobby', m }), []);
  const jump = useCallback((id: number) => void (jumpTo(id) || toast('더 위에 있는 글이에요')), []);
  const redo = useCallback((m: Line) => retry('lobby', m as Local), []);
  const drop = useCallback((m: Line) => discard(m as Local), []);

  const render = useCallback(
    (it: Item) => {
      if (it.t === 'cheers') return <CheersLine key={key(it)} list={it.list} big={it.big} name={cheerName} />;
      if (it.t === 'note') return <Enter key={key(it)} m={it.m} />;
      return (
        <Bubble
          key={key(it)}
          m={it.m}
          head={it.head}
          tail={it.tail}
          mine={it.m.who?.id === me}
          named
          pop={it.m.at > born}
          Av={LiveAv}
          Name={LiveName}
          who={who}
          hold={hold}
          jump={jump}
          redo={redo}
          drop={drop}
        />
      );
    },
    [me, born, who, hold, jump, redo, drop],
  );

  return (
    <>
      <Scroller
        items={items}
        render={render}
        last={last}
        mineLast={!!last?.who && last.who.id === me}
        older={log?.more ? () => void load('lobby', 'older') : undefined}
        away={reading}
        bottom={() => {
          const id = g.get().logs.lobby?.list.at(-1)?.id;
          if (id && document.visibilityState === 'visible') seenLobby(id);
        }}
        head={!log?.more && <Hello />}
        tail={
          !lock &&
          log &&
          !log.more &&
          list.every((m) => m.k === 'enter') && (
            <div className="blank">
              <img src="/art/cheers.webp" width={100} alt="" />
              <p>첫 인사를 기다리고 있어요</p>
              <small>먼저 건배 인사를 건네 보세요.</small>
              <Btn onClick={cheers}>짠!</Btn>
            </div>
          )
        }
      />
      {tip && !lock && (
        <div className="strip">
          <span>프로필을 누르면 1:1 대화를 시작할 수 있어요.</span>
          <button type="button" onClick={learned}>
            확인
          </button>
        </div>
      )}
      <Composer
        keep="lobby"
        ph={slow ? `${slow}초에 한 번 보낼 수 있어요` : '전체 채팅에 메시지 보내기'}
        until={slow ? Math.max(held, spoke ? spoke.at + slow * 1000 : 0) : 0}
        send={(b) => {
          say('lobby', b, { re: reply });
          if (reply) ui.set((s) => ({ reply: { ...s.reply, lobby: undefined } }));
        }}
        cheers={cheers}
        reply={reply}
        unreply={() => ui.set((s) => ({ reply: { ...s.reply, lobby: undefined } }))}
        lock={lock}
      />
    </>
  );
}

const Hello = () => {
  const shop = g((s) => s.conf.branch);
  return (
    <div className="hello">
      <b>전체 채팅</b>
      {shop} 손님들과 함께하는 공간이에요.
    </div>
  );
};

function Enter({ m }: { m: Msg }) {
  const t = m.who?.t ?? 0;
  // 입장자 재실 시 현재 인원 표시
  const party = g((s) => (Math.abs((s.tables[t]?.at ?? 0) - m.at) < 120_000 ? partyOf(s, t) : NOBODY));
  return <EnterLine t={t} pips={party.length ? <Pips {...countOf(party)} /> : null} />;
}
const NOBODY: never[] = [];

/** 입력 제한 사유. 제한이 없으면 null. */
export function useLock(lobby: boolean): ReactNode {
  useTick(15_000);
  const until = g(muted);
  const scan = g(needScan);
  const freeze = g((s) => s.conf.freeze);
  if (until)
    return (
      <>
        <b>잠시 채팅을 보낼 수 없어요</b>
        {clock(until)}부터 다시 쓸 수 있어요
      </>
    );
  if (scan)
    return (
      <>
        <b>아직 매장에 계세요?</b>
        카메라로 테이블 QR을 다시 찍으면 이어서 쓸 수 있어요
      </>
    );
  if (lobby && freeze)
    return (
      <>
        <b>전체 채팅은 잠시 공지 전용이에요</b>
        개별 대화방은 계속 이용할 수 있어요.
      </>
    );
  return null;
}
