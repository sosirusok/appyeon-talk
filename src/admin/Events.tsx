import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, CircleCheck, Gift, Minus, Plus, Send } from 'lucide-react';
import { GAME_KINDS, GAME_NAMES, type Game, type GameChoice, type GameKind, type GamePlayer } from '../../shared/games';
import { two } from '../../shared/rules';
import { ApiError } from '../lib/net';
import { now, useTick } from '../lib/util';
import { GameArt } from '../ui/GameArt';
import { Btn, confirm, Pick, toast } from '../ui/kit';
import { Head } from './bits';
import { Notice } from './Chat';
import { a, call, run } from './state';

const EVENT_NAMES = { ...GAME_NAMES, rps: '사장님을 이겨라' };
const RULES: Record<GameKind, string> = {
  rps: '손님과 가위바위보로 최대 5판 겨뤄요. 직접 내지 않으면 자동으로 골라요.',
  quick: '시작 신호가 나오면 가장 먼저 누른 순서대로 뽑아요.',
  five: '시작 후 5초에 가장 가깝게 멈춘 순서대로 뽑아요.',
  tap: '5초 동안 가장 많이 누른 순서대로 뽑아요.',
  draw: '참가자 중에서 무작위로 당첨자를 뽑아요.',
  minority: 'A와 B 중 더 적은 사람이 고른 쪽이 이겨요.',
};

const HAND = { rock: '바위', paper: '보', scissors: '가위' };
const MOVES: Record<GameChoice, string> = { ...HAND, A: 'A', B: 'B', tap: '참여' };
const secondsLeft = (end: number) => Math.max(0, Math.ceil((end - now()) / 1000));

// 직원용 이벤트 오류 안내
async function gameAction(p: Promise<void>) {
  await run(
    p.catch((error: unknown) => {
      if (error instanceof ApiError) {
        if (error.code === 'full') return void toast('이미 진행 중인 매장 게임이 있어요.');
        if (error.code === 'wait') return void toast('참가자가 한 명 이상 있어야 시작할 수 있어요.');
        if (error.code === 'ended' || error.code === 'missing') return void toast('이미 끝났거나 다른 직원이 진행한 게임이에요.');
      }
      throw error;
    }),
  );
}

export function Shortcuts() {
  const game = a((s) => s.game);
  const popup = a((s) => s.popup);
  const active = game && (game.status === 'playing' || game.status === 'waiting');
  return (
    <section className="staff-shortcuts">
      <h2>매장 이벤트</h2>
      <button type="button" onClick={() => a.set({ tab: 'events', eventMode: 'game' })}>
        <GameArt kind={active ? game.kind : 'trophy'} size={48} />
        <span>
          {active ? EVENT_NAMES[game.kind] : game?.status === 'done' ? '당첨자 확인' : '게임 열기'}
          <small>{active ? `${game.status === 'waiting' ? '모집 중' : '진행 중'} · ${game.players.length}명 참가` : '모든 테이블이 함께 참여해요'}</small>
        </span>
        <ChevronRight size={17} />
      </button>
      <button type="button" onClick={() => a.set({ tab: 'events', eventMode: 'notice' })}>
        <GameArt kind="notice" size={48} />
        <span>
          팝업 공지
          <small>{popup && popup.until > now() ? popup.b : '손님 화면 상단에 잠시 띄워요'}</small>
        </span>
        <ChevronRight size={17} />
      </button>
    </section>
  );
}

