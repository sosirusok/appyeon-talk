import type { Game, GameSnap } from '../../shared/games';
import { label } from '../../shared/rules';
import type { Ask, Bye, Conf, EventKind, EventMap, GuestApi, JoinOut, Me, Member, Msg, Party, Post, Room, Snap, Table, Who } from '../../shared/types';
import { onHide, tab } from '../lib/again';
import { ApiError, insist, Link, once, seatOnce, shaky, type NetState } from '../lib/net';
import { create } from '../lib/store';
import { cid, now, save, setSkew } from '../lib/util';
import { needsHome, standalone, subscribe } from '../lib/push';
import { merge, type Log } from '../lib/log';
import { clink, ding } from '../lib/sound';
import { drafts } from '../ui/Composer';
import { confirm, hush, oops, toast } from '../ui/kit';

export type Tab = 'lobby' | 'post' | 'table' | 'mine';
export type RoomS = Room & { unread: number };
/** 전송 대기 메시지 */
export interface Local extends Msg {
  state: 'sending' | ApiError['code'];
}

export interface Guest extends GameSnap {
  phase: 'boot' | 'gate' | 'entry' | 'in' | 'ended' | 'setup' | 'home';
  net: NetState;
  me: Me;
  conf: Conf;
  tables: Record<number, Table>;
  members: Record<string, Member>;
  posts: Post[];
  rooms: Record<string, RoomS>;
  /** 'lobby' 또는 방 id별 대화 */
  logs: Record<string, Log>;
  outbox: Record<string, Local[]>;
  blocks: string[];
  /** 좌석 확인 요청 대기열 */
  asks: Ask[];
  typing: Record<string, { who: string; at: number }>;
  bye: Bye | null;
  vapid: string;
  tab: Tab;
  /** 전체채팅에서 마지막으로 본 글 */
  seen: number;
  /** 천천히 모드의 다음 전송 가능 시각 */
  held: number;
  /** 지금 열어 둔 방 */
  room: string | null;
  /** 대화방 생성 전 상대 */
  draft: string | null;
  /** QR에 담긴 테이블 코드 */
  code: string | null;
  /** 다른 테이블 QR을 찍었을 때 */
  move: { code: string; no: number; party: Party | null; lock: boolean } | null;
  /** 다른 화면을 보는 중에 온 개인 메시지 */
  pop: { room: string; m: Msg } | null;
  /** 입장 전환 효과 */
  shutter: 'down' | 'up' | null;
  /** 대화 화면 진입 횟수 */
  view: number;
}

const none = {} as never;
export const g = create<Guest>({
  phase: 'boot',
  net: 'wait',
  me: none,
  conf: none,
  tables: {},
  members: {},
  posts: [],
  games: [],
  popup: null,
  rooms: {},
  logs: {},
  outbox: {},
  blocks: [],
  asks: [],
  typing: {},
  bye: null,
  vapid: '',
  tab: 'lobby',
  seen: save.get<number>('seen') ?? 0,
  held: 0,
  room: null,
  draft: null,
  code: null,
  move: null,
  pop: null,
  shutter: null,
  view: 0,
});

let link: Link<GuestApi, Snap> | null = null;
export const token = () => save.get<string>('token');
export const call: Link<GuestApi, Snap>['call'] = (m, p) => (link ? link.call(m, p) : Promise.reject(new ApiError('gone')));
export const hint: Link<GuestApi, Snap>['hint'] = (m, p) => link?.hint(m, p);

/** 다른 탭의 QR 입장과 분리된 현재 탭 좌석 토큰 */
let own = '';
export const mine = () => own;
export function enter(tok: string) {
  own = tok;
  save.set('token', tok);
  link?.stop();
  link = new Link<GuestApi, Snap>('guest', tok, {
    snap,
    event,
    bye: goodbye,
    net: (net) => {
      g.set({ net });
      if (net === 'on') flush();
    },
  });
  link.start();
}

/** 알림을 눌러 들어왔을 때 열 방 */
let want = new URLSearchParams(location.search).get('r');
const home = () => history.replaceState(history.state, '', '/');

