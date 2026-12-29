import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MAX, two } from '../../shared/rules';
import type { Gender, Handover, Peek } from '../../shared/types';
import { ApiError, insist, once, shaky } from '../lib/net';
import { shrink, upload } from '../lib/photo';
import { chime } from '../lib/sound';
import { deviceId, now, save, setSkew } from '../lib/util';
import { snack, why } from '../lib/words';
import { Logo } from '../ui/brand';
import { ArrowRight, LockKeyhole, MapPin, ScanLine } from 'lucide-react';
import { GAME_KINDS, GAME_NAMES, type GameKind } from '../../shared/games';
import { GameArt } from '../ui/GameArt';
import { rules } from './game';
import { Avatar, randomFace } from '../ui/face';
import { Icon, SexMark } from '../ui/icons';
import { Btn, oops, toast } from '../ui/kit';
import { follow, g, joined } from './state';
import { giveUp, lapsed, Sitting, STAY, useLeft, useTicket, waitWords, type Wait } from './turn';

export function Front({ children, sign, location }: { children: ReactNode; sign: ReactNode; location?: string }) {
  return (
    <main className="front">
      <header className="brand">
        <Logo full />
        {location && (
          <span className="branch">
            <MapPin size={14} />
            {location}
          </span>
        )}
      </header>
      <div className="pass">
        <div className="sign">{sign}</div>
        <img className="hero" src="/art/hello.webp" alt="" draggable={false} fetchPriority="high" />
      </div>
      <div className="door">{children}</div>
    </main>
  );
}

export const Board = ({ big, small }: { big: ReactNode; small?: ReactNode }) => (
  <div className={`board ${typeof big === 'string' && /\D{2}/.test(big) ? 'word' : ''}`}>
    <b className="g">{big}</b>
    {small && <span className="g">{small}</span>}
  </div>
);

/** QR 없이 주소로 들어왔을 때 */
export function Gate() {
  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((h: { need?: string[] }) => h.need && g.set({ phase: 'setup' }))
      .catch(() => {});
  }, []);
  const [kind, choose] = useState<GameKind>('quick');
  return (
    <main className="welcome">
      <div className="welcome-layout">
        <header>
          <Logo full />
          <a href="/admin">
            직원 로그인 <ArrowRight size={16} />
          </a>
        </header>
        <section className="intro">
          <div className="intro-art">
            <img src="/art/hello.webp" alt="" fetchPriority="high" />
          </div>
          <div className="intro-text">
            <h1>
              옆 테이블과
              <br />
              <span>첫인사를 나눠요</span>
            </h1>
            <div className="scan-guide">
              <ScanLine aria-hidden="true" />
              <div>
                <b>테이블 QR로 입장하세요</b>
                <p>
                  휴대폰 카메라로 테이블 위 코드를 비추면
                  <br />
                  채팅과 게임에 바로 참여할 수 있어요.
                </p>
              </div>
            </div>
          </div>
        </section>
        <section className="discover" aria-label="미니게임 안내">
          <h2>게임 방법</h2>
          <div className="game-sampler">
            {GAME_KINDS.map((k) => (
              <button type="button" key={k} onClick={() => choose(k)} aria-pressed={kind === k}>
                <GameArt kind={k} size={50} />
                {GAME_NAMES[k]}
              </button>
            ))}
          </div>
          <p aria-live="polite">
            <b>{GAME_NAMES[kind]}</b> {rules[kind]}
          </p>
        </section>
      </div>
    </main>
  );
}

export function Setup() {
  return (
    <Front sign={<Board big="준비 중" />}>
      <div className="gate">
        <h1>지금은 입장할 수 없어요</h1>
        <p>이용 문의는 매장 직원에게 부탁드려요.</p>
      </div>
    </Front>
  );
}

interface Last {
  nick: string;
  g: Gender;
  face: number;
}

