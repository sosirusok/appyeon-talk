import { GamesBanner, openGames } from './Games';
import { GameArt } from '../ui/GameArt';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CALLS } from '../../shared/rules';
import type { Room, Who } from '../../shared/types';
import { useLayer } from '../lib/nav';
import { canPush, needsHome } from '../lib/push';
import { now, save, useTick } from '../lib/util';
import { ICE } from '../lib/words';
import { Icon } from '../ui/icons';
import { confirm, oops, Row, Sheet, toast } from '../ui/kit';
import { arrange, Bubble, CheersLine, jumpTo, Scroller, StaffFace, type Item, type Line } from '../ui/Thread';
import { Composer } from '../ui/Composer';
import { key, useLock } from './Lobby';
import {
  alertsOn,
  call,
  discard,
  fresh,
  g,
  hint,
  load,
  others,
  partyOf,
  readRoom,
  retry,
  say,
  shut,
  titleOf,
  type Local,
} from './state';
import { LiveAv, LiveName, Net, open, openWho, presence, ui } from './ui';

const NONE: Local[] = [];
const EMPTY: Line[] = [];

export function RoomView() {
  const room = g((s) => (s.room ? s.rooms[s.room] : undefined));
  const draft = g((s) => s.draft);
  const id = room?.id ?? draft ?? '';
  const log = g((s) => s.logs[id]);
  const box = g((s) => s.outbox[id] ?? NONE);
  const me = g((s) => s.me);
  const reply = ui((s) => s.reply[id]);
  const [people, setPeople] = useState(false);
  const [menu, setMenu] = useState(false);
  const [out, setOut] = useState(false);
  const born = useRef(now()).current;
  const sheet = useRef<HTMLElement>(null);
  const staff = room ? room.k === 'staff' : draft === 'staff';
  const to = g((s) => (draft?.startsWith('to:') ? s.members[draft.slice(3)] : undefined));

  const back = () => {
    if (out) return;
    setOut(true);
    setTimeout(shut, 180);
  };
  useLayer(sheet, back);

  const list = useMemo<Line[]>(() => [...(log?.list ?? EMPTY), ...box], [log, box]);
  const items = useMemo(() => arrange(list), [list]);
  const last = list.at(-1);
  // 기록 수신 전 첫인사 추천 보류
  const ready = !room || !!log;
  const solo = !room || room.who.length <= 2;
  const seats = room?.who;

  const hold = useCallback((m: Line) => open({ k: 'msg', r: id, m }), [id]);
  const jump = useCallback((n: number) => void (jumpTo(n) || toast('더 위에 있는 글이에요')), []);
  const redo = useCallback((m: Line) => retry(id, m as Local), [id]);
  const drop = useCallback((m: Line) => discard(m as Local), []);
  const render = useCallback(
    (it: Item) => {
      if (it.t === 'cheers')
        return <CheersLine key={key(it)} list={it.list} big={it.big} name={(m) => (m.who ? fresh(m.who).nick : '직원')} />;
      if (it.t === 'note')
        return (
          <div key={key(it)} className="note">
            {it.m.b}
          </div>
        );
      const m = it.m;
      const mine = m.who?.id === me.id;
      return (
        <Bubble
          key={key(it)}
          m={m}
          head={it.head}
          tail={it.tail}
          mine={mine}
          named={!solo || staff}
          left={mine && m.id > 0 && !staff ? seats?.filter((w) => w.id !== me.id && w.read < m.id).length : 0}
          pop={m.at > born}
          Av={LiveAv}
          Name={LiveName}
          who={openWho}
          hold={hold}
          jump={jump}
          redo={redo}
          drop={drop}
        />
      );
    },
    [me.id, solo, staff, seats, born, hold, jump, redo, drop],
  );

  useEffect(() => {
    const look = () => room && readRoom(room.id);
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [room, log]);

  if (!room && !draft) return null;
  return (
    <section
      ref={sheet}
      className={`room ${staff ? 'staff' : ''} ${out ? 'out' : ''}`}
      aria-label={staff ? '직원 호출' : room ? titleOf(g.get(), room) : '새 대화'}
      tabIndex={-1}
    >
      <header>
        <button type="button" className="ib" aria-label="뒤로" onClick={back}>
          <Icon i="back" />
        </button>
        {staff ? (
          <>
            <StaffFace size={40} />
            <div className="ttl">
              <h1>직원 호출</h1>
              <p>카운터에 요청을 남겨 주세요.</p>
            </div>
          </>
        ) : room ? (
          <Head room={room} showPeople={() => setPeople(true)} />
        ) : (
          to && (
            <button type="button" className="hd" onClick={() => openWho(to.id)}>
              <LiveAv who={to} size={40} />
              <div className="ttl">
                <h1>
                  {to.t}번 · {to.nick}
                </h1>
                <p>{presence(to.on)}</p>
              </div>
            </button>
          )
        )}
        {room?.k === 'dm' && room.open && !room.end && (
          <button type="button" className="ib room-game" aria-label="대화방 게임" onClick={() => openGames(room.id)}>
            <GameArt kind="dice" size={32} />
          </button>
        )}
        {room && room.k === 'dm' && (
          <button type="button" className="ib end" aria-label="메뉴" onClick={() => setMenu(true)}>
            <Icon i="more" />
          </button>
        )}
      </header>
      {room?.k === 'dm' && room.open && !room.end && <GamesBanner roomId={room.id} />}
      {people && room && <RoomPeople list={others(g.get(), room)} close={() => setPeople(false)} />}
      <Net />
      {room && <Stranger room={room} />}
      {room && <Nudge room={room} />}
      <Scroller
        items={items}
        render={render}
        last={last}
        mineLast={last?.who?.id === me.id}
        older={room && log?.more ? () => void load(room.id, 'older') : undefined}
        bottom={() => room && readRoom(room.id)}
        head={
          ready ? (
            !log?.more && !staff && <First who={room ? others(g.get(), room)[0] : to} />
          ) : (
            <p className="loading">지난 대화를 불러오고 있어요</p>
          )
        }
        tail={room && <Typing r={room.id} />}
      />
      <Foot room={room} staff={staff} id={id} empty={ready && !list.length} reply={reply} gone={!room && !staff && !to} />
      {menu && room && <Menu room={room} close={() => setMenu(false)} />}
    </section>
  );
}

function Head({ room, showPeople }: { room: Room; showPeople: () => void }) {
  const list = g((s) => others(s, room));
  const title = g((s) => titleOf(s, room));
  const on = g((s) => list.some((w) => s.members[w.id]?.on));
  const them = list[0];
  return (
    <button type="button" className="hd" onClick={() => them && (list.length === 1 ? openWho(them.id) : showPeople())}>
      <Faces list={list} />
      <div className="ttl">
        <h1>{title}</h1>
        <p>{room.end ? '끝난 대화' : list.length > 1 ? list.map((w) => fresh(w).nick).join(', ') : presence(on)}</p>
      </div>
    </button>
  );
}

function RoomPeople({ list, close }: { list: Who[]; close: () => void }) {
  const me = g((s) => s.me);
  return (
    <Sheet title={'대화 멤버 ' + (list.length + 1) + '명'} close={close}>
      <ul className="people">
        {[me, ...list].map((w) => (
          <li key={w.id}>
            <button
              type="button"
              className="who"
              onClick={() => {
                close();
                openWho(w.id);
              }}
            >
              <LiveAv who={w} size={42} />
              <span>
                {fresh(w).nick}
                <small>
                  {fresh(w).t}번 테이블{me.id === w.id ? ' · 나' : ''}
                </small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

export function Faces({ list, size = 40 }: { list: Who[]; size?: number }) {
  if (list.length <= 1)
    return list[0] ? (
      <LiveAv who={list[0]} size={size} />
    ) : (
      <span className="av none" style={{ '--s': `${size}px` } as React.CSSProperties} />
    );
  return (
    <span className="faces" style={{ '--s': `${size}px` } as React.CSSProperties}>
      <LiveAv who={list[0]!} size={size * 0.68} />
      <LiveAv who={list[1]!} size={size * 0.68} />
    </span>
  );
}

const First = ({ who }: { who?: Who }) =>
  who ? (
    <div className="first">
      <LiveAv who={who} size={92} />
      <h2>
        <b className="g">{fresh(who).t}</b>번 테이블 {fresh(who).nick}
      </h2>
    </div>
  ) : null;

/** 다른 테이블의 첫 대화 요청 */
function Stranger({ room }: { room: Room }) {
  const me = g((s) => s.me.id);
  if (room.k !== 'dm' || room.open || room.end || room.from === me) return null;
  return (
    <div className="strip">
      <span>답하지 않으면 상대는 {g.get().conf.first}번까지만 보낼 수 있어요</span>
      <button type="button" onClick={() => void quit(room)}>
        거절
      </button>
    </div>
  );
}

/** 발신 후 1회 알림 권한 안내 */
function Nudge({ room }: { room: Room }) {
  const me = g((s) => s.me.id);
  const [off, setOff] = useState(
    () => save.get<boolean>('asked') === true || !(needsHome() || (canPush() && Notification.permission === 'default')),
  );
  if (off || room.k !== 'dm' || room.end || !(room.open || room.from === me)) return null;
  const done = () => {
    save.set('asked', true);
    setOff(true);
  };
  return (
    <div className="strip">
      <span>화면을 꺼도 답장이 오면 알려 드릴까요?</span>
      <button
        type="button"
        onClick={() => {
          done();
          alertsOn().then((ok) => ok && toast('이제 답장이 오면 알려 드려요'), oops);
        }}
      >
        알림 켜기
      </button>
      <button type="button" className="x" aria-label="닫기" onClick={done}>
        <Icon i="close" />
      </button>
    </div>
  );
}

function Typing({ r }: { r: string }) {
  useTick(1000);
  const t = g((s) => s.typing[r]);
  const who = g((s) => (t ? s.members[t.who] : undefined));
  if (!t || !who || Date.now() - t.at > 4000) return null;
  return (
    <div className="typing" aria-label={`${who.nick}님이 쓰는 중`}>
      <LiveAv who={who} size={28} />
      <i />
      <i />
      <i />
    </div>
  );
}

async function quit(room: Room) {
  const ok = await confirm({
    title: '대화를 나갈까요?',
    body: '지난 대화가 사라지고, 상대는 이 방으로 더 보낼 수 없어요.',
    yes: '나가기',
    danger: true,
  });
  if (!ok) return;
  shut();
  await call('quit', { r: room.id }).catch(oops);
}

function Foot({
  room,
  staff,
  id,
  empty,
  reply,
  gone,
}: {
  room?: Room;
  staff: boolean;
  id: string;
  empty: boolean;
  reply: ReturnType<typeof ui.get>['reply'][string];
  gone: boolean;
}) {
  const lock = useLock(false);
  const me = g((s) => s.me.id);
  const conf = g((s) => s.conf);
  const sent = g((s) =>
    room && !room.open && room.from === s.me.id
      ? (s.logs[room.id]?.list.filter((m) => m.who?.id === s.me.id).length ?? 0) + (s.outbox[room.id]?.length ?? 0)
      : 0,
  );
  const full = room && !room.open && room.from === me && sent >= conf.first;
  const end = room?.end;
  return (
    <Composer
      keep={id}
      ph={staff ? '직원에게 보내기' : '메시지'}
      send={(b) => {
        say(id, b, { re: reply });
        if (reply) ui.set((s) => ({ reply: { ...s.reply, [id]: undefined } }));
      }}
      cheers={staff ? undefined : () => say(id, '', { k: 'cheers' })}
      typing={room && !staff ? () => hint('typing', { r: room.id }) : undefined}
      reply={reply}
      unreply={() => ui.set((s) => ({ reply: { ...s.reply, [id]: undefined } }))}
      chips={staff ? CALLS : empty ? ICE : undefined}
      menu={staff && (empty ? '필요한 걸 눌러 주세요. 직원만 볼 수 있어요' : ' ')}
      lock={
        gone ? (
          <b>방금 자리를 떠난 손님이에요</b>
        ) : end ? (
          <b>{end === 'gone' ? '상대 테이블이 자리를 떠났어요' : '상대가 대화를 나갔어요'}</b>
        ) : staff ? null : (
          (lock ??
          (full ? (
            <>
              <b>답을 기다리는 중이에요</b>
              상대가 답하면 이어서 보낼 수 있어요
            </>
          ) : null))
        )
      }
    />
  );
}

function Menu({ room, close }: { room: Room; close: () => void }) {
  const mates = g((s) => partyOf(s, s.me.t).filter((m) => m.id !== s.me.id && !room.who.some((w) => w.id === m.id)));
  const them = g((s) => others(s, room).filter((w) => w.t !== s.me.t));
  const go = (f: () => void) => () => {
    close();
    f();
  };
  return (
    <Sheet close={close} label="대화 메뉴">
      {!room.end && (
        <Row
          i="plus"
          note={
            !room.open
              ? '상대가 답장한 뒤에 초대할 수 있어요.'
              : mates.length
                ? '같은 테이블의 일행을 이 대화방에 초대해요.'
                : '초대할 수 있는 일행이 없어요.'
          }
          onClick={room.open && mates.length ? go(() => open({ k: 'invite', r: room.id })) : undefined}
        >
          일행 부르기
        </Row>
      )}
      {them.map((w) => (
        <Row key={w.id} i="user" onClick={go(() => openWho(w.id))}>
          {w.t}번 · {fresh(w).nick} 프로필
        </Row>
      ))}
      {them[0] && (
        <Row
          i="siren"
          onClick={go(() => open({ k: 'report', on: { who: them[0]!.id, r: room.id, name: `${them[0]!.t}번 · ${them[0]!.nick}` } }))}
        >
          신고하기
        </Row>
      )}
      <Row i="exit" danger onClick={go(() => void quit(room))}>
        대화 나가기
      </Row>
    </Sheet>
  );
}