export async function boot() {
  const code = /^\/q\/([\w-]{4,40})\/?$/.exec(location.pathname)?.[1];
  const t = token();
  if (code) {
    if (!t) return g.set({ phase: 'entry', code });
    // 이미 앉아 있는 사람이 QR을 다시 찍었다
    const scan = () => seatOnce(t, 'rescan', { code });
    try {
      const r = await scan();
      home();
      enter(t);
      return scanned(code, r);
    } catch (e) {
      if (gone(e)) return reseat(code);
      home();
      enter(t);
      if (!shaky(e)) return oops(e);
    }
    // 화면 표시 후 QR 인증 요청 재시도
    return insist(scan, 180).then(
      (r) => void (own === t && scanned(code, r, '자리를 확인했어요')),
      (e: unknown) => (gone(e) ? reseat(code) : oops(e)),
    );
  }
  if (location.pathname === '/home') return landing();
  if (location.search) home();
  resume(t);
}

const gone = (e: unknown) => e instanceof ApiError && e.code === 'gone';
/** 명시적 퇴장에만 세션 폐기. 일시 오류 및 만료된 QR은 제외. */
function reseat(code: string) {
  link?.stop();
  link = null;
  save.set('token', null);
  g.set({ phase: 'entry', code, shutter: null });
}
function scanned(code: string, r: GuestApi['rescan'][1], done?: string) {
  if (!r.same) g.set({ move: { code, ...r } });
  else if (r.both) toast('확인했어요. 새 손님도 와 계셔서 직원이 보러 갈 거예요', { tone: 'lemon', ms: 6000 });
  else if (done) toast(done);
}

function resume(t: string | null) {
  const bye = save.get<Bye>('bye');
  if (t) enter(t);
  else if (bye) g.set({ phase: 'ended', bye });
  else g.set({ phase: 'gate' });
}

/**
 * iOS 홈 화면 앱과 Safari의 세션 저장소 분리.
 * 첫 실행 시 단기 URL 토큰으로 좌석 세션 이전.
 */
async function landing() {
  if (!standalone()) return g.set({ phase: 'home' });
  const h = new URLSearchParams(location.search).get('h');
  // 최초 이전 후에는 저장된 좌석 세션 사용
  const t = h && h !== save.get('landed') ? await insist(() => once('land', { h }), 20).then((r) => r.token, () => null) : null;
  home();
  if (t) {
    save.set('landed', h);
    offer = true;
  }
  resume(t ?? token());
}
let offer = false;

/** 입장 후 URL에서 테이블 코드 제거 */
export function joined(o: Extract<JoinOut, { token: string }>) {
  home();
  drafts.clear();
  g.set({ shutter: 'down', seen: 0, code: null, tab: 'lobby' });
  save.set('seen', null);
  enter(o.token);
}

/** 같은 기기의 탭 간 좌석 동기화 */
export function follow(): boolean {
  const t = token();
  if (!t || t === own) return false;
  if (g.get().phase === 'entry') {
    home();
    g.set({ phase: 'boot', code: null });
  }
  enter(t);
  return true;
}

/** 새로고침 대비 탭별 미전송 메시지 저장 */
interface Unsent {
  id: string;
  outbox: Guest['outbox'];
}
onHide(() => {
  const { phase, me, outbox } = g.get();
  if (phase === 'in') tab.set('unsent', { id: me.id, outbox } satisfies Unsent);
});
let first = true;
/** 동일 좌석에 한해 최초 1회 복원 */
function unsent(id: string): Guest['outbox'] {
  const old = first ? tab.get<Unsent>('unsent') : null;
  first = false;
  tab.set('unsent', null);
  if (old?.id !== id) return g.get().outbox;
  return Object.fromEntries(Object.entries(old.outbox).map(([r, box]) => [r, box.map((m) => ({ ...m, id: -++local, state: 'net' as const }))]));
}

function snap(s: Snap) {
  setSkew(s.now);
  save.set('bye', null);
  const prev = g.get();
  const rooms: Record<string, RoomS> = {};
  for (const r of s.rooms) rooms[r.id] = r;
  // 갱신 전까지 기존 대화 유지
  const logs: Record<string, Log> = { lobby: { list: s.lobby, more: s.lobby.length >= 60 } };
  for (const r in prev.logs) if (rooms[r]) logs[r] = prev.logs[r]!;
  g.set({
    phase: 'in',
    me: s.me,
    conf: s.conf,
    tables: Object.fromEntries(s.tables.map((t) => [t.no, t])),
    members: Object.fromEntries(s.members.map((m) => [m.id, m])),
    posts: s.posts,
    games: s.games ?? [],
    popup: s.popup ?? null,
    rooms,
    logs,
    outbox: unsent(s.me.id),
    blocks: s.blocks,
    asks: s.asks,
    vapid: s.vapid,
    bye: null,
    room: prev.room && rooms[prev.room] ? prev.room : null,
  });
  if (want && rooms[want]) openRoom(want);
  want = null;
  if (offer && s.vapid) {
    offer = false;
    void confirm({ title: '알림을 켤까요?', body: '화면을 꺼 둬도 1:1 메시지가 오면 휴대폰으로 알려 드려요.', yes: '켜기', no: '나중에' }).then((ok) => ok && alertsOn()).catch(oops);
  }
  const open = g.get().room;
  if (open) void load(open, 'fresh');
  for (const r in logs) if (r !== 'lobby' && r !== open) void load(r, 'fresh');
  flush();
}

