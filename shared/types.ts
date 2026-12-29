import type { AdminGameApi, GameEvents, GameSnap, GuestGameApi } from './games.js';
/** 공통 API 타입. 시각 단위는 epoch ms. */

export type Gender = 'm' | 'f';
export type Want = 'm' | 'f' | 'any';

/** 메시지 전송 시점의 프로필 */
export interface Who {
  id: string;
  t: number;
  nick: string;
  g: Gender;
  face: number;
  photo: string | null;
}

export interface Member extends Who {
  /** 접속 중 */
  on: boolean;
  /** 개인채팅 받기 */
  dm: boolean;
}

export interface Table {
  no: number;
  /** 입장 시각 */
  at: number;
  /** 테이블 한마디 */
  line: string;
  /** 조용히 마시는 중 */
  quiet: boolean;
}

export type MsgKind = 'text' | 'cheers' | 'staff' | 'call' | 'enter' | 'info';

export interface Msg {
  id: number;
  k: MsgKind;
  who: Who | null;
  /** 직원이 쓴 글이면 직원 이름 */
  staff?: string;
  b: string;
  at: number;
  cid?: string;
  re?: { id: number; n: string; b: string };
  del?: 'self' | 'staff';
}

export interface Post {
  id: string;
  t: number;
  by: Who;
  m: number;
  f: number;
  want: Want;
  title: string;
  at: number;
  until: number;
}

export interface Seat extends Who {
  read: number;
  out: boolean;
}

/** left: 상대가 방을 나감, gone: 상대 테이블이 자리를 떠남 */
export type RoomEnd = 'left' | 'gone';

export interface Room {
  id: string;
  k: 'dm' | 'staff';
  at: number;
  /** 대화 개설자 */
  from: string | null;
  /** 상대방의 답장 여부 */
  open: boolean;
  end: RoomEnd | null;
  who: Seat[];
  last: Msg | null;
}

export interface Me extends Member {
  sid: string;
  /** 대화 금지가 풀리는 시각 */
  mute: number | null;
  /** 마지막으로 QR을 찍은 시각 */
  ok: number;
  /** 입장한 시각 */
  at: number;
}

/** 손님에게 공개되는 매장 설정 */
export interface Conf {
  shop: string;
  branch: string;
  notice: string;
  /** 전체채팅 잠금(직원만 쓰기) */
  freeze: boolean;
  /** 전체채팅 연속 전송 간격(초) */
  slow: number;
  /** QR 재확인 주기(시간). 0이면 안 함 */
  recheck: number;
  /** 매장 와이파이 안내 */
  wifi: string;
  /** 상대가 답하기 전까지 보낼 수 있는 개인 메시지 수 */
  first: number;
}

/** 관리자 전용 설정까지 포함 */
export interface FullConf extends Conf {
  /** 접속 종료 후 목록 유지 시간(분) */
  idle: number;
  /** 영업일 시작 시각(KST) */
  reset: number;
  /** 새 손님이 왔을 때 기존 손님 응답 대기(초) */
  ask: number;
  /** 모집글 게시 시간(분) */
  postMin: number;
  /** 오늘의 입장 코드 사용 */
  entry: boolean;
  /** 비속어 가리기 */
  filter: boolean;
  /** 추가 금칙어 */
  words: string[];
  /** 전체채팅에서 전화번호 가리기 */
  phone: boolean;
  /** 이 영업일은 마감됨 */
  closedDay: string | null;
}

export interface Receipt {
  t: number;
  nick: string;
  at: number;
  mins: number;
  msgs: number;
  tables: number;
  cheers: number;
}

export type ByeWhy =
  | 'staff' // 직원이 퇴장 처리
  | 'self' // 스스로 퇴장
  | 'replaced' // 새 손님이 들어옴
  | 'idle' // 오래 비움
  | 'day' // 영업 마감·날짜 바뀜
  | 'kick' // 내보내기
  | 'ban'
  | 'unknown';

export interface Bye {
  why: ByeWhy;
  /** 퇴장 취소 기한 */
  undo?: number;
  until?: number;
  receipt?: Receipt;
}

