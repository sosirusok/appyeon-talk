import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Crown, Gift, Timer, Users, X } from 'lucide-react';
import { GAME_KINDS, GAME_NAMES, type Game, type GameKind, type GamePlayer, type Popup } from '../../shared/games';
import { useLayer } from '../lib/nav';
import { now, useTick } from '../lib/util';
import { Avatar } from '../ui/face';
import { GameArt } from '../ui/GameArt';
import { Btn, confirm, Sheet, toast } from '../ui/kit';
import { g, partyOf } from './state';
import { ui } from './ui';
import {
  change,
  choiceName,
  close,
  dismiss,
  gameError,
  inScope,
  invite,
  isGame,
  joined,
  live,
  openGames,
  panels,
  place,
  play,
  priority,
  rank,
  record,
  rules,
  show,
  stage,
  useAttempt,
  visible,
  type Item,
} from './game';
import '../styles/games.css';

export { openGames };

function useFeed(roomId?: string) {
  const { games, popup, me } = g((s) => ({ games: s.games, popup: s.popup, me: s.me.id }));
  const items: Item[] = roomId ? games.filter((x) => inScope(x, roomId)) : popup ? [popup, ...games] : games;
  const list = items.filter(visible);
  useTick(500, list.length > 0);
  return list.sort((a, b) => priority(a, me) - priority(b, me) || b.at - a.at);
}

/** 참여 중인 게임 우선. 같은 단계의 닫힌 창은 제외. */
export function Games() {
  const list = useFeed();
  const { panel, dismissed } = panels((s) => s);
  const me = g((s) => s.me.id);
  const blocked = g((s) => !!(s.move || s.shutter || s.asks.some((x) => x.no === s.me.t)));
  const message = g((s) => !!s.pop);
  const sheet = ui((s) => !!s.sheet);
  const picker = panel && 'picker' in panel ? panel : null;
  const item = panel && 'id' in panel ? list.find((x) => x.id === panel.id) : undefined;
  const notice = list.find((x): x is Popup => !isGame(x) && !dismissed.includes(stage(x)));
  const next = list.find((x) => isGame(x) && priority(x, me) < 5 && !dismissed.includes(stage(x)));
  useEffect(() => {
    if (blocked) return;
    const playing = next && priority(next, me) === 0 && (!item || priority(item, me) !== 0);
    const spectator = item && isGame(item) && !joined(item, me) && item.status !== 'waiting';
    if (next && next !== item && ((!picker && !item) || playing || spectator)) show(next);
    else if (panel && !picker && !item) close();
  }, [blocked, next, item, me, panel, picker]);
  useEffect(() => () => close(), [me]);
  if (blocked) return null;
  if (picker) return <Picker roomId={picker.roomId} />;
  if (item) return <Dialog key={item.id} item={item} />;
  return notice && !next && !message && !sheet ? <FloatingNotice key={notice.id} notice={notice} /> : null;
}

/** 공지 수신 시 입력 포커스 유지 */
function FloatingNotice({ notice }: { notice: Popup }) {
  return (
    <aside className="popup gm-notice" aria-live="polite">
      <button className="gm-notice-detail" type="button" onClick={() => show(notice)}>
        <GameArt kind="notice" size={48} />
        <span>
          <strong>
            매장 공지
            <ChevronRight size={14} />
          </strong>
          <span className="gm-notice-text">{notice.b}</span>
        </span>
      </button>
      <button className="gm-notice-x" type="button" aria-label="공지 닫기" onClick={() => dismiss(notice)}>
        <X size={18} />
      </button>
      <i style={{ transform: 'scaleX(' + Math.min(1, (notice.until - now()) / (notice.until - notice.at)) + ')' }} />
    </aside>
  );
}

function FeedRow({ item }: { item: Item }) {
  const me = g((s) => s.me.id);
  const status = !isGame(item)
    ? '공지'
    : item.status === 'waiting'
      ? joined(item, me)
        ? '대기 중'
        : '참여하기'
      : item.status === 'playing'
        ? '진행 중'
        : '결과 보기';
  return (
    <button className="gm-link" type="button" onClick={() => show(item)}>
      <GameArt kind={isGame(item) ? item.kind : 'notice'} size={36} />
      <span>{isGame(item) ? place(item) + ' · ' + gameTitle(item) : item.b}</span>
      <strong>
        {status}
        <ChevronRight size={16} />
      </strong>
    </button>
  );
}

