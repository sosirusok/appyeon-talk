import { randomUUID } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import type { WebSocket } from 'ws';
import { boot, db, dropConf, listener, tx } from './db.js';
import { env } from './env.js';
import { scheduleGames } from './games.js';
import { sweep } from './jobs.js';

/** DB 일련번호 순으로 이벤트를 저장하고 LISTEN/NOTIFY를 통해 서버별 접속자에게 전달한다. 알림 장애 시 폴링으로 전환한다. */
export interface Sock {
  id: string;
  ws: WebSocket;
  kind: 'guest' | 'admin';
  /** 손님 id, 관리자는 토큰 해시 */
  key: string;
  name: string;
  to: Set<string>;
  ready: boolean;
  sent: number;
  held: [number, string][];
  vis: boolean;
  dead: boolean;
  /** 프록시의 ping 대리 응답을 피하기 위한 애플리케이션 수준 응답 확인 */
  pong: boolean;
}

const socks = new Set<Sock>();
const by = new Map<string, Set<Sock>>();

let last = -1;
let mode: 'listen' | 'poll' = 'poll';
let ear: ReturnType<typeof listener> | null = null;
let nonce = '';
let nextProbe = 0;
let timer: NodeJS.Timeout | null = null;
let beatAt = 0;
let sweepAt = 0;
let idleAt = 0;
let tickAt = 0;
let goneAt = 0;

export const how = () => mode;

// 받기

function hear(load: string) {
  let p: [number, string[]?, string?, unknown?];
  try {
    p = JSON.parse(load) as typeof p;
  } catch {
    return;
  }
  const [seq, to, kind, data] = p;
  if (seq === 0) {
    if (kind === 'ping') {
      if (data === nonce) {
        nonce = '';
        // 구독 직전에 발생한 이벤트 동기화
        if (mode === 'poll') void chase();
        mode = 'listen';
      }
    } else if (to && kind) deliver(0, to, kind, data);
    return;
  }
  if (seq <= last) return;
  if (seq === last + 1 && to && kind) {
    last = seq;
    deliver(seq, to, kind, data);
  } else void chase();
}

let chasing: Promise<void> | null = null;
let again = false;
/** 빠진 번호를 DB에서 순서대로 채운다 */
export function chase(): Promise<void> {
  if (chasing) {
    again = true;
    return chasing;
  }
  return (chasing = (async () => {
    do {
      again = false;
      for (;;) {
        const rows = await db()<{ seq: number; targets: string[]; kind: string; data: unknown; age: number }[]>`
          select seq, targets, kind, data, extract(epoch from now() - at)::float8 as age
          from tt.events where seq > ${last} order by seq limit 500`;
        if (rows[0] && last >= 0 && rows[0].seq > last + 1) for (const s of socks) send(s, '["stale"]');
        // 폴링으로 누락된 알림 감지
        if (mode === 'listen' && rows.some((r) => r.seq > last && r.age > 1.5)) void probe();
        for (const r of rows) {
          if (r.seq <= last) continue;
          last = r.seq;
          deliver(r.seq, r.targets, r.kind, r.data);
        }
        if (rows.length < 500) break;
      }
    } while (again);
  })()
    .catch((e: unknown) => console.error('chase', e))
    .finally(() => (chasing = null)));
}

async function startEar() {
  stopEar();
  nextProbe = Date.now() + 15_000;
  const me = (ear = listener());
  try {
    await me.listen(
      'tt',
      hear,
      () => void probe(),
      () => (mode = 'poll'),
    );
  } catch (e) {
    console.error('listen', (e as Error).message);
    if (ear === me) stopEar();
  }
}

function stopEar() {
  const old = ear;
  ear = null;
  mode = 'poll';
  if (old) void old.end({ timeout: 1 }).catch(() => {});
}

/** 자체 알림 전송으로 수신 경로 점검 */
async function probe() {
  const n = (nonce = randomUUID());
  nextProbe = Date.now() + 60_000;
  await db()`select pg_notify('tt', ${JSON.stringify([0, [], 'ping', n])})`.catch(() => {});
  setTimeout(() => {
    if (nonce !== n) return;
    mode = 'poll';
    void startEar();
  }, 2500).unref();
}

// 보내기

function send(s: Sock, frame: string) {
  if (s.ws.readyState !== 1) return;
  if (s.ws.bufferedAmount > 3_000_000) s.ws.terminate();
  else s.ws.send(frame);
}