const byTime = (a: Post, b: Post) => b.at - a.at;

/** 같은 범위의 이전 게임 교체 */
export function receiveGame(game: Game) {
  g.set((s) => {
    if (s.phase !== 'in' || (game.scope === 'table' && game.r !== s.me.sid)) return {};
    if (game.scope === 'room' && (!s.rooms[game.r] || s.rooms[game.r]?.end)) return {};
    const others = s.games.filter((x) => x.id !== game.id && (x.scope !== game.scope || x.r !== game.r));
    return { games: [game, ...others].sort((a, b) => b.at - a.at) };
  });
}

const on: { [K in EventKind]?: (d: EventMap[K]) => void } = {
  game: receiveGame,
  ungame: ({ id }) => g.set((s) => ({ games: s.games.filter((x) => x.id !== id) })),
  played: ({ id, round, who }) => g.set((s) => ({
    games: s.games.map((x) => x.id === id && x.round === round && x.status === 'playing'
      ? { ...x, players: x.players.map((p) => p.id === who ? { ...p, played: true } : p) }
      : x),
  })),
  popup: (popup) => g.set({ popup }),
  msg: ({ r, m }) => {
    const s = g.get();
    // 복귀 시 과거 건배 효과음 생략
    const live = now() - m.at < 5000;
    add(r, m);
    if (r === 'lobby') {
      if (m.k === 'cheers' && live && s.tab === 'lobby' && !s.room) clink();
      return;
    }
    const room = s.rooms[r];
    if (!room) return;
    const mine = m.who?.id === s.me.id;
    const watching = s.room === r && document.visibilityState === 'visible';
    const { [r]: _, ...typing } = s.typing;
    g.set({
      typing: s.typing[r]?.who === m.who?.id ? typing : s.typing,
      rooms: {
        ...s.rooms,
        [r]: {
          ...room,
          at: m.at,
          last: m.k === 'info' ? room.last : m,
          open: room.open || (!mine && !!m.who && m.who.id !== room.from) || (mine && room.from !== s.me.id),
          unread: mine || m.k === 'info' || watching ? room.unread : room.unread + 1,
        },
      },
    });
    if (mine || m.k === 'info') return;
    if (m.k === 'cheers' && live) clink();
    else ding(live ? undefined : 3000);
    if (!watching && document.visibilityState === 'visible') g.set({ pop: { room: r, m } });
  },
  del: ({ r, id, by }) =>
    g.set((s) => {
      const log = s.logs[r];
      const room = s.rooms[r];
      return {
        logs: log ? { ...s.logs, [r]: { ...log, list: log.list.map((m) => (m.id === id ? { ...m, b: '', del: by, re: undefined } : m)) } } : s.logs,
        rooms: room?.last?.id === id ? { ...s.rooms, [r]: { ...room, last: { ...room.last, b: '', del: by } } } : s.rooms,
      };
    }),
  member: (m) =>
    g.set((s) => ({ members: { ...s.members, [m.id]: m }, me: m.id === s.me.id ? { ...s.me, ...m } : s.me })),
  gone: ({ ids }) =>
    g.set((s) => {
      const members = { ...s.members };
      for (const id of ids) if (id !== s.me.id) delete members[id];
      return { members };
    }),
  table: ({ no, s: t }) =>
    g.set((s) => {
      const tables = { ...s.tables };
      if (t) tables[no] = t;
      else delete tables[no];
      return { tables };
    }),
  post: (p) => g.set((s) => ({ posts: [p, ...s.posts.filter((x) => x.id !== p.id && x.t !== p.t)].sort(byTime) })),
  unpost: ({ id }) => g.set((s) => ({ posts: s.posts.filter((p) => p.id !== id) })),
  conf: (conf) => g.set({ conf }),
  room: (r) =>
    g.set((s) => {
      const old = s.rooms[r.id];
      const games = r.end ? s.games.filter((x) => x.scope !== 'room' || x.r !== r.id) : s.games;
      return { games, rooms: { ...s.rooms, [r.id]: { ...r, last: r.last ?? old?.last ?? null, unread: old?.unread ?? 0 } } };
    }),
  unroom: ({ id }) =>
    g.set((s) => {
      const { [id]: _, ...rooms } = s.rooms;
      const { [id]: __, ...logs } = s.logs;
      const { [id]: ___, ...outbox } = s.outbox;
      const games = s.games.filter((x) => x.scope !== 'room' || x.r !== id);
      return { rooms, logs, outbox, games, room: s.room === id ? null : s.room, pop: s.pop?.room === id ? null : s.pop };
    }),
  read: ({ r, who, id }) =>
    g.set((s) => {
      const room = s.rooms[r];
      if (!room) return {};
      return {
        rooms: { ...s.rooms, [r]: { ...room, unread: who === s.me.id ? 0 : room.unread, who: room.who.map((w) => (w.id === who ? { ...w, read: Math.max(w.read, id) } : w)) } },
      };
    }),
  typing: ({ r, who }) => g.set((s) => ({ typing: { ...s.typing, [r]: { who, at: Date.now() } } })),
  // 이동 전 좌석 요청 제거
  me: (d) => g.set((s) => {
    const moved = (d.sid && d.sid !== s.me.sid) || (d.t && d.t !== s.me.t);
    return { me: { ...s.me, ...d }, asks: moved ? [] : s.asks, games: moved ? s.games.filter((x) => x.scope !== 'table') : s.games };
  }),
  // 동일 좌석 확인 요청 병합
  ask: (q) => g.set((s) => ({ asks: [...s.asks.filter((x) => x.id !== q.id && (x.k === 'mate' || q.k === 'mate')), q] })),
  unask: ({ id }) => g.set((s) => ({ asks: s.asks.filter((x) => x.id !== id) })),
  block: ({ id }) => g.set((s) => ({ blocks: [...s.blocks, id] })),
  bye: (b) => goodbye(b),
  back: () => link?.restart(),
  reset: ({ at }) =>
    g.set((s) => ({ logs: Object.fromEntries(Object.entries(s.logs).map(([k, l]) => [k, { ...l, list: l.list.filter((m) => m.at >= at) }])) })),
};

