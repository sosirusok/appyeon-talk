import { randomUUID, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { waitUntil } from '@vercel/functions';
import { WebSocketServer, type WebSocket } from 'ws';
import { MAX } from '../shared/rules.js';
import type { AdmSnap, Bye, ByeWhy, Snap } from '../shared/types.js';
import { admin, adminOf, login, UNDO } from './admin.js';
import { boot, dayConf, db, Fail, hash, keys, publicConf } from './db.js';
import { env, missing } from './env.js';
import { guest, open as entrance, savePhoto } from './guest.js';
import { advanceGames } from './games.js';
import { rollover, sweep } from './jobs.js';
import * as live from './live.js';
import { receipts } from './party.js';
import { setOrigin } from './push.js';

// 세션 조회

interface Found {
  id: string;
  sid: string;
  why: ByeWhy | null;
  /** 퇴장 취소 기한 */
  undo: number | null;
}
async function memberOf(token: unknown): Promise<Found | null> {
  if (typeof token !== 'string' || token.length > 100) return null;
  const [m] = await db()<Found[]>`
    select m.id, m.sid, case when m.left_at is not null then coalesce(m.left_why, 'unknown') when s.closed_at is not null then coalesce(s.closed_why, 'unknown') end as why,
      case when s.closed_why = 'staff' and m.left_at = s.closed_at and s.closed_at > now() - make_interval(secs => ${UNDO}) then tt.ms(s.closed_at) + ${UNDO * 1000}::int end as undo
    from tt.members m left join tt.sessions s on s.id = m.sid where m.token = ${hash(token)}`;
  return m ?? null;
}

/** 재접속 시 퇴장 사유와 영수증 반환 */
async function byeOf(m: Found | null): Promise<Bye> {
  if (!m?.why) return { why: 'unknown' };
  return { why: m.why, undo: m.undo ?? undefined, receipt: (await receipts(db(), [m.id])).get(m.id) };
}

async function guestSnap(mid: string): Promise<Snap> {
  const [[r], k] = await Promise.all([db()<{ s: Snap }[]>`select tt.snap(${mid}) as s`, keys()]);
  return { ...r!.s, conf: publicConf(k.conf), vapid: k.vapid.publicKey };
}

async function adminSnap(staff: string): Promise<AdmSnap> {
  const [[r], k] = await Promise.all([db()<{ s: AdmSnap }[]>`select tt.adm_snap() as s`, keys()]);
  return { ...r!.s, staff, ...dayConf(k.conf, k.secret), vapid: k.vapid.publicKey };
}

/** 마지막 수신 번호 이후의 이벤트. 재전송 범위를 벗어나면 null. */
async function since(seq: unknown, to: string[]): Promise<{ seq: number; frames: string[] } | null> {
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null;
  const [r] = await db()<{ now: number; low: number | null; list: [number, string, unknown][] | null }[]>`
    select (select seq from tt.clock where id = 1) as now, (select min(seq) from tt.events) as low,
      (select jsonb_agg(jsonb_build_array(q.seq, q.kind, q.data) order by q.seq) from (
        select seq, kind, data from tt.events where seq > ${seq} and targets && ${to}::text[] order by seq limit 400) q) as list`;
  if (!r || seq > r.now || (r.list?.length ?? 0) >= 400) return null;
  if (seq < r.now && (r.low === null || r.low > seq + 1)) return null;
  return { seq: r.now, frames: (r.list ?? []).map(([n, k, d]) => JSON.stringify(['e', n, k, d])) };
}

// 기능 호출

type Who = { kind: 'guest'; mid: string; token: string } | { kind: 'admin'; name: string; token: string };

const own = <T extends object>(o: T, k: string): T[keyof T] | undefined => (Object.hasOwn(o, k) ? o[k as keyof T] : undefined);

async function run(who: Who, method: string, params: unknown): Promise<unknown> {
  if (who.kind === 'guest') {
    const f = own(guest, method);
    if (!f) throw new Fail('bad');
    return (f as (c: { mid: string; token: string }, p: unknown) => Promise<unknown>)(who, params);
  }
  const f = own(admin, method);
  if (!f) throw new Fail('bad');
  return (f as (c: { name: string; token: string }, p: unknown) => Promise<unknown>)(who, params);
}

function toErr(e: unknown): { code: string; at?: number } {
  if (e instanceof Fail) return e.at === undefined ? { code: e.code } : { code: e.code, at: e.at };
  console.error(e);
  return { code: 'server' };
}

// WebSocket

const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024, clientTracking: false });

