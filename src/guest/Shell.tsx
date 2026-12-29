import { Fragment } from 'react';
import { ChevronRight, MapPin } from 'lucide-react';
import { Games, GamesBanner, openGames } from './Games';
import { GameArt } from '../ui/GameArt';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Ask as Question } from '../../shared/types';
import { useLayer } from '../lib/nav';
import { shaky } from '../lib/net';
import { pushOn } from '../lib/push';
import { chime } from '../lib/sound';
import { now, useTick } from '../lib/util';
import { Logo, Plate } from '../ui/brand';
import { Avatar } from '../ui/face';
import { Icon, type IconName } from '../ui/icons';
import { Btn, oops, Sheet, toast } from '../ui/kit';
import { Lobby } from './Lobby';
import { Mine } from './Mine';
import { Sheets } from './People';
import { Posts } from './Posts';
import { RoomView } from './RoomView';
import { alertsOn, call, fresh, g, openRoom, partyOf, unreadTotal, type Guest, type Tab } from './state';
import { Tables } from './Tables';
import { giveUp, lapsed, Sitting, STAY, useLeft, useTicket, waitWords, type Wait } from './turn';
import { close, LiveAv, Net, open, WhoName } from './ui';

const TABS: [Tab, string, IconName][] = [
  ['lobby', '전체 채팅', 'lobby'],
  ['post', '모집', 'post'],
  ['table', '테이블', 'table'],
  ['mine', '내 대화', 'dm'],
];

export function Shell() {
  const tab = g((s) => s.tab);
  const over = g((s) => !!(s.room || s.draft));
  const view = g((s) => s.view);
  const unread = g(unreadTotal);
  useEffect(() => {
    document.title = unread ? `(${unread}) 압편 테이블톡` : '압편 테이블톡';
    return () => void (document.title = '압편 테이블톡');
  }, [unread]);
  useEffect(() => {
    // 기존 알림 구독 복원
    if (pushOn()) alertsOn().catch(() => {});
    const go = (e: MessageEvent<{ r?: string }>) => e.data?.r && g.get().rooms[e.data.r] && show(e.data.r);
    navigator.serviceWorker?.addEventListener('message', go);
    return () => navigator.serviceWorker?.removeEventListener('message', go);
  }, []);
  return (
    <>
      <main className="shell">
        {tab === 'lobby' && (
          <>
            <Top />
            <GamesBanner />
            <Bulletin />
          </>
        )}
        <Net />
        {tab === 'lobby' ? <Lobby /> : tab === 'post' ? <Posts /> : tab === 'table' ? <Tables /> : <Mine />}
        <nav className="tabs">
          {TABS.map(([k, t, i]) => (
            <Fragment key={k}>
              {k === 'table' && (
                <button type="button" className="game-shortcut" onClick={() => openGames()}>
                  <GameArt kind="dice" size={42} />
                  게임
                </button>
              )}
              <TabBtn k={k} t={t} i={i} on={tab === k} />
            </Fragment>
          ))}
        </nav>
      </main>
      {over && <RoomView key={view} />}
      <Sheets />
      <Games />
      <Move />
      <Ask />
      <Pop />
    </>
  );
}

function TabBtn({ k, t, i, on }: { k: Tab; t: string; i: IconName; on: boolean }) {
  const n = g((s) => (k === 'mine' ? unreadTotal(s) : 0));
  const dot = g((s) => k === 'lobby' && !on && (s.logs.lobby?.list.at(-1)?.id ?? 0) > s.seen);
  return (
    <button type="button" aria-current={on ? 'page' : undefined} onClick={() => g.set({ tab: k })}>
      <Icon i={i} />
      {t}
      {n > 0 && <b className="cnt">{n > 99 ? '99+' : n}</b>}
      {dot && <b className="dot" role="img" aria-label="새 글" />}
    </button>
  );
}

function MyBtn() {
  const me = g((s) => s.me);
  return (
    <button type="button" className="mebtn" aria-label={`내 정보, ${me.t}번 테이블 ${me.nick}`} onClick={() => open({ k: 'me' })}>
      <span>
        <b>{String(me.t).padStart(2, '0')}</b>번
      </span>
      <Avatar who={me} size={34} sex={false} />
    </button>
  );
}

function Top() {
  const n = g((s) => Object.values(s.members).filter((m) => m.on).length);
  return (
    <header className="top">
      <Logo />
      <button type="button" className="now" onClick={() => g.set({ tab: 'table' })}>
        <i />
        <b>{n}</b>명 접속
      </button>
      <MyBtn />
    </header>
  );
}

export const Title = ({ t }: { t: string }) => (
  <header className="title">
    <h1 className="g">{t}</h1>
    <MyBtn />
  </header>
);