function event<K extends EventKind>(k: K, d: EventMap[K]) {
  (on[k] as ((d: EventMap[K]) => void) | undefined)?.(d);
}

function goodbye(b: Bye) {
  if (follow()) return;
  const s = g.get();
  // 재접속 후 최초 퇴장 내역 유지
  const old = save.get<Bye>('bye');
  const bye: Bye = { ...(old && !b.receipt && (b.why === 'unknown' || b.why === old.why) ? old : null), ...b };
  // 퇴장 취소 기한까지 좌석 보존
  if (!b.undo && token() === own) save.set('token', null);
  save.set('bye', bye);
  save.set('seen', null);
  hush();
  // 초기 응답 전 퇴장 시 전환 효과 해제
  if (s.phase === 'in' || s.phase === 'boot' || (s.phase === 'entry' && !s.code)) g.set({ phase: 'ended', shutter: null, bye, room: null, draft: null, asks: [], games: [], popup: null, move: null, pop: null, outbox: {}, logs: {}, seen: 0, tab: 'lobby' });
}

// 알림

/** 사용자 입력 직후에만 알림 권한 요청 가능 */
export async function alertsOn(): Promise<boolean> {
  if (needsHome()) {
    const { h } = await call('pass', {});
    location.assign(`/home?h=${h}`);
    return false;
  }
  const sub = await subscribe(g.get().vapid);
  if (!sub) {
    toast('휴대폰 설정에서 알림을 허용해 주세요');
    return false;
  }
  await call('push', { sub });
  save.set('push', true);
  return true;
}

// 메시지

/** 기록 탐색 중 이전 메시지 보존 */
let up = false;
export const reading = (v: boolean) => void (up = v);

