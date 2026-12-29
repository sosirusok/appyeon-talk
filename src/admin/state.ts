import type { Game, Popup } from '../../shared/games';
import type { AdminApi, AdmMember, AdmRoom, AdmSnap, AdmTable, EventKind, EventMap, FullConf, Handover, Msg, Post, Report } from '../../shared/types';
import { adminOnce, ApiError, Link, shaky, type NetState } from '../lib/net';
import { merge, type Log } from '../lib/log';
import { tab } from '../lib/again';
import { bell, ding } from '../lib/sound';
import { create } from '../lib/store';
import { cid, now, save, setSkew } from '../lib/util';
import { confirm, oops, toast } from '../ui/kit';

export type Tab = 'board' | 'chat' | 'todo' | 'events' | 'stats' | 'qr' | 'conf';
export type Sel = { k: 'table'; no: number } | { k: 'room'; id: string } | { k: 'report'; id: string };

export interface Adm {
  phase: 'boot' | 'login' | 'in' | 'setup';
  net: NetState;
  staff: string;
  conf: FullConf;
  code: string;
  day: string;
  tables: AdmTable[];
  members: Record<string, AdmMember>;
  posts: Post[];
  game: Game | null;
  popup: Popup | null;
  rooms: Record<string, AdmRoom>;
  logs: Record<string, Log>;
  reports: Report[];
  /** 처리 결과 표시 중인 항목 포함 */
  handovers: Handover[];
  vapid: string;
  tab: Tab;
  eventMode: 'game' | 'notice';
  /** 상세 패널 선택 항목 */
  sel: Sel | null;
  /** 선택한 손님 */
  who: string | null;
  msg: Msg | null;
  /** 퇴장 취소 가능 테이블 */
  undos: Undo[];
}
export interface Undo {
  no: number;
  sid: string;
  until: number;
  busy?: boolean;
}

const none = {} as never;
export const a = create<Adm>({
  phase: 'boot',
  net: 'wait',
  staff: '',
  conf: none,
  code: '',
  day: '',
  tables: [],
  members: {},
  posts: [],
  game: null,
  popup: null,
  rooms: {},
  logs: {},
  reports: [],
  handovers: [],
  vapid: '',
  tab: 'board',
  eventMode: 'game',
  sel: null,
  who: null,
  msg: null,
  // 새로고침 후 취소 기한 복원
  undos: (tab.get<Undo[]>('undos') ?? []).map((u) => ({ ...u, busy: false })),
});
let kept = a.get().undos;
a.sub(() => {
  const { undos } = a.get();
  if (undos !== kept) tab.set('undos', (kept = undos).length ? undos : null);
});

let link: Link<AdminApi, AdmSnap> | null = null;
export const call: Link<AdminApi, AdmSnap>['call'] = (m, p) => (link ? link.call(m, p) : Promise.reject(new ApiError('auth')));

/** 실패 시 알림 후 false 반환 */
export async function run(p: Promise<unknown>, done?: string): Promise<boolean> {
  try {
    await p;
    if (done) toast(done);
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'auth') out();
    else oops(e);
    return false;
  }
}

export function enter(token: string) {
  save.set('admin', token);
  link?.stop();
  link = new Link<AdminApi, AdmSnap>('admin', token, {
    snap,
    event,
    bye: out,
    net: (net) => a.set({ net }),
  });
  link.start();
}
export function out() {
  link?.stop();
  link = null;
  save.set('admin', null);
  a.set({ phase: 'login', game: null, popup: null, sel: null, who: null, msg: null, undos: [] });
}
/** 로그아웃 확인 */
export async function askOut() {
  if (
    await confirm({
      title: '로그아웃할까요?',
      body: '이 기기로는 호출이 오지 않아요. 다시 들어오려면 비밀번호가 필요해요.',
      yes: '로그아웃',
      danger: true,
    })
  )
    call('logout', {}).then(out, out);
}
export async function login(pw: string, name: string) {
  const r = await adminOnce('login', { pw, name, desk: save.get<string>('desk') ?? undefined });
  save.set('staff', r.name);
  save.set('desk', r.desk);
  enter(r.token);
}
export function boot() {
  // 알림 링크의 기본 탭은 요청 목록
  if (location.search === '?todo') {
    a.set({ tab: 'todo' });
    history.replaceState(history.state, '', '/admin');
  }
  const t = save.get<string>('admin');
  if (t) enter(t);
  else a.set({ phase: 'login' });
  fetch('/api/health')
    .then((r) => r.json())
    .then((h: { need?: string[] }) => h.need && a.set({ phase: 'setup' }))
    .catch(() => {});
}