export function Entry({ code }: { code: string }) {
  const [peek, setPeek] = useState<Peek | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [mode, setMode] = useState<'with' | 'new' | null>(null);
  const [wait, setWait] = useState<Wait | null>(null);
  const [stay, setStay] = useState<Handover['kind'] | null>(null);
  const last = useRef(save.get<Last>('last')).current;
  const [nick, setNick] = useState(last?.nick ?? '');
  const [hint, setHint] = useState(snack);
  const [sex, setSex] = useState<Gender | null>(last?.g ?? null);
  const [face, setFace] = useState(() => last?.face ?? randomFace());
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [pin, setPin] = useState('');
  const [bad, setBad] = useState<{ on: 'nick' | 'sex' | 'pin' | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const look = () => {
    once('peek', { code, device: deviceId() }).then((p) => {
      setSkew(p.now);
      setErr(null);
      setPeek(p);
      setMode(!p.party || p.party.mine ? 'with' : null);
    }, setErr);
  };
  useEffect(look, [code]);
  // 통신 오류 시 자동 재시도
  useEffect(() => {
    if (!shaky(err)) return;
    const t = setTimeout(look, 2500);
    return () => clearTimeout(t);
  }, [err]);
  /** 취소 후 수신한 응답을 무시하기 위한 요청 번호 */
  const round = useRef(0);
  const restart = () => {
    round.current++;
    setWait(null);
    setStay(null);
    setMode(null);
    look();
  };
  // 화면 복귀 시 현재 좌석 및 다른 탭의 입장 상태 확인
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'visible' || follow()) return;
      if (peek && !wait && now() - peek.now > 180_000) look();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  });

  // 유효하지 않은 필드로 포커스 이동
  useEffect(() => {
    if (bad?.on === 'nick' || bad?.on === 'pin') document.getElementById(bad.on)?.focus();
  }, [bad]);

  const join = async (how: 'with' | 'new', ticket?: string) => {
    const my = round.current;
    const name = nick.trim() || hint;
    const deny = how === 'new' ? peek?.party?.sid : undefined;
    const out = await once('join', {
      code,
      nick: name,
      g: sex!,
      face,
      device: deviceId(),
      mode: how,
      deny,
      entry: pin || undefined,
      ticket,
    });
    if ('token' in out) {
      save.set('last', { nick: name, g: sex!, face } satisfies Last);
      joined(out);
      if (photo)
        insist(() => upload(photo.blob, out.token), 90).catch(
          (e) =>
            !(e instanceof ApiError && e.code === 'gone') &&
            toast('사진을 못 올렸어요. 내 정보에서 다시 골라 주세요', { tone: 'red', ms: 5000 }),
        );
    } else if (my !== round.current) {
      if ('wait' in out) giveUp(out.wait);
    } else if ('wait' in out) {
      setStay(null);
      setWait(out.wait);
    } else {
      setWait(null);
      setStay(out.stay);
    }
  };

  const submit = async () => {
    if (busy) return;
    if (!sex) return setBad({ on: 'sex', text: '성별을 골라 주세요' });
    if (peek?.code && pin.length < 4) return setBad({ on: 'pin', text: '매장에 적힌 입장 코드를 적어 주세요' });
    setBusy(true);
    setBad(null);
    try {
      await join(mode ?? 'with');
    } catch (e) {
      const c = e instanceof ApiError ? e.code : '';
      setStay(null);
      if (c === 'nick' && !nick.trim()) setHint(snack());
      setBad({ on: c === 'nick' || c === 'word' ? 'nick' : c === 'entry' ? 'pin' : null, text: why(e) });
      if (c === 'locked' || c === 'closed' || c === 'banned') look();
    } finally {
      setBusy(false);
    }
  };

  useTicket(
    wait,
    (w) => join(w.mode, w.ticket),
    (e) => {
      if (follow()) return;
      if (e instanceof ApiError && e.code === 'nick') {
        setWait(null);
        return setBad({ on: 'nick', text: why(e) });
      }
      restart();
      toast(lapsed(e), { tone: 'red', ms: 5000 });
    },
  );

  if (err)
    return (
      <Front sign={<Board big="입장 안내" />}>
        <div className="gate">
          {err instanceof ApiError && err.code === 'nocode' ? (
            <>
              <h1>사용할 수 없는 QR 코드예요</h1>
              <p>직원에게 새 QR 코드를 요청해 주세요.</p>
            </>
          ) : (
            <>
              <h1>{why(err)}</h1>
              <Btn big onClick={look}>
                다시 해 보기
              </Btn>
            </>
          )}
        </div>
      </Front>
    );
  if (!peek)
    return (
      <Front sign={<Board big={<i className="load">··</i>} />}>
        <div className="gate" />
      </Front>
    );

  /** 필드별 오류 안내 */
  const note = (on: NonNullable<typeof bad>['on']) => (
    <p className="bad" role="alert">
      {bad?.on === on && bad.text}
    </p>
  );
  const sign = (
    <div className="table-pass">
      <small>MY TABLE</small>
      <b>{two(peek.no)}</b>
      <span>번 테이블</span>
    </div>
  );
  const shut = peek.ban
    ? '지금은 들어올 수 없어요'
    : peek.closed
      ? '오늘 영업은 끝났어요'
      : peek.lock
        ? '지금은 쉬는 테이블이에요'
        : null;
  if (shut)
    return (
      <Front sign={sign} location={peek.branch || peek.shop}>
        <div className="gate">
          <h1>{shut}</h1>
          <p>{peek.closed ? '다음에 또 놀러 와 주세요.' : '카운터에 말씀해 주세요.'}</p>
        </div>
      </Front>
    );

  if (wait)
    return (
      <Waiting
        no={peek.no}
        wait={wait}
        cancel={() => {
          giveUp(wait);
          restart();
        }}
      />
    );

  if (stay)
    return (
      <Front sign={sign}>
        <div className="gate">
          <h1>{STAY[stay][0]}</h1>
          <p>{STAY[stay][1]}</p>
          {/* 이전 입력으로 재시도 */}
          <Btn big busy={busy} onClick={stay === 'back' && sex ? () => void submit() : restart}>
            {stay === 'back' ? '다시 물어보기' : '처음으로'}
          </Btn>
        </div>
      </Front>
    );

  if (peek.party && !mode)
    return (
      <Front sign={sign} location={peek.branch || peek.shop}>
        <div className="party">
          <h1>{peek.party.who.length > 1 ? '이분들과' : '이분과'} 같이 오셨어요?</h1>
          <Sitting p={peek.party} tone="white" answer={setMode} />
        </div>
      </Front>
    );

  return (
    <Front sign={sign} location={peek.branch || peek.shop}>
      <form
        className="join"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="about">
          <b>어떤 이름으로 만날까요?</b>
          다른 손님에게 닉네임과 테이블 번호가 보여요.
        </p>
        <div className="id">
          <button
            type="button"
            className="facebtn"
            aria-label="프로필 바꾸기"
            onClick={() => (photo ? file.current?.click() : setFace(randomFace(face)))}
          >
            {photo ? (
              <span className="av" style={{ '--s': '78px' } as React.CSSProperties}>
                <i>
                  <img src={photo.url} alt="" />
                </i>
              </span>
            ) : (
              <Avatar key={face} who={{ g: 'm', face, photo: null }} size={78} sex={false} />
            )}
            <span className="corner">
              <Icon i={photo ? 'camera' : 'dice'} />
            </span>
          </button>
          <div>
            <label htmlFor="nick">닉네임</label>
            <input
              id="nick"
              value={nick}
              maxLength={MAX.nick}
              placeholder={hint}
              autoComplete="off"
              enterKeyHint="done"
              aria-invalid={bad?.on === 'nick' || undefined}
              onChange={(e) => {
                setNick(e.target.value);
                setBad(null);
              }}
            />
          </div>
        </div>
        {note('nick')}
        <button
          type="button"
          className="addphoto"
          onClick={() => {
            if (photo) {
              URL.revokeObjectURL(photo.url);
              setPhoto(null);
            } else file.current?.click();
          }}
        >
          <Icon i={photo ? 'close' : 'camera'} />
          {photo ? '사진 지우기' : '사진 올리기'}
        </button>
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) shrink(f).then((blob) => setPhoto({ blob, url: URL.createObjectURL(blob) }), oops);
          }}
        />
        <div className="sex-label">성별</div>
        <div className="sexes" role="radiogroup" aria-label="성별" data-bad={bad?.on === 'sex' || undefined}>
          {(['m', 'f'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={sex === k}
              className={k}
              onClick={() => {
                setSex(k);
                setBad(null);
              }}
            >
              <SexMark g={k} />
              {k === 'm' ? '남자' : '여자'}
            </button>
          ))}
        </div>
        {note('sex')}
        {peek.code && (
          <div className="pin">
            <label htmlFor="pin">매장에 적힌 오늘의 입장 코드</label>
            <input
              id="pin"
              value={pin}
              inputMode="numeric"
              maxLength={4}
              autoComplete="off"
              placeholder="0000"
              aria-invalid={bad?.on === 'pin' || undefined}
              onChange={(e) => (setPin(e.target.value.replace(/\D/g, '')), setBad(null))}
            />
          </div>
        )}
        {note('pin')}
        {note(null)}
        <Btn big type="submit" busy={busy}>
          채팅 입장하기 <ArrowRight size={20} />
        </Btn>
        <p className="fine">
          <LockKeyhole size={14} /> 영업이 끝나면 대화와 사진이 삭제돼요.
        </p>
      </form>
    </Front>
  );
}

function Waiting({ no, wait, cancel }: { no: number; wait: Wait; cancel: () => void }) {
  const left = useLeft(wait);
  const [title, text] = waitWords(no, wait);
  return (
    <Front sign={left === null ? <Board big="확인 중" /> : <Board big={two(Math.min(99, left))} small="초만 기다려요" />}>
      <div className="gate">
        <h1>{title}</h1>
        <p>{text}</p>
        <Btn big tone="line" onClick={cancel}>
          취소
        </Btn>
      </div>
    </Front>
  );
}

/** 입장 전환 효과 */
export function Shutter() {
  const s = g((x) => x.shutter);
  const ready = g((x) => x.phase === 'in');
  useEffect(() => {
    if (s !== 'down' || !ready) return;
    const t = setTimeout(() => {
      g.set({ shutter: 'up' });
      chime();
    }, 260);
    return () => clearTimeout(t);
  }, [s, ready]);
  if (!s) return null;
  return (
    <div className={`shutter ${s}`} onAnimationEnd={(e) => e.animationName === 'roll' && g.set({ shutter: null })}>
      <Logo full />
    </div>
  );
}