/** 기존 일행의 자리 확인 요청 */
export interface Ask {
  id: string;
  no: number;
  until: number;
  /** here: 재실 확인, scan: QR 재인증 대기, mate: 일행 확인 */
  k: 'here' | 'scan' | 'mate';
  who: { nick: string; g: Gender; face: number };
}

export interface Snap extends GameSnap {
  seq: number;
  now: number;
  me: Me;
  conf: Conf;
  tables: Table[];
  members: Member[];
  posts: Post[];
  lobby: Msg[];
  rooms: (Room & { unread: number })[];
  blocks: string[];
  asks: Ask[];
  vapid: string;
}

// 직원용 상태

export interface AdmMember extends Member {
  sid: string;
  at: number;
  seen: number;
  hidden: boolean;
  mute: number | null;
  ok: number;
  /** 신고당한 횟수 */
  warn: number;
}

export interface AdmTable {
  no: number;
  lock: boolean;
  sid: string | null;
  at: number;
  line: string;
  quiet: boolean;
}

export interface AdmRoom extends Room {
  /** 직원이 아직 처리하지 않은 요청 */
  todo: boolean;
  /** 첫 미응답 메시지 번호와 시각, 이후 메시지 목록 */
  ask: number | null;
  since: number | null;
  asks: string[] | null;
}

export interface Report {
  id: string;
  at: number;
  by: Who;
  target: Who | null;
  why: string;
  text: string;
  /** 신고된 글. 사람을 신고한 것이면 없다 */
  msg?: number | null;
  /** 신고 시점의 앞뒤 대화 */
  ctx: Msg[];
  /** 신고 위치 */
  place: 'lobby' | 'dm' | 'profile' | 'post';
  done: { by: string; at: number; act: string } | null;
}

export interface Handover {
  id: string;
  /** new: 기존 일행, back: 복귀 대상 일행. 일행별 요청 병합. */
  sid: string;
  no: number;
  at: number;
  until: number;
  /** new: 신규 교대, back: 동일 테이블 재입장 */
  kind: 'new' | 'back';
  /** back + with: 현재 일행에 합류 요청 */
  mode: 'with' | 'new';
  /** asking: 응답 대기, claim: QR 확인 대기, staff: 직원 확인 대기 */
  state: 'asking' | 'claim' | 'staff' | 'clear' | 'stay' | 'cancel';
  /** 직원이 내보낸 손님의 재입장 승인 권한은 직원에게만 부여 */
  kick: boolean;
  /** 자동 처리 여부 */
  auto: boolean;
  /** back: 기존 퇴장 시각 */
  left: number | null;
  nick: string;
  g: Gender;
}

export interface AdmSnap extends GameSnap {
  seq: number;
  now: number;
  staff: string;
  conf: FullConf;
  code: string;
  tables: AdmTable[];
  members: AdmMember[];
  posts: Post[];
  lobby: Msg[];
  rooms: AdmRoom[];
  reports: Report[];
  handovers: Handover[];
  day: string;
  vapid: string;
}

export interface DayStats {
  day: string;
  parties: number;
  guests: number;
  men: number;
  women: number;
  lobby: number;
  dms: number;
  dmMsgs: number;
  cheers: number;
  posts: number;
  calls: number;
  /** 시각별 전체 메시지 수(0~23시) */
  hours: number[];
  /** 테이블 번호별 이용 횟수 */
  byTable: Record<string, number>;
}

export interface LogRow {
  id: number;
  at: number;
  who: string;
  what: string;
  /** 손님 작성 내용. 영업 마감 시 삭제. */
  note: string | null;
}

export interface QrRow {
  no: number;
  code: string;
  lock: boolean;
  at: number;
}

export interface Ban {
  id: string;
  at: number;
  until: number | null;
  who: string;
  by: string;
}

// 실시간 이벤트