function Bulletin() {
  const news = g((s) => s.conf.notice);
  const post = g((s) => s.posts.find((p) => !s.blocks.includes(p.by.id)));
  const branch = g((s) => s.conf.branch);
  const [expanded, setExpanded] = useState(false);
  if (!news && !post)
    return branch ? (
      <div className="location">
        <MapPin size={14} />
        {branch}
      </div>
    ) : null;
  return (
    <button
      type="button"
      className="bulletin"
      aria-expanded={news ? expanded : undefined}
      onClick={() => (news ? setExpanded(!expanded) : g.set({ tab: 'post' }))}
    >
      <Icon i={news ? 'horn' : 'post'} />
      <strong>{news ? '매장 공지' : '모집 중'}</strong>
      <span>{news || (post && post.t + '번 · ' + post.title)}</span>
      {news ? <Icon i="down" /> : <ChevronRight size={18} />}
    </button>
  );
}

/** 대화방 진입 전 시트 닫기 */
function show(room: string) {
  close();
  openRoom(room);
}

/** 다른 화면을 보는 중에 온 1:1 메시지 */
function Pop() {
  const pop = g((s) => s.pop);
  useEffect(() => {
    if (!pop) return;
    const t = setTimeout(() => g.set({ pop: null }), 4500);
    return () => clearTimeout(t);
  }, [pop]);
  // 자리 이동 우선 처리
  const moving = g((s) => !!s.move);
  if (!pop || moving) return null;
  const { m } = pop;
  return (
    <button key={m.id} type="button" className={`popup ${m.who ? '' : 'st'}`} onClick={() => show(pop.room)}>
      {m.who ? (
        <LiveAv who={m.who} size={40} />
      ) : (
        <span className="av staff" style={{ '--s': '40px' } as React.CSSProperties}>
          <i className="g">직원</i>
        </span>
      )}
      <span>
        <b>{m.who ? <WhoName who={fresh(m.who)} /> : '직원'}</b>
        {m.k === 'cheers' ? '짠!' : m.b}
      </span>
    </button>
  );
}

/** 좌석 확인 요청 */
function Ask() {
  const ask = g((s) => {
    // 현재 좌석 요청만 처리. 이동 대상 QR 우선.
    const list = s.asks.filter((x) => x.no === s.me.t && !(s.move && x.k === 'scan'));
    // 응답 기한이 짧은 요청 우선
    return list.find((x) => x.k !== 'mate') ?? list[0];
  });
  return ask ? <AskBox key={ask.id + ask.k} ask={ask} /> : null;
}

