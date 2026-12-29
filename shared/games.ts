/** 서버 시각 기준 epoch ms. 범위별 한 판, 인증된 손님별 입력. */
export const GAME_KINDS = ['rps', 'quick', 'five', 'tap', 'draw', 'minority'] as const;
export type GameKind = (typeof GAME_KINDS)[number];
export const GAME_NAMES: Record<GameKind, string> = {
  rps: '가위바위보',
  quick: '선착순',
  five: '5초 맞히기',
  tap: '5초 연타',
  draw: '행운의 추첨',
  minority: '소수결',
};
export type GameChoice = 'rock' | 'paper' | 'scissors' | 'A' | 'B' | 'tap';
export interface GamePlayer {
  id: string;
  nick: string;
  t: number;
  /** 다음 라운드 참가 자격 */
  active: boolean;
  /** 이 라운드에서 한 번 이상 제출. 연타는 종료 후에만 공개 */
  played: boolean;
  /** 결과 공개 후. quick, five는 시작 후 ms, tap은 횟수 */
  score?: number;
  choice?: GameChoice;
}
export interface Game {
  id: string;
  kind: GameKind;
  scope: 'lobby' | 'table' | 'room';
  /** room은 대화방 ID, table은 일행 ID, lobby는 고정값 lobby */
  r: string;
  /** 손님 id, 매장 이벤트면 null */
  host: string | null;
  prize: string;
  count: number;
  status: 'waiting' | 'playing' | 'done' | 'cancelled';
  at: number;
  /** 모집 중 0, 시작하면 1. 가위바위보는 최대 5회 */
  round: number;
  /** playing에서 입력 시작 시각(미래면 대기). draw는 이 시각에 발표 */
  start: number;
  /** 모집 만료 / 입력 마감 / 결과 표시 만료 */
  until: number;
  players: GamePlayer[];
  winners: string[];
  /** 직전 라운드 또는 최종 결과 */
  house?: 'rock' | 'paper' | 'scissors';
  minority?: { A: number; B: number };
}
export interface Popup {
  id: string;
  b: string;
  at: number;
  until: number;
}
export interface GameSnap {
  games: Game[];
  popup: Popup | null;
}
export interface GameEvents {
  game: Game;
  played: { id: string; round: number; who: string };
  ungame: { id: string };
  popup: Popup | null;
}
export interface GameHostApi {
  gameStart: [{ id: string }, Game];
  gameCancel: [{ id: string }, Game];
}
export interface GuestGameApi extends GameHostApi {
  /** r 생략 시 개설자 테이블. 개설자 자동 참가. */
  gameCreate: [{ kind: GameKind; r?: string }, Game];
  gameJoin: [{ id: string }, Game];
  gameLeave: [{ id: string }, Game];
  /** tap 게임에만 탭마다 고유한 양의 정수 seq 필수. quick, five도 choice는 tap */
  gamePlay: [{ id: string; round: number; choice: GameChoice; seq?: number }, { accepted: number }];
}
export interface AdminGameApi extends GameHostApi {
  gameCreate: [{ kind: GameKind; prize?: string; count?: number }, Game];
  /** 매장 가위바위보는 라운드별 최초 직원 입력만 인정하며 마감 전까지 비공개. */
  gameHand: [{ id: string; round: number; choice: 'rock' | 'paper' | 'scissors' }, null];
  /** 최대 120자. 초 단위 5~120, 비우면 내림 */
  popup: [{ b: string; seconds?: number }, Popup | null];
}