export interface EventMap extends GameEvents {
  msg: { r: string; m: Msg };
  del: { r: string; id: number; by: 'self' | 'staff' };
  member: Member;
  gone: { ids: string[] };
  table: { no: number; s: Table | null };
  post: Post;
  unpost: { id: string };
  conf: Conf;
  room: Room;
  /** 퇴장한 대화방 */
  unroom: { id: string };
  /** 차단 대상 기기 재입장 */
  block: { id: string };
  read: { r: string; who: string; id: number };
  typing: { r: string; who: string };
  me: Partial<Me>;
  ask: Ask;
  unask: { id: string };
  bye: Bye;
  back: { sid: string };
  reset: { at: number };
  'a.member': AdmMember;
  'a.gone': { ids: string[] };
  'a.table': AdmTable;
  'a.room': AdmRoom;
  'a.report': Report;
  'a.handover': Handover;
  'a.conf': { conf: FullConf; code: string; day: string };
  'a.post': { id: string };
}
export type EventKind = keyof EventMap;

// 손님 상태

export interface Party {
  sid: string;
  at: number;
  /** 일행 중 마지막 화면 확인 시각 */
  seen: number;
  who: (Who & { on: boolean })[];
  /** 해당 기기의 기존 일행 소속 여부 */
  mine: boolean;
}

export interface Peek {
  now: number;
  no: number;
  shop: string;
  branch: string;
  lock: boolean;
  closed: boolean;
  /** 입장 코드가 필요한지 */
  code: boolean;
  party: Party | null;
  ban: number | null;
}

export interface JoinIn {
  code: string;
  nick: string;
  g: Gender;
  face: number;
  device: string;
  /** with: 일행으로 합류, new: 새 손님 */
  mode: 'with' | 'new';
  /** 신규 입장 요청 시 제외한 기존 일행 ID */
  deny?: string;
  entry?: string;
  ticket?: string;
}

/** 입장 보류 상태. 기존 ticket으로 처리 결과 조회. */
export type Turn =
  | { wait: { ticket: string; until: number; state: 'asking' | 'claim' | 'staff'; kind: Handover['kind']; mode: 'with' | 'new'; kick: boolean } }
  | { stay: Handover['kind'] };

export type JoinOut = { token: string; me: Me } | Turn;

/** 입장 전 API */
export interface OpenApi {
  peek: [{ code: string; device: string }, Peek];
  join: [JoinIn, JoinOut];
  /** 입장·자리 이동 대기 취소 */
  unjoin: [{ ticket: string }, null];
  /** 홈 화면 앱의 최초 세션 인계 */
  land: [{ h: string }, { token: string }];
}

/** 입장 후 API */
export interface GuestApi extends GuestGameApi {
  /** 동일 테이블은 QR 확인 시각만 갱신. both는 직원 확인 필요 여부. */
  rescan: [{ code: string }, { same: true; ok: number; both: boolean } | { same: false; no: number; party: Party | null; lock: boolean }];
  move: [{ code: string; all: boolean; mode?: 'with' | 'new'; deny?: string; ticket?: string }, { t: number } | Turn];
  say: [{ r: string; cid: string; b: string; k?: 'text' | 'cheers'; re?: number }, Msg];
  unsay: [{ id: number }, null];
  /** 첫 메시지로 개인 대화방 개설 */
  dm: [{ to: string; cid: string; b: string; k?: 'text' | 'cheers' }, { room: Room; m: Msg }];
  load: [{ r: string; before?: number }, { list: Msg[]; more: boolean }];
  read: [{ r: string; id: number }, null];
  typing: [{ r: string }, null];
  quit: [{ r: string }, null];
  invite: [{ r: string; who: string }, null];
  call: [{ b: string; cid: string }, { room: Room; m: Msg }];
  post: [{ m: number; f: number; want: Want; title: string }, Post];
  bump: [Record<string, never>, Post];
  unpost: [Record<string, never>, null];
  /** g 수정 가능 시간은 입장 후 FIX_SEX분 */
  profile: [{ nick?: string; face?: number; dm?: boolean; photo?: null; g?: Gender }, Me];
  table: [{ line?: string; quiet?: boolean }, null];
  block: [{ who: string; on: boolean }, { blocks: string[] }];
  report: [{ who?: string; msg?: number; r?: string; post?: string; why: string; text: string }, null];
  /** here: 재실, mate: 일행 승인, left: 퇴장, no: 일행 거절 */
  answer: [{ id: string; as: 'here' | 'mate' | 'left' | 'no' }, null];
  /** 일행 제외. 미접속자는 즉시 처리, 접속자는 직원 확인. */
  drop: [{ who: string }, { out: boolean }];
  push: [{ sub: unknown | null }, null];
  leave: [Record<string, never>, Bye];
  /** iOS 홈 화면 앱으로 세션 인계 */
  pass: [Record<string, never>, { h: string }];
}

