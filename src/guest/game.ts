import type { Game, GameChoice, GameKind, GamePlayer, Popup } from '../../shared/games';
import { tab } from '../lib/again';
import { ApiError } from '../lib/net';
import { create } from '../lib/store';
import { now } from '../lib/util';
import { why } from '../lib/words';
import { call, g, receiveGame } from './state';

export const rules: Record<GameKind, string> = {
  rps: '컴퓨터를 이기면 다음 판에 진출해요. 최대 5판까지 겨뤄요.',
  quick: '버튼이 초록색으로 바뀌는 순간 가장 빨리 눌러 주세요.',
  five: '시작 신호부터 마음속으로 5초를 세고 버튼을 눌러 주세요.',
  tap: '5초 동안 버튼을 가장 많이 누르면 이겨요.',
  draw: '참여만 하면 끝! 시작하면 무작위로 당첨자를 뽑아요.',
  minority: 'A와 B 중 더 적게 선택한 쪽이 이겨요. 비기거나 한쪽으로 몰리면 추첨해요.',
};

export const choiceName = { scissors: '가위', rock: '바위', paper: '보', A: 'A', B: 'B', tap: '완료' };
export type Item = Game | Popup;
export const isGame = (x: Item): x is Game => 'kind' in x;
export const joined = (x: Game, me: string) => x.players.find((p) => p.id === me);
export const inScope = (x: Game, roomId?: string) => (roomId ? x.scope === 'room' && x.r === roomId : x.scope === 'table');
export const place = (x: Game) => (x.scope === 'lobby' ? '매장 전체' : x.scope === 'room' ? '대화방' : '우리 테이블');
export const live = (x: Game) => x.status === 'waiting' || x.status === 'playing';
// 정산 중 입력 잠금
export const visible = (x: Item) => now() < x.until + (isGame(x) && x.status === 'playing' ? 10_000 : 0);

type Panel = { picker: true; roomId?: string } | { id: string };
type Memory = { dismissed: string[]; hidden: string[] };
export const panels = create<Memory & { panel: Panel | null }>({
  dismissed: [],
  hidden: [],
  ...tab.get<Memory>('games'),
  panel: null,
});
export const openGames = (roomId?: string) => panels.set({ panel: { picker: true, roomId } });
export const show = (x: Item) => panels.set({ panel: { id: x.id } });
export const close = () => panels.set({ panel: null });
export const stage = (x: Item) => (isGame(x) ? x.id + x.status : x.id);
export function dismiss(item: Item, banner = false) {
  const s = panels.get();
  const key = banner ? 'hidden' : 'dismissed';
  const memory = { hidden: s.hidden, dismissed: s.dismissed, [key]: [...s[key], stage(item)].slice(-80) };
  tab.set('games', memory);
  panels.set({ ...memory, panel: banner ? s.panel : null });
}

export function priority(x: Item, me: string) {
  if (!isGame(x)) return 1;
  if (x.status === 'playing' && joined(x, me)) return 0;
  if (x.status === 'waiting') return x.scope === 'lobby' ? 2 : 3;
  if (x.status === 'done' && joined(x, me)) return 4;
  return 5;
}

/** HTTP 응답보다 최신인 실시간 상태 유지 */
export async function change(action: 'gameJoin' | 'gameLeave' | 'gameStart' | 'gameCancel', game: Game) {
  const { id } = game;
  const result = await call(action, { id });
  if (g.get().games.find((x) => x.id === id) === game) receiveGame(result);
}

export async function invite(kind: GameKind, roomId?: string) {
  const { me, games } = g.get();
  const previous = games.find((x) => inScope(x, roomId));
  const result = await call('gameCreate', { kind, r: roomId });
  if (me.id !== g.get().me.id) return;
  const current = g.get().games.find((x) => inScope(x, roomId));
  if (!current || previous === current) receiveGame(result);
  if (g.get().games.some((x) => x.id === result.id)) show(result);
}

