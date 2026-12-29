import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { WebSocket } from 'ws';
import type { AdminApi, AdmSnap, Bye, EventKind, EventMap, GuestApi, JoinIn, JoinOut, Me, Peek, Snap, Turn } from '../shared/types.js';

const lane = Number(process.env.VITEST_POOL_ID) || 1;
const base = process.env.TEST_DATABASE_URL || 'postgres://postgres@127.0.0.1:5433/postgres';
const name = `tt_test_${lane}`;
/** 워커별 데이터베이스와 포트 분리 */
export const DB = Object.assign(new URL(base), { pathname: `/${name}` }).toString();
export const PORTS = [7100 + lane * 2, 7101 + lane * 2] as const;
export const PASSWORD = 'test-password';
export const sql = postgres(DB, { onnotice() {}, max: 3 });
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const kids: ChildProcess[] = [];

/** 공용 DB에 연결된 서버 두 대 기동 */
export async function start(extra: Record<string, string> = {}) {
  const root = postgres(base, { onnotice() {}, max: 1 });
  if (!(await root`select 1 from pg_database where datname = ${name}`).length) await root.unsafe(`create database ${name}`);
  await root.end();
  await sql.unsafe('drop schema if exists tt cascade');
  for (const port of PORTS) {
    const p = spawn('node', ['--import', 'tsx', 'server/dev.ts'], {
      env: { ...process.env, NODE_ENV: 'production', PORT: String(port), DATABASE_URL: DB, ADMIN_PASSWORD: PASSWORD, ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    p.stderr!.on('data', (d: Buffer) => process.stderr.write(`[${port}] ${d}`));
    kids.push(p);
  }
  await Promise.all(
    PORTS.map(async (port) => {
      for (let i = 0; i < 100; i++) {
        const ok = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json(), () => null);
        if ((ok as { ok?: boolean } | null)?.ok) return;
        await sleep(100);
      }
      throw new Error(`server ${port} did not start`);
    }),
  );
}
export async function stop() {
  for (const k of kids) k.kill();
  await sql.end({ timeout: 1 });
}

export class Err extends Error {
  constructor(
    public code: string,
    public at?: number,
  ) {
    super(code);
  }
}

export async function http<T>(k: string, m: string, p: unknown, t?: string, port: number = PORTS[0]): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${port}/api/rpc`, { method: 'POST', body: JSON.stringify({ k, m, p, t }) });
  const j = (await r.json()) as { a?: T; x?: string; at?: number };
  if (j.x) throw new Err(j.x, j.at);
  return j.a as T;
}

type Seen = [number, string, never];

class Client<Api, S extends { seq: number }> {
  ws!: WebSocket;
  snap!: S;
  seen: Seen[] = [];
  seq = 0;
  bye: Bye | null = null;
  closed: Promise<number> | null = null;
  resumed = false;
  private n = 0;
  private wait_ = new Map<number, { ok: (x: never) => void; no: (e: Error) => void }>();
  private watch = new Set<() => void>();

  constructor(
    public kind: 'guest' | 'admin',
    public token: string,
    public port: number,
  ) {}

  async open(since?: number): Promise<this> {
    const ws = (this.ws = new WebSocket(`ws://127.0.0.1:${this.port}/api/ws`));
    this.closed = new Promise((r) => ws.on('close', (c) => r(c)));
    await new Promise<void>((ok, no) => {
      ws.on('error', no);
      ws.on('open', () => ws.send(JSON.stringify(['hello', { k: this.kind, t: this.token, since, vis: true }])));
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString()) as [string, never, never, never];
        if (m[0] === 'snap') {
          this.snap = m[1];
          this.seq = this.snap.seq;
          ok();
        } else if (m[0] === 'ok') {
          this.resumed = true;
          ok();
        } else if (m[0] === 'bye') {
          this.bye = m[1];
          ok();
        } else if (m[0] === 'h') ws.send('["h"]');
        else if (m[0] === 'e') {
          const e = m.slice(1) as unknown as Seen;
          if (e[0]) this.seq = e[0];
          if (e[1] === 'bye') this.bye = e[2];
          this.seen.push(e);
          for (const f of this.watch) f();
        } else if (m[0] === 'a') this.wait_.get(m[1])?.ok(m[2]);
        else if (m[0] === 'x') this.wait_.get(m[1])?.no(new Err(m[2], m[3] ?? undefined));
      });
    });
    return this;
  }

  call<M extends keyof Api & string>(m: M, p: Api[M] extends [infer I, unknown] ? I : never): Promise<Api[M] extends [unknown, infer O] ? O : never> {
    const id = ++this.n;
    return new Promise((ok, no) => {
      this.wait_.set(id, { ok: ok as never, no });
      this.ws.send(JSON.stringify(['r', id, m, p]));
    });
  }

  of<K extends EventKind>(k: K): EventMap[K][] {
    return this.seen.filter((e) => e[1] === k).map((e) => e[2]);
  }

  /** 조건에 맞는 수신 기록이 없으면 다음 이벤트까지 대기 */
  until<K extends EventKind>(k: K, ok: (d: EventMap[K]) => boolean = () => true, ms = 4000): Promise<EventMap[K]> {
    return new Promise((done, no) => {
      const look = () => {
        const hit = this.of(k).find(ok);
        if (!hit) return;
        clearTimeout(t);
        this.watch.delete(look);
        done(hit);
      };
      const t = setTimeout(() => {
        this.watch.delete(look);
        no(new Error(`no "${k}" event; saw ${this.seen.map((e) => e[1]).join(',')}`));
      }, ms);
      this.watch.add(look);
      look();
    });
  }
  forget() {
    this.seen = [];
  }
  close() {
    this.ws.close();
  }
}