export function Events() {
  const game = a((s) => s.game);
  const mode = a((s) => s.eventMode);
  const guests = a((s) => Object.values(s.members).filter((m) => m.on).length);
  const [dismissed, setDismissed] = useState('');
  const show = game && game.id !== dismissed && game.status !== 'cancelled';
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mode === 'game') page.current?.scrollTo(0, 0);
  }, [mode, show ? game.id : null]);
  return (
    <div className="page plain event-page" ref={page}>
      <Head t="매장 이벤트">
        <span className="staff-status">접속 중 {guests}명</span>
      </Head>
      <div className="event-modes">
        <Pick
          label="이벤트 종류"
          v={mode}
          set={(eventMode) => a.set({ eventMode })}
          list={[
            ['game', '전체 게임'],
            ['notice', '매장 공지'],
          ]}
        />
      </div>
      <div className="event-columns" data-mode={mode}>
        <section className="game-host">
          {show ? (
            <GameDesk key={game.id} game={game} next={() => setDismissed(game.id)} />
          ) : (
            <>
              {game?.status === 'cancelled' && (
                <p className="event-ended" role="status">
                  이전 게임이 취소됐어요.
                </p>
              )}
              {game?.status === 'done' && (
                <button type="button" className="event-back" onClick={() => setDismissed('')}>
                  직전 게임 결과 보기 <ChevronRight size={16} />
                </button>
              )}
              <NewGame />
            </>
          )}
        </section>
        <div className="event-notices">
          <PopupForm />
          <section>
            <h2>전광판 공지</h2>
            <p className="event-note">직접 내릴 때까지 계속 표시돼요.</p>
            <Notice />
          </section>
        </div>
      </div>
    </div>
  );
}

function NewGame() {
  const [kind, setKind] = useState<GameKind>('rps');
  const [prize, setPrize] = useState('');
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const closed = a((s) => s.conf.closedDay === s.day);
  const create = async () => {
    if (busy || closed) return;
    setBusy(true);
    const before = a.get().game;
    await gameAction(
      call('gameCreate', { kind, prize: prize.trim(), count }).then((game) => {
        // 실시간 업데이트가 응답보다 앞서면 최신 명단 유지
        if (a.get().game === before) a.set({ game });
      }),
    );
    setBusy(false);
  };
  return (
    <>
      <h2>전체 게임</h2>
      <p className="event-note">모든 테이블에 초대를 보내고, 참가자가 모이면 시작해 주세요.</p>
      <div className="game-grid" role="group" aria-label="게임 선택">
        {GAME_KINDS.map((k) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
            <GameArt kind={k} size={68} />
            {EVENT_NAMES[k]}
            {kind === k && <Check size={15} strokeWidth={3} />}
          </button>
        ))}
      </div>
      <p className="game-rule" aria-live="polite">
        {RULES[kind]}
      </p>
      <div className="award-count" role="group" aria-label="당첨 인원">
        <b>최대 당첨 인원</b>
        <button type="button" aria-label="당첨 인원 줄이기" disabled={count <= 1} onClick={() => setCount(count - 1)}>
          <Minus size={17} />
        </button>
        <output>{count}명</output>
        <button type="button" aria-label="당첨 인원 늘리기" disabled={count >= 10} onClick={() => setCount(count + 1)}>
          <Plus size={17} />
        </button>
      </div>
      <label className="award-input">
        경품 <small>선택</small>
        <input value={prize} autoComplete="off" maxLength={40} onChange={(e) => setPrize(e.target.value)} placeholder="예) 감자튀김 1접시" />
      </label>
      <Btn big busy={busy} disabled={closed} onClick={() => void create()}>
        {closed ? '영업 마감' : '전체 테이블에 초대 보내기'}
      </Btn>
    </>
  );
}

function result(game: Game, p: GamePlayer) {
  if (typeof p.score === 'number') return game.kind === 'tap' ? `${p.score}회` : `${(p.score / 1000).toFixed(3)}초`;
  if (game.status === 'waiting') return '참가';
  if (game.status === 'playing') return !p.active ? '탈락' : p.played ? '제출 완료' : game.kind === 'tap' ? '진행 중' : '대기';
  if (game.kind === 'rps' && !p.active) return '탈락';
  if (game.kind === 'draw') return game.winners.includes(p.id) ? '당첨' : '미당첨';
  return p.choice ? MOVES[p.choice] : '미제출';
}