function deliver(seq: number, to: string[], kind: string, data: unknown) {
  if (kind === 'a.conf') dropConf();
  if ((kind === 'game' || kind === 'popup') && data) scheduleGames((data as { until: number }).until);
  if (kind === 'nop') return;
  const hit = new Set<Sock>();
  for (const t of to) for (const s of by.get(t) ?? []) hit.add(s);
  if (!hit.size) return;
  const frame = JSON.stringify(['e', seq, kind, data]);
  for (const s of hit) {
    if (kind === 'a.logout') {
      s.ws.close(4001, 'logout');
      continue;
    }
    if (kind === 'me') retarget(s, data as { sid?: string });
    if (kind === 'back') s.dead = false;
    if (s.dead && kind !== 'back') continue;
    if (!s.ready) s.held.push([seq, frame]);
    else if (seq === 0 || seq > s.sent) {
      send(s, frame);
      if (seq) s.sent = seq;
    }
    if (kind === 'bye') {
      // 퇴장 취소 기한까지 연결만 유지하고 요청 차단
      s.dead = true;
      const undo = (data as { undo?: number }).undo;
      setTimeout(() => s.dead && s.ws.close(4001, 'bye'), undo ? Math.max(1000, undo - Date.now() + 1500) : 1500).unref();
    }
  }
}

function retarget(s: Sock, d: { sid?: string }) {
  if (!d.sid) return;
  for (const t of [...s.to]) if (t.startsWith('s:')) unbind(s, t);
  bind(s, `s:${d.sid}`);
}

function bind(s: Sock, t: string) {
  s.to.add(t);
  let set = by.get(t);
  if (!set) by.set(t, (set = new Set()));
  set.add(s);
}
function unbind(s: Sock, t: string) {
  s.to.delete(t);
  const set = by.get(t);
  set?.delete(s);
  if (set && !set.size) by.delete(t);
}

/** 비영속 입력 상태 이벤트 */
export const flash = (to: string[], kind: string, data: unknown) =>
  db()`select pg_notify('tt', ${JSON.stringify([0, to, kind, data])})`.then(() => null);

// 연결 수명

let waking: Promise<void> | null = null;
/** 첫 연결 전 이벤트 번호 동기화 및 LISTEN 시작 */
export function awake(): Promise<void> {
  if (timer) {
    // 대기 상태에서 복귀한 서버의 구독 재설정
    const now = Date.now();
    if (ear ? now - tickAt > 10_000 : now > nextProbe) {
      tickAt = now;
      void startEar();
    }
    return Promise.resolve();
  }
  return (waking ??= (async () => {
    await boot();
    if (!socks.size || last < 0) {
      const [c] = await db()<{ seq: number }[]>`select seq from tt.clock where id = 1`;
      last = c?.seq ?? 0;
    }
    const napped = Date.now() - idleAt > 20_000;
    if (!ear || napped) void startEar();
    tickAt = Date.now();
    timer = setTimeout(tick, 400);
  })().finally(() => (waking = null)));
}

async function tick() {
  if (!socks.size) {
    timer = null;
    idleAt = Date.now();
    return;
  }
  const now = (tickAt = Date.now());
  try {
    await chase();
    if (now > nextProbe) void (ear ? probe() : startEar());
    if (now - beatAt > 20_000) {
      beatAt = now;
      await beat();
    }
    if (now - sweepAt > 12_000) {
      sweepAt = now;
      await sweep();
    }
  } catch (e) {
    console.error('tick', (e as Error).message);
  }
  timer = setTimeout(tick, mode === 'poll' ? 400 : 4000);
}

async function beat() {
  const live = new Set<string>();
  const h = JSON.stringify(['h', Date.now()]);
  for (const s of socks) {
    if (!s.pong) {
      s.ws.terminate();
      continue;
    }
    s.pong = false;
    send(s, h);
    if (s.kind === 'guest' && !s.dead) live.add(s.key);
  }
  if (!live.size) return;
  const ids = [...live];
  const back = await db()<{ id: string }[]>`
    with o as (select id, live from tt.members where id = any(${ids}::uuid[]) and left_at is null order by id for update)
    update tt.members m set seen_at = now(), live = true from o where m.id = o.id returning m.id, o.live as was`;
  const woke = (back as unknown as { id: string; was: boolean }[]).filter((r) => !r.was).map((r) => r.id);
  if (woke.length) await announce(woke);
}