function snap(s: AdmSnap) {
  setSkew(s.now);
  const old = a.get();
  // 접속 중단 중 접수한 요청 알림
  const missed =
    old.phase === 'in' &&
    (s.rooms.some((r) => r.todo && !old.rooms[r.id]?.todo) ||
      s.reports.some((r) => !r.done && !old.reports.some((x) => x.id === r.id)) ||
      s.handovers.some((h) => h.state === 'staff' && !old.handovers.some((x) => x.id === h.id && x.state === 'staff')));
  a.set((p) => ({
    phase: 'in',
    staff: s.staff,
    conf: s.conf,
    code: s.code,
    day: s.day,
    tables: s.tables,
    members: Object.fromEntries(s.members.map((m) => [m.id, m])),
    posts: s.posts,
    game: s.games?.find((g) => g.scope === 'lobby') ?? null,
    popup: s.popup ?? null,
    rooms: Object.fromEntries(s.rooms.map((r) => [r.id, r])),
    // 갱신 전까지 기존 호출 내용 유지
    logs: { ...p.logs, lobby: { list: s.lobby, more: s.lobby.length >= 80 } },
    reports: s.reports,
    handovers: s.handovers,
    vapid: s.vapid,
    undos: p.undos.filter((u) => !s.tables.some((t) => t.no === u.no && t.sid)),
    sel: p.sel?.k === 'room' && !s.rooms.some((r) => r.id === (p.sel as { id: string }).id) ? null : p.sel,
  }));
  const sel = a.get().sel;
  if (sel?.k === 'room') void load(sel.id, 'fresh');
  if (missed) bell();
}

const put = <T extends { id: string }>(list: T[], x: T) => (list.some((y) => y.id === x.id) ? list.map((y) => (y.id === x.id ? x : y)) : [x, ...list]);

const on: { [K in EventKind]?: (d: EventMap[K]) => void } = {
  game: (game) => {
    if (game.scope !== 'lobby') return;
    const before = a.get();
    a.set({ game });
    if (game.status === 'done' && before.game?.status !== 'done' && before.tab !== 'events') {
      const n = game.winners.length;
      toast(n ? `매장 게임이 끝났어요. 당첨자 ${n}명` : '당첨자 없이 매장 게임이 끝났어요.', {
        ms: 6000,
        act: { label: '결과 보기', run: () => a.set({ tab: 'events', eventMode: 'game', sel: null }) },
      });
    }
  },
  played: ({ id, round, who }) =>
    a.set(({ game }) =>
      game && game.id === id && game.round === round && game.status === 'playing'
        ? { game: { ...game, players: game.players.map((p) => (p.id === who ? { ...p, played: true } : p)) } }
        : {},
    ),
  ungame: ({ id }) => {
    if (a.get().game?.id === id) a.set({ game: null });
  },
  popup: (popup) => a.set({ popup }),
  msg: ({ r, m }) => {
    add(r, m);
    if (r === 'lobby') return;
    a.set((s) => {
      const room = s.rooms[r];
      if (!room) return {};
      // 최초 미응답 메시지 이후 요청 누적
      const ask = m.who ? { todo: true, ask: room.ask ?? m.id, since: room.since ?? m.at, asks: [...(room.asks ?? []), m.b] } : {};
      return { rooms: { ...s.rooms, [r]: { ...room, last: m, at: m.at, ...ask } } };
    });
    if (m.who) bell();
  },
  del: ({ r, id, by }) =>
    a.set((s) => {
      const log = s.logs[r];
      return log ? { logs: { ...s.logs, [r]: { ...log, list: log.list.map((m) => (m.id === id ? { ...m, b: '', del: by, re: undefined } : m)) } } } : {};
    }),
  post: (p) => a.set((s) => ({ posts: [p, ...s.posts.filter((x) => x.id !== p.id && x.t !== p.t)] })),
  unpost: ({ id }) => a.set((s) => ({ posts: s.posts.filter((p) => p.id !== id) })),
  // 영업 마감 후 화면 데이터 초기화
  reset: ({ at }) =>
    a.set((s) => {
      const rooms = Object.fromEntries(Object.entries(s.rooms).filter(([, r]) => r.at >= at));
      return {
        logs: Object.fromEntries(Object.entries(s.logs).map(([k, l]) => [k, { ...l, list: l.list.filter((m) => m.at >= at) }])),
        rooms,
        handovers: s.handovers.filter((h) => h.at >= at),
        undos: [],
        game: null,
        popup: null,
        sel: s.sel?.k === 'room' && !rooms[s.sel.id] ? null : s.sel,
      };
    }),
  'a.member': (m) => a.set((s) => ({ members: { ...s.members, [m.id]: m } })),
  'a.gone': ({ ids }) =>
    a.set((s) => {
      const members = { ...s.members };
      for (const id of ids) delete members[id];
      return { members, who: s.who && ids.includes(s.who) ? null : s.who };
    }),
  // 이미 복원되거나 교대된 테이블 제외
  'a.table': (t) =>
    a.set((s) => ({ tables: s.tables.map((x) => (x.no === t.no ? t : x)), undos: t.sid ? s.undos.filter((u) => u.no !== t.no) : s.undos })),
  'a.room': (r) => a.set((s) => ({ rooms: { ...s.rooms, [r.id]: { ...r, last: r.last ?? s.rooms[r.id]?.last ?? null } } })),
  'a.report': (r) => {
    if (!r.done && !a.get().reports.some((x) => x.id === r.id)) bell();
    a.set((s) => ({ reports: put(s.reports, r) }));
  },
  'a.handover': (h) => {
    const old = a.get().handovers.find((x) => x.id === h.id);
    if (h.state === 'staff' && old?.state !== 'staff') bell();
    else if (h.state === 'asking' && !old) ding();
    // 외부 변경으로 인한 좌석 이동 알림
    else if (h.state === 'clear' && h.kind === 'new' && h.auto) toast(`${h.no}번이 새 손님으로 바뀌었어요`, { ms: 5000 });
    a.set((s) => ({ handovers: put(s.handovers, h) }));
  },
  'a.conf': (d) => a.set(d),
};
function event<K extends EventKind>(k: K, d: EventMap[K]) {
  (on[k] as ((d: EventMap[K]) => void) | undefined)?.(d);
}