// 라운드별 선택 초기화 및 마감 전 선택 비공개
function HouseHand({ game }: { game: Game }) {
  const { id, round, until } = game;
  const [locked, setLocked] = useState<keyof typeof HAND | 'other' | null>(null);
  const [pending, setPending] = useState(false);
  const closed = now() >= until;
  const choose = async (choice: keyof typeof HAND) => {
    if (locked || pending || now() >= until) return;
    setPending(true);
    await gameAction(
      call('gameHand', { id, round, choice })
        .then(() => setLocked(choice))
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.code === 'done') setLocked('other');
          else throw error;
        }),
    );
    setPending(false);
  };
  return (
    <section className="house-hand">
      <h3>{round}라운드 · 사장님의 선택</h3>
      <div className="game-grid" role="group" aria-label="사장님의 가위바위보" aria-busy={pending}>
        {(['scissors', 'rock', 'paper'] as const).map((choice) => (
          <button key={choice} type="button" aria-pressed={locked === choice} disabled={!!locked || pending || closed} onClick={() => void choose(choice)}>
            <GameArt kind={choice} size={42} />
            {HAND[choice]}
            {locked === choice && <Check size={14} strokeWidth={3} />}
          </button>
        ))}
      </div>
      <p className="event-note" role="status">
        {locked === 'other'
          ? '이번 라운드는 이미 선택을 마쳤어요.'
          : locked
            ? '선택을 확정했어요. 라운드가 끝나면 손님에게 공개돼요.'
            : closed
              ? '선택 시간이 끝났어요.'
              : pending
                ? '선택을 보내고 있어요.'
                : '먼저 낸 손은 바꿀 수 없어요. 시간이 지나면 무작위로 골라요.'}
      </p>
    </section>
  );
}