// 직원 API

export interface AdminApi extends AdminGameApi {
  /** desk: 기존 로그인 기기 식별값 */
  login: [{ pw: string; name: string; desk?: string }, { token: string; name: string; desk: string }];
  logout: [{ all?: boolean }, null];
  /** sid: 조회 시점의 일행 ID. 현재와 다르면 퇴장 취소. */
  clear: [{ no: number; sid: string }, { sid: string; undo: number }];
  undo: [{ sid: string }, null];
  /** sid, into: 이동 전 양쪽 일행 ID 검증. 빈 자리는 null. */
  seat: [{ from: number; to: number; sid: string; into: string | null }, null];
  kick: [{ who: string; ban?: number }, null];
  mute: [{ who: string; min: number }, null];
  nophoto: [{ who: string }, null];
  rename: [{ who: string }, null];
  lock: [{ no: number; lock: boolean }, null];
  say: [{ b: string; cid: string }, Msg];
  notice: [{ b: string }, null];
  hide: [{ id: number }, null];
  unpost: [{ id: string }, null];
  /** 직원의 테이블 대화 개설 */
  talk: [{ who: string }, AdmRoom];
  reply: [{ r: string; b: string; cid: string }, Msg];
  load: [{ r: string; before?: number }, { list: Msg[]; more: boolean }];
  /** undo: 처리 취소 시 복구할 첫 미응답 메시지 번호 */
  done: [{ r: string; undo?: number }, null];
  /** ban: 신고 대상 기기의 차단 시간. 퇴장 후에도 적용. */
  resolve: [{ id: string; act: string; ban?: number }, null];
  /** cur: 조회 시점의 일행 ID. 변경 시 처리 중단. */
  decide: [{ id: string; clear: boolean; cur?: string | null }, null];
  conf: [Partial<FullConf>, FullConf];
  password: [{ old: string; pw: string }, null];
  /** site: QR 기준 주소. 기본값은 현재 접속 주소. */
  qr: [Record<string, never>, { list: QrRow[]; site: string }];
  rotate: [{ no: number | null }, { list: QrRow[]; site: string }];
  stats: [Record<string, never>, { today: DayStats; days: DayStats[] }];
  logs: [{ before?: number }, { list: LogRow[]; more: boolean }];
  bans: [Record<string, never>, { list: Ban[] }];
  unban: [{ id: string }, null];
  push: [{ sub: unknown | null }, null];
  closeDay: [Record<string, never>, null];
  reopen: [Record<string, never>, null];
}

export type ErrCode =
  | 'gone' // 퇴장된 사용자
  | 'auth'
  | 'bad' // 잘못된 값
  | 'muted'
  | 'rescan' // QR 재확인 필요
  | 'frozen'
  | 'slow'
  | 'fast' // 너무 빠름
  | 'wait' // 상대 답장 대기
  | 'ended'
  | 'nodm' // 개인채팅 안 받음
  | 'nick' // 닉네임 중복
  | 'word' // 쓸 수 없는 말
  | 'full'
  | 'locked'
  | 'closed'
  | 'entry' // 입장 코드 틀림
  | 'banned'
  | 'nocode' // 없는 QR
  | 'missing'
  | 'changed' // 그사이 다른 손님으로 바뀜
  | 'done' // 다른 직원이 먼저 다르게 처리함
  | 'setup' // 서버 설정 전
  | 'server';