export function gameError(e: unknown, action?: string) {
  if (e instanceof ApiError) {
    if (e.code === 'wait' && action === 'gameStart') return '참여자가 2명 이상이어야 시작할 수 있어요.';
    if (e.code === 'wait' && action === 'gameCreate') return '상대가 답하면 게임에 초대할 수 있어요.';
    if (e.code === 'full') return '이미 진행 중인 게임이 있어요.';
    if (e.code === 'wait') return '아직 시작 전이에요. 신호가 오면 다시 눌러 주세요.';
    if (e.code === 'ended' || e.code === 'missing') return '이미 마감된 게임이에요.';
    if (e.code === 'done') return '이미 처리됐어요. 게임 상태를 확인해 주세요.';
  }
  return why(e);
}

export function rank(game: Game) {
  function score(p: GamePlayer) {
    if (p.score === undefined) return Infinity;
    if (game.kind === 'tap') return -p.score;
    if (game.kind === 'five') return Math.abs(p.score - 5000);
    return p.score;
  }
  const winners = new Set(game.winners);
  return [...game.players].sort(
    (a, b) => Number(winners.has(b.id)) - Number(winners.has(a.id)) || score(a) - score(b) || Number(b.played) - Number(a.played),
  );
}

export function record(game: Game, player: GamePlayer) {
  if (game.kind === 'draw') return '';
  if (player.score !== undefined) {
    if (game.kind === 'tap') return player.score + '회';
    if (game.kind === 'quick' || game.kind === 'five') return (player.score / 1000).toFixed(3) + '초';
  }
  if (player.choice) return choiceName[player.choice];
  return game.kind === 'rps' && !player.active ? '탈락' : '미입력';
}

type Attempt = { accepted: number; choice?: GameChoice; pending?: boolean; error?: string; closed?: boolean };
const attempts = create<{ rounds: Record<string, Attempt | undefined> }>({ rounds: {} });
const keyOf = (game: Game) => [g.get().me.id, game.id, game.round].join('/');
export const useAttempt = (game: Game) => attempts((s) => s.rounds[keyOf(game)]);
let seq = 0;
/** 라운드당 1회 제출. 연타는 서버가 승인한 누적 최댓값 사용. */
export async function play(game: Game, choice: GameChoice) {
  const { id, round, start, until, kind } = game;
  const key = keyOf(game);
  const s = g.get();
  const current = s.games.find((x) => x.id === id);
  const me = current && joined(current, s.me.id);
  const last = attempts.get().rounds[key];
  const repeat = kind === 'tap';
  const time = now();
  if (
    s.phase !== 'in' ||
    current?.status !== 'playing' ||
    current.round !== round ||
    !me?.active ||
    time < start ||
    time >= until ||
    last?.closed
  )
    return;
  if (!repeat && (me.played || last?.pending || last?.accepted)) return;
  const update = (patch: Partial<Attempt>) => {
    const { rounds } = attempts.get();
    const recent = Object.fromEntries(Object.entries(rounds).slice(-12));
    attempts.set({ rounds: { ...recent, [key]: { accepted: 0, ...rounds[key], ...patch } } });
  };
  if (repeat) seq = Math.max(Date.now(), seq + 1);
  else update({ pending: true, choice, error: undefined });
  try {
    const { accepted } = await call('gamePlay', { id, round, choice, seq: repeat ? seq : undefined });
    update({ accepted: Math.max(accepted, attempts.get().rounds[key]?.accepted ?? 0), pending: false, error: undefined });
  } catch (e) {
    if (repeat && e instanceof ApiError && e.code === 'fast') return;
    if (e instanceof ApiError && e.code === 'done') return update({ pending: false, choice: undefined, accepted: 1 });
    const closed = e instanceof ApiError && (e.code === 'ended' || e.code === 'missing');
    update({ pending: false, choice: undefined, error: gameError(e), closed });
  }
}