function add(r: string, m: Msg) {
  g.set((s) => {
    const log = s.logs[r];
    const box = s.outbox[r];
    const outbox = box?.some((x) => x.cid === m.cid) ? { ...s.outbox, [r]: box.filter((x) => x.cid !== m.cid) } : s.outbox;
    if (log?.list.some((x) => x.id === m.id)) return { outbox };
    // 기록 수신 전 실시간 메시지 유지
    let list = [...(log?.list ?? []), m];
    if (list.length > 1 && list.at(-2)!.id > m.id) list.sort((a, b) => a.id - b.id);
    const long = r === 'lobby' && list.length > 400 && !up;
    if (long) list = list.slice(-300);
    return { outbox, logs: { ...s.logs, [r]: { list, more: !log || log.more || long } } };
  });
}

let local = 0;
/** 전송 선반영 후 서버 응답으로 대체 */
export function say(r: string, b: string, o: { k?: 'text' | 'cheers'; re?: Msg } = {}) {
  const s = g.get();
  const m: Local = {
    id: -++local,
    k: o.k ?? 'text',
    who: s.me,
    b,
    at: now(),
    cid: cid(),
    re: o.re ? { id: o.re.id, n: o.re.who ? label(o.re.who.t, o.re.who.nick) : '직원', b: o.re.k === 'cheers' ? '짠!' : o.re.b.slice(0, 60) } : undefined,
    state: 'sending',
  };
  g.set((s) => ({ outbox: { ...s.outbox, [r]: [...(s.outbox[r] ?? []), m] } }));
  if (m.k === 'cheers') clink();
  void deliver(r, m);
}

const lanes = new Map<string, Promise<unknown>>();
/** 대화방별 순차 전송 */
function deliver(r: string, m: Local): Promise<void> {
  const run = async () => {
    try {
      const args = { cid: m.cid!, b: m.b, k: m.k as 'text' | 'cheers' };
      if (r.startsWith('to:')) {
        const out = await call('dm', { to: r.slice(3), ...args });
        opened(r, out.room, out.m);
      } else if (r === 'staff') {
        const out = await call('call', { b: m.b, cid: m.cid! });
        opened(r, out.room, out.m);
      } else add(r, await call('say', { r, ...args, re: m.re?.id }));
    } catch (e) {
      const code = e instanceof ApiError ? e.code : 'net';
      // 실패한 건배 메시지 제거 및 오류 알림
      if (m.k === 'cheers' && code !== 'net') discard(m);
      else mark(m.cid!, code);
      if (code === 'slow') g.set({ held: now() + ((e as ApiError).at ?? 1) * 1000 });
      if (code !== 'net' && code !== 'gone') oops(e);
    }
  };
  const p = (lanes.get(r) ?? Promise.resolve()).then(run);
  lanes.set(r, p);
  return p;
}

/** 첫 전송 후 임시 대화방 전환 */
function opened(from: string, room: Room, m: Msg) {
  const text = drafts.get(from);
  if (text) drafts.set(room.id, text);
  drafts.delete(from);
  g.set((s) => {
    const { [from]: box, ...outbox } = s.outbox;
    const rest = (box ?? []).filter((x) => x.cid !== m.cid);
    const old = s.logs[room.id];
    const list = old?.list.some((x) => x.id === m.id) ? old.list : [...(old?.list ?? []), m];
    return {
      rooms: { ...s.rooms, [room.id]: { ...room, unread: s.rooms[room.id]?.unread ?? 0 } },
      outbox: rest.length ? { ...outbox, [room.id]: [...(outbox[room.id] ?? []), ...rest] } : outbox,
      logs: { ...s.logs, [room.id]: { list, more: old?.more ?? false } },
      room: s.draft === from ? room.id : s.room,
      draft: s.draft === from ? null : s.draft,
    };
  });
  void load(room.id);
}

// 전송 도중 대화방 ID 변경 가능
function mark(c: string, state: Local['state'], at?: number) {
  g.set((s) => ({ outbox: Object.fromEntries(Object.entries(s.outbox).map(([r, box]) => [r, box.map((x) => (x.cid === c ? { ...x, state, at: at ?? x.at } : x))])) }));
}

export function retry(r: string, m: Local) {
  mark(m.cid!, 'sending', now());
  void deliver(r, m);
}
export const discard = (m: Local) => g.set((s) => ({ outbox: Object.fromEntries(Object.entries(s.outbox).map(([r, box]) => [r, box.filter((x) => x.cid !== m.cid)])) }));

