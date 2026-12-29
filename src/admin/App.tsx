import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import {
  ArrowRight,
  Bell,
  ChartNoAxesColumn,
  CircleEllipsis,
  Eye,
  EyeOff,
  Gamepad2,
  LayoutGrid,
  LogOut,
  MessagesSquare,
  QrCode,
  Settings2,
  Volume2,
  type LucideIcon,
} from 'lucide-react';
import { useAwake } from '../lib/awake';
import { pushOn, subscribe } from '../lib/push';
import { audible, onAudible } from '../lib/sound';
import { save, useTick } from '../lib/util';
import { why } from '../lib/words';
import { Logo } from '../ui/brand';
import { Btn, Confirm, Row, Sheet, Toasts } from '../ui/kit';
import { Offline } from '../ui/Safe';
import '../styles/admin.css';
import { useWide } from './bits';
import { Board, Undos } from './Board';
import { Chat, MsgSheet } from './Chat';
import { ConfPage } from './Conf';
import { Events, Shortcuts } from './Events';
import { Detail, MemberSheet } from './Panel';
import { QrPage } from './Qr';
import { a, askOut, boot, call, login, todoCount, type Tab } from './state';
import { Stats } from './Stats';
import { Inbox, Todo } from './Todo';

const TABS: [Tab, string, LucideIcon][] = [
  ['board', '테이블', LayoutGrid],
  ['chat', '채팅', MessagesSquare],
  ['todo', '요청', Bell],
  ['events', '이벤트', Gamepad2],
  ['stats', '통계', ChartNoAxesColumn],
  ['qr', 'QR 코드', QrCode],
  ['conf', '설정', Settings2],
];

export default function Admin() {
  const phase = a((s) => s.phase);
  useEffect(boot, []);
  return (
    <div className="adm">
      {phase === 'boot' && <Offline />}
      {phase === 'login' && <Login />}
      {phase === 'setup' && (
        <main className="login">
          <div className="box">
            <Logo full />
            <h1>매장 설정 미완료</h1>
            <p>매장 설정이 끝나면 직원 로그인이 가능합니다.</p>
          </div>
        </main>
      )}
      {phase === 'in' && <Desk />}
      <Confirm />
      <Toasts />
    </div>
  );
}

function Login() {
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [name, setName] = useState(save.get<string>('staff') ?? '카운터');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <main className="login">
      <form
        className="box"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setErr('');
          login(pw, name.trim())
            .catch((x: unknown) => setErr(why(x)))
            .finally(() => setBusy(false));
        }}
      >
        <div className="staff-brand">
          <Logo full />
        </div>
        <h1>직원 로그인</h1>
        <label>
          직원 이름
          <input name="staff" value={name} maxLength={8} autoComplete="off" onChange={(e) => setName(e.target.value)} />
          <small>전체 채팅에 직원({name.trim() || '이름'})으로 표시돼요.</small>
        </label>
        <label htmlFor="staff-password">비밀번호</label>
        <div className="staff-pass">
          <input
            id="staff-password"
            type={show ? 'text' : 'password'}
            value={pw}
            autoComplete="current-password"
            autoFocus
            onChange={(e) => setPw(e.target.value)}
          />
          <button type="button" aria-label={show ? '비밀번호 숨기기' : '비밀번호 보기'} onClick={() => setShow(!show)}>
            {show ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
        <p className="err" role="alert">
          {err}
        </p>
        <Btn big type="submit" busy={busy} disabled={!pw || !name.trim()}>
          로그인 <ArrowRight size={18} />
        </Btn>
      </form>
    </main>
  );
}