function AskBox({ ask }: { ask: Question }) {
  const [busy, setBusy] = useState<'here' | 'mate' | 'left' | 'no' | null>(null);
  const here = useRef(true);
  useTick(500, ask.k !== 'mate');
  useEffect(() => {
    here.current = true;
    chime();
    return () => void (here.current = false);
  }, []);
  const left = Math.max(0, Math.ceil((ask.until - now()) / 1000));
  const go = async (as: 'here' | 'mate' | 'left' | 'no', done?: string) => {
    setBusy(as);
    for (;;) {
      try {
        await call('answer', { id: ask.id, as });
        if (done) toast(done);
        break;
      } catch (e) {
        // 좌석 확인 응답 전송 재시도
        if (!shaky(e)) {
          oops(e);
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
        if (!here.current) return;
      }
    }
    if (here.current) setBusy(null);
  };
  const who = (
    <span className="guestcard">
      <Avatar who={{ ...ask.who, photo: null }} size={44} />
      {ask.who.nick}
    </span>
  );
  if (ask.k === 'mate')
    return (
      <Box label="우리 일행이 맞나요?">
        {who}
        <h2>우리 일행이 맞나요?</h2>
        <p>아까 {ask.no}번에서 나갔던 분이 다시 들어오려고 해요.</p>
        <Btn big tone="ink" busy={busy === 'mate'} disabled={!!busy} onClick={() => go('mate', '일행으로 들어와요')}>
          네, 일행이에요
        </Btn>
        <Btn big tone="line" busy={busy === 'no'} disabled={!!busy} onClick={() => go('no')}>
          모르는 사람이에요
        </Btn>
      </Box>
    );
  if (ask.k === 'scan')
    return (
      <Box label="테이블 QR을 찍어 주세요">
        <Plate n={ask.no} size={76} tone="ink" />
        <h2>테이블 QR을 찍어 주세요</h2>
        <p>
          {left ? `${left}초 안에 찍으면 자리가 그대로예요.` : '잠시만요.'} 다른 자리로 옮기셨으면 지금 앉은 자리 QR을 찍어 주세요.
        </p>
        <div className="minor">
          <button type="button" disabled={!!busy} onClick={() => go('mate')}>
            새로 온 분이 일행이에요
          </button>
          <button type="button" disabled={!!busy} onClick={() => go('left')}>
            나왔어요
          </button>
        </div>
      </Box>
    );
  return (
    <Box label={`아직 ${ask.no}번 테이블에 계세요?`}>
      <Plate n={ask.no} size={76} tone="ink" />
      <h2>아직 {ask.no}번 테이블에 계세요?</h2>
      <p>새 손님이 이 자리 QR을 찍었어요. {left ? `${left}초 안에 답이 없으면 자리가 넘어가요.` : '잠시만요.'}</p>
      {who}
      <Btn big tone="ink" busy={busy === 'here'} disabled={!!busy} onClick={() => go('here')}>
        네, 있어요
      </Btn>
      <Btn big tone="line" busy={busy === 'left'} disabled={!!busy} onClick={() => go('left')}>
        아뇨, 나왔어요
      </Btn>
      <div className="minor">
        <button type="button" disabled={!!busy} onClick={() => go('mate', '일행으로 들어와요')}>
          우리 일행이에요
        </button>
        <button type="button" disabled={!!busy} onClick={() => go('here')}>
          다른 자리로 옮겼어요
        </button>
      </div>
    </Box>
  );
}

function Box({ label, children }: { label: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const off = g((s) => s.net !== 'on');
  // 선택 필수
  useLayer(box);
  return (
    <div className="veil mid">
      <div ref={box} className="pop askbox" role="alertdialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        {children}
        {off && <p className="weak">인터넷이 끊겼어요. 고르시면 돌아오는 대로 바로 전할게요</p>}
      </div>
    </div>
  );
}

/** 다른 테이블 QR을 찍었을 때 */
function Move() {
  const mv = g((s) => s.move);
  return mv ? <MoveSheet key={mv.code} mv={mv} /> : null;
}

function MoveSheet({ mv }: { mv: NonNullable<Guest['move']> }) {
  const mates = g((s) => partyOf(s, s.me.t).length - 1);
  const [mode, setMode] = useState<'with' | 'new' | null>(mv.party ? null : 'with');
  const [all, setAll] = useState(false);
  const [wait, setWait] = useState<Wait | null>(null);
  const [stay, setStay] = useState<'new' | 'back' | null>(null);
  const [busy, setBusy] = useState(false);
  const left = useLeft(wait);
  const closed = useRef(false);
  const end = () => {
    closed.current = true;
    if (wait) giveUp(wait);
    g.set({ move: null });
  };
  const send = async (every: boolean, ticket?: string) => {
    const out = await call('move', {
      code: mv.code,
      all: every,
      mode: mode ?? 'with',
      deny: mode === 'new' ? mv.party?.sid : undefined,
      ticket,
    });
    if ('t' in out) {
      setWait(null);
      g.set({ move: null });
      toast(`${mv.no}번 테이블로 옮겼어요`);
    } else if (closed.current) {
      // 응답 전 창 닫힘
      if ('wait' in out) giveUp(out.wait);
    } else if ('wait' in out) setWait(out.wait);
    else {
      setWait(null);
      setStay(out.stay);
    }
  };
  const go = (every: boolean) => {
    setAll(every);
    setBusy(true);
    send(every)
      .catch(oops)
      .finally(() => setBusy(false));
  };
  useTicket(
    wait,
    (w) => send(all, w.ticket),
    (e) => {
      toast(lapsed(e), { tone: 'red', ms: 5000 });
      setWait(null);
      setMode(null);
      // 팀 교체 여부 재확인
      call('rescan', { code: mv.code }).then((r) => !closed.current && g.set({ move: r.same ? null : { code: mv.code, ...r } }), end);
    },
  );
  const [title, text] = wait ? waitWords(mv.no, wait) : stay ? STAY[stay] : [];
  return (
    <Sheet close={end} label={`${mv.no}번 테이블로 옮기기`}>
      {(shut) => (
        <div className="profile">
          <Plate n={mv.no} size={92} tone="ink" />
          {title ? (
            <>
              <h2>{title}</h2>
              <p>
                {text}
                {left !== null && ` ${left}초 남았어요.`}
              </p>
            </>
          ) : mv.lock ? (
            <>
              <h2>지금은 쉬는 테이블이에요</h2>
              <p>직원에게 말씀해 주세요</p>
            </>
          ) : mv.party && !mode ? (
            <div className="party">
              <h2>{mv.party.who.length > 1 ? '이분들과' : '이분과'} 일행이세요?</h2>
              <Sitting p={mv.party} tone="line" answer={setMode} />
            </div>
          ) : (
            <>
              <h2>{mv.no}번 테이블로 옮길까요?</h2>
              <p>
                {mv.party && mode === 'with'
                  ? `${mv.party.who.map((w) => w.nick).join(', ')}님과 일행이 돼요`
                  : '하던 대화는 그대로 이어져요'}
              </p>
              {mates > 0 && (
                <Btn big tone="ink" busy={busy} onClick={() => go(true)}>
                  일행 모두 옮기기
                </Btn>
              )}
              <Btn big tone={mates > 0 ? 'line' : 'ink'} busy={busy} onClick={() => go(false)}>
                {mates > 0 ? '나만 옮기기' : '옮기기'}
              </Btn>
            </>
          )}
          {wait || stay || mv.lock ? (
            <Btn big tone="line" onClick={shut}>
              {wait ? '취소' : '지금 자리에 있기'}
            </Btn>
          ) : (
            <div className="minor">
              <button type="button" onClick={shut}>
                지금 자리에 있기
              </button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