export function GamesBanner({ roomId }: { roomId?: string }) {
  const { hidden, dismissed } = panels((s) => s);
  const item = useFeed(roomId).find(
    (x) => !hidden.includes(stage(x)) && (isGame(x) ? x.status !== 'cancelled' : dismissed.includes(stage(x))),
  );
  return item ? (
    <div className="gm-banner">
      <FeedRow item={item} />
      <button type="button" aria-label="배너 닫기" onClick={() => dismiss(item, true)}>
        <X size={18} />
      </button>
    </div>
  ) : null;
}

function Picker({ roomId }: { roomId?: string }) {
  const [kind, select] = useState<GameKind>('rps');
  const [busy, setBusy] = useState(false);
  const list = useFeed(roomId).filter((x) => !isGame(x) || x.status !== 'cancelled');
  const current = list.find((x) => isGame(x) && live(x) && inScope(x, roomId));
  const size = g((s) => {
    if (!roomId) return partyOf(s, s.me.t).length;
    const room = s.rooms[roomId];
    return room?.k === 'dm' && room.open && !room.end ? room.who.filter((x) => !x.out).length : 0;
  });
  const send = async () => {
    if (busy || current) return;
    setBusy(true);
    try {
      await invite(kind, roomId);
    } catch (e) {
      toast(gameError(e, 'gameCreate'), { tone: 'red' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      title="미니게임"
      close={() => {
        const panel = panels.get().panel;
        if (panel && 'picker' in panel) close();
      }}
    >
      <div className="gm-picker">
        {list.length > 0 && (
          <div className="gm-feed">
            {list.map((x) => (
              <FeedRow key={x.id} item={x} />
            ))}
          </div>
        )}
        {current ? (
          <p>진행 중인 게임이 끝나면 새로 열 수 있어요.</p>
        ) : !size ? (
          <p>초대할 수 없는 대화방이에요.</p>
        ) : (
          <>
            <div className="gm-audience">
              <Users size={18} />
              {roomId ? '이 대화방' : '우리 테이블'} · 나 포함 {size}명
            </div>
            <div className="gm-cards" role="group" aria-label="게임 고르기">
              {GAME_KINDS.map((k) => (
                <button key={k} type="button" disabled={busy} aria-pressed={kind === k} onClick={() => select(k)}>
                  {kind === k && (
                    <i>
                      <Check size={13} strokeWidth={3} />
                    </i>
                  )}
                  <GameArt kind={k} size={66} />
                  {GAME_NAMES[k]}
                </button>
              ))}
            </div>
            <p aria-live="polite">
              {rules[kind]}
              {size === 1 && ' 일행이 입장하면 초대가 보여요.'}
            </p>
            <Btn big busy={busy} onClick={send}>
              {size === 1 ? '대기방 열기' : (roomId ? '대화방' : '우리 테이블') + '에 초대 보내기'}
            </Btn>
          </>
        )}
      </div>
    </Sheet>
  );
}

function Dialog({ item }: { item: Item }) {
  const box = useRef<HTMLDivElement>(null);
  const offline = g((s) => s.net !== 'on');
  const closeItem = () => dismiss(item);
  useLayer(box, closeItem);
  const game = isGame(item) ? item : undefined;
  const top = !game || game.status === 'waiting';
  return (
    <div className={'veil mid gm-veil' + (top ? ' gm-top' : '')} onClick={(e) => e.target === e.currentTarget && closeItem()}>
      <div
        className="gm-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={game ? gameTitle(game) : '매장 공지'}
        ref={box}
        tabIndex={-1}
      >
        <button className="gm-x" type="button" aria-label="닫기" onClick={closeItem}>
          <X size={21} />
        </button>
        <div className="gm-content" key={stage(item)}>
          {!isGame(item) ? (
            <Notice notice={item} />
          ) : item.status === 'waiting' ? (
            <Waiting game={item} />
          ) : item.status === 'playing' ? (
            <Play key={item.round} game={item} />
          ) : item.status === 'done' ? (
            <Results game={item} />
          ) : (
            <>
              <Hero art="notice" />
              <h2>게임이 취소됐어요</h2>
              <Btn big onClick={closeItem}>
                확인
              </Btn>
            </>
          )}
          {offline && game && live(game) && <p className="gm-error">연결을 확인하고 있어요.</p>}
        </div>
      </div>
    </div>
  );
}

function Hero({ art }: { art: GameKind | 'trophy' | 'notice' | 'rock' | 'paper' }) {
  return (
    <div className="gm-hero" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <GameArt kind={art} size={126} />
    </div>
  );
}

function Notice({ notice }: { notice: Popup }) {
  return (
    <>
      <div className="gm-tag">매장 공지</div>
      <Hero art="notice" />
      <h2 className="gm-message">{notice.b}</h2>
      <Btn big onClick={() => dismiss(notice)}>
        확인
      </Btn>
    </>
  );
}

function Prize({ game }: { game: Game }) {
  if (!game.prize && game.scope !== 'lobby') return null;
  return (
    <div className="gm-prize">
      <Gift size={19} />
      <strong>{game.prize || (game.kind === 'draw' ? '당첨자' : '우승자')}</strong>
      <span>최대 {game.count}명</span>
    </div>
  );
}

function Faces({ players }: { players: GamePlayer[] }) {
  const members = g((s) => s.members);
  return (
    <span className="gm-faces" aria-hidden="true">
      {players.slice(-3).map((p) => members[p.id] && <Avatar key={p.id} who={members[p.id]!} size={25} sex={false} />)}
    </span>
  );
}

const houseRound = (game: Game) => game.kind === 'rps' && game.scope === 'lobby';
const gameTitle = (game: Game) => (houseRound(game) ? '사장님을 이겨라' : GAME_NAMES[game.kind]);
const opponent = (game: Game) => (houseRound(game) ? '매장' : '컴퓨터');

function Waiting({ game }: { game: Game }) {
  const me = g((s) => s.me.id);
  const [busy, setBusy] = useState('');
  const { players, scope, kind } = game;
  const host = me === game.host;
  const inGame = !!joined(game, me);
  const few = host && players.length < 2;
  const by = players.find((p) => p.id === game.host);
  const left = Math.max(0, Math.ceil((game.until - now()) / 1000));
  const act = async (action: Parameters<typeof change>[0]) => {
    if (busy || now() >= game.until) return;
    if (action === 'gameCancel' && !(await confirm({ title: '게임을 취소할까요?', yes: '게임 취소', no: '계속 모집', danger: true })))
      return;
    setBusy(action);
    try {
      await change(action, game);
      const panel = panels.get().panel;
      if (action === 'gameLeave' && panel && 'id' in panel && panel.id === game.id) dismiss(game);
    } catch (e) {
      toast(gameError(e, action), { tone: 'red' });
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      <div className="gm-tag">
        <i />
        {scope === 'lobby' ? '매장 전체 이벤트' : place(game) + ' 미니게임'}
      </div>
      <Hero art={kind} />
      {by && !inGame && <p>{by.nick}님이 초대했어요</p>}
      <h2>{gameTitle(game)}</h2>
      <p>{houseRound(game) ? '가위바위보로 매장을 이겨 보세요. 최대 5라운드까지 진행해요.' : rules[kind]}</p>
      <Prize game={game} />
      <div className="gm-info">
        <span>
          <Faces players={players} />
          {players.length}명 참여
        </span>
        <span>
          <Timer size={16} />
          {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} 남음
        </span>
      </div>
      {inGame && !host ? (
        <div className="gm-ready" role="status">
          <strong>
            <Check size={19} />
            참여 완료
          </strong>
          창을 닫아도 시작할 때 다시 열려요.
        </div>
      ) : host ? (
        <Btn big busy={busy === 'gameStart'} disabled={!!busy || few || !left} onClick={() => act('gameStart')}>
          {few ? '2명부터 시작할 수 있어요' : '게임 시작'}
        </Btn>
      ) : (
        <Btn big busy={busy === 'gameJoin'} disabled={!!busy || !left} onClick={() => act('gameJoin')}>
          참여하기
        </Btn>
      )}
      <button
        className="gm-alt"
        type="button"
        disabled={!!busy}
        onClick={() => (inGame ? act(host ? 'gameCancel' : 'gameLeave') : dismiss(game))}
      >
        {inGame ? (host ? '게임 취소' : '참여 취소') : '다음에 할게요'}
      </button>
    </>
  );
}

const hands = ['scissors', 'rock', 'paper'] as const;
const votes = ['A', 'B'] as const;

function Play({ game }: { game: Game }) {
  const me = g((s) => s.me.id);
  const mine = joined(game, me);
  const input = useAttempt(game);
  const { kind, players, round, start, until, house } = game;
  const [tick, render] = useState(0);
  // 화면 복귀 시 마감 시각 기준으로 타이머 보정
  useEffect(() => {
    const t = now();
    if (t >= until) return;
    const refresh = () => render((n) => n + 1);
    const timer = setTimeout(refresh, Math.max(1, (t < start ? start : until) - t));
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [tick, start, until]);
  const time = now();
  const before = time < start;
  const over = time >= until || input?.closed;
  const out = !mine || !mine.active;
  const submitted = kind !== 'tap' && (mine?.played || !!input?.accepted);
  const active = players.filter((x) => x.active);
  const rps = kind === 'rps';
  const voting = rps || kind === 'minority';
  useTick(100, !over && ((before && kind !== 'quick') || (!before && !out && !submitted && kind !== 'five' && kind !== 'draw')));
  const seconds = Math.ceil((start - time) / 1000);
  const left = Math.max(0, until - time);
  const quick = kind === 'quick';
  const tapping = kind === 'tap';
  const ready = !before && !over && !input?.pending;
  return (
    <>
      <div className="gm-tag">
        <i />
        {rps ? round + '라운드 · ' + active.length + '명 도전 중' : place(game) + ' · ' + players.length + '명'}
      </div>
      <h2>{gameTitle(game)}</h2>
      {out || over || submitted || kind === 'draw' ? (
        <>
          <Hero
            art={rps && submitted && input?.choice && (input.choice === 'rock' || input.choice === 'paper') ? input.choice : kind}
          />
          {out ? (
            <>
              <h3>{mine ? '이번 판에서 탈락했어요' : '참여가 마감됐어요'}</h3>
              <p>
                {rps && house ? '지난 판 ' + opponent(game) + '의 선택 · ' + choiceName[house] : '게임이 끝나면 결과를 볼 수 있어요.'}
              </p>
              <Btn big onClick={() => dismiss(game)}>
                닫기
              </Btn>
            </>
          ) : submitted ? (
            <>
              <h3 className="gm-success" role="status">
                <Check size={23} />
                {voting && input?.choice ? choiceName[input.choice] + ' 선택 완료' : '기록 완료'}
              </h3>
              <p>
                {voting
                  ? active.filter((p) => p.played || p.id === me).length + ' / ' + active.length + '명 선택'
                  : '잠시 후 결과가 나와요.'}
              </p>
            </>
          ) : (
            <h3 role="status">{before ? seconds + '초 후 추첨해요' : '결과를 확인하고 있어요'}</h3>
          )}
        </>
      ) : (
        <>
          {voting ? (
            <>
              <p>
                {rps
                  ? house
                    ? '지난 판 ' + opponent(game) + '의 선택 · ' + choiceName[house]
                    : '가위, 바위, 보 중 하나를 골라 주세요.'
                  : '더 적은 사람이 고를 쪽을 선택해 주세요.'}
              </p>
              <div className="gm-choices">
                {(rps ? hands : votes).map((choice) => (
                  <button key={choice} type="button" disabled={!ready} onClick={() => play(game, choice)}>
                    {choice === 'A' || choice === 'B' ? (
                      <b>{choice}</b>
                    ) : (
                      <>
                        <GameArt kind={choice} size={78} />
                        {choiceName[choice]}
                      </>
                    )}
                  </button>
                ))}
              </div>
              {before && (
                <strong key={seconds} className="gm-count">
                  {seconds}
                </strong>
              )}
            </>
          ) : (
            <>
              <p>
                {quick
                  ? '초록색이 되면 바로 눌러 주세요.'
                  : tapping
                    ? '5초 동안 최대한 많이 눌러 주세요.'
                    : '시작 후 5초가 되면 눌러 주세요.'}
              </p>
              <button
                type="button"
                className={'gm-pad' + (quick ? ' gm-quick' : '')}
                disabled={!ready}
                aria-label={quick ? '지금 누르기' : tapping ? '연타' : '멈추기'}
                onPointerDown={(e) => {
                  if (e.button === 0 && ready) void play(game, 'tap');
                }}
                onClick={(e) => {
                  if (e.detail === 0 && ready) void play(game, 'tap');
                }}
                onKeyDown={(e) => {
                  if (e.repeat) e.preventDefault();
                }}
              >
                <GameArt kind={kind} size={84} />
                {before ? (
                  <strong key={seconds}>{quick ? '준비' : seconds}</strong>
                ) : input?.pending ? (
                  <strong>전송 중</strong>
                ) : tapping ? (
                  <>
                    <strong>{input?.accepted ?? 0}회</strong>
                    <span>연타!</span>
                  </>
                ) : (
                  <strong>{quick ? '지금!' : '멈추기'}</strong>
                )}
              </button>
              {before && <p>{quick ? '시작 신호를 기다려 주세요' : '잠시 후 시작해요'}</p>}
              {!before && kind === 'five' && (
                <strong className="gm-success" role="status">
                  시작!
                </strong>
              )}
            </>
          )}
          {!before && kind !== 'five' && (
            <div className="gm-meter">
              <span>
                <i style={{ transform: 'scaleX(' + Math.min(1, left / (until - start)) + ')' }} />
              </span>
              {(left / 1000).toFixed(1)}초
            </div>
          )}
          {input?.error && (
            <p className="gm-error" role="alert">
              {input.error}
            </p>
          )}
        </>
      )}
    </>
  );
}

function Results({ game }: { game: Game }) {
  const { kind, winners, players, house, minority } = game;
  const me = g((s) => s.me.id);
  const [all, setAll] = useState(false);
  const won = winners.includes(me);
  const prize = kind === 'draw' || !!game.prize;
  const sorted = rank(game);
  const rows = sorted.filter((p, i) => all || (kind !== 'draw' && i < 5) || winners.includes(p.id) || p.id === me);
  const tie = minority && (!minority.A || !minority.B || minority.A === minority.B);
  return (
    <>
      <div className="gm-tag">{gameTitle(game)} 결과</div>
      {winners.length > 0 && <Hero art="trophy" />}
      <h2>
        {!winners.length
          ? '이번엔 우승자가 없어요'
          : won
            ? prize
              ? '당첨됐어요!'
              : '우승했어요!'
            : (prize ? '당첨자 ' : '우승자 ') + winners.length + '명'}
      </h2>
      {game.prize && winners.length > 0 && (
        <p className="gm-reward">
          <Gift size={18} />
          {game.prize}
        </p>
      )}
      {won && !!game.prize && <p>이 화면을 직원에게 보여 주세요.</p>}
      {house && (
        <p>
          {game.round}라운드 · {opponent(game)}의 선택은 {choiceName[house]}
        </p>
      )}
      {minority && (
        <div className="gm-votes">
          <strong>A {minority.A}명</strong>
          <strong>B {minority.B}명</strong>
          {tie && winners.length > 0 && <small>투표한 분 중에서 추첨했어요.</small>}
        </div>
      )}
      <div className="gm-board">
        {rows.map((p) => {
          const win = winners.includes(p.id);
          return (
            <div key={p.id} className={win ? 'gm-winner' : undefined}>
              {win ? <Crown size={18} aria-label={prize ? '당첨자' : '우승자'} /> : <i />}
              <span>{p.t}번</span>
              <b>
                {p.nick}
                {p.id === me && <small>나</small>}
              </b>
              <strong>{record(game, p)}</strong>
            </div>
          );
        })}
        {rows.length < players.length && (
          <button type="button" onClick={() => setAll(true)}>
            참여자 {players.length}명 모두 보기
          </button>
        )}
      </div>
      <Btn big onClick={() => dismiss(game)}>
        확인
      </Btn>
    </>
  );
}