export type Guest = Client<GuestApi, Snap> & { me: Me };
export type Admin = Client<AdminApi, AdmSnap>;

export const device = () => randomBytes(16).toString('hex');
export const cid = () => randomUUID();
export const codeOf = async (no: number) => (await sql<{ code: string }[]>`select code from tt.tables where no = ${no}`)[0]!.code;

export async function join(no: number, nick: string, o: Partial<JoinIn> = {}): Promise<JoinOut> {
  return http<JoinOut>('anon', 'join', { code: await codeOf(no), nick, g: 'm', face: 1, device: device(), mode: 'with', ...o });
}

let turn = 0;
/** 교대로 서버를 선택해 입장 및 연결 */
export async function sit(no: number, nick: string, o: Partial<JoinIn> & { port?: number } = {}): Promise<Guest> {
  const { port, ...rest } = o;
  const r = await join(no, nick, rest);
  if (!('token' in r)) throw new Error('not seated');
  const c = new Client<GuestApi, Snap>('guest', r.token, port ?? PORTS[turn++ % 2]!) as Guest;
  c.me = r.me;
  return c.open() as Promise<Guest>;
}
export async function again(token: string, port: number = PORTS[0], since?: number): Promise<Guest> {
  return (await new Client<GuestApi, Snap>('guest', token, port).open(since)) as Guest;
}
export async function staff(name = '카운터', port: number = PORTS[1]): Promise<Admin> {
  const r = await http<{ token: string }>('admin', 'login', { pw: PASSWORD, name });
  return new Client<AdminApi, AdmSnap>('admin', r.token, port).open();
}
/** WebSocket 미지원 환경의 HTTP 동기화 */
export const sync = (token: string, since?: number) =>
  fetch(`http://127.0.0.1:${PORTS[0]}/api/sync`, { method: 'POST', body: JSON.stringify({ k: 'guest', t: token, since }) }).then(
    (r) => r.json() as Promise<{ a: { seq?: number; snap?: Snap; bye?: Bye; list?: [string, number, EventKind, never][] } }>,
  );
export const code = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'ok',
    (e: Err) => e.code ?? String(e),
  );
/** 정리 주기 10초를 대기하지 않도록 직전 실행 시각 보정 */
export async function cron() {
  await sql`update tt.jobs set at = at - interval '1 minute' where id = 'sweep'`;
  return (await fetch(`http://127.0.0.1:${PORTS[0]}/api/cron/day`)).json();
}

// 테이블 교대

export type Wait = Extract<Turn, { wait: unknown }>['wait'];
export const waitOf = (o: JoinOut | { t: number }): Wait => {
  if (!('wait' in o)) throw new Error(`expected a wait, got ${JSON.stringify(o)}`);
  return o.wait;
};
export const tokenOf = (o: JoinOut): string => {
  if (!('token' in o)) throw new Error(`expected a seat, got ${JSON.stringify(o)}`);
  return o.token;
};
/** QR 조회 시점의 기존 일행을 제외한 신규 입장 요청 */
export async function phone(no: number, nick: string, d = device()) {
  const seen = await http<Peek>('anon', 'peek', { code: await codeOf(no), device: d });
  const ask = (mode: 'with' | 'new', more: Partial<JoinIn> = {}) => join(no, nick, { device: d, mode, deny: mode === 'new' ? seen.party?.sid : undefined, ...more });
  return { d, seen, ask };
}
export const nicksAt = (g: Guest, no: number) => g.snap.members.filter((m) => m.t === no).map((m) => m.nick).sort();
/** 요청 기한 만료 처리 */
export const late = (no: number) => sql`update tt.handovers set until = now() - interval '5 seconds' where no = ${no} and state in ('asking', 'claim', 'staff')`;
/** 기기 연결 종료 후 mins분 경과 처리 */
export async function dark(g: Guest, mins: number) {
  // 초기 상태 전송 이후 접속 기록 생성
  while (!(await sql`select 1 from tt.members where id = ${g.me.id} and conn is not null`).length) await sleep(20);
  g.close();
  await sql`update tt.members set live = false, hidden = ${mins > 40}, seen_at = now() - make_interval(mins => ${mins}) where id = ${g.me.id}`;
}