function Desk() {
  const tab = a((s) => s.tab);
  const sel = a((s) => s.sel);
  const wide = useWide();
  const n = a(todoCount);
  const live = a((s) => s.game?.status === 'waiting' || s.game?.status === 'playing');
  const [more, setMore] = useState(false);
  const go = (t: Tab) => {
    setMore(false);
    a.set({ tab: t, sel: null, eventMode: 'game' });
  };
  useEffect(() => {
    document.title = n ? `(${n}) 압편 관리` : '압편 관리';
  }, [n]);
  // 카운터 화면 잠금 방지
  useAwake(Math.min(screen.width, screen.height) >= 600);
  useEffect(() => {
    // 기존 알림 구독 복원
    if (pushOn('apush'))
      subscribe(a.get().vapid)
        .then((sub) => sub && call('push', { sub }))
        .catch(() => {});
    const go = (e: MessageEvent<{ todo?: boolean }>) => e.data?.todo && a.set({ tab: 'todo', sel: null });
    navigator.serviceWorker?.addEventListener('message', go);
    return () => navigator.serviceWorker?.removeEventListener('message', go);
  }, []);
  const main = TABS.slice(0, 4);
  const rest = TABS.slice(4);
  const item = ([k, t, Glyph]: (typeof TABS)[number]) => (
    <button key={k} type="button" aria-current={tab === k ? 'page' : undefined} onClick={() => go(k)}>
      <Glyph size={21} strokeWidth={1.85} />
      {t}
      {k === 'events' && live && <i className="live-dot" aria-label="진행 중" />}
      {k === 'todo' && n > 0 && <b className="cnt">{n}</b>}
    </button>
  );
  const page =
    tab === 'board' ? (
      <Board />
    ) : tab === 'chat' ? (
      <Chat />
    ) : tab === 'todo' ? (
      <Todo />
    ) : tab === 'events' ? (
      <Events />
    ) : tab === 'stats' ? (
      <Stats />
    ) : tab === 'qr' ? (
      <QrPage />
    ) : (
      <ConfPage />
    );
  // 전체 너비 탭
  const side = wide && ['board', 'chat', 'todo'].includes(tab);
  // 패널 전환 직후 동일 위치 중복 터치 방지
  const shown = useRef({ sel, at: 0 });
  if (shown.current.sel !== sel) shown.current = { sel, at: performance.now() };
  const spot = useRef([0, 0]);
  const twice = (e: MouseEvent) => {
    const [x, y] = spot.current as [number, number];
    spot.current = [e.clientX, e.clientY];
    if (!e.detail || performance.now() - shown.current.at > 350 || Math.hypot(e.clientX - x, e.clientY - y) > 48) return;
    e.stopPropagation();
    e.preventDefault();
  };
  return (
    <div className={`desk ${side ? 'trio' : ''}`} onClickCapture={twice}>
      {wide && (
        <nav className="rail" aria-label="직원 메뉴">
          <div className="staff-brand">
            <Logo />
          </div>
          {main.map(item)}
          <hr />
          {rest.map(item)}
          <Me />
        </nav>
      )}
      <main>
        <Net />
        <Hush />
        {page}
        {!side && <Undos />}
      </main>
      {side && (
        <aside>
          {sel ? (
            <Detail sel={sel} />
          ) : (
            <div className="side-home">
              {tab === 'todo' ? <p className="idle">요청을 선택하면 상세 내용을 볼 수 있어요.</p> : <Inbox />}
              <Shortcuts />
            </div>
          )}
          <Undos />
        </aside>
      )}
      {!wide && (
        <nav className="staff-tabs" aria-label="직원 메뉴">
          {main.map(item)}
          <button type="button" aria-current={rest.some(([k]) => k === tab) ? 'page' : undefined} onClick={() => setMore(true)}>
            <CircleEllipsis size={21} strokeWidth={1.85} />
            더보기
          </button>
        </nav>
      )}
      {!wide && sel && <Detail key={JSON.stringify(sel)} sel={sel} over />}
      {more && (
        <Sheet close={() => setMore(false)} title="더보기">
          {rest.map(([k, t, Glyph]) => (
            <button type="button" key={k} className="row-btn" onClick={() => go(k)}>
              <Glyph size={21} /> {t}
            </button>
          ))}
          <Row
            i="exit"
            danger
            onClick={() => {
              setMore(false);
              void askOut();
            }}
          >
            로그아웃
          </Row>
        </Sheet>
      )}
      <MemberSheet />
      <MsgSheet />
    </div>
  );
}

function Me() {
  const staff = a((s) => s.staff);
  return (
    <div className="me-out">
      <span>{staff}</span>
      <button type="button" onClick={() => void askOut()}>
        <LogOut size={17} />
        로그아웃
      </button>
    </div>
  );
}

/** 오디오 재생 권한 안내 */
function Hush() {
  const ok = useSyncExternalStore(onAudible, audible);
  return ok ? null : (
    <button type="button" className="staff-net hush">
      <Volume2 size={16} /> 눌러서 호출 소리 켜기
    </button>
  );
}

function Net() {
  const net = a((s) => s.net);
  const [bad, setBad] = useState(0);
  useTick(1000, net !== 'on');
  useEffect(() => setBad(net === 'on' ? 0 : Date.now()), [net]);
  return bad && Date.now() - bad > 1500 ? <div className="staff-net">{net === 'off' ? '인터넷이 끊겼어요' : '다시 연결하는 중이에요'}</div> : null;
}