function add(r: string, m: Msg) {
  a.set((s) => {
    // 기록 로딩 중 실시간 메시지 유지
    const log = s.logs[r] ?? { list: [], more: true };
    if (log.list.some((x) => x.id === m.id)) return {};
    const at = log.list.findIndex((x) => x.cid && x.cid === m.cid);
    let list = at >= 0 ? log.list.map((x, i) => (i === at ? m : x)) : [...log.list, m];
    list.sort((x, y) => (x.id < 0 ? Infinity : x.id) - (y.id < 0 ? Infinity : y.id) || y.id - x.id);
    const long = list.length > 600;
    if (long) list = list.slice(-500);
    return { logs: { ...s.logs, [r]: { list, more: log.more || long } } };
  });
}

let local = 0;
/** 채팅 및 직원 호출 답장 선반영 */
export async function say(r: string, b: string) {
  const m: Msg = { id: -++local, k: 'staff', who: null, staff: a.get().staff, b, at: now(), cid: cid() };
  add(r, m);
  try {
    add(r, r === 'lobby' ? await call('say', { b, cid: m.cid! }) : await call('reply', { r, b, cid: m.cid! }));
  } catch (e) {
    a.set((s) => (s.logs[r] ? { logs: { ...s.logs, [r]: { ...s.logs[r]!, list: s.logs[r]!.list.filter((x) => x.cid !== m.cid) } } } : {}));
    oops(e);
  }
}

const busy = new Set<string>();
export async function load(r: string, how: 'last' | 'older' | 'fresh' = 'last') {
  if (busy.has(r + how)) return;
  busy.add(r + how);
  try {
    const res = await call('load', { r, before: how === 'older' ? a.get().logs[r]?.list.find((m) => m.id > 0)?.id : undefined });
    a.set((s) => ({ logs: { ...s.logs, [r]: merge(s.logs[r], res, how) } }));
  } catch (e) {
    // 열린 대화 내역 조회 재시도
    const open = () => a.get().sel?.k === 'room' && (a.get().sel as { id: string }).id === r;
    if (how !== 'older' && shaky(e)) setTimeout(() => open() && void load(r, how), 2000);
  } finally {
    busy.delete(r + how);
  }
}

export function openRoom(id: string) {
  a.set({ sel: { k: 'room', id }, who: null, msg: null });
  void load(id);
}
/** 직원 발신 대화 */
export async function talk(who: string) {
  try {
    const r = await call('talk', { who });
    a.set((s) => ({ rooms: { ...s.rooms, [r.id]: r } }));
    openRoom(r.id);
  } catch (e) {
    oops(e);
  }
}

/** 선택 당시 팀과 일치할 때만 퇴장 처리 */
export interface Spot {
  no: number;
  sid: string;
}
const YOUNG = 10 * 60_000;