/** 최근 전송 실패분만 자동 재시도 */
function flush() {
  for (const [r, box] of Object.entries(g.get().outbox)) for (const m of box) if (m.state === 'net' && now() - m.at < 10 * 60_000) retry(r, m);
}

const loading = new Set<string>();
/** older는 이전 기록, fresh는 전체 갱신 */
export async function load(r: string, how: 'last' | 'older' | 'fresh' = 'last') {
  const key = r + how;
  if (loading.has(key)) return;
  loading.add(key);
  try {
    const out = await call('load', { r, before: how === 'older' ? g.get().logs[r]?.list[0]?.id : undefined });
    g.set((s) => ({ logs: { ...s.logs, [r]: merge(s.logs[r], out, how) } }));
  } catch (e) {
    // 열린 대화방 내역 조회 재시도
    if (how !== 'older' && shaky(e)) setTimeout(() => g.get().room === r && void load(r, how), 2000);
  } finally {
    loading.delete(key);
  }
}

// 화면 이동

export function openRoom(id: string) {
  g.set((s) => ({ room: id, draft: null, view: s.room === id ? s.view : s.view + 1, pop: s.pop?.room === id ? null : s.pop }));
  void load(id);
}

/** 기존 방 조회 또는 임시 방 생성 */
export function chatWith(who: string) {
  const s = g.get();
  const had = Object.values(s.rooms).find((r) => r.k === 'dm' && !r.end && r.who.length === 2 && r.who.some((w) => w.id === who));
  if (had) openRoom(had.id);
  else g.set((s) => ({ draft: `to:${who}`, room: null, view: s.view + 1 }));
}

export function callStaff() {
  const had = Object.values(g.get().rooms).find((r) => r.k === 'staff');
  if (had) openRoom(had.id);
  else g.set((s) => ({ draft: 'staff', room: null, view: s.view + 1 }));
}

export const shut = () => g.set({ room: null, draft: null });

export function seenLobby(id: number) {
  if (id <= g.get().seen) return;
  g.set({ seen: id });
  save.set('seen', id);
}

export function readRoom(r: string) {
  const s = g.get();
  const room = s.rooms[r];
  const last = s.logs[r]?.list.at(-1);
  if (!room || !last || document.visibilityState !== 'visible') return;
  const mine = room.who.find((w) => w.id === s.me.id);
  if (room.unread) g.set({ rooms: { ...s.rooms, [r]: { ...room, unread: 0 } } });
  if (mine && last.id > mine.read && last.who?.id !== s.me.id) {
    g.set((s) => ({
      rooms: { ...s.rooms, [r]: { ...s.rooms[r]!, who: s.rooms[r]!.who.map((w) => (w.id === s.me.id ? { ...w, read: last.id } : w)) } },
    }));
    void call('read', { r, id: last.id }).catch(() => {});
  }
}

// 상태 조회

/** 퇴장자는 작성 당시 프로필 사용 */
export const fresh = (w: Who): Who => g.get().members[w.id] ?? w;
export const useWho = (w: Who): Who => g((s) => s.members[w.id] ?? (w.id === s.me.id ? s.me : w));

export const partyOf = (s: Guest, no: number) => Object.values(s.members).filter((m) => m.t === no);
export const countOf = (list: Member[]) => ({ m: list.filter((x) => x.g === 'm').length, f: list.filter((x) => x.g === 'f').length });
export const others = (s: Guest, r: Room) => r.who.filter((w) => w.id !== s.me.id);
export const unreadTotal = (s: Guest) => Object.values(s.rooms).reduce((n, r) => n + r.unread, 0);
export const needScan = (s: Guest) => s.conf.recheck > 0 && s.me.ok < now() - s.conf.recheck * 3600e3;
export const muted = (s: Guest) => (s.me.mute && s.me.mute > now() ? s.me.mute : null);
export const myPost = (s: Guest) => s.posts.find((p) => p.t === s.me.t);

/** 대화 상대를 한 줄로 */
export function titleOf(s: Guest, r: Room): string {
  if (r.k === 'staff') return '직원 호출';
  const list = others(s, r);
  // 상대 테이블 우선 정렬
  const them = list.filter((w) => w.t !== s.me.t);
  const one = (them[0] ?? list[0]) as Who | undefined;
  if (!one) return '대화';
  const w = s.members[one.id] ?? one;
  return list.length > 1 ? `${w.nick} 외 ${list.length - 1}명` : `${w.t}번 · ${w.nick}`;
}