function connect(ws: WebSocket) {
  let sock: live.Sock | null = null;
  let who: Who | null = null;
  let greeted = false;
  const late = setTimeout(() => ws.close(4002, 'hello'), 10_000);
  ws.on('error', () => ws.terminate());

  ws.on('message', (raw, bin) => {
    if (bin) return ws.close(1003);
    let m: unknown[];
    try {
      m = JSON.parse(raw.toString()) as unknown[];
    } catch {
      return ws.close(1007);
    }
    if (!Array.isArray(m)) return ws.close(1007);
    if (sock) sock.pong = true;
    if (m[0] === 'h') {
      if (m[1]) ws.send('["h"]');
    } else if (m[0] === 'hello') {
      if (!greeted) void hello((m[1] ?? {}) as Record<string, unknown>);
      greeted = true;
    } else if (m[0] === 'v' && who?.kind === 'guest' && sock && !sock.dead) {
      sock.vis = !!m[1];
      void live.look(who.mid, sock.vis).catch(() => {});
    } else if (m[0] === 'r' && typeof m[1] === 'number' && typeof m[2] === 'string') void call(m[1], m[2], m[3]);
  });

  async function call(id: number, method: string, params: unknown) {
    try {
      if (!who || !sock) throw new Fail('auth');
      if (sock.dead) throw new Fail('gone');
      const out = await run(who, method, params);
      ws.send(JSON.stringify(['a', id, out ?? null]));
    } catch (e) {
      const { code, at } = toErr(e);
      if (ws.readyState === 1) ws.send(JSON.stringify(['x', id, code, at ?? null]));
    }
  }

  async function hello(p: Record<string, unknown>) {
    try {
      await live.awake();
      const s: live.Sock = {
        id: randomUUID(),
        ws,
        kind: p.k === 'admin' ? 'admin' : 'guest',
        key: '',
        name: '',
        to: new Set(),
        ready: false,
        sent: 0,
        held: [],
        vis: p.vis !== false,
        dead: false,
        pong: true,
      };
      let targets: string[];
      if (s.kind === 'admin') {
        const a = typeof p.t === 'string' ? await adminOf(p.t) : null;
        if (!a) return refuse({ why: 'unknown' });
        who = { kind: 'admin', ...a };
        s.key = a.token;
        s.name = a.name;
        targets = ['all', 'adm', `a:${a.token}`];
      } else {
        const m = await memberOf(p.t);
        if (!m || (m.why && !m.undo)) return refuse(await byeOf(m));
        who = { kind: 'guest', mid: m.id, token: String(p.t) };
        s.key = m.id;
        if (m.why) return linger(s, String(p.t), { ...(await byeOf(m)), undo: m.undo! });
        targets = ['all', `m:${m.id}`, `s:${m.sid}`];
      }
      if (ws.readyState !== 1) return;
      // 스냅샷 조회 전 구독을 시작해 이벤트 누락 방지
      live.enter(s, targets);
      sock = s;
      await advanceGames();
      const more = await since(p.since, targets);
      if (more) {
        ws.send(JSON.stringify(['ok', more.seq, Date.now()]));
        for (const f of more.frames) live.send(s, f);
        live.open(s, more.seq);
      } else {
        const snap = who.kind === 'admin' ? await adminSnap(who.name) : await guestSnap(who.mid);
        if (!snap.seq && snap.seq !== 0) throw new Error('snap');
        ws.send(JSON.stringify(['snap', snap]));
        live.open(s, snap.seq);
      }
      clearTimeout(late);
      if (who.kind === 'guest') await live.arrive(who.mid, s.id, s.vis);
    } catch (e) {
      console.error('hello', e);
      ws.close(1011, 'hello');
    }
  }

  /** 퇴장 취소 기한까지 재접속한 기기의 연결 유지 */
  async function linger(s: live.Sock, token: string, b: Bye & { undo: number }) {
    if (ws.readyState !== 1) return;
    s.dead = true;
    live.enter(s, [`m:${s.key}`]);
    sock = s;
    clearTimeout(late);
    ws.send(JSON.stringify(['ok', 0, Date.now()]));
    ws.send(JSON.stringify(['e', 0, 'bye', b]));
    live.open(s, 0);
    // 구독 중 복원 여부 재확인
    const m = await memberOf(token);
    if (m && !m.why) ws.send(JSON.stringify(['e', 0, 'back', { sid: m.sid }]));
    else setTimeout(() => s.dead && ws.close(4001, 'bye'), Math.max(1000, b.undo - Date.now() + 1500)).unref();
  }

  function refuse(b: Bye) {
    clearTimeout(late);
    if (ws.readyState !== 1) return;
    ws.send(JSON.stringify(['bye', b]));
    ws.close(4001, 'bye');
  }
  ws.on('close', () => clearTimeout(late));
}