/** 접속 표시가 바뀐 사람들을 모두에게 알린다 */
export function announce(ids: string[]) {
  return tx(async (t, ev) => {
    const rows = await t<{ pub: unknown; adm: unknown; hidden: boolean }[]>`
      select tt.member(m, s.no) as pub, tt.adm(m, s.no) as adm, m.hidden from tt.members m
      join tt.sessions s on s.id = m.sid and s.closed_at is null
      where m.id = any(${ids}::uuid[]) and m.left_at is null order by m.id`;
    for (const r of rows) {
      if (!r.hidden) ev.push({ to: ['all'], k: 'member', d: r.pub });
      ev.push({ to: ['adm'], k: 'a.member', d: r.adm });
    }
  }, false);
}

export async function arrive(mid: string, conn: string, vis: boolean) {
  await tx(async (t, ev) => {
    const [r] = await t<{ was: boolean; hid: boolean; sid: string }[]>`
      with o as (select id, live, hidden from tt.members where id = ${mid} and left_at is null for update)
      update tt.members m set live = true, conn = ${conn}, vis = ${vis}, hidden = false, seen_at = now()
      from o where m.id = o.id returning o.live as was, o.hidden as hid, m.sid`;
    if (!r || (r.was && !r.hid)) return;
    const [d] = await t<{ pub: unknown; adm: unknown; tb: unknown; no: number }[]>`
      select tt.member(m, s.no) as pub, tt.adm(m, s.no) as adm, tt.table_of(s) as tb, s.no from tt.members m
      join tt.sessions s on s.id = m.sid and s.closed_at is null where m.id = ${mid}`;
    if (!d) return;
    if (r.hid) ev.push({ to: ['all'], k: 'table', d: { no: d.no, s: d.tb } });
    ev.push({ to: ['all'], k: 'member', d: d.pub }, { to: ['adm'], k: 'a.member', d: d.adm });
  }, false);
}

/** 단기 재접속 시 오프라인 전환 유예 */
async function depart(mid: string, conn: string) {
  await new Promise((r) => setTimeout(r, 6000));
  for (const s of socks) if (s.kind === 'guest' && s.key === mid && !s.dead) return;
  const rows = await db()`
    update tt.members set live = false, vis = false
    where id = ${mid} and live and conn = ${conn} and left_at is null returning id`;
  if (rows.length) await announce([mid]);
}

export async function look(mid: string, vis: boolean) {
  await db()`update tt.members set vis = ${vis}, seen_at = now() where id = ${mid} and left_at is null`;
}

export function enter(s: Sock, targets: string[]) {
  socks.add(s);
  for (const t of targets) bind(s, t);
  timer ??= setTimeout(tick, 200);

  // 함수 실행 제한 전 재연결 시점 분산
  const life = env.wsLife * 1000;
  const soon = Math.max(8000, life - 25_000 - Math.random() * Math.min(20_000, life / 5));
  const t1 = env.localCaddy ? undefined : setTimeout(() => send(s, '["renew"]'), soon);
  const t2 = env.localCaddy ? undefined : setTimeout(() => s.ws.close(4000, 'renew'), life);

  s.ws.on('close', () => {
    clearTimeout(t1);
    clearTimeout(t2);
    socks.delete(s);
    for (const t of [...s.to]) unbind(s, t);
    if (s.kind === 'guest' && !s.dead) waitUntil(depart(s.key, s.id).catch((e: unknown) => console.error('depart', e)));
    if (!socks.size) {
      // 접속자가 9초간 없으면 LISTEN 연결 종료
      const at = (goneAt = performance.now());
      waitUntil(
        new Promise<void>((r) => setTimeout(r, 9000)).then(() => {
          if (socks.size || goneAt !== at) return;
          stopEar();
          nextProbe = 0;
        }),
      );
    }
  });
}

/** 초기화 중 누적된 미수신 이벤트 전송 */
export function open(s: Sock, seq: number) {
  s.sent = seq;
  s.ready = true;
  for (const [n, frame] of s.held) {
    if (n && n <= s.sent) continue;
    send(s, frame);
    if (n) s.sent = n;
  }
  s.held = [];
}

export { send };