function GameDesk({ game, next }: { game: Game; next: () => void }) {
  const { kind, status, players, until, id, start } = game;
  const done = status === 'done';
  const waiting = status === 'waiting';
  const [busy, setBusy] = useState<'start' | 'stop' | null>(null);
  useTick(250);
  const left = secondsLeft(until);
  const countdown = !done && !waiting && start > now();
  const winners = game.winners.flatMap((id) => players.filter((p) => p.id === id));
  const control = async (stop: boolean) => {
    if (busy) return;
    if (
      stop &&
      !(await confirm({
        title: waiting ? '참가자 모집을 취소할까요?' : '게임을 중단할까요?',
        body: '모든 테이블에서 게임이 종료되고 당첨자는 뽑지 않아요.',
        yes: waiting ? '모집 취소' : '게임 중단',
        no: '계속 진행',
        danger: true,
      }))
    )
      return;
    setBusy(stop ? 'stop' : 'start');
    await gameAction(
      call(stop ? 'gameCancel' : 'gameStart', { id }).then((data) => {
        if (a.get().game === game) a.set({ game: data });
      }),
    );
    setBusy(null);
  };
  const progress = done ? '게임 결과' : waiting ? '참가자 모집 중' : countdown ? '시작 준비' : kind === 'rps' ? `${game.round}라운드` : '게임 진행 중';
  return (
    <div className="game-live">
      <header>
        <GameArt kind={done ? 'trophy' : kind} size={76} />
        <div>
          <span role="status">{progress}</span>
          <h2>{EVENT_NAMES[kind]}</h2>
        </div>
        {!done && <time>{countdown ? `${secondsLeft(start)}초 후` : `${left}초`}</time>}
      </header>
      <p className="award-summary">
        <Gift size={17} />
        <b>{game.prize || '경품 없음'}</b>
        최대 {game.count}명
      </p>
      {done ? (
        <>
          <h3>당첨자 {winners.length}명</h3>
          {winners.length ? (
            <ul className="game-winners">
              {winners.map((p) => (
                <li key={p.id}>
                  <b>{two(p.t)}번 테이블</b>
                  <span>{p.nick}</span>
                  <small>{result(game, p)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="event-note">이번 게임에는 당첨자가 없어요.</p>
          )}
          {game.house && <p className="event-note">사장님의 마지막 선택 · {HAND[game.house]}</p>}
          {game.minority && (
            <p className="event-note">
              A {game.minority.A}명 · B {game.minority.B}명
            </p>
          )}
          <Btn big onClick={next}>
            새 게임 열기
          </Btn>
          <p className="event-hint">{left}초 후 또는 새 게임을 열면 결과가 사라져요.</p>
        </>
      ) : (
        <>
          {waiting && <p className="event-note">남은 시간 안에 시작해 주세요. 시간이 지나면 자동으로 취소돼요.</p>}
          {status === 'playing' && kind === 'rps' && game.scope === 'lobby' && <HouseHand key={game.round} game={game} />}
          <div className="game-actions">
            {waiting && (
              <Btn busy={busy === 'start'} disabled={!players.length || !left || !!busy} onClick={() => void control(false)}>
                {players.length ? `${players.length}명으로 게임 시작` : '게임 시작'}
              </Btn>
            )}
            <Btn tone="line" busy={busy === 'stop'} disabled={!!busy || !left} onClick={() => void control(true)}>
              {waiting ? '모집 취소' : '게임 중단'}
            </Btn>
          </div>
        </>
      )}
      <h3>참가자 {players.length}명</h3>
      {players.length ? (
        <ul className="game-players">
          {players.map((p) => (
            <li key={p.id}>
              <b>{two(p.t)}번</b>
              <span>{p.nick}</span>
              {done && game.winners.includes(p.id) && <CircleCheck size={17} aria-label="당첨" />}
              <small>{result(game, p)}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="event-note">참가자를 기다리고 있어요.</p>
      )}
    </div>
  );
}

function PopupForm() {
  const popup = a((s) => s.popup);
  const closed = a((s) => s.conf.closedDay === s.day);
  const [b, setB] = useState('');
  const [seconds, setSeconds] = useState('15');
  const [busy, setBusy] = useState<'send' | 'remove' | null>(null);
  useTick(500, !!popup);
  const live = popup && secondsLeft(popup.until) > 0;
  async function send(clear: boolean) {
    if (busy || (!clear && !b.trim())) return;
    setBusy(clear ? 'remove' : 'send');
    const ok = await run(
      call('popup', { b: clear ? '' : b.trim(), seconds: Number(seconds) }).then((data) => {
        if (a.get().popup === popup) a.set({ popup: data });
      }),
      clear ? '팝업을 내렸어요' : '전체 테이블에 팝업을 보냈어요',
    );
    if (ok && !clear) setB('');
    setBusy(null);
  }
  return (
    <section className="popup-form">
      <div className="event-intro">
        <div>
          <h2>팝업 공지</h2>
          <p className="event-note">모든 손님 화면 상단에 잠시 띄워요.</p>
        </div>
        <GameArt kind="notice" size={60} />
      </div>
      {live && (
        <div className="popup-live">
          <p>{popup.b}</p>
          <div>
            게시 중 · {secondsLeft(popup.until)}초 남음
            <button type="button" disabled={!!busy} onClick={() => void send(true)}>
              내리기
            </button>
          </div>
        </div>
      )}
      <label className="popup-text">
        <textarea
          aria-label="팝업 내용"
          rows={3}
          value={b}
          maxLength={120}
          placeholder="예) 잠시 후 전체 게임이 시작돼요!"
          disabled={!!busy}
          onChange={(e) => setB(e.target.value)}
        />
        <span>{b.length} / 120</span>
      </label>
      <div className="popup-duration">
        표시 시간
        <select aria-label="팝업 표시 시간" className="dd" value={seconds} onChange={(e) => setSeconds(e.target.value)}>
          {[5, 10, 15, 30, 60, 120].map((n) => (
            <option key={n} value={n}>
              {n >= 60 ? `${n / 60}분` : `${n}초`}
            </option>
          ))}
        </select>
      </div>
      <Btn big tone="white" busy={busy === 'send'} disabled={closed || !b.trim() || !!busy} onClick={() => void send(false)}>
        <Send size={16} /> {closed ? '영업 마감' : live ? '팝업 교체하기' : '전체에 팝업 보내기'}
      </Btn>
    </section>
  );
}