// HTTP

/** 로컬 프록시가 덮어쓴 단일 접속 주소만 인정한다. */
function ipOf(req: IncomingMessage): string {
  const remote = req.socket.remoteAddress ?? '';
  if (env.localCaddy) {
    const ip = req.headers['x-real-ip'];
    return remote === '127.0.0.1' && typeof ip === 'string' && isIP(ip) ? ip : remote;
  }
  if (env.vercel) return String(req.headers['x-vercel-forwarded-for'] ?? req.headers['x-real-ip'] ?? remote).split(',')[0]!.trim();
  return remote;
}

function wrongOrigin(req: IncomingMessage) {
  return env.localCaddy && req.headers.origin !== undefined && req.headers.origin !== env.site;
}

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage, max: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > max) throw new Fail('bad');
    parts.push(c as Buffer);
  }
  return Buffer.concat(parts);
}

async function rpc(req: IncomingMessage) {
  const p = JSON.parse((await body(req, 32 * 1024)).toString()) as { k?: string; t?: string; m?: string; p?: unknown };
  const method = String(p.m ?? '');
  if (p.k === 'admin') {
    if (method === 'login') return login(p.p, ipOf(req));
    const a = typeof p.t === 'string' ? await adminOf(p.t) : null;
    if (!a) throw new Fail('auth');
    return run({ kind: 'admin', ...a }, method, p.p);
  }
  const o = own(entrance, method);
  if (o) return (o as (x: unknown, ip: string) => Promise<unknown>)(p.p, ipOf(req));
  const m = await memberOf(p.t);
  if (!m || m.why) throw new Fail('gone');
  return run({ kind: 'guest', mid: m.id, token: String(p.t) }, method, p.p);
}

/** WebSocket 연결 불가 시 HTTP 폴링 */
async function sync(req: IncomingMessage) {
  const p = JSON.parse((await body(req, 4096)).toString()) as { k?: string; t?: string; since?: number; vis?: boolean };
  if (p.k === 'admin') {
    const a = typeof p.t === 'string' ? await adminOf(p.t) : null;
    if (!a) return { bye: { why: 'unknown' } };
    await advanceGames();
    const more = await since(p.since, ['all', 'adm']);
    return more ? { seq: more.seq, list: more.frames.map((f) => JSON.parse(f) as unknown) } : { snap: await adminSnap(a.name) };
  }
  const m = await memberOf(p.t);
  if (!m || m.why) return { bye: await byeOf(m) };
  await Promise.all([live.arrive(m.id, 'sync', p.vis !== false), advanceGames()]);
  const more = await since(p.since, ['all', `m:${m.id}`, `s:${m.sid}`]);
  return more ? { seq: more.seq, list: more.frames.map((f) => JSON.parse(f) as unknown) } : { snap: await guestSnap(m.id) };
}

/** 공개 상태 조회에서 접속 인원 제외 */
async function health() {
  const need = missing();
  if (need.length) return { ok: false, need };
  await boot();
  const t = Date.now();
  await db()`select 1`;
  return { ok: true, region: env.region, db: Date.now() - t, mode: live.how() };
}