/** 자리 비우기. 취소 기한은 1분. */
export async function clear(list: Spot[]): Promise<boolean> {
  const one = list.length === 1 ? a.get().tables.find((t) => t.sid === list[0]!.sid) : undefined;
  if (one && now() - one.at < YOUNG) {
    // 신규 입장 팀 퇴장 확인
    const m = Math.floor((now() - one.at) / 60_000);
    if (
      !(await confirm({
        title: `${m ? `${m}분 전에` : '방금'} 앉은 손님이에요`,
        body: `그래도 ${one.no}번 자리를 비울까요?`,
        yes: '비우기',
        no: '그대로 두기',
      }))
    )
      return false;
  }
  const done: Undo[] = [];
  let err: unknown;
  for (const { no, sid } of list) {
    try {
      const r = await call('clear', { no, sid });
      done.push({ no, sid: r.sid, until: r.undo });
    } catch (e) {
      // 이미 비워진 좌석 제외
      err = e;
    }
  }
  if (!done.length) {
    if (err) oops(err);
    return false;
  }
  const nos = done.map((d) => d.no);
  a.set((s) => ({ sel: s.sel?.k === 'table' && nos.includes(s.sel.no) ? null : s.sel, undos: [...s.undos.filter((u) => !nos.includes(u.no)), ...done] }));
  return true;
}
export async function undo(list: Undo[]) {
  const mark = (busy: boolean) => a.set((s) => ({ undos: s.undos.map((x) => (list.some((u) => u.sid === x.sid) ? { ...x, busy } : x)) }));
  mark(true);
  for (const u of list) {
    for (;;) {
      try {
        await call('undo', { sid: u.sid });
        toast(`${u.no}번 테이블을 되돌렸어요`);
      } catch (e) {
        // 통신 오류 시 취소 기한까지 재시도
        if (shaky(e) && u.until > now()) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        const code = e instanceof ApiError ? e.code : '';
        if (code === 'full') toast(`${u.no}번에는 벌써 새 손님이 앉았어요`, { tone: 'red' });
        else if (code === 'gone') toast(`${u.no}번 손님은 벌써 다른 자리에 앉았어요`, { tone: 'red' });
        else if (code === 'missing') toast('1분이 지나서 되돌릴 수 없어요. 손님이 QR을 찍으면 들여보내 주세요', { tone: 'red', ms: 5000 });
        else oops(e);
      }
      break;
    }
    a.set((s) => ({ undos: s.undos.filter((x) => x.sid !== u.sid) }));
  }
}

/** 계산 요청은 퇴장 여부도 확인 */
export async function finish(r: AdmRoom): Promise<boolean> {
  const s = a.get();
  const t = s.tables.find((x) => x.no === placeOf(s, r));
  if (t?.sid && r.asks?.some((b) => /계산/.test(b))) {
    const ok = await confirm({
      title: `${t.no}번 자리도 비울까요?`,
      body: '계산이 끝났으면 비워 주세요. 이 테이블 손님은 채팅에서 바로 퇴장돼요.',
      yes: '자리 비우기',
      no: '아직 있어요',
    });
    if (ok === null) return false;
    if (ok) return clear([{ no: t.no, sid: t.sid }]);
  }
  return run(call('done', { r: r.id }), '처리했어요');
}

/** 동일 팀 QR 요청 병합 */
export interface Hands extends Handover {
  k: string;
  nicks: string[];
}
export const isOpen = (h: Handover) => h.state === 'asking' || h.state === 'claim' || h.state === 'staff';
export function hands(list: Handover[]): Hands[] {
  const out = new Map<string, Hands>();
  for (const h of [...list].sort((x, y) => x.at - y.at)) {
    const k = `${h.sid}${h.kind}${h.mode}${h.kick}`;
    const g = out.get(k);
    out.set(k, g ? { ...g, state: h.state, until: h.until, nicks: [...g.nicks, h.nick] } : { ...h, k, nicks: [h.nick] });
  }
  return [...out.values()];
}
export const waiting = (s: Adm) => hands(s.handovers.filter(isOpen));

export const partyOf = (s: Adm, no: number) => Object.values(s.members).filter((m) => m.t === no);
/** 호출자의 현재 또는 마지막 좌석 */
export const placeOf = (s: Adm, r: AdmRoom) => (r.from ? s.members[r.from]?.t : undefined) ?? r.who[0]?.t;
// 호출자 퇴장 후에도 일행이 남아 있으면 요청 유지
export const calls = (s: Adm) => Object.values(s.rooms).filter((r) => r.todo);
export const openReports = (s: Adm) => s.reports.filter((r) => !r.done);
export const todoCount = (s: Adm) => calls(s).length + openReports(s).length + waiting(s).length;

/** 미접속 기준을 넘긴 테이블 */
export function awayFor(s: Adm, no: number): number {
  const list = partyOf(s, no);
  if (!list.length || list.some((m) => m.on)) return 0;
  const gap = now() - Math.max(...list.map((m) => m.seen));
  return gap >= s.conf.idle * 60_000 ? gap : 0;
}