interface Photo {
  mime: string;
  data: Buffer;
}
const photos = new Map<string, Photo>();
let kept = 0;
/** 사진 캐시는 최대 20MB. 삭제 여부는 요청마다 DB에서 확인한다. */
async function photoOf(id: string): Promise<Photo | null> {
  const had = photos.get(id);
  if (had) {
    const [on] = await db()`select 1 from tt.photos where id::text = ${id}`;
    if (on) return had;
    if (photos.delete(id)) kept -= had.data.length;
    return null;
  }
  const [p] = await db()<Photo[]>`select mime, data from tt.photos where id::text = ${id}`;
  if (!p) return null;
  if (!photos.has(id)) {
    photos.set(id, p);
    kept += p.data.length;
  }
  for (const [k, old] of photos) {
    if (kept <= 20_000_000) break;
    photos.delete(k);
    kept -= old.data.length;
  }
  return p;
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname;
  if (wrongOrigin(req)) return json(res, 403, { x: 'auth' });
  setOrigin(env.localCaddy ? new URL(env.site).hostname : String(req.headers['x-forwarded-host'] ?? req.headers.host ?? ''));

  if (path === '/api/health') {
    const h = await health().catch((e: unknown) => (console.error('health', e), { ok: false, error: 'database' }));
    return json(res, 200, h);
  }
  const need = missing();
  if (need.length) return json(res, 503, { x: 'setup', need });
  await boot();

  const photo = /^\/api\/photo\/([0-9a-f-]{36})$/.exec(path);
  if (photo && req.method === 'GET') {
    const p = await photoOf(photo[1]!);
    if (!p) {
      res.writeHead(404, { 'cache-control': 'no-store' });
      return res.end();
    }
    res.writeHead(200, {
      'content-type': p.mime,
      'content-length': p.data.length,
      'cache-control': 'private, max-age=43200, immutable',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
    });
    return res.end(p.data);
  }

  if (path === '/api/cron/day' && req.method === 'GET') {
    // 일반 요청과 동일한 정리 주기 적용
    const auth = Buffer.from(String(req.headers.authorization ?? ''));
    const want = Buffer.from(`Bearer ${env.cronSecret}`);
    if ((env.localCaddy && !env.cronSecret) || (env.cronSecret && !(auth.length === want.length && timingSafeEqual(auth, want)))) return json(res, 401, { ok: false });
    await sweep();
    await rollover();
    return json(res, 200, { ok: true });
  }

  if (req.method !== 'POST') return json(res, 404, { x: 'missing' });
  if (path === '/api/photo') {
    const m = await memberOf(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
    if (!m || m.why) throw new Fail('gone');
    return json(res, 200, { a: await savePhoto(m.id, await body(req, MAX.photo + 1)) });
  }
  if (path === '/api/rpc') {
    const out = await rpc(req);
    // 실시간 접속이 없는 동안에도 좌석 정리
    waitUntil(sweep().catch(() => {}));
    return json(res, 200, { a: out ?? null });
  }
  if (path === '/api/sync') {
    const out = await sync(req);
    waitUntil(sweep().catch(() => {}));
    return json(res, 200, { a: out });
  }
  return json(res, 404, { x: 'missing' });
}

export function createApp(): http.Server {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const err = e instanceof SyntaxError ? { code: 'bad' } : toErr(e);
      if (!res.headersSent) json(res, err.code === 'server' ? 500 : 400, { x: err.code, at: 'at' in err ? err.at : undefined });
      else res.end();
    });
  });
  server.on('upgrade', (req, socket, head) => {
    // 개발 환경의 HMR 연결은 Vite에서 처리
    if (server.listenerCount('upgrade') > 1 && req.headers['sec-websocket-protocol'] === 'vite-hmr') return;
    if (missing().length || wrongOrigin(req) || req.url?.split('?')[0] !== '/api/ws') return void socket.destroy();
    wss.handleUpgrade(req, socket, head, connect);
  });
  return server;
}
